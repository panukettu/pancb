import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import { createDesignDraftManager, type DraftEvent } from "../src/bun/design-draft.ts";
import { activeDocument, createStudioStore } from "../src/mainview/store.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import {
  applyBoardPatch,
  computeProposalDiff,
  createDialReferenceBoard,
  createEmptyBoard,
  deriveBoardOps,
  deriveBoardPatch,
  rectContour,
  sameBoardContent,
  type StarterChoice,
} from "../src/shared/model/index.ts";
import type { BoardDocument, BoardOp, CopperZone } from "../src/types.ts";

const root = mkdtempSync(join(tmpdir(), "pancb-draft-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function applyAll(doc: BoardDocument, ops: BoardOp[]): BoardDocument {
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.document;
}

async function createDesktop(templateId: StarterChoice) {
  let store: ReturnType<typeof createStudioStore> | undefined;
  const controller = createAppController({
    configDir: join(root, `config-${crypto.randomUUID()}`),
    send: {
      projectChanged: (project) => {
        const copy = wire(project);
        queueMicrotask(() => store?.receiveProject(copy));
      },
    },
  });
  controller.newProject({ name: "DraftTest", templateId });
  await Bun.sleep(1);
  store = createStudioStore(wire(controller.getProject()), async ({ patch }) =>
    wire(controller.applyPatch(wire({ ...patch, source: "script" }))),
  );
  const settle = async () => {
    await store?.flush();
    await Bun.sleep(1);
  };
  return { store, controller, settle };
}

test("deriveBoardOps handles removals, optional field deletions, locks, anchored art, and filled zones over JSON wire", () => {
  const base0 = createDialReferenceBoard();
  const sw1 = base0.components.find((c) => c.ref === "SW1");
  const sw2 = base0.components.find((c) => c.ref === "SW2");
  const sw3 = base0.components.find((c) => c.ref === "SW3");
  const dial0 = base0.components.find((c) => c.ref === "SW_ENC1");
  if (!sw1 || !sw2 || !sw3 || !dial0) {
    throw new Error("Missing reference components");
  }
  const base = applyAll(base0, [
    { op: "set-meta", meta: { author: "Alice" } },
    {
      op: "upsert-net",
      net: { id: "NET_OPT", name: "OPT", netClass: "signal", minWidthMm: 0.35 },
    },
    { op: "update-component", id: sw1.id, patch: { locked: true } },
    { op: "update-component", id: sw3.id, patch: { sourcing: { mpn: "OLD-MPN" } } },
    { op: "update-art", id: base0.art[0]?.id ?? "", patch: { locked: true } },
    {
      op: "update-mounting-hole",
      id: base0.board.mountingHoles[0]?.id ?? "",
      patch: { viaStitchCount: 6 },
    },
  ]);

  const untouchedLocked = base.components.find((c) => c.id === sw1.id);
  const removedComp = base.components.find((c) => c.id === sw2.id);
  const optionalClearedComp = base.components.find((c) => c.id === sw3.id);
  const dial = base.components.find((c) => c.id === dial0.id);
  if (!untouchedLocked || !removedComp || !optionalClearedComp || !dial) {
    throw new Error("Missing reference components");
  }

  const filledZone: CopperZone = {
    id: "zone-gnd-fill",
    netId: "GND",
    layer: "B.Cu",
    priority: 1,
    clearanceMm: 0.2,
    thermalStyle: "relief",
    thermalGapMm: 0.25,
    thermalSpokeMm: 0.3,
    fillStyle: "solid",
    removeIslands: true,
    outline: [
      { x: 2, y: 2 },
      { x: 30, y: 2 },
      { x: 30, y: 20 },
      { x: 2, y: 20 },
    ],
    filledPolygons: [
      [
        { x: 3, y: 3 },
        { x: 29, y: 3 },
        { x: 29, y: 19 },
        { x: 3, y: 19 },
      ],
    ],
  };

  let target = applyAll(base, [
    { op: "set-meta", meta: { author: "" } },
    { op: "upsert-net", net: { id: "NET_OPT", name: "OPT", netClass: "signal" } },
    { op: "update-art", id: base.art[0]?.id ?? "", patch: { locked: false } },
    { op: "remove-component", id: removedComp.id },
    { op: "update-component", id: optionalClearedComp.id, patch: { sourcing: undefined } },
    { op: "update-component", id: dial.id, patch: { x: dial.x + 2, y: dial.y - 1 } },
    {
      op: "update-mounting-hole",
      id: base.board.mountingHoles[0]?.id ?? "",
      patch: { viaStitchCount: undefined },
    },
    { op: "upsert-zone", zone: filledZone },
    {
      op: "add-track",
      track: {
        id: "tmp-track",
        netId: "GND",
        layer: "F.Cu",
        widthMm: 0.25,
        kind: "line",
        start: { x: 4, y: 4 },
        end: { x: 10, y: 4 },
      },
    },
  ]);
  // Abandon temporary track and clear optional art.locked key completely
  target = applyAll(target, [{ op: "remove-track", id: "tmp-track" }]);
  target = {
    ...target,
    art: target.art.map((item, idx) => {
      if (idx !== 0) {
        return item;
      }
      const { locked: _, ...withoutLocked } = item;
      return withoutLocked;
    }),
  };

  const patch = wire(deriveBoardPatch(base, target, { source: "pan", label: "Derived" }));
  expect(patch.baseRevision).toBe(base.revision);
  expect(patch.ops.some((op) => "track" in op && op.track.id === "tmp-track")).toBe(false);

  const replayed = computeProposalDiff(base, patch);
  expect(sameBoardContent(replayed.previewDoc, target)).toBe(true);
  expect(replayed.previewDoc.revision).toBe(base.revision + 1);
  expect(replayed.previewDoc.meta.author).toBeUndefined();
  expect(replayed.previewDoc.components.find((c) => c.id === removedComp.id)).toBeUndefined();
  expect(
    replayed.previewDoc.components.find((c) => c.id === optionalClearedComp.id)?.sourcing,
  ).toBeUndefined();
  expect(
    replayed.previewDoc.routes.zones.find((z) => z.id === filledZone.id)?.filledPolygons,
  ).toEqual(filledZone.filledPolygons);
  expect(deriveBoardOps(base, base)).toEqual([]);

  // Removing a middle item does not disturb untouched locked siblings
  const middleRemoved = applyAll(base, [{ op: "remove-component", id: removedComp.id }]);
  expect(deriveBoardOps(base, middleRemoved)).toEqual([
    { op: "remove-component", id: removedComp.id },
  ]);

  // Moving SW_ENC1 with unlocked anchored art emits only update-component without tearing down locked SW1
  const unlockedDialBase = applyAll(base, [
    { op: "update-art", id: base.art[0]?.id ?? "", patch: { locked: false } },
  ]);
  const movedDial = applyAll(unlockedDialBase, [
    { op: "update-component", id: dial.id, patch: { x: dial.x + 1.5, y: dial.y - 0.5 } },
  ]);
  const movedDialOps = deriveBoardOps(unlockedDialBase, movedDial);
  expect(movedDialOps).toEqual([
    { op: "update-component", id: dial.id, patch: { x: dial.x + 1.5, y: dial.y - 0.5 } },
  ]);
  expect(
    sameBoardContent(
      computeProposalDiff(unlockedDialBase, {
        baseRevision: unlockedDialBase.revision,
        ops: movedDialOps,
      }).previewDoc,
      movedDial,
    ),
  ).toBe(true);
});

test("draft lifecycle: multi-batch edits, freeze replay proof, Discard, Accept via store/controller, and single Undo/Redo", async () => {
  const { store, controller, settle } = await createDesktop("pico-proto");
  try {
    const initialDoc = structuredClone(controller.getProject().document);
    const initialRevision = initialDoc.revision;
    const firstPart = initialDoc.components[0];
    if (!firstPart) {
      throw new Error("Expected starter component");
    }
    store.update({ selection: [firstPart.id] });

    const events: DraftEvent[] = [];
    const drafts = createDesignDraftManager({ onEvent: (e) => events.push(e) });

    const started = drafts.beginDraft({
      sessionId: "sess-1",
      turnId: "turn-1",
      project: controller.getProject(),
    });
    expect(started.ok).toBe(true);
    if (!started.ok) {
      throw new Error(started.error);
    }
    expect(started.preview.previewVersion).toBe(0);
    expect(started.preview.baseRevision).toBe(initialRevision);

    // Batch 1: add net + temporary track
    const b1 = await drafts.applyBatch({
      draftId: started.draftId,
      expectedVersion: 0,
      ops: [
        { op: "upsert-net", net: { id: "NET_DRAFT", name: "DRAFT_SIG", netClass: "signal" } },
        {
          op: "add-track",
          track: {
            id: "abandoned-trk",
            netId: "NET_DRAFT",
            layer: "F.Cu",
            widthMm: 0.25,
            kind: "line",
            start: { x: 5, y: 5 },
            end: { x: 12, y: 5 },
          },
        },
      ],
    });
    expect(b1.ok).toBe(true);
    if (!b1.ok) {
      throw new Error(b1.error);
    }
    expect(b1.previewVersion).toBe(1);

    // Batch 2: remove abandoned track, add final track + label
    const b2 = await drafts.applyBatch({
      draftId: started.draftId,
      expectedVersion: 1,
      ops: [
        { op: "remove-track", id: "abandoned-trk" },
        {
          op: "add-track",
          track: {
            id: "kept-trk",
            netId: "NET_DRAFT",
            layer: "B.Cu",
            widthMm: 0.3,
            kind: "line",
            start: { x: 5, y: 8 },
            end: { x: 18, y: 8 },
          },
        },
        {
          op: "add-art",
          art: {
            id: "lbl-1",
            finishRecipe: "silkscreen",
            side: "top",
            geometry: {
              kind: "text",
              text: "DRAFT",
              x: 10,
              y: 10,
              fontSizeMm: 1.2,
              rotDeg: 0,
            },
          },
        },
      ],
    });
    expect(b2.ok).toBe(true);
    if (!b2.ok) {
      throw new Error(b2.error);
    }
    expect(b2.previewVersion).toBe(2);

    // Live committed board and store remained completely untouched
    expect(controller.getProject().document).toEqual(initialDoc);
    expect(store.doc).toEqual(initialDoc);

    // Freeze on submission
    const submitted = await drafts.submit({
      draftId: started.draftId,
      expectedVersion: 2,
      label: "Add draft signal",
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) {
      throw new Error(submitted.error);
    }
    const { review } = submitted;
    expect(review.proposal.patch.baseRevision).toBe(initialRevision);
    expect(
      review.proposal.patch.ops.some((op) => "track" in op && op.track.id === "abandoned-trk"),
    ).toBe(false);
    expect(sameBoardContent(review.proposal.previewDoc, b2.document)).toBe(true);

    // Mutations after freeze are rejected
    const afterFreeze = await drafts.applyBatch({
      draftId: started.draftId,
      ops: [{ op: "set-meta", meta: { author: "late" } }],
    });
    expect(afterFreeze).toMatchObject({ ok: false, code: "frozen" });

    // Discard path leaves board untouched and restores selection
    store.propose(wire(review.proposal));
    expect(sameBoardContent(activeDocument(store.getState()), b2.document)).toBe(true);
    store.discardProposal();
    expect(drafts.discard(started.draftId)).toBe(true);
    expect(store.doc).toEqual(initialDoc);
    expect(controller.getProject().document).toEqual(initialDoc);
    expect(store.getState().selection).toEqual([firstPart.id]);
    expect(store.getState().undoStack).toBeNull();

    // Second draft -> submit -> Accept via real store + controller -> single Undo -> Redo
    const started2 = drafts.beginDraft({
      sessionId: "sess-1",
      turnId: "turn-2",
      project: controller.getProject(),
    });
    if (!started2.ok) {
      throw new Error(started2.error);
    }
    const edit2 = await drafts.applyBatch({
      draftId: started2.draftId,
      ops: [
        { op: "upsert-net", net: { id: "NET_ACCEPT", name: "ACCEPT", netClass: "signal" } },
        {
          op: "add-track",
          track: {
            id: "accept-trk",
            netId: "NET_ACCEPT",
            layer: "F.Cu",
            widthMm: 0.25,
            kind: "line",
            start: { x: 4, y: 4 },
            end: { x: 14, y: 4 },
          },
        },
      ],
    });
    if (!edit2.ok) {
      throw new Error(edit2.error);
    }
    const sub2 = await drafts.submit({ draftId: started2.draftId, label: "Accept test" });
    if (!sub2.ok) {
      throw new Error(sub2.error);
    }

    const verified = drafts.verifyForAcceptance(started2.draftId, controller.getProject());
    expect(verified.ok).toBe(true);
    store.propose(wire(sub2.review.proposal));
    store.acceptProposal();
    await settle();
    expect(drafts.completeAccepted(started2.draftId)).toBe(true);

    expect(store.doc.revision).toBe(initialRevision + 1);
    expect(sameBoardContent(store.doc, sub2.review.proposal.previewDoc)).toBe(true);
    expect(
      sameBoardContent(controller.getProject().document, sub2.review.proposal.previewDoc),
    ).toBe(true);

    // One undo reverses the entire accepted proposal
    store.undo();
    await settle();
    expect(sameBoardContent(store.doc, initialDoc)).toBe(true);
    expect(sameBoardContent(controller.getProject().document, initialDoc)).toBe(true);

    // One redo reapplies it
    store.redo();
    await settle();
    expect(sameBoardContent(store.doc, sub2.review.proposal.previewDoc)).toBe(true);
    expect(
      sameBoardContent(controller.getProject().document, sub2.review.proposal.previewDoc),
    ).toBe(true);
    expect(events.some((e) => e.kind === "frozen")).toBe(true);
  } finally {
    controller.close();
  }
});

test("failed batch rolls back atomically and preserves prior previewVersion and working document", async () => {
  const base = createEmptyBoard("Atomic");
  const drafts = createDesignDraftManager();
  const started = drafts.beginDraft({
    sessionId: "s1",
    turnId: "t1",
    project: {
      conversationId: "c1",
      projectDir: null,
      document: base,
      dirty: false,
      readOnly: false,
    },
  });
  if (!started.ok) {
    throw new Error(started.error);
  }

  const good = await drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "set-meta", meta: { author: "kept" } }],
  });
  expect(good).toMatchObject({ ok: true, previewVersion: 1 });

  // Batch with valid first op and invalid second op (missing component)
  const failed = await drafts.applyBatch({
    draftId: started.draftId,
    expectedVersion: 1,
    ops: [
      { op: "set-meta", meta: { author: "should-not-stick" } },
      { op: "remove-component", id: "does-not-exist" },
    ],
  });
  expect(failed).toMatchObject({ ok: false, code: "not-found", previewVersion: 1 });
  expect(drafts.getSnapshot()?.previewVersion).toBe(1);
  expect(drafts.getSnapshot()?.document.meta.author).toBe("kept");

  // Subsequent valid batch continues cleanly from version 1 -> 2
  const next = await drafts.applyBatch({
    draftId: started.draftId,
    expectedVersion: 1,
    ops: [{ op: "set-outline", outline: rectContour(0, 0, 50, 30) }],
  });
  expect(next).toMatchObject({ ok: true, previewVersion: 2 });
});

