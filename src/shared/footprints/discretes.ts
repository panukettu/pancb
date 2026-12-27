import type { EmbeddedFootprint, FootprintGraphic, IpcDensity, Pad } from "../../types.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_FILLETS,
  IPC_THT,
  SILK_BODY_OFFSET,
  SILK_PAD_CLEARANCE,
  type FootprintDraft,
  type FootprintFamily,
  type FootprintParams,
  type Land,
  type LandFamily,
  type Range,
  type Size,
  assembleFootprint,
  box3d,
  compactLandWidth,
  cutoutCylinder,
  densityOf,
  fmt,
  gullWingGoals,
  lineGraphic,
  mm,
  npthPad,
  num,
  padBox,
  pick,
  rowPads,
  solveLand,
  smdPad,
  text,
  thtLand,
  thtPad,
  twoTerminalPads,
} from "./ipc7351.ts";
import { type PassivePackage, passiveLand } from "./passives.ts";

interface SotPackage {
  left: string[];
  right: string[];
  pitch: number;
  span: Range;
  lead: Range;
  width: Range;
  body: Size;
  height: number;
}

const SOT23_3 = {
  span: { min: 2.1, max: 2.64 },
  lead: { min: 0.3, max: 0.6 },
  width: { min: 0.3, max: 0.5 },
};
const SOT23_6 = {
  span: { min: 2.6, max: 3 },
  lead: { min: 0.3, max: 0.6 },
  width: { min: 0.3, max: 0.5 },
};
const SC70 = {
  span: { min: 1.8, max: 2.4 },
  lead: { min: 0.26, max: 0.46 },
  width: { min: 0.15, max: 0.3 },
};

const SOT_PACKAGES: Record<string, SotPackage> = {
  "SOT-23": {
    ...SOT23_3,
    left: ["1", "", "2"],
    right: ["", "3", ""],
    pitch: 0.95,
    body: { w: 1.3, h: 2.9 },
    height: 1.1,
  },
  "SOT-23-5": {
    ...SOT23_6,
    left: ["1", "2", "3"],
    right: ["4", "", "5"],
    pitch: 0.95,
    body: { w: 1.6, h: 2.9 },
    height: 1.45,
  },
  "SOT-23-6": {
    ...SOT23_6,
    left: ["1", "2", "3"],
    right: ["4", "5", "6"],
    pitch: 0.95,
    body: { w: 1.6, h: 2.9 },
    height: 1.45,
  },
  "SOT-23-8": {
    ...SOT23_6,
    width: { min: 0.22, max: 0.38 },
    left: ["1", "2", "3", "4"],
    right: ["5", "6", "7", "8"],
    pitch: 0.65,
    body: { w: 1.6, h: 2.9 },
    height: 1.45,
  },
  "SOT-323": {
    ...SC70,
    width: { min: 0.25, max: 0.4 },
    left: ["1", "", "2"],
    right: ["", "3", ""],
    pitch: 0.65,
    body: { w: 1.25, h: 2 },
    height: 1,
  },
  "SOT-363": {
    ...SC70,
    left: ["1", "2", "3"],
    right: ["4", "5", "6"],
    pitch: 0.65,
    body: { w: 1.25, h: 2 },
    height: 1,
  },
  "SC-70": {
    ...SC70,
    left: ["1", "2", "3"],
    right: ["4", "", "5"],
    pitch: 0.65,
    body: { w: 1.25, h: 2 },
    height: 1,
  },
};

function generateSot(params: FootprintParams): EmbeddedFootprint {
  const name = text(params, "package");
  const pkg = pick(SOT_PACKAGES, name);
  const density = densityOf(params);
  const goals = gullWingGoals(pkg.pitch, density);
  const land = solveLand(pkg, goals);
  const row = {
    pitch: pkg.pitch,
    offset: land.rowSpan / 2,
    land: { w: land.length, h: land.width },
  };
  return assembleFootprint({
    name: `${name}_${density}`,
    family: "sot",
    packageKey: name,
    mount: "smd",
    density,
    pads: [
      ...rowPads({ ...row, side: "left", numbers: pkg.left }),
      ...rowPads({ ...row, side: "right", numbers: pkg.right }),
    ],
    body: { size: pkg.body, height: pkg.height, standoff: 0.05, color: COLORS.body },
    courtyardExcess: goals.courtyard,
    pin1Mark: true,
  });
}

interface TabbedLeads {
  leads: string[];
  span: Range;
  lead: Range;
  width: Range;
  tab: string;
  tabLength: Range;
  tabWidth: Range;
}

