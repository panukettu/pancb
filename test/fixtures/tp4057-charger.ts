import { expect } from "bun:test";

import { runDrc } from "../../src/shared/drc/index.ts";
import {
  checkBoardPinCoverage,
  getDevice,
  padPinNumbers,
  type FootprintParams,
} from "../../src/shared/footprints/index.ts";
import { pinRouting } from "../../src/shared/pin-routing.ts";
import { getBoardCopper, resolvePadPosition } from "../../src/shared/routing/connectivity.ts";
import { computeConnectivity } from "../../src/shared/routing/index.ts";
import type {
  BoardDocument,
  BoardSide,
  CopperLayer,
  CopperZone,
  FabProfileId,
  Net,
  Point2D,
} from "../../src/types.ts";

export interface ChargerPartSpec {
  ref: string;
  value: string;
  deviceId: string;
  footprintParams?: Partial<FootprintParams>;
  x: number;
  y: number;
  rotDeg: number;
  side: BoardSide;
  pinNets: Record<string, string>;
}

export interface ChargerLabelSpec {
  text: string;
  x: number;
  y: number;
  fontSizeMm: number;
  rotDeg: number;
  side: BoardSide;
}

export interface ChargerZoneSpec {
  netId: string;
  layer: CopperLayer;
  insetMm: number;
}

export interface ChargerFixtureSpec {
  name: string;
  fabProfileId: FabProfileId;
  boardWidthMm: number;
  boardHeightMm: number;
  nets: Net[];
  components: ChargerPartSpec[];
  labels: ChargerLabelSpec[];
  zones: ChargerZoneSpec[];
  sources: {
    tp4057: string;
    usbC: string;
    notes: string[];
  };
}

const BOARD_W = 64;
const BOARD_H = 36;

