import { expect, test } from "bun:test";

import { FAB_PROFILES, getFabProfile, runDrc, createDrcRunner } from "../src/shared/drc/index.ts";
import { buildFabPackage } from "../src/shared/export/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { pinRouting } from "../src/shared/pin-routing.ts";
import * as routing from "../src/shared/routing/index.ts";
import {
  buildRouteSegments,
  computeConnectivity,
  fillAllZones,
  fillZone,
  insertLayerSwitchVia,
  generateTeardropPolygon,
  walkaroundRoute,
  exportSpecctraDsn,
  importSpecctraSes,
  ripUpNet,
  ripUpTrack,
  dragTrack,
  invalidateZonesForBounds,
  resolvePadPosition,
} from "../src/shared/routing/index.ts";
import type {
  BoardDocument,
  ComponentInstance,
  CopperZone,
  Point2D,
  TrackSegment,
  EmbeddedFootprint,
} from "../src/types.ts";

function p(x: number, y: number): Point2D {
  return { x, y };
}
function rect(x: number, y: number, w: number, h: number) {
  return [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)];
}
function part(id: string, x: number, y: number, net = "a"): ComponentInstance {
  return {
    id,
    ref: id,
    value: "test",
    footprintId: "tp",
    x,
    y,
    side: "top",
    rotDeg: 0,
    mount: "smd",
    locked: false,
    dnp: false,
    pinNets: { "1": net },
  };
}
function footprint(): EmbeddedFootprint {
  return {
    id: "tp",
    name: "Test point",
    family: "TP",
    mount: "smd",
    verified: false,
    jlcpcbRotationOffsetDeg: 0,
    courtyard: { minX: -1, minY: -1, maxX: 1, maxY: 1 },
    model3d: { bodyHeightMm: 0, envelopes: [], detailed: [], cutoutTools: [] },
    graphics: [],
    pads: [
      {
        number: "1",
        x: 0,
        y: 0,
        widthMm: 1,
        heightMm: 1,
        rotDeg: 0,
        shape: "circle",
        mount: "smd",
        layers: ["F.Cu", "F.Mask"],
      },
    ],
  };
}
function board(): BoardDocument {
  return {
    schemaVersion: 1,
    revision: 1,
    meta: { name: "Wave 1", revisionLabel: "A", fabProfileId: "generic-2l", datum: p(0, 0) },
    stackup: {
      layers: 2,
      thicknessMm: 1.6,
      copperOz: 1,
      finish: "enig",
      maskColor: "green",
      silkColor: "white",
      substrate: "fr4",
    },
    board: {
      outline: {
        start: p(0, 0),
        edges: [...rect(0, 0, 20, 20), p(0, 0)].slice(1).map((to) => ({ kind: "line", to })),
      },
      cutouts: [],
      slots: [],
      mountingHoles: [],
      panelFeatures: [],
    },
    nets: [
      { id: "a", name: "Net A", netClass: "Default" },
      { id: "b", name: "GND", netClass: "Default" },
    ],
    components: [part("J1", 3, 5), part("J2", 15, 5)],
    footprints: { tp: footprint() },
    routes: { tracks: [], vias: [], zones: [] },
    art: [],
    keepouts: [],
    rules: getFabProfile("generic-2l"),
  };
}
function line(start = p(3, 5), end = p(15, 5), netId = "a"): TrackSegment {
  return { id: netId, kind: "line", netId, widthMm: 0.25, layer: "F.Cu", start, end };
}
function zone(changes: Partial<CopperZone> = {}): CopperZone {
  return {
    id: "z",
    netId: "a",
    layer: "F.Cu",
    priority: 1,
    clearanceMm: 0.3,
    thermalStyle: "solid",
    thermalGapMm: 0.3,
    thermalSpokeMm: 0.2,
    fillStyle: "solid",
    removeIslands: false,
    outline: rect(0, 0, 20, 20),
    ...changes,
  };
}
function inside(paths: Point2D[][], x: number, y: number) {
  let odd = false;
  for (const path of paths) {
    let prev = path.at(-1)!;
    for (const next of path) {
      if (
        prev.y > y !== next.y > y &&
        x < prev.x + ((y - prev.y) * (next.x - prev.x)) / (next.y - prev.y)
      ) {
        odd = !odd;
      }
      prev = next;
    }
  }
  return odd;
}
function codes(doc: BoardDocument) {
  return runDrc(doc).violations.map((v) => v.code);
}

test("Prim connects nearest groups, a moved pad reopens its route", () => {
  const doc = board();
  doc.components.push(part("J3", 6, 5));
  const report = computeConnectivity(doc);
  expect(report.airwires.map((w) => [w.from.x, w.to.x])).toEqual([
    [3, 6],
    [6, 15],
  ]);
  doc.routes.tracks.push(line());
  expect(computeConnectivity(doc).connectedPadsByNet["a"]).toBe(3);
  expect(runDrc(doc).errors).toBe(0);
  doc.components[1]!.y = 9;
  expect(computeConnectivity(doc).brokenNets).toEqual(["a"]);
  expect(codes(doc)).toEqual(expect.arrayContaining(["unconnected", "dangling-track"]));
  expect(resolvePadPosition({ ...part("J", 5, 5), side: "bottom", rotDeg: 90 }, p(2, 1))).toEqual(
    p(4, 3),
  );
});

test("layer crossings require a via spanning the copper layers", () => {
  const doc = board();
  doc.stackup.layers = 4;
  doc.components[1]!.side = "bottom";
  doc.routes.tracks.push(line(p(3, 5), p(8, 5)), {
    ...line(p(8, 5), p(15, 5)),
    id: "t2",
    layer: "B.Cu",
  });
  expect(computeConnectivity(doc).unroutedCount).toBe(1);
  doc.routes.vias.push(insertLayerSwitchVia(doc, "a", p(8, 5), "F.Cu", "B.Cu"));
  expect(runDrc(doc).errors).toBe(0);
  expect(ripUpNet(doc, "a").routes.vias).toHaveLength(0);
  expect(ripUpTrack(doc, "a").routes.tracks).toHaveLength(1);
  expect(dragTrack(doc, "a", p(1, 2)).routes.tracks[0]?.end).toEqual(p(9, 7));
});

test("angle constraints, curves, obstacle guidance and tapered junctions", () => {
  const doc = board();
  const req = { ...line(p(3, 5), p(15, 9)), mode: "45deg" as const };
  expect(buildRouteSegments(doc, req).map((t) => t.end)).toEqual([p(7, 9), p(15, 9)]);
  expect(buildRouteSegments(doc, { ...req, mode: "90deg" })[0]?.end).toEqual(p(15, 5));
  expect(buildRouteSegments(doc, { ...req, mode: "any" })).toHaveLength(1);
  expect(buildRouteSegments(doc, { ...req, mode: "arc" })[0]?.mid).toBeDefined();
  expect(buildRouteSegments(doc, { ...req, mode: "bezier" })[0]?.cp2).toBeDefined();
  doc.components.push(part("R", 7, 5, "b"));
  doc.keepouts.push({ id: "k", layer: "all-copper", shape: rect(10, 4, 2, 2) });
  doc.routes.tracks = walkaroundRoute(doc, { ...req, end: p(15, 5) });
  expect(doc.routes.tracks.length).toBeGreaterThan(2);
  expect(runDrc(doc).errors).toBe(0);
  const taper = generateTeardropPolygon(p(0, 0), 0.5, p(0, 4), 0.2);
  expect(taper.length).toBeGreaterThanOrEqual(4);
  expect(Math.max(...taper.map((pt) => pt.y))).toBeGreaterThan(0.5);
});

test("clear artwork splits stored and refilled pours only on the plotted faces", () => {
  const doc = board();
  doc.routes.zones = [zone({ filledPolygons: [rect(1, 1, 18, 18)] })];
  doc.art.push({
    id: "window",
    side: "bottom",
    finishRecipe: "matte-substrate",
    geometry: { kind: "polygon", points: rect(8, -1, 2, 22) },
  });
  const window = doc.art[0]!;
  expect(runDrc(doc).errors).toBe(0);
  window.side = "top";
  expect(computeConnectivity(doc).airwires).toHaveLength(1);
  window.geometry = { kind: "polygon", points: rect(8, 3, 2, 5) };
  expect(runDrc(doc).errors).toBe(0);
  window.side = "bottom";
  window.finishRecipe = "light-window";
  window.geometry = { kind: "polyline", points: [p(8, -1), p(8, 21)], widthMm: 2 };
  const filled = fillAllZones(doc);
  const report = runDrc(filled);
  expect(report.unroutedCount).toBe(1);
  expect(() => buildFabPackage(filled, { target: "generic", drcErrors: report.errors })).toThrow(
    /DRC blocked/,
  );
});

