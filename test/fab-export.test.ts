import { expect, test } from "bun:test";

import { unzipSync } from "fflate";

import {
  buildFabPackage,
  inspectFabZip,
  emitDxf,
  emitSvg,
  parseGerber,
  emitGerberLayers,
} from "../src/shared/export/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  polygonArea,
  createComponent,
  createEmptyBoard,
  createDeviceComponent,
} from "../src/shared/model/index.ts";
import type { BoardDocument, EmbeddedFootprint, ComponentInstance, Point2D } from "../src/types.ts";

function p(x: number, y: number): Point2D {
  return { x, y };
}

function dialPads(encoder: boolean): EmbeddedFootprint["pads"] {
  return encoder
    ? []
    : [
        {
          number: "1",
          x: 1,
          y: 0,
          widthMm: 1,
          heightMm: 1.5,
          rotDeg: 0,
          shape: "roundrect",
          mount: "smd",
          layers: ["F.Cu", "F.Paste", "F.Mask"],
        },
      ];
}

function dialModel(encoder: boolean): EmbeddedFootprint["model3d"] {
  const body = {
    kind: "box",
    x: 0,
    y: 0,
    z: 0,
    dx: encoder ? 12 : 3,
    dy: encoder ? 12 : 2,
    dz: encoder ? 7 : 1,
    color: "#666666",
  } as const;
  const shaft = {
    kind: "cylinder",
    x: 0,
    y: 0,
    z: 7,
    radiusMm: 3,
    heightMm: 12,
    color: "#b9c1c8",
  } as const;
  const parts = encoder ? [body, shaft] : [body];
  return {
    bodyHeightMm: encoder ? 19 : body.dz,
    envelopes: parts,
    detailed: parts,
    cutoutTools: encoder
      ? [
          {
            kind: "cutout-cylinder",
            x: 0,
            y: 0,
            z: 7,
            radiusMm: 3,
            heightMm: 12,
            clearanceMm: 0.3,
          },
        ]
      : [],
  };
}

function footprint(name: string, encoder: boolean): EmbeddedFootprint {
  return {
    id: name,
    name,
    family: name,
    verified: true,
    mount: encoder ? "tht" : "smd",
    jlcpcbRotationOffsetDeg: 0,
    courtyard: { minX: -2, minY: -1, maxX: 2, maxY: 1 },
    graphics: [],
    pads: dialPads(encoder),
    model3d: dialModel(encoder),
  };
}

function part(ref: string, fp: EmbeddedFootprint, x: number): ComponentInstance {
  return {
    id: ref,
    ref,
    value: ref === "U1" ? 'IC, "test"' : fp.name,
    footprintId: fp.id,
    x,
    y: 20,
    rotDeg: x === 32 ? 0 : 90,
    side: x === 32 ? "top" : "bottom",
    mount: fp.mount,
    locked: false,
    dnp: ref === "U2",
    pinNets: { "1": "gnd" },
  };
}

function dialBoard(): BoardDocument["board"] {
  const s = 4 - Math.SQRT2 * 2;
  return {
    outline: {
      start: p(4, 0),
      edges: [
        { kind: "line", to: p(60, 0) },
        { kind: "arc", mid: p(64 - s, s), to: p(64, 4) },
        { kind: "line", to: p(64, 36) },
        { kind: "arc", mid: p(64 - s, 40 - s), to: p(60, 40) },
        { kind: "line", to: p(4, 40) },
        { kind: "arc", mid: p(s, 40 - s), to: p(0, 36) },
        { kind: "line", to: p(0, 4) },
        { kind: "arc", mid: p(s, s), to: p(4, 0) },
      ],
    },
    mountingHoles: [
      { id: "a", x: 5, y: 35, drillMm: 3, plated: false },
      { id: "b", x: 59, y: 5, drillMm: 3, plated: false },
    ],
    slots: [{ id: "slot", start: p(43.6, 35), end: p(50, 35), widthMm: 1.6, plated: false }],
    cutouts: [],
    panelFeatures: [],
  };
}

function dialRules(): BoardDocument["rules"] {
  return {
    profileId: "jlcpcb-2l-std",
    qualified: "experimental",
    effectiveDate: "2026-01-01",
    minTrackWidthMm: 0.1,
    minClearanceMm: 0.1,
    minViaDiameterMm: 0.5,
    minViaDrillMm: 0.3,
    minAnnularRingMm: 0.1,
    minHoleDiameterMm: 0.3,
    minHoleToHoleMm: 0.2,
    minCopperToEdgeMm: 0.3,
    minMaskSliverMm: 0.1,
    minSilkWidthMm: 0.15,
    minSilkToPadMm: 0.1,
    autoClipSilk: false,
  };
}

function dialArt(): BoardDocument["art"] {
  return [
    {
      id: "led",
      side: "top",
      finishRecipe: "light-window",
      geometry: { kind: "polygon", points: [p(15, 5), p(19, 5), p(19, 9), p(15, 9)] },
    },
    {
      id: "scale",
      side: "top",
      finishRecipe: "silkscreen",
      anchorComponentId: "ENC1",
      geometry: {
        kind: "radial-ticks",
        cx: 32,
        cy: 20,
        innerRadiusMm: 12,
        outerRadiusMm: 13,
        count: 41,
        startAngleDeg: -60,
        endAngleDeg: 240,
        majorEvery: 5,
        majorLengthMm: 2.5,
        strokeWidthMm: 0.28,
      },
    },
    {
      id: "bar",
      side: "top",
      finishRecipe: "enig-gold",
      isolatedCopper: true,
      geometry: { kind: "polygon", points: [p(27, 5), p(37, 5), p(37, 6), p(27, 6)] },
    },
  ];
}

