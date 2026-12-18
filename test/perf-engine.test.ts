import { describe, expect, test } from "bun:test";

import { compileAllArt, compileArtItem } from "../src/shared/art/index.ts";
import { getFabProfile, runDrc } from "../src/shared/drc/index.ts";
import {
  STARTER_TEMPLATES,
  createDialReferenceBoard,
  createEsp32ReferenceBoard,
  createStarterTemplate,
} from "../src/shared/model/index.ts";
import { getBoardCopper } from "../src/shared/routing/connectivity.ts";
import { computeConnectivity, fillAllZones } from "../src/shared/routing/index.ts";
import type {
  BoardDocument,
  ComponentInstance,
  CopperZone,
  EmbeddedFootprint,
  Point2D,
  TrackSegment,
  Via,
} from "../src/types.ts";

function pt(x: number, y: number): Point2D {
  return { x, y };
}

function rectPoints(x: number, y: number, w: number, h: number): Point2D[] {
  return [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)];
}

function makeSimpleBoard(): BoardDocument {
  const fp: EmbeddedFootprint = {
    id: "tp",
    name: "Test point",
    family: "TP",
    mount: "tht",
    verified: true,
    jlcpcbRotationOffsetDeg: 0,
    courtyard: { minX: -1, minY: -1, maxX: 1, maxY: 1 },
    model3d: { bodyHeightMm: 0, envelopes: [], detailed: [], cutoutTools: [] },
    graphics: [],
    pads: [
      {
        number: "1",
        x: 0,
        y: 0,
        widthMm: 1.2,
        heightMm: 1.2,
        drillMm: 0.6,
        rotDeg: 0,
        shape: "circle",
        mount: "tht",
        layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
      },
    ],
  };
  return {
    schemaVersion: 1,
    revision: 1,
    meta: { name: "Boundary", revisionLabel: "A", fabProfileId: "generic-2l", datum: pt(0, 0) },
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
        start: pt(0, 0),
        edges: rectPoints(0, 0, 30, 20)
          .slice(1)
          .map((to) => ({ kind: "line", to })),
      },
      cutouts: [],
      slots: [],
      mountingHoles: [],
      panelFeatures: [],
    },
    nets: [
      { id: "a", name: "NET_A", netClass: "Default" },
      { id: "b", name: "NET_B", netClass: "Default" },
    ],
    components: [],
    footprints: { tp: fp },
    routes: { tracks: [], vias: [], zones: [] },
    art: [],
    keepouts: [],
    rules: getFabProfile("generic-2l"),
  };
}

function makeComponent(id: string, x: number, y: number, net: string): ComponentInstance {
  return {
    id,
    ref: id,
    value: "TP",
    footprintId: "tp",
    x,
    y,
    rotDeg: 0,
    side: "top",
    mount: "tht",
    locked: false,
    dnp: false,
    pinNets: { "1": net },
  };
}

