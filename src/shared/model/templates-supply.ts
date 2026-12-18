import type { BoardDocument, EmbeddedFootprint } from "../../types.ts";
import { generateFootprint } from "../footprints/catalog.ts";
import { pin1Dot, type FootprintParams } from "../footprints/ipc7351.ts";
import { label, line, place, trace } from "./templates-grid.ts";

function component(family: string, params: Partial<FootprintParams>) {
  const fp = generateFootprint(family, params);
  fp.graphics = fp.graphics.filter((g) => g.layer !== "F.SilkS");
  return fp;
}

function usbConnector(): EmbeddedFootprint {
  const fp = component("usb-c", { pins: "16" });
  // Each VBUS or ground pair shares one physical solder land on the TYPE-C-31-M-12.
  const pairs: Record<string, string> = { A1: "A1/B12", A4: "A4/B9", B4: "B4/A9", B1: "B1/A12" };
  fp.pads = fp.pads.filter((p) => !["B12", "B9", "A9", "A12"].includes(p.number));
  for (const pad of fp.pads) {
    pad.number = pairs[pad.number] ?? pad.number;
  }
  return fp;
}

function inputParts(doc: BoardDocument) {
  place(doc, usbConnector(), {
    ref: "J1",
    value: "USB-C 16P TYPE-C-31-M-12",
    x: 3,
    y: 28,
    rotDeg: -90,
    pinNets: {
      "A1/B12": "GND",
      "B1/A12": "GND",
      S1: "GND",
      "A4/B9": "5V",
      "B4/A9": "5V",
      A5: "CC1",
      B5: "CC2",
    },
  });
}

function resistors(doc: BoardDocument) {
  const resistor = component("chip", { size: "0603" });
  place(doc, resistor, {
    ref: "R1",
    value: "5.1k",
    x: 10.8,
    y: 29.25,
    pinNets: { 1: "CC1", 2: "GND" },
  });
  place(doc, resistor, {
    ref: "R2",
    value: "5.1k",
    x: 10.8,
    y: 26.25,
    pinNets: { 1: "CC2", 2: "GND" },
  });
  place(doc, resistor, {
    ref: "R3",
    value: "1k",
    x: 12.5,
    y: 17,
    rotDeg: 180,
    pinNets: { 1: "3V3", 2: "LED" },
  });
}

function regulatorParts(doc: BoardDocument) {
  const ldo = component("sot", { package: "SOT-23-5" });
  ldo.graphics.push(pin1Dot({ x: -1.15, y: 1.8 }));
  place(doc, ldo, {
    ref: "U1",
    value: "AP2112K-3.3",
    x: 9.5,
    y: 39,
    pinNets: { 1: "5V", 2: "GND", 3: "5V", 5: "3V3" },
  });
  const cap = component("chip", { size: "0805" });
  place(doc, cap, {
    ref: "C1",
    value: "10uF",
    x: 5.65,
    y: 39,
    rotDeg: -90,
    pinNets: { 1: "5V", 2: "GND" },
  });
  place(doc, cap, {
    ref: "C2",
    value: "10uF",
    x: 13,
    y: 39,
    rotDeg: -90,
    pinNets: { 1: "3V3", 2: "GND" },
  });
  const led = component("smd-led", { size: "0603" });
  led.graphics.push(pin1Dot({ x: -1.9, y: 0 }));
  place(doc, led, { ref: "D1", value: "Green", x: 8.5, y: 17, pinNets: { 1: "GND", 2: "LED" } });
}

