import { useMemo, useSyncExternalStore } from "react";

import { fabProfileOps, runDrc } from "../shared/drc/index.ts";
import { padMatchesPin, resolveLogicalPinNetId } from "../shared/footprints/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  applyBoardPatch,
  boardItems,
  createEmptyBoard,
  createStarterTemplate,
  deriveBoardOps,
  serializeBoardDocument,
  type StarterChoice,
} from "../shared/model/index.ts";
import {
  DISK_EDIT_CONFLICT,
  type DraftEvent,
  type DraftPreviewSnapshot,
  type DraftProjectIdentity,
  type ExportFabRequest,
  type FrozenDraftReview,
} from "../shared/rpc.ts";
import { DEFAULT_SETTINGS, DEFAULT_KEYBINDINGS, mergeSettings } from "../shared/settings.ts";
import type {
  AppSettings,
  BoardDocument,
  BoardOp,
  BoardPatch,
  CopperLayer,
  DrcReport,
  FabProfileId,
  KeybindingEntry,
  PanProposalDiff,
  PatchResult,
  Point2D,
  ProjectStatePayload,
  UpdateState,
} from "../types.ts";
import type { BoardCanvas2DProps } from "./canvas2d/BoardCanvas2D.tsx";
import { commitPendingField } from "./pending-field.ts";
import { rpc } from "./rpc.ts";
import type { CircuitSelection } from "./schematic/types.ts";
import { flipPartOps } from "./studio/actions.ts";
import type { ActiveSelectionTarget } from "./viewport/types.ts";

export const tools = ["select", "outline", "route", "zone", "measure"] as const;
export const views = ["2d", "3d", "split", "gerber", "schematic"] as const;
export const panels = ["inspector", "footprints", "netlist", "art", "drc", "export"] as const;
export const recipes = [
  "enig-gold",
  "raised-mask",
  "matte-substrate",
  "silkscreen",
  "light-window",
  "cutout",
] as const;
export type Panel = (typeof panels)[number];
type Tool = (typeof tools)[number];
type ViewMode = (typeof views)[number];
interface PatchRequest {
  patch: BoardPatch;
  draftId?: string;
}
type Sync = (params: PatchRequest) => Promise<PatchResult>;
interface History {
  ops: BoardOp[];
  inverseOps: BoardOp[];
  previous: History | null;
  pan: boolean;
}
interface BoardSelection {
  selection: string[];
  target: ActiveSelectionTarget | null;
  focus: Point2D | null;
}
export interface StudioState extends BoardSelection {
  fab: ExportFabRequest;
  project: ProjectStatePayload;
  settings: AppSettings;
  keybindings: KeybindingEntry[];
  drc: DrcReport | null;
  undoStack: History | null;
  redoStack: History | null;
  liveDraft: DraftPreviewSnapshot | null;
  draftReview: FrozenDraftReview | null;
  pendingProposal: PanProposalDiff | null;
  previewSelection: BoardSelection | null;
  activeTool: Tool;
  activeLayer: CopperLayer;
  singleLayerFocus: boolean;
  viewMode: ViewMode;
  photoMode: boolean;
  backlight: boolean;
  showCutoutTools: boolean;
  showParts: boolean;
  activePanel: Panel;
  collapsed: boolean;
  paletteOpen: boolean;
  templatePicker: "choose" | StarterChoice | null;
  panDrawerOpen: boolean;
  panProjectKey: string;
  error: string;
  notice: string;
  appUpdate: UpdateState | null;
  feature: NonNullable<BoardCanvas2DProps["outlineFeature"]>;
  routeMode: NonNullable<BoardCanvas2DProps["routeMode"]>;
}

function localProject(document: BoardDocument): ProjectStatePayload {
  return { document, projectDir: null, dirty: false, readOnly: false };
}
const defaultViewState = {
  activeTool: "select" as Tool,
  activeLayer: "F.Cu" as CopperLayer,
  singleLayerFocus: false,
  viewMode: "2d" as ViewMode,
  photoMode: false,
  backlight: false,
  showCutoutTools: false,
  showParts: true,
  activePanel: "inspector" as Panel,
  collapsed: false,
  paletteOpen: false,
  templatePicker: null as "choose" | StarterChoice | null,
  panDrawerOpen: false,
  error: "",
  notice: "",
  appUpdate: null as UpdateState | null,
  focus: null as Point2D | null,
  feature: "hole" as NonNullable<BoardCanvas2DProps["outlineFeature"]>,
  routeMode: "45deg" as NonNullable<BoardCanvas2DProps["routeMode"]>,
  target: null as ActiveSelectionTarget | null,
};

