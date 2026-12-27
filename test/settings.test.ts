import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import { loadProject, loadUserSettings, saveUserSettings } from "../src/bun/project.ts";
import { getFabProfile } from "../src/shared/drc/index.ts";
import { createEmptyBoard, createEsp32ReferenceBoard } from "../src/shared/model/index.ts";

test("blank and reference boards start with the profile selected in Manufacturing", () => {
  for (const board of [createEmptyBoard(), createEsp32ReferenceBoard()]) {
    expect(board.rules).toEqual(getFabProfile(board.meta.fabProfileId));
  }
});

test("app icon defaults to primary, persists alternate choices and rejects unknown icons", () => {
  const dir = mkdtempSync(join(tmpdir(), "pancb-icon-"));
  try {
    expect(loadUserSettings(dir).appIcon).toBe("primary");
    for (const appIcon of ["secondary", "tertiary"] as const) {
      saveUserSettings(dir, { appIcon });
      expect(loadUserSettings(dir).appIcon).toBe(appIcon);
    }
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ appIcon: "unknown" }));
    expect(loadUserSettings(dir).appIcon).toBe("primary");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workspace preferences survive reopening and leave existing boards alone", () => {
  const configDir = mkdtempSync(join(tmpdir(), "pancb-settings-"));
  const dir = join(configDir, "board");
  writeFileSync(join(configDir, "settings.json"), JSON.stringify({ units: "mil" }));
  const app = createAppController({ configDir });
  try {
    expect(app.getSettings().settings).toMatchObject({
      units: "mil",
      showToolLabels: true,
      showShortcuts: true,
      showTips: true,
    });
    const project = app.newProject({ dir, name: "Original" });
    expect(project.document.rules).toEqual(createEmptyBoard().rules);
    const rules = { minAnnularRingMm: 0.13, minHoleToHoleMm: 0.5, autoClipSilk: true };
    expect(app.applyPatch({ baseRevision: 0, ops: [{ op: "set-rules", rules }] }).ok).toBeTrue();
    expect(app.saveProject().ok).toBeTrue();
    const before = structuredClone(app.getProject());
    const visibility = { showToolLabels: false, showShortcuts: false, showTips: false };
    app.saveSettings(visibility);
    app.saveSettings({ defaultFabProfile: "pcbway-4l-std", gridMm: 0.254 });
    expect(app.getProject()).toEqual(before);
    expect(loadProject(dir).document).toEqual(before.document);
    const next = createAppController({ configDir });
    try {
      expect(next.getSettings().settings).toMatchObject({
        ...visibility,
        units: "mil",
        gridMm: 0.254,
      });
      expect(next.newProject({ name: "New" }).document).toMatchObject({
        stackup: { layers: 4 },
        rules: getFabProfile("pcbway-4l-std"),
      });
      expect(next.openProject(dir).document.rules).toMatchObject(rules);
    } finally {
      next.close();
    }
  } finally {
    app.close();
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("unknown preferences leave saved settings and the automatic update opt-out intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "pancb-settings-"));
  const prefs = { autoUpdate: false, gridMm: 0.254, units: "mil" };
  try {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ ...prefs, otherPreference: 1 }));
    expect(loadUserSettings(dir)).toMatchObject(prefs);
    saveUserSettings(dir, { showTips: false });
    expect(loadUserSettings(dir)).toMatchObject({ ...prefs, showTips: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one invalid preference falls back independently across load and strict saves", () => {
  const dir = mkdtempSync(join(tmpdir(), "pancb-settings-"));
  const prefs = { autoUpdate: false, units: "mil", showToolLabels: false };
  try {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ ...prefs, gridMm: -1 }));
    expect(loadUserSettings(dir)).toMatchObject({ ...prefs, gridMm: 0.5 });
    saveUserSettings(dir, { showTips: false });
    expect(() => saveUserSettings(dir, { gridMm: -1, autoUpdate: true })).toThrow();
    expect(loadUserSettings(dir)).toMatchObject({ ...prefs, gridMm: 0.5, showTips: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
