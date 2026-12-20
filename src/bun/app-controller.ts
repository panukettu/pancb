import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  buildBoardSummary,
  buildPanPrompt,
  createPanBridge,
  extractProposalPatch,
  redactCredentials,
  startPanDaemon,
  verifyProposal,
  type PanCallbacks,
  type PanRequest,
  type PanResult,
} from "../pan/index.ts";
import { createDrcRunner, getFabProfile, runDrc } from "../shared/drc/index.ts";
import { boardName } from "../shared/export/gerber.ts";
import { buildFabPackage } from "../shared/export/index.ts";
import {
  DEFAULT_STARTER_TEMPLATE_ID,
  applyBoardPatch,
  createEmptyBoard,
  createStarterTemplate,
  type StarterChoice,
} from "../shared/model/index.ts";
import { computeConnectivity } from "../shared/routing/index.ts";
import type {
  AppRPC,
  ExportFabRequest,
  ExportStepRequest,
  PanExchange,
  PanConversationRequest,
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
import type { CliRequest } from "./cli-server.ts";
import {
  createProject,
  loadProject,
  loadUserKeybindings,
  loadUserSettings,
  readConversation,
  writeConversation,
  safeProjectPath,
  saveBoardAtomic,
  BoardConflictError,
  saveNewProject,
  saveUserSettings,
  watchProjectBoard,
} from "./project.ts";
import { STEP_JOB, parseStepOutput, type StepJob } from "./step-protocol.ts";

type Requests = AppRPC["bun"]["requests"];
type Prompt = Requests["panSendPrompt"]["params"];
type Messages = AppRPC["webview"]["messages"];
type Sender = { [K in keyof Messages]?: (payload: Messages[K]) => void };

interface ActiveTurn extends PanConversationRequest {
  sessionId?: string;
}

const STEP_TIMEOUT_MS = 120_000;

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

interface AppDependencies {
  stepEntry?: string;
  stepTimeoutMs?: number;
  configDir?: string;
  send?: Sender;
  pan?: ReturnType<typeof createPanBridge>;
  onError?: (error: unknown) => void;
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
  return { projectDir, document, readOnly, readOnlyReason, dirty: false, agentLocked: false };
}

const staleBoard: PatchResult = {
  ok: false,
  code: "stale-revision",
  error: "Board changed on disk",
};

function exportPath(dir: string | null, file = "") {
  if (!dir) {
    throw new Error("Save the project or select an export destination");
  }
  return safeProjectPath(dir, path.join("exports", file));
}

function blankBoard(name: string, settings: AppSettings) {
  const doc = createEmptyBoard(name);
  const { defaultFabProfile } = settings;
  doc.rules = getFabProfile(defaultFabProfile);
  doc.meta.fabProfileId = defaultFabProfile;
  doc.stackup.layers = defaultFabProfile.includes("-4l-") ? 4 : 2;
  return doc;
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
    agentLocked: false,
  };
}

class AppController {
  private readonly configDir: string;
  private readonly stepEntry: string;
  private readonly stepRunner: StepRunner;
  private stepPending?: Promise<StepExportReport>;
  private readonly send: Sender;
  private readonly pan: ReturnType<typeof createPanBridge>;
  private readonly onError: (error: unknown) => void;
  private exchanges: PanExchange[] = [];
  private activeTurn?: ActiveTurn;
  private watched?: { id: string; close: () => void };
  private runner = createDrcRunner();
  private project = unsaved(createStarterTemplate(DEFAULT_STARTER_TEMPLATE_ID));

  constructor(deps: AppDependencies) {
    this.stepEntry = deps.stepEntry ?? path.join(import.meta.dir, "index.ts");
    this.stepRunner = { closed: false, timeoutMs: deps.stepTimeoutMs ?? STEP_TIMEOUT_MS };
    this.configDir = deps.configDir ?? path.join(homedir(), ".config", "pancb");
    this.send = deps.send ?? {};
    this.pan = deps.pan ?? createPanBridge();
    this.onError = deps.onError ?? ((error) => process.emitWarning(message(error)));
  }

  getProject = () => this.project;

  private publish(project: ProjectStatePayload) {
    this.project = project;
    this.send.projectChanged?.(project);
  }

  private replace(project: ProjectStatePayload) {
    if (this.activeTurn && this.activeTurn.conversationId !== project.conversationId) {
      const { sessionId } = this.activeTurn;
      this.activeTurn = undefined;
      if (sessionId) {
        void this.pan.cancelSession(sessionId);
      }
    }
    this.runner = createDrcRunner();
    this.publish(project);
    void this.refreshDrc();
    return project;
  }

