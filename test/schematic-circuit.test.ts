import { expect, test } from "bun:test";

import { buildCircuit } from "../src/mainview/schematic/circuit.ts";
import type { Circuit } from "../src/mainview/schematic/types.ts";
import { generateFootprint } from "../src/shared/footprints/catalog.ts";
import { createCustomFootprint } from "../src/shared/footprints/editor.ts";
import { createEmptyBoard, createStarterTemplate } from "../src/shared/model/index.ts";
import { hole, place, trace } from "../src/shared/model/templates-grid.ts";

function part(circuit: Circuit, ref: string) {
  const match = circuit.parts.find((candidate) => candidate.ref === ref);
  if (!match) {
    throw new Error(`Missing ${ref}`);
  }
  return match;
}

test("a blank board and a board with only mounting holes have no electrical parts", () => {
  const doc = createEmptyBoard();
  expect(buildCircuit(doc)).toEqual({ parts: [], nets: [], unroutedCount: 0 });
  place(doc, generateFootprint("mounting-hole"), { ref: "H1", x: 5, y: 5, pinNets: {} });
  expect(buildCircuit(doc).parts).toEqual([]);
});

test("an unknown footprint keeps its numbered contacts, grouping only within each part", () => {
  const doc = createEmptyBoard();
  const fp = createCustomFootprint({ name: "Pico-2W" });
  fp.mount = "tht";
  fp.pads = [
    hole("1", 0, 0),
    hole("1", 0, 5),
    hole("2", 0, 10),
    { ...hole("3", 3, 0), mount: "npth" },
    hole("", 5, 0),
  ];
  place(doc, fp, { ref: "R1", x: 10, y: 10, pinNets: { 1: "A", 2: "B" } });
  place(doc, fp, { ref: "R2", x: 25, y: 10, pinNets: { 1: "A" } });
  trace(doc, "A", "F.Cu", 0.3, [10, 10], [25, 10], [25, 15]);
  const circuit = buildCircuit(doc);
  expect(part(circuit, "R1").symbol).toBe("block");
  expect(part(circuit, "R1").pins.map((p) => [p.number, p.name, p.net?.name, p.routing])).toEqual([
    ["1", undefined, "A", "Partial"],
    ["2", undefined, "B", "Single pin"],
  ]);
  expect(part(circuit, "R2").pins.map((p) => p.routing)).toEqual(["Connected", undefined]);
  expect(circuit.unroutedCount).toBe(1);
});

test("a dense perfboard retains every isolated plated hole as an unassigned grid pin", () => {
  const circuit = buildCircuit(createStarterTemplate("proto-4x6"));
  const grid = part(circuit, "P1");
  expect(grid.symbol).toBe("grid");
  expect(grid.pins).toHaveLength(240);
  expect(grid.pins.at(-1)?.number).toBe("L20");
  expect(grid.pins.some((p) => p.net || p.routing)).toBe(false);
});

test("Pico socket functions stay distinct from board nets, including free GPIOs", () => {
  const doc = createStarterTemplate("pico-proto");
  const socket = part(buildCircuit(doc), "J1");
  expect(socket.pins).toHaveLength(40);
  expect(
    socket.pins
      .filter((p) => ["6", "30", "33", "36", "40"].includes(p.number))
      .map((p) => [p.number, p.name, p.net?.name]),
  ).toEqual([
    ["6", "GP4", undefined],
    ["30", "RUN", undefined],
    ["33", "AGND", undefined],
    ["36", "3V3(OUT)", "3V3"],
    ["40", "VBUS", "5V"],
  ]);
  const header = part(buildCircuit(createStarterTemplate("rpi-nano-proto")), "J1");
  expect(header.symbol).toBe("connector");
  expect(header.pins.some((p) => p.name)).toBe(false);
});

test("the breadboard identifies shared USB lands and distinguishes the regulator from generic SOTs", () => {
  const doc = createStarterTemplate("half-breadboard-usbc");
  place(doc, generateFootprint("sot", { package: "SOT-23-5" }), {
    ref: "U2",
    x: 60,
    y: 40,
    pinNets: {},
  });
  const circuit = buildCircuit(doc);
  expect(["R1", "C1", "D1", "J1"].map((ref) => part(circuit, ref).symbol)).toEqual([
    "resistor",
    "capacitor",
    "led",
    "connector",
  ]);
  const usb = part(circuit, "J1");
  expect(usb.pins.find((p) => p.number === "A4")).toMatchObject({
    name: "VBUS",
    net: { name: "5V" },
  });
  expect(usb.pins.find((p) => p.number === "B9")).toMatchObject({
    name: "VBUS",
    net: { name: "5V" },
  });
  expect(usb.pins.find((p) => p.number === "A1")).toMatchObject({
    name: "GND",
    net: { name: "GND" },
  });
  expect(usb.pins.find((p) => p.number === "B12")).toMatchObject({
    name: "GND",
    net: { name: "GND" },
  });
  expect(usb.pins.filter((p) => p.number === "S1").map((p) => p.name)).toEqual(["Shield"]);
  expect(part(circuit, "U1").pins.map((p) => p.name)).toEqual(["VIN", "GND", "EN", "NC", "VOUT"]);
  expect(part(circuit, "U2").pins.some((p) => p.name)).toBe(false);
});

