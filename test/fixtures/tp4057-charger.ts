import { expect } from "bun:test";

import { runDrc } from "../../src/shared/drc/index.ts";
import {
  checkBoardPinCoverage,
  generateFootprint,
  padPinNumbers,
  type FootprintParams,
} from "../../src/shared/footprints/index.ts";
import {
  createComponent,
  createDeviceComponent,
  rectContour,
} from "../../src/shared/model/index.ts";
import { pinRouting } from "../../src/shared/pin-routing.ts";
import { getBoardCopper } from "../../src/shared/routing/connectivity.ts";
import { computeConnectivity } from "../../src/shared/routing/index.ts";
import type {
  ArtItem,
  BoardDocument,
  BoardOp,
  BoardSide,
  CopperLayer,
  CopperZone,
  FabProfileId,
  Net,
  Point2D,
} from "../../src/types.ts";

export interface ChargerPartSpec {
  id: string;
  ref: string;
  value: string;
  deviceId?: string;
  footprintFamily?: string;
  footprintParams?: Partial<FootprintParams>;
  x: number;
  y: number;
  rotDeg: number;
  side: BoardSide;
  pinNets: Record<string, string>;
}

export interface ChargerLabelSpec {
  id: string;
  text: string;
  x: number;
  y: number;
  fontSizeMm: number;
  rotDeg: number;
  side: BoardSide;
}

