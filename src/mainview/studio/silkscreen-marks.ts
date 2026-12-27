import { circlePolygon, rotatePoint } from "../../shared/art/geometry.ts";
import { resolveAnchoredArt } from "../../shared/art/motifs.ts";
import { getDevice, padMatchesPin } from "../../shared/footprints/index.ts";
import { pointsBBox } from "../../shared/model/index.ts";
import type {
  ArtGeometry,
  ArtItem,
  BBox2D,
  BoardDocument,
  BoardOp,
  BoardSide,
  ComponentInstance,
  DevicePin,
  EmbeddedFootprint,
  FinishRecipe,
  Point2D,
} from "../../types.ts";
import { boardCenter } from "./view-model.ts";

export type SilkscreenMarkKind =
  | "label"
  | "pill"
  | "pin1"
  | "dot"
  | "polarity"
  | "minus"
  | "cathode"
  | "outline"
  | "ring"
  | "arrow"
  | "bolt"
  | "dial-300"
  | "dial-360"
  | "fader-scale"
  | "crosshair"
  | "rev";

export type AnchorSnap = "top" | "bottom" | "left" | "right" | "center";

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
  rotDeg?: number;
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
  dot: {
    kind: "dot",
    name: "Pin 1 Dot",
    buttonLabel: "+ Pin 1 Dot",
    tooltip: "Add a circular Pin 1 silkscreen dot.",
  },
  polarity: {
    kind: "polarity",
    name: "Polarity +",
    buttonLabel: "+ Polarity +",
    tooltip: "Add a plus polarity mark next to the positive pin.",
  },
  minus: {
    kind: "minus",
    name: "Polarity −",
    buttonLabel: "+ Polarity −",
    tooltip: "Add a minus polarity bar next to the negative pin.",
  },
  cathode: {
    kind: "cathode",
    name: "Cathode Bar",
    buttonLabel: "+ Cathode",
    tooltip: "Add a diode/LED cathode stripe.",
  },
  outline: {
    kind: "outline",
    name: "Outline Box",
    buttonLabel: "+ Outline",
    tooltip: "Add a silkscreen outline frame around the part or region.",
  },
  ring: {
    kind: "ring",
    name: "Halo Ring",
    buttonLabel: "+ Halo Ring",
    tooltip: "Add a circular silkscreen ring around a button, LED or hole.",
  },
  arrow: {
    kind: "arrow",
    name: "Direction Arrow",
    buttonLabel: "+ Arrow",
    tooltip: "Add a directional silkscreen arrow.",
  },
  bolt: {
    kind: "bolt",
    name: "Power Bolt",
    buttonLabel: "+ Power Bolt",
    tooltip: "Add a lightning-bolt power or high-voltage warning icon.",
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
  rev: {
    kind: "rev",
    name: "Rev Stamp",
    buttonLabel: "+ Rev Stamp",
    tooltip: "Add a REV 1.0 silkscreen revision stamp.",
  },
};

export const SILKSCREEN_MARKS: readonly SilkscreenMarkSpec[] = Object.values(MARK_BY_KIND);

