import type {
  BodyPrimitive3D,
  EmbeddedFootprint,
  IpcDensity,
  MountType,
  Pad,
} from "../../types.ts";
import { type Shroud, mouthCutout, shroudModel } from "./connector-shroud.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_THT,
  type EnumParam,
  type FootprintFamily,
  type FootprintParams,
  type HolePlacement,
  type Size,
  assembleFootprint,
  box3d,
  centered,
  densityOf,
  enumNumber,
  fmt,
  mm,
  npthPad,
  num,
  pick,
  smdPad,
  text,
  thtLand,
  thtPad,
} from "./ipc7351.ts";

type NonEmpty<T> = [T, ...T[]];
type WireStyle = "vertical" | "right-angle";

/** Signal row at `padY`, mechanical hold-down tabs `tabGap` beyond the outer pins at `tabY`. */
interface SmdLands {
  pad: Size;
  padY: number;
  tab: Size;
  tabGap: number;
  tabY: number;
  bodyY: [number, number];
}

type ThtLands = {
  pad: Size;
  peg?: HolePlacement;
} & ({ lead: number } | { drill: number });

/** `mate` runs along the mating axis, `thick` across it; width is the pin span plus `extra`. */
interface Housing {
  color: string;
  plating: string;
  extra: number;
  mate: number;
  thick: number;
  latch: boolean;
}

interface WireSeries {
  id: string;
  name: string;
  label: string;
  keywords: string[];
  pitches: NonEmpty<string>;
  pins: NonEmpty<string>;
  styles: NonEmpty<WireStyle>;
  smd?: Partial<Record<WireStyle, SmdLands>>;
  tht?: ThtLands;
  housing: Housing;
}

type Lands = { mount: "smd"; spec: SmdLands } | { mount: "tht"; spec: ThtLands };

interface WirePlan {
  series: WireSeries;
  lands: Lands;
  pins: number;
  pitch: number;
  vertical: boolean;
  density: IpcDensity;
}

const IVORY = COLORS.plastic;
const NATURAL = "#ece3cf";
const BEIGE = "#d9c9a3";
const GROVE_WHITE = "#f6f6f2";
const BLACK = COLORS.body;
const TIN = COLORS.metal;
const GOLD = COLORS.gold;

const JST_SH: WireSeries = {
  id: "jst-sh",
  name: "JST_SH",
  label: "JST SH 1.0 mm",
  keywords: ["jst", "sh", "qwiic", "stemma qt", "1.0mm", "1.00", "wire-to-board"],
  pitches: ["1.00"],
  pins: ["2", "3", "4", "5", "6", "8", "10"],
  styles: ["right-angle", "vertical"],
  smd: {
    "right-angle": {
      pad: { w: 0.6, h: 1.55 },
      padY: 2,
      tab: { w: 1.2, h: 1.8 },
      tabGap: 1.3,
      tabY: -1.875,
      bodyY: [-2.575, 1.675],
    },
    vertical: {
      pad: { w: 0.6, h: 1.55 },
      padY: -1.325,
      tab: { w: 1.2, h: 1.8 },
      tabGap: 1.3,
      tabY: 1.2,
      bodyY: [-1.05, 1.9],
    },
  },
  housing: { color: IVORY, plating: TIN, extra: 3, mate: 4.25, thick: 2.95, latch: false },
};

const JST_ACHL: WireSeries = {
  id: "jst-achl",
  name: "JST_ACHL",
  label: "JST ACHL 1.2 mm",
  keywords: ["jst", "ach", "achl", "1.2mm", "1.20", "low-profile", "battery", "wire-to-board"],
  pitches: ["1.20"],
  pins: ["2"],
  styles: ["right-angle"],
  smd: {
    "right-angle": {
      pad: { w: 0.6, h: 1 },
      padY: 1.6,
      tab: { w: 0.7, h: 1.4 },
      tabGap: 1.2,
      tabY: -1.3,
      bodyY: [-2, 1.4],
    },
  },
  housing: { color: IVORY, plating: TIN, extra: 2.6, mate: 3.4, thick: 1.45, latch: false },
};

