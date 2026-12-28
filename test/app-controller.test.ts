import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  realpathSync,
  renameSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { unzipSync } from "fflate";

import { createAppController } from "../src/bun/app-controller.ts";
import { createProject, loadProject, saveBoardAtomic } from "../src/bun/project.ts";
import { buildCircuit } from "../src/mainview/schematic/circuit.ts";
import { activeDocument, createStudioStore } from "../src/mainview/store.ts";
import { createPanBridge, type PanTools } from "../src/pan/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  createDialReferenceBoard,
  createStarterTemplate,
  rectContour,
  sameBoardContent,
} from "../src/shared/model/index.ts";
import type { DraftEvent, PanPromptRequest } from "../src/shared/rpc.ts";
import type { BoardPatch, DrcReport, ProjectStatePayload } from "../src/types.ts";

interface ToolReply {
  draftId: string;
  version: number;
  isError: boolean;
  data: Record<string, unknown>;
}

async function callTool(tools: PanTools, name: string, args: unknown = {}): Promise<ToolReply> {
  const res = await tools.call(name, args);
  const first = res.content[0];
  if (!first || first.type !== "text") {
    throw new Error(`Expected text output from ${name}`);
  }
  const data = JSON.parse(first.text) as Record<string, unknown>;
  return {
    draftId: typeof data["draftId"] === "string" ? data["draftId"] : "",
    version: typeof data["version"] === "number" ? data["version"] : 0,
    isError: Boolean(res.isError),
    data,
  };
}

async function setDraftOutline(tools: PanTools, width: number, height: number, label?: string) {
  const inspected = await callTool(tools, "inspect_board");
  expect(inspected.isError).toBe(false);
  const resized = await callTool(tools, "set_outline", {
    draftId: inspected.draftId,
    version: inspected.version,
    outline: rectContour(0, 0, width, height),
  });
  expect(resized.isError).toBe(false);
  if (!label) {
    return resized;
  }
  const submitted = await callTool(tools, "submit_proposal", {
    draftId: resized.draftId,
    version: resized.version,
    label,
  });
  expect(submitted.isError).toBe(false);
  return submitted;
}

let dir: string;
let configDir: string;
let app: ReturnType<typeof createAppController>;
let pan: ReturnType<typeof createPanBridge>;
const rename: BoardPatch = { baseRevision: 0, ops: [{ op: "set-meta", meta: { name: "Mix" } }] };
const changes: ProjectStatePayload[] = [];
const reports: DrcReport[] = [];
const chunks: string[] = [];
const draftEvents: DraftEvent[] = [];
const request: PanPromptRequest = {
  prompt: "Rename",
  selectedIds: [],
  includeDrc: false,
  profile: "codex",
  mode: "proposal",
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pcb-"));
  configDir = join(dir, "config");
  changes.length = 0;
  reports.length = 0;
  chunks.length = 0;
  draftEvents.length = 0;
  pan = createPanBridge();
  app = createAppController({
    configDir,
    pan,
    draftCoalesceMs: 0,
    send: {
      projectChanged: (project) => changes.push(project),
      drcResult: (report) => reports.push(report),
      panChunk: (chunk) => chunks.push(chunk.text),
      panDraftEvent: (event) => draftEvents.push(event),
    },
  });
});

afterEach(() => {
  app.close();
  rmSync(dir, { recursive: true, force: true });
});

function conversation() {
  const { conversationId } = app.getProject();
  if (!conversationId) {
    throw new Error("Missing conversation ID");
  }
  return { conversationId };
}

async function sendPrompt(prompt: PanPromptRequest) {
  return app.panSendPrompt({ ...prompt, ...conversation() });
}

async function drcFor(revision: number) {
  const deadline = Date.now() + 2_000;
  while (!reports.some((r) => r.revision === revision) && Date.now() < deadline) {
    await Bun.sleep(20);
  }
  return reports.findLast((r) => r.revision === revision);
}

test("startup opens the unsaved default starter template with a clean DRC", () => {
  expect(app.getProject()).toMatchObject({
    projectDir: null,
    dirty: false,
    document: createStarterTemplate(DEFAULT_STARTER_TEMPLATE_ID),
  });
  expect(app.getProject().document.meta.name).toBe("Half Breadboard + USB-C 5V/3V3");
  expect(app.runDrc()).toMatchObject({ errors: 0, unroutedCount: 0 });
});

test("starter templates open unsaved without a folder or as a new project on disk", async () => {
  const pico = app.newProject({ name: "Untitled", templateId: "pico-proto" });
  expect(pico).toMatchObject({ projectDir: null, dirty: false });
  expect(pico.document.meta.name).toBe("Pico / Pico 2W Protoboard");
  expect(changes.at(-1)).toBe(pico);
  expect(await drcFor(0)).toMatchObject({ errors: 0, unroutedCount: 0 });
  const proto = app.newProject({ name: "Untitled", dir, templateId: "proto-4x6" });
  expect(proto.projectDir).toBe(dir);
  expect(loadProject(dir).document).toMatchObject({
    meta: { name: "4×6 cm Dual-Sided Protoboard" },
  });
  expect(app.runDrc()).toMatchObject({ errors: 0, unroutedCount: 0 });
});