export function dial(): BoardDocument {
  const ec = footprint("EC11", true);
  const ic = footprint("SOT-23", false);
  return {
    schemaVersion: 1,
    revision: 0,
    meta: { name: "Dial", revisionLabel: "A", fabProfileId: "jlcpcb-2l-std", datum: p(0, 0) },
    stackup: {
      layers: 2,
      thicknessMm: 1.6,
      copperOz: 1,
      finish: "enig",
      maskColor: "matte-black",
      silkColor: "white",
      substrate: "fr4",
    },
    board: dialBoard(),
    components: [part("ENC1", ec, 32), part("U1", ic, 10), part("U2", ic, 50)],
    footprints: { [ec.id]: ec, [ic.id]: ic },
    nets: [{ id: "gnd", name: "GND", netClass: "default" }],
    keepouts: [],
    routes: { tracks: [], vias: [], zones: [] },
    art: dialArt(),
    rules: dialRules(),
  };
}

export function component(doc: BoardDocument, ref: string) {
  const c = doc.components.find((part) => part.ref === ref);
  if (!c) {
    throw new Error(`Missing ${ref}`);
  }
  return c;
}

const decoder = new TextDecoder();

test("Dial X2 profile, mask and drills share a mechanical datum", () => {
  const { zipBytes, files, report } = buildFabPackage(dial(), {
    target: "jlcpcb",
    drcErrors: 0,
    includeKicadPcb: true,
    includeIpc356: true,
  });
  const inspection = inspectFabZip(zipBytes);
  const outline = inspection.layers["Dial.GKO"];
  expect(outline?.bbox).toEqual({ minX: 0, minY: 0, maxX: 64, maxY: 40 });
  expect(outline?.arcs).toHaveLength(4);
  expect(inspection.layers["Dial.GTO"]?.regions).toHaveLength(41);
  expect(inspection.drills["Dial-NPTH.drl"]?.holes).toEqual([
    { x: 5, y: 35, diameterMm: 3 },
    { x: 59, y: 5, diameterMm: 3 },
  ]);
  expect(inspection.drills["Dial-NPTH.drl"]?.slots[0]).toMatchObject({
    start: p(43.6, 35),
    end: p(50, 35),
    widthMm: 1.6,
  });
  expect(inspection.layers["Dial.GBL"]?.flashes[0]).toMatchObject(p(10, 19));
  expect(inspection.layers["Dial.GTL"]?.regions[0]?.polarity).toBe("clear");
  expect(inspection.layers["Dial.GTS"]?.regions[0]?.polarity).toBe("dark");
  expect(decoder.decode(files["Dial.GBL"])).toContain("%AM");
  expect(decoder.decode(files["Dial.kicad_pcb"])).toContain("(gr_arc");
  expect(decoder.decode(files["Dial.ipc"])).toContain("327GND");
  expect(report.excludedDnp).toEqual(["U2"]);
});

test("JLCPCB csv escaping and CCW package offset with explicit override", () => {
  const doc = dial();
  const fp = doc.footprints["SOT-23"];
  if (!fp) {
    throw new Error("Missing SOT-23");
  }
  fp.jlcpcbRotationOffsetDeg = 180;
  const { files } = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const bom = decoder.decode(files["bom-jlcpcb.csv"]);
  expect(bom).toStartWith("Comment,Designator,Footprint,LCSC Part #");
  expect(bom).toContain('"IC, ""test"""');
  expect(bom).not.toContain("U2");
  const cpl = decoder.decode(files["cpl-jlcpcb.csv"]);
  expect(cpl).toStartWith("Designator,Mid X,Mid Y,Layer,Rotation");
  expect(cpl).toContain("U1,10.000mm,20.000mm,Bottom,90");
  component(doc, "U1").jlcpcbRotationOverrideDeg = -45;
  const result = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  expect(decoder.decode(result.files["cpl-jlcpcb.csv"])).toContain("Bottom,225");
});

test("PCBWay separates through hole assembly", () => {
  const { files } = buildFabPackage(dial(), { target: "pcbway", drcErrors: 0 });
  expect(decoder.decode(files["bom-pcbway.csv"])).toStartWith(
    "Item #,Qty,Designator,Manufacturer,Mfg Part #,Package,Type",
  );
  const csv = decoder.decode(files["cpl-pcbway.csv"]);
  expect(csv).toStartWith("Designator,Mid X,Mid Y,Layer,Rotation");
  expect(csv).toContain("U1");
  expect(csv).not.toContain("ENC1");
  expect(decoder.decode(files["tht-pcbway.csv"])).toContain("ENC1");
});

test("preflight and independent enclosure outlines", () => {
  const doc = dial();
  expect(emitDxf(doc)).toContain("ARC");
  expect(emitSvg(doc)).toContain("A4 4");
  expect(() => buildFabPackage(doc, { target: "generic", drcErrors: 1 })).toThrow(/DRC/);
  expect(
    buildFabPackage(doc, { target: "generic", drcErrors: 1, allowDrcOverride: true }).report
      .warnings.length,
  ).toBeGreaterThan(0);
  component(doc, "U1").ref = "enc1";
  expect(() => buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 })).toThrow(/collision/i);
});

test("four-layer copper, native clockwise trace and custom art", () => {
  const doc = dial();
  doc.stackup.layers = 4;
  doc.routes.tracks.push({
    id: "t",
    netId: "gnd",
    layer: "In1.Cu",
    widthMm: 0.2,
    kind: "arc",
    start: p(5, 10),
    mid: p(10, 15),
    end: p(15, 10),
  });
  const layers = emitGerberLayers(doc, {
    artLayers: [{ layer: "F.Cu", polarity: "dark", points: [p(0, 1), p(1, 1), p(1, 2)] }],
  });
  expect(parseGerber(layers["Dial.G1"] ?? "").arcs[0]).toMatchObject({
    center: p(10, 10),
    clockwise: true,
  });
  expect(parseGerber(layers["Dial.GTL"] ?? "").regions[0]?.polarity).toBe("dark");
});

function mixedDrills(doc: BoardDocument) {
  const encoder = doc.footprints["EC11"];
  if (!encoder) {
    throw new Error("Missing EC11");
  }
  encoder.pads.push({
    number: "1",
    x: 2,
    y: 0,
    rotDeg: 90,
    widthMm: 3,
    heightMm: 1.6,
    mount: "tht",
    layers: ["F.Cu", "B.Cu"],
    shape: "oval",
    drillMm: 0.8,
    slotLengthMm: 2,
  });
  doc.routes.vias.push({
    id: "v",
    netId: "gnd",
    x: 28,
    y: 21,
    diameterMm: 0.6,
    drillMm: 0.3,
    layers: ["F.Cu", "B.Cu"],
  });
  doc.board.panelFeatures.push({
    id: "tab",
    kind: "mouse-bite",
    x: 6,
    y: 3,
    widthMm: 4,
    heightMm: 1,
    rotDeg: 90,
    holeCount: 3,
    holePitchMm: 1,
    holeDiameterMm: 0.4,
  });
}

