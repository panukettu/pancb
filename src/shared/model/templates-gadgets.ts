import type { BoardDocument, EmbeddedFootprint } from "../../types.ts";
import { generateFootprint } from "../footprints/catalog.ts";
import { footprintId, pin1Dot, type FootprintParams } from "../footprints/ipc7351.ts";
import { grid, label, line, place, trace } from "./templates-grid.ts";
import { localToBoard } from "./units.ts";

export type XY = [x: number, y: number];
export type TracePath = [XY, XY, ...XY[]];

export function part(family: string, params: Partial<FootprintParams> = {}): EmbeddedFootprint {
  const fp = generateFootprint(family, params);
  fp.graphics = fp.graphics.filter((g) => g.layer !== "F.SilkS");
  fp.id = footprintId(fp);
  return fp;
}

function ldoFootprint(): EmbeddedFootprint {
  const fp = part("sot", { package: "SOT-23-5" });
  fp.graphics.push(pin1Dot({ x: -1.15, y: 1.8 }));
  fp.id = footprintId(fp);
  return fp;
}

export function via(doc: BoardDocument, netId: string, [x, y]: XY) {
  const { vias } = doc.routes;
  vias.push({
    id: `via-${vias.length + 1}`,
    netId,
    x,
    y,
    diameterMm: 0.7,
    drillMm: 0.3,
    layers: ["F.Cu", "B.Cu"],
  });
}

export function pinXY(doc: BoardDocument, ref: string, number: string, index = 0): XY {
  const comp = doc.components.find((c) => c.ref === ref);
  const pads = comp
    ? doc.footprints[comp.footprintId]?.pads.filter((p) => p.number === number)
    : [];
  const pad = pads?.[index];
  if (!comp || !pad) {
    throw new Error(`Missing pad ${ref}.${number}[${index}]`);
  }
  const p = localToBoard(pad, comp);
  return [p.x, p.y];
}

export function tieTactPin1(doc: BoardDocument, ref: string) {
  trace(doc, "GND", "B.Cu", 0.45, pinXY(doc, ref, "1", 0), pinXY(doc, ref, "1", 1));
}

interface RegulatorLayout {
  ref: string;
  capOffset: number;
}

export function placeRegulator(
  doc: BoardDocument,
  x: number,
  y: number,
  inNet: string,
  { ref, capOffset }: RegulatorLayout = { ref: "U1", capOffset: 6 },
) {
  const cap = part("chip", { size: "0805" });
  place(doc, ldoFootprint(), {
    ref,
    value: "AP2112K-3.3",
    x,
    y,
    pinNets: { 1: inNet, 2: "GND", 3: inNet, 5: "3V3" },
  });
  place(doc, cap, {
    ref: "C1",
    value: "10uF",
    x: x - capOffset,
    y,
    rotDeg: -90,
    pinNets: { 1: inNet, 2: "GND" },
  });
  place(doc, cap, {
    ref: "C2",
    value: "10uF",
    x: x + capOffset,
    y,
    rotDeg: -90,
    pinNets: { 1: "3V3", 2: "GND" },
  });
}

function placeKey(doc: BoardDocument, i: number, x: number, y: number, row: number, col: number) {
  const net = `K${i}_D`;
  const dy = row === 0 ? 43.2 : 23.5;
  place(doc, part("key-switch"), {
    ref: `SW${i}`,
    value: "MX Key",
    x,
    y,
    pinNets: { 1: `COL${col}`, 2: net },
  });
  place(doc, part("diode"), {
    ref: `D${i}`,
    value: "1N4148",
    x,
    y: dy,
    pinNets: { 1: `ROW${row}`, 2: net },
  });
  const a = pinXY(doc, `SW${i}`, "2");
  const b = pinXY(doc, `D${i}`, "2");
  trace(doc, net, "F.Cu", 0.3, a, [a[0], b[1] - 1.4], [b[0], b[1] - 1.4], b);
}

