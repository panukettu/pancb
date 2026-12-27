import type {
  BBox2D,
  BBox3D,
  BodyPrimitive3D,
  BoardLayer,
  EmbeddedFootprint,
  Footprint3DSpec,
  FootprintGraphic,
  IpcDensity,
  MountType,
  Pad,
  PadShape,
  PasteGrid,
  Point2D,
} from "../../types.ts";

export interface Range {
  min: number;
  max: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface FilletGoals {
  toe: number;
  heel: number;
  side: number;
  courtyard: number;
}

export type LandFamily =
  | "chip"
  | "chip-small"
  | "gull-wing"
  | "gull-wing-fine"
  | "leadless"
  | "molded";

export const DENSITIES: IpcDensity[] = ["L", "N", "M"];

export const IPC_FILLETS: Record<LandFamily, Record<IpcDensity, FilletGoals>> = {
  chip: {
    M: { toe: 0.55, heel: 0, side: 0.05, courtyard: 0.5 },
    N: { toe: 0.35, heel: -0.05, side: 0, courtyard: 0.25 },
    L: { toe: 0.15, heel: -0.05, side: -0.05, courtyard: 0.1 },
  },
  "chip-small": {
    M: { toe: 0.3, heel: 0, side: 0.05, courtyard: 0.2 },
    N: { toe: 0.2, heel: 0, side: 0, courtyard: 0.15 },
    L: { toe: 0.1, heel: 0, side: -0.05, courtyard: 0.1 },
  },
  "gull-wing": {
    M: { toe: 0.55, heel: 0.45, side: 0.05, courtyard: 0.5 },
    N: { toe: 0.35, heel: 0.35, side: 0.03, courtyard: 0.25 },
    L: { toe: 0.15, heel: 0.25, side: 0.01, courtyard: 0.1 },
  },
  "gull-wing-fine": {
    M: { toe: 0.55, heel: 0.45, side: 0.01, courtyard: 0.5 },
    N: { toe: 0.35, heel: 0.35, side: -0.02, courtyard: 0.25 },
    L: { toe: 0.15, heel: 0.25, side: -0.04, courtyard: 0.1 },
  },
  leadless: {
    M: { toe: 0.4, heel: 0, side: -0.04, courtyard: 0.5 },
    N: { toe: 0.3, heel: 0, side: -0.04, courtyard: 0.25 },
    L: { toe: 0.2, heel: 0, side: -0.04, courtyard: 0.1 },
  },
  molded: {
    M: { toe: 0.25, heel: 0.8, side: 0.01, courtyard: 0.5 },
    N: { toe: 0.15, heel: 0.5, side: -0.05, courtyard: 0.25 },
    L: { toe: 0.07, heel: 0.2, side: -0.1, courtyard: 0.1 },
  },
};

export interface BgaGoals {
  landReduction: number;
  courtyard: number;
}

export const IPC_BGA: Record<IpcDensity, BgaGoals> = {
  M: { landReduction: 0.15, courtyard: 2 },
  N: { landReduction: 0.2, courtyard: 1 },
  L: { landReduction: 0.25, courtyard: 0.5 },
};

export interface ThtGoals {
  holeOverLead: number;
  annularRing: number;
  courtyard: number;
}

export const IPC_THT: Record<IpcDensity, ThtGoals> = {
  M: { holeOverLead: 0.25, annularRing: 0.45, courtyard: 0.5 },
  N: { holeOverLead: 0.2, annularRing: 0.35, courtyard: 0.25 },
  L: { holeOverLead: 0.15, annularRing: 0.25, courtyard: 0.1 },
};

export const FAB_TOLERANCE = 0.05;
export const PLACEMENT_TOLERANCE = 0.025;
export const SILK_WIDTH = 0.15;
export const SILK_PAD_CLEARANCE = 0.15 + SILK_WIDTH / 2;
export const SILK_BODY_OFFSET = 0.11;
export const COURTYARD_WIDTH = 0.05;
export const COURTYARD_GRID = 0.05;
export const CUTOUT_CLEARANCE = 0.3;
export const THT_PROTRUSION = 3.2;
const COMPACT_PTH_RING = 0.18;
export const ROUNDRECT_RATIO = 0.25;
const MIN_SILK_LENGTH = 0.2;
const PIN1_DOT_RADIUS = 0.15;

export const COLORS = {
  body: "#1d1d1b",
  metal: "#c9c9c4",
  gold: "#d9a938",
  ceramic: "#b9a27a",
  plastic: "#efeee8",
  tantalum: "#d9a21b",
  aluminium: "#a9adb1",
  led: "#f4f1e6",
  pcb: "#1f4d2b",
  glass: "#202a33",
  envelope: "#808080",
};

export const SMD_LAYERS: BoardLayer[] = ["F.Cu", "F.Paste", "F.Mask"];
export const THT_LAYERS: BoardLayer[] = ["F.Cu", "B.Cu", "F.Mask", "B.Mask"];
export const NPTH_LAYERS: BoardLayer[] = ["F.Mask", "B.Mask"];

const roundHalfAway = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));
const clean = (value: number): number => roundHalfAway(value * 1_000_000) / 1_000_000 + 0;
export const roundTo = (value: number, step: number): number =>
  clean(roundHalfAway(clean(value / step)) * step);
