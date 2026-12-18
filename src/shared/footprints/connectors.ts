import type { EmbeddedFootprint, IpcDensity, Pad, Point2D } from "../../types.ts";
import { HEADER_FAMILIES } from "./connectors-header.ts";
import { POWER_FAMILIES } from "./connectors-power.ts";
import { USB_FAMILIES } from "./connectors-usb.ts";
import { WIRE_FAMILIES } from "./connectors-wire.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_FILLETS,
  IPC_THT,
  type FootprintDraft,
  type FootprintFamily,
  type FootprintParams,
  type Side,
  type Size,
  assembleFootprint,
  box3d,
  cutoutBox,
  cutoutCylinder,
  cylinder3d,
  densityOf,
  enumNumber,
  fmt,
  mm,
  npthPad,
  num,
  pick,
  rowPads,
  seq,
  smdPad,
  text,
  thtLand,
  thtPad,
} from "./ipc7351.ts";

export { usbCModel } from "./connectors-usb.ts";

function fpcPads(pins: number, pitch: number, density: IpcDensity): Pad[] {
  const span = (pins - 1) * pitch;
  const grow = IPC_FILLETS["gull-wing"][density].toe - IPC_FILLETS["gull-wing"].N.toe;
  const land = { w: 1.3 + grow, h: mm(pitch * 0.6) };
  const numbers = seq(1, pins).toReversed();
  const tab = { w: 1.8, h: 2.2 };
  return [
    ...rowPads({ side: "top", numbers, pitch, offset: 1.6, land, shape: "rect" }),
    ...[-1, 1].map((sign) =>
      smdPad({ number: "MP", at: { x: sign * (span / 2 + 2.1), y: -1 }, size: tab, shape: "rect" }),
    ),
  ];
}

function generateFpc(params: FootprintParams): EmbeddedFootprint {
  const pitch = enumNumber(params, "pitch");
  const pins = num(params, "pins");
  const density = densityOf(params);
  const cable = { w: (pins + 1) * pitch, h: 20 };
  return assembleFootprint({
    name: `FPC_${pins}P_P${fmt(pitch)}mm_Horizontal_${density}`,
    family: "fpc",
    packageKey: `fpc-${pins}-${fmt(pitch)}`,
    mount: "smd",
    density,
    pads: fpcPads(pins, pitch, density),
    body: {
      size: { w: (pins - 1) * pitch + 5.5, h: 4 },
      at: { x: 0, y: -0.6 },
      height: 2,
      color: COLORS.plastic,
    },
    courtyardExcess: IPC_FILLETS["gull-wing"][density].courtyard,
    pin1Mark: true,
    cutoutTools: [
      cutoutBox({ at: { x: 0, y: -12.6 }, z: 0.6, size: cable, dz: 0.8, name: "fpc-cable" }),
    ],
  });
}

interface JackPin {
  number: string;
  at: Point2D;
}

const AUDIO_PINS: Record<string, JackPin[]> = {
  TRS: [
    { number: "S", at: { x: -2.3, y: 0 } },
    { number: "T", at: { x: 2.3, y: 3 } },
    { number: "R", at: { x: 2.3, y: 6.5 } },
  ],
  TRRS: [
    { number: "S", at: { x: -2.3, y: 0 } },
    { number: "T", at: { x: 2.3, y: 3 } },
    { number: "R1", at: { x: 2.3, y: 6.5 } },
    { number: "R2", at: { x: -2.3, y: 8.5 } },
  ],
};

const JACK_FRONT = -1.5;
const JACK_AXIS_Z = 2.5;
const JACK_BODY: Size = { w: 6, h: 12 };

function audioJackModel(bodyAt: Point2D): Pick<FootprintDraft, "detailed" | "cutoutTools"> {
  const nose = {
    at: { x: 0, y: JACK_FRONT - 2.5 },
    z: JACK_AXIS_Z,
    radius: 2.5,
    axis: "y" as const,
  };
  const plug = {
    at: { x: 0, y: JACK_FRONT - 27.5 },
    z: JACK_AXIS_Z,
    radius: 3.5,
    axis: "y" as const,
  };
  return {
    detailed: [
      box3d({ at: bodyAt, z: 0, size: JACK_BODY, dz: 5, color: COLORS.body, name: "body" }),
      cylinder3d({ ...nose, height: 2.5, color: COLORS.body, name: "nose" }),
    ],
    cutoutTools: [cutoutCylinder({ ...plug, height: 25, name: "audio-plug" })],
  };
}