function routeMacropadRows(doc: BoardDocument) {
  const d1 = pinXY(doc, "D1", "1");
  const d2 = pinXY(doc, "D2", "1");
  const d3 = pinXY(doc, "D3", "1");
  const d4 = pinXY(doc, "D4", "1");
  trace(doc, "ROW0", "F.Cu", 0.35, d1, [d1[0], 45.4], [d2[0], 45.4], d2);
  trace(doc, "ROW1", "F.Cu", 0.35, d3, [d3[0], 25.3], [d4[0], 25.3], d4);
  const v0: XY = [d2[0], 45.4];
  via(doc, "ROW0", v0);
  trace(
    doc,
    "ROW0",
    "B.Cu",
    0.35,
    v0,
    [43.5, 45.4],
    [43.5, 13.5],
    [49.19, 13.5],
    pinXY(doc, "J1", "3"),
  );
  trace(
    doc,
    "ROW1",
    "F.Cu",
    0.35,
    [d4[0], 25.3],
    [43.5, 25.3],
    [43.5, 15.8],
    [51.73, 15.8],
    pinXY(doc, "J1", "4"),
  );
}

function routeMacropadCols(doc: BoardDocument) {
  const c0 = pinXY(doc, "SW3", "1");
  const c1 = pinXY(doc, "SW4", "1");
  trace(
    doc,
    "COL0",
    "B.Cu",
    0.35,
    pinXY(doc, "SW1", "1"),
    c0,
    [c0[0], 5.2],
    [44.11, 5.2],
    pinXY(doc, "J1", "1"),
  );
  trace(
    doc,
    "COL1",
    "B.Cu",
    0.35,
    pinXY(doc, "SW2", "1"),
    c1,
    [c1[0], 7.2],
    [41.8, 7.2],
    [41.8, 12],
    [46.65, 12],
    pinXY(doc, "J1", "2"),
  );
}

function routeMacropadEncoder(doc: BoardDocument) {
  const c = pinXY(doc, "ENC1", "C");
  const s2 = pinXY(doc, "ENC1", "S2");
  const gnd = pinXY(doc, "J1", "8");
  const [a, b, sw] = [pinXY(doc, "ENC1", "A"), pinXY(doc, "ENC1", "B"), pinXY(doc, "ENC1", "S1")];
  trace(doc, "GND", "B.Cu", 0.45, s2, [63.5, s2[1]], [63.5, 14.5], [gnd[0], 14.5], gnd);
  trace(doc, "GND", "B.Cu", 0.45, c, [c[0], 20.5], [63.5, 20.5]);
  trace(doc, "ENC_A", "F.Cu", 0.3, a, [50.5, 18.5], [54.27, 18.5], pinXY(doc, "J1", "5"));
  trace(doc, "ENC_B", "F.Cu", 0.3, b, [55.5, 17], [56.81, 17], pinXY(doc, "J1", "6"));
  trace(doc, "ENC_SW", "B.Cu", 0.3, sw, [44.6, 38], [44.6, 17], [59.35, 17], pinXY(doc, "J1", "7"));
}

export function macropad(doc: BoardDocument) {
  placeKey(doc, 1, 15, 33, 0, 0);
  placeKey(doc, 2, 34, 33, 0, 1);
  placeKey(doc, 3, 15, 14, 1, 0);
  placeKey(doc, 4, 34, 14, 1, 1);
  place(doc, part("ec11"), {
    ref: "ENC1",
    value: "EC11",
    x: 53,
    y: 31,
    pinNets: { A: "ENC_A", C: "GND", B: "ENC_B", S1: "ENC_SW", S2: "GND" },
  });
  place(doc, part("header", { rows: 1, pinsPerRow: 8 }), {
    ref: "J1",
    value: "MCU Bus 1x8",
    x: 53,
    y: 10,
    rotDeg: 90,
    pinNets: {
      1: "COL0",
      2: "COL1",
      3: "ROW0",
      4: "ROW1",
      5: "ENC_A",
      6: "ENC_B",
      7: "ENC_SW",
      8: "GND",
    },
  });
  routeMacropadRows(doc);
  routeMacropadCols(doc);
  routeMacropadEncoder(doc);
  label(doc, "4-KEY + ENC MACROPAD", 24.5, 2.5, 1.1);
  label(doc, "MCU BUS", 53, 6.2, 0.9);
  line(doc, [44, 12.2], [62, 12.2]);
}

