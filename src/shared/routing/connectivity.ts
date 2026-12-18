import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTree64,
  booleanOpWithPolyTree,
  difference,
  getBoundsPaths,
  inflatePaths,
  intersect,
  union,
  type Path64,
  type Paths64,
  type PolyPath64,
} from "clipper2-ts";
import Flatbush from "flatbush";

import type {
  Airwire,
  BoardDocument,
  ClosedContour,
  ComponentInstance,
  ConnectivityReport,
  CopperLayer,
  Net,
  Pad,
  Point2D,
  TrackSegment,
  Via,
} from "../../types.ts";

export const MM_TO_NM = 1_000_000;
export const rule = FillRule.NonZero;
export const TOUCH_MM = 2e-6;
export const TOUCH_NM = 4;
export const ANALYTICAL_SAFETY_MM = 0.002;
export const GAP_BOX_PAD_NM = 2;
const HASH_PRIME_1 = 16_777_619;
const HASH_PRIME_2 = 1_597_334_677;

export interface Box64 {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface BoardAreaIndex {
  area: Paths64;
  outerSafeBoxes: Box64[];
  holeBoxes: Box64[];
}

export interface BoardCopperCache {
  stamp: string;
  route: Copper[];
  zone: Copper[];
  copper: Copper[];
  groups: Groups;
  connectivity: ConnectivityReport;
}

export interface Hasher {
  h1: number;
  h2: number;
  n: number;
}

const unitCircleCache = new Map<number, { cos: Float64Array; sin: Float64Array }>();
const padShapeCache = new Map<string, Paths64>();
const boundsCache = new WeakMap<Paths64, Box64>();
const boardCopperCache = new WeakMap<BoardDocument, BoardCopperCache>();

export function nm(mm: number) {
  return Math.round(mm * MM_TO_NM);
}
export function toNm({ x, y }: Point2D) {
  return { x: nm(x), y: nm(y) };
}
export function toMm({ x, y }: Point2D) {
  return { x: x / MM_TO_NM, y: y / MM_TO_NM };
}
export function pointsMm(paths: Paths64) {
  return paths.map((path) => path.map(toMm));
}
export function polygon(points: Point2D[]) {
  return union([points.map(toNm)], rule);
}
export function rectangle(x: number, y: number, w: number, h: number) {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}

export function pathsBounds(paths: Paths64): Box64 {
  const cached = boundsCache.get(paths);
  if (cached) {
    return cached;
  }
  const b = getBoundsPaths(paths);
  const box: Box64 = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  boundsCache.set(paths, box);
  return box;
}

export function boxesOverlap(a: Box64, b: Box64, marginNm = 0): boolean {
  if (a.left > a.right || b.left > b.right) {
    return false;
  }
  return (
    a.right + marginNm >= b.left &&
    b.right + marginNm >= a.left &&
    a.bottom + marginNm >= b.top &&
    b.bottom + marginNm >= a.top
  );
}

export function boxContains(outer: Box64, inner: Box64): boolean {
  return (
    inner.left >= outer.left &&
    inner.right <= outer.right &&
    inner.top >= outer.top &&
    inner.bottom <= outer.bottom
  );
}

export function offset(paths: Paths64, mm: number) {
  return mm === 0 ? paths : inflatePaths(paths, nm(mm), JoinType.Round, EndType.Polygon, 2, 100);
}

export function stroke(points: Point2D[], width: number, closed = false) {
  return inflatePaths(
    [points.map(toNm)],
    nm(width / 2),
    JoinType.Round,
    closed ? EndType.Joined : EndType.Round,
    2,
    100,
  );
}

function cachedShape<K, V>(cache: Map<K, V>, key: K, limit: number, build: () => V) {
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const value = build();
  if (cache.size >= limit) {
    const oldest = cache.keys().next();
    if (!oldest.done) {
      cache.delete(oldest.value);
    }
  }
  cache.set(key, value);
  return value;
}

function unitCircle(count: number) {
  return cachedShape(unitCircleCache, count, 64, () => circleTable(count));
}

function circleTable(count: number) {
  const cos = new Float64Array(count);
  const sin = new Float64Array(count);
  const step = (2 * Math.PI) / count;
  for (let i = 0; i < count; i += 1) {
    cos[i] = Math.cos(i * step);
    sin[i] = Math.sin(i * step);
  }
  return { cos, sin };
}

function circleCount(radius: number) {
  return 4 * Math.max(8, Math.ceil((Math.PI * Math.sqrt(radius / 0.0002)) / 4));
}

export function circle(center: Point2D, radius: number) {
  const count = circleCount(radius);
  const { cos, sin } = unitCircle(count);
  const path: Path64 = [];
  for (let i = 0; i < count; i += 1) {
    path.push({
      x: nm(center.x + radius * (cos[i] ?? 0)),
      y: nm(center.y + radius * (sin[i] ?? 0)),
    });
  }
  return [path];
}

export function circumscribedCircle(center: Point2D, radius: number) {
  const count = circleCount(radius);
  return circle(center, radius / Math.cos(Math.PI / count));
}

function polar(origin: Point2D, r: number, a: number) {
  return { x: origin.x + r * Math.cos(a), y: origin.y + r * Math.sin(a) };
}

export function transform(origin: Point2D, pt: Point2D, deg: number, mirror = false) {
  const angle = (deg * Math.PI) / 180;
  const x = mirror ? -pt.x : pt.x;
  return {
    x: origin.x + x * Math.cos(angle) - pt.y * Math.sin(angle),
    y: origin.y + x * Math.sin(angle) + pt.y * Math.cos(angle),
  };
}

export function resolvePadPosition(component: ComponentInstance, pad: Point2D): Point2D {
  return toMm(toNm(transform(component, pad, component.rotDeg, component.side === "bottom")));
}

export function copperLayers(doc: BoardDocument): CopperLayer[] {
  return doc.stackup.layers === 4 ? ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"] : ["F.Cu", "B.Cu"];
}
function span(doc: BoardDocument, via: Via) {
  const layers = copperLayers(doc);
  const [a, b] = via.layers;
  const from = layers.indexOf(a);
  const to = layers.indexOf(b);
  return layers.slice(Math.min(from, to), Math.max(from, to) + 1);
}
function flip(layer: CopperLayer): CopperLayer {
  const swapped: Record<CopperLayer, CopperLayer> = {
    "F.Cu": "B.Cu",
    "B.Cu": "F.Cu",
    "In1.Cu": "In2.Cu",
    "In2.Cu": "In1.Cu",
  };
  return swapped[layer];
}
export function padLayers(doc: BoardDocument, pad: Pad, bottom = false) {
  const layers = copperLayers(doc);
  if (pad.mount !== "smd") {
    return layers;
  }
  const copper = layers.filter((l) => pad.layers.includes(l));
  return bottom ? copper.map(flip) : copper;
}

function padOutline(pad: Pad) {
  const { widthMm: w, heightMm: h } = pad;
  const dx = pad.trapezoidDeltaMm ?? 0;
  if (pad.shape === "polygon" && pad.polygon) {
    return pad.polygon;
  }
  if (pad.shape === "trapezoid") {
    return [
      { x: -(w + dx) / 2, y: -h / 2 },
      { x: (w + dx) / 2, y: -h / 2 },
      { x: (w - dx) / 2, y: h / 2 },
      { x: -(w - dx) / 2, y: h / 2 },
    ];
  }
  return rectangle(-w / 2, -h / 2, w, h);
}

function computePadShape(pad: Pad): Paths64 {
  const { widthMm: w, heightMm: h } = pad;
  const r = Math.min(w, h) / 2;
  if (pad.shape === "circle") {
    return circle({ x: 0, y: 0 }, r);
  }
  if (pad.shape === "oval") {
    return stroke(
      [
        { x: r - w / 2, y: r - h / 2 },
        { x: w / 2 - r, y: h / 2 - r },
      ],
      r * 2,
    );
  }
  if (pad.shape === "roundrect") {
    const corner = Math.min(0.5, pad.roundRectRatio ?? 0.25) * 2 * r;
    if (corner === r) {
      return computePadShape({ ...pad, shape: "oval" });
    }
    return offset(
      polygon(rectangle(corner - w / 2, corner - h / 2, w - 2 * corner, h - 2 * corner)),
      corner,
    );
  }
  return polygon(padOutline(pad));
}

export function padShape(pad: Pad): Paths64 {
  if (pad.shape === "polygon") {
    return computePadShape(pad);
  }
  const key = `${pad.shape}:${pad.widthMm}:${pad.heightMm}:${pad.roundRectRatio ?? ""}:${pad.trapezoidDeltaMm ?? ""}`;
  return cachedShape(padShapeCache, key, 512, () => computePadShape(pad));
}

function arcCenter(a: Point2D, b: Point2D, c: Point2D) {
  const x = b.x - a.x;
  const y = b.y - a.y;
  const u = c.x - a.x;
  const v = c.y - a.y;
  const d = 2 * (x * v - y * u);
  const l = x * x + y * y;
  const m = u * u + v * v;
  return { x: a.x + (l * v - m * y) / d, y: a.y + (m * x - l * u) / d, d };
}

export function arcPoints(start: Point2D, mid: Point2D, end: Point2D) {
  const center = arcCenter(start, mid, end);
  if (!center.d) {
    return [start, mid, end];
  }
  const angle = Math.atan2(start.y - center.y, start.x - center.x);
  const delta = Math.atan2(end.y - center.y, end.x - center.x) - angle;
  const sweep = delta * center.d > 0 ? delta : delta + Math.sign(center.d) * 2 * Math.PI;
  const radius = Math.hypot(start.x - center.x, start.y - center.y);
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) * Math.sqrt(radius / 0.004)));
  return [
    start,
    ...Array.from({ length: steps - 1 }, (_, i) =>
      polar(center, radius, angle + (sweep * (i + 1)) / steps),
    ),
    end,
  ];
}

