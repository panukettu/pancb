import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadProject } from "../src/bun/project.ts";
import { runCli } from "../src/cli/pancb.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { buildFabPackage, inspectFabZip } from "../src/shared/export/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  STARTER_TEMPLATES,
  contourBBox,
  createStarterTemplate,
  parseBoardDocument,
  serializeBoardDocument,
  type StarterTemplateId,
} from "../src/shared/model/index.ts";
import { computeConnectivity, resolvePadPosition } from "../src/shared/routing/index.ts";
import type { BoardDocument, ComponentInstance } from "../src/types.ts";

const boards = [
  ["pico-proto", 60, 45, 20, 17.78],
  ["rpi-nano-proto", 65, 30, 20, 2.54],
  ["esp32-c6-proto", 56, 40, 11, 15.24],
  ["esp32-c3-supermini-proto", 46, 38, 8, 15.24],
  ["esp32-s3-supermini-proto", 46, 38, 8, 15.24],
  ["esp32-s3-cam-n16r8-proto", 68, 50, 22, 25.4],
  ["half-breadboard-usbc", 86, 56, 0, 0],
  ["proto-4x6", 60, 40, 0, 0],
  ["macropad-4key", 68, 48, 0, 0],
  ["sensor-node-qwiic", 56, 38, 0, 0],
  ["pocket-synth-ctrl", 76, 48, 0, 0],
  ["oled-handheld", 82, 46, 0, 0],
  ["power-hub-xt30", 64, 42, 0, 0],
  ["portable-18650-base", 102, 48, 0, 0],
  ["field-21700-node", 108, 54, 0, 0],
  ["fader-mixer-3ch", 86, 58, 0, 0],
  ["touch-slider-deck", 78, 42, 0, 0],
  ["datalogger-sd-rtc", 66, 44, 0, 0],
  ["voice-mic-amp", 62, 42, 0, 0],
  ["motor-driver-dual", 72, 48, 0, 0],
  ["grove-sensor-hub", 70, 44, 0, 0],
  ["keychain-coin-badge", 52, 36, 0, 0],
  ["bench-barrel-psu", 68, 44, 0, 0],
] as const;

test("hardware starter catalog", () => {
  expect(STARTER_TEMPLATES).toHaveLength(23);
  expect(DEFAULT_STARTER_TEMPLATE_ID).toBe("half-breadboard-usbc");
});

function headerPoints(doc: BoardDocument) {
  const part = doc.components.find((c) => c.ref === "J1");
  const fp = part && doc.footprints[part.footprintId];
  if (!fp || !part) {
    throw new Error("Missing module socket");
  }
  expect(fp.model3d.detailed.length).toBeGreaterThan(0);
  expect(fp.model3d.envelopes.length).toBeGreaterThan(0);
  return fp.pads.map((p) => resolvePadPosition(part, p));
}

function checkHeader(doc: BoardDocument, length: number, spacing: number) {
  const points = headerPoints(doc);
  expect(points).toHaveLength(length * 2);
  const xs = new Set(points.map((p) => p.x));
  const ys = new Set(points.map((p) => p.y));
  const [rows, pins] = xs.size === 2 ? [xs, ys] : [ys, xs];
  expect(rows.size).toBe(2);
  expect(Math.max(...rows) - Math.min(...rows)).toBeCloseTo(spacing);
  expect(pins.size).toBe(length);
  expectPitch(pins);
}

function expectPitch(values: Set<number>) {
  const min = Math.min(...values);
  const sorted = [...values].toSorted((a, b) => a - b);
  for (const [i, n] of sorted.entries()) {
    expect(n - min).toBeCloseTo(2.54 * i);
  }
}

for (const [id, boardWidthMm, boardHeightMm, length, spacing] of boards) {
  test(`${id} opens editable, passes DRC and exports for fabrication`, () => {
    const info = STARTER_TEMPLATES.find((t) => t.id === id);
    expect(info).toMatchObject({ boardWidthMm, boardHeightMm });
    const doc = createStarterTemplate(id);
    expect(info?.name).toBe(doc.meta.name);
    expect(contourBBox(doc.board.outline)).toEqual({
      minX: 0,
      minY: 0,
      maxX: boardWidthMm,
      maxY: boardHeightMm,
    });
    checkMounts(doc, id, boardWidthMm, boardHeightMm);
    expect(doc.stackup).toMatchObject({
      thicknessMm: 1.6,
      maskColor: "matte-black",
      finish: "enig",
    });
    if (length) {
      checkHeader(doc, length, spacing);
    }
    checkFabrication(doc);
  });
}

const M3_TEMPLATES = new Set<StarterTemplateId>([
  "half-breadboard-usbc",
  "esp32-s3-cam-n16r8-proto",
  "power-hub-xt30",
  "portable-18650-base",
  "field-21700-node",
  "motor-driver-dual",
  "bench-barrel-psu",
]);

function checkMounts(doc: BoardDocument, id: StarterTemplateId, width: number, height: number) {
  const m3 = M3_TEMPLATES.has(id);
  const inset = m3 ? 4 : 3.5;
  const edge = id === "proto-4x6" ? 3 : inset;
  const holes = doc.board.mountingHoles;
  expect(holes).toHaveLength(4);
  for (const x of [edge, width - edge]) {
    for (const y of [edge, height - edge]) {
      expect(holes).toContainEqual(
        expect.objectContaining({ x, y, drillMm: m3 ? 3.2 : 2.7, plated: false }),
      );
    }
  }
}

