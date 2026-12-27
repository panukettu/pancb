import type { EmbeddedFootprint, IpcDensity, Pad, Point2D } from "../../types.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_BGA,
  IPC_FILLETS,
  IPC_THT,
  type FootprintFamily,
  type FootprintParams,
  type LeadDims,
  type ParamSpec,
  type Range,
  type Size,
  assembleFootprint,
  autoPasteGrid,
  bgaLand,
  densityOf,
  dualRowPads,
  enumNumber,
  exposedPad,
  flag,
  fmt,
  gullWingGoals,
  list,
  mm,
  num,
  pick,
  quadRowPads,
  rowPoints,
  smdPad,
  solveLand,
  text,
  thermalVias,
  thtLand,
  thtPad,
} from "./ipc7351.ts";

interface DualDefaults {
  id: string;
  label: string;
  pins: number;
  pitch: number;
  span: Range;
  lead: Range;
  width: Range;
  bodyWidth: number;
  height: number;
}

const DUAL_GULL_WING: DualDefaults[] = [
  {
    id: "soic",
    label: "SOIC",
    pins: 8,
    pitch: 1.27,
    span: { min: 5.8, max: 6.2 },
    lead: { min: 0.4, max: 1.27 },
    width: { min: 0.31, max: 0.51 },
    bodyWidth: 3.9,
    height: 1.75,
  },
  {
    id: "sop",
    label: "SOP",
    pins: 16,
    pitch: 1.27,
    span: { min: 10, max: 10.65 },
    lead: { min: 0.4, max: 1.27 },
    width: { min: 0.31, max: 0.51 },
    bodyWidth: 7.5,
    height: 2.65,
  },
  {
    id: "ssop",
    label: "SSOP",
    pins: 20,
    pitch: 0.65,
    span: { min: 7.4, max: 8.2 },
    lead: { min: 0.55, max: 0.95 },
    width: { min: 0.22, max: 0.38 },
    bodyWidth: 5.3,
    height: 2,
  },
  {
    id: "tssop",
    label: "TSSOP",
    pins: 14,
    pitch: 0.65,
    span: { min: 6.2, max: 6.6 },
    lead: { min: 0.45, max: 0.75 },
    width: { min: 0.19, max: 0.3 },
    bodyWidth: 4.4,
    height: 1.2,
  },
  {
    id: "msop",
    label: "MSOP",
    pins: 8,
    pitch: 0.65,
    span: { min: 4.75, max: 5.05 },
    lead: { min: 0.4, max: 0.7 },
    width: { min: 0.22, max: 0.38 },
    bodyWidth: 3,
    height: 1.1,
  },
  {
    id: "qsop",
    label: "QSOP",
    pins: 16,
    pitch: 0.635,
    span: { min: 5.8, max: 6.2 },
    lead: { min: 0.4, max: 1.27 },
    width: { min: 0.2, max: 0.3 },
    bodyWidth: 3.9,
    height: 1.75,
  },
];

const rangeParams = (key: string, range: Range, max: number): ParamSpec[] => [
  { key: `${key}Min`, kind: "number", default: range.min, min: 0.05, max },
  { key: `${key}Max`, kind: "number", default: range.max, min: 0.05, max },
];

const rangeOf = (params: FootprintParams, key: string): Range => ({
  min: num(params, `${key}Min`),
  max: num(params, `${key}Max`),
});

const EP_PARAMS: ParamSpec[] = [
  { key: "epWidth", kind: "number", default: 0, min: 0, max: 30 },
  { key: "epLength", kind: "number", default: 0, min: 0, max: 30 },
];

function dualParams(defaults: DualDefaults): ParamSpec[] {
  return [
    { key: "pins", kind: "number", default: defaults.pins, min: 4, max: 80, multipleOf: 2 },
    { key: "pitch", kind: "number", default: defaults.pitch, min: 0.4, max: 1.27 },
    ...rangeParams("span", defaults.span, 20),
    ...rangeParams("lead", defaults.lead, 3),
    ...rangeParams("leadWidth", defaults.width, 2),
    { key: "bodyWidth", kind: "number", default: defaults.bodyWidth, min: 1, max: 20 },
    { key: "bodyLength", kind: "number", default: 0, min: 0, max: 40 },
    { key: "height", kind: "number", default: defaults.height, min: 0.5, max: 5 },
    ...EP_PARAMS,
    DENSITY_PARAM,
  ];
}