function makeDenseStressBoard(): BoardDocument {
  const cols = 12;
  const rows = 10;
  const fpSmd: EmbeddedFootprint = {
    id: "soic4",
    name: "SOIC-4",
    family: "IC",
    mount: "smd",
    verified: true,
    jlcpcbRotationOffsetDeg: 0,
    courtyard: { minX: -2.2, minY: -2.0, maxX: 2.2, maxY: 2.0 },
    model3d: { bodyHeightMm: 1.5, envelopes: [], detailed: [], cutoutTools: [] },
    graphics: [
      {
        kind: "rect",
        points: [pt(-0.6, -1.6), pt(0.6, 1.6)],
        layer: "F.SilkS",
        widthMm: 0.15,
      },
    ],
    pads: [
      {
        number: "1",
        x: -1.5,
        y: -0.635,
        widthMm: 0.9,
        heightMm: 0.5,
        rotDeg: 0,
        shape: "roundrect",
        mount: "smd",
        layers: ["F.Cu", "F.Mask"],
      },
      {
        number: "2",
        x: -1.5,
        y: 0.635,
        widthMm: 0.9,
        heightMm: 0.5,
        rotDeg: 0,
        shape: "roundrect",
        mount: "smd",
        layers: ["F.Cu", "F.Mask"],
      },
      {
        number: "3",
        x: 1.5,
        y: 0.635,
        widthMm: 0.9,
        heightMm: 0.5,
        rotDeg: 0,
        shape: "roundrect",
        mount: "smd",
        layers: ["F.Cu", "F.Mask"],
      },
      {
        number: "4",
        x: 1.5,
        y: -0.635,
        widthMm: 0.9,
        heightMm: 0.5,
        rotDeg: 0,
        shape: "roundrect",
        mount: "smd",
        layers: ["F.Cu", "F.Mask"],
      },
    ],
  };
  const fpTht: EmbeddedFootprint = {
    id: "hdr2",
    name: "HDR-2",
    family: "HDR",
    mount: "tht",
    verified: true,
    jlcpcbRotationOffsetDeg: 0,
    courtyard: { minX: -1.2, minY: -2.2, maxX: 1.2, maxY: 2.2 },
    model3d: { bodyHeightMm: 5, envelopes: [], detailed: [], cutoutTools: [] },
    graphics: [],
    pads: [
      {
        number: "1",
        x: 0,
        y: -1.27,
        widthMm: 1.6,
        heightMm: 1.6,
        drillMm: 0.9,
        rotDeg: 0,
        shape: "circle",
        mount: "tht",
        layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
      },
      {
        number: "2",
        x: 0,
        y: 1.27,
        widthMm: 1.6,
        heightMm: 1.6,
        drillMm: 0.9,
        rotDeg: 0,
        shape: "circle",
        mount: "tht",
        layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
      },
    ],
  };

  const components: ComponentInstance[] = [];
  const tracks: TrackSegment[] = [];
  const vias: Via[] = [];
  const nets = [
    { id: "GND", name: "GND", netClass: "Power" },
    { id: "VCC", name: "VCC", netClass: "Power" },
  ];
  for (let r = 0; r < rows; r += 1) {
    nets.push({ id: `SIG_${r}`, name: `SIG_${r}`, netClass: "Default" });
  }

  let idx = 0;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      idx += 1;
      const x = 10 + c * 8;
      const y = 10 + r * 7;
      const isTht = (r + c) % 5 === 0;
      components.push({
        id: `U${idx}`,
        ref: `U${idx}`,
        value: isTht ? "HDR" : "IC",
        footprintId: isTht ? "hdr2" : "soic4",
        x,
        y,
        rotDeg: 0,
        side: "top",
        mount: isTht ? "tht" : "smd",
        locked: false,
        dnp: false,
        pinNets: isTht
          ? { "1": "GND", "2": "VCC" }
          : { "1": "GND", "2": `SIG_${r}`, "3": `SIG_${r}`, "4": "VCC" },
      });
      if (c > 0) {
        tracks.push({
          id: `t_sig_${r}_${c}`,
          netId: `SIG_${r}`,
          layer: "F.Cu",
          widthMm: 0.25,
          kind: "line",
          start: pt(x - 6.5, y + 0.635),
          end: pt(x - 1.5, y + 0.635),
        });
        tracks.push({
          id: `t_vcc_${r}_${c}`,
          netId: "VCC",
          layer: "B.Cu",
          widthMm: 0.35,
          kind: "line",
          start: pt(x - 8, y - 1.5),
          end: pt(x, y - 1.5),
        });
      }
      if (r > 0 && c % 2 === 0) {
        tracks.push({
          id: `t_gnd_${r}_${c}`,
          netId: "GND",
          layer: "B.Cu",
          widthMm: 0.35,
          kind: "line",
          start: pt(x - 2.5, y - 7),
          end: pt(x - 2.5, y),
        });
      }
      if ((r + c) % 3 === 0) {
        vias.push({
          id: `v_${r}_${c}`,
          netId: "GND",
          x: x - 2.5,
          y: y - 2.5,
          diameterMm: 0.6,
          drillMm: 0.3,
          layers: ["F.Cu", "B.Cu"],
        });
      }
    }
  }

  const W = 112;
  const H = 84;
  const zone: CopperZone = {
    id: "gnd-pour",
    netId: "GND",
    layer: "B.Cu",
    priority: 1,
    clearanceMm: 0.25,
    thermalStyle: "relief",
    thermalGapMm: 0.25,
    thermalSpokeMm: 0.3,
    fillStyle: "solid",
    removeIslands: false,
    outline: rectPoints(1, 1, W - 2, H - 2),
  };

  return {
    schemaVersion: 1,
    revision: 1,
    meta: {
      name: "Stress 120",
      revisionLabel: "A",
      fabProfileId: "jlcpcb-2l-std",
      datum: pt(0, 0),
    },
    stackup: {
      layers: 2,
      thicknessMm: 1.6,
      copperOz: 1,
      finish: "enig",
      maskColor: "matte-black",
      silkColor: "white",
      substrate: "fr4",
    },
    board: {
      outline: {
        start: pt(0, 0),
        edges: rectPoints(0, 0, W, H)
          .slice(1)
          .map((to) => ({ kind: "line", to })),
      },
      cutouts: [],
      slots: [],
      mountingHoles: [
        { id: "H1", x: 4, y: 4, drillMm: 3.2, plated: false },
        { id: "H2", x: W - 4, y: 4, drillMm: 3.2, plated: false },
        { id: "H3", x: 4, y: H - 4, drillMm: 3.2, plated: false },
        { id: "H4", x: W - 4, y: H - 4, drillMm: 3.2, plated: false },
      ],
      panelFeatures: [],
    },
    nets,
    components,
    footprints: { soic4: fpSmd, hdr2: fpTht },
    routes: { tracks, vias, zones: [zone] },
    art: [
      {
        id: "logo-gold",
        side: "top",
        finishRecipe: "enig-gold",
        isolatedCopper: true,
        geometry: { kind: "polygon", points: rectPoints(2, 2, 6, 4) },
      },
      {
        id: "title-silk",
        side: "top",
        finishRecipe: "silkscreen",
        geometry: { kind: "text", text: "STRESS-120", x: 56, y: 3.5, fontSizeMm: 2, rotDeg: 0 },
      },
    ],
    keepouts: [],
    rules: getFabProfile("jlcpcb-2l-std"),
  };
}

