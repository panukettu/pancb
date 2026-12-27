import Flatbush from "flatbush";

import { polygonBounds } from "../../shared/art/geometry.ts";
import { compileAllArt } from "../../shared/art/recipes.ts";
import { padPinNumbers, resolvePadNetId } from "../../shared/footprints/index.ts";
import {
  contourBBox,
  pointInPolygon,
  pointsBBox,
  sampleContour,
  segmentDistanceMm,
} from "../../shared/model/geometry.ts";
import { localToBoard, milToNm, mmToNm, nmToMm } from "../../shared/model/units.ts";
import {
  padLayers,
  padShape,
  pointsMm,
  rectangle,
  trackPoints,
  transform,
} from "../../shared/routing/connectivity.ts";
import type {
  AppSettings,
  BBox2D,
  BoardDocument,
  ComponentInstance,
  CopperLayer,
  EmbeddedFootprint,
  Pad,
  Point2D,
} from "../../types.ts";

export interface Camera2D {
  centerX: number;
  centerY: number;
  zoomPxPerMm: number;
  widthPx: number;
  heightPx: number;
}
export function uiFont(spec: string) {
  return `${spec} ${getComputedStyle(document.documentElement).getPropertyValue("--font")}`;
}
export function boardToScreen(c: Camera2D, p: Point2D) {
  return {
    x: c.widthPx / 2 + (p.x - c.centerX) * c.zoomPxPerMm,
    y: c.heightPx / 2 - (p.y - c.centerY) * c.zoomPxPerMm,
  };
}
export function screenToBoard(c: Camera2D, p: Point2D) {
  return {
    x: c.centerX + (p.x - c.widthPx / 2) / c.zoomPxPerMm,
    y: c.centerY - (p.y - c.heightPx / 2) / c.zoomPxPerMm,
  };
}
export function zoomAroundPointer(c: Camera2D, p: Point2D, factor: number): Camera2D {
  const before = screenToBoard(c, p);
  const zoomPxPerMm = Math.min(10_000, Math.max(0.01, c.zoomPxPerMm * factor));
  const after = screenToBoard({ ...c, zoomPxPerMm }, p);
  return {
    ...c,
    zoomPxPerMm,
    centerX: c.centerX + before.x - after.x,
    centerY: c.centerY + before.y - after.y,
  };
}
export function fitBoardCamera(doc: BoardDocument, widthPx: number, heightPx: number): Camera2D {
  const { minX, maxX, minY, maxY } = contourBBox(doc.board.outline);
  const scale = Math.min(widthPx / (maxX - minX), heightPx / (maxY - minY));
  return {
    widthPx,
    heightPx,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    zoomPxPerMm: Math.max(0.01, scale * 0.82),
  };
}
const origin = { x: 0, y: 0 };
function snapped(value: number, base: number, step: number) {
  return nmToMm(mmToNm(base) + Math.round(mmToNm(value - base) / step) * step);
}
export function snapPointToGrid(
  p: Point2D,
  pitch: number,
  units: AppSettings["units"] = "mm",
  datum = origin,
) {
  const step = units === "mil" ? milToNm(pitch) : mmToNm(pitch);
  return step > 0 ? { x: snapped(p.x, datum.x, step), y: snapped(p.y, datum.y, step) } : p;
}
export interface AlignmentGuide {
  axis: "x" | "y";
  from: Point2D;
  to: Point2D;
  distanceMm: number;
}
function nearestGuide(point: Point2D, targets: Point2D[], axis: "x" | "y", limit: number) {
  const other = axis === "x" ? "y" : "x";
  let nearest: AlignmentGuide | undefined;
  let gap = limit;
  for (const target of targets) {
    const delta = Math.abs(target[axis] - point[axis]);
    const distanceMm = Math.abs(target[other] - point[other]);
    if (delta < gap || (delta === gap && distanceMm < (nearest?.distanceMm ?? Infinity))) {
      nearest = { axis, from: target, to: { ...point, [axis]: target[axis] }, distanceMm };
      gap = delta;
    }
  }
  return nearest;
}
export function findAlignmentGuides(point: Point2D, targets: Point2D[], toleranceMm: number) {
  return [
    nearestGuide(point, targets, "x", toleranceMm),
    nearestGuide(point, targets, "y", toleranceMm),
  ].filter((g) => g !== undefined);
}

