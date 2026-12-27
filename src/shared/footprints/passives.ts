import type {
  BodyPrimitive3D,
  EmbeddedFootprint,
  FootprintGraphic,
  IpcDensity,
  Pad,
  Point2D,
} from "../../types.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_FILLETS,
  IPC_THT,
  SILK_BODY_OFFSET,
  SILK_PAD_CLEARANCE,
  SMD_LAYERS,
  type FilletGoals,
  type FootprintFamily,
  type FootprintParams,
  type Land,
  type LandFamily,
  type Range,
  type Size,
  assembleFootprint,
  boxAround,
  cutoutBox,
  cutoutCylinder,
  cylinder3d,
  box3d,
  densityOf,
  dualRowPads,
  flag,
  fmt,
  lineGraphic,
  mm,
  num,
  padBox,
  pick,
  rectGraphic,
  solveLand,
  text,
  thtLand,
  thtPad,
  toeDelta,
  tol,
  twoTerminalPads,
} from "./ipc7351.ts";

interface TwoTerminalPackage {
  span: Range;
  lead: Range;
  width: Range;
  body: Size;
  height: number;
}

interface LandPattern extends Land {
  courtyard?: Size;
}

export type PassivePackage =
  | TwoTerminalPackage
  | {
      body: Size;
      height: number;
      pattern: LandPattern | Record<IpcDensity, LandPattern>;
    };

export function passiveLand(
  pkg: PassivePackage,
  goals: FilletGoals,
  density: IpcDensity,
): LandPattern {
  if ("pattern" in pkg) {
    return "rowSpan" in pkg.pattern ? pkg.pattern : pkg.pattern[density];
  }
  return solveLand(pkg, goals);
}

type ChipSize = PassivePackage & {
  metric: string;
  lands: LandFamily;
};

const CHIP_SIZES: Record<string, ChipSize> = {
  "01005": {
    metric: "0402",
    lands: "chip-small",
    pattern: {
      L: { length: 0.12, width: 0.2, rowSpan: 0.32 },
      N: { length: 0.15, width: 0.22, rowSpan: 0.33 },
      M: { length: 0.18, width: 0.23, rowSpan: 0.34 },
    },
    body: { w: 0.4, h: 0.2 },
    height: 0.13,
  },
  "0201": {
    metric: "0603",
    lands: "chip-small",
    span: tol(0.6, 0.03),
    lead: tol(0.15, 0.05),
    width: tol(0.3, 0.03),
    body: { w: 0.6, h: 0.3 },
    height: 0.26,
  },
  "0402": {
    metric: "1005",
    lands: "chip-small",
    span: tol(1, 0.05),
    lead: tol(0.25, 0.1),
    width: tol(0.5, 0.05),
    body: { w: 1, h: 0.5 },
    height: 0.35,
  },
  "0603": {
    metric: "1608",
    lands: "chip",
    span: tol(1.6, 0.1),
    lead: tol(0.3, 0.2),
    width: tol(0.8, 0.1),
    body: { w: 1.6, h: 0.8 },
    height: 0.45,
  },
  "0805": {
    metric: "2012",
    lands: "chip",
    span: tol(2, 0.1),
    lead: tol(0.4, 0.2),
    width: tol(1.25, 0.1),
    body: { w: 2, h: 1.25 },
    height: 0.6,
  },
  "1206": {
    metric: "3216",
    lands: "chip",
    span: tol(3.2, 0.2),
    lead: tol(0.5, 0.25),
    width: tol(1.6, 0.15),
    body: { w: 3.2, h: 1.6 },
    height: 0.6,
  },
  "1210": {
    metric: "3225",
    lands: "chip",
    span: tol(3.2, 0.2),
    lead: tol(0.5, 0.25),
    width: tol(2.5, 0.2),
    body: { w: 3.2, h: 2.5 },
    height: 0.6,
  },
  "2010": {
    metric: "5025",
    lands: "chip",
    span: tol(5, 0.2),
    lead: tol(0.6, 0.25),
    width: tol(2.5, 0.2),
    body: { w: 5, h: 2.5 },
    height: 0.6,
  },
  "2512": {
    metric: "6332",
    lands: "chip",
    span: tol(6.3, 0.2),
    lead: tol(0.6, 0.25),
    width: tol(3.2, 0.2),
    body: { w: 6.3, h: 3.2 },
    height: 0.6,
  },
};