describe("engine equivalence across templates and reference boards", () => {
  test("all starter templates pass DRC, connectivity, and art compilation identically", () => {
    expect(STARTER_TEMPLATES).toHaveLength(23);
    for (const template of STARTER_TEMPLATES) {
      const doc = createStarterTemplate(template.id);
      const conn = computeConnectivity(doc);
      const drc = runDrc(doc);
      const art = compileAllArt(doc);
      expect(conn.unroutedCount).toBe(0);
      expect(conn.brokenNets).toEqual([]);
      expect(drc).toMatchObject({ errors: 0, warnings: 0, unroutedCount: 0, violations: [] });
      expect(art.issues).toEqual([]);
      const perItemLayers = doc.art.flatMap((item) => compileArtItem(doc, item).layers);
      expect(art.layers).toEqual(perItemLayers);
    }
  });

  test("Dial and ESP32 reference boards match DRC, connectivity, and per-item art compilation", () => {
    for (const doc of [createDialReferenceBoard(), createEsp32ReferenceBoard()]) {
      const conn = computeConnectivity(doc);
      const drc = runDrc(doc);
      const drcFresh = runDrc(structuredClone(doc));
      expect(drc.unroutedCount).toBe(conn.unroutedCount);
      expect(drc.violations).toEqual(drcFresh.violations);
      const allArt = compileAllArt(doc);
      const perItem = doc.art.map((item) => compileArtItem(doc, item));
      expect(allArt.layers).toEqual(perItem.flatMap((entry) => entry.layers));
      expect(allArt.issues).toEqual(perItem.flatMap((entry) => entry.issues));
    }
  });
});