function sensorPowerParts(doc: BoardDocument) {
  place(doc, part("jst-ph", { pins: "2" }), {
    ref: "J1",
    value: "LiPo 2P",
    x: 7.5,
    y: 28,
    rotDeg: -90,
    pinNets: { 1: "VBAT", 2: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW1",
    value: "Power",
    x: 18,
    y: 30,
    pinNets: { 1: "VBAT", 2: "VSYS" },
  });
  placeRegulator(doc, 18, 20, "VSYS");
}

function sensorQwiicParts(doc: BoardDocument) {
  const qwiic = part("jst-sh", { pins: "4" });
  const pinNets = { 1: "GND", 2: "3V3", 3: "SDA", 4: "SCL" };
  place(doc, qwiic, { ref: "J2", value: "Qwiic A", x: 15, y: 5.5, pinNets });
  place(doc, qwiic, { ref: "J3", value: "Qwiic B", x: 50.5, y: 12, rotDeg: 90, pinNets });
  const pullup = part("chip", { size: "0603" });
  place(doc, pullup, {
    ref: "R1",
    value: "4.7k",
    x: 30,
    y: 14.5,
    rotDeg: -90,
    pinNets: { 1: "3V3", 2: "SDA" },
  });
  place(doc, pullup, {
    ref: "R2",
    value: "4.7k",
    x: 33,
    y: 14.5,
    rotDeg: -90,
    pinNets: { 1: "3V3", 2: "SCL" },
  });
  grid(doc, { ref: "P1", x: 28.5, y: 31, cols: 8, rows: 1, rowNets: ["3V3"] });
  grid(doc, { ref: "P2", x: 28.5, y: 28.46, cols: 8, rows: 4 });
  grid(doc, { ref: "P3", x: 28.5, y: 18.3, cols: 8, rows: 1, rowNets: ["GND"] });
}

function routeSensorPower(doc: BoardDocument) {
  const vsys = pinXY(doc, "SW1", "2");
  const gndVia: XY = [12, 16.5];
  trace(doc, "VBAT", "F.Cu", 0.55, pinXY(doc, "J1", "1"), [16, 27.6], pinXY(doc, "SW1", "1"));
  trace(doc, "VSYS", "F.Cu", 0.55, vsys, [vsys[0], 24.5], [12, 24.5], pinXY(doc, "C1", "1"));
  trace(doc, "VSYS", "F.Cu", 0.4, pinXY(doc, "C1", "1"), pinXY(doc, "U1", "1"));
  trace(doc, "VSYS", "F.Cu", 0.35, [14.5, 20.95], [14.5, 19.05], pinXY(doc, "U1", "3"));
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.5,
    pinXY(doc, "U1", "5"),
    pinXY(doc, "C2", "1"),
    [24, 31],
    [28.5, 31],
  );
  trace(doc, "GND", "B.Cu", 0.6, pinXY(doc, "J1", "2"), [7.5, 18.3], [28.5, 18.3]);
  via(doc, "GND", gndVia);
  trace(doc, "GND", "B.Cu", 0.5, gndVia, [12, 18.3]);
}

function routeSensorQwiicPower(doc: BoardDocument) {
  const g1 = pinXY(doc, "J2", "1");
  const gv2: XY = [46.5, 10.5];
  trace(
    doc,
    "GND",
    "F.Cu",
    0.45,
    pinXY(doc, "C1", "2"),
    [12, 16.5],
    [24, 16.5],
    pinXY(doc, "C2", "2"),
  );
  trace(doc, "GND", "F.Cu", 0.35, [18, 16.5], [18, 20], pinXY(doc, "U1", "2"));
  trace(doc, "GND", "F.Cu", 0.45, g1, [g1[0], 11], [12, 11], [12, 16.5]);
  via(doc, "GND", gv2);
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "J3", "1"), gv2);
  trace(doc, "GND", "B.Cu", 0.45, gv2, [46.5, 18.3], [28.5, 18.3]);
}

