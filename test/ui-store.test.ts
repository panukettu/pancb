import { expect, test } from "bun:test";

import {
  activeDocument,
  circuitSelection,
  createStudioStore,
  visibleSelection,
  type StudioState,
} from "../src/mainview/store.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import {
  applyBoardPatch,
  computeProposalDiff,
  createEmptyBoard,
  createDialReferenceBoard,
} from "../src/shared/model/index.ts";
import type { BoardOp, ProjectStatePayload } from "../src/types.ts";

const rename: BoardOp = { op: "set-meta", meta: { name: "Wave" } };
function project(): ProjectStatePayload {
  return {
    document: createEmptyBoard(),
    projectDir: null,
    dirty: false,
    readOnly: false,
  };
}
test("history reuses board geometry in both directions and branching clears redo", () => {
  const store = createStudioStore();
  const original = store.doc;
  store.edit([rename]);
  const changed = store.doc;
  expect(changed.meta.name).toBe("Wave");
  expect(store.getState().project.dirty).toBe(true);
  store.undo();
  expect(store.doc.board).toBe(original.board);
  expect(store.doc.meta).toBe(original.meta);
  store.redo();
  expect(store.doc.meta).toBe(changed.meta);
  expect(store.doc.revision).toBe(3);
  store.undo();
  store.edit([{ op: "set-stackup", stackup: { layers: 4 } }]);
  store.redo();
  expect(store.doc.meta.name).toBe(original.meta.name);
  expect(store.doc.stackup.layers).toBe(4);
});
test("Pan previews do not mutate the board and accept is one undo step", () => {
  const store = createStudioStore();
  const proposal = computeProposalDiff(store.doc, {
    baseRevision: 0,
    ops: [rename, { op: "set-stackup", stackup: { layers: 4 } }],
  });
  store.propose(proposal);
  expect(store.doc.revision).toBe(0);
  store.discardProposal();
  expect(store.getState().pendingProposal).toBeNull();
  store.propose(proposal);
  store.acceptProposal();
  expect(store.doc.meta.name).toBe("Wave");
  expect(store.doc.stackup.layers).toBe(4);
  store.undo();
  expect(store.doc.meta.name).toBe("Untitled");
  expect(store.doc.stackup.layers).toBe(2);
  store.propose(proposal);
  expect(store.getState().pendingProposal).toBeNull();
});
test("accept and undo retain only selected items still on the board", () => {
  const store = createStudioStore({ ...project(), document: createDialReferenceBoard() });
  const proposal = computeProposalDiff(store.doc, {
    baseRevision: store.doc.revision,
    ops: [
      { op: "remove-mounting-hole", id: "H1" },
      { op: "add-mounting-hole", hole: { id: "H3", x: 32, y: 35, drillMm: 3, plated: false } },
    ],
  });
  store.update({ selection: ["SW1", "H1"] });
  store.propose(proposal);
  store.update({ selection: ["SW1", "H1", "H3"] });
  store.acceptProposal();
  expect(store.getState().selection).toEqual(["SW1", "H3"]);
  store.undo();
  expect(store.getState().selection).toEqual(["SW1"]);
});
test("discard restores the selection when a proposal removes the selected item", () => {
  const original = { ...project(), document: createDialReferenceBoard() };
  const store = createStudioStore(original);
  store.update({ selection: ["H1"] });
  const proposal = computeProposalDiff(original.document, {
    baseRevision: original.document.revision,
    ops: [{ op: "remove-mounting-hole", id: "H1" }],
  });
  store.propose(proposal);
  store.update({ selection: ["SW1"] });
  store.discardProposal();
  expect(store.getState().selection).toEqual(["H1"]);
});
test("optimistic edits roll back on refused revision and stale DRC cannot replace current results", async () => {
  const store = createStudioStore(project(), async ({ patch }) => ({
    ok: false,
    code: "stale-revision",
    error: `Rejected ${patch.baseRevision}`,
  }));
  store.edit([rename]);
  expect(store.doc.meta.name).toBe("Wave");
  const stale = runDrc(store.doc);
  await store.flush();
  expect(store.doc.revision).toBe(0);
  expect(store.getState().error).toBe("Rejected 0");
  store.receiveDrc(runDrc(store.doc));
  store.receiveDrc(stale);
  expect(store.getState().drc?.revision).toBe(0);
});
test("read-only projects block edits", () => {
  const store = createStudioStore({ ...project(), readOnly: true });
  store.edit([rename]);
  expect(store.doc.revision).toBe(0);
});
test("view, tools, themes, layers and panels do not create board edits", () => {
  const store = createStudioStore();
  store.setTool("route");
  store.setView("split");
  store.showPanel("art");
  store.update({ activeLayer: "B.Cu", singleLayerFocus: true });
  store.setSettings({ theme: "overload-ash" });
  expect(store.getState()).toMatchObject({
    activeTool: "route",
    viewMode: "split",
    activePanel: "art",
    activeLayer: "B.Cu",
    singleLayerFocus: true,
    settings: { theme: "overload-ash" },
  });
  expect(store.doc.revision).toBe(0);
});
test("React entry bundles for browsers", async () => {
  const result = await Bun.build({ entrypoints: ["src/mainview/index.tsx"], target: "browser" });
  expect(result.success).toBe(true);
  expect(result.logs).toEqual([]);
});
test("an echoed project during rapid edits keeps the next edit and undo history", async () => {
  const original = project();

  let remote = original.document;
  const store = createStudioStore(original, async ({ patch }) => {
    const result = applyBoardPatch(remote, patch);
    if (result.ok) {
      remote = result.document;
      store.receiveProject({ ...original, dirty: true, document: structuredClone(remote) });
    }
    return result;
  });
  store.edit([rename]);
  store.edit([{ op: "set-stackup", stackup: { layers: 4 } }]);
  await store.flush();
  expect(remote.stackup.layers).toBe(4);
  store.undo();
  await store.flush();
  expect(remote.meta.name).toBe("Wave");
  expect(remote.stackup.layers).toBe(2);
  expect(store.doc.revision).toBe(3);
});
test("undo clears optional component fields across the JSON transport", async () => {
  const original = { ...project(), document: createDialReferenceBoard() };
  let remote = original.document;
  const store = createStudioStore(original, async ({ patch }) => {
    const result = applyBoardPatch(remote, JSON.parse(JSON.stringify(patch)));
    if (result.ok) {
      remote = result.document;
    }
    return result;
  });
  store.edit([{ op: "update-component", id: "SW1", patch: { sourcing: { mpn: "Switch" } } }]);
  await store.flush();
  expect(remote.components.find((p) => p.id === "SW1")?.sourcing?.mpn).toBe("Switch");
  store.undo();
  await store.flush();
  expect(remote.components).toEqual(original.document.components);
  expect(remote.revision).toBe(2);
});

