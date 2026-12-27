import type {
  BodyPrimitive3D,
  EmbeddedFootprint,
  FootprintGraphic,
  IpcDensity,
} from "../../types.ts";
import { type Shroud, mouthCutout, shroudModel } from "./connector-shroud.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_THT,
  SILK_BODY_OFFSET,
  SILK_WIDTH,
  type FootprintFamily,
  type FootprintParams,
  type Size,
  assembleFootprint,
  box3d,
  centered,
  cutoutBox,
  cutoutCylinder,
  cylinder3d,
  densityOf,
  enumNumber,
  fmt,
  npthPad,
  num,
  pick,
  pin1Dot,
  text,
  thtLand,
  thtPad,
} from "./ipc7351.ts";

const XT30_YELLOW = "#f2c229";
const XT30_PITCH = 5;
const XT30_DRILL = 1.8;
const XT30_PAD: Size = { w: 3.8, h: 3.8 };
const UPB_BODY: Size = { w: 10.2, h: 5.6 };

function xt30Shroud(vertical: boolean, male: boolean): Shroud {
  const base = { wall: 0.8, color: XT30_YELLOW };
  if (vertical) {
    return { ...base, at: { x: 0, y: 0 }, size: UPB_BODY, height: male ? 10.7 : 9.4, mouth: "top" };
  }
  const length = male ? 13.95 : 14.9;
  const front = male ? 13.05 : 14;
  return {
    ...base,
    at: { x: 0, y: length / 2 - front },
    size: { w: 13.3, h: length },
    height: 5.15,
    mouth: "front",
  };
}

function xt30Keys(s: Shroud, keySide: number): BodyPrimitive3D[] {
  const x = keySide * (s.size.w / 2 - s.wall - 0.5);
  return [-1, 1].map((sign, i) => {
    const name = `d-key-${i + 1}`;
    if (s.mouth === "top") {
      const at = { x, y: sign * (s.size.h / 2 - s.wall - 0.5) };
      const size = { w: 1.6, h: 0.9 };
      return box3d({ at, z: 0, size, dz: s.height, rotDeg: -sign * 45, color: s.color, name });
    }
    const at = { x, y: s.at.y };
    const size = { w: 1, h: s.size.h - s.wall };
    const z = sign < 0 ? s.wall : s.height - s.wall - 1;
    return box3d({ at, z, size, dz: 1, color: s.color, name });
  });
}

function xt30Legend(shroud: Shroud, keySide: number): FootprintGraphic[] {
  const x = shroud.size.w / 2 + SILK_BODY_OFFSET;
  const dot = pin1Dot({ x: -keySide * (x + 0.3), y: 0 });
  if (shroud.mouth === "front") {
    return [dot];
  }
  const y = UPB_BODY.h / 2 + SILK_BODY_OFFSET;
  const bevel = UPB_BODY.h / 4;
  const points = [
    { x: -x, y: -y },
    { x: x - bevel, y: -y },
    { x, y: bevel - y },
    { x, y: y - bevel },
    { x: x - bevel, y },
    { x: -x, y },
  ];
  return [{ layer: "F.SilkS", kind: "polygon", points, widthMm: SILK_WIDTH }, dot];
}

function xt30Pads(xs: number[], vertical: boolean, male: boolean) {
  const pads = xs.map((x, i) =>
    thtPad({ number: String(i + 1), at: { x, y: 0 }, size: XT30_PAD, drill: XT30_DRILL }),
  );
  if (vertical) {
    return pads;
  }
  const y = male ? -10 : -5;
  return [...pads, ...centered(2, 11).map((x) => npthPad({ at: { x, y }, drill: 1.1 }))];
}

function xt30Name(vertical: boolean, male: boolean) {
  const series = vertical ? "XT30UPB" : "XT30PW";
  return `${series}-${male ? "M" : "F"}`;
}