test("a later same-net copper stroke can restore a bridge across a cleared pour", () => {
  const doc = board();
  doc.routes.zones = [zone({ filledPolygons: [rect(1, 1, 18, 18)] })];
  doc.art = [
    {
      id: "window",
      side: "top",
      finishRecipe: "matte-substrate",
      geometry: { kind: "polygon", points: rect(8, -1, 2, 22) },
    },
    {
      id: "bridge",
      side: "top",
      finishRecipe: "raised-mask",
      netId: "a",
      geometry: { kind: "polygon", points: rect(7, 4, 4, 2) },
    },
  ];
  expect(runDrc(doc).errors).toBe(0);
  doc.art.reverse();
  expect(codes(doc)).toEqual(["unconnected"]);
});

test("pour clears edges, foreign copper and higher priority zones including holes", () => {
  const doc = board();
  doc.components.push(part("R", 7, 5, "b"));
  doc.routes.zones = [
    zone(),
    zone({ id: "high", netId: "b", priority: 2, outline: rect(10, 8, 2, 2) }),
  ];
  const poured = fillAllZones(doc);
  const low = poured.routes.zones[0]!.filledPolygons!;
  expect(inside(low, 0.01, 2)).toBeFalse();
  expect(inside(low, 7.7, 5)).toBeFalse();
  expect(inside(low, 8, 5)).toBeTrue();
  expect(inside(low, 11, 9)).toBeFalse();
  expect(inside(low, 9.8, 9)).toBeFalse();
  expect(runDrc(poured).errors).toBe(0);
  expect(
    invalidateZonesForBounds(poured, { minX: 1, minY: 1, maxX: 2, maxY: 2 }).routes.zones[0]
      ?.filledPolygons,
  ).toBeUndefined();
});

test("thermal gaps retain only spokes, hatching leaves voids, disconnected islands stay separate", () => {
  const doc = board();
  const relief = fillZone(doc, zone({ thermalStyle: "relief" }));
  expect(inside(relief, 3.6, 5)).toBeTrue();
  expect(inside(relief, 3.43, 5.43)).toBeFalse();
  expect(inside(fillZone(doc, zone({ thermalStyle: "none" })), 3.6, 5)).toBeFalse();
  const mesh = fillZone(doc, zone({ fillStyle: "hatched", hatchPitchMm: 1, hatchWidthMm: 0.2 }));
  expect(inside(mesh, 5.5, 6.5)).toBeFalse();
  expect(inside(mesh, 5, 6.5)).toBeTrue();
  doc.keepouts.push({ id: "split", layer: "F.Cu", shape: rect(8, 0, 1, 20) });
  doc.routes.zones = [zone()];
  expect(computeConnectivity(fillAllZones(doc)).unroutedCount).toBe(1);
  doc.components.pop();
  expect(codes(fillAllZones(doc))).toContain("pour-island");
  const cleaned = fillZone(doc, zone({ removeIslands: true }));
  expect(inside(cleaned, 3, 5)).toBeTrue();
  expect(inside(cleaned, 15, 5)).toBeFalse();
});

test("fab minima, crossing shorts and courtyard violations", () => {
  const doc = board();
  expect(Object.keys(FAB_PROFILES)).toHaveLength(7);
  doc.routes.tracks.push({ ...line(), widthMm: 0.04 }, line(p(9, 0), p(9, 9), "b"));
  doc.routes.vias.push({
    ...insertLayerSwitchVia(doc, "a", p(5, 5), "F.Cu", "B.Cu"),
    diameterMm: 0.1,
    drillMm: 0.08,
  });
  doc.components.push(part("J4", 3, 6.5, "b"));
  expect(codes(doc)).toEqual(
    expect.arrayContaining([
      "clearance",
      "track-width",
      "annular-ring",
      "drill-size",
      "copper-to-edge",
      "courtyard-overlap",
    ]),
  );
});

test("isolated and untagged copper art, net overrides, silk and mask", () => {
  const doc = board();
  doc.routes.tracks.push(line(), line(p(6, 5.8), p(12, 5.8), "b"));
  doc.nets[1]!.clearanceMm = 0.8;
  doc.art.push({
    id: "art",
    side: "top",
    finishRecipe: "enig-gold",
    geometry: { kind: "polygon", points: rect(4, 4, 1, 2) },
  });
  expect(codes(doc)).toEqual(expect.arrayContaining(["art-net", "clearance"]));
  doc.art[0]!.isolatedCopper = true;
  doc.components.push(part("R", 3, 6.02));
  doc.footprints["tp"]!.graphics.push({
    kind: "line",
    points: [p(-1, 0), p(1, 0)],
    layer: "F.SilkS",
    widthMm: 0.2,
  });
  doc.rules.autoClipSilk = true;
  expect(codes(doc)).toEqual(
    expect.arrayContaining(["art-clearance", "mask-sliver", "silk-auto-clip"]),
  );
});

test("live results drop stale revisions and match a fresh check after edits", async () => {
  const runner = createDrcRunner();
  const doc = board();
  const stale = runner.run(doc);
  const latest = await runner.run({ ...doc, revision: 2 });
  expect(await stale).toBeNull();
  expect(latest?.unroutedCount).toBe(1);
  doc.revision = 3;
  doc.routes.tracks.push(line());
  expect((await runner.run(doc))?.violations).toEqual(runDrc(doc).violations);
  expect(await runner.run({ ...doc, revision: 1 })).toBeNull();
});

test("DSN and SES retain quoted net names, coordinates, via dimensions and layer switches", () => {
  const doc = board();
  doc.components[1]!.side = "bottom";
  doc.routes.tracks.push({ ...line(p(3, 5), p(8, 5)), id: "protected" });
  const dsn = exportSpecctraDsn(doc);
  for (const section of [
    "structure",
    "boundary",
    "rule",
    "library",
    "image",
    "placement",
    "network",
    "wiring",
    "wire",
  ]) {
    expect(dsn).toContain("(" + section);
  }
  expect(dsn).toContain("(pins J1-1 J2-1)");
  expect(dsn).toContain("(boundary (rect pcb 0 0 20000 20000))");
  expect(dsn).toContain("(boundary (path signal 0");
  expect(dsn).toContain('"Net A"');
  const name = /\(via "([^"]+)"/.exec(dsn)?.[1];
  expect(name).toBeDefined();
  const ses = `(session "Wave 1" (routes (resolution um 10) (parser (string_quote ")) (network_out (net "Net A" (wire (path F.Cu 2500 80000 50000 30000 50000) (type protect)) (via "${name}" 80000 50000) (wire (path B.Cu 2500 80000 50000 100000 50000 150000 50000))))))`;
  const ops = importSpecctraSes(doc, ses);
  expect(ops).toHaveLength(3);
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) throw new Error(result.error);
  const routed = result.document;
  expect(routed.routes.tracks[0]).toEqual(doc.routes.tracks[0]);
  expect(routed.routes.vias[0]?.drillMm).toBe(doc.rules.minViaDrillMm);
  expect(runDrc(routed).errors).toBe(0);
  expect(importSpecctraSes(routed, ses)).toEqual([]);
});