export const ceilTo = (value: number, step: number): number =>
  clean(Math.ceil(clean(value / step)) * step);
export const floorTo = (value: number, step: number): number =>
  clean(Math.floor(clean(value / step)) * step);
export const mm = (value: number): number => roundTo(value, 0.001);
export const fmt = (value: number): string => String(mm(value));
export const tol = (nominal: number, plusMinus: number): Range => ({
  min: mm(nominal - plusMinus),
  max: mm(nominal + plusMinus),
});
export const seq = (first: number, count: number): string[] =>
  Array.from({ length: count }, (_, index) => String(first + index));
export const centered = (count: number, pitch: number): number[] =>
  Array.from({ length: count }, (_, index) => mm((index - (count - 1) / 2) * pitch));

export function pick<T>(table: Record<string, T>, key: string): T {
  const value = table[key];
  if (value === undefined) {
    throw new Error(`unknown variant "${key}"`);
  }
  return value;
}

export function slug(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9.]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

export interface LeadDims {
  span: Range;
  lead: Range;
  width: Range;
}

export interface Land {
  length: number;
  width: number;
  rowSpan: number;
}

const rss = (...values: number[]): number => Math.hypot(...values);

/** IPC-7351B Z/G/X land solve with RMS tolerance stacking; `rowSpan` is the pad centre distance. */
export function solveLand(dims: LeadDims, goals: FilletGoals): Land {
  const cl = dims.span.max - dims.span.min;
  const ct = dims.lead.max - dims.lead.min;
  const cw = dims.width.max - dims.width.min;
  const sMin = dims.span.min - 2 * dims.lead.max;
  const sMax = dims.span.max - 2 * dims.lead.min;
  const csRms = rss(cl, ct, ct);
  const sMaxRms = sMax - (sMax - sMin - csRms) / 2;
  const z = ceilTo(
    dims.span.min + 2 * goals.toe + rss(cl, FAB_TOLERANCE, PLACEMENT_TOLERANCE),
    0.01,
  );
  const g = floorTo(
    sMaxRms - 2 * goals.heel - rss(csRms, FAB_TOLERANCE, PLACEMENT_TOLERANCE),
    0.01,
  );
  const x = ceilTo(
    dims.width.min + 2 * goals.side + rss(cw, FAB_TOLERANCE, PLACEMENT_TOLERANCE),
    0.01,
  );
  return { length: mm((z - g) / 2), width: x, rowSpan: mm((z + g) / 2) };
}

export function gullWingGoals(pitch: number, density: IpcDensity): FilletGoals {
  return IPC_FILLETS[pitch <= 0.625 ? "gull-wing-fine" : "gull-wing"][density];
}

export interface ThtLand {
  drill: number;
  pad: number;
}

export function compactLandWidth(drill: number): number {
  return mm(drill + 2 * COMPACT_PTH_RING);
}

export function thtLand(
  leadDiameter: number,
  density: IpcDensity,
  maxPad = Number.POSITIVE_INFINITY,
): ThtLand {
  const goals = IPC_THT[density];
  const drill = ceilTo(leadDiameter + goals.holeOverLead, 0.05);
  return { drill, pad: mm(Math.min(ceilTo(drill + 2 * goals.annularRing, 0.05), maxPad)) };
}

export function bgaLand(ballDiameter: number, density: IpcDensity): number {
  return roundTo(ballDiameter * (1 - IPC_BGA[density].landReduction), 0.01);
}

/** Toe-goal delta against nominal density, for table-driven lands that scale with L/N/M. */
export function toeDelta(family: LandFamily, density: IpcDensity): number {
  return mm(IPC_FILLETS[family][density].toe - IPC_FILLETS[family].N.toe);
}

interface RotationRule {
  pattern: RegExp;
  deg: number;
}

const JLCPCB_ROTATIONS: RotationRule[] = [
  { pattern: /^(?:sot-?(?:23|223|89|323|353|363)|sc-?70)/, deg: 180 },
  { pattern: /^(?:qfn|dfn|son|mlf|lqfp|tqfp|soic|sop|ssop|tssop|msop|qsop)/, deg: 270 },
  { pattern: /^(?:tantalum|cp-elec|sod|sma|smb|smc|dpak|d2pak|to-252|to-263)/, deg: 180 },
  { pattern: /^chip-array/, deg: 90 },
  { pattern: /^(?:pin|socket)-header-1x\d+-2\.54-straight/, deg: 270 },
  { pattern: /^jst-(?:gh|ph)/, deg: 180 },
];

/** JLCPCB placement zero-orientation offset (degrees CCW) relative to IPC-7351 zero orientation. */
export function jlcpcbZeroRotation(family: string): number {
  const key = family.toLowerCase();
  return JLCPCB_ROTATIONS.find((rule) => rule.pattern.test(key))?.deg ?? 0;
}

export type ParamValue = number | string | boolean | string[];
export type FootprintParams = Record<string, ParamValue>;

export interface NumberParam {
  key: string;
  kind: "number";
  default: number;
  min: number;
  max: number;
  multipleOf?: number;
}