function cubic(a: Point2D, b: Point2D, c: Point2D, d: Point2D, t: number) {
  const s = 1 - t;
  return {
    x: s ** 3 * a.x + 3 * t * s * s * b.x + 3 * t * t * s * c.x + t ** 3 * d.x,
    y: s ** 3 * a.y + 3 * t * s * s * b.y + 3 * t * t * s * c.y + t ** 3 * d.y,
  };
}

type Curve = Pick<TrackSegment, "start" | "end" | "kind" | "mid" | "cp1" | "cp2">;
export function trackPoints({ start, end, kind, mid, cp1, cp2 }: Curve) {
  if (kind === "arc" && mid) {
    return arcPoints(start, mid, end);
  }
  if (kind === "bezier" && cp1 && cp2) {
    const length = distance(start, cp1) + distance(cp1, cp2) + distance(cp2, end);
    const n = Math.max(4, Math.ceil(Math.sqrt(length * 1500)));
    return Array.from({ length: n + 1 }, (_, i) => cubic(start, cp1, cp2, end, i / n));
  }
  return [start, end];
}
export function contourPoints(contour: ClosedContour) {
  const points = [contour.start];
  let { start } = contour;
  for (const edge of contour.edges) {
    points.push(...trackPoints({ ...edge, start, end: edge.to }).slice(1));
    start = edge.to;
  }
  return points;
}