function via(doc: BoardDocument, netId: string, x: number, y: number) {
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

function usbPower(doc: BoardDocument) {
  for (const y of [25.55, 30.45]) {
    trace(doc, "5V", "F.Cu", 0.5, [7.045, y], [8.65, y]);
    via(doc, "5V", 8.65, y);
  }
  trace(doc, "5V", "B.Cu", 0.6, [8.65, 25.55], [8.65, 44.59], [13.65, 49.59], [17.5, 49.59]);
  trace(doc, "CC1", "F.Cu", 0.25, [7.045, 29.25], [10, 29.25]);
  trace(doc, "CC2", "F.Cu", 0.25, [7.045, 26.25], [10, 26.25]);
  trace(doc, "GND", "F.Cu", 0.4, [11.6, 26.25], [11.6, 29.25]);
  trace(doc, "GND", "F.Cu", 0.4, [11.6, 28], [14.5, 28]);
  via(doc, "GND", 14.5, 28);
}

function ground(doc: BoardDocument) {
  trace(doc, "GND", "B.Cu", 0.65, [17.5, 8.95], [14.5, 11.95], [14.5, 44.05], [17.5, 47.05]);
  trace(doc, "GND", "B.Cu", 0.55, [6.13, 23.68], [1.95, 23.68], [1.95, 32.32], [6.13, 32.32]);
  trace(doc, "GND", "F.Cu", 0.45, [7.045, 24.75], [6.13, 23.68]);
  trace(doc, "GND", "F.Cu", 0.45, [7.045, 31.25], [6.13, 32.32]);
  trace(doc, "GND", "F.Cu", 0.6, [6.13, 32.32], [7.31, 33.5], [14.5, 33.5]);
  via(doc, "GND", 14.5, 33.5);
  trace(doc, "GND", "F.Cu", 0.4, [5.65, 38.05], [6.75, 36.95], [9, 36.95], [9.5, 37.45], [9.5, 39]);
  trace(doc, "GND", "F.Cu", 0.5, [8.347, 39], [9.5, 39]);
  via(doc, "GND", 9.5, 39);
  trace(doc, "GND", "B.Cu", 0.55, [9.5, 39], [13.55, 39], [14.5, 38.05]);
  trace(doc, "GND", "F.Cu", 0.55, [13, 38.05], [14.5, 38.05]);
  via(doc, "GND", 14.5, 38.05);
}

function regulatedPower(doc: BoardDocument) {
  via(doc, "5V", 8.65, 41.55);
  trace(doc, "5V", "F.Cu", 0.5, [8.65, 41.55], [8.65, 39.95], [5.65, 39.95]);
  trace(doc, "5V", "F.Cu", 0.35, [7.05, 39.95], [7.05, 38.5], [7.5, 38.05], [8.347, 38.05]);
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.55,
    [10.653, 39.95],
    [13, 39.95],
    [14.6, 39.95],
    [15.8, 38.75],
    [15.8, 8.11],
    [17.5, 6.41],
  );
  trace(doc, "3V3", "F.Cu", 0.35, [15.8, 17], [13.3, 17]);
  trace(doc, "LED", "F.Cu", 0.25, [11.7, 17], [9.3, 17]);
  trace(doc, "GND", "F.Cu", 0.35, [7.7, 17], [6.25, 17]);
  via(doc, "GND", 6.25, 17);
  trace(doc, "GND", "B.Cu", 0.45, [6.25, 17], [14.5, 17]);
}

export function powerSupply(doc: BoardDocument) {
  inputParts(doc);
  resistors(doc);
  regulatorParts(doc);
  usbPower(doc);
  ground(doc);
  regulatedPower(doc);
  supplyLegend(doc);
}

function supplyLegend(doc: BoardDocument) {
  label(doc, "J1", 3, 34.6, 0.8);
  label(doc, "R1", 10.8, 30.8, 0.8);
  label(doc, "R2", 10.8, 24.7, 0.8);
  label(doc, "R3", 12.5, 18.7, 0.8);
  label(doc, "D1", 8.5, 18.7, 0.8);
  label(doc, "C1", 5.65, 36.3, 0.8);
  label(doc, "C2", 13, 36.3, 0.8);
  label(doc, "U1", 9.5, 36.3, 0.8);
  label(doc, "USB-C", 4, 21, 0.95);
  label(doc, "3V3", 8.5, 14.8);
  label(doc, "AP2112K", 9.5, 43);
  line(doc, [3, 45], [11, 45]);
}
