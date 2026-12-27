import { expect, test } from "bun:test";

import { devicePlacementOps } from "../src/mainview/device-placement.ts";
import { placePartOps } from "../src/mainview/studio/actions.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  createStarterTemplate,
  rectContour,
  sampleContour,
} from "../src/shared/model/index.ts";
import { createComponent, openSpot } from "../src/shared/model/placement.ts";
import type { BoardDocument, BoardSide, EmbeddedFootprint } from "../src/types.ts";

function placePassive(doc: BoardDocument, footprint: EmbeddedFootprint, side: BoardSide) {
  const ops = placePartOps(doc, footprint, "Passives", side);
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) throw new Error(result.error);
  return result.document;
}

test.each(["enig-gold", "raised-mask", "matte-substrate", "light-window"] as const)(
  "automatic placement respects the copper faces of %s artwork",
  (finishRecipe) => {
    const doc = createEmptyBoard();
    doc.art.push({
      id: "mark",
      side: "top",
      finishRecipe,
      isolatedCopper: true,
      geometry: { kind: "polygon", points: sampleContour(rectContour(25, 15, 14, 10)) },
    });
    const chip = generateFootprint("chip", { size: "0805" });
    const front = placePassive(doc, chip, "top");
    const back = placePassive(doc, chip, "bottom");
    expect(runDrc(front).violations).toEqual([]);
    expect(runDrc(back).violations).toEqual([]);
    if (finishRecipe !== "light-window") {
      expect(back.components[0]).toMatchObject({ x: 32, y: 20 });
    }
  },
);

test("automatic placement clears the plated slot land and its copper spacing", () => {
  const doc = createEmptyBoard();
  doc.board.slots.push({
    id: "slot",
    start: { x: 26, y: 18.84 },
    end: { x: 38, y: 18.84 },
    widthMm: 1,
    plated: true,
  });
  const chip = generateFootprint("chip", { size: "0402", density: "L" });
  const placed = placePassive(doc, chip, "bottom");
  expect(runDrc(placed).violations).toEqual([]);
});

test("automatic placement clears the plated mounting land by the board gap", () => {
  const doc = createEmptyBoard("Mount", "generic-2l");
  doc.board.mountingHoles.push({ id: "H", x: 32, y: 17.61, drillMm: 2, padMm: 4, plated: true });
  const chip = generateFootprint("chip", { size: "0402", density: "L" });
  const placed = placePassive(doc, chip, "top");
  expect(runDrc(placed).violations).toEqual([]);
  expect(placed.components[0]).toMatchObject({ x: 34.54, y: 20 });
});

test("the incoming net keeps a 1 mm clearance from the mounting drill", () => {
  const doc = createEmptyBoard();
  doc.board.mountingHoles.push({ id: "H", x: 32, y: 20, drillMm: 3.2, plated: false });
  doc.nets.push({ id: "N", name: "N", netClass: "signal", clearanceMm: 1 });
  const chip = generateFootprint("chip", { size: "1206", density: "L" });
  doc.footprints[chip.id] = chip;
  doc.components.push(createComponent(doc, chip, { prefix: "R", pinNets: { "1": "N" } }));
  expect(runDrc(doc).violations).toEqual([]);
});

test("a stale NPTH land leaves the first free grid point available", () => {
  const doc = createEmptyBoard();
  doc.board.mountingHoles.push({ id: "H", x: 32, y: 20, drillMm: 2, padMm: 4, plated: false });
  const chip = generateFootprint("chip", { size: "0402", density: "L" });
  const placed = placePassive(doc, chip, "bottom");
  expect(placed.components[0]).toMatchObject({ x: 34.54, y: 20 });
  expect(runDrc(placed).violations).toEqual([]);
});

test("a reverse LED leaves the chip on the opposite face clear of its window", () => {
  const chip = generateFootprint("chip", { size: "0805" });
  const back = placePassive(createEmptyBoard(), chip, "bottom");
  const led = generateFootprint("smd-led", { size: "1206-reverse" });
  const placed = placePassive(back, led, "top");
  expect(runDrc(placed).violations).toEqual([]);
});

test("a reverse LED window cannot cut a trace on the opposite face", () => {
  const doc = createEmptyBoard();
  doc.nets.push({ id: "n", name: "Signal", netClass: "signal" });
  doc.routes.tracks.push({
    id: "trace",
    netId: "n",
    layer: "B.Cu",
    widthMm: 0.25,
    kind: "line",
    start: { x: 5, y: 20 },
    end: { x: 58, y: 20 },
  });
  const led = generateFootprint("smd-led", { size: "1206-reverse" });
  const placed = placePassive(doc, led, "top");
  expect(runDrc(placed).violations).toEqual(runDrc(doc).violations);
});

test.each([0, 180])(
  "automatic placement keeps adjacent SOIC pin-1 marks clear of pads at %i°",
  (rotDeg) => {
    let doc = createEmptyBoard();
    for (const id of ["ti-sn74hc595dr", "ti-sn74hc595d"]) {
      const ops = devicePlacementOps(doc, id, { rotDeg });
      const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
      if (!result.ok) {
        throw new Error(result.error);
      }
      doc = result.document;
    }
    expect(doc.components).toHaveLength(2);
    expect(runDrc(doc).violations).toEqual([]);
  },
);