export interface EnumParam {
  key: string;
  kind: "enum";
  default: string;
  options: string[];
}

export interface BooleanParam {
  key: string;
  kind: "boolean";
  default: boolean;
}

export interface ListParam {
  key: string;
  kind: "list";
  default: string[];
}

export type ParamSpec = NumberParam | EnumParam | BooleanParam | ListParam;

export const DENSITY_PARAM: EnumParam = {
  key: "density",
  kind: "enum",
  default: "N",
  options: DENSITIES,
};

export type FamilyGroup =
  | "smd-passives"
  | "tht-passives"
  | "discretes"
  | "leaded-ics"
  | "arrays"
  | "connectors"
  | "hmi"
  | "mechanical";

export interface FootprintFamily {
  id: string;
  label: string;
  group: FamilyGroup;
  mount: MountType;
  keywords: string[];
  params: ParamSpec[];
  generate: (params: FootprintParams) => EmbeddedFootprint;
}

function numberValid(spec: NumberParam, value: ParamValue): boolean {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return false;
  }
  const aligned = spec.multipleOf === undefined || clean(value / spec.multipleOf) % 1 === 0;
  return aligned && value >= spec.min && value <= spec.max;
}

function paramValid(spec: ParamSpec, value: ParamValue): boolean {
  if (spec.kind === "number") {
    return numberValid(spec, value);
  }
  if (spec.kind === "enum") {
    return typeof value === "string" && spec.options.includes(value);
  }
  if (spec.kind === "boolean") {
    return typeof value === "boolean";
  }
  return Array.isArray(value);
}

/** Fills defaults and rejects unknown keys, wrong types, out-of-range numbers, and unknown options. */
export function resolveParams(
  specs: ParamSpec[],
  input: Partial<FootprintParams>,
): FootprintParams {
  const known = new Set(specs.map((spec) => spec.key));
  const unknown = Object.keys(input).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new Error(`unknown footprint params: ${unknown.join(", ")}`);
  }
  const entries = specs.map((spec): [string, ParamValue] => [
    spec.key,
    input[spec.key] ?? spec.default,
  ]);
  const invalid = entries.filter(([key, value]) => !paramValid(specOf(specs, key), value));
  if (invalid.length > 0) {
    throw new Error(`invalid footprint params: ${invalid.map(([key]) => key).join(", ")}`);
  }
  return Object.fromEntries(entries);
}

function specOf(specs: ParamSpec[], key: string): ParamSpec {
  const spec = specs.find((candidate) => candidate.key === key);
  if (!spec) {
    throw new Error(`unknown footprint param ${key}`);
  }
  return spec;
}

export function num(params: FootprintParams, key: string): number {
  const value = params[key];
  if (typeof value !== "number") {
    throw new TypeError(`footprint param ${key} must be a number`);
  }
  return value;
}

export function text(params: FootprintParams, key: string): string {
  const value = params[key];
  if (typeof value !== "string") {
    throw new TypeError(`footprint param ${key} must be a string`);
  }
  return value;
}

export function flag(params: FootprintParams, key: string): boolean {
  const value = params[key];
  if (typeof value !== "boolean") {
    throw new TypeError(`footprint param ${key} must be a boolean`);
  }
  return value;
}

export function list(params: FootprintParams, key: string): string[] {
  const value = params[key];
  if (!Array.isArray(value)) {
    throw new TypeError(`footprint param ${key} must be a list`);
  }
  return value;
}

export const enumNumber = (params: FootprintParams, key: string): number =>
  Number.parseFloat(text(params, key));

export function densityOf(params: FootprintParams): IpcDensity {
  const value = text(params, "density");
  const density = DENSITIES.find((candidate) => candidate === value);
  if (!density) {
    throw new Error(`unknown IPC density ${value}`);
  }
  return density;
}

