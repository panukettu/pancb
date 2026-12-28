import { lstatSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  createPanBridge,
  redactCredentials,
  startPanDaemon,
  type PanCallbacks,
  type PanRequest,
} from "../pan/index.ts";
import { createDrcRunner, runDrc } from "../shared/drc/index.ts";
import { boardName } from "../shared/export/gerber.ts";
import { buildFabPackage } from "../shared/export/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  applyBoardPatch,
  createEmptyBoard,
  createStarterTemplate,
  sameBoardContent,
  type StarterChoice,
} from "../shared/model/index.ts";
import {
  DISK_EDIT_CONFLICT,
  type AppRPC,
  type DraftEvent,
  type DraftPreviewSnapshot,
  type ExportFabRequest,
  type ExportStepRequest,
  type FrozenDraftReview,
  type PanConversationRequest,
  type PanExchange,
} from "../shared/rpc.ts";
import type {
  AppSettings,
  BoardDocument,
  BoardPatch,
  DrcReport,
  PatchResult,
  ProjectStatePayload,
  StepExportReport,
} from "../types.ts";
import { createDesignDraftManager, createReadOnlyDraftManager } from "./design-draft.ts";
import { createPcbTools } from "./pcb-tools.ts";
import {
  BoardConflictError,
  createProject,
  loadProject,
  loadUserKeybindings,
  loadUserSettings,
  readConversation,
  safeProjectPath,
  saveBoardAtomic,
  saveNewProject,
  saveUserSettings,
  watchProjectBoard,
  writeConversation,
} from "./project.ts";
import { STEP_JOB, parseStepOutput, type StepJob } from "./step-protocol.ts";

type Requests = AppRPC["bun"]["requests"];
type Prompt = Requests["panSendPrompt"]["params"];
type PromptResponse = Requests["panSendPrompt"]["response"];
type Messages = AppRPC["webview"]["messages"];
type Sender = { [K in keyof Messages]?: (payload: Messages[K]) => void };

interface ActiveTurn extends PanConversationRequest {
  turnId: string;
  draftId?: string;
  sessionId?: string;
  cancelled?: boolean;
}

const STEP_TIMEOUT_MS = 120_000;
const DEFAULT_DRAFT_COALESCE_MS = 16;

interface StepRunner {
  closed: boolean;
  active?: Bun.Subprocess;
  timeoutMs: number;
}

function spawnStep(entry: string, job: StepJob) {
  return Bun.spawn([process.execPath, entry, STEP_JOB], {
    stdin: new Blob([JSON.stringify(job)]),
    stdout: "pipe",
    stderr: "pipe",
  });
}

type StepChild = ReturnType<typeof spawnStep>;

async function readStepResult(child: StepChild, runner: StepRunner) {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, runner.timeoutMs);
  try {
    const [code, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return finishStepResult(runner.closed, timedOut, code, output, error);
  } finally {
    clearTimeout(timer);
    if (runner.active === child) {
      runner.active = undefined;
    }
  }
}

function finishStepResult(
  closed: boolean,
  timedOut: boolean,
  code: number,
  output: string,
  error: string,
) {
  if (closed) {
    throw new Error("App closed");
  }
  if (timedOut) {
    throw new Error("STEP export timed out");
  }
  if (code !== 0) {
    throw new Error(error.trim() || `STEP export exited with code ${code}`);
  }
  return parseStepOutput(output);
}

async function runStep(
  entry: string,
  job: StepJob,
  runner: StepRunner,
  previous?: Promise<StepExportReport>,
): Promise<StepExportReport> {
  if (previous) {
    await Promise.allSettled([previous]);
  }
  if (runner.closed) {
    throw new Error("App closed");
  }
  const child = spawnStep(entry, job);
  runner.active = child;
  return readStepResult(child, runner);
}

class DraftRelay {
  private readonly coalesceMs: number;
  private readonly emit: (event: DraftEvent) => void;
  private readonly onPreviewFlushed: (preview: DraftPreviewSnapshot) => void;
  private pending?: Extract<DraftEvent, { kind: "preview" }>;
  private timer?: ReturnType<typeof setTimeout>;
  private microQueued = false;
  private lastDraftId = "";
  private lastVersion = -1;

