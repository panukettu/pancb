import type { ArtItem, ComponentInstance, Point2D } from "../../types.ts";
import { mmToNm, nmToMm } from "./units.ts";

function translate(point: Point2D, delta: Point2D): Point2D {
  return {
    x: nmToMm(mmToNm(point.x) + mmToNm(delta.x)),
    y: nmToMm(mmToNm(point.y) + mmToNm(delta.y)),
  };
}

export function followAnchor(
  art: ArtItem,
  before: ComponentInstance,
  after: ComponentInstance,
): ArtItem {
  const flipped = before.side !== after.side;
  const item: ArtItem = flipped ? { ...art, side: opposite(art.side) } : art;
  const delta = { x: after.x - before.x, y: after.y - before.y };
  if (!delta.x && !delta.y) {
    return item;
  }
  const g = item.geometry;
  if (g.kind === "radial-ticks") {
    const center = translate({ x: g.cx, y: g.cy }, delta);
    return { ...item, geometry: { ...g, cx: center.x, cy: center.y } };
  }
  if (g.kind === "linear-ruler") {
    return { ...item, geometry: { ...g, ...translate(g, delta) } };
  }
  return item;
}

function opposite(side: ArtItem["side"]) {
  return side === "top" ? "bottom" : "top";
}
