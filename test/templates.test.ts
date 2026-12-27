import { expect, test } from "bun:test";

import { difference, FillRule, intersect } from "clipper2-ts";

import { toPaths64 } from "../src/shared/art/geometry.ts";
import { resolveAnchoredArt, textGeometryPolygons } from "../src/shared/art/index.ts";
import { getFabProfile, runDrc } from "../src/shared/drc/index.ts";
import { buildFabPackage, inspectFabZip, type GerberLayer } from "../src/shared/export/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  STARTER_TEMPLATES,
  contourBBox,
  createStarterTemplate,
  parseBoardDocument,
  pointInPolygon,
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
  expect(doc.rules).toEqual(getFabProfile(doc.meta.fabProfileId));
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
    A4: "5V",
    B9: "5V",
    B4: "5V",
    A9: "5V",
    A1: "GND",
    B12: "GND",
    B1: "GND",
    A12: "GND",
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

test("camera socket breaks individual signals out to the adjacent holes", () => {
  const doc = createStarterTemplate("esp32-s3-cam-n16r8-proto");
  const { connectedPadsByNet } = computeConnectivity(doc);
  expect(Object.values(connectedPadsByNet).filter((count) => count === 2)).toHaveLength(34);
  expect(doc.keepouts.map((k) => k.layer)).toContain("3d-envelope");
  expect(doc.keepouts.map((k) => k.layer)).toContain("all-copper");
});

test("OLED handheld feeds the display and Qwiic from the enabled AP2112K output only", () => {
  const doc = createStarterTemplate("oled-handheld");
  const parts = Object.fromEntries(doc.components.map((c) => [c.ref, c]));
  expect(parts["J1"]?.pinNets).toEqual({ 1: "VBAT", 2: "GND" });
  expect(parts["SW_PWR"]?.pinNets).toEqual({ 1: "VBAT", 2: "VSYS" });
  expect(parts["U1"]?.pinNets).toEqual({ 1: "GND", 2: "3V3", 3: "SCL", 4: "SDA" });
  expect(parts["J2"]?.pinNets).toEqual({ 1: "GND", 2: "3V3", 3: "SDA", 4: "SCL" });
  expect(parts["U2"]?.value).toBe("AP2112K-3.3");
  expect(parts["U2"]?.pinNets).toEqual({ 1: "VSYS", 2: "GND", 3: "VSYS", 5: "3V3" });
  checkHandheldBypass(doc, parts);
  expect(computeConnectivity(doc).connectedPadsByNet).toMatchObject({ VBAT: 2, VSYS: 4, "3V3": 4 });
});

function checkHandheldBypass(doc: BoardDocument, parts: Record<string, ComponentInstance>) {
  const ldo = parts["U2"]!;
  const fp = doc.footprints[ldo.footprintId]!;
  expect(fp.name).toBe("SOT-23-5_N");
  expect(fp.pads.map((p) => [p.number, Math.sign(p.x), p.y])).toEqual([
    ["1", -1, 0.95],
    ["2", -1, 0],
    ["3", -1, -0.95],
    ["4", 1, -0.95],
    ["5", 1, 0.95],
  ]);
  for (const [ref, number, rail] of [
    ["C1", "1", "VSYS"],
    ["C2", "5", "3V3"],
  ] as const) {
    const cap = parts[ref]!;
    expect(cap).toMatchObject({ value: "10uF", pinNets: { 1: rail, 2: "GND" } });
    const pin = resolvePadPosition(
      ldo,
      fp.pads.find((p) => p.number === number)!,
    );
    const bypass = resolvePadPosition(cap, doc.footprints[cap.footprintId]!.pads[0]!);
    expect(Math.hypot(pin.x - bypass.x, pin.y - bypass.y)).toBeLessThan(3);
  }
}

test("XT30 hub advertises 5V DC only beside J1 and switches that input to the regulator and VSW", () => {
  const doc = createStarterTemplate("power-hub-xt30");
  const parts = Object.fromEntries(doc.components.map((c) => [c.ref, c]));
  expect(STARTER_TEMPLATES.find((t) => t.id === "power-hub-xt30")?.summary).toContain("5V DC only");
  expect(parts["J1"]?.value).toContain("5V");
  expect(parts["SW1"]?.pinNets).toEqual({ 1: "VIN", 2: "VSW" });
  expect(parts["U1"]?.pinNets).toEqual({ 1: "VSW", 2: "GND", 3: "VSW", 5: "3V3" });
  expect(parts["J4"]?.pinNets).toEqual({ 1: "VSW", 2: "3V3", 3: "GND", 4: "GND" });
});