test("write races serialize, stale versions fail, mid-call cancellation drops late results, and stale DRC is ignored", async () => {
  const base = createEmptyBoard("Races");
  const drafts = createDesignDraftManager();
  const project = {
    conversationId: "c1",
    projectDir: null,
    document: base,
    dirty: false,
    readOnly: false,
  };
  const started = drafts.beginDraft({ sessionId: "s1", turnId: "t1", project });
  if (!started.ok) {
    throw new Error(started.error);
  }

  // Launch two concurrent writes targeting expectedVersion 0
  let releaseFirst: (() => void) | undefined;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const p1 = drafts.runMutation({
    draftId: started.draftId,
    expectedVersion: 0,
    prepare: async () => {
      await firstGate;
      return [{ op: "set-meta", meta: { author: "first" } }];
    },
  });
  const p2Stale = drafts.applyBatch({
    draftId: started.draftId,
    expectedVersion: 0,
    ops: [{ op: "set-meta", meta: { author: "stale-second" } }],
  });
  const p3Ordered = drafts.applyBatch({
    draftId: started.draftId,
    expectedVersion: 1,
    ops: [{ op: "set-meta", meta: { revisionLabel: "v2" } }],
  });

  releaseFirst?.();
  const [r1, r2, r3] = await Promise.all([p1, p2Stale, p3Ordered]);
  expect(r1).toMatchObject({ ok: true, previewVersion: 1 });
  expect(r2).toMatchObject({ ok: false, code: "stale-version", previewVersion: 1 });
  expect(r3).toMatchObject({ ok: true, previewVersion: 2 });
  expect(drafts.getSnapshot()?.document.meta).toMatchObject({
    author: "first",
    revisionLabel: "v2",
  });

  // Stale DRC report for version 1 is dropped; matching report for version 2 attaches
  const snap = drafts.getSnapshot();
  if (!snap) {
    throw new Error("Expected snapshot");
  }
  expect(snap.drc).toEqual({ status: "pending", previewVersion: 2 });
  const report = runDrc(snap.document);
  expect(drafts.recordDrcResult(started.draftId, 1, report)).toBe(false);
  expect(drafts.getSnapshot()?.drc).toEqual({ status: "pending", previewVersion: 2 });
  expect(drafts.recordDrcResult(started.draftId, 2, report)).toBe(true);
  expect(drafts.getSnapshot()?.drc).toMatchObject({ status: "ready", previewVersion: 2 });

  // Mid-call cancellation aborts signal, rejects queued call, and drops late resolved ops
  let observedAbort = false;
  let releaseSlow: (() => void) | undefined;
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });

  const slow = drafts.runMutation({
    draftId: started.draftId,
    prepare: async ({ signal }) => {
      signal.addEventListener("abort", () => {
        observedAbort = true;
      });
      await slowGate;
      return [{ op: "set-meta", meta: { author: "late-write" } }];
    },
  });
  const queued = drafts.applyBatch({
    draftId: started.draftId,
    ops: [{ op: "set-meta", meta: { author: "queued-write" } }],
  });

  await Bun.sleep(1);
  const cancelled = drafts.cancelTurn("t1");
  expect(cancelled).toMatchObject({ dropped: true, draftId: started.draftId });
  expect(observedAbort).toBe(true);

  const queuedResult = await queued;
  expect(queuedResult).toMatchObject({ ok: false, code: "cancelled" });

  releaseSlow?.();
  const slowResult = await slow;
  expect(slowResult).toMatchObject({ ok: false, code: "cancelled" });
  expect(drafts.getSnapshot()).toBeNull();
  expect(drafts.recordDrcResult(started.draftId, 2, report)).toBe(false);
});

