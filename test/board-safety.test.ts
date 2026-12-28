import { expect, test } from "bun:test";

import {
  defaultMarkForPart,
  silkscreenMarkOps,
  type SilkscreenMarkKind,
} from "../src/mainview/studio/silkscreen-marks.ts";
import { compileAllArt } from "../src/shared/art/index.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import {
  emitExcellonFiles,
  emitGerberLayers,
  emitSvg,
  emitIpc356,
  emitKicadPcb,
  parseExcellon,
  parseGerber,
} from "../src/shared/export/index.ts";
import {
  generateDeviceFootprint,
  generateFootprint,
  importKicadMod,
  validateFootprint,
} from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  polygonArea,
  rectContour,
} from "../src/shared/model/index.ts";
import { resolvePadPosition } from "../src/shared/routing/index.ts";
import type {
  ArtItem,
  BoardDocument,
  ComponentInstance,
  EmbeddedFootprint,
  FinishRecipe,
  Point2D,
} from "../src/types.ts";

const testPoint = generateFootprint("test-point");

function board(): BoardDocument {
  const doc = createEmptyBoard("Safety");
  doc.board.outline = rectContour(0, 0, 40, 40);
  doc.nets = ["A", "B"].map((id) => ({ id, name: id, netClass: "signal" }));
  return doc;
}

function place(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  part: Partial<ComponentInstance> & { id: string },
) {
  doc.footprints[footprint.id] = footprint;
  doc.components.push({
    ref: part.id,
    value: "",
    footprintId: footprint.id,
    mount: footprint.mount,
    x: 20,
    y: 20,
    rotDeg: 0,
    side: "top",
    locked: false,
    dnp: false,
    pinNets: {},
    ...part,
  });
}

/** One net routed straight across the middle of the board. */
function routed() {
  const doc = board();
  place(doc, testPoint, { id: "T1", x: 10, pinNets: { 1: "A" } });
  place(doc, testPoint, { id: "T2", x: 30, pinNets: { 1: "A" } });
  doc.routes.tracks = [
    {
      id: "track",
      netId: "A",
      layer: "F.Cu",
      widthMm: 0.3,
      kind: "line",
      start: { x: 10, y: 20 },
      end: { x: 30, y: 20 },
    },
  ];
  return doc;
}

function square(finishRecipe: FinishRecipe): ArtItem {
  const points = [
    { x: 18, y: 18 },
    { x: 22, y: 18 },
    { x: 22, y: 22 },
    { x: 18, y: 22 },
  ];
  return { id: "art", side: "top", finishRecipe, geometry: { kind: "polygon", points } };
}

const errors = (doc: BoardDocument) =>
  runDrc(doc)
    .violations.filter((v) => v.severity === "error")
    .map((v) => v.code);

function gerber(doc: BoardDocument, ext: string) {
  const files = emitGerberLayers(doc);
  const name = Object.keys(files).find((file) => file.endsWith(`.${ext}`));
  return parseGerber(files[name ?? ""] ?? "");
}

function size(points: Point2D[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] as const;
}

test("the routed board is clean before anything cuts it", () => {
  expect(errors(routed())).toEqual([]);
});

test.each([
  ["cutout", "copper-to-edge"],
  ["light-window", "art-cuts-copper"],
  ["matte-substrate", "art-cuts-copper"],
] as const)("%s artwork across a track is an error", (recipe, code) => {
  const doc = routed();
  doc.art = [square(recipe)];
  expect(errors(doc)).toContain(code);
});