const JST_ACHF: WireSeries = {
  id: "jst-achf",
  name: "JST_ACHF",
  label: "JST ACHF 1.2 mm",
  keywords: ["jst", "ach", "achf", "1.2mm", "1.20", "wire-to-board"],
  pitches: ["1.20"],
  pins: ["3", "4", "6"],
  styles: ["vertical", "right-angle"],
  smd: {
    vertical: {
      pad: { w: 0.6, h: 1.2 },
      padY: 1.75,
      tab: { w: 0.9, h: 1.6 },
      tabGap: 1.35,
      tabY: -1.4,
      bodyY: [-2.2, 0],
    },
    "right-angle": {
      pad: { w: 0.6, h: 1.2 },
      padY: 1.75,
      tab: { w: 0.9, h: 1.6 },
      tabGap: 1.35,
      tabY: -1.4,
      bodyY: [-2.2, 1.3],
    },
  },
  housing: { color: IVORY, plating: TIN, extra: 2.8, mate: 3.5, thick: 2.2, latch: false },
};

const PICO_EZMATE: WireSeries = {
  id: "molex-pico-ezmate",
  name: "Molex_Pico-EZmate",
  label: "Molex Pico-EZmate 1.2 mm (78171)",
  keywords: ["molex", "pico-ezmate", "ezmate", "78171", "1.2mm", "1.20", "ultra-low"],
  pitches: ["1.20"],
  pins: ["2", "3", "4"],
  styles: ["vertical"],
  smd: {
    vertical: {
      pad: { w: 0.6, h: 0.85 },
      padY: 1.875,
      tab: { w: 0.7, h: 0.8 },
      tabGap: 1.15,
      tabY: -1.9,
      bodyY: [-2.5, 2.1],
    },
  },
  housing: { color: BEIGE, plating: GOLD, extra: 2.5, mate: 3.2, thick: 1.45, latch: false },
};

const JST_GH: WireSeries = {
  id: "jst-gh",
  name: "JST_GH",
  label: "JST GH 1.25 mm",
  keywords: ["jst", "gh", "1.25mm", "1.25", "positive-lock", "pixhawk", "wire-to-board"],
  pitches: ["1.25"],
  pins: ["2", "3", "4", "5", "6"],
  styles: ["right-angle", "vertical"],
  smd: {
    "right-angle": {
      pad: { w: 0.6, h: 1.7 },
      padY: 1.85,
      tab: { w: 1, h: 2.7 },
      tabGap: 1.85,
      tabY: -1.35,
      bodyY: [-2.45, 1.6],
    },
    vertical: {
      pad: { w: 0.6, h: 1.7 },
      padY: -1.95,
      tab: { w: 1, h: 2.8 },
      tabGap: 1.85,
      tabY: 1.4,
      bodyY: [-1.75, 2.5],
    },
  },
  housing: { color: IVORY, plating: TIN, extra: 4, mate: 5.1, thick: 4.25, latch: true },
};

const PICOBLADE: WireSeries = {
  id: "molex-picoblade",
  name: "Molex_PicoBlade",
  label: "Molex PicoBlade 1.25 mm",
  keywords: ["molex", "picoblade", "53047", "53048", "53261", "53398", "1.25mm", "1.25"],
  pitches: ["1.25"],
  pins: ["2", "3", "4", "6", "8"],
  styles: ["vertical", "right-angle"],
  tht: { drill: 0.5, pad: { w: 1, h: 1.3 } },
  smd: {
    vertical: {
      pad: { w: 0.8, h: 1.3 },
      padY: 1.25,
      tab: { w: 2.1, h: 3 },
      tabGap: 2.55,
      tabY: -1.5,
      bodyY: [-2.6, 1.2],
    },
    "right-angle": {
      pad: { w: 0.8, h: 1.6 },
      padY: 2.4,
      tab: { w: 2.1, h: 3 },
      tabGap: 2.55,
      tabY: -0.5,
      bodyY: [-2.6, 1.6],
    },
  },
  housing: { color: NATURAL, plating: TIN, extra: 3.2, mate: 4.6, thick: 3.2, latch: false },
};