test("endTurn drops unsubmitted working draft but preserves frozen review; cancelTurn also preserves frozen review", async () => {
  const base = createEmptyBoard("Turns");
  const project = {
    conversationId: "c1",
    projectDir: null,
    document: base,
    dirty: false,
    readOnly: false,
  };
  const drafts = createDesignDraftManager();

  // Unsubmitted working draft is dropped on endTurn
  const d1 = drafts.beginDraft({ sessionId: "s1", turnId: "t1", project });
  if (!d1.ok) {
    throw new Error(d1.error);
  }
  expect(drafts.endTurn("t1")).toMatchObject({ dropped: true, draftId: d1.draftId });
  expect(drafts.getSnapshot()).toBeNull();

  // Frozen review survives both endTurn and cancelTurn
  const d2 = drafts.beginDraft({ sessionId: "s1", turnId: "t2", project });
  if (!d2.ok) {
    throw new Error(d2.error);
  }
  await drafts.applyBatch({
    draftId: d2.draftId,
    ops: [{ op: "set-meta", meta: { author: "frozen" } }],
  });
  const sub = await drafts.submit({ draftId: d2.draftId });
  expect(sub.ok).toBe(true);
  expect(drafts.endTurn("t2")).toMatchObject({ dropped: false, phase: "review" });
  expect(drafts.cancelTurn("t2")).toMatchObject({ dropped: false, phase: "review" });
  expect(drafts.getReview()?.draftId).toBe(d2.draftId);
});

