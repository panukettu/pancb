import type { BoardDocument, CopperLayer, Point2D, TrackSegment, Via } from "../../types.ts";
import { mechanicalRules } from "../drc/profiles.ts";
import type { RouteOptions } from "./autoroute.ts";
import { copperLayers, distance, nm, toMm, toNm, type Copper } from "./connectivity.ts";
import { RouteSpace, type Collision, type Dimensions } from "./route-space.ts";
import { buildRouteSegments, viaSize } from "./router.ts";

export interface Pair {
  from: Copper;
  to: Copper;
}

export interface Path {
  tracks: TrackSegment[];
  vias: Via[];
}

interface Step {
  point: Point2D;
  space: RouteSpace;
  direction: number;
  cost: number;
  score: number;
  prev?: Step;
  lastVia?: Step;
}

const moves = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;
const bendCost = 0.25;
export const defaultViaCost = 4;
export const defaultPitch = 0.25;

export function pathCost(path: Path, options: RouteOptions) {
  let total = path.vias.length * (options.viaCost ?? defaultViaCost);
  for (const [i, t] of path.tracks.entries()) {
    total += distance(t.start, t.end);
    if (path.tracks[i - 1]?.layer === t.layer) {
      total += bendCost;
    }
  }
  return total;
}

class Frontier {
  private readonly heap: Step[] = [];

  push(step: Step) {
    let i = this.heap.length;
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      const above = this.heap[parent];
      if (!above || above.score <= step.score) {
        break;
      }
      this.heap[i] = above;
      i = parent;
    }
    this.heap[i] = step;
  }

  private lower(i: number) {
    const left = 2 * i + 1;
    return (this.heap[left]?.score ?? Infinity) <= (this.heap[left + 1]?.score ?? Infinity)
      ? left
      : left + 1;
  }

  pop() {
    const [first] = this.heap;
    const last = this.heap.pop();
    if (last && this.heap.length) {
      this.sink(last);
    }
    return first;
  }

  private sink(step: Step) {
    let i = 0;
    for (let child = this.lower(i); this.heap[child]; child = this.lower(i)) {
      const below = this.heap[child];
      if (!below || below.score >= step.score) {
        break;
      }
      this.heap[i] = below;
      i = child;
    }
    this.heap[i] = step;
  }
}

function key(space: RouteSpace, point: Point2D) {
  return [space.layer, nm(point.x), nm(point.y)].join("/");
}

function turn(prev: Step, direction: number) {
  return prev.direction < 0 || direction === prev.direction ? 0 : bendCost;
}

function separated(step: Step, minimum: number) {
  for (let via = step.lastVia; via; via = via.lastVia) {
    if (distance(step.point, via.point) < minimum) {
      return false;
    }
  }
  return true;
}

function dimensions(doc: BoardDocument, netId: string, options: RouteOptions): Dimensions {
  const net = doc.nets.find((n) => n.id === netId);
  const { rules } = doc;
  const via = viaSize(doc, netId, options.viaDrillMm);
  const diameterMm = options.viaDiameterMm ?? via.diameterMm;
  const widthMm = options.widthMm ?? Math.max(rules.minTrackWidthMm, net?.minWidthMm ?? 0);
  return { drillMm: via.drillMm, diameterMm, widthMm, clearanceMm: options.clearanceMm ?? 0 };
}

export interface Budget {
  remaining: number;
}

export class GridSearch {
  private readonly frontier = new Frontier();
  private readonly best = new Map<string, number>();
  private readonly spaces: RouteSpace[];
  private readonly doc: BoardDocument;
  private readonly pair: Pair;
  private readonly sizes: Dimensions;
  private readonly viaCost: number;
  private readonly viaPitch: number;
  private readonly pitch: number;
  private readonly layers: [CopperLayer, CopperLayer];

  constructor(doc: BoardDocument, pair: Pair, options: RouteOptions) {
    this.doc = doc;
    this.pair = pair;
    this.sizes = dimensions(doc, pair.from.netId, options);
    this.viaCost = options.viaCost ?? defaultViaCost;
    this.viaPitch = this.sizes.drillMm + mechanicalRules(doc).viaGap;
    this.pitch = options.gridMm ?? defaultPitch;
    const [front, back] = copperLayers(doc);
    if (!front || !back) {
      throw new RangeError("Missing copper layers");
    }
    this.layers = [front, back];
    this.spaces = this.layers.map((l) => new RouteSpace(doc, pair.from.netId, l, this.sizes));
  }

