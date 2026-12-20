import { useMemo, useSyncExternalStore } from "react";

import { getFabProfile, runDrc } from "../shared/drc/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  applyBoardPatch,
  boardChanges,
  boardItems,
  createEmptyBoard,
  createStarterTemplate,
  serializeBoardDocument,
  type StarterChoice,
} from "../shared/model/index.ts";
import type { ExportFabRequest } from "../shared/rpc.ts";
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
  pendingProposal: PanProposalDiff | null;
  reviewBase: BoardDocument | null;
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
  return { document, projectDir: null, dirty: false, readOnly: false, agentLocked: false };
}
function initial(project: ProjectStatePayload): StudioState {
  return {
    project,
    settings: DEFAULT_SETTINGS,
    fab: { target: "jlcpcb" },
    keybindings: DEFAULT_KEYBINDINGS,
    drc: null,
    undoStack: null,
    redoStack: null,
    pendingProposal: null,
    reviewBase: null,
    selection: [],
    previewSelection: null,
    activeTool: "select",
    activeLayer: "F.Cu",
    singleLayerFocus: false,
    viewMode: "2d",
    photoMode: false,
    backlight: false,
    showCutoutTools: false,
    showParts: true,
    activePanel: "inspector",
    collapsed: false,
    paletteOpen: false,
    templatePicker: null,
    panDrawerOpen: false,
    panProjectKey: project.conversationId ?? project.projectDir ?? "new",
    error: "",
    notice: "",
    appUpdate: null,
    focus: null,
    feature: "hole",
    routeMode: "45deg",
    target: null,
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

function replaceItems<T extends { id: string }>(
  from: T[],
  to: T[],
  drop: (id: string) => BoardOp,
  put: (item: T) => BoardOp,
) {
  let i = 0;
  while (i < from.length && JSON.stringify(from[i]) === JSON.stringify(to[i])) {
    i += 1;
  }
  const remove = from
    .slice(i)
    .toReversed()
    .map((item) => drop(item.id));
  return [...remove, ...to.slice(i).map(put)];
}
function mechanical(from: BoardDocument, to: BoardDocument): BoardOp[] {
  const a = from.board;
  const b = to.board;
  if (JSON.stringify(a) === JSON.stringify(b)) {
    return [];
  }
  return [
    { op: "set-outline", outline: b.outline },
    ...a.cutouts.map((_, index): BoardOp => ({ op: "remove-cutout", index })).toReversed(),
    ...b.cutouts.map((contour): BoardOp => ({ op: "add-cutout", contour })),
    ...replaceItems(
      a.slots,
      b.slots,
      (id) => ({ op: "remove-slot", id }),
      (slot) => ({ op: "add-slot", slot }),
    ),
    ...replaceItems(
      a.mountingHoles,
      b.mountingHoles,
      (id) => ({ op: "remove-mounting-hole", id }),
      (hole) => ({ op: "add-mounting-hole", hole }),
    ),
    ...replaceItems(
      a.panelFeatures,
      b.panelFeatures,
      (id) => ({ op: "remove-panel-feature", id }),
      (feature) => ({ op: "add-panel-feature", feature }),
    ),
  ];
}
function electrical(from: BoardDocument, to: BoardDocument): BoardOp[] {
  const a = from.routes;
  const b = to.routes;
  return [
    ...replaceItems(
      from.nets,
      to.nets,
      (id) => ({ op: "remove-net", id }),
      (net) => ({ op: "upsert-net", net }),
    ),
    ...replaceItems(
      a.tracks,
      b.tracks,
      (id) => ({ op: "remove-track", id }),
      (track) => ({ op: "add-track", track }),
    ),
    ...replaceItems(
      a.vias,
      b.vias,
      (id) => ({ op: "remove-via", id }),
      (via) => ({ op: "add-via", via }),
    ),
    ...replaceItems(
      a.zones,
      b.zones,
      (id) => ({ op: "remove-zone", id }),
      (zone) => ({ op: "upsert-zone", zone }),
    ),
    ...replaceItems(
      from.keepouts,
      to.keepouts,
      (id) => ({ op: "remove-keepout", id }),
      (keepout) => ({ op: "add-keepout", keepout }),
    ),
  ];
}
function unlock(from: BoardDocument, op: BoardOp): BoardOp[] {
  if (op.op === "remove-art" && from.art.some((a) => a.id === op.id && a.locked)) {
    return [{ op: "update-art", id: op.id, patch: { locked: false } }, op];
  }
  if (op.op === "remove-component" && from.components.some((c) => c.id === op.id && c.locked)) {
    return [{ op: "update-component", id: op.id, patch: { locked: false } }, op];
  }
  return [op];
}
function settingsOps(a: BoardDocument, b: BoardDocument) {
  const ops: BoardOp[] = [];
  if (JSON.stringify(a.meta) !== JSON.stringify(b.meta)) {
    ops.push({ op: "set-meta", meta: { author: b.meta.author, ...b.meta } });
  }
  if (JSON.stringify(a.stackup) !== JSON.stringify(b.stackup)) {
    ops.push({ op: "set-stackup", stackup: b.stackup });
  }
  if (JSON.stringify(a.rules) !== JSON.stringify(b.rules)) {
    ops.push({ op: "set-rules", rules: b.rules });
  }
  return ops;
}
function snapshotOps(a: BoardDocument, b: BoardDocument): BoardOp[] {
  const components = replaceItems(
    a.components,
    b.components,
    (id) => ({ op: "remove-component", id }),
    (component) => ({ op: "add-component", component }),
  );
  const art = replaceItems(
    a.art,
    b.art,
    (id) => ({ op: "remove-art", id }),
    (item) => ({ op: "add-art", art: item }),
  );
  return [
    ...settingsOps(a, b),
    ...mechanical(a, b),
    ...electrical(a, b),
    ...replaceItems(
      Object.values(a.footprints),
      Object.values(b.footprints),
      (id) => ({ op: "remove-footprint", id }),
      (footprint) => ({ op: "upsert-footprint", footprint }),
    ),
    ...components.flatMap((op) => unlock(a, op)),
    ...art.flatMap((op) => unlock(a, op)),
  ];
}
// JSON drops undefined keys. Rebuild changed items when undo removes an optional field.
function wirePatch(patch: BoardPatch, before: BoardDocument, after: BoardDocument) {
  const removesField = patch.ops.some(
    (op) => "patch" in op && Object.values(op.patch).includes(undefined),
  );
  const ops = removesField ? snapshotOps(before, after) : patch.ops;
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

function agentDiff(
  before: BoardDocument,
  previewDoc: BoardDocument,
  patch: BoardPatch,
): PanProposalDiff {
  return {
    patch,
    previewDoc,
    ...boardChanges(before, previewDoc),
    drcBefore: runDrc(before).violations.length,
    drcAfter: runDrc(previewDoc).violations.length,
  };
}

export function activeDocument(state: StudioState) {
  return state.pendingProposal?.previewDoc ?? state.project.document;
}

export function visibleSelection(state: StudioState): BoardSelection {
  return state.previewSelection ?? state;
}

function removedFrom(state: StudioState, selection: string[]) {
  const [id] = selection;
  if (id && selection.length === 1 && state.pendingProposal?.removedIds.includes(id)) {
    return state.reviewBase ?? state.project.document;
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
  if (target?.kind === "pad" && target.padNumber && selection.length === 1) {
    const part = doc.components.find((c) => c.id === id);
    if (part) {
      const { padNumber } = target;
      return { componentIds, padNumber, netId: part.pinNets[padNumber] };
    }
  }
  return { componentIds };
}

function validTarget(doc: BoardDocument, target: ActiveSelectionTarget | null) {
  if (target?.kind !== "pad") {
    return target;
  }
  const part = doc.components.find((c) => c.id === target.id);
  const pads = part && doc.footprints[part.footprintId]?.pads;
  return pads?.some((p) => p.number === target.padNumber && p.mount !== "npth") ? target : null;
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

function nextState(state: StudioState, changes: Partial<StudioState>) {
  if (state.pendingProposal && changes.pendingProposal === undefined) {
    return updatePreview(state, changes, state.pendingProposal.previewDoc);
  }
  const next = { ...state, ...selectionChanges(state, changes) };
  if (changes.pendingProposal === null) {
    next.previewSelection = null;
  } else if (changes.pendingProposal) {
    next.previewSelection =
      changes.previewSelection ?? validSelection(changes.pendingProposal.previewDoc, next);
  }
  return next;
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
    expected: new WeakRef(after),
    project,
    rollback: {
      drc: before.drc,
      undoStack: before.undoStack,
      redoStack: before.redoStack,
      pendingProposal: before.pendingProposal,
      reviewBase: before.reviewBase,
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
  private pending = Promise.resolve();
  private generation = 0;
  private agentBase?: BoardDocument;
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
    const current = this.state.project;
    const same = project.conversationId
      ? project.conversationId === current.conversationId
      : project.projectDir === current.projectDir;
    if (same && this.agentUpdate(project)) {
      return;
    }
    if (same && this.isEcho(project.document)) {
      return;
    }
    if (same && sameBoard(project.document, this.doc)) {
      this.update({ project: { ...project, document: this.doc } });
      return;
    }
    this.replace(project);
  };
  readonly replace = (project: ProjectStatePayload) => {
    this.resetQueue();
    this.update({
      project,
      templatePicker: null,
      panProjectKey: project.conversationId ?? project.projectDir ?? `new-${this.generation}`,
      undoStack: null,
      redoStack: null,
      selection: [],
      drc: null,
      pendingProposal: null,
      reviewBase: null,
      focus: null,
      target: null,
      viewMode: "2d",
      error: "",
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
    this.agentBase = undefined;
    this.acknowledged = undefined;
    this.acknowledgedDirty = undefined;
    this.sending = undefined;
  }
  private agentUpdate(project: ProjectStatePayload) {
    if (project.agentLocked) {
      this.agentBase ??= this.doc;
      this.update({ project, drc: null, pendingProposal: null, reviewBase: null });
      return true;
    }
    const before = this.agentBase;
    this.agentBase = undefined;
    if (!before || sameBoard(before, project.document)) {
      return false;
    }
    return this.review(before, project);
  }
  private review(before: BoardDocument, project: ProjectStatePayload) {
    const patch: BoardPatch = {
      baseRevision: before.revision,
      ops: snapshotOps(before, project.document),
      source: "pan",
    };
    const result = applyBoardPatch(before, patch);
    if (!result.ok) {
      return false;
    }
    const { document } = result;
    document.revision = project.document.revision;
    this.update({
      ...history(this.state, patch, result.inverseOps, "edit"),
      project: { ...project, document },
      drc: null,
      pendingProposal: agentDiff(before, document, patch),
      reviewBase: before,
      panDrawerOpen: true,
    });
    return true;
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
  readonly profile = (fabProfileId: FabProfileId) =>
    this.edit([
      { op: "set-meta", meta: { fabProfileId } },
      { op: "set-rules", rules: getFabProfile(fabProfileId) },
    ]);
  readonly propose = (pendingProposal: PanProposalDiff) => {
    if (pendingProposal.patch.baseRevision !== this.doc.revision) {
      this.fail("Proposal revision is stale");
      return;
    }
    if (this.state.reviewBase) {
      this.fail("Review the project changes before starting another design");
      return;
    }
    this.update({ pendingProposal, panDrawerOpen: true, error: "" });
  };
  readonly discardProposal = () => {
    if (this.state.reviewBase) {
      this.undo();
    } else {
      this.update({
        pendingProposal: null,
        ...validSelection(this.doc, this.state),
        error: "",
      });
    }
  };
  readonly acceptProposal = () => {
    const { pendingProposal } = this.state;
    if (this.state.reviewBase) {
      this.update({
        pendingProposal: null,
        reviewBase: null,
        ...validSelection(this.doc, visibleSelection(this.state)),
      });
      return;
    }
    if (pendingProposal) {
      this.commit({ ...pendingProposal.patch, source: "pan" }, "edit");
    }
  };
  readonly edit = (ops: BoardOp[]) => {
    if (!ops.length) {
      return false;
    }

    if (this.state.reviewBase) {
      return this.refuse("Review the project changes before editing");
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
    const { project } = before;
    if (before.pendingProposal && patch.source !== "pan" && !before.reviewBase) {
      return this.refuse("Accept or discard the Pan preview before editing");
    }
    if (project.agentLocked || project.readOnly) {
      return this.refuse(project.readOnlyReason ?? "Board locked");
    }
    const result = applyBoardPatch(this.doc, patch);
    if (!result.ok) {
      return this.refuse(result.error);
    }
    this.update({
      ...history(before, patch, result.inverseOps, action),
      project: { ...project, document: result.document, dirty: true },
      ...selectionAfterPatch(before, patch, result.document),
      drc: null,
      pendingProposal: null,
      reviewBase: null,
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
  private acknowledge(generation: number, document: BoardDocument) {
    if (generation !== this.generation) {
      return;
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
    try {
      this.sending = edit;
      const result = await sync({ patch: edit.patch });
      if (!result.ok) {
        throw new Error(result.error);
      }
      this.acknowledge(generation, result.document);
    } catch (error) {
      this.rollback(generation, edit, error);
    }
  }
  private rollback(generation: number, edit: QueuedEdit, error: unknown) {
    if (generation === this.generation && this.acknowledged) {
      const dirty = this.acknowledgedDirty ?? edit.project.dirty;
      const project = { ...edit.project, document: this.acknowledged, dirty };
      this.resetQueue();
      this.update({ ...edit.rollback, project, error: message(error) });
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

function applySave(project: ProjectStatePayload, projectDir: string, name: string) {
  if (studio.getState().project !== project) {
    return false;
  }
  const { document } = project;
  const renamed = document.meta.name !== name;
  const saved = renamed ? { ...document, meta: { ...document.meta, name } } : document;
  studio.update({
    ...(renamed && savedPreview(name)),
    project: { ...project, document: saved, projectDir, dirty: false },
    error: "",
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
  const result = await rpc.request.saveProject(undefined, dialogOptions);
  if (result.ok) {
    return applySave(project, result.projectDir, result.name);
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
  const { selection } = studio.getState();
  const parts = studio.doc.components.filter((p) => selection.includes(p.id) && !p.locked);
  const ops = parts.flatMap((part): BoardOp[] =>
    rotate
      ? [{ op: "update-component", id: part.id, patch: { rotDeg: (part.rotDeg + 90) % 360 } }]
      : flipPartOps(studio.doc, part),
  );
  if (ops.length) {
    studio.edit(ops);
  }
}
export async function prepareClose() {
  const project = await flushedProject();
  if (!project || saving || project.agentLocked) {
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
  return localProject(id === "empty" ? createEmptyBoard() : createStarterTemplate(id));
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