function initial(project: ProjectStatePayload): StudioState {
  return {
    ...defaultViewState,
    project,
    settings: DEFAULT_SETTINGS,
    fab: { target: "jlcpcb" },
    keybindings: DEFAULT_KEYBINDINGS,
    drc: null,
    undoStack: null,
    redoStack: null,
    liveDraft: null,
    draftReview: null,
    pendingProposal: null,
    selection: [],
    previewSelection: null,
    panProjectKey: project.conversationId ?? project.projectDir ?? "new",
  };
}
type Action = "edit" | "undo" | "redo";
function history(state: StudioState, patch: BoardPatch, inverseOps: BoardOp[], action: Action) {
  const { undoStack, redoStack } = state;
  if (action === "undo" && undoStack) {
    const redo = {
      ops: inverseOps,
      inverseOps: patch.ops,
      previous: redoStack,
      pan: undoStack.pan,
    };
    return { undoStack: undoStack.previous, redoStack: redo };
  }
  const pan = action === "redo" ? Boolean(redoStack?.pan) : patch.source === "pan";
  const undo = { ops: patch.ops, inverseOps, previous: undoStack, pan };
  return { undoStack: undo, redoStack: action === "redo" && redoStack ? redoStack.previous : null };
}
export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

// JSON drops undefined keys. Rebuild changed items when undo removes an optional field.
function wirePatch(patch: BoardPatch, before: BoardDocument, after: BoardDocument) {
  const removesField = patch.ops.some(
    (op) => "patch" in op && Object.values(op.patch).includes(undefined),
  );
  const ops = removesField ? deriveBoardOps(before, after) : patch.ops;
  if (
    !ops.some(
      (op) =>
        op.op === "set-meta" && Object.hasOwn(op.meta, "author") && op.meta.author === undefined,
    )
  ) {
    return { ...patch, ops };
  }
  return {
    ...patch,
    ops: ops.map((op): BoardOp =>
      op.op === "set-meta" && Object.hasOwn(op.meta, "author")
        ? { op: "set-meta", meta: { ...op.meta, author: op.meta.author ?? "" } }
        : op,
    ),
  };
}

export function isDraftBusy(state: StudioState) {
  return Boolean(state.liveDraft || state.pendingProposal);
}

export function activeDocument(state: StudioState) {
  return state.pendingProposal?.previewDoc ?? state.liveDraft?.document ?? state.project.document;
}

export function visibleSelection(state: StudioState): BoardSelection {
  return state.previewSelection ?? state;
}

function removedFrom(state: StudioState, selection: string[]) {
  const [id] = selection;
  if (id && selection.length === 1 && state.pendingProposal?.removedIds.includes(id)) {
    return state.project.document;
  }
  return undefined;
}

export function useCircuitSelection(enabled = true) {
  const original = useStudioStore((s) =>
    enabled ? removedFrom(s, visibleSelection(s).selection) : undefined,
  );
  const doc = useStudioStore((s) => (enabled ? (original ?? activeDocument(s)) : undefined));
  const selection = useStudioStore((s) => (enabled ? visibleSelection(s).selection : undefined));
  const target = useStudioStore((s) => (enabled ? visibleSelection(s).target : null));
  const selected = useMemo<CircuitSelection>(
    () => (doc && selection ? circuitSelection(doc, { selection, target }) : { componentIds: [] }),
    [doc, selection, target],
  );
  return { selected, removedFrom: original };
}

function selectedPinNet(doc: BoardDocument, componentId: string, padNumber: string) {
  const part = doc.components.find((c) => c.id === componentId);
  if (!part) {
    return undefined;
  }
  const fp = doc.footprints[part.footprintId];
  return (fp && resolveLogicalPinNetId(fp, part.pinNets, padNumber)) ?? part.pinNets[padNumber];
}

export function circuitSelection(
  doc: BoardDocument,
  { selection, target }: Pick<BoardSelection, "selection" | "target">,
): CircuitSelection {
  const [id] = selection;
  if (!id) {
    return { componentIds: [] };
  }
  if (doc.nets.some((net) => net.id === id)) {
    return { componentIds: [], netId: id };
  }
  const componentIds = selection.filter((key) => doc.components.some((part) => part.id === key));
  if (target?.kind === "pad" && target.padNumber && selection.length === 1 && componentIds[0]) {
    return {
      componentIds,
      padNumber: target.padNumber,
      netId: selectedPinNet(doc, id, target.padNumber),
    };
  }
  return { componentIds };
}

