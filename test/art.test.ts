import { describe, expect, test } from "bun:test";

import { areaPaths, pointInPolygon, PointInPolygonResult } from "clipper2-ts";
// @ts-expect-error opentype.js 2.x ships no type declarations
import { Font, Glyph, Path } from "opentype.js";

import {
  compileAllArt,
  compileArtItem,
  FAB_MIN_FEATURE_MM,
  generateBayerHalftone,
  generateDotScreenHalftone,
  generateFloydSteinbergHalftone,
  generateHangerTabFeature,
  generateMouseBiteDrills,
  generateRadialTicksPolygons,
  type GrayImage,
  importSanitizedSvg,
  textToPolygons,
  textToPolygonsFromFont,
  vectorizeBitmap,
} from "../src/shared/art/index.ts";
import type {
  ArtGeometry,
  ArtItem,
  BBox2D,
  BoardDocument,
  ComponentInstance,
  EmbeddedFootprint,
  FinishRecipe,
  HalftoneDot,
  Point2D,
} from "../src/types.ts";

const SQUARE: ArtGeometry = {
  kind: "polygon",
  points: [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ],
};

const PAD_FOOTPRINT: EmbeddedFootprint = {
  id: "fp-pad",
  name: "PAD",
  family: "test",
  mount: "smd",
  verified: true,
  jlcpcbRotationOffsetDeg: 0,
  courtyard: { minX: -1, minY: -1, maxX: 1, maxY: 1 },
  pads: [
    {
      number: "1",
      x: 0,
      y: 0,
      widthMm: 1,
      heightMm: 1,
      rotDeg: 0,
      shape: "rect",
      mount: "smd",
      layers: ["F.Cu", "F.Mask"],
    },
  ],
  graphics: [],
  model3d: { bodyHeightMm: 1, envelopes: [], detailed: [], cutoutTools: [] },
};

function component(patch: Partial<ComponentInstance>): ComponentInstance {
  return {
    id: "U1",
    ref: "U1",
    value: "",
    footprintId: "fp-pad",
    x: 0,
    y: 0,
    rotDeg: 0,
    side: "top",
    mount: "smd",
    locked: false,
    dnp: false,
    pinNets: {},
    ...patch,
  };
}

function makeDoc(patch: Partial<BoardDocument> = {}): BoardDocument {
  return {
    schemaVersion: 1,
    revision: 1,
    meta: { name: "art", revisionLabel: "A", fabProfileId: "jlcpcb-2l-std", datum: { x: 0, y: 0 } },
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
      outline: { start: { x: 0, y: 0 }, edges: [] },
      cutouts: [],
      slots: [],
      mountingHoles: [],
      panelFeatures: [],
    },
    nets: [
      { id: "GND", name: "GND", netClass: "Default" },
      { id: "SIG", name: "SIG", netClass: "Default" },
    ],
    components: [],
    footprints: { "fp-pad": PAD_FOOTPRINT },
    routes: { tracks: [], vias: [], zones: [] },
    art: [],
    keepouts: [],
    rules: {
      profileId: "jlcpcb-2l-std",
      qualified: "stable",
      effectiveDate: "2026-01-01",
      minTrackWidthMm: 0.127,
      minClearanceMm: 0.2,
      minViaDiameterMm: 0.45,
      minViaDrillMm: 0.3,
      minAnnularRingMm: 0.13,
      minHoleDiameterMm: 0.3,
      minHoleToHoleMm: 0.5,
      minCopperToEdgeMm: 0.3,
      minMaskSliverMm: 0.1,
      minSilkWidthMm: 0.15,
      minSilkToPadMm: 0.15,
      autoClipSilk: true,
    },
    ...patch,
  };
}

function art(patch: Partial<ArtItem> & { finishRecipe: FinishRecipe }): ArtItem {
  return { id: "art-1", side: "top", geometry: SQUARE, ...patch };
}

