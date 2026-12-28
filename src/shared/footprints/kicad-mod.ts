import type { Paths64 } from "clipper2-ts";
import earcut from "earcut";

import type {
  BBox2D,
  BoardLayer,
  EmbeddedFootprint,
  Footprint3DSpec,
  FootprintGraphic,
  FootprintProvenance,
  Pad,
  PadMount,
  PadShape,
  Point2D,
} from "../../types.ts";
import {
  circlePolygon,
  framePoint,
  fromPaths64,
  type PolygonWithHoles,
  polygonsWithHoles,
  roundedRectPolygon,
  strokePaths,
  toPaths64,
  unionPaths,
} from "../art/geometry.ts";
import { textGeometryPolygons } from "../art/typography.ts";
import { arcPoints, padShape } from "../routing/connectivity.ts";
import { deriveMount } from "./editor.ts";
import {
  COURTYARD_WIDTH,
  courtyardOf,
  expandBox,
  jlcpcbZeroRotation,
  mm,
  padBox,
  pointsBox,
  rectGraphic,
  rotatePoint,
  slug,
  unionBox,
} from "./ipc7351.ts";

export type SExpr = string | SExpr[];
type SList = SExpr[];

const TOKEN = /\s*(?:(?<open>\()|(?<close>\))|"(?<quoted>(?:[^"\\]|\\.)*)"|(?<atom>[^\s()"]+))/gy;

function tokenValue(groups: Record<string, string | undefined>): string {
  const { quoted, atom = "" } = groups;
  return quoted === undefined ? atom : quoted.replaceAll(/\\(?<escaped>.)/g, "$<escaped>");
}

function pushToken(stack: SList[], groups: Record<string, string | undefined>): void {
  if (groups["open"] !== undefined) {
    stack.push([]);
    return;
  }
  if (groups["close"] === undefined) {
    stack.at(-1)?.push(tokenValue(groups));
    return;
  }
  const done = stack.pop();
  const parent = stack.at(-1);
  if (!done || !parent) {
    throw new Error("unbalanced parentheses in S-expression");
  }
  parent.push(done);
}

/** Parses one S-expression document into nested string lists (quotes unescaped). */
export function parseSExpr(source: string): SList {
  const stack: SList[] = [[]];
  let consumed = 0;
  for (const match of source.matchAll(TOKEN)) {
    consumed = match.index + match[0].length;
    pushToken(stack, match.groups ?? {});
  }
  const [root] = stack;
  const [node, ...rest] = root ?? [];
  if (source.slice(consumed).trim() !== "" || stack.length !== 1) {
    throw new Error(`malformed S-expression near offset ${consumed}`);
  }
  if (!Array.isArray(node) || rest.length > 0) {
    throw new Error("expected exactly one top-level S-expression list");
  }
  return node;
}

const isList = (node: SExpr): node is SList => Array.isArray(node);
const headOf = (node: SList): string => (typeof node[0] === "string" ? node[0] : "");
const atoms = (node: SList | undefined): string[] =>
  (node ?? []).slice(1).filter((item): item is string => typeof item === "string");
const lists = (node: SList | undefined): SList[] => (node ?? []).filter(isList);
const childrenOf = (node: SList | undefined, head: string): SList[] =>
  lists(node).filter((item) => headOf(item) === head);
const childOf = (node: SList | undefined, head: string): SList | undefined =>
  childrenOf(node, head)[0];

function numbers(node: SList | undefined): number[] {
  return atoms(node)
    .map((atom) => Number.parseFloat(atom))
    .filter((value) => Number.isFinite(value));
}

function pointOf(node: SList | undefined): Point2D {
  const [x = 0, y = 0] = numbers(node);
  return { x: mm(x), y: mm(-y) };
}

interface DrillSlot extends Pick<Pad, "drillMm" | "slotLengthMm"> {
  upright?: boolean;
}

interface ImportContext {
  unsupported: Set<string>;
  warnings: string[];
  maskMargin?: number;
  pasteMargin?: number;
}

