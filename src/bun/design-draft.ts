import { previewLabel } from "../pan/summary.ts";
import { runDrc as defaultRunDrc } from "../shared/drc/index.ts";
import {
  applyBoardPatch,
  boardChanges,
  boardOpSchema,
  boardPatchSchema,
  computeProposalDiff,
  deriveBoardOps,
  sameBoardContent,
} from "../shared/model/index.ts";
import { computeConnectivity, fillAllZones } from "../shared/routing/index.ts";
import type {
  DraftBlocker,
  DraftCloseReason,
  DraftCompletion,
  DraftCounts,
  DraftDrcState,
  DraftEvent,
  DraftPhase,
  DraftPreviewSnapshot,
  DraftProjectIdentity,
  FrozenDraftReview,
} from "../shared/rpc.ts";
import type {
  BoardDocument,
  BoardOp,
  BoardPatch,
  DrcReport,
  PanProposalDiff,
  PatchErrorCode,
  PatchResult,
  ProjectStatePayload,
} from "../types.ts";

export type {
  DraftBlocker,
  DraftCloseReason,
  DraftCompletion,
  DraftCounts,
  DraftDrcState,
  DraftEvent,
  DraftPhase,
  DraftPreviewSnapshot,
  DraftProjectIdentity,
  FrozenDraftReview,
} from "../shared/rpc.ts";

export type DraftErrorCode =
  | PatchErrorCode
  | "draft-active"
  | "not-active"
  | "stale-version"
  | "frozen"
  | "cancelled"
  | "invalidated"
  | "no-changes"
  | "replay-mismatch"
  | "prepare-failed";

export interface BeginDraftRequest {
  draftId?: string;
  sessionId: string;
  turnId: string;
  project: ProjectStatePayload;
  replace?: boolean;
}

export type DraftStartResult =
  | { ok: true; draftId: string; preview: DraftPreviewSnapshot }
  | { ok: false; code: DraftErrorCode; error: string };

export interface DraftExecutionContext {
  draftId: string;
  previewVersion: number;
  baseDocument: BoardDocument;
  workingDocument: BoardDocument;
  signal: AbortSignal;
}

export interface DraftBatchRequest {
  draftId: string;
  expectedVersion?: number;
  ops: BoardOp[];
  label?: string;
}

export interface DraftAsyncMutationRequest {
  draftId: string;
  expectedVersion?: number;
  label?: string;
  prepare: (context: DraftExecutionContext) => Promise<BoardOp[]> | BoardOp[];
}

export type DraftMutationResult =
  | {
      ok: true;
      draftId: string;
      previewVersion: number;
      appliedOps: number;
      affectedIds: string[];
      document: BoardDocument;
    }
  | {
      ok: false;
      code: DraftErrorCode;
      error: string;
      draftId: string;
      previewVersion?: number;
      opIndex?: number;
    };

export interface DraftSubmitRequest {
  draftId: string;
  expectedVersion?: number;
  label?: string;
  completion?: DraftCompletion;
  blockers?: DraftBlocker[];
  refillZones?: boolean;
  currentProject?: ProjectStatePayload;
}

export type DraftSubmitResult =
  | { ok: true; review: FrozenDraftReview }
  | { ok: false; code: DraftErrorCode; error: string; draftId: string; previewVersion?: number };

export type DraftProjectSyncResult =
  | { status: "idle" }
  | { status: "unchanged"; draftId: string }
  | { status: "rebound"; draftId: string; review?: FrozenDraftReview }
  | { status: "invalidated"; draftId: string; reason: string };

export type DraftAcceptanceVerifyResult =
  | { ok: true; review: FrozenDraftReview }
  | { ok: false; code: DraftErrorCode; error: string };

export type PatchApplier = (patch: BoardPatch) => Promise<PatchResult> | PatchResult;

export type DraftAcceptResult =
  | { ok: true; review: FrozenDraftReview; patchResult: Extract<PatchResult, { ok: true }> }
  | { ok: false; code: DraftErrorCode; error: string };

export type DraftCancelResult =
  | { dropped: false; draftId?: string; phase?: DraftPhase }
  | { dropped: true; draftId: string };

