import { difference, type Path64, type Paths64 } from "clipper2-ts";

import type { BoardDocument, BoardSlot, PanelFeature, Point2D } from "../../types.ts";
import { EDGE_STROKE_MM, edgeCuts } from "../art/edge-cuts.ts";
import {
  boxContains,
  boxesOverlap,
  circle,
  contourPoints,
  offset,
  pathsBounds,
  polygon,
  rule,
  stroke,
  transform,
  type Box64,
} from "./connectivity.ts";

export interface BoardAreaIndex {
  area: Paths64;
  outerSafeBoxes: Box64[];
  holeBoxes: Box64[];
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

export function mouseBites(feature: PanelFeature) {
  if (feature.kind !== "mouse-bite") {
    return [];
  }
  const count = feature.holeCount ?? 5;
  const pitch = feature.holePitchMm ?? 1;
  return Array.from({ length: count }, (_, i) => ({
    center: transform(feature, { x: (i - (count - 1) / 2) * pitch, y: 0 }, feature.rotDeg),
    diameterMm: feature.holeDiameterMm ?? 0.5,
  }));
}

/** Everything the fab removes from inside the outline, whichever feature draws it. */
function boardCuts(doc: BoardDocument, slots: BoardSlot[]): Paths64 {
  const { cutouts, panelFeatures } = doc.board;
  const { loops, strokes } = edgeCuts(doc);
  return [
    ...[...cutouts.map(contourPoints), ...loops].flatMap(polygon),
    ...slots.flatMap((s) => stroke([s.start, s.end], s.widthMm)),
    ...strokes.flatMap((points) => stroke(points, EDGE_STROKE_MM)),
    ...panelFeatures
      .flatMap(mouseBites)
      .flatMap(({ center, diameterMm }) => circle(center, diameterMm / 2)),
  ];
}

export function boardAreaIndex(
  doc: BoardDocument,
  margin: number,
  slots = doc.board.slots,
): BoardAreaIndex {
  const outer = offset(polygon(contourPoints(doc.board.outline)), -margin);
  const obstacles = boardCuts(doc, slots).flatMap((path) => offset([path], margin));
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