test("PCBWay reader registers rotated macros, plated slots, vias and mouse bites", () => {
  const doc = dial();
  mixedDrills(doc);
  const { zipBytes, files } = buildFabPackage(doc, {
    target: "pcbway",
    drcErrors: 0,
    includeKicadPcb: true,
  });
  const { layers, drills, slotCount, padCount } = inspectFabZip(zipBytes);
  expect(slotCount).toBe(2);
  expect(drills["Dial-PTH.drl"]?.slots[0]).toMatchObject({
    center: p(34, 20),
    start: p(34, 19.4),
    end: p(34, 20.6),
  });
  expect(drills["Dial-PTH.drl"]?.holes).toEqual([{ x: 28, y: 21, diameterMm: 0.3 }]);
  expect(drills["Dial-NPTH.drl"]?.holes.slice(2).map((h) => h.y)).toEqual([2, 3, 4]);
  expect(layers["Dial.GBP"]?.bbox).toEqual({ minX: 9.25, maxX: 50.75, minY: 18.5, maxY: 19.5 });
  expect(padCount).toBe(3);
  expect(decoder.decode(files["Dial.kicad_pcb"])).toContain('(net 1 "GND"))');
});

test("ENIG artwork preserves an interior void with a retraced cut-in on both layers", () => {
  const doc = dial();
  const points = [p(20, 5), p(30, 5), p(30, 10), p(20, 10)];
  const holes = [[p(22, 6), p(22, 8), p(25, 8), p(25, 6)]];
  doc.art = [
    {
      id: "gold",
      side: "top",
      finishRecipe: "enig-gold",
      isolatedCopper: true,
      geometry: { kind: "polygon", points, holes },
    },
  ];
  const { layers } = inspectFabZip(
    buildFabPackage(doc, { target: "generic", drcErrors: 0 }).zipBytes,
  );
  for (const name of ["Dial.GTL", "Dial.GTS"]) {
    const contours = layers[name]?.regions[0]?.contours;
    expect(contours).toHaveLength(1);
    expect(contours?.[0]?.filter((v) => v.x === 22 && v.y === 6)).toHaveLength(2);
  }

  expect(layers["Dial.GTP"]?.regions).toHaveLength(0);
});

function voidBoard() {
  const doc = dial();
  doc.stackup.layers = 4;
  const outline = [p(6, 5), p(12, 5), p(12, 13), p(6, 13)];
  const hole = [p(8, 7), p(8, 10), p(10, 10), p(10, 7)];
  doc.routes.zones.push({
    id: "g",
    layer: "In2.Cu",
    netId: "gnd",
    outline,
    priority: 1,
    thermalStyle: "solid",
    thermalGapMm: 0.2,
    thermalSpokeMm: 0.2,
    removeIslands: true,
    clearanceMm: 0.2,
    fillStyle: "solid",
    filledPolygons: [outline, hole],
  });
  doc.art = [
    {
      id: "relief",
      finishRecipe: "raised-mask",
      side: "top",
      geometry: { kind: "polygon", points: outline },
    },
    {
      id: "matte",
      finishRecipe: "matte-substrate",
      side: "top",
      geometry: { kind: "polygon", points: hole },
    },
  ];
  return doc;
}

test("four-layer zone voids and mask relief preserve the intended copper", () => {
  const { layers } = inspectFabZip(
    buildFabPackage(voidBoard(), { target: "generic", drcErrors: 0 }).zipBytes,
  );
  expect(layers["Dial.GTL"]?.regions.map((r) => r.polarity)).toEqual(["dark", "clear"]);
  expect(layers["Dial.GTS"]?.regions.filter((r) => r.polarity === "dark")).toHaveLength(0);
  const inner = layers["Dial.G2"]?.regions;
  expect(inner).toHaveLength(1);
  expect(inner?.[0]?.contours[0]).toContainEqual(p(8, 7));
});

test("linked dial scale follows the encoder while milled art stays in the enclosure sketch", () => {
  const doc = dial();
  const before = parseGerber(emitGerberLayers(doc)["Dial.GTO"] ?? "").bbox;
  component(doc, "ENC1").x = 35;
  doc.art.push({
    id: "port",
    side: "top",
    finishRecipe: "cutout",
    geometry: { kind: "polygon", points: [p(21, 3), p(24, 3), p(24, 6), p(21, 6)] },
  });
  const { layers } = inspectFabZip(
    buildFabPackage(doc, { target: "generic", drcErrors: 0 }).zipBytes,
  );
  expect(layers["Dial.GTO"]?.bbox.maxX).toBeCloseTo(before.maxX + 3, 4);
  expect(layers["Dial.GKO"]?.draws.map((d) => d.start)).toContainEqual(p(21, 3));
  expect(emitSvg(doc)).toMatch(/[ML]21 3/u);
});

test("an invalidated pour must be refilled before exporting even with DRC override", () => {
  const doc = voidBoard();
  const zone = doc.routes.zones[0];
  if (!zone) {
    throw new Error("Missing zone");
  }
  delete zone.filledPolygons;
  expect(() =>
    buildFabPackage(doc, { target: "pcbway", drcErrors: 1, allowDrcOverride: true }),
  ).toThrow(/refill.*g/i);
  zone.filledPolygons = [];
  const { zipBytes } = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  expect(inspectFabZip(zipBytes).layers["Dial.G2"]?.regions).toHaveLength(0);
});

test("two-layer export cannot discard routed inner copper", () => {
  const doc = voidBoard();
  doc.stackup.layers = 2;
  expect(() => buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 })).toThrow(/In2.Cu/);
});