export interface DesignDraftManagerOptions {
  onEvent?: (event: DraftEvent) => void;
  deriveOps?: (before: BoardDocument, after: BoardDocument) => BoardOp[];
  runDrc?: (doc: BoardDocument) => DrcReport;
  createId?: () => string;
}

interface QueuedTask {
  run: () => Promise<void>;
  cancel: (reason: DraftCloseReason) => void;
}

interface ActiveDraft {
  readonly draftId: string;
  sessionId: string;
  readonly turnId: string;
  project: DraftProjectIdentity;
  baseDocument: BoardDocument;
  workingDocument: BoardDocument;
  phase: DraftPhase;
  closeReason?: DraftCloseReason;
  previewVersion: number;
  mutationVersion: number;
  drc: DraftDrcState;
  review?: FrozenDraftReview;
  queue: QueuedTask[];
  running: boolean;
  abort?: AbortController;
}

interface ReviewBuildOptions {
  reviewId: string;
  label?: string;
  completion: DraftCompletion;
  blockers: DraftBlocker[];
  deriveOps: (before: BoardDocument, after: BoardDocument) => BoardOp[];
  runDrc: (doc: BoardDocument) => DrcReport;
}

type ReviewBuildResult =
  | { ok: true; review: FrozenDraftReview; drcAfter: DrcReport }
  | { ok: false; code: "no-changes" | "replay-mismatch"; error: string };

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function freezeTree<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) {
    freezeTree(child);
  }
  return Object.freeze(value);
}

function freezeClone<T>(value: T): T {
  return freezeTree(structuredClone(value));
}

function withBoardName(doc: BoardDocument, name: string): BoardDocument {
  return name === doc.meta.name ? doc : { ...doc, meta: { ...doc.meta, name } };
}

function cancelErrorCode(reason: DraftCloseReason): DraftErrorCode {
  if (reason === "invalidated") {
    return "invalidated";
  }
  if (reason === "accepted") {
    return "frozen";
  }
  return "cancelled";
}

function findInvalidOpIndex(ops: BoardOp[]) {
  const index = ops.findIndex((op) => !boardOpSchema.safeParse(op).success);
  return index !== -1 ? index : undefined;
}

function mutationFailure(
  draftId: string,
  code: DraftErrorCode,
  error: string,
  previewVersion?: number,
  opIndex?: number,
): DraftMutationResult {
  return { ok: false, code, error, draftId, previewVersion, opIndex };
}

function buildCounts(base: BoardDocument, current: BoardDocument): DraftCounts {
  const diff = boardChanges(base, current);
  const connectivity = computeConnectivity(current);
  const broken = new Set(connectivity.brokenNets);
  const routedNets = Object.entries(connectivity.connectedPadsByNet).filter(
    ([netId, count]) => count >= 2 && !broken.has(netId),
  ).length;
  return {
    components: current.components.length,
    nets: current.nets.length,
    routedNets,
    airwires: connectivity.unroutedCount,
    tracks: current.routes.tracks.length,
    vias: current.routes.vias.length,
    zones: current.routes.zones.length,
    art: current.art.length,
    addedIds: diff.addedIds.length,
    movedIds: diff.movedIds.length,
    removedIds: diff.removedIds.length,
  };
}

function toSnapshot(draft: ActiveDraft): DraftPreviewSnapshot {
  const phase = draft.phase === "review" ? "review" : "working";
  return freezeTree({
    draftId: draft.draftId,
    sessionId: draft.sessionId,
    turnId: draft.turnId,
    phase,
    previewVersion: draft.previewVersion,
    baseRevision: draft.baseDocument.revision,
    project: { ...draft.project },
    document: draft.workingDocument,
    drc: draft.drc,
    counts: buildCounts(draft.baseDocument, draft.workingDocument),
  });
}

function isSameProjectBase(draft: ActiveDraft, current: ProjectStatePayload) {
  const sameConversation =
    draft.project.conversationId === undefined ||
    current.conversationId === draft.project.conversationId;
  return (
    sameConversation &&
    current.projectDir === draft.project.projectDir &&
    current.document.revision === draft.baseDocument.revision &&
    sameBoardContent(draft.baseDocument, current.document)
  );
}

