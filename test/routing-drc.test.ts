import { expect, test } from "bun:test";

import { FAB_PROFILES, getFabProfile, runDrc, createDrcRunner } from "../src/shared/drc/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { pinRouting } from "../src/shared/pin-routing.ts";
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
        edges: rect(0, 0, 20, 20)
          .slice(1)
          .map((to) => ({ kind: "line", to })),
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
  doc.routes.tracks.push(line(p(3, 5), p(8, 5)));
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
  const ses = `(session "Wave 1" (routes (resolution um 10) (parser (string_quote ")) (network_out (net "Net A" (wire (path F.Cu 2500 30000 50000 80000 50000)) (via "${name}" 80000 50000) (wire (path B.Cu 2500 80000 50000 100000 50000 150000 50000))))))`;
  const ops = importSpecctraSes(doc, ses);
  expect(ops).toHaveLength(4);
  doc.routes.tracks = [];
  for (const op of ops) {
    if (op.op === "add-track") {
      doc.routes.tracks.push(op.track);
    }
    if (op.op === "add-via") {
      doc.routes.vias.push(op.via);
    }
  }
  expect(doc.routes.tracks[0]).toMatchObject({
    start: p(3, 5),
    end: p(8, 5),
    netId: "a",
    widthMm: 0.25,
  });
  expect(doc.routes.vias[0]?.drillMm).toBe(doc.rules.minViaDrillMm);
  expect(runDrc(doc).errors).toBe(0);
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
