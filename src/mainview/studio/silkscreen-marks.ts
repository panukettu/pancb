import type {
  ArtGeometry,
  ArtItem,
  BBox2D,
  BoardDocument,
  BoardOp,
  BoardSide,
  ComponentInstance,
  EmbeddedFootprint,
  FinishRecipe,
  Point2D,
} from "../../types.ts";
import { boardCenter } from "./view-model.ts";

export type SilkscreenMarkKind =
  | "label"
  | "pill"
  | "pin1"
  | "polarity"
  | "outline"
  | "arrow"
  | "dial-300"
  | "dial-360"
  | "fader-scale"
  | "crosshair";

export interface SilkscreenMarkSpec {
  kind: SilkscreenMarkKind;
  name: string;
  buttonLabel: string;
  tooltip: string;
}

export interface MarkTarget {
  doc: BoardDocument;
  recipe: FinishRecipe;
  side: BoardSide;
  part?: ComponentInstance;
  point?: Point2D;
}

interface MarkShape {
  geometry: ArtGeometry;
  anchorOffset?: Point2D;
  name?: string;
}

const MARK_BY_KIND: Record<SilkscreenMarkKind, SilkscreenMarkSpec> = {
  label: {
    kind: "label",
    name: "Ref Label",
    buttonLabel: "+ Ref Label",
    tooltip: "Add a silkscreen text label (uses the part reference when anchored).",
  },
  pill: {
    kind: "pill",
    name: "Pill Badge",
    buttonLabel: "+ Pill Badge",
    tooltip: "Add a rounded pill text badge.",
  },
  pin1: {
    kind: "pin1",
    name: "Pin 1 Arrow",
    buttonLabel: "+ Pin 1",
    tooltip: "Add a triangular Pin 1 orientation pointer.",
  },
  polarity: {
    kind: "polarity",
    name: "Polarity +",
    buttonLabel: "+ Polarity +",
    tooltip: "Add a plus polarity mark next to the positive pin.",
  },
  outline: {
    kind: "outline",
    name: "Outline Box",
    buttonLabel: "+ Outline",
    tooltip: "Add a silkscreen outline frame around the part or region.",
  },
  arrow: {
    kind: "arrow",
    name: "Direction Arrow",
    buttonLabel: "+ Arrow",
    tooltip: "Add a directional silkscreen arrow.",
  },
  "dial-300": {
    kind: "dial-300",
    name: "Dial Scale (300°)",
    buttonLabel: "+ Dial Scale",
    tooltip: "Add a 41-tick 300° knob/potentiometer scale.",
  },
  "dial-360": {
    kind: "dial-360",
    name: "Encoder Ring (360°)",
    buttonLabel: "+ 360° Ring",
    tooltip: "Add a 24-tick 360° endless rotary encoder ring.",
  },
  "fader-scale": {
    kind: "fader-scale",
    name: "Fader Scale",
    buttonLabel: "+ Fader Scale",
    tooltip: "Add a linear tick scale for a slide potentiometer or meter.",
  },
  crosshair: {
    kind: "crosshair",
    name: "Crosshair",
    buttonLabel: "+ Crosshair",
    tooltip: "Add a center alignment crosshair mark.",
  },
};

export const SILKSCREEN_MARKS: readonly SilkscreenMarkSpec[] = Object.values(MARK_BY_KIND);

const ROTARY_FAMILIES = new Set(["ec11", "encoder", "potentiometer"]);
const POLARIZED_FAMILIES = new Set([
  "tantalum",
  "smd-electrolytic",
  "radial-cap",
  "led",
  "smd-led",
  "tht-led",
  "diode",
  "battery-holder",
  "cr2032-holder",
  "barrel-jack",
  "amass-xt30u",
]);
const PIN1_FAMILIES = new Set([
  "soic",
  "sop",
  "ssop",
  "tssop",
  "msop",
  "qsop",
  "qfp",
  "tqfp",
  "lqfp",
  "qfn",
  "mlf",
  "dfn",
  "son",
  "bga",
  "wlcsp",
  "dip",
  "sip",
  "header",
  "pin-header-127",
  "fpc",
  "jst",
  "grove",
  "edac-140",
  "screw-terminal",
  "pcb-screw-terminal",
  "castellated-module",
  "module",
]);