function isFirstSaveRename(draft: ActiveDraft, current: ProjectStatePayload) {
  if (draft.project.projectDir !== null || current.projectDir === null) {
    return false;
  }
  if (
    draft.project.conversationId === undefined ||
    current.conversationId !== draft.project.conversationId
  ) {
    return false;
  }
  if (current.document.revision !== draft.baseDocument.revision) {
    return false;
  }
  return sameBoardContent(
    withBoardName(draft.baseDocument, current.document.meta.name),
    current.document,
  );
}

function invalidationReason(draft: ActiveDraft, current: ProjectStatePayload) {
  if (current.readOnly) {
    return current.readOnlyReason ?? "Board became read-only";
  }
  if (
    draft.project.conversationId !== undefined &&
    current.conversationId !== draft.project.conversationId
  ) {
    return "Project conversation changed";
  }
  if (current.projectDir !== draft.project.projectDir) {
    return "Project directory changed";
  }
  if (current.document.revision !== draft.baseDocument.revision) {
    return "Board revision changed";
  }
  return "Board content changed";
}

function wireNormalizePatch(rawPatch: BoardPatch): BoardPatch {
  const encoded = JSON.stringify(rawPatch);
  return boardPatchSchema.parse(JSON.parse(encoded));
}

function replayDerivedPatch(base: BoardDocument, reviewed: BoardDocument, rawPatch: BoardPatch) {
  try {
    const wirePatch = wireNormalizePatch(rawPatch);
    const diff = computeProposalDiff(base, wirePatch);
    if (!sameBoardContent(diff.previewDoc, reviewed)) {
      return {
        ok: false as const,
        code: "replay-mismatch" as const,
        error: "Replayed patch did not match reviewed draft content",
      };
    }
    return { ok: true as const, diff, wirePatch };
  } catch (error) {
    return {
      ok: false as const,
      code: "replay-mismatch" as const,
      error: `Replay proof failed: ${errorMessage(error)}`,
    };
  }
}

function resolveAfterDrc(draft: ActiveDraft, runDrc: (doc: BoardDocument) => DrcReport) {
  if (draft.drc.status === "ready" && draft.drc.previewVersion === draft.previewVersion) {
    return draft.drc.report;
  }
  return freezeClone(runDrc(draft.workingDocument));
}

function composeReview(
  draft: ActiveDraft,
  options: ReviewBuildOptions,
  diff: PanProposalDiff,
  wirePatch: BoardPatch,
): { review: FrozenDraftReview; drcAfter: DrcReport } {
  const drcBefore = freezeClone(options.runDrc(draft.baseDocument));
  const drcAfter = resolveAfterDrc(draft, options.runDrc);
  const proposal: PanProposalDiff = {
    ...diff,
    patch: wirePatch,
    drcBefore: drcBefore.violations.length,
    drcAfter: drcAfter.violations.length,
  };
  const review = freezeClone<FrozenDraftReview>({
    reviewId: options.reviewId,
    draftId: draft.draftId,
    sessionId: draft.sessionId,
    turnId: draft.turnId,
    previewVersion: draft.previewVersion,
    baseRevision: draft.baseDocument.revision,
    project: { ...draft.project },
    completion: options.completion,
    blockers: options.blockers,
    proposal,
    drcBefore,
    drcAfter,
  });
  return { review, drcAfter };
}

function buildFrozenReview(draft: ActiveDraft, options: ReviewBuildOptions): ReviewBuildResult {
  const { baseDocument, workingDocument } = draft;
  const ops = options.deriveOps(baseDocument, workingDocument);
  if (ops.length === 0) {
    return { ok: false, code: "no-changes", error: "Draft has no board changes to submit" };
  }
  const rawPatch: BoardPatch = {
    baseRevision: baseDocument.revision,
    ops,
    label: options.label ?? previewLabel(baseDocument, workingDocument),
    source: "pan",
  };
  const replayed = replayDerivedPatch(baseDocument, workingDocument, rawPatch);
  if (!replayed.ok) {
    return replayed;
  }
  return { ok: true, ...composeReview(draft, options, replayed.diff, replayed.wirePatch) };
}