function bounds(polygons: Point2D[][]): BBox2D {
  const points = polygons.flat();
  return {
    minX: Math.min(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)),
    maxX: Math.max(...points.map((p) => p.x)),
    maxY: Math.max(...points.map((p) => p.y)),
  };
}

function nm(polygons: Point2D[][]): { x: number; y: number }[][] {
  return polygons.map((poly) =>
    poly.map((p) => ({ x: Math.round(p.x * 1e6), y: Math.round(p.y * 1e6) })),
  );
}

function covers(polygons: Point2D[][], p: Point2D): boolean {
  const pt = { x: Math.round(p.x * 1e6), y: Math.round(p.y * 1e6) };
  const winding = nm(polygons)
    .map((poly) => {
      const inside = pointInPolygon(pt, poly) === PointInPolygonResult.IsInside;
      return inside ? Math.sign(areaPaths([poly])) : 0;
    })
    .filter((w) => w !== 0);
  return winding.length > 0 && winding.reduce((a, b) => a + b, 0) > 0;
}

function layerSummary(item: ArtItem, doc = makeDoc()): string[] {
  return compileArtItem(doc, item).layers.map((l) => `${l.layer}:${l.polarity}`);
}

function minDistance(polygons: Point2D[][], p: Point2D): number {
  return Math.min(...polygons.flat().map((v) => Math.hypot(v.x - p.x, v.y - p.y)));
}

describe("finish recipes", () => {
  test("each recipe compiles to its fab layer stack", () => {
    const isolated = { isolatedCopper: true };
    expect(layerSummary(art({ finishRecipe: "enig-gold", ...isolated }))).toEqual([
      "F.Cu:dark",
      "F.Mask:dark",
    ]);
    expect(layerSummary(art({ finishRecipe: "raised-mask", ...isolated }))).toEqual(["F.Cu:dark"]);
    expect(layerSummary(art({ finishRecipe: "matte-substrate" }))).toEqual(["F.Cu:clear"]);
    expect(layerSummary(art({ finishRecipe: "silkscreen", side: "bottom" }))).toEqual([
      "B.SilkS:dark",
    ]);
    expect(layerSummary(art({ finishRecipe: "light-window" }))).toEqual([
      "F.Cu:clear",
      "B.Cu:clear",
      "F.Mask:dark",
      "B.Mask:dark",
    ]);
    expect(layerSummary(art({ finishRecipe: "cutout" }))).toEqual(["Edge.Cuts:dark"]);
  });

  test("knockout silkscreen text compiles as clear polarity", () => {
    const geometry: ArtGeometry = {
      kind: "text",
      text: "VOL",
      x: 5,
      y: 5,
      fontSizeMm: 2,
      rotDeg: 0,
      knockout: true,
    };
    expect(layerSummary(art({ finishRecipe: "silkscreen", geometry }))).toEqual(["F.SilkS:clear"]);
  });

  test("copper art is cut around foreign-net tracks, vias and pads but joins its own net", () => {
    const doc = makeDoc({
      routes: {
        tracks: [
          {
            id: "t-sig",
            netId: "SIG",
            layer: "F.Cu",
            widthMm: 0.2,
            kind: "line",
            start: { x: -1, y: 5 },
            end: { x: 11, y: 5 },
          },
          {
            id: "t-gnd",
            netId: "GND",
            layer: "F.Cu",
            widthMm: 0.2,
            kind: "line",
            start: { x: 7, y: -1 },
            end: { x: 7, y: 11 },
          },
        ],
        vias: [
          {
            id: "v1",
            netId: "SIG",
            x: 2,
            y: 2,
            diameterMm: 0.6,
            drillMm: 0.3,
            layers: ["F.Cu", "B.Cu"],
          },
        ],
        zones: [],
      },
      components: [component({ x: 8, y: 8, pinNets: { "1": "SIG" } })],
    });
    const compiled = compileArtItem(doc, art({ finishRecipe: "enig-gold", netId: "GND" }));
    const copper = compiled.layers.find((l) => l.layer === "F.Cu")?.polygons ?? [];
    const mask = compiled.layers.find((l) => l.layer === "F.Mask")?.polygons ?? [];

    expect(compiled.issues).toEqual([]);
    expect(mask).toEqual(copper);
    expect(covers(copper, { x: 5, y: 5 })).toBe(false);
    expect(covers(copper, { x: 5, y: 5.29 })).toBe(false);
    expect(covers(copper, { x: 5, y: 5.32 })).toBe(true);
    expect(covers(copper, { x: 7, y: 2 })).toBe(true);
    expect(covers(copper, { x: 2, y: 2.49 })).toBe(false);
    expect(minDistance(copper, { x: 2, y: 2 })).toBeGreaterThanOrEqual(0.5);
    expect(covers(copper, { x: 8.69, y: 8 })).toBe(false);
    expect(covers(copper, { x: 8.72, y: 8 })).toBe(true);
  });

  test("isolated copper clears every net", () => {
    const doc = makeDoc({
      routes: {
        tracks: [
          {
            id: "t-gnd",
            netId: "GND",
            layer: "F.Cu",
            widthMm: 0.2,
            kind: "line",
            start: { x: 7, y: -1 },
            end: { x: 7, y: 11 },
          },
        ],
        vias: [],
        zones: [],
      },
    });
    const compiled = compileArtItem(
      doc,
      art({ finishRecipe: "raised-mask", isolatedCopper: true }),
    );
    expect(compiled.layers[0]?.polygons).toHaveLength(2);
  });

  test("copper-bearing art without net intent raises a validation issue", () => {
    const doc = makeDoc({
      art: [
        art({ id: "gold", finishRecipe: "enig-gold" }),
        art({ id: "raised", finishRecipe: "raised-mask" }),
        art({ id: "tied", finishRecipe: "enig-gold", netId: "GND" }),
        art({ id: "silk", finishRecipe: "silkscreen" }),
      ],
    });
    const { issues } = compileAllArt(doc);
    expect(issues.map((i) => [i.code, i.severity, i.itemIds[0]])).toEqual([
      ["art-copper-intent", "error", "gold"],
      ["art-copper-intent", "error", "raised"],
    ]);
  });
});