  private syncFromDisk() {
    const { projectDir, agentLocked } = this.project;
    if (!projectDir) {
      return false;
    }
    if (directoryId(projectDir) !== this.watched?.id) {
      throw new Error("Project folder changed. Reopen the project.");
    }
    const current = readBoard(projectDir);
    if (Bun.deepEquals(current.document, this.project.document)) {
      return false;
    }
    this.replace({ ...current, agentLocked, conversationId: this.project.conversationId });
    return true;
  }

  private reload() {
    try {
      this.syncFromDisk();
    } catch (error) {
      this.onError(error);
    }
  }

  private checkUnlocked() {
    if (this.project.agentLocked) {
      throw new Error("Pan is editing this project");
    }
  }

  openProject(dir: string) {
    this.checkUnlocked();
    const projectDir = path.resolve(dir);
    const project = readBoard(projectDir);
    const history = readConversation(this.configDir, projectDir);
    this.watch(projectDir);
    this.exchanges = history;
    return this.replace({ ...project, conversationId: crypto.randomUUID() });
  }

  private watch(projectDir: string) {
    const id = directoryId(projectDir);
    const close = watchProjectBoard(projectDir, () => this.reload());
    this.watched?.close();
    this.watched = { id, close };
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
    this.checkUnlocked();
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
      return blankBoard(name, loadUserSettings(this.configDir));
    }
    return createStarterTemplate(templateId);
  }

  private firstSave(dir?: string) {
    if (!dir) {
      throw new Error("No project directory selected");
    }
    const projectDir = path.resolve(dir);
    const name = path.basename(projectDir);
    if (!name.trim()) {
      throw new Error("Enter a project name");
    }
    const document = namedBoard(this.project.document, name);
    saveNewProject(projectDir, document);
    this.watch(projectDir);
    this.persistConversation(projectDir);
    this.project = { ...this.project, projectDir, document, dirty: false };
    return { projectDir, name };
  }

  saveProject(dir?: string): Requests["saveProject"]["response"] {
    try {
      this.checkUnlocked();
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

  applyPatch(patch: BoardPatch): PatchResult {
    if (this.project.agentLocked) {
      return { ok: false, code: "locked", error: "Pan is editing this project" };
    }
    return this.commitPatch(patch);
  }

  private commitPatch(patch: BoardPatch): PatchResult {
    try {
      return this.syncFromDisk() ? staleBoard : this.writePatch(patch);
    } catch (error) {
      if (error instanceof BoardConflictError) {
        this.syncFromDisk();
        return staleBoard;
      }
      throw error;
    }
  }

  private writePatch(patch: BoardPatch): PatchResult {
    const { projectDir, document, readOnly } = this.project;
    const result = applyBoardPatch(document, patch, { readOnly });
    if (result.ok) {
      if (projectDir) {
        saveBoardAtomic(projectDir, result.document, document.revision);
      }
      this.publish({ ...this.project, document: result.document, dirty: !projectDir });
      void this.refreshDrc();
    }
    return result;
  }

  private async refreshDrc() {
    const { document } = this.project;
    try {
      const report = await this.runner.run(document);
      if (report && this.project.document === document) {
        this.send.drcResult?.(report);
      }
    } catch (error) {
      this.onError(error);
    }
  }

  runDrc = (): DrcReport => runDrc(this.project.document);

  exportStep = async (request: ExportStepRequest) => {
    this.syncFromDisk();
    const { projectDir, document } = this.project;
    const outputPath = request.outputPath ?? exportPath(projectDir, `${boardName(document)}.step`);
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
    for (const [file, bytes] of Object.entries(files)) {
      writeFileSync(safeProjectPath(outputDir, file), bytes);
    }
    writeFileSync(safeProjectPath(outputDir, path.basename(report.zipPath)), zipBytes);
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

  buildClipboardPrompt = (req: Requests["buildClipboardPrompt"]["params"]) => ({
    text: buildPanPrompt(this.project.document, { ...req, mode: "proposal" }),
  });

  parseProposalJson = ({
    text,
  }: Requests["parseProposalJson"]["params"]): Requests["parseProposalJson"]["response"] => {
    try {
      const result = verifyProposal(this.project.document, extractProposalPatch(text));
      return result.ok ? { proposal: result.proposal } : { error: result.error };
    } catch (error) {
      return { error: message(error) };
    }
  };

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
  panReplyPrompt = async ({
    sessionId,
    promptId,
    choice,
  }: Requests["panReplyPrompt"]["params"]) => {
    if (this.activeTurn?.sessionId !== sessionId) {
      return { ok: false };
    }
    return this.pan.replyPermission(sessionId, promptId, choice);
  };

  panCancel = async ({ sessionId }: Requests["panCancel"]["params"]) => {
    if (this.activeTurn?.sessionId !== sessionId) {
      return { ok: false };
    }
    return this.pan.cancelSession(sessionId);
  };

  panSendPrompt = async (req: Prompt): Promise<PanResult> => {
    if (req.conversationId !== this.project.conversationId) {
      return { sessionId: "", error: "Project changed before Pan request" };
    }
    this.syncFromDisk();
    const { readOnly, agentLocked } = this.project;
    if (this.activeTurn || agentLocked || (req.mode === "cli-loop" && readOnly)) {
      return { sessionId: "", error: "Project is locked or read-only" };
    }
    const turn: ActiveTurn = { conversationId: req.conversationId };
    this.activeTurn = turn;
    try {
      return await this.runTurn(req, turn);
    } finally {
      if (this.activeTurn === turn) {
        this.activeTurn = undefined;
      }
    }
  };

  private async runTurn(req: Prompt, turn: ActiveTurn): Promise<PanResult> {
    const { document, projectDir } = this.project;
    const request = { ...req, projectDir, history: this.exchanges };
    const callbacks = this.callbacks(turn);
    const result = await (req.mode === "cli-loop"
      ? this.cliTurn(request, callbacks)
      : this.pan.sendPrompt(document, request, callbacks));
    if (this.activeTurn !== turn || (turn.sessionId && turn.sessionId !== result.sessionId)) {
      return {
        sessionId: result.sessionId,
        error: "Project or session changed during Pan request",
      };
    }
    return this.remember(req.prompt, this.savedProposal(result, document, projectDir));
  }

  private savedProposal(result: PanResult, before: BoardDocument, dir: string | null): PanResult {
    const { proposal, sessionId } = result;
    if (!proposal) {
      return result;
    }
    this.syncFromDisk();
    const { document, projectDir } = this.project;
    if (document === before) {
      return result;
    }
    if (dir || !projectDir || !Bun.deepEquals(document, namedBoard(before, document.meta.name))) {
      return { sessionId, error: "Board changed during Pan proposal" };
    }
    const checked = verifyProposal(document, proposal.patch);
    return checked.ok
      ? { ...result, proposal: checked.proposal }
      : { sessionId, error: checked.error };
  }

  private remember(prompt: string, result: PanResult) {
    const answer = result.proposal ? result.proposal.patch.label : result.answer;
    if (result.error || !answer) {
      return result;
    }
    const exchange = { prompt: redactCredentials(prompt), response: redactCredentials(answer) };
    this.exchanges = [...this.exchanges, exchange].slice(-100);
    this.persistConversation();
    return { ...result, answer: exchange.response };
  }

  private async cliTurn(request: PanRequest, callbacks: PanCallbacks) {
    const snapshot = structuredClone(this.project.document);
    this.publish({ ...this.project, agentLocked: true });
    try {
      return await this.pan.sendPrompt(snapshot, request, callbacks);
    } finally {
      this.reload();
      this.publish({ ...this.project, agentLocked: false });
    }
  }

  private callbacks(turn: ActiveTurn): PanCallbacks {
    return {
      onStart: (sessionId) => {
        if (this.activeTurn !== turn) {
          void this.pan.cancelSession(sessionId);
          return;
        }
        turn.sessionId = sessionId;
        this.send.panChunk?.({ sessionId, text: "", done: false });
      },
      onChunk: (chunk) => {
        if (this.activeTurn === turn) {
          this.send.panChunk?.(chunk);
        }
      },
      onPermission: (prompt) => {
        if (this.activeTurn === turn) {
          this.send.panPermission?.(prompt);
        }
      },
      onPermissionResolved: (sessionId, promptId) => {
        if (this.activeTurn === turn) {
          this.send.panPermissionResolved?.({ sessionId, promptId });
        }
      },
    };
  }

  private cliPatch(patch: BoardPatch) {
    const result = this.commitPatch(patch);
    if (!result.ok) {
      return result;
    }
    const { revision, errors, unroutedCount } = this.runDrc();
    return {
      ok: true,
      revision,
      appliedOps: result.summary.appliedOps,
      drcErrors: errors,
      unroutedCount,
    };
  }

  handleCli = (request: CliRequest) => {
    if (request.command === "patch") {
      return this.cliPatch(request.patch);
    }
    this.syncFromDisk();
    const { document, ...status } = this.project;
    switch (request.command) {
      case "inspect": {
        const { airwires } = computeConnectivity(document);
        const summary = JSON.parse(buildBoardSummary(document));
        return { ok: true, ...summary, meta: document.meta, airwires };
      }
      case "save": {
        const result = this.saveProject();
        return result.ok ? { ok: true } : result;
      }
      case "drc": {
        return this.runDrc();
      }
      default: {
        return { ok: true, ...status, revision: document.revision };
      }
    }
  };

  close() {
    this.stepRunner.closed = true;
    this.stepRunner.active?.kill();
    this.watched?.close();
    this.pan.close();
  }
}

export function createAppController(deps: AppDependencies = {}) {
  return new AppController(deps);
}