const LAYER_ALIASES: Record<string, BoardLayer[]> = {
  "*.Cu": ["F.Cu", "B.Cu"],
  "F&B.Cu": ["F.Cu", "B.Cu"],
  "*.Mask": ["F.Mask", "B.Mask"],
  "*.Paste": ["F.Paste", "B.Paste"],
  "*.SilkS": ["F.SilkS", "B.SilkS"],
  "F.Cu": ["F.Cu"],
  "B.Cu": ["B.Cu"],
  "In1.Cu": ["In1.Cu"],
  "In2.Cu": ["In2.Cu"],
  "F.Mask": ["F.Mask"],
  "B.Mask": ["B.Mask"],
  "F.Paste": ["F.Paste"],
  "B.Paste": ["B.Paste"],
  "F.SilkS": ["F.SilkS"],
  "B.SilkS": ["B.SilkS"],
  "F.Silkscreen": ["F.SilkS"],
  "B.Silkscreen": ["B.SilkS"],
  "F.CrtYd": ["F.CrtYd"],
  "B.CrtYd": ["B.CrtYd"],
  "F.Courtyard": ["F.CrtYd"],
  "B.Courtyard": ["B.CrtYd"],
  "Edge.Cuts": ["Edge.Cuts"],
};

function layersOf(names: string[], ctx: ImportContext): BoardLayer[] {
  return names.flatMap((name) => {
    const layers = LAYER_ALIASES[name];
    if (!layers) {
      ctx.warnings.push(`skipped non-board layer ${name}`);
    }
    return layers ?? [];
  });
}

const PAD_MOUNTS: Record<string, PadMount> = {
  smd: "smd",
  connect: "smd",
  thru_hole: "tht",
  np_thru_hole: "npth",
};

const PAD_SHAPES: Record<string, PadShape> = {
  rect: "rect",
  roundrect: "roundrect",
  circle: "circle",
  oval: "oval",
  trapezoid: "trapezoid",
  custom: "polygon",
};

const PAD_KEYS = new Set([
  "at",
  "size",
  "drill",
  "layers",
  "roundrect_rratio",
  "solder_mask_margin",
  "solder_paste_margin",
  "rect_delta",
  "primitives",
  "options",
  "net",
  "uuid",
  "tstamp",
  "pinfunction",
  "pintype",
  "die_length",
  "remove_unused_layers",
  "keep_end_layers",
  "property",
  "zone_layer_connections",
  "locked",
  "teardrops",
  "tenting",
  "chamfer_ratio",
  "chamfer",
]);

function reportUnknownKeys(
  node: SList,
  keys: Set<string>,
  prefix: string,
  ctx: ImportContext,
): void {
  for (const item of lists(node)) {
    if (!keys.has(headOf(item))) {
      ctx.unsupported.add(`${prefix}${headOf(item)}`);
    }
  }
}

function drillOf(node: SList, ctx: ImportContext): DrillSlot {
  const drill = childOf(node, "drill");
  if (!drill) {
    return {};
  }
  if (numbers(childOf(drill, "offset")).some((value) => value !== 0)) {
    ctx.unsupported.add("pad.drill.offset");
  }
  const [first = 0, second = first] = numbers(drill);
  if (!atoms(drill).includes("oval") || first === second) {
    return { drillMm: first };
  }
  return {
    drillMm: Math.min(first, second),
    slotLengthMm: Math.max(first, second),
    upright: second > first,
  };
}

/** Slots run along the longer pad side, or along X when both sides are equal. */
function alignSlot(pad: Pad, { upright, ...drill }: DrillSlot, ctx: ImportContext): Pad {
  const placed = { ...pad, ...drill };
  if (upright === undefined || upright === pad.heightMm > pad.widthMm) {
    return placed;
  }
  if (pad.widthMm !== pad.heightMm || pad.shape === "trapezoid" || pad.shape === "polygon") {
    ctx.unsupported.add("pad.drill.across-pad");
    return placed;
  }
  return { ...placed, rotDeg: pad.rotDeg + 90 };
}

function trapezoidOf(node: SList, ctx: ImportContext): Pick<Pad, "trapezoidDeltaMm"> {
  const [dx = 0, dy = 0] = numbers(childOf(node, "rect_delta"));
  if (dx !== 0) {
    ctx.unsupported.add("pad.rect_delta.x");
  }
  return dy === 0 ? {} : { trapezoidDeltaMm: mm(dy) };
}

function customPaths(node: SList, ctx: ImportContext): Paths64 | undefined {
  const primitives = lists(childOf(node, "primitives"));
  const [polygon, ...others] = primitives.filter((item) => headOf(item) === "gr_poly");
  for (const item of [...primitives.filter((p) => headOf(p) !== "gr_poly"), ...others]) {
    ctx.unsupported.add(`pad.primitives.${headOf(item)}`);
  }
  return polygon ? customShape(node, polygon) : undefined;
}