function generateAudioJack(params: FootprintParams): EmbeddedFootprint {
  const contacts = text(params, "contacts");
  const density = densityOf(params);
  const land = thtLand(1, density);
  const size = { w: land.pad, h: land.pad };
  const pins = pick(AUDIO_PINS, contacts).map((pin) => thtPad({ ...pin, size, drill: land.drill }));
  const pegs = [1.5, 8.5].map((y) => npthPad({ at: { x: 0, y }, drill: 1.2 }));
  const bodyAt = { x: 0, y: JACK_FRONT + JACK_BODY.h / 2 };
  return assembleFootprint({
    ...audioJackModel(bodyAt),
    name: `Jack_3.5mm_${contacts}_Horizontal_${density}`,
    family: "audio-jack",
    packageKey: `jack-3.5mm-${contacts.toLowerCase()}`,
    mount: "tht",
    density,
    pads: [...pins, ...pegs],
    body: { size: JACK_BODY, at: bodyAt, height: 5, color: COLORS.body },
    courtyardExcess: IPC_THT[density].courtyard,
  });
}

function generateBarrelJack(params: FootprintParams): EmbeddedFootprint {
  const density = densityOf(params);
  const drill = 1;
  const wide = { w: 3.5, h: 2 };
  const tall = { w: 2, h: 3.5 };
  const bodyAt = { x: 0, y: 0.5 };
  return assembleFootprint({
    name: `BarrelJack_2.1x5.5mm_Horizontal_${density}`,
    family: "barrel-jack",
    packageKey: "barrel-jack",
    mount: "tht",
    density,
    pads: [
      thtPad({ number: "1", at: { x: 0, y: 6 }, size: wide, drill, slot: 3, shape: "rect" }),
      thtPad({ number: "2", at: { x: 0, y: 0 }, size: wide, drill, slot: 3, shape: "oval" }),
      thtPad({ number: "3", at: { x: 4.7, y: 3 }, size: tall, drill, slot: 3, shape: "oval" }),
    ],
    body: { size: { w: 9, h: 14 }, at: bodyAt, height: 11, color: COLORS.body },
    courtyardExcess: IPC_THT[density].courtyard,
    cutoutTools: [
      cutoutCylinder({
        at: { x: 0, y: -31.5 },
        z: 6.5,
        radius: 4.5,
        height: 25,
        axis: "y",
        name: "barrel-plug",
      }),
    ],
  });
}

function generateMicroSd(): EmbeddedFootprint {
  const signals = rowPads({
    side: "top",
    numbers: seq(1, 8).toReversed(),
    pitch: 1.1,
    offset: 5,
    land: { w: 1.5, h: 0.7 },
    shape: "rect",
  });
  const shield = [3, -6].flatMap((y) =>
    [-1, 1].map((sign) =>
      smdPad({ number: "MP", at: { x: sign * 6.6, y }, size: { w: 1.2, h: 1.6 }, shape: "rect" }),
    ),
  );
  return assembleFootprint({
    name: "MicroSD_PushPush_Horizontal",
    family: "microsd",
    packageKey: "microsd",
    mount: "smd",
    pads: [...signals, ...shield],
    body: { size: { w: 14, h: 15 }, height: 1.98, color: COLORS.metal },
    courtyardExcess: 0.25,
    cutoutTools: [
      cutoutBox({
        at: { x: 0, y: -17.5 },
        z: 0.4,
        size: { w: 11.5, h: 20 },
        dz: 1.2,
        name: "microsd-card",
      }),
    ],
  });
}

interface ModuleSpec {
  size: Size;
  pitch: number;
  counts: [number, number, number, number];
  height: number;
}

const MODULES: Record<string, ModuleSpec> = {
  "ESP32-C3-MINI": { size: { w: 13.2, h: 16.6 }, pitch: 0.8, counts: [14, 11, 14, 0], height: 2.4 },
  RP2040: { size: { w: 21, h: 51 }, pitch: 2.54, counts: [20, 0, 20, 0], height: 3.9 },
  nRF52: { size: { w: 13, h: 18 }, pitch: 1.27, counts: [12, 9, 12, 0], height: 2.2 },
};