  constructor(
    coalesceMs: number,
    emit: (event: DraftEvent) => void,
    onPreviewFlushed: (preview: DraftPreviewSnapshot) => void,
  ) {
    this.coalesceMs = coalesceMs;
    this.emit = emit;
    this.onPreviewFlushed = onPreviewFlushed;
  }

  push(event: DraftEvent) {
    if (event.kind === "preview") {
      this.queuePreview(event);
      return;
    }
    if (event.kind === "drc") {
      this.pushDrc(event);
      return;
    }
    this.pushBoundary(event);
  }

  close() {
    this.clearTimer();
    this.pending = undefined;
  }

  private queuePreview(event: Extract<DraftEvent, { kind: "preview" }>) {
    this.pending = event;
    if (this.coalesceMs <= 0) {
      if (!this.microQueued) {
        this.microQueued = true;
        queueMicrotask(() => {
          this.microQueued = false;
          this.flushPending();
        });
      }
      return;
    }
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.flushPending();
      }, this.coalesceMs);
    }
  }

  private pushDrc(event: Extract<DraftEvent, { kind: "drc" }>) {
    const queued = this.pending?.preview;
    if (queued && queued.draftId === event.draftId) {
      if (queued.previewVersion > event.previewVersion) {
        return;
      }
      if (queued.previewVersion === event.previewVersion) {
        this.flushMatchingPreview();
      }
    } else if (event.draftId === this.lastDraftId && event.previewVersion < this.lastVersion) {
      return;
    }
    this.emit(event);
  }

  private flushMatchingPreview() {
    this.clearTimer();
    const next = this.pending;
    this.pending = undefined;
    if (!next) {
      return;
    }
    this.recordSent(next.preview);
    this.emit(next);
  }

  private pushBoundary(event: Exclude<DraftEvent, { kind: "preview" } | { kind: "drc" }>) {
    this.clearTimer();
    if (event.kind === "frozen") {
      this.deliverFinalPreview(event.preview);
      this.emit(event);
      return;
    }
    if (event.kind === "closed") {
      this.dropPendingFor(event.draftId);
      this.emit(event);
      return;
    }
    this.emitBoundaryPreview(event);
  }

  private emitBoundaryPreview(
    event: Extract<DraftEvent, { kind: "started" } | { kind: "rebound" }>,
  ) {
    this.pending = undefined;
    this.recordSent(event.preview);
    this.emit(event);
    if (event.preview.phase === "working" && event.preview.drc.status === "pending") {
      this.onPreviewFlushed(event.preview);
    }
  }

  private deliverFinalPreview(preview: DraftPreviewSnapshot) {
    const queued = this.pending?.preview;
    this.pending = undefined;
    const candidate =
      queued &&
      queued.draftId === preview.draftId &&
      queued.previewVersion >= preview.previewVersion
        ? queued
        : preview;
    if (candidate.draftId !== this.lastDraftId || candidate.previewVersion > this.lastVersion) {
      this.recordSent(candidate);
      this.emit({ kind: "preview", preview: candidate });
    }
  }

  private flushPending() {
    const next = this.pending;
    this.pending = undefined;
    if (!next) {
      return;
    }
    this.recordSent(next.preview);
    this.emit(next);
    this.onPreviewFlushed(next.preview);
  }

  private dropPendingFor(draftId: string) {
    if (this.pending?.preview.draftId === draftId) {
      this.pending = undefined;
    }
    if (this.lastDraftId === draftId) {
      this.lastDraftId = "";
      this.lastVersion = -1;
    }
  }

  private recordSent(preview: DraftPreviewSnapshot) {
    this.lastDraftId = preview.draftId;
    this.lastVersion = preview.previewVersion;
  }

  private clearTimer() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}