test.each(["jlcpcb", "pcbway"] as const)(
  "XT30 hub %s package identifies and orients J1 on the drilled board",
  (target) => {
    const doc = createStarterTemplate("power-hub-xt30");
    doc.meta.fabProfileId = target === "jlcpcb" ? "jlcpcb-2l-std" : "pcbway-2l-std";
    doc.rules = getFabProfile(doc.meta.fabProfileId);
    const drc = runDrc(doc, { autoClipSilk: false });
    expect(drc).toMatchObject({ violations: [], unroutedCount: 0 });
    const pkg = buildFabPackage(doc, { target, drcErrors: drc.errors });
    const bom = new TextDecoder().decode(pkg.files[`bom-${target}.csv`]);
    const row = bom.split("\n").find((l) => l.includes(",J1,"));
    expect(row).toContain("Amass_XT30UPB-M_Vertical");
    expect(row).toContain(
      target === "jlcpcb" ? "Amass XT30UPB-M30.G.Y" : ",J1,Amass,XT30UPB-M30.G.Y,",
    );
    const file = target === "jlcpcb" ? "cpl-jlcpcb.csv" : "tht-pcbway.csv";
    expect(new TextDecoder().decode(pkg.files[file])).toContain("J1,11.000mm,22.000mm,Top,90");
    const { drills, layers } = inspectFabZip(pkg.zipBytes);
    const holes = Object.entries(drills).find(([name]) => name.endsWith("-PTH.drl"))![1].holes;
    expect(holes.filter((h) => h.x === 11)).toEqual([
      { x: 11, y: 19.5, diameterMm: 1.8 },
      { x: 11, y: 24.5, diameterMm: 1.8 },
    ]);
    const copper = Object.values(layers).find((l) => l.fileFunction === "Copper,L1,Top")!;
    expect(copper.flashes.filter((p) => p.x === 11).map((p) => p.y)).toEqual([19.5, 24.5]);
    const silk = Object.values(layers).find((l) => l.fileFunction === "Legend,Top")!;
    expect(silk.flashes.some((p) => p.x === 11 && p.y < 17 && p.y > 16)).toBe(true);
    const bevels = silk.draws.filter(
      ({ start: a, end: b }) => a.x !== b.x && a.y !== b.y && a.x < 15,
    );
    expect(bevels).toHaveLength(2);
    expect(bevels.every((d) => Math.min(d.start.y, d.end.y) > 24.5)).toBe(true);
  },
);

function checkHubLabel(doc: BoardDocument, silk: GerberLayer, text: string, x: number, y: number) {
  const label = doc.art
    .map((item) => resolveAnchoredArt(doc, item))
    .find(
      ({ geometry: g }) =>
        g.kind === "text" && g.text === text && Math.hypot(g.x - x, g.y - y) < 0.001,
    );
  expect(label, `${text} at ${x},${y}`).toMatchObject({ side: "top", finishRecipe: "silkscreen" });
  if (label?.geometry.kind !== "text") {
    throw new Error(text);
  }
  const glyphs = toPaths64(textGeometryPolygons(label.geometry).polygons);
  expect(glyphs.length, text).toBeGreaterThan(0);
  const missing = difference(glyphs, filmPaths(silk, "dark"), FillRule.NonZero);
  expect(missing, text).toEqual([]);
  expect(intersect(glyphs, filmPaths(silk, "clear"), FillRule.NonZero), text).toEqual([]);
}

function filmPaths(silk: GerberLayer, polarity: "dark" | "clear") {
  return toPaths64(silk.regions.filter((r) => r.polarity === polarity).flatMap((r) => r.contours));
}

test("actual top Gerber labels every input and output pin with its rail and unclipped sign", () => {
  const doc = createStarterTemplate("power-hub-xt30");
  const drc = runDrc(doc, { autoClipSilk: false });
  expect(drc.violations).toEqual([]);
  const pkg = buildFabPackage(doc, { target: "jlcpcb", drcErrors: drc.errors });
  const { layers } = inspectFabZip(pkg.zipBytes);
  const silk = Object.values(layers).find((l) => l.fileFunction === "Legend,Top")!;
  checkHubLabel(doc, silk, "5V DC ONLY", 11, 30);
  for (const [ref, nets] of [
    ["J1", ["VIN", "GND"]],
    ["J2", ["VSW", "GND"]],
    ["J3", ["3V3", "GND"]],
    ["J4", ["VSW", "3V3", "GND", "GND"]],
  ] as const) {
    const part = doc.components.find((c) => c.ref === ref)!;
    for (const [i, net] of nets.entries()) {
      const pin = String(i + 1);
      expect(part.pinNets[pin]).toBe(net);
      const pad = doc.footprints[part.footprintId]!.pads.find((p) => p.number === pin)!;
      const { x, y } = resolvePadPosition(part, pad);
      if (ref === "J1") {
        expect([x, y]).toEqual([11, net === "VIN" ? 19.5 : 24.5]);
      }
      const sign = net === "GND" ? "-" : "+";
      if (ref === "J4") {
        checkHubLabel(doc, silk, net, x, 13.2);
        checkHubLabel(doc, silk, sign, x, 10.5);
      } else {
        checkHubLabel(doc, silk, net, ref === "J1" ? 4.4 : 46.5, y);
        checkHubLabel(doc, silk, sign, ref === "J1" ? 6.9 : 49.5, y);
      }
    }
  }
});