test("first save names the edited starter and later saves stay in its folder", () => {
  const identity = conversation();
  const folder = join(dir, "Mix v2.1 ✨");
  expect(app.applyPatch(rename).ok).toBe(true);
  expect(app.getProject().dirty).toBe(true);
  expect(app.saveProject(folder)).toMatchObject({ ok: true });
  expect(app.getProject()).toMatchObject({
    ...identity,
    projectDir: folder,
    dirty: false,
    document: { revision: 1, meta: { name: "Mix v2.1 ✨" } },
  });
  const saved = app.getProject().document;
  expect(loadProject(folder).document).toEqual(saved);
  expect(app.saveProject()).toMatchObject({ ok: true });
  const blank = app.newProject({ name: "Blank" });
  expect(blank.document.components).toHaveLength(0);
  expect(app.runDrc()).toMatchObject({ revision: 0, errors: 0 });
  expect(app.openProject(folder).document).toEqual(saved);
});

test("first save refuses existing entries and leaves the unsaved board ready to retry", () => {
  const existing = join(dir, "existing");
  const link = join(dir, "link");
  const empty = join(dir, "empty");
  mkdirSync(existing);
  mkdirSync(empty);
  symlinkSync(existing, link);
  const guide = join(existing, "AGENTS.md");
  writeFileSync(guide, "Keep");
  expect(app.applyPatch(rename).ok).toBe(true);
  const before = structuredClone(app.getProject());
  for (const target of [guide, existing, link, empty, join(guide, "child")]) {
    expect(app.saveProject(target).ok).toBe(false);
    expect(app.getProject()).toEqual(before);
  }
  expect(readFileSync(guide, "utf8")).toBe("Keep");
  expect(readdirSync(existing)).toEqual(["AGENTS.md"]);
  expect(readdirSync(empty)).toEqual([]);
  expect(app.saveProject(join(dir, "Retry")).ok).toBe(true);
});

test("ordinary Save cannot follow a replacement project into the old path", () => {
  const folder = join(dir, "Local");
  const other = join(dir, "Other");
  app.newProject({ name: "Local", dir: folder });
  renameSync(folder, join(dir, "Moved"));
  createProject(other, createDialReferenceBoard());
  symlinkSync(other, folder);
  expect(app.saveProject().ok).toBe(false);
  expect(app.getProject().document.meta.name).toBe("Local");
  expect(loadProject(other).document).toEqual(createDialReferenceBoard());
});

test("patches commit once, reject stale revisions and preserve future schemas", () => {
  app.newProject({ name: "Original", dir });
  expect(app.applyPatch(rename)).toMatchObject({ ok: true, summary: { nextRevision: 1 } });
  expect(app.applyPatch(rename)).toMatchObject({ ok: false, code: "stale-revision" });
  expect(loadProject(dir).document).toMatchObject({ revision: 1, meta: { name: "Mix" } });
  const future = { ...app.getProject().document, schemaVersion: 99 };
  writeFileSync(join(dir, "board.pancb.json"), JSON.stringify(future));
  expect(app.openProject(dir).readOnly).toBe(true);
  expect(app.applyPatch({ ...rename, baseRevision: 1 })).toMatchObject({ code: "read-only" });
  expect(app.saveProject().ok).toBe(false);
  expect(loadProject(dir).document.schemaVersion).toBe(99);
});

test("a two-layer board with saved inner copper opens read-only without replaying a stale journal", async () => {
  const { document } = app.newProject({ dir, name: "Original" });
  const board = join(dir, "board.pancb.json");
  const journal = join(dir, ".pancb-journal.json");
  const old = JSON.stringify(document);
  const saved = structuredClone(document);
  saved.revision = 8;
  saved.nets.push({ id: "GND", name: "GND", netClass: "power" });
  saved.routes.tracks.push({
    id: "inner",
    netId: "GND",
    layer: "In1.Cu",
    widthMm: 0.3,
    kind: "line",
    start: { x: 10, y: 10 },
    end: { x: 20, y: 10 },
  });
  const raw = JSON.stringify(saved);
  writeFileSync(board, raw);
  writeFileSync(journal, old);
  const inspected = app.openProject(dir);
  expect(inspected.readOnly).toBeTrue();
  expect(inspected.readOnlyReason).toMatch(/inner.*four-layer/i);
  expect(inspected.document).toEqual(saved);
  expect(app.runDrc().violations).toContainEqual(
    expect.objectContaining({
      code: "invalid-stackup",
      severity: "error",
      itemIds: ["inner"],
      layer: "In1.Cu",
    }),
  );
  expect(app.applyPatch({ ...rename, baseRevision: 8 })).toMatchObject({ code: "read-only" });
  expect(app.saveProject().ok).toBeFalse();
  expect(() => saveBoardAtomic(dir, document)).toThrow(/read-only/i);
  await expect(app.exportFab({ target: "generic", allowDrcOverride: true })).rejects.toThrow(
    /In1.Cu/,
  );
  expect(readFileSync(board, "utf8")).toBe(raw);
  expect(readFileSync(journal, "utf8")).toBe(old);
});

test("external board replacement publishes the new project and fresh DRC", async () => {
  const { document } = app.newProject({ name: "Local", dir });
  writeFileSync(join(dir, "board.pancb.json"), JSON.stringify({ ...document, revision: 5 }));
  const deadline = Date.now() + 2_000;
  while (!reports.some((r) => r.revision === 5) && Date.now() < deadline) {
    await Bun.sleep(20);
  }
  expect(changes.at(-1)?.document.revision).toBe(5);
  expect(reports.at(-1)?.revision).toBe(5);
});

