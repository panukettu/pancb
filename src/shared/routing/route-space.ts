import { pointInPolygon, PointInPolygonResult, type Paths64, type Path64 } from "clipper2-ts";

import type { BoardDocument, CopperLayer, Point2D } from "../../types.ts";
import { mechanicalRules } from "../drc/profiles.ts";
import { boardAreaIndex, isInsideBoardArea, type BoardAreaIndex } from "./board-area.ts";
import {
  OFFSET_MARGIN_MM,
  drillPaths,
  getBoardCopper,
  nm,
  offset,
  segmentToSegmentDist,
  SpatialIndex,
  toNm,
  trackNearDrill,
  type Box64,
  type TrackPath,
} from "./connectivity.ts";
import { routingObstacles, type Block } from "./router.ts";

interface Capsule {
  start: Point2D;
  end: Point2D;
  radius: number;
  box: Box64;
}

export interface Collision {
  layer: CopperLayer;
  code: string;
  itemIds: string[];
}

function capsule(a: Point2D, b: Point2D, size: number): Capsule {
  const start = toNm(a);
  const end = toNm(b);
  const radius = nm(size / 2);
  const box = {
    left: Math.min(start.x, end.x) - radius,
    right: Math.max(start.x, end.x) + radius,
    top: Math.min(start.y, end.y) - radius,
    bottom: Math.max(start.y, end.y) + radius,
  };
  return { start, end, radius, box };
}

function crosses({ start, end, radius }: Capsule, path: Path64) {
  let prev = path.at(-1);
  for (const pt of path) {
    if (prev && segmentToSegmentDist(start, end, prev, pt) < radius) {
      return true;
    }
    prev = pt;
  }
  return false;
}

function collision(shape: Capsule, paths: Paths64, inside = false) {
  let filled = false;
  for (const path of paths) {
    if (crosses(shape, path)) {
      return true;
    }
    if (pointInPolygon(shape.start, path) === PointInPolygonResult.IsInside) {
      filled = !filled;
    }
  }
  return filled !== inside;
}

function viaObstacles(doc: BoardDocument, netId: string, layer: CopperLayer) {
  const items = getBoardCopper(doc).route.filter((i) => i.layers.includes(layer));
  const { viaGap, holeGap } = mechanicalRules(doc);
  const holes = items.flatMap(({ id, drill }) => {
    if (!drill) {
      return [];
    }
    const margin = drill.kind === "via" ? viaGap : holeGap;
    return [{ id, paths: offset(drillPaths(drill), margin) }];
  });
  const lands = items.filter((i) => i.netId === netId && i.kind === "pad");
  return { holes: new SpatialIndex(holes), lands: new SpatialIndex(lands) };
}

export interface Dimensions {
  widthMm: number;
  clearanceMm: number;
  diameterMm: number;
  drillMm: number;
}

export class RouteSpace {
  private readonly obstacles: SpatialIndex<Block>;
  private readonly area: BoardAreaIndex;
  private readonly vias: ReturnType<typeof viaObstacles>;
  private readonly hits = new Map<string, Set<string>>();
  private readonly sizes: Dimensions;
  readonly layer: CopperLayer;

  constructor(doc: BoardDocument, netId: string, layer: CopperLayer, sizes: Dimensions) {
    this.area = boardAreaIndex(doc, doc.rules.minCopperToEdgeMm);
    this.obstacles = new SpatialIndex(routingObstacles(doc, netId, layer, sizes.clearanceMm));
    this.vias = viaObstacles(doc, netId, layer);
    this.layer = layer;
    this.sizes = sizes;
  }

  blockers(): Collision[] {
    return [...this.hits].map(([code, ids]) => ({ code, layer: this.layer, itemIds: [...ids] }));
  }

  private blocked(code: string, id: string) {
    const ids = this.hits.get(code) ?? new Set<string>();
    ids.add(id);
    this.hits.set(code, ids);
    return false;
  }

  private clear(shape: Capsule, index: SpatialIndex<Block>, code: string, track?: TrackPath) {
    const hit = index.nearBox(shape.box, track ? OFFSET_MARGIN_MM : 0).find(({ paths, npth }) => {
      if (npth && track) {
        return trackNearDrill(track, npth.drill, npth.gapMm);
      }
      return collision(shape, npth?.viaPaths ?? paths);
    });
    return hit ? this.blocked(code, hit.id) : true;
  }

  private fits(shape: Capsule, track?: TrackPath) {
    if (!isInsideBoardArea(this.area, shape.box) && collision(shape, this.area.area, true)) {
      return this.blocked("copper-to-edge", "Edge.Cuts");
    }
    return this.clear(shape, this.obstacles, "clearance", track);
  }

  track(start: Point2D, end: Point2D) {
    const { widthMm } = this.sizes;
    return this.fits(capsule(start, end, widthMm), { start, end, widthMm, kind: "line" });
  }

  via(at: Point2D) {
    const land = capsule(at, at, this.sizes.diameterMm);
    return (
      this.fits(land) &&
      this.clear(land, this.vias.lands, "via-in-pad") &&
      this.clear(capsule(at, at, this.sizes.drillMm), this.vias.holes, "hole-to-hole")
    );
  }
}