test("manual edits and history shortcuts leave the live board alone during Pan review", () => {
  const store = createStudioStore();
  store.edit([rename]);
  store.edit([{ op: "set-stackup", stackup: { layers: 4 } }]);
  store.undo();
  const proposal = computeProposalDiff(store.doc, {
    baseRevision: store.doc.revision,
    ops: [{ op: "set-meta", meta: { name: "Preview" } }],
  });
  store.propose(proposal);
  const revision = store.doc.revision;
  store.redo();
  store.undo();
  store.edit([rename]);
  expect(store.doc.revision).toBe(revision);
  expect(store.getState().pendingProposal).toBe(proposal);
  store.discardProposal();
  store.redo();
  expect(store.doc.stackup.layers).toBe(4);
});

function selectedCircuit(state: StudioState) {
  return circuitSelection(activeDocument(state), visibleSelection(state));
}

test("pin selection follows reassignment through review, discard, accept and undo", () => {
  const store = createStudioStore({ ...project(), document: createDialReferenceBoard() });
  const proposal = computeProposalDiff(store.doc, {
    baseRevision: store.doc.revision,
    ops: [{ op: "update-component", id: "SW1", patch: { pinNets: { 1: "3V3" } } }],
  });
  const original = { componentIds: ["SW1"], padNumber: "1", netId: "KEY1" };
  const changed = { ...original, netId: "3V3" };
  store.handleCircuitSelection(original);
  store.setView("schematic");
  store.propose(proposal);
  expect(store.getState().viewMode).toBe("schematic");
  expect(selectedCircuit(store.getState())).toEqual(changed);
  store.update({ selection: ["GND"], focus: { x: 10, y: 20 } });
  expect(selectedCircuit(store.getState())).toEqual({ componentIds: [], netId: "GND" });
  expect(store.getState().selection).toEqual(["SW1"]);
  store.discardProposal();
  expect(selectedCircuit(store.getState())).toEqual(original);
  expect(store.getState().focus).toBeNull();
  store.propose(proposal);
  store.handleCircuitSelection({ componentIds: ["SW1"], padNumber: "2" });
  store.acceptProposal();
  expect(selectedCircuit(store.getState())).toEqual({ componentIds: ["SW1"], padNumber: "2" });
  store.undo();
  expect(selectedCircuit(store.getState())).toEqual({
    componentIds: ["SW1"],
    padNumber: "2",
    netId: "GND",
  });
});

