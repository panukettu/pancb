import { expect, test } from "bun:test";

import { FAB_PROFILES, runDrc, createDrcRunner } from "../src/shared/drc/index.ts";
import { emitGerberLayers, emitKicadPcb, parseGerber } from "../src/shared/export/index.ts";
import { generateFootprint, type FootprintParams } from "../src/shared/footprints/index.ts";
import { createComponent, createEmptyBoard } from "../src/shared/model/index.ts";
import type { BoardDocument, IpcDensity } from "../src/types.ts";

function placed(family: string, params: Partial<FootprintParams> = {}) {
  const doc = createEmptyBoard("Test");
  const fp = generateFootprint(family, params);
  const component = createComponent(doc, fp, { prefix: "U", at: { x: 25, y: 20 } });
  doc.footprints[fp.id] = fp;
  doc.components.push(component);
  return { doc, fp, component };
}

function errors(doc: BoardDocument) {
  return runDrc(doc)
    .violations.filter((v) => v.severity === "error")
    .map((v) => v.code);
}

const densities: IpcDensity[] = ["L", "N", "M"];

test.each(densities)("generic lands keep separate terminals isolated at density %s", (density) => {
  const cases: [string, Partial<FootprintParams>][] = [
    ["molded-inductor", { size: "2520" }],
    ["molded-inductor", { size: "3225" }],
    ["molded-inductor", { size: "4040" }],
    ["tantalum", { case: "A" }],
    ["tantalum", { case: "B" }],
    ["chip", { size: "01005" }],
    ["mlf", {}],
    ["qfn", {}],
    ["dfn", {}],
    ["son", {}],
    ["power-tab", { package: "SOT-89" }],
    ["wlcsp", {}],
  ];
  const failures = cases.flatMap(([family, params]) => {
    const { doc, fp } = placed(family, { ...params, density });
    return errors(doc).map((code) => [fp.name, code]);
  });
  expect(failures).toEqual([]);
});

test("thermal drills share the EP without extra mask apertures on either side", () => {
  const { doc, component } = placed("qfn");
  component.side = "bottom";
  component.rotDeg = 90;
  expect(errors(doc)).toEqual([]);
  const layers = emitGerberLayers(doc);
  expect(parseGerber(layers["Test.GBS"]!).flashes).toHaveLength(33);
  expect(parseGerber(layers["Test.GTS"]!).flashes).toHaveLength(0);
  expect(emitKicadPcb(doc).match(/\(layers "\*\.Cu"\)/g)).toHaveLength(9);
});

test("mask dams use the actual opening sides and margins even when pads share a net", async () => {
  const { doc, component, fp } = placed("chip");
  const a = fp.pads[0]!;
  const b = fp.pads[1]!;
  component.pinNets = { "1": "A", "2": "A" };
  component.side = "bottom";
  b.x = a.x;
  b.y = a.y + a.heightMm + 0.07;
  b.layers = ["F.Cu", "B.Mask"];
  const runner = createDrcRunner();
  expect((await runner.run(doc))?.errors).toBe(0);
  b.layers = ["F.Cu", "F.Mask"];
  doc.revision++;
  expect((await runner.run(doc))?.violations.filter((v) => v.severity === "error")).toMatchObject([
    { code: "mask-sliver", layer: "B.Cu" },
  ]);
  b.maskExpandMm = -0.05;
  doc.revision++;
  expect((await runner.run(doc))?.errors).toBe(0);
  b.maskExpandMm = 0;
  b.number = a.number;
  expect(errors(doc)).toEqual(["unknown-pin", "mask-sliver"]);
  component.pinNets = { 1: "A" };
  b.y = a.y;
  expect(errors(doc)).toEqual([]);
  b.number = "2";
  component.pinNets = { 1: "A", 2: "A" };
  expect(errors(doc)).toEqual(["mask-sliver"]);
  component.pinNets = {};
  expect(errors(doc)).toContain("clearance");
});

