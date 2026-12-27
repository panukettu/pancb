import { difference, type Paths64 } from "clipper2-ts";

import type {
  ArtItem,
  BoardDocument,
  BoardLayer,
  BoardRoutes,
  CopperLayer,
  Point2D,
  TrackSegment,
  Via,
} from "../../types.ts";
import { resolveAnchoredArt } from "../art/motifs.ts";
import { artShapePaths, compileAllArt, type CompiledArtLayer } from "../art/recipes.ts";
import { mechanicalRules } from "../drc/profiles.ts";
import { boardAreaIndex, isInsideBoardArea, type BoardAreaIndex } from "./board-area.ts";
import {
  OFFSET_MARGIN_MM,
  SpatialIndex,
  circle,
  clearance,
  distance,
  drillPaths,
  getBoardCopper,
  keepoutCopper,
  netClearanceMap,
  offset,
  overlaps,
  pathsBounds,
  pointsMm,
  rule,
  toMm,
  toNm,
  trackNearDrill,
  trackShape,
  type Drill,
} from "./connectivity.ts";
import { invalidateZonesForBounds } from "./pours.ts";

export interface RouteRequest {
  netId: string;
  start: Point2D;
  end: Point2D;
  layer: CopperLayer;
  mode: "45deg" | "90deg" | "any" | "arc" | "bezier";
  widthMm?: number;
  clearanceMm?: number;
  mid?: Point2D;
  cp1?: Point2D;
  cp2?: Point2D;
}

function bend({ start, end, mode }: RouteRequest) {
  if (mode === "90deg") {
    return { x: end.x, y: start.y };
  }
  const x = end.x - start.x;
  const y = end.y - start.y;
  const d = Math.min(Math.abs(x), Math.abs(y));
  return { x: start.x + Math.sign(x) * d, y: start.y + Math.sign(y) * d };
}

function segment(doc: BoardDocument, req: RouteRequest): TrackSegment {
  const { netId, start, end, layer } = req;
  const net = doc.nets.find((n) => n.id === netId);
  const widthMm = req.widthMm ?? Math.max(net?.minWidthMm ?? 0, doc.rules.minTrackWidthMm);
  return { id: crypto.randomUUID(), netId, layer, start, end, widthMm, kind: "line" };
}

function curve(t: TrackSegment, req: RouteRequest): TrackSegment {
  const { start, end } = t;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const mid = req.mid ?? { x: start.x + dx / 2 - dy / 4, y: start.y + dy / 2 + dx / 4 };
  if (req.mode === "arc") {
    return { ...t, kind: "arc", mid };
  }
  const cp1 = req.cp1 ?? { x: start.x + dx / 3 - dy / 4, y: start.y + dy / 3 + dx / 4 };
  const cp2 = req.cp2 ?? { x: end.x - dx / 3 + dy / 4, y: end.y - dy / 3 - dx / 4 };
  return { ...t, kind: "bezier", cp1, cp2 };
}

export function buildRouteSegments(doc: BoardDocument, req: RouteRequest): TrackSegment[] {
  const { start, end, mode } = req;
  if (!distance(start, end)) {
    return [];
  }
  const t = segment(doc, req);
  if (mode === "arc" || mode === "bezier") {
    return [curve(t, req)];
  }
  if (mode === "any") {
    return [t];
  }
  const point = bend(req);
  if (Math.min(distance(start, point), distance(point, end)) < 1e-6) {
    return [t];
  }
  return [
    { ...t, end: point },
    { ...t, id: crypto.randomUUID(), start: point },
  ];
}

export function clearanceHalo(doc: BoardDocument, track: TrackSegment) {
  return pointsMm(offset(trackShape(track), clearance(doc, track.netId)));
}

interface Passage {
  doc: BoardDocument;
  req: RouteRequest;
  areaIndex: BoardAreaIndex;
  obstacles: SpatialIndex<Block>;
}
export interface Block {
  id: string;
  paths: Paths64;
  npth?: { drill: Drill; gapMm: number; viaPaths: Paths64 };
}
function artPaths(doc: BoardDocument, entry: CompiledArtLayer, source?: ArtItem): Paths64 {
  if (entry.polarity === "dark" && source) {
    return artShapePaths(resolveAnchoredArt(doc, source));
  }
  return entry.polygons.map((path) => path.map(toNm));
}

function sameNetDarkArt(entry: CompiledArtLayer, source: ArtItem | undefined, netId: string) {
  return (
    entry.polarity === "dark" && Boolean(netId) && source?.netId === netId && !source.isolatedCopper
  );
}

function artBlock(
  doc: BoardDocument,
  entry: CompiledArtLayer,
  source: ArtItem | undefined,
  netId: string,
  reqGap: number,
  netMap: Map<string, number>,
): Block | undefined {
  if (sameNetDarkArt(entry, source, netId)) {
    return undefined;
  }
  const artGap = entry.polarity === "dark" ? (netMap.get(source?.netId ?? "") ?? 0) : 0;
  return {
    id: entry.sourceArtId,
    paths: offset(artPaths(doc, entry, source), Math.max(reqGap, artGap)),
  };
}