test("live draft events advance activeDocument, guard stale frames/DRC, block edits, and avoid double proposals", async () => {
  const { createDesignDraftManager } = await import("../src/bun/design-draft.ts");
  const initialProject: ProjectStatePayload = {
    conversationId: "conv-live",
    document: createDialReferenceBoard(),
    projectDir: null,
    dirty: false,
    readOnly: false,
  };
  const store = createStudioStore(initialProject);
  store.update({ selection: ["SW1"] });

  const events: Parameters<typeof store.receiveDraftEvent>[0][] = [];
  const drafts = createDesignDraftManager({ onEvent: (e) => events.push(e) });
  const started = drafts.beginDraft({
    sessionId: "sess-1",
    turnId: "turn-1",
    project: initialProject,
  });
  if (!started.ok) {
    throw new Error(started.error);
  }
  const b1 = await drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "set-meta", meta: { name: "Step 1" } }],
  });
  const b2 = await drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "set-meta", meta: { name: "Step 2" } }],
  });
  if (!b1.ok || !b2.ok) {
    throw new Error("Draft edits failed");
  }

  // Deliver started + v2 first, then stale v1 out of order
  const startedEvent = events.find((e) => e.kind === "started");
  const preview1 = events.find((e) => e.kind === "preview" && e.preview.previewVersion === 1);
  const preview2 = events.find((e) => e.kind === "preview" && e.preview.previewVersion === 2);
  if (!startedEvent || !preview1 || !preview2) {
    throw new Error("Missing preview events");
  }
  store.receiveDraftEvent(startedEvent);
  store.receiveDraftEvent(preview2);
  expect(activeDocument(store.getState()).meta.name).toBe("Step 2");
  expect(store.doc.meta.name).toBe(initialProject.document.meta.name);
  expect(visibleSelection(store.getState()).selection).toEqual(["SW1"]);

  // Stale v1 preview is dropped
  store.receiveDraftEvent(preview1);
  expect(activeDocument(store.getState()).meta.name).toBe("Step 2");
  expect(store.getState().liveDraft?.previewVersion).toBe(2);

  // Stale DRC for v1 is dropped; matching DRC for v2 attaches
  const drc2 = runDrc(b2.document);
  store.receiveDraftEvent({
    kind: "drc",
    draftId: started.draftId,
    previewVersion: 1,
    report: drc2,
  });
  expect(store.getState().liveDraft?.drc.status).toBe("pending");
  store.receiveDraftEvent({
    kind: "drc",
    draftId: started.draftId,
    previewVersion: 2,
    report: drc2,
  });
  expect(store.getState().liveDraft?.drc).toMatchObject({ status: "ready", previewVersion: 2 });

  // Conflicting manual edits, undo, and redo are blocked during live draft
  expect(store.edit([rename])).toBe(false);
  expect(store.doc.revision).toBe(0);

  // Freeze review -> idempotent receiveDraftReview avoids double proposal
  const submitted = await drafts.submit({
    draftId: started.draftId,
    completion: "incomplete",
    blockers: [{ code: "unrouted", message: "1 airwire remaining" }],
  });
  if (!submitted.ok) {
    throw new Error(submitted.error);
  }
  const frozenEvent = events.find((e) => e.kind === "frozen");
  if (!frozenEvent) {
    throw new Error("Missing frozen event");
  }
  store.receiveDraftEvent(frozenEvent);
  const firstPending = store.getState().pendingProposal;
  expect(store.getState().draftReview?.completion).toBe("incomplete");
  expect(store.getState().draftReview?.blockers).toHaveLength(1);
  store.receiveDraftReview(submitted.review);
  expect(store.getState().pendingProposal).toBe(firstPending);

  // Stale working frame arriving after freeze cannot overwrite review
  store.receiveDraftEvent(preview2);
  expect(store.getState().pendingProposal).toBe(firstPending);

  // Close event clears draft and blocks late frames for closed draftId
  store.receiveDraftEvent({ kind: "closed", draftId: started.draftId, reason: "discarded" });
  expect(store.getState().liveDraft).toBeNull();
  expect(store.getState().pendingProposal).toBeNull();
  store.receiveDraftEvent(preview2);
  expect(store.getState().liveDraft).toBeNull();
});

