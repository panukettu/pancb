import type {
  BoardDocument,
  BoardOp,
  BoardSlot,
  ClosedContour,
  MountingHole,
  PanelFeature,
  Point2D,
} from "../../types.ts";
import { pointsBBox, sampleContour } from "../model/geometry.ts";
import { boardToLocal, localToBoard } from "../model/units.ts";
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
  drills: [hanger: MountingHole, ...bites: MountingHole[]];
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

function tabDims(input: HangerTabInput, gap: number): TabDims {
  const biteHole = input.biteHoleMm ?? 0.5;
  return {
    width: input.widthMm,
    height: input.heightMm,
    bridge: input.bridgeMm ?? input.widthMm * 0.4,
    slotWidth: input.slotWidthMm ?? 1,
    biteHole,
    bitePitch: input.bitePitchMm ?? Math.max(0.8, biteHole + gap + 0.05),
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

function biteSpan(dims: TabDims, gap: number) {
  const radius = dims.slotWidth / 2;
  const separation = radius + dims.biteHole / 2 + gap;
  const endClearance = Math.sqrt(separation ** 2 - radius ** 2);
  const span = dims.bridge + dims.slotWidth - 2 * endClearance;
  if (span < 0) {
    throw new Error("Hanger bridge too narrow for a mouse bite");
  }
  return Math.min(dims.bridge, span + dims.biteHole);
}

export function generateHangerTabFeature(input: HangerTabInput, gap = 0): HangerTab {
  const dims = tabDims(input, gap);
  const frame: Frame2D = { x: input.x, y: input.y, rotDeg: input.rotDeg };
  const half = biteSpan(dims, gap) / 2;
  const bites = generateMouseBiteDrills({
    idPrefix: `${input.id}-bite`,
    start: framePoint(frame, { x: -half, y: 0 }),
    end: framePoint(frame, { x: half, y: 0 }),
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

function spansTab(from: Point2D, to: Point2D, half: number, y: number) {
  return (
    from.y === y && to.y === y && Math.min(from.x, to.x) <= -half && Math.max(from.x, to.x) >= half
  );
}

function tabEdge(outline: ClosedContour, input: HangerTabInput) {
  const frame = { ...input, side: "top" as const };
  const { maxY } = pointsBBox(sampleContour(outline).map((p) => boardToLocal(p, frame)));
  const half = input.widthMm / 2;
  for (const [index, edge] of outline.edges.entries()) {
    const from = boardToLocal(outline.edges[index - 1]?.to ?? outline.start, frame);
    const to = boardToLocal(edge.to, frame);
    if (edge.kind === "line" && spansTab(from, to, half, maxY)) {
      return {
        index,
        center: localToBoard({ x: 0, y: maxY }, frame),
        reverse: from.x < to.x,
        startsAtCorner: Math.abs(from.x) === half,
        endsAtCorner: Math.abs(to.x) === half,
      };
    }
  }
  throw new Error(`Hanger requires a ${input.widthMm} mm straight edge at the requested position`);
}

function tabPath(tab: HangerTab, edge: ReturnType<typeof tabEdge>) {
  const path = [...tab.outline.slice(1), ...tab.outline.slice(0, 1)];
  if (edge.reverse) {
    path.reverse();
  }
  if (edge.startsAtCorner) {
    path.shift();
  }
  if (edge.endsAtCorner) {
    path.pop();
  }
  return path.map((to) => ({ kind: "line" as const, to }));
}

export function hangerTabOps(doc: BoardDocument, input: HangerTabInput): BoardOp[] {
  const { start, edges } = doc.board.outline;
  const edge = tabEdge(doc.board.outline, input);
  const tab = generateHangerTabFeature({ ...input, ...edge.center }, doc.rules.minHoleToHoleMm);
  const extended = edges.toSpliced(edge.index, 0, ...tabPath(tab, edge));
  return [
    { op: "set-outline", outline: { start, edges: extended } },
    { op: "add-panel-feature", feature: tab.tab },
    { op: "add-panel-feature", feature: tab.mouseBite },
    { op: "add-mounting-hole", hole: tab.drills[0] },
    ...tab.slots.map((slot): BoardOp => ({ op: "add-slot", slot })),
  ];
}