test("watcher replacement invalidates a frozen review with fresh DRC and close suppresses stale DRC", async () => {
  const { document } = app.newProject({ name: "Local", dir });
  pan.sendPrompt = async (_doc, req) => {
    await setDraftOutline(req.tools, 70, 45, "Resize");
    return { sessionId: "turn-watch" };
  };
  const result = await sendPrompt(request);
  expect(result.review).toBeDefined();
  const external = {
    ...document,
    revision: 4,
    meta: { ...document.meta, author: "Watcher edit" },
  };
  writeFileSync(join(dir, "board.pancb.json"), JSON.stringify(external));
  expect(await drcFor(4)).toMatchObject({ revision: 4 });
  expect(changes.at(-1)?.document).toEqual(external);
  expect(draftEvents.some((e) => e.kind === "closed" && e.reason === "invalidated")).toBe(true);
  expect(app.applyPatch(result.proposal!.patch, result.review!.draftId)).toMatchObject({
    ok: false,
    code: "stale-revision",
  });

  const closedDir = join(dir, "Closed");
  const closedReports: DrcReport[] = [];
  const closedApp = createAppController({
    configDir,
    send: { drcResult: (report) => closedReports.push(report) },
  });
  closedApp.newProject({ name: "Closed", dir: closedDir });
  closedApp.close();
  writeFileSync(join(closedDir, "board.pancb.json"), JSON.stringify({ ...document, revision: 6 }));
  await Bun.sleep(200);
  expect(closedReports).toEqual([]);
});

test("a delayed reload preserves the stale edit error and the external revision", async () => {
  const current = app.newProject({ name: "Local", dir });
  const store = createStudioStore(current, async ({ patch }) => {
    const result = app.applyPatch(patch);
    expect(result).toMatchObject({ ok: false, code: "stale-revision" });
    return result;
  });
  const external = { ...current.document, revision: 3 };
  writeFileSync(join(dir, "board.pancb.json"), JSON.stringify(external));
  store.edit(rename.ops);
  await store.flush();
  expect(loadProject(dir).document).toEqual(external);
  expect(store.getState().error).toContain("changed on disk");
  store.receiveProject(changes.at(-1)!);
  expect(store.doc).toEqual(external);
  expect(store.getState().error).toMatch(/changed on disk.*edit/i);
});

test("a local edit is refused during active draft and an external disk edit invalidates frozen review", async () => {
  app.newProject({ name: "Local", dir });
  pan.sendPrompt = async (_doc, req) => {
    expect(
      app.applyPatch({ baseRevision: 0, ops: [{ op: "set-meta", meta: { author: "Blocked" } }] })
        .ok,
    ).toBe(false);
    await setDraftOutline(req.tools, 70, 45, "Resize to 70x45");
    const loaded = app.getProject().document;
    const external = {
      ...loaded,
      revision: 2,
      meta: { ...loaded.meta, author: "External edit" },
    };
    writeFileSync(join(dir, "board.pancb.json"), JSON.stringify(external));
    return { sessionId: "turn" };
  };
  const result = await sendPrompt(request);
  expect(result.proposal).toBeUndefined();
  expect(result.review).toBeUndefined();
  expect(draftEvents.some((e) => e.kind === "closed" && e.reason === "invalidated")).toBe(true);
  expect(loadProject(dir).document).toMatchObject({
    meta: { name: "Local", author: "External edit" },
  });

  // Follow-up turn receives reviewOutcome: "invalidated"
  let observedOutcome: string | undefined;
  pan.sendPrompt = async (_doc, req) => {
    observedOutcome = req.reviewOutcome;
    return { sessionId: "turn-2", answer: "Noted" };
  };
  await sendPrompt({ ...request, mode: "ask" });
  expect(observedOutcome).toBe("invalidated");
});

test("a Pan proposal for a project replaced at the same revision is never offered", async () => {
  pan.sendPrompt = async (_doc, req) => {
    await setDraftOutline(req.tools, 75, 45, "Resize");
    app.newProject({ name: "Other", dir });
    return { sessionId: "turn" };
  };
  const result = await sendPrompt(request);
  expect(result.error).toContain("changed");
  expect(result.proposal).toBeUndefined();
  expect(result.review).toBeUndefined();
});

test.each(["existing", "during build", "dangling symlink"])(
  "unsaved desktop STEP refuses a collision (%s)",
  async (collision) => {
    app.newProject({ name: "Untitled", templateId: "empty" });
    const outputPath = join(dir, "Untitled.step");
    const target = join(dir, "missing.step");
    if (collision === "dangling symlink") {
      symlinkSync(target, outputPath);
    } else if (collision === "existing") {
      writeFileSync(outputPath, "original");
    }
    const pending = app.exportStep({ mode: "board-only", outputPath });
    if (collision === "during build") {
      writeFileSync(outputPath, "original");
    }
    await expect(pending).rejects.toThrow(/already exists/i);
    if (collision === "dangling symlink") {
      expect(existsSync(target)).toBeFalse();
    } else {
      expect(readFileSync(outputPath, "utf8")).toBe("original");
    }
  },
  15000,
);

test("board-only Dial export writes a round-trippable STEP", async () => {
  createProject(dir, createDialReferenceBoard());
  app.openProject(dir);
  const report = await app.exportStep({ mode: "board-only" });
  expect(report.roundtripOk).toBe(true);
  writeFileSync(report.path, "previous export");
  const repeat = await app.exportStep({ mode: "board-only" });
  expect(repeat.path).toBe(report.path);
  expect(readFileSync(report.path, "utf8")).toContain("Board_FR4");
}, 15_000);

