import { rotatePoint } from "../../shared/art/geometry.ts";
import { contourBBox, roundedRectContour, segmentDistanceMm } from "../../shared/model/geometry.ts";
import { normalizeDeg } from "../../shared/model/units.ts";
import { insertLayerSwitchVia, walkaroundRoute } from "../../shared/routing/router.ts";
import type {
  ArtGeometry,
  DrcViolation,
  BoardSlot,
  BBox2D,
  BoardDocument,
  BoardOp,
  BoardSide,
  CopperLayer,
  ComponentInstance,
  ArtItem,
  Point2D,
} from "../../types.ts";
import {
  boxCorners,
  buildSpatialIndex,
  pickAtPoint,
  type BoardIndex,
  type PickItem,
} from "../canvas2d/spatial.ts";
import type { HoverTarget } from "./types.ts";

type Axis = "x" | "y";
interface Edge {
  name: "bottom" | "right" | "top" | "left";
  axis: Axis;
  bound: keyof BBox2D;
  start: Point2D;
  end: Point2D;
  mid: Point2D;
  lengthMm: number;
}
export function midpoint(a: Point2D, b: Point2D) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
export function distance(a: Point2D, b: Point2D) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
function edge(name: Edge["name"], bound: keyof BBox2D, a: Point2D, b: Point2D, r: number): Edge {
  const axis = a.x === b.x ? "x" : "y";
  const delta = { x: Math.sign(b.x - a.x) * r, y: Math.sign(b.y - a.y) * r };
  return {
    name,
    bound,
    axis,
    lengthMm: distance(a, b),
    mid: midpoint(a, b),
    start: { x: a.x + delta.x, y: a.y + delta.y },
    end: { x: b.x - delta.x, y: b.y - delta.y },
  };
}
function sides({ minX: x, minY: y, maxX: u, maxY: v }: BBox2D, r: number) {
  const a = { x, y };
  const b = { x: u, y };
  const c = { x: u, y: v };
  const d = { x, y: v };
  return [
    edge("bottom", "minY", a, b, r),
    edge("right", "maxX", b, c, r),
    edge("top", "maxY", c, d, r),
    edge("left", "minX", d, a, r),
  ];
}
function filletRadius(doc: BoardDocument) {
  const { edges, start } = doc.board.outline;
  const i = edges.findIndex((e) => e.kind === "arc");
  const arc = edges[i];
  return arc ? Math.abs(arc.to.x - (edges[i - 1]?.to ?? start).x) : 0;
}
function isRectangle(doc: BoardDocument, edges: Edge[], r: number) {
  const outline = doc.board.outline.edges;
  const arcs = outline.filter((e) => e.kind === "arc");
  const ends = edges.flatMap((e) => [e.start, e.end]);
  return (
    arcs.length === (r > 0 ? 4 : 0) &&
    outline.every((e) => e.kind !== "bezier" && ends.some((p) => distance(p, e.to) < 0.0001)) &&
    ends.every((p) => outline.some((e) => distance(p, e.to) < 0.0001))
  );
}
const metrics = new WeakMap<BoardDocument, ReturnType<typeof boardMetrics>>();
export function extractBoardMetrics(doc: BoardDocument) {
  const cached = metrics.get(doc);
  if (cached) {
    return cached;
  }
  const result = boardMetrics(doc);
  metrics.set(doc, result);
  return result;
}
function boardMetrics(doc: BoardDocument) {
  const box = contourBBox(doc.board.outline);
  const radiusMm = filletRadius(doc);
  const edges = sides(box, radiusMm);
  const editable = isRectangle(doc, edges, radiusMm);
  return {
    ...box,
    widthMm: box.maxX - box.minX,
    heightMm: box.maxY - box.minY,
    radiusMm,
    edges: editable ? edges : [],
    corners: editable ? boxCorners(box) : [],
  };
}
function outlineOps(b: BBox2D, r: number): BoardOp[] {
  const width = b.maxX - b.minX;
  const height = b.maxY - b.minY;
  if (!(width > 0 && height > 0)) {
    return [];
  }
  const radius = Math.min(width / 2, height / 2, Math.max(0, r));
  return [
    {
      op: "set-outline",
      outline: roundedRectContour(width, height, radius, { x: b.minX, y: b.minY }),
    },
  ];
}
export function resizeBoardOutline(
  doc: BoardDocument,
  edgeIndex: number,
  nextCoordMm: number,
): BoardOp[] {
  const m = extractBoardMetrics(doc);
  const e = m.edges[edgeIndex];
  return e ? outlineOps({ ...m, [e.bound]: nextCoordMm }, m.radiusMm) : [];
}
export function filletBoardOutline(doc: BoardDocument, nextRadiusMm: number): BoardOp[] {
  const m = extractBoardMetrics(doc);
  return m.corners.length ? outlineOps(m, nextRadiusMm) : [];
}