export interface ChargerZoneSpec {
  id: string;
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
  verifiedDeviceRefs: Record<string, string>;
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
      id: "j1-usbc",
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
      id: "u1-tp4057",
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
      id: "r1-cc1",
      ref: "R1",
      value: "5.1k 1% CC1",
      footprintFamily: "chip",
      footprintParams: { size: "0603" },
      x: 27,
      y: 11,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "GND", 2: "CC1" },
    },
    {
      id: "r2-cc2",
      ref: "R2",
      value: "5.1k 1% CC2",
      footprintFamily: "chip",
      footprintParams: { size: "0603" },
      x: 33,
      y: 11,
      rotDeg: 180,
      side: "top",
      pinNets: { 1: "GND", 2: "CC2" },
    },
    {
      id: "r3-vin",
      ref: "R3",
      value: "0.47R",
      footprintFamily: "chip",
      footprintParams: { size: "0805" },
      x: 39,
      y: 11,
      rotDeg: 90,
      side: "top",
      pinNets: { 1: "VBUS", 2: "VIN" },
    },
    {
      id: "c1-vin",
      ref: "C1",
      value: "10uF 16V X5R VIN",
      footprintFamily: "chip",
      footprintParams: { size: "0805" },
      x: 39,
      y: 16,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "VIN", 2: "GND" },
    },
    {
      id: "c2-bat",
      ref: "C2",
      value: "10uF 10V X5R BAT",
      footprintFamily: "chip",
      footprintParams: { size: "0805" },
      x: 26,
      y: 16,
      rotDeg: 180,
      side: "top",
      pinNets: { 1: "BAT+", 2: "GND" },
    },
    {
      id: "r4-prog",
      ref: "R4",
      value: "10k 1% PROG 100mA",
      footprintFamily: "chip",
      footprintParams: { size: "0603" },
      x: 37.5,
      y: 21,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "PROG", 2: "GND" },
    },
    {
      id: "r5-chrg",
      ref: "R5",
      value: "1k CHRG",
      footprintFamily: "chip",
      footprintParams: { size: "0603" },
      x: 20,
      y: 16,
      rotDeg: 90,
      side: "top",
      pinNets: { 1: "VIN", 2: "LED_RED_A" },
    },
    {
      id: "d1-chrg",
      ref: "D1",
      value: "Red CHRG",
      footprintFamily: "smd-led",
      footprintParams: { size: "0603" },
      x: 20,
      y: 20.5,
      rotDeg: 180,
      side: "top",
      pinNets: { 1: "CHRG", 2: "LED_RED_A" },
    },
    {
      id: "r6-stdby",
      ref: "R6",
      value: "1k STDBY",
      footprintFamily: "chip",
      footprintParams: { size: "0603" },
      x: 45,
      y: 16,
      rotDeg: 90,
      side: "top",
      pinNets: { 1: "VIN", 2: "LED_GREEN_A" },
    },
    {
      id: "d2-full",
      ref: "D2",
      value: "Green FULL",
      footprintFamily: "smd-led",
      footprintParams: { size: "0603" },
      x: 45,
      y: 20.5,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "STDBY", 2: "LED_GREEN_A" },
    },
    {
      id: "j2-bat",
      ref: "J2",
      value: "Protected 1S Li-ion 4.2V",
      footprintFamily: "jst-ph",
      footprintParams: { pins: "2", mount: "tht", style: "vertical" },
      x: 32,
      y: 28,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "BAT+", 2: "GND" },
    },
    {
      id: "tp1-batp",
      ref: "TP1",
      value: "BAT+",
      footprintFamily: "test-point",
      footprintParams: { style: "pad" },
      x: 23,
      y: 26,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "BAT+" },
    },
    {
      id: "tp2-batn",
      ref: "TP2",
      value: "BAT-",
      footprintFamily: "test-point",
      footprintParams: { style: "pad" },
      x: 23,
      y: 30.5,
      rotDeg: 0,
      side: "top",
      pinNets: { 1: "GND" },
    },
  ],
  labels: [
    { id: "lbl-usbc", text: "USB-C 5V", x: 16, y: 5, fontSizeMm: 1.2, rotDeg: 0, side: "top" },
    { id: "lbl-tp4057", text: "TP4057", x: 32, y: 22.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { id: "lbl-chrg", text: "CHRG", x: 14, y: 20.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { id: "lbl-full", text: "FULL", x: 51, y: 20.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { id: "lbl-batp", text: "BAT+", x: 17.5, y: 26, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
    { id: "lbl-batn", text: "BAT-", x: 17.5, y: 30.5, fontSizeMm: 1.1, rotDeg: 0, side: "top" },
  ],
  zones: [
    { id: "zone-gnd-top", netId: "GND", layer: "F.Cu", insetMm: 0.6 },
    { id: "zone-gnd-bot", netId: "GND", layer: "B.Cu", insetMm: 0.6 },
  ],
  verifiedDeviceRefs: {
    J1: "gct-usb4125-gf-a",
    U1: "toppwr-tp4057-42-sot236",
  },
  sources: {
    tp4057: "https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf",
    usbC: "https://gct.co/files/drawings/usb4125.pdf",
    notes: [
      "Software E2E fixture only; not a qualified hardware/safety release.",
      "SMD LEDs follow repo IPC-7351 convention: pin 1 = cathode (sunk by TP4057 open-drain CHRG/STDBY), pin 2 = anode.",
      "J2 uses 2-pin JST-PH (pin 1 = BAT+, pin 2 = GND); verify polarity against target battery pack before any hardware build.",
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

function makeZone(spec: ChargerZoneSpec, width: number, height: number): CopperZone {
  return {
    id: spec.id,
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

function makeLabel(spec: ChargerLabelSpec): ArtItem {
  return {
    id: spec.id,
    name: spec.text,
    finishRecipe: "silkscreen",
    side: spec.side,
    geometry: {
      kind: "text",
      text: spec.text,
      x: spec.x,
      y: spec.y,
      fontSizeMm: spec.fontSizeMm,
      rotDeg: spec.rotDeg,
    },
  };
}

function upsertOnce(
  ops: BoardOp[],
  seenFootprints: Set<string>,
  footprint: BoardDocument["footprints"][string],
): void {
  if (seenFootprints.has(footprint.id)) {
    return;
  }
  seenFootprints.add(footprint.id);
  ops.push({ op: "upsert-footprint", footprint });
}

function buildDevicePartOps(
  baseDoc: BoardDocument,
  spec: ChargerPartSpec,
  deviceId: string,
  seenFootprints: Set<string>,
): BoardOp[] {
  const ops: BoardOp[] = [];
  const placed = createDeviceComponent(baseDoc, deviceId, {
    at: { x: spec.x, y: spec.y },
    side: spec.side,
    rotDeg: spec.rotDeg,
    value: spec.value,
    pinNets: spec.pinNets,
  });
  upsertOnce(ops, seenFootprints, placed.footprint);
  ops.push({
    op: "add-component",
    component: { ...placed.component, id: spec.id, ref: spec.ref },
  });
  return ops;
}

function buildPartOps(
  baseDoc: BoardDocument,
  spec: ChargerPartSpec,
  seenFootprints: Set<string>,
): BoardOp[] {
  if (spec.deviceId) {
    return buildDevicePartOps(baseDoc, spec, spec.deviceId, seenFootprints);
  }
  if (!spec.footprintFamily) {
    throw new Error(`Part ${spec.ref} requires deviceId or footprintFamily`);
  }
  const ops: BoardOp[] = [];
  const footprint = generateFootprint(spec.footprintFamily, spec.footprintParams);
  upsertOnce(ops, seenFootprints, footprint);
  const component = createComponent(baseDoc, footprint, {
    prefix: spec.ref.replace(/\d+$/u, ""),
    at: { x: spec.x, y: spec.y },
    side: spec.side,
    rotDeg: spec.rotDeg,
    value: spec.value,
    pinNets: spec.pinNets,
  });
  ops.push({ op: "add-component", component: { ...component, id: spec.id, ref: spec.ref } });
  return ops;
}

export function buildTp4057PlacementOps(
  baseDoc: BoardDocument,
  spec: ChargerFixtureSpec = TP4057_CHARGER_SPEC,
): BoardOp[] {
  const ops: BoardOp[] = [
    { op: "set-meta", meta: { name: spec.name, fabProfileId: spec.fabProfileId } },
    { op: "set-outline", outline: rectContour(0, 0, spec.boardWidthMm, spec.boardHeightMm) },
    ...spec.nets.map((net): BoardOp => ({ op: "upsert-net", net })),
  ];
  const seenFootprints = new Set<string>(Object.keys(baseDoc.footprints));
  for (const part of spec.components) {
    ops.push(...buildPartOps(baseDoc, part, seenFootprints));
  }
  for (const label of spec.labels) {
    ops.push({ op: "add-art", art: makeLabel(label) });
  }
  return ops;
}

export function buildTp4057ZoneOps(spec: ChargerFixtureSpec = TP4057_CHARGER_SPEC): BoardOp[] {
  return spec.zones.map((zone) => ({
    op: "upsert-zone",
    zone: makeZone(zone, spec.boardWidthMm, spec.boardHeightMm),
  }));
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
  expect(byRef.get("D1")?.pinNets).toEqual({ 1: "CHRG", 2: "LED_RED_A" });
  expect(byRef.get("D2")?.pinNets).toEqual({ 1: "STDBY", 2: "LED_GREEN_A" });
}

function assertVerifiedPartsAndPins(doc: BoardDocument, spec: ChargerFixtureSpec): void {
  expect(doc.components).toHaveLength(spec.components.length);
  expect(doc.nets).toHaveLength(spec.nets.length);
  const byRef = new Map(doc.components.map((c) => [c.ref, c]));
  for (const expectedPart of spec.components) {
    const actual = byRef.get(expectedPart.ref);
    expect(actual, expectedPart.ref).toBeDefined();
    expect(actual?.pinNets, expectedPart.ref).toEqual(expectedPart.pinNets);
    if (expectedPart.deviceId) {
      expect(actual?.deviceId, expectedPart.ref).toBe(expectedPart.deviceId);
    }
  }
  assertDeviceAndPolarity(doc, byRef);
  const coverage = checkBoardPinCoverage(doc);
  expect(coverage.conflicts).toEqual([]);
  expect(coverage.missingRequired).toEqual([]);
  for (const ref of Object.keys(spec.verifiedDeviceRefs)) {
    expect(coverage.unknownFunctions.filter((entry) => entry.ref === ref)).toEqual([]);
  }
}

function assertLabelsAndPours(doc: BoardDocument, spec: ChargerFixtureSpec): void {
  const texts = doc.art
    .filter((item) => item.finishRecipe === "silkscreen" && item.geometry.kind === "text")
    .map((item) => (item.geometry.kind === "text" ? item.geometry.text : ""));
  expect(texts).toHaveLength(spec.labels.length);
  expect(texts).toEqual(expect.arrayContaining(spec.labels.map((label) => label.text)));
  for (const layer of ["F.Cu", "B.Cu"] as const) {
    const layerZones = doc.routes.zones.filter((zone) => zone.layer === layer);
    expect(layerZones.length, layer).toBeGreaterThan(0);
    expect(
      layerZones.every((zone) => (zone.filledPolygons?.length ?? 0) > 0),
      `${layer} filled polygons`,
    ).toBe(true);
  }
}

function assertIntendedCopperGroups(doc: BoardDocument, spec: ChargerFixtureSpec): void {
  const { copper, groups } = getBoardCopper(doc);
  const pads = copper.filter((item) => item.kind === "pad" && item.netId);
  for (const net of spec.nets) {
    const netPads = pads.filter((pad) => pad.netId === net.id);
    const roots = new Set(netPads.map((pad) => groups.root(pad)));
    expect(roots.size, `connected copper group count for ${net.id}`).toBe(1);
  }
}

export function assertTp4057ChargerBoard(
  doc: BoardDocument,
  spec: ChargerFixtureSpec = TP4057_CHARGER_SPEC,
): void {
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