type TabbedPackage = {
  pitch: number;
  body: Size;
  bodyX: number;
  height: number;
} & (TabbedLeads | { pattern: () => Pad[] });

function sot89Pads(): Pad[] {
  const outer = rowPads({
    side: "left",
    numbers: ["1", "", "3"],
    pitch: 1.5,
    offset: 1.65,
    land: { w: 2, h: 0.9 },
    shape: "rect",
  });
  const tab = smdPad({
    number: "2",
    at: { x: 0, y: 0 },
    size: { w: 5.3, h: 2.23 },
    shape: "polygon",
  });
  const lower = [
    { x: -2.65, y: -0.48 },
    { x: -0.65, y: -0.48 },
    { x: -0.015, y: -1.115 },
    { x: 2.15, y: -1.115 },
    { x: 2.65, y: -0.615 },
  ];
  const upper = lower.toReversed().map(({ x, y }) => ({ x, y: -y }));
  return [...outer, { ...tab, polygon: [...lower, ...upper] }];
}

const TABBED_PACKAGES: Record<string, TabbedPackage> = {
  "SOT-89": {
    pattern: sot89Pads,
    pitch: 1.5,
    body: { w: 2.5, h: 4.5 },
    bodyX: 0.4,
    height: 1.5,
  },
  "SOT-223": {
    leads: ["1", "2", "3"],
    pitch: 2.3,
    span: { min: 6.7, max: 7.3 },
    lead: { min: 0.7, max: 1.1 },
    width: { min: 0.6, max: 0.84 },
    tab: "4",
    tabLength: { min: 0.7, max: 1.1 },
    tabWidth: { min: 2.9, max: 3.18 },
    body: { w: 3.5, h: 6.5 },
    bodyX: 0,
    height: 1.8,
  },
  "TO-252": {
    leads: ["1", "", "3"],
    pitch: 2.285,
    span: { min: 9.4, max: 10.4 },
    lead: { min: 0.9, max: 1.5 },
    width: { min: 0.64, max: 0.89 },
    tab: "2",
    tabLength: { min: 5, max: 5.5 },
    tabWidth: { min: 5, max: 5.5 },
    body: { w: 6.1, h: 6.6 },
    bodyX: 1.5,
    height: 2.4,
  },
  "TO-263": {
    leads: ["1", "", "3"],
    pitch: 2.54,
    span: { min: 14.6, max: 15.88 },
    lead: { min: 1.27, max: 1.78 },
    width: { min: 0.66, max: 0.91 },
    tab: "2",
    tabLength: { min: 7.8, max: 8.4 },
    tabWidth: { min: 9.65, max: 10.29 },
    body: { w: 9.2, h: 10.2 },
    bodyX: 2.6,
    height: 4.6,
  },
  "SO-8FL": {
    leads: ["1", "2", "3", "4"],
    pitch: 1.27,
    span: { min: 6, max: 6.3 },
    lead: { min: 0.51, max: 0.71 },
    width: { min: 0.33, max: 0.51 },
    tab: "5",
    tabLength: { min: 3.4, max: 3.8 },
    tabWidth: { min: 3.8, max: 4.2 },
    body: { w: 5, h: 6 },
    bodyX: 0,
    height: 1,
  },
};

const PACKAGE_ALIASES: Record<string, string> = { DPAK: "TO-252", D2PAK: "TO-263" };

function tabbedPads(pkg: TabbedPackage, density: IpcDensity): Pad[] {
  if ("pattern" in pkg) {
    return pkg.pattern();
  }
  const goals = gullWingGoals(pkg.pitch, density);
  const land = solveLand(pkg, goals);
  const tab = solveLand({ span: pkg.span, lead: pkg.tabLength, width: pkg.tabWidth }, goals);
  const leads = rowPads({
    side: "left",
    numbers: pkg.leads,
    pitch: pkg.pitch,
    offset: land.rowSpan / 2,
    land: { w: land.length, h: land.width },
  });
  const tabPad = smdPad({
    number: pkg.tab,
    at: { x: tab.rowSpan / 2, y: 0 },
    size: { w: tab.length, h: tab.width },
    shape: "rect",
  });
  return [...leads, tabPad];
}

function generateTabbed(params: FootprintParams): EmbeddedFootprint {
  const requested = text(params, "package");
  const key = PACKAGE_ALIASES[requested] ?? requested;
  const pkg = pick(TABBED_PACKAGES, key);
  const density = densityOf(params);
  return assembleFootprint({
    name: `${requested}_${density}`,
    family: "power-tab",
    packageKey: key,
    mount: "smd",
    density,
    pads: tabbedPads(pkg, density),
    body: {
      size: pkg.body,
      height: pkg.height,
      at: { x: pkg.bodyX, y: 0 },
      standoff: 0.05,
      color: COLORS.body,
    },
    courtyardExcess: gullWingGoals(pkg.pitch, density).courtyard,
    pin1Mark: true,
  });
}