test("project changes invalidate working and review drafts; first-save rename reconciles; replay mismatch invalidates", async () => {
  const controller = createAppController({ configDir: join(root, `cfg-${crypto.randomUUID()}`) });
  try {
    controller.newProject({ name: "Unsaved", templateId: "empty" });
    const drafts = createDesignDraftManager();

    // 1. Working draft invalidated by external/manual board edit
    const d1 = drafts.beginDraft({
      sessionId: "s1",
      turnId: "t1",
      project: controller.getProject(),
    });
    if (!d1.ok) {
      throw new Error(d1.error);
    }
    controller.applyPatch({ baseRevision: 0, ops: [{ op: "set-meta", meta: { author: "user" } }] });
    expect(drafts.syncProject(controller.getProject())).toMatchObject({
      status: "invalidated",
      draftId: d1.draftId,
    });
    expect(drafts.getSnapshot()).toBeNull();

    // 2. First save of unsaved board reconciles frozen review and accepts cleanly
    controller.newProject({ name: "Unsaved", templateId: "empty" });
    const d2 = drafts.beginDraft({
      sessionId: "s1",
      turnId: "t2",
      project: controller.getProject(),
    });
    if (!d2.ok) {
      throw new Error(d2.error);
    }
    await drafts.applyBatch({
      draftId: d2.draftId,
      ops: [{ op: "upsert-net", net: { id: "N1", name: "SIG", netClass: "signal" } }],
    });
    const sub2 = await drafts.submit({ draftId: d2.draftId });
    expect(sub2.ok).toBe(true);

    const savedDir = join(root, `FirstSave-${crypto.randomUUID()}`);
    expect(controller.saveProject(savedDir).ok).toBe(true);
    const savedName = controller.getProject().document.meta.name;

    const synced = drafts.syncProject(controller.getProject());
    expect(synced).toMatchObject({ status: "rebound", draftId: d2.draftId });
    expect(drafts.getReview()?.proposal.previewDoc.meta.name).toBe(savedName);

    const accepted = await drafts.accept(d2.draftId, controller.getProject(), (patch) =>
      controller.applyPatch({ ...patch, source: "script" }),
    );
    expect(accepted.ok).toBe(true);
    expect(controller.getProject().document.meta.name).toBe(savedName);
    expect(controller.getProject().document.nets.some((n) => n.id === "N1")).toBe(true);

    // 3. Project switch invalidates a frozen review
    const d3 = drafts.beginDraft({
      sessionId: "s1",
      turnId: "t3",
      project: controller.getProject(),
    });
    if (!d3.ok) {
      throw new Error(d3.error);
    }
    await drafts.applyBatch({
      draftId: d3.draftId,
      ops: [{ op: "set-meta", meta: { author: "review" } }],
    });
    expect((await drafts.submit({ draftId: d3.draftId })).ok).toBe(true);
    controller.newProject({ name: "Other", templateId: "empty" });
    expect(drafts.verifyForAcceptance(d3.draftId, controller.getProject())).toMatchObject({
      ok: false,
      code: "invalidated",
    });
    expect(drafts.getReview()).toBeNull();

    // 4. Replay mismatch rejects submission and invalidates draft
    const faulty = createDesignDraftManager({
      deriveOps: () => [{ op: "set-meta", meta: { author: "wrong-replay" } }],
    });
    const d4 = faulty.beginDraft({
      sessionId: "s1",
      turnId: "t4",
      project: controller.getProject(),
    });
    if (!d4.ok) {
      throw new Error(d4.error);
    }
    await faulty.applyBatch({
      draftId: d4.draftId,
      ops: [{ op: "set-meta", meta: { author: "expected-author" } }],
    });
    const mismatch = await faulty.submit({ draftId: d4.draftId });
    expect(mismatch).toMatchObject({ ok: false, code: "replay-mismatch" });
    expect(faulty.getReview()).toBeNull();
    expect(faulty.getSnapshot()).toBeNull();

    // 5. Read-only project cannot start a draft
    const ro = drafts.beginDraft({
      sessionId: "s1",
      turnId: "t5",
      project: { ...controller.getProject(), readOnly: true, readOnlyReason: "Future schema" },
    });
    expect(ro).toMatchObject({ ok: false, code: "read-only" });
  } finally {
    controller.close();
  }
});

