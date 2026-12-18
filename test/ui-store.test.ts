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
  createStarterTemplate,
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
    agentLocked: false,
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
test("discarding reviewed workspace edits restores selection even if the agent removed the part", () => {
  const original = { ...project(), document: createDialReferenceBoard() };
  const store = createStudioStore(original);
  store.update({ selection: ["H1"] });
  store.receiveProject({ ...original, agentLocked: true });
  const { previewDoc } = computeProposalDiff(original.document, {
    baseRevision: original.document.revision,
    ops: [{ op: "remove-mounting-hole", id: "H1" }],
  });
  store.receiveProject({ ...original, document: previewDoc });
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
test("agent-locked and read-only projects block edits", () => {
  for (const flags of [{ readOnly: true }, { agentLocked: true }]) {
    const store = createStudioStore({ ...project(), ...flags });
    store.edit([rename]);
    expect(store.doc.revision).toBe(0);
  }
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
test("CLI loop hot reload reviews all agent revisions together without double-applying them", () => {
  const original = project();
  const store = createStudioStore(original);
  store.receiveProject({ ...original, agentLocked: true });
  const changed = computeProposalDiff(original.document, {
    baseRevision: 0,
    ops: [rename],
  }).previewDoc;
  store.receiveProject({ ...original, document: changed, agentLocked: true });
  const updated = computeProposalDiff(changed, {
    baseRevision: 1,
    ops: [{ op: "set-stackup", stackup: { layers: 4 } }],
  }).previewDoc;
  store.receiveProject({ ...original, document: updated });
  expect(store.getState().pendingProposal?.previewDoc.meta.name).toBe("Wave");
  store.acceptProposal();
  expect(store.doc.revision).toBe(2);
  store.undo();
  expect(store.doc.meta.name).toBe("Untitled");
  expect(store.doc.stackup.layers).toBe(2);
  store.redo();
  expect(store.doc.meta.name).toBe("Wave");
});
test("workspace review ignores reordered pin assignments alongside a real edit", () => {
  const original = { ...project(), document: createStarterTemplate("pico-proto") };
  const store = createStudioStore(original);
  store.receiveProject({ ...original, agentLocked: true });
  const document = structuredClone(original.document);
  document.revision += 1;
  const grid = document.components.find((part) => part.ref === "P1")!;
  grid.pinNets = Object.fromEntries(Object.entries(grid.pinNets).toReversed());
  document.meta.name = "Renamed";
  store.receiveProject({ ...original, document });
  expect(store.getState().pendingProposal?.movedIds).toEqual([]);
  expect(store.getState().pendingProposal?.previewDoc.meta.name).toBe("Renamed");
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