type DiodePackage = PassivePackage & {
  lands: LandFamily;
};

const DIODE_PACKAGES: Record<string, DiodePackage> = {
  "SOD-123": {
    lands: "gull-wing",
    span: { min: 3.55, max: 3.85 },
    lead: { min: 0.25, max: 0.5 },
    width: { min: 0.5, max: 0.7 },
    body: { w: 2.7, h: 1.6 },
    height: 1.35,
  },
  "SOD-323": {
    lands: "gull-wing",
    span: { min: 2.3, max: 2.7 },
    lead: { min: 0.2, max: 0.45 },
    width: { min: 0.25, max: 0.4 },
    body: { w: 1.7, h: 1.25 },
    height: 0.95,
  },
  "SOD-523": {
    lands: "gull-wing",
    pattern: { length: 0.48, width: 0.4, rowSpan: 1.32 },
    body: { w: 1.2, h: 0.8 },
    height: 0.7,
  },
  SMA: {
    lands: "molded",
    span: { min: 4.8, max: 5.28 },
    lead: { min: 0.75, max: 1.52 },
    width: { min: 1.25, max: 1.65 },
    body: { w: 4.3, h: 2.6 },
    height: 2.3,
  },
  SMB: {
    lands: "molded",
    span: { min: 5.21, max: 5.59 },
    lead: { min: 0.76, max: 1.52 },
    width: { min: 1.96, max: 2.21 },
    body: { w: 4.3, h: 3.6 },
    height: 2.3,
  },
  SMC: {
    lands: "molded",
    span: { min: 7.75, max: 8.13 },
    lead: { min: 0.76, max: 1.52 },
    width: { min: 2.9, max: 3.2 },
    body: { w: 6.9, h: 5.9 },
    height: 2.4,
  },
};

function diodeCathodeBar(body: Size, pads: Pad[]): FootprintGraphic[] {
  const [pad1] = pads;
  if (!pad1) {
    return [];
  }
  const x = Math.min(padBox(pad1).minX - SILK_PAD_CLEARANCE, -body.w / 2 - SILK_BODY_OFFSET) - 0.05;
  const halfY = body.h / 2 + SILK_BODY_OFFSET;
  return [lineGraphic("F.SilkS", { x, y: -halfY }, { x, y: halfY })];
}

function resolveDiodeLand(solved: Land, params: FootprintParams): Land {
  const padLength = num(params, "padLength");
  const padWidth = num(params, "padWidth");
  const padSpan = num(params, "padSpan");
  const length = padLength || solved.length;
  const width = padWidth || solved.width;
  const rowSpan = padSpan || solved.rowSpan;
  if ((padLength > 0 || padSpan > 0) && rowSpan - length < 0.3) {
    throw new Error("diode pad span is too narrow for pad length");
  }
  return { length, width, rowSpan };
}

function generateDiode(params: FootprintParams): EmbeddedFootprint {
  const name = text(params, "package");
  const pkg = pick(DIODE_PACKAGES, name);
  const density = densityOf(params);
  const goals = IPC_FILLETS[pkg.lands][density];
  const land = resolveDiodeLand(passiveLand(pkg, goals, density), params);
  const bodySize: Size = {
    w: num(params, "bodyLength") || pkg.body.w,
    h: num(params, "bodyWidth") || pkg.body.h,
  };
  const height = num(params, "bodyHeight") || pkg.height;
  const pads = twoTerminalPads(land, "pattern" in pkg ? "rect" : "roundrect");
  return assembleFootprint({
    name: `D_${name}_${density}`,
    family: "diode",
    packageKey: name,
    mount: "smd",
    density,
    pads,
    body: { size: bodySize, height, color: COLORS.body },
    courtyardExcess: goals.courtyard,
    pin1Mark: true,
    graphics: diodeCathodeBar(bodySize, pads),
  });
}

type ToOrientationMark = "flat-bottom" | "tab-top";

type ToPackage = {
  pitch: number;
  body: Size;
  bodyY?: number;
  height: number;
  standoff: number;
  tabHole?: number;
  tabLength: number;
  orientationMark?: ToOrientationMark;
} & ({ lead: number } | { drill: number; pad: Size });

const INLINE_DRILL = 0.75;