function isAxisEdge(a: Point2D, b: Point2D): boolean {
  return a.x === b.x || a.y === b.y;
}

function isAxisAlignedRect(path: Path64): boolean {
  return (
    path.length === 4 &&
    path.every((pt, i) => {
      const next = path[(i + 1) % 4];
      return next !== undefined && isAxisEdge(pt, next);
    })
  );
}

function rectPath64(b: Box64): Path64 {
  return [
    { x: b.left, y: b.top },
    { x: b.right, y: b.top },
    { x: b.right, y: b.bottom },
    { x: b.left, y: b.bottom },
  ];
}

function horizontalSpan(path: Path64, b: Box64): Box64 {
  const tol = 100;
  let xLo = b.right;
  let xHi = b.left;
  for (const pt of path) {
    if (Math.abs(pt.y - b.top) <= tol || Math.abs(pt.y - b.bottom) <= tol) {
      xLo = Math.min(xLo, pt.x);
      xHi = Math.max(xHi, pt.x);
    }
  }
  return { left: xLo, top: b.top, right: xHi, bottom: b.bottom };
}

function verticalSpan(path: Path64, b: Box64): Box64 {
  const tol = 100;
  let yLo = b.bottom;
  let yHi = b.top;
  for (const pt of path) {
    if (Math.abs(pt.x - b.left) <= tol || Math.abs(pt.x - b.right) <= tol) {
      yLo = Math.min(yLo, pt.y);
      yHi = Math.max(yHi, pt.y);
    }
  }
  return { left: b.left, top: yLo, right: b.right, bottom: yHi };
}

function edgeSpan(path: Path64, b: Box64) {
  return [horizontalSpan(path, b), verticalSpan(path, b)];
}

function safeOuterBoxes(outer: Paths64): Box64[] {
  const [ring] = outer;
  if (outer.length !== 1 || !ring) {
    return [];
  }
  const b = pathsBounds(outer);
  if (isAxisAlignedRect(ring)) {
    return [b];
  }
  const candidates = edgeSpan(ring, b).filter((c) => c.left < c.right && c.top < c.bottom);
  return candidates.filter((c) => difference([rectPath64(c)], outer, rule).length === 0);
}

export function boardAreaIndex(doc: BoardDocument, margin: number): BoardAreaIndex {
  const { outline, cutouts, slots } = doc.board;
  const outer = offset(polygon(contourPoints(outline)), -margin);
  const holes = cutouts.flatMap((c) => offset(polygon(contourPoints(c)), margin));
  const gaps = slots.flatMap((s) => stroke([s.start, s.end], s.widthMm + margin * 2));
  const obstacles = [...holes, ...gaps];
  const area = obstacles.length > 0 ? difference(outer, obstacles, rule) : outer;
  return {
    area,
    outerSafeBoxes: safeOuterBoxes(outer),
    holeBoxes: obstacles.map((path) => pathsBounds([path])),
  };
}

