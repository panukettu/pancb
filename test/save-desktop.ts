import { mock } from "bun:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import { loadProject } from "../src/bun/project.ts";
import { computeProposalDiff } from "../src/shared/model/index.ts";
import type { AppRPC } from "../src/shared/rpc.ts";
import type { CloseChoice } from "../src/types.ts";

interface ClosePrompt {
  buttons: string[];
  detail: string;
}

type Requests = AppRPC["bun"]["requests"];
type Handlers = {
  [K in keyof Requests]: (params: Requests[K]["params"]) => Requests[K]["response"];
};
interface Connection {
  handlers: { requests: Handlers };
}

const root = process.env["PANCB_CHECK_OUTPUT"] ?? "";
assert(root && process.env["PANCB_APP_CHECK"] === "1");
const folder = join(root, "Power v1.2");
const panels: string[] = [];
let choice: CloseChoice = "save";
let destination: string | null = null;
let editing = false;
let open: string | null = null;
let request: Handlers;

mock.module("electrobun/main", () => ({
  default: {},
  ApplicationMenu: { setApplicationMenu() {}, on() {} },
  BrowserWindow: class {
    webview = { on() {} };
  },
  BrowserView: {
    defineRPC({ handlers }: Connection) {
      request = handlers.requests;
      return { send: { projectChanged: studio.receiveProject, drcResult: studio.receiveDrc } };
    },
  },
  PATHS: { VIEWS_FOLDER: root },
  Updater: {},
  Utils: {
    paths: { userData: root },
    showMessageBox: ({ buttons, detail }: ClosePrompt) => {
      assert.deepEqual(buttons, ["Save", "Don't Save", "Cancel"]);
      assert.equal(detail, studio.doc.meta.name);
      return { response: ["save", "discard", "cancel"].indexOf(choice) };
    },
    openFileDialog: () => {
      panels.push("Open");
      return open ? [open] : [];
    },
  },
}));
mock.module("../src/bun/save-panel.ts", () => ({
  pickProjectSavePath: async (name: string) => {
    assert.equal(name, studio.doc.meta.name);
    panels.push("Save");
    if (editing) {
      editing = false;
      studio.edit([{ op: "set-meta", meta: { revisionLabel: "B" } }]);
      await studio.flush();
    }
    return destination;
  },
}));
mock.module("../src/mainview/rpc.ts", () => ({
  rpc: {
    get request() {
      return request;
    },
  },
}));
const { activeDocument, commands, prepareClose, save, studio } =
  await import("../src/mainview/store.ts");
await import("../src/bun/index.ts");
studio.attach(async ({ patch, draftId }) => request.applyPatch({ patch, draftId }));

async function command(action: string) {
  commands[action]?.();
  await Bun.sleep(0);
}

async function initialHandoff() {
  const close = prepareClose();
  const project = await request.getProject(undefined);
  studio.receiveProject(structuredClone(project));
  assert.equal(await close, true);
  const stale = prepareClose();
  const document = { ...project.document, revision: project.document.revision + 1 };
  studio.receiveProject({ ...project, document });
  assert.equal(await stale, false);
}

async function newBoard() {
  await command("file.new");
  assert.deepEqual(panels, []);
  assert.equal(studio.doc.meta.name, "Untitled");
  assert.equal(studio.getState().project.projectDir, null);
  assert(studio.edit([{ op: "set-stackup", stackup: { layers: 4 } }]));
  await studio.flush();
}

async function cancelled() {
  destination = null;
  const before = studio.getState();
  await command("file.open");
  assert.deepEqual(panels.splice(0), ["Save"]);
  assert.equal(studio.getState().error, "");
  assert.equal(studio.getState().project, before.project);
  assert.equal(studio.getState().undoStack, before.undoStack);
  choice = "cancel";
  assert.equal(await prepareClose(), false);
  choice = "save";
  destination = root;
  assert.equal(await prepareClose(), false);
  assert.match(studio.getState().error, /exist/i);
  assert.equal(studio.getState().project, before.project);
  assert.deepEqual(panels.splice(0), ["Save"]);
}

async function changedDuringSave() {
  editing = true;
  destination = folder;
  await Promise.all([save(), save()]);
  assert.deepEqual(panels.splice(0), ["Save"]);
  assert(studio.getState().project.dirty);
  assert.equal(studio.doc.meta.revisionLabel, "B");
  assert.equal(studio.getState().project.projectDir, null);
  studio.undo();
  await studio.flush();
}

async function failedEdit() {
  studio.attach(async () => ({ ok: false, code: "locked", error: "Edit refused" }));
  assert(studio.edit([{ op: "set-meta", meta: { revisionLabel: "B" } }]));
  await save();
  assert.equal(studio.getState().error, "Edit refused");
  assert(studio.edit([{ op: "set-meta", meta: { revisionLabel: "C" } }]));
  assert.equal(await prepareClose(), false);
  assert.equal(studio.getState().error, "Edit refused");
  assert.deepEqual(panels, []);
  assert(studio.getState().project.dirty);
  studio.attach(async ({ patch, draftId }) => request.applyPatch({ patch, draftId }));
}

async function saved() {
  const key = studio.getState().panProjectKey;
  destination = folder;
  studio.propose(
    computeProposalDiff(studio.doc, {
      baseRevision: studio.doc.revision,
      ops: [{ op: "set-meta", meta: { revisionLabel: "Preview" } }],
    }),
  );
  assert(await prepareClose());
  const visible = activeDocument(studio.getState());
  assert.equal(visible.meta.name, "Power v1.2");
  assert.equal(visible.meta.revisionLabel, "Preview");
  assert.notEqual(studio.doc.meta.revisionLabel, "Preview");
  assert.equal(studio.getState().project.projectDir, folder);
  assert.equal(studio.doc.meta.name, "Power v1.2");
  assert.equal(studio.getState().panProjectKey, key);
  assert.equal(studio.getState().error, "");
  assert.match(studio.getState().notice, /Saved.*Power v1\.2/);
  studio.discardProposal();
  studio.undo();
  await studio.flush();
  assert.equal(studio.doc.stackup.layers, 2);
  assert.equal(studio.doc.meta.name, "Power v1.2");
  studio.redo();
  await save();
  assert.deepEqual(panels.splice(0), ["Save"]);
  assert.deepEqual(loadProject(folder).document, studio.doc);
  assert(studio.edit([{ op: "set-meta", meta: { author: "Designer" } }]));
  await studio.flush();
  studio.undo();
  await studio.flush();
  assert.equal(studio.doc.meta.author, undefined);
  assert(studio.getState().redoStack);
  assert.deepEqual(loadProject(folder).document, studio.doc);
}

async function reopened() {
  await newBoard();
  choice = "discard";
  await command("file.open");
  assert(studio.getState().project.dirty);
  open = folder;
  choice = "save";
  destination = join(root, "Before opening");
  await command("file.open");
  assert.deepEqual(panels.splice(0), ["Open", "Save", "Open"]);
  const saved = loadProject(destination);
  assert(!("unsupportedLayout" in saved));
  assert.equal(saved.document.meta.name, "Before opening");
  assert.equal(studio.doc.stackup.layers, 4);
  assert.equal(studio.getState().project.projectDir, folder);
  assert.equal(studio.getState().project.dirty, false);
  await command("file.new");
}

await initialHandoff();
await newBoard();
await changedDuringSave();
await cancelled();
await failedEdit();
await saved();
await reopened();