function validTarget(doc: BoardDocument, target: ActiveSelectionTarget | null) {
  if (target?.kind !== "pad" || !target.padNumber) {
    return target;
  }
  const part = doc.components.find((c) => c.id === target.id);
  const pads = part && doc.footprints[part.footprintId]?.pads;
  const pin = target.padNumber;
  return pads?.some((p) => p.mount !== "npth" && padMatchesPin(p, pin)) ? target : null;
}

function validSelection(doc: BoardDocument, current: BoardSelection): BoardSelection {
  const { selection, target, focus } = current;
  if (!selection.length) {
    return { selection, target, focus };
  }
  const ids = new Set(boardItems(doc).map((item) => item.id));
  const valid = selection.filter((id) => ids.has(id));
  return {
    selection: valid.length === selection.length ? selection : valid,
    target: target?.id && !valid.includes(target.id) ? null : validTarget(doc, target),
    focus: valid.length ? focus : null,
  };
}

function selectionChanges(current: BoardSelection, changes: Partial<StudioState>) {
  if (changes.selection && changes.selection !== current.selection) {
    return { target: null, focus: null, ...changes };
  }
  return changes;
}

function updatePreview(state: StudioState, changes: Partial<StudioState>, doc: BoardDocument) {
  const { selection, target, focus, ...rest } = changes;
  if (!selection && target === undefined && focus === undefined) {
    return { ...state, ...rest };
  }
  const current = visibleSelection(state);
  const selected = { ...current, ...selectionChanges(current, changes) };
  const source = removedFrom(state, selected.selection) ?? doc;
  return { ...state, ...rest, previewSelection: validSelection(source, selected) };
}

function activePreviewDoc(state: StudioState): BoardDocument | null {
  return state.pendingProposal?.previewDoc ?? state.liveDraft?.document ?? null;
}

function previewDocOf(state: StudioState, changes: Partial<StudioState>): BoardDocument | null {
  const proposal =
    changes.pendingProposal === undefined ? state.pendingProposal : changes.pendingProposal;
  if (proposal) {
    return proposal.previewDoc;
  }
  const draft = changes.liveDraft === undefined ? state.liveDraft : changes.liveDraft;
  return draft ? draft.document : null;
}

function nextState(state: StudioState, changes: Partial<StudioState>) {
  const activeBefore = activePreviewDoc(state);
  if (activeBefore && changes.pendingProposal === undefined && changes.liveDraft === undefined) {
    return updatePreview(state, changes, activeBefore);
  }
  const activeAfter = previewDocOf(state, changes);
  const next = { ...state, ...selectionChanges(state, changes) };
  next.previewSelection = activeAfter
    ? (changes.previewSelection ?? validSelection(activeAfter, state.previewSelection ?? next))
    : null;
  return next;
}

function isStaleDraftPreview(state: StudioState, preview: DraftPreviewSnapshot) {
  if (state.draftReview?.draftId === preview.draftId) {
    return true;
  }
  return (
    state.liveDraft?.draftId === preview.draftId &&
    preview.previewVersion <= state.liveDraft.previewVersion
  );
}

function isStaleDraftDrc(state: StudioState, event: Extract<DraftEvent, { kind: "drc" }>) {
  const { liveDraft, draftReview, pendingProposal } = state;
  if (draftReview || pendingProposal || !liveDraft || liveDraft.phase !== "working") {
    return true;
  }
  return liveDraft.draftId !== event.draftId || liveDraft.previewVersion !== event.previewVersion;
}

function isStaleReboundReview(
  state: StudioState,
  docRevision: number,
  event: Extract<DraftEvent, { kind: "rebound" }>,
) {
  const { preview, review } = event;
  const current = state.draftReview;
  if (!review) {
    return current?.draftId === preview.draftId;
  }
  if (review.proposal.patch.baseRevision !== docRevision) {
    return true;
  }
  return current?.draftId === preview.draftId && review.previewVersion < current.previewVersion;
}

function isStaleRebound(
  state: StudioState,
  docRevision: number,
  event: Extract<DraftEvent, { kind: "rebound" }>,
) {
  const { preview } = event;
  if (preview.baseRevision !== docRevision) {
    return true;
  }
  if (
    state.liveDraft?.draftId === preview.draftId &&
    preview.previewVersion < state.liveDraft.previewVersion
  ) {
    return true;
  }
  return isStaleReboundReview(state, docRevision, event);
}