const JST_ZH: WireSeries = {
  id: "jst-zh",
  name: "JST_ZH",
  label: "JST ZH 1.5 mm",
  keywords: ["jst", "zh", "1.5mm", "1.50", "wire-to-board"],
  pitches: ["1.50"],
  pins: ["2", "3", "4", "5", "6"],
  styles: ["vertical", "right-angle"],
  tht: { drill: 0.7, pad: { w: 1.2, h: 1.35 } },
  smd: {
    vertical: {
      pad: { w: 0.7, h: 3.7 },
      padY: -0.7,
      tab: { w: 1.5, h: 2.3 },
      tabGap: 2.05,
      tabY: 1.4,
      bodyY: [-0.55, 3.15],
    },
    "right-angle": {
      pad: { w: 0.7, h: 2.7 },
      padY: 1.65,
      tab: { w: 1.1, h: 1.9 },
      tabGap: 1.95,
      tabY: -2.05,
      bodyY: [-4, 2],
    },
  },
  housing: { color: IVORY, plating: TIN, extra: 3, mate: 6.5, thick: 3.5, latch: false },
};

const JST_PH: WireSeries = {
  id: "jst-ph",
  name: "JST_PH",
  label: "JST PH 2.0 mm",
  keywords: ["jst", "ph", "2.0mm", "2.00", "battery", "lipo", "wire-to-board"],
  pitches: ["2.00"],
  pins: ["2", "3", "4", "6"],
  styles: ["vertical", "right-angle"],
  tht: { drill: 0.75, pad: { w: 1.2, h: 1.75 } },
  smd: {
    vertical: {
      pad: { w: 1, h: 5.5 },
      padY: -0.5,
      tab: { w: 1.6, h: 3 },
      tabGap: 2.4,
      tabY: 1.75,
      bodyY: [-0.75, 4.25],
    },
    "right-angle": {
      pad: { w: 1, h: 3.5 },
      padY: 2.85,
      tab: { w: 1.5, h: 3.4 },
      tabGap: 2.35,
      tabY: -2.9,
      bodyY: [-4.4, 3.2],
    },
  },
  housing: { color: IVORY, plating: TIN, extra: 3.9, mate: 6, thick: 4.5, latch: false },
};

const JST_PA: WireSeries = {
  id: "jst-pa",
  name: "JST_PA",
  label: "JST PA 2.0 mm positive-lock",
  keywords: ["jst", "pa", "2.0mm", "2.00", "positive-lock", "wire-to-board"],
  pitches: ["2.00"],
  pins: ["2", "3", "4", "6"],
  styles: ["vertical", "right-angle"],
  tht: { lead: 0.64, pad: { w: 1.35, h: 1.9 } },
  housing: { color: IVORY, plating: TIN, extra: 4, mate: 7.9, thick: 4.8, latch: true },
};

const EDAC_140: WireSeries = {
  id: "edac-140",
  name: "EDAC_140",
  label: "EDAC 140 shrouded header 2.0 mm",
  keywords: ["edac", "140", "shrouded", "2.0mm", "2.00", "wire-to-board"],
  pitches: ["2.00"],
  pins: ["2"],
  styles: ["vertical", "right-angle"],
  tht: { lead: 0.64, pad: { w: 1.35, h: 1.9 } },
  housing: { color: BLACK, plating: GOLD, extra: 2.8, mate: 6, thick: 4.2, latch: false },
};