export interface TwoTerminalSpec {
  name: string;
  family: string;
  packageKey: string;
  density: IpcDensity;
  pkg: PassivePackage;
  goals: FilletGoals;
  color: string;
  polarized: boolean;
}

export function twoTerminalFootprint(spec: TwoTerminalSpec): EmbeddedFootprint {
  const land = passiveLand(spec.pkg, spec.goals, spec.density);
  return assembleFootprint({
    name: spec.name,
    family: spec.family,
    packageKey: spec.packageKey,
    mount: "smd",
    density: spec.density,
    pads: twoTerminalPads(land, "pattern" in spec.pkg ? "rect" : "roundrect"),
    body: { size: spec.pkg.body, height: spec.pkg.height, color: spec.color },
    ...(land.courtyard
      ? { courtyardSize: land.courtyard }
      : { courtyardExcess: spec.goals.courtyard }),
    pin1Mark: spec.polarized,
  });
}

function generateChip(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const pkg = pick(CHIP_SIZES, size);
  const density = densityOf(params);
  return twoTerminalFootprint({
    name: `CHIP_${size}_${pkg.metric}Metric_${density}`,
    family: "chip",
    packageKey: `chip-${size}`,
    density,
    pkg,
    goals: IPC_FILLETS[pkg.lands][density],
    color: COLORS.ceramic,
    polarized: false,
  });
}

type ChipArray = {
  pitch: number;
  body: Size;
  height: number;
} & ((TwoTerminalPackage & { perSide: number }) | { pattern: () => Pad[] });

function exb28vPads(): Pad[] {
  const row = [
    [0.8875, 0.525],
    [0.25, 0.25],
    [-0.25, 0.25],
    [-0.8875, 0.525],
  ] as const;
  return [...row, ...row.toReversed()].map(([y, heightMm], index) => ({
    number: String(index + 1),
    x: index < row.length ? -0.45 : 0.45,
    y,
    widthMm: 0.5,
    heightMm,
    rotDeg: 0,
    mount: "smd",
    shape: "rect",
    layers: SMD_LAYERS,
  }));
}

const CHIP_ARRAYS: Record<string, ChipArray> = {
  "0402x2": {
    perSide: 2,
    pitch: 0.65,
    span: tol(1, 0.05),
    lead: tol(0.2, 0.1),
    width: tol(0.3, 0.05),
    body: { w: 1, h: 1 },
    height: 0.35,
  },
  "0402x4": {
    pitch: 0.5,
    pattern: exb28vPads,
    body: { w: 1, h: 2 },
    height: 0.35,
  },
  "0603x2": {
    perSide: 2,
    pitch: 0.8,
    span: tol(1.6, 0.1),
    lead: tol(0.3, 0.15),
    width: tol(0.4, 0.1),
    body: { w: 1.6, h: 1.6 },
    height: 0.45,
  },
  "0603x4": {
    perSide: 4,
    pitch: 0.8,
    span: tol(1.6, 0.1),
    lead: tol(0.3, 0.15),
    width: tol(0.4, 0.1),
    body: { w: 1.6, h: 3.2 },
    height: 0.45,
  },
};

function generateChipArray(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const pkg = pick(CHIP_ARRAYS, size);
  const density = densityOf(params);
  const goals = IPC_FILLETS.chip[density];
  return assembleFootprint({
    name: `CHIP-ARRAY_${size}_P${fmt(pkg.pitch)}mm_${density}`,
    family: "chip-array",
    packageKey: `chip-array-${size}`,
    mount: "smd",
    density,
    pads:
      "pattern" in pkg
        ? pkg.pattern()
        : dualRowPads(pkg.perSide * 2, pkg.pitch, solveLand(pkg, goals)),
    body: { size: pkg.body, height: pkg.height, color: COLORS.body },
    courtyardExcess: goals.courtyard,
    pin1Mark: true,
  });
}

