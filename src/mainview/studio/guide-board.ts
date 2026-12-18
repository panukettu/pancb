import { getFabProfile, runDrc } from "../../shared/drc/index.ts";
import { blinkerSteps } from "../../shared/guides/blinker.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  serializeBoardDocument,
} from "../../shared/model/index.ts";
import type { BoardDocument, BoardOp, ProjectStatePayload } from "../../types.ts";
import { rpc } from "../rpc.ts";
import { prepareClose, studio, type StudioState } from "../store.ts";
import { requestCamera, updateShell } from "./shell-store.ts";

export function blocked(state: StudioState) {
  if (state.project.agentLocked) {
    return "Wait for Pan to finish editing.";
  }
  if (state.pendingProposal || state.reviewBase) {
    return "Finish the pending review first.";
  }
  return state.project.readOnly ? "This project is read-only." : "";
}

export function checkCurrent(doc: BoardDocument) {
  const reason = blocked(studio.getState());
  if (reason || studio.doc !== doc) {
    throw new Error(reason || "Board changed");
  }
}

const projectName = "Blinker";

function blankProject(): ProjectStatePayload {
  const document = createEmptyBoard(projectName);
  const { defaultFabProfile } = studio.getState().settings;
  document.meta.fabProfileId = defaultFabProfile;
  document.rules = getFabProfile(defaultFabProfile);
  document.stackup.layers = defaultFabProfile.includes("-4l-") ? 4 : 2;
  return { document, dirty: false, projectDir: null, agentLocked: false, readOnly: false };
}

function showBoard() {
  studio.update({
    activeTool: "select",
    viewMode: "2d",
    focus: null,
    activeLayer: "F.Cu",
    photoMode: false,
    selection: [],
    target: null,
  });
  updateShell({ placement: null, activeSide: "top", showAirwires: true });
  requestCamera("top");
}

async function prepareGuide(previous: BoardDocument, discard: boolean) {
  checkCurrent(previous);
  const { panProjectKey } = studio.getState();
  if (!(await prepareClose()) && (rpc || !discard)) {
    throw new Error("Start cancelled");
  }
  const current = studio.doc;
  checkCurrent(current);
  if (
    studio.getState().panProjectKey !== panProjectKey ||
    (current !== previous && signature(current) !== signature(previous))
  ) {
    throw new Error("Project changed");
  }
  return { current, panProjectKey };
}

export async function beginGuide(previous: BoardDocument, discard: boolean) {
  const { current, panProjectKey } = await prepareGuide(previous, discard);
  const project = rpc
    ? await rpc.request.newProject({ name: projectName, templateId: "empty" })
    : blankProject();
  if (project.conversationId === panProjectKey) {
    throw new Error("Start cancelled");
  }
  acceptProject(current, project);
  showBoard();
  const { stages } = guideStages(studio.doc);
  return { key: studio.getState().panProjectKey, stages };
}

function acceptProject(previous: BoardDocument, project: ProjectStatePayload) {
  const { project: current } = studio.getState();
  checkCurrent(current.document);
  if (current.document !== previous) {
    if (
      !project.conversationId ||
      current.conversationId !== project.conversationId ||
      signature(current.document) !== signature(project.document)
    ) {
      throw new Error("Project changed");
    }
  }

  if (!isBlank(project)) {
    throw new Error("Could not start an empty board");
  }
  if (current.document === previous) {
    studio.replace(project);
  }
}

function isBlank({ document: doc, dirty, agentLocked, readOnly }: ProjectStatePayload) {
  return (
    !dirty &&
    !agentLocked &&
    !readOnly &&
    !doc.revision &&
    doc.meta.name === projectName &&
    signature(doc) ===
      signature({
        ...createEmptyBoard(projectName),
        rules: doc.rules,
        stackup: doc.stackup,
        meta: doc.meta,
      })
  );
}

function signature(doc: BoardDocument) {
  return serializeBoardDocument({ ...doc, revision: 0, meta: { ...doc.meta, name: projectName } });
}

export const steps = blinkerSteps;

export function guideStages(first: BoardDocument) {
  const stages = [first];
  let doc = first;
  for (const { ops } of steps) {
    const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
    if (!result.ok) {
      throw new Error(result.error);
    }
    doc = result.document;
    stages.push(doc);
  }
  return { stages: stages.map(signature), board: doc };
}

export type Guide = Awaited<ReturnType<typeof beginGuide>>;

export function progress(guide: Guide, state: StudioState) {
  let index = 0;
  let history = state.undoStack;
  while (history && index < guide.stages.length) {
    index += 1;
    history = history.previous;
  }
  const expected = guide.stages[index];
  if (
    !expected ||
    guide.key !== state.panProjectKey ||
    expected !== signature(state.project.document)
  ) {
    return -1;
  }
  return index;
}

export async function move(doc: BoardDocument, ops?: BoardOp[]) {
  checkCurrent(doc);
  if (!ops) {
    studio.undo();
  } else if (!studio.edit(ops)) {
    throw new Error(studio.getState().error || "Could not apply step");
  }
  const next = studio.doc;
  await studio.flush();
  if (studio.doc !== next || next === doc) {
    throw new Error(studio.getState().error || "Board changed");
  }
  checkCurrent(next);
  studio.receiveDrc(runDrc(next));
  showBoard();
}