function generateXt30(params: FootprintParams): EmbeddedFootprint {
  const vertical = text(params, "style") === "vertical";
  const male = text(params, "gender") === "male";
  const shroud = xt30Shroud(vertical, male);
  const keySide = !vertical && male ? -1 : 1;
  const xs = centered(2, XT30_PITCH).map((x) => keySide * x);
  const part = xt30Name(vertical, male);
  const malePin = vertical ? 2.15 : 2;
  const pin = male ? malePin : 3;
  const shell = { pin, pinColor: COLORS.gold, round: true, latch: false };
  return assembleFootprint({
    name: `Amass_${part}_${vertical ? "Vertical" : "Horizontal"}`,
    family: "amass-xt30u",
    packageKey: `amass-${part.toLowerCase()}`,
    mount: "tht",
    pads: xt30Pads(xs, vertical, male),
    body: { size: shroud.size, at: shroud.at, height: shroud.height, color: XT30_YELLOW },
    detailed: [...shroudModel({ ...shell, shroud, xs }), ...xt30Keys(shroud, keySide)],
    thtLead: { lengthMm: 3, diameterMm: vertical && !male ? undefined : 1.6 },
    courtyardExcess: 0.25,
    silk: !vertical,
    graphics: xt30Legend(shroud, keySide),
    cutoutTools: [mouthCutout(shroud, "xt30-plug")],
  });
}

interface TerminalBody {
  lead: number;
  depth: number;
  height: number;
}

const SCREW_PITCHES: Record<string, TerminalBody> = {
  "2.54": { lead: 0.8, depth: 6.5, height: 8.5 },
  "3.5": { lead: 1, depth: 7, height: 8.5 },
  "3.81": { lead: 1, depth: 7.2, height: 8.7 },
  "5.0": { lead: 1.1, depth: 7.5, height: 10 },
  "5.08": { lead: 1.1, depth: 7.5, height: 10 },
};

const COMPACT_TERMINAL: TerminalBody = { lead: 0.8, depth: 6, height: 7 };
const COMPACT_DRILL = 1;
const COMPACT_PAD = 1.8;

const TERMINAL_COLORS: Record<string, string> = {
  green: "#2f8a4c",
  blue: "#2a5ea8",
  grey: "#3b3f44",
};

const TERMINAL_Y = -0.5;
const SCREW_Y = 0;
const SLOT_COLOR = "#16181b";

interface TerminalPlan {
  family: string;
  name: string;
  pins: number;
  pitch: number;
  drill: number;
  pad: number;
  body: TerminalBody;
  color: string;
  density?: IpcDensity;
  courtyard: number;
}

const terminalFront = (plan: TerminalPlan): number => TERMINAL_Y - plan.body.depth / 2;

/** Slotted screw head standing just proud of the housing top. */
function screwHead(plan: TerminalPlan, x: number, n: number): BodyPrimitive3D[] {
  const top = plan.body.height;
  const radius = plan.pitch * 0.32;
  const at = { x, y: SCREW_Y };
  return [
    cylinder3d({
      at,
      z: top - 0.8,
      radius,
      height: 0.85,
      axis: "z",
      color: COLORS.metal,
      name: `screw-${n}`,
    }),
    box3d({
      at,
      z: top,
      size: { w: radius * 1.8, h: radius * 0.35 },
      dz: 0.1,
      color: SLOT_COLOR,
      name: `screw-slot-${n}`,
    }),
  ];
}

/** Rising-cage clamp framing the dark wire opening on the front face. */
function wireEntry(plan: TerminalPlan, x: number, n: number): BodyPrimitive3D[] {
  const front = terminalFront(plan);
  const entry = { w: plan.pitch * 0.55, h: plan.body.height * 0.3 };
  return [
    box3d({
      at: { x, y: front },
      z: 1,
      size: { w: entry.w + 0.3, h: 0.1 },
      dz: entry.h + 0.3,
      color: COLORS.metal,
      name: `cage-${n}`,
    }),
    box3d({
      at: { x, y: front - 0.03 },
      z: 1.15,
      size: { w: entry.w, h: 0.1 },
      dz: entry.h,
      color: SLOT_COLOR,
      name: `wire-entry-${n}`,
    }),
  ];
}

function screwCutouts(plan: TerminalPlan, xs: number[]): BodyPrimitive3D[] {
  const wire = { w: plan.pins * plan.pitch, h: 20 };
  return [
    ...xs.map((x, i) =>
      cutoutCylinder({
        at: { x, y: SCREW_Y },
        z: plan.body.height,
        radius: 1.5,
        height: 20,
        axis: "z",
        name: `screwdriver-${i + 1}`,
      }),
    ),
    cutoutBox({
      at: { x: 0, y: terminalFront(plan) - 10 },
      z: 1,
      size: wire,
      dz: 4,
      name: "wire-entry",
    }),
  ];
}

