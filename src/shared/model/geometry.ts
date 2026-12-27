import { difference, EndType, FillRule, inflatePaths, JoinType, union } from "clipper2-ts";

import type {
  BBox2D,
  BoardDocument,
  BoardSlot,
  ClosedContour,
  ContourEdge,
  MountingHole,
  Nm,
  Pad,
  PanelFeature,
  Point2D,
  PointNm,
} from "../../types.ts";
import { localToBoard, pointToNm, nmToPoint } from "./units.ts";

const originPoint = { x: 0, y: 0 };
const defaultTolerance = 0.005;
const turn = Math.PI * 2;
export const SLOT_RING_MM = 0.3;
type Arc = Extract<ContourEdge, { kind: "arc" }>;
type Cubic = Extract<ContourEdge, { kind: "bezier" }>;

export function mouseBites(feature: PanelFeature): MountingHole[] {
  if (feature.kind !== "mouse-bite") {
    return [];
  }
  const count = feature.holeCount ?? 5;
  const pitch = feature.holePitchMm ?? 1;
  return Array.from({ length: count }, (_, i) => ({
    ...localToBoard({ x: (i - (count - 1) / 2) * pitch, y: 0 }, { ...feature, side: "top" }),
    id: feature.id,
    drillMm: feature.holeDiameterMm ?? 0.5,
    plated: false,
  }));
}

export function holeDiameter(h: MountingHole) {
  return h.plated ? Math.max(h.padMm ?? 0, h.drillMm) : h.drillMm;
}

export function boardDrills(board: BoardDocument["board"]) {
  return [...board.mountingHoles, ...board.panelFeatures.flatMap(mouseBites)];
}

export function slotLands(slots: BoardSlot[]) {
  return slots
    .filter((s) => s.plated)
    .map(({ start, end, widthMm }) => ({ start, end, widthMm: widthMm + 2 * SLOT_RING_MM }));
}

export function platedSlotPad({ start, end, widthMm }: BoardSlot): Pad {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const slotLengthMm = Math.hypot(dx, dy) + widthMm;
  return {
    number: "",
    x: (start.x + end.x) / 2,
    y: (start.y + end.y) / 2,
    rotDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
    shape: "oval",
    mount: "tht",
    drillMm: widthMm,
    slotLengthMm,
    widthMm: slotLengthMm + 2 * SLOT_RING_MM,
    heightMm: widthMm + 2 * SLOT_RING_MM,
    layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
  };
}

function line(contour: ClosedContour, to: Point2D) {
  const from = contour.edges.at(-1)?.to ?? contour.start;
  if (from.x !== to.x || from.y !== to.y) {
    contour.edges.push({ kind: "line", to });
  }
}

function corner(contour: ClosedContour, center: Point2D, r: number, dx: number, dy: number) {
  const { x, y } = center;
  line(contour, { x: x + r * dx, y: y + r * dy });
  if (r > 0) {
    const d = r * Math.SQRT1_2;
    contour.edges.push({
      kind: "arc",
      mid: { x: x + d * (dx - dy), y: y + d * (dy + dx) },
      to: { x: x - r * dy, y: y + r * dx },
    });
  }
}

export function roundedRectContour(
  widthMm: number,
  heightMm: number,
  radiusMm: number,
  origin: Point2D = originPoint,
): ClosedContour {
  if (!(
    widthMm > 0 &&
    heightMm > 0 &&
    radiusMm >= 0 &&
    2 * radiusMm <= Math.min(widthMm, heightMm)
  )) {
    throw new RangeError("Invalid rounded rectangle dimensions");
  }
  const left = origin.x + radiusMm;
  const bottom = origin.y + radiusMm;
  const right = origin.x + widthMm - radiusMm;
  const top = origin.y + heightMm - radiusMm;
  const contour: ClosedContour = { start: { x: left, y: origin.y }, edges: [] };
  corner(contour, { x: right, y: bottom }, radiusMm, 0, -1);
  corner(contour, { x: right, y: top }, radiusMm, 1, 0);
  corner(contour, { x: left, y: top }, radiusMm, 0, 1);
  corner(contour, { x: left, y: bottom }, radiusMm, -1, 0);
  return contour;
}

export function rectContour(x: number, y: number, widthMm: number, heightMm: number) {
  return roundedRectContour(widthMm, heightMm, 0, { x, y });
}

function delta(a: Point2D, b: Point2D) {
  return { x: a.x - b.x, y: a.y - b.y };
}
function cross(a: Point2D, b: Point2D) {
  return a.x * b.y - a.y * b.x;
}
function midpoint(a: Point2D, b: Point2D) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

export function segmentDistanceMm(point: Point2D, start: Point2D, end: Point2D) {
  const v = delta(end, start);
  const p = delta(point, start);
  const size = v.x * v.x + v.y * v.y;
  const t = size === 0 ? 0 : Math.min(1, Math.max(0, (p.x * v.x + p.y * v.y) / size));
  return Math.hypot(p.x - t * v.x, p.y - t * v.y);
}

function circle(start: Point2D, arc: Arc) {
  const a = delta(arc.mid, start);
  const b = delta(arc.to, start);
  const det = 2 * cross(a, b);
  if (!det) {
    throw new RangeError("Arc needs three non-collinear points");
  }
  const u = (a.x * a.x + a.y * a.y) / det;
  const v = (b.x * b.x + b.y * b.y) / det;
  const center = { x: start.x + u * b.y - v * a.y, y: start.y + v * a.x - u * b.x };
  return { center, direction: Math.sign(det) };
}

