import type { BodyPrimitive3D, EmbeddedFootprint, IpcDensity, Pad, Point2D } from "../../types.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_THT,
  type FootprintDraft,
  type FootprintFamily,
  type FootprintParams,
  type ParamSpec,
  type ThtLand,
  assembleFootprint,
  box3d,
  densityOf,
  enumNumber,
  fmt,
  mm,
  num,
  pick,
  smdPad,
  text,
  thtLand,
  thtPad,
} from "./ipc7351.ts";

type HeaderPitch = {
  pin: number;
  housing: number;
  pinLength: number;
} & ({ lead: number } | { land: ThtLand });

const HEADER_PITCHES: Record<string, HeaderPitch> = {
  "1.27": { land: { drill: 0.7, pad: 1.07 }, pin: 0.4, housing: 1.5, pinLength: 3 },
  "2.0": { lead: 0.6, pin: 0.5, housing: 2, pinLength: 4 },
  "2.54": { lead: 0.8, pin: 0.64, housing: 2.5, pinLength: 6 },
};

interface HeaderPlan {
  rows: number;
  perRow: number;
  pitch: number;
  spec: HeaderPitch;
  style: string;
  socket: boolean;
}

function headerPoints(plan: HeaderPlan): Point2D[] {
  return Array.from({ length: plan.rows * plan.perRow }, (_, i) => ({
    x: mm(((i % plan.rows) - (plan.rows - 1) / 2) * plan.pitch),
    y: mm(((plan.perRow - 1) / 2 - Math.floor(i / plan.rows)) * plan.pitch),
  }));
}

function smdHeaderPads(plan: HeaderPlan, points: Point2D[]): Pad[] {
  const size = { w: mm(plan.pitch * 1.1), h: mm(plan.pitch * 0.4) };
  const reach = plan.rows === 1 ? plan.pitch * 0.65 : plan.pitch / 2 + size.w / 2 - 0.3;
  return points.map((at, i) => {
    const left = plan.rows === 1 ? i % 2 === 0 : at.x < 0;
    return smdPad({
      number: String(i + 1),
      at: { x: left ? -reach : reach, y: at.y },
      size,
      shape: "rect",
    });
  });
}

function headerPads(plan: HeaderPlan, density: IpcDensity): Pad[] {
  const points = headerPoints(plan);
  if (plan.style === "smd") {
    return smdHeaderPads(plan, points);
  }
  const land =
    "land" in plan.spec ? plan.spec.land : thtLand(plan.spec.lead, density, plan.pitch - 0.3);
  return points.map((at, i) =>
    thtPad({
      number: String(i + 1),
      at,
      size: { w: land.pad, h: land.pad },
      drill: land.drill,
      shape: i === 0 ? "rect" : "circle",
    }),
  );
}

function headerPins(plan: HeaderPlan, points: Point2D[]): BodyPrimitive3D[] {
  if (plan.socket) {
    return [];
  }
  const size = { w: plan.spec.pin, h: plan.spec.pin };
  return points.map((at, i) =>
    box3d({
      at,
      z: plan.spec.housing,
      size,
      dz: plan.spec.pinLength,
      color: COLORS.gold,
      name: `pin-${i + 1}`,
    }),
  );
}

/** Right-angle pins: a vertical leg from the board, then a horizontal leg out through the housing. */
function rightAnglePins(plan: HeaderPlan, housingX: number): BodyPrimitive3D[] {
  if (plan.socket) {
    return [];
  }
  const { pin } = plan.spec;
  const tip = housingX + plan.spec.housing / 2 + plan.spec.pinLength;
  return headerPoints(plan).flatMap((at, i) => {
    const z = plan.pitch * (0.5 + plan.rows - 1 - (i % plan.rows));
    const gold = { color: COLORS.gold, name: `pin-${i + 1}` };
    const run = { w: tip - at.x, h: pin };
    return [
      box3d({ ...gold, at, z: 0, size: { w: pin, h: pin }, dz: z + pin / 2 }),
      box3d({ ...gold, at: { x: (at.x + tip) / 2, y: at.y }, z: z - pin / 2, size: run, dz: pin }),
    ];
  });
}

function headerBody(plan: HeaderPlan): Pick<FootprintDraft, "body" | "detailed"> {
  const footprint = { w: plan.rows * plan.pitch, h: plan.perRow * plan.pitch };
  const housing = plan.socket ? plan.spec.housing + plan.spec.pinLength : plan.spec.housing;
  if (plan.style !== "right-angle") {
    const at = { x: 0, y: 0 };
    return {
      body: { size: footprint, height: housing, color: COLORS.body },
      detailed: [
        box3d({ at, z: 0, size: footprint, dz: housing, color: COLORS.body, name: "housing" }),
        ...headerPins(plan, headerPoints(plan)),
      ],
    };
  }
  const at = { x: footprint.w / 2 + 1.5 + plan.spec.housing / 2, y: 0 };
  const size = { w: plan.spec.housing, h: footprint.h };
  const dz = footprint.w + 0.5;
  return {
    body: { size, at, height: footprint.w, color: COLORS.body },
    detailed: [
      box3d({ at, z: 0, size, dz, color: COLORS.body, name: "housing" }),
      ...rightAnglePins(plan, at.x),
    ],
  };
}

function headerFootprint(params: FootprintParams, family: string): EmbeddedFootprint {
  const plan: HeaderPlan = {
    rows: num(params, "rows"),
    perRow: num(params, "pinsPerRow"),
    pitch: enumNumber(params, "pitch"),
    spec: pick(HEADER_PITCHES, text(params, "pitch")),
    style: text(params, "style"),
    socket: text(params, "gender") === "socket",
  };
  const density = densityOf(params);
  const kind = plan.socket ? "Socket-Header" : "Pin-Header";
  const grid = `${plan.rows}x${plan.perRow}`;
  return assembleFootprint({
    ...headerBody(plan),
    name: `${kind}_${grid}_P${fmt(plan.pitch)}mm_${plan.style}_${density}`,
    family,
    packageKey: `${kind.toLowerCase()}-${grid}-${fmt(plan.pitch)}-${plan.style}`,
    mount: plan.style === "smd" ? "smd" : "tht",
    density,
    pads: headerPads(plan, density),
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
  });
}

const HEADER_GRID: ParamSpec[] = [
  { key: "rows", kind: "number", default: 1, min: 1, max: 2, multipleOf: 1 },
  { key: "pinsPerRow", kind: "number", default: 4, min: 1, max: 40, multipleOf: 1 },
  { key: "style", kind: "enum", default: "straight", options: ["straight", "right-angle", "smd"] },
  { key: "gender", kind: "enum", default: "pin", options: ["pin", "socket"] },
  DENSITY_PARAM,
];

export const HEADER_FAMILIES: FootprintFamily[] = [
  {
    id: "header",
    label: "Pin / socket header",
    group: "connectors",
    mount: "tht",
    keywords: ["header", "pin", "socket", "dupont", "idc", "right-angle", "smd", "2.54mm"],
    params: [
      { key: "pitch", kind: "enum", default: "2.54", options: Object.keys(HEADER_PITCHES) },
      ...HEADER_GRID,
    ],
    generate: (params) => headerFootprint(params, "header"),
  },
  {
    id: "pin-header-127",
    label: "Pin / socket header 1.27 mm",
    group: "connectors",
    mount: "tht",
    keywords: ["header", "pin", "socket", "1.27mm", "50mil", "fine-pitch", "swd", "jtag"],
    params: HEADER_GRID,
    generate: (params) => headerFootprint({ ...params, pitch: "1.27" }, "pin-header-127"),
  },
];
