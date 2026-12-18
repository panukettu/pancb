import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  type Paths64,
  type PolyPath64,
  PolyTree64,
  booleanOpWithPolyTree,
  difference,
  inflatePaths,
  ramerDouglasPeuckerPaths,
  union,
} from "clipper2-ts";

import type { BBox2D, Point2D } from "../../types.ts";

export const NM_PER_MM = 1_000_000;
export const CURVE_TOLERANCE_MM = 0.01;
const MAX_CURVE_SEGMENTS = 2048;
const ARC_TOLERANCE_NM = 1000;

export interface Frame2D {
  x: number;
  y: number;
  rotDeg: number;
}

export interface PolygonWithHoles {
  outer: Point2D[];
  holes: Point2D[][];
}

export interface Arc2D {
  center: Point2D;
  radius: number;
  startRad: number;
  sweepRad: number;
}

export function toPaths64(polygons: Point2D[][]): Paths64 {
  return polygons.map((poly) =>
    poly.map((p) => ({ x: Math.round(p.x * NM_PER_MM), y: Math.round(p.y * NM_PER_MM) })),
  );
}

export function fromPaths64(paths: Paths64): Point2D[][] {
  return paths.map((path) => path.map((p) => ({ x: p.x / NM_PER_MM, y: p.y / NM_PER_MM })));
}

export function unionPaths(paths: Paths64): Paths64 {
  return union(paths, FillRule.NonZero);
}

export function subtractPaths(subject: Paths64, clip: Paths64): Paths64 {
  return difference(subject, clip, FillRule.NonZero);
}

export function simplifyPaths(paths: Paths64, tolMm: number): Paths64 {
  return ramerDouglasPeuckerPaths(paths, tolMm * NM_PER_MM);
}

export function offsetPaths(paths: Paths64, deltaMm: number): Paths64 {
  const delta = Math.round(deltaMm * NM_PER_MM);
  return inflatePaths(paths, delta, JoinType.Round, EndType.Polygon, 2, ARC_TOLERANCE_NM);
}

export function strokePaths(paths: Point2D[][], widthMm: number, closed = false): Paths64 {
  const delta = Math.round((widthMm / 2) * NM_PER_MM);
  const endType = closed ? EndType.Joined : EndType.Round;
  return unionPaths(
    inflatePaths(toPaths64(paths), delta, JoinType.Round, endType, 2, ARC_TOLERANCE_NM),
  );
}

export function rotatePoint(p: Point2D, deg: number): Point2D {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos };
}

export function framePoint(frame: Frame2D, p: Point2D): Point2D {
  const r = rotatePoint(p, frame.rotDeg);
  return { x: frame.x + r.x, y: frame.y + r.y };
}

export function segmentsForArc(radius: number, sweepRad: number, tolMm: number): number {
  if (radius <= tolMm) {
    return 1;
  }
  const step = 2 * Math.acos(1 - tolMm / radius);
  return Math.min(MAX_CURVE_SEGMENTS, Math.max(1, Math.ceil(Math.abs(sweepRad) / step)));
}

export function arcPoints(arc: Arc2D, tolMm: number): Point2D[] {
  const n = segmentsForArc(arc.radius, arc.sweepRad, tolMm);
  const out: Point2D[] = [];
  for (let i = 0; i <= n; i += 1) {
    const a = arc.startRad + (arc.sweepRad * i) / n;
    out.push({
      x: arc.center.x + arc.radius * Math.cos(a),
      y: arc.center.y + arc.radius * Math.sin(a),
    });
  }
  return out;
}

export function circlePolygon(
  center: Point2D,
  radius: number,
  tolMm = CURVE_TOLERANCE_MM,
): Point2D[] {
  const n = segmentsForArc(radius, 2 * Math.PI, tolMm);
  const out: Point2D[] = [];
  const step = (2 * Math.PI) / n;
  for (let i = 0; i < n; i += 1) {
    const a = step * i;
    out.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
  }
  return out;
}

export function roundedRectPolygon(widthMm: number, heightMm: number, radiusMm: number): Point2D[] {
  const r = Math.min(radiusMm, widthMm / 2, heightMm / 2);
  const hx = widthMm / 2 - r;
  const hy = heightMm / 2 - r;
  const corners = [
    { x: hx, y: hy },
    { x: -hx, y: hy },
    { x: -hx, y: -hy },
    { x: hx, y: -hy },
  ];
  return corners.flatMap((center, i) =>
    arcPoints(
      { center, radius: r, startRad: (i * Math.PI) / 2, sweepRad: Math.PI / 2 },
      CURVE_TOLERANCE_MM,
    ),
  );
}