const indices = new WeakMap<BoardDocument, BoardIndex>();
export function boardIndex(doc: BoardDocument) {
  const index = indices.get(doc) ?? buildSpatialIndex(doc);
  indices.set(doc, index);
  return index;
}
function visible(doc: BoardDocument, side: BoardSide, item: PickItem) {
  if (item.kind === "art") {
    return doc.art.some((a) => a.id === item.id && a.side === side);
  }
  if (item.kind === "component") {
    return doc.components.some((c) => c.id === item.id && c.side === side);
  }
  if (item.kind === "track") {
    const layer = side === "top" ? "F.Cu" : "B.Cu";
    return doc.routes.tracks.some((t) => t.id === item.id && t.layer === layer);
  }
  if (item.kind !== "pad") {
    return true;
  }
  return visiblePad(doc, side, item);
}
function visiblePad(doc: BoardDocument, side: BoardSide, item: PickItem) {
  const c = doc.components.find((part) => part.id === item.componentId);
  const pad = c && doc.footprints[c.footprintId]?.pads.find((p) => p.number === item.number);
  return pad?.mount === "tht" || (c?.side === side && pad?.mount === "smd");
}
const order = ["pad", "component", "hole", "slot", "art"] as const;
function ownArt(doc: BoardDocument, items: PickItem[], compId: string) {
  return items.find(
    (i) => i.kind === "art" && doc.art.some((a) => a.id === i.id && a.anchorComponentId === compId),
  );
}
function itemTarget(doc: BoardDocument, items: PickItem[]): HoverTarget | undefined {
  for (const kind of order) {
    const item = items.find((i) => i.kind === kind);
    if (item) {
      const mark = kind === "component" ? ownArt(doc, items, item.id) : undefined;
      return mark ? targetFor(doc, mark, "art") : targetFor(doc, item, kind);
    }
  }
  const copper = items.find((item) => item.kind === "track" || item.kind === "via");
  return copper?.netId ? { kind: "net", id: copper.netId } : undefined;
}
function targetFor(doc: BoardDocument, i: PickItem, kind: (typeof order)[number]): HoverTarget {
  if (kind === "pad") {
    return padTarget(i);
  }
  if (kind === "component") {
    return { kind, id: i.id, ref: doc.components.find((c) => c.id === i.id)?.ref ?? i.id };
  }
  return { kind, id: i.id };
}
function padTarget(i: PickItem): HoverTarget {
  if (i.center && i.componentId && i.number) {
    return {
      kind: "pad",
      componentId: i.componentId,
      padNumber: i.number,
      netId: i.netId,
      ...i.center,
    };
  }
  return { kind: "none" };
}
function nearCorner(p: Point2D, pos: Point2D, r: number, t: number, box: BBox2D) {
  const dx = pos.x === box.minX ? p.x - pos.x : pos.x - p.x;
  const dy = pos.y === box.minY ? p.y - pos.y : pos.y - p.y;
  return (
    distance(p, pos) <= t ||
    (dx <= r + t && dy <= r + t && Math.abs(Math.hypot(r - dx, r - dy) - r) <= t)
  );
}
function outlineTarget(doc: BoardDocument, p: Point2D, t: number): HoverTarget {
  const metrics = extractBoardMetrics(doc);
  const { radiusMm, corners, edges } = metrics;
  const cornerIndex = corners.findIndex((pos) => nearCorner(p, pos, radiusMm, t, metrics));
  const pos = corners[cornerIndex];
  if (pos) {
    return { kind: "corner", cornerIndex, radiusMm, pos };
  }
  const edgeIndex = edges.findIndex((e) => segmentDistanceMm(p, e.start, e.end) <= t);
  const e = edges[edgeIndex];
  return e ? { kind: "edge", edgeIndex, lengthMm: e.lengthMm, mid: e.mid } : { kind: "none" };
}
export function hitTestBoard(
  doc: BoardDocument,
  activeSide: BoardSide,
  boardPoint: Point2D,
  toleranceMm: number,
): HoverTarget {
  const hits = pickAtPoint(boardIndex(doc), boardPoint, toleranceMm).filter((i) =>
    visible(doc, activeSide, i),
  );
  return itemTarget(doc, hits) ?? outlineTarget(doc, boardPoint, toleranceMm);
}