const TO_PACKAGES: Record<string, ToPackage> = {
  "TO-92": {
    pitch: 1.27,
    drill: INLINE_DRILL,
    pad: { w: compactLandWidth(INLINE_DRILL), h: 1.5 },
    body: { w: 4.8, h: 4.2 },
    bodyY: 0.4,
    height: 7.7,
    standoff: 2.5,
    tabLength: 0,
    orientationMark: "flat-bottom",
  },
  "TO-92-Wide": {
    pitch: 2.54,
    lead: 0.77,
    body: { w: 5.2, h: 4.19 },
    bodyY: 0.45,
    height: 7.9,
    standoff: 2.54,
    tabLength: 0,
    orientationMark: "flat-bottom",
  },
  "TO-220": {
    pitch: 2.54,
    lead: 1,
    body: { w: 10, h: 4.5 },
    height: 18.4,
    standoff: 3,
    tabHole: 3.5,
    tabLength: 6.4,
    orientationMark: "tab-top",
  },
  "TO-247": {
    pitch: 5.45,
    lead: 1.4,
    body: { w: 15.9, h: 5 },
    height: 24.8,
    standoff: 4,
    tabHole: 3.6,
    tabLength: 0,
  },
};

const TO_BEND = 3.8;

function toLand(pkg: ToPackage, density: IpcDensity, leadOverride: number) {
  if ("drill" in pkg) {
    const drill = leadOverride ? thtLand(leadOverride, density).drill : pkg.drill;
    return { drill, size: pkg.pad };
  }
  const { drill, pad } = thtLand(leadOverride || pkg.lead, density);
  return { drill, size: { w: Math.min(pad, mm(pkg.pitch - 0.25)), h: pad } };
}

function toPads(pkg: ToPackage, density: IpcDensity, leadOverride: number): Pad[] {
  const { drill, size } = toLand(pkg, density, leadOverride);
  if (leadOverride > 0 && size.w - drill < 0.2) {
    throw new Error("TO lead diameter does not fit package pitch");
  }
  return ["1", "2", "3"].map((number, index) =>
    thtPad({
      number,
      at: { x: (index - 1) * pkg.pitch, y: 0 },
      size,
      drill,
      shape: index === 0 ? "rect" : "oval",
    }),
  );
}

function toHoleCenter(pkg: ToPackage): number {
  return TO_BEND + pkg.height - pkg.standoff - pkg.tabLength / 2 - 1;
}

type ToLayout = Pick<FootprintDraft, "body" | "detailed" | "cutoutTools"> & { extraPads: Pad[] };

function toVerticalSilk(pkg: ToPackage): FootprintGraphic[] {
  if (!pkg.orientationMark) {
    return [];
  }
  const cy = pkg.bodyY ?? 0;
  const halfW = pkg.body.w / 2 - 0.2;
  const y =
    pkg.orientationMark === "flat-bottom" ? cy - pkg.body.h / 2 + 0.25 : cy + pkg.body.h / 2 - 0.35;
  return [lineGraphic("F.SilkS", { x: -halfW, y }, { x: halfW, y })];
}

function toVertical(pkg: ToPackage): ToLayout {
  return {
    body: {
      size: pkg.body,
      ...(pkg.bodyY ? { at: { x: 0, y: pkg.bodyY } } : {}),
      height: pkg.height,
      standoff: pkg.standoff,
      color: COLORS.body,
    },
    extraPads: [],
  };
}

function toHorizontal(pkg: ToPackage): ToLayout {
  const length = pkg.height - pkg.standoff;
  const at = { x: 0, y: TO_BEND + length / 2 };
  const size = { w: pkg.body.w, h: length };
  const hole = { x: 0, y: toHoleCenter(pkg) };
  const tabHole = pkg.tabHole ?? 0;
  return {
    body: { size, at, height: pkg.body.h, color: COLORS.body },
    detailed: [box3d({ at, z: 0, size, dz: pkg.body.h, color: COLORS.body, name: "body" })],
    extraPads: tabHole > 0 ? [npthPad({ at: hole, drill: tabHole })] : [],
    cutoutTools:
      tabHole > 0
        ? [
            cutoutCylinder({
              at: hole,
              z: pkg.body.h,
              radius: 2.75,
              height: 4,
              axis: "z",
              name: "screw-head",
            }),
          ]
        : [],
  };
}