function commitBlockReason(before: StudioState, patch: BoardPatch) {
  if (before.liveDraft && !before.pendingProposal) {
    return "Wait for or cancel the Pan draft before editing";
  }
  if (before.pendingProposal && patch.source !== "pan") {
    return "Accept or discard the Pan preview before editing";
  }
  if (before.project.readOnly) {
    return before.project.readOnlyReason ?? "Board is read-only";
  }
  return undefined;
}

function selectionAfterPatch(state: StudioState, patch: BoardPatch, document: BoardDocument) {
  return validSelection(document, patch.source === "pan" ? visibleSelection(state) : state);
}

function sameState(a: StudioState, b: StudioState) {
  for (const key of Object.keys(b)) {
    if (!Object.is(Reflect.get(a, key), Reflect.get(b, key))) {
      return false;
    }
  }
  return true;
}

type QueuedEdit = ReturnType<typeof queuedEdit>;

function queuedEdit(before: StudioState, patch: BoardPatch, after: BoardDocument) {
  const { document, ...project } = before.project;
  return {
    patch: wirePatch(patch, document, after),
    draftId: patch.source === "pan" ? before.draftReview?.draftId : undefined,
    expected: new WeakRef(after),
    project,
    rollback: {
      drc: before.drc,
      undoStack: before.undoStack,
      redoStack: before.redoStack,
      liveDraft: before.liveDraft,
      draftReview: before.draftReview,
      pendingProposal: before.pendingProposal,
      selection: before.selection,
      previewSelection: before.previewSelection,
      target: before.target,
      focus: before.focus,
    },
  };
}

/** The desktop parses every board, so its copy can order the same fields differently. */
function sameBoard(a: BoardDocument, b: BoardDocument) {
  return (
    a.revision === b.revision &&
    (JSON.stringify(a) === JSON.stringify(b) ||
      serializeBoardDocument(a) === serializeBoardDocument(b))
  );
}

class StudioStore {
  private state: StudioState;
  private sync?: Sync;
  attach(sync: Sync) {
    this.sync = sync;
  }
  private readonly listeners = new Set<() => void>();
  private readonly closedDraftIds = new Set<string>();
  private pending = Promise.resolve();
  private generation = 0;
  private acknowledged?: BoardDocument;
  private acknowledgedDirty?: boolean;
  private sending?: QueuedEdit;

