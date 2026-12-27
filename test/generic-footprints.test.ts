import { expect, test } from "bun:test";

import { FAB_PROFILES, getFabProfile, runDrc } from "../src/shared/drc/index.ts";
import { emitGerberLayers, parseGerber } from "../src/shared/export/index.ts";
import { generateFootprint, type FootprintParams } from "../src/shared/footprints/index.ts";
import { createComponent, createEmptyBoard } from "../src/shared/model/index.ts";
import type { BoardDocument, IpcDensity } from "../src/types.ts";

const densities: IpcDensity[] = ["L", "N", "M"];

function placed(family: string, params: Partial<FootprintParams>) {
  const doc = createEmptyBoard("Test");
  doc.rules = getFabProfile("jlcpcb-2l-std");
  const fp = generateFootprint(family, params);
  doc.footprints[fp.id] = fp;
  doc.components.push(createComponent(doc, fp, { prefix: "U", at: { x: 25, y: 20 } }));
  return { doc, fp };
}

function issues(doc: BoardDocument) {
  return runDrc(doc)
    .violations.filter((v) => v.severity === "error" || v.code === "silk-auto-clip")
    .map((v) => v.code);
}

function checkProfiles(doc: BoardDocument) {
  for (const profile of Object.values(FAB_PROFILES)) {
    expect(issues({ ...doc, rules: profile }), profile.profileId).toEqual([]);
  }
}

test.each(densities)(
  "slide switch keeps its pin 1 mark clear of both slotted lugs at %s",
  (density) => {
    const { doc, fp } = placed("switch", { density });
    expect(issues(doc)).toEqual([]);
    const silk = parseGerber(emitGerberLayers(doc)["Test.GTO"]!);
    expect(silk.draws.length).toBeGreaterThan(0);
    expect(silk.flashes).toHaveLength(1);
    expect(silk.flashes[0]!.x).toBe(25 + fp.pads[0]!.x);
    expect(silk.flashes[0]!.y).toBeGreaterThan(20);
  },
);

test.each(densities)(
  "LED silk preserves the round outline and identifies pin 1 at %s",
  (density) => {
    for (const size of ["3mm", "5mm"]) {
      const { doc, fp } = placed("tht-led", { size, density });
      expect(issues(doc), fp.name).toEqual([]);
      const silk = parseGerber(emitGerberLayers(doc)["Test.GTO"]!);
      expect(silk.arcs).toHaveLength(2);
      expect(silk.flashes[0]!.x).toBeLessThan(25);
      expect(fp.pads.map((p) => [p.number, p.x, p.shape])).toEqual([
        ["1", -1.27, "rect"],
        ["2", 1.27, "circle"],
      ]);
    }
  },
);

test.each(densities)("SOD-523 uses the onsemi 502 mounting footprint at %s", (density) => {
  const { doc, fp } = placed("diode", { package: "SOD-523", density });
  checkProfiles(doc);
  expect(fp.pads.map((p) => [p.number, p.x, p.widthMm, p.heightMm, p.shape])).toEqual([
    ["1", -0.66, 0.48, 0.4, "rect"],
    ["2", 0.66, 0.48, 0.4, "rect"],
  ]);
});

test.each(densities)(
  "0402x4 follows the EXB28V wide end lands with equal gaps at %s",
  (density) => {
    const { doc } = placed("chip-array", { size: "0402x4", density });
    checkProfiles(doc);
    const copper = parseGerber(emitGerberLayers(doc)["Test.GTL"]!);
    const lands = copper.flashes.map(({ x, y, aperture }, i) => {
      const land = copper.apertures[aperture]!;
      return [copper.pads[i], x, y, land.shape, ...land.parameters];
    });
    expect(lands).toEqual([
      ["U1,1", 24.55, 20.8875, "R", 0.5, 0.525],
      ["U1,2", 24.55, 20.25, "R", 0.5, 0.25],
      ["U1,3", 24.55, 19.75, "R", 0.5, 0.25],
      ["U1,4", 24.55, 19.1125, "R", 0.5, 0.525],
      ["U1,5", 25.45, 19.1125, "R", 0.5, 0.525],
      ["U1,6", 25.45, 19.75, "R", 0.5, 0.25],
      ["U1,7", 25.45, 20.25, "R", 0.5, 0.25],
      ["U1,8", 25.45, 20.8875, "R", 0.5, 0.525],
    ]);
  },
);

const t491 = [
  ["A", "3216-18", "L", 1.42, 1.13, 0.98, 4.06, 2.04],
  ["A", "3216-18", "N", 1.8, 1.23, 0.82, 4.92, 2.3],
  ["A", "3216-18", "M", 2.2, 1.35, 0.62, 6.02, 2.8],
  ["B", "3528-21", "L", 1.42, 2.13, 1.28, 4.36, 3.24],
  ["B", "3528-21", "N", 1.8, 2.23, 1.12, 5.22, 3.5],
  ["B", "3528-21", "M", 2.21, 2.35, 0.92, 6.32, 4],
  ["C", "6032-28", "L", 1.99, 2.13, 2.73, 6.96, 3.74],
  ["C", "6032-28", "N", 2.37, 2.23, 2.57, 7.82, 4.0],
  ["C", "6032-28", "M", 2.77, 2.35, 2.37, 8.92, 4.5],
  ["D", "7343-31", "L", 1.99, 2.33, 4.03, 8.26, 4.84],
  ["D", "7343-31", "N", 2.37, 2.43, 3.87, 9.12, 5.1],
  ["D", "7343-31", "M", 2.77, 2.55, 3.67, 10.22, 5.6],
  ["E", "7343-43", "L", 1.99, 2.33, 4.03, 8.26, 4.84],
  ["E", "7343-43", "N", 2.37, 2.43, 3.87, 9.12, 5.1],
  ["E", "7343-43", "M", 2.77, 2.55, 3.67, 10.22, 5.6],
] as const;