interface EpPlan {
  size: Size;
  pads: Pad[];
  label: string;
}

function epPlan(params: FootprintParams, number: string): EpPlan {
  const size = { w: num(params, "epWidth"), h: num(params, "epLength") };
  if (size.w === 0 || size.h === 0) {
    return { size, pads: [], label: "" };
  }
  return {
    size,
    pads: [exposedPad({ number, size, paste: autoPasteGrid(size) })],
    label: `_EP${fmt(size.w)}x${fmt(size.h)}mm`,
  };
}

function generateDual(defaults: DualDefaults, params: FootprintParams): EmbeddedFootprint {
  const pins = num(params, "pins");
  const pitch = num(params, "pitch");
  const density = densityOf(params);
  const goals = gullWingGoals(pitch, density);
  const dims: LeadDims = {
    span: rangeOf(params, "span"),
    lead: rangeOf(params, "lead"),
    width: rangeOf(params, "leadWidth"),
  };
  const body = {
    w: num(params, "bodyWidth"),
    h: num(params, "bodyLength") || mm((pins / 2 - 1) * pitch + 1.1),
  };
  const ep = epPlan(params, String(pins + 1));
  return assembleFootprint({
    name: `${defaults.label}-${pins}${ep.label ? "-1EP" : ""}_${fmt(body.w)}x${fmt(body.h)}mm_P${fmt(pitch)}mm${ep.label}_${density}`,
    family: defaults.id,
    packageKey: `${defaults.id}-${pins}`,
    mount: "smd",
    density,
    pads: [...dualRowPads(pins, pitch, solveLand(dims, goals)), ...ep.pads],
    body: { size: body, height: num(params, "height"), standoff: 0.1, color: COLORS.body },
    courtyardExcess: goals.courtyard,
    pin1Mark: true,
  });
}

const dualFamily = (defaults: DualDefaults): FootprintFamily => ({
  id: defaults.id,
  label: defaults.label,
  group: "leaded-ics",
  mount: "smd",
  keywords: ["ic", "gull-wing", "small-outline", defaults.label.toLowerCase(), "exposed pad"],
  params: dualParams(defaults),
  generate: (params) => generateDual(defaults, params),
});

const QFP_LEAD_WIDTHS: Record<string, Range> = {
  "0.4": { min: 0.13, max: 0.23 },
  "0.5": { min: 0.17, max: 0.27 },
  "0.65": { min: 0.22, max: 0.38 },
  "0.8": { min: 0.3, max: 0.45 },
};

const QFP_BODIES = [5, 7, 10, 12, 14, 20, 24, 28, 32];

function qfpBody(params: FootprintParams, perSide: number, pitch: number): number {
  const needed = (perSide - 1) * pitch + 1;
  const body = num(params, "bodySize") || QFP_BODIES.find((size) => size >= needed);
  if (body === undefined || body < needed) {
    throw new Error(`${perSide} pins per side at ${pitch} mm pitch do not fit the QFP body`);
  }
  return body;
}

function squareEp(size: number, number: string): Pad[] {
  if (size === 0) {
    return [];
  }
  const square = { w: size, h: size };
  return [exposedPad({ number, size: square, paste: autoPasteGrid(square) })];
}

function generateQfp(label: string, params: FootprintParams): EmbeddedFootprint {
  const pins = num(params, "pins");
  const pitch = enumNumber(params, "pitch");
  const density = densityOf(params);
  const goals = gullWingGoals(pitch, density);
  const body = qfpBody(params, pins / 4, pitch);
  const land = solveLand(
    {
      span: { min: body + 1.8, max: body + 2.2 },
      lead: { min: 0.45, max: 0.75 },
      width: pick(QFP_LEAD_WIDTHS, text(params, "pitch")),
    },
    goals,
  );
  const epSize = num(params, "epSize");
  const ep = squareEp(epSize, String(pins + 1));
  return assembleFootprint({
    name: `${label}-${pins}${ep.length > 0 ? `-1EP_EP${fmt(epSize)}mm` : ""}_${fmt(body)}x${fmt(body)}mm_P${fmt(pitch)}mm_${density}`,
    family: label.toLowerCase(),
    packageKey: `${label}-${pins}`,
    mount: "smd",
    density,
    pads: [...quadRowPads(pins / 4, pitch, [land, land]), ...ep],
    body: { size: { w: body, h: body }, height: num(params, "height"), color: COLORS.body },
    courtyardExcess: goals.courtyard,
    pin1Mark: true,
  });
}