interface TantalumCase {
  eia: string;
  body: Size;
  height: number;
  pattern: Record<IpcDensity, LandPattern>;
}

const T491_7343: Record<IpcDensity, LandPattern> = {
  L: { length: 1.99, width: 2.33, rowSpan: 6.02, courtyard: { w: 8.26, h: 4.84 } },
  N: { length: 2.37, width: 2.43, rowSpan: 6.24, courtyard: { w: 9.12, h: 5.1 } },
  M: { length: 2.77, width: 2.55, rowSpan: 6.44, courtyard: { w: 10.22, h: 5.6 } },
};

const TANTALUM_CASES: Record<string, TantalumCase> = {
  A: {
    eia: "3216-18",
    pattern: {
      L: { length: 1.42, width: 1.13, rowSpan: 2.4, courtyard: { w: 4.06, h: 2.04 } },
      N: { length: 1.8, width: 1.23, rowSpan: 2.62, courtyard: { w: 4.92, h: 2.3 } },
      M: { length: 2.2, width: 1.35, rowSpan: 2.82, courtyard: { w: 6.02, h: 2.8 } },
    },
    body: { w: 3.2, h: 1.6 },
    height: 1.8,
  },
  B: {
    eia: "3528-21",
    pattern: {
      L: { length: 1.42, width: 2.13, rowSpan: 2.7, courtyard: { w: 4.36, h: 3.24 } },
      N: { length: 1.8, width: 2.23, rowSpan: 2.92, courtyard: { w: 5.22, h: 3.5 } },
      M: { length: 2.21, width: 2.35, rowSpan: 3.13, courtyard: { w: 6.32, h: 4 } },
    },
    body: { w: 3.5, h: 2.8 },
    height: 2.1,
  },
  C: {
    eia: "6032-28",
    pattern: {
      L: { length: 1.99, width: 2.13, rowSpan: 4.72, courtyard: { w: 6.96, h: 3.74 } },
      N: { length: 2.37, width: 2.23, rowSpan: 4.94, courtyard: { w: 7.82, h: 4 } },
      M: { length: 2.77, width: 2.35, rowSpan: 5.14, courtyard: { w: 8.92, h: 4.5 } },
    },
    body: { w: 6, h: 3.2 },
    height: 2.8,
  },
  D: {
    eia: "7343-31",
    pattern: T491_7343,
    body: { w: 7.3, h: 4.3 },
    height: 3.1,
  },
  E: {
    eia: "7343-43",
    pattern: T491_7343,
    body: { w: 7.3, h: 4.3 },
    height: 4.3,
  },
};

function generateTantalum(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "case");
  const pkg = pick(TANTALUM_CASES, size);
  const density = densityOf(params);
  return twoTerminalFootprint({
    name: `TANTALUM_${size}_EIA-${pkg.eia}_${density}`,
    family: "tantalum",
    packageKey: `tantalum-${size}`,
    density,
    pkg,
    goals: IPC_FILLETS.molded[density],
    color: COLORS.tantalum,
    polarized: true,
  });
}

interface CanSize {
  diameter: number;
  height: number;
  padCenter: number;
  pad: Size;
}

const SMD_CANS: Record<string, CanSize> = {
  "4x5.4": { diameter: 4, height: 5.4, padCenter: 1.8, pad: { w: 2.6, h: 1.6 } },
  "5x5.4": { diameter: 5, height: 5.4, padCenter: 2.2, pad: { w: 3, h: 1.6 } },
  "6.3x5.4": { diameter: 6.3, height: 5.4, padCenter: 2.7, pad: { w: 3.5, h: 1.6 } },
  "6.3x7.7": { diameter: 6.3, height: 7.7, padCenter: 2.7, pad: { w: 3.5, h: 1.6 } },
  "8x10": { diameter: 8, height: 10, padCenter: 3.35, pad: { w: 4.2, h: 2.2 } },
  "10x10": { diameter: 10, height: 10, padCenter: 4.2, pad: { w: 4.4, h: 2.5 } },
};