test("first-save rename during awaiting runMutation.prepare retains both changes and saved name; frozen review rejects stale DRC", async () => {
  const controller = createAppController({ configDir: join(root, `cfg-${crypto.randomUUID()}`) });
  try {
    controller.newProject({ name: "Unsaved", templateId: "empty" });
    const drafts = createDesignDraftManager();
    const started = drafts.beginDraft({
      sessionId: "s1",
      turnId: "t1",
      project: controller.getProject(),
    });
    if (!started.ok) {
      throw new Error(started.error);
    }

    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = drafts.runMutation({
      draftId: started.draftId,
      expectedVersion: 0,
      prepare: async () => {
        await gate;
        return [{ op: "upsert-net", net: { id: "NET_KEEP", name: "KEEP", netClass: "signal" } }];
      },
    });
    await Bun.sleep(1);

    const savedDir = join(root, `MidPrepare-${crypto.randomUUID()}`);
    expect(controller.saveProject(savedDir).ok).toBe(true);
    const savedName = controller.getProject().document.meta.name;
    expect(drafts.syncProject(controller.getProject())).toMatchObject({
      status: "rebound",
      draftId: started.draftId,
    });

    release?.();
    const mutated = await pending;
    expect(mutated.ok).toBe(true);
    if (!mutated.ok) {
      throw new Error(mutated.error);
    }
    expect(mutated.document.meta.name).toBe(savedName);
    expect(mutated.document.nets.some((n) => n.id === "NET_KEEP")).toBe(true);

    // Freeze review -> stale recordDrcResult at same previewVersion must be rejected
    const submitted = await drafts.submit({ draftId: started.draftId });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) {
      throw new Error(submitted.error);
    }
    expect(
      drafts.recordDrcResult(
        started.draftId,
        submitted.review.previewVersion,
        submitted.review.drcAfter,
      ),
    ).toBe(false);
  } finally {
    controller.close();
  }
});

test.each([false, true])("replay a move after unlocking anchored text (remove %s)", (remove) => {
  const base = createDialReferenceBoard();
  const id = base.components[0]!.id;
  base.art.push({
    id: "legend",
    anchorComponentId: id,
    side: "top",
    finishRecipe: "silkscreen",
    locked: true,
    geometry: { kind: "text", text: "VOL", x: 0, y: 0, rotDeg: 0, fontSizeMm: 1 },
  });
  const edits: BoardOp[] = [{ op: "update-art", id: "legend", patch: { locked: false } }];
  if (remove) edits.push({ op: "remove-art", id: "legend" });
  edits.push({ op: "update-component", id, patch: { x: 25, side: "bottom" } });
  const target = applyAll(base, edits);
  const replay = computeProposalDiff(base, wire(deriveBoardPatch(base, target)));
  expect(sameBoardContent(replay.previewDoc, target)).toBeTrue();
});