const qfpFamily = (
  label: string,
  pins: number,
  pitch: string,
  height: number,
): FootprintFamily => ({
  id: label.toLowerCase(),
  label,
  group: "leaded-ics",
  mount: "smd",
  keywords: ["ic", "quad flat", "microcontroller", "mcu", label.toLowerCase()],
  params: [
    { key: "pins", kind: "number", default: pins, min: 32, max: 144, multipleOf: 4 },
    { key: "pitch", kind: "enum", default: pitch, options: Object.keys(QFP_LEAD_WIDTHS) },
    { key: "bodySize", kind: "number", default: 0, min: 0, max: 40 },
    { key: "height", kind: "number", default: height, min: 0.8, max: 3 },
    { key: "epSize", kind: "number", default: 0, min: 0, max: 30 },
    DENSITY_PARAM,
  ],
  generate: (params) => generateQfp(label, params),
});

const DIP_PITCH = 2.54;
const DIP_LEAD = 0.6;

function inlinePads(points: Point2D[], density: IpcDensity): Pad[] {
  const land = thtLand(DIP_LEAD, density, DIP_PITCH - 0.3);
  return points.map((at, index) =>
    thtPad({
      number: String(index + 1),
      at,
      size: { w: land.pad, h: land.pad },
      drill: land.drill,
      shape: index === 0 ? "rect" : "circle",
    }),
  );
}

function generateDip(params: FootprintParams): EmbeddedFootprint {
  const pins = num(params, "pins");
  const row = enumNumber(params, "rowSpacing");
  const length = num(params, "bodyLength");
  const suffix = length ? `_L${fmt(length)}mm` : "";
  const density = densityOf(params);
  const half = pins / 2;
  const points = [
    ...rowPoints("left", half, DIP_PITCH, row / 2),
    ...rowPoints("right", half, DIP_PITCH, row / 2),
  ];
  return assembleFootprint({
    name: `DIP-${pins}_W${fmt(row)}mm${suffix}_${density}`,
    family: "dip",
    packageKey: `dip-${pins}`,
    mount: "tht",
    density,
    pads: inlinePads(points, density),
    body: {
      size: { w: row - 1.27, h: length || half * DIP_PITCH },
      height: 4.2,
      standoff: 0.5,
      color: COLORS.body,
    },
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
  });
}

function generateSip(params: FootprintParams): EmbeddedFootprint {
  const pins = num(params, "pins");
  const density = densityOf(params);
  const points = rowPoints("bottom", pins, DIP_PITCH, 0);
  return assembleFootprint({
    name: `SIP-${pins}_P2.54mm_${density}`,
    family: "sip",
    packageKey: `sip-${pins}`,
    mount: "tht",
    density,
    pads: inlinePads(points, density),
    body: { size: { w: pins * DIP_PITCH, h: 3 }, height: 8.5, standoff: 0.5, color: COLORS.body },
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
  });
}

interface LeadlessDefaults {
  id: string;
  label: string;
  sides: 2 | 4;
  pins: number;
  pitch: number;
  terminalWidth?: Range;
  body: Size;
  ep: Size;
  height: number;
}

const LEADLESS: LeadlessDefaults[] = [
  {
    id: "qfn",
    label: "QFN",
    sides: 4,
    pins: 32,
    pitch: 0.5,
    body: { w: 5, h: 5 },
    ep: { w: 3.45, h: 3.45 },
    height: 0.9,
  },
  {
    id: "mlf",
    label: "MLF",
    sides: 4,
    pins: 28,
    pitch: 0.4,
    terminalWidth: { min: 0.17, max: 0.25 },
    body: { w: 4, h: 4 },
    ep: { w: 2.6, h: 2.6 },
    height: 0.9,
  },
  {
    id: "dfn",
    label: "DFN",
    sides: 2,
    pins: 8,
    pitch: 0.5,
    body: { w: 3, h: 3 },
    ep: { w: 1.6, h: 2.4 },
    height: 0.8,
  },
  {
    id: "son",
    label: "SON",
    sides: 2,
    pins: 8,
    pitch: 0.65,
    body: { w: 3, h: 3 },
    ep: { w: 1.65, h: 2.4 },
    height: 0.8,
  },
];