function canPrimitives(can: CanSize): BodyPrimitive3D[] {
  const base = can.diameter + 0.3;
  return [
    box3d({
      at: { x: 0, y: 0 },
      z: 0,
      size: { w: base, h: base },
      dz: 0.5,
      color: COLORS.body,
      name: "base-plate",
    }),
    cylinder3d({
      at: { x: 0, y: 0 },
      z: 0.5,
      radius: can.diameter / 2,
      height: can.height - 0.5,
      axis: "z",
      color: COLORS.aluminium,
      name: "can",
    }),
  ];
}

function generateSmdCan(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const can = pick(SMD_CANS, size);
  const density = densityOf(params);
  const grow = toeDelta("molded", density);
  const land = { length: can.pad.w + grow, width: can.pad.h, rowSpan: 2 * can.padCenter + grow };
  const base = can.diameter + 0.3;
  return assembleFootprint({
    name: `CP_Elec_${size}_${density}`,
    family: "smd-electrolytic",
    packageKey: `cp-elec-${size}`,
    mount: "smd",
    density,
    pads: twoTerminalPads(land, "rect"),
    body: { size: { w: base, h: base }, height: can.height, color: COLORS.aluminium },
    courtyardExcess: IPC_FILLETS.molded[density].courtyard,
    pin1Mark: true,
    detailed: canPrimitives(can),
  });
}

const MOLDED_INDUCTORS: Record<string, PassivePackage> = {
  "2520": {
    pattern: { length: 0.9, width: 2.2, rowSpan: 1.9 },
    body: { w: 2.5, h: 2 },
    height: 1.2,
  },
  "3225": {
    pattern: { length: 0.9, width: 2.7, rowSpan: 2.5 },
    body: { w: 3.2, h: 2.5 },
    height: 2,
  },
  "4040": {
    pattern: { length: 0.96, width: 3.4, rowSpan: 2.37 },
    body: { w: 4, h: 4 },
    height: 2.1,
  },
  "5050": {
    span: tol(5, 0.2),
    lead: tol(1.2, 0.2),
    width: tol(4, 0.2),
    body: { w: 5, h: 5 },
    height: 3,
  },
  "6060": {
    span: tol(6, 0.2),
    lead: tol(1.5, 0.2),
    width: tol(5, 0.2),
    body: { w: 6, h: 6 },
    height: 3.5,
  },
};

function generateMoldedInductor(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const density = densityOf(params);
  return twoTerminalFootprint({
    name: `L_Molded_${size}_${density}`,
    family: "molded-inductor",
    packageKey: `inductor-${size}`,
    density,
    pkg: pick(MOLDED_INDUCTORS, size),
    goals: IPC_FILLETS.molded[density],
    color: COLORS.body,
    polarized: false,
  });
}

const LED_SIZES = ["0402", "0603", "0805", "1206"];

interface ReverseLed {
  size: string;
  aperture: Size;
  pad: Size;
  padX: number;
}

/** Wide enough to rout and light, with the pads clear of the cut on every fab profile. */
const REVERSE_LEDS: Record<string, ReverseLed> = {
  "0805-reverse": {
    size: "0805",
    aperture: { w: 0.8, h: 1.6 },
    pad: { w: 0.8, h: 1.3 },
    padX: 1.2,
  },
  "1206-reverse": {
    size: "1206",
    aperture: { w: 1.5, h: 2.2 },
    pad: { w: 1, h: 1.75 },
    padX: 1.65,
  },
};