  constructor(project: ProjectStatePayload, sync?: Sync) {
    this.state = initial(project);
    this.sync = sync;
  }
  get doc() {
    return this.state.project.document;
  }
  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly update = (changes: Partial<StudioState>) => {
    const next = nextState(this.state, changes);
    if (changes.error !== undefined && !changes.notice) {
      next.notice = "";
    }
    if (next.project.document.stackup.layers === 2 && next.activeLayer.startsWith("In")) {
      next.activeLayer = "F.Cu";
    }
    if (sameState(this.state, next)) {
      return;
    }
    this.state = next;
    for (const listener of this.listeners) {
      listener();
    }
  };
  readonly fail = (error: unknown) => {
    this.update({ error: message(error) });
  };
  readonly receiveUpdate = (state: UpdateState) => {
    if (state.error) {
      this.update({ appUpdate: null, error: state.error });
    } else if (state.phase === "up-to-date") {
      const notice = state.message ?? `pancb v${state.currentVersion} is up to date.`;
      this.update({ appUpdate: null, notice });
    } else {
      this.update({ appUpdate: state });
    }
  };
  readonly receiveProject = (project: ProjectStatePayload) => {
    if (!this.matchesProject(project)) {
      this.replace(project);
      return;
    }
    if (this.isEcho(project.document)) {
      return;
    }
    if (sameBoard(project.document, this.doc)) {
      this.update({ project: { ...project, document: this.doc } });
      return;
    }
    const conflict = this.acknowledged || this.state.error === DISK_EDIT_CONFLICT;
    this.replace(project, project.projectDir && conflict ? DISK_EDIT_CONFLICT : "");
  };
  readonly replace = (project: ProjectStatePayload, error = "") => {
    this.resetQueue();
    this.closedDraftIds.clear();
    this.update({
      project,
      templatePicker: null,
      panProjectKey: project.conversationId ?? project.projectDir ?? `new-${this.generation}`,
      undoStack: null,
      redoStack: null,
      selection: [],
      drc: null,
      liveDraft: null,
      draftReview: null,
      pendingProposal: null,
      focus: null,
      target: null,
      viewMode: "2d",
      error,
    });
  };
  private isEcho(document: BoardDocument) {
    const edit = this.sending;
    if (
      !edit ||
      !this.acknowledged ||
      document.revision === this.doc.revision ||
      document.revision !== edit.patch.baseRevision + 1
    ) {
      return false;
    }
    let expected = edit.expected.deref();
    if (!expected) {
      const result = applyBoardPatch(this.acknowledged, edit.patch);
      if (!result.ok) {
        return false;
      }
      expected = result.document;
    }
    return sameBoard(expected, document);
  }
  private resetQueue() {
    this.generation += 1;
    this.acknowledged = undefined;
    this.acknowledgedDirty = undefined;
    this.sending = undefined;
  }
  readonly receiveDrc = (drc: DrcReport) => {
    if (drc.revision === this.doc.revision && drc.profileId === this.doc.rules.profileId) {
      this.update({ drc });
    }
  };
  readonly setSettings = (settings: Partial<AppSettings>) => {
    this.update({ settings: mergeSettings({ ...this.state.settings, ...settings }) });
  };
  readonly setTool = (activeTool: Tool) => {
    const viewMode = this.state.viewMode === "split" ? "split" : "2d";
    this.update({ activeTool, viewMode, paletteOpen: false, focus: null });
  };
  readonly setView = (viewMode: ViewMode) => this.update({ viewMode });
  readonly handleCircuitSelection = ({ componentIds, padNumber, netId }: CircuitSelection) => {
    const [id] = componentIds;
    const selection = !id && netId ? [netId] : componentIds;
    const target: ActiveSelectionTarget | null =
      id && padNumber ? { kind: "pad", id, padNumber } : null;
    this.update({ selection, target, focus: null });
  };
  readonly showPanel = (activePanel: Panel) => this.update({ activePanel, collapsed: false });
  readonly profile = (fabProfileId: FabProfileId) => this.edit(fabProfileOps(fabProfileId));
  private matchesProject(project: DraftProjectIdentity) {
    const current = this.state.project;
    return project.conversationId
      ? project.conversationId === current.conversationId
      : project.projectDir === current.projectDir;
  }
  private acceptDraftPreview(preview: DraftPreviewSnapshot) {
    if (
      this.closedDraftIds.has(preview.draftId) ||
      !this.matchesProject(preview.project) ||
      preview.baseRevision !== this.doc.revision ||
      isStaleDraftPreview(this.state, preview)
    ) {
      return;
    }
    this.update({ liveDraft: preview, draftReview: null, pendingProposal: null, error: "" });
  }
  private acceptDraftDrc(event: Extract<DraftEvent, { kind: "drc" }>) {
    if (this.closedDraftIds.has(event.draftId) || isStaleDraftDrc(this.state, event)) {
      return;
    }
    const { liveDraft } = this.state;
    if (!liveDraft) {
      return;
    }
    this.update({
      liveDraft: {
        ...liveDraft,
        drc: { status: "ready", previewVersion: event.previewVersion, report: event.report },
      },
    });
  }
  private acceptReboundDraft(event: Extract<DraftEvent, { kind: "rebound" }>) {
    if (
      this.closedDraftIds.has(event.preview.draftId) ||
      !this.matchesProject(event.preview.project) ||
      isStaleRebound(this.state, this.doc.revision, event)
    ) {
      return;
    }
    const review = event.review ?? null;
    this.update({
      liveDraft: event.preview,
      draftReview: review,
      pendingProposal: review?.proposal ?? null,
    });
  }
  private acceptClosedDraft(event: Extract<DraftEvent, { kind: "closed" }>) {
    this.closedDraftIds.add(event.draftId);
    const { liveDraft, draftReview } = this.state;
    if (liveDraft?.draftId !== event.draftId && draftReview?.draftId !== event.draftId) {
      return;
    }
    const error = event.reason === "invalidated" && event.error ? event.error : "";
    this.update({
      liveDraft: null,
      draftReview: null,
      pendingProposal: null,
      ...validSelection(this.doc, this.state),
      error,
    });
  }
  readonly receiveDraftEvent = (event: DraftEvent) => {
    if (event.kind === "started" || event.kind === "preview") {
      this.acceptDraftPreview(event.preview);
    } else if (event.kind === "drc") {
      this.acceptDraftDrc(event);
    } else if (event.kind === "frozen") {
      this.receiveDraftReview(event.review, event.preview);
    } else if (event.kind === "rebound") {
      this.acceptReboundDraft(event);
    } else {
      this.acceptClosedDraft(event);
    }
  };
  readonly receiveDraftReview = (review: FrozenDraftReview, preview?: DraftPreviewSnapshot) => {
    if (
      this.closedDraftIds.has(review.draftId) ||
      !this.matchesProject(review.project) ||
      review.proposal.patch.baseRevision !== this.doc.revision
    ) {
      return;
    }
    const existing = this.state.draftReview;
    if (
      existing?.reviewId === review.reviewId &&
      existing.previewVersion >= review.previewVersion
    ) {
      return;
    }
    this.update({
      liveDraft: preview ?? this.state.liveDraft,
      draftReview: review,
      pendingProposal: review.proposal,
      panDrawerOpen: true,
      error: "",
    });
  };
  readonly propose = (pendingProposal: PanProposalDiff) => {
    if (pendingProposal.patch.baseRevision !== this.doc.revision) {
      this.fail("Proposal revision is stale");
      return;
    }
    this.update({ pendingProposal, panDrawerOpen: true, error: "" });
  };
  readonly discardProposal = () => {
    const draftId = this.state.draftReview?.draftId ?? this.state.liveDraft?.draftId;
    const { conversationId } = this.state.project;
    if (draftId) {
      this.closedDraftIds.add(draftId);
      if (rpc) {
        void attempt(async () => {
          await rpc?.request.panDiscardDraft({ draftId, conversationId });
        });
      }
    }
    this.update({
      liveDraft: null,
      draftReview: null,
      pendingProposal: null,
      ...validSelection(this.doc, this.state),
      error: "",
    });
  };
  readonly acceptProposal = () => {
    const { pendingProposal } = this.state;
    if (pendingProposal) {
      this.commit({ ...pendingProposal.patch, source: "pan" }, "edit");
    }
  };
  readonly edit = (ops: BoardOp[]) => {
    if (!ops.length) {
      return false;
    }
    return this.commit({ baseRevision: this.doc.revision, ops, source: "ui" }, "edit");
  };
  readonly undo = () => {
    const { undoStack } = this.state;
    if (undoStack) {
      this.commit({ baseRevision: this.doc.revision, ops: undoStack.inverseOps }, "undo");
    }
  };
  readonly redo = () => {
    const { redoStack } = this.state;
    if (redoStack) {
      this.commit({ baseRevision: this.doc.revision, ops: redoStack.ops }, "redo");
    }
  };
  private commit(patch: BoardPatch, action: Action) {
    const before = this.state;
    const blocked = commitBlockReason(before, patch);
    if (blocked) {
      return this.refuse(blocked);
    }
    const result = applyBoardPatch(this.doc, patch);
    if (!result.ok) {
      return this.refuse(result.error);
    }
    if (before.draftReview && !this.sync) {
      this.closedDraftIds.add(before.draftReview.draftId);
    }
    this.update({
      ...history(before, patch, result.inverseOps, action),
      project: { ...before.project, document: result.document, dirty: true },
      ...selectionAfterPatch(before, patch, result.document),
      drc: null,
      liveDraft: null,
      draftReview: null,
      pendingProposal: null,
      error: "",
    });
    this.queue(before, patch);
    return true;
  }
  private refuse(error: string) {
    this.fail(error);
    return false;
  }
  private queue(before: StudioState, patch: BoardPatch) {
    if (this.sync) {
      if (!this.acknowledged) {
        this.acknowledged = before.project.document;
        this.acknowledgedDirty = before.project.dirty;
      }
      const edit = queuedEdit(before, patch, this.doc);
      this.pending = this.send(this.pending, this.generation, edit, this.sync);
    }
  }
  private acknowledge(generation: number, document: BoardDocument, draftId?: string) {
    if (generation !== this.generation) {
      return;
    }
    if (draftId) {
      this.closedDraftIds.add(draftId);
    }
    this.sending = undefined;
    const caughtUp = document.revision === this.doc.revision;
    this.acknowledged = caughtUp ? undefined : document;
    this.acknowledgedDirty = caughtUp ? undefined : !this.state.project.projectDir;
  }
  private async send(previous: Promise<void>, generation: number, edit: QueuedEdit, sync: Sync) {
    await previous;
    if (generation !== this.generation) {
      return;
    }
    let serverClosed = false;
    try {
      this.sending = edit;
      const result = await sync(
        edit.draftId ? { patch: edit.patch, draftId: edit.draftId } : { patch: edit.patch },
      );
      if (!result.ok) {
        serverClosed = result.code === "stale-revision" || result.code === "read-only";
        throw new Error(result.error);
      }
      this.acknowledge(generation, result.document, edit.draftId);
    } catch (error) {
      this.rollback(generation, edit, error, serverClosed);
    }
  }
  private rollbackState(edit: QueuedEdit, doc: BoardDocument, serverClosed: boolean) {
    const { draftId } = edit;
    if (!draftId || (!serverClosed && !this.closedDraftIds.has(draftId))) {
      return edit.rollback;
    }
    this.closedDraftIds.add(draftId);
    return {
      ...edit.rollback,
      liveDraft: null,
      draftReview: null,
      pendingProposal: null,
      ...validSelection(doc, edit.rollback),
    };
  }
  private rollback(generation: number, edit: QueuedEdit, error: unknown, serverClosed: boolean) {
    if (generation === this.generation && this.acknowledged) {
      const dirty = this.acknowledgedDirty ?? edit.project.dirty;
      const project = { ...edit.project, document: this.acknowledged, dirty };
      const restored = this.rollbackState(edit, project.document, serverClosed);
      this.resetQueue();
      this.update({ ...restored, project, error: message(error) });
    }
  }
  async flush() {
    await this.pending;
  }
}
export function createStudioStore(project = localProject(createEmptyBoard()), sync?: Sync) {
  return new StudioStore(project, sync);
}
export const studio = createStudioStore(
  localProject(createStarterTemplate(DEFAULT_STARTER_TEMPLATE_ID)),
);
export function useStudioStore(): StudioState;
export function useStudioStore<T>(selector: (state: StudioState) => T): T;
export function useStudioStore<T>(selector?: (state: StudioState) => T) {
  return useSyncExternalStore(
    studio.subscribe,
    () => (selector ? selector(studio.getState()) : studio.getState()),
    () => (selector ? selector(studio.getState()) : studio.getState()),
  );
}
export async function attempt(action: () => void | Promise<void>) {
  try {
    await action();
  } catch (error) {
    studio.fail(error);
  }
}
export function configure(settings: Partial<AppSettings>) {
  studio.setSettings(settings);
  void attempt(async () => {
    await rpc?.request.saveSettings({ settings });
  });
}
export function installUpdate() {
  void attempt(async () => {
    await rpc?.request.installUpdate(undefined, dialogOptions);
  });
}
export function checkDrc() {
  void attempt(async () => {
    await studio.flush();
    const { doc } = studio;
    const report = rpc ? await rpc.request.runDrc() : runDrc(doc);
    if (doc === studio.doc) {
      studio.receiveDrc(report);
    }
  });
}
export function download(filename: string, data: BlobPart) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data]));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
const dialogOptions = { maxRequestTime: Infinity };
let saving = false;

