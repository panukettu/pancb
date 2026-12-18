import type { BoardDocument } from "../../types.ts";
import { part, pinXY, placeRegulator, via, type TracePath, type XY } from "./templates-gadgets.ts";
import { grid, label, place, trace } from "./templates-grid.ts";

interface StripSpec {
  x: number;
  y: number;
  cols: number;
  midRows: number;
}

function protoStrip(doc: BoardDocument, spec: StripSpec) {
  grid(doc, { ref: "P1", x: spec.x, y: spec.y, cols: spec.cols, rows: 1, rowNets: ["3V3"] });
  grid(doc, { ref: "P2", x: spec.x, y: spec.y - 2.54, cols: spec.cols, rows: spec.midRows });
  const gndY = Number((spec.y - 2.54 * (spec.midRows + 1)).toFixed(2));
  grid(doc, { ref: "P3", x: spec.x, y: gndY, cols: spec.cols, rows: 1, rowNets: ["GND"] });
}

function portable18650Core(doc: BoardDocument) {
  const cell = part("battery-holder", { cell: "18650" });
  place(doc, cell, {
    ref: "BT1",
    value: "18650 Li-ion",
    x: 51,
    y: 34,
    pinNets: { 1: "VBAT", 2: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW1",
    value: "Power",
    x: 14,
    y: 17,
    pinNets: { 1: "VBAT", 2: "VSW" },
  });
  placeRegulator(doc, 32, 16, "VSW");
  place(doc, part("chip", { size: "0603" }), {
    ref: "R1",
    value: "1k",
    x: 44,
    y: 18,
    pinNets: { 1: "3V3", 2: "LED" },
  });
  place(doc, part("smd-led", { size: "0603" }), {
    ref: "D1",
    value: "Green",
    x: 49,
    y: 18,
    rotDeg: 180,
    pinNets: { 1: "GND", 2: "LED" },
  });
}

function portable18650Ports(doc: BoardDocument) {
  place(doc, part("jst-sh", { pins: "4" }), {
    ref: "J1",
    value: "Qwiic",
    x: 32,
    y: 5.5,
    pinNets: { 1: "GND", 2: "3V3" },
  });
  place(doc, part("screw-terminal", { pins: 2 }), {
    ref: "J2",
    value: "3V3 OUT",
    x: 14,
    y: 7,
    pinNets: { 1: "3V3", 2: "GND" },
  });
  protoStrip(doc, { x: 56, y: 18, cols: 14, midRows: 3 });
}

function route18650Input(doc: BoardDocument) {
  const sw2 = pinXY(doc, "SW1", "2");
  trace(doc, "VBAT", "F.Cu", 1, pinXY(doc, "BT1", "1"), [12, 34], pinXY(doc, "SW1", "1"));
  const vsw: TracePath = [
    sw2,
    [14, 14],
    [22, 14],
    [22, 16.95],
    pinXY(doc, "C1", "1"),
    pinXY(doc, "U1", "1"),
  ];
  trace(doc, "VSW", "F.Cu", 0.7, ...vsw);
  trace(doc, "VSW", "F.Cu", 0.35, [28.5, 16.95], [28.5, 15.05], pinXY(doc, "U1", "3"));
  trace(doc, "LED", "F.Cu", 0.25, pinXY(doc, "R1", "2"), pinXY(doc, "D1", "2"));
}

function route18650Rails(doc: BoardDocument) {
  const v3: XY = [31.5, 10];
  const v3b: XY = [41.5, 18];
  const rail: TracePath = [
    pinXY(doc, "U1", "5"),
    pinXY(doc, "C2", "1"),
    [40, 16.95],
    [40, 20.5],
    [56, 20.5],
    [56, 18],
  ];
  trace(doc, "3V3", "F.Cu", 0.65, ...rail);
  trace(doc, "3V3", "F.Cu", 0.35, [40, 18], v3b, pinXY(doc, "R1", "1"));
  via(doc, "3V3", v3);
  via(doc, "3V3", v3b);
  trace(doc, "3V3", "F.Cu", 0.45, pinXY(doc, "J1", "2"), v3);
  trace(doc, "3V3", "B.Cu", 0.55, pinXY(doc, "J2", "1"), [12.73, 10], v3, [41.5, 10], v3b);
}

function route18650Ground(doc: BoardDocument) {
  const vd: XY = [49.8, 15.5];
  trace(doc, "GND", "B.Cu", 0.9, pinXY(doc, "BT1", "2"), [91.5, 34], [91.5, 7.84], [89.02, 7.84]);
  const bot: TracePath = [[56, 7.84], [52, 7.84], [52, 4.5], [15.27, 4.5], pinXY(doc, "J2", "2")];
  trace(doc, "GND", "B.Cu", 0.7, ...bot);
  const top: TracePath = [
    pinXY(doc, "C1", "2"),
    [26, 12.2],
    [49.8, 12.2],
    vd,
    pinXY(doc, "D1", "1"),
  ];
  trace(doc, "GND", "F.Cu", 0.5, ...top);
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "C2", "2"), [38, 12.2]);
  trace(doc, "GND", "F.Cu", 0.35, [32, 12.2], [32, 16], pinXY(doc, "U1", "2"));
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "J1", "1"), [30.5, 12.2]);
  via(doc, "GND", vd);
  trace(doc, "GND", "B.Cu", 0.45, vd, [52, 15.5], [52, 7.84]);
}