test("DRC override cannot drop an inner footprint graphic on a two-layer board", () => {
  const doc = dial();
  const fp = doc.footprints[doc.components[0]!.footprintId]!;
  fp.graphics.push({ kind: "line", layer: "In1.Cu", widthMm: 0.2, points: [p(0, 0), p(1, 0)] });
  expect(() =>
    buildFabPackage(doc, {
      target: "generic",
      drcErrors: 1,
      allowDrcOverride: true,
    }),
  ).toThrow(/In1.Cu/);
});

test("a blind via cannot silently become a plated through drill", () => {
  const doc = voidBoard();
  mixedDrills(doc);
  const via = doc.routes.vias[0];
  if (!via) {
    throw new Error("Missing via");
  }
  via.layers = ["F.Cu", "In1.Cu"];
  expect(() => buildFabPackage(doc, { target: "pcbway", drcErrors: 0 })).toThrow(/via.*v/i);
});

test("a through pad without a drill cannot ship as a solid copper land", () => {
  const doc = dial();
  mixedDrills(doc);
  const pad = doc.footprints["EC11"]?.pads[0];
  if (!pad) {
    throw new Error("Missing through pad");
  }
  delete pad.drillMm;
  expect(() => buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 })).toThrow(/drill.*ENC1/i);
});

test("plating and decimal millimetres survive extraction without drill filename hints", () => {
  const doc = dial();
  mixedDrills(doc);
  const c = component(doc, "ENC1");
  c.rotDeg = 45;
  c.side = "bottom";
  const { zipBytes } = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const files = unzipSync(zipBytes);
  const plated = decoder.decode(files["Dial-PTH.drl"]);
  const nonPlated = decoder.decode(files["Dial-NPTH.drl"]);
  expect(plated).toContain(";TYPE=PLATED");
  expect(nonPlated).toContain(";TYPE=NON_PLATED");
  expect(nonPlated).toContain("X43.600000Y35.000000G85X50.000000Y35.000000");
  const { layers, drills } = inspectFabZip(zipBytes);
  const center = drills["Dial-PTH.drl"]?.slots[0]?.center;
  for (const ext of ["GTL", "GBL"]) {
    const land = layers[`Dial.${ext}`]?.flashes.find((f) => f.x > 30 && f.x < 31);
    expect(center?.x).toBeCloseTo(land?.x ?? 0, 5);
    expect(center?.y).toBeCloseTo(land?.y ?? 0, 5);
  }
});

test("JLCPCB reverses bottom angles and applies overrides while PCBWay keeps board angles", () => {
  const doc = dial();
  const top = component(doc, "U2");
  top.dnp = false;
  top.side = "top";
  top.rotDeg = -30;
  top.jlcpcbRotationOverrideDeg = 45;
  const jlc = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const way = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  const placements = decoder.decode(unzipSync(jlc.zipBytes)["cpl-jlcpcb.csv"]);
  expect(placements).toContain("U1,10.000mm,20.000mm,Bottom,270");
  expect(placements).toContain("U2,50.000mm,20.000mm,Top,15");
  const smd = decoder.decode(unzipSync(way.zipBytes)["cpl-pcbway.csv"]);
  expect(smd).toContain("U1,10.000mm,20.000mm,Bottom,90");
  expect(smd).toContain("U2,50.000mm,20.000mm,Top,330");
});

test("JLCPCB splits large BOM groups without losing placement references", () => {
  const doc = dial();
  const first = component(doc, "U1");
  doc.art = [];
  doc.components = Array.from({ length: 201 }, (_, i) => ({
    ...first,
    ref: `R${i + 1}`,
    id: `r${i}`,
    value: "10k",
    x: 2 + (i % 20) * 3,
    y: 2 + Math.floor(i / 20) * 3,
    sourcing: { lcsc: "C1234" },
  }));
  const { zipBytes, report } = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const files = unzipSync(zipBytes);
  expect(report).toMatchObject({ bomRows: 2, cplRows: 201 });
  expect(decoder.decode(files["bom-jlcpcb.csv"])).toContain(
    'R200",SOT-23,C1234\r\n10k,R201,SOT-23,C1234',
  );
  expect(decoder.decode(files["cpl-jlcpcb.csv"])).toContain("R201,");
});

test("PCBWay keeps sourcing, value and hybrid type distinct in the BOM", () => {
  const doc = dial();
  const encoder = component(doc, "ENC1");
  encoder.mount = "hybrid";
  encoder.sourcing = {
    manufacturer: "Demo",
    mpn: "E-1",
    description: "Dial, 20 steps",
    lcsc: "C1",
  };
  const { zipBytes } = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  const files = unzipSync(zipBytes);
  const bom = decoder.decode(files["bom-pcbway.csv"]);
  expect(bom).toContain('1,1,ENC1,Demo,E-1,EC11,Hybrid,EC11,"Dial, 20 steps",C1');
  expect(bom).toContain('2,1,U1,,,SOT-23,SMD,"IC, ""test"""');
  expect(bom).not.toContain("U2");
  expect(decoder.decode(files["tht-pcbway.csv"])).toContain("ENC1");
  expect(decoder.decode(files["cpl-pcbway.csv"])).not.toContain("U2");
});

test("exported ENIG and mask openings respect the preview clearance around a foreign track", () => {
  const doc = dial();
  doc.routes.tracks.push({
    id: "cross",
    layer: "F.Cu",
    netId: "gnd",
    widthMm: 0.2,
    kind: "line",
    start: p(32, 4),
    end: p(32, 7),
  });
  const { zipBytes } = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  const { layers } = inspectFabZip(zipBytes);
  for (const ext of ["GTL", "GTS"]) {
    const bars = layers[`Dial.${ext}`]?.regions.slice(1) ?? [];
    expect(bars).toHaveLength(2);
    for (const bar of bars) {
      const xs = bar.contours.flat().map((pt) => pt.x);
      expect(Math.max(...xs) <= 31.8 || Math.min(...xs) >= 32.2).toBe(true);
    }
  }
});