export function rotatePoint(point: Point2D, deg: number): Point2D {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

export const roundPoint = (point: Point2D): Point2D => ({ x: mm(point.x), y: mm(point.y) });

export function pointsBox(points: Point2D[]): BBox2D {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

export function rectCorners(size: Size): Point2D[] {
  const hw = size.w / 2;
  const hh = size.h / 2;
  return [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh },
  ];
}

export function padOutline(pad: Pad): Point2D[] {
  const local =
    pad.shape === "polygon" && pad.polygon
      ? pad.polygon
      : rectCorners({ w: pad.widthMm, h: pad.heightMm });
  return local.map((point) => {
    const turned = rotatePoint(point, pad.rotDeg);
    return { x: turned.x + pad.x, y: turned.y + pad.y };
  });
}

export function padBox(pad: Pad): BBox2D {
  if (pad.shape === "circle") {
    return boxAround({ x: pad.x, y: pad.y }, { w: pad.widthMm, h: pad.widthMm });
  }
  return pointsBox(padOutline(pad));
}

export function boxAround(center: Point2D, size: Size): BBox2D {
  return {
    minX: center.x - size.w / 2,
    minY: center.y - size.h / 2,
    maxX: center.x + size.w / 2,
    maxY: center.y + size.h / 2,
  };
}

export function unionBox(boxes: BBox2D[]): BBox2D {
  return {
    minX: Math.min(...boxes.map((box) => box.minX)),
    minY: Math.min(...boxes.map((box) => box.minY)),
    maxX: Math.max(...boxes.map((box) => box.maxX)),
    maxY: Math.max(...boxes.map((box) => box.maxY)),
  };
}

export function expandBox(box: BBox2D, by: number): BBox2D {
  return { minX: box.minX - by, minY: box.minY - by, maxX: box.maxX + by, maxY: box.maxY + by };
}

export function courtyardOf(boxes: BBox2D[], excess: number): BBox2D {
  const grown = expandBox(unionBox(boxes), excess);
  return {
    minX: floorTo(grown.minX, COURTYARD_GRID),
    minY: floorTo(grown.minY, COURTYARD_GRID),
    maxX: ceilTo(grown.maxX, COURTYARD_GRID),
    maxY: ceilTo(grown.maxY, COURTYARD_GRID),
  };
}

export function boxContains(outer: BBox2D, inner: BBox2D): boolean {
  const eps = 1e-6;
  return (
    inner.minX >= outer.minX - eps &&
    inner.minY >= outer.minY - eps &&
    inner.maxX <= outer.maxX + eps &&
    inner.maxY <= outer.maxY + eps
  );
}

export interface PadPlacement {
  number: string;
  at: Point2D;
  size: Size;
  shape?: PadShape;
  rotDeg?: number;
}

export interface ThtPadPlacement extends PadPlacement {
  drill: number;
  slot?: number;
}

function padBase(placement: PadPlacement, shape: PadShape): Omit<Pad, "mount" | "layers"> {
  return {
    number: placement.number,
    x: mm(placement.at.x),
    y: mm(placement.at.y),
    widthMm: mm(placement.size.w),
    heightMm: mm(placement.size.h),
    rotDeg: placement.rotDeg ?? 0,
    shape,
    roundRectRatio: shape === "roundrect" ? ROUNDRECT_RATIO : undefined,
  };
}

export function smdPad(placement: PadPlacement): Pad {
  return {
    ...padBase(placement, placement.shape ?? "roundrect"),
    mount: "smd",
    layers: SMD_LAYERS,
  };
}

export function thtPad(placement: ThtPadPlacement): Pad {
  return {
    ...padBase(placement, placement.shape ?? "circle"),
    mount: "tht",
    drillMm: mm(placement.drill),
    slotLengthMm: placement.slot === undefined ? undefined : mm(placement.slot),
    layers: THT_LAYERS,
  };
}

export interface HolePlacement {
  at: Point2D;
  drill: number;
  slot?: number;
}

export function npthPad(hole: HolePlacement): Pad {
  const length = hole.slot ?? hole.drill;
  return {
    ...padBase({ number: "", at: hole.at, size: { w: length, h: hole.drill } }, "oval"),
    shape: hole.slot === undefined ? "circle" : "oval",
    mount: "npth",
    drillMm: mm(hole.drill),
    slotLengthMm: hole.slot === undefined ? undefined : mm(hole.slot),
    layers: NPTH_LAYERS,
  };
}

export type Side = "left" | "bottom" | "right" | "top";

interface SideFrame {
  normal: Point2D;
  along: Point2D;
}

const SIDE_FRAMES: Record<Side, SideFrame> = {
  left: { normal: { x: -1, y: 0 }, along: { x: 0, y: -1 } },
  bottom: { normal: { x: 0, y: -1 }, along: { x: 1, y: 0 } },
  right: { normal: { x: 1, y: 0 }, along: { x: 0, y: 1 } },
  top: { normal: { x: 0, y: 1 }, along: { x: -1, y: 0 } },
};

/** Pad row on one package side, numbered counter-clockwise; "" leaves an empty lead slot. */
export interface PadRow {
  side: Side;
  numbers: string[];
  pitch: number;
  offset: number;
  land: Size;
  shape?: PadShape;
}

export function rowPoints(side: Side, count: number, pitch: number, offset: number): Point2D[] {
  const frame = SIDE_FRAMES[side];
  return centered(count, pitch).map((along) => ({
    x: mm(frame.normal.x * offset + frame.along.x * along),
    y: mm(frame.normal.y * offset + frame.along.y * along),
  }));
}

export function rowPads(row: PadRow): Pad[] {
  const frame = SIDE_FRAMES[row.side];
  const size = frame.normal.x === 0 ? { w: row.land.h, h: row.land.w } : row.land;
  const points = rowPoints(row.side, row.numbers.length, row.pitch, row.offset);
  return row.numbers.flatMap((number, index) => {
    const at = points[index];
    return number === "" || !at ? [] : [smdPad({ number, at, size, shape: row.shape })];
  });
}

export function dualRowPads(count: number, pitch: number, land: Land): Pad[] {
  const half = count / 2;
  const base = { pitch, offset: land.rowSpan / 2, land: { w: land.length, h: land.width } };
  return [
    ...rowPads({ ...base, side: "left", numbers: seq(1, half) }),
    ...rowPads({ ...base, side: "right", numbers: seq(half + 1, half) }),
  ];
}

export function quadRowPads(perSide: number, pitch: number, lands: [Land, Land]): Pad[] {
  const [across, along] = lands;
  const sides: Side[] = ["left", "bottom", "right", "top"];
  return sides.flatMap((side, index) => {
    const land = side === "left" || side === "right" ? across : along;
    return rowPads({
      side,
      numbers: seq(1 + index * perSide, perSide),
      pitch,
      offset: land.rowSpan / 2,
      land: { w: land.length, h: land.width },
    });
  });
}

export function twoTerminalPads(land: Land, shape: PadShape = "roundrect"): Pad[] {
  const size = { w: land.length, h: land.width };
  return [
    smdPad({ number: "1", at: { x: -land.rowSpan / 2, y: 0 }, size, shape }),
    smdPad({ number: "2", at: { x: land.rowSpan / 2, y: 0 }, size, shape }),
  ];
}

export function autoPasteGrid(size: Size): PasteGrid {
  return {
    rows: Math.max(1, Math.ceil(size.h / 1.3)),
    cols: Math.max(1, Math.ceil(size.w / 1.3)),
    gapMm: 0.2,
  };
}

export const withoutPaste = (pad: Pad): Pad => ({
  ...pad,
  layers: pad.layers.filter((layer) => layer !== "F.Paste" && layer !== "B.Paste"),
});

export interface ThermalViaSpec {
  number: string;
  area: Size;
  drill: number;
  pitch: number;
}

export function thermalVias(spec: ThermalViaSpec): Pad[] {
  const pad = mm(spec.drill + 0.3);
  const count = (length: number): number =>
    Math.max(1, Math.floor((length - pad) / spec.pitch) + 1);
  const xs = centered(count(spec.area.w), spec.pitch);
  const ys = centered(count(spec.area.h), spec.pitch);
  return ys.flatMap((y) =>
    xs.map((x) => ({
      ...thtPad({ number: spec.number, at: { x, y }, size: { w: pad, h: pad }, drill: spec.drill }),
      layers: ["F.Cu", "B.Cu"] satisfies BoardLayer[],
    })),
  );
}

export interface ExposedPadSpec {
  number: string;
  size: Size;
  paste: PasteGrid;
}

export function exposedPad(spec: ExposedPadSpec): Pad {
  return {
    ...smdPad({ number: spec.number, at: { x: 0, y: 0 }, size: spec.size, shape: "rect" }),
    pasteSegmented: spec.paste,
  };
}

interface SilkEdge {
  horizontal: boolean;
  at: number;
  span: Range;
}

function subtractIntervals(span: Range, cuts: Range[]): Range[] {
  const pieces: Range[] = [];
  let cursor = span.min;
  for (const cut of cuts.toSorted((a, b) => a.min - b.min)) {
    if (cut.min > cursor) {
      pieces.push({ min: cursor, max: Math.min(cut.min, span.max) });
    }
    cursor = Math.max(cursor, cut.max);
  }
  if (cursor < span.max) {
    pieces.push({ min: cursor, max: span.max });
  }
  return pieces.filter((piece) => piece.max - piece.min >= MIN_SILK_LENGTH);
}

function edgeCuts(edge: SilkEdge, keepouts: BBox2D[]): Range[] {
  return keepouts.flatMap((box) => {
    if (edge.horizontal) {
      return box.minY <= edge.at && edge.at <= box.maxY ? [{ min: box.minX, max: box.maxX }] : [];
    }
    return box.minX <= edge.at && edge.at <= box.maxX ? [{ min: box.minY, max: box.maxY }] : [];
  });
}

function silkLine(edge: SilkEdge, piece: Range): FootprintGraphic {
  const points = edge.horizontal
    ? [
        { x: piece.min, y: edge.at },
        { x: piece.max, y: edge.at },
      ]
    : [
        { x: edge.at, y: piece.min },
        { x: edge.at, y: piece.max },
      ];
  return { layer: "F.SilkS", kind: "line", points: points.map(roundPoint), widthMm: SILK_WIDTH };
}

/** Rectangular silk outline split around pad keepouts so silk never lands on copper. */
export function silkOutline(box: BBox2D, keepouts: BBox2D[]): FootprintGraphic[] {
  const edges: SilkEdge[] = [
    { horizontal: true, at: box.minY, span: { min: box.minX, max: box.maxX } },
    { horizontal: true, at: box.maxY, span: { min: box.minX, max: box.maxX } },
    { horizontal: false, at: box.minX, span: { min: box.minY, max: box.maxY } },
    { horizontal: false, at: box.maxX, span: { min: box.minY, max: box.maxY } },
  ];
  return edges.flatMap((edge) =>
    subtractIntervals(edge.span, edgeCuts(edge, keepouts)).map((piece) => silkLine(edge, piece)),
  );
}

export function circleGraphic(
  layer: BoardLayer,
  center: Point2D,
  radius: number,
): FootprintGraphic {
  return {
    layer,
    kind: "circle",
    center: roundPoint(center),
    radiusMm: mm(radius),
    widthMm: SILK_WIDTH,
  };
}

export function rectGraphic(layer: BoardLayer, box: BBox2D, width: number): FootprintGraphic {
  return {
    layer,
    kind: "rect",
    points: [roundPoint({ x: box.minX, y: box.minY }), roundPoint({ x: box.maxX, y: box.maxY })],
    widthMm: width,
  };
}

export function lineGraphic(layer: BoardLayer, from: Point2D, to: Point2D): FootprintGraphic {
  return { layer, kind: "line", points: [roundPoint(from), roundPoint(to)], widthMm: SILK_WIDTH };
}

export function pin1Dot(at: Point2D): FootprintGraphic {
  return {
    layer: "F.SilkS",
    kind: "circle",
    center: roundPoint(at),
    radiusMm: PIN1_DOT_RADIUS,
    widthMm: 2 * PIN1_DOT_RADIUS,
    fill: true,
  };
}

export interface BoxSpec {
  at: Point2D;
  z: number;
  size: Size;
  dz: number;
  color: string;
  name: string;
  rotDeg?: number;
}

/** Boxes are placed by x/y centre and z base; cylinders by the centre of their start cap. */
export function box3d(spec: BoxSpec): BodyPrimitive3D {
  return {
    kind: "box",
    x: mm(spec.at.x),
    y: mm(spec.at.y),
    z: mm(spec.z),
    dx: mm(spec.size.w),
    dy: mm(spec.size.h),
    dz: mm(spec.dz),
    rotDeg: spec.rotDeg,
    color: spec.color,
    name: spec.name,
  };
}

export type Axis = "x" | "y" | "z";

export interface CylinderSpec {
  at: Point2D;
  z: number;
  radius: number;
  height: number;
  axis: Axis;
  color: string;
  name: string;
}

export function cylinder3d(spec: CylinderSpec): BodyPrimitive3D {
  return {
    kind: "cylinder",
    x: mm(spec.at.x),
    y: mm(spec.at.y),
    z: mm(spec.z),
    radiusMm: mm(spec.radius),
    heightMm: mm(spec.height),
    axis: spec.axis,
    color: spec.color,
    name: spec.name,
  };
}

export type CutoutBoxSpec = Omit<BoxSpec, "color" | "rotDeg">;
export type CutoutCylinderSpec = Omit<CylinderSpec, "color">;

export function cutoutBox(spec: CutoutBoxSpec): BodyPrimitive3D {
  return {
    kind: "cutout-box",
    x: mm(spec.at.x),
    y: mm(spec.at.y),
    z: mm(spec.z),
    dx: mm(spec.size.w),
    dy: mm(spec.size.h),
    dz: mm(spec.dz),
    clearanceMm: CUTOUT_CLEARANCE,
    name: spec.name,
  };
}

export function cutoutCylinder(spec: CutoutCylinderSpec): BodyPrimitive3D {
  return {
    kind: "cutout-cylinder",
    x: mm(spec.at.x),
    y: mm(spec.at.y),
    z: mm(spec.z),
    radiusMm: mm(spec.radius),
    heightMm: mm(spec.height),
    axis: spec.axis,
    clearanceMm: CUTOUT_CLEARANCE,
    name: spec.name,
  };
}

const extent = (start: number, length: number): Range => ({
  min: Math.min(start, start + length),
  max: Math.max(start, start + length),
});

function cylinderBounds(
  primitive: Extract<BodyPrimitive3D, { kind: "cylinder" | "cutout-cylinder" }>,
): BBox3D {
  const r = primitive.radiusMm;
  const axis = primitive.axis ?? "z";
  const along = (value: number, own: Axis): Range =>
    axis === own ? extent(value, primitive.heightMm) : { min: value - r, max: value + r };
  const x = along(primitive.x, "x");
  const y = along(primitive.y, "y");
  const z = along(primitive.z, "z");
  return { minX: x.min, maxX: x.max, minY: y.min, maxY: y.max, minZ: z.min, maxZ: z.max };
}

export function primitiveBounds(primitive: BodyPrimitive3D): BBox3D {
  if (primitive.kind === "cylinder" || primitive.kind === "cutout-cylinder") {
    return cylinderBounds(primitive);
  }
  const turn = primitive.kind === "box" ? (primitive.rotDeg ?? 0) : 0;
  const corners = rectCorners({ w: primitive.dx, h: primitive.dy }).map((corner) =>
    rotatePoint(corner, turn),
  );
  const flat = pointsBox(corners.map((c) => ({ x: c.x + primitive.x, y: c.y + primitive.y })));
  return { ...flat, minZ: primitive.z, maxZ: primitive.z + primitive.dz };
}

export function unionBounds3D(primitives: BodyPrimitive3D[]): BBox3D {
  const bounds = primitives.map(primitiveBounds);
  return {
    ...unionBox(bounds),
    minZ: Math.min(...bounds.map((b) => b.minZ)),
    maxZ: Math.max(...bounds.map((b) => b.maxZ)),
  };
}

export function envelopeOf(primitives: BodyPrimitive3D[]): BodyPrimitive3D {
  const b = unionBounds3D(primitives);
  return box3d({
    at: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 },
    z: b.minZ,
    size: { w: b.maxX - b.minX, h: b.maxY - b.minY },
    dz: b.maxZ - b.minZ,
    color: COLORS.envelope,
    name: "envelope",
  });
}