export function portable18650(doc: BoardDocument) {
  portable18650Core(doc);
  portable18650Ports(doc);
  route18650Input(doc);
  route18650Rails(doc);
  route18650Ground(doc);
  label(doc, "18650 PORTABLE POWER BASE", 51, 2.5, 1.05);
  label(doc, "+", 12.5, 34, 1.3);
  label(doc, "-", 89.5, 34, 1.3);
}

function field21700Core(doc: BoardDocument) {
  const cell = part("battery-holder", { cell: "21700" });
  place(doc, cell, {
    ref: "BT1",
    value: "21700 Li-ion",
    x: 54,
    y: 38,
    pinNets: { 1: "VBAT", 2: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW1",
    value: "Power",
    x: 15,
    y: 19,
    pinNets: { 1: "VBAT", 2: "VSW" },
  });
  placeRegulator(doc, 34, 18, "VSW");
}

function field21700Ports(doc: BoardDocument) {
  place(doc, part("amass-xt30u"), {
    ref: "J1",
    value: "Aux VSW",
    x: 15,
    y: 8,
    pinNets: { 1: "VSW", 2: "GND" },
  });
  place(doc, part("grove"), {
    ref: "J2",
    value: "Grove I2C",
    x: 34,
    y: 7,
    pinNets: { 3: "3V3", 4: "GND" },
  });
  place(doc, part("jst-sh", { pins: "4" }), {
    ref: "J3",
    value: "Qwiic",
    x: 50,
    y: 6.5,
    pinNets: { 1: "GND", 2: "3V3" },
  });
  protoStrip(doc, { x: 60, y: 20, cols: 14, midRows: 3 });
}

function route21700Input(doc: BoardDocument) {
  const sw2 = pinXY(doc, "SW1", "2");
  trace(doc, "VBAT", "F.Cu", 1.1, pinXY(doc, "BT1", "1"), [13, 38], pinXY(doc, "SW1", "1"));
  const vsw: TracePath = [
    sw2,
    [15, 15.5],
    [24, 15.5],
    [24, 18.95],
    pinXY(doc, "C1", "1"),
    pinXY(doc, "U1", "1"),
  ];
  trace(doc, "VSW", "F.Cu", 0.9, ...vsw);
  trace(doc, "VSW", "F.Cu", 0.35, [30.5, 18.95], [30.5, 17.05], pinXY(doc, "U1", "3"));
  trace(doc, "VSW", "B.Cu", 1, sw2, [15, 15.5], [12.5, 15.5], pinXY(doc, "J1", "1"));
}

function route21700Rails(doc: BoardDocument) {
  const v3: XY = [49.5, 11];
  const top: TracePath = [
    pinXY(doc, "U1", "5"),
    pinXY(doc, "C2", "1"),
    [44, 18.95],
    [44, 20],
    [60, 20],
  ];
  trace(doc, "3V3", "F.Cu", 0.65, ...top);
  via(doc, "3V3", v3);
  trace(doc, "3V3", "F.Cu", 0.45, pinXY(doc, "J3", "2"), v3);
  const bot: TracePath = [pinXY(doc, "J2", "3"), [35, 11], v3, [56, 11], [56, 20], [60, 20]];
  trace(doc, "3V3", "B.Cu", 0.55, ...bot);
}

function route21700Ground(doc: BoardDocument) {
  const vg: XY = [28, 14.2];
  trace(doc, "GND", "B.Cu", 1, pinXY(doc, "BT1", "2"), [96, 38], [96, 9.84], [93.02, 9.84]);
  const bot: TracePath = [[60, 9.84], [55, 9.84], [55, 4.5], [37, 4.5], pinXY(doc, "J2", "4")];
  trace(doc, "GND", "B.Cu", 0.8, ...bot);
  trace(doc, "GND", "B.Cu", 0.8, [37, 4.5], [17.5, 4.5], pinXY(doc, "J1", "2"));
  trace(doc, "GND", "F.Cu", 0.5, pinXY(doc, "C1", "2"), vg, [48.5, 14.2], pinXY(doc, "J3", "1"));
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "C2", "2"), [40, 14.2]);
  trace(doc, "GND", "F.Cu", 0.35, [34, 14.2], [34, 18], pinXY(doc, "U1", "2"));
  via(doc, "GND", vg);
  trace(doc, "GND", "B.Cu", 0.5, vg, [28, 4.5]);
}