function arcSpan(
  points: Point2D[],
  from: Point2D,
  to: Point2D,
  center: Point2D,
  direction: number,
  tolerance: number,
) {
  const a = delta(from, center);
  const b = delta(to, center);
  const radius = Math.hypot(a.x, a.y);
  const angle = Math.atan2(a.y, a.x);
  const sweep = (direction * (Math.atan2(b.y, b.x) - angle) + turn) % turn;
  const step = 4 * Math.asin(Math.sqrt(Math.min(0.5, tolerance / (2 * radius))));
  const count = Math.ceil(sweep / step);
  for (let i = 1; i < count; i += 1) {
    const t = angle + (direction * sweep * i) / count;
    points.push({ x: center.x + radius * Math.cos(t), y: center.y + radius * Math.sin(t) });
  }
  points.push(to);
}

function appendCubic(points: Point2D[], start: Point2D, edge: Cubic, tolerance: number) {
  const { cp1, cp2, to } = edge;
  if (Math.max(segmentDistanceMm(cp1, start, to), segmentDistanceMm(cp2, start, to)) <= tolerance) {
    points.push(to);
    return;
  }
  const a = midpoint(start, cp1);
  const b = midpoint(cp1, cp2);
  const c = midpoint(cp2, to);
  const d = midpoint(a, b);
  const e = midpoint(b, c);
  const mid = midpoint(d, e);
  appendCubic(points, start, { kind: "bezier", cp1: a, cp2: d, to: mid }, tolerance);
  appendCubic(points, mid, { kind: "bezier", cp1: e, cp2: c, to }, tolerance);
}

function appendEdge(points: Point2D[], start: Point2D, edge: ContourEdge, tolerance: number) {
  if (edge.kind === "arc") {
    const { center, direction } = circle(start, edge);
    arcSpan(points, start, edge.mid, center, direction, tolerance);
    arcSpan(points, edge.mid, edge.to, center, direction, tolerance);
  } else if (edge.kind === "bezier") {
    appendCubic(points, start, edge, tolerance);
  } else {
    points.push(edge.to);
  }
}

export function sampleContourNm(contour: ClosedContour, toleranceMm = defaultTolerance): PointNm[] {
  if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) {
    throw new RangeError("Expected positive tolerance");
  }
  let { start } = contour;
  const points = [start];
  for (const edge of contour.edges) {
    appendEdge(points, start, edge, toleranceMm);
    start = edge.to;
  }
  return openPath(points.map(pointToNm));
}

function openPath(nm: PointNm[]) {
  const [first] = nm;
  const last = nm.at(-1);
  if (first && last && first !== last && first.x === last.x && first.y === last.y) {
    nm.pop();
  }
  return nm;
}

export function sampleContour(contour: ClosedContour, toleranceMm = defaultTolerance): Point2D[] {
  return sampleContourNm(contour, toleranceMm).map(nmToPoint);
}

export function signedArea(points: Point2D[]) {
  let prev = points.at(-1) ?? originPoint;
  let sum = 0;
  for (const p of points) {
    sum += cross(prev, p);
    prev = p;
  }
  return sum / 2;
}

export function polygonArea(points: Point2D[]) {
  return Math.abs(signedArea(points));
}

export function pointsBBox(points: Point2D[]): BBox2D {
  if (!points.length) {
    throw new RangeError("Empty point set");
  }
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    box.minX = Math.min(box.minX, x);
    box.maxX = Math.max(box.maxX, x);
    box.minY = Math.min(box.minY, y);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
}

export function contourBBox(contour: ClosedContour, toleranceMm = defaultTolerance) {
  return pointsBBox(sampleContour(contour, toleranceMm));
}

export function pointInPolygon(point: Point2D, polygon: Point2D[]) {
  let prev = polygon.at(-1) ?? originPoint;
  let inside = false;
  for (const p of polygon) {
    if (segmentDistanceMm(point, prev, p) === 0) {
      return true;
    }
    if (
      p.y > point.y !== prev.y > point.y &&
      point.x < p.x + ((point.y - p.y) * (prev.x - p.x)) / (prev.y - p.y)
    ) {
      inside = !inside;
    }
    prev = p;
  }
  return inside;
}

function integerPaths(paths: PointNm[][]) {
  for (const path of paths) {
    if (path.some((p) => !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y))) {
      throw new RangeError("Expected integer nanometers");
    }
  }
  return paths;
}

function coordinates(paths: PointNm[][]) {
  return paths.map((path) => path.map(({ x, y }) => ({ x, y })));
}

export function unionPolygonsNm(paths: PointNm[][]): PointNm[][] {
  return coordinates(union(integerPaths(paths), FillRule.NonZero));
}

export function diffPolygonsNm(subject: PointNm[][], clip: PointNm[][]): PointNm[][] {
  return coordinates(difference(integerPaths(subject), integerPaths(clip), FillRule.NonZero));
}

export function offsetPolygonsNm(paths: PointNm[][], deltaNm: Nm): PointNm[][] {
  if (!Number.isSafeInteger(deltaNm)) {
    throw new RangeError("Expected integer offset");
  }
  return coordinates(inflatePaths(integerPaths(paths), deltaNm, JoinType.Miter, EndType.Polygon));
}