test("live DRC locates case-insensitive duplicate references and clears after repair on reopen", async () => {
  const { document } = app.newProject({ dir, name: "Refs", templateId: "half-breadboard-usbc" });
  const first = document.components.find((c) => c.ref === "R1")!;
  const second = document.components.find((c) => c.ref === "R2")!;
  const change = {
    op: "update-component" as const,
    id: second.id,
    patch: { ref: "r1", dnp: true },
  };
  expect(app.applyPatch({ baseRevision: 0, ops: [change] }).ok).toBeTrue();
  const report = await drcFor(1);
  expect(report?.violations).toMatchObject([
    { code: "duplicate-reference", severity: "error", x: second.x, y: second.y },
  ]);
  expect(report?.violations[0]?.itemIds.toSorted()).toEqual([first.id, second.id].toSorted());
  expect(app.openProject(dir).readOnly).toBeFalse();
  await expect(app.exportFab({ target: "jlcpcb" })).rejects.toThrow("DRC blocked");
  const repair = { ...change, patch: { ref: "R2" } };
  expect(app.applyPatch({ baseRevision: 1, ops: [repair] }).ok).toBeTrue();
  expect((await drcFor(2))?.violations).toEqual([]);
  expect((await app.exportFab({ target: "jlcpcb" })).drcErrors).toBe(0);
});

test.each(["Untitled-jlcpcb.zip", "Untitled.GBL", "bom-jlcpcb.csv", "cpl-jlcpcb.csv"])(
  "an unsaved export refuses %s before writing any member",
  async (name) => {
    app.newProject({ name: "Untitled" });
    const outputDir = join(dir, "manual");
    mkdirSync(outputDir);
    writeFileSync(join(outputDir, name), "previous order");
    await expect(app.exportFab({ target: "jlcpcb", outputDir })).rejects.toThrow(/already exists/i);
    expect(readdirSync(outputDir)).toEqual([name]);
    expect(readFileSync(join(outputDir, name), "utf8")).toBe("previous order");
  },
);

test("Dial fab preflight blocks errors until overridden and writes each ZIP member", async () => {
  createProject(dir, createDialReferenceBoard());
  app.openProject(dir);
  await expect(app.exportFab({ target: "jlcpcb" })).rejects.toThrow("DRC blocked");
  const report = await app.exportFab({ target: "jlcpcb", allowDrcOverride: true });
  expect(report.drcErrors).toBeGreaterThan(0);
  const repeat = await app.exportFab({ target: "jlcpcb", allowDrcOverride: true });
  expect(repeat.zipPath).toBe(report.zipPath);
  expect(report.outputDir).toBe(realpathSync(join(dir, "exports")));
  const files = unzipSync(readFileSync(report.zipPath));
  expect(files["bom-jlcpcb.csv"]?.length).toBeGreaterThan(0);
  for (const [name, data] of Object.entries(files)) {
    expect(readFileSync(join(report.outputDir, name))).toEqual(Buffer.from(data));
  }
});