export function field21700(doc: BoardDocument) {
  field21700Core(doc);
  field21700Ports(doc);
  route21700Input(doc);
  route21700Rails(doc);
  route21700Ground(doc);
  label(doc, "21700 FIELD NODE", 54, 2.5, 1.1);
  label(doc, "+", 12, 38, 1.3);
  label(doc, "-", 96, 38, 1.3);
}

function motorDriverChannels(doc: BoardDocument) {
  const mos = part("to-tht", { package: "TO-220", orientation: "vertical" });
  const fly = part("diode", { package: "SMA" });
  const term = part("screw-terminal", { pins: 2 });
  for (const [i, y] of [34, 14].entries()) {
    const n = i + 1;
    const out = `M${n}_OUT`;
    place(doc, mos, {
      ref: `Q${n}`,
      value: "IRLZ44N",
      x: 34,
      y,
      pinNets: { 1: `PWM${n}`, 2: out, 3: "GND" },
    });
    place(doc, fly, {
      ref: `D${n}`,
      value: "SS34",
      x: 48,
      y,
      rotDeg: -90,
      pinNets: { 1: "VMOT", 2: out },
    });
    place(doc, term, {
      ref: `J${n + 1}`,
      value: `MOTOR ${n}`,
      x: 62,
      y,
      rotDeg: -90,
      pinNets: { 1: "VMOT", 2: out },
    });
  }
}

function motorDriverPorts(doc: BoardDocument) {
  place(doc, part("barrel-jack"), {
    ref: "J1",
    value: "DC IN 12V",
    x: 11,
    y: 24,
    rotDeg: 90,
    pinNets: { 1: "VMOT", 2: "GND", 3: "GND" },
  });
  place(doc, part("header", { rows: 1, pinsPerRow: 6 }), {
    ref: "J4",
    value: "Logic",
    x: 20,
    y: 8,
    rotDeg: 90,
    pinNets: { 1: "PWM1", 2: "PWM2", 6: "GND" },
  });
}

function routeMotorVmot(doc: BoardDocument) {
  const j2p = pinXY(doc, "J2", "1");
  const j3p = pinXY(doc, "J3", "1");
  trace(doc, "VMOT", "F.Cu", 1.1, pinXY(doc, "J1", "1"), [5, 39], [48, 39], pinXY(doc, "D1", "1"));
  trace(doc, "VMOT", "F.Cu", 1.1, [48, 39], [62, 39], j2p);
  trace(doc, "VMOT", "F.Cu", 1.1, j2p, [66.5, 35.27], [66.5, 15.27], j3p);
  trace(doc, "VMOT", "F.Cu", 1.1, j3p, [54, 15.27], [54, 15.69], pinXY(doc, "D2", "1"));
}