function resolveToPackage(pkg: ToPackage, params: FootprintParams): ToPackage {
  const width = num(params, "bodyWidth") || pkg.body.w;
  const baseY = pkg.bodyY ?? 0;
  const front = num(params, "bodyFront") || pkg.body.h / 2 - baseY;
  const back = num(params, "bodyBack") || pkg.body.h / 2 + baseY;
  const height = num(params, "bodyHeight") || pkg.height;
  if (height <= pkg.standoff) {
    throw new Error("TO body height must exceed standoff");
  }
  const bodyY = mm((back - front) / 2);
  return {
    ...pkg,
    body: { w: width, h: mm(front + back) },
    bodyY: bodyY === 0 ? undefined : bodyY,
    height,
  };
}

function generateTo(params: FootprintParams): EmbeddedFootprint {
  const name = text(params, "package");
  const pkg = resolveToPackage(pick(TO_PACKAGES, name), params);
  const horizontal = text(params, "orientation") === "horizontal";
  const leadOverride = num(params, "leadDiameter");
  const leadSuffix = leadOverride > 0 ? `_Lead${fmt(leadOverride)}mm` : "";
  const density = densityOf(params);
  const { extraPads, ...layout } = horizontal ? toHorizontal(pkg) : toVertical(pkg);
  return assembleFootprint({
    ...layout,
    name: `${name}_${horizontal ? "Horizontal" : "Vertical"}${leadSuffix}_${density}`,
    family: "to-tht",
    packageKey: name,
    mount: "tht",
    density,
    pads: [...toPads(pkg, density, leadOverride), ...extraPads],
    graphics: horizontal ? [] : toVerticalSilk(pkg),
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
  });
}

const keysOf = (table: Record<string, unknown>): string[] => Object.keys(table);

export const DISCRETE_FAMILIES: FootprintFamily[] = [
  {
    id: "sot",
    label: "SOT-23 / SOT-323 / SOT-363 / SC-70",
    group: "discretes",
    mount: "smd",
    keywords: ["transistor", "mosfet", "regulator", "ldo", "sot", "sc-70", "sot-353"],
    params: [
      { key: "package", kind: "enum", default: "SOT-23", options: keysOf(SOT_PACKAGES) },
      DENSITY_PARAM,
    ],
    generate: generateSot,
  },
  {
    id: "power-tab",
    label: "SOT-89 / SOT-223 / DPAK / D2PAK / SO-8FL",
    group: "discretes",
    mount: "smd",
    keywords: [
      "power",
      "tab",
      "regulator",
      "mosfet",
      "dpak",
      "d2pak",
      "to-252",
      "to-263",
      "so-8fl",
    ],
    params: [
      {
        key: "package",
        kind: "enum",
        default: "SOT-223",
        options: [...keysOf(TABBED_PACKAGES), ...keysOf(PACKAGE_ALIASES)],
      },
      DENSITY_PARAM,
    ],
    generate: generateTabbed,
  },
  {
    id: "diode",
    label: "SOD-123 / SOD-323 / SOD-523 / SMA / SMB / SMC",
    group: "discretes",
    mount: "smd",
    keywords: ["diode", "schottky", "zener", "tvs", "rectifier", "sod", "do-214"],
    params: [
      { key: "package", kind: "enum", default: "SOD-123", options: keysOf(DIODE_PACKAGES) },
      { key: "padLength", kind: "number", default: 0, min: 0, max: 10 },
      { key: "padWidth", kind: "number", default: 0, min: 0, max: 10 },
      { key: "padSpan", kind: "number", default: 0, min: 0, max: 20 },
      { key: "bodyLength", kind: "number", default: 0, min: 0, max: 15 },
      { key: "bodyWidth", kind: "number", default: 0, min: 0, max: 15 },
      { key: "bodyHeight", kind: "number", default: 0, min: 0, max: 10 },
      DENSITY_PARAM,
    ],
    generate: generateDiode,
  },
  {
    id: "to-tht",
    label: "TO-92 / TO-220 / TO-247",
    group: "discretes",
    mount: "tht",
    keywords: ["transistor", "regulator", "mosfet", "to-92", "to-220", "to-247", "tht"],
    params: [
      { key: "package", kind: "enum", default: "TO-220", options: keysOf(TO_PACKAGES) },
      {
        key: "orientation",
        kind: "enum",
        default: "vertical",
        options: ["vertical", "horizontal"],
      },
      { key: "leadDiameter", kind: "number", default: 0, min: 0, max: 2 },
      { key: "bodyWidth", kind: "number", default: 0, min: 0, max: 30 },
      { key: "bodyFront", kind: "number", default: 0, min: 0, max: 15 },
      { key: "bodyBack", kind: "number", default: 0, min: 0, max: 15 },
      { key: "bodyHeight", kind: "number", default: 0, min: 0, max: 40 },
      DENSITY_PARAM,
    ],
    generate: generateTo,
  },
];