test("INMP441 left channel drives SD with CHIPEN high and a local supply bypass", () => {
  const doc = createStarterTemplate("voice-mic-amp");
  const parts = Object.fromEntries(doc.components.map((c) => [c.ref, c]));
  const mic = parts["MK1"]!;
  expect(mic.value).toBe("INMP441");
  expect(mic.pinNets).toEqual({
    1: "MIC_SCK",
    2: "MIC_SD",
    3: "MIC_WS",
    4: "GND",
    5: "GND",
    6: "GND",
    7: "3V3",
    8: "3V3",
    9: "GND",
  });
  expect(parts["J2"]?.pinNets).toMatchObject({ 3: "MIC_SCK", 4: "MIC_WS", 5: "MIC_SD" });
  expect(parts["R2"]).toMatchObject({ value: "100k", pinNets: { 1: "MIC_SD", 2: "GND" } });
  expect(parts["C1"]).toMatchObject({ value: "100nF X7R", pinNets: { 1: "3V3", 2: "GND" } });
  expect(Math.hypot(mic.x - parts["C1"]!.x, mic.y - parts["C1"]!.y)).toBeLessThan(3.5);
  expect(computeConnectivity(doc).connectedPadsByNet).toMatchObject({
    MIC_SCK: 2,
    MIC_WS: 2,
    MIC_SD: 3,
  });
});

test("INMP441 top view mirrors the package underside, with its bottom port under pad 5", () => {
  const doc = createStarterTemplate("voice-mic-amp");
  const mic = doc.components.find((c) => c.ref === "MK1")!;
  const fp = doc.footprints[mic.footprintId]!;
  const lands = fp.pads.filter((p) => p.number && p.number !== "5");
  expect(lands.map((p) => [p.number, p.x, p.y])).toEqual([
    ["1", 1.86, 1.33],
    ["2", 0.81, 1.33],
    ["3", -0.24, 1.33],
    ["4", -1.29, 1.33],
    ["6", -1.29, -1.33],
    ["7", -0.24, -1.33],
    ["8", 0.81, -1.33],
    ["9", 1.86, -1.33],
  ]);
  expect(lands.every((p) => p.widthMm === 0.4 && p.heightMm === 0.6 && p.shape === "rect")).toBe(
    true,
  );
  expect(fp.model3d.detailed[0]).toMatchObject({ dx: 4.72, dy: 3.76 });
  expect(fp.model3d.cutoutTools[0]).toMatchObject({
    x: -1.29,
    y: 0,
    axis: "z",
  });
  expect(fp.model3d.cutoutTools[0]!.z).toBeLessThan(0);
});

function checkPortRing(layer: GerberLayer, inner: number, outer: number) {
  const paths = layer.regions.flatMap((r) => r.contours);
  const center = { x: 12.71, y: 24 };
  const radii = paths.flat().map((p) => Math.hypot(p.x - center.x, p.y - center.y));
  expect(Math.min(...radii)).toBeCloseTo(inner, 3);
  expect(Math.max(...radii)).toBeCloseTo(outer, 3);
  expect(paths.some((path) => pointInPolygon(center, path))).toBe(false);
  expect(paths.some((path) => pointInPolygon({ x: 13.34, y: 24 }, path))).toBe(true);
}

test("INMP441 fabrication leaves a 0.5 mm acoustic NPTH clear of copper and stencil paste", () => {
  const doc = createStarterTemplate("voice-mic-amp");
  const fab = inspectFabZip(
    buildFabPackage(doc, { target: "jlcpcb", drcErrors: runDrc(doc).errors }).zipBytes,
  );
  const holes = Object.entries(fab.drills).find(([file]) => file.endsWith("-NPTH.drl"))![1].holes;
  expect(holes).toContainEqual({ x: 12.71, y: 24, diameterMm: 0.5 });
  const layers = Object.values(fab.layers);
  const copper = layers.find((l) => l.fileFunction === "Copper,L1,Top")!;
  const paste = layers.find((l) => l.fileFunction === "Paste,Top")!;
  checkPortRing(copper, 0.48, 0.78);
  checkPortRing(paste, 0.525, 0.8);
  expect(paste.regions).toHaveLength(2);
});

test("INMP441 data vias clear the supply rail at 0.2 mm spacing", () => {
  const doc = createStarterTemplate("voice-mic-amp");
  doc.meta.fabProfileId = "generic-2l";
  doc.rules = getFabProfile(doc.meta.fabProfileId);
  expect(runDrc(doc).violations).toEqual([]);
});