function routeMotorOutputs(doc: BoardDocument) {
  trace(
    doc,
    "M1_OUT",
    "F.Cu",
    1,
    pinXY(doc, "Q1", "2"),
    [34, 30.5],
    [48, 30.5],
    pinXY(doc, "D1", "2"),
  );
  trace(doc, "M1_OUT", "F.Cu", 1, [48, 30.5], [57, 30.5], [57, 32.73], pinXY(doc, "J2", "2"));
  trace(
    doc,
    "M2_OUT",
    "F.Cu",
    1,
    pinXY(doc, "Q2", "2"),
    [34, 10.5],
    [48, 10.5],
    pinXY(doc, "D2", "2"),
  );
  trace(doc, "M2_OUT", "F.Cu", 1, [48, 10.5], [57, 10.5], [57, 12.73], pinXY(doc, "J3", "2"));
}

function routeMotorControl(doc: BoardDocument) {
  const gnd: TracePath = [
    pinXY(doc, "J1", "3"),
    pinXY(doc, "J1", "2"),
    [11, 4.5],
    [36.54, 4.5],
    pinXY(doc, "Q2", "3"),
    pinXY(doc, "Q1", "3"),
  ];
  trace(doc, "GND", "B.Cu", 1, ...gnd);
  trace(doc, "GND", "B.Cu", 0.6, pinXY(doc, "J4", "6"), [26.35, 4.5]);
  trace(
    doc,
    "PWM1",
    "B.Cu",
    0.35,
    pinXY(doc, "J4", "1"),
    [13.65, 22],
    [31.46, 22],
    pinXY(doc, "Q1", "1"),
  );
  trace(doc, "PWM2", "B.Cu", 0.35, pinXY(doc, "J4", "2"), [16.19, 14], pinXY(doc, "Q2", "1"));
}

export function motorDriver(doc: BoardDocument) {
  motorDriverPorts(doc);
  motorDriverChannels(doc);
  routeMotorVmot(doc);
  routeMotorOutputs(doc);
  routeMotorControl(doc);
  label(doc, "DUAL MOSFET MOTOR DRIVER", 36, 44.5, 1.05);
  label(doc, "M1", 55, 34, 0.9);
  label(doc, "M2", 55, 14, 0.9);
}