function lightWindow(z: number, dz: number, size: Size): BodyPrimitive3D {
  return cutoutBox({ at: { x: 0, y: 0 }, z, size, dz, name: "led-light-window" });
}

function reverseMountExtras({ aperture: size }: ReverseLed): FootprintGraphic[] {
  const aperture = boxAround({ x: 0, y: 0 }, size);
  return [
    rectGraphic("Edge.Cuts", aperture, 0.1),
    {
      layer: "F.CrtYd",
      kind: "text",
      text: "APERTURE",
      center: { x: 0, y: mm(aperture.maxY + 0.6) },
      fontSizeMm: 0.5,
      widthMm: 0.08,
    },
  ];
}

function generateSmdLed(params: FootprintParams): EmbeddedFootprint {
  const option = text(params, "size");
  const reverse = REVERSE_LEDS[option];
  const size = reverse?.size ?? option;
  const chip = pick(CHIP_SIZES, size);
  const density = densityOf(params);
  const goals = IPC_FILLETS[chip.lands][density];
  const land = reverse
    ? { rowSpan: 2 * reverse.padX, length: reverse.pad.w, width: reverse.pad.h }
    : passiveLand(chip, goals, density);
  const pads = twoTerminalPads(land);
  const window = { w: chip.body.w, h: chip.body.h };
  return assembleFootprint({
    name: `LED_${size}${reverse ? "_Reverse" : ""}_${density}`,
    family: "smd-led",
    packageKey: `led-${size}`,
    mount: "smd",
    density,
    pads,
    body: { size: chip.body, height: chip.height, standoff: reverse ? -0.6 : 0, color: COLORS.led },
    courtyardExcess: goals.courtyard,
    pin1Mark: true,
    graphics: reverse ? reverseMountExtras(reverse) : [],
    cutoutTools: [reverse ? lightWindow(-12, 10, window) : lightWindow(chip.height, 10, window)],
  });
}

const AXIAL_BEND = 0.8;

interface AxialShape {
  pitch: number;
  length: number;
  diameter: number;
}

function axialHorizontal(shape: AxialShape): BodyPrimitive3D[] {
  if (shape.pitch < shape.length + 2 * AXIAL_BEND) {
    throw new Error("axial pitch is shorter than body plus lead bends");
  }
  return [
    cylinder3d({
      at: { x: -shape.length / 2, y: 0 },
      z: shape.diameter / 2,
      radius: shape.diameter / 2,
      height: shape.length,
      axis: "x",
      color: COLORS.ceramic,
      name: "body",
    }),
  ];
}

function axialVertical(shape: AxialShape): BodyPrimitive3D[] {
  if (shape.pitch < shape.diameter / 2 + 0.5) {
    throw new Error("axial pitch is too short for a vertical body");
  }
  const left = { x: -shape.pitch / 2, y: 0 };
  return [
    cylinder3d({
      at: left,
      z: 0.5,
      radius: shape.diameter / 2,
      height: shape.length,
      axis: "z",
      color: COLORS.ceramic,
      name: "body",
    }),
    cylinder3d({
      at: left,
      z: shape.length + 1,
      radius: 0.3,
      height: shape.pitch,
      axis: "x",
      color: COLORS.metal,
      name: "lead-bend",
    }),
  ];
}

function thtPair(pitch: number, lead: number, density: IpcDensity, polarized: boolean): Pad[] {
  const land = thtLand(lead, density);
  const size = { w: land.pad, h: land.pad };
  return [
    thtPad({
      number: "1",
      at: { x: -pitch / 2, y: 0 },
      size,
      drill: land.drill,
      shape: polarized ? "rect" : "circle",
    }),
    thtPad({ number: "2", at: { x: pitch / 2, y: 0 }, size, drill: land.drill }),
  ];
}