test("adding two JST SH connectors to Pico Proto clears the antenna without new DRC violations", () => {
  let doc = createStarterTemplate("pico-proto");
  const before = runDrc(doc).violations;
  const connector = generateFootprint("jst-sh", { pins: "4" });
  for (let i = 0; i < 2; i += 1) {
    const ops = placePartOps(doc, connector, "Connectors", "top");
    const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
    if (!result.ok) {
      throw new Error(result.error);
    }
    doc = result.document;
  }
  expect(doc.components.filter((c) => c.footprintId === connector.id)).toHaveLength(2);
  expect(runDrc(doc).violations).toEqual(before);
});

test("a rotated surface-mount connector can fit opposite a front copper keepout", () => {
  const doc = createEmptyBoard();
  doc.board.outline = rectContour(0, 0, 7, 8.2);
  doc.keepouts.push({ id: "front", layer: "F.Cu", shape: sampleContour(doc.board.outline) });
  const connector = generateFootprint("jst-sh", { pins: "4" });
  expect(() => openSpot(doc, connector, "top", 90)).toThrow(/space/i);
  expect(openSpot(doc, connector, "bottom", 90)).toEqual({ x: 3.5, y: 4.1 });
  expect(() => openSpot(doc, connector, "bottom")).toThrow(/space/i);
});

test("automatic placement clears routed copper on the occupied layers and respects net spacing", () => {
  const doc = createEmptyBoard();
  const chip = generateFootprint("chip");
  doc.nets.push({ id: "n", name: "HV", netClass: "power", clearanceMm: 1.2 });
  doc.routes.tracks.push({
    id: "trace",
    netId: "n",
    layer: "F.Cu",
    widthMm: 0.3,
    kind: "line",
    start: { x: 5, y: 20 },
    end: { x: 58, y: 20 },
  });
  const center = { x: 32, y: 20 };
  expect(openSpot(doc, chip, "bottom", 90)).toEqual(center);
  const at = openSpot(doc, chip, "top", 90);
  expect(Math.abs(at.y - center.y)).toBeGreaterThan(2.54);
  doc.routes.vias.push({
    id: "via",
    netId: "n",
    layers: ["F.Cu", "B.Cu"],
    x: 32.8,
    y: 20,
    diameterMm: 0.7,
    drillMm: 0.3,
  });
  const ops = placePartOps(doc, chip, "Passives", "bottom");
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) throw new Error(result.error);
  expect(runDrc(result.document).violations.map((v) => v.code)).not.toContain("clearance");
});

test("opposite SMD courtyards share a location while through and hybrid parts reserve both faces", () => {
  const doc = createEmptyBoard();
  const chip = generateFootprint("chip");
  const center = { x: 32, y: 20 };
  const front = createComponent(doc, chip, { prefix: "R" });
  doc.footprints[chip.id] = chip;
  doc.components.push(front);
  expect(openSpot(doc, chip, "bottom")).toEqual(center);
  expect(openSpot(doc, chip, "top")).not.toEqual(center);
  for (const fp of [
    generateFootprint("ec11"),
    generateFootprint("key-switch", { mount: "hotswap" }),
  ]) {
    expect(openSpot(doc, fp, "bottom")).not.toEqual(center);
    const back = createComponent(doc, fp, { prefix: "SW", side: "bottom", at: center });
    doc.footprints[fp.id] = fp;
    doc.components = [back];
    expect(openSpot(doc, chip, "top")).not.toEqual(center);
    doc.components = [front];
  }
});

test("lowercase reference prefixes skip numbers taken in either case", () => {
  const doc = createEmptyBoard();
  const chip = generateFootprint("chip");
  doc.footprints[chip.id] = chip;
  for (const prefix of ["R", "r", "r"]) {
    doc.components.push(createComponent(doc, chip, { prefix }));
  }
  expect(doc.components.map((c) => c.ref.toUpperCase())).toEqual(["R1", "R2", "R3"]);
});

test("an incoming net's larger clearance also applies to existing vias", () => {
  const doc = createEmptyBoard();
  doc.nets.push(
    { id: "a", name: "A", netClass: "signal" },
    { id: "b", name: "B", netClass: "power", clearanceMm: 1.5 },
  );
  doc.routes.vias.push({
    id: "v",
    netId: "a",
    x: 34.3,
    y: 20,
    layers: ["F.Cu", "B.Cu"],
    diameterMm: 0.6,
    drillMm: 0.3,
  });
  const point = generateFootprint("test-point");
  doc.footprints[point.id] = point;
  const part = createComponent(doc, point, { prefix: "TP", pinNets: { "1": "b" } });
  doc.components.push(part);
  expect(runDrc(doc).violations.map((v) => v.code)).not.toContain("clearance");
});
