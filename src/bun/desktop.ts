import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import Electrobun, {
  ApplicationMenu,
  BrowserView,
  BrowserWindow,
  Updater,
  Utils,
} from "electrobun/main";
import { z } from "zod";

import { boardName } from "../shared/export/gerber.ts";
import type { AppRPC } from "../shared/rpc.ts";
import type { AppSettings } from "../types.ts";
import { createAppController } from "./app-controller.ts";
import { setAppIcon } from "./app-icon.ts";
import { startCliServer } from "./cli-server.ts";
import { createCloseGuard } from "./close-guard.ts";
import { dialogs } from "./dialogs.ts";
import { focusWebView, setFullFrameRate, type FrameRateResult } from "./frame-rate.ts";
import { createAppUpdater } from "./updater.ts";
import { loadWindowFrame, saveWindowFrame } from "./window-state.ts";

type QuitEvent = ReturnType<typeof Electrobun.events.events.app.beforeQuit>;
type CloseEvent = ReturnType<typeof Electrobun.events.events.window.willClose>;
type Requests = AppRPC["bun"]["requests"];

const check = process.env["PANCB_APP_CHECK"] === "1";
const output = process.env["PANCB_CHECK_OUTPUT"];
const menuEvent = z.object({ data: z.object({ action: z.string() }) });

const appMenu = [
  { label: "Settings…", action: "settings.open", accelerator: "Cmd+," },
  { label: "Check for Updates…", action: "app.checkUpdates" },
  { label: "Quit pancb", role: "quit", accelerator: "Cmd+Q" },
];

const fileMenu = [
  { label: "New", action: "file.new", accelerator: "Cmd+N" },
  { label: "Templates…", action: "templates.open" },
  { label: "Open…", action: "file.open", accelerator: "Cmd+O" },
  { label: "Save", action: "file.save", accelerator: "Cmd+S" },
  { label: "Export STEP…", action: "export.step" },
  { label: "Export Fab…", action: "export.fab" },
];

const editMenu = [
  { label: "Undo", action: "edit.undo", accelerator: "Cmd+Z" },
  { label: "Redo", action: "edit.redo", accelerator: "Cmd+Shift+Z" },
  { role: "cut", accelerator: "Cmd+X" },
  { role: "copy", accelerator: "Cmd+C" },
  { role: "paste", accelerator: "Cmd+V" },
  { role: "selectAll", accelerator: "Cmd+A" },
  { label: "Command Palette", action: "palette.open", accelerator: "Cmd+K" },
];

const viewMenu = [
  { label: "Items", action: "dock.items", accelerator: "Cmd+1" },
  { label: "Parts", action: "dock.parts", accelerator: "Cmd+2" },
  { label: "Finish & Art", action: "dock.finish", accelerator: "Cmd+3" },
  { label: "Manufacturing", action: "dock.fab", accelerator: "Cmd+4" },
  { label: "2D", action: "view.2d" },
  { label: "3D", action: "view.3d" },
  { label: "3D Parts", action: "view.parts" },
  { label: "Photo", action: "view.photoMode" },
  { label: "Backlight", action: "view.backlight" },
];

const toolsMenu = [
  { label: "Guides", action: "guides.open" },
  { label: "Run DRC", action: "drc.run" },
  { label: "Pan AI", action: "pan.toggle", accelerator: "Cmd+L" },
];

function logError(error: unknown) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
}

let ready = false;
let server: Awaited<ReturnType<typeof startCliServer>> | undefined;
let app: ReturnType<typeof createAppController>;
let win: BrowserWindow<ReturnType<typeof createRpc>>;
let updater: ReturnType<typeof createAppUpdater>;

async function selectProject({ dir }: Requests["openProject"]["params"]) {
  const current = app.getProject();
  const folder = dir ?? (await dialogs.pickProjectDirectory());
  return folder && current === app.getProject() ? app.openProject(folder) : app.getProject();
}

async function saveProject(): Promise<Requests["saveProject"]["response"]> {
  const current = app.getProject();
  if (current.projectDir) {
    return app.saveProject();
  }
  const dir = await dialogs.pickProjectSavePath(current.document.meta.name);
  if (!dir) {
    return { ok: false, cancelled: true };
  }
  if (current !== app.getProject()) {
    return { ok: false, error: "Board changed during Save. Save again." };
  }
  return app.saveProject(dir);
}

async function exportStep(request: Requests["exportStep"]["params"]) {
  const { projectDir, document } = app.getProject();
  if (projectDir || request.outputPath) {
    return app.exportStep(request);
  }
  const outputPath = await dialogs.pickSavePath(`${boardName(document)}.step`);
  if (!outputPath) {
    throw new Error("Export cancelled");
  }
  return app.exportStep({ ...request, outputPath });
}

async function exportFab(request: Requests["exportFab"]["params"]) {
  if (app.getProject().projectDir || request.outputDir) {
    return app.exportFab(request);
  }
  const outputDir = await dialogs.pickProjectDirectory();
  if (!outputDir) {
    throw new Error("Export cancelled");
  }
  return app.exportFab({ ...request, outputDir });
}