function axialCathodeBand(
  shape: AxialShape,
  pads: Pad[],
  polarized: boolean,
  vertical: boolean,
): FootprintGraphic[] {
  if (!polarized || vertical) {
    return [];
  }
  const [pad1] = pads;
  const x = -shape.length * 0.3;
  if (!pad1 || x <= padBox(pad1).maxX + SILK_PAD_CLEARANCE) {
    return [];
  }
  const halfY = shape.diameter / 2 + SILK_BODY_OFFSET;
  return [lineGraphic("F.SilkS", { x, y: -halfY }, { x, y: halfY })];
}

function generateAxial(params: FootprintParams): EmbeddedFootprint {
  const shape = {
    pitch: num(params, "pitch"),
    length: num(params, "bodyLength"),
    diameter: num(params, "bodyDiameter"),
  };
  const vertical = text(params, "orientation") === "vertical";
  const density = densityOf(params);
  const polarized = flag(params, "polarized");
  const pads = thtPair(shape.pitch, num(params, "leadDiameter"), density, polarized);
  const bodyAt: Point2D = vertical ? { x: -shape.pitch / 2, y: 0 } : { x: 0, y: 0 };
  const top: Size = vertical
    ? { w: shape.diameter, h: shape.diameter }
    : { w: shape.length, h: shape.diameter };
  return assembleFootprint({
    name: `Axial_L${fmt(shape.length)}mm_D${fmt(shape.diameter)}mm_P${fmt(shape.pitch)}mm_${vertical ? "Vertical" : "Horizontal"}_${density}`,
    family: "axial",
    packageKey: polarized ? "axial-diode" : "axial",
    mount: "tht",
    density,
    pads,
    body: {
      size: top,
      height: vertical ? shape.length : shape.diameter,
      at: bodyAt,
      round: vertical,
      color: COLORS.ceramic,
    },
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: polarized,
    graphics: axialCathodeBand(shape, pads, polarized, vertical),
    detailed: vertical ? axialVertical(shape) : axialHorizontal(shape),
  });
}

function plusMark(at: Point2D): FootprintGraphic[] {
  return [
    lineGraphic("F.SilkS", { x: at.x - 0.4, y: at.y }, { x: at.x + 0.4, y: at.y }),
    lineGraphic("F.SilkS", { x: at.x, y: at.y - 0.4 }, { x: at.x, y: at.y + 0.4 }),
  ];
}

function ceramicDisc(diameter: number, height: number): BodyPrimitive3D[] {
  return [
    cylinder3d({
      at: { x: 0, y: -1.25 },
      z: height - diameter / 2,
      radius: diameter / 2,
      height: 2.5,
      axis: "y",
      color: COLORS.tantalum,
      name: "body",
    }),
  ];
}

function generateRadial(params: FootprintParams): EmbeddedFootprint {
  const pitch = num(params, "pitch");
  const diameter = num(params, "diameter");
  const height = num(params, "height");
  const electrolytic = text(params, "style") === "electrolytic";
  const density = densityOf(params);
  const top: Size = electrolytic ? { w: diameter, h: diameter } : { w: diameter, h: 2.5 };
  return assembleFootprint({
    name: `C_Radial_${electrolytic ? "Elec" : "Disc"}_D${fmt(diameter)}mm_H${fmt(height)}mm_P${fmt(pitch)}mm_${density}`,
    family: "radial-cap",
    packageKey: electrolytic ? "cp-radial" : "c-disc",
    mount: "tht",
    density,
    pads: thtPair(pitch, num(params, "leadDiameter"), density, electrolytic),
    body: {
      size: top,
      height,
      standoff: electrolytic ? 0.5 : 1.5,
      round: electrolytic,
      color: electrolytic ? COLORS.body : COLORS.tantalum,
    },
    courtyardExcess: IPC_THT[density].courtyard,
    graphics: electrolytic ? plusMark({ x: -pitch / 2, y: diameter / 4 }) : [],
    detailed: electrolytic ? undefined : ceramicDisc(diameter, height),
  });
}

interface ThtLedSize {
  diameter: number;
  flange: number;
  length: number;
}