interface AppDependencies {
  stepEntry?: string;
  stepTimeoutMs?: number;
  configDir?: string;
  send?: Sender;
  pan?: ReturnType<typeof createPanBridge>;
  onError?: (error: unknown) => void;
  draftCoalesceMs?: number;
  runDraftDrc?: (doc: BoardDocument) => Promise<DrcReport> | DrcReport;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function readBoard(projectDir: string): ProjectStatePayload {
  const loaded = loadProject(projectDir);
  if ("unsupportedLayout" in loaded) {
    throw new Error(loaded.readOnlyReason);
  }
  const { document, readOnly, readOnlyReason } = loaded;
  return { projectDir, document, readOnly, readOnlyReason, dirty: false };
}

const staleBoard: PatchResult = {
  ok: false,
  code: "stale-revision",
  error: DISK_EDIT_CONFLICT,
};

function checkExportDestination(dir: string, files: string[]) {
  for (const file of files) {
    if (lstatSync(path.join(dir, file), { throwIfNoEntry: false })) {
      throw new Error(`${file} already exists. Choose another export folder.`);
    }
  }
}

function exportPath(dir: string | null, file = "") {
  if (!dir) {
    throw new Error("Save the project or select an export destination");
  }
  return safeProjectPath(dir, path.join("exports", file));
}

function directoryId(dir: string) {
  const { dev, ino } = statSync(dir, { bigint: true });
  return `${dev}:${ino}`;
}

function namedBoard(document: BoardDocument, name: string) {
  return name === document.meta.name ? document : { ...document, meta: { ...document.meta, name } };
}

function unsaved(document: BoardDocument): ProjectStatePayload {
  return {
    conversationId: crypto.randomUUID(),
    projectDir: null,
    document,
    dirty: false,
    readOnly: false,
  };
}

function matchesFrozenPatch(patch: BoardPatch, review: FrozenDraftReview) {
  return (
    patch.baseRevision === review.baseRevision &&
    JSON.stringify(patch.ops) === JSON.stringify(review.proposal.patch.ops)
  );
}

function matchesCancelTarget(turn: ActiveTurn, req: Requests["panCancel"]["params"]) {
  if (req.sessionId) {
    return turn.sessionId === req.sessionId;
  }
  return Boolean(req.conversationId && turn.conversationId === req.conversationId);
}

function resolveFirstSavePath(dir?: string) {
  if (!dir) {
    throw new Error("No project directory selected");
  }
  const projectDir = path.resolve(dir);
  const name = path.basename(projectDir);
  if (!name.trim()) {
    throw new Error("Enter a project name");
  }
  return { projectDir, name };
}

function defaultStepConfig(deps: AppDependencies) {
  return {
    stepEntry: deps.stepEntry ?? path.join(import.meta.dir, "index.ts"),
    stepRunner: { closed: false, timeoutMs: deps.stepTimeoutMs ?? STEP_TIMEOUT_MS },
    configDir: deps.configDir ?? path.join(homedir(), ".config", "pancb"),
    send: deps.send ?? {},
  };
}

function defaultPanConfig(deps: AppDependencies) {
  return {
    pan: deps.pan ?? createPanBridge(),
    onError: deps.onError ?? ((error: unknown) => process.emitWarning(message(error))),
    runDraftDrcFn: deps.runDraftDrc ?? ((doc: BoardDocument) => runDrc(doc)),
    draftCoalesceMs: deps.draftCoalesceMs ?? DEFAULT_DRAFT_COALESCE_MS,
  };
}

interface WatchedProject {
  id: string;
  close: () => void;
}

class AppController {
  private readonly configDir: string;
  private readonly stepEntry: string;
  private readonly stepRunner: StepRunner;
  private stepPending?: Promise<StepExportReport>;
  private readonly send: Sender;
  private readonly pan: ReturnType<typeof createPanBridge>;
  private readonly onError: (error: unknown) => void;
  private readonly runDraftDrcFn: (doc: BoardDocument) => Promise<DrcReport> | DrcReport;
  private readonly relay: DraftRelay;
  private readonly drafts: ReturnType<typeof createDesignDraftManager>;
  private drcSeq = 0;
  private draftDrcSeq = 0;
  private hadFrozenReview = false;
  private pendingReviewOutcome?: PanRequest["reviewOutcome"];
  private exchanges: PanExchange[] = [];
  private activeTurn?: ActiveTurn;
  private watched?: WatchedProject;
  private runner = createDrcRunner();
  private project = unsaved(createStarterTemplate(DEFAULT_STARTER_TEMPLATE_ID));