const GROVE: WireSeries = {
  id: "grove",
  name: "Seeed_Grove",
  label: "Grove 4-pin 2.0 mm",
  keywords: ["grove", "seeed", "hy2.0", "4-pin", "i2c", "2.0mm", "2.00", "buckle"],
  pitches: ["2.00"],
  pins: ["4"],
  styles: ["vertical", "right-angle"],
  tht: { lead: 0.64, pad: { w: 1.35, h: 1.9 } },
  smd: {
    vertical: {
      pad: { w: 1, h: 2.8 },
      padY: 3,
      tab: { w: 1.8, h: 3.2 },
      tabGap: 3,
      tabY: -1.8,
      bodyY: [-3.4, 1.4],
    },
    "right-angle": {
      pad: { w: 1, h: 2.8 },
      padY: 3,
      tab: { w: 1.8, h: 3.2 },
      tabGap: 3,
      tabY: -1.8,
      bodyY: [-3.4, 2.9],
    },
  },
  housing: { color: GROVE_WHITE, plating: TIN, extra: 4, mate: 6.3, thick: 4.8, latch: true },
};

const JST_XH: WireSeries = {
  id: "jst-xh",
  name: "JST_XH",
  label: "JST XH 2.50 mm",
  keywords: ["jst", "xh", "2.5mm", "2.50", "balance", "wire-to-board"],
  pitches: ["2.50"],
  pins: ["2", "3", "4", "5", "6", "8"],
  styles: ["vertical", "right-angle"],
  tht: { lead: 0.8, pad: { w: 1.7, h: 2 } },
  housing: { color: IVORY, plating: TIN, extra: 4.9, mate: 7, thick: 6.1, latch: false },
};

const JST_SM: WireSeries = {
  id: "jst-sm",
  name: "JST_SM",
  label: "JST SM 2.54 mm",
  keywords: ["jst", "sm", "2.54mm", "2.54", "led strip", "shrouded", "wire-to-board"],
  pitches: ["2.54"],
  pins: ["2", "3", "4", "5", "6", "8"],
  styles: ["vertical", "right-angle"],
  tht: { lead: 0.8, pad: { w: 1.7, h: 2 } },
  housing: { color: BLACK, plating: TIN, extra: 4.9, mate: 8, thick: 5.9, latch: true },
};

const NANO_FIT: WireSeries = {
  id: "molex-nano-fit",
  name: "Molex_Nano-Fit",
  label: "Molex Nano-Fit 2.5 mm power",
  keywords: ["molex", "nano-fit", "nanofit", "105310", "105313", "power", "2.54", "2.50"],
  pitches: ["2.54", "2.50"],
  pins: ["2", "3", "4"],
  styles: ["vertical", "right-angle"],
  tht: { lead: 0.8, pad: { w: 1.7, h: 2.2 }, peg: { at: { x: 0, y: -2.7 }, drill: 1.3 } },
  housing: { color: BLACK, plating: TIN, extra: 4.4, mate: 9, thick: 6.2, latch: true },
};

const WIRE_SERIES: WireSeries[] = [
  JST_SH,
  JST_ACHL,
  JST_ACHF,
  PICO_EZMATE,
  JST_GH,
  PICOBLADE,
  JST_ZH,
  JST_PH,
  JST_PA,
  EDAC_140,
  GROVE,
  JST_XH,
  JST_SM,
  NANO_FIT,
];

const JST_UMBRELLA: Record<string, WireSeries> = {
  SH: JST_SH,
  GH: JST_GH,
  ZH: JST_ZH,
  PH: JST_PH,
  XH: JST_XH,
};

const mountsOf = (series: WireSeries): NonEmpty<string> =>
  series.tht ? ["tht", ...(series.smd ? ["smd"] : [])] : ["smd"];

function landsOf(series: WireSeries, mount: string, style: string): Lands {
  const smd = series.smd?.[style === "vertical" ? "vertical" : "right-angle"];
  if (mount === "smd" && smd) {
    return { mount: "smd", spec: smd };
  }
  if (mount === "tht" && series.tht) {
    return { mount: "tht", spec: series.tht };
  }
  throw new Error(`${series.id} has no ${style} ${mount} variant`);
}

function wirePlan(series: WireSeries, params: FootprintParams): WirePlan {
  return {
    series,
    lands: landsOf(series, text(params, "mount"), text(params, "style")),
    pins: Number.parseInt(text(params, "pins"), 10),
    pitch: enumNumber(params, "pitch"),
    vertical: text(params, "style") === "vertical",
    density: densityOf(params),
  };
}