interface ThtLead {
  lengthMm: number;
  diameterMm?: number;
}

export interface BodySpec {
  size: Size;
  height: number;
  at?: Point2D;
  standoff?: number;
  round?: boolean;
  color: string;
}

export type FootprintDraft = {
  name: string;
  family: string;
  packageKey: string;
  mount: MountType;
  density?: IpcDensity;
  pads: Pad[];
  thtLead?: ThtLead;
  vias?: Pad[];
  body?: BodySpec;
  silk?: boolean;
  pin1Mark?: boolean;
  pin1Number?: string;
  graphics?: FootprintGraphic[];
  detailed?: BodyPrimitive3D[];
  cutoutTools?: BodyPrimitive3D[];
} & ({ courtyardExcess: number } | { courtyardSize: Size });

const bodyCenter = (body: BodySpec): Point2D => body.at ?? { x: 0, y: 0 };

function bodyPrimitive(body: BodySpec): BodyPrimitive3D {
  const z = body.standoff ?? 0;
  if (body.round) {
    return cylinder3d({
      at: bodyCenter(body),
      z,
      radius: body.size.w / 2,
      height: body.height - z,
      axis: "z",
      color: body.color,
      name: "body",
    });
  }
  return box3d({
    at: bodyCenter(body),
    z,
    size: body.size,
    dz: body.height - z,
    color: body.color,
    name: "body",
  });
}

