import type {
  BoardLayer,
  ComponentInstance,
  Nm,
  Pad,
  Point2D,
  PointNm,
  Udeg,
} from "../../types.ts";

export const MM_TO_NM = 1_000_000;
export const MIL_TO_NM = 25_400;
export const DEG_TO_UDEG = 1_000_000;

function integer(value: number) {
  const result = Math.round(value);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError("Coordinate outside integer precision");
  }
  return result === 0 ? 0 : result;
}

export function mmToNm(mm: number): Nm {
  return integer(mm * MM_TO_NM);
}
export function nmToMm(nm: Nm) {
  return nm / MM_TO_NM;
}
export function milToNm(mil: number): Nm {
  return integer(mil * MIL_TO_NM);
}
export function degToUdeg(deg: number): Udeg {
  return integer(deg * DEG_TO_UDEG);
}
export function udegToDeg(angle: Udeg) {
  return angle / DEG_TO_UDEG;
}
export function pointToNm(point: Point2D): PointNm {
  return { x: mmToNm(point.x), y: mmToNm(point.y) };
}
export function nmToPoint(point: PointNm): Point2D {
  return { x: nmToMm(point.x), y: nmToMm(point.y) };
}
export function normalizeDeg(deg: number) {
  const turn = 360 * DEG_TO_UDEG;
  return udegToDeg(((degToUdeg(deg) % turn) + turn) % turn);
}

type Placement = Pick<ComponentInstance, "x" | "y" | "rotDeg" | "side">;

function rotate(point: PointNm, deg: number): PointNm {
  const radians = (normalizeDeg(deg) * Math.PI) / 180;
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return { x: integer(point.x * c - point.y * s), y: integer(point.x * s + point.y * c) };
}

function mirror(point: PointNm, placement: Placement): PointNm {
  return { x: placement.side === "bottom" && point.x !== 0 ? -point.x : point.x, y: point.y };
}

export function localToBoard(point: Point2D, placement: Placement): Point2D {
  const origin = pointToNm(placement);
  const offset = rotate(mirror(pointToNm(point), placement), placement.rotDeg);
  return nmToPoint({ x: origin.x + offset.x, y: origin.y + offset.y });
}

export function boardToLocal(point: Point2D, placement: Placement): Point2D {
  const origin = pointToNm(placement);
  const absolute = pointToNm(point);
  const offset = rotate({ x: absolute.x - origin.x, y: absolute.y - origin.y }, -placement.rotDeg);
  return nmToPoint(mirror(offset, placement));
}

const opposite: Record<BoardLayer, BoardLayer> = {
  "F.Cu": "B.Cu",
  "B.Cu": "F.Cu",
  "In1.Cu": "In2.Cu",
  "In2.Cu": "In1.Cu",
  "F.Mask": "B.Mask",
  "B.Mask": "F.Mask",
  "F.Paste": "B.Paste",
  "B.Paste": "F.Paste",
  "F.SilkS": "B.SilkS",
  "B.SilkS": "F.SilkS",
  "F.CrtYd": "B.CrtYd",
  "B.CrtYd": "F.CrtYd",
  "Edge.Cuts": "Edge.Cuts",
};

export function transformPadToBoard(pad: Pad, placement: Placement): Pad {
  const flipped = placement.side === "bottom";
  const result: Pad = {
    ...pad,
    ...localToBoard(pad, placement),
    rotDeg: normalizeDeg(placement.rotDeg + (flipped ? -pad.rotDeg : pad.rotDeg)),
    layers: pad.layers.map((layer) => (flipped ? opposite[layer] : layer)),
  };
  if (flipped && pad.polygon) {
    result.polygon = pad.polygon.map((p) => mirror(p, placement));
  }
  return result;
}

export function flipComponentSide(component: ComponentInstance): ComponentInstance {
  return { ...component, side: component.side === "top" ? "bottom" : "top" };
}