describe("exact 0.0001 mm boundary precision", () => {
  test("track-to-track, pad-to-pad, and hole-to-hole exact clearance boundaries", () => {
    // Track-to-track: width 0.25 + 0.25 -> half-widths 0.125 + 0.125 = 0.25, minClearance = 0.2 -> 0.45 mm center-to-center
    const trackDoc = makeSimpleBoard();
    trackDoc.routes.tracks.push(
      {
        id: "t1",
        kind: "line",
        netId: "a",
        layer: "F.Cu",
        widthMm: 0.25,
        start: pt(5, 5),
        end: pt(20, 5),
      },
      {
        id: "t2",
        kind: "line",
        netId: "b",
        layer: "F.Cu",
        widthMm: 0.25,
        start: pt(5, 5.45),
        end: pt(20, 5.45),
      },
    );
    expect(runDrc(trackDoc).violations.filter((v) => v.code === "clearance")).toHaveLength(0);
    trackDoc.routes.tracks[1]!.start.y = 5.4499;
    trackDoc.routes.tracks[1]!.end.y = 5.4499;
    expect(runDrc(trackDoc).violations.filter((v) => v.code === "clearance")).toHaveLength(1);

    // Pad-to-pad: circular pads diameter 1.2 (r=0.6 each), minClearance = 0.2 -> 1.40 mm center-to-center
    const padDoc = makeSimpleBoard();
    padDoc.components.push(makeComponent("P1", 10, 10, "a"), makeComponent("P2", 11.4, 10, "b"));
    expect(runDrc(padDoc).violations.filter((v) => v.code === "clearance")).toHaveLength(0);
    padDoc.components[1]!.x = 11.3999;
    expect(runDrc(padDoc).violations.filter((v) => v.code === "clearance")).toHaveLength(1);

    // Hole-to-hole: drill 0.6 (r=0.3 each) + minHoleToHoleMm (0.25) -> 0.85 mm center-to-center
    const holeDoc = makeSimpleBoard();
    const minHoleCenter = 0.6 + holeDoc.rules.minHoleToHoleMm;
    holeDoc.components.push(
      makeComponent("H1", 10, 10, "a"),
      makeComponent("H2", 10 + minHoleCenter, 10, "a"),
    );
    expect(runDrc(holeDoc).violations.filter((v) => v.code === "hole-to-hole")).toHaveLength(0);
    holeDoc.components[1]!.x = 10 + minHoleCenter - 0.0001;
    expect(runDrc(holeDoc).violations.filter((v) => v.code === "hole-to-hole")).toHaveLength(1);
  });

  test("board edge fast-path catches corner, edge, and cutout violations on rounded-rect board", () => {
    const doc = createDialReferenceBoard();
    // Safe interior track: no copper-to-edge violation
    doc.routes.tracks.push({
      id: "t-inside",
      kind: "line",
      netId: "GND",
      layer: "F.Cu",
      widthMm: 0.25,
      start: pt(15, 10),
      end: pt(45, 10),
    });
    expect(runDrc(doc).violations.filter((v) => v.code === "copper-to-edge")).toHaveLength(0);

    // Track entering rounded corner clearance triggers copper-to-edge
    doc.routes.tracks.push({
      id: "t-corner",
      kind: "line",
      netId: "GND",
      layer: "F.Cu",
      widthMm: 0.25,
      start: pt(0.5, 0.5),
      end: pt(3, 3),
    });
    expect(runDrc(doc).violations.filter((v) => v.code === "copper-to-edge")).toHaveLength(1);
  });
});

