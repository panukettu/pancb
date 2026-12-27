import type { BoardDocument } from "../../types.ts";
import { generateFootprint } from "../footprints/catalog.ts";
import { withFootprintId } from "../footprints/ipc7351.ts";
import { grid, label, line, PITCH, place, trace } from "./templates-grid.ts";
import { moduleSocket } from "./templates-socket.ts";

function antenna(doc: BoardDocument, left: number, bottom: number, right: number, top: number) {
  doc.keepouts.push({
    id: "rf",
    layer: "all-copper",
    reason: "RF antenna clearance",
    shape: [
      { x: left, y: bottom },
      { x: right, y: bottom },
      { x: right, y: top },
      { x: left, y: top },
    ],
  });
}

function picoGround(doc: BoardDocument) {
  trace(doc, "GND", "B.Cu", 0.5, [6.58, 31.39], [6.58, 8.03], [9.12, 5.49]);
  for (const x of [19.28, 31.98, 44.68]) {
    if (x !== 19.28) {
      trace(doc, "GND", "B.Cu", 0.5, [x, 31.39], [x, 13.61]);
    }
    trace(doc, "GND", "B.Cu", 0.35, [x, 13.61], [x + 1.27, 12.34], [x + 1.27, 6.76], [x, 5.49]);
  }
}

export function pico(doc: BoardDocument) {
  const fp = moduleSocket({
    name: "Pico-2W",
    pins: 20,
    spacing: 17.78,
    width: 21,
    length: 51,
    style: "pico",
  });
  place(doc, fp, {
    ref: "J1",
    x: 25.63,
    y: 22.5,
    rotDeg: -90,
    pinNets: {
      3: "GND",
      8: "GND",
      13: "GND",
      18: "GND",
      23: "GND",
      28: "GND",
      38: "GND",
      36: "3V3",
      40: "5V",
    },
  });
  antenna(doc, 45, 15, 60, 30);
  grid(doc, { ref: "P1", x: 9.12, y: 42.05, cols: 17, rows: 4, rowNets: ["3V3", "5V"] });
  grid(doc, { ref: "P2", x: 9.12, y: 10.57, cols: 17, rows: 2 });
  grid(doc, { ref: "P3", x: 9.12, y: 5.49, cols: 17, rows: 1, rowNets: ["GND"] });
  trace(doc, "5V", "B.Cu", 0.55, [1.5, 31.39], [1.5, 34.43], [6.58, 39.51], [9.12, 39.51]);
  trace(doc, "3V3", "B.Cu", 0.35, [11.66, 31.39], [12.93, 32.66], [12.93, 40.78], [11.66, 42.05]);
  picoGround(doc);
  picoLegend(doc);
}

function picoLegend(doc: BoardDocument) {
  label(doc, "PICO / PICO 2W PROTO", 30, 2.6, 1.4);
  label(doc, "5V", 52.3, 39.51, 0.9);
  label(doc, "3V3", 52.5, 42.05, 0.8);
  label(doc, "GND", 52.5, 5.49, 0.8);
  line(doc, [9, 2.6], [12, 2.6]);
  line(doc, [48, 2.6], [51, 2.6]);
  line(doc, [8, 38.24], [51, 38.24]);
  line(doc, [8, 6.76], [51, 6.76]);
}

function gpioPower(doc: BoardDocument) {
  trace(
    doc,
    "5V",
    "B.Cu",
    0.35,
    [8.37, 27.77],
    [10.91, 27.77],
    [9.64, 26.5],
    [9.64, 18.88],
    [10.91, 17.61],
  );
  for (const x of [8.37, 28.69]) {
    trace(doc, "3V3", "B.Cu", 0.5, [x, 25.23], [x, 20.15]);
  }
  for (const pin of [6, 9, 14, 20, 25, 30, 34, 39]) {
    const x = 8.37 + Math.floor((pin - 1) / 2) * PITCH;
    const y = pin % 2 === 0 ? 27.77 : 25.23;
    trace(doc, "GND", "B.Cu", 0.35, [x, y], [x - 1.27, y - 1.27], [x - 1.27, 16.34], [x, 15.07]);
  }
}

function rpiHeader() {
  const header = generateFootprint("header", { rows: 2, pinsPerRow: 20 });
  return withFootprintId({
    ...header,
    graphics: header.graphics.filter((g) => g.layer !== "F.SilkS"),
  });
}

export function raspberryPi(doc: BoardDocument) {
  place(doc, rpiHeader(), {
    ref: "J1",
    x: 32.5,
    y: 26.5,
    rotDeg: 90,
    pinNets: {
      1: "3V3",
      2: "5V",
      4: "5V",
      6: "GND",
      9: "GND",
      14: "GND",
      17: "3V3",
      20: "GND",
      25: "GND",
      30: "GND",
      34: "GND",
      39: "GND",
    },
  });
  const rowNets = ["3V3", "5V", "GND"];
  grid(doc, { ref: "P1", x: 8.37, y: 20.15, cols: 20, rows: 8, rowNets });
  gpioPower(doc);
  for (const [i, net] of rowNets.entries()) {
    label(doc, net, 4.5, 20.15 - i * PITCH);
  }
  label(doc, "RPI ZERO / GPIO", 32.5, 22.65, 1.1);
  label(doc, "1", 8.37, 22.65);
  label(doc, "39", 56.63, 22.65);
  line(doc, [7.3, 13.8], [57.7, 13.8]);
}

type CompactChip = "C3" | "S3" | "C6";