export function isInsideBoardArea(areaIndex: BoardAreaIndex, box: Box64): boolean {
  const insideOuter = areaIndex.outerSafeBoxes.some((safe) => boxContains(safe, box));
  if (!insideOuter) {
    return false;
  }
  return !areaIndex.holeBoxes.some((hole) => boxesOverlap(hole, box));
}

export function boardArea(doc: BoardDocument, margin: number) {
  return boardAreaIndex(doc, margin).area;
}

function children(node: PolyPath64) {
  return Array.from({ length: node.count }, (_, i) => node.child(i));
}
function islands(node: PolyPath64): Paths64[] {
  const holes = children(node);
  const rings = [node.polygon, ...holes.map((h) => h.polygon)].filter((p) => p !== null);
  return [rings, ...holes.flatMap((h) => children(h).flatMap(islands))];
}
export function splitIslands(paths: Paths64) {
  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Union, paths, null, tree, rule);
  return children(tree).flatMap(islands);
}

export interface Copper {
  id: string;
  netId: string;
  layers: CopperLayer[];
  point: Point2D;
  paths: Paths64;
  kind: "track" | "via" | "pad" | "zone" | "hole" | "art" | "keepout";
  ref?: string;
  pad?: Pad;
  track?: TrackSegment;
  via?: Via;
  drill?: Paths64;
  radiusMm?: number;
  drillRadiusMm?: number;
}

export function copperBounds(item: Copper): Box64 {
  return pathsBounds(item.paths);
}

export function drillBounds(item: Copper): Box64 {
  return pathsBounds(item.drill ?? []);
}

function padDrill(pad: Pad, point: Point2D, angle: number) {
  const hole = pad.drillMm ?? 0;
  if (!hole) {
    return undefined;
  }
  const reach = Math.max(0, ((pad.slotLengthMm ?? hole) - hole) / 2);
  const vertical = pad.heightMm > pad.widthMm;
  const ends = [-reach, reach].map((d) =>
    transform(point, vertical ? { x: 0, y: d } : { x: d, y: 0 }, angle),
  );
  return reach ? stroke(ends, hole) : circle(point, hole / 2);
}

function translatePath(path: Path64, dx: number, dy: number): Path64 {
  const out: Path64 = [];
  for (const pt of path) {
    out.push({ x: pt.x + dx, y: pt.y + dy });
  }
  return out;
}

function transformPath(path: Path64, origin: Point2D, deg: number, mirror: boolean): Path64 {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const src = mirror ? path.toReversed() : path;
  const out: Path64 = [];
  for (const pt of src) {
    const x = (mirror ? -pt.x : pt.x) / MM_TO_NM;
    const y = pt.y / MM_TO_NM;
    out.push({ x: nm(origin.x + x * cos - y * sin), y: nm(origin.y + x * sin + y * cos) });
  }
  return out;
}

function placePadPaths(shape: Paths64, point: Point2D, angle: number, bottom: boolean): Paths64 {
  if (angle === 0 && !bottom) {
    const dx = nm(point.x);
    const dy = nm(point.y);
    return shape.map((path) => translatePath(path, dx, dy));
  }
  return shape.map((path) => transformPath(path, point, angle, bottom));
}

function padCircleRadius(pad: Pad, npth: boolean): number | undefined {
  if (npth) {
    return pad.drillMm && !pad.slotLengthMm ? pad.drillMm / 2 : undefined;
  }
  return pad.shape === "circle" ? Math.min(pad.widthMm, pad.heightMm) / 2 : undefined;
}

function padDrillRadius(pad: Pad): number | undefined {
  return pad.drillMm && !pad.slotLengthMm ? pad.drillMm / 2 : undefined;
}

function padCopper(doc: BoardDocument, c: ComponentInstance, pad: Pad): Copper {
  const point = resolvePadPosition(c, pad);
  const bottom = c.side === "bottom";
  const angle = c.rotDeg + (bottom ? -pad.rotDeg : pad.rotDeg);
  const paths = placePadPaths(padShape(pad), point, angle, bottom);
  const drill = padDrill(pad, point, angle);
  const npth = pad.mount === "npth";
  return {
    id: c.id,
    ref: `${c.ref}.${pad.number}`,
    netId: npth ? "" : (c.pinNets[pad.number] ?? ""),
    kind: npth ? "hole" : "pad",
    point,
    pad,
    layers: padLayers(doc, pad, bottom),
    paths: npth && drill ? drill : paths,
    drill,
    radiusMm: padCircleRadius(pad, npth),
    drillRadiusMm: padDrillRadius(pad),
  };
}

function trackCopperItem(t: TrackSegment): Copper {
  return {
    kind: "track",
    id: t.id,
    netId: t.netId,
    layers: [t.layer],
    point: t.start,
    paths: trackShape(t),
    track: t,
  };
}