function leadlessParams(d: LeadlessDefaults): ParamSpec[] {
  return [
    {
      key: "pins",
      kind: "number",
      default: d.pins,
      min: d.sides * 2,
      max: 120,
      multipleOf: d.sides,
    },
    { key: "pitch", kind: "number", default: d.pitch, min: 0.35, max: 1.27 },
    { key: "bodyWidth", kind: "number", default: d.body.w, min: 1, max: 15 },
    { key: "bodyLength", kind: "number", default: d.body.h, min: 1, max: 15 },
    ...rangeParams("terminal", { min: 0.3, max: 0.5 }, 2),
    ...rangeParams("terminalWidth", d.terminalWidth ?? { min: 0.18, max: 0.3 }, 1),
    { key: "epWidth", kind: "number", default: d.ep.w, min: 0, max: 13 },
    { key: "epLength", kind: "number", default: d.ep.h, min: 0, max: 13 },
    { key: "pasteRows", kind: "number", default: 0, min: 0, max: 10, multipleOf: 1 },
    { key: "pasteCols", kind: "number", default: 0, min: 0, max: 10, multipleOf: 1 },
    { key: "thermalVias", kind: "boolean", default: true },
    { key: "viaDrill", kind: "number", default: 0.3, min: 0.2, max: 0.5 },
    { key: "viaPitch", kind: "number", default: 1, min: 0.6, max: 2 },
    { key: "height", kind: "number", default: d.height, min: 0.3, max: 2 },
    DENSITY_PARAM,
  ];
}

function leadlessPads(d: LeadlessDefaults, params: FootprintParams, density: IpcDensity): Pad[] {
  const pins = num(params, "pins");
  const pitch = num(params, "pitch");
  const goals = IPC_FILLETS.leadless[density];
  const terminal = { lead: rangeOf(params, "terminal"), width: rangeOf(params, "terminalWidth") };
  const across = solveLand(
    {
      ...terminal,
      span: { min: num(params, "bodyWidth") - 0.1, max: num(params, "bodyWidth") + 0.1 },
    },
    goals,
  );
  if (d.sides === 2) {
    return dualRowPads(pins, pitch, across);
  }
  const along = solveLand(
    {
      ...terminal,
      span: { min: num(params, "bodyLength") - 0.1, max: num(params, "bodyLength") + 0.1 },
    },
    goals,
  );
  return quadRowPads(pins / 4, pitch, [across, along]);
}

function leadlessEp(params: FootprintParams, number: string): EpPlan & { vias: Pad[] } {
  const plan = epPlan(params, number);
  const auto = autoPasteGrid(plan.size);
  const paste = {
    rows: num(params, "pasteRows") || auto.rows,
    cols: num(params, "pasteCols") || auto.cols,
    gapMm: auto.gapMm,
  };
  const viaSpec = {
    number,
    area: plan.size,
    drill: num(params, "viaDrill"),
    pitch: num(params, "viaPitch"),
  };
  const vias = plan.pads.length > 0 && flag(params, "thermalVias") ? thermalVias(viaSpec) : [];
  return { ...plan, pads: plan.pads.map((pad) => ({ ...pad, pasteSegmented: paste })), vias };
}

function generateLeadless(d: LeadlessDefaults, params: FootprintParams): EmbeddedFootprint {
  const pins = num(params, "pins");
  const density = densityOf(params);
  const body = { w: num(params, "bodyWidth"), h: num(params, "bodyLength") };
  const ep = leadlessEp(params, String(pins + 1));
  return assembleFootprint({
    name: `${d.label}-${pins}${ep.label ? "-1EP" : ""}_${fmt(body.w)}x${fmt(body.h)}mm_P${fmt(num(params, "pitch"))}mm${ep.label}_${density}`,
    family: d.id,
    packageKey: `${d.id}-${pins}`,
    mount: "smd",
    density,
    pads: [...leadlessPads(d, params, density), ...ep.pads],
    vias: ep.vias,
    body: { size: body, height: num(params, "height"), color: COLORS.body },
    courtyardExcess: IPC_FILLETS.leadless[density].courtyard,
    pin1Mark: true,
  });
}