export function compact(doc: BoardDocument, chip: CompactChip) {
  const c6 = chip === "C6";
  const x = c6 ? 28 : 23;
  const pins = c6 ? 11 : 8;
  const length = (pins + 1) * PITCH;
  const last = 2 * pins;
  const name = c6 ? "ESP32-C6" : `ESP32-${chip} SuperMini`;
  const fp = moduleSocket({
    name,
    pins,
    spacing: 15.24,
    width: 18,
    length,
    style: "compact",
  });
  place(doc, fp, {
    ref: "J1",
    x,
    y: length / 2,
    pinNets: { [last]: "5V", [last - 1]: "GND", [last - 2]: "3V3" },
  });
  antenna(doc, x - 6.5, length - 7, x + 6.5, c6 ? 40 : 38);
  compactFields(doc, x, c6 ? 6 : 4);
  label(doc, name.toUpperCase(), x, c6 ? 35.6 : 34.7, 1.05);
  line(doc, [x - 5, length + 1], [x + 5, length + 1]);
}

function compactFields(doc: BoardDocument, x: number, cols: number) {
  const left = x - (cols + 3) * PITCH;
  const colNets = ["5V", "GND", "3V3"];
  grid(doc, { ref: "P1", x: left, y: 27.94, cols: 3, rows: 9, colNets });
  grid(doc, { ref: "P2", x: left + 3 * PITCH, y: 30.48, cols: cols - 3, rows: 9 });
  grid(doc, { ref: "P3", x: x + 10.16, y: 30.48, cols, rows: 10 });
  for (const [i, net] of colNets.entries()) {
    label(doc, net, left + i * PITCH, 30.6, 0.8, { rotDeg: 90 });
  }
  const pin = x - 7.62;
  trace(doc, "5V", "B.Cu", 0.55, [pin, 2.54], [left + 5.08, 2.54], [left, 7.62]);
  trace(doc, "GND", "B.Cu", 0.55, [pin, 5.08], [left + 5.08, 5.08], [left + 2.54, 7.62]);
  trace(doc, "3V3", "B.Cu", 0.55, [pin, 7.62], [left + 5.08, 7.62]);
  line(doc, [left + 6.35, 9], [left + 6.35, 32]);
}

export function camera(doc: BoardDocument) {
  const fp = moduleSocket({
    name: "ESP32-S3-WROOM-1-N16R8 CAM",
    pins: 22,
    spacing: 25.4,
    width: 28,
    length: 61.34,
    style: "camera",
  });
  const pinNets = cameraBreakouts(doc);
  place(doc, fp, {
    ref: "J1",
    x: 30.67,
    y: 25,
    rotDeg: -90,
    pinNets,
  });
  cameraKeepouts(doc);
  cameraPower(doc);
  label(doc, "ESP32-S3 CAM / N16R8", 34, 1.9, 1.1);
  label(doc, "5V", 59.7, 45.32, 0.8);
  label(doc, "3V3", 60, 42.78, 0.8);
  label(doc, "GND", 60, 4.68, 0.8);
  line(doc, [8, 41.51], [58.5, 41.51]);
  line(doc, [8, 5.95], [58.5, 5.95]);
}

function cameraBreakouts(doc: BoardDocument) {
  const pinNets: Record<string, string> = {
    1: "3V3",
    2: "3V3",
    21: "5V",
    22: "GND",
    23: "GND",
    24: "GND",
    44: "GND",
  };
  const top = breakoutRow(doc, pinNets, "top");
  const bottom = breakoutRow(doc, pinNets, "bottom");
  grid(doc, {
    ref: "P1",
    x: 9.08,
    y: 45.32,
    cols: 20,
    rows: 3,
    rowNets: ["5V", "3V3"],
    pinNets: top,
  });
  grid(doc, { ref: "P2", x: 9.08, y: 9.76, cols: 20, rows: 2, pinNets: bottom });
  grid(doc, { ref: "P3", x: 9.08, y: 4.68, cols: 20, rows: 1, rowNets: ["GND"] });
  return pinNets;
}

function breakoutRow(doc: BoardDocument, pins: Record<string, string>, side: "top" | "bottom") {
  const top = side === "top";
  const row: Record<string, string> = {};
  for (let col = 0; col < 20; col += 1) {
    const pin = top ? 20 - col : 25 + col;
    // GPIO35–37 are reserved for octal PSRAM on the N16R8.
    if (![32, 33, 34].includes(pin)) {
      const x = 9.08 + col * PITCH;
      const net = pins[pin] ?? `J1-${pin}`;
      pins[pin] = net;
      row[`${top ? "C" : "A"}${col + 1}`] = net;
      trace(doc, net, "F.Cu", 0.35, [x, top ? 37.7 : 12.3], [x, top ? 40.24 : 9.76]);
    }
  }
  return row;
}

function cameraPower(doc: BoardDocument) {
  trace(doc, "GND", "B.Cu", 0.5, [4, 37.7], [4, 12.3], [6.54, 12.3], [6.54, 7.22], [9.08, 4.68]);
  trace(doc, "GND", "B.Cu", 0.35, [57.34, 12.3], [56.07, 11.03], [56.07, 5.95], [57.34, 4.68]);
  trace(doc, "5V", "B.Cu", 0.5, [6.54, 37.7], [6.54, 42.78], [9.08, 45.32]);
  trace(
    doc,
    "3V3",
    "B.Cu",
    0.35,
    [54.8, 37.7],
    [57.34, 37.7],
    [56.07, 38.97],
    [56.07, 41.51],
    [57.34, 42.78],
  );
}

function cameraKeepouts(doc: BoardDocument) {
  antenna(doc, 55.5, 15, 68, 35);
  doc.keepouts.push({
    id: "camera",
    reason: "Camera lens and ribbon clearance",
    layer: "3d-envelope",
    shape: [
      { x: 11, y: 15 },
      { x: 34, y: 15 },
      { x: 34, y: 35 },
      { x: 11, y: 35 },
    ],
  });
}