  constructor(deps: AppDependencies) {
    const step = defaultStepConfig(deps);
    const pan = defaultPanConfig(deps);
    this.stepEntry = step.stepEntry;
    this.stepRunner = step.stepRunner;
    this.configDir = step.configDir;
    this.send = step.send;
    this.pan = pan.pan;
    this.onError = pan.onError;
    this.runDraftDrcFn = pan.runDraftDrcFn;
    this.relay = new DraftRelay(
      pan.draftCoalesceMs,
      (event) => this.send.panDraftEvent?.(event),
      (preview) => {
        void this.refreshDraftDrc(preview);
      },
    );
    this.drafts = createDesignDraftManager({
      onEvent: (event) => this.handleDraftEvent(event),
    });
  }

  private handleDraftEvent(event: DraftEvent) {
    if (event.kind === "frozen") {
      this.hadFrozenReview = true;
    } else if (event.kind === "closed") {
      const { reason } = event;
      if (
        this.hadFrozenReview &&
        (reason === "accepted" || reason === "discarded" || reason === "invalidated")
      ) {
        this.pendingReviewOutcome = reason;
      }
      this.hadFrozenReview = false;
    }
    this.relay.push(event);
  }

  getProject = () => this.project;

  private publish(project: ProjectStatePayload) {
    this.project = project;
    this.drafts.syncProject(project);
    this.send.projectChanged?.(project);
  }

  private resetConversationSession() {
    if (this.activeTurn) {
      const turn = this.activeTurn;
      this.activeTurn = undefined;
      this.drafts.cancelTurn(turn.turnId);
      if (turn.sessionId) {
        void this.pan.cancelSession(turn.sessionId);
      }
    }
    this.pendingReviewOutcome = undefined;
    this.pan.reset();
  }

  private replace(project: ProjectStatePayload) {
    if (project.conversationId !== this.project.conversationId) {
      this.resetConversationSession();
    }
    this.runner = createDrcRunner();
    this.draftDrcSeq += 1;
    this.publish(project);
    void this.refreshDrc();
    return project;
  }

  private syncFromDisk() {
    const { projectDir } = this.project;
    if (!projectDir) {
      return false;
    }
    if (directoryId(projectDir) !== this.watched?.id) {
      throw new Error("Project folder changed. Reopen the project.");
    }
    const current = readBoard(projectDir);
    if (
      current.readOnly === this.project.readOnly &&
      Bun.deepEquals(current.document, this.project.document)
    ) {
      return false;
    }
    this.replace({ ...current, conversationId: this.project.conversationId });
    return true;
  }

  private reportError(error: unknown) {
    if (!this.stepRunner.closed) {
      this.onError(error);
    }
  }

  private reload(entry: WatchedProject) {
    if (this.stepRunner.closed || this.watched !== entry) {
      return;
    }
    try {
      this.syncFromDisk();
    } catch (error) {
      this.reportError(error);
    }
  }

  private startWatch(projectDir: string): WatchedProject {
    const entry: WatchedProject = { id: directoryId(projectDir), close: () => undefined };
    entry.close = watchProjectBoard(projectDir, () => this.reload(entry));
    return entry;
  }

  openProject(dir: string) {
    const projectDir = path.resolve(dir);
    const entry = this.startWatch(projectDir);
    try {
      const project = readBoard(projectDir);
      const history = readConversation(this.configDir, projectDir);
      this.watched?.close();
      this.watched = entry;
      this.exchanges = history;
      return this.replace({ ...project, conversationId: crypto.randomUUID() });
    } catch (error) {
      entry.close();
      throw error;
    }
  }

  private watch(projectDir: string) {
    const entry = this.startWatch(projectDir);
    this.watched?.close();
    this.watched = entry;
  }

