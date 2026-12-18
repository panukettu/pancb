import { unzipSync, strFromU8 } from "fflate";

import type { BBox2D, Point2D } from "../../types.ts";

type Polarity = "dark" | "clear";

interface Aperture {
  id: number;
  shape: string;
  parameters: number[];
  macro?: string;
}

interface Flash extends Point2D {
  aperture: number;
  polarity: Polarity;
}

interface Draw {
  start: Point2D;
  end: Point2D;
  aperture: number;
  polarity: Polarity;
}

interface Arc extends Draw {
  center: Point2D;
  clockwise: boolean;
}

interface Region {
  polarity: Polarity;
  contours: Point2D[][];
  arcs: Arc[];
}

export interface GerberLayer {
  fileFunction: string;
  apertures: Record<number, Aperture>;
  flashes: Flash[];
  draws: Draw[];
  arcs: Arc[];
  regions: Region[];
  bbox: BBox2D;
  padCount: number;
  pads: string[];
}

function emptyBounds() {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

function extend(box: BBox2D, p: Point2D, r = 0) {
  box.minX = Math.min(box.minX, p.x - r);
  box.maxX = Math.max(box.maxX, p.x + r);
  box.minY = Math.min(box.minY, p.y - r);
  box.maxY = Math.max(box.maxY, p.y + r);
}

function finish(box: BBox2D) {
  if (!Number.isFinite(box.minX)) {
    extend(box, { x: 0, y: 0 });
  }
}

function angle(center: Point2D, p: Point2D) {
  return Math.atan2(p.y - center.y, p.x - center.x);
}

function sweep(value: number) {
  return (value + Math.PI * 2) % (Math.PI * 2);
}

function boundArc(box: BBox2D, arc: Arc) {
  const { start, end, center, clockwise } = arc;
  const r = Math.hypot(start.x - center.x, start.y - center.y);
  const a = angle(center, start);
  const sign = clockwise ? -1 : 1;
  const full = Math.PI * 2;
  const span = sweep(sign * (angle(center, end) - a)) || full;
  for (let i = 0; i < 4; i += 1) {
    const t = (i * Math.PI) / 2;
    if (sweep(sign * (t - a)) <= span) {
      extend(box, {
        x: center.x + Math.round(Math.cos(t)) * r,
        y: center.y + Math.round(Math.sin(t)) * r,
      });
    }
  }
}

function numberField(s: string | undefined, divisor: number, fallback = 0) {
  if (!s) {
    return fallback;
  }
  return s.includes(".") ? Number(s) : Number(s) / divisor;
}

interface Reader {
  result: GerberLayer;
  macros: Map<string, string>;
  scale: number;
  point: Point2D;
  polarity: Polarity;
  mode: number;
  op: number;
  tool: number;
  region?: Region;
}

function reader(): Reader {
  return {
    result: {
      fileFunction: "",
      apertures: {},
      flashes: [],
      draws: [],
      arcs: [],
      regions: [],
      bbox: emptyBounds(),
      padCount: 0,
      pads: [],
    },
    macros: new Map(),
    scale: 1_000_000,
    point: { x: 0, y: 0 },
    polarity: "dark",
    mode: 1,
    op: 2,
    tool: 0,
  };
}

function defineAperture(state: Reader, s: string) {
  const groups = /^ADD(?<id>\d+)(?<name>[^,*]+)(?:,(?<args>[^*]+))?/.exec(s)?.groups;
  if (!groups) {
    throw new Error("Invalid Gerber aperture");
  }
  const id = Number(groups["id"]);
  const shape = groups["name"] ?? "";
  const parameters = groups["args"]?.split("X").map(Number) ?? [];
  state.result.apertures[id] = { id, shape, parameters, macro: state.macros.get(shape) };
}

function scaleOf(s: string) {
  return 10 ** Number(/X\d(?<places>\d)/.exec(s)?.groups?.["places"] ?? 6);
}

function attribute(state: Reader, s: string) {
  if (s.startsWith("TO.P,")) {
    state.result.pads.push(s.slice(5));
  } else {
    fileAttribute(state, s);
  }
}

function fileAttribute(state: Reader, s: string) {
  if (s.startsWith("TF.FileFunction,")) {
    state.result.fileFunction = s.slice(16);
  }
  if (s.startsWith("FS")) {
    state.scale = scaleOf(s);
  }
  if (s === "MOIN") {
    throw new Error("Expected metric Gerber");
  }
  if (s.startsWith("ADD")) {
    defineAperture(state, s);
  }
  if (s.startsWith("LP")) {
    state.polarity = s === "LPC" ? "clear" : "dark";
  }
}

function regionPoint(region: Region, p: Point2D, move: boolean) {
  if (move) {
    region.contours.push([p]);
  } else {
    region.contours.at(-1)?.push(p);
  }
}

function draw(state: Reader, p: Point2D, command: string) {
  const { point: start, result, region, mode, tool, polarity } = state;
  const line = { start, end: p, aperture: tool, polarity };
  extend(result.bbox, start);
  extend(result.bbox, p);
  if (region) {
    regionPoint(region, p, false);
  }
  if (mode === 1) {
    if (!region) {
      result.draws.push(line);
    }
    return;
  }

  addArc(state, line, command);
}

function addArc(state: Reader, line: Draw, command: string) {
  const { point: start, result, region, mode } = state;
  const x = start.x + numberField(/I(?<i>[-+.\d]+)/.exec(command)?.groups?.["i"], state.scale);
  const y = start.y + numberField(/J(?<j>[-+.\d]+)/.exec(command)?.groups?.["j"], state.scale);
  const arc = { ...line, center: { x, y }, clockwise: mode === 2 };
  boundArc(result.bbox, arc);
  const owner = region ?? result;
  owner.arcs.push(arc);
}

function rotated(center: Point2D, x: number, y: number, angle: number) {
  const a = (angle * Math.PI) / 180;
  return {
    x: center.x + Math.cos(a) * x - Math.sin(a) * y,
    y: center.y + Math.sin(a) * x + Math.cos(a) * y,
  };
}

function macroBounds(box: BBox2D, center: Point2D, params: number[]) {
  const [kind, exposure] = params;
  const angle = params.at(-1) ?? 0;
  if (!exposure) {
    return;
  }
  if (kind === 1) {
    macroCircle(box, center, params, angle);
  }
  if (kind === 21) {
    macroBar(box, center, params, angle);
  }
  if (kind === 4) {
    macroOutline(box, center, params, angle);
  }
}

function macroCircle(box: BBox2D, center: Point2D, params: number[], angle: number) {
  const [diameter = 0, x = 0, y = 0] = params.slice(2);
  extend(box, rotated(center, x, y, angle), diameter / 2);
}

function macroBar(box: BBox2D, center: Point2D, params: number[], angle: number) {
  const [w = 0, h = 0, x = 0, y = 0] = params.slice(2);
  for (const i of [-1, 1]) {
    extend(box, rotated(center, x + (i * w) / 2, y - h / 2, angle));
    extend(box, rotated(center, x + (i * w) / 2, y + h / 2, angle));
  }
}

function macroOutline(box: BBox2D, center: Point2D, params: number[], angle: number) {
  for (let i = 3; i < params.length - 1; i += 2) {
    extend(box, rotated(center, params[i] ?? 0, params[i + 1] ?? 0, angle));
  }
}

function boundMacro(box: BBox2D, p: Point2D, macro: string) {
  for (const primitive of macro.split("*")) {
    macroBounds(box, p, primitive.split(",").map(Number));
  }
}

function flash(state: Reader, p: Point2D) {
  const { result, tool, polarity } = state;
  result.flashes.push({ ...p, aperture: tool, polarity });
  const aperture = result.apertures[tool];
  if (!aperture) {
    throw new Error(`Undefined aperture D${tool}`);
  }
  if (aperture.macro) {
    boundMacro(result.bbox, p, aperture.macro);
    return;
  }
  const [w = 0, h = w] = aperture.parameters;
  extend(result.bbox, { x: p.x - w / 2, y: p.y - h / 2 });
  extend(result.bbox, { x: p.x + w / 2, y: p.y + h / 2 });
}

function targetPoint(state: Reader, s: string) {
  const { point, scale } = state;
  const x = numberField(/X(?<x>[-+.\d]+)/.exec(s)?.groups?.["x"], scale, point.x);
  const y = numberField(/Y(?<y>[-+.\d]+)/.exec(s)?.groups?.["y"], scale, point.y);
  return { x, y };
}

function operation(state: Reader, s: string) {
  const p = targetPoint(state, s);
  if (state.op === 3) {
    flash(state, p);
  }
  if (state.op === 1) {
    draw(state, p, s);
  }
  if (state.op === 2 && state.region) {
    regionPoint(state.region, p, true);
  }
  state.point = p;
}

function command(state: Reader, s: string) {
  if (s.startsWith("G04")) {
    return;
  }
  if (s === "G36") {
    state.region = { polarity: state.polarity, contours: [], arcs: [] };
  }
  if (s === "G37" && state.region) {
    state.result.regions.push(state.region);
    state.region = undefined;
  }
  const mode = /^G0?(?<mode>[123])(?=\D|$)/.exec(s);
  if (mode) {
    state.mode = Number(mode.groups?.["mode"]);
  }

  dispatch(state, s);
}

function dispatch(state: Reader, s: string) {
  const d = Number(/D(?<code>\d+)$/.exec(s)?.groups?.["code"]);
  if (d >= 10) {
    state.tool = d;
    return;
  }
  if (d) {
    state.op = d;
  }
  if (/[XY]/.test(s) || d === 3) {
    operation(state, s);
  }
}

export function parseGerber(text: string): GerberLayer {
  const state = reader();
  for (const token of text.matchAll(/%[^%]*%|[^%*]+\*/g)) {
    const s = token[0].trim().replaceAll(/\s/g, "");
    if (s.startsWith("%AM")) {
      state.macros.set(s.slice(3, s.indexOf("*")), s.slice(s.indexOf("*") + 1, -1));
    } else if (s.startsWith("%")) {
      attribute(state, s.slice(1, -2));
    } else {
      command(state, s.slice(0, -1));
    }
  }

  finish(state.result.bbox);
  state.result.padCount = state.result.pads.length;
  return state.result;
}

interface Drill extends Point2D {
  diameterMm: number;
}

interface Slot {
  start: Point2D;
  end: Point2D;
  center: Point2D;
  widthMm: number;
  lengthMm: number;
}

export interface DrillFile {
  holes: Drill[];
  slots: Slot[];
  bbox: BBox2D;
  slotCount: number;
}

function coordinate(s: string) {
  const groups = /X(?<x>[-+.\d]+)Y(?<y>[-+.\d]+)/.exec(s)?.groups;
  if (!groups) {
    throw new Error(`Invalid drill coordinate ${s}`);
  }
  return { x: numberField(groups["x"], 1000), y: numberField(groups["y"], 1000) };
}

function hit(result: DrillFile, line: string, widthMm: number) {
  const [first = "", second] = line.split("G85");
  const start = coordinate(first);
  extend(result.bbox, start, widthMm / 2);
  if (!second) {
    result.holes.push({ ...start, diameterMm: widthMm });
    return;
  }
  const end = coordinate(second);
  const center = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const lengthMm = widthMm + Math.hypot(start.x - end.x, start.y - end.y);
  extend(result.bbox, end, widthMm / 2);
  result.slots.push({ start, end, center, widthMm, lengthMm });
  result.slotCount += 1;
}

export function parseExcellon(text: string): DrillFile {
  const tools = new Map<number, number>();
  const result: DrillFile = { holes: [], slots: [], slotCount: 0, bbox: emptyBounds() };
  let diameter = 0;
  for (const s of text.split(/\s+/)) {
    const tool = /^T(?<id>\d+)(?:C(?<dia>[\d.]+))?/.exec(s)?.groups;
    if (tool) {
      diameter = selectTool(tools, tool);
    }
    if (s.startsWith("X")) {
      hit(result, s, diameter);
    }
  }

  finish(result.bbox);
  return result;
}

function selectTool(tools: Map<number, number>, tool: Record<string, string>) {
  const id = Number(tool["id"]);
  if (tool["dia"]) {
    tools.set(id, Number(tool["dia"]));
  }
  const diameter = tools.get(id);
  if (!diameter) {
    throw new Error(`Undefined drill T${id}`);
  }
  return diameter;
}

function readPlacements(text: string) {
  const pattern =
    /^(?<ref>"(?:[^"]|"")*"|[^,\r\n]*),(?<x>[-.\d]+)mm,(?<y>[-.\d]+)mm,(?<layer>Top|Bottom),(?<angle>[.\d]+)\r?$/gm;
  const placements = [];
  for (const match of text.matchAll(pattern)) {
    const fields = match.groups;
    if (!fields?.["ref"] || !fields["layer"]) {
      throw new Error("Missing placement reference or layer");
    }
    placements.push({
      ref: fields["ref"].replace(/^"|"$/g, "").replaceAll('""', '"'),
      x: Number(fields["x"]),
      y: Number(fields["y"]),
      side: fields["layer"].toLowerCase(),
      angle: Number(fields["angle"]),
    });
  }
  return placements;
}