test("SES skips off-grid DSN echoes without rounding new high-resolution routes", () => {
  const doc = board();
  doc.components[1]!.side = "bottom";
  const point = p(291 * 0.0254, 5.0004);
  const via = insertLayerSwitchVia(doc, "a", point, "F.Cu", "B.Cu");
  via.drillMm += 0.0004;
  via.diameterMm += 0.0004;
  doc.routes.vias.push(via);
  doc.routes.tracks.push(
    { ...line(p(3, 5), point), id: "front", widthMm: 0.2504 },
    { ...line(point, p(15, 5)), id: "back", layer: "B.Cu" },
  );
  const original = structuredClone(doc.routes);
  const wiring = exportSpecctraDsn(doc)
    .split("(wiring ")[1]!
    .split("(type route))")
    .slice(0, 3)
    .map((item) => item.replace('(net "Net A")', "") + "(type protect))")
    .join(" ");
  const echo = `(session s (routes (resolution um 1) (network_out (net a ${wiring}))))`;
  expect(importSpecctraSes(doc, echo)).toEqual([]);
  expect(importSpecctraSes(doc, echo.replace(/"via_[^"]+"/u, "v"))).toEqual([]);
  expect(doc.routes).toEqual(original);
  const fine = `(session s (routes (resolution um 10) (network_out (net a
    (wire (path F.Cu 2501 30000 50000 73910 50000))
    (wire (path F.Cu 2502 30000 50000 73910 50000))
    (via v 73911 50000) (via v 73912 50000)))))`;
  const ops = importSpecctraSes(doc, fine);
  expect(ops).toHaveLength(4);
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) throw new Error(result.error);
  expect(result.document.routes.tracks.at(-1)?.widthMm).toBeCloseTo(0.2502, 6);
  expect(result.document.routes.vias.at(-1)?.x).toBeCloseTo(7.3912, 6);
  expect(importSpecctraSes(result.document, fine)).toEqual([]);
});

test("SES keeps distinct widths, layers, nets and vias while skipping echoes inside a session", () => {
  const doc = board();
  doc.routes.tracks.push(line());
  const via = insertLayerSwitchVia(doc, "a", p(9, 5), "B.Cu", "F.Cu");
  doc.routes.vias.push(via);
  const ses = `(session s (routes (unit mm) (network_out
    (net a (wire (path F.Cu 0.3 3 5 15 5 3 5)) (wire (path B.Cu 0.25 3 5 15 5))
      (via v 9 5) (via v 12 5) (via v 12 5))
    (net b (wire (path F.Cu 0.25 3 5 15 5)) (via v 9 5)))))`;
  expect(importSpecctraSes(doc, ses)).toMatchObject([
    { track: { widthMm: 0.3 } },
    { track: { layer: "B.Cu" } },
    { via: { x: 12 } },
    { track: { netId: "b" } },
    { via: { netId: "b" } },
  ]);
  via.drillMm += 0.01;
  expect(importSpecctraSes(doc, ses)).toHaveLength(6);
});

test("plated holes, via spacing and layer-specific keepouts survive live edits", async () => {
  const doc = board();
  const pad = doc.footprints["tp"]!.pads[0]!;
  pad.mount = "tht";
  pad.drillMm = 0.8;
  doc.routes.tracks.push({ ...line(), layer: "B.Cu" });
  doc.keepouts.push({ layer: "B.Cu", id: "K", shape: rect(6, 4, 1, 2) });
  doc.routes.vias.push(
    insertLayerSwitchVia(doc, "a", p(8, 5), "F.Cu", "B.Cu"),
    insertLayerSwitchVia(doc, "a", p(8.5, 5), "F.Cu", "B.Cu"),
  );
  const runner = createDrcRunner();
  const initial = await runner.run(doc);
  expect(initial?.violations.map((v) => v.code)).toEqual(
    expect.arrayContaining(["hole-to-hole", "keepout", "annular-ring"]),
  );
  expect(initial?.unroutedCount).toBe(0);
  doc.revision += 1;
  doc.keepouts[0]!.layer = "F.Cu";
  doc.routes.vias[1]!.x = 10;
  pad.drillMm = 0.7;
  expect((await runner.run(doc))?.violations).toEqual([]);
  doc.revision += 1;
  doc.components[1]!.x = 17;
  expect((await runner.run(doc))?.violations).toEqual(runDrc(doc).violations);
});

test("pours clear foreign tracks, vias and internal cutouts on the active layer", () => {
  const doc = board();
  doc.routes.tracks.push(line(p(3, 10), p(10, 10), "b"));
  doc.routes.vias.push(insertLayerSwitchVia(doc, "b", p(10, 10), "F.Cu", "B.Cu"));
  doc.board.cutouts.push({
    start: p(12, 10),
    edges: rect(12, 10, 2, 2)
      .slice(1)
      .map((to) => ({ kind: "line", to })),
  });
  doc.routes.zones = [zone({ clearanceMm: doc.rules.minClearanceMm })];
  const poured = fillAllZones(doc);
  const paths = poured.routes.zones[0]!.filledPolygons!;
  expect(inside(paths, 5, 10.3)).toBeFalse();
  expect(inside(paths, 10.45, 10)).toBeFalse();
  expect(inside(paths, 11.8, 11)).toBeFalse();
  expect(runDrc(poured).errors).toBe(0);
});

test("near-limit spacing and a separate copper layer do not mask a short", () => {
  const doc = board();
  doc.routes.tracks.push(line(), line(p(4, 5.45), p(13, 5.45), "b"));
  expect(codes(doc)).not.toContain("clearance");
  doc.routes.tracks[1]!.start.y -= 0.0001;
  expect(codes(doc)).toContain("clearance");
  doc.routes.tracks[1]!.layer = "B.Cu";
  expect(codes(doc)).not.toContain("clearance");
});

test("SES imports via library diameters in session units and rejects foreign nets", () => {
  const doc = board();
  const ses =
    "(session s (routes (resolution mil 10) (library_out (padstack V1 (shape (circle F.Cu 300)) (shape (circle B.Cu 300)))) (network_out (net GND (via V1 1000 2000)))))";
  const [op] = importSpecctraSes(doc, ses);
  expect(op?.op).toBe("add-via");
  if (op?.op === "add-via") {
    expect(op.via.diameterMm).toBeCloseTo(0.762);
    expect(op.via.y).toBeCloseTo(5.08);
  }
  expect(() => importSpecctraSes(doc, ses.replace("GND", "missing"))).toThrow(
    "Unknown Specctra net",
  );
});

test("45 degree walkaround uses diagonal approaches around vias", () => {
  const doc = board();
  doc.routes.vias.push(insertLayerSwitchVia(doc, "b", p(9, 5), "F.Cu", "B.Cu"));
  doc.routes.tracks = walkaroundRoute(doc, { ...line(), mode: "45deg" });
  expect(doc.routes.tracks.some((t) => t.start.x !== t.end.x && t.start.y !== t.end.y)).toBeTrue();
  expect(runDrc(doc).errors).toBe(0);
});

test("off-grid thermal spokes bridge the hatch without filling the whole relief gap", () => {
  const doc = board();
  doc.components = [part("A", 3.5, 5.5), part("B", 15.5, 5.5)];
  doc.routes.zones = [
    zone({ fillStyle: "hatched", thermalStyle: "relief", hatchPitchMm: 1, hatchWidthMm: 0.2 }),
  ];
  const poured = fillAllZones(doc);
  const paths = poured.routes.zones[0]!.filledPolygons!;
  expect(inside(paths, 4.2, 5.5)).toBeTrue();
  expect(inside(paths, 3.98, 5.98)).toBeFalse();
  expect(computeConnectivity(poured).unroutedCount).toBe(0);
});

test("clearance follows the arc and cubic away from the straight chord", () => {
  const doc = board();
  doc.components.push(part("U1", 9, 8, "b"));
  doc.routes.tracks = [line()];
  expect(runDrc(doc).errors).toBe(0);
  doc.routes.tracks = buildRouteSegments(doc, { ...line(), mode: "arc", mid: p(9, 8) });
  expect(codes(doc)).toEqual(["clearance"]);
  doc.routes.tracks = buildRouteSegments(doc, {
    ...line(),
    mode: "bezier",
    cp1: p(7, 9),
    cp2: p(11, 9),
  });
  expect(codes(doc)).toEqual(["clearance"]);
});

test("USB-C shared lands pass mask/clearance DRC, keep real mask-sliver active, avoid false connected status, and preserve legacy saved boards", () => {
  const doc = board();
  doc.components = [];
  doc.nets = [
    { id: "gnd", name: "GND", netClass: "power" },
    { id: "vbus", name: "VBUS", netClass: "power" },
  ];
  const usbc = generateFootprint("usb-c", { pins: "6" });
  doc.footprints[usbc.id] = usbc;
  doc.components.push({
    id: "J1",
    ref: "J1",
    value: "USB-C",
    footprintId: usbc.id,
    x: 10,
    y: 10,
    side: "top",
    rotDeg: 0,
    mount: usbc.mount,
    locked: false,
    dnp: false,
    pinNets: { A12: "gnd", B1: "gnd", A9: "vbus", B4: "vbus", B9: "vbus", B12: "gnd" },
  });

  expect(codes(doc)).not.toContain("mask-sliver");
  expect(codes(doc)).not.toContain("clearance");

  const status = pinRouting(doc).get("J1");
  expect(status?.get("A12")).toBe("Unrouted");
  expect(status?.get("B1")).toBe("Unrouted");
  expect([...(status?.values() ?? [])]).not.toContain("Connected");

  const conflict = applyBoardPatch(doc, {
    baseRevision: doc.revision,
    ops: [
      {
        op: "update-component",
        id: "J1",
        patch: { pinNets: { ...doc.components[0]!.pinNets, B1: "vbus" } },
      },
    ],
  });
  expect(conflict).toMatchObject({ ok: false, code: "validation" });

  // Control: two distinct pads with a narrow mask dam (< minMaskSliverMm) still trigger mask-sliver.
  doc.components.push(part("TP1", 3, 5, "gnd"), part("TP2", 3, 6.02, "gnd"));
  expect(codes(doc)).toContain("mask-sliver");

  // Check 8P and 16P shared-land layouts also produce zero mask-sliver or clearance violations.
  for (const pins of ["8", "16"] as const) {
    const checkDoc = createEmptyBoard();
    const fp = generateFootprint("usb-c", { pins });
    checkDoc.footprints[fp.id] = fp;
    checkDoc.nets.push(
      { id: "gnd", name: "GND", netClass: "power" },
      { id: "vbus", name: "VBUS", netClass: "power" },
    );
    checkDoc.components.push({
      id: "J1",
      ref: "J1",
      value: `USB-C ${pins}P`,
      footprintId: fp.id,
      x: 20,
      y: 20,
      side: "top",
      rotDeg: 0,
      mount: fp.mount,
      locked: false,
      dnp: false,
      pinNets: { A12: "gnd", B1: "gnd", A9: "vbus", B4: "vbus" },
    });
    expect(codes(checkDoc), `usb-c ${pins}P`).not.toContain("mask-sliver");
    expect(codes(checkDoc), `usb-c ${pins}P`).not.toContain("clearance");
  }

  // Legacy saved board integrity: older combined pin label without pinNumbers still parses & checks.
  const legacy = createEmptyBoard();
  legacy.nets.push({ id: "a", name: "Net A", netClass: "Default" });
  const legacyFp = footprint();
  legacyFp.pads[0]!.number = "A1/B12";
  legacy.footprints[legacyFp.id] = legacyFp;
  legacy.components = [{ ...part("J_OLD", 10, 10, "a"), pinNets: { "A1/B12": "a" } }];
  const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(legacy)));
  expect(parsed).toMatchObject({ ok: true, readOnly: false });
  if (parsed.ok && !("unsupportedLayout" in parsed)) {
    expect(runDrc(parsed.document).errors).toBe(0);
  }
});

