import type { Point2D } from "../../types.ts";
import { distance } from "./connectivity.ts";

export function generateTeardropPolygon(
  center: Point2D,
  padRadiusMm: number,
  trackEnd: Point2D,
  trackWidthMm: number,
): Point2D[] {
  const d = distance(center, trackEnd);
  const half = trackWidthMm / 2;
  if (half <= 0 || padRadiusMm <= half || d <= padRadiusMm) {
    return [];
  }
  const length = Math.min(d, padRadiusMm * 3);
  const dx = (trackEnd.x - center.x) / d;
  const dy = (trackEnd.y - center.y) / d;
  const angle = Math.atan2(half, length) + Math.acos(padRadiusMm / Math.hypot(length, half));
  const x = padRadiusMm * Math.cos(angle);
  const y = padRadiusMm * Math.sin(angle);
  return [
    { x, y },
    { x, y: -y },
    { x: length, y: -half },
    { x: length, y: half },
  ].map((pt) => ({ x: center.x + dx * pt.x - dy * pt.y, y: center.y + dy * pt.x + dx * pt.y }));
}
