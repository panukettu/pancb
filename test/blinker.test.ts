import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { strFromU8, unzipSync } from "fflate";

import { createAppController } from "../src/bun/app-controller.ts";
import { createStudioStore } from "../src/mainview/store.ts";
import { shellState, updateShell } from "../src/mainview/studio/shell-store.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { inspectFabZip, type GerberLayer } from "../src/shared/export/index.ts";
import { blinkerSteps } from "../src/shared/guides/blinker.ts";
import { contourBBox, createEmptyBoard } from "../src/shared/model/index.ts";
import { computeConnectivity } from "../src/shared/routing/index.ts";
import type { BoardDocument, FabTarget } from "../src/types.ts";

function checkCircuit(doc: BoardDocument) {
  const parts = Object.fromEntries(doc.components.map((part) => [part.ref, part]));
  expect(parts).toMatchObject({
    BT1: { sourcing: { mpn: "3034" }, pinNets: { "1": "BAT+", "2": "GND" } },
    SW1: {
      sourcing: { mpn: "B3F-1000" },
      pinNets: { "1": "BAT+", "2": "BAT+", "3": "SW", "4": "SW" },
    },
    D1: { sourcing: { mpn: "3538-01" }, pinNets: { "1": "GND", "2": "LED+" } },
    R1: { value: "16R", pinNets: { "1": "SW", "2": "LED+" } },
  });
  expect(computeConnectivity(doc)).toMatchObject({
    brokenNets: [],
    connectedPadsByNet: { "BAT+": 4, SW: 3, "LED+": 2, GND: 2 },
  });
}

test("each guide edit advances the empty board and can be undone separately", () => {
  const store = createStudioStore();
  expect(store.doc).toEqual(createEmptyBoard());
  const stages = [store.doc];
  const progress = [];
  for (const step of blinkerSteps) {
    expect(store.edit(step.ops)).toBe(true);
    const doc = store.doc;
    const drc = runDrc(doc);
    expect(drc.violations.filter((v) => v.code !== "unconnected")).toEqual([]);
    progress.push([step.id, doc.components.map((part) => part.ref).join(" "), drc.unroutedCount]);
    stages.push(doc);
  }
  const all = "BT1 SW1 D1 R1";
  expect(progress).toEqual([
    ["outline", "", 0],
    ["holder", "BT1", 0],
    ["switch", "BT1 SW1", 0],
    ["led", "BT1 SW1 D1", 0],
    ["resistor", all, 0],
    ["nets", all, 7],
    ["route-power", all, 4],
    ["route-led", all, 0],
    ["labels", all, 0],
  ]);
  expect(contourBBox(stages[1]!.board.outline)).toMatchObject({ maxX: 50, maxY: 32 });
  checkCircuit(store.doc);
  expect(
    store.doc.art.flatMap((item) => (item.geometry.kind === "text" ? item.geometry.text : [])),
  ).toEqual(
    expect.arrayContaining(["BT1 CR2032 + UP", "SW1 HOLD", "D1 RED 2HZ", "-", "+", "R1 16R"]),
  );
  for (const prior of stages.slice(0, -1).reverse()) {
    store.undo();
    expect(store.doc).toEqual({ ...prior, revision: store.doc.revision });
  }
});

function checkLands(top: GerberLayer) {
  const lands = top.flashes.map(({ x, y, aperture }, index) => {
    const tool = top.apertures[aperture];
    return [top.pads[index], x, y, tool?.shape, tool?.parameters];
  });
  expect(lands.toSorted()).toEqual([
    ["BT1,1", 26.25, 16, "R", [1.8, 5.6]],
    ["BT1,1", 3.75, 16, "R", [1.8, 5.6]],
    ["BT1,2", 15, 16, "R", [5, 5]],
    ["D1,1", 36.73, 24, "R", [1.7, 1.7]],
    ["D1,2", 39.27, 24, "C", [1.7]],
    ["R1,1", 32.92, 16, "C", [1.5]],
    ["R1,2", 43.08, 16, "C", [1.5]],
    ["SW1,1", 41.25, 6, "C", [1.7]],
    ["SW1,2", 34.75, 6, "C", [1.7]],
    ["SW1,3", 41.25, 10.5, "C", [1.7]],
    ["SW1,4", 34.75, 10.5, "C", [1.7]],
  ]);
}