  blockers(): Collision[] {
    return this.spaces.flatMap((s) => s.blockers());
  }

  run(budget: Budget): Path | undefined {
    for (const space of this.spaces.filter((s) => this.pair.from.layers.includes(s.layer))) {
      this.enqueue({ space, point: this.pair.from.point, cost: 0, direction: -1, score: 0 });
    }
    while (budget.remaining > 0) {
      const step = this.frontier.pop();
      if (!step) {
        return undefined;
      }
      budget.remaining -= 1;
      const path = this.expand(step);
      if (path) {
        return path;
      }
    }
    return undefined;
  }

  private expand(step: Step) {
    if (step.cost !== this.best.get(key(step.space, step.point))) {
      return undefined;
    }
    const finish = this.finish(step);
    if (finish) {
      return this.path(step, finish);
    }
    for (const [direction, [dx, dy]] of moves.entries()) {
      const point = toMm(
        toNm({ x: step.point.x + dx * this.pitch, y: step.point.y + dy * this.pitch }),
      );
      const cost = step.cost + turn(step, direction) + this.pitch * Math.hypot(dx, dy);
      this.enqueue({
        space: step.space,
        point,
        direction,
        cost,
        score: 0,
        prev: step,
        lastVia: step.lastVia,
      });
    }
    this.switchLayer(step);
    return undefined;
  }

  private enqueue(step: Step) {
    const { space, point, cost, prev } = step;
    const id = key(space, point);
    if (cost >= (this.best.get(id) ?? Infinity)) {
      return;
    }
    if (prev && prev.space === space && !space.track(prev.point, point)) {
      return;
    }
    const { to } = this.pair;
    const estimate =
      distance(point, to.point) + (to.layers.includes(space.layer) ? 0 : this.viaCost);
    this.best.set(id, cost);
    this.frontier.push({ ...step, score: cost + estimate });
  }

  private switchLayer(step: Step) {
    const space = this.spaces.find((s) => s !== step.space);
    const { point } = step;
    const cost = step.cost + this.viaCost;
    if (!space || cost >= (this.best.get(key(space, point)) ?? Infinity)) {
      return;
    }
    if (separated(step, this.viaPitch) && step.space.via(point) && space.via(point)) {
      this.enqueue({ space, point, cost, direction: -1, score: 0, prev: step, lastVia: step });
    }
  }

  private finish({ space, point }: Step) {
    const { from, to } = this.pair;
    if (
      !to.layers.includes(space.layer) ||
      distance(point, to.point) > this.pitch * Math.SQRT1_2 + 1e-7
    ) {
      return undefined;
    }
    const tracks = buildRouteSegments(this.doc, {
      start: point,
      end: to.point,
      layer: space.layer,
      netId: from.netId,
      widthMm: this.sizes.widthMm,
      mode: "45deg",
    });
    return tracks.every((t) => space.track(t.start, t.end)) ? tracks : undefined;
  }

  private via(point: Point2D): Via {
    const { diameterMm, drillMm } = this.sizes;
    return {
      id: crypto.randomUUID(),
      netId: this.pair.from.netId,
      ...point,
      diameterMm,
      drillMm,
      layers: this.layers,
    };
  }

  private path(step: Step, finish: TrackSegment[]): Path {
    const tracks: TrackSegment[] = [];
    const vias: Via[] = [];
    let node = step;
    while (node.prev) {
      const { point: end, space, direction } = node;
      if (space !== node.prev.space) {
        vias.push(this.via(end));
        node = node.prev;
      } else {
        node = segmentStart(node, direction);
        tracks.push({
          id: crypto.randomUUID(),
          netId: this.pair.from.netId,
          start: node.point,
          end,
          layer: space.layer,
          widthMm: this.sizes.widthMm,
          kind: "line",
        });
      }
    }
    return { tracks: [...tracks.toReversed(), ...finish], vias: vias.toReversed() };
  }
}

function segmentStart(step: Step, direction: number) {
  let node = step;
  while (node.prev && node.direction === direction) {
    node = node.prev;
  }
  return node;
}