const leadlessFamily = (d: LeadlessDefaults): FootprintFamily => ({
  id: d.id,
  label: d.label,
  group: "arrays",
  mount: "smd",
  keywords: ["ic", "leadless", "exposed pad", "thermal", "no-lead", d.id],
  params: leadlessParams(d),
  generate: (params) => generateLeadless(d, params),
});

/** JEDEC ball-row letters: I, O, Q, S, X and Z are never used. */
const JEDEC_ROWS = "ABCDEFGHJKLMNPRTUVWY";

export function bgaRowLabel(index: number): string {
  const count = JEDEC_ROWS.length;
  if (index < count) {
    return JEDEC_ROWS.charAt(index);
  }
  return JEDEC_ROWS.charAt(Math.floor(index / count) - 1) + JEDEC_ROWS.charAt(index % count);
}

export function bgaRowIndex(label: string): number {
  const digits = label.split("").map((letter) => JEDEC_ROWS.indexOf(letter));
  if (digits.length === 0 || digits.length > 2 || digits.includes(-1)) {
    throw new Error(`invalid JEDEC row ${label}`);
  }
  const [first = 0, second = 0] = digits;
  return digits.length === 1 ? first : (first + 1) * JEDEC_ROWS.length + second;
}

interface GridCell {
  row: number;
  col: number;
}

const CELL = /^(?<row>[A-Z]{1,2})(?<col>\d+)$/;

function parseCell(cell: string): GridCell {
  const groups = CELL.exec(cell.trim().toUpperCase())?.groups;
  if (!groups) {
    throw new Error(`invalid ball reference ${cell}`);
  }
  return { row: bgaRowIndex(groups["row"] ?? ""), col: Number(groups["col"]) - 1 };
}

const span = (a: number, b: number): number[] =>
  Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => Math.min(a, b) + i);

function expandCells(entry: string): string[] {
  const [from = "", to = from] = entry.split(":");
  const a = parseCell(from);
  const b = parseCell(to);
  return span(a.row, b.row).flatMap((row) =>
    span(a.col, b.col).map((col) => `${bgaRowLabel(row)}${col + 1}`),
  );
}

interface GridDefaults {
  id: string;
  label: string;
  rows: number;
  pitch: number;
  land: number;
  height: number;
  margin: number;
  pads: boolean;
}

const GRIDS: GridDefaults[] = [
  { id: "bga", label: "BGA", rows: 10, pitch: 0.8, land: 0.4, height: 1.2, margin: 1, pads: false },
  {
    id: "wlcsp",
    label: "WLCSP",
    rows: 5,
    pitch: 0.4,
    land: 0.25,
    height: 0.5,
    margin: 0.5,
    pads: false,
  },
  { id: "lga", label: "LGA", rows: 6, pitch: 0.65, land: 0.35, height: 1, margin: 1, pads: true },
];

function gridLand(d: GridDefaults, params: FootprintParams, density: IpcDensity): Size {
  const land = d.pads ? num(params, "land") : bgaLand(num(params, "land"), density);
  const copper = text(params, "maskMode") === "smd" ? land + 0.1 : land;
  return { w: mm(copper), h: mm(copper) };
}

function gridPads(d: GridDefaults, params: FootprintParams, density: IpcDensity): Pad[] {
  const rows = num(params, "rows");
  const cols = num(params, "cols");
  const pitch = num(params, "pitch");
  const skip = new Set(list(params, "depopulate").flatMap(expandCells));
  const size = gridLand(d, params, density);
  const expansion = d.id === "wlcsp" ? 0.04 : 0.05;
  const maskExpandMm = text(params, "maskMode") === "smd" ? -0.05 : expansion;
  const cells = span(0, rows - 1).flatMap((row) => span(0, cols - 1).map((col) => ({ row, col })));
  return cells.flatMap(({ row, col }) => {
    const number = `${bgaRowLabel(row)}${col + 1}`;
    const at = { x: (col - (cols - 1) / 2) * pitch, y: ((rows - 1) / 2 - row) * pitch };
    return skip.has(number)
      ? []
      : [{ ...smdPad({ number, at, size, shape: d.pads ? "rect" : "circle" }), maskExpandMm }];
  });
}

