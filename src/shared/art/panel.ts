import type { BoardSlot, MountingHole, PanelFeature, Point2D } from "../../types.ts";
import { CURVE_TOLERANCE_MM, type Frame2D, arcPoints, framePoint } from "./geometry.ts";

export interface MouseBiteInput {
  idPrefix: string;
  start: Point2D;
  end: Point2D;
  holeDiameterMm: number;
  pitchMm: number;
}

export interface HangerTabInput {
  id: string;
  x: number;
  y: number;
  rotDeg: number;
  widthMm: number;
  heightMm: number;
  hangerHoleMm?: number;
  bridgeMm?: number;
  slotWidthMm?: number;
  biteHoleMm?: number;
  bitePitchMm?: number;
}

export interface HangerTab {
  tab: PanelFeature;
  mouseBite: PanelFeature;
  outline: Point2D[];
  drills: MountingHole[];
  slots: BoardSlot[];
}

interface TabDims {
  width: number;
  height: number;
  bridge: number;
  slotWidth: number;
  biteHole: number;
  bitePitch: number;
  hangerHole: number;
}

export function generateMouseBiteDrills(input: MouseBiteInput): MountingHole[] {
  const length = Math.hypot(input.end.x - input.start.x, input.end.y - input.start.y);
  const count = Math.max(1, Math.floor((length - input.holeDiameterMm) / input.pitchMm) + 1);
  const span = (count - 1) * input.pitchMm;
  return Array.from({ length: count }, (_, i) => {
    const t = length === 0 ? 0 : ((length - span) / 2 + i * input.pitchMm) / length;
    return {
      id: `${input.idPrefix}-${i + 1}`,
      x: input.start.x + (input.end.x - input.start.x) * t,
      y: input.start.y + (input.end.y - input.start.y) * t,
      drillMm: input.holeDiameterMm,
      plated: false,
    };
  });
}

function tabDims(input: HangerTabInput): TabDims {
  return {
    width: input.widthMm,
    height: input.heightMm,
    bridge: input.bridgeMm ?? input.widthMm * 0.4,
    slotWidth: input.slotWidthMm ?? 1,
    biteHole: input.biteHoleMm ?? 0.5,
    bitePitch: input.bitePitchMm ?? 0.8,
    hangerHole: input.hangerHoleMm ?? Math.min(input.widthMm, input.heightMm) * 0.4,
  };
}

function tabOutline(dims: TabDims): Point2D[] {
  const r = Math.min(dims.width, dims.height) / 4;
  const hx = dims.width / 2;
  const right = {
    center: { x: hx - r, y: dims.height - r },
    radius: r,
    startRad: 0,
    sweepRad: Math.PI / 2,
  };
  const left = {
    center: { x: r - hx, y: dims.height - r },
    radius: r,
    startRad: Math.PI / 2,
    sweepRad: Math.PI / 2,
  };
  return [
    { x: -hx, y: 0 },
    { x: hx, y: 0 },
    ...arcPoints(right, CURVE_TOLERANCE_MM),
    ...arcPoints(left, CURVE_TOLERANCE_MM),
  ];
}

function breakawaySlots(id: string, dims: TabDims, frame: Frame2D): BoardSlot[] {
  const y = dims.slotWidth / 2;
  const inner = dims.bridge / 2 + dims.slotWidth / 2;
  const outer = (dims.width - dims.slotWidth) / 2;
  return [-1, 1].map((sign, i) => ({
    id: `${id}-slot-${i + 1}`,
    start: framePoint(frame, { x: sign * outer, y }),
    end: framePoint(frame, { x: sign * inner, y }),
    widthMm: dims.slotWidth,
    plated: false,
  }));
}

function mouseBiteFeature(tab: PanelFeature, dims: TabDims, holeCount: number): PanelFeature {
  return {
    ...tab,
    id: `${tab.id}-bites`,
    kind: "mouse-bite",
    widthMm: dims.bridge,
    heightMm: dims.biteHole,
    holeCount,
    holeDiameterMm: dims.biteHole,
    holePitchMm: dims.bitePitch,
  };
}

export function generateHangerTabFeature(input: HangerTabInput): HangerTab {
  const dims = tabDims(input);
  const frame: Frame2D = { x: input.x, y: input.y, rotDeg: input.rotDeg };
  const bites = generateMouseBiteDrills({
    idPrefix: `${input.id}-bite`,
    start: framePoint(frame, { x: -dims.bridge / 2, y: 0 }),
    end: framePoint(frame, { x: dims.bridge / 2, y: 0 }),
    holeDiameterMm: dims.biteHole,
    pitchMm: dims.bitePitch,
  });
  const hangerCenter = framePoint(frame, { x: 0, y: (dims.height + dims.slotWidth) / 2 });
  const hanger: MountingHole = {
    id: `${input.id}-hanger`,
    ...hangerCenter,
    drillMm: dims.hangerHole,
    plated: false,
  };
  const tab: PanelFeature = {
    id: input.id,
    kind: "hanger-tab",
    x: input.x,
    y: input.y,
    widthMm: dims.width,
    heightMm: dims.height,
    rotDeg: input.rotDeg,
  };
  return {
    tab,
    mouseBite: mouseBiteFeature(tab, dims, bites.length),
    outline: tabOutline(dims).map((p) => framePoint(frame, p)),
    drills: [hanger, ...bites],
    slots: breakawaySlots(input.id, dims, frame),
  };
}