function viaCopperItem(doc: BoardDocument, v: Via): Copper {
  return {
    kind: "via",
    id: v.id,
    netId: v.netId,
    layers: span(doc, v),
    point: { x: v.x, y: v.y },
    paths: circle(v, v.diameterMm / 2),
    via: v,
    drill: circle(v, v.drillMm / 2),
    radiusMm: v.diameterMm / 2,
    drillRadiusMm: v.drillMm / 2,
  };
}

function holeCopperItem(
  layers: CopperLayer[],
  h: BoardDocument["board"]["mountingHoles"][number],
): Copper {
  return {
    kind: "hole",
    id: h.id,
    netId: "",
    layers,
    point: h,
    paths: circle(h, (h.padMm ?? h.drillMm) / 2),
    drill: circle(h, h.drillMm / 2),
    radiusMm: (h.padMm ?? h.drillMm) / 2,
    drillRadiusMm: h.drillMm / 2,
  };
}

export function trackShape(track: TrackSegment) {
  return stroke(trackPoints(track), track.widthMm);
}
export function routeCopper(doc: BoardDocument): Copper[] {
  const layers = copperLayers(doc);
  const pads = doc.components.flatMap(
    (c) => doc.footprints[c.footprintId]?.pads.map((pad) => padCopper(doc, c, pad)) ?? [],
  );
  const tracks = doc.routes.tracks.map(trackCopperItem);
  const vias = doc.routes.vias.map((v) => viaCopperItem(doc, v));
  const holes = doc.board.mountingHoles.map((h) => holeCopperItem(layers, h));
  return [...pads, ...tracks, ...vias, ...holes];
}

export function zoneCopper(doc: BoardDocument) {
  return doc.routes.zones.flatMap((z) =>
    splitIslands((z.filledPolygons ?? []).map((path) => path.map(toNm))).map((paths): Copper => ({
      kind: "zone",
      id: z.id,
      netId: z.netId,
      layers: [z.layer],
      paths,
      point: toMm(paths[0]?.[0] ?? { x: 0, y: 0 }),
    })),
  );
}

export function keepoutCopper(doc: BoardDocument): Copper[] {
  return doc.keepouts.map((k) => ({
    kind: "keepout",
    id: k.id,
    netId: "",
    point: k.shape[0] ?? { x: 0, y: 0 },
    layers: copperLayers(doc).filter((l) => k.layer === "all-copper" || l === k.layer),
    paths: polygon(k.shape),
  }));
}

export function netClearanceMap(doc: BoardDocument): Map<string, number> {
  const map = new Map<string, number>();
  for (const net of doc.nets) {
    if (net.clearanceMm !== undefined) {
      map.set(net.id, net.clearanceMm);
    }
  }
  return map;
}

export function clearance(doc: BoardDocument, ...ids: string[]) {
  return Math.max(
    doc.rules.minClearanceMm,
    ...doc.nets.filter((n) => ids.includes(n.id)).map((n) => n.clearanceMm ?? 0),
  );
}

