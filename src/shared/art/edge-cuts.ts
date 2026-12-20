import type { BoardDocument, FootprintGraphic, Point2D } from "../../types.ts";
import { arcPoints, circle, pointsMm, resolvePadPosition } from "../routing/connectivity.ts";
import { compileArtItem } from "./recipes.ts";

export const EDGE_STROKE_MM = 0.1;
const JOIN_MM = 0.001;

export interface EdgeCuts {
  loops: Point2D[][];
  strokes: Point2D[][];
}

function artLoops(doc: BoardDocument): Point2D[][] {
  return doc.art
    .filter((item) => item.finishRecipe === "cutout")
    .flatMap((item) => compileArtItem(doc, item).layers.flatMap((layer) => layer.polygons));
}

const close = (ring: Point2D[]) => [...ring, ...ring.slice(0, 1)];

const GRAPHIC_PATHS: Record<FootprintGraphic["kind"], (g: FootprintGraphic) => Point2D[]> = {
  line: ({ points = [] }) => points,
  polygon: ({ points = [] }) => close(points),
  rect: ({ points: [a, b] = [] }) =>
    a && b ? close([a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]) : [],
  arc: ({ points: [a, b, c] = [] }) => (a && b && c ? arcPoints(a, b, c) : []),
  circle: ({ center, radiusMm = 0 }) =>
    center ? pointsMm(circle(center, radiusMm)).flatMap(close) : [],
  text: () => [],
};

function meets(a?: Point2D, b?: Point2D) {
  return a !== undefined && b !== undefined && Math.hypot(a.x - b.x, a.y - b.y) <= JOIN_MM;
}

const isClosed = (path: Point2D[]) => path.length > 3 && meets(path[0], path.at(-1));

function extend(path: Point2D[], next: Point2D[]): Point2D[] | undefined {
  if (meets(path.at(-1), next[0])) {
    return [...path, ...next.slice(1)];
  }
  return meets(path.at(-1), next.at(-1)) ? [...path, ...next.toReversed().slice(1)] : undefined;
}

/** Imported footprints draw an aperture as separate lines and arcs. */
function joinPaths(paths: Point2D[][]): Point2D[][] {
  const rest = [...paths];
  const joined: Point2D[][] = [];
  for (let path = rest.shift(); path; path = rest.shift()) {
    const tail = path;
    const index = isClosed(path) ? -1 : rest.findIndex((next) => extend(tail, next));
    const [next] = index === -1 ? [] : rest.splice(index, 1);
    const longer = next && extend(path, next);
    if (longer) {
      rest.unshift(longer);
    } else {
      joined.push(path);
    }
  }
  return joined;
}

function footprintPaths(doc: BoardDocument): Point2D[][] {
  return doc.components.flatMap((component) => {
    const graphics = doc.footprints[component.footprintId]?.graphics ?? [];
    const edges = graphics.filter((g) => g.layer === "Edge.Cuts");
    return joinPaths(
      edges.map((g) => GRAPHIC_PATHS[g.kind](g)).filter((path) => path.length > 1),
    ).map((path) => path.map((p) => resolvePadPosition(component, p)));
  });
}

/** Board cuts drawn by artwork and footprints rather than by the board itself. */
export function edgeCuts(doc: BoardDocument): EdgeCuts {
  const paths = footprintPaths(doc);
  return {
    loops: [...artLoops(doc), ...paths.filter(isClosed).map((path) => path.slice(0, -1))],
    strokes: paths.filter((path) => !isClosed(path)),
  };
}