const first = { componentId: "J1", number: "1" };
const second = { componentId: "J2", number: "1" };

function routed(doc: BoardDocument, result: routing.RouteResult) {
  const applied = applyBoardPatch(doc, { baseRevision: doc.revision, ops: result.ops });
  if (!applied.ok) {
    throw new Error(applied.error);
  }
  expect(result.drc.revision).toBe(applied.document.revision);
  expect(computeConnectivity(applied.document)).toEqual(result.connectivity);
  expect(runDrc(applied.document).violations).toEqual(result.drc.violations);
  return applied.document;
}

test("automatic pad routing mirrors rotated bottom lands and joins only disconnected groups", () => {
  const doc = board();
  doc.footprints["tp"]!.pads[0]!.x = 1;
  for (const component of doc.components) {
    component.side = "bottom";
    component.rotDeg = 90;
  }
  doc.components.push({ ...part("J3", 15, 11), side: "bottom", rotDeg: 90 });
  doc.nets[0]!.minWidthMm = 0.4;
  const pair = routing.routeConnection(doc, first, second);
  const partial = routed(doc, pair);
  expect(partial.routes.tracks).toMatchObject([
    { start: p(3, 4), end: p(15, 4), layer: "B.Cu", widthMm: 0.4 },
  ]);
  expect(pair.nets[0]!.groups).toHaveLength(2);
  expect(pair.connectivity.unroutedCount).toBe(1);
  expect(doc.routes.tracks).toEqual([]);
  const result = routing.routeNet(partial, "a");
  expect(result.blockers).toEqual([]);
  const done = routed(partial, result);
  expect(done.routes.tracks).toHaveLength(2);
  expect(runDrc(done).violations).toEqual([]);
  expect(routing.routeNet(done, "a").ops).toEqual([]);
});

test("route blockers identify unknown, mismatched and inaccessible pads", () => {
  const doc = board();
  doc.components.push(part("J3", 9, 7, "b"));
  expect(routing.routeConnection(doc, first, { ...second, number: "2" }).blockers[0]?.code).toBe(
    "unknown-pad",
  );
  expect(
    routing.routeConnection(doc, first, { ...second, componentId: "J3" }).blockers[0]?.code,
  ).toBe("net-mismatch");
  doc.keepouts.push({ id: "shield", layer: "F.Cu", shape: rect(3.6, 0, 0.4, 20) });
  const result = routing.routeNet(doc, "a", { clearanceMm: 0.6 });
  expect(result.ops).toEqual([]);
  expect(result.blockers).toContainEqual(
    expect.objectContaining({
      netId: "a",
      from: first,
      to: second,
      layer: "F.Cu",
      itemIds: ["shield"],
      code: "clearance",
    }),
  );
});

function crossing() {
  const doc = board();
  doc.keepouts.push({ id: "front", layer: "F.Cu", shape: rect(8, 0, 2, 20) });
  return doc;
}

test("forced crossing uses two legal plated switches and breaks if either is removed", () => {
  const doc = crossing();
  doc.nets[0]!.viaDrillMm = 0.4;
  doc.nets[0]!.viaDiameterMm = 0.8;
  const result = routing.routeNet(doc, "a", {
    widthMm: 0.35,
    viaDiameterMm: 0.9,
    viaDrillMm: 0.45,
  });
  expect(result.blockers).toEqual([]);
  const done = routed(doc, result);
  expect(done.routes.vias).toHaveLength(2);
  expect(done.routes.tracks.map((t) => t.layer)).toEqual(["F.Cu", "B.Cu", "F.Cu"]);
  expect(done.routes.tracks.every((t) => t.widthMm === 0.35)).toBeTrue();
  expect(result.nets[0]!.groups).toEqual([[first, second]]);
  expect(computeConnectivity(done).airwires).toEqual([]);
  expect(runDrc(done).violations).toEqual([]);
  for (const via of done.routes.vias) {
    expect(via).toMatchObject({ diameterMm: 0.9, drillMm: 0.45, layers: ["F.Cu", "B.Cu"] });
    const broken = structuredClone(done);
    broken.routes.vias = broken.routes.vias.filter((v) => v.id !== via.id);
    expect(computeConnectivity(broken).unroutedCount).toBe(1);
    expect(codes(broken)).toContain("unconnected");
  }
});

test("JLCPCB routing detours at 0.199 mm from an NPTH but can switch layers at a 0.16 mm via land gap", () => {
  const doc = board();
  doc.meta.fabProfileId = "jlcpcb-2l-std";
  doc.rules = getFabProfile(doc.meta.fabProfileId);
  doc.components[1]!.side = "bottom";
  doc.keepouts.push(
    { id: "left", layer: "B.Cu", shape: rect(0, 0, 8.5, 5.25) },
    { id: "right", layer: "F.Cu", shape: rect(9.5, 0, 10.5, 20) },
    { id: "low", layer: "all-copper", shape: rect(8.5, 0, 1, 4.5) },
  );
  doc.board.mountingHoles.push(
    { id: "track", x: 5, y: 5.524, drillMm: 0.5, plated: false },
    { id: "via", x: 9, y: 5.71, drillMm: 0.5, plated: false },
  );
  const done = routed(doc, routing.routeNet(doc, "a"));
  expect(done.routes.tracks.length).toBeGreaterThan(2);
  expect(done.routes.vias).toMatchObject([{ x: 9, y: 5 }]);
  expect(runDrc(done).violations).toEqual([]);
});

