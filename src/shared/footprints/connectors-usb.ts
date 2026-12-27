import type { BodyPrimitive3D, EmbeddedFootprint, Pad, Point2D } from "../../types.ts";
import { deriveMount } from "./editor.ts";
import {
  COLORS,
  type BodySpec,
  type FootprintFamily,
  type FootprintParams,
  type Size,
  assembleFootprint,
  box3d,
  centered,
  compactLandWidth,
  cutoutBox,
  cylinder3d,
  mm,
  npthPad,
  pick,
  rectGraphic,
  seq,
  smdPad,
  text,
  thtPad,
  unionBounds3D,
  withFootprintId,
} from "./ipc7351.ts";

interface Contact {
  numbers: string[];
  x: number;
  y: number;
  w: number;
  out: number;
}

interface ContactRow {
  contacts: Contact[];
  padHeight: number;
}

interface PortRow extends ContactRow {
  shift: number;
}

interface ShieldLeg {
  at: Point2D;
  size: Size;
  drill: number;
  slot: number;
}

type LegSet = "standard" | "wing" | "upright";

interface PortSpec {
  family: string;
  name: string;
  shell: Size;
  plug: Size;
  rear: number;
  sink: number;
  shift: number;
  profiles: Record<string, number>;
  legs: Record<LegSet, ShieldLeg[]>;
}

interface PortPlan {
  mount: string;
  profile: string;
  vertical: boolean;
  depth: number;
  base: number;
}

interface PortDraft {
  port: PortSpec;
  plan: PortPlan;
  variant: string;
  pads: Pad[];
  solids: BodyPrimitive3D[];
}

const CONTACT_Y = 4.045;
const STAGGER = 1.2;
const THT_CONTACT_DRILL = 0.4;
const THT_CONTACT_SIZE = compactLandWidth(THT_CONTACT_DRILL);
const THT_CONTACT: Size = { w: THT_CONTACT_SIZE, h: THT_CONTACT_SIZE };
const UPRIGHT = "vertical-90deg";
const USB_C_DEPTH = 7.35;
const USB_C_REAR = 3.73;
const PORT_MOUNTS = ["hybrid", "smd", "tht", "mid-mount"];
const MOUTH_COLOR = "#1b1e24";
const TONGUE_COLOR = "#76848f";

const contact = (numbers: string[], x: number, w = 0.3, y = CONTACT_Y, out = 1): Contact => ({
  numbers,
  x,
  y,
  w,
  out,
});

function usbC24(): Contact[] {
  const a = seq(1, 12).map((n, i) => contact([`A${n}`], -2.75 + 0.5 * i, 0.3, 4.6));
  const b = seq(1, 12).map((n, i) => contact([`B${n}`], 2.75 - 0.5 * i, 0.3, 2.9, -1));
  return [...a, ...b];
}

const OUTER_GROUNDS = new Set(["A1", "A12", "B1", "B12"]);

const usbC20 = (): Contact[] =>
  usbC24().filter((c) => !c.numbers.some((number) => OUTER_GROUNDS.has(number)));

const USB_C_LAYOUTS: Record<string, ContactRow> = {
  "6": {
    padHeight: 1.45,
    contacts: [
      contact(["A12", "B1"], -2.5, 0.8),
      contact(["A9", "B4"], -1.5, 0.8),
      contact(["A5"], -0.5, 0.6),
      contact(["B5"], 0.5, 0.6),
      contact(["B9", "A4"], 1.5, 0.8),
      contact(["B12", "A1"], 2.5, 0.8),
    ],
  },
  "8": {
    padHeight: 1.45,
    contacts: [
      contact(["A12", "B1"], -2.75, 0.6),
      contact(["A9", "B4"], -1.75, 0.6),
      contact(["A5"], -0.75),
      contact(["A6"], -0.25),
      contact(["A7"], 0.25),
      contact(["B5"], 0.75),
      contact(["B9", "A4"], 1.75, 0.6),
      contact(["B12", "A1"], 2.75, 0.6),
    ],
  },
  "16": {
    padHeight: 1.45,
    contacts: [
      contact(["A1", "B12"], -3.25, 0.6),
      contact(["A4", "B9"], -2.45, 0.6),
      contact(["B8"], -1.75),
      contact(["A5"], -1.25),
      contact(["B7"], -0.75),
      contact(["A6"], -0.25),
      contact(["A7"], 0.25),
      contact(["B6"], 0.75),
      contact(["A8"], 1.25),
      contact(["B5"], 1.75),
      contact(["B4", "A9"], 2.45, 0.6),
      contact(["B1", "A12"], 3.25, 0.6),
    ],
  },
  "20": { padHeight: 0.8, contacts: usbC20() },
  "24": { padHeight: 0.8, contacts: usbC24() },
};