function routeSensorQwiic3V3(doc: BoardDocument) {
  const v3a: XY = [36, 15.3];
  const v3b: XY = [45, 11.5];
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.4,
    pinXY(doc, "J2", "2"),
    [14.5, 15.3],
    pinXY(doc, "R1", "1"),
    pinXY(doc, "R2", "1"),
    v3a,
  );
  trace(doc, "3V3", "F.Cu", 0.4, [26.2, 15.3], [26.2, 22.5], [24, 22.5], pinXY(doc, "C2", "1"));
  via(doc, "3V3", v3a);
  via(doc, "3V3", v3b);
  trace(doc, "3V3", "B.Cu", 0.4, v3a, [36, 11.5], v3b);
  trace(doc, "3V3", "F.Cu", 0.4, v3b, pinXY(doc, "J3", "2"));
}

function routeSensorI2c(doc: BoardDocument) {
  const vs1: XY = [16.5, 9.6];
  const vs2: XY = [34.4, 13.7];
  trace(
    doc,
    "SDA",
    "F.Cu",
    0.25,
    pinXY(doc, "J2", "3"),
    [15.5, 12.2],
    [30, 12.2],
    pinXY(doc, "R1", "2"),
  );
  trace(doc, "SDA", "F.Cu", 0.25, [30, 12.2], [46, 12.2], [46.3, 12.5], pinXY(doc, "J3", "3"));
  via(doc, "SCL", vs1);
  via(doc, "SCL", vs2);
  trace(doc, "SCL", "F.Cu", 0.25, pinXY(doc, "J2", "4"), vs1);
  trace(doc, "SCL", "B.Cu", 0.25, vs1, [16.5, 13.7], vs2);
  trace(
    doc,
    "SCL",
    "F.Cu",
    0.25,
    pinXY(doc, "R2", "2"),
    vs2,
    [46, 13.7],
    [46.2, 13.5],
    pinXY(doc, "J3", "4"),
  );
}

export function sensorNode(doc: BoardDocument) {
  sensorPowerParts(doc);
  sensorQwiicParts(doc);
  routeSensorPower(doc);
  routeSensorQwiicPower(doc);
  routeSensorQwiic3V3(doc);
  routeSensorI2c(doc);
  label(doc, "QWIIC SENSOR NODE", 28, 35.6, 1.05);
  label(doc, "QWIIC A", 15, 1.8, 0.8);
  label(doc, "QWIIC B", 50.5, 7.2, 0.8);
}

function synthParts(doc: BoardDocument) {
  const pot = part("potentiometer");
  const btn = part("tact-switch");
  place(doc, part("audio-jack"), {
    ref: "J1",
    value: "3.5mm TRS",
    x: 11,
    y: 43,
    rotDeg: 180,
    pinNets: { S: "GND" },
  });
  place(doc, pot, { ref: "RV1", value: "10k", x: 26, y: 35, pinNets: { 1: "GND", 3: "3V3" } });
  place(doc, pot, { ref: "RV2", value: "10k", x: 42, y: 35, pinNets: { 1: "GND", 3: "3V3" } });
  place(doc, part("ec11"), {
    ref: "ENC1",
    value: "EC11",
    x: 61,
    y: 33,
    pinNets: { C: "GND", S2: "GND" },
  });
  place(doc, btn, { ref: "SW1", value: "Btn A", x: 20, y: 14, pinNets: { 1: "GND" } });
  place(doc, btn, { ref: "SW2", value: "Btn B", x: 34, y: 14, pinNets: { 1: "GND" } });
  place(doc, part("header", { rows: 1, pinsPerRow: 6 }), {
    ref: "J2",
    value: "Ctrl Bus",
    x: 56,
    y: 12,
    rotDeg: 90,
    pinNets: { 1: "3V3", 6: "GND" },
  });
}