function jstPlan(params: FootprintParams): WirePlan {
  const series = pick(JST_UMBRELLA, text(params, "series"));
  return {
    series,
    lands: landsOf(series, mountsOf(series)[0], series.styles[0]),
    pins: num(params, "pins"),
    pitch: Number.parseFloat(series.pitches[0]),
    vertical: series.styles[0] === "vertical",
    density: densityOf(params),
  };
}

function housingSpan({ series, lands, vertical }: WirePlan): [number, number] {
  if (series === JST_XH) {
    // JST XH drawing, B*B-XH-A and S*B-XH-A (C = 9.2 mm).
    return vertical ? [-3.4, 2.35] : [-9.2, -2.2];
  }
  if (lands.mount === "smd") {
    return lands.spec.bodyY;
  }
  const { thick, mate } = series.housing;
  const back = lands.spec.pad.h / 2;
  return vertical ? [-thick / 2, thick / 2] : [back - mate, back];
}

function housingOf(plan: WirePlan): Shroud {
  const { housing } = plan.series;
  const [front, back] = housingSpan(plan);
  return {
    at: { x: 0, y: mm((front + back) / 2) },
    size: { w: mm((plan.pins - 1) * plan.pitch + housing.extra), h: mm(back - front) },
    height: plan.vertical ? housing.mate : housing.thick,
    wall: mm(Math.max(0.3, plan.pitch * 0.3)),
    color: housing.color,
    mouth: plan.vertical ? "top" : "front",
  };
}

const tabX = (lands: SmdLands, xs: number[]): number => mm(Math.max(...xs) + lands.tabGap);

function smdWirePads(lands: SmdLands, xs: number[]): Pad[] {
  const reach = tabX(lands, xs);
  return [
    ...xs.map((x, i) =>
      smdPad({ number: String(i + 1), at: { x, y: lands.padY }, size: lands.pad, shape: "rect" }),
    ),
    ...[-reach, reach].map((x) =>
      smdPad({ number: "MP", at: { x, y: lands.tabY }, size: lands.tab, shape: "rect" }),
    ),
  ];
}

function xhDrill(plan: WirePlan): number {
  return plan.vertical && plan.pins === 2 ? 1 : 0.95;
}

function thtWirePads(lands: ThtLands, xs: number[], plan: WirePlan): Pad[] {
  const land =
    "drill" in lands
      ? { drill: lands.drill, pad: lands.pad.w }
      : thtLand(lands.lead, plan.density, plan.pitch - 0.25);
  const drill = plan.series === JST_XH ? xhDrill(plan) : land.drill;
  const size = { w: Math.min(lands.pad.w, land.pad), h: lands.pad.h };
  const pegs = lands.peg ? [npthPad(lands.peg)] : [];
  const pins = xs.map((x, i) =>
    thtPad({
      number: String(i + 1),
      at: { x, y: 0 },
      size,
      drill,
      shape: i === 0 ? "rect" : "oval",
    }),
  );
  return [...pins, ...pegs];
}

function holdDowns(lands: SmdLands, xs: number[], shroud: Shroud): BodyPrimitive3D[] {
  const reach = tabX(lands, xs);
  const size = { w: lands.tab.w * 0.5, h: lands.tab.h * 0.7 };
  return [-reach, reach].map((x, i) =>
    box3d({
      at: { x, y: lands.tabY },
      z: 0,
      size,
      dz: shroud.height * 0.6,
      color: COLORS.metal,
      name: `hold-down-${i + 1}`,
    }),
  );
}