async function runNextTask(draft: ActiveDraft) {
  const task = draft.queue.shift();
  if (task) {
    await task.run();
  }
}

async function drainDraftQueue(draft: ActiveDraft) {
  draft.running = true;
  try {
    while (draft.queue.length > 0) {
      await runNextTask(draft);
    }
  } finally {
    draft.running = false;
  }
}

async function enqueueTask<T>(
  draft: ActiveDraft,
  execute: () => Promise<T>,
  onCancel: (reason: DraftCloseReason) => T,
): Promise<T> {
  return await new Promise<T>((resolve) => {
    draft.queue.push({
      run: async () => {
        resolve(await execute());
      },
      cancel: (reason) => {
        resolve(onCancel(reason));
      },
    });
    if (!draft.running) {
      void drainDraftQueue(draft);
    }
  });
}

async function runPrepare(draft: ActiveDraft, request: DraftAsyncMutationRequest) {
  const controller = new AbortController();
  draft.abort = controller;
  try {
    const ops = await request.prepare({
      draftId: draft.draftId,
      previewVersion: draft.previewVersion,
      baseDocument: draft.baseDocument,
      workingDocument: draft.workingDocument,
      signal: controller.signal,
    });
    return { ok: true as const, ops, aborted: controller.signal.aborted };
  } catch (error) {
    const code = controller.signal.aborted
      ? cancelErrorCode(draft.closeReason ?? "cancelled")
      : "prepare-failed";
    return {
      ok: false as const,
      failure: mutationFailure(draft.draftId, code, errorMessage(error), draft.previewVersion),
    };
  } finally {
    if (draft.abort === controller) {
      draft.abort = undefined;
    }
  }
}

function refillDraftZones(draft: ActiveDraft) {
  if (draft.workingDocument.routes.zones.length === 0) {
    return;
  }
  const refilled = fillAllZones(draft.workingDocument);
  if (sameBoardContent(refilled, draft.workingDocument)) {
    return;
  }
  draft.workingDocument = freezeClone(refilled);
  draft.previewVersion += 1;
  draft.mutationVersion += 1;
  draft.drc = freezeTree({ status: "pending", previewVersion: draft.previewVersion });
}

function checkWritableGuard(
  draft: ActiveDraft,
  expectedVersion?: number,
): { code: DraftErrorCode; error: string } | null {
  if (draft.phase === "review") {
    return { code: "frozen", error: "Draft is frozen for review" };
  }
  if (draft.phase === "closed") {
    const code = cancelErrorCode(draft.closeReason ?? "cancelled");
    return { code, error: `Draft is ${draft.closeReason ?? "closed"}` };
  }
  if (expectedVersion !== undefined && expectedVersion !== draft.previewVersion) {
    return {
      code: "stale-version",
      error: `Expected previewVersion ${expectedVersion}, current is ${draft.previewVersion}`,
    };
  }
  return null;
}

class DesignDraftManager {
  private readonly onEvent?: (event: DraftEvent) => void;
  private readonly deriveOps: (before: BoardDocument, after: BoardDocument) => BoardOp[];
  private readonly runDrc: (doc: BoardDocument) => DrcReport;
  private readonly createId: () => string;
  private readonly readOnlyReason?: string;
  private active?: ActiveDraft;

  constructor(options: DesignDraftManagerOptions = {}, readOnlyReason?: string) {
    this.onEvent = options.onEvent;
    this.deriveOps = options.deriveOps ?? deriveBoardOps;
    this.runDrc = options.runDrc ?? defaultRunDrc;
    this.createId = options.createId ?? (() => crypto.randomUUID());
    this.readOnlyReason = readOnlyReason;
  }

  getSnapshot(): DraftPreviewSnapshot | null {
    return this.active ? toSnapshot(this.active) : null;
  }

  getReview(): FrozenDraftReview | null {
    return this.active?.phase === "review" ? (this.active.review ?? null) : null;
  }