function terminalPrimitive(pad: Pad, lead?: ThtLead): BodyPrimitive3D[] {
  if (pad.mount === "smd") {
    return [
      box3d({
        at: pad,
        z: 0,
        size: { w: pad.widthMm * 0.8, h: pad.heightMm * 0.8 },
        dz: 0.15,
        rotDeg: pad.rotDeg,
        color: COLORS.metal,
        name: `lead-${pad.number}`,
      }),
    ];
  }
  if (pad.mount === "npth") {
    return [];
  }
  const length = lead?.lengthMm ?? THT_PROTRUSION;
  const diameter = lead?.diameterMm ?? (pad.drillMm ?? 0.6) * 0.7;
  return [
    cylinder3d({
      at: pad,
      z: -length,
      radius: diameter / 2,
      height: length + 1,
      axis: "z",
      color: COLORS.metal,
      name: `lead-${pad.number}`,
    }),
  ];
}

function buildModel(draft: FootprintDraft): Footprint3DSpec {
  const bodies = draft.detailed ?? (draft.body ? [bodyPrimitive(draft.body)] : []);
  const detailed =
    bodies.length > 0
      ? [...bodies, ...draft.pads.flatMap((p) => terminalPrimitive(p, draft.thtLead))]
      : [];
  const envelopes = detailed.length > 0 ? [envelopeOf(detailed)] : [];
  const top = envelopes.length > 0 ? unionBounds3D(envelopes).maxZ : 0;
  return { bodyHeightMm: mm(top), envelopes, detailed, cutoutTools: draft.cutoutTools ?? [] };
}