export function switchLayer(layer: CopperLayer): CopperLayer {
  return layer === "B.Cu" ? "F.Cu" : "B.Cu";
}
type StartPad = Extract<HoverTarget, { kind: "pad" }>;
export function buildDirectRouteOps(
  doc: BoardDocument,
  startPad: StartPad,
  endPoint: Point2D,
  layer: CopperLayer,
  viaPoints: Point2D[],
): BoardOp[] {
  const { netId } = startPad;
  if (!netId) {
    return [];
  }
  const ops: BoardOp[] = [];
  const path = [startPad, ...viaPoints, endPoint].map(({ x, y }) => ({ x, y }));
  for (const [i, end] of path.entries()) {
    const start = path[i - 1];
    if (
      start &&
      !appendLeg(doc, ops, {
        netId,
        start,
        end,
        layer: i % 2 === 1 ? layer : switchLayer(layer),
        via: i < path.length - 1,
      })
    ) {
      return [];
    }
  }
  return ops;
}
interface Leg {
  netId: string;
  start: Point2D;
  end: Point2D;
  layer: CopperLayer;
  via: boolean;
}
function appendLeg(doc: BoardDocument, ops: BoardOp[], leg: Leg) {
  const { start, end, layer, netId } = leg;
  const tracks = walkaroundRoute(doc, { netId, start, end, layer, mode: "45deg" });
  if (!tracks.length && distance(start, end) > 1e-6) {
    return false;
  }
  for (const track of tracks) {
    ops.push({ op: "add-track", track });
  }
  if (leg.via) {
    const via = insertLayerSwitchVia(doc, netId, end, layer, switchLayer(layer));
    ops.push({ op: "add-via", via });
  }
  return true;
}