  private create(dir: string, project: ProjectStatePayload) {
    const projectDir = path.resolve(dir);
    createProject(projectDir, project.document);
    this.watch(projectDir);
    this.exchanges = [];
    this.persistConversation(projectDir);
    return this.replace({ ...project, projectDir, dirty: false });
  }

  newProject({ name, dir, templateId }: Requests["newProject"]["params"]) {
    const document = this.starterBoard(name, templateId);
    if (!dir) {
      this.watched?.close();
      this.watched = undefined;
      this.exchanges = [];
      return this.replace(unsaved(document));
    }
    return this.create(dir, unsaved(document));
  }

  private starterBoard(name: string, templateId: StarterChoice = "empty") {
    if (templateId === "empty") {
      return createEmptyBoard(name, loadUserSettings(this.configDir).defaultFabProfile);
    }
    return createStarterTemplate(templateId);
  }

  private firstSave(dir?: string) {
    const { projectDir, name } = resolveFirstSavePath(dir);
    const document = namedBoard(this.project.document, name);
    saveNewProject(projectDir, document);
    this.watch(projectDir);
    this.persistConversation(projectDir);
    this.project = { ...this.project, projectDir, document, dirty: false };
    this.drafts.syncProject(this.project);
    return { projectDir, name };
  }

  saveProject(dir?: string): Requests["saveProject"]["response"] {
    try {
      this.syncFromDisk();
      const { projectDir, document, readOnly, readOnlyReason } = this.project;
      if (readOnly) {
        return { ok: false, error: readOnlyReason ?? "Read-only project" };
      }
      if (projectDir) {
        saveBoardAtomic(projectDir, document, document.revision);
        return { ok: true, projectDir, name: document.meta.name };
      }
      return { ok: true, ...this.firstSave(dir) };
    } catch (error) {
      return { ok: false, error: message(error) };
    }
  }

  applyPatch(patch: BoardPatch, draftId?: string): PatchResult {
    try {
      return this.syncFromDisk() ? staleBoard : this.applyCheckedPatch(patch, draftId);
    } catch (error) {
      if (error instanceof BoardConflictError) {
        this.syncFromDisk();
        return staleBoard;
      }
      throw error;
    }
  }

  private applyCheckedPatch(patch: BoardPatch, draftId?: string): PatchResult {
    const snapshot = this.drafts.getSnapshot();
    if (patch.source === "pan" || draftId !== undefined) {
      return this.acceptPanPatch(patch, draftId, snapshot);
    }
    if (!snapshot) {
      return this.writePatch(patch);
    }
    if (snapshot.phase === "working") {
      return {
        ok: false,
        code: "validation",
        error: "Wait for or cancel the Pan draft before editing",
      };
    }
    return {
      ok: false,
      code: "validation",
      error: "Accept or discard the Pan preview before editing",
    };
  }

  private acceptPanPatch(
    patch: BoardPatch,
    draftId: string | undefined,
    snapshot: DraftPreviewSnapshot | null,
  ): PatchResult {
    if (!snapshot || snapshot.phase !== "review") {
      return {
        ok: false,
        code: "stale-revision",
        error: "Pan review is no longer active",
      };
    }
    if (draftId !== undefined && draftId !== snapshot.draftId) {
      return {
        ok: false,
        code: "stale-revision",
        error: "Pan review identity changed",
      };
    }
    return this.acceptFrozenPatch(patch, snapshot.draftId);
  }

  private acceptFrozenPatch(patch: BoardPatch, draftId: string): PatchResult {
    if (patch.source !== "pan") {
      return {
        ok: false,
        code: "validation",
        error: "Accept or discard the Pan preview before editing",
      };
    }
    const verified = this.drafts.verifyForAcceptance(draftId, this.project);
    if (!verified.ok) {
      return { ok: false, code: "stale-revision", error: verified.error };
    }
    if (!matchesFrozenPatch(patch, verified.review)) {
      return { ok: false, code: "validation", error: "Patch does not match frozen Pan review" };
    }
    return this.commitAcceptedReview(verified.review);
  }

