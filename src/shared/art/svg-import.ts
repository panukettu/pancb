import type {
  ArtGeometry,
  ArtItem,
  BBox2D,
  BoardSide,
  FinishRecipe,
  Point2D,
} from "../../types.ts";
import {
  CURVE_TOLERANCE_MM,
  flattenCubic,
  flattenQuadratic,
  normalizeSweep,
  polygonBounds,
  polygonsWithHoles,
  segmentsForArc,
} from "./geometry.ts";

export interface SvgImportOptions {
  idPrefix?: string;
  side?: BoardSide;
  x?: number;
  y?: number;
  recipeMap?: Record<string, FinishRecipe>;
  defaultRecipe?: FinishRecipe;
}

export interface SvgSizeMm {
  widthMm: number;
  heightMm: number;
}

export type SvgImportResult =
  | { ok: true; items: ArtItem[]; bounds: BBox2D; sizeMm: SvgSizeMm }
  | { ok: false; errors: string[] };

interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface SvgTag {
  name: string;
  attrs: Record<string, string>;
  closing: boolean;
  selfClosing: boolean;
}

interface SvgContext {
  matrix: Matrix;
  style: Record<string, string>;
  hints: string[];
  inert: boolean;
}

interface Subpath {
  points: Point2D[];
  closed: boolean;
}

interface Pen {
  cur: Point2D;
  start: Point2D;
  ctrl?: { kind: "C" | "Q"; p: Point2D };
  subpaths: Subpath[];
  tol: number;
}

interface Walk {
  stack: SvgContext[];
  items: ArtDraft[];
  errors: string[];
  rules: StyleSheet["rules"];
  options: SvgImportOptions;
  size?: SvgSizeMm;
}

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ArcLocal {
  x1: number;
  y1: number;
  cos: number;
  sin: number;
}

interface ArcCenter {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  t1: number;
  dt: number;
}

interface ArcCommand {
  from: Point2D;
  rx: number;
  ry: number;
  phiDeg: number;
  large: boolean;
  sweep: boolean;
  to: Point2D;
}

type PathHandler = (pen: Pen, args: number[]) => void;
type Rgb = [number, number, number];

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const PX_MM = 25.4 / 96;
const MM_PER_UNIT: Record<string, number> = {
  "": PX_MM,
  px: PX_MM,
  pt: 25.4 / 72,
  pc: 25.4 / 6,
  mm: 1,
  cm: 10,
  in: 25.4,
};
const NUMBER_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const PATH_COMMAND_RE = /(?<cmd>[MmLlHhVvCcSsQqTtAaZz])(?<args>[^MmLlHhVvCcSsQqTtAaZz]*)/g;
/** Minified arcs may run their two single-digit flags into the next number. */
const ARC_ARGS_RE =
  /(?<radii>(?:[\s,]*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?){3})[\s,]*(?<large>[01])[\s,]*(?<sweep>[01])(?<to>(?:[\s,]*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?){2})/g;