function anchorShape(node: SList): Point2D[] {
  const [width = 0, height = width] = numbers(childOf(node, "size"));
  const [anchor = "circle"] = atoms(childOf(childOf(node, "options"), "anchor"));
  return anchor === "rect"
    ? roundedRectPolygon(width, height, 0)
    : circlePolygon({ x: 0, y: 0 }, width / 2);
}

function polygonVertex(node: SList): Point2D {
  if (numbers(node).length !== 2) {
    throw new Error("Expected two coordinates in KiCad polygon");
  }
  return pointOf(node);
}

function polygonSegment(node: SList): Point2D[] {
  if (headOf(node) === "xy") {
    return [polygonVertex(node)];
  }
  const start = childOf(node, "start");
  const mid = childOf(node, "mid");
  const end = childOf(node, "end");
  if (headOf(node) !== "arc" || !start || !mid || !end) {
    throw new Error(`Invalid KiCad polygon segment: ${headOf(node)}`);
  }
  return arcPoints(polygonVertex(start), polygonVertex(mid), polygonVertex(end));
}

function polygonPoints(node: SList) {
  return lists(childOf(node, "pts"))
    .flatMap(polygonSegment)
    .filter((p, i, points) => p.x !== points[i - 1]?.x || p.y !== points[i - 1]?.y);
}

function customShape(node: SList, primitive: SList): Paths64 {
  const points = polygonPoints(primitive);
  const width = strokeWidth(primitive);
  const fill = !childOf(primitive, "fill") || isFilled(primitive);
  const stroked = width > 0 ? strokePaths([points], width, true) : [];
  return unionPaths([
    ...unionPaths(toPaths64([anchorShape(node)])),
    ...(fill ? unionPaths(toPaths64([points])) : []),
    ...stroked,
  ]);
}

function marginsOf(
  node: SList,
  ctx: ImportContext,
): Pick<Pad, "maskExpandMm" | "pasteMarginMm" | "roundRectRatio"> {
  const [mask = ctx.maskMargin] = numbers(childOf(node, "solder_mask_margin"));
  const [paste = ctx.pasteMargin] = numbers(childOf(node, "solder_paste_margin"));
  const [ratio] = numbers(childOf(node, "roundrect_rratio"));
  if (atoms(childOf(node, "chamfer")).length > 0) {
    ctx.unsupported.add("pad.chamfer");
  }
  return { maskExpandMm: mask, pasteMarginMm: paste, roundRectRatio: ratio };
}

interface PadKind {
  number: string;
  mount: PadMount;
  shape: PadShape;
}

function padKind(node: SList, ctx: ImportContext): PadKind | undefined {
  const [number = "", type = "", shapeName = ""] = atoms(node);
  const mount = PAD_MOUNTS[type];
  const shape = PAD_SHAPES[shapeName];
  if (!mount || !shape) {
    ctx.unsupported.add(`pad.${mount ? shapeName : type}`);
    return undefined;
  }
  return { number, mount, shape };
}

function placementOf(node: SList): Pick<Pad, "x" | "y" | "rotDeg" | "widthMm" | "heightMm"> {
  const at = childOf(node, "at");
  const rotDeg = numbers(at)[2] ?? 0;
  const [width = 0, height = width] = numbers(childOf(node, "size"));
  return { ...pointOf(at), rotDeg, widthMm: width, heightMm: height };
}

function customOutline(paths: Paths64, stencil: boolean, ctx: ImportContext) {
  const contours = fromPaths64(paths);
  if (!stencil && contours.length > 1) {
    ctx.unsupported.add("pad.primitives.disjoint");
  }
  // Paste-only pads contribute just their bounds to the derived courtyard.
  const outline = stencil ? contours.flat() : contours[0];
  return outline?.map((p) => ({ x: mm(p.x), y: mm(p.y) }));
}

function parsePad(node: SList, ctx: ImportContext, graphics: FootprintGraphic[]): Pad[] {
  const kind = padKind(node, ctx);
  if (!kind) {
    return [];
  }
  reportUnknownKeys(node, PAD_KEYS, "pad.", ctx);
  const custom = kind.shape === "polygon" ? customPaths(node, ctx) : undefined;
  const pad: Pad = {
    ...kind,
    ...placementOf(node),
    layers: layersOf(atoms(childOf(node, "layers")), ctx),
    ...marginsOf(node, ctx),
    ...trapezoidOf(node, ctx),
  };
  const stencil = pasteOnly(pad);
  if (custom) {
    pad.polygon = customOutline(custom, stencil, ctx);
  }
  if (stencil) {
    graphics.push(...pasteWindows(pad, custom ?? padShape(pad)));
  }
  return [alignSlot(pad, drillOf(node, ctx), ctx)];
}