async function flushedProject() {
  commitPendingField()?.focus({ preventScroll: true });
  const { doc } = studio;
  await studio.flush();
  return studio.doc === doc ? studio.getState().project : undefined;
}

function savedPreview(name: string) {
  const { pendingProposal, previewSelection } = studio.getState();
  if (!pendingProposal || pendingProposal.previewDoc.meta.name !== studio.doc.meta.name) {
    return {};
  }
  const { previewDoc } = pendingProposal;
  return {
    previewSelection,
    pendingProposal: {
      ...pendingProposal,
      previewDoc: { ...previewDoc, meta: { ...previewDoc.meta, name } },
    },
  };
}

function applySave(
  project: ProjectStatePayload,
  projectDir: string,
  name: string,
  priorError: string,
) {
  const current = studio.getState();
  if (current.project !== project) {
    return false;
  }
  const { document } = project;
  const renamed = document.meta.name !== name;
  const saved = renamed ? { ...document, meta: { ...document.meta, name } } : document;
  const keepError = Boolean(current.error) && current.error !== priorError;
  studio.update({
    ...(renamed && savedPreview(name)),
    project: { ...project, document: saved, projectDir, dirty: false },
    ...(keepError ? {} : { error: "" }),
    notice: `Saved ${name}`,
  });
  return true;
}