const MODULE_SIDES: Side[] = ["left", "bottom", "right", "top"];

function firstNumbers(counts: number[]): number[] {
  const starts: number[] = [];
  let next = 1;
  for (const count of counts) {
    starts.push(next);
    next += count;
  }
  return starts;
}

function modulePads(spec: ModuleSpec): Pad[] {
  const land = { w: 1.6, h: mm(Math.min(spec.pitch * 0.6, 1.6)) };
  const starts = firstNumbers(spec.counts);
  return MODULE_SIDES.flatMap((side, i) => {
    const count = spec.counts[i] ?? 0;
    const half = side === "left" || side === "right" ? spec.size.w / 2 : spec.size.h / 2;
    return rowPads({
      side,
      numbers: seq(starts[i] ?? 1, count),
      pitch: spec.pitch,
      offset: half + 0.1,
      land,
      shape: "rect",
    });
  });
}

function generateModule(params: FootprintParams): EmbeddedFootprint {
  const name = text(params, "module");
  const spec = pick(MODULES, name);
  const can = { w: spec.size.w - 2, h: spec.size.h - 2 };
  return assembleFootprint({
    name: `Module_${name}_Castellated`,
    family: "castellated-module",
    packageKey: name,
    mount: "smd",
    pads: modulePads(spec),
    body: { size: spec.size, height: spec.height, color: COLORS.pcb },
    courtyardExcess: 0.25,
    pin1Mark: true,
    detailed: [
      box3d({
        at: { x: 0, y: 0 },
        z: 0,
        size: spec.size,
        dz: 0.8,
        color: COLORS.pcb,
        name: "module-pcb",
      }),
      box3d({
        at: { x: 0, y: 0 },
        z: 0.8,
        size: can,
        dz: spec.height - 0.8,
        color: COLORS.metal,
        name: "shield",
      }),
    ],
  });
}

const keysOf = (table: Record<string, unknown>): string[] => Object.keys(table);

export const CONNECTOR_FAMILIES: FootprintFamily[] = [
  ...USB_FAMILIES,
  ...HEADER_FAMILIES,
  ...WIRE_FAMILIES,
  ...POWER_FAMILIES,
  {
    id: "fpc",
    label: "FPC / FFC connector",
    group: "connectors",
    mount: "smd",
    keywords: ["fpc", "ffc", "flex", "ribbon", "display"],
    params: [
      { key: "pitch", kind: "enum", default: "0.5", options: ["0.5", "1.0"] },
      { key: "pins", kind: "number", default: 24, min: 4, max: 60, multipleOf: 1 },
      DENSITY_PARAM,
    ],
    generate: generateFpc,
  },
  {
    id: "audio-jack",
    label: "3.5 mm audio jack",
    group: "connectors",
    mount: "tht",
    keywords: ["audio", "jack", "3.5mm", "trs", "trrs", "headphone", "minijack"],
    params: [
      { key: "contacts", kind: "enum", default: "TRS", options: keysOf(AUDIO_PINS) },
      DENSITY_PARAM,
    ],
    generate: generateAudioJack,
  },
  {
    id: "barrel-jack",
    label: "DC barrel jack",
    group: "connectors",
    mount: "tht",
    keywords: ["barrel", "dc", "power", "jack", "5.5mm", "2.1mm"],
    params: [DENSITY_PARAM],
    generate: generateBarrelJack,
  },
  {
    id: "microsd",
    label: "MicroSD card socket",
    group: "connectors",
    mount: "smd",
    keywords: ["microsd", "sd", "tf", "card", "socket"],
    params: [],
    generate: generateMicroSd,
  },
  {
    id: "castellated-module",
    label: "Castellated module",
    group: "connectors",
    mount: "smd",
    keywords: ["module", "castellated", "esp32", "wifi", "rp2040", "pico", "nrf52", "bluetooth"],
    params: [{ key: "module", kind: "enum", default: "ESP32-C3-MINI", options: keysOf(MODULES) }],
    generate: generateModule,
  },
];