const ROTARY_FAMILIES = new Set(["ec11", "encoder", "potentiometer"]);
const CATHODE_FIRST = new Set(["led", "smd-led", "tht-led", "diode"]);
const POLARIZED_FAMILIES = new Set([
  "tantalum",
  "smd-electrolytic",
  "radial-cap",
  ...CATHODE_FIRST,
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
  "sot",
  "to-tht",
  "power-tab",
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

interface PolarityPositions {
  positive?: Point2D;
  negative?: Point2D;
  hasCathode: boolean;
}

const CATHODE_NAME = /^(?:k|cathode)$/i;
const ANODE_NAME = /^(?:a|anode)$/i;
const POSITIVE_NAME = /^(?:\+|pos|positive)$/i;
const NEGATIVE_NAME = /^(?:-|neg|negative)$/i;

function isCathodePin(pin: DevicePin): boolean {
  return CATHODE_NAME.test(pin.name.trim()) || /\bcathode\b/i.test(pin.function);
}

function isAnodePin(pin: DevicePin): boolean {
  return ANODE_NAME.test(pin.name.trim()) || /\banode\b/i.test(pin.function);
}

function isPositivePin(pin: DevicePin): boolean {
  return POSITIVE_NAME.test(pin.name.trim()) || /\bpositive\b/i.test(pin.function);
}

function isNegativePin(pin: DevicePin): boolean {
  return NEGATIVE_NAME.test(pin.name.trim()) || /\bnegative\b/i.test(pin.function);
}

function devicePinPos(fp: EmbeddedFootprint, pin?: DevicePin): Point2D | undefined {
  if (!pin) {
    return undefined;
  }
  const pad = fp.pads.find((p) => padMatchesPin(p, pin.landNumber));
  return pad ? { x: pad.x, y: pad.y } : undefined;
}

function polarityPair(
  fp: EmbeddedFootprint,
  positivePin: DevicePin | undefined,
  negativePin: DevicePin | undefined,
  hasCathode: boolean,
): PolarityPositions | undefined {
  const positive = devicePinPos(fp, positivePin);
  const negative = devicePinPos(fp, negativePin);
  return positive || negative ? { positive, negative, hasCathode } : undefined;
}

function diodePolarity(fp: EmbeddedFootprint, pins: DevicePin[]): PolarityPositions | undefined {
  const cathode = pins.find(isCathodePin);
  const anode = cathode ? pins.find((p) => p !== cathode && isAnodePin(p)) : undefined;
  return cathode && anode ? polarityPair(fp, anode, cathode, true) : undefined;
}

function devicePolarity(
  fp?: EmbeddedFootprint,
  part?: ComponentInstance,
): PolarityPositions | undefined {
  const device = part?.deviceId ? getDevice(part.deviceId) : undefined;
  if (!device || !fp || device.pins.length !== 2) {
    return undefined;
  }
  const diode = diodePolarity(fp, device.pins);
  if (diode) {
    return diode;
  }
  const posPin = device.pins.find(isPositivePin);
  const negPin = device.pins.find((p) => p !== posPin && isNegativePin(p));
  return polarityPair(fp, posPin, negPin, false);
}

function invertPoint(p: Point2D): Point2D {
  return { x: -p.x, y: -p.y };
}

function genericPolarity(fp?: EmbeddedFootprint): PolarityPositions | undefined {
  if (!fp) {
    return undefined;
  }
  const first = fp.pads.find((p) => p.number === "1");
  const second = fp.pads.find((p) => p.number === "2");
  if (CATHODE_FIRST.has(fp.family) || (fp.family === "axial" && first?.shape === "rect")) {
    return { positive: second, negative: first, hasCathode: true };
  }
  if (fp.family === "cr2032-holder") {
    return { positive: first, negative: second, hasCathode: false };
  }
  return undefined;
}

function markPolarity(fp?: EmbeddedFootprint, part?: ComponentInstance) {
  return part?.deviceId ? devicePolarity(fp, part) : genericPolarity(fp);
}

function positivePinPoint(box: BBox2D, part?: ComponentInstance, fp?: EmbeddedFootprint): Point2D {
  const resolved = markPolarity(fp, part);
  if (resolved?.positive) {
    return resolved.positive;
  }
  if (resolved?.negative) {
    return invertPoint(resolved.negative);
  }
  return fp?.pin1Pos ?? { x: box.maxX, y: 0 };
}

function negativePinPoint(box: BBox2D, part?: ComponentInstance, fp?: EmbeddedFootprint): Point2D {
  const resolved = markPolarity(fp, part);
  if (resolved?.negative) {
    return resolved.negative;
  }
  if (resolved?.positive) {
    return invertPoint(resolved.positive);
  }
  const pin = fp?.pin1Pos ?? { x: box.minX, y: 0 };
  return invertPoint(pin);
}

function familyDefaultMark(family: string): SilkscreenMarkKind {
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

export function defaultMarkForPart(
  fp?: EmbeddedFootprint,
  part?: ComponentInstance,
): SilkscreenMarkKind {
  const polarity = devicePolarity(fp, part);
  if (polarity) {
    return polarity.hasCathode ? "cathode" : "polarity";
  }
  return familyDefaultMark(fp?.family ?? "");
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
  const pin = positivePinPoint(box, part, fp);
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

function dotShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pin = fp?.pin1Pos ?? { x: box.minX, y: box.maxY };
  const edge = part ? pin1Edge(box, pin, 1) : { offset: origin, dir: { x: 1, y: 0 } };
  const pts = circlePolygon({ x: 0, y: 0 }, 0.5);
  return {
    name: "Pin 1 Dot",
    geometry: { kind: "polygon", points: part ? pts : shiftPoints(pts, origin) },
    anchorOffset: part ? edge.offset : undefined,
  };
}

function negativeEdge(
  origin: Point2D,
  part: ComponentInstance | undefined,
  fp: EmbeddedFootprint | undefined,
  margin: number,
) {
  if (!part) {
    return { offset: origin, dir: { x: -1, y: 0 } };
  }
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pin = negativePinPoint(box, part, fp);
  if (pin.x === 0 && pin.y === 0) {
    return { offset: { x: 0, y: box.minY - margin }, dir: { x: 0, y: 1 } };
  }
  return pin1Edge(box, pin, margin);
}

function rectPoints(halfW: number, halfH: number): Point2D[] {
  return [
    { x: -halfW, y: -halfH },
    { x: halfW, y: -halfH },
    { x: halfW, y: halfH },
    { x: -halfW, y: halfH },
  ];
}

function minusShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const edge = negativeEdge(origin, part, fp, 1.3);
  const pts = rectPoints(0.8, 0.18);
  return {
    name: "Polarity −",
    geometry: { kind: "polygon", points: part ? pts : shiftPoints(pts, origin) },
    anchorOffset: part ? edge.offset : undefined,
  };
}

function cathodeShape(
  origin: Point2D,
  part?: ComponentInstance,
  fp?: EmbeddedFootprint,
): MarkShape {
  const edge = negativeEdge(origin, part, fp, 0.7);
  const horizontal = Math.abs(edge.dir.y) > Math.abs(edge.dir.x);
  const pts = horizontal ? rectPoints(1.1, 0.18) : rectPoints(0.18, 1.1);
  return {
    name: "Cathode",
    geometry: { kind: "polygon", points: part ? pts : shiftPoints(pts, origin) },
    anchorOffset: part ? edge.offset : undefined,
  };
}

function ringShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const halfDiag = Math.hypot((box.maxX - box.minX) / 2, (box.maxY - box.minY) / 2);
  const radius = part ? Math.max(2.5, Math.round((halfDiag + 0.8) * 4) / 4) : 4;
  const pts = circlePolygon({ x: 0, y: 0 }, radius);
  return {
    name: "Halo Ring",
    geometry: {
      kind: "polyline",
      points: part ? pts : shiftPoints(pts, origin),
      widthMm: 0.2,
      closed: true,
    },
    anchorOffset: part ? { x: 0, y: 0 } : undefined,
  };
}

function boltShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  const pts: Point2D[] = [
    { x: 0.2, y: 1.5 },
    { x: -0.9, y: -0.1 },
    { x: -0.05, y: -0.1 },
    { x: -0.35, y: -1.5 },
    { x: 0.9, y: 0.2 },
    { x: 0.05, y: 0.2 },
  ];
  return {
    name: "Power Bolt",
    geometry: { kind: "polygon", points: part ? pts : shiftPoints(pts, origin) },
    anchorOffset: part ? { x: 0, y: box.maxY + 2 } : undefined,
  };
}