const MICRO_CONTACTS: ContactRow = {
  padHeight: 1.35,
  contacts: centered(5, 0.65).map((x, i) => contact([String(i + 1)], x, 0.4, 2.675)),
};

const USB_C_LEG_REAR = { size: { w: 1, h: 2.1 }, drill: 0.6, slot: 1.7 };
const USB_C_LEG_FRONT = { size: { w: 1, h: 1.6 }, drill: 0.6, slot: 1.2 };

const USB_C: PortSpec = {
  family: "usb-c",
  name: "USB_C_Receptacle",
  shell: { w: 8.94, h: 3.26 },
  plug: { w: 12.4, h: 6.5 },
  rear: USB_C_REAR,
  sink: 1.4,
  shift: -1.2,
  profiles: { standard: USB_C_DEPTH, short: 6.2, long: 9.6, [UPRIGHT]: 9.3 },
  legs: {
    standard: [
      { ...USB_C_LEG_REAR, at: { x: 4.32, y: 3.13 } },
      { ...USB_C_LEG_FRONT, at: { x: 4.32, y: -1.05 } },
    ],
    wing: [
      { ...USB_C_LEG_REAR, at: { x: 5.85, y: 3.13 } },
      { ...USB_C_LEG_FRONT, at: { x: 5.85, y: -1.05 } },
    ],
    upright: [{ ...USB_C_LEG_REAR, at: { x: 4.32, y: 0 } }],
  },
};

const MICRO_LEG = { at: { x: 3.6, y: 0 }, size: { w: 1.6, h: 2.4 }, drill: 0.8, slot: 1.6 };

const MICRO_USB: PortSpec = {
  family: "micro-usb",
  name: "USB_Micro-B_Receptacle",
  shell: { w: 7.5, h: 2.7 },
  plug: { w: 10.6, h: 6.5 },
  rear: 3.1,
  sink: 0.8,
  shift: 0,
  profiles: { standard: 5, [UPRIGHT]: 6 },
  legs: {
    standard: [MICRO_LEG],
    wing: [{ at: { x: 4.85, y: 0 }, size: { w: 1.2, h: 2.4 }, drill: 0.7, slot: 1.6 }],
    upright: [MICRO_LEG],
  },
};

function portPlan(params: FootprintParams, port: PortSpec): PortPlan {
  const mount = text(params, "mount");
  const profile = text(params, "profile");
  const vertical = profile === UPRIGHT;
  if (vertical && mount === "mid-mount") {
    throw new Error(`${port.family} mid-mount has no ${UPRIGHT} variant`);
  }
  const base = mount === "mid-mount" ? -port.sink : 0;
  return { mount, profile, vertical, depth: pick(port.profiles, profile), base };
}

function contactPad(c: Contact, index: number, plan: PortPlan, row: PortRow): Pad {
  const [number] = c.numbers;
  if (!number) {
    throw new Error("USB contact requires at least one logical pin number");
  }
  const y = c.y + (plan.vertical ? row.shift : 0);
  const pad =
    plan.mount !== "tht"
      ? smdPad({ number, at: { x: c.x, y }, size: { w: c.w, h: row.padHeight }, shape: "rect" })
      : thtPad({
          number,
          at: { x: c.x, y: y + (index % 2) * STAGGER * c.out },
          size: THT_CONTACT,
          drill: THT_CONTACT_DRILL,
        });
  return c.numbers.length > 1 ? { ...pad, pinNumbers: [...c.numbers] } : pad;
}