export function artObstacles(
  doc: BoardDocument,
  includesLayer: (layer: BoardLayer) => boolean,
  reqGap: number,
  netMap: Map<string, number>,
  netId = "",
): Block[] {
  const artById = new Map(doc.art.map((item) => [item.id, item]));
  return compileAllArt(doc)
    .layers.filter((a) => includesLayer(a.layer))
    .flatMap((a) => {
      const block = artBlock(doc, a, artById.get(a.sourceArtId), netId, reqGap, netMap);
      return block ? [block] : [];
    });
}

export function routingObstacles(
  doc: BoardDocument,
  netId: string,
  layer: CopperLayer,
  gapMm = 0,
): Block[] {
  const board = getBoardCopper(doc);
  const netMap = netClearanceMap(doc);
  const reqGap = Math.max(doc.rules.minClearanceMm, netMap.get(netId) ?? 0, gapMm);
  const { npthTrackGap } = mechanicalRules(doc);
  const items = [...board.route, ...board.zone, ...keepoutCopper(doc)];
  const blocks = items.filter(
    (i) => i.layers.includes(layer) && (i.netId !== netId || i.drill?.kind === "npth"),
  );
  return [
    ...blocks.map((i) => {
      const gap = Math.max(reqGap, netMap.get(i.netId) ?? 0);
      const paths = offset(i.paths, gap);
      if (i.drill?.kind === "npth") {
        const trackGap = Math.max(gap, npthTrackGap);
        return {
          id: i.id,
          paths: drillPaths(i.drill, trackGap),
          npth: { drill: i.drill, gapMm: trackGap, viaPaths: paths },
        };
      }
      return { id: i.id, paths };
    }),
    ...artObstacles(doc, (l) => l === layer, reqGap, netMap, netId),
  ];
}

function passage(doc: BoardDocument, req: RouteRequest): Passage {
  const obstacles = new SpatialIndex(routingObstacles(doc, req.netId, req.layer, req.clearanceMm));
  return { doc, req, obstacles, areaIndex: boardAreaIndex(doc, doc.rules.minCopperToEdgeMm) };
}

function collisions(space: Passage, segments: TrackSegment[]) {
  const hits = new Set<Block>();
  for (const t of segments) {
    const path = trackShape(t);
    const box = pathsBounds(path);
    if (
      !isInsideBoardArea(space.areaIndex, box) &&
      difference(path, space.areaIndex.area, rule).length
    ) {
      return null;
    }
    const hitsTrack = space.obstacles
      .nearBox(box, 2 * OFFSET_MARGIN_MM)
      .filter(({ npth, paths }) =>
        npth ? trackNearDrill(t, npth.drill, npth.gapMm) : overlaps(path, paths),
      );
    for (const block of hitsTrack) {
      hits.add(block);
    }
  }
  return [...hits];
}

function approaches(req: RouteRequest, y: number, vertical: boolean) {
  const { start, end } = req;
  const a = vertical ? start.y : start.x;
  const b = vertical ? end.y : end.x;
  const direction = Math.sign(b - a);
  const from = a + direction * Math.abs(y - (vertical ? start.x : start.y));
  const to = b - direction * Math.abs(y - (vertical ? end.x : end.y));
  if ((to - from) * direction <= 0) {
    return [];
  }
  return vertical
    ? [
        [
          { x: y, y: from },
          { x: y, y: to },
        ],
      ]
    : [
        [
          { x: from, y },
          { x: to, y },
        ],
      ];
}
function bypasses(space: Passage, blocks: Block[], width: number) {
  const { start, end } = space.req;
  const box = pathsBounds(blocks.flatMap((b) => b.paths));
  const lo = toMm({ x: box.left, y: box.top });
  const hi = toMm({ x: box.right, y: box.bottom });
  const gap = width / 2 + 0.01;
  const rows = [lo.y - gap, hi.y + gap].map((y) => [
    { x: start.x, y },
    { x: end.x, y },
  ]);
  const cols = [lo.x - gap, hi.x + gap].map((x) => [
    { x, y: start.y },
    { x, y: end.y },
  ]);
  if (space.req.mode !== "45deg") {
    return [...rows, ...cols];
  }
  const horizontal = [lo.y - gap, hi.y + gap].flatMap((y) => approaches(space.req, y, false));
  const vertical = [lo.x - gap, hi.x + gap].flatMap((x) => approaches(space.req, x, true));
  return [...horizontal, ...vertical, ...rows, ...cols];
}
function leg(space: Passage, start: Point2D, end: Point2D) {
  const { mid: _, cp1: _a, cp2: _b, ...req } = space.req;
  return buildRouteSegments(space.doc, { ...req, start, end });
}
function detour(space: Passage, points: Point2D[]) {
  const { start, end } = space.req;
  const path = [...points, end];
  return path.flatMap((p, i) => leg(space, path[i - 1] ?? start, p));
}
function length(tracks: TrackSegment[]) {
  let total = 0;
  for (const t of tracks) {
    total += distance(t.start, t.end);
  }
  return total;
}
export function walkaroundRoute(doc: BoardDocument, req: RouteRequest): TrackSegment[] {
  const space = passage(doc, req);
  const direct = buildRouteSegments(doc, req);
  const blocks = collisions(space, direct);
  if (!blocks) {
    return [];
  }
  if (!blocks.length) {
    return direct;
  }
  const candidates = bypasses(space, blocks, direct[0]?.widthMm ?? doc.rules.minTrackWidthMm);
  return (
    candidates
      .map((p) => detour(space, p))
      .toSorted((a, b) => length(a) - length(b))
      .find((path) => collisions(space, path)?.length === 0) ?? []
  );
}