function pasteOnly(pad: Pad) {
  return (
    pad.mount === "smd" && pad.layers.length > 0 && pad.layers.every((l) => l.endsWith(".Paste"))
  );
}

function stencilPieces({ outer, holes }: PolygonWithHoles): Point2D[][] {
  if (!holes.length) {
    return [outer];
  }
  const vertices = [...outer];
  const starts = [];
  for (const hole of holes) {
    starts.push(vertices.length);
    vertices.push(...hole);
  }
  const indices = earcut(
    vertices.flatMap(({ x, y }) => [x, y]),
    starts,
  );
  const pieces: Point2D[][] = [];
  for (let i = 0; i < indices.length; i += 3) {
    pieces.push(indices.slice(i, i + 3).flatMap((j) => vertices[j] ?? []));
  }
  return pieces;
}

function pasteWindows(pad: Pad, shape: Paths64): FootprintGraphic[] {
  const windows = polygonsWithHoles(fromPaths64(shape), false).flatMap(stencilPieces);
  return windows.flatMap((ring) => {
    const points = ring.map((p) => framePoint(pad, p));
    return pad.layers.map((layer): FootprintGraphic => ({
      kind: "polygon",
      layer,
      points,
      widthMm: 0,
      fill: true,
    }));
  });
}

function strokeWidth(node: SList): number {
  const [width = 0] = numbers(childOf(childOf(node, "stroke"), "width") ?? childOf(node, "width"));
  return mm(width);
}

const isFilled = (node: SList): boolean =>
  atoms(childOf(node, "fill")).some((value) => value === "solid" || value === "yes");

function legacyArc(node: SList): Point2D[] {
  const center = pointOf(childOf(node, "start"));
  const start = pointOf(childOf(node, "end"));
  const [angle = 0] = numbers(childOf(node, "angle"));
  const offset = { x: start.x - center.x, y: start.y - center.y };
  const at = (deg: number): Point2D => {
    const turned = rotatePoint(offset, -deg);
    return { x: mm(center.x + turned.x), y: mm(center.y + turned.y) };
  };
  return [start, at(angle / 2), at(angle)];
}

type GraphicShape = Omit<FootprintGraphic, "layer" | "widthMm">;

const GRAPHIC_PARSERS: Record<string, (node: SList) => GraphicShape> = {
  fp_line: (node) => ({
    kind: "line",
    points: [pointOf(childOf(node, "start")), pointOf(childOf(node, "end"))],
  }),
  fp_rect: (node) => ({
    kind: "rect",
    points: [pointOf(childOf(node, "start")), pointOf(childOf(node, "end"))],
    fill: isFilled(node),
  }),
  fp_circle: (node) => {
    const center = pointOf(childOf(node, "center"));
    const edge = pointOf(childOf(node, "end"));
    return {
      kind: "circle",
      center,
      radiusMm: mm(Math.hypot(edge.x - center.x, edge.y - center.y)),
      fill: isFilled(node),
    };
  },
  fp_arc: (node) => ({
    kind: "arc",
    points: childOf(node, "mid")
      ? [
          pointOf(childOf(node, "start")),
          pointOf(childOf(node, "mid")),
          pointOf(childOf(node, "end")),
        ]
      : legacyArc(node),
  }),
  fp_poly: (node) => ({
    kind: "polygon",
    points: polygonPoints(node),
    fill: isFilled(node),
  }),
  fp_text: (node) => {
    const [, value = ""] = atoms(node);
    const [size = 1] = numbers(childOf(childOf(childOf(node, "effects"), "font"), "size"));
    return { kind: "text", text: value, center: pointOf(childOf(node, "at")), fontSizeMm: size };
  },
};

function hidden(node: SList | undefined) {
  const hide = childOf(node, "hide");
  const flagStart = node && headOf(node) === "fp_text" ? 2 : 0;
  return atoms(node).includes("hide", flagStart) || (hide && !atoms(hide).includes("no"));
}