function routeSynthGround(doc: BoardDocument) {
  tieTactPin1(doc, "SW1");
  tieTactPin1(doc, "SW2");
  const s = pinXY(doc, "J1", "S");
  const [p1g, p2g] = [pinXY(doc, "RV1", "1"), pinXY(doc, "RV2", "1")];
  const [ec, es] = [pinXY(doc, "ENC1", "C"), pinXY(doc, "ENC1", "S2")];
  trace(doc, "GND", "B.Cu", 0.5, s, [s[0], 24], [p1g[0], 24], p1g);
  trace(doc, "GND", "B.Cu", 0.5, [p1g[0], 24], [p2g[0], 24], p2g);
  trace(doc, "GND", "B.Cu", 0.5, [p2g[0], 24], [ec[0], 24], ec);
  trace(doc, "GND", "B.Cu", 0.5, [ec[0], 24], [70, 24], [70, es[1]], es);
  trace(doc, "GND", "B.Cu", 0.5, [p1g[0], 24], [16.75, 24], pinXY(doc, "SW1", "1", 0));
  trace(doc, "GND", "B.Cu", 0.5, pinXY(doc, "SW1", "1", 1), pinXY(doc, "SW2", "1", 0));
  trace(
    doc,
    "GND",
    "B.Cu",
    0.5,
    pinXY(doc, "SW2", "1", 1),
    [39.5, 16.25],
    [39.5, 8],
    [62.35, 8],
    pinXY(doc, "J2", "6"),
  );
}

function routeSynthPower(doc: BoardDocument) {
  const p1v = pinXY(doc, "RV1", "3");
  const p2v = pinXY(doc, "RV2", "3");
  trace(doc, "3V3", "F.Cu", 0.45, p1v, [p1v[0], 26], [p2v[0], 26], p2v);
  trace(doc, "3V3", "F.Cu", 0.45, [p2v[0], 26], [49.65, 26], pinXY(doc, "J2", "1"));
}

export function pocketSynth(doc: BoardDocument) {
  synthParts(doc);
  routeSynthGround(doc);
  routeSynthPower(doc);
  label(doc, "POCKET SYNTH PANEL", 38, 2.5, 1.15);
  label(doc, "AUDIO", 11, 29.5, 0.85);
  label(doc, "CTRL BUS", 56, 7.2, 0.85);
}

const HANDHELD_BUTTONS: [string, number, number][] = [
  ["SW_UP", 14, 32],
  ["SW_DN", 14, 14],
  ["SW_LT", 7.5, 23],
  ["SW_RT", 20.5, 23],
  ["SW_B", 62.5, 19],
  ["SW_A", 72.5, 26],
];