export type Handle = "move" | "xy" | "x" | "y" | "rotate" | "size";
export interface Manipulator {
  id: string;
  kind: "component" | "hole" | "slot" | "art";
  center: Point2D;
  extent: number;
  zoom: number;
  angle?: number;
  size?: number;
  rim?: Point2D;
}
function slotAxis(slot: BoardSlot) {
  const length = distance(slot.start, slot.end);
  return { x: (slot.end.x - slot.start.x) / length, y: (slot.end.y - slot.start.y) / length };
}
export function offset(p: Point2D, delta: Point2D, scale = 1) {
  return { x: p.x + delta.x * scale, y: p.y + delta.y * scale };
}
function sizable(
  id: string,
  kind: Exclude<Manipulator["kind"], "component">,
  center: Point2D,
  size: number,
  zoom: number,
  direction: Point2D,
): Manipulator {
  const extent = Math.max(size / 2, 26 / zoom);
  return { id, kind, center, size, zoom, extent, rim: offset(center, direction, extent) };
}
const right = { x: 1, y: 0 };
export function manipulator(doc: BoardDocument, id: string, zoom: number): Manipulator | undefined {
  const c = doc.components.find((item) => item.id === id);
  if (c) {
    const box = doc.footprints[c.footprintId]?.courtyard;
    const radius = box ? Math.max(...boxCorners(box).map((p) => Math.hypot(p.x, p.y))) : 0;
    return {
      id,
      zoom,
      kind: "component",
      center: { x: c.x, y: c.y },
      angle: c.rotDeg,
      extent: Math.max(60 / zoom, radius + 14 / zoom),
    };
  }
  return mechanicalHandle(doc, id, zoom);
}
function mechanicalHandle(doc: BoardDocument, id: string, zoom: number) {
  const h = doc.board.mountingHoles.find((item) => item.id === id);
  if (h) {
    return sizable(id, "hole", { x: h.x, y: h.y }, h.drillMm, zoom, right);
  }
  const slot = doc.board.slots.find((item) => item.id === id);
  if (slot) {
    const size = distance(slot.start, slot.end) + slot.widthMm;
    return sizable(id, "slot", midpoint(slot.start, slot.end), size, zoom, slotAxis(slot));
  }
  return artHandle(doc, id, zoom);
}
function artHandle(doc: BoardDocument, id: string, zoom: number): Manipulator | undefined {
  const b = boardIndex(doc).items.find((i) => i.kind === "art" && i.id === id)?.bounds;
  if (!b) {
    return undefined;
  }
  const center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  const diagonal = { x: b.maxX - b.minX, y: b.maxY - b.minY };
  const size = Math.hypot(diagonal.x, diagonal.y);
  return sizable(id, "art", center, size, zoom, { x: diagonal.x / size, y: diagonal.y / size });
}
export function axisSegment(m: Manipulator, axis: Axis) {
  return {
    start: { ...m.center, [axis]: m.center[axis] + m.extent * 0.24 },
    tip: { ...m.center, [axis]: m.center[axis] + m.extent * 0.88 },
  };
}
export function planeBox({ center, extent }: Manipulator) {
  return {
    minX: center.x + extent * 0.22,
    minY: center.y + extent * 0.22,
    maxX: center.x + extent * 0.46,
    maxY: center.y + extent * 0.46,
  };
}
export function hitHandle(m: Manipulator, p: Point2D, t: number): Handle | undefined {
  const d = distance(m.center, p);
  if (d <= Math.max(t * 1.4, 12 / m.zoom)) {
    return "move";
  }
  if (m.kind !== "component") {
    return m.rim && distance(p, m.rim) <= Math.max(t, 9 / m.zoom) ? "size" : undefined;
  }
  return componentHandle(m, p, t, d);
}
function componentHandle(m: Manipulator, p: Point2D, t: number, d: number): Handle | undefined {
  const b = planeBox(m);
  if (p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY) {
    return "xy";
  }
  return radialHandle(m, p, t, d);
}
function radialHandle(m: Manipulator, p: Point2D, t: number, d: number): Handle | undefined {
  for (const axis of ["x", "y"] as const) {
    const { start, tip } = axisSegment(m, axis);
    const other = axis === "x" ? "y" : "x";
    if (
      p[axis] >= start[axis] &&
      p[axis] <= tip[axis] &&
      Math.abs(p[other] - m.center[other]) <=
        Math.max(t, Math.min(10 / m.zoom, (tip[axis] - p[axis]) * 0.6))
    ) {
      return axis;
    }
  }
  return Math.abs(d - m.extent) <= t || onRotationGrip(m, p) ? "rotate" : undefined;
}
function onRotationGrip(m: Manipulator, p: Point2D) {
  const grab = m.extent / Math.SQRT2;
  for (const delta of [grab, -grab]) {
    if (distance(p, offset(m.center, { x: delta, y: delta })) <= 11 / m.zoom) {
      return true;
    }
  }
  return false;
}
function transformDial(g: Extract<ArtGeometry, { kind: "radial-ticks" }>, d: Point2D, k: number) {
  return {
    ...g,
    cx: g.cx * k + d.x,
    cy: g.cy * k + d.y,
    innerRadiusMm: g.innerRadiusMm * k,
    outerRadiusMm: g.outerRadiusMm * k,
    majorLengthMm: g.majorLengthMm * k,
    strokeWidthMm: g.strokeWidthMm * k,
  };
}
function transformArt(g: ArtGeometry, d: Point2D, k = 1): ArtGeometry {
  if (g.kind === "radial-ticks") {
    return transformDial(g, d, k);
  }
  if (g.kind === "polygon") {
    return {
      ...g,
      points: g.points.map((p) => offset(d, p, k)),
      holes: g.holes?.map((r) => r.map((p) => offset(d, p, k))),
    };
  }
  if (g.kind === "polyline") {
    return { ...g, points: g.points.map((p) => offset(d, p, k)), widthMm: g.widthMm * k };
  }
  if (g.kind === "halftone") {
    return {
      ...g,
      ...offset(d, g, k),
      widthMm: g.widthMm * k,
      heightMm: g.heightMm * k,
      dots: g.dots.map((p) => ({ r: p.r * k, ...offset(d, p, k) })),
    };
  }
  if (g.kind === "text") {
    return { ...g, ...offset(d, g, k), fontSizeMm: g.fontSizeMm * k };
  }
  return {
    ...g,
    ...offset(d, g, k),
    lengthMm: g.lengthMm * k,
    tickHeightMm: g.tickHeightMm * k,
    strokeWidthMm: g.strokeWidthMm * k,
  };
}
function replaceSlot(slot: BoardSlot): BoardOp[] {
  return [
    { op: "remove-slot", id: slot.id },
    { op: "add-slot", slot },
  ];
}
export function moveOps(doc: BoardDocument, m: Manipulator, to: Point2D): BoardOp[] {
  const { id, kind, center } = m;
  const patch = { x: to.x, y: to.y };
  if (kind === "component") {
    return [{ op: "update-component", id, patch }];
  }
  if (kind === "hole") {
    return [{ op: "update-mounting-hole", id, patch }];
  }
  const delta = offset(to, center, -1);
  const slot = doc.board.slots.find((s) => s.id === id);
  if (slot) {
    return replaceSlot({ ...slot, start: offset(slot.start, delta), end: offset(slot.end, delta) });
  }
  return moveArt(doc, id, delta);
}
function toLocal(part: ComponentInstance, delta: Point2D): Point2D {
  const { x, y } = rotatePoint(delta, -part.rotDeg);
  return { x: part.side === "bottom" ? -x : x, y };
}
function moveArt(doc: BoardDocument, id: string, delta: Point2D): BoardOp[] {
  const art = doc.art.find((a) => a.id === id);
  if (!art) {
    return [];
  }
  const anchor = doc.components.find((c) => c.id === art.anchorComponentId);
  if (anchor) {
    const anchorOffset = offset(art.anchorOffset ?? { x: 0, y: 0 }, toLocal(anchor, delta));
    return [{ op: "update-art", id, patch: { anchorOffset } }];
  }
  return [{ op: "update-art", id, patch: { geometry: transformArt(art.geometry, delta) } }];
}
export function sizeOps(doc: BoardDocument, m: Manipulator, value: number): BoardOp[] {
  if (m.kind === "art") {
    return scaleArt(doc, m, value);
  }
  if (m.kind === "hole") {
    return value > 0 ? [{ op: "update-mounting-hole", id: m.id, patch: { drillMm: value } }] : [];
  }
  const slot = doc.board.slots.find((s) => s.id === m.id);
  if (!slot || value <= slot.widthMm) {
    return [];
  }
  const end = offset(slot.start, slotAxis(slot), value - slot.widthMm);
  return replaceSlot({ ...slot, end });
}
export function rotationOps(id: string, rotDeg: number): BoardOp[] {
  return [{ op: "update-component", id, patch: { rotDeg } }];
}