test("review matches pins by component ID and number through a ref change and reordered pads", () => {
  const original = createEmptyBoard();
  const fp = generateFootprint("jst-sh", { pins: "4" });
  place(original, fp, { ref: "J1", x: 10, y: 10, pinNets: { 1: "A", 2: "B", 4: "B" } });
  const doc = structuredClone(original);
  const [connector] = doc.components;
  if (!connector) {
    throw new Error("Missing connector");
  }
  doc.footprints[fp.id]?.pads.reverse();
  connector.ref = "J8";
  connector.pinNets = { 1: "B", 3: "A", 4: "B" };
  const before = structuredClone([original, doc]);
  const circuit = buildCircuit(doc, original);
  const changed = part(circuit, "J8");
  expect(changed).toMatchObject({ id: "J1", symbol: "connector", change: "modified" });
  expect(changed.pins).toHaveLength(4);
  expect(changed.pins.find((p) => p.number === "1")).toMatchObject({
    previousNet: { id: "A" },
    net: { id: "B" },
    routing: "Unrouted",
  });
  expect(changed.pins.find((p) => p.number === "2")?.previousNet?.id).toBe("B");
  expect(changed.pins.find((p) => p.number === "2")?.net).toBeUndefined();
  expect(changed.pins.find((p) => p.number === "3")?.previousNet).toBeNull();
  expect(changed.pins.find((p) => p.number === "4")?.previousNet).toBeUndefined();
  expect([original, doc]).toEqual(before);
});

test("removed parts retain their old pins without contributing to active nets or routing", () => {
  const original = createEmptyBoard();
  place(original, generateFootprint("tact-switch"), {
    ref: "SW1",
    x: 10,
    y: 15,
    pinNets: { 1: "OLD" },
  });
  const doc = createEmptyBoard();
  place(doc, generateFootprint("diode"), { ref: "D1", x: 12, y: 15, pinNets: { 1: "NEW" } });
  const circuit = buildCircuit(doc, original);
  expect(circuit.nets.map((net) => net.name)).toEqual(["NEW"]);
  expect(circuit.unroutedCount).toBe(0);
  expect(part(circuit, "D1")).toMatchObject({ symbol: "diode", change: "added" });
  const removed = part(circuit, "SW1");
  expect(removed).toMatchObject({ symbol: "switch", change: "removed" });
  expect(removed.pins.map((p) => [p.number, p.net?.name, p.routing])).toEqual([
    ["1", "OLD", undefined],
    ["2", undefined, undefined],
  ]);
});

test("review distinguishes a reassignment between same-named nets from a rename", () => {
  const original = createEmptyBoard();
  const header = generateFootprint("header");
  place(original, header, { ref: "J1", x: 10, y: 15, pinNets: { 1: "A", 2: "B" } });
  place(original, header, { ref: "J2", x: 20, y: 15, pinNets: { 3: "C" } });
  original.nets.push({ id: "D", name: "A", netClass: "signal" });
  const doc = structuredClone(original);
  const [changed] = doc.components;
  const renamed = doc.nets.find((net) => net.id === "B");
  if (!changed || !renamed) {
    throw new Error("Missing test header or net");
  }
  changed.pinNets[1] = "D";
  renamed.name = "CLK";
  const circuit = buildCircuit(doc, original);
  expect(part(circuit, "J1").pins[0]).toMatchObject({ previousNet: { id: "A" }, net: { id: "D" } });
  expect(part(circuit, "J1").pins[1]?.net?.name).toBe("CLK");
  expect(part(circuit, "J1").pins[1]?.previousNet).toBeUndefined();
  expect(part(circuit, "J2").change).toBeUndefined();
});

test("specific passive families take precedence over auto-generated resistor references", () => {
  const doc = createEmptyBoard();
  place(doc, generateFootprint("molded-inductor"), { ref: "R1", x: 5, y: 5, pinNets: {} });
  place(doc, generateFootprint("tantalum"), { ref: "R2", x: 15, y: 5, pinNets: {} });
  place(doc, generateFootprint("smd-led"), { ref: "R3", x: 25, y: 5, pinNets: {} });
  expect(buildCircuit(doc).parts.map((p) => p.symbol)).toEqual(["inductor", "capacitor", "led"]);
});

test("explicit units identify chip passives even when Pan assigns an R reference", () => {
  const original = createEmptyBoard();
  const chip = generateFootprint("chip");
  place(original, chip, { ref: "R1", value: "10k", x: 10, y: 10, pinNets: { 1: "A" } });
  place(original, chip, { ref: "R2", value: "2.2 µH", x: 25, y: 10, pinNets: {} });
  const doc = structuredClone(original);
  const [first] = doc.components;
  if (!first) {
    throw new Error("Missing chip");
  }
  first.value = "100nF";
  const circuit = buildCircuit(doc, original);
  const capacitor = part(circuit, "R1");
  expect(capacitor).toMatchObject({ symbol: "capacitor", value: "100nF", change: "modified" });
  expect(capacitor.pins[0]?.previousNet).toBeUndefined();
  expect(part(circuit, "R2").symbol).toBe("inductor");
});