function contactPads(row: PortRow, plan: PortPlan): Pad[] {
  return row.contacts.map((c, i) => contactPad(c, i, plan, row));
}

function legPad(leg: ShieldLeg, sign: number, smd: boolean): Pad {
  const at = { x: sign * leg.at.x, y: leg.at.y };
  if (smd) {
    return smdPad({ number: "S1", at, size: leg.size, shape: "rect" });
  }
  return thtPad({
    number: "S1",
    at,
    size: leg.size,
    drill: leg.drill,
    slot: leg.slot,
    shape: "oval",
  });
}

function legSetOf(plan: PortPlan): LegSet {
  if (plan.vertical) {
    return "upright";
  }
  return plan.mount === "mid-mount" ? "wing" : "standard";
}

function shieldPads(port: PortSpec, plan: PortPlan): Pad[] {
  const smd = plan.mount === "smd";
  return port.legs[legSetOf(plan)].flatMap((leg) => [-1, 1].map((sign) => legPad(leg, sign, smd)));
}

function portBody(port: PortSpec, plan: PortPlan): BodySpec {
  const base = { standoff: plan.base, color: COLORS.metal };
  if (plan.vertical) {
    return { ...base, size: port.shell, at: { x: 0, y: 0 }, height: plan.base + plan.depth };
  }
  const front = port.rear - plan.depth;
  const size = { w: port.shell.w, h: plan.depth };
  return {
    ...base,
    size,
    at: { x: 0, y: front + plan.depth / 2 },
    height: plan.base + port.shell.h,
  };
}

function portCutout(port: PortSpec, plan: PortPlan): BodyPrimitive3D {
  const name = `${port.family}-plug`;
  if (plan.vertical) {
    const z = plan.base + plan.depth;
    return cutoutBox({ at: { x: 0, y: 0 }, z, size: port.plug, dz: 20, name });
  }
  const front = port.rear - plan.depth;
  const z = plan.base + port.shell.h / 2 - port.plug.h / 2;
  const size = { w: port.plug.w, h: 20 };
  return cutoutBox({ at: { x: 0, y: front - 10 }, z, size, dz: port.plug.h, name });
}

function midMountNotch(port: PortSpec, plan: PortPlan) {
  const half = port.shell.w / 2 + 0.2;
  const minY = port.rear - plan.depth - 0.5;
  return rectGraphic("Edge.Cuts", { minX: -half, minY, maxX: half, maxY: 1.5 }, 0.1);
}

function portFootprint(draft: PortDraft): EmbeddedFootprint {
  const { port, plan } = draft;
  const fp = assembleFootprint({
    name: `${port.name}${draft.variant}_${plan.mount}_${plan.profile}`,
    family: port.family,
    packageKey: `${port.family}${draft.variant.toLowerCase()}-${plan.mount}-${plan.profile}`,
    mount: deriveMount(draft.pads),
    pads: draft.pads,
    body: portBody(port, plan),
    courtyardExcess: 0.25,
    graphics: plan.mount === "mid-mount" ? [midMountNotch(port, plan)] : [],
    cutoutTools: [portCutout(port, plan)],
  });
  const top = mm(unionBounds3D(draft.solids).maxZ);
  return withFootprintId({
    ...fp,
    model3d: { ...fp.model3d, bodyHeightMm: top, envelopes: draft.solids, detailed: draft.solids },
  });
}

interface StadiumSpec {
  name: string;
  yStart: number;
  depth: number;
  width: number;
  height: number;
  zBottom: number;
  color: string;
}

function stadiumY(spec: StadiumSpec): BodyPrimitive3D[] {
  const radius = spec.height / 2;
  const span = Math.max(0.05, spec.width - spec.height);
  const zCenter = spec.zBottom + radius;
  const end = { z: zCenter, radius, height: spec.depth, axis: "y" as const, color: spec.color };
  return [
    box3d({
      name: `${spec.name}-mid`,
      at: { x: 0, y: spec.yStart + spec.depth / 2 },
      z: spec.zBottom,
      size: { w: span, h: spec.depth },
      dz: spec.height,
      color: spec.color,
    }),
    cylinder3d({ ...end, name: `${spec.name}-left`, at: { x: -span / 2, y: spec.yStart } }),
    cylinder3d({ ...end, name: `${spec.name}-right`, at: { x: span / 2, y: spec.yStart } }),
  ];
}