const TAG_RE =
  /<(?<close>\/)?(?<name>[A-Za-z][\w:.-]*)(?<attrs>(?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(?<self>\/)?>/g;
const ATTR_RE = /(?<key>[^\s=/>]+)(?:\s*=\s*(?:"(?<dq>[^"]*)"|'(?<sq>[^']*)'))?/g;
const LENGTH_RE = /^\s*(?<num>[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(?<unit>[a-z]*)\s*$/i;
const TRANSFORM_RE = /(?<fn>matrix|translate|scale|rotate|skewX|skewY)\s*\((?<args>[^)]*)\)/g;
const CSS_RULE_RE = /(?<selectors>[^{}]+)\{(?<body>[^}]*)\}/g;
const CSS_SELECTOR_RE = /^\.?[A-Za-z][\w-]*$/;
const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const STYLE_BLOCK_RE = /<style\b[^>]*>(?<css>[\s\S]*?)<\/style>/gi;
const COMMENT_RE = /<!--[\s\S]*?-->/g;
const URL_REF_RE = /url\(\s*['"]?(?<ref>[^'")\s]*)/gi;
const STYLE_PROPS = ["fill", "fill-rule", "stroke", "stroke-width", "display"];
const UNSUPPORTED = new Set(["text", "tspan", "textPath", "use"]);
const INERT = new Set([
  "defs",
  "style",
  "title",
  "desc",
  "metadata",
  "clipPath",
  "mask",
  "symbol",
  "pattern",
  "marker",
  "linearGradient",
  "radialGradient",
  "filter",
]);
const RAW_THREATS: [RegExp, string][] = [
  [/<\s*script\b/i, "<script> elements are not allowed"],
  [/<\s*foreignObject\b/i, "<foreignObject> elements are not allowed"],
  [/<!ENTITY/i, "XML entity declarations are not allowed"],
  [/javascript\s*:/i, "inline script URIs are not allowed"],
  [/@import\b/i, "CSS @import rules are not allowed"],
];
const NAME_RECIPES: [RegExp, FinishRecipe][] = [
  [/window|backlight/, "light-window"],
  [/cutout|aperture|slot/, "cutout"],
  [/gold|enig|copper/, "enig-gold"],
  [/silk|legend/, "silkscreen"],
  [/substrate|matte/, "matte-substrate"],
  [/mask|raised|emboss/, "raised-mask"],
];
const NAMED_COLORS: Record<string, Rgb> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  gold: [255, 215, 0],
  goldenrod: [218, 165, 32],
  yellow: [255, 255, 0],
  orange: [255, 165, 0],
};

function numbers(text: string): number[] {
  return Array.from(text.matchAll(NUMBER_RE), (m) => Number.parseFloat(m[0]));
}

function multiply(m: Matrix, n: Matrix): Matrix {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

function apply(m: Matrix, p: Point2D): Point2D {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}

function matrixScale(m: Matrix): number {
  return Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
}

function rotation(deg: number, cx: number, cy: number): Matrix {
  const rad = (deg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
  const rot = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  return multiply(multiply({ ...IDENTITY, e: cx, f: cy }, rot), { ...IDENTITY, e: -cx, f: -cy });
}

function tan(deg: number): number {
  return Math.tan((deg * Math.PI) / 180);
}

function transformFn(fn: string, v: number[]): Matrix {
  const [p0 = 0, p1, p2 = 0, p3 = 1, p4 = 0, p5 = 0] = v;
  const table: Record<string, () => Matrix> = {
    matrix: () => ({ a: p0, b: p1 ?? 0, c: p2, d: p3, e: p4, f: p5 }),
    translate: () => ({ ...IDENTITY, e: p0, f: p1 ?? 0 }),
    scale: () => ({ ...IDENTITY, a: p0, d: p1 ?? p0 }),
    rotate: () => rotation(p0, p1 ?? 0, p2),
    skewX: () => ({ ...IDENTITY, c: tan(p0) }),
    skewY: () => ({ ...IDENTITY, b: tan(p0) }),
  };
  return table[fn]?.() ?? IDENTITY;
}

function parseTransform(text: string): Matrix {
  let matrix = IDENTITY;
  for (const m of text.matchAll(TRANSFORM_RE)) {
    const fn = m.groups?.["fn"] ?? "";
    matrix = multiply(matrix, transformFn(fn, numbers(m.groups?.["args"] ?? "")));
  }
  return matrix;
}

function parseAttrs(text: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(text.matchAll(ATTR_RE), (m) => [
      m.groups?.["key"] ?? "",
      m.groups?.["dq"] ?? m.groups?.["sq"] ?? "",
    ]),
  );
}

function tokenize(svgText: string): SvgTag[] {
  return Array.from(svgText.replaceAll(COMMENT_RE, "").matchAll(TAG_RE), (m) => ({
    name: m.groups?.["name"] ?? "",
    attrs: parseAttrs(m.groups?.["attrs"] ?? ""),
    closing: m.groups?.["close"] === "/",
    selfClosing: m.groups?.["self"] === "/",
  }));
}

function isExternalRef(ref: string): boolean {
  return ref.length > 0 && !ref.startsWith("#");
}

function attrErrors(name: string, value: string, tag: string): string[] {
  const errors: string[] = [];
  if (/^on/i.test(name)) {
    errors.push(`inline event handler "${name}" on <${tag}> is not allowed`);
  }
  if ((name === "href" || name === "xlink:href" || name === "src") && isExternalRef(value.trim())) {
    errors.push(`external reference "${value}" on <${tag}> is not allowed`);
  }
  const urls = Array.from(value.matchAll(URL_REF_RE), (m) => m.groups?.["ref"] ?? "");
  if (urls.some(isExternalRef)) {
    errors.push(`external url() reference on <${tag}> is not allowed`);
  }
  return errors;
}

function tagErrors(tag: SvgTag): string[] {
  const imageErrors = tag.name === "image" ? ["<image> elements are not allowed"] : [];
  const attrs = Object.entries(tag.attrs).flatMap(([k, v]) => attrErrors(k, v, tag.name));
  return [...imageErrors, ...attrs];
}

function securityErrors(svgText: string, tags: SvgTag[]): string[] {
  const raw = RAW_THREATS.filter(([re]) => re.test(svgText)).map(([, message]) => message);
  const cssUrls = Array.from(svgText.matchAll(STYLE_BLOCK_RE), (m) => m.groups?.["css"] ?? "");
  const css = cssUrls.flatMap((block) => attrErrors("style", block, "style"));
  return [...new Set([...raw, ...css, ...tags.flatMap(tagErrors)])];
}

function declarations(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split(";")
      .map((decl) => decl.split(":").map((part) => part.trim()))
      .filter((parts) => parts.length === 2 && (parts[0] ?? "") !== "")
      .map(([key = "", value = ""]) => [key, value]),
  );
}

interface StyleSheet {
  rules: Record<string, Record<string, string>>;
  errors: string[];
}

function styleSheet(svgText: string): StyleSheet {
  const sheet: StyleSheet = { rules: {}, errors: [] };
  for (const block of svgText.matchAll(STYLE_BLOCK_RE)) {
    const css = (block.groups?.["css"] ?? "").replaceAll(CSS_COMMENT_RE, "");
    for (const rule of css.matchAll(CSS_RULE_RE)) {
      const { selectors = "", body = "" } = rule.groups ?? {};
      addRule(sheet, selectors, declarations(body));
    }
  }
  return sheet;
}

function addRule(sheet: StyleSheet, selectors: string, style: Record<string, string>) {
  if (!STYLE_PROPS.some((prop) => Object.hasOwn(style, prop))) {
    return;
  }
  for (const selector of selectors.split(",").map((part) => part.trim())) {
    if (CSS_SELECTOR_RE.test(selector)) {
      sheet.rules[selector] = { ...sheet.rules[selector], ...style };
    } else {
      sheet.errors.push(`CSS selector "${selector}" is not supported; use inline styles`);
    }
  }
}

function elementStyle(
  tag: SvgTag,
  walk: Walk,
  parent: Record<string, string>,
): Record<string, string> {
  const presentation = Object.fromEntries(
    STYLE_PROPS.flatMap((prop) => {
      const value = tag.attrs[prop];
      return value === undefined ? [] : [[prop, value]];
    }),
  );
  const classes = (tag.attrs["class"] ?? "").split(/\s+/).map((cls) => walk.rules[`.${cls}`] ?? {});
  return Object.assign(
    {},
    parent,
    presentation,
    walk.rules[tag.name] ?? {},
    ...classes,
    declarations(tag.attrs["style"] ?? ""),
  );
}

function elementHints(tag: SvgTag): string[] {
  const { attrs } = tag;
  const classes = (attrs["class"] ?? "").split(/\s+/);
  return [attrs["id"], attrs["inkscape:label"], attrs["data-name"], ...classes]
    .filter((hint): hint is string => hint !== undefined && hint !== "")
    .map((hint) => hint.toLowerCase());
}

function lengthMm(value: string): number | undefined {
  const { num = "", unit = "" } = LENGTH_RE.exec(value)?.groups ?? {};
  const mm = Number.parseFloat(num) * (MM_PER_UNIT[unit.toLowerCase()] ?? Number.NaN);
  return Number.isFinite(mm) ? mm : undefined;
}

function viewBox(tag: SvgTag): ViewBox | undefined {
  const [x = 0, y = 0, w = 0, h = 0] = numbers(tag.attrs["viewBox"] ?? "");
  return w > 0 && h > 0 ? { x, y, w, h } : undefined;
}

function viewportMm(tag: SvgTag, vb: ViewBox | undefined): SvgSizeMm {
  const width = lengthMm(tag.attrs["width"] ?? "");
  const height = lengthMm(tag.attrs["height"] ?? "");
  if (!vb) {
    return { widthMm: width ?? 0, heightMm: height ?? 0 };
  }
  const scale = viewBoxScale(vb, width, height);
  return { widthMm: width ?? vb.w * scale, heightMm: height ?? vb.h * scale };
}

function viewBoxScale(vb: ViewBox, width?: number, height?: number): number {
  if (width !== undefined) {
    return width / vb.w;
  }
  return height === undefined ? PX_MM : height / vb.h;
}

/** SVG fits the viewBox inside the viewport unless preserveAspectRatio is "none". */
function viewBoxFit(tag: SvgTag, size: SvgSizeMm, box: ViewBox): Point2D {
  const x = size.widthMm / box.w;
  const y = size.heightMm / box.h;
  const uniform = Math.min(x, y);
  return tag.attrs["preserveAspectRatio"]?.trim() === "none"
    ? { x, y }
    : { x: uniform, y: uniform };
}

function rootMatrix(tag: SvgTag, walk: Walk): Matrix {
  const vb = viewBox(tag);
  const size = viewportMm(tag, vb);
  walk.size = size;
  if (!(size.widthMm > 0 && size.heightMm > 0)) {
    walk.errors.push("<svg> needs a positive width/height or viewBox");
  }
  const box = vb ?? { x: 0, y: 0, w: size.widthMm / PX_MM, h: size.heightMm / PX_MM };
  const { x: sx, y: sy } = viewBoxFit(tag, size, box);
  const { x: ox = 0, y: oy = 0 } = walk.options;
  const left = ox + (size.widthMm - box.w * sx) / 2;
  const top = oy + (size.heightMm + box.h * sy) / 2;
  return { a: sx, b: 0, c: 0, d: -sy, e: left - box.x * sx, f: top + box.y * sy };
}

function openContext(tag: SvgTag, walk: Walk): SvgContext {
  const parent = walk.stack.at(-1);
  const base = parent ?? { matrix: rootMatrix(tag, walk), style: {}, hints: [], inert: false };
  const style = elementStyle(tag, walk, base.style);
  const hidden = style["display"] === "none" || INERT.has(tag.name) || tag.name.includes(":");
  return {
    matrix: multiply(base.matrix, parseTransform(tag.attrs["transform"] ?? "")),
    style,
    hints: [...elementHints(tag), ...base.hints],
    inert: base.inert || hidden,
  };
}

function attrNum(tag: SvgTag, name: string): number {
  return Number.parseFloat(tag.attrs[name] ?? "0") || 0;
}

function ellipsePoints(c: Point2D, rx: number, ry: number, tol: number): Point2D[] {
  const n = Math.max(8, segmentsForArc(Math.max(rx, ry), 2 * Math.PI, tol));
  return Array.from({ length: n }, (_, i) => {
    const t = (2 * Math.PI * i) / n;
    return { x: c.x + rx * Math.cos(t), y: c.y + ry * Math.sin(t) };
  });
}

function pointList(text: string): Point2D[] {
  const v = numbers(text);
  return Array.from({ length: Math.floor(v.length / 2) }, (_, i) => ({
    x: v[2 * i] ?? 0,
    y: v[2 * i + 1] ?? 0,
  }));
}

function cornerRadius(tag: SvgTag, own: string, other: string, extent: number): number {
  const value = Number.parseFloat(tag.attrs[own] ?? tag.attrs[other] ?? "0") || 0;
  return Math.min(Math.max(0, value), extent / 2);
}

function rectPath(tag: SvgTag): string {
  const x0 = attrNum(tag, "x");
  const y0 = attrNum(tag, "y");
  const w = attrNum(tag, "width");
  const h = attrNum(tag, "height");
  const rx = cornerRadius(tag, "rx", "ry", w);
  const ry = cornerRadius(tag, "ry", "rx", h);
  const [x1, y1] = [x0 + w, y0 + h];
  return [
    `M${x0 + rx} ${y0}H${x1 - rx}A${rx} ${ry} 0 0 1 ${x1} ${y0 + ry}`,
    `V${y1 - ry}A${rx} ${ry} 0 0 1 ${x1 - rx} ${y1}H${x0 + rx}`,
    `A${rx} ${ry} 0 0 1 ${x0} ${y1 - ry}V${y0 + ry}A${rx} ${ry} 0 0 1 ${x0 + rx} ${y0}Z`,
  ].join("");
}

function shapeSubpaths(tag: SvgTag, tol: number): Subpath[] {
  const n = (name: string): number => attrNum(tag, name);
  const builders: Record<string, () => Subpath[]> = {
    rect: () => parsePath(rectPath(tag), tol),
    circle: () => [
      { points: ellipsePoints({ x: n("cx"), y: n("cy") }, n("r"), n("r"), tol), closed: true },
    ],
    ellipse: () => [
      { points: ellipsePoints({ x: n("cx"), y: n("cy") }, n("rx"), n("ry"), tol), closed: true },
    ],
    line: () => [
      {
        points: [
          { x: n("x1"), y: n("y1") },
          { x: n("x2"), y: n("y2") },
        ],
        closed: false,
      },
    ],
    polyline: () => [{ points: pointList(tag.attrs["points"] ?? ""), closed: false }],
    polygon: () => [{ points: pointList(tag.attrs["points"] ?? ""), closed: true }],
    path: () => parsePath(tag.attrs["d"] ?? "", tol),
  };
  return builders[tag.name]?.() ?? [];
}

const ARITY: Record<string, number> = {
  M: 2,
  L: 2,
  H: 1,
  V: 1,
  C: 6,
  S: 4,
  Q: 4,
  T: 2,
  A: 7,
  Z: 0,
};
const RELATIVE_AXES: Record<string, string> = {
  M: "xy",
  L: "xy",
  H: "x",
  V: "y",
  C: "xyxyxy",
  S: "xyxy",
  Q: "xyxy",
  T: "xy",
  A: ".....xy",
};

function commandChunks(cmd: string, args: number[]): { cmd: string; args: number[] }[] {
  const arity = ARITY[cmd.toUpperCase()] ?? 0;
  if (arity === 0) {
    return [{ cmd, args: [] }];
  }
  const follow = cmd === "M" ? "L" : "l";
  return Array.from({ length: Math.floor(args.length / arity) }, (_, i) => ({
    cmd: i > 0 && cmd.toUpperCase() === "M" ? follow : cmd,
    args: args.slice(i * arity, (i + 1) * arity),
  }));
}

function pathCommands(d: string): { cmd: string; args: number[] }[] {
  return Array.from(d.matchAll(PATH_COMMAND_RE), (match) => {
    const { cmd = "", args = "" } = match.groups ?? {};
    return commandChunks(cmd, cmd.toUpperCase() === "A" ? arcNumbers(args) : numbers(args));
  }).flat();
}

function arcNumbers(args: string): number[] {
  return Array.from(args.matchAll(ARC_ARGS_RE), (match) => {
    const { radii = "", large, sweep, to = "" } = match.groups ?? {};
    return [...numbers(radii), Number(large), Number(sweep), ...numbers(to)];
  }).flat();
}

function absoluteArgs(cmd: string, args: number[], cur: Point2D): number[] {
  if (cmd === cmd.toUpperCase()) {
    return args;
  }
  const axes = RELATIVE_AXES[cmd.toUpperCase()] ?? "";
  return args.map((v, i) => {
    const axis = axes[i];
    if (axis === "x") {
      return v + cur.x;
    }
    return axis === "y" ? v + cur.y : v;
  });
}

function currentSubpath(pen: Pen): Subpath {
  const last = pen.subpaths.at(-1);
  if (last !== undefined) {
    return last;
  }
  const created = { points: [pen.cur], closed: false };
  pen.subpaths.push(created);
  return created;
}

function lineTo(pen: Pen, points: Point2D[]): void {
  currentSubpath(pen).points.push(...points);
  pen.cur = points.at(-1) ?? pen.cur;
  pen.ctrl = undefined;
}

function reflect(pen: Pen, kind: "C" | "Q"): Point2D {
  const { ctrl, cur } = pen;
  return ctrl?.kind === kind ? { x: 2 * cur.x - ctrl.p.x, y: 2 * cur.y - ctrl.p.y } : cur;
}

function cubicTo(pen: Pen, p1: Point2D, p2: Point2D, to: Point2D): void {
  lineTo(pen, flattenCubic(pen.cur, p1, p2, to, pen.tol));
  pen.ctrl = { kind: "C", p: p2 };
}

function quadTo(pen: Pen, p1: Point2D, to: Point2D): void {
  lineTo(pen, flattenQuadratic(pen.cur, p1, to, pen.tol));
  pen.ctrl = { kind: "Q", p: p1 };
}

function arcLocal(arc: ArcCommand): ArcLocal {
  const phi = (arc.phiDeg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (arc.from.x - arc.to.x) / 2;
  const dy = (arc.from.y - arc.to.y) / 2;
  return { x1: cos * dx + sin * dy, y1: -sin * dx + cos * dy, cos, sin };
}

function arcCenter(arc: ArcCommand): ArcCenter {
  const { x1, y1, cos, sin } = arcLocal(arc);
  const lambda = Math.max(1, Math.hypot(x1 / arc.rx, y1 / arc.ry));
  const [rx, ry] = [Math.abs(arc.rx) * lambda, Math.abs(arc.ry) * lambda];
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const ratio = Math.max(0, (rx * rx * ry * ry - den) / den);
  const coef = (arc.large === arc.sweep ? -1 : 1) * Math.sqrt(ratio);
  const [cxp, cyp] = [(coef * rx * y1) / ry, (-coef * ry * x1) / rx];
  const t1 = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
  const t2 = Math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx);
  const cx = cos * cxp - sin * cyp + (arc.from.x + arc.to.x) / 2;
  const cy = sin * cxp + cos * cyp + (arc.from.y + arc.to.y) / 2;
  return { cx, cy, rx, ry, t1, dt: normalizeSweep(t2 - t1, arc.sweep) };
}

function arcTo(pen: Pen, arc: ArcCommand): void {
  if (arc.rx === 0 || arc.ry === 0) {
    lineTo(pen, [arc.to]);
    return;
  }
  const { cx, cy, rx, ry, t1, dt } = arcCenter(arc);
  const phi = (arc.phiDeg * Math.PI) / 180;
  const n = segmentsForArc(Math.max(rx, ry), dt, pen.tol);
  const points = Array.from({ length: n }, (_, i) => {
    const t = t1 + (dt * (i + 1)) / n;
    const [ex, ey] = [rx * Math.cos(t), ry * Math.sin(t)];
    return {
      x: cx + ex * Math.cos(phi) - ey * Math.sin(phi),
      y: cy + ex * Math.sin(phi) + ey * Math.cos(phi),
    };
  });
  lineTo(pen, [...points.slice(0, -1), arc.to]);
}

const PATH_HANDLERS: Record<string, PathHandler> = {
  M: (pen, [x = 0, y = 0]) => {
    pen.cur = { x, y };
    pen.start = pen.cur;
    pen.ctrl = undefined;
    pen.subpaths.push({ points: [pen.cur], closed: false });
  },
  L: (pen, [x = 0, y = 0]) => lineTo(pen, [{ x, y }]),
  H: (pen, [x = 0]) => lineTo(pen, [{ x, y: pen.cur.y }]),
  V: (pen, [y = 0]) => lineTo(pen, [{ x: pen.cur.x, y }]),
  C: (pen, [a = 0, b = 0, c = 0, d = 0, x = 0, y = 0]) =>
    cubicTo(pen, { x: a, y: b }, { x: c, y: d }, { x, y }),
  S: (pen, [c = 0, d = 0, x = 0, y = 0]) =>
    cubicTo(pen, reflect(pen, "C"), { x: c, y: d }, { x, y }),
  Q: (pen, [a = 0, b = 0, x = 0, y = 0]) => quadTo(pen, { x: a, y: b }, { x, y }),
  T: (pen, [x = 0, y = 0]) => quadTo(pen, reflect(pen, "Q"), { x, y }),
  A: (pen, [rx = 0, ry = 0, phiDeg = 0, large = 0, sweep = 0, x = 0, y = 0]) =>
    arcTo(pen, {
      from: pen.cur,
      rx,
      ry,
      phiDeg,
      large: large !== 0,
      sweep: sweep !== 0,
      to: { x, y },
    }),
  Z: (pen) => {
    currentSubpath(pen).closed = true;
    pen.cur = pen.start;
    pen.ctrl = undefined;
    pen.subpaths.push({ points: [pen.cur], closed: false });
  },
};

function parsePath(d: string, tol: number): Subpath[] {
  const origin = { x: 0, y: 0 };
  const pen: Pen = { cur: origin, start: origin, subpaths: [], tol };
  for (const { cmd, args } of pathCommands(d)) {
    PATH_HANDLERS[cmd.toUpperCase()]?.(pen, absoluteArgs(cmd, args, pen.cur));
  }
  return pen.subpaths.filter((sp) => sp.points.length > 1);
}

function hexRgb(hex: string): Rgb | undefined {
  const full = hex.length === 3 ? Array.from(hex, (h) => `${h}${h}`).join("") : hex;
  if (!/^[\da-f]{6}$/.test(full)) {
    return undefined;
  }
  const n = Number.parseInt(full, 16);
  return [Math.floor(n / 65_536), Math.floor(n / 256) % 256, n % 256];
}

function parseColor(paint: string): Rgb | undefined {
  const v = paint.trim().toLowerCase();
  if (v.startsWith("#")) {
    return hexRgb(v.slice(1));
  }
  const rgb = /^rgb\(\s*(?<r>\d+)\s*,\s*(?<g>\d+)\s*,\s*(?<b>\d+)\s*\)$/.exec(v)?.groups;
  if (rgb !== undefined) {
    return [Number(rgb["r"]), Number(rgb["g"]), Number(rgb["b"])];
  }
  return NAMED_COLORS[v];
}

function colorKey(paint: string): string {
  const rgb = parseColor(paint);
  if (rgb === undefined) {
    return paint.trim().toLowerCase();
  }
  return `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

function isGold([r, g, b]: Rgb): boolean {
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  const hue = span === 0 ? 0 : (g - b) / span;
  return r === max && max > 128 && span / max > 0.4 && hue >= 0.4;
}

function colorRecipe(rgb: Rgb): FinishRecipe | undefined {
  const [r, g, b] = rgb;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (isGold(rgb)) {
    return "enig-gold";
  }
  if (luminance < 0.25) {
    return "raised-mask";
  }
  return luminance > 0.8 ? "silkscreen" : undefined;
}

function recipeFor(hints: string[], paint: string, options: SvgImportOptions): FinishRecipe {
  const map = Object.fromEntries(
    Object.entries(options.recipeMap ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const rgb = parseColor(paint);
  const explicit = hints.map((h) => map[h]).find((r) => r !== undefined) ?? map[colorKey(paint)];
  const named = hints
    .map((h) => NAME_RECIPES.find(([re]) => re.test(h))?.[1])
    .find((r) => r !== undefined);
  const colored = rgb === undefined ? undefined : colorRecipe(rgb);
  return explicit ?? named ?? colored ?? options.defaultRecipe ?? "silkscreen";
}

type ArtDraft = Omit<ArtItem, "id">;

function draft(ctx: SvgContext, recipe: FinishRecipe, geometry: ArtGeometry, walk: Walk): ArtDraft {
  const [name] = ctx.hints;
  return { name, finishRecipe: recipe, side: walk.options.side ?? "top", geometry };
}

const unpainted = (paint: string) => ["none", "transparent"].includes(paint.trim().toLowerCase());

function fillDrafts(subpaths: Subpath[], ctx: SvgContext, walk: Walk): ArtDraft[] {
  const fill = ctx.style["fill"] ?? "black";
  if (unpainted(fill)) {
    return [];
  }
  const recipe = recipeFor(ctx.hints, fill, walk.options);
  const contours = subpaths.map((sp) => sp.points).filter((points) => points.length > 2);
  const shapes = polygonsWithHoles(contours, ctx.style["fill-rule"] === "evenodd");
  return shapes.map((shape) =>
    draft(ctx, recipe, { kind: "polygon", points: shape.outer, holes: shape.holes }, walk),
  );
}

function strokeDrafts(subpaths: Subpath[], ctx: SvgContext, walk: Walk): ArtDraft[] {
  const stroke = ctx.style["stroke"] ?? "none";
  const widthMm = Number.parseFloat(ctx.style["stroke-width"] ?? "1") * matrixScale(ctx.matrix);
  if (unpainted(stroke) || !(widthMm > 0)) {
    return [];
  }
  const recipe = recipeFor(ctx.hints, stroke, walk.options);
  return subpaths.map((sp) =>
    draft(ctx, recipe, { kind: "polyline", points: sp.points, widthMm, closed: sp.closed }, walk),
  );
}

function drawElement(tag: SvgTag, ctx: SvgContext, walk: Walk): void {
  if (UNSUPPORTED.has(tag.name)) {
    walk.errors.push(`<${tag.name}> is not supported; convert it to outlined paths`);
    return;
  }
  const tol = CURVE_TOLERANCE_MM / matrixScale(ctx.matrix);
  const subpaths = shapeSubpaths(tag, tol).map((sp) => ({
    closed: sp.closed,
    points: sp.points.map((p) => apply(ctx.matrix, p)),
  }));
  walk.items.push(...fillDrafts(subpaths, ctx, walk), ...strokeDrafts(subpaths, ctx, walk));
}

function visitTag(tag: SvgTag, walk: Walk): void {
  if (tag.closing) {
    walk.stack.pop();
    return;
  }
  if (walk.stack.length === 0 && tag.name !== "svg") {
    walk.errors.push(`unexpected root element <${tag.name}>`);
  }
  if (walk.stack.length > 0 && tag.name === "svg") {
    walk.errors.push("nested <svg> is not supported; flatten it first");
  }
  const ctx = openContext(tag, walk);
  if (!ctx.inert) {
    drawElement(tag, ctx, walk);
  }
  if (!tag.selfClosing) {
    walk.stack.push(ctx);
  }
}

function itemBounds(items: ArtDraft[]): BBox2D {
  const points = items.map((item) =>
    item.geometry.kind === "polygon" || item.geometry.kind === "polyline"
      ? item.geometry.points
      : [],
  );
  const pad = Math.max(
    0,
    ...items.map((item) => (item.geometry.kind === "polyline" ? item.geometry.widthMm / 2 : 0)),
  );
  const box = polygonBounds(points);
  return { minX: box.minX - pad, minY: box.minY - pad, maxX: box.maxX + pad, maxY: box.maxY + pad };
}

function finish(walk: Walk): SvgImportResult {
  const errors = [...new Set(walk.errors)];
  if (walk.items.length === 0) {
    errors.push("svg contains no drawable geometry");
  }
  if (errors.length > 0 || walk.size === undefined) {
    return { ok: false, errors };
  }
  const prefix = walk.options.idPrefix ?? "svg";
  const items = walk.items.map((item, i) => ({ id: `${prefix}-${i + 1}`, ...item }));
  return { ok: true, items, bounds: itemBounds(walk.items), sizeMm: walk.size };
}

export function importSanitizedSvg(
  svgText: string,
  options: SvgImportOptions = {},
): SvgImportResult {
  const tags = tokenize(svgText);
  const security = securityErrors(svgText, tags);
  if (security.length > 0) {
    return { ok: false, errors: security };
  }
  const { rules, errors } = styleSheet(svgText);
  const walk: Walk = { stack: [], items: [], errors, rules, options };
  for (const tag of tags) {
    visitTag(tag, walk);
  }
  return finish(walk);
}