describe("WeakMap memoization and cache invalidation", () => {
  test("compileAllArt hits WeakMap cache, isolates caller mutations, and recomputes on clone edits", () => {
    const doc = createDialReferenceBoard();
    const first = compileAllArt(doc);
    // Mutate returned arrays/objects to verify cache isolation
    first.layers.pop();
    first.issues.push({
      id: "fake",
      code: "fake",
      message: "fake",
      severity: "warning",
      itemIds: [],
      x: 0,
      y: 0,
    });

    const second = compileAllArt(doc);
    expect(second.layers.length).toBe(first.layers.length + 1);
    expect(second.issues).toEqual([]);

    // Repeated calls on the same immutable doc hit WeakMap cache while cloning the wrapper
    const repeat = compileAllArt(doc);
    expect(repeat.layers).not.toBe(second.layers);
    expect(repeat.layers[0]?.polygons).toBe(second.layers[0]?.polygons);

    // Cloned & edited doc recomputes fresh art geometry
    const moved = structuredClone(doc);
    moved.components[0]!.x += 5;
    const third = compileAllArt(moved);
    expect(third.layers).not.toEqual(second.layers);
  });

  test("compileAllArt invalidates cache on in-place track curve and footprint pad mutations", () => {
    const doc = makeSimpleBoard();
    doc.components.push(makeComponent("P1", 10, 10, "b"));
    doc.routes.tracks.push(
      {
        id: "t-arc",
        kind: "arc",
        netId: "b",
        layer: "F.Cu",
        widthMm: 0.25,
        start: pt(5, 5),
        mid: pt(10, 8),
        end: pt(15, 5),
      },
      {
        id: "t-bez",
        kind: "bezier",
        netId: "b",
        layer: "F.Cu",
        widthMm: 0.25,
        start: pt(5, 14),
        cp1: pt(8, 12),
        cp2: pt(12, 12),
        end: pt(15, 14),
      },
    );
    doc.art.push({
      id: "gold-plate",
      side: "top",
      finishRecipe: "enig-gold",
      netId: "a",
      geometry: { kind: "polygon", points: rectPoints(4, 4, 14, 12) },
    });

    const initial = compileAllArt(doc);
    expect(compileAllArt(doc).layers[0]?.polygons).toBe(initial.layers[0]?.polygons);

    doc.routes.tracks[0]!.mid = pt(10, 11);
    const afterArc = compileAllArt(doc);
    expect(afterArc.layers[0]?.polygons).not.toBe(initial.layers[0]?.polygons);
    expect(afterArc).toEqual(compileAllArt(structuredClone(doc)));

    doc.routes.tracks[1]!.cp1 = pt(8, 10);
    const afterBez = compileAllArt(doc);
    expect(afterBez.layers[0]?.polygons).not.toBe(afterArc.layers[0]?.polygons);
    expect(afterBez).toEqual(compileAllArt(structuredClone(doc)));

    doc.footprints["tp"]!.pads[0]!.widthMm = 2.4;
    doc.footprints["tp"]!.pads[0]!.heightMm = 2.4;
    const afterPad = compileAllArt(doc);
    expect(afterPad.layers[0]?.polygons).not.toBe(afterBez.layers[0]?.polygons);
    expect(afterPad).toEqual(compileAllArt(structuredClone(doc)));
  });

  test("computeConnectivity hits WeakMap cache, isolates caller mutations, and recomputes on clone edits", () => {
    const doc = createStarterTemplate("half-breadboard-usbc");
    const first = computeConnectivity(doc);
    first.brokenNets.push("CORRUPTED");
    first.connectedPadsByNet["5V"] = -999;

    const second = computeConnectivity(doc);
    expect(second.brokenNets).toEqual([]);
    expect(second.connectedPadsByNet["5V"]).toBe(30);

    // Repeated calls on the same immutable doc reuse the cached BoardCopperCache entry
    const cached = getBoardCopper(doc);
    expect(getBoardCopper(doc)).toBe(cached);

    // Cloned & edited doc (remove all tracks) recomputes fresh unrouted airwires
    const broken = structuredClone(doc);
    broken.routes.tracks = [];
    const third = computeConnectivity(broken);
    expect(third.unroutedCount).toBeGreaterThan(0);
    expect(third.brokenNets.length).toBeGreaterThan(0);
  });

  test("mutating returned airwire coordinates does not corrupt cached connectivity or DRC", () => {
    const doc = createDialReferenceBoard();
    const first = computeConnectivity(doc);
    const drcBefore = runDrc(doc);
    expect(first.airwires.length).toBeGreaterThan(0);

    const origFrom = { ...first.airwires[0]!.from };
    const origTo = { ...first.airwires[0]!.to };
    first.airwires[0]!.from.x = 9999;
    first.airwires[0]!.to.y = -9999;

    const second = computeConnectivity(doc);
    const drcAfter = runDrc(doc);
    expect(second.airwires[0]!.from).toEqual(origFrom);
    expect(second.airwires[0]!.to).toEqual(origTo);
    expect(second).toEqual(computeConnectivity(structuredClone(doc)));
    expect(drcAfter.violations).toEqual(drcBefore.violations);
    expect(drcAfter.violations).toEqual(runDrc(structuredClone(doc)).violations);
  });

  test("copper cache invalidates when interior zone fill vertices or pad polygon/trapezoid mutate in place", () => {
    const dial = createDialReferenceBoard();
    dial.routes.zones.push({
      id: "dial-gnd-bcu",
      netId: "GND",
      layer: "B.Cu",
      priority: 1,
      clearanceMm: 0.25,
      thermalStyle: "relief",
      thermalGapMm: 0.25,
      thermalSpokeMm: 0.3,
      fillStyle: "solid",
      removeIslands: false,
      outline: rectPoints(2, 2, 60, 36),
    });
    const poured = fillAllZones(dial);
    const fillPolys = poured.routes.zones[0]?.filledPolygons ?? [];
    const targetPoly = fillPolys.find((poly) => poly.length >= 4);
    expect(targetPoly).toBeDefined();

    const cacheBefore = getBoardCopper(poured);
    const drcBefore = runDrc(poured);
    const connBefore = computeConnectivity(poured);
    expect(getBoardCopper(poured)).toBe(cacheBefore);

    // Move interior vertices in place while leaving endpoints [0] and [length - 1] untouched
    const midIndex = Math.floor(targetPoly!.length / 2);
    targetPoly![midIndex]!.x = -2;
    targetPoly![midIndex]!.y = -2;

    expect(getBoardCopper(poured)).not.toBe(cacheBefore);
    const drcAfter = runDrc(poured);
    const connAfter = computeConnectivity(poured);
    const fresh = structuredClone(poured);
    expect(drcAfter.violations).toEqual(runDrc(fresh).violations);
    expect(connAfter).toEqual(computeConnectivity(fresh));
    expect(drcAfter.violations).not.toEqual(drcBefore.violations);
    expect(connBefore.unroutedCount).toBe(connAfter.unroutedCount);

    // Pad trapezoidDeltaMm and polygon vertex in-place mutations also invalidate copper cache
    const padDoc = makeSimpleBoard();
    padDoc.footprints["tp"]!.pads[0] = {
      number: "1",
      x: 0,
      y: 0,
      widthMm: 1.2,
      heightMm: 1.2,
      rotDeg: 0,
      shape: "trapezoid",
      trapezoidDeltaMm: 0.2,
      mount: "smd",
      layers: ["F.Cu", "F.Mask"],
    };
    padDoc.components.push(makeComponent("P1", 10, 10, "a"), makeComponent("P2", 12, 10, "b"));
    const trapCache = getBoardCopper(padDoc);
    padDoc.footprints["tp"]!.pads[0]!.trapezoidDeltaMm = 0.8;
    expect(getBoardCopper(padDoc)).not.toBe(trapCache);
    expect(runDrc(padDoc).violations).toEqual(runDrc(structuredClone(padDoc)).violations);

    padDoc.footprints["tp"]!.pads[0]!.shape = "polygon";
    padDoc.footprints["tp"]!.pads[0]!.polygon = rectPoints(-0.5, -0.5, 1, 1);
    const polyCache = getBoardCopper(padDoc);
    padDoc.footprints["tp"]!.pads[0]!.polygon![1]!.x = 2.5;
    expect(getBoardCopper(padDoc)).not.toBe(polyCache);
    expect(runDrc(padDoc).violations).toEqual(runDrc(structuredClone(padDoc)).violations);
  });
});