async function saveCurrent(project: ProjectStatePayload) {
  if (!rpc) {
    download("board.pancb.json", serializeBoardDocument(project.document));
    studio.update({ notice: "Download requested · board.pancb.json" });
    return false;
  }
  const priorError = studio.getState().error;
  const result = await rpc.request.saveProject(undefined, dialogOptions);
  if (result.ok) {
    return applySave(project, result.projectDir, result.name, priorError);
  }
  if ("error" in result) {
    studio.fail(result.error);
  }
  return false;
}

async function requestSave() {
  if (saving) {
    return false;
  }
  saving = true;
  try {
    const project = await flushedProject();
    return project ? await saveCurrent(project) : false;
  } catch (error) {
    studio.fail(error);
    return false;
  } finally {
    saving = false;
  }
}

export async function save() {
  await requestSave();
}

function hudKey(key: string) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key }));
}
function transformParts(rotate: boolean) {
  const current = studio.getState();
  if (isDraftBusy(current)) {
    return;
  }
  const { selection } = current;
  const parts = studio.doc.components.filter((p) => selection.includes(p.id) && !p.locked);
  const ops = parts.flatMap((part): BoardOp[] =>
    rotate
      ? [{ op: "update-component", id: part.id, patch: { rotDeg: (part.rotDeg + 90) % 360 } }]
      : flipPartOps(part),
  );
  if (ops.length) {
    studio.edit(ops);
  }
}
function initialHandoff(initial: ProjectStatePayload) {
  return (
    !initial.dirty &&
    !initial.conversationId &&
    !initial.projectDir &&
    studio.getState().project.conversationId
  );
}