  getBaseDocument(): BoardDocument | null {
    return this.active ? this.active.baseDocument : null;
  }

  setSessionId(draftId: string, sessionId: string): boolean {
    const draft = this.matchingDraft(draftId);
    if (!draft || draft.phase === "closed") {
      return false;
    }
    draft.sessionId = sessionId;
    return true;
  }

  beginDraft(request: BeginDraftRequest): DraftStartResult {
    if (request.project.readOnly) {
      return {
        ok: false,
        code: "read-only",
        error: request.project.readOnlyReason ?? "Board is read-only",
      };
    }
    if (this.active) {
      if (!request.replace) {
        return { ok: false, code: "draft-active", error: "A draft is already active" };
      }
      this.closeDraft(this.active, "discarded");
    }
    const draft = this.createDraft(request);
    this.active = draft;
    const preview = toSnapshot(draft);
    this.emit({ kind: "started", preview });
    return { ok: true, draftId: draft.draftId, preview };
  }

  async applyBatch(request: DraftBatchRequest): Promise<DraftMutationResult> {
    return this.runMutation({
      draftId: request.draftId,
      expectedVersion: request.expectedVersion,
      label: request.label,
      prepare: () => request.ops,
    });
  }

  async runMutation(request: DraftAsyncMutationRequest): Promise<DraftMutationResult> {
    if (this.readOnlyReason !== undefined) {
      return mutationFailure(request.draftId, "read-only", this.readOnlyReason, 0);
    }
    const draft = this.matchingDraft(request.draftId);
    if (!draft) {
      return mutationFailure(request.draftId, "not-active", "Draft is not active");
    }
    if (draft.phase === "review") {
      return mutationFailure(
        draft.draftId,
        "frozen",
        "Draft is frozen for review",
        draft.previewVersion,
      );
    }
    return enqueueTask(
      draft,
      async () => this.executeMutation(draft, request),
      (reason) =>
        mutationFailure(
          draft.draftId,
          cancelErrorCode(reason),
          `Draft was ${reason}`,
          draft.previewVersion,
        ),
    );
  }

  recordDrcResult(draftId: string, previewVersion: number, report: DrcReport): boolean {
    if (this.readOnlyReason !== undefined) {
      return false;
    }
    const draft = this.matchingDraft(draftId);
    if (!draft || draft.phase !== "working" || draft.previewVersion !== previewVersion) {
      return false;
    }
    const frozenReport = freezeClone(report);
    draft.drc = freezeTree({ status: "ready", previewVersion, report: frozenReport });
    this.emit({ kind: "drc", draftId, previewVersion, report: frozenReport });
    return true;
  }

  async submit(request: DraftSubmitRequest): Promise<DraftSubmitResult> {
    if (this.readOnlyReason !== undefined) {
      return {
        ok: false,
        code: "read-only",
        error: this.readOnlyReason,
        draftId: request.draftId,
        previewVersion: 0,
      };
    }
    const draft = this.matchingDraft(request.draftId);
    if (!draft) {
      return {
        ok: false,
        code: "not-active",
        error: "Draft is not active",
        draftId: request.draftId,
      };
    }
    return enqueueTask(
      draft,
      async () => this.executeSubmit(draft, request),
      (reason) => ({
        ok: false,
        code: cancelErrorCode(reason),
        error: `Draft was ${reason}`,
        draftId: draft.draftId,
        previewVersion: draft.previewVersion,
      }),
    );
  }

  syncProject(project: ProjectStatePayload): DraftProjectSyncResult {
    const draft = this.active;
    if (!draft) {
      return { status: "idle" };
    }
    if (!project.readOnly && isSameProjectBase(draft, project)) {
      return { status: "unchanged", draftId: draft.draftId };
    }
    if (!project.readOnly && isFirstSaveRename(draft, project)) {
      return this.rebindFirstSave(draft, project);
    }
    const reason = invalidationReason(draft, project);
    this.closeDraft(draft, "invalidated", reason);
    return { status: "invalidated", draftId: draft.draftId, reason };
  }