test("anchored artwork produces a closed milled profile in board coordinates", () => {
  const doc = dial();
  doc.art = [
    {
      id: "port",
      side: "top",
      finishRecipe: "cutout",
      anchorComponentId: "U1",
      geometry: { kind: "polygon", points: [p(3, 0), p(5, 0), p(5, 1), p(3, 1)] },
    },
  ];
  const { zipBytes } = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const profile = inspectFabZip(zipBytes).layers["Dial.GKO"];
  const port = profile?.draws.slice(4) ?? [];
  expect(port.map((edge) => edge.start)).toEqual(
    expect.arrayContaining([p(10, 17), p(10, 15), p(9, 15), p(9, 17)]),
  );
  expect(port.at(-1)?.end).toEqual(port[0]?.start);
  const moved = applyBoardPatch(doc, {
    baseRevision: doc.revision,
    ops: [{ op: "update-component", id: "U1", patch: { x: 14, y: 22 } }],
  });
  if (!moved.ok) {
    throw new Error(moved.error);
  }
  const pkg = buildFabPackage(moved.document, { target: "pcbway", drcErrors: 0 });
  const shifted = inspectFabZip(pkg.zipBytes).layers["Dial.GKO"]?.draws.slice(4);
  expect(shifted?.map((edge) => edge.start)).toEqual(
    expect.arrayContaining([p(14, 19), p(14, 17), p(13, 17), p(13, 19)]),
  );
});

test("bottom footprint text reads from the solder side", () => {
  const doc = dial();
  const part = component(doc, "U1");
  part.rotDeg = 0;
  const fp = doc.footprints[part.footprintId];
  if (!fp) {
    throw new Error("Missing footprint");
  }
  fp.graphics.push({ kind: "text", layer: "F.SilkS", text: "F", widthMm: 0.2, fontSizeMm: 2 });
  const { zipBytes } = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  const ink = inspectFabZip(zipBytes).layers["Dial.GBO"];
  const lower =
    ink?.regions.flatMap((r) => r.contours.flat()).filter((pt) => pt.x < 12 && pt.y < 19.5) ?? [];
  expect(lower.length).toBeGreaterThan(0);
  expect(lower.every((pt) => pt.x > 10)).toBe(true);
});

test("auto-clip clears bottom silk around rotated lands after plotting artwork", () => {
  const doc = dial();
  doc.rules.autoClipSilk = true;
  doc.art = [
    {
      id: "mark",
      side: "bottom",
      finishRecipe: "silkscreen",
      geometry: { kind: "polyline", widthMm: 0.2, points: [p(7, 19), p(13, 19)] },
    },
  ];
  const { zipBytes } = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const { layers } = inspectFabZip(zipBytes);
  const regions = layers["Dial.GBO"]?.regions ?? [];
  expect(regions[0]?.polarity).toBe("dark");
  const clip = regions.find((r) => r.polarity === "clear");
  const points = clip?.contours.flat() ?? [];
  expect(Math.min(...points.map((pt) => pt.x))).toBeCloseTo(9.15);
  expect(Math.max(...points.map((pt) => pt.y))).toBeCloseTo(19.6);
  expect(layers["Dial.GTO"]?.regions).toHaveLength(0);
});

test("a vendor ZIP reports mismatched board rules without changing the stackup", () => {
  const doc = voidBoard();
  const { report, zipBytes } = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  expect(report.warnings.join(" ")).toMatch(/jlcpcb-2l-std.*pcbway.*4/i);
  const { layers } = inspectFabZip(zipBytes);
  expect(layers["Dial.G1"]?.fileFunction).toBe("Copper,L2,Inr");
  expect(layers["Dial.G2"]?.fileFunction).toBe("Copper,L3,Inr");
  expect(layers["Dial.GBL"]?.fileFunction).toBe("Copper,L4,Bot");
});

test("X2 identifies solder mask openings and positive images on each side", () => {
  const { zipBytes } = buildFabPackage(dial(), { target: "pcbway", drcErrors: 0 });
  const files = unzipSync(zipBytes);
  for (const side of ["GT", "GB"]) {
    expect(decoder.decode(files[`Dial.${side}S`])).toContain("%TF.FilePolarity,Negative*%");
    for (const film of ["L", "P", "O"]) {
      expect(decoder.decode(files[`Dial.${side}${film}`])).toContain("%TF.FilePolarity,Positive*%");
    }
  }
});

test("assembly cannot turn a single reference into two BOM designators", () => {
  const doc = dial();
  component(doc, "U1").ref = "U1,U3";
  expect(() => buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 })).toThrow(/reference/i);
  const { zipBytes } = buildFabPackage(doc, { target: "generic", drcErrors: 0 });
  expect(Object.keys(unzipSync(zipBytes)).some((name) => name.endsWith(".csv"))).toBe(false);
});