test("selecting a shared-land pin alias resolves net and survives preview/accept via padMatchesPin", async () => {
  const { createStarterTemplate } = await import("../src/shared/model/index.ts");
  const { assignNetOps } = await import("../src/mainview/studio/actions.ts");
  const doc = createStarterTemplate("half-breadboard-usbc");
  const usb = doc.components.find((c) => c.footprintId.includes("usb"));
  if (!usb) {
    throw new Error("Expected USB-C connector in starter");
  }
  const fp = doc.footprints[usb.footprintId];
  const sharedPad = fp?.pads.find((p) => (p.pinNumbers?.length ?? 0) > 1);
  const aliasPin = sharedPad?.pinNumbers?.find((pin) => pin !== sharedPad.number);
  if (!sharedPad || !aliasPin) {
    throw new Error("Expected shared USB-C land with pin alias");
  }
  const store = createStudioStore({ ...project(), document: doc });
  store.handleCircuitSelection({ componentIds: [usb.id], padNumber: aliasPin });
  expect(store.getState().target).toEqual({ kind: "pad", id: usb.id, padNumber: aliasPin });
  const selected = selectedCircuit(store.getState());
  expect(selected.padNumber).toBe(aliasPin);
  expect(selected.netId).toBe(usb.pinNets[sharedPad.number]);

  // Assigning via assignNetOps updates all shared aliases without creating pad net conflict
  const ops = assignNetOps(store.doc, usb, aliasPin, "3V3");
  expect(store.edit(ops)).toBe(true);
  const updated = store.doc.components.find((c) => c.id === usb.id);
  for (const pin of sharedPad.pinNumbers ?? []) {
    expect(updated?.pinNets[pin]).toBe(updated?.pinNets[aliasPin]);
  }
});