test("stitching clears the center drill and fits under the mounting land", () => {
  for (const size of ["M2", "M2.5", "M3", "M4"]) {
    const { doc, fp } = placed("mounting-hole", { style: "pth-via", size });
    expect(errors(doc), size).toEqual([]);
    const main = fp.pads[0]!;
    for (const via of fp.pads.slice(1)) {
      expect(Math.hypot(via.x, via.y) + via.widthMm / 2).toBeLessThanOrEqual(main.widthMm / 2);
    }
    fp.pads[1]!.x = 0;
    expect(errors(doc)).toContain("hole-to-hole");
  }
});

test("USB-C dual rows are centered and the shield and pegs clear contacts and mid-mount cut", () => {
  for (const pins of ["6", "8", "16", "20", "24"]) {
    for (const mount of ["hybrid", "smd", "tht", "mid-mount"]) {
      const { doc, fp } = placed("usb-c", { pins, mount });
      expect(errors(doc), fp.name).toEqual([]);
      if (mount === "tht") {
        const contacts = fp.pads.filter((p) => p.mount === "tht" && !p.slotLengthMm);
        expect(contacts).toHaveLength(pins === "16" ? 12 : Number(pins));
        for (const pad of contacts) {
          expect(pad).toMatchObject({ widthMm: 0.76, heightMm: 0.76, drillMm: 0.4 });
        }
      }
      if (Number(pins) >= 20) {
        const b = fp.pads.filter((p) => p.number.startsWith("B"));
        expect(b[0]!.x).toBe(-b.at(-1)!.x);
      }
    }
  }
});

test("PicoBlade 53047 and 53048 meet both 1 oz JLCPCB ring limits and fall short at 2 oz", () => {
  for (const style of ["vertical", "right-angle"]) {
    for (const density of densities) {
      const { doc, fp } = placed("molex-picoblade", { style, mount: "tht", pins: "4", density });
      expect(errors(doc)).toEqual([]);
      const fourLayer = createEmptyBoard("PicoBlade", "jlcpcb-4l-std");
      fourLayer.footprints = doc.footprints;
      fourLayer.components = doc.components;
      expect(errors(fourLayer)).toEqual([]);
      fourLayer.stackup.copperOz = 2;
      expect(errors(fourLayer)).toEqual(Array(4).fill("annular-ring"));
      expect(fp.pads.map((p) => [p.x, p.widthMm, p.heightMm, p.drillMm])).toEqual([
        [-1.875, 1, 1.3, 0.5],
        [-0.625, 1, 1.3, 0.5],
        [0.625, 1, 1.3, 0.5],
        [1.875, 1, 1.3, 0.5],
      ]);
    }
  }
});

test("Kailh MX socket preserves the prescribed bores and flags incompatible hole spacing", () => {
  const { doc, fp } = placed("key-switch", { mount: "hotswap" });
  expect(fp.pads.filter((p) => p.mount === "npth").map((p) => p.drillMm)).toEqual([
    4, 1.7, 1.7, 3.05, 3.05,
  ]);
  for (const { profileId } of Object.values(FAB_PROFILES)) {
    const board = createEmptyBoard("MX", profileId);
    board.footprints = doc.footprints;
    board.components = doc.components;
    expect(errors(board), profileId).toEqual([]);
  }
  doc.rules.minHoleToHoleMm = 0.5;
  expect(errors(doc)).toEqual(["hole-to-hole"]);
});

test("a wide NPTH mask opening can violate the dam even when the bores are far apart", () => {
  const { doc, fp } = placed("chip");
  fp.pads = fp.pads.map((p, i) => ({
    ...p,
    mount: "npth",
    number: "",
    shape: "circle",
    layers: ["F.Mask"],
    x: i * 3.05,
    y: 0,
    widthMm: 3,
    heightMm: 3,
    drillMm: 1,
  }));
  expect(errors(doc)).toEqual(["mask-sliver"]);
});

test("the SOT-89 tab has the 0.50 mm land chamfers on copper, mask and paste", () => {
  const { doc } = placed("power-tab", { package: "SOT-89" });
  const films = emitGerberLayers(doc);
  for (const ext of ["GTL", "GTS", "GTP"]) {
    const contour = parseGerber(films[`Test.${ext}`]!).regions[0]!.contours[0]!;
    expect(contour).toContainEqual({ x: 27.15, y: 18.885 });
    expect(contour).toContainEqual({ x: 27.65, y: 20.615 });
  }
});