test("JLCPCB switches retain the via ring floor with custom rules and heavy copper", () => {
  const doc = crossing();
  doc.meta.fabProfileId = "jlcpcb-2l-adv";
  doc.rules = getFabProfile(doc.meta.fabProfileId);
  doc.stackup.copperOz = 2;
  doc.rules.minAnnularRingMm = 0.04;
  doc.nets[0]!.viaDrillMm = 0.4;
  const via = insertLayerSwitchVia(doc, "a", p(6, 5), "F.Cu", "B.Cu");
  expect(via.diameterMm).toBe(0.5);
  const illegal = routing.routeNet(doc, "a", { viaDiameterMm: 0.49 });
  expect(illegal.ops).toEqual([]);
  expect(illegal.blockers.map((b) => b.code)).toContain("annular-ring");
  const legal = routed(doc, routing.routeNet(doc, "a"));
  expect(legal.routes.vias).toHaveLength(2);
  expect(runDrc(legal).violations).toEqual([]);
});

test("impossible wall reports both obstacles without emitting any failed copper", () => {
  const doc = crossing();
  doc.keepouts.push({ id: "back", layer: "B.Cu", shape: rect(8, 0, 2, 20) });
  const result = routing.routeNet(doc, "a");
  for (const [layer, id] of [
    ["F.Cu", "front"],
    ["B.Cu", "back"],
  ]) {
    expect(result.blockers).toContainEqual(
      expect.objectContaining({ netId: "a", layer, itemIds: expect.arrayContaining([id]) }),
    );
  }
  expect(result.ops).toEqual([]);
  expect(result.nets[0]!.airwires).toHaveLength(1);
  expect(result.drc.violations.map((v) => v.code)).toEqual(["unconnected"]);
  const limited = routing.routeNet(doc, "a", { maxNodes: 10 });
  expect(limited.blockers.map((b) => b.code)).toContain("search-limit");
  expect(limited.ops).toEqual([]);
});

test("switches respect net minima and ring limits, reject illegal spans", () => {
  const doc = crossing();
  doc.nets[0]!.viaDrillMm = 0.45;
  doc.nets[0]!.viaDiameterMm = 0.8;
  for (const [options, code] of [
    [{ viaDrillMm: 0.4 }, "drill-size"],
    [{ viaDiameterMm: 0.75 }, "via-diameter"],
    [{ viaDiameterMm: 0.8, viaDrillMm: 0.6 }, "annular-ring"],
    [{ widthMm: 0.1 }, "track-width"],
  ] as const) {
    const result = routing.routeNet(doc, "a", options);
    expect(result.ops).toEqual([]);
    expect(result.blockers.map((b) => b.code)).toContain(code);
  }
  doc.stackup.layers = 4;
  expect(routing.routeNet(doc, "a").blockers[0]?.code).toBe("unsupported-stackup");
});

test("multi-obstacle route threads off-grid pads around a cutout and alternating keepouts", () => {
  const doc = board();
  doc.components[0]!.x = 3.14;
  doc.components[1]!.y = 5.08;
  doc.keepouts.push(
    { id: "bar1", layer: "all-copper", shape: rect(5, 0, 1, 7) },
    { id: "bar2", layer: "all-copper", shape: rect(11, 4, 1, 16) },
  );
  doc.board.cutouts.push({
    start: p(8, 3),
    edges: [p(9, 3), p(9, 9), p(8, 9), p(8, 3)].map((to) => ({ kind: "line", to })),
  });
  const result = routing.routeConnection(doc, first, second);
  expect(result.blockers).toEqual([]);
  const done = routed(doc, result);
  expect(done.routes.vias).toEqual([]);
  expect(runDrc(done).violations).toEqual([]);
});

test("via cost trades a pair of switches for a long same-layer detour", () => {
  const doc = board();
  doc.keepouts.push({ id: "block", layer: "F.Cu", shape: rect(7, 0, 3, 12) });
  const cheap = routed(doc, routing.routeNet(doc, "a", { viaCost: 0.2 }));
  expect(cheap.routes.vias).toHaveLength(2);
  const expensive = routed(doc, routing.routeNet(doc, "a", { viaCost: 20 }));
  expect(expensive.routes.vias).toEqual([]);
  expect(runDrc(cheap).violations).toEqual([]);
  expect(runDrc(expensive).violations).toEqual([]);
});

test("routing lands on a bottom pad through one via, clear of foreign net overrides", () => {
  const doc = board();
  doc.components[1]!.side = "bottom";
  doc.components.push({ ...part("J3", 12, 5, "b"), side: "bottom" });
  doc.nets[1]!.clearanceMm = 1;
  const result = routing.routeConnection(doc, first, second);
  const done = routed(doc, result);
  expect(done.routes.vias).toHaveLength(1);
  expect(done.routes.tracks.at(-1)?.layer).toBe("B.Cu");
  expect(runDrc(done).violations).toEqual([]);
});

function bottleneck() {
  const doc = board();
  doc.components.push(part("J3", 9, 2, "b"), part("J4", 9, 9, "b"));
  doc.nets = doc.nets.toReversed();
  doc.nets[1]!.minWidthMm = 0.3;
  for (const x of [7, 11]) {
    doc.keepouts.push(
      { id: "north" + x, layer: "F.Cu", shape: rect(x, 0, 1, 4.55) },
      { id: "south" + x, layer: "F.Cu", shape: rect(x, 5.45, 1, 14.55) },
    );
  }
  doc.keepouts.push(
    { id: "north", layer: "B.Cu", shape: rect(6, 0, 7, 4.55) },
    { id: "south", layer: "B.Cu", shape: rect(6, 5.45, 7, 14.55) },
  );
  return doc;
}

test("multi-net retry reorders conflicting routes and leaves only the winning copper", () => {
  const doc = bottleneck();
  const firstPass = routing.routeAll(doc, { maxRetries: 0 });
  expect(firstPass.connectivity.brokenNets).toEqual(["b"]);
  expect(firstPass.blockers.flatMap((b) => b.itemIds)).toContain(firstPass.nets[0]!.trackIds[0]!);
  const progress: routing.RouteProgress[] = [];
  const result = routing.routeAll(doc, { onProgress: (event) => progress.push(event) });
  expect(progress.map((e) => [e.netId, e.remainingAirwires])).toEqual([
    ["a", 1],
    ["b", 1],
    ["b", 1],
    ["a", 0],
  ]);
  expect(result.blockers).toEqual([]);
  const done = routed(doc, result);
  expect(done.routes.tracks.filter((t) => t.netId === "b")).toMatchObject([{ layer: "F.Cu" }]);
  expect(done.routes.vias.map((v) => v.netId)).toEqual(["a", "a"]);
  expect(result.ops.every((o) => o.op === "add-track" || o.op === "add-via")).toBeTrue();
  expect(computeConnectivity(done).brokenNets).toEqual([]);
  expect(runDrc(done).violations).toEqual([]);
});

test("recovery changes only conflicting editable draft copper and honors route locks", () => {
  const doc = bottleneck();
  doc.routes.tracks.push({ ...line(), id: "draft", widthMm: 0.3 });
  doc.nets.push({ id: "c", name: "C", netClass: "Default" });
  doc.components.push(part("J5", 2, 16, "c"), part("J6", 5, 16, "c"));
  doc.routes.tracks.push({ ...line(p(2, 16), p(5, 16), "c"), id: "other" });
  const draftRouteIds = ["draft", "other"];
  expect(routing.routeAll(doc).ops).toEqual([]);
  const locked = routing.routeAll(doc, { draftRouteIds, lockedRouteIds: ["draft"] });
  expect(locked.ops).toEqual([]);
  expect(locked.connectivity.brokenNets).toEqual(["b"]);
  const result = routing.routeAll(doc, { draftRouteIds });
  const done = routed(doc, result);
  expect(result.ops.filter((o) => o.op.startsWith("remove"))).toEqual([
    { op: "remove-track", id: "draft" },
  ]);
  expect(done.routes.tracks).toContainEqual(doc.routes.tracks[1]!);
  expect(runDrc(done).violations).toEqual([]);
});