  private commitAcceptedReview(review: FrozenDraftReview): PatchResult {
    const { document, readOnly } = this.project;
    const result = applyBoardPatch(document, review.proposal.patch, { readOnly });
    if (!result.ok) {
      return result;
    }
    if (!sameBoardContent(result.document, review.proposal.previewDoc)) {
      this.drafts.discard(review.draftId);
      return { ok: false, code: "validation", error: "Accepted board did not match review" };
    }
    this.finalizeCommittedDocument(result.document, document.revision, review.draftId);
    return result;
  }

  private finalizeCommittedDocument(
    document: BoardDocument,
    baseRevision: number,
    acceptedDraftId?: string,
  ) {
    const { projectDir } = this.project;
    if (projectDir) {
      saveBoardAtomic(projectDir, document, baseRevision);
    }
    if (acceptedDraftId) {
      this.drafts.completeAccepted(acceptedDraftId);
    }
    this.publish({ ...this.project, document, dirty: !projectDir });
    void this.refreshDrc();
  }

  private writePatch(patch: BoardPatch): PatchResult {
    const { document, readOnly } = this.project;
    const result = applyBoardPatch(document, patch, { readOnly });
    if (result.ok) {
      this.finalizeCommittedDocument(result.document, document.revision);
    }
    return result;
  }

  private isCurrentDrc(seq: number, document: BoardDocument) {
    return !this.stepRunner.closed && seq === this.drcSeq && this.project.document === document;
  }

  private isCurrentDraftDrc(seq: number) {
    return !this.stepRunner.closed && seq === this.draftDrcSeq;
  }

  private async refreshDrc() {
    const { document } = this.project;
    const { runner } = this;
    this.drcSeq += 1;
    const seq = this.drcSeq;
    try {
      await Promise.resolve();
      if (!this.isCurrentDrc(seq, document)) {
        return;
      }
      const report = await runner.run(document);
      if (report && this.isCurrentDrc(seq, document)) {
        this.send.drcResult?.(report);
      }
    } catch (error) {
      this.reportError(error);
    }
  }

  private async refreshDraftDrc(preview: DraftPreviewSnapshot) {
    if (this.stepRunner.closed || preview.phase !== "working" || preview.drc.status !== "pending") {
      return;
    }
    this.draftDrcSeq += 1;
    const seq = this.draftDrcSeq;
    try {
      await Promise.resolve();
      if (!this.isCurrentDraftDrc(seq)) {
        return;
      }
      const report = await this.runDraftDrcFn(preview.document);
      if (this.isCurrentDraftDrc(seq)) {
        this.drafts.recordDrcResult(preview.draftId, preview.previewVersion, report);
      }
    } catch (error) {
      this.reportError(error);
    }
  }

  runDrc = (): DrcReport => runDrc(this.project.document);

  exportStep = async (request: ExportStepRequest) => {
    this.syncFromDisk();
    const { projectDir, document } = this.project;
    const outputPath = request.outputPath ?? exportPath(projectDir, `${boardName(document)}.step`);
    if (!projectDir) {
      checkExportDestination(path.dirname(outputPath), [path.basename(outputPath)]);
    }
    const options = { ...request, outputPath, projectDir: projectDir ?? undefined };
    const task = runStep(this.stepEntry, { document, options }, this.stepRunner, this.stepPending);
    this.stepPending = task;
    try {
      return await task;
    } finally {
      if (this.stepPending === task) {
        this.stepPending = undefined;
      }
    }
  };

  exportFab = async (request: ExportFabRequest) => {
    this.syncFromDisk();
    const { projectDir, document } = this.project;
    const outputDir = request.outputDir ?? exportPath(projectDir);
    const { report, files, zipBytes } = buildFabPackage(document, {
      ...request,
      outputDir,
      drcErrors: this.runDrc().errors,
    });
    mkdirSync(outputDir, { recursive: true });
    const outputs = { ...files, [path.basename(report.zipPath)]: zipBytes };
    if (!projectDir) {
      checkExportDestination(outputDir, Object.keys(outputs));
    }
    for (const [file, bytes] of Object.entries(outputs)) {
      writeFileSync(safeProjectPath(outputDir, file), bytes, { flag: projectDir ? "w" : "wx" });
    }
    return report;
  };