test("JLCPCB BOM keeps canonical manufacturer and exact MPN for known datasheet devices while preserving grouping, LCSC, generic and PCBWay behavior", () => {
  const doc = dial();
  doc.components = [];
  doc.footprints = {};
  doc.art = [];

  const addDevice = (
    deviceId: string,
    opts: {
      ref: string;
      value?: string;
      x: number;
      y: number;
      lcsc?: string;
      dropSourcing?: boolean;
    },
  ) => {
    const { footprint: fp, component: c } = createDeviceComponent(doc, deviceId, {
      at: p(opts.x, opts.y),
      value: opts.value,
    });
    c.ref = opts.ref;
    if (opts.dropSourcing) {
      delete c.sourcing;
    } else if (opts.lcsc) {
      c.sourcing = { ...c.sourcing, lcsc: opts.lcsc };
    }
    doc.footprints[fp.id] = fp;
    doc.components.push(c);
  };

  addDevice("mdd-ss34", { ref: "D1", x: 10, y: 10 });
  addDevice("mdd-ss34", { ref: "D2", value: "Reverse polarity", x: 18, y: 10, dropSourcing: true });
  addDevice("mdd-ss34", { ref: "D3", x: 26, y: 10, lcsc: "C8678" });
  addDevice("vishay-ss14-m3-ia", { ref: "D4", x: 34, y: 10, lcsc: "C2480" });
  addDevice("onsemi-2n3904ta", { ref: "Q1", x: 10, y: 20 });
  addDevice("onsemi-2n3904ta", { ref: "Q2", value: "Audio buffer", x: 20, y: 20 });
  addDevice("gct-usb4125-gf-a", { ref: "J1", value: "USB-C 5V", x: 36, y: 20 });
  addDevice("gct-usb4125-gf-a-0190", { ref: "J2", value: "USB-C 5V", x: 50, y: 20 });
  addDevice("chip-resistor", { ref: "R1", value: "10k 1%", x: 10, y: 30, lcsc: "C25804" });

  const genericSma = generateFootprint("diode", { package: "SMA" });
  doc.footprints[genericSma.id] = genericSma;
  const genericD = createComponent(doc, genericSma, {
    prefix: "D",
    at: p(42, 10),
    value: "SS34",
  });
  genericD.ref = "D5";
  doc.components.push(genericD);

  const jlc = buildFabPackage(doc, { target: "jlcpcb", drcErrors: 0 });
  const jlcLines = decoder.decode(unzipSync(jlc.zipBytes)["bom-jlcpcb.csv"]).trim().split("\r\n");

  expect(jlcLines[0]).toBe("Comment,Designator,Footprint,LCSC Part #");
  expect(jlcLines).toContain('Microdiode Electronics (Shenzhen) SS34,"D1,D2",D_SMA_N,');
  expect(jlcLines).toContain("Microdiode Electronics (Shenzhen) SS34,D3,D_SMA_N,C8678");
  expect(jlcLines).toContain("Vishay Semiconductors SS14-M3/IA,D4,D_SMA_N,C2480");
  expect(jlcLines).toContain('onsemi 2N3904TA,"Q1,Q2",TO-92-Wide_Vertical_N,');
  expect(jlcLines).toContain(
    '"Global Connector Technology, Ltd (GCT) USB4125-GF-A",J1,USB_C_Receptacle_GCT_USB4125,',
  );
  expect(jlcLines).toContain(
    '"Global Connector Technology, Ltd (GCT) USB4125-GF-A-0190",J2,USB_C_Receptacle_GCT_USB4125,',
  );
  expect(jlcLines).toContain("10k 1%,R1,CHIP_0603_1608Metric_N,C25804");
  expect(jlcLines).toContain("SS34,D5,D_SMA_N,");
  expect(jlcLines).toHaveLength(9);

  const pcbway = buildFabPackage(doc, { target: "pcbway", drcErrors: 0 });
  const pcbwayBom = decoder.decode(unzipSync(pcbway.zipBytes)["bom-pcbway.csv"]);
  expect(pcbwayBom).toContain("Microdiode Electronics (Shenzhen),SS34,D_SMA_N,SMD,SS34,");
  expect(pcbwayBom).toContain("onsemi,2N3904TA,TO-92-Wide_Vertical_N,THT,2N3904,");
  expect(pcbwayBom).toContain("onsemi,2N3904TA,TO-92-Wide_Vertical_N,THT,Audio buffer,");

  const genericPkg = buildFabPackage(doc, { target: "generic", drcErrors: 0 });
  expect(Object.keys(unzipSync(genericPkg.zipBytes)).some((name) => name.endsWith(".csv"))).toBe(
    false,
  );
});

function ipcLines(doc: BoardDocument) {
  const { files } = buildFabPackage(doc, { target: "generic", drcErrors: 0, includeIpc356: true });
  return decoder.decode(files["Dial.ipc"]).split("\r\n").filter(Boolean);
}

test("IPC refuses colliding long references instead of assigning both contacts to one part", () => {
  const doc = dial();
  component(doc, "U1").ref = "HEADER1";
  component(doc, "U2").ref = "HEADER2";
  expect(() => ipcLines(doc)).toThrow(/IPC-D-356A.*HEADER1.*reference.*6/i);
});

test.each([
  ["U1", "12345", /U1.*12345.*pin.*4/i],
  ["VIA", "1", /VIA.*reserved/i],
  ["U 1", "1", /U 1.*reference.*ASCII/i],
] as const)("IPC refuses ambiguous contact %s pin %s", (ref, number, problem) => {
  const doc = dial();
  component(doc, "U1").ref = ref;
  doc.footprints["SOT-23"]!.pads[0]!.number = number;
  expect(() => ipcLines(doc)).toThrow(problem);
});

test("IPC keeps both physical SMD contacts with the same full reference, pin and net", () => {
  const doc = dial();
  doc.stackup.layers = 4;
  Object.assign(component(doc, "U1"), { ref: "HEADER", pinNets: { A123: "gnd" } });
  Object.assign(doc.footprints["SOT-23"]!.pads[0]!, {
    number: "A123",
    layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
  });
  const records = ipcLines(doc).filter((l) => l.slice(20, 26) === "HEADER");
  expect(records.map((l) => l.slice(38, 41)).sort()).toEqual(["A01", "A04"]);
  for (const line of records) {
    expect(line).toHaveLength(80);
    expect(line.slice(0, 38)).toBe("327GND              HEADER-A123       ");
    expect(line.slice(41, 57)).toBe("X+003937Y+007480");
    expect(line.slice(72, 74)).toBe("S0");
  }
});

test("an oversized IPC slot names the failing field and still exports as plated G85 with IPC off", () => {
  const doc = dial();
  const slot = { id: "shield-tab", start: p(5, 5), end: p(35, 5), widthMm: 1, plated: true };
  doc.board.slots.push(slot);
  expect(() => ipcLines(doc)).toThrow(
    /IPC-D-356A.*slot shield-tab.*X size.*31\.6.*25\.39746.*disable IPC/i,
  );
  component(doc, "U1").ref = "HEADER1";
  const { zipBytes } = buildFabPackage(doc, {
    target: "generic",
    drcErrors: 0,
    includeIpc356: false,
  });
  expect(unzipSync(zipBytes)["Dial.ipc"]).toBeUndefined();
  expect(inspectFabZip(zipBytes).drills["Dial-PTH.drl"]?.slots).toMatchObject([
    { start: slot.start, end: slot.end, widthMm: 1 },
  ]);
});