const THT_LEDS: Record<string, ThtLedSize> = {
  "3mm": { diameter: 3, flange: 3.8, length: 5.3 },
  "5mm": { diameter: 5, flange: 5.8, length: 8.6 },
};

const RA_LED_OFFSET = 2;

function verticalLed(led: ThtLedSize): BodyPrimitive3D[] {
  return [
    cylinder3d({
      at: { x: 0, y: 0 },
      z: 0,
      radius: led.flange / 2,
      height: 1,
      axis: "z",
      color: COLORS.led,
      name: "flange",
    }),
    cylinder3d({
      at: { x: 0, y: 0 },
      z: 1,
      radius: led.diameter / 2,
      height: led.length - 1,
      axis: "z",
      color: COLORS.led,
      name: "lens",
    }),
  ];
}

function rightAngleLed(led: ThtLedSize): BodyPrimitive3D[] {
  const zc = led.flange / 2 + 0.5;
  return [
    cylinder3d({
      at: { x: 0, y: -RA_LED_OFFSET - 1 },
      z: zc,
      radius: led.flange / 2,
      height: 1,
      axis: "y",
      color: COLORS.led,
      name: "flange",
    }),
    cylinder3d({
      at: { x: 0, y: -RA_LED_OFFSET - led.length },
      z: zc,
      radius: led.diameter / 2,
      height: led.length - 1,
      axis: "y",
      color: COLORS.led,
      name: "lens",
    }),
  ];
}

function ledCutout(led: ThtLedSize, rightAngle: boolean): BodyPrimitive3D {
  if (rightAngle) {
    return cutoutCylinder({
      at: { x: 0, y: -RA_LED_OFFSET - led.length - 20 },
      z: led.flange / 2 + 0.5,
      radius: led.diameter / 2,
      height: 20,
      axis: "y",
      name: "led-lens",
    });
  }
  return cutoutCylinder({
    at: { x: 0, y: 0 },
    z: led.length,
    radius: led.diameter / 2,
    height: 20,
    axis: "z",
    name: "led-lens",
  });
}

function generateThtLed(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const led = pick(THT_LEDS, size);
  const rightAngle = text(params, "orientation") === "right-angle";
  const density = densityOf(params);
  const raBody = {
    size: { w: led.flange, h: led.length },
    height: led.flange + 0.5,
    at: { x: 0, y: -RA_LED_OFFSET - led.length / 2 },
    color: COLORS.led,
  };
  return assembleFootprint({
    name: `LED_THT_${size}_${rightAngle ? "RightAngle" : "Vertical"}_${density}`,
    family: "tht-led",
    packageKey: `led-tht-${size}`,
    mount: "tht",
    density,
    pads: thtPair(2.54, 0.5, density, true),
    pin1Mark: true,
    body: rightAngle
      ? raBody
      : {
          size: { w: led.flange, h: led.flange },
          height: led.length,
          round: true,
          color: COLORS.led,
        },
    courtyardExcess: IPC_THT[density].courtyard,
    detailed: rightAngle ? rightAngleLed(led) : verticalLed(led),
    cutoutTools: [ledCutout(led, rightAngle)],
  });
}

const keysOf = (table: Record<string, unknown>): string[] => Object.keys(table);