function omitText(node: SList, ctx: ImportContext) {
  if (hidden(node) || hidden(childOf(node, "effects"))) {
    return true;
  }
  const [kind, value] = atoms(node);
  if (kind === "reference" || ["REF**", "%R", "${REFERENCE}"].includes(value ?? "")) {
    ctx.warnings.push("omitted footprint reference text");
    return true;
  }
  const angle = numbers(childOf(node, "at"))[2] ?? 0;
  if (angle % 360 !== 0) {
    ctx.warnings.push(`Imported fp_text "${value}" without its ${angle}° rotation`);
  }
  return false;
}

function unsupportedCopper(node: SList): string[] {
  const name = headOf(node);
  if (!name.startsWith("fp_")) {
    return [];
  }
  const layer = lists(node)
    .filter((child) => ["layer", "layers"].includes(headOf(child)))
    .flatMap(atoms)
    .find((value) => value.endsWith(".Cu"));
  if (!layer) {
    return [];
  }
  if (name === "fp_text" && (hidden(node) || hidden(childOf(node, "effects")))) {
    return [];
  }
  return [`${name} copper graphic on ${layer}. Use a pad instead.`];
}

function parseGraphic(node: SList, ctx: ImportContext): FootprintGraphic[] {
  const parse = GRAPHIC_PARSERS[headOf(node)];
  const [layer] = layersOf(atoms(childOf(node, "layer")), ctx);
  if (!parse || !layer || (headOf(node) === "fp_text" && omitText(node, ctx))) {
    return [];
  }
  return [{ ...parse(node), layer, widthMm: strokeWidth(node) }];
}

interface Vector3 {
  x: number;
  y: number;
  z: number;
}

function modelVector(model: SList, head: string, fallback: number): Vector3 {
  const values = numbers(childOf(childOf(model, head), "xyz"));
  return { x: values[0] ?? fallback, y: values[1] ?? fallback, z: values[2] ?? fallback };
}

function parseModel(models: SList[], ctx: ImportContext): Partial<Footprint3DSpec> {
  const [model, ...extra] = models;
  if (!model) {
    return {};
  }
  if (extra.length > 0) {
    ctx.warnings.push(`kept the first of ${models.length} 3D models`);
  }
  const scale = modelVector(model, "scale", 1);
  if (scale.x !== 1 || scale.y !== 1 || scale.z !== 1) {
    ctx.unsupported.add("model.scale");
  }
  const rotate = modelVector(model, "rotate", 0);
  const stepOffset = {
    ...modelVector(model, "offset", 0),
    rx: rotate.x,
    ry: rotate.y,
    rz: rotate.z,
  };
  return { stepOverridePath: atoms(model)[0], stepOffset };
}

const METADATA = new Set([
  "version",
  "generator",
  "generator_version",
  "layer",
  "descr",
  "tags",
  "property",
  "tedit",
  "uuid",
  "tstamp",
  "path",
  "attr",
  "embedded_fonts",
  "sheetname",
  "sheetfile",
  "solder_mask_margin",
  "solder_paste_margin",
  "autoplace_cost90",
  "autoplace_cost180",
  "locked",
  "placed",
]);

const HANDLED = new Set([...METADATA, ...Object.keys(GRAPHIC_PARSERS), "pad", "model"]);

const isCourtyardGraphic = (graphic: FootprintGraphic): boolean =>
  graphic.layer === "F.CrtYd" || graphic.layer === "B.CrtYd";

function textBoxes(g: FootprintGraphic): BBox2D[] {
  if (!g.center || !g.text) {
    return [];
  }
  const text = textGeometryPolygons({
    kind: "text",
    ...g.center,
    text: g.text,
    fontSizeMm: g.fontSizeMm ?? 1,
    rotDeg: 0,
  });
  return text.polygons.length ? [text.bounds] : [];
}

function graphicBoxes(g: FootprintGraphic): BBox2D[] {
  if (!g.points) {
    return g.kind === "circle" ? [circleBox(g)] : textBoxes(g);
  }
  const { points } = g;
  const [a, b, c] = points;
  if (g.kind === "arc" && a && b && c) {
    return [pointsBox(arcPoints(a, b, c))];
  }
  return points.length ? [pointsBox(points)] : [];
}

function courtyardFrom(graphics: FootprintGraphic[], pads: Pad[], ctx: ImportContext) {
  const boxes = graphics.filter(isCourtyardGraphic).flatMap(graphicBoxes);
  if (boxes.length) {
    return unionBox(boxes);
  }
  const source = pads.length ? "pads" : "graphics";
  const bounds = pads.length
    ? pads.map(padBox)
    : graphics.flatMap((g) => graphicBoxes(g).map((box) => expandBox(box, g.widthMm / 2)));
  if (!bounds.length) {
    ctx.unsupported.add("no usable footprint bounds");
    return undefined;
  }
  ctx.warnings.push(`no courtyard in source; derived from ${source} with 0.25 mm excess`);
  return courtyardOf(bounds, 0.25);
}