test("IPC aliases retain distinct nets on pads and vias without shadowing a short name", () => {
  const doc = dial();
  const names = ["shared_prefix_001", "shared_prefix_002", "N0001", "N/C", "A B", "A_B"];
  doc.nets = names.map((name, i) => ({ id: String(i), name, netClass: "default" }));
  component(doc, "U1").pinNets = { "1": "0" };
  component(doc, "U2").pinNets = { "1": "1" };
  doc.routes.vias = doc.nets.map(({ id }, i) => ({
    id: `via-${id}`,
    netId: id,
    x: (i + 1) * 2.54,
    y: 2.54,
    layers: ["F.Cu", "B.Cu"],
    diameterMm: 0.6,
    drillMm: 0.3,
  }));
  const lines = ipcLines(doc);
  const aliases = new Map(
    lines
      .filter((l) => l.startsWith("P  NNAME"))
      .map((l) => [l.slice(8, 13).trimEnd(), l.slice(14, 72).trimEnd()]),
  );
  expect([...aliases.values()]).toContain("shared_prefix_001");
  expect(lines.findIndex((l) => l.startsWith("P  IMAGE PRIMARY"))).toBeGreaterThan(0);
  const vias = lines
    .filter((l) => l.startsWith("317"))
    .toSorted((a, b) => Number(a.slice(42, 49)) - Number(b.slice(42, 49)));
  const signals = vias.map((l) => l.slice(3, 17).trimEnd());
  expect(new Set(signals).size).toBe(names.length);
  expect(signals).not.toContain("N/C");
  expect(signals.map((s) => aliases.get(s) ?? s)).toEqual(names);
  for (const [i, ref] of ["U1", "U2"].entries()) {
    expect(
      lines
        .find((l) => l.slice(20, 26).trim() === ref)
        ?.slice(3, 17)
        .trim(),
    ).toBe(signals[i]);
  }
});

test("IPC records locate rotated lands and the plated mounting hole in fixed columns", () => {
  const doc = dial();
  doc.stackup.layers = 4;
  doc.footprints["SOT-23"]!.pads[0]!.rotDeg = 25;
  Object.assign(component(doc, "U2"), { side: "top", rotDeg: -40 });
  doc.board.mountingHoles.push({
    id: "mount",
    plated: true,
    x: 25.4,
    y: 12.7,
    drillMm: 2.54,
    padMm: 5.08,
  });
  const lines = ipcLines(doc);
  const bottom = lines.find((l) => l.startsWith("327") && l.includes("U1"))!;
  const top = lines.find((l) => l.startsWith("327") && l.includes("U2"))!;
  expect(bottom.slice(20, 41)).toBe("U1    -1          A04");
  expect(bottom.slice(67, 74)).toBe("R065 S1");
  expect(top.slice(67, 74)).toBe("R345 S2");
  const holes = lines.filter((l) => l.startsWith("317"));
  expect(holes).toHaveLength(1);
  expect(holes[0]?.slice(32, 74)).toBe("D1000PA00X+010000Y+005000X2000Y0000R000 S0");
  expect(lines.every((l) => l.length === 80)).toBe(true);
});

function bridges(contour: Point2D[]) {
  const edges = contour.slice(1).map((end, i) => ({ start: contour[i]!, end }));
  const pairs = [];
  for (const { start, end } of edges) {
    expect(start).not.toEqual(end);
    if (start.x >= end.x || start.y !== end.y) continue;
    const reverse = edges.filter(
      (e) =>
        e.start.x === end.x && e.end.x === start.x && e.start.y === end.y && e.end.y === start.y,
    );
    if (reverse.length) {
      expect(reverse).toHaveLength(1);
      pairs.push([start.x, end.x, start.y]);
    }
  }
  return pairs;
}

function gerberContour(points: Point2D[], holes: Point2D[][]) {
  const files = emitGerberLayers(createEmptyBoard("Cuts"), {
    artLayers: [{ layer: "F.Cu", polarity: "dark", points, holes }],
  });
  const regions = parseGerber(files["Cuts.GTL"]!).regions;
  expect(regions).toHaveLength(1);
  expect(regions[0]!.contours).toHaveLength(1);
  return regions[0]!.contours[0]!;
}

interface CutInCase {
  label: string;
  notch: Point2D[];
  holes: Point2D[][];
  cuts: number[][];
  area: number;
}

const alignedHole = [p(15, 10), p(20, 10), p(20, 15), p(15, 15)];
const cutInCases: CutInCase[] = [
  {
    label: "a notch wall",
    notch: [p(5, 0), p(5, 10), p(10, 10), p(10, 0)],
    holes: [alignedHole],
    cuts: [[10, 15, 10]],
    area: 525,
  },
  {
    label: "an aligned hole edge",
    notch: [],
    holes: [alignedHole, [p(5, 2), p(10, 2), p(10, 10), p(5, 10)]],
    cuts: [
      [0, 5, 2],
      [10, 15, 10],
    ],
    area: 535,
  },
  {
    label: "a tangent vertex",
    notch: [p(5, 0), p(8, 10), p(11, 0)],
    holes: [alignedHole],
    cuts: [[8, 15, 10]],
    area: 545,
  },
  {
    label: "the nearest edge without crossing a third hole",
    notch: [],
    holes: [
      [p(5, 6), p(8, 16), p(5, 16)],
      [p(10, 6), p(25, 16), p(20, 16)],
      [p(11, 9), p(12, 9), p(12, 15), p(11, 15)],
    ],
    cuts: [
      [0, 5, 6],
      [5.45, 11.5, 7.5],
      [5.9, 11, 9],
    ],
    area: 554,
  },
];
test.each(cutInCases)(
  "Gerber cut-ins stop at $label in both windings",
  ({ notch, holes, cuts, area }) => {
    const outline = [p(0, 0), ...notch, p(30, 0), p(30, 20), p(0, 20)];
    for (const points of [outline, outline.toReversed()]) {
      const contour = gerberContour(points, holes);
      expect(bridges(contour).toSorted()).toEqual(cuts.toSorted());
      expect(polygonArea(contour)).toBe(area);
    }
  },
);

interface ApexCase {
  label: string;
  holes: Point2D[][];
  traversal: Point2D[][];
}