test("mouse bites and imported apertures across a track are errors", () => {
  const bites = routed();
  bites.board.panelFeatures = [
    { id: "bites", kind: "mouse-bite", x: 20, y: 20, widthMm: 5, heightMm: 1, rotDeg: 90 },
  ];
  expect(errors(bites)).toContain("copper-to-edge");

  const corners = ["-1 -1", "1 -1", "1 1", "-1 1", "-1 -1"];
  const lines = corners
    .slice(1)
    .map(
      (end, i) =>
        `(fp_line (start ${corners[i]}) (end ${end}) (layer "Edge.Cuts") (stroke (width 0.05)))`,
    );
  const result = importKicadMod(`(footprint "Aperture" (layer "F.Cu") ${lines.join(" ")})`);
  if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
  const aperture = routed();
  place(aperture, result.footprint, { id: "H1" });
  expect(errors(aperture)).toContain("copper-to-edge");
  expect(emitSvg(aperture)).toMatch(/[ML]19 19/u);
});

test("DRC sees the full pill around copper text", () => {
  const doc = routed();
  doc.art = [
    {
      id: "pill",
      side: "top",
      finishRecipe: "raised-mask",
      netId: "B",
      geometry: {
        kind: "text",
        text: "HELLO",
        x: 20,
        y: 22.1,
        fontSizeMm: 3,
        rotDeg: 0,
        pill: true,
      },
    },
  ];
  expect(errors(doc)).toContain("art-clearance");
});

test("plated mounting holes need a ring, and clearance covers the whole drill", () => {
  const doc = board();
  const hole = { id: "H", x: 20, y: 20, drillMm: 3.2, padMm: 3.3, plated: true };
  doc.board.mountingHoles = [hole];
  expect(errors(doc)).toContain("annular-ring");
  const undersized = routed();
  undersized.board.mountingHoles = [{ ...hole, y: 21, padMm: 1, plated: false }];
  expect(errors(undersized)).toContain("clearance");
});

test("a bottom-port microphone passes DRC on its own", () => {
  const doc = board();
  place(doc, generateFootprint("mems-mic", { port: "bottom" }), { id: "MK1" });
  expect(errors(doc)).toEqual([]);
});

const padAt = (fp: EmbeddedFootprint, number: string) =>
  fp.pads.filter((pad) => pad.number === number).map(({ x, y }) => [x, y]);

test("switch, card and socket lands match the parts they accept", () => {
  for (const variant of ["6x6", "4.5x4.5"]) {
    const [[, left], [, right]] = padAt(generateFootprint("tact-switch", { variant }), "1") as [
      number[],
      number[],
    ];
    expect(left).toBe(right as number);
  }
  const card = generateFootprint("microsd");
  const [[first]] = padAt(card, "1") as [number[]];
  const [[last]] = padAt(card, "8") as [number[]];
  expect(first).toBeGreaterThan(last as number);
  for (const type of ["mx", "choc"]) {
    const sockets = generateFootprint("key-switch", { type, mount: "hotswap" }).pads.filter(
      (pad) => pad.number,
    );
    expect(sockets.map((pad) => pad.layers[0])).toEqual(["B.Cu", "B.Cu"]);
  }
});

test.each([
  ["jst-sh", "vertical", 2.525],
  ["jst-gh", "vertical", 3.35],
  ["jst-gh", "right-angle", 3.2],
  ["jst-ph", "vertical", 2.25],
  ["jst-ph", "right-angle", 5.75],
  ["jst-zh", "right-angle", 3.7],
  ["molex-picoblade", "vertical", 2.75],
])("%s %s lands sit %d mm from the tabs", (family, style, spacing) => {
  const fp = generateFootprint(family, { mount: "smd", style });
  const [[, pin]] = padAt(fp, "1") as [number[]];
  const [[, tab]] = padAt(fp, "MP") as [number[]];
  expect(Math.abs((pin as number) - (tab as number))).toBeCloseTo(spacing, 6);
});