export function boxCorners({ minX, minY, maxX, maxY }: BBox2D) {
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}
export function padPolygon(pad: Pad) {
  const { widthMm: w, heightMm: h } = pad;
  const [outline = []] =
    pad.shape === "rect" ? [rectangle(-w / 2, -h / 2, w, h)] : pointsMm(padShape(pad));
  return outline.map((p) => transform(pad, p, pad.rotDeg));
}
export function canvasArt(doc: BoardDocument) {
  return compileAllArt(doc).layers;
}
export type CanvasArt = ReturnType<typeof canvasArt>;
type ItemKind = "component" | "pad" | "track" | "via" | "hole" | "slot" | "art" | "cutout" | "zone";
export interface PickItem {
  id: string;
  kind: ItemKind;
  bounds: BBox2D;
  paths: Point2D[][];
  radius?: number;
  componentId?: string;
  number?: string;
  pinNumbers?: string[];
  layers?: CopperLayer[];
  netId?: string;
  center?: Point2D;
}
export interface BoardIndex {
  items: PickItem[];
  tree?: Flatbush;
}

function polygonItem(kind: ItemKind, id: string, paths: Point2D[][]): PickItem {
  const [first] = paths;
  const bounds = first && paths.length === 1 ? pointsBBox(first) : polygonBounds(paths);
  return { kind, id, paths, bounds };
}
export function expanded(bounds: BBox2D, r: number) {
  return {
    minX: bounds.minX - r,
    minY: bounds.minY - r,
    maxX: bounds.maxX + r,
    maxY: bounds.maxY + r,
  };
}
function strokeItem(kind: ItemKind, id: string, points: Point2D[], diameter: number): PickItem {
  const radius = diameter / 2;
  return { kind, id, radius, paths: [points], bounds: expanded(pointsBBox(points), radius) };
}
function padItem(
  doc: BoardDocument,
  c: ComponentInstance,
  p: Pad,
  outlines: Map<Pad, Point2D[]>,
): PickItem {
  const bottom = c.side === "bottom";
  const center = transform(c, p, c.rotDeg, bottom);
  const id = `${c.id}.${p.number}`;
  const shared = {
    componentId: c.id,
    number: p.number,
    pinNumbers: padPinNumbers(p),
    layers: p.mount === "npth" ? [] : padLayers(doc, p, bottom),
    netId: resolvePadNetId(p, c.pinNets) || undefined,
    center,
  };
  if (p.shape === "circle") {
    const radius = Math.min(p.widthMm, p.heightMm) / 2;
    const bounds = {
      minX: center.x - radius,
      minY: center.y - radius,
      maxX: center.x + radius,
      maxY: center.y + radius,
    };
    return { kind: "pad", id, radius, bounds, paths: [[center]], ...shared };
  }
  const local = outlines.get(p) ?? padPolygon(p);
  outlines.set(p, local);
  const path = local.map((pt) => transform(c, pt, c.rotDeg, bottom));
  return { kind: "pad", id, paths: [path], bounds: pointsBBox(path), ...shared };
}
function partItems(doc: BoardDocument) {
  const items: PickItem[] = [];
  const outlines = new Map<Pad, Point2D[]>();
  for (const c of doc.components) {
    const fp = doc.footprints[c.footprintId];
    if (fp) {
      addFootprint(doc, items, c, fp, outlines);
    }
  }
  return items;
}
function addFootprint(
  doc: BoardDocument,
  items: PickItem[],
  c: ComponentInstance,
  fp: EmbeddedFootprint,
  outlines: Map<Pad, Point2D[]>,
) {
  const outline = boxCorners(fp.courtyard).map((p) => localToBoard(p, c));
  items.push(polygonItem("component", c.id, [outline]));
  for (const p of fp.pads) {
    items.push(padItem(doc, c, p, outlines));
  }
}
function artItems(layers: CanvasArt) {
  const paths = new Map(layers.map((l) => [l.sourceArtId, l.polygons]));
  return [...paths]
    .filter(([, rings]) => rings.length)
    .map(([id, rings]) => polygonItem("art", id, rings));
}
function itemsOf(doc: BoardDocument, art: CanvasArt): PickItem[] {
  const { routes, board } = doc;
  return [
    ...partItems(doc),
    ...routes.tracks.map((t) => ({
      ...strokeItem("track", t.id, trackPoints(t), t.widthMm),
      netId: t.netId,
    })),
    ...routes.vias.map((v) => ({
      ...strokeItem("via", v.id, [v], v.diameterMm),
      netId: v.netId,
      center: { x: v.x, y: v.y },
    })),
    ...board.mountingHoles.map((h) => strokeItem("hole", h.id, [h], h.padMm ?? h.drillMm)),
    ...board.slots.map((s) => strokeItem("slot", s.id, [s.start, s.end], s.widthMm)),
    ...board.cutouts.map((c, i) => polygonItem("cutout", String(i), [sampleContour(c)])),
    ...routes.zones.map((z) => ({ ...polygonItem("zone", z.id, [z.outline]), netId: z.netId })),
    ...artItems(art),
  ];
}
export function buildSpatialIndex(doc: BoardDocument, art = canvasArt(doc)): BoardIndex {
  const items = itemsOf(doc, art);
  if (!items.length) {
    return { items };
  }
  const tree = new Flatbush(items.length);
  for (const { bounds: b } of items) {
    tree.add(b.minX, b.minY, b.maxX, b.maxY);
  }
  tree.finish();
  return { items, tree };
}
const priority: Record<ItemKind, number> = {
  pad: 0,
  via: 1,
  hole: 2,
  slot: 2,
  track: 3,
  art: 4,
  component: 5,
  cutout: 6,
  zone: 7,
};
function candidates({ items, tree }: BoardIndex, b: BBox2D) {
  const hits = tree?.search(b.minX, b.minY, b.maxX, b.maxY) ?? [];
  return hits.map((i) => items[i]).filter((item) => item !== undefined);
}
function nearPath(path: Point2D[], point: Point2D, r: number, closed: boolean) {
  let start = closed ? path.at(-1) : path[0];
  for (const end of path) {
    if (start && segmentDistanceMm(point, start, end) <= r) {
      return true;
    }
    start = end;
  }
  return false;
}
function hitsPoint(item: PickItem, p: Point2D, tolerance: number) {
  const { radius, paths } = item;
  if (radius !== undefined) {
    return nearPath(paths[0] ?? [], p, radius + tolerance, false);
  }
  let inside = false;
  for (const path of paths) {
    if (tolerance && nearPath(path, p, tolerance, true)) {
      return true;
    }
    if (pointInPolygon(p, path)) {
      inside = !inside;
    }
  }
  return inside;
}
export function pickAtPoint(index: BoardIndex, p: Point2D, toleranceMm = 0) {
  return candidates(index, expanded(pointsBBox([p]), toleranceMm))
    .filter((i) => hitsPoint(i, p, toleranceMm))
    .toSorted((a, b) => priority[a.kind] - priority[b.kind]);
}
function interval(a: number, b: number, min: number, max: number) {
  if (a === b) {
    return a >= min && a <= max ? ([0, 1] as const) : ([1, 0] as const);
  }
  const t1 = (min - a) / (b - a);
  const t2 = (max - a) / (b - a);
  return [Math.min(t1, t2), Math.max(t1, t2)] as const;
}
function crossesBox(a: Point2D, b: Point2D, box: BBox2D) {
  const [x0, x1] = interval(a.x, b.x, box.minX, box.maxX);
  const [y0, y1] = interval(a.y, b.y, box.minY, box.maxY);
  return Math.max(0, x0, y0) <= Math.min(1, x1, y1);
}
export function touchesBox(path: Point2D[], box: BBox2D, r?: number) {
  let prev = r === undefined ? path.at(-1) : path[0];
  for (const p of path) {
    const dx = Math.max(0, box.minX - p.x, p.x - box.maxX);
    const dy = Math.max(0, box.minY - p.y, p.y - box.maxY);
    if (Math.hypot(dx, dy) <= (r ?? 0) || (prev && crossesBox(prev, p, box))) {
      return true;
    }
    prev = p;
  }
  return false;
}
export function pickInBox(index: BoardIndex, box: BBox2D) {
  const corners = boxCorners(box);
  return candidates(index, box).filter(
    (i) =>
      i.paths.some((path) => touchesBox(path, box, i.radius)) ||
      corners.some((p) => hitsPoint(i, p, 0)),
  );
}