function bodyOutline(body: BodySpec): BBox2D {
  return boxAround(bodyCenter(body), body.size);
}

const pin1Of = (draft: FootprintDraft): Pad | undefined =>
  draft.pads.find((pad) => pad.number === (draft.pin1Number ?? "1"));

function pin1Mark(pad: Pad, outline: BBox2D, keepouts: BBox2D[]): FootprintGraphic {
  const diameter = 2 * PIN1_DOT_RADIUS;
  const right = Math.min(padBox(pad).minX - SILK_PAD_CLEARANCE, outline.minX);
  const blocked = keepouts.some(
    (box) =>
      box.minX < right &&
      box.maxX > right - 2 * diameter &&
      box.minY < pad.y + diameter &&
      box.maxY > pad.y - diameter,
  );
  if (blocked) {
    const top = Math.max(outline.maxY, ...keepouts.map((box) => box.maxY));
    return pin1Dot({ x: pad.x, y: top + diameter });
  }
  return pin1Dot({ x: right - diameter, y: pad.y });
}

function roundSilkGap(center: Point2D, radius: number, pad: Pad): number {
  if (pad.shape === "circle") {
    const distance = Math.hypot(pad.x - center.x, pad.y - center.y);
    const reach = pad.widthMm / 2 + SILK_PAD_CLEARANCE;
    return Math.abs(distance - radius) <= reach ? Math.abs(pad.y - center.y) + reach : 0;
  }
  const box = padBox(pad);
  const nearX = Math.max(0, box.minX - center.x, center.x - box.maxX);
  const nearY = Math.max(0, box.minY - center.y, center.y - box.maxY);
  const farX = Math.max(box.maxX - center.x, center.x - box.minX);
  const farY = Math.max(box.maxY - center.y, center.y - box.minY);
  const inner = Math.hypot(nearX, nearY) - SILK_PAD_CLEARANCE;
  const outer = Math.hypot(farX, farY) + SILK_PAD_CLEARANCE;
  return inner <= radius && radius <= outer ? farY + SILK_PAD_CLEARANCE : 0;
}