  getSettings = () => ({
    settings: loadUserSettings(this.configDir),
    keybindings: loadUserKeybindings(this.configDir),
  });

  saveSettings(partial: Partial<AppSettings>) {
    const settings = saveUserSettings(this.configDir, partial);
    this.send.settingsChanged?.({ settings, keybindings: loadUserKeybindings(this.configDir) });
    return { settings };
  }

  panHistory = (req: PanConversationRequest) =>
    req?.conversationId === this.project.conversationId ? this.exchanges : [];

  clearPanHistory = (req: PanConversationRequest): Requests["clearPanHistory"]["response"] => {
    if (this.activeTurn || req?.conversationId !== this.project.conversationId) {
      return { ok: false };
    }
    const { projectDir } = this.project;
    try {
      if (projectDir) {
        writeConversation(this.configDir, projectDir, []);
      }
    } catch (error) {
      this.onError(error);
      return { ok: false, error: "Could not delete the saved conversation." };
    }
    this.exchanges = [];
    this.pendingReviewOutcome = undefined;
    this.pan.reset();
    return { ok: true };
  };

  private persistConversation(projectDir = this.project.projectDir) {
    try {
      if (projectDir) {
        writeConversation(this.configDir, projectDir, this.exchanges);
      }
    } catch (error) {
      this.onError(error);
    }
  }

  panStatus = async () => this.pan.status();
  readonly panStartDaemon = startPanDaemon;

  panDiscardDraft = ({ draftId, conversationId }: Requests["panDiscardDraft"]["params"]) => {
    if (conversationId && conversationId !== this.project.conversationId) {
      return { ok: false };
    }
    const turn = this.activeTurn;
    if (turn && (!draftId || turn.draftId === draftId)) {
      turn.cancelled = true;
      void this.abortTurnSession(turn);
    }
    this.draftDrcSeq += 1;
    return { ok: this.drafts.discard(draftId) };
  };

  panCancel = async (req: Requests["panCancel"]["params"]) => {
    const turn = this.activeTurn;
    if (!turn || !matchesCancelTarget(turn, req)) {
      return { ok: false };
    }
    turn.cancelled = true;
    this.draftDrcSeq += 1;
    this.drafts.cancelTurn(turn.turnId);
    return this.abortTurnSession(turn);
  };

  private async abortTurnSession(turn: ActiveTurn) {
    if (turn.sessionId) {
      return this.pan.cancelSession(turn.sessionId);
    }
    const stopped = await this.pan.cancelSession("");
    if (!stopped.ok) {
      this.pan.reset();
    }
    return { ok: true };
  }

  panSendPrompt = async (req: Prompt): Promise<PromptResponse> => {
    const blocked = this.precheckPrompt(req);
    if (blocked) {
      return { sessionId: "", error: blocked };
    }
    const turn = this.startTurnDraft(req.conversationId);
    if ("error" in turn) {
      return { sessionId: "", error: turn.error };
    }
    this.activeTurn = turn;
    try {
      return await this.runTurn(req, turn);
    } finally {
      this.drafts.endTurn(turn.turnId);
      if (this.activeTurn === turn) {
        this.activeTurn = undefined;
      }
    }
  };

  private precheckPrompt(req: Prompt) {
    if (req.conversationId !== this.project.conversationId) {
      return "Project changed before Pan request";
    }
    this.syncFromDisk();
    if (this.activeTurn) {
      return "Pan is already running a turn";
    }
    if (this.drafts.getReview()) {
      return "Accept or discard the Pan preview before sending";
    }
    return undefined;
  }