export function usbCModel(
  base: number,
  yFront = USB_C_REAR - USB_C_DEPTH,
  depth = USB_C_DEPTH,
): BodyPrimitive3D[] {
  return [
    ...stadiumY({
      name: "shell",
      yStart: yFront,
      depth,
      width: USB_C.shell.w,
      height: USB_C.shell.h,
      zBottom: base,
      color: COLORS.metal,
    }),
    ...stadiumY({
      name: "mouth",
      yStart: yFront - 0.04,
      depth: 0.08,
      width: 8.34,
      height: 2.56,
      zBottom: base + 0.35,
      color: MOUTH_COLOR,
    }),
    ...stadiumY({
      name: "tongue",
      yStart: yFront - 0.07,
      depth: 0.06,
      width: 6.7,
      height: 0.56,
      zBottom: base + 1.35,
      color: TONGUE_COLOR,
    }),
  ];
}

interface UprightStadium {
  name: string;
  width: number;
  thickness: number;
  zBottom: number;
  height: number;
  color: string;
}

function stadiumZ(spec: UprightStadium): BodyPrimitive3D[] {
  const radius = spec.thickness / 2;
  const span = Math.max(0.05, spec.width - spec.thickness);
  const base = { z: spec.zBottom, color: spec.color };
  return [
    box3d({
      ...base,
      name: `${spec.name}-mid`,
      at: { x: 0, y: 0 },
      size: { w: span, h: spec.thickness },
      dz: spec.height,
    }),
    ...[-1, 1].map((sign, i) =>
      cylinder3d({
        ...base,
        name: `${spec.name}-end-${i + 1}`,
        at: { x: (sign * span) / 2, y: 0 },
        radius,
        height: spec.height,
        axis: "z",
      }),
    ),
  ];
}

/** Upright receptacle mouth faces +Z; the tongue runs the full height so it leads the solid list. */
function usbCUprightModel(base: number, height: number): BodyPrimitive3D[] {
  const top = base + height;
  return [
    ...stadiumZ({
      name: "tongue",
      width: 6.7,
      thickness: 0.56,
      zBottom: base,
      height: height + 0.07,
      color: TONGUE_COLOR,
    }),
    ...stadiumZ({
      name: "shell",
      width: USB_C.shell.w,
      thickness: USB_C.shell.h,
      zBottom: base,
      height,
      color: COLORS.metal,
    }),
    ...stadiumZ({
      name: "mouth",
      width: 8.34,
      thickness: 2.56,
      zBottom: top - 0.01,
      height: 0.05,
      color: MOUTH_COLOR,
    }),
  ];
}

const USB_C_DUAL: PortSpec = {
  ...USB_C,
  legs: {
    ...USB_C.legs,
    standard: [
      { ...USB_C_LEG_REAR, at: { x: 4.5, y: 3.13 } },
      { ...USB_C_LEG_FRONT, at: { x: 4.5, y: -1.05 } },
    ],
  },
};

function usbPegs(dual: boolean): Pad[] {
  const { x, y } = dual ? { x: 3.35, y: 3.75 } : { x: 2.89, y: 2.6 };
  return [-x, x].map((px) => npthPad({ at: { x: px, y }, drill: 0.65 }));
}

const GCT_USB4125_SHELL: Size = { w: 8.94, h: 3.16 };
const GCT_USB4125_DEPTH = 6.8;
const GCT_USB4125_FRONT = -GCT_USB4125_DEPTH / 2;
const GCT_USB4125_CONTACTS: [string, number, number][] = [
  ["B12", -2.75, 0.8],
  ["B9", -1.52, 0.76],
  ["A5", -0.5, 0.7],
  ["B5", 0.5, 0.7],
  ["A9", 1.52, 0.76],
  ["A12", 2.75, 0.8],
];
const GCT_USB4125_STAKES: ShieldLeg[] = [
  { at: { x: 4.32, y: GCT_USB4125_FRONT + 2.6 }, size: { w: 1.1, h: 1.7 }, drill: 0.6, slot: 1.2 },
  {
    at: { x: 4.32, y: GCT_USB4125_FRONT + 2.6 + 3.8 },
    size: { w: 1.1, h: 1.7 },
    drill: 0.6,
    slot: 1.2,
  },
];