function checkFabrication(doc: BoardDocument) {
  const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(doc)));
  expect(parsed).toMatchObject({ ok: true, readOnly: false });
  const drc = runDrc(doc);
  expect(drc).toMatchObject({ errors: 0, unroutedCount: 0, violations: [] });
  const pkg = buildFabPackage(doc, { target: "jlcpcb", drcErrors: drc.errors });
  const fab = inspectFabZip(pkg.zipBytes);
  const pads = doc.components.flatMap((c) => doc.footprints[c.footprintId]?.pads ?? []);
  const layers = Object.values(fab.layers);
  expect(layers.find((l) => l.fileFunction === "Copper,L1,Top")?.padCount).toBe(
    pads.filter((p) => p.mount !== "npth").length,
  );
  expect(layers.find((l) => l.fileFunction === "Copper,L2,Bot")?.padCount).toBe(
    pads.filter((p) => p.mount === "tht").length,
  );
  expect(fab.slotCount).toBe(pads.filter((p) => p.slotLengthMm).length);
}

test("USB-C CC pull-downs, regulator, indicator and linked breadboard strips", () => {
  const doc = createStarterTemplate("half-breadboard-usbc");
  const parts = Object.fromEntries(doc.components.map((c) => [c.ref, c]));
  expect(parts["J1"]?.footprintId).toContain("usb-c");
  expect(parts["J1"]?.pinNets).toMatchObject({
    A5: "CC1",
    B5: "CC2",
    "A4/B9": "5V",
    "B4/A9": "5V",
    "A1/B12": "GND",
    "B1/A12": "GND",
    S1: "GND",
  });
  expect(parts["U1"]?.footprintId).toContain("sot-23-5");
  expect(parts["U1"]?.pinNets).toEqual({ 1: "5V", 2: "GND", 3: "5V", 5: "3V3" });
  checkPassives(parts);
  checkBuses(doc);
});

function checkPassives(parts: Record<string, ComponentInstance>) {
  expect(parts["C1"]?.pinNets).toEqual({ 1: "5V", 2: "GND" });
  expect(parts["C2"]?.pinNets).toEqual({ 1: "3V3", 2: "GND" });
  expect(parts["R1"]?.pinNets).toEqual({ 1: "CC1", 2: "GND" });
  expect(parts["R2"]?.pinNets).toEqual({ 1: "CC2", 2: "GND" });
  expect(parts["R3"]?.pinNets).toEqual({ 1: "3V3", 2: "LED" });
  expect(parts["D1"]?.pinNets).toEqual({ 1: "GND", 2: "LED" });
}

function checkBuses(doc: BoardDocument) {
  expect(doc.routes.vias.length).toBeGreaterThan(0);
  const { connectedPadsByNet: counts } = computeConnectivity(doc);
  expect(counts).toMatchObject({ "5V": 30, "3V3": 28, GND: 62, CC1: 2, CC2: 2, LED: 2 });
  const strips = Object.keys(counts).filter((id) => counts[id] === 5);
  expect(strips).toHaveLength(50);
  const links = doc.routes.tracks.filter((t) => strips.includes(t.netId));
  const ys = new Set(links.flatMap((t) => [t.start.y, t.end.y]));
  expect([...ys].toSorted((a, b) => a - b)).toEqual([14.03, 24.19, 31.81, 41.97]);
}

test("4×6 cm perfboard has 240 isolated dual-sided holes on a 2.54 mm grid", () => {
  const doc = createStarterTemplate("proto-4x6");
  const pads = Object.values(doc.footprints).flatMap((fp) => fp.pads);
  expect(pads).toHaveLength(240);
  expect(new Set(pads.map((p) => [p.x, p.y].join(","))).size).toBe(240);
  const xs = new Set(pads.map((p) => p.x));
  const ys = new Set(pads.map((p) => p.y));
  expect(xs.size).toBe(20);
  expect(ys.size).toBe(12);
  expectPitch(xs);
  expectPitch(ys);
  for (const pad of pads) {
    expect(pad).toMatchObject({
      mount: "tht",
      drillMm: 1,
      widthMm: 1.7,
      heightMm: 1.7,
      layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
    });
  }
});

const root = mkdtempSync(join(tmpdir(), "pancb-starters-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const cliIds: StarterTemplateId[] = ["pico-proto", "half-breadboard-usbc", "proto-4x6"];
for (const id of cliIds) {
  test(`pancb init --template ${id} writes the selected board`, async () => {
    const output: string[] = [];
    const code = await runCli(["init", id, "--template", id], {
      stdout: (text) => output.push(text),
      stderr: (text) => output.push(text),
      cwd: root,
      env: {},
    });
    expect(code, output.join("")).toBe(0);
    const loaded = loadProject(join(root, id));
    expect(loaded.document).toEqual(JSON.parse(serializeBoardDocument(createStarterTemplate(id))));
  });
}

test("camera socket breaks individual signals out to the adjacent holes", () => {
  const doc = createStarterTemplate("esp32-s3-cam-n16r8-proto");
  const { connectedPadsByNet } = computeConnectivity(doc);
  expect(Object.values(connectedPadsByNet).filter((count) => count === 2)).toHaveLength(34);
  expect(doc.keepouts.map((k) => k.layer)).toContain("3d-envelope");
  expect(doc.keepouts.map((k) => k.layer)).toContain("all-copper");
});