export const TP4057_CHARGER_SPEC: ChargerFixtureSpec = {
  name: "USB-C TP4057 1S Li-Ion Charger",
  fabProfileId: "jlcpcb-2l-std",
  boardWidthMm: BOARD_W,
  boardHeightMm: BOARD_H,
  nets: [
    { id: "GND", name: "GND", netClass: "power" },
    { id: "VBUS", name: "VBUS", netClass: "power", minWidthMm: 0.4 },
    { id: "VIN", name: "VIN", netClass: "power", minWidthMm: 0.4 },
    { id: "CC1", name: "CC1", netClass: "signal" },
    { id: "CC2", name: "CC2", netClass: "signal" },
    { id: "BAT+", name: "BAT+", netClass: "power", minWidthMm: 0.4 },
    { id: "PROG", name: "PROG", netClass: "signal" },
    { id: "CHRG", name: "CHRG", netClass: "signal" },
    { id: "STDBY", name: "STDBY", netClass: "signal" },
    { id: "LED_RED_A", name: "LED_RED_A", netClass: "signal" },
    { id: "LED_GREEN_A", name: "LED_GREEN_A", netClass: "signal" },
  ],
  components: [
    {
      ref: "J1",
      value: "USB-C 5V",
      deviceId: "gct-usb4125-gf-a",
      x: 32,
      y: 4.5,
      rotDeg: 0,
      side: "top",
      pinNets: {
        B12: "GND",
        B9: "VBUS",
        A5: "CC1",
        B5: "CC2",
        A9: "VBUS",
        A12: "GND",
        S1: "GND",
      },
    },
    {
      ref: "U1",
      value: "TP4057-42",
      deviceId: "toppwr-tp4057-42-sot236",
      x: 32,
      y: 17,
      rotDeg: 0,
      side: "top",
      pinNets: {
        1: "CHRG",
        2: "GND",
        3: "BAT+",
        4: "VIN",
        5: "STDBY",
        6: "PROG",
      },
    },
    {
      ref: "R1",
      value: "5.1k 1% CC1",
      deviceId: "chip-resistor",
      footprintParams: { size: "0603" },
      x: 27,
      y: 11,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "GND", 2: "CC1" },
    },
    {
      ref: "R2",
      value: "5.1k 1% CC2",
      deviceId: "chip-resistor",
      footprintParams: { size: "0603" },
      x: 33,
      y: 11,
      rotDeg: 180,
      side: "top",
      pinNets: { 1: "GND", 2: "CC2" },
    },
    {
      ref: "R3",
      value: "0.47R",
      deviceId: "chip-resistor",
      footprintParams: { size: "0805" },
      x: 39,
      y: 11,
      rotDeg: 90,
      side: "top",
      pinNets: { 1: "VBUS", 2: "VIN" },
    },
    {
      ref: "C1",
      value: "10uF 16V X5R VIN",
      deviceId: "chip-capacitor",
      footprintParams: { size: "0805" },
      x: 39,
      y: 16,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "VIN", 2: "GND" },
    },
    {
      ref: "C2",
      value: "10uF 10V X5R BAT",
      deviceId: "chip-capacitor",
      footprintParams: { size: "0805" },
      x: 26,
      y: 16,
      rotDeg: 180,
      side: "top",
      pinNets: { 1: "BAT+", 2: "GND" },
    },
    {
      ref: "R4",
      value: "10k 1% PROG 100mA",
      deviceId: "chip-resistor",
      footprintParams: { size: "0603" },
      x: 37.5,
      y: 21,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "PROG", 2: "GND" },
    },
    {
      ref: "R5",
      value: "1k CHRG",
      deviceId: "chip-resistor",
      footprintParams: { size: "0603" },
      x: 20,
      y: 16,
      rotDeg: 90,
      side: "top",
      pinNets: { 1: "VIN", 2: "LED_RED_A" },
    },
    {
      ref: "D1",
      value: "Red CHRG",
      deviceId: "led-0603-k1",
      x: 20,
      y: 20.5,
      rotDeg: 180,
      side: "top",
      pinNets: { 1: "CHRG", 2: "LED_RED_A" },
    },
    {
      ref: "R6",
      value: "1k STDBY",
      deviceId: "chip-resistor",
      footprintParams: { size: "0603" },
      x: 45,
      y: 16,
      rotDeg: 90,
      side: "top",
      pinNets: { 1: "VIN", 2: "LED_GREEN_A" },
    },
    {
      ref: "D2",
      value: "Green FULL",
      deviceId: "led-0603-k1",
      x: 45,
      y: 20.5,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "STDBY", 2: "LED_GREEN_A" },
    },
    {
      ref: "J2",
      value: "Protected 1S Li-ion 4.2V",
      deviceId: "jst-ph-2-vertical",
      x: 32,
      y: 28,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "BAT+", 2: "GND" },
    },
    {
      ref: "TP1",
      value: "BAT+",
      deviceId: "test-pad",
      x: 23,
      y: 26,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "BAT+" },
    },
    {
      ref: "TP2",
      value: "BAT-",
      deviceId: "test-pad",
      x: 23,
      y: 30.5,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "GND" },
    },
  ],
  labels: [
    { text: "USB-C 5V", x: 16, y: 5, fontSizeMm: 1.2, rotDeg: 0, side: "top" },
    { text: "TP4057", x: 32, y: 22.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { text: "CHRG", x: 14, y: 20.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { text: "FULL", x: 51, y: 20.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { text: "BAT+", x: 17.5, y: 26, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { text: "BAT-", x: 17.5, y: 30.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
  ],
  zones: [
    { netId: "GND", layer: "F.Cu", insetMm: 0.6 },
    { netId: "GND", layer: "B.Cu", insetMm: 0.6 },
  ],
  sources: {
    tp4057: "https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf",
    usbC: "https://gct.co/files/drawings/usb4125.pdf",
    notes: [
      "Software fixture only. Hardware suitability requires separate verification.",
      "PanCB LED pad 1 is the cathode on CHRG or STDBY. Pad 2 is the anode on the resistor side.",
      "The board assigns J2 contact 1 to BAT+ and contact 2 to GND. Verify the actual pack and cable polarity separately.",
    ],
  },
};

export function nonPourNetIds(spec: ChargerFixtureSpec = TP4057_CHARGER_SPEC): string[] {
  const pourNets = new Set(spec.zones.map((zone) => zone.netId));
  return spec.nets.filter((net) => !pourNets.has(net.id)).map((net) => net.id);
}

function zoneOutline(width: number, height: number, inset: number): Point2D[] {
  return [
    { x: inset, y: inset },
    { x: width - inset, y: inset },
    { x: width - inset, y: height - inset },
    { x: inset, y: height - inset },
  ];
}

export function chargerZone(
  spec: ChargerZoneSpec,
  width: number,
  height: number,
): Omit<CopperZone, "id"> {
  return {
    netId: spec.netId,
    layer: spec.layer,
    priority: 1,
    clearanceMm: 0.2,
    thermalStyle: "relief",
    thermalGapMm: 0.25,
    thermalSpokeMm: 0.25,
    fillStyle: "solid",
    removeIslands: true,
    outline: zoneOutline(width, height, spec.insetMm),
  };
}

function addComponentPadCounts(doc: BoardDocument, counts: Record<string, number>): void {
  for (const component of doc.components) {
    const fp = doc.footprints[component.footprintId];
    for (const pad of fp?.pads ?? []) {
      const netId = padPinNumbers(pad)
        .map((pin) => component.pinNets[pin])
        .find(Boolean);
      if (netId) {
        counts[netId] = (counts[netId] ?? 0) + 1;
      }
    }
  }
}

function expectedPadCountsByNet(doc: BoardDocument): Record<string, number> {
  const counts: Record<string, number> = {};
  addComponentPadCounts(doc, counts);
  return counts;
}

function findPadCopper(
  copper: ReturnType<typeof getBoardCopper>["copper"],
  ref: string,
  pin: string,
) {
  const pad = copper.find((item) => item.kind === "pad" && item.ref === `${ref}.${pin}`);
  if (!pad) {
    throw new Error(`missing copper pad ${ref}.${pin}`);
  }
  return pad;
}

function assertLedPhysicalPolarity(
  doc: BoardDocument,
  byRef: Map<string, BoardDocument["components"][number]>,
  ref: "D1" | "D2",
  statusPin: "1" | "5",
  seriesRef: "R5" | "R6",
  expectedX: { k: number; a: number },
): void {
  const u1 = byRef.get("U1")!;
  const led = byRef.get(ref)!;
  const series = byRef.get(seriesRef)!;
  const device = getDevice(led.deviceId ?? "");
  expect(device?.pins.map((p) => [p.number, p.name, p.function])).toEqual([
    ["1", "K", "Cathode"],
    ["2", "A", "Anode"],
  ]);
  expect(led.pinNets["1"]).toBe(u1.pinNets[statusPin]);
  expect(led.pinNets["2"]).toBe(series.pinNets["2"]);
  expect(series.pinNets["1"]).toBe(u1.pinNets["4"]);
  const footprint = doc.footprints[led.footprintId]!;
  const kPos = resolvePadPosition(
    led,
    footprint.pads.find((p) => p.number === "1")!,
  );
  const aPos = resolvePadPosition(
    led,
    footprint.pads.find((p) => p.number === "2")!,
  );
  expect(kPos).toEqual({ x: expectedX.k, y: led.y });
  expect(aPos).toEqual({ x: expectedX.a, y: led.y });
  const { copper, groups } = getBoardCopper(doc);
  expect(groups.root(findPadCopper(copper, ref, "1"))).toBe(
    groups.root(findPadCopper(copper, "U1", statusPin)),
  );
  expect(groups.root(findPadCopper(copper, ref, "2"))).toBe(
    groups.root(findPadCopper(copper, seriesRef, "2")),
  );
  expect(groups.root(findPadCopper(copper, seriesRef, "1"))).toBe(
    groups.root(findPadCopper(copper, "U1", "4")),
  );
}

function assertDeviceAndPolarity(
  doc: BoardDocument,
  byRef: Map<string, BoardDocument["components"][number]>,
): void {
  const j1 = byRef.get("J1");
  const j1Fp = doc.footprints[j1?.footprintId ?? ""];
  expect(j1Fp?.family).toBe("gct-usb4125");
  expect(j1?.rotDeg).toBe(0);
  expect(j1Fp?.pads.filter((p) => p.mount === "smd").every((p) => p.pinNumbers === undefined)).toBe(
    true,
  );
  const u1Fp = doc.footprints[byRef.get("U1")?.footprintId ?? ""];
  expect(u1Fp?.pads.map((p) => p.number)).toEqual(["1", "2", "3", "4", "5", "6"]);
  assertLedPhysicalPolarity(doc, byRef, "D1", "1", "R5", { k: 20.8, a: 19.2 });
  assertLedPhysicalPolarity(doc, byRef, "D2", "5", "R6", { k: 44.2, a: 45.8 });
}

function assertVerifiedPartsAndPins(doc: BoardDocument, spec: ChargerFixtureSpec): void {
  expect(doc.components).toHaveLength(spec.components.length);
  expect(doc.nets).toHaveLength(spec.nets.length);
  const byRef = new Map(doc.components.map((c) => [c.ref, c]));
  const names = new Map(doc.nets.map((n) => [n.id, n.name]));
  for (const { ref, deviceId, value, x, y, side, rotDeg, pinNets } of spec.components) {
    const actual = byRef.get(ref)!;
    expect(actual, ref).toMatchObject({ deviceId, value, x, y, side, rotDeg });
    const actualNets = Object.entries(actual.pinNets).map(([pin, id]) => [pin, names.get(id)]);
    expect(Object.fromEntries(actualNets), ref).toEqual(pinNets);
  }
  assertDeviceAndPolarity(doc, byRef);
  const coverage = checkBoardPinCoverage(doc);
  expect(coverage.conflicts).toEqual([]);
  expect(coverage.missingRequired).toEqual([]);
  expect(coverage.unknownFunctions).toEqual([]);
  expect(coverage.assigned).toHaveLength(37);
}

function assertLabelsAndPours(doc: BoardDocument, spec: ChargerFixtureSpec): void {
  const labels = doc.art.filter(
    (a) => a.finishRecipe === "silkscreen" && a.geometry.kind === "text",
  );
  expect(labels).toHaveLength(6);
  for (const { side, ...geometry } of spec.labels) {
    expect(labels).toContainEqual(
      expect.objectContaining({ side, geometry: { kind: "text", ...geometry } }),
    );
  }
  expect(doc.routes.zones).toHaveLength(2);
  const ground = doc.nets.find((net) => net.name === "GND")!;
  for (const layer of ["F.Cu", "B.Cu"]) {
    const zone = doc.routes.zones.find((z) => z.layer === layer);
    expect(zone?.netId).toBe(ground.id);
    expect(zone?.filledPolygons?.length).toBeGreaterThan(0);
  }
}

function assertIntendedCopperGroups(doc: BoardDocument, spec: ChargerFixtureSpec): void {
  const { copper, groups } = getBoardCopper(doc);
  const pads = copper.filter((item) => item.kind === "pad" && item.netId);
  for (const { name, netClass, minWidthMm } of spec.nets) {
    const net = doc.nets.find((n) => n.name === name)!;
    expect(net.netClass).toBe(netClass);
    expect(net.minWidthMm).toBe(minWidthMm);
    const tracks = doc.routes.tracks.filter((t) => t.netId === net.id);
    if (minWidthMm) {
      expect(tracks.length).toBeGreaterThan(0);
      expect(tracks.every((t) => t.widthMm >= minWidthMm)).toBeTrue();
    }
    const netPads = pads.filter((pad) => pad.netId === net.id);
    const roots = new Set(netPads.map((pad) => groups.root(pad)));
    expect(roots.size, `connected copper group count for ${net.id}`).toBe(1);
  }
}

export function assertTp4057ChargerBoard(
  doc: BoardDocument,
  spec: ChargerFixtureSpec = TP4057_CHARGER_SPEC,
): void {
  expect(doc.meta.fabProfileId).toBe(spec.fabProfileId);
  assertVerifiedPartsAndPins(doc, spec);
  assertLabelsAndPours(doc, spec);
  expect(doc.routes.tracks.length).toBeGreaterThan(0);
  const connectivity = computeConnectivity(doc);
  expect(connectivity.unroutedCount).toBe(0);
  expect(connectivity.airwires).toEqual([]);
  expect(connectivity.brokenNets).toEqual([]);
  expect(connectivity.connectedPadsByNet).toEqual(expectedPadCountsByNet(doc));
  assertIntendedCopperGroups(doc, spec);
  const routing = pinRouting(doc);
  for (const component of doc.components) {
    const states = routing.get(component.id);
    for (const pin of Object.keys(component.pinNets)) {
      expect(states?.get(pin), `${component.ref}.${pin}`).toBe("Connected");
    }
  }
  const drc = runDrc(doc);
  expect(drc.errors).toBe(0);
  expect(drc.unroutedCount).toBe(0);
  expect(drc.violations).toEqual([]);
}