function gctUsb4125Model(): BodyPrimitive3D[] {
  return [
    ...stadiumY({
      name: "shell",
      yStart: GCT_USB4125_FRONT,
      depth: GCT_USB4125_DEPTH,
      width: GCT_USB4125_SHELL.w,
      height: GCT_USB4125_SHELL.h,
      zBottom: 0,
      color: COLORS.metal,
    }),
    ...stadiumY({
      name: "mouth",
      yStart: GCT_USB4125_FRONT - 0.04,
      depth: 0.08,
      width: 8.34,
      height: 2.56,
      zBottom: 0.3,
      color: MOUTH_COLOR,
    }),
    ...stadiumY({
      name: "tongue",
      yStart: GCT_USB4125_FRONT - 0.07,
      depth: 0.06,
      width: 6.7,
      height: 0.56,
      zBottom: 1.3,
      color: TONGUE_COLOR,
    }),
  ];
}

function gctUsb4125Pads(): Pad[] {
  const contactY = GCT_USB4125_FRONT + 2.6 + 3.8 + 0.68 - 1.2 / 2;
  return [
    ...GCT_USB4125_CONTACTS.map(([number, x, w]) =>
      smdPad({ number, at: { x, y: contactY }, size: { w, h: 1.2 }, shape: "rect" }),
    ),
    ...GCT_USB4125_STAKES.flatMap((leg) => [-1, 1].map((sign) => legPad(leg, sign, false))),
  ];
}

const GCT_USB4125_BODY: BodySpec = {
  size: { w: GCT_USB4125_SHELL.w, h: GCT_USB4125_DEPTH },
  at: { x: 0, y: 0 },
  height: GCT_USB4125_SHELL.h,
  standoff: 0,
  color: COLORS.metal,
};

const GCT_USB4125_PLUG = cutoutBox({
  at: { x: 0, y: GCT_USB4125_FRONT - 10 },
  z: GCT_USB4125_SHELL.h / 2 - USB_C.plug.h / 2,
  size: { w: USB_C.plug.w, h: 20 },
  dz: USB_C.plug.h,
  name: "usb-c-plug",
});

function generateGctUsb4125(): EmbeddedFootprint {
  const pads = gctUsb4125Pads();
  const solids = gctUsb4125Model();
  const fp = assembleFootprint({
    name: "USB_C_Receptacle_GCT_USB4125",
    family: "gct-usb4125",
    packageKey: "gct-usb4125",
    mount: deriveMount(pads),
    pads,
    body: GCT_USB4125_BODY,
    courtyardExcess: 0.25,
    cutoutTools: [GCT_USB4125_PLUG],
  });
  return withFootprintId({
    ...fp,
    model3d: {
      ...fp.model3d,
      bodyHeightMm: mm(unionBounds3D(solids).maxZ),
      envelopes: solids,
      detailed: solids,
    },
  });
}

function generateUsbC(params: FootprintParams): EmbeddedFootprint {
  const pins = text(params, "pins");
  const dual = pins === "20" || pins === "24";
  const port = dual ? USB_C_DUAL : USB_C;
  const plan = portPlan(params, port);
  const row = { ...pick(USB_C_LAYOUTS, pins), shift: port.shift };
  const front = port.rear - plan.depth;
  return portFootprint({
    port,
    plan,
    variant: `_${pins}P`,
    pads: [
      ...contactPads(row, plan),
      ...shieldPads(port, plan),
      ...(plan.vertical ? [] : usbPegs(dual)),
    ],
    solids: plan.vertical
      ? usbCUprightModel(plan.base, plan.depth)
      : usbCModel(plan.base, front, plan.depth),
  });
}