function revShape(origin: Point2D, part?: ComponentInstance, fp?: EmbeddedFootprint): MarkShape {
  const box = fp?.courtyard ?? DEFAULT_COURTYARD;
  return {
    geometry: {
      kind: "text",
      text: "REV 1.0",
      x: part ? 0 : origin.x,
      y: part ? 0 : origin.y,
      fontSizeMm: 1.4,
      rotDeg: 0,
      pill: false,
    },
    anchorOffset: part ? { x: 0, y: box.minY - 1.6 } : undefined,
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
  dot: dotShape,
  polarity: polarityShape,
  minus: minusShape,
  cathode: cathodeShape,
  outline: outlineShape,
  ring: ringShape,
  arrow: arrowShape,
  bolt: boltShape,
  "dial-300": (origin, part, fp) => dialShape(DIAL_300, origin, part, fp),
  "dial-360": (origin, part, fp) => dialShape(DIAL_360, origin, part, fp),
  "fader-scale": faderShape,
  crosshair: crosshairShape,
  rev: revShape,
};

function rotateAbout(points: Point2D[], center: Point2D, deg: number): Point2D[] {
  return points.map((p) => {
    const rotated = rotatePoint({ x: p.x - center.x, y: p.y - center.y }, deg);
    return { x: center.x + rotated.x, y: center.y + rotated.y };
  });
}

function polygonCenter(points: Point2D[]): Point2D {
  const b = pointsBBox(points);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

export function rotateArtGeometry(g: ArtGeometry, deg: number): ArtGeometry {
  if (g.kind === "text" || g.kind === "linear-ruler") {
    return { ...g, rotDeg: (g.rotDeg + deg) % 360 };
  }
  if (g.kind === "radial-ticks") {
    return { ...g, startAngleDeg: g.startAngleDeg + deg, endAngleDeg: g.endAngleDeg + deg };
  }
  if (g.kind === "polygon") {
    const c = polygonCenter(g.points);
    return {
      ...g,
      points: rotateAbout(g.points, c, deg),
      holes: g.holes?.map((h) => rotateAbout(h, c, deg)),
    };
  }
  if (g.kind === "polyline") {
    return { ...g, points: rotateAbout(g.points, polygonCenter(g.points), deg) };
  }
  return g;
}

export function anchorSnapOffset(doc: BoardDocument, art: ArtItem, snap: AnchorSnap): Point2D {
  const part = doc.components.find((c) => c.id === art.anchorComponentId);
  const box = (part ? doc.footprints[part.footprintId]?.courtyard : undefined) ?? DEFAULT_COURTYARD;
  const pad = 1.4;
  const table: Record<AnchorSnap, Point2D> = {
    top: { x: 0, y: box.maxY + pad },
    bottom: { x: 0, y: box.minY - pad },
    left: { x: box.minX - pad, y: 0 },
    right: { x: box.maxX + pad, y: 0 },
    center: { x: 0, y: 0 },
  };
  return table[snap];
}

export function detachArtOps(doc: BoardDocument, art: ArtItem): BoardOp[] {
  if (!art.anchorComponentId) {
    return [];
  }
  const resolved = resolveAnchoredArt(doc, art);
  return [
    {
      op: "update-art",
      id: art.id,
      patch: {
        geometry: resolved.geometry,
        anchorComponentId: undefined,
        anchorOffset: undefined,
      },
    },
  ];
}

export function silkscreenMarkOps(kind: SilkscreenMarkKind, target: MarkTarget): BoardOp[] {
  const { doc, recipe, side, part, point, rotDeg = 0 } = target;
  const fp = part ? doc.footprints[part.footprintId] : undefined;
  const origin = point ?? (part ? { x: part.x, y: part.y } : boardCenter(doc));
  const shape = SHAPE_BUILDERS[kind](origin, part, fp);
  const geometry = rotDeg ? rotateArtGeometry(shape.geometry, rotDeg) : shape.geometry;
  const art: ArtItem = {
    id: crypto.randomUUID(),
    name: shape.name,
    side,
    finishRecipe: recipe,
    geometry,
    anchorComponentId: part?.id,
    anchorOffset: shape.anchorOffset,
    isolatedCopper: true,
  };
  return [{ op: "add-art", art }];
}