function scaleArt(doc: BoardDocument, m: Manipulator, value: number): BoardOp[] {
  const art = doc.art.find((a) => a.id === m.id);
  if (!art || !m.size || value <= 0) {
    return [];
  }
  const k = value / m.size;
  const anchor = doc.components.find((c) => c.id === art.anchorComponentId);
  const delta = offset(m.center, m.center, -k);
  const patch = anchor
    ? scaleAnchored(art, anchor, m.center, k)
    : { geometry: transformArt(art.geometry, delta, k) };
  return [{ op: "update-art", id: m.id, patch }];
}
function scaleAnchored(art: ArtItem, anchor: ComponentInstance, center: Point2D, k: number) {
  const g = art.geometry;
  const local = toLocal(anchor, offset(center, anchor, -1));
  const anchorOffset = offset(offset(local, local, -k), art.anchorOffset ?? { x: 0, y: 0 }, k);
  const origin = motifOrigin(g);
  return { anchorOffset, geometry: transformArt(g, offset(origin, origin, -k), k) };
}
function motifOrigin(g: ArtGeometry) {
  if (g.kind === "radial-ticks") {
    return { x: g.cx, y: g.cy };
  }
  return g.kind === "linear-ruler" ? g : { x: 0, y: 0 };
}

export function rotationSweep(
  initial: number,
  start: number,
  end: number,
  snap: boolean,
  previous = 0,
) {
  const raw = previous + normalizeDeg(end - start - previous + 180) - 180;
  const delta = snap ? Math.round(raw / 15) * 15 : raw;
  return { start, delta, angle: normalizeDeg(initial + delta) };
}

export function clusterViolations(violations: DrcViolation[]) {
  const clusters: DrcViolation[][] = [];
  for (const issue of violations) {
    const cluster = clusters.find(([first]) => first && distance(first, issue) < 2);
    if (cluster) {
      cluster.push(issue);
    } else {
      clusters.push([issue]);
    }
  }
  return clusters;
}