test("real MCP tools flow through controller and store: live Board/Schematic preview, burst coalescing, Discard/Accept, single Undo, and reviewOutcome", async () => {
  const coalesced: DraftEvent[] = [];
  const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  let store: ReturnType<typeof createStudioStore> | undefined;
  let releaseStaleDrc: (() => void) | undefined;
  let drcCalls = 0;
  const localApp = createAppController({
    configDir,
    pan,
    draftCoalesceMs: 25,
    runDraftDrc: async (doc) => {
      drcCalls += 1;
      const call = drcCalls;
      if (doc.components.length === 1 && !releaseStaleDrc) {
        await new Promise<void>((resolve) => {
          releaseStaleDrc = resolve;
        });
      }
      return {
        revision: doc.revision,
        profileId: doc.rules.profileId,
        qualified: doc.rules.qualified,
        errors: call,
        warnings: 0,
        unroutedCount: 0,
        violations: [],
        durationMs: 1,
      };
    },
    send: {
      projectChanged: (project) => {
        const copy = wire(project);
        queueMicrotask(() => store?.receiveProject(copy));
      },
      panDraftEvent: (event) => {
        coalesced.push(event);
        store?.receiveDraftEvent(wire(event));
      },
    },
  });
  try {
    const projectDir = join(dir, "ToolsE2E");
    localApp.newProject({ name: "Start", dir: projectDir });
    await Bun.sleep(1);
    store = createStudioStore(wire(localApp.getProject()), async ({ patch, draftId }) =>
      wire(localApp.applyPatch(wire(patch), draftId)),
    );
    const settle = async () => {
      await store?.flush();
      await Bun.sleep(1);
    };
    const conv = localApp.getProject().conversationId ?? "";
    const diskBefore = structuredClone(localApp.getProject().document);

    pan.sendPrompt = async (_doc, req, callbacks) => {
      callbacks?.onStart?.("sess-draft");
      const s0 = await callTool(req.tools, "inspect_board");
      const s1 = await callTool(req.tools, "set_outline", {
        draftId: s0.draftId,
        version: s0.version,
        outline: rectContour(0, 0, 62, 42),
      });
      const s2 = await callTool(req.tools, "set_outline", {
        draftId: s1.draftId,
        version: s1.version,
        outline: rectContour(0, 0, 64, 44),
      });
      const s3 = await callTool(req.tools, "place_components", {
        draftId: s2.draftId,
        version: s2.version,
        components: [{ partId: "chip", value: "10k", at: { x: 20, y: 20 } }],
      });
      expect(s3.isError).toBe(false);
      // Wait for coalesced V3 preview to flush -> live Board & Schematic update before submission
      await Bun.sleep(40);
      expect(activeDocument(store!.getState()).components).toHaveLength(1);
      expect(buildCircuit(activeDocument(store!.getState()), store!.doc).parts).toHaveLength(1);

      const s4 = await callTool(req.tools, "add_labels", {
        draftId: s3.draftId,
        version: s3.version,
        labels: [{ text: "R1", at: { x: 20, y: 24 }, side: "top", fontSizeMm: 1.2 }],
      });
      expect(s4.isError).toBe(false);
      releaseStaleDrc?.();
      await Bun.sleep(5);
      // Submit immediately while V4 preview is still queued -> final frame precedes frozen
      const submitted = await callTool(req.tools, "submit_proposal", {
        draftId: s4.draftId,
        version: s4.version,
        label: "Place R1 with label",
      });
      expect(submitted.isError).toBe(false);
      return { sessionId: "sess-draft", answer: "Placed R1" };
    };

    const res = await localApp.panSendPrompt({ ...request, conversationId: conv });
    expect(res.review?.sessionId).toBe("sess-draft");
    expect(res.review?.completion).toBe("incomplete");
    expect(res.review?.blockers.length).toBeGreaterThan(0);
    expect(loadProject(projectDir).document).toEqual(diskBefore);

    const previewVersions = coalesced
      .filter((e): e is Extract<DraftEvent, { kind: "preview" }> => e.kind === "preview")
      .map((e) => e.preview.previewVersion);
    expect(previewVersions).toEqual([3, 4]);
    const frozenIdx = coalesced.findIndex((e) => e.kind === "frozen");
    const lastPreviewIdx = coalesced.findLastIndex((e) => e.kind === "preview");
    expect(lastPreviewIdx).toBeGreaterThan(-1);
    expect(lastPreviewIdx).toBeLessThan(frozenIdx);
    expect(coalesced.some((e) => e.kind === "drc" && e.previewVersion === 3)).toBe(false);

    // Non-pan edit and mismatched pan patch are refused during review
    expect(localApp.applyPatch({ baseRevision: 0, ops: rename.ops }).ok).toBe(false);
    expect(localApp.applyPatch({ baseRevision: 0, ops: rename.ops, source: "pan" }).ok).toBe(false);

    // Explicit Discard closes review and preserves disk; next turn observes reviewOutcome: "discarded"
    store.discardProposal();
    expect(
      localApp.panDiscardDraft({ draftId: res.review?.draftId, conversationId: conv }),
    ).toEqual({ ok: true });
    expect(loadProject(projectDir).document).toEqual(diskBefore);

    const outcomes: (string | undefined)[] = [];
    pan.sendPrompt = async (_doc, req) => {
      outcomes.push(req.reviewOutcome);
      const s0 = await callTool(req.tools, "inspect_board");
      const s1 = await callTool(req.tools, "place_components", {
        draftId: s0.draftId,
        version: s0.version,
        components: [{ partId: "chip", value: "1k", at: { x: 24, y: 20 } }],
      });
      expect(s1.isError).toBe(false);
      const placed = (s1.data["components"] as { id: string }[] | undefined)?.[0];
      const s2 = await callTool(req.tools, "connect_pins", {
        draftId: s1.draftId,
        version: s1.version,
        nets: [
          {
            name: "SIG",
            netClass: "signal",
            pins: [
              { componentId: placed?.id ?? "", number: "1" },
              { componentId: placed?.id ?? "", number: "2" },
            ],
          },
        ],
      });
      expect(s2.isError).toBe(false);
      await callTool(req.tools, "submit_proposal", {
        draftId: s2.draftId,
        version: s2.version,
        label: "Place 1k resistor",
      });
      return { sessionId: "sess-ask", answer: "Prepared 1k" };
    };
    const res2 = await localApp.panSendPrompt({ ...request, mode: "ask", conversationId: conv });
    expect(outcomes).toEqual(["discarded"]);
    expect(res2.review?.proposal.previewDoc.components).toHaveLength(1);
    expect(store.getState().pendingProposal?.previewDoc.components).toHaveLength(1);

    // Accept via real StudioStore -> single commit to disk -> single Undo restores exact original board
    store.acceptProposal();
    await settle();
    expect(store.doc.components).toHaveLength(1);
    expect(loadProject(projectDir).document).toMatchObject({ revision: 1 });
    expect(sameBoardContent(localApp.getProject().document, res2.review!.proposal.previewDoc)).toBe(
      true,
    );

    // Follow-up turn receives reviewOutcome: "accepted"
    pan.sendPrompt = async (_doc, req) => {
      outcomes.push(req.reviewOutcome);
      return { sessionId: "sess-ask", answer: "Confirmed" };
    };
    await localApp.panSendPrompt({ ...request, mode: "ask", conversationId: conv });
    expect(outcomes).toEqual(["discarded", "accepted"]);

    // Single Undo reverses the entire accepted proposal on memory and disk
    store.undo();
    await settle();
    expect(sameBoardContent(store.doc, diskBefore)).toBe(true);
    expect(sameBoardContent(localApp.getProject().document, diskBefore)).toBe(true);
  } finally {
    localApp.close();
  }
});

test("read-only project Ask inspection allows read tools and rejects mutations via request.tools", async () => {
  app.newProject({ name: "ReadOnly", dir });
  const future = { ...app.getProject().document, schemaVersion: 99 };
  writeFileSync(join(dir, "board.pancb.json"), JSON.stringify(future));
  expect(app.openProject(dir).readOnly).toBe(true);
  pan.sendPrompt = async (_doc, req) => {
    const inspected = await callTool(req.tools, "inspect_board");
    expect(inspected.isError).toBe(false);
    expect((inspected.data["stackup"] as { layers: number }).layers).toBe(2);
    const mutated = await callTool(req.tools, "set_outline", {
      draftId: inspected.draftId,
      version: inspected.version,
      outline: rectContour(0, 0, 80, 50),
    });
    expect(mutated.isError).toBe(true);
    expect((mutated.data["errors"] as { code: string }[])[0]?.code).toBe("read-only");
    return { sessionId: "ro-ask", answer: "Read-only inspection ok" };
  };
  const result = await sendPrompt({ ...request, mode: "ask", prompt: "Inspect layers" });
  expect(result).toMatchObject({ sessionId: "ro-ask", answer: "Read-only inspection ok" });
  expect(result.error).toBeUndefined();
});