const DEFAULT_COURTYARD: BBox2D = { minX: -4, maxX: 4, minY: -4, maxY: 4 };
const DIAL_DEFAULT_RADIUS_MM = 9;
const FADER_DEFAULT_LENGTH_MM = 30;

export function markSpec(kind: SilkscreenMarkKind): SilkscreenMarkSpec {
  return MARK_BY_KIND[kind];
}

function isPin1Family(family: string): boolean {
  return PIN1_FAMILIES.has(family) || family.startsWith("jst-") || family.startsWith("molex-");
}

export function defaultMarkForPart(fp?: EmbeddedFootprint): SilkscreenMarkKind {
  const family = fp?.family ?? "";
  if (ROTARY_FAMILIES.has(family)) {
    return "dial-300";
  }
  if (family === "fader") {
    return "fader-scale";
  }
  if (POLARIZED_FAMILIES.has(family)) {
    return "polarity";
  }
  return isPin1Family(family) ? "pin1" : "label";
}

function shiftPoints(points: Point2D[], origin: Point2D): Point2D[] {
  return points.map((p) => ({ x: p.x + origin.x, y: p.y + origin.y }));
}

function crossPolygon(arm: number, halfBar: number): Point2D[] {
  return [
    { x: -arm, y: halfBar },
    { x: -halfBar, y: halfBar },
    { x: -halfBar, y: arm },
    { x: halfBar, y: arm },
    { x: halfBar, y: halfBar },
    { x: arm, y: halfBar },
    { x: arm, y: -halfBar },
    { x: halfBar, y: -halfBar },
    { x: halfBar, y: -arm },
    { x: -halfBar, y: -arm },
    { x: -halfBar, y: -halfBar },
    { x: -arm, y: -halfBar },
  ];
}

function pin1Edge(box: BBox2D, pin: Point2D, margin: number): { offset: Point2D; dir: Point2D } {
  if (Math.abs(pin.x) >= Math.abs(pin.y)) {
    return pin.x <= 0
      ? { offset: { x: box.minX - margin, y: pin.y }, dir: { x: 1, y: 0 } }
      : { offset: { x: box.maxX + margin, y: pin.y }, dir: { x: -1, y: 0 } };
  }
  return pin.y <= 0
    ? { offset: { x: pin.x, y: box.minY - margin }, dir: { x: 0, y: 1 } }
    : { offset: { x: pin.x, y: box.maxY + margin }, dir: { x: 0, y: -1 } };
}

function trianglePoints(dir: Point2D): Point2D[] {
  const len = 1.4;
  const half = 0.55;
  const nx = -dir.y;
  const ny = dir.x;
  return [
    { x: 0, y: 0 },
    { x: -dir.x * len + nx * half, y: -dir.y * len + ny * half },
    { x: -dir.x * len - nx * half, y: -dir.y * len - ny * half },
  ];
}

function dialRadius(fp?: EmbeddedFootprint): number {
  if (!fp) {
    return DIAL_DEFAULT_RADIUS_MM;
  }
  const { minX, maxX, minY, maxY } = fp.courtyard;
  const halfDiag = Math.hypot((maxX - minX) / 2, (maxY - minY) / 2);
  return Math.max(DIAL_DEFAULT_RADIUS_MM, Math.round((halfDiag + 1.5) * 2) / 2);
}

function labelText(pill: boolean, part?: ComponentInstance): string {
  if (!part) {
    return "LABEL";
  }
  return pill ? part.value || part.ref : part.ref;
}