const triangle = [p(5, 10), p(8, 20), p(5, 20)];
const square = [p(15, 10), p(20, 10), p(20, 20), p(15, 20)];
const enterTriangle = [p(5, 10), p(5, 20), p(8, 20), p(6.5, 15)];
const leaveTriangle = [p(6.5, 15), p(5, 10)];
const apexCases: ApexCase[] = [
  {
    label: "a lower apex",
    holes: [triangle, square],
    traversal: [
      enterTriangle,
      [p(15, 15), p(15, 20), p(20, 20), p(20, 10), p(15, 10), p(15, 15)],
      leaveTriangle,
    ],
  },
  {
    label: "an upper apex",
    holes: [
      [p(5, 10), p(6, 2), p(9, 2)],
      [p(15, 10), p(16, 2), p(19, 2)],
    ],
    traversal: [
      [p(5, 10), p(7, 6)],
      [p(15.5, 6), p(15, 10), p(19, 2), p(16, 2), p(15.5, 6)],
      [p(7, 6), p(9, 2), p(6, 2), p(5, 10)],
    ],
  },
  {
    label: "three aligned holes",
    holes: [square, [p(11, 10), p(14, 20), p(12, 20)], triangle],
    traversal: [
      enterTriangle,
      [p(11.5, 15), p(12, 20), p(14, 20), p(11, 10)],
      [p(15, 10), p(15, 20), p(20, 20), p(20, 10), p(15, 10)],
      [p(11, 10), p(11.5, 15)],
      leaveTriangle,
    ],
  },
];

test.each(apexCases)(
  "Gerber cut-ins avoid crossing at $label in both windings",
  ({ holes, traversal }) => {
    const outline = [p(0, 0), p(30, 0), p(30, 30), p(0, 30)];
    const cut = [p(0, 10), ...traversal.flat(), p(0, 10)];
    expect(gerberContour(outline, holes)).toEqual([...outline, ...cut, p(0, 0)]);
    const reversed = outline.toReversed();
    expect(gerberContour(reversed, holes)).toEqual([...reversed, ...cut.toReversed(), p(0, 30)]);
  },
);

test("Gerber cut-ins subtract same-direction holes from externally supplied artwork", () => {
  const points = [p(20, 5), p(30, 5), p(30, 10), p(20, 10)];
  const holes = [[p(22, 6), p(25, 6), p(25, 8), p(22, 8)]];
  const layers = emitGerberLayers(dial(), {
    artLayers: [{ layer: "F.Cu", polarity: "dark", points, holes }],
  });
  const contour = parseGerber(layers["Dial.GTL"]!).regions[0]!.contours[0]!;
  expect(polygonArea(contour)).toBe(44);
});

test("SVG view box includes the extrema along a major arc in either direction", () => {
  const doc = dial();
  for (const [start, to] of [
    [p(3, 4), p(4, 3)],
    [p(4, 3), p(3, 4)],
  ] as const) {
    doc.board.outline = { start, edges: [{ kind: "arc", mid: p(-3, -4), to }] };
    expect(emitSvg(doc)).toContain('viewBox="-5 -5 10 10"');
  }
});

test("SVG width and height exclude extrema beyond a clockwise arc crossing the negative X axis", () => {
  const doc = dial();
  doc.board.outline = {
    start: p(-4, -3),
    edges: [{ kind: "arc", mid: p(-5, 0), to: p(-4, 3) }],
  };
  expect(emitSvg(doc)).toContain('viewBox="-5 -3 1 6"');
});

test.each(["pcbway", "jlcpcb"] as const)(
  "%s refuses a contradictory fixed order code despite a clean supplied DRC count",
  (target) => {
    const doc = createEmptyBoard();
    const { component: register, footprint: soic } = createDeviceComponent(doc, "ti-sn74hc595dr", {
      at: p(30, 10),
    });
    doc.footprints[soic.id] = soic;
    doc.components = [register];
    register.value = "SN74HC164DR";
    expect(() => buildFabPackage(doc, { target, drcErrors: 0 })).toThrow(
      /SN74HC164DR.*SN74HC595DR/,
    );
    register.value = "LED driver";
    register.sourcing = { mpn: "OTHER" };
    expect(() => buildFabPackage(doc, { target, drcErrors: 0 })).toThrow(/OTHER.*SN74HC595DR/);
    delete register.sourcing;
    const { files } = buildFabPackage(doc, { target, drcErrors: 0 });
    expect(decoder.decode(files[`bom-${target}.csv`])).toContain("SN74HC595DR");
  },
);

test.each(["pcbway", "jlcpcb"] as const)(
  "%s groups cleared and unset LCSC codes while preserving specified choices",
  (target) => {
    const doc = createEmptyBoard();
    for (const id of ["ti-sn74hc595dr", "chip-resistor"]) {
      for (const lcsc of [undefined, "", "C123"]) {
        const { component: c, footprint: fp } = createDeviceComponent(doc, id, { at: p(30, 10) });
        if (lcsc !== undefined) c.sourcing = { ...c.sourcing, lcsc };
        doc.footprints[fp.id] = fp;
        doc.components.push(c);
      }
    }
    const { files, report } = buildFabPackage(doc, { target, drcErrors: 0 });
    const bom = decoder.decode(files[`bom-${target}.csv`]);
    expect(report.bomRows).toBe(4);
    expect(bom).toContain('"U1,U2"');
    expect(bom).toContain('"R1,R2"');
  },
);

test("Gerber segments shallow profile arcs when the center offset exceeds 4.6", () => {
  const doc = createEmptyBoard("Bow");
  doc.board.outline = {
    start: p(0, 0),
    edges: [
      { kind: "arc", mid: p(30, -0.04), to: p(60, 0) },
      { kind: "line", to: p(60, 30) },
      { kind: "line", to: p(0, 30) },
    ],
  };
  const plot = parseGerber(emitGerberLayers(doc)["Bow.GKO"]!);
  expect(plot.arcs).toHaveLength(0);
  expect(plot.draws[0]?.start).toEqual(p(0, 0));
  const bow = plot.draws.slice(0, -3);
  expect(bow.at(-1)?.end).toEqual(p(60, 0));
  expect(Math.min(...bow.map((d) => d.end.y))).toBeCloseTo(-0.04, 3);
  doc.board.outline.start.x = -10000;
  expect(() => emitGerberLayers(doc)).toThrow(/4.6 overflow/);
});