function microUsbModel(plan: PortPlan): BodyPrimitive3D[] {
  const front = MICRO_USB.rear - plan.depth;
  const shell = { w: MICRO_USB.shell.w, h: plan.depth };
  const metal = { z: plan.base, color: COLORS.metal, name: "shell" };
  return [
    box3d({
      ...metal,
      at: { x: 0, y: front + plan.depth / 2 },
      size: shell,
      dz: MICRO_USB.shell.h,
    }),
    box3d({
      at: { x: 0, y: front },
      z: plan.base + 0.4,
      size: { w: 6.9, h: 0.08 },
      dz: 1.85,
      color: MOUTH_COLOR,
      name: "mouth",
    }),
    box3d({
      at: { x: 0, y: front - 0.04 },
      z: plan.base + 1.15,
      size: { w: 3.9, h: 0.06 },
      dz: 0.45,
      color: TONGUE_COLOR,
      name: "tongue",
    }),
  ];
}

function microUsbUprightModel(plan: PortPlan): BodyPrimitive3D[] {
  const at = { x: 0, y: 0 };
  const top = plan.base + plan.depth;
  return [
    box3d({
      at,
      z: plan.base,
      size: { w: 3.9, h: 0.45 },
      dz: plan.depth + 0.07,
      color: TONGUE_COLOR,
      name: "tongue",
    }),
    box3d({
      at,
      z: plan.base,
      size: MICRO_USB.shell,
      dz: plan.depth,
      color: COLORS.metal,
      name: "shell",
    }),
    box3d({
      at,
      z: top - 0.01,
      size: { w: 6.9, h: 1.85 },
      dz: 0.05,
      color: MOUTH_COLOR,
      name: "mouth",
    }),
  ];
}

const MICRO_ANCHORS = [-1.2, 1.2].map((x) =>
  smdPad({ number: "S1", at: { x, y: 0 }, size: { w: 1.9, h: 1.9 }, shape: "rect" }),
);

const microAnchors = (plan: PortPlan): Pad[] =>
  !plan.vertical && (plan.mount === "hybrid" || plan.mount === "smd") ? MICRO_ANCHORS : [];

function generateMicroUsb(params: FootprintParams): EmbeddedFootprint {
  const plan = portPlan(params, MICRO_USB);
  const row = { ...MICRO_CONTACTS, shift: MICRO_USB.shift };
  return portFootprint({
    port: MICRO_USB,
    plan,
    variant: "",
    pads: [...contactPads(row, plan), ...shieldPads(MICRO_USB, plan), ...microAnchors(plan)],
    solids: plan.vertical ? microUsbUprightModel(plan) : microUsbModel(plan),
  });
}

export const USB_FAMILIES: FootprintFamily[] = [
  {
    id: "usb-c",
    label: "USB-C receptacle",
    group: "connectors",
    mount: "hybrid",
    keywords: ["usb", "type-c", "usb-c", "receptacle", "power", "shield", "slot", "vertical"],
    params: [
      { key: "pins", kind: "enum", default: "16", options: Object.keys(USB_C_LAYOUTS) },
      { key: "mount", kind: "enum", default: "hybrid", options: PORT_MOUNTS },
      { key: "profile", kind: "enum", default: "standard", options: Object.keys(USB_C.profiles) },
    ],
    generate: generateUsbC,
  },
  {
    id: "gct-usb4125",
    label: "GCT USB4125 6-contact USB-C receptacle",
    group: "connectors",
    mount: "hybrid",
    keywords: ["usb", "type-c", "usb-c", "usb4125", "gct", "6p", "6-pin", "power", "receptacle"],
    params: [],
    generate: generateGctUsb4125,
  },
  {
    id: "micro-usb",
    label: "Micro-USB B receptacle",
    group: "connectors",
    mount: "hybrid",
    keywords: ["usb", "micro", "micro-b", "receptacle", "vertical"],
    params: [
      { key: "mount", kind: "enum", default: "hybrid", options: PORT_MOUNTS },
      {
        key: "profile",
        kind: "enum",
        default: "standard",
        options: Object.keys(MICRO_USB.profiles),
      },
    ],
    generate: generateMicroUsb,
  },
];