export function inspectFabZip(zipBytes: Uint8Array) {
  const layers: Record<string, GerberLayer> = {};
  const drills: Record<string, DrillFile> = {};
  let assembly;
  for (const [name, bytes] of Object.entries(unzipSync(zipBytes))) {
    if (/\.G(?:[TB][LSOP]|[12]|KO)$/i.test(name)) {
      layers[name] = parseGerber(strFromU8(bytes));
    }
    if (name === "cpl-jlcpcb.csv" || name === "cpl-pcbway.csv") {
      const vendor = name === "cpl-jlcpcb.csv" ? "JLCPCB" : "PCBWay";
      assembly = { vendor, placements: readPlacements(strFromU8(bytes)) };
    }
    if (/\.drl$/i.test(name)) {
      drills[name] = parseExcellon(strFromU8(bytes));
    }
  }
  return { ...counts(layers, drills), assembly };
}

function counts(layers: Record<string, GerberLayer>, drills: Record<string, DrillFile>) {
  const copper = Object.values(layers).filter((layer) => layer.fileFunction.startsWith("Copper"));
  const pads = new Set(copper.flatMap((layer) => layer.pads));
  let slotCount = 0;
  for (const drill of Object.values(drills)) {
    slotCount += drill.slotCount;
  }
  return { layers, drills, padCount: pads.size, slotCount };
}