test("both planes refill before routing, connectivity and DRC, and replay with the winning path", () => {
  const doc = crossing();
  doc.components.push(part("J3", 2, 15, "b"), part("J4", 5, 15, "b"));
  doc.routes.zones = [
    zone({ id: "front-plane", netId: "b", outline: rect(0, 11, 7, 8), filledPolygons: [] }),
    zone({
      id: "back-plane",
      layer: "B.Cu",
      netId: "a",
      removeIslands: true,
      outline: rect(7, 4, 4, 2),
      filledPolygons: [rect(0, 0, 20, 20)],
    }),
  ];
  expect(computeConnectivity(doc).unroutedCount).toBe(2);
  expect(fillAllZones(doc).routes.zones[1]!.filledPolygons).toEqual([]);
  const result = routing.routeAll(doc);
  const done = routed(doc, result);
  expect(result.ops.filter((o) => o.op === "upsert-zone")).toHaveLength(2);
  expect(done.routes.tracks.every((t) => t.netId === "a")).toBeTrue();
  expect(done.routes.vias).toHaveLength(2);
  expect(inside(done.routes.zones[0]!.filledPolygons!, 4, 15)).toBeTrue();
  expect(inside(done.routes.zones[1]!.filledPolygons!, 9, 5)).toBeTrue();
  expect(done.routes.zones).toEqual(fillAllZones(done).routes.zones);
  expect(computeConnectivity(done).unroutedCount).toBe(0);
  expect(runDrc(done).violations).toEqual([]);
});

test("failed retry keeps the original complete connection with its airwire blocker", () => {
  const doc = bottleneck();
  doc.keepouts.push({ id: "closed", layer: "B.Cu", shape: rect(6, 4.55, 7, 0.9) });
  doc.routes.tracks.push({ ...line(), id: "draft", widthMm: 0.3 });
  const result = routing.routeAll(doc, { draftRouteIds: ["draft"] });
  expect(result.ops).toEqual([]);
  expect(result.connectivity.brokenNets).toEqual(["b"]);
  expect(result.blockers.flatMap((b) => b.itemIds)).toContain("draft");
});

test("explicit draft rip-up preserves the entire path around a locked via", () => {
  const doc = crossing();
  const result = routing.routeNet(doc, "a");
  const done = routed(doc, result);
  const draftRouteIds = [...result.nets[0]!.trackIds, ...result.nets[0]!.viaIds];
  const lockedRouteIds = [done.routes.vias[0]!.id];
  expect(routing.ripUp(done, "a", { draftRouteIds, lockedRouteIds }).ops).toEqual([]);
  const cleared = routed(done, routing.ripUp(done, "a", { draftRouteIds }));
  expect(cleared.routes).toEqual(doc.routes);
  expect(computeConnectivity(cleared).unroutedCount).toBe(1);
});

test.each([0.15, 0.25])(
  "a 45° corner crosses a ground pour at the governing %s mm clearance",
  (clearanceMm) => {
    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "a", name: "Signal", netClass: "signal" },
      { id: "b", name: "GND", netClass: "power" },
    );
    doc.footprints = { tp: footprint() };
    doc.components = [
      part("J1", 10, 20),
      part("J2", 35, 25),
      part("G1", 20, 15, "b"),
      part("G2", 20, 30, "b"),
    ];
    if (clearanceMm > doc.rules.minClearanceMm) {
      doc.nets[0]!.clearanceMm = clearanceMm;
    }
    doc.routes.zones = [zone({ netId: "b", clearanceMm, outline: rect(0, 0, 64, 40) })];
    const before = fillAllZones(doc);
    expect(computeConnectivity(before).brokenNets).toEqual(["a"]);
    const result = routing.routeConnection(before, first, second, { widthMm: 0.25, clearanceMm });
    expect(result.blockers).toEqual([]);
    const done = routed(before, result);
    expect(done.routes.tracks).toMatchObject([
      { start: p(10, 20), end: p(15, 25), layer: "F.Cu" },
      { start: p(15, 25), end: p(35, 25), layer: "F.Cu" },
    ]);
    const fill = done.routes.zones[0]!.filledPolygons!;
    const edge = 25 + 0.25 / 2 + clearanceMm;
    expect(inside(fill, 25, edge)).toBeFalse();
    expect(inside(fill, 25, edge + 0.00015)).toBeTrue();
    expect(done.routes.zones).toEqual(fillAllZones(done).routes.zones);
    expect(computeConnectivity(done).airwires).toEqual([]);
    expect(runDrc(done).errors).toBe(0);
  },
);

test("a via crosses both ground pours at the requested net clearance", () => {
  const doc = board();
  doc.nets[1]!.clearanceMm = 0.25;
  doc.components[1]!.side = "bottom";
  doc.components[1]!.y = 9;
  doc.components.push(part("G1", 3, 14, "b"), { ...part("G2", 15, 14, "b"), side: "bottom" });
  doc.routes.vias.push(insertLayerSwitchVia(doc, "b", p(9, 14), "F.Cu", "B.Cu"));
  doc.routes.zones = [
    zone({ netId: "b", clearanceMm: 0.25 }),
    zone({ id: "back", netId: "b", layer: "B.Cu", clearanceMm: 0.25 }),
  ];
  const before = fillAllZones(doc);
  expect(computeConnectivity(before).brokenNets).toEqual(["a"]);
  const result = routing.routeConnection(before, first, second, {
    widthMm: 0.25,
    clearanceMm: 0.25,
  });
  expect(result.blockers).toEqual([]);
  const done = routed(before, result);
  expect(done.routes.vias.filter((via) => via.netId === "a")).toHaveLength(1);
  expect(done.routes.zones).toEqual(fillAllZones(done).routes.zones);
  expect(computeConnectivity(done).airwires).toEqual([]);
  expect(runDrc(done).errors).toBe(0);
});

test("a via pair can cross a foreign plane after a verified refill", () => {
  const doc = crossing();
  doc.components.push({ ...part("J3", 9, 12, "b"), side: "bottom" });
  doc.routes.zones = [zone({ id: "ground", layer: "B.Cu", netId: "b" })];
  const before = fillAllZones(doc);
  const result = routing.routeNet(before, "a", { clearanceMm: 0.3 });
  expect(result.blockers).toEqual([]);
  const done = routed(before, result);
  expect(done.routes.vias).toHaveLength(2);
  expect(done.routes.zones).toEqual(fillAllZones(done).routes.zones);
  const paths = done.routes.zones[0]!.filledPolygons!;
  expect(inside(paths, 9, 5)).toBeFalse();
  expect(inside(paths, 9, 12)).toBeTrue();
  expect(runDrc(done).violations).toEqual([]);
});

test("a foreign plane blocks a route whose requested gap exceeds refill spacing", () => {
  const doc = crossing();
  doc.routes.zones = [zone({ id: "ground", layer: "B.Cu", netId: "b" })];
  const result = routing.routeNet(doc, "a", { clearanceMm: 0.5 });
  expect(result.blockers).toContainEqual(
    expect.objectContaining({ layer: "B.Cu", itemIds: ["ground"] }),
  );
  const failed = routed(doc, result);
  expect(failed.routes.tracks).toEqual([]);
  expect(failed.routes.vias).toEqual([]);
  expect(result.connectivity.unroutedCount).toBe(1);
});

test("a newly exposed lower-priority fill must still clear the requested route gap", () => {
  const doc = crossing();
  const ground = zone({ id: "ground", layer: "B.Cu", netId: "b" });
  doc.routes.zones = [ground, { ...ground, id: "shield", priority: 2, clearanceMm: 0.6 }];
  const before = fillAllZones(doc);
  expect(before.routes.zones[0]?.filledPolygons).toEqual([]);
  const result = routing.routeNet(before, "a", { clearanceMm: 0.5 });
  expect(result.blockers).toContainEqual(
    expect.objectContaining({ layer: "B.Cu", itemIds: ["ground"] }),
  );
  expect(result.ops).toEqual([]);
});

test("invalid route requests preserve dirty zones and the input revision", () => {
  const doc = board();
  doc.routes.zones = [zone()];
  for (const result of [
    routing.routeNet(doc, "missing"),
    routing.routeNet(doc, "a", { gridMm: 0 }),
    routing.routeConnection(doc, first, { ...second, number: "9" }),
    routing.ripUp(doc, "missing", { draftRouteIds: [] }),
    routing.routeAll(doc, { netIds: ["a", "missing"] }),
  ]) {
    expect(result.ops).toEqual([]);
    expect(result.blockers.length).toBeGreaterThan(0);
    expect(result.drc.revision).toBe(doc.revision);
    expect(result.connectivity).toEqual(computeConnectivity(doc));
  }
});

