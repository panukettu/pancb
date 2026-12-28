import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { createCloseGuard } from "../src/bun/close-guard.ts";
import {
  createProject,
  loadProject,
  loadUserKeybindings,
  loadUserSettings,
  readAssetSafe,
  safeProjectPath,
  saveBoardAtomic,
  saveUserSettings,
  watchProjectBoard,
} from "../src/bun/project.ts";
import { createAppUpdater, type UpdaterDriver } from "../src/bun/updater.ts";
import {
  DEFAULT_WINDOW_FRAME,
  loadWindowFrame,
  parseWindowFrame,
  saveWindowFrame,
} from "../src/bun/window-state.ts";
import {
  applyBoardPatch,
  createDialReferenceBoard,
  createEmptyBoard,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { DEFAULT_KEYBINDINGS, DEFAULT_SETTINGS } from "../src/shared/settings.ts";
import type { UpdateState } from "../src/types.ts";

const roots: string[] = [];
function workspace() {
  const root = mkdtempSync("/tmp/pancb-");
  roots.push(root);
  const dir = join(root, "board");
  return {
    root,
    dir,
    board: join(dir, "board.pancb.json"),
    journal: join(dir, ".pancb-journal.json"),
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

test("project scaffolding describes the board and keeps exports out of git", () => {
  const { dir } = workspace();
  const doc = createDialReferenceBoard();
  createProject(dir, doc);
  expect(readdirSync(dir).toSorted()).toEqual([
    ".gitignore",
    "AGENTS.md",
    "assets",
    "board.pancb.json",
    "exports",
    "footprints",
    "models",
    "scripts",
  ]);
  expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain("exports/");
  const guide = readFileSync(join(dir, "AGENTS.md"), "utf8");
  for (const word of ["board.pancb.json", "mm", "deg", "Y-up", "read-only", "recovery journal"]) {
    expect(guide).toContain(word);
  }
  expect(loadProject(dir).document).toEqual(doc);
});

test("atomic saves commit canonical JSON and a stale journal cannot roll it back", () => {
  const { dir, board, journal } = workspace();
  const doc = createEmptyBoard();
  createProject(dir, doc);
  const next = { ...doc, revision: 1 };
  saveBoardAtomic(dir, next);
  expect(readFileSync(board, "utf8")).toEqual(serializeBoardDocument(next));
  expect(existsSync(journal)).toBe(false);
  writeFileSync(journal, JSON.stringify(doc));
  expect(loadProject(dir)).toMatchObject({
    document: next,
    readOnly: false,
    recoveredFromJournal: false,
  });
  expect(existsSync(journal)).toBe(false);
});

test.each(["older", "truncated", "missing"])(
  "recovers the %s board once from the journal",
  (state) => {
    const { dir, board, journal } = workspace();
    createProject(dir, createEmptyBoard());
    const next = { ...createDialReferenceBoard(), revision: 3 };
    writeFileSync(journal, JSON.stringify(next));
    if (state === "missing") {
      rmSync(board);
    }
    if (state === "truncated") {
      writeFileSync(board, '{"schemaVersion":1,');
    }
    expect(loadProject(dir)).toMatchObject({ document: next, recoveredFromJournal: true });
    expect(existsSync(journal)).toBe(false);
    expect(loadProject(dir)).toMatchObject({ document: next, recoveredFromJournal: false });
  },
);

test("a broken journal never replaces a valid board", () => {
  const { dir, journal } = workspace();
  const doc = createEmptyBoard();
  createProject(dir, doc);
  writeFileSync(journal, '{"revision":9}');
  expect(loadProject(dir)).toMatchObject({ document: doc, recoveredFromJournal: false });
});

test("an inner keepout can be inspected and recovered on a separate four-layer copy", () => {
  const { root, dir, board } = workspace();
  const doc = createEmptyBoard();
  createProject(dir, doc);
  doc.keepouts.push({
    id: "keep",
    layer: "In2.Cu",
    shape: [
      { x: 2, y: 2 },
      { x: 2, y: 6 },
      { x: 6, y: 2 },
    ],
  });
  const raw = JSON.stringify(doc);
  writeFileSync(board, raw);
  const inspected = loadProject(dir);
  expect(inspected).toMatchObject({ readOnly: true, document: doc });
  if ("unsupportedLayout" in inspected) throw new Error("Missing inspection copy");
  expect(() => saveBoardAtomic(dir, inspected.document)).toThrow(/inner/i);
  const recovered = { ...inspected.document, stackup: { ...doc.stackup, layers: 4 as const } };
  const copy = join(root, "copy");
  createProject(copy, recovered);
  expect(loadProject(copy)).toMatchObject({ readOnly: false, document: recovered });
  expect(readFileSync(board, "utf8")).toBe(raw);
});

test("future versions resist patches, journal replay, project creation and direct saves", () => {
  const { dir, board, journal } = workspace();
  const doc = createEmptyBoard();
  createProject(dir, doc);
  const raw = JSON.stringify({ ...doc, schemaVersion: 99, extra: true });
  writeFileSync(board, raw);
  writeFileSync(journal, JSON.stringify({ ...doc, revision: 2 }));
  const loaded = loadProject(dir);
  expect(loaded).toMatchObject({ readOnly: true, recoveredFromJournal: false });
  expect(loaded.readOnlyReason).toContain("99");
  if ("unsupportedLayout" in loaded) {
    throw new Error("expected a displayable board");
  }
  expect(applyBoardPatch(loaded.document, { baseRevision: 0, ops: [] })).toMatchObject({
    code: "read-only",
  });
  expect(() => saveBoardAtomic(dir, loaded.document)).toThrow();
  expect(() => saveBoardAtomic(dir, doc)).toThrow();
  expect(() => createProject(dir, doc)).toThrow();
  expect(readFileSync(board, "utf8")).toBe(raw);
  writeFileSync(board, '{"schemaVersion":100,"newLayout":true}');
  expect(loadProject(dir)).toMatchObject({ readOnly: true, unsupportedLayout: true });
});

test("project paths reject traversal, NULs and symlink escapes even for missing leaves", () => {
  const { dir, root } = workspace();
  createProject(dir, createEmptyBoard());
  symlinkSync(root, join(dir, "assets/out"));
  for (const path of [
    "../secret",
    "/etc/passwd",
    "C:/outside",
    "assets/../../outside",
    "a\0b",
    "assets/../models",
    "assets/out/new",
  ]) {
    expect(() => safeProjectPath(dir, path)).toThrow();
  }
  writeFileSync(join(root, "secret"), "secret");
  expect(() => readAssetSafe(dir, "assets/out/secret")).toThrow();
  writeFileSync(join(dir, "assets/icon"), "µ");
  expect(readAssetSafe(dir, "assets/icon", 2).toString()).toBe("µ");
  expect(() => readAssetSafe(dir, "assets/icon", 1)).toThrow();
  truncateSync(join(dir, "assets/icon"), 10_485_761);
  expect(() => readAssetSafe(dir, "assets/icon")).toThrow();
});

test("watcher suppresses local saves and coalesces external replacements", async () => {
  const { dir, board } = workspace();
  const doc = createEmptyBoard();
  createProject(dir, doc);
  const changes: unknown[] = [];
  const stop = watchProjectBoard(dir, () => changes.push(loadProject(dir).document));
  try {
    saveBoardAtomic(dir, { ...doc, revision: 1 });
    await Bun.sleep(200);
    expect(changes).toEqual([]);
    const outside = { ...doc, revision: 2 };
    writeFileSync(board, "{");
    writeFileSync(`${board}.new`, JSON.stringify(outside));
    renameSync(`${board}.new`, board);
    await Bun.sleep(250);
    expect(changes).toEqual([outside]);
  } finally {
    stop();
  }
});

test("user preferences merge across saves and load custom bindings", () => {
  const { dir } = workspace();
  expect(loadUserSettings(dir)).toEqual(DEFAULT_SETTINGS);
  expect(loadUserKeybindings(dir)).toEqual(DEFAULT_KEYBINDINGS);
  saveUserSettings(dir, { units: "mil" });
  saveUserSettings(dir, { autoUpdate: false });
  expect(loadUserSettings(dir)).toEqual({ ...DEFAULT_SETTINGS, units: "mil", autoUpdate: false });
  const keys = [{ command: "file.save", key: "Meta+Shift+s" }];
  writeFileSync(join(dir, "keybindings.json"), JSON.stringify(keys));
  expect(loadUserKeybindings(dir)).toEqual(keys);
});

test("window frame rounds paired coordinates, preserving the last usable size", () => {
  const file = join(workspace().dir, "frame.json");
  expect(loadWindowFrame(file)).toEqual(DEFAULT_WINDOW_FRAME);
  expect(parseWindowFrame("bad")).toBeUndefined();
  expect(parseWindowFrame('{"width":400,"height":200,"x":1}')).toEqual({ width: 400, height: 200 });
  saveWindowFrame(file, { width: 680.2, height: 520.7, x: -40.8, y: 1 });
  saveWindowFrame(file, { width: 10, height: 20 });
  expect(loadWindowFrame(file)).toEqual({ width: 680, height: 521, x: -41, y: 1 });
});

test("native close coalesces prompts and retries cancellation and failure before approval", async () => {
  let attempts = 0;
  const events: string[] = [];
  const guard = createCloseGuard({
    prepare: async () => {
      attempts += 1;
      if (attempts === 2) {
        throw new Error("save failed");
      }
      return attempts === 3;
    },
    close: () => events.push("closed"),
    onError: (error) => events.push(String(error)),
  });
  guard.approve();
  expect(guard.request()).toBe(true);
  guard.reset();
  expect(guard.request()).toBe(false);
  expect(guard.request()).toBe(false);
  await guard.settled();
  expect(attempts).toBe(1);
  expect(guard.request()).toBe(false);
  await guard.settled();
  expect(events).toEqual(["Error: save failed"]);
  expect(guard.request()).toBe(false);
  await guard.settled();
  expect(events).toEqual(["Error: save failed", "closed"]);
  expect(guard.request()).toBe(true);
});

function updateScenario(channel: string) {
  const events: string[] = [];
  const states: UpdateState[] = [];
  const info = { version: "2", hash: "b", updateAvailable: true, updateReady: false, error: "" };
  const history: ReturnType<UpdaterDriver["getStatusHistory"]> = [];
  const driver: UpdaterDriver = {
    getLocalInfo: async () => ({
      channel,
      version: "1",
      hash: "a",
      baseUrl: "https://example.org",
      name: "pancb",
      identifier: "dev.pk.pancb",
    }),
    checkForUpdate: async () => {
      options.checks++;
      await Bun.sleep(1);
      return info;
    },
    updateInfo: () => info,
    downloadUpdate: async () => {
      events.push("download");
      info.updateReady = true;
    },
    applyUpdate: async () => {
      events.push("apply");
      const status = options.relaunch ? "launching-new-version" : "idle";
      history.push({ status, message: "", timestamp: 0 });
    },
    getStatusHistory: () => [...history],
  };
  const options = { allow: false, relaunch: true, checks: 0 };
  const updater = createAppUpdater(driver, {
    onState: (state) => states.push(state),
    prepareApply: async () => options.allow,
    approveQuit: (allowed) => events.push(`quit ${allowed}`),
    logError: (message) => events.push(message),
  });
  return { updater, events, states, options, info, driver };
}

test("development builds skip automatic updates and explain manual checks", async () => {
  const { updater, events, states } = updateScenario("dev");
  await updater.check();
  expect(states).toEqual([]);
  const manual = await updater.check({ manual: true });
  expect(manual.phase).toBe("up-to-date");
  expect(manual.message).toContain("dev");
  expect(events).toEqual([]);
});

test.each(["", "Connection failed"])(
  "manual checks joining background work report the result (%s)",
  async (error) => {
    const { updater, info, states, options } = updateScenario("stable");
    info.updateAvailable = false;
    info.error = error;
    const background = updater.check();
    await Promise.resolve();
    const manual = await updater.check({ manual: true });
    await background;
    expect(options.checks).toBe(1);
    expect(manual).toMatchObject({ phase: error ? "error" : "up-to-date", manual: true });
    expect(manual.error ?? "").toBe(error);
    expect(states.at(-1)).toEqual(manual);
    expect(await updater.check()).toEqual({ phase: "idle", currentVersion: "1" });
  },
);

test("a manual check joining background work recovers when local metadata throws", async () => {
  const { updater, driver } = updateScenario("stable");
  const readInfo = driver.getLocalInfo;
  driver.getLocalInfo = () => {
    throw new Error("Metadata unavailable");
  };
  const background = updater.check();
  const manual = await updater.check({ manual: true });
  await background;
  expect(manual).toMatchObject({ phase: "error", manual: true, error: "Metadata unavailable" });
  driver.getLocalInfo = readInfo;
  expect((await updater.check()).phase).toBe("ready");
});

test("updater downloads once and preserves the ready update across a quit veto", async () => {
  const { updater, events, states, options } = updateScenario("stable");
  await Promise.all([updater.check({ manual: true }), updater.check()]);
  expect(states.map((state) => state.phase)).toEqual(["checking", "downloading", "ready"]);
  expect(await updater.install()).toEqual({ applied: false });
  expect(events).toEqual(["download"]);
  expect(updater.state()).toMatchObject({ phase: "ready", currentVersion: "1", version: "2" });
  options.allow = true;
  expect(await updater.install()).toEqual({ applied: true });
  expect(updater.state().phase).toBe("applying");
  expect(events).toEqual(["download", "quit true", "apply"]);
});

test("an install error revokes quit approval", async () => {
  const { updater, events, options, info } = updateScenario("stable");
  await updater.check();
  options.allow = true;
  info.error = "helper failed";
  expect(await updater.install()).toEqual({ applied: false, error: info.error });
  expect(events).toEqual(["download", "quit true", "apply", "quit false", info.error]);
  expect(updater.state().phase).toBe("error");
});

test("an install that never restarts revokes quit approval and can be retried", async () => {
  const { updater, events, options } = updateScenario("stable");
  await updater.check();
  options.allow = true;
  options.relaunch = false;
  expect(await updater.install()).toMatchObject({ applied: false, error: expect.any(String) });
  expect(events.slice(0, 4)).toEqual(["download", "quit true", "apply", "quit false"]);
  expect((await updater.check()).phase).toBe("ready");
  options.relaunch = true;
  expect(await updater.install()).toEqual({ applied: true });
});

test.skipIf(process.platform !== "darwin")(
  "WebKit can disable and restore the near-60 Hz preference",
  async () => {
    const { dlopen } = await import("bun:ffi");
    const { cls, sel, send, withPool, onMainThread } = await import("../src/bun/objc.ts");
    const { setPreferNear60FPS, isPreferNear60FPS } = await import("../src/bun/frame-rate.ts");
    const webkit = dlopen("/System/Library/Frameworks/WebKit.framework/WebKit", {
      WKBundleGetTypeID: { args: [], returns: "u64" },
    });
    withPool(() => {
      const configuration = send.id(cls("WKWebViewConfiguration"), sel("new"));
      if (!configuration) {
        throw new Error("Missing WKWebViewConfiguration");
      }
      try {
        const prefs = onMainThread(configuration, "preferences", [], true);
        if (!prefs) {
          throw new Error("Missing WKPreferences");
        }
        for (const enabled of [false, true]) {
          expect(setPreferNear60FPS(prefs, enabled)).toBe("applied");
          expect(isPreferNear60FPS(prefs)).toBe(enabled);
        }
      } finally {
        send.void(configuration, sel("release"));
      }
    });
    webkit.close();
  },
);