function textShape(
  pill: boolean,
  origin: Point2D,
  part?: ComponentInstance,
  fp?: EmbeddedFootprint,
): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pad = pill ? 2 : 1.6;
  const geometry: ArtGeometry = {
    kind: "text",
    text: labelText(pill, part),
    x: part ? 0 : origin.x,
    y: part ? 0 : origin.y,
    fontSizeMm: pill ? 1.6 : 1.5,
    rotDeg: 0,
    pill,
  };
  return { geometry, anchorOffset: part ? { x: 0, y: box.maxY + pad } : undefined };
}

function pin1Shape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pin = fp?.pin1Pos ?? { x: box.minX, y: box.maxY };
  const edge = part ? pin1Edge(box, pin, 0.5) : { offset: origin, dir: { x: 1, y: 0 } };
  const pts = trianglePoints(edge.dir);
  const points = part ? pts : shiftPoints(pts, origin);
  return {
    name: "Pin 1",
    geometry: { kind: "polygon", points },
    anchorOffset: part ? edge.offset : undefined,
  };
}

function polarityShape(
  origin: Point2D,
  part?: ComponentInstance,
  fp?: EmbeddedFootprint,
): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pin = fp?.pin1Pos ?? { x: box.maxX, y: 0 };
  const edge = part ? pin1Edge(box, pin, 1.3) : { offset: origin, dir: { x: 1, y: 0 } };
  const pts = crossPolygon(0.85, 0.18);
  return {
    name: "Polarity +",
    geometry: { kind: "polygon", points: part ? pts : shiftPoints(pts, origin) },
    anchorOffset: part ? edge.offset : undefined,
  };
}

function outlineShape(
  origin: Point2D,
  part?: ComponentInstance,
  fp?: EmbeddedFootprint,
): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pad = 0.4;
  const local: Point2D[] = part
    ? [
        { x: box.minX - pad, y: box.minY - pad },
        { x: box.maxX + pad, y: box.minY - pad },
        { x: box.maxX + pad, y: box.maxY + pad },
        { x: box.minX - pad, y: box.maxY + pad },
      ]
    : [
        { x: -6, y: -4 },
        { x: 6, y: -4 },
        { x: 6, y: 4 },
        { x: -6, y: 4 },
      ];
  return {
    name: "Outline Box",
    geometry: {
      kind: "polyline",
      points: part ? local : shiftPoints(local, origin),
      widthMm: 0.15,
      closed: true,
    },
    anchorOffset: part ? { x: 0, y: 0 } : undefined,
  };
}

function arrowShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const local: Point2D[] = [
    { x: -1.6, y: -0.25 },
    { x: 0.3, y: -0.25 },
    { x: 0.3, y: -0.75 },
    { x: 1.6, y: 0 },
    { x: 0.3, y: 0.75 },
    { x: 0.3, y: 0.25 },
    { x: -1.6, y: 0.25 },
  ];
  return {
    name: "Arrow",
    geometry: { kind: "polygon", points: part ? local : shiftPoints(local, origin) },
    anchorOffset: part ? { x: 0, y: box.maxY + 1.4 } : undefined,
  };
}

interface DialPreset {
  name: string;
  count: number;
  startAngleDeg: number;
  endAngleDeg: number;
  majorEvery: number;
  minorLengthMm: number;
  majorLengthMm: number;
}

const DIAL_300: DialPreset = {
  name: "Dial Scale",
  count: 41,
  startAngleDeg: -60,
  endAngleDeg: 240,
  majorEvery: 5,
  minorLengthMm: 1,
  majorLengthMm: 2,
};

const DIAL_360: DialPreset = {
  name: "360° Ring",
  count: 24,
  startAngleDeg: 0,
  endAngleDeg: 360,
  majorEvery: 6,
  minorLengthMm: 0.9,
  majorLengthMm: 1.8,
};