export function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return distance(p, a);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function cross2d(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsIntersect(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): boolean {
  const d1 = cross2d(a1, a2, b1);
  const d2 = cross2d(a1, a2, b2);
  const d3 = cross2d(b1, b2, a1);
  const d4 = cross2d(b1, b2, a2);
  const ab = (d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0);
  const cd = (d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0);
  return ab && cd;
}

function segmentToSegmentDist(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): number {
  if (segmentsIntersect(a1, a2, b1, b2)) {
    return 0;
  }
  return Math.min(
    pointToSegmentDist(a1, b1, b2),
    pointToSegmentDist(a2, b1, b2),
    pointToSegmentDist(b1, a1, a2),
    pointToSegmentDist(b2, a1, a2),
  );
}

export function pointToPrimitiveGap(p: Point2D, radiusMm: number, b: Copper): number | undefined {
  if (b.radiusMm !== undefined) {
    return distance(p, b.point) - radiusMm - b.radiusMm;
  }
  if (b.track?.kind === "line") {
    return pointToSegmentDist(p, b.track.start, b.track.end) - radiusMm - b.track.widthMm / 2;
  }
  return undefined;
}

export function primitiveSurfaceGap(a: Copper, b: Copper): number | undefined {
  if (a.radiusMm !== undefined) {
    return pointToPrimitiveGap(a.point, a.radiusMm, b);
  }
  if (a.track?.kind !== "line") {
    return undefined;
  }
  if (b.radiusMm !== undefined) {
    return (
      pointToSegmentDist(b.point, a.track.start, a.track.end) - a.track.widthMm / 2 - b.radiusMm
    );
  }
  if (b.track?.kind === "line") {
    const dist = segmentToSegmentDist(a.track.start, a.track.end, b.track.start, b.track.end);
    return dist - (a.track.widthMm + b.track.widthMm) / 2;
  }
  return undefined;
}

export function overlaps(a: Paths64, b: Paths64) {
  if (!boxesOverlap(pathsBounds(a), pathsBounds(b))) {
    return false;
  }
  return intersect(a, b, rule).length > 0;
}
export function touches(a: Paths64, b: Paths64) {
  if (!boxesOverlap(pathsBounds(a), pathsBounds(b), TOUCH_NM)) {
    return false;
  }
  if (intersect(a, b, rule).length > 0) {
    return true;
  }
  return intersect(offset(a, TOUCH_MM), b, rule).length > 0;
}

function cachedTouchHalo(item: Copper, inflated?: Map<Copper, Paths64>): Paths64 {
  const existing = inflated?.get(item);
  if (existing) {
    return existing;
  }
  const halo = offset(item.paths, TOUCH_MM);
  inflated?.set(item, halo);
  return halo;
}

export function itemsTouch(a: Copper, b: Copper, inflated?: Map<Copper, Paths64>): boolean {
  if (!boxesOverlap(copperBounds(a), copperBounds(b), TOUCH_NM)) {
    return false;
  }
  const gap = primitiveSurfaceGap(a, b);
  if (gap !== undefined) {
    if (gap < -ANALYTICAL_SAFETY_MM) {
      return true;
    }
    if (gap > ANALYTICAL_SAFETY_MM) {
      return false;
    }
  }
  if (intersect(a.paths, b.paths, rule).length > 0) {
    return true;
  }
  return intersect(cachedTouchHalo(a, inflated), b.paths, rule).length > 0;
}

export function commonLayer(a: Copper, b: Copper) {
  return a.layers.find((l) => b.layers.includes(l));
}

export class SpatialIndex<T extends { paths: Paths64 }> {
  private readonly index?: Flatbush;
  private readonly items: T[];
  constructor(items: T[]) {
    this.items = items;
    if (items.length > 0) {
      const index = new Flatbush(items.length);
      for (const item of items) {
        const box = pathsBounds(item.paths);
        index.add(box.left, box.top, box.right, box.bottom);
      }
      index.finish();
      this.index = index;
    }
  }
  nearBox(b: Box64, mm = 0): T[] {
    const r = nm(mm);
    const hits = this.index?.search(b.left - r, b.top - r, b.right + r, b.bottom + r) ?? [];
    const out: T[] = [];
    for (const i of hits) {
      const item = this.items[i];
      if (item !== undefined) {
        out.push(item);
      }
    }
    return out;
  }
  near(paths: Paths64, mm = 0) {
    return this.nearBox(pathsBounds(paths), mm);
  }
}

class Groups {
  private readonly parents = new Map<Copper, Copper>();
  root(item: Copper): Copper {
    const parent = this.parents.get(item);
    if (!parent) {
      return item;
    }
    const root = this.root(parent);
    this.parents.set(item, root);
    return root;
  }
  join(a: Copper, b: Copper) {
    const x = this.root(a);
    const y = this.root(b);
    if (x !== y) {
      this.parents.set(y, x);
    }
  }
}

function joinTouchingNeighbors(
  item: Copper,
  hits: Copper[],
  groups: Groups,
  inflated: Map<Copper, Paths64>,
) {
  for (const other of hits) {
    if (
      other !== item &&
      other.netId === item.netId &&
      groups.root(item) !== groups.root(other) &&
      commonLayer(item, other) &&
      itemsTouch(item, other, inflated)
    ) {
      groups.join(item, other);
    }
  }
}

export function copperGroups(items: Copper[], existingIndex?: SpatialIndex<Copper>) {
  const groups = new Groups();
  const index = existingIndex ?? new SpatialIndex(items);
  const inflated = new Map<Copper, Paths64>();
  for (const item of items) {
    const hits = index.nearBox(copperBounds(item), TOUCH_MM);
    joinTouchingNeighbors(item, hits, groups, inflated);
  }
  return groups;
}

export function distance(a: Point2D, b: Point2D) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
interface Link {
  from: Copper;
  to: Copper;
  length: number;
}
function relax(from: Copper, targets: Set<Copper>, best: Map<Copper, Link>) {
  for (const to of targets) {
    const length = distance(from.point, to.point);
    if (length < (best.get(to)?.length ?? Infinity)) {
      best.set(to, { from, to, length });
    }
  }
}

function shortest(best: Map<Copper, Link>) {
  let link: Link | undefined;
  for (const candidate of best.values()) {
    if (!link || candidate.length < link.length) {
      link = candidate;
    }
  }
  return link;
}

function extendTree(seed: Copper, pending: Set<Copper>, groups: Groups, best: Map<Copper, Link>) {
  const added = [...pending].filter((p) => groups.root(p) === groups.root(seed));
  for (const p of added) {
    pending.delete(p);
    best.delete(p);
  }
  for (const p of added) {
    relax(p, pending, best);
  }
  return shortest(best);
}
function ratsnest(net: Net, pads: Copper[], groups: Groups) {
  const best = new Map<Copper, Link>();
  const wires: Airwire[] = [];
  const pending = new Set(pads);
  let [seed] = pads;
  while (seed) {
    const link = extendTree(seed, pending, groups, best);
    if (!link) {
      break;
    }
    wires.push(airwire(net, link));
    seed = link.to;
  }
  return wires;
}
function airwire(net: Net, { from, to }: Link): Airwire {
  return {
    netId: net.id,
    netName: net.name,
    from: from.point,
    to: to.point,
    fromRef: from.ref ?? from.id,
    toRef: to.ref ?? to.id,
  };
}

function connectedCount(pads: Copper[], groups: Groups) {
  const counts = Map.groupBy(pads, (p) => groups.root(p));
  return pads.filter((p) => (counts.get(groups.root(p))?.length ?? 0) > 1).length;
}

export function connectivityReport(
  doc: BoardDocument,
  items: Copper[],
  groups: Groups,
): ConnectivityReport {
  const airwires: Airwire[] = [];
  const brokenNets: string[] = [];
  const connectedPadsByNet: Record<string, number> = {};
  const byNet = Map.groupBy(
    items.filter((i) => i.kind === "pad"),
    (i) => i.netId,
  );
  for (const net of doc.nets) {
    const pads = byNet.get(net.id) ?? [];
    const wires = ratsnest(net, pads, groups);
    airwires.push(...wires);
    if (wires.length) {
      brokenNets.push(net.id);
    }
    connectedPadsByNet[net.id] = connectedCount(pads, groups);
  }
  return { airwires, brokenNets, unroutedCount: airwires.length, connectedPadsByNet };
}

export function createHasher(): Hasher {
  return { h1: 17, h2: 31, n: 0 };
}

export function mixInt(h: Hasher, value: number) {
  h.h1 = Math.imul(h.h1 + value, HASH_PRIME_1);
  h.h2 = Math.imul(h.h2 + value, HASH_PRIME_2);
  h.n += 1;
}

export function mixNum(h: Hasher, value: number) {
  mixInt(h, Math.round(value * MM_TO_NM));
}

function mixNumOpt(h: Hasher, value?: number) {
  if (value === undefined) {
    mixInt(h, 0);
    return;
  }
  mixInt(h, 1);
  mixNum(h, value);
}

export function mixStr(h: Hasher, value = "\0") {
  let { h1, h2 } = h;
  const len = value.length;
  h1 = Math.imul(h1 + len, HASH_PRIME_1);
  h2 = Math.imul(h2 + len, HASH_PRIME_2);
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 + code, HASH_PRIME_1);
    h2 = Math.imul(h2 + code, HASH_PRIME_2);
  }
  h.h1 = h1;
  h.h2 = h2;
  h.n += len + 1;
}