  verifyForAcceptance(draftId: string, project: ProjectStatePayload): DraftAcceptanceVerifyResult {
    const draft = this.matchingDraft(draftId);
    if (!draft) {
      return { ok: false, code: "not-active", error: "Draft is not active" };
    }
    if (draft.phase !== "review" || !draft.review) {
      return { ok: false, code: "validation", error: "Draft is not frozen for review" };
    }
    const synced = this.syncProject(project);
    if (synced.status === "invalidated") {
      return { ok: false, code: "invalidated", error: synced.reason };
    }
    if (!draft.review) {
      return { ok: false, code: "invalidated", error: "Review is no longer available" };
    }
    return { ok: true, review: draft.review };
  }

  async accept(
    draftId: string,
    project: ProjectStatePayload,
    applyPatch: PatchApplier,
  ): Promise<DraftAcceptResult> {
    const verified = this.verifyForAcceptance(draftId, project);
    if (!verified.ok) {
      return verified;
    }
    const { review } = verified;
    const patchResult = await applyPatch(structuredClone(review.proposal.patch));
    return this.finishAccept(draftId, review, patchResult);
  }

  completeAccepted(draftId: string): boolean {
    const draft = this.matchingDraft(draftId);
    if (!draft || draft.phase !== "review") {
      return false;
    }
    this.closeDraft(draft, "accepted");
    return true;
  }

  cancelTurn(turnId?: string): DraftCancelResult {
    return this.dropWorkingDraft("cancelled", turnId);
  }

  endTurn(turnId: string): DraftCancelResult {
    return this.dropWorkingDraft("turn-ended", turnId);
  }

  discard(draftId?: string): boolean {
    const draft = this.active;
    if (!draft || (draftId !== undefined && draft.draftId !== draftId)) {
      return false;
    }
    this.closeDraft(draft, "discarded");
    return true;
  }

  private createDraft(request: BeginDraftRequest): ActiveDraft {
    const baseDocument = freezeClone(request.project.document);
    return {
      draftId: request.draftId ?? this.createId(),
      sessionId: request.sessionId,
      turnId: request.turnId,
      project: {
        conversationId: request.project.conversationId,
        projectDir: request.project.projectDir,
      },
      baseDocument,
      workingDocument: baseDocument,
      phase: "working",
      previewVersion: 0,
      mutationVersion: 0,
      drc: freezeTree({ status: "pending", previewVersion: 0 }),
      queue: [],
      running: false,
    };
  }

  private matchingDraft(draftId: string) {
    return this.active?.draftId === draftId ? this.active : undefined;
  }

  private emit(event: DraftEvent) {
    this.onEvent?.(event);
  }

  private dropWorkingDraft(reason: "cancelled" | "turn-ended", turnId?: string): DraftCancelResult {
    const draft = this.active;
    if (!draft || (turnId !== undefined && draft.turnId !== turnId)) {
      return { dropped: false };
    }
    if (draft.phase !== "working") {
      return { dropped: false, draftId: draft.draftId, phase: draft.phase };
    }
    this.closeDraft(draft, reason);
    return { dropped: true, draftId: draft.draftId };
  }

  private closeDraft(draft: ActiveDraft, reason: DraftCloseReason, error?: string) {
    if (draft.phase === "closed") {
      return;
    }
    draft.phase = "closed";
    draft.closeReason = reason;
    draft.abort?.abort();
    draft.abort = undefined;
    if (this.active === draft) {
      this.active = undefined;
    }
    for (const task of draft.queue.splice(0)) {
      task.cancel(reason);
    }
    this.emit({ kind: "closed", draftId: draft.draftId, reason, error });
  }

  private async executeMutation(
    draft: ActiveDraft,
    request: DraftAsyncMutationRequest,
  ): Promise<DraftMutationResult> {
    const preGuard = this.guardActiveMutation(draft, request.expectedVersion);
    if (preGuard) {
      return preGuard;
    }
    const { mutationVersion } = draft;
    const prepared = await runPrepare(draft, request);
    if (!prepared.ok) {
      return prepared.failure;
    }
    const postGuard = this.guardPostAwait(draft, mutationVersion, prepared.aborted);
    if (postGuard) {
      return postGuard;
    }
    return this.commitOps(draft, prepared.ops, request.label);
  }