function circleBox(graphic: FootprintGraphic): BBox2D {
  const center = graphic.center ?? { x: 0, y: 0 };
  const r = graphic.radiusMm ?? 0;
  return { minX: center.x - r, minY: center.y - r, maxX: center.x + r, maxY: center.y + r };
}

export interface KicadImportOptions {
  originPath?: string;
  license?: string;
  importedAt?: string;
  id?: string;
  allowLossy?: boolean;
}

export type KicadImportResult =
  | { ok: true; footprint: EmbeddedFootprint; unsupportedPrimitives: string[]; warnings: string[] }
  | { ok: false; unsupportedPrimitives: string[]; warnings: string[] };

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
    Object.freeze(value);
  }
  return value;
}

function contextFor(root: SList): ImportContext {
  const [mask] = numbers(childOf(root, "solder_mask_margin"));
  const [paste] = numbers(childOf(root, "solder_paste_margin"));
  const ctx: ImportContext = {
    unsupported: new Set(),
    warnings: [],
    maskMargin: mask,
    pasteMargin: paste,
  };
  reportUnknownKeys(root, HANDLED, "", ctx);
  return ctx;
}

function provenanceOf(options: KicadImportOptions): FootprintProvenance {
  return {
    source: "kicad_mod",
    originPath: options.originPath,
    license: options.license,
    importedAt: options.importedAt ?? new Date().toISOString(),
  };
}

function buildFootprint(
  root: SList,
  ctx: ImportContext,
  options: KicadImportOptions,
): EmbeddedFootprint | undefined {
  const [name = "unnamed"] = atoms(root);
  const parsed = lists(root).flatMap((node) => parseGraphic(node, ctx));
  const lands = childrenOf(root, "pad").flatMap((node) => parsePad(node, ctx, parsed));
  const pads = lands.filter((pad) => !pasteOnly(pad));
  const courtyard = courtyardFrom(parsed, lands, ctx);
  if (!courtyard) {
    return undefined;
  }
  const pin1 = pads.find((pad) => pad.number === "1");
  const model = parseModel(childrenOf(root, "model"), ctx);
  return {
    id: options.id ?? `kicad-${slug(name)}`,
    name,
    family: "kicad",
    mount: deriveMount(pads),
    verified: false,
    jlcpcbRotationOffsetDeg: jlcpcbZeroRotation(name),
    pin1Pos: pin1 ? { x: pin1.x, y: pin1.y } : undefined,
    courtyard,
    pads,
    graphics: parsed.some(isCourtyardGraphic)
      ? parsed
      : [...parsed, rectGraphic("F.CrtYd", courtyard, COURTYARD_WIDTH)],
    model3d: { bodyHeightMm: 0, envelopes: [], detailed: [], cutoutTools: [], ...model },
    provenance: provenanceOf(options),
  };
}

function footprintRoot(source: string) {
  const root = parseSExpr(source);
  if (headOf(root) !== "footprint" && headOf(root) !== "module") {
    throw new Error(`expected a footprint or module, found ${headOf(root) || "nothing"}`);
  }
  return root;
}

/** Lossy import still rejects free copper and footprints without usable bounds. */
export function importKicadMod(
  source: string,
  options: KicadImportOptions = {},
): KicadImportResult {
  const root = footprintRoot(source);
  const ctx = contextFor(root);
  const copper = lists(root).flatMap(unsupportedCopper);
  if (copper.length) {
    return { ok: false, unsupportedPrimitives: copper, warnings: ctx.warnings };
  }
  const footprint = buildFootprint(root, ctx, options);
  const unsupportedPrimitives = [...ctx.unsupported].toSorted();
  if (!footprint || (unsupportedPrimitives.length > 0 && options.allowLossy !== true)) {
    return { ok: false, unsupportedPrimitives, warnings: ctx.warnings };
  }
  if (footprint.model3d.envelopes.length === 0) {
    ctx.warnings.push("no 3D envelope; STEP export uses a placeholder until one is added");
  }
  return {
    ok: true,
    footprint: deepFreeze(footprint),
    unsupportedPrimitives,
    warnings: ctx.warnings,
  };
}