function distanceToChord(p: Point2D, a: Point2D, b: Point2D): number {
  return Math.hypot(p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2);
}

function curveSegments(secondDiff: number, tolMm: number): number {
  return Math.min(MAX_CURVE_SEGMENTS, Math.max(1, Math.ceil(Math.sqrt(secondDiff / tolMm))));
}

export function flattenQuadratic(p0: Point2D, p1: Point2D, p2: Point2D, tolMm: number): Point2D[] {
  const n = curveSegments(distanceToChord(p1, p0, p2) / 2, tolMm);
  return Array.from({ length: n }, (_, k) => {
    const t = (k + 1) / n;
    const u = 1 - t;
    return {
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    };
  });
}

export function flattenCubic(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  tolMm: number,
): Point2D[] {
  const d1 = Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
  const d2 = Math.hypot(p1.x - 2 * p2.x + p3.x, p1.y - 2 * p2.y + p3.y);
  const n = curveSegments(0.75 * Math.max(d1, d2), tolMm);
  return Array.from({ length: n }, (_, k) => {
    const t = (k + 1) / n;
    const u = 1 - t;
    const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return {
      x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
      y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
    };
  });
}

export function arcThroughPoints(start: Point2D, mid: Point2D, end: Point2D): Arc2D {
  const d = 2 * (start.x * (mid.y - end.y) + mid.x * (end.y - start.y) + end.x * (start.y - mid.y));
  const s2 = start.x ** 2 + start.y ** 2;
  const m2 = mid.x ** 2 + mid.y ** 2;
  const e2 = end.x ** 2 + end.y ** 2;
  const center = {
    x: (s2 * (mid.y - end.y) + m2 * (end.y - start.y) + e2 * (start.y - mid.y)) / d,
    y: (s2 * (end.x - mid.x) + m2 * (start.x - end.x) + e2 * (mid.x - start.x)) / d,
  };
  const angle = (p: Point2D): number => Math.atan2(p.y - center.y, p.x - center.x);
  const ccw = d > 0;
  const sweep = normalizeSweep(angle(end) - angle(start), ccw);
  return {
    center,
    radius: Math.hypot(start.x - center.x, start.y - center.y),
    startRad: angle(start),
    sweepRad: sweep,
  };
}

export function normalizeSweep(sweepRad: number, ccw: boolean): number {
  const full = 2 * Math.PI;
  const positive = ((sweepRad % full) + full) % full;
  return ccw ? positive : positive - full;
}

function expandBounds(box: BBox2D, poly: Point2D[]): void {
  for (const p of poly) {
    box.minX = Math.min(box.minX, p.x);
    box.minY = Math.min(box.minY, p.y);
    box.maxX = Math.max(box.maxX, p.x);
    box.maxY = Math.max(box.maxY, p.y);
  }
}

export function polygonBounds(polygons: Point2D[][]): BBox2D {
  const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const poly of polygons) {
    expandBounds(box, poly);
  }
  return box;
}

export function bboxCenter(box: BBox2D): Point2D {
  return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
}

function nodePoints(node: PolyPath64): Point2D[] {
  return fromPaths64([node.poly ?? []])[0] ?? [];
}

function collectShapes(node: PolyPath64, out: PolygonWithHoles[]): void {
  for (let i = 0; i < node.count; i += 1) {
    const outer = node.child(i);
    const holes = Array.from({ length: outer.count }, (_, j) => outer.child(j));
    out.push({ outer: nodePoints(outer), holes: holes.map(nodePoints) });
    for (const hole of holes) {
      collectShapes(hole, out);
    }
  }
}

export function polygonsWithHoles(contours: Point2D[][], evenOdd: boolean): PolygonWithHoles[] {
  const tree = new PolyTree64();
  const fillRule = evenOdd ? FillRule.EvenOdd : FillRule.NonZero;
  booleanOpWithPolyTree(ClipType.Union, toPaths64(contours), null, tree, fillRule);
  const shapes: PolygonWithHoles[] = [];
  collectShapes(tree, shapes);
  return shapes;
}