test("a plated endpoint can land directly on bottom without an extra via", () => {
  const doc = board();
  doc.footprints["plated"] = { ...footprint(), id: "plated", mount: "tht" };
  const pad = doc.footprints["plated"]!.pads[0]!;
  pad.mount = "tht";
  pad.drillMm = 0.5;
  doc.components[0]!.mount = "tht";
  doc.components[0]!.footprintId = "plated";
  doc.components[1]!.side = "bottom";
  const result = routing.routeNet(doc, "a");
  const done = routed(doc, result);
  expect(done.routes.tracks).toMatchObject([{ layer: "B.Cu" }]);
  expect(done.routes.vias).toEqual([]);
  expect(runDrc(done).violations).toEqual([]);
});

test("autoroute resolves shared USB-C logical aliases without false blockers or duplicate tracks", () => {
  const doc = createEmptyBoard();
  doc.nets.push({ id: "gnd", name: "GND", netClass: "power" });
  const usbc = generateFootprint("usb-c", { pins: "6" });
  const tp = footprint();
  doc.footprints[usbc.id] = usbc;
  doc.footprints[tp.id] = tp;
  doc.components.push(
    {
      id: "J1",
      ref: "J1",
      value: "USB-C-6P",
      footprintId: usbc.id,
      x: 20,
      y: 20,
      side: "top",
      rotDeg: 0,
      mount: usbc.mount,
      locked: false,
      dnp: false,
      pinNets: { B1: "gnd" },
    },
    part("TP1", 10, 24.045, "gnd"),
  );

  // Two aliases of the exact same physical land are already joined
  const sameLand = routing.routeConnection(
    doc,
    { componentId: "J1", number: "A12" },
    { componentId: "J1", number: "B1" },
  );
  expect(sameLand.blockers).toEqual([]);
  expect(sameLand.ops).toEqual([]);

  // Routing by secondary alias B1 connects J1's A12/B1 land to TP1 cleanly
  const viaAlias = routing.routeConnection(
    doc,
    { componentId: "J1", number: "B1" },
    { componentId: "TP1", number: "1" },
  );
  expect(viaAlias.blockers).toEqual([]);
  const done = routed(doc, viaAlias);
  expect(done.routes.tracks.length).toBeGreaterThan(0);
  expect(pinRouting(done).get("J1")?.get("A12")).toBe("Connected");
  expect(pinRouting(done).get("J1")?.get("B1")).toBe("Connected");
  expect(runDrc(done).violations).toEqual([]);

  // routeNet also connects when only the secondary alias is present in pinNets
  const byNet = routing.routeNet(doc, "gnd");
  expect(byNet.blockers).toEqual([]);
  expect(routed(doc, byNet).routes.tracks.length).toBeGreaterThan(0);
});