  private guardActiveMutation(
    draft: ActiveDraft,
    expectedVersion?: number,
  ): DraftMutationResult | null {
    if (this.active !== draft) {
      const code = cancelErrorCode(draft.closeReason ?? "cancelled");
      return mutationFailure(draft.draftId, code, "Draft is no longer active");
    }
    const guard = checkWritableGuard(draft, expectedVersion);
    return guard
      ? mutationFailure(draft.draftId, guard.code, guard.error, draft.previewVersion)
      : null;
  }

  private guardPostAwait(
    draft: ActiveDraft,
    expectedMutationVersion: number,
    aborted: boolean,
  ): DraftMutationResult | null {
    if (aborted || this.active !== draft) {
      const code = cancelErrorCode(draft.closeReason ?? "cancelled");
      return mutationFailure(
        draft.draftId,
        code,
        `Draft was ${draft.closeReason ?? "cancelled"}`,
        draft.previewVersion,
      );
    }
    if (draft.mutationVersion !== expectedMutationVersion) {
      return mutationFailure(
        draft.draftId,
        "stale-version",
        `Expected previewVersion ${expectedMutationVersion}, current is ${draft.previewVersion}`,
        draft.previewVersion,
      );
    }
    return this.guardActiveMutation(draft);
  }

  private commitOps(draft: ActiveDraft, ops: BoardOp[], label?: string): DraftMutationResult {
    if (ops.length === 0) {
      return {
        ok: true,
        draftId: draft.draftId,
        previewVersion: draft.previewVersion,
        appliedOps: 0,
        affectedIds: [],
        document: draft.workingDocument,
      };
    }
    const result = applyBoardPatch(draft.workingDocument, {
      baseRevision: draft.workingDocument.revision,
      ops,
      label,
      source: "pan",
    });
    if (!result.ok) {
      return mutationFailure(
        draft.draftId,
        result.code,
        result.error,
        draft.previewVersion,
        findInvalidOpIndex(ops),
      );
    }
    return this.publishWorkingDocument(draft, result);
  }

  private publishWorkingDocument(
    draft: ActiveDraft,
    result: Extract<PatchResult, { ok: true }>,
  ): DraftMutationResult {
    draft.workingDocument = freezeClone(result.document);
    draft.previewVersion += 1;
    draft.mutationVersion += 1;
    draft.drc = freezeTree({ status: "pending", previewVersion: draft.previewVersion });
    this.emit({ kind: "preview", preview: toSnapshot(draft) });
    return {
      ok: true,
      draftId: draft.draftId,
      previewVersion: draft.previewVersion,
      appliedOps: result.summary.appliedOps,
      affectedIds: [...result.summary.affectedIds],
      document: draft.workingDocument,
    };
  }

  private executeSubmit(draft: ActiveDraft, request: DraftSubmitRequest): DraftSubmitResult {
    if (request.currentProject) {
      const synced = this.syncProject(request.currentProject);
      if (synced.status === "invalidated") {
        return { ok: false, code: "invalidated", error: synced.reason, draftId: draft.draftId };
      }
    }
    const guard = this.guardActiveMutation(draft, request.expectedVersion);
    if (guard && !guard.ok) {
      return guard;
    }
    if (request.refillZones) {
      refillDraftZones(draft);
    }
    return this.freezeReview(draft, request);
  }

  private freezeReview(draft: ActiveDraft, request: DraftSubmitRequest): DraftSubmitResult {
    const built = buildFrozenReview(draft, {
      reviewId: this.createId(),
      label: request.label,
      completion: request.completion ?? "ready",
      blockers: request.blockers ?? [],
      deriveOps: this.deriveOps,
      runDrc: this.runDrc,
    });
    if (!built.ok) {
      if (built.code === "replay-mismatch") {
        this.closeDraft(draft, "invalidated", built.error);
      }
      return {
        ok: false,
        code: built.code,
        error: built.error,
        draftId: draft.draftId,
        previewVersion: draft.previewVersion,
      };
    }
    draft.drc = freezeTree({
      status: "ready",
      previewVersion: draft.previewVersion,
      report: built.drcAfter,
    });
    draft.phase = "review";
    draft.review = built.review;
    this.emit({ kind: "frozen", preview: toSnapshot(draft), review: built.review });
    return { ok: true, review: built.review };
  }