test.each(t491)(
  "tantalum %s EIA %s at %s matches T491 Table 2",
  (size, eia, density, l, w, s, v1, v2) => {
    const { doc, fp } = placed("tantalum", { case: size, density });
    expect(issues(doc)).toEqual([]);
    expect(fp.name).toContain(eia);
    expect(fp.pads.map((p) => [p.widthMm, p.heightMm, p.shape])).toEqual([
      [l, w, "rect"],
      [l, w, "rect"],
    ]);
    expect(fp.pads[1]!.x - fp.pads[0]!.x - l).toBeCloseTo(s, 6);
    expect(fp.courtyard.maxX - fp.courtyard.minX).toBeCloseTo(v1, 6);
    expect(fp.courtyard.maxY - fp.courtyard.minY).toBeCloseTo(v2, 6);
  },
);

test("polarized vertical axial at M clears the rectangular cathode and retains its offset outline", () => {
  const { doc, fp } = placed("axial", { orientation: "vertical", polarized: true, density: "M" });
  checkProfiles(doc);
  const silk = parseGerber(emitGerberLayers(doc)["Test.GTO"]!);
  expect(silk.flashes[0]!.x).toBeLessThan(25 + fp.pads[0]!.x);
  expect(silk.arcs).toHaveLength(2);
  for (const arc of silk.arcs) {
    expect(arc.center.x).toBeCloseTo(25 + fp.pads[0]!.x, 2);
    expect(arc.center.y).toBeCloseTo(20, 2);
  }
});

test("the vertical axial outline stays continuous around a round lead at M", () => {
  const { doc } = placed("axial", { orientation: "vertical", density: "M" });
  const [first, second] = parseGerber(emitGerberLayers(doc)["Test.GTO"]!).arcs;
  expect(first!.start).toEqual(second!.end);
  expect(first!.end).toEqual(second!.start);
});

const wires = [
  ["jst-zh", 1.5, 0.7],
  ["jst-ph", 2, 0.75],
  ["molex-picoblade", 1.25, 0.5],
] as const;

function checkThroughHoles(doc: BoardDocument) {
  expect(issues(doc)).toEqual([]);
  doc.rules.minAnnularRingMm = 0.18;
  doc.rules.minHoleToHoleMm = 0.45;
  expect(issues(doc)).toEqual([]);
}

test.each(wires)(
  "%s preserves its drawing's pitch %d and drill %d across densities",
  (family, pitch, drill) => {
    for (const style of ["vertical", "right-angle"]) {
      for (const density of densities) {
        const { doc, fp } = placed(family, { style, density, mount: "tht" });
        checkThroughHoles(doc);
        expect(fp.pads.map((p) => [p.x, p.drillMm])).toEqual([
          [-pitch / 2, drill],
          [pitch / 2, drill],
        ]);
      }
    }
  },
);

test.each(densities)("1.27 mm header grids clear the 0.4 mm square posts at %s", (density) => {
  for (const gender of ["pin", "socket"]) {
    for (const style of ["straight", "right-angle"]) {
      const grid = { gender, style, density, rows: 2, pinsPerRow: 2 };
      const { doc, fp } = placed("header", { ...grid, pitch: "1.27" });
      checkThroughHoles(doc);
      expect(fp.pads.map((p) => [p.x, p.y, p.drillMm])).toEqual([
        [-0.635, 0.635, 0.7],
        [0.635, 0.635, 0.7],
        [-0.635, -0.635, 0.7],
        [0.635, -0.635, 0.7],
      ]);
      expect(generateFootprint("pin-header-127", grid).pads).toEqual(fp.pads);
    }
  }
});

test.each(densities)(
  "inline TO-92 retains the 0.75 mm holes and reports the 0.20 mm clearance conflict at %s",
  (density) => {
    for (const orientation of ["vertical", "horizontal"]) {
      const { doc, fp } = placed("to-tht", { package: "TO-92", orientation, density });
      checkThroughHoles(doc);
      expect(fp.pads.map((p) => [p.x, p.drillMm])).toEqual([
        [-1.27, 0.75],
        [0, 0.75],
        [1.27, 0.75],
      ]);
      doc.rules = getFabProfile("generic-2l");
      expect(issues(doc)).toContain("clearance");
    }
  },
);

test.each(["usb-c", "micro-usb"])(
  "%s through contacts retain their drill and clear adjacent pads",
  (family) => {
    const variants = family === "usb-c" ? ["6", "8", "16", "20", "24"] : [undefined];
    for (const pins of variants) {
      for (const profile of ["standard", "vertical-90deg"]) {
        const params = pins ? { pins, profile, mount: "tht" } : { profile, mount: "tht" };
        const { doc, fp } = placed(family, params);
        checkThroughHoles(doc);
        const contacts = fp.pads.filter((p) => p.mount === "tht" && !p.slotLengthMm);
        expect(contacts.length).toBeGreaterThan(0);
        for (const pad of contacts) {
          expect(pad.drillMm).toBe(0.4);
        }
      }
    }
  },
);