function xhModel(shroud: Shroud, xs: number[]): BodyPrimitive3D[] {
  const shell = shroudModel({ shroud, xs, pin: 0.64, pinColor: TIN, round: false, latch: false });
  if (shroud.mouth === "top") {
    return shell.map((piece) => (piece.name?.startsWith("contact-") ? { ...piece, y: 0 } : piece));
  }
  const ends = [-1, 1].map((sign) =>
    box3d({
      at: { x: sign * (shroud.size.w / 2 - 0.6), y: 0.05 },
      size: { w: 1.2, h: 4.5 },
      z: 0,
      dz: shroud.height,
      color: shroud.color,
      name: "support",
    }),
  );
  const bends = xs.flatMap((x) => [
    box3d({
      at: { x, y: -1.1 },
      size: { w: 0.64, h: 2.2 },
      z: 2.73,
      dz: 0.64,
      color: TIN,
      name: "bend",
    }),
    box3d({
      at: { x, y: 0 },
      size: { w: 0.64, h: 0.64 },
      z: 0,
      dz: 3.37,
      color: TIN,
      name: "post",
    }),
  ]);
  return [...shell, ...ends, ...bends];
}

function wireModel(plan: WirePlan, shroud: Shroud, xs: number[]): BodyPrimitive3D[] {
  if (plan.series === JST_XH) {
    return xhModel(shroud, xs);
  }
  const { housing } = plan.series;
  const shell = shroudModel({
    shroud,
    xs,
    pin: mm(Math.max(0.2, plan.pitch * 0.26)),
    pinColor: housing.plating,
    round: false,
    latch: housing.latch,
  });
  return plan.lands.mount === "smd" ? [...shell, ...holdDowns(plan.lands.spec, xs, shroud)] : shell;
}

function wirePads(plan: WirePlan, xs: number[]): Pad[] {
  return plan.lands.mount === "smd"
    ? smdWirePads(plan.lands.spec, xs)
    : thtWirePads(plan.lands.spec, xs, plan);
}

function wireFootprint(plan: WirePlan): EmbeddedFootprint {
  const { series, lands } = plan;
  const xs = centered(plan.pins, plan.pitch);
  const shroud = housingOf(plan);
  const style = plan.vertical ? "Vertical" : "Horizontal";
  return assembleFootprint({
    name: `${series.name}_${plan.pins}P_P${fmt(plan.pitch)}mm_${style}_${lands.mount.toUpperCase()}_${plan.density}`,
    family: series.id,
    packageKey: `${series.id}-${plan.pins}-${fmt(plan.pitch)}-${style.toLowerCase()}-${lands.mount}`,
    mount: lands.mount,
    density: plan.density,
    pads: wirePads(plan, xs),
    body: { size: shroud.size, at: shroud.at, height: shroud.height, color: shroud.color },
    detailed: wireModel(plan, shroud, xs),
    courtyardExcess: IPC_THT[plan.density].courtyard,
    pin1Mark: true,
    cutoutTools: [mouthCutout(shroud, `${series.id}-plug`)],
  });
}

const enumParam = (key: string, options: NonEmpty<string>): EnumParam => ({
  key,
  kind: "enum",
  default: options[0],
  options,
});

function familyMount(series: WireSeries): MountType {
  if (series.smd && series.tht) {
    return "hybrid";
  }
  return series.tht ? "tht" : "smd";
}

function wireFamily(series: WireSeries): FootprintFamily {
  return {
    id: series.id,
    label: series.label,
    group: "connectors",
    mount: familyMount(series),
    keywords: series.keywords,
    params: [
      enumParam("pins", series.pins),
      enumParam("pitch", series.pitches),
      enumParam("mount", mountsOf(series)),
      enumParam("style", series.styles),
      DENSITY_PARAM,
    ],
    generate: (params) => wireFootprint(wirePlan(series, params)),
  };
}

export const WIRE_FAMILIES: FootprintFamily[] = [
  {
    id: "jst",
    label: "JST wire-to-board",
    group: "connectors",
    mount: "hybrid",
    keywords: ["jst", "sh", "gh", "zh", "ph", "xh", "qwiic", "stemma", "battery"],
    params: [
      { key: "series", kind: "enum", default: "PH", options: Object.keys(JST_UMBRELLA) },
      { key: "pins", kind: "number", default: 2, min: 2, max: 16, multipleOf: 1 },
      DENSITY_PARAM,
    ],
    generate: (params) => wireFootprint(jstPlan(params)),
  },
  ...WIRE_SERIES.map(wireFamily),
];