export function hashPoints(h: Hasher, pts: Point2D[]) {
  mixInt(h, pts.length);
  for (const pt of pts) {
    mixNum(h, pt.x);
    mixNum(h, pt.y);
  }
}

function hashPadExtras(h: Hasher, pad: Pad) {
  mixNumOpt(h, pad.drillMm);
  mixNumOpt(h, pad.slotLengthMm);
  mixNumOpt(h, pad.roundRectRatio);
  mixNumOpt(h, pad.trapezoidDeltaMm);
  hashPoints(h, pad.polygon ?? []);
  hashLayers(h, pad.layers);
}

export function hashPad(h: Hasher, pad: Pad) {
  mixStr(h, pad.number);
  mixNum(h, pad.x);
  mixNum(h, pad.y);
  mixNum(h, pad.widthMm);
  mixNum(h, pad.heightMm);
  mixNum(h, pad.rotDeg);
  mixStr(h, pad.shape);
  mixStr(h, pad.mount);
  hashPadExtras(h, pad);
}

function hashLayers(h: Hasher, layers: string[]) {
  mixInt(h, layers.length);
  for (const layer of layers) {
    mixStr(h, layer);
  }
}

function hashComponents(h: Hasher, doc: BoardDocument) {
  const seen = new Set<string>();
  mixInt(h, doc.components.length);
  for (const c of doc.components) {
    mixStr(h, c.id);
    mixStr(h, c.ref);
    mixStr(h, c.footprintId);
    mixNum(h, c.x);
    mixNum(h, c.y);
    mixNum(h, c.rotDeg);
    mixStr(h, c.side);
    hashPinNets(h, c.pinNets);
    hashFootprintOnce(h, doc, c.footprintId, seen);
  }
}