test("failed Accept rollback distinguishes server-closed drafts from transient errors and allows rebound retry", async () => {
  const { createDesignDraftManager } = await import("../src/bun/design-draft.ts");
  const baseProject: ProjectStatePayload = {
    conversationId: "conv-retry",
    document: createEmptyBoard("Unsaved"),
    projectDir: null,
    dirty: false,
    readOnly: false,
  };
  const drafts = createDesignDraftManager();
  const started = drafts.beginDraft({ sessionId: "s1", turnId: "t1", project: baseProject });
  if (!started.ok) {
    throw new Error(started.error);
  }
  await drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "upsert-net", net: { id: "N1", name: "SIG", netClass: "signal" } }],
  });
  const sub = await drafts.submit({ draftId: started.draftId });
  if (!sub.ok) {
    throw new Error(sub.error);
  }

  // 1. Transient failure: rollback restores review, allows rebound, and retry succeeds
  let attemptCount = 0;
  let serverDoc = baseProject.document;
  const store1 = createStudioStore(baseProject, async ({ patch, draftId }) => {
    attemptCount += 1;
    expect(draftId).toBe(started.draftId);
    if (attemptCount === 1) {
      throw new Error("Transient I/O error");
    }
    const applied = applyBoardPatch(serverDoc, patch);
    if (applied.ok) {
      serverDoc = applied.document;
    }
    return applied;
  });
  store1.receiveDraftReview(sub.review);
  store1.acceptProposal();
  await store1.flush();
  expect(store1.getState().error).toContain("Transient I/O error");
  expect(store1.getState().draftReview?.draftId).toBe(started.draftId);
  expect(store1.getState().pendingProposal).not.toBeNull();

  // First-save rebound after transient failure must NOT be dropped as closed
  const renamedDoc = {
    ...baseProject.document,
    meta: { ...baseProject.document.meta, name: "SavedName" },
  };
  serverDoc = renamedDoc;
  const reboundProject = { ...baseProject, projectDir: "/tmp/SavedName", document: renamedDoc };
  const synced = drafts.syncProject(reboundProject);
  expect(synced.status).toBe("rebound");
  if (synced.status !== "rebound" || !synced.review) {
    throw new Error("Expected rebound review");
  }
  store1.update({ project: reboundProject });
  store1.receiveDraftEvent({
    kind: "rebound",
    preview: drafts.getSnapshot()!,
    review: synced.review,
  });
  expect(store1.getState().pendingProposal?.previewDoc.meta.name).toBe("SavedName");

  store1.acceptProposal();
  await store1.flush();
  expect(store1.doc.nets.some((n) => n.id === "N1")).toBe(true);
  expect(store1.getState().pendingProposal).toBeNull();

  // 2. Server-closed draft on failed Accept: rollback must NOT restore closed draft
  const store2 = createStudioStore(baseProject, async () => {
    store2.receiveDraftEvent({
      kind: "closed",
      draftId: started.draftId,
      reason: "invalidated",
      error: "Board changed on disk",
    });
    return { ok: false, code: "stale-revision", error: "Board changed on disk" };
  });
  store2.receiveDraftReview(sub.review);
  store2.acceptProposal();
  await store2.flush();
  expect(store2.getState().draftReview).toBeNull();
  expect(store2.getState().pendingProposal).toBeNull();
  expect(store2.getState().liveDraft).toBeNull();
  expect(store2.getState().error).toContain("Board changed on disk");
});

