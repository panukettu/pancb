import type { RPCSchema } from "electrobun/rpc";

import type {
  AppSettings,
  BoardPatch,
  CloseChoice,
  DrcReport,
  FabExportReport,
  FabTarget,
  KeybindingEntry,
  PanDaemonStatus,
  PanMode,
  PanProposalDiff,
  PatchResult,
  ProjectStatePayload,
  StepExportMode,
  StepExportReport,
  UpdateState,
} from "../types.ts";
import type { StarterChoice } from "./model/templates.ts";

export interface PanTranscriptChunk {
  sessionId: string;
  text: string;
  done: boolean;
  error?: string;
}

export interface PanPermissionResolved {
  sessionId: string;
  promptId: string;
}

export interface PanPermissionPrompt extends PanPermissionResolved {
  title: string;
  detail: string;
  options: string[];
}

export interface ExportFabRequest {
  target: FabTarget;
  outputDir?: string;
  includeKicadPcb?: boolean;
  includeIpc356?: boolean;
  allowDrcOverride?: boolean;
}

export interface ExportStepRequest {
  mode: StepExportMode;
  includeCutoutTools?: boolean;
  outputPath?: string;
}

export interface PanExchange {
  prompt: string;
  response: string;
}

export interface PanConversationRequest {
  conversationId: string;
}

export interface PanPromptRequest {
  history?: PanExchange[];
  mode: PanMode;
  profile: string;
  model?: string;
  effort?: string;
  prompt: string;
  selectedIds: string[];
  includeDrc: boolean;
  viewportPngBase64?: string;
}

export type SaveResult =
  | { ok: true; projectDir: string; name: string }
  | { ok: false; cancelled: true }
  | { ok: false; error: string };

export interface AppRPC {
  bun: RPCSchema<{
    requests: {
      getProject: { params: undefined; response: ProjectStatePayload };
      openProject: { params: { dir?: string }; response: ProjectStatePayload };
      newProject: {
        params: { name: string; dir?: string; templateId?: StarterChoice };
        response: ProjectStatePayload;
      };
      saveProject: { params: undefined; response: SaveResult };
      applyPatch: { params: { patch: BoardPatch }; response: PatchResult };
      runDrc: { params: undefined; response: DrcReport };
      exportStep: { params: ExportStepRequest; response: StepExportReport };
      exportFab: { params: ExportFabRequest; response: FabExportReport };
      getSettings: {
        params: undefined;
        response: { settings: AppSettings; keybindings: KeybindingEntry[] };
      };
      saveSettings: {
        params: { settings: Partial<AppSettings> };
        response: { settings: AppSettings };
      };
      panHistory: { params: PanConversationRequest; response: PanExchange[] };
      clearPanHistory: {
        params: PanConversationRequest;
        response: { ok: true } | { ok: false; error?: string };
      };
      panStatus: { params: undefined; response: PanDaemonStatus };
      panStartDaemon: { params: undefined; response: PanDaemonStatus };
      panSendPrompt: {
        params: PanPromptRequest & PanConversationRequest;
        response: {
          sessionId: string;
          answer?: string;
          proposal?: PanProposalDiff;
          error?: string;
        };
      };
      panReplyPrompt: {
        params: { sessionId: string; promptId: string; choice: string };
        response: { ok: boolean };
      };
      panCancel: { params: { sessionId: string }; response: { ok: boolean } };
      buildClipboardPrompt: {
        params: { prompt: string; selectedIds: string[]; includeDrc: boolean };
        response: { text: string };
      };
      parseProposalJson: {
        params: { text: string };
        response: { proposal?: PanProposalDiff; error?: string };
      };
      confirmClose: { params: { paths: string[] }; response: CloseChoice };
      checkUpdate: { params: { manual: boolean }; response: UpdateState };
      installUpdate: { params: undefined; response: { applied: boolean; error?: string } };
    };
    messages: {
      log: { level: "info" | "warn" | "error"; message: string };
    };
  }>;
  webview: RPCSchema<{
    requests: {
      prepareClose: { params: undefined; response: boolean };
    };
    messages: {
      projectChanged: ProjectStatePayload;
      drcResult: DrcReport;
      settingsChanged: { settings: AppSettings; keybindings: KeybindingEntry[] };
      menuAction: { action: string };
      updateState: UpdateState;
      panChunk: PanTranscriptChunk;
      panPermission: PanPermissionPrompt;
      panPermissionResolved: PanPermissionResolved;
    };
  }>;
}