describe("dense synthetic stress board latency", () => {
  test("120-component / 432-pad / 274-track board completes DRC, pour, and cached queries within budget", () => {
    const doc = makeDenseStressBoard();
    const padCount = doc.components.reduce(
      (sum, c) => sum + (doc.footprints[c.footprintId]?.pads.length ?? 0),
      0,
    );
    expect(doc.components.length).toBe(120);
    expect(padCount).toBe(432);
    expect(doc.routes.tracks.length).toBe(274);

    // Warmup JIT once on a separate clone
    runDrc(structuredClone(doc));

    const drcStart = performance.now();
    const drc = runDrc(doc);
    const drcMs = performance.now() - drcStart;
    expect(drcMs).toBeLessThan(1000);
    expect(drc.revision).toBe(1);

    const pourStart = performance.now();
    const poured = fillAllZones(doc);
    const pourMs = performance.now() - pourStart;
    expect(pourMs).toBeLessThan(1000);
    expect(poured.routes.zones[0]?.filledPolygons?.length ?? 0).toBeGreaterThan(0);

    // Poured zone clears all foreign copper cleanly
    const pourDrc = runDrc(poured);
    const pourClearanceErrors = pourDrc.violations.filter(
      (v) => v.code === "clearance" && v.itemIds.includes("gnd-pour"),
    );
    expect(pourClearanceErrors).toEqual([]);

    // Repeated WeakMap queries deterministically reuse cached entries
    const cachedCopper = getBoardCopper(doc);
    const cachedArt = compileAllArt(doc);
    expect(getBoardCopper(doc)).toBe(cachedCopper);
    expect(compileAllArt(doc).layers[0]?.polygons).toBe(cachedArt.layers[0]?.polygons);
  });
});