function roundSilk(body: BodySpec, pads: Pad[]): FootprintGraphic[] {
  const center = bodyCenter(body);
  const radius = body.size.w / 2 + SILK_BODY_OFFSET;
  const gap = Math.max(0, ...pads.map((pad) => roundSilkGap(center, radius, pad)));
  if (!gap) {
    return [circleGraphic("F.SilkS", center, radius)];
  }
  if (gap >= radius) {
    return [];
  }
  const dx = Math.sqrt(radius ** 2 - gap ** 2);
  return [-1, 1].map((sign) => ({
    layer: "F.SilkS",
    kind: "arc",
    points: [
      { x: center.x - dx, y: center.y + sign * gap },
      { x: center.x, y: center.y + sign * radius },
      { x: center.x + dx, y: center.y + sign * gap },
    ].map(roundPoint),
    widthMm: SILK_WIDTH,
  }));
}

function draftSilk(draft: FootprintDraft, pads: Pad[], keepouts: BBox2D[]): FootprintGraphic[] {
  if (!draft.body || draft.silk === false) {
    return [];
  }
  const outline = expandBox(bodyOutline(draft.body), SILK_BODY_OFFSET);
  const silk = draft.body.round ? roundSilk(draft.body, pads) : silkOutline(outline, keepouts);
  const pin = pin1Of(draft);
  if (draft.pin1Mark && pin) {
    silk.push(pin1Mark(pin, outline, keepouts));
  }
  return silk;
}

const UINT32 = 4_294_967_296;
const HASH_SEED_1 = 2_166_136_261;
const HASH_SEED_2 = 374_761_393;
const HASH_PRIME_1 = 16_777_619;
const HASH_PRIME_2 = 2_246_822_519;
const HASH_MIX_1 = 2_246_822_507;
const HASH_MIX_2 = 3_266_489_917;

function canonicalValue(_key: string, value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

const toUint32 = (value: number): number => (value < 0 ? value + UINT32 : value);

function hex32(value: number): string {
  return toUint32(value).toString(16).padStart(8, "0");
}

function digestHex(input: string): string {
  let h1 = HASH_SEED_1;
  let h2 = HASH_SEED_2;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 + code, HASH_PRIME_1);
    h2 = Math.imul(h2 + code + Math.imul(i + 1, 31), HASH_PRIME_2);
  }
  h1 = Math.imul(h1 + Math.trunc(toUint32(h2) / 65_536), HASH_MIX_1);
  h2 = Math.imul(h2 + Math.trunc(toUint32(h1) / 65_536), HASH_MIX_2);
  return `${hex32(h1)}${hex32(h2)}`.slice(0, 12);
}

export function footprintId(footprint: Omit<EmbeddedFootprint, "id">): string {
  const payload = JSON.stringify(
    {
      name: footprint.name,
      family: footprint.family,
      mount: footprint.mount,
      density: footprint.density,
      jlcpcbRotationOffsetDeg: footprint.jlcpcbRotationOffsetDeg,
      pin1Pos: footprint.pin1Pos,
      courtyard: footprint.courtyard,
      pads: footprint.pads,
      graphics: footprint.graphics,
      model3d: footprint.model3d,
    },
    canonicalValue,
  );
  const base = slug(footprint.name);
  const digest = digestHex(payload);
  return base ? `${base}-${digest}` : digest;
}

export function withFootprintId(footprint: EmbeddedFootprint): EmbeddedFootprint {
  return { ...footprint, id: footprintId(footprint) };
}

/** Turns a generator draft into an embedded footprint: silk, pin-1, courtyard, 3D model, JLC offset. */
export function assembleFootprint(draft: FootprintDraft): EmbeddedFootprint {
  const pads = [...draft.pads, ...(draft.vias ?? [])];
  const padBoxes = pads.map(padBox);
  const model3d = buildModel(draft);
  const bodyBoxes = draft.body ? [bodyOutline(draft.body)] : [];
  const envelopeBoxes = model3d.envelopes.map(primitiveBounds);
  const courtyard =
    "courtyardSize" in draft
      ? boxAround({ x: 0, y: 0 }, draft.courtyardSize)
      : courtyardOf([...padBoxes, ...bodyBoxes, ...envelopeBoxes], draft.courtyardExcess);
  const keepouts = padBoxes.map((box) => expandBox(box, SILK_PAD_CLEARANCE));
  const pin1 = pin1Of(draft);
  const footprint: Omit<EmbeddedFootprint, "id"> = {
    name: draft.name,
    family: draft.family,
    mount: draft.mount,
    density: draft.density,
    verified: false,
    jlcpcbRotationOffsetDeg: jlcpcbZeroRotation(draft.packageKey),
    pin1Pos: pin1 ? { x: pin1.x, y: pin1.y } : undefined,
    courtyard,
    pads,
    graphics: [
      ...draftSilk(draft, pads, keepouts),
      ...(draft.graphics ?? []),
      rectGraphic("F.CrtYd", courtyard, COURTYARD_WIDTH),
    ],
    model3d,
    provenance: { source: "parametric" },
  };
  return { id: footprintId(footprint), ...footprint };
}