export async function prepareClose() {
  const initial = studio.getState().project;
  let project = await flushedProject();
  if (!project && initialHandoff(initial)) {
    project = await flushedProject();
  }
  if (!project || saving) {
    return false;
  }
  if (!project.dirty) {
    return true;
  }
  return confirmUnsaved(project);
}

async function confirmUnsaved(project: ProjectStatePayload) {
  const paths = [project.projectDir ?? project.document.meta.name];
  const choice = await rpc?.request.confirmClose({ paths }, dialogOptions);
  if (studio.getState().project !== project || saving) {
    return false;
  }
  return choice === "save" ? requestSave() : choice === "discard";
}
async function loadProject(create: boolean) {
  if (!rpc || !(await prepareClose())) {
    return;
  }
  const project = create
    ? await rpc.request.newProject({ name: "Untitled" })
    : await rpc.request.openProject({}, dialogOptions);
  studio.receiveProject(project);
}
async function starterProject(id: StarterChoice) {
  if (rpc) {
    return rpc.request.newProject({ name: "Untitled", templateId: id });
  }
  if (id === "empty") {
    return localProject(createEmptyBoard("Untitled", studio.getState().settings.defaultFabProfile));
  }
  return localProject(createStarterTemplate(id));
}
export async function loadStarterTemplate(id: StarterChoice) {
  const { project, templatePicker } = studio.getState();
  if (!rpc && project.dirty && templatePicker !== id) {
    studio.update({ templatePicker: id });
    return false;
  }
  if (rpc && !(await prepareClose())) {
    return false;
  }
  studio.replace(await starterProject(id));
  return true;
}
export function place() {
  studio.setTool("select");
  studio.showPanel("footprints");
}
function escape() {
  document.querySelector<HTMLElement>("canvas[aria-label='PCB studio']")?.blur();
  studio.setTool("select");
  studio.update({ selection: [] });
}
export function togglePan() {
  studio.update({ panDrawerOpen: !studio.getState().panDrawerOpen });
}
function showExport(section: "step" | "fab") {
  studio.showPanel("export");
  requestAnimationFrame(() => {
    const title = document.getElementById(section);
    title?.scrollIntoView({ block: "start" });
    title?.parentElement
      ?.querySelector<HTMLSelectElement>(`#${section} ~ label select`)
      ?.focus({ preventScroll: true });
  });
}
export const commands: Record<string, () => void> = {
  "palette.open": () => studio.update({ paletteOpen: true }),
  "templates.open": () => studio.update({ templatePicker: "choose", paletteOpen: false }),
  "pan.toggle": togglePan,
  "file.save": () => void attempt(save),
  "file.new": () => void attempt(async () => loadProject(true)),
  "file.open": () => void attempt(async () => loadProject(false)),
  "edit.undo": studio.undo,
  "edit.redo": studio.redo,
  "tool.place": place,
  "tool.select": escape,
  "tool.route": () => studio.setTool("route"),
  "tool.zone": () => studio.setTool("zone"),
  "tool.measure": () => studio.setTool("measure"),
  "component.rotate": () => transformParts(true),
  "component.flip": () => transformParts(false),
  "route.via": () => hudKey("e"),
  "view.toggle3d": () => studio.setView(studio.getState().viewMode === "3d" ? "2d" : "3d"),
  "view.photoMode": () => studio.update({ photoMode: !studio.getState().photoMode }),
  "view.zoomFit": () => {
    studio.update({ focus: null });
    hudKey("0");
  },
  "drc.run": () => {
    studio.showPanel("drc");
    checkDrc();
  },
  "export.step": () => showExport("step"),
  "export.fab": () => showExport("fab"),
};