export function viaSize(doc: BoardDocument, netId: string, requestedDrill?: number) {
  const net = doc.nets.find((n) => n.id === netId);
  const drillMm = requestedDrill ?? Math.max(doc.rules.minViaDrillMm, net?.viaDrillMm ?? 0);
  const diameterMm = Math.max(
    doc.rules.minViaDiameterMm,
    net?.viaDiameterMm ?? 0,
    drillMm + 2 * mechanicalRules(doc).viaRing,
  );
  return { drillMm, diameterMm };
}

export function insertLayerSwitchVia(
  doc: BoardDocument,
  netId: string,
  pos: Point2D,
  fromLayer: CopperLayer,
  toLayer: CopperLayer,
): Via {
  if (fromLayer === toLayer) {
    throw new RangeError("Layer switch requires two distinct layers");
  }
  const { diameterMm, drillMm } = viaSize(doc, netId);
  return {
    id: crypto.randomUUID(),
    netId,
    x: pos.x,
    y: pos.y,
    diameterMm,
    drillMm,
    layers: [fromLayer, toLayer],
  };
}

function edited(doc: BoardDocument, routes: BoardRoutes) {
  const before = new Set([...doc.routes.tracks, ...doc.routes.vias]);
  const after = new Set([...routes.tracks, ...routes.vias]);
  const changed = before.symmetricDifference(after);
  const paths = [...changed].flatMap((item) =>
    "diameterMm" in item ? circle(item, item.diameterMm / 2) : trackShape(item),
  );
  if (!paths.length) {
    return doc;
  }
  const box = pathsBounds(paths);
  const min = toMm({ x: box.left, y: box.top });
  const max = toMm({ x: box.right, y: box.bottom });
  return invalidateZonesForBounds(
    { ...doc, routes },
    { minX: min.x, minY: min.y, maxX: max.x, maxY: max.y },
  );
}
export function ripUpNet(doc: BoardDocument, netId: string) {
  return edited(doc, {
    ...doc.routes,
    tracks: doc.routes.tracks.filter((t) => t.netId !== netId),
    vias: doc.routes.vias.filter((v) => v.netId !== netId),
  });
}
export function ripUpTrack(doc: BoardDocument, trackId: string) {
  return edited(doc, { ...doc.routes, tracks: doc.routes.tracks.filter((t) => t.id !== trackId) });
}
function shift(p: Point2D, delta: Point2D) {
  return { x: p.x + delta.x, y: p.y + delta.y };
}
function shifted(t: TrackSegment, delta: Point2D): TrackSegment {
  return {
    ...t,
    start: shift(t.start, delta),
    end: shift(t.end, delta),
    mid: t.mid && shift(t.mid, delta),
    cp1: t.cp1 && shift(t.cp1, delta),
    cp2: t.cp2 && shift(t.cp2, delta),
  };
}
function attached(p: Point2D, t: TrackSegment) {
  return distance(p, t.start) === 0 || distance(p, t.end) === 0;
}
function stretch(t: TrackSegment, moved: TrackSegment, delta: Point2D) {
  if (t === moved) {
    return shifted(t, delta);
  }
  if (t.netId !== moved.netId || t.layer !== moved.layer) {
    return t;
  }
  const start = attached(t.start, moved);
  const end = attached(t.end, moved);
  if (!start && !end) {
    return t;
  }
  return {
    ...t,
    start: start ? shift(t.start, delta) : t.start,
    end: end ? shift(t.end, delta) : t.end,
  };
}
export function dragTrack(doc: BoardDocument, trackId: string, delta: Point2D) {
  const moved = doc.routes.tracks.find((t) => t.id === trackId);
  if (!moved) {
    return doc;
  }
  return edited(doc, {
    ...doc.routes,
    tracks: doc.routes.tracks.map((t) => stretch(t, moved, delta)),
  });
}