function handheldParts(doc: BoardDocument) {
  place(doc, part("display", { module: "oled-0.96" }), {
    ref: "U1",
    value: "OLED 0.96",
    x: 41,
    y: 24,
    pinNets: { 1: "GND", 2: "3V3", 3: "SCL", 4: "SDA" },
  });
  const btn = part("tact-switch");
  for (const [ref, x, y] of HANDHELD_BUTTONS) {
    place(doc, btn, { ref, value: ref.slice(3), x, y, pinNets: { 1: "GND" } });
  }
  place(doc, part("jst-ph", { pins: "2" }), {
    ref: "J1",
    value: "1S LiPo 3.7-4.2V",
    x: 68,
    y: 37,
    pinNets: { 1: "VBAT", 2: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW_PWR",
    value: "Power",
    x: 68,
    y: 9.5,
    pinNets: { 1: "VBAT", 2: "VSYS" },
  });
  placeRegulator(doc, 54, 6.2, "VSYS", { ref: "U2", capOffset: 3.5 });
  place(doc, part("jst-sh", { pins: "4" }), {
    ref: "J2",
    value: "Qwiic I2C",
    x: 41,
    y: 5.5,
    pinNets: { 1: "GND", 2: "3V3", 3: "SDA", 4: "SCL" },
  });
}

function routeHandheldDpadGround(doc: BoardDocument) {
  for (const [ref] of HANDHELD_BUTTONS) {
    tieTactPin1(doc, ref);
  }
  trace(doc, "GND", "B.Cu", 0.5, pinXY(doc, "SW_LT", "1", 1), pinXY(doc, "SW_RT", "1", 0));
  trace(doc, "GND", "B.Cu", 0.5, [14, 34.25], [14, 16.25]);
  trace(doc, "GND", "B.Cu", 0.5, pinXY(doc, "SW_DN", "1", 1), [22, 16.25], [22, 9.5]);
}

function routeHandheldRightGround(doc: BoardDocument) {
  const vg: XY = [39.5, 9.5];
  trace(
    doc,
    "GND",
    "B.Cu",
    0.5,
    pinXY(doc, "SW_UP", "1", 0),
    [10.75, 40.5],
    [37.19, 40.5],
    pinXY(doc, "U1", "1"),
  );
  trace(doc, "GND", "B.Cu", 0.5, [37.19, 40.5], [69, 40.5], pinXY(doc, "J1", "2"));
  trace(
    doc,
    "GND",
    "B.Cu",
    0.5,
    pinXY(doc, "J1", "2"),
    [69, 32],
    [69.25, 32],
    pinXY(doc, "SW_A", "1", 0),
  );
  trace(
    doc,
    "GND",
    "B.Cu",
    0.5,
    pinXY(doc, "SW_A", "1", 0),
    [59.25, 28.25],
    pinXY(doc, "SW_B", "1", 0),
  );
  via(doc, "GND", vg);
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "J2", "1"), vg);
  trace(doc, "GND", "B.Cu", 0.45, vg, [22, 9.5]);
}

function routeHandheldBattery(doc: BoardDocument) {
  const input: XY = [49.2, 7.15];
  trace(
    doc,
    "VBAT",
    "F.Cu",
    0.5,
    pinXY(doc, "J1", "1"),
    [67, 34],
    [78.5, 34],
    [78.5, 13.5],
    [66, 13.5],
    pinXY(doc, "SW_PWR", "1"),
  );
  via(doc, "VSYS", input);
  trace(doc, "VSYS", "B.Cu", 0.5, pinXY(doc, "SW_PWR", "2"), [68, 6], [50.35, 6], input);
  trace(doc, "VSYS", "F.Cu", 0.5, input, pinXY(doc, "C1", "1"), pinXY(doc, "U2", "1"));
  trace(doc, "VSYS", "F.Cu", 0.3, [51.6, 7.15], [51.6, 5.25], pinXY(doc, "U2", "3"));
}

function routeHandheldRegulator(doc: BoardDocument) {
  const output: XY = [58.8, 7.15];
  const v3: XY = [40.5, 10.5];
  trace(
    doc,
    "GND",
    "F.Cu",
    0.5,
    pinXY(doc, "C1", "2"),
    [50.5, 3.8],
    [57.5, 3.8],
    pinXY(doc, "C2", "2"),
  );
  trace(doc, "GND", "F.Cu", 0.35, [54, 3.8], [54, 6.2], pinXY(doc, "U2", "2"));
  trace(doc, "GND", "F.Cu", 0.5, [57.5, 3.8], [61, 3.8], [61, 21.25], pinXY(doc, "SW_B", "1"));
  trace(doc, "3V3", "F.Cu", 0.45, pinXY(doc, "U2", "5"), pinXY(doc, "C2", "1"), output);
  via(doc, "3V3", output);
  via(doc, "3V3", v3);
  trace(doc, "3V3", "F.Cu", 0.45, pinXY(doc, "J2", "2"), v3);
  trace(doc, "3V3", "B.Cu", 0.45, output, [58.8, 10.5], v3, [39.73, 11.27], pinXY(doc, "U1", "2"));
}

function routeHandheldI2c(doc: BoardDocument) {
  const vsda: XY = [41.5, 13.5];
  via(doc, "SDA", vsda);
  trace(doc, "SDA", "F.Cu", 0.25, pinXY(doc, "J2", "3"), vsda);
  trace(doc, "SDA", "B.Cu", 0.25, vsda, [44.81, 16.81], pinXY(doc, "U1", "4"));
  trace(
    doc,
    "SCL",
    "F.Cu",
    0.25,
    pinXY(doc, "J2", "4"),
    [42.5, 12],
    [42.27, 12.23],
    pinXY(doc, "U1", "3"),
  );
}