test("custom pads grow by their margins and upright slots stay upright", () => {
  const custom = `(pad "1" smd custom (at 0 0) (size 0.3 0.3) (layers "F.Cu" "F.Mask" "F.Paste")
    (solder_mask_margin 0.1) (solder_paste_margin -0.05)
    (options (clearance outline) (anchor circle))
    (primitives (gr_poly (pts (xy -1.5 -1) (xy 1.5 -1) (xy 1.5 1) (xy -1.5 1)) (width 0) (fill yes))))`;
  const slot = `(pad "2" thru_hole rect (at 8 0) (size 2 2) (drill oval 0.8 1.4) (layers "*.Cu" "*.Mask"))`;
  const result = importKicadMod(`(footprint "Pads" (layer "F.Cu") ${custom} ${slot})`);
  if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
  const doc = board();
  place(doc, result.footprint, { id: "U1" });
  const opening = (ext: string) => size(gerber(doc, ext).regions.flatMap((r) => r.contours.flat()));
  for (const [ext, width, height] of [
    ["GTL", 3, 2],
    ["GTS", 3.2, 2.2],
    ["GTP", 2.9, 1.9],
  ] as const) {
    const [w, h] = opening(ext);
    expect(w).toBeCloseTo(width, 2);
    expect(h).toBeCloseTo(height, 2);
  }
  const [drilled] = parseExcellon(emitExcellonFiles(doc).pth).slots;
  expect(drilled?.start.x).toBeCloseTo(drilled?.end.x ?? 0, 6);
  expect(
    importKicadMod(
      `(footprint "T" (layer "F.Cu") (pad "1" smd trapezoid (at 0 0) (size 2 1) (rect_delta 0.6 0) (layers "F.Cu")))`,
    ).ok,
  ).toBe(false);
});

function artPoints(doc: BoardDocument) {
  return compileAllArt(doc).layers.flatMap((layer) => layer.polygons.flat());
}

test("bottom text is the mirror image of top text", () => {
  const doc = board();
  const text = (side: "top" | "bottom"): ArtItem => ({
    id: "text",
    side,
    finishRecipe: "silkscreen",
    geometry: { kind: "text", text: "L", x: 20, y: 20, fontSizeMm: 4, rotDeg: 0 },
  });
  const round = (p: Point2D) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
  const top = artPoints({ ...doc, art: [text("top")] });
  const bottom = artPoints({ ...doc, art: [text("bottom")] });
  expect(bottom.map((p) => round({ x: 40 - p.x, y: p.y })).toSorted()).toEqual(
    top.map(round).toSorted(),
  );
  expect(bottom.map(round).toSorted()).not.toEqual(top.map(round).toSorted());
});

test.each([0, 90, 215])(
  "a pin 1 mark stays beside pad 1 when a part at %d° is on the bottom",
  (rotDeg) => {
    const gap = (side: "top" | "bottom") => {
      const doc = board();
      place(doc, generateFootprint("soic"), { id: "U1", side, rotDeg });
      const [part] = doc.components;
      const patch = {
        baseRevision: doc.revision,
        ops: silkscreenMarkOps("pin1", { doc, recipe: "silkscreen", side, part }),
      };
      const result = applyBoardPatch(doc, patch);
      if (!result.ok) throw new Error(result.error);
      const tip = artPoints(result.document);
      const pad = gerber(doc, side === "top" ? "GTL" : "GBL").flashes[0];
      return Math.min(...tip.map((p) => Math.hypot(p.x - (pad?.x ?? 0), p.y - (pad?.y ?? 0))));
    };
    expect(gap("bottom")).toBeCloseTo(gap("top"), 4);
  },
);