function terminalFootprint(plan: TerminalPlan): EmbeddedFootprint {
  const xs = centered(plan.pins, plan.pitch);
  const size = { w: plan.pad, h: plan.pad };
  const housing = { w: plan.pins * plan.pitch, h: plan.body.depth };
  const at = { x: 0, y: TERMINAL_Y };
  const dz = plan.body.height;
  return assembleFootprint({
    name: plan.name,
    family: plan.family,
    packageKey: `${plan.family}-${plan.pins}-${fmt(plan.pitch)}`,
    mount: "tht",
    density: plan.density,
    pads: xs.map((x, i) =>
      thtPad({
        number: String(i + 1),
        at: { x, y: 0 },
        size,
        drill: plan.drill,
        shape: i === 0 ? "rect" : "circle",
      }),
    ),
    body: { size: housing, at, height: dz, color: plan.color },
    detailed: [
      box3d({ at, z: 0, size: housing, dz, color: plan.color, name: "housing" }),
      ...xs.flatMap((x, i) => [...screwHead(plan, x, i + 1), ...wireEntry(plan, x, i + 1)]),
    ],
    courtyardExcess: plan.courtyard,
    pin1Mark: true,
    cutoutTools: screwCutouts(plan, xs),
  });
}

function generateScrewTerminal(params: FootprintParams): EmbeddedFootprint {
  const pitch = enumNumber(params, "pitch");
  const pins = num(params, "pins");
  const color = text(params, "color");
  const density = densityOf(params);
  const body = pick(SCREW_PITCHES, text(params, "pitch"));
  const land = thtLand(body.lead, density, pitch - 0.4);
  return terminalFootprint({
    family: "screw-terminal",
    name: `TerminalBlock_${pins}P_P${fmt(pitch)}mm_${color}_${density}`,
    pins,
    pitch,
    drill: land.drill,
    pad: land.pad,
    body,
    color: pick(TERMINAL_COLORS, color),
    density,
    courtyard: IPC_THT[density].courtyard,
  });
}

function generatePcbScrewTerminal(params: FootprintParams): EmbeddedFootprint {
  const pins = num(params, "pins");
  const color = text(params, "color");
  return terminalFootprint({
    family: "pcb-screw-terminal",
    name: `TerminalBlock_Compact_${pins}P_P2.54mm_${color}`,
    pins,
    pitch: 2.54,
    drill: COMPACT_DRILL,
    pad: COMPACT_PAD,
    body: COMPACT_TERMINAL,
    color: pick(TERMINAL_COLORS, color),
    courtyard: 0.25,
  });
}

export const POWER_FAMILIES: FootprintFamily[] = [
  {
    id: "screw-terminal",
    label: "Screw terminal block",
    group: "connectors",
    mount: "tht",
    keywords: ["screw", "terminal", "block", "wire", "phoenix", "2.54mm", "5.08mm"],
    params: [
      { key: "pitch", kind: "enum", default: "2.54", options: Object.keys(SCREW_PITCHES) },
      { key: "pins", kind: "number", default: 2, min: 2, max: 12, multipleOf: 1 },
      { key: "color", kind: "enum", default: "green", options: ["green", "blue"] },
      DENSITY_PARAM,
    ],
    generate: generateScrewTerminal,
  },
  {
    id: "pcb-screw-terminal",
    label: "Compact PCB screw terminal 2.54 mm",
    group: "connectors",
    mount: "tht",
    keywords: ["screw", "terminal", "compact", "micro", "rising-cage", "2.54mm", "2.54"],
    params: [
      { key: "pins", kind: "number", default: 2, min: 2, max: 6, multipleOf: 1 },
      { key: "color", kind: "enum", default: "grey", options: ["grey", "green"] },
    ],
    generate: generatePcbScrewTerminal,
  },
  {
    id: "amass-xt30u",
    label: "Amass XT30 power connector",
    group: "connectors",
    mount: "tht",
    keywords: [
      "amass",
      "xt30",
      "xt30u",
      "xt30upb",
      "xt30pw",
      "battery",
      "lipo",
      "power",
      "5.00",
      "5mm",
    ],
    params: [
      { key: "style", kind: "enum", default: "vertical", options: ["vertical", "right-angle"] },
      { key: "gender", kind: "enum", default: "male", options: ["male", "female"] },
    ],
    generate: generateXt30,
  },
];