function dialShape(
  preset: DialPreset,
  origin: Point2D,
  part?: ComponentInstance,
  fp?: EmbeddedFootprint,
): MarkShape {
  const inner = dialRadius(fp);
  const center = part ?? origin;
  return {
    name: preset.name,
    geometry: {
      kind: "radial-ticks",
      cx: center.x,
      cy: center.y,
      innerRadiusMm: inner,
      outerRadiusMm: inner + preset.minorLengthMm,
      count: preset.count,
      startAngleDeg: preset.startAngleDeg,
      endAngleDeg: preset.endAngleDeg,
      majorEvery: preset.majorEvery,
      majorLengthMm: preset.majorLengthMm,
      strokeWidthMm: 0.2,
    },
    anchorOffset: part ? { x: 0, y: 0 } : undefined,
  };
}

function anchoredFaderShape(part: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const vertical = box.maxY - box.minY >= box.maxX - box.minX;
  const span = vertical ? box.maxY - box.minY : box.maxX - box.minX;
  const lengthMm = Math.max(15, Math.round(span));
  return {
    name: "Fader Scale",
    geometry: {
      kind: "linear-ruler",
      x: part.x,
      y: part.y,
      lengthMm,
      rotDeg: vertical ? 90 : 0,
      count: 11,
      tickHeightMm: 2.2,
      majorEvery: 5,
      strokeWidthMm: 0.2,
    },
    anchorOffset: vertical
      ? { x: box.minX - 1.2, y: -lengthMm / 2 }
      : { x: -lengthMm / 2, y: box.maxY + 1.2 },
  };
}

function faderShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  if (part) {
    return anchoredFaderShape(part, fp);
  }
  return {
    name: "Fader Scale",
    geometry: {
      kind: "linear-ruler",
      x: origin.x - FADER_DEFAULT_LENGTH_MM / 2,
      y: origin.y,
      lengthMm: FADER_DEFAULT_LENGTH_MM,
      rotDeg: 0,
      count: 11,
      tickHeightMm: 2.2,
      majorEvery: 5,
      strokeWidthMm: 0.2,
    },
  };
}

function crosshairShape(origin: Point2D, part?: ComponentInstance): MarkShape {
  const pts = crossPolygon(1.6, 0.14);
  return {
    name: "Crosshair",
    geometry: { kind: "polygon", points: part ? pts : shiftPoints(pts, origin) },
    anchorOffset: part ? { x: 0, y: 0 } : undefined,
  };
}

type ShapeBuilder = (
  origin: Point2D,
  part?: ComponentInstance,
  fp?: EmbeddedFootprint,
) => MarkShape;

const SHAPE_BUILDERS: Record<SilkscreenMarkKind, ShapeBuilder> = {
  label: (origin, part, fp) => textShape(false, origin, part, fp),
  pill: (origin, part, fp) => textShape(true, origin, part, fp),
  pin1: pin1Shape,
  polarity: polarityShape,
  outline: outlineShape,
  arrow: arrowShape,
  "dial-300": (origin, part, fp) => dialShape(DIAL_300, origin, part, fp),
  "dial-360": (origin, part, fp) => dialShape(DIAL_360, origin, part, fp),
  "fader-scale": faderShape,
  crosshair: crosshairShape,
};

export function silkscreenMarkOps(kind: SilkscreenMarkKind, target: MarkTarget): BoardOp[] {
  const { doc, recipe, side, part, point } = target;
  const fp = part ? doc.footprints[part.footprintId] : undefined;
  const origin = point ?? (part ? { x: part.x, y: part.y } : boardCenter(doc));
  const shape = SHAPE_BUILDERS[kind](origin, part, fp);
  const art: ArtItem = {
    id: crypto.randomUUID(),
    name: shape.name,
    side,
    finishRecipe: recipe,
    geometry: shape.geometry,
    anchorComponentId: part?.id,
    anchorOffset: shape.anchorOffset,
    isolatedCopper: true,
  };
  return [{ op: "add-art", art }];
}