function generateGrid(d: GridDefaults, params: FootprintParams): EmbeddedFootprint {
  const rows = num(params, "rows");
  const cols = num(params, "cols");
  const pitch = num(params, "pitch");
  const density = densityOf(params);
  const body = {
    w: num(params, "bodyWidth") || mm((cols - 1 + 2 * d.margin) * pitch),
    h: num(params, "bodyLength") || mm((rows - 1 + 2 * d.margin) * pitch),
  };
  const height = num(params, "height");
  const standoff = d.pads ? 0 : mm(Math.min(num(params, "land") * 0.6, height * 0.5));
  return assembleFootprint({
    name: `${d.label}-${rows * cols}_${rows}x${cols}_${fmt(body.w)}x${fmt(body.h)}mm_P${fmt(pitch)}mm_${text(params, "maskMode").toUpperCase()}_${density}`,
    family: d.id,
    packageKey: `${d.id}-${rows}x${cols}`,
    mount: "smd",
    density,
    pads: gridPads(d, params, density),
    body: { size: body, height, standoff, color: COLORS.body },
    courtyardExcess: IPC_BGA[density].courtyard,
    pin1Mark: true,
    pin1Number: "A1",
  });
}

const gridFamily = (d: GridDefaults): FootprintFamily => ({
  id: d.id,
  label: d.label,
  group: "arrays",
  mount: "smd",
  keywords: ["array", "ball", "grid", "jedec", d.id, d.pads ? "land grid" : "ball grid"],
  params: [
    { key: "rows", kind: "number", default: d.rows, min: 1, max: 40, multipleOf: 1 },
    { key: "cols", kind: "number", default: d.rows, min: 1, max: 40, multipleOf: 1 },
    { key: "pitch", kind: "number", default: d.pitch, min: 0.3, max: 1.5 },
    { key: "land", kind: "number", default: d.land, min: 0.1, max: 1 },
    { key: "bodyWidth", kind: "number", default: 0, min: 0, max: 60 },
    { key: "bodyLength", kind: "number", default: 0, min: 0, max: 60 },
    { key: "height", kind: "number", default: d.height, min: 0.2, max: 5 },
    { key: "depopulate", kind: "list", default: [] },
    { key: "maskMode", kind: "enum", default: "nsmd", options: ["nsmd", "smd"] },
    DENSITY_PARAM,
  ],
  generate: (params) => generateGrid(d, params),
});

const inlineFamily = (id: "dip" | "sip"): FootprintFamily => ({
  id,
  label: id.toUpperCase(),
  group: "leaded-ics",
  mount: "tht",
  keywords: ["ic", "tht", "through-hole", "in-line", id],
  params: [
    {
      key: "pins",
      kind: "number",
      default: id === "dip" ? 8 : 4,
      min: 4,
      max: 40,
      multipleOf: id === "dip" ? 2 : 1,
    },
    ...(id === "dip"
      ? [
          {
            key: "rowSpacing",
            kind: "enum",
            default: "7.62",
            options: ["7.62", "10.16", "15.24"],
          } satisfies ParamSpec,
          { key: "bodyLength", kind: "number", default: 0, min: 0, max: 60 } satisfies ParamSpec,
        ]
      : []),
    DENSITY_PARAM,
  ],
  generate: id === "dip" ? generateDip : generateSip,
});

export const IC_FAMILIES: FootprintFamily[] = [
  ...DUAL_GULL_WING.map(dualFamily),
  qfpFamily("LQFP", 48, "0.5", 1.6),
  qfpFamily("TQFP", 32, "0.8", 1.2),
  inlineFamily("dip"),
  inlineFamily("sip"),
  ...LEADLESS.map(leadlessFamily),
  ...GRIDS.map(gridFamily),
];