function checkSilk(silk: GerberLayer) {
  const { minX, maxX, minY, maxY } = silk.bbox;
  expect(maxX).toBeLessThan(50);
  expect(maxY).toBeLessThan(32);
  expect(minX).toBeGreaterThan(0);
  expect(minY).toBeGreaterThan(0);
  const ink = silk.regions.filter((r) => r.polarity === "dark").flatMap((r) => r.contours.flat());
  for (const [x, y] of [
    [15, 29],
    [38, 2.6],
    [38, 29],
    [33.5, 24],
    [42.5, 24],
    [38, 19.5],
  ] as const) {
    expect(ink.some((p) => Math.abs(p.x - x) < 1.5 && Math.abs(p.y - y) < 0.8)).toBe(true);
  }
}

function checkZip(zipPath: string, target: FabTarget) {
  const bytes = readFileSync(zipPath);
  const { layers, drills } = inspectFabZip(bytes);
  checkLands(layers["Blinker.GTL"]!);
  expect(layers["Blinker.GBL"]?.padCount).toBe(8);
  expect(layers["Blinker.GKO"]?.arcs).toHaveLength(4);
  checkSilk(layers["Blinker.GTO"]!);
  expect(layers["Blinker.GTP"]?.flashes.map(({ x, y }) => [x, y])).toEqual([
    [3.75, 16],
    [26.25, 16],
  ]);
  expect(drills["Blinker-PTH.drl"]?.holes.map((hole) => hole.diameterMm).toSorted()).toEqual([
    0.8, 0.8, 1, 1, 1, 1, 1, 1,
  ]);
  const bom = strFromU8(unzipSync(bytes)[`bom-${target}.csv`]!);
  expect(bom).toContain("3538-01");
  expect(bom).toContain("B3F-1000");
  expect(bom).toContain("3034");
  return bytes;
}

async function exportGuide(target: "jlcpcb" | "pcbway", dark: boolean) {
  const initialDark = shellState().dark;
  const dir = mkdtempSync(join(tmpdir(), "blinker-"));
  const app = createAppController({ configDir: join(dir, "config") });
  try {
    updateShell({ dark });
    const defaultFabProfile = `${target}-2l-std` as const;
    const theme = dark ? "overload-graphite" : "overload-ash";
    const { settings } = app.saveSettings({ defaultFabProfile, theme, panAutoConnect: false });
    const project = app.newProject({
      name: "Blinker",
      templateId: "empty",
      dir: join(dir, "board"),
    });
    const store = createStudioStore(project, async ({ patch }) => app.applyPatch(patch));
    store.setSettings(settings);
    for (const step of blinkerSteps) {
      expect(store.edit(step.ops)).toBe(true);
      await store.flush();
      expect(store.getState().error).toBe("");
    }
    expect(app.getProject().document.rules.profileId).toBe(defaultFabProfile);
    expect(app.runDrc()).toMatchObject({ errors: 0, unroutedCount: 0, violations: [] });
    const report = await app.exportFab({ target });
    expect(report.bomRows).toBe(4);
    return checkZip(report.zipPath, target);
  } finally {
    app.close();
    updateShell({ dark: initialDark });
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const target of ["jlcpcb", "pcbway"] as const) {
  test(`${target} exports identical Gerber ZIPs from light and dark projects with Pan off`, async () => {
    const light = await exportGuide(target, false);
    const dark = await exportGuide(target, true);
    expect(dark).toEqual(light);
  });
}
