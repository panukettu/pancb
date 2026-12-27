// @ts-expect-error opentype.js 2.x ships no type declarations
import { parse } from "opentype.js";

import type { ArtGeometry, BBox2D, Point2D } from "../../types.ts";
import {
  CURVE_TOLERANCE_MM,
  type Frame2D,
  flattenCubic,
  flattenQuadratic,
  framePoint,
  fromPaths64,
  polygonBounds,
  strokePaths,
  subtractPaths,
  toPaths64,
  unionPaths,
} from "./geometry.ts";

export interface TextStyle {
  pill?: boolean;
  knockout?: boolean;
}

export interface TextPolygons {
  polygons: Point2D[][];
  polarity: "dark" | "clear";
  bounds: BBox2D;
}

type TextGeometry = Extract<ArtGeometry, { kind: "text" }>;

interface FontPathCommand {
  type: "M" | "L" | "C" | "Q" | "Z";
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

interface OpenTypeFont {
  unitsPerEm: number;
  tables: { os2?: { sCapHeight?: number } };
  getPath: (text: string, x: number, y: number, size: number) => { commands: FontPathCommand[] };
}

const parseFont: (buffer: ArrayBuffer) => OpenTypeFont = parse;

const GRID_ROWS = 6;
const ADVANCE_UNITS = 6;
const MIN_STROKE_MM = 0.15;
const STROKE_RATIO = 0.13;
const PILL_PAD_RATIO = 0.45;
const NOTDEF = "0006464000";

/* Geometric stroke font on a 4×6 grid: strokes split by spaces, points as "xy" digit pairs. */
const STROKE_FONT: Record<string, string> = {
  A: "0004264440 0343",
  B: "00063645443303 3342413000",
  C: "4536160501103041",
  D: "00063645413000",
  E: "46060040 0333",
  F: "460600 0333",
  G: "45361605011030414323",
  H: "0006 4046 0343",
  I: "1636 2620 1030",
  J: "4641301001",
  K: "0006 4602 1340",
  L: "060040",
  M: "0006234640",
  N: "00064046",
  O: "100105163645413010",
  P: "00063645443303",
  Q: "100105163645413010 2240",
  R: "00063645443303 2340",
  S: "453616050413334241301001",
  T: "0646 2620",
  U: "060110304146",
  V: "062046",
  W: "0610233046",
  X: "0640 0046",
  Y: "062346 2320",
  Z: "06460040",
  "0": "100105163645413010 1135",
  "1": "152620 1030",
  "2": "05163645440040",
  "3": "0516364544334241301001 1333",
  "4": "30360242",
  "5": "460603334241301001",
  "6": "4536160501103041423303",
  "7": "064610",
  "8": "13040516364544331302011030414233",
  "9": "4313040516364541301001",
  " ": "",
  "-": "1333",
  "+": "1333 2224",
  ".": "2020",
  ",": "2110",
  ":": "2121 2424",
  "/": "0046",
  "%": "0046 0505 4141",
  "=": "0242 0444",
  _: "0040",
  "(": "36252130",
  ")": "16252110",
  "!": "2622 2020",
  "?": "05163645442322 2020",
  "'": "2625",
  "<": "450341",
  ">": "054301",
};

function strokeGlyph(spec: string, originX: number, unit: number): Point2D[][] {
  return spec
    .split(" ")
    .filter((stroke) => stroke.length > 0)
    .map((stroke) =>
      Array.from({ length: stroke.length / 2 }, (_, i) => ({
        x: originX + Number(stroke[2 * i]) * unit,
        y: Number(stroke[2 * i + 1]) * unit,
      })),
    );
}

export function textStrokeMm(fontSizeMm: number) {
  return Math.max(MIN_STROKE_MM, fontSizeMm * STROKE_RATIO);
}

function strokeText(text: string, fontSizeMm: number): Point2D[][] {
  const strokeMm = textStrokeMm(fontSizeMm);
  const unit = (fontSizeMm - strokeMm) / GRID_ROWS;
  const strokes = Array.from(text.toUpperCase(), (char, i) =>
    strokeGlyph(STROKE_FONT[char] ?? NOTDEF, i * ADVANCE_UNITS * unit, unit),
  ).flat();
  const lifted = strokes.map((s) =>
    s.map((p) => ({ x: p.x + strokeMm / 2, y: p.y + strokeMm / 2 })),
  );
  return fromPaths64(strokePaths(lifted, strokeMm));
}

function styleGlyphs(glyphs: Point2D[][], fontSizeMm: number, style: TextStyle): TextPolygons {
  const polarity = style.knockout === true ? "clear" : "dark";
  if (glyphs.length === 0) {
    return { polygons: [], polarity, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  }
  const bounds = polygonBounds(glyphs);
  if (style.pill !== true) {
    return { polygons: glyphs, polarity, bounds };
  }
  const halfHeight = (bounds.maxY - bounds.minY) / 2 + fontSizeMm * PILL_PAD_RATIO;
  const midY = (bounds.minY + bounds.maxY) / 2;
  const spine = [
    { x: bounds.minX, y: midY },
    { x: bounds.maxX, y: midY },
  ];
  const pill = strokePaths([spine], 2 * halfHeight);
  const polygons = fromPaths64(subtractPaths(pill, toPaths64(glyphs)));
  return { polygons, polarity, bounds: polygonBounds(polygons) };
}

export function textToPolygons(
  text: string,
  fontSizeMm: number,
  style: TextStyle = {},
): TextPolygons {
  return styleGlyphs(strokeText(text, fontSizeMm), fontSizeMm, style);
}

function commandPoints(cmd: FontPathCommand, cur: Point2D, scale: number): Point2D[] {
  const at = (x = 0, y = 0): Point2D => ({ x: x * scale, y: -y * scale });
  const end = at(cmd.x, cmd.y);
  if (cmd.type === "C") {
    return flattenCubic(cur, at(cmd.x1, cmd.y1), at(cmd.x2, cmd.y2), end, CURVE_TOLERANCE_MM);
  }
  if (cmd.type === "Q") {
    return flattenQuadratic(cur, at(cmd.x1, cmd.y1), end, CURVE_TOLERANCE_MM);
  }
  return [end];
}

function fontContours(commands: FontPathCommand[], scale: number): Point2D[][] {
  const contours: Point2D[][] = [];
  let current: Point2D[] = [];
  for (const cmd of commands) {
    if (cmd.type === "M") {
      current = [];
      contours.push(current);
    }
    if (cmd.type !== "Z") {
      current.push(...commandPoints(cmd, current.at(-1) ?? { x: 0, y: 0 }, scale));
    }
  }
  return contours.filter((c) => c.length > 2);
}

export function textToPolygonsFromFont(
  fontBuffer: ArrayBuffer,
  text: string,
  fontSizeMm: number,
  style: TextStyle = {},
): TextPolygons {
  const font = parseFont(fontBuffer);
  const capUnits = font.tables.os2?.sCapHeight ?? font.unitsPerEm * 0.7;
  const path = font.getPath(text, 0, 0, font.unitsPerEm);
  const contours = fontContours(path.commands, fontSizeMm / capUnits);
  const glyphs = fromPaths64(unionPaths(toPaths64(contours)));
  return styleGlyphs(glyphs, fontSizeMm, style);
}

/** `mirrored` text reads correctly from the bottom of the board. */
export function layoutText(
  geometry: TextGeometry,
  rendered: TextPolygons,
  mirrored = false,
): TextPolygons {
  const { bounds } = rendered;
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const frame: Frame2D = { x: geometry.x, y: geometry.y, rotDeg: geometry.rotDeg };
  const polygons = rendered.polygons.map((poly) =>
    poly.map((p) => framePoint(frame, { x: mirrored ? cx - p.x : p.x - cx, y: p.y - cy })),
  );
  return { polygons, polarity: rendered.polarity, bounds: polygonBounds(polygons) };
}

export function textGeometryPolygons(geometry: TextGeometry, mirrored = false): TextPolygons {
  const style = { pill: geometry.pill, knockout: geometry.knockout };
  return layoutText(geometry, textToPolygons(geometry.text, geometry.fontSizeMm, style), mirrored);
}