describe("sanitized svg import", () => {
  test("rejects scripts, inline handlers and external references", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" onload="alert(1)">
      <script>alert(1)</script>
      <foreignObject><div/></foreignObject>
      <use xlink:href="http://evil.test/sprite.svg#a"/>
      <image href="file:///etc/passwd"/>
      <a href="javascript:alert(1)"><rect width="1" height="1"/></a>
    </svg>`;
    const result = importSanitizedSvg(svg);
    expect(result.ok).toBe(false);
    const errors = result.ok ? [] : result.errors;
    expect(errors).toEqual(
      expect.arrayContaining([
        "<script> elements are not allowed",
        "<foreignObject> elements are not allowed",
        "inline script URIs are not allowed",
        'inline event handler "onload" on <svg> is not allowed',
        'external reference "http://evil.test/sprite.svg#a" on <use> is not allowed',
        "<image> elements are not allowed",
      ]),
    );
  });

  test("resolves units, viewBox, transforms, arcs and maps fills to recipes", () => {
    const svg = `<?xml version="1.0"?>
    <svg xmlns="http://www.w3.org/2000/svg" width="2cm" height="10mm" viewBox="0 0 200 100">
      <!-- comment -->
      <g id="Logo" transform="translate(10 10)">
        <rect width="50" height="20" fill="#d4af37"/>
      </g>
      <path d="M 100 10 h 40 v 40 h -40 z" fill="black"/>
      <path id="window" d="M150 50 a 20 20 0 1 0 40 0 a 20 20 0 1 0 -40 0 z" fill="#888"/>
      <circle cx="20" cy="80" r="10" style="fill:#ffffff"/>
      <rect x="0" y="0" width="10" height="20" transform="translate(100 60) rotate(90)" fill="#777" class="cut"/>
      <path d="M0 100 C 0 90 10 90 10 100 Q 15 90 20 100 Z" fill="black" fill-rule="evenodd"/>
    </svg>`;
    const result = importSanitizedSvg(svg, { recipeMap: { cut: "cutout" } });
    if (!result.ok) {
      throw new Error(result.errors.join("; "));
    }
    const recipes = result.items.map((i) => i.finishRecipe);
    expect(recipes).toEqual([
      "enig-gold",
      "raised-mask",
      "light-window",
      "silkscreen",
      "cutout",
      "raised-mask",
    ]);
    expect(result.sizeMm).toEqual({ widthMm: 20, heightMm: 10 });
    const polys = result.items.map((i) => (i.geometry.kind === "polygon" ? i.geometry.points : []));
    const gold = bounds([polys[0] ?? []]);
    expect(gold.minX).toBeCloseTo(1, 6);
    expect(gold.maxX).toBeCloseTo(6, 6);
    expect(gold.minY).toBeCloseTo(7, 6);
    expect(gold.maxY).toBeCloseTo(9, 6);
    const radii = (polys[2] ?? []).map((p) => Math.hypot(p.x - 17, p.y - 5));
    expect(Math.max(...radii)).toBeLessThanOrEqual(2 + 1e-6);
    expect(Math.min(...radii)).toBeGreaterThanOrEqual(2 - 0.01 - 1e-6);
    const rotated = bounds([polys[4] ?? []]);
    expect([rotated.minX, rotated.maxX, rotated.minY, rotated.maxY]).toEqual([
      expect.closeTo(8, 6),
      expect.closeTo(10, 6),
      expect.closeTo(3, 6),
      expect.closeTo(4, 6),
    ]);
    expect(result.bounds.minX).toBeCloseTo(0, 6);
    expect(result.bounds.maxY).toBeCloseTo(9, 6);
  });
});

function gradientImage(width: number, height: number): GrayImage {
  const pixels = Uint8Array.from({ length: width * height }, (_, i) =>
    Math.round(((i % width) / (width - 1)) * 255),
  );
  return { width, height, pixels };
}

function flatImage(width: number, height: number, value: number): GrayImage {
  return { width, height, pixels: new Uint8Array(width * height).fill(value) };
}

function meanRadius(dots: HalftoneDot[], predicate: (d: HalftoneDot) => boolean): number {
  const picked = dots.filter(predicate);
  return picked.reduce((sum, d) => sum + d.r, 0) / picked.length;
}

function minEdgeGap(dots: HalftoneDot[]): number {
  return Math.min(
    ...dots.flatMap((a, i) =>
      dots.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r),
    ),
  );
}

describe("raster halftone and vectorization", () => {
  const options = { x: 0, y: 0, widthMm: 10, pitchMm: 0.5, target: "silkscreen" as const };

  test("dot screen scales dot size with darkness and never emits sub-minimum dots", () => {
    const geom = generateDotScreenHalftone(gradientImage(40, 40), options);
    expect(geom.widthMm).toBeCloseTo(10, 6);
    expect(meanRadius(geom.dots, (d) => d.x < 3)).toBeGreaterThan(
      meanRadius(geom.dots, (d) => d.x > 7),
    );
    const faint = generateDotScreenHalftone(flatImage(20, 20, 248), options);
    expect(faint.dots.length).toBeGreaterThan(0);
    expect(Math.min(...faint.dots.map((d) => 2 * d.r))).toBeGreaterThanOrEqual(0.15);
  });

  test("bayer dither emits more dots where darker and clamps copper pitch", () => {
    const silk = generateBayerHalftone(gradientImage(40, 40), options);
    const left = silk.dots.filter((d) => d.x < 5).length;
    expect(left).toBeGreaterThan(silk.dots.length - left);

    const copper = generateBayerHalftone(gradientImage(40, 40), {
      ...options,
      pitchMm: 0.05,
      target: "copper",
    });
    expect(Math.min(...copper.dots.map((d) => 2 * d.r))).toBeGreaterThanOrEqual(
      FAB_MIN_FEATURE_MM.copper,
    );
    expect(minEdgeGap(copper.dots.slice(0, 400))).toBeGreaterThanOrEqual(0.127 - 1e-9);
  });

  test("floyd-steinberg reproduces mid gray at about half coverage", () => {
    const geom = generateFloydSteinbergHalftone(flatImage(40, 40, 128), options);
    const cells = Math.round(geom.widthMm / 0.5) * Math.round(geom.heightMm / 0.5);
    expect(geom.dots.length / cells).toBeGreaterThan(0.4);
    expect(geom.dots.length / cells).toBeLessThan(0.6);
    expect(minEdgeGap(geom.dots.slice(0, 300))).toBeGreaterThanOrEqual(0.15 - 1e-9);
  });

  test("vectorizer keeps solid shapes and drops features thinner than the fab minimum", () => {
    const image = flatImage(100, 100, 255);
    for (let y = 10; y < 40; y += 1) {
      image.pixels.fill(0, y * 100 + 10, y * 100 + 40);
    }
    image.pixels.fill(0, 70 * 100 + 5, 70 * 100 + 95);
    const result = vectorizeBitmap(image, { x: 0, y: 0, widthMm: 10, target: "copper" });
    expect(result.polygons).toHaveLength(1);
    const box = bounds(result.polygons);
    expect(box.minX).toBeCloseTo(1, 2);
    expect(box.maxX).toBeCloseTo(4, 2);
    expect(box.minY).toBeCloseTo(6, 2);
    expect(box.maxY).toBeCloseTo(9, 2);
  });
});

function testFontBuffer(): ArrayBuffer {
  const notdef = new Glyph({ name: ".notdef", unicode: 0, advanceWidth: 600, path: new Path() });
  const bar = new Path();
  bar.moveTo(100, 0);
  bar.lineTo(500, 0);
  bar.lineTo(500, 700);
  bar.quadraticCurveTo(300, 800, 100, 700);
  bar.close();
  const glyph = new Glyph({ name: "I", unicode: 73, advanceWidth: 600, path: bar });
  const font = new Font({
    familyName: "Probe",
    styleName: "Regular",
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    glyphs: [notdef, glyph],
  });
  return font.toArrayBuffer();
}

describe("vector typography", () => {
  test("built-in stroke font renders cap-height text out of the box", () => {
    const text = textToPolygons("TE-41", 2);
    expect(text.polarity).toBe("dark");
    expect(text.polygons.length).toBeGreaterThan(4);
    expect(text.bounds.maxY - text.bounds.minY).toBeCloseTo(2, 2);
  });

  test("pill badge inverts text into a rounded plate with glyph holes", () => {
    const plain = textToPolygons("REC", 2);
    const pill = textToPolygons("REC", 2, { pill: true });
    expect(pill.bounds.maxX - pill.bounds.minX).toBeGreaterThan(
      plain.bounds.maxX - plain.bounds.minX,
    );
    expect(covers(pill.polygons, { x: plain.bounds.minX - 0.5, y: 1 })).toBe(true);
    const stem = { x: 0.13, y: 1 };
    expect(covers(plain.polygons, stem)).toBe(true);
    expect(covers(pill.polygons, stem)).toBe(false);
  });

  test("knockout text is emitted as clear polarity", () => {
    expect(textToPolygons("OFF", 2, { knockout: true }).polarity).toBe("clear");
  });

  test("opentype fonts compile to polygons scaled to cap height", () => {
    const text = textToPolygonsFromFont(testFontBuffer(), "II", 3);
    expect(text.polygons).toHaveLength(2);
    expect(text.bounds.minY).toBeCloseTo(0, 6);
  });
});

describe("linked motifs", () => {
  const ticks: ArtGeometry = {
    kind: "radial-ticks",
    cx: 0,
    cy: 0,
    innerRadiusMm: 6,
    outerRadiusMm: 6.8,
    count: 41,
    startAngleDeg: 240,
    endAngleDeg: -60,
    majorEvery: 10,
    majorLengthMm: 1.4,
    strokeWidthMm: 0.2,
  };

  test("41-tick encoder scale follows its encoder through move and undo", () => {
    const encoder = component({ id: "ENC1", ref: "ENC1", x: 20, y: 20 });
    const scale = art({
      id: "dial",
      finishRecipe: "silkscreen",
      geometry: ticks,
      anchorComponentId: "ENC1",
      anchorOffset: { x: 0, y: 0 },
    });
    const before = makeDoc({ components: [encoder], art: [scale] });
    const moved = makeDoc({ components: [{ ...encoder, x: 30, y: 25 }], art: [scale] });

    const initial = compileAllArt(before).layers[0]?.polygons ?? [];
    const shifted = compileAllArt(moved).layers[0]?.polygons ?? [];
    expect(initial).toHaveLength(41);
    expect(shifted).toHaveLength(41);
    const a = bounds(initial);
    const b = bounds(shifted);
    expect(b.minX - a.minX).toBeCloseTo(10, 5);
    expect(b.maxY - a.maxY).toBeCloseTo(5, 5);
    expect(compileAllArt(before).layers[0]?.polygons).toEqual(initial);
  });

  test("radial ticks distinguish major ticks and add labels", () => {
    const plain = generateRadialTicksPolygons({ ...ticks, cx: 0, cy: 0 });
    const lengths = plain.map((poly) => Math.max(...poly.map((p) => Math.hypot(p.x, p.y))));
    expect(lengths.filter((l) => l > 7)).toHaveLength(5);
    const labelled = generateRadialTicksPolygons({ ...ticks, labels: ["0", "1", "2", "3", "4"] });
    expect(labelled.length).toBeGreaterThan(41);
  });
});

describe("panel hanger tabs", () => {
  test("snap-off hanger tab carries mouse bites, breakaway slots and a hanger hole", () => {
    const tab = generateHangerTabFeature({
      id: "hang",
      x: 32,
      y: 40,
      rotDeg: 0,
      widthMm: 12,
      heightMm: 8,
    });
    expect(tab.tab).toMatchObject({ kind: "hanger-tab", x: 32, y: 40, widthMm: 12, heightMm: 8 });
    const bites = tab.drills.filter((d) => d.id.startsWith("hang-bite"));
    expect(tab.mouseBite).toMatchObject({ kind: "mouse-bite", holeCount: bites.length });
    expect(bites.length).toBeGreaterThanOrEqual(5);
    expect(tab.drills.every((d) => !d.plated)).toBe(true);
    expect(bites.every((d) => Math.abs(d.y - 40) < 1e-9 && Math.abs(d.x - 32) <= 2.4)).toBe(true);
    expect(tab.slots.map((s) => [s.plated, s.widthMm])).toEqual([
      [false, 1],
      [false, 1],
    ]);
    expect(bounds([tab.outline]).maxY).toBeCloseTo(48, 6);

    const sideways = generateHangerTabFeature({
      id: "h2",
      x: 0,
      y: 0,
      rotDeg: 90,
      widthMm: 12,
      heightMm: 8,
    });
    expect(bounds([sideways.outline]).minX).toBeCloseTo(-8, 6);
  });

  test("mouse bites are evenly pitched and centered on the bridge", () => {
    const holes = generateMouseBiteDrills({
      idPrefix: "mb",
      start: { x: 0, y: 0 },
      end: { x: 4, y: 0 },
      holeDiameterMm: 0.5,
      pitchMm: 0.8,
    });
    expect(holes.map((h) => h.x)).toEqual([
      expect.closeTo(0.4, 9),
      expect.closeTo(1.2, 9),
      expect.closeTo(2, 9),
      expect.closeTo(2.8, 9),
      expect.closeTo(3.6, 9),
    ]);
    expect(holes.every((h) => h.drillMm === 0.5 && !h.plated)).toBe(true);
  });
});