  private startTurnDraft(conversationId: string): ActiveTurn | { error: string } {
    const turnId = crypto.randomUUID();
    if (this.project.readOnly) {
      return { conversationId, turnId };
    }
    const started = this.drafts.beginDraft({
      sessionId: "",
      turnId,
      project: this.project,
    });
    if (!started.ok) {
      return { error: started.error };
    }
    return { conversationId, turnId, draftId: started.draftId };
  }

  private buildPanRequest(req: Prompt, turn: ActiveTurn): PanRequest {
    const { projectDir, readOnly } = this.project;
    const toolDrafts = readOnly
      ? createReadOnlyDraftManager(this.project, turn.turnId)
      : this.drafts;
    const tools = createPcbTools(toolDrafts, { getSelection: () => req.selectedIds });
    return {
      ...req,
      projectDir,
      history: this.exchanges,
      reviewOutcome: this.pendingReviewOutcome,
      tools,
    };
  }

  private async runTurn(req: Prompt, turn: ActiveTurn): Promise<PromptResponse> {
    const { document } = this.project;
    const request = this.buildPanRequest(req, turn);
    const result = await this.pan.sendPrompt(document, request, this.callbacks(turn));
    if (this.isTurnStale(turn, result.sessionId)) {
      this.drafts.cancelTurn(turn.turnId);
      const error = turn.cancelled
        ? "Pan turn cancelled"
        : "Project or session changed during Pan request";
      return { sessionId: result.sessionId, error };
    }
    if (result.error) {
      this.drafts.cancelTurn(turn.turnId);
      return { sessionId: result.sessionId, error: result.error };
    }
    this.pendingReviewOutcome = undefined;
    return this.finishTurn(req.prompt, turn, result.sessionId, result.answer);
  }

  private isTurnStale(turn: ActiveTurn, sessionId: string) {
    return (
      this.activeTurn !== turn ||
      Boolean(turn.cancelled) ||
      Boolean(turn.sessionId && sessionId && turn.sessionId !== sessionId)
    );
  }

  private finishTurn(
    prompt: string,
    turn: ActiveTurn,
    sessionId: string,
    answer?: string,
  ): PromptResponse {
    this.drafts.endTurn(turn.turnId);
    this.syncFromDisk();
    const review = this.drafts.getReview();
    if (!review || review.turnId !== turn.turnId) {
      return this.remember(prompt, { sessionId, answer });
    }
    const verified = this.drafts.verifyForAcceptance(review.draftId, this.project);
    if (!verified.ok) {
      return { sessionId, error: verified.error };
    }
    return this.remember(prompt, {
      sessionId,
      answer,
      review: verified.review,
      proposal: verified.review.proposal,
    });
  }

  private remember(prompt: string, result: PromptResponse): PromptResponse {
    const answer = result.answer ?? result.review?.proposal.patch.label;
    if (result.error || !answer) {
      return result;
    }
    const exchange = { prompt: redactCredentials(prompt), response: redactCredentials(answer) };
    this.exchanges = [...this.exchanges, exchange].slice(-100);
    this.persistConversation();
    return { ...result, answer: exchange.response };
  }

  private callbacks(turn: ActiveTurn): PanCallbacks {
    return {
      onStart: (sessionId) => {
        if (this.activeTurn !== turn || turn.cancelled) {
          void this.pan.cancelSession(sessionId);
          this.drafts.cancelTurn(turn.turnId);
          return;
        }
        turn.sessionId = sessionId;
        this.pendingReviewOutcome = undefined;
        if (turn.draftId) {
          this.drafts.setSessionId(turn.draftId, sessionId);
        }
        this.send.panChunk?.({ sessionId, text: "", done: false });
      },
      onChunk: (chunk) => {
        if (this.activeTurn === turn && !turn.cancelled) {
          this.send.panChunk?.(chunk);
        }
      },
    };
  }

  close() {
    this.stepRunner.closed = true;
    this.stepRunner.active?.kill();
    this.watched?.close();
    this.watched = undefined;
    this.drcSeq += 1;
    this.draftDrcSeq += 1;
    this.drafts.cancelTurn();
    this.relay.close();
    this.pan.close();
  }
}

export function createAppController(deps: AppDependencies = {}) {
  return new AppController(deps);
}