  private rebindFirstSave(
    draft: ActiveDraft,
    project: ProjectStatePayload,
  ): DraftProjectSyncResult {
    const oldName = draft.baseDocument.meta.name;
    const savedName = project.document.meta.name;
    draft.project = { conversationId: project.conversationId, projectDir: project.projectDir };
    draft.baseDocument = freezeClone(project.document);
    if (draft.workingDocument.meta.name === oldName && savedName !== oldName) {
      draft.workingDocument = freezeClone(withBoardName(draft.workingDocument, savedName));
      draft.previewVersion += 1;
      draft.drc = freezeTree({ status: "pending", previewVersion: draft.previewVersion });
    }
    return draft.phase === "review" && draft.review
      ? this.rebuildFrozenReview(draft, draft.review)
      : this.emitReboundWorking(draft);
  }

  private emitReboundWorking(draft: ActiveDraft): DraftProjectSyncResult {
    this.emit({ kind: "rebound", preview: toSnapshot(draft) });
    return { status: "rebound", draftId: draft.draftId };
  }

  private rebuildFrozenReview(
    draft: ActiveDraft,
    previous: FrozenDraftReview,
  ): DraftProjectSyncResult {
    const built = buildFrozenReview(draft, {
      reviewId: previous.reviewId,
      label: previous.proposal.patch.label,
      completion: previous.completion,
      blockers: [...previous.blockers],
      deriveOps: this.deriveOps,
      runDrc: this.runDrc,
    });
    if (!built.ok) {
      this.closeDraft(draft, "invalidated", built.error);
      return { status: "invalidated", draftId: draft.draftId, reason: built.error };
    }
    draft.drc = freezeTree({
      status: "ready",
      previewVersion: draft.previewVersion,
      report: built.drcAfter,
    });
    draft.review = built.review;
    this.emit({ kind: "rebound", preview: toSnapshot(draft), review: built.review });
    return { status: "rebound", draftId: draft.draftId, review: built.review };
  }

  private failAccept(
    draft: ActiveDraft,
    code: DraftErrorCode,
    error: string,
    invalidate: boolean,
  ): DraftAcceptResult {
    if (invalidate) {
      this.closeDraft(draft, "invalidated", error);
    }
    return { ok: false, code, error };
  }

  private finishAccept(
    draftId: string,
    review: FrozenDraftReview,
    patchResult: PatchResult,
  ): DraftAcceptResult {
    const draft = this.matchingDraft(draftId);
    if (!draft || draft.phase !== "review") {
      return { ok: false, code: "invalidated", error: "Draft changed during acceptance" };
    }
    if (!patchResult.ok) {
      const invalidate = patchResult.code === "stale-revision" || patchResult.code === "read-only";
      return this.failAccept(draft, patchResult.code, patchResult.error, invalidate);
    }
    if (!sameBoardContent(patchResult.document, review.proposal.previewDoc)) {
      return this.failAccept(
        draft,
        "replay-mismatch",
        "Accepted board did not match reviewed proposal",
        true,
      );
    }
    this.closeDraft(draft, "accepted");
    return { ok: true, review, patchResult };
  }
  seedReadOnlyInspection(project: ProjectStatePayload, turnId: string) {
    this.active = this.createDraft({ sessionId: "", turnId, project });
  }
}

export function createDesignDraftManager(options: DesignDraftManagerOptions = {}) {
  return new DesignDraftManager(options);
}

export function createReadOnlyDraftManager(project: ProjectStatePayload, turnId: string) {
  const manager = new DesignDraftManager({}, project.readOnlyReason ?? "Board is read-only");
  manager.seedReadOnlyInspection(project, turnId);
  return manager;
}