export function oledHandheld(doc: BoardDocument) {
  handheldParts(doc);
  routeHandheldDpadGround(doc);
  routeHandheldRightGround(doc);
  routeHandheldBattery(doc);
  routeHandheldRegulator(doc);
  routeHandheldI2c(doc);
  label(doc, "OLED POCKET HANDHELD", 41, 43.2, 1.05);
  label(doc, "D-PAD", 14, 5.5, 0.9);
  label(doc, "A / B", 67.5, 32, 0.9);
  label(doc, "1S 3.7-4.2V", 68, 42, 1);
  label(doc, "+", 63.5, 37, 1.2);
  label(doc, "-", 72.5, 37, 1.2);
}

function powerHubInputs(doc: BoardDocument) {
  const input = generateFootprint("amass-xt30u", { style: "vertical", gender: "male" });
  const sourcing = { manufacturer: "Amass", mpn: "XT30UPB-M30.G.Y" };
  place(doc, input, {
    ref: "J1",
    value: `${sourcing.manufacturer} ${sourcing.mpn} 5V DC IN`,
    sourcing,
    x: 11,
    y: 22,
    rotDeg: 90,
    pinNets: { 1: "VIN", 2: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW1",
    value: "Main Power",
    x: 22,
    y: 13,
    pinNets: { 1: "VIN", 2: "VSW" },
  });
  placeRegulator(doc, 34, 22, "VSW");
  place(doc, part("chip", { size: "0603" }), {
    ref: "R1",
    value: "1k",
    x: 32,
    y: 31,
    pinNets: { 1: "3V3", 2: "LED" },
  });
  place(doc, part("smd-led", { size: "0603" }), {
    ref: "D1",
    value: "Green",
    x: 38,
    y: 31,
    rotDeg: 180,
    pinNets: { 1: "GND", 2: "LED" },
  });
}

function powerHubOutputs(doc: BoardDocument) {
  const term = part("screw-terminal", { pins: 2 });
  place(doc, term, {
    ref: "J2",
    value: "VSW OUT",
    x: 54,
    y: 29,
    rotDeg: 90,
    pinNets: { 1: "VSW", 2: "GND" },
  });
  place(doc, term, {
    ref: "J3",
    value: "3V3 OUT",
    x: 54,
    y: 15,
    rotDeg: 90,
    pinNets: { 1: "3V3", 2: "GND" },
  });
  place(doc, part("jst-xh", { pins: "4" }), {
    ref: "J4",
    value: "Aux Power",
    x: 34,
    y: 6.5,
    pinNets: { 1: "VSW", 2: "3V3", 3: "GND", 4: "GND" },
  });
}

function routePowerHubSupply(doc: BoardDocument) {
  trace(doc, "VIN", "F.Cu", 1, pinXY(doc, "J1", "1"), [20, 19.5], pinXY(doc, "SW1", "1"));
  trace(doc, "VSW", "F.Cu", 0.8, pinXY(doc, "SW1", "2"), [22, 22.95], pinXY(doc, "C1", "1"));
  trace(doc, "VSW", "F.Cu", 0.45, pinXY(doc, "C1", "1"), pinXY(doc, "U1", "1"));
  trace(doc, "VSW", "F.Cu", 0.35, [30.5, 22.95], [30.5, 21.05], pinXY(doc, "U1", "3"));
  trace(doc, "VSW", "B.Cu", 0.9, pinXY(doc, "SW1", "2"), [22, 6.5], pinXY(doc, "J4", "1"));
  trace(doc, "VSW", "B.Cu", 0.9, pinXY(doc, "SW1", "2"), [22, 27.73], pinXY(doc, "J2", "1"));
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.65,
    pinXY(doc, "U1", "5"),
    pinXY(doc, "C2", "1"),
    [44, 22.95],
    [44, 13.73],
    pinXY(doc, "J3", "1"),
  );
  trace(doc, "3V3", "F.Cu", 0.55, [44, 13.73], [44, 10], [32.75, 10], pinXY(doc, "J4", "2"));
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.35,
    pinXY(doc, "C2", "1"),
    [40, 27],
    [31.2, 27],
    pinXY(doc, "R1", "1"),
  );
  trace(doc, "LED", "F.Cu", 0.3, pinXY(doc, "R1", "2"), pinXY(doc, "D1", "2"));
}