test("unfinished working draft drops at turn end and pre-start cancel resets session and drops draft cleanly", async () => {
  pan.sendPrompt = async (_doc, req) => {
    await setDraftOutline(req.tools, 68, 42);
    return { sessionId: "unsubmitted", answer: "Explained only" };
  };
  const r1 = await sendPrompt({ ...request, mode: "ask" });
  expect(r1.proposal).toBeUndefined();
  expect(draftEvents.some((e) => e.kind === "closed" && e.reason === "turn-ended")).toBe(true);

  let resets = 0;
  const origReset = pan.reset.bind(pan);
  pan.reset = () => {
    resets += 1;
    origReset();
  };
  let release: (() => void) | undefined;
  pan.sendPrompt = async (_doc, req) => {
    await setDraftOutline(req.tools, 72, 42);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { sessionId: "late" };
  };
  const pending = sendPrompt(request);
  await Bun.sleep(5);
  expect(await app.panCancel({ conversationId: conversation().conversationId })).toEqual({
    ok: true,
  });
  expect(resets).toBe(1);
  release?.();
  const r2 = await pending;
  expect(r2.error).toContain("cancelled");
  expect(draftEvents.some((e) => e.kind === "closed" && e.reason === "cancelled")).toBe(true);
});

test("pan.reset() runs on successful Clear and project switch, but not on failed Clear or first Save", async () => {
  let resets = 0;
  const origReset = pan.reset.bind(pan);
  pan.reset = () => {
    resets += 1;
    origReset();
  };
  const unsavedFolder = join(dir, "FirstSaved");
  app.newProject({ name: "Unsaved" });
  expect(resets).toBe(1);
  // First save keeps session alive
  expect(app.saveProject(unsavedFolder).ok).toBe(true);
  expect(resets).toBe(1);

  // Failed clear preserves session
  pan.sendPrompt = async () => ({ sessionId: "s1", answer: "Hello" });
  await sendPrompt({ ...request, mode: "ask" });
  const convDir = join(configDir, "conversations");
  const backup = join(configDir, "conv-backup");
  renameSync(convDir, backup);
  writeFileSync(convDir, "blocked");
  expect(app.clearPanHistory(conversation()).ok).toBe(false);
  expect(resets).toBe(1);

  // Successful clear tears down session
  rmSync(convDir);
  renameSync(backup, convDir);
  expect(app.clearPanHistory(conversation()).ok).toBe(true);
  expect(resets).toBe(2);

  // Project switch tears down session
  app.openProject(unsavedFolder);
  expect(resets).toBe(3);
});

test("partial settings persist across controllers", () => {
  app.saveSettings({ units: "mil", fullFrameRate: false });
  app.saveSettings({ theme: "overload-ash" });
  const reopened = createAppController({ configDir });
  expect(reopened.getSettings().settings).toMatchObject({
    units: "mil",
    fullFrameRate: false,
    theme: "overload-ash",
  });
  reopened.close();
});

test("Pan follows a design conversation across first save, switching projects, and reopening", async () => {
  const folder = join(dir, "Pico");
  const ask: PanPromptRequest = { ...request, mode: "ask", prompt: "What is selected?" };
  const expected = [{ prompt: ask.prompt, response: "Pico power rails" }];
  pan.sendPrompt = async (_doc, req) => {
    if (req.prompt !== ask.prompt) {
      expect(req.history).toEqual(expected);
      return { sessionId: "2", answer: "Use J2." };
    }
    return { sessionId: "1", answer: "Pico power rails" };
  };
  app.newProject({ name: "Pico", templateId: "pico-proto" });
  await sendPrompt(ask);
  expect(app.panHistory(conversation())).toEqual(expected);
  expect(app.saveProject(folder).ok).toBe(true);
  expect(readFileSync(join(folder, "board.pancb.json"), "utf8")).not.toContain(ask.prompt);
  app.newProject({ name: "Other", templateId: "pico-proto" });
  expect(app.panHistory(conversation())).toEqual([]);
  app.close();
  app = createAppController({ configDir, pan });
  app.openProject(folder);
  expect(app.panHistory(conversation())).toEqual(expected);
  await sendPrompt({ ...ask, prompt: "Which connector?" });
  expect(app.panHistory(conversation()).at(-1)?.response).toBe("Use J2.");
  app.clearPanHistory(conversation());
  app.openProject(folder);
  expect(app.panHistory(conversation())).toEqual([]);
});

test("a failed clear keeps saved history available for retry and isolates other projects", async () => {
  pan.sendPrompt = async (_doc, req) => ({ sessionId: "ask", answer: req.prompt });
  const other = join(dir, "other");
  app.newProject({ name: "Other", dir: other });
  await sendPrompt({ ...request, mode: "ask", prompt: "Other board" });
  const current = join(dir, "current");
  app.newProject({ name: "Current", dir: current });
  await sendPrompt({ ...request, mode: "ask", prompt: "Current board" });

  const folder = join(configDir, "conversations");
  const backup = join(configDir, "backup");
  renameSync(folder, backup);
  writeFileSync(folder, "storage unavailable");
  expect(app.clearPanHistory(conversation())).toMatchObject({
    ok: false,
    error: expect.any(String),
  });
  expect(app.panHistory(conversation())).toEqual([
    { prompt: "Current board", response: "Current board" },
  ]);
  rmSync(folder);
  renameSync(backup, folder);
  expect(app.clearPanHistory(conversation())).toEqual({ ok: true });
  app.openProject(current);
  expect(app.panHistory(conversation())).toEqual([]);
  app.openProject(other);
  expect(app.panHistory(conversation())).toEqual([
    { prompt: "Other board", response: "Other board" },
  ]);
});