test("Specctra DSN networkNet emits deduped primary pad names for shared lands and keeps valid repeated pads", () => {
  const doc = createEmptyBoard();
  doc.nets.push({ id: "gnd", name: "GND", netClass: "power" });
  const usbc = generateFootprint("usb-c", { pins: "6" });
  const tp = footprint();
  doc.footprints[usbc.id] = usbc;
  doc.footprints[tp.id] = tp;
  doc.components.push(
    {
      id: "J1",
      ref: "J1",
      value: "USB-C-6P",
      footprintId: usbc.id,
      x: 20,
      y: 20,
      side: "top",
      rotDeg: 0,
      mount: usbc.mount,
      locked: false,
      dnp: false,
      pinNets: { B1: "gnd" },
    },
    part("J2", 10, 20, "gnd"),
  );

  // Secondary-only alias B1 resolves to primary physical land A12
  const dsnB1Only = exportSpecctraDsn(doc);
  expect(dsnB1Only).toContain("(pins J1-A12 J2-1)");
  expect(dsnB1Only).not.toContain("J1-B1");

  // Both aliases A12 + B1 still emit only one J1-A12
  doc.components[0]!.pinNets = { A12: "gnd", B1: "gnd" };
  const dsnBoth = exportSpecctraDsn(doc);
  expect(dsnBoth).toContain("(pins J1-A12 J2-1)");
  expect(dsnBoth).not.toContain("J1-B1");

  // Repeated physical pads sharing pin name S1 stay defined in library and deduped once in networkNet
  doc.components[0]!.pinNets = { A12: "gnd", B1: "gnd", S1: "gnd" };
  const dsnWithShield = exportSpecctraDsn(doc);
  expect(dsnWithShield).toContain("(pins J1-A12 J1-S1 J2-1)");
  expect(dsnWithShield.match(/\(pin "pad_[^"]+" \(rotate 0\) "S1" /g)).toHaveLength(4);
});

test("joinNet gives later legal pairs budget when a closer pad is completely walled off", () => {
  const doc = createEmptyBoard();
  doc.board.outline = {
    start: p(0, 0),
    edges: [p(60, 0), p(60, 60), p(0, 60), p(0, 0)].map((to) => ({ kind: "line", to })),
  };
  doc.nets.push({ id: "a", name: "Net A", netClass: "Default" });
  const tp = footprint();
  doc.footprints[tp.id] = tp;
  doc.components.push(part("J2", 20, 30, "a"), part("J1", 8, 30, "a"), part("J3", 50, 30, "a"));
  // Enclose closer pad J1 completely on all copper layers so (J1, J2) cannot route
  doc.keepouts.push(
    { id: "wall-l", layer: "all-copper", shape: rect(4, 26, 1, 8) },
    { id: "wall-r", layer: "all-copper", shape: rect(11, 26, 1, 8) },
    { id: "wall-b", layer: "all-copper", shape: rect(4, 26, 8, 1) },
    { id: "wall-t", layer: "all-copper", shape: rect(4, 33, 8, 1) },
    // Force J2 -> J3 across F.Cu barrier using two vias and B.Cu
    { id: "top-bar", layer: "F.Cu", shape: rect(34, 0, 2, 60) },
  );

  const result = routing.routeNet(doc, "a");
  const done = routed(doc, result);
  expect(done.routes.vias).toHaveLength(2);
  expect(done.routes.tracks.some((t) => t.layer === "B.Cu")).toBeTrue();
  expect(result.connectivity.unroutedCount).toBe(1);
  expect(result.nets[0]!.groups).toHaveLength(2);
  expect(result.nets[0]!.groups).toContainEqual(
    expect.arrayContaining([
      { componentId: "J2", number: "1" },
      { componentId: "J3", number: "1" },
    ]),
  );
  expect(runDrc(done).violations.filter((v) => v.code !== "unconnected")).toEqual([]);
});

test("routing respects foreign copper art net clearance, skips same-net dark art, and falls back across layers", () => {
  const thtFp: EmbeddedFootprint = {
    ...footprint(),
    id: "tht-tp",
    mount: "tht",
    pads: [
      {
        ...footprint().pads[0]!,
        mount: "tht",
        drillMm: 0.5,
        layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
      },
    ],
  };

  // Foreign F.Cu enig-gold art with 1.5 mm net clearance blocks the F.Cu corridor; THT endpoints fall back to B.Cu
  const foreignDoc = board();
  foreignDoc.footprints[thtFp.id] = thtFp;
  foreignDoc.components = [
    { ...part("J1", 3, 10, "a"), footprintId: thtFp.id, mount: "tht" },
    { ...part("J2", 17, 10, "a"), footprintId: thtFp.id, mount: "tht" },
  ];
  foreignDoc.nets[1]!.clearanceMm = 1.5;
  foreignDoc.art.push({
    id: "gold-foreign",
    side: "top",
    finishRecipe: "enig-gold",
    netId: "b",
    geometry: { kind: "polygon", points: rect(6, 11.2, 8, 7.8) },
  });
  foreignDoc.keepouts.push({ id: "south-block", layer: "F.Cu", shape: rect(6, 0, 8, 8.8) });

  const foreignRes = routing.routeNet(foreignDoc, "a");
  expect(foreignRes.blockers).toEqual([]);
  const foreignDone = routed(foreignDoc, foreignRes);
  expect(foreignDone.routes.tracks.every((t) => t.layer === "B.Cu")).toBeTrue();
  expect(runDrc(foreignDone).violations).toEqual([]);

  // Same-net F.Cu dark enig-gold art is allowed by DRC and does not block F.Cu routing when B.Cu is blocked
  const sameNetDoc = board();
  sameNetDoc.footprints[thtFp.id] = thtFp;
  sameNetDoc.components = [
    { ...part("J1", 3, 10, "a"), footprintId: thtFp.id, mount: "tht" },
    { ...part("J2", 17, 10, "a"), footprintId: thtFp.id, mount: "tht" },
  ];
  sameNetDoc.art.push({
    id: "gold-same",
    side: "top",
    finishRecipe: "enig-gold",
    netId: "a",
    geometry: { kind: "polygon", points: rect(6, 0.5, 8, 19) },
  });
  sameNetDoc.keepouts.push({ id: "back-block", layer: "B.Cu", shape: rect(6, 0, 8, 20) });

  const sameRes = routing.routeNet(sameNetDoc, "a");
  expect(sameRes.blockers).toEqual([]);
  const sameDone = routed(sameNetDoc, sameRes);
  expect(sameDone.routes.tracks.every((t) => t.layer === "F.Cu")).toBeTrue();
  expect(runDrc(sameDone).violations).toEqual([]);
});

test("equal-priority foreign pours reserve the overlap by ID in every fill order", () => {
  const doc = board();
  const winner = zone({ id: "left", outline: rect(1, 1, 9, 10), clearanceMm: 0.6 });
  const other = zone({ id: "right", netId: "b", outline: rect(7, 1, 12, 10) });
  doc.routes.zones = [other, winner];
  const filled = fillAllZones(doc);
  const right = filled.routes.zones[0]!.filledPolygons!;
  expect(inside(right, 9, 7)).toBeFalse();
  expect(inside(right, 10.59, 7)).toBeFalse();
  expect(inside(right, 10.61, 7)).toBeTrue();
  expect(inside(filled.routes.zones[1]!.filledPolygons!, 9, 7)).toBeTrue();
  expect(codes(filled)).not.toContain("clearance");
  expect(fillZone(doc, other)).toEqual(right);
  doc.routes.zones.reverse();
  expect(fillAllZones(doc).routes.zones).toEqual(filled.routes.zones.toReversed());
  const dirty = invalidateZonesForBounds(filled, { minX: 2, minY: 2, maxX: 3, maxY: 3 });
  expect(dirty.routes.zones[0]?.filledPolygons).toBeUndefined();
});

function pourArtwork(doc: BoardDocument) {
  doc.art.push(
    {
      id: "gold",
      side: "top",
      finishRecipe: "enig-gold",
      isolatedCopper: true,
      anchorComponentId: "J1",
      anchorOffset: p(1, 5),
      geometry: { kind: "polygon", points: rect(0, 0, 2, 2) },
    },
    {
      id: "foreign",
      side: "top",
      finishRecipe: "raised-mask",
      netId: "b",
      geometry: { kind: "polygon", points: rect(9, 10, 2, 2) },
    },
    {
      id: "joined",
      side: "top",
      finishRecipe: "enig-gold",
      netId: "a",
      geometry: { kind: "polygon", points: rect(13, 10, 2, 2) },
    },
    {
      id: "isolated",
      side: "top",
      finishRecipe: "raised-mask",
      netId: "a",
      isolatedCopper: true,
      geometry: { kind: "polygon", points: rect(16, 10, 2, 2) },
    },
  );
}

test("pours clear isolated and foreign dark artwork on its face and join intended copper", () => {
  const doc = board();
  doc.nets[1]!.clearanceMm = 0.7;
  doc.routes.zones = [zone(), zone({ id: "back", layer: "B.Cu" })];
  pourArtwork(doc);
  const filled = fillAllZones(doc);
  const front = filled.routes.zones[0]!.filledPolygons!;
  expect(inside(front, 6.29, 11)).toBeFalse();
  expect(inside(front, 6.31, 11)).toBeTrue();
  expect(inside(front, 11.69, 11)).toBeFalse();
  expect(inside(front, 11.71, 11)).toBeTrue();
  expect(inside(front, 14, 11)).toBeTrue();
  expect(inside(front, 17, 11)).toBeFalse();
  expect(inside(filled.routes.zones[1]!.filledPolygons!, 10, 11)).toBeTrue();
  expect(runDrc(filled).violations.filter((v) => v.severity === "error")).toEqual([]);
});

test("the larger net spacing holds around corners even when DRC scans the outer pour first", () => {
  const doc = board();
  doc.nets[1]!.clearanceMm = 0.7;
  doc.routes.zones = [
    zone({ id: "outside" }),
    zone({ id: "inside", netId: "b", outline: rect(9, 10, 2, 2) }),
  ];
  const filled = fillAllZones(doc);
  expect(codes(filled)).not.toContain("clearance");
});

test("an isolated mark cannot short to copper even when it carries the same net ID", () => {
  const doc = board();
  doc.routes.tracks.push({ ...line(), id: "trace" });
  doc.art.push({
    id: "isolated",
    side: "top",
    finishRecipe: "raised-mask",
    netId: "a",
    isolatedCopper: true,
    geometry: { kind: "polygon", points: rect(8, 4, 2, 2) },
  });
  expect(codes(doc)).toContain("art-clearance");
});

test("a shortcut closing two airwires cannot sever an existing ground connection", () => {
  const doc = board();
  doc.components.push(part("mid", 6, 5), part("g1", 9, 2, "b"), part("g2", 9, 9, "b"));
  doc.routes.zones = [zone({ id: "ground", netId: "b", outline: rect(8, 0, 2, 20) })];
  const before = fillAllZones(doc);
  expect(computeConnectivity(before).brokenNets).toEqual(["a"]);
  const done = routed(before, routing.routeConnection(before, first, second));
  expect(computeConnectivity(done).brokenNets).not.toContain("b");
  expect(done.routes.vias).toHaveLength(2);
  expect(runDrc(done).errors).toBe(0);
});

test("DSN protects drilled holes, plated lands and the rounded ends of slots on every copper layer", () => {
  const doc = board();
  doc.stackup.layers = 4;
  doc.board.mountingHoles.push(
    { id: "np", x: 3, y: 9, drillMm: 2, plated: false },
    { id: "pth", x: 17, y: 9, drillMm: 2, plated: true, padMm: 3 },
  );
  doc.board.slots.push({ id: "slot", start: p(7, 8), end: p(11, 12), widthMm: 2, plated: false });
  const dsn = exportSpecctraDsn(doc);
  for (const layer of ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]) {
    expect(dsn).toContain(`(keepout "np" (circle ${layer} 2000 3000 9000))`);
    expect(dsn).toContain(`(keepout "pth" (circle ${layer} 3000 17000 9000))`);
    const slot = dsn.split(`(keepout "slot" (polygon ${layer} 0 `)[1]?.split(")")[0];
    const xy = slot!.split(" ").map(Number);
    const path = xy.flatMap((x, i) => (i % 2 ? [] : [p(x, xy[i + 1]!)]));
    expect(inside([path], 6500, 7500)).toBe(true);
    expect(inside([path], 11500, 12500)).toBe(true);
    expect(inside([path], 11000, 8000)).toBe(false);
  }
});

test("repeated SES vertices import as an applicable connected route", () => {
  const doc = board();
  const ses =
    '(session x (routes (unit mm) (network_out (net "Net A" (wire (path F.Cu 0.25 3 5 3 5 9 5 9 5 15 5 15 5))))))';
  const ops = importSpecctraSes(doc, ses);
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.document.routes.tracks).toHaveLength(2);
  expect(runDrc(result.document)).toMatchObject({ errors: 0, unroutedCount: 0 });
});

test("copper keepouts allow bare drills and slots but block plated lands", () => {
  const doc = board();
  doc.keepouts.push({ id: "K", layer: "all-copper", shape: rect(1, 9, 18, 8) });
  doc.board.mountingHoles.push({ id: "H", x: 4, y: 12, drillMm: 0.1, plated: false });
  doc.board.slots.push({ id: "S", start: p(8, 12), end: p(12, 12), widthMm: 1, plated: false });
  doc.routes.tracks.push(line());
  expect(codes(doc)).toEqual(["drill-size"]);
  Object.assign(doc.board.mountingHoles[0]!, { plated: true, drillMm: 1, padMm: 2 });
  doc.board.slots[0]!.plated = true;
  expect(codes(doc)).toEqual(["keepout", "keepout"]);
});