export function hashPinNets(h: Hasher, pinNets: Record<string, string>) {
  for (const pin in pinNets) {
    if (Object.hasOwn(pinNets, pin)) {
      mixStr(h, pin);
      mixStr(h, pinNets[pin] ?? "");
    }
  }
}

export function hashFootprintOnce(h: Hasher, doc: BoardDocument, fpId: string, seen: Set<string>) {
  if (seen.has(fpId)) {
    return;
  }
  seen.add(fpId);
  const pads = doc.footprints[fpId]?.pads ?? [];
  mixInt(h, pads.length);
  for (const pad of pads) {
    hashPad(h, pad);
  }
}

export function hashPointOpt(h: Hasher, pt?: Point2D) {
  if (!pt) {
    mixInt(h, 0);
    return;
  }
  mixInt(h, 1);
  mixNum(h, pt.x);
  mixNum(h, pt.y);
}

function hashTracks(h: Hasher, tracks: TrackSegment[]) {
  mixInt(h, tracks.length);
  for (const t of tracks) {
    mixStr(h, t.id);
    mixStr(h, t.netId);
    mixStr(h, t.layer);
    mixNum(h, t.widthMm);
    mixStr(h, t.kind);
    hashPointOpt(h, t.start);
    hashPointOpt(h, t.end);
    hashPointOpt(h, t.mid);
    hashPointOpt(h, t.cp1);
    hashPointOpt(h, t.cp2);
  }
}

function hashVias(h: Hasher, vias: Via[]) {
  mixInt(h, vias.length);
  for (const v of vias) {
    mixStr(h, v.id);
    mixStr(h, v.netId);
    mixNum(h, v.x);
    mixNum(h, v.y);
    mixNum(h, v.diameterMm);
    mixNum(h, v.drillMm);
    mixStr(h, v.layers[0]);
    mixStr(h, v.layers[1]);
  }
}

function hashMountingHoles(h: Hasher, holes: BoardDocument["board"]["mountingHoles"]) {
  mixInt(h, holes.length);
  for (const m of holes) {
    mixStr(h, m.id);
    mixNum(h, m.x);
    mixNum(h, m.y);
    mixNum(h, m.drillMm);
    mixNum(h, m.padMm ?? -1);
  }
}

function hashZonePolys(h: Hasher, polys: Point2D[][]) {
  mixInt(h, polys.length);
  for (const poly of polys) {
    hashPoints(h, poly);
  }
}

function hashZones(h: Hasher, doc: BoardDocument) {
  mixInt(h, doc.routes.zones.length);
  for (const z of doc.routes.zones) {
    mixStr(h, z.id);
    mixStr(h, z.netId);
    mixStr(h, z.layer);
    hashZonePolys(h, z.filledPolygons ?? []);
  }
}

function copperStamp(doc: BoardDocument): string {
  const h = createHasher();
  mixInt(h, doc.stackup.layers);
  mixInt(h, doc.nets.length);
  for (const n of doc.nets) {
    mixStr(h, n.id);
    mixStr(h, n.name);
  }
  hashComponents(h, doc);
  hashTracks(h, doc.routes.tracks);
  hashVias(h, doc.routes.vias);
  hashMountingHoles(h, doc.board.mountingHoles);
  hashZones(h, doc);
  return `${h.h1}:${h.h2}:${h.n}`;
}

export function getBoardCopper(doc: BoardDocument): BoardCopperCache {
  const stamp = copperStamp(doc);
  const cached = boardCopperCache.get(doc);
  if (cached && cached.stamp === stamp) {
    return cached;
  }
  const route = routeCopper(doc);
  const zone = zoneCopper(doc);
  const copper = [...route, ...zone].filter((i) => i.netId);
  const groups = copperGroups(copper);
  const connectivity = connectivityReport(doc, copper, groups);
  const entry: BoardCopperCache = { stamp, route, zone, copper, groups, connectivity };
  boardCopperCache.set(doc, entry);
  return entry;
}

function cloneAirwire(w: Airwire): Airwire {
  return {
    ...w,
    from: { x: w.from.x, y: w.from.y },
    to: { x: w.to.x, y: w.to.y },
  };
}

function cloneConnectivity(report: ConnectivityReport): ConnectivityReport {
  return {
    airwires: report.airwires.map(cloneAirwire),
    brokenNets: [...report.brokenNets],
    unroutedCount: report.unroutedCount,
    connectedPadsByNet: { ...report.connectedPadsByNet },
  };
}

export function computeConnectivity(doc: BoardDocument) {
  return cloneConnectivity(getBoardCopper(doc).connectivity);
}
