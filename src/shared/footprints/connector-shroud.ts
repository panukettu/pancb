import type { BodyPrimitive3D, Point2D } from "../../types.ts";
import { type BoxSpec, type Size, box3d, cutoutBox, cylinder3d, mm } from "./ipc7351.ts";

/** Which face of the housing the mating plug enters: board-normal (+Z) or board-edge (-Y). */
export type Mouth = "top" | "front";

export interface Shroud {
  at: Point2D;
  size: Size;
  height: number;
  wall: number;
  color: string;
  mouth: Mouth;
}

export interface ShroudPlan {
  shroud: Shroud;
  xs: number[];
  pin: number;
  pinColor: string;
  round: boolean;
  latch: boolean;
}

function wallSpecs(s: Shroud): BoxSpec[] {
  const half = { w: s.size.w / 2 - s.wall / 2, h: s.size.h / 2 - s.wall / 2 };
  const side = { w: s.wall, h: s.size.h };
  const span = { w: s.size.w, h: s.wall };
  const base = { z: 0, color: s.color, dz: s.height };
  const front = { x: s.at.x, y: s.at.y - half.h };
  const closing: BoxSpec =
    s.mouth === "top"
      ? { ...base, name: "wall-front", at: front, size: span }
      : { ...base, name: "roof", at: s.at, size: s.size, z: s.height - s.wall, dz: s.wall };
  return [
    { ...base, name: "floor", at: s.at, size: s.size, dz: s.wall },
    { ...base, name: "wall-left", at: { x: s.at.x - half.w, y: s.at.y }, size: side },
    { ...base, name: "wall-right", at: { x: s.at.x + half.w, y: s.at.y }, size: side },
    { ...base, name: "wall-back", at: { x: s.at.x, y: s.at.y + half.h }, size: span },
    closing,
  ];
}

function topContact(plan: ShroudPlan, x: number, index: number): BodyPrimitive3D {
  const { shroud } = plan;
  const at = { x, y: shroud.at.y };
  const rise = shroud.height - shroud.wall - 0.4;
  const base = { at, z: shroud.wall, color: plan.pinColor, name: `contact-${index + 1}` };
  if (plan.round) {
    return cylinder3d({ ...base, radius: plan.pin / 2, height: rise, axis: "z" });
  }
  return box3d({ ...base, size: { w: plan.pin, h: plan.pin }, dz: rise });
}

function frontContact(plan: ShroudPlan, x: number, index: number): BodyPrimitive3D {
  const { shroud } = plan;
  const back = shroud.at.y + shroud.size.h / 2 - shroud.wall;
  const length = shroud.size.h - shroud.wall - 0.6;
  const z = shroud.height / 2;
  const name = `contact-${index + 1}`;
  if (plan.round) {
    const start = { x, y: back - length };
    return cylinder3d({
      at: start,
      z,
      radius: plan.pin / 2,
      height: length,
      axis: "y",
      color: plan.pinColor,
      name,
    });
  }
  const at = { x, y: back - length / 2 };
  const size = { w: plan.pin, h: length };
  return box3d({ at, z: z - plan.pin / 2, size, dz: plan.pin, color: plan.pinColor, name });
}

function latchSpec(s: Shroud): BoxSpec {
  const w = Math.min(s.size.w * 0.45, 4);
  if (s.mouth === "top") {
    const at = { x: s.at.x, y: s.at.y - s.size.h / 2 - 0.25 };
    return {
      at,
      z: s.height * 0.4,
      size: { w, h: 0.5 },
      dz: s.height * 0.5,
      color: s.color,
      name: "latch",
    };
  }
  const at = { x: s.at.x, y: s.at.y - s.size.h * 0.2 };
  return {
    at,
    z: s.height,
    size: { w, h: s.size.h * 0.4 },
    dz: 0.35,
    color: s.color,
    name: "latch",
  };
}

/** Five-sided housing open toward its mouth, with contacts sitting inside the cavity. */
export function shroudModel(plan: ShroudPlan): BodyPrimitive3D[] {
  const contact = plan.shroud.mouth === "top" ? topContact : frontContact;
  const latch = plan.latch ? [box3d(latchSpec(plan.shroud))] : [];
  return [
    ...wallSpecs(plan.shroud).map(box3d),
    ...latch,
    ...plan.xs.map((x, i) => contact(plan, x, i)),
  ];
}

/** Keep-clear volume the mating plug sweeps through on its way into the mouth. */
export function mouthCutout(s: Shroud, name: string): BodyPrimitive3D {
  if (s.mouth === "top") {
    return cutoutBox({ at: s.at, z: s.height, size: s.size, dz: 15, name });
  }
  const at = { x: s.at.x, y: mm(s.at.y - s.size.h / 2 - 10) };
  return cutoutBox({ at, z: 0, size: { w: s.size.w, h: 20 }, dz: s.height, name });
}