function centroid(points: Point2D[]): Point2D {
  const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

function minDistance(points: Point2D[], target: Point2D): number {
  return Math.min(...points.map((p) => Math.hypot(p.x - target.x, p.y - target.y)));
}

function addedSilkPoints(
  baseDoc: BoardDocument,
  doc: BoardDocument,
  side: "top" | "bottom",
): Point2D[] {
  const ext = side === "top" ? "GTO" : "GBO";
  const dark = (d: BoardDocument) => gerber(d, ext).regions.filter((r) => r.polarity === "dark");
  const added = dark(doc).slice(dark(baseDoc).length);
  expect(added.length).toBeGreaterThan(0);
  return added.flatMap((r) => r.contours.flat());
}

function closestFlash(doc: BoardDocument, side: "top" | "bottom", target: Point2D): Point2D {
  const flashes = gerber(doc, side === "top" ? "GTL" : "GBL").flashes;
  const match = flashes.find((f) => Math.hypot(f.x - target.x, f.y - target.y) < 0.02);
  if (!match) throw new Error(`missing pad flash near ${target.x},${target.y}`);
  return match;
}

function markDoc(
  footprint: EmbeddedFootprint,
  partInit: Partial<ComponentInstance> & { id: string },
  kind: SilkscreenMarkKind,
) {
  const baseDoc = board();
  place(baseDoc, footprint, partInit);
  const [part] = baseDoc.components;
  const ops = silkscreenMarkOps(kind, {
    doc: baseDoc,
    recipe: "silkscreen",
    side: part!.side,
    part,
  });
  const result = applyBoardPatch(baseDoc, { baseRevision: baseDoc.revision, ops });
  if (!result.ok) throw new Error(result.error);
  return { baseDoc, doc: result.document, part: result.document.components[0]! };
}

function assertMarkCloserToPad(
  baseDoc: BoardDocument,
  doc: BoardDocument,
  part: ComponentInstance,
  nearNumber: string,
  farNumber: string,
) {
  const fp = doc.footprints[part.footprintId]!;
  const near = resolvePadPosition(
    part,
    fp.pads.find((p) => p.number === nearNumber)!,
  );
  const far = resolvePadPosition(
    part,
    fp.pads.find((p) => p.number === farNumber)!,
  );
  const nearFlash = closestFlash(doc, part.side, near);
  const farFlash = closestFlash(doc, part.side, far);
  const compiled = centroid(artPoints(doc));
  expect(Math.hypot(compiled.x - near.x, compiled.y - near.y)).toBeLessThan(
    Math.hypot(compiled.x - far.x, compiled.y - far.y),
  );
  const exported = addedSilkPoints(baseDoc, doc, part.side);
  expect(minDistance(exported, nearFlash)).toBeLessThan(minDistance(exported, farFlash));
}

test.each([
  ["top", 0],
  ["top", 90],
  ["top", 180],
  ["top", 215],
  ["bottom", 0],
  ["bottom", 90],
  ["bottom", 180],
  ["bottom", 215],
] as const)(
  "led-0603-k1 polarity, minus and cathode marks align with physical K and A on %s at %d°",
  (side, rotDeg) => {
    const fp = generateDeviceFootprint("led-0603-k1");
    const init = { id: "D1", deviceId: "led-0603-k1", side, rotDeg };
    const cathode = markDoc(fp, init, "cathode");
    expect(defaultMarkForPart(fp, cathode.part)).toBe("cathode");
    assertMarkCloserToPad(cathode.baseDoc, cathode.doc, cathode.part, "1", "2");
    const minus = markDoc(fp, init, "minus");
    assertMarkCloserToPad(minus.baseDoc, minus.doc, minus.part, "1", "2");
    const plus = markDoc(fp, init, "polarity");
    assertMarkCloserToPad(plus.baseDoc, plus.doc, plus.part, "2", "1");
  },
);

test.each(["smd-led", "tht-led", "diode", "axial"])(
  "generic %s marks follow cathode 1 and anode 2 through rotation and flipping",
  (family) => {
    const fp = generateFootprint(family, family === "axial" ? { polarized: true } : {});
    expect(defaultMarkForPart(fp)).toBe("cathode");
    for (const side of ["top", "bottom"] as const) {
      const init = { id: "D1", side, rotDeg: 215 };
      const plus = markDoc(fp, init, "polarity");
      assertMarkCloserToPad(plus.baseDoc, plus.doc, plus.part, "2", "1");
      for (const kind of ["minus", defaultMarkForPart(fp, plus.part)] as const) {
        const mark = markDoc(fp, init, kind);
        assertMarkCloserToPad(mark.baseDoc, mark.doc, mark.part, "1", "2");
      }
    }
  },
);

test.each(["battery-holder", "cr2032-holder"])(
  "%s keeps + at contact 1 and − nearer contact 2 than either positive tab",
  (family) => {
    const fp = generateFootprint(family);
    const init = { id: "BT1", side: "bottom" as const, rotDeg: 90 };
    const plus = markDoc(fp, init, "polarity");
    expect(defaultMarkForPart(fp, plus.part)).toBe("polarity");
    assertMarkCloserToPad(plus.baseDoc, plus.doc, plus.part, "1", "2");
    for (const kind of ["minus", "cathode"] as const) {
      const { baseDoc, doc, part } = markDoc(fp, init, kind);
      const ink = addedSilkPoints(baseDoc, doc, part.side);
      const negative = resolvePadPosition(
        part,
        fp.pads.find((p) => p.number === "2")!,
      );
      for (const tab of fp.pads.filter((p) => p.number === "1")) {
        expect(minDistance(ink, negative)).toBeLessThan(
          minDistance(ink, resolvePadPosition(part, tab)),
        );
      }
    }
  },
);

test("logic inputs named A and MOSFET body-diode prose do not trigger polarity defaults", () => {
  for (const [deviceId, farPad] of [
    ["ti-sn74hc164d", "14"],
    ["ti-sn74hc138d", "16"],
    ["ti-sn74hc165d", "11"],
    ["diodes-dmn3051l-7", "3"],
    ["infineon-irlz44npbf", "3"],
  ] as const) {
    const fp = generateDeviceFootprint(deviceId);
    const marked = markDoc(fp, { id: "U1", deviceId, side: "top", rotDeg: 0 }, "pin1");
    expect(defaultMarkForPart(fp, marked.part), deviceId).toBe("pin1");
    assertMarkCloserToPad(marked.baseDoc, marked.doc, marked.part, "1", farPad);
  }

  for (const deviceId of [
    "vishay-1n4148-tap",
    "onsemi-1n4007g",
    "onsemi-1n5819g",
    "vishay-ss14-m3-ia",
    "mdd-ss34",
  ] as const) {
    const fp = generateDeviceFootprint(deviceId);
    const cathode = markDoc(fp, { id: "D1", deviceId, side: "top", rotDeg: 0 }, "cathode");
    expect(defaultMarkForPart(fp, cathode.part), deviceId).toBe("cathode");
    assertMarkCloserToPad(cathode.baseDoc, cathode.doc, cathode.part, "1", "2");
    const plus = markDoc(fp, { id: "D1", deviceId, side: "top", rotDeg: 0 }, "polarity");
    assertMarkCloserToPad(plus.baseDoc, plus.doc, plus.part, "2", "1");
  }
});

test("KiCad polygon arcs round both the copper pad and the offset silkscreen", () => {
  const shape = "(pts (xy -1 -1) (arc (start 1 -1) (mid 2 0) (end 1 1)) (xy -1 1))";
  const result = importKicadMod(`(footprint Rounded
    (fp_poly (pts (xy 4 2) (arc (start 6 2) (mid 7 3) (end 6 4)) (xy 4 4))
      (layer F.SilkS) (fill solid) (width 0))
    (pad 1 smd custom (at 0 0) (size 0.2 0.2) (layers F.Cu)
      (primitives (gr_poly ${shape} (width 0) (fill yes)))))`);
  if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
  const doc = board();
  place(doc, result.footprint, { id: "U1" });
  for (const [layer, x, y] of [
    ["GTL", 19, 19],
    ["GTO", 24, 16],
  ] as const) {
    const ring = gerber(doc, layer).regions[0]!.contours[0]!;
    expect(Math.min(...ring.map((p) => p.x))).toBe(x);
    expect(Math.max(...ring.map((p) => p.x))).toBeCloseTo(x + 3, 2);
    expect(Math.min(...ring.map((p) => p.y))).toBe(y);
    expect(polygonArea(ring)).toBeCloseTo(4 + Math.PI / 2, 2);
  }
});

test("hidden text and KiCad reference placeholders never print on silk", () => {
  const result = importKicadMod(`(footprint Placeholder
    (fp_text reference "REF**" (at 0 -2) (layer F.SilkS))
    (fp_text value "DEVICE" (at 0 2) (layer F.SilkS) hide)
    (fp_text user "SECRET" (at 0 4) (layer F.SilkS) (hide yes))
    (fp_text user "HIDDEN" (at 0 6) (layer F.SilkS) (effects (font (size 1 1)) hide))
    (pad 1 smd rect (at 0 0) (size 1 1) (layers F.Cu)))`);
  if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
  const doc = board();
  place(doc, result.footprint, { id: "U1" });
  expect(gerber(doc, "GTO").regions.filter((r) => r.polarity === "dark")).toHaveLength(0);
});

test("KiCad paste windows make stencil openings without adding electrical pins", () => {
  const result = importKicadMod(`(footprint Stencil
    (pad 1 smd rect (at 2 1) (size 3 3) (layers F.Cu F.Mask))
    (pad "" smd rect (at 2 1 90) (size 2 1) (layers F.Paste)))`);
  if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
  const doc = board();
  place(doc, result.footprint, { id: "U1", side: "bottom" });
  expect(validateFootprint(result.footprint).filter((i) => i.severity === "error")).toEqual([]);
  expect(gerber(doc, "GBP").bbox).toEqual({ minX: 17.5, maxX: 18.5, minY: 18, maxY: 20 });
  expect(gerber(doc, "GBL").padCount).toBe(1);
  expect(
    emitIpc356(doc)
      .split("\r\n")
      .filter((line) => line.startsWith("327")),
  ).toHaveLength(1);
});

test.each([
  ["layer F.Cu", "F.Cu"],
  ["layer B.Cu", "B.Cu"],
  ["layer In1.Cu", "In1.Cu"],
  ["layer *.Cu", "*.Cu"],
  ['layers "F.Mask" "F.Cu"', "F.Cu"],
  ['layers "B.Cu" "B.Mask"', "B.Cu"],
])("KiCad rejects free copper on %s even with lossy import", (clause, layer) => {
  const result = importKicadMod(
    `(footprint Bridge
    (pad 1 smd rect (at -1 0) (size 1 1) (layers F.Cu))
    (pad 2 smd rect (at 1 0) (size 1 1) (layers F.Cu))
    (fp_poly (pts (xy -1 -0.3) (xy 1 -0.3) (xy 1 0.3) (xy -1 0.3)) (fill solid) (${clause})))`,
    { allowLossy: true },
  );
  expect(result.ok).toBeFalse();
  expect(result.unsupportedPrimitives.join()).toContain(layer);
});

test("a placed copper graphic blocks DRC and raw fabrication outputs", () => {
  const doc = board();
  const fp = generateFootprint("chip");
  fp.graphics.push({
    kind: "line",
    layer: "F.Cu",
    widthMm: 0.3,
    points: [
      { x: -1, y: 0 },
      { x: 1, y: 0 },
    ],
  });
  doc.footprints[fp.id] = fp;
  expect(errors(doc)).toEqual([]);
  place(doc, fp, { id: "JP1", pinNets: { 1: "A", 2: "B" } });
  const message = /JP1.*copper graphic.*pad/i;
  expect(runDrc(doc).violations).toContainEqual(
    expect.objectContaining({ severity: "error", message: expect.stringMatching(message) }),
  );
  expect(() => emitGerberLayers(doc)).toThrow(message);
  expect(() => emitKicadPcb(doc)).toThrow(message);
  fp.graphics.at(-1)!.layer = "B.Cu";
  expect(runDrc(doc).violations).toMatchObject([
    { code: "unsupported-copper-graphic", layer: "B.Cu" },
  ]);
  doc.components[0]!.side = "bottom";
  expect(runDrc(doc).violations[0]?.layer).toBe("F.Cu");
});