test("late replies cannot cross two unsaved boards and rejected turns are not remembered", async () => {
  pan.sendPrompt = async () => {
    app.newProject({ name: "Other", templateId: "pico-proto" });
    return { sessionId: "old", answer: "Private to old project" };
  };
  expect((await sendPrompt({ ...request, mode: "ask" })).answer).toBeUndefined();
  pan.sendPrompt = async () => ({ sessionId: "new", error: "cancelled" });
  await sendPrompt({ ...request, mode: "ask" });
  expect(app.panHistory(conversation())).toEqual([]);
});

test("follow-ups use a redacted design summary and the latest accepted board", async () => {
  const design: PanPromptRequest = {
    ...request,
    prompt: "Resize. API_KEY=private",
  };
  pan.sendPrompt = async (doc, req) => {
    if (req.prompt === design.prompt) {
      await setDraftOutline(req.tools, 72, 48, "Resize to 72x48");
      return { sessionId: "design" };
    }
    expect(doc.board.outline).toEqual(rectContour(0, 0, 72, 48));
    expect(req.history?.[0]?.response).toContain("Resize to 72x48");
    expect(JSON.stringify(req.history)).not.toContain("private");
    return { sessionId: "ask", answer: "72x48" };
  };
  const proposal = await sendPrompt(design);
  expect(proposal.answer).toContain("Resize to 72x48");
  expect(app.getProject().document.board.outline).not.toEqual(rectContour(0, 0, 72, 48));
  if (proposal.proposal) {
    expect(app.applyPatch(proposal.proposal.patch).ok).toBe(true);
  }
  await sendPrompt({ ...design, mode: "ask", prompt: "What is its size now?" });
  expect(app.panHistory(conversation())).toHaveLength(2);
});

test("first save keeps a design preview in flight on the same board", async () => {
  app.newProject({ name: "Original" });
  pan.sendPrompt = async (_doc, req) => {
    await setDraftOutline(req.tools, 74, 46, "Resize to 74x46");
    expect(app.saveProject(join(dir, "Chosen")).ok).toBe(true);
    return { sessionId: "design" };
  };
  const result = await sendPrompt(request);
  expect(result.proposal?.previewDoc.meta.name).toBe("Chosen");
  expect(result.proposal?.previewDoc.board.outline).toEqual(rectContour(0, 0, 74, 46));
  expect(draftEvents.some((e) => e.kind === "rebound")).toBe(true);
  app.openProject(join(dir, "Chosen"));
  expect(app.panHistory(conversation())).toHaveLength(1);
});

test.each(["before", "after"])(
  "switching projects %s session start interrupts the abandoned turn",
  async (when) => {
    const interrupts: string[] = [];
    pan.cancelSession = async (id) => {
      interrupts.push(id);
      return { ok: true };
    };
    pan.sendPrompt = async (_doc, _req, callbacks) => {
      if (when === "before") {
        app.newProject({ name: "Other" });
      }
      callbacks?.onStart?.("old");
      if (when === "after") {
        app.newProject({ name: "Other", dir });
      }
      callbacks?.onChunk?.({ sessionId: "old", text: "private", done: false });
      return { sessionId: "old", answer: "private" };
    };
    const result = await sendPrompt({ ...request, mode: "ask" });
    expect(interrupts).toEqual(["old"]);
    expect(result.error).toContain("changed");
    expect(chunks).not.toContain("private");
    expect(app.panHistory(conversation())).toEqual([]);
  },
);

test("requests from a previous opening cannot read, clear or prompt the reopened project", async () => {
  app.newProject({ name: "Local", dir });
  const old = conversation();
  pan.sendPrompt = async () => ({ sessionId: "current", answer: "private" });
  app.openProject(dir);
  await sendPrompt({ ...request, mode: "ask" });
  expect(app.panHistory(old)).toEqual([]);
  expect(app.clearPanHistory(old)).toEqual({ ok: false });
  const stale = await app.panSendPrompt({ ...request, mode: "ask", ...old });
  expect(stale.error).toContain("changed");
  expect(app.panHistory(conversation())).toEqual([{ prompt: request.prompt, response: "private" }]);
});

test("a connecting turn protects history and survives first save", async () => {
  const current = conversation();
  pan.sendPrompt = async () => ({ sessionId: "prior", answer: "Earlier" });
  await sendPrompt({ ...request, mode: "ask" });
  pan.sendPrompt = async (_doc, _req, callbacks) => {
    expect(app.clearPanHistory(current)).toEqual({ ok: false });
    expect(app.saveProject(join(dir, "Power")).ok).toBe(true);
    callbacks?.onStart?.("active");
    return { sessionId: "active", answer: "Later" };
  };
  await sendPrompt({ ...request, mode: "ask" });
  expect(app.panHistory(current).map((item) => item.response)).toEqual(["Earlier", "Later"]);
});

test("a reply for a different session cannot enter project history", async () => {
  pan.sendPrompt = async (_doc, _req, callbacks) => {
    callbacks?.onStart?.("active");
    return { sessionId: "old", answer: "Stale" };
  };
  const result = await sendPrompt({ ...request, mode: "ask" });
  expect(result.answer).toBeUndefined();
  expect(app.panHistory(conversation())).toEqual([]);
});