export const PASSIVE_FAMILIES: FootprintFamily[] = [
  {
    id: "chip",
    label: "Chip resistor / capacitor / inductor",
    group: "smd-passives",
    mount: "smd",
    keywords: ["resistor", "capacitor", "inductor", "ferrite", "fuse", "passive", "r", "c", "l"],
    params: [
      { key: "size", kind: "enum", default: "0603", options: keysOf(CHIP_SIZES) },
      DENSITY_PARAM,
    ],
    generate: generateChip,
  },
  {
    id: "chip-array",
    label: "Chip resistor / capacitor array",
    group: "smd-passives",
    mount: "smd",
    keywords: ["array", "network", "convex", "resistor", "capacitor"],
    params: [
      { key: "size", kind: "enum", default: "0603x4", options: keysOf(CHIP_ARRAYS) },
      DENSITY_PARAM,
    ],
    generate: generateChipArray,
  },
  {
    id: "tantalum",
    label: "Tantalum capacitor",
    group: "smd-passives",
    mount: "smd",
    keywords: ["tantalum", "polymer", "capacitor", "eia", "polarized"],
    params: [
      { key: "case", kind: "enum", default: "B", options: keysOf(TANTALUM_CASES) },
      DENSITY_PARAM,
    ],
    generate: generateTantalum,
  },
  {
    id: "smd-electrolytic",
    label: "SMD aluminium electrolytic can",
    group: "smd-passives",
    mount: "smd",
    keywords: ["electrolytic", "can", "capacitor", "polarized", "cp"],
    params: [
      { key: "size", kind: "enum", default: "6.3x5.4", options: keysOf(SMD_CANS) },
      DENSITY_PARAM,
    ],
    generate: generateSmdCan,
  },
  {
    id: "molded-inductor",
    label: "Molded power inductor",
    group: "smd-passives",
    mount: "smd",
    keywords: ["inductor", "power", "molded", "shielded", "choke"],
    params: [
      { key: "size", kind: "enum", default: "4040", options: keysOf(MOLDED_INDUCTORS) },
      DENSITY_PARAM,
    ],
    generate: generateMoldedInductor,
  },
  {
    id: "smd-led",
    label: "SMD chip LED (top or reverse mount)",
    group: "smd-passives",
    mount: "smd",
    keywords: ["led", "diode", "reverse", "light", "indicator"],
    params: [
      {
        key: "size",
        kind: "enum",
        default: "0603",
        options: [...LED_SIZES, ...keysOf(REVERSE_LEDS)],
      },
      DENSITY_PARAM,
    ],
    generate: generateSmdLed,
  },
  {
    id: "axial",
    label: "Axial resistor / diode",
    group: "tht-passives",
    mount: "tht",
    keywords: ["axial", "resistor", "diode", "tht", "do-35", "do-41"],
    params: [
      { key: "pitch", kind: "number", default: 10.16, min: 2.54, max: 15.24 },
      {
        key: "orientation",
        kind: "enum",
        default: "horizontal",
        options: ["horizontal", "vertical"],
      },
      { key: "bodyLength", kind: "number", default: 6.3, min: 1, max: 30 },
      { key: "bodyDiameter", kind: "number", default: 2.5, min: 0.8, max: 10 },
      { key: "leadDiameter", kind: "number", default: 0.6, min: 0.3, max: 1.6 },
      { key: "polarized", kind: "boolean", default: false },
      DENSITY_PARAM,
    ],
    generate: generateAxial,
  },
  {
    id: "radial-cap",
    label: "Radial ceramic / electrolytic capacitor",
    group: "tht-passives",
    mount: "tht",
    keywords: ["radial", "capacitor", "electrolytic", "ceramic", "disc", "tht"],
    params: [
      { key: "style", kind: "enum", default: "electrolytic", options: ["electrolytic", "ceramic"] },
      { key: "pitch", kind: "number", default: 2.5, min: 2, max: 7.5 },
      { key: "diameter", kind: "number", default: 6.3, min: 3, max: 18 },
      { key: "height", kind: "number", default: 11, min: 3, max: 40 },
      { key: "leadDiameter", kind: "number", default: 0.5, min: 0.3, max: 1 },
      DENSITY_PARAM,
    ],
    generate: generateRadial,
  },
  {
    id: "tht-led",
    label: "Through-hole LED",
    group: "tht-passives",
    mount: "tht",
    keywords: ["led", "3mm", "5mm", "right-angle", "indicator", "tht"],
    params: [
      { key: "size", kind: "enum", default: "3mm", options: keysOf(THT_LEDS) },
      {
        key: "orientation",
        kind: "enum",
        default: "vertical",
        options: ["vertical", "right-angle"],
      },
      DENSITY_PARAM,
    ],
    generate: generateThtLed,
  },
];