function routePowerHubBackGround(doc: BoardDocument) {
  const j2g = pinXY(doc, "J2", "2");
  const j3g = pinXY(doc, "J3", "2");
  trace(doc, "GND", "B.Cu", 0.9, pinXY(doc, "J1", "2"), [11, 35.5], [54, 35.5], j2g);
  trace(doc, "GND", "B.Cu", 0.9, j2g, [58, 30.27], [58, 16.27], j3g);
  trace(
    doc,
    "GND",
    "B.Cu",
    0.8,
    [58, 16.27],
    [58, 6.5],
    pinXY(doc, "J4", "4"),
    pinXY(doc, "J4", "3"),
  );
}

function routePowerHubFrontGround(doc: BoardDocument) {
  const vg: XY = [35.25, 18.8];
  const d1g = pinXY(doc, "D1", "1");
  trace(
    doc,
    "GND",
    "F.Cu",
    0.5,
    pinXY(doc, "C1", "2"),
    [28, 18.8],
    [40, 18.8],
    pinXY(doc, "C2", "2"),
  );
  trace(doc, "GND", "F.Cu", 0.35, [34, 18.8], [34, 22], pinXY(doc, "U1", "2"));
  via(doc, "GND", vg);
  trace(doc, "GND", "B.Cu", 0.5, vg, pinXY(doc, "J4", "3"));
  trace(doc, "GND", "F.Cu", 0.4, d1g, [38.8, 34], [54, 34], pinXY(doc, "J2", "2"));
}

function hubPinLabels(doc: BoardDocument, ref: string, signOffset: number, railOffset: number) {
  const part = doc.components.find((c) => c.ref === ref);
  const fp = part && doc.footprints[part.footprintId];
  if (!part || !fp) {
    throw new Error(`Missing power connector ${ref}`);
  }
  const sign = { anchorComponentId: ref, rotDeg: -part.rotDeg };
  const caption = { anchorComponentId: ref, rotDeg: ref === "J4" ? 90 : -part.rotDeg };
  for (const { number, x } of fp.pads) {
    const rail = part.pinNets[number];
    if (rail) {
      label(doc, rail === "GND" ? "-" : "+", x, signOffset, 2.4, sign);
      label(doc, rail, x, railOffset, 1.15, caption);
    }
  }
}

function hubLabels(doc: BoardDocument) {
  label(doc, "XT30 DUAL-RAIL POWER HUB", 32, 39.2, 1.05);
  const input = { anchorComponentId: "J1", rotDeg: -90 };
  label(doc, "5V DC ONLY", 8, 0, 1.3, input);
  label(doc, "J1", -7.5, 0, 1, input);
  label(doc, "J2  5V SW", 4.5, 0, 1, { anchorComponentId: "J2", rotDeg: -90 });
  label(doc, "J3  3V3", 4.5, 0, 1, { anchorComponentId: "J3", rotDeg: -90 });
  label(doc, "J4", 0, -4.8, 1, { anchorComponentId: "J4", rotDeg: 0 });
  hubPinLabels(doc, "J1", 4.1, 6.6);
  hubPinLabels(doc, "J2", 4.5, 7.5);
  hubPinLabels(doc, "J3", 4.5, 7.5);
  hubPinLabels(doc, "J4", 4, 6.7);
}

export function powerHub(doc: BoardDocument) {
  powerHubInputs(doc);
  powerHubOutputs(doc);
  routePowerHubSupply(doc);
  routePowerHubBackGround(doc);
  routePowerHubFrontGround(doc);
  hubLabels(doc);
}