test("stale Pan applyPatch with closed draft or mismatched draftId is rejected while undo/redo still work", async () => {
  app.newProject({ name: "Guard", dir });
  pan.sendPrompt = async (_doc, req) => {
    await setDraftOutline(req.tools, 70, 44, "Resize");
    return { sessionId: "s1" };
  };
  const res = await sendPrompt(request);
  if (!res.review || !res.proposal) {
    throw new Error("Expected frozen review");
  }
  // Mismatched draftId is rejected
  expect(app.applyPatch(res.proposal.patch, "wrong-draft-id")).toMatchObject({
    ok: false,
    code: "stale-revision",
  });
  // Discard closes draft -> retrying Pan patch must NOT fall through to writePatch
  expect(app.panDiscardDraft({ draftId: res.review.draftId }).ok).toBe(true);
  expect(app.applyPatch(res.proposal.patch)).toMatchObject({
    ok: false,
    code: "stale-revision",
  });
  expect(app.applyPatch(res.proposal.patch, res.review.draftId)).toMatchObject({
    ok: false,
    code: "stale-revision",
  });
  expect(app.getProject().document.revision).toBe(0);

  // Fresh review -> accept -> undo/redo (without source: "pan") still succeed
  const res2 = await sendPrompt(request);
  if (!res2.review || !res2.proposal) {
    throw new Error("Expected second frozen review");
  }
  const accepted = app.applyPatch(res2.proposal.patch, res2.review.draftId);
  expect(accepted.ok).toBe(true);
  if (!accepted.ok) {
    throw new Error(accepted.error);
  }
  const undone = app.applyPatch({
    baseRevision: accepted.document.revision,
    ops: accepted.inverseOps,
  });
  expect(undone.ok).toBe(true);
  if (!undone.ok) {
    throw new Error(undone.error);
  }
  const redone = app.applyPatch({ baseRevision: undone.document.revision, ops: undone.inverseOps });
  expect(redone.ok).toBe(true);

  // Transient disk write error keeps Bun review open for retry
  const transientDir = join(dir, "TransientAccept");
  app.newProject({ name: "Transient", dir: transientDir });
  const res3 = await sendPrompt(request);
  if (!res3.review || !res3.proposal) {
    throw new Error("Expected third frozen review");
  }
  chmodSync(transientDir, 0o555);
  try {
    expect(() => app.applyPatch(res3.proposal!.patch, res3.review!.draftId)).toThrow();
  } finally {
    chmodSync(transientDir, 0o755);
  }
  const retried = app.applyPatch(res3.proposal.patch, res3.review.draftId);
  expect(retried.ok).toBe(true);

  // External disk change closes Bun review on failed Accept and blocks subsequent retry
  const conflictDir = join(dir, "ConflictAccept");
  app.newProject({ name: "Conflict", dir: conflictDir });
  const res4 = await sendPrompt(request);
  if (!res4.review || !res4.proposal) {
    throw new Error("Expected fourth frozen review");
  }
  const loaded = loadProject(conflictDir);
  if ("unsupportedLayout" in loaded) {
    throw new Error("Expected supported project");
  }
  const diskDoc = loaded.document;
  saveBoardAtomic(
    conflictDir,
    { ...diskDoc, revision: 1, meta: { ...diskDoc.meta, author: "External" } },
    0,
  );
  expect(app.applyPatch(res4.proposal.patch, res4.review.draftId)).toMatchObject({
    ok: false,
    code: "stale-revision",
  });
  expect(
    app.applyPatch({ ...res4.proposal.patch, baseRevision: 1 }, res4.review.draftId),
  ).toMatchObject({
    ok: false,
    code: "stale-revision",
  });
});

test("draft DRC settles on started and working rebound, and matching pending preview flushes before DRC", async () => {
  const events: DraftEvent[] = [];
  const localApp = createAppController({
    configDir,
    pan,
    draftCoalesceMs: 50,
    send: { panDraftEvent: (e) => events.push(e) },
  });
  try {
    localApp.newProject({ name: "DrcSettle" });
    const conv = localApp.getProject().conversationId ?? "";
    const saveDir = join(dir, "ReboundDrc");
    pan.sendPrompt = async (_doc, req) => {
      // Wait for started DRC (v0) to settle
      await Bun.sleep(20);
      expect(events.some((e) => e.kind === "drc" && e.previewVersion === 0)).toBe(true);

      // First save while working -> working rebound (v1) settles DRC
      expect(localApp.saveProject(saveDir).ok).toBe(true);
      await Bun.sleep(20);
      expect(events.some((e) => e.kind === "rebound" && e.preview.previewVersion === 1)).toBe(true);
      expect(events.some((e) => e.kind === "drc" && e.previewVersion === 1)).toBe(true);

      // validate_board calls preview(v2) + recordDrcResult(v2) within coalesce window -> preview must precede drc
      const s0 = await callTool(req.tools, "inspect_board");
      const s1 = await callTool(req.tools, "set_outline", {
        draftId: s0.draftId,
        version: s0.version,
        outline: rectContour(0, 0, 50, 35),
      });
      await callTool(req.tools, "validate_board", { draftId: s1.draftId, version: s1.version });
      return { sessionId: "s-drc", answer: "Checked" };
    };
    await localApp.panSendPrompt({ ...request, mode: "ask", conversationId: conv });
    const pIdx = events.findIndex((e) => e.kind === "preview" && e.preview.previewVersion === 2);
    const dIdx = events.findIndex((e) => e.kind === "drc" && e.previewVersion === 2);
    expect(pIdx).toBeGreaterThan(-1);
    expect(dIdx).toBeGreaterThan(pIdx);
  } finally {
    localApp.close();
  }
});