function createRpc() {
  return BrowserView.defineRPC<AppRPC>({
    handlers: {
      requests: {
        getProject: () => app.getProject(),
        openProject: selectProject,
        newProject: (params) => app.newProject(params),
        saveProject,
        applyPatch: ({ patch }) => app.applyPatch(patch),
        runDrc: () => app.runDrc(),
        exportStep,
        exportFab,
        getSettings: () => app.getSettings(),
        saveSettings: ({ settings }) => app.saveSettings(settings),
        panHistory: (req) => app.panHistory(req),
        clearPanHistory: (req) => app.clearPanHistory(req),
        panStatus: check
          ? async () => ({ connected: false, profiles: [] })
          : async () => app.panStatus(),
        panStartDaemon: async () => app.panStartDaemon(),
        panSendPrompt: async (req) => app.panSendPrompt(req),
        panReplyPrompt: async (req) => app.panReplyPrompt(req),
        panCancel: async (req) => app.panCancel(req),
        buildClipboardPrompt: (req) => app.buildClipboardPrompt(req),
        parseProposalJson: (req) => app.parseProposalJson(req),
        confirmClose: async ({ paths }) => dialogs.confirmClose(paths),
        checkUpdate: async (options) => updater.check(options),
        installUpdate: async () => updater.install(),
      },
      messages: { log: ({ level, message }) => process.stderr.write(`[${level}] ${message}\n`) },
    },
  });
}

function applySettings(settings: AppSettings): FrameRateResult {
  updater.setAutoUpdate(!check && settings.autoUpdate);
  try {
    setAppIcon(settings.appIcon);
  } catch (error) {
    logError(error);
  }
  const { ptr } = win.webview;
  try {
    return ptr ? setFullFrameRate(ptr, settings.fullFrameRate) : "unsupported";
  } catch (error) {
    logError(error);
    return "unsupported";
  }
}

function installMenu(rpc: ReturnType<typeof createRpc>) {
  ApplicationMenu.setApplicationMenu([
    { label: "pancb", submenu: appMenu },
    { label: "File", submenu: fileMenu },
    { label: "Edit", submenu: editMenu },
    { label: "View", submenu: viewMenu },
    { label: "Tools", submenu: toolsMenu },
  ]);
  ApplicationMenu.on("application-menu-clicked", (event) => {
    const { action } = menuEvent.parse(event).data;
    if (action === "app.checkUpdates") {
      void updater.check({ manual: true });
    } else {
      void rpc.send.menuAction({ action });
    }
  });
}

function wireClose(framePath: string, guard: ReturnType<typeof createCloseGuard>) {
  Electrobun.events.on("before-quit", (event: QuitEvent) => {
    const allow = guard.request();
    event.response = { allow };
    if (allow) {
      saveWindowFrame(framePath, win.getFrame());
    }
    // An update can still fail after this point and leave the app running.
    if (allow && updater.state().phase !== "applying") {
      updater.stop();
      app.close();
      void server?.close();
    }
  });
  Electrobun.events.on("will-close", (event: CloseEvent) => {
    if (event.data.id === win.id) {
      event.response = { allow: guard.request() };
    }
  });
}

async function smokeCheck(rpc: ReturnType<typeof createRpc>, frameRateResult: FrameRateResult) {
  if (!output) {
    throw new Error("Missing PANCB_CHECK_OUTPUT");
  }
  const file = path.join(output, "result.json");
  try {
    const prepared = await rpc.request.prepareClose(undefined, { maxRequestTime: 10_000 });
    if (!prepared) {
      throw new Error("Webview declined smoke check close");
    }
    const { revision, errors: drcErrors } = app.runDrc();
    writeFileSync(file, JSON.stringify({ ok: true, frameRateResult, revision, drcErrors }));
    Utils.quit();
  } catch (error) {
    writeFileSync(file, JSON.stringify({ ok: false, error: String(error) }));
    Utils.quit(1);
  }
}

function createController(rpc: ReturnType<typeof createRpc>, stepEntry: string) {
  return createAppController({
    stepEntry,
    configDir: check ? output : undefined,
    onError: logError,
    send: {
      projectChanged: (project) => rpc.send.projectChanged(project),
      drcResult: (report) => rpc.send.drcResult(report),
      settingsChanged: (state) => {
        applySettings(state.settings);
        void rpc.send.settingsChanged(state);
      },
      panChunk: (chunk) => rpc.send.panChunk(chunk),
      panPermission: (prompt) => rpc.send.panPermission(prompt),
      panPermissionResolved: (event) => rpc.send.panPermissionResolved(event),
    },
  });
}

function createWindowRuntime(rpc: ReturnType<typeof createRpc>, framePath: string) {
  win = new BrowserWindow({
    title: "pancb",
    url: "views://mainview/index.html",
    frame: loadWindowFrame(framePath),
    hidden: check,
    rpc,
  });
  const prepareClose = async () =>
    !ready || (await rpc.request.prepareClose(undefined, { maxRequestTime: Infinity }));
  const guard = createCloseGuard({
    prepare: prepareClose,
    close: () => Utils.quit(),
    onError: logError,
  });
  updater = createAppUpdater(Updater, {
    onState: (state) => rpc.send.updateState(state),
    prepareApply: prepareClose,
    approveQuit: (approved) => (approved ? guard.approve() : guard.reset()),
    logError,
  });
  return guard;
}

async function serveCli() {
  const socket = process.env["PANCB_SOCKET"] ?? path.join(Utils.paths.home, ".pancb", "app.sock");
  try {
    mkdirSync(path.dirname(socket), { recursive: true });
    server = await startCliServer(socket, app.handleCli);
  } catch (error) {
    logError(error);
  }
}

export async function startDesktop(stepEntry: string) {
  const framePath = path.join(Utils.paths.userData, "window-state.json");
  const rpc = createRpc();
  app = createController(rpc, stepEntry);
  const guard = createWindowRuntime(rpc, framePath);
  installMenu(rpc);
  win.webview.on("dom-ready", () => {
    ready = true;
    const frameRateResult = applySettings(app.getSettings().settings);
    if (check) {
      void smokeCheck(rpc, frameRateResult);
      return;
    }
    if (win.webview.ptr) {
      try {
        focusWebView(win.webview.ptr);
      } catch (error) {
        logError(error);
      }
    }
  });
  if (!check) {
    wireClose(framePath, guard);
    await serveCli();
  }
}