function benchPsuInput(doc: BoardDocument) {
  place(doc, part("barrel-jack"), {
    ref: "J1",
    value: "DC IN",
    x: 11,
    y: 26,
    rotDeg: 90,
    pinNets: { 1: "VIN", 2: "GND", 3: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW1",
    value: "Power",
    x: 24,
    y: 34,
    pinNets: { 1: "VIN", 2: "VSW" },
  });
}

function benchPsuRegulator(doc: BoardDocument) {
  const cap = part("chip", { size: "0805" });
  const ldo = part("power-tab", { package: "SOT-223" });
  place(doc, ldo, {
    ref: "U1",
    value: "AMS1117-3.3",
    x: 38,
    y: 26,
    pinNets: { 1: "GND", 2: "3V3", 3: "VSW", 4: "3V3" },
  });
  place(doc, cap, {
    ref: "C1",
    value: "10uF",
    x: 31,
    y: 26,
    rotDeg: -90,
    pinNets: { 1: "VSW", 2: "GND" },
  });
  place(doc, cap, {
    ref: "C2",
    value: "22uF",
    x: 46,
    y: 26,
    rotDeg: -90,
    pinNets: { 1: "3V3", 2: "GND" },
  });
}

function benchPsuOutputs(doc: BoardDocument) {
  const term = part("screw-terminal", { pins: 2 });
  place(doc, part("chip", { size: "0603" }), {
    ref: "R1",
    value: "1k",
    x: 37,
    y: 35,
    pinNets: { 1: "3V3", 2: "LED" },
  });
  const led = part("smd-led", { size: "0603" });
  place(doc, led, {
    ref: "D1",
    value: "Green",
    x: 43,
    y: 35,
    rotDeg: 180,
    pinNets: { 1: "GND", 2: "LED" },
  });
  place(doc, term, {
    ref: "J2",
    value: "VSW OUT",
    x: 58,
    y: 32,
    rotDeg: -90,
    pinNets: { 1: "VSW", 2: "GND" },
  });
  place(doc, term, {
    ref: "J3",
    value: "3V3 OUT",
    x: 58,
    y: 20,
    rotDeg: -90,
    pinNets: { 1: "3V3", 2: "GND" },
  });
  protoStrip(doc, { x: 14, y: 14, cols: 16, midRows: 2 });
}

function routeBenchPsuSupply(doc: BoardDocument) {
  const sw2 = pinXY(doc, "SW1", "2");
  const c2p = pinXY(doc, "C2", "1");
  const vin: TracePath = [
    pinXY(doc, "J1", "1"),
    [5, 36],
    [17, 36],
    [17, 38],
    [22, 38],
    pinXY(doc, "SW1", "1"),
  ];
  trace(doc, "VIN", "F.Cu", 1, ...vin);
  trace(doc, "VSW", "F.Cu", 0.9, sw2, [24, 26.95], pinXY(doc, "C1", "1"));
  trace(
    doc,
    "VSW",
    "F.Cu",
    0.7,
    pinXY(doc, "C1", "1"),
    [32.5, 26.95],
    [32.5, 23.7],
    pinXY(doc, "U1", "3"),
  );
  trace(doc, "VSW", "B.Cu", 0.9, sw2, [24, 38], [58, 38], pinXY(doc, "J2", "1"));
  trace(doc, "3V3", "F.Cu", 0.8, pinXY(doc, "U1", "2"), pinXY(doc, "U1", "4"), [41.02, 26.95], c2p);
  trace(doc, "3V3", "F.Cu", 0.8, c2p, [53, 26.95], [53, 21.27], pinXY(doc, "J3", "1"));
  trace(doc, "3V3", "F.Cu", 0.65, [53, 21.27], [53, 14], [52.1, 14]);
  trace(doc, "3V3", "F.Cu", 0.35, c2p, [46, 30.5], [36.2, 30.5], pinXY(doc, "R1", "1"));
  trace(doc, "LED", "F.Cu", 0.25, pinXY(doc, "R1", "2"), pinXY(doc, "D1", "2"));
}

function routeBenchPsuGroundBus(doc: BoardDocument) {
  trace(
    doc,
    "GND",
    "B.Cu",
    1,
    pinXY(doc, "J1", "3"),
    pinXY(doc, "J1", "2"),
    [11, 6.38],
    [14, 6.38],
  );
  trace(doc, "GND", "B.Cu", 0.9, [52.1, 6.38], [62.5, 6.38], [62.5, 18.73], pinXY(doc, "J3", "2"));
  trace(doc, "GND", "B.Cu", 0.9, [62.5, 18.73], [62.5, 30.73], pinXY(doc, "J2", "2"));
}

function routeBenchPsuGroundLocal(doc: BoardDocument) {
  const vg: XY = [31, 20.5];
  const vu: XY = [33, 30.5];
  const vd: XY = [48, 35];
  trace(doc, "GND", "F.Cu", 0.5, pinXY(doc, "C1", "2"), vg, [46, 20.5], pinXY(doc, "C2", "2"));
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "U1", "1"), [33, 28.3], vu);
  via(doc, "GND", vg);
  via(doc, "GND", vu);
  via(doc, "GND", vd);
  trace(doc, "GND", "B.Cu", 0.5, vu, [33, 20.5], vg, [31, 17.5], [11, 17.5]);
  trace(doc, "GND", "F.Cu", 0.35, pinXY(doc, "D1", "1"), vd);
  trace(doc, "GND", "B.Cu", 0.45, vd, [48, 20.5], [33, 20.5]);
}

export function benchBarrelPsu(doc: BoardDocument) {
  benchPsuInput(doc);
  benchPsuRegulator(doc);
  benchPsuOutputs(doc);
  routeBenchPsuSupply(doc);
  routeBenchPsuGroundBus(doc);
  routeBenchPsuGroundLocal(doc);
  label(doc, "DC BARREL BENCH PSU", 34, 41, 1.05);
  label(doc, "VSW", 52, 32, 0.8);
  label(doc, "3V3", 52, 20, 0.8);
}