test("late started/rebound cannot rewind versions, rebound enforces baseRevision, and stale DRC cannot overwrite frozen review", async () => {
  const { createDesignDraftManager } = await import("../src/bun/design-draft.ts");
  const baseProject: ProjectStatePayload = {
    conversationId: "conv-guard",
    document: createEmptyBoard("Guard"),
    projectDir: null,
    dirty: false,
    readOnly: false,
  };
  type DraftEvent = Parameters<ReturnType<typeof createStudioStore>["receiveDraftEvent"]>[0];
  const events: DraftEvent[] = [];
  const drafts = createDesignDraftManager({ onEvent: (e) => events.push(e) });
  const started = drafts.beginDraft({ sessionId: "s1", turnId: "t1", project: baseProject });
  if (!started.ok) {
    throw new Error(started.error);
  }
  await drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "set-meta", meta: { author: "v1" } }],
  });
  await drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "set-meta", meta: { author: "v2" } }],
  });
  const startedEv = events.find(
    (e): e is Extract<DraftEvent, { kind: "started" }> => e.kind === "started",
  )!;
  const previewV1 = events.find(
    (e): e is Extract<DraftEvent, { kind: "preview" }> =>
      e.kind === "preview" && e.preview.previewVersion === 1,
  )!;
  const previewV2 = events.find(
    (e): e is Extract<DraftEvent, { kind: "preview" }> =>
      e.kind === "preview" && e.preview.previewVersion === 2,
  )!;

  const store = createStudioStore(baseProject);
  store.receiveDraftEvent(previewV2);
  // Late started (v0) cannot rewind v2
  store.receiveDraftEvent(startedEv);
  expect(store.getState().liveDraft?.previewVersion).toBe(2);

  // Late rebound with older version (v1) cannot rewind v2
  store.receiveDraftEvent({ kind: "rebound", preview: previewV1.preview });
  expect(store.getState().liveDraft?.previewVersion).toBe(2);

  // Rebound with stale baseRevision is rejected
  store.receiveDraftEvent({
    kind: "rebound",
    preview: { ...previewV2.preview, previewVersion: 3, baseRevision: 99 },
  });
  expect(store.getState().liveDraft?.previewVersion).toBe(2);

  // Frozen review rejects stale DRC event at same previewVersion and rejects working rebound
  const sub = await drafts.submit({ draftId: started.draftId });
  if (!sub.ok) {
    throw new Error(sub.error);
  }
  const frozenEv = events.find((e) => e.kind === "frozen")!;
  store.receiveDraftEvent(frozenEv);
  const beforeFrozenDrc = store.getState().liveDraft?.drc;
  const bogusReport = { ...runDrc(baseProject.document), errors: 77 };
  store.receiveDraftEvent({
    kind: "drc",
    draftId: started.draftId,
    previewVersion: sub.review.previewVersion,
    report: bogusReport,
  });
  expect(store.getState().liveDraft?.drc).toBe(beforeFrozenDrc);

  store.receiveDraftEvent({
    kind: "rebound",
    preview: { ...previewV2.preview, previewVersion: 3 },
  });
  expect(store.getState().draftReview?.reviewId).toBe(sub.review.reviewId);
});

test("rotate and flip commands do nothing while draft or review is active", async () => {
  const { commands, studio: globalStudio } = await import("../src/mainview/store.ts");
  const { runCommand } = await import("../src/mainview/studio/shell-store.ts");
  const prev = globalStudio.getState();
  try {
    const dial = createDialReferenceBoard();
    globalStudio.replace({ ...project(), document: dial });
    const part = dial.components[0]!;
    globalStudio.update({ selection: [part.id] });
    const proposal = computeProposalDiff(dial, {
      baseRevision: dial.revision,
      ops: [{ op: "set-meta", meta: { author: "reviewing" } }],
    });
    globalStudio.propose(proposal);
    commands["component.rotate"]?.();
    commands["component.flip"]?.();
    runCommand("component.rotate");
    runCommand("component.flip");
    expect(globalStudio.doc.revision).toBe(dial.revision);
    expect(globalStudio.getState().error).toBe("");
  } finally {
    globalStudio.replace(prev.project);
    globalStudio.update(prev);
  }
});

test("selecting a fab profile switches layers and rules in one undoable edit", () => {
  const store = createStudioStore();
  const original = store.doc;
  store.profile("pcbway-4l-std");
  expect(store.doc).toMatchObject({
    stackup: { layers: 4 },
    rules: { profileId: "pcbway-4l-std" },
    meta: { fabProfileId: "pcbway-4l-std" },
  });
  store.undo();
  expect(store.doc.stackup).toEqual(original.stackup);
  expect(store.doc.rules).toEqual(original.rules);
  store.redo();
  store.update({ activeLayer: "In1.Cu" });
  store.profile("generic-2l");
  expect(store.doc.stackup.layers).toBe(2);
  expect(store.getState().activeLayer).toBe("F.Cu");
});
