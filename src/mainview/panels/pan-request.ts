import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { PanPromptRequest } from "../../shared/rpc.ts";
import type { PanDaemonStatus } from "../../types.ts";
import { rpc } from "../rpc.ts";
import { studio, useStudioStore } from "../store.ts";

export interface Request extends Omit<PanPromptRequest, "selectedIds"> {
  selection: boolean;
  viewport: boolean;
}
const initial: Request = {
  mode: "proposal",
  profile: "",
  prompt: "",
  selection: true,
  includeDrc: true,
  viewport: false,
};
export interface FormProps {
  form: Request;
  change: (patch: Partial<Request>) => void;
}
export function modelsFor(status: PanDaemonStatus, profile: string) {
  const models = status.catalog?.[profile];
  return Array.isArray(models) ? models : [];
}
function editForm(form: Request, patch: Partial<Request>): Request {
  const next = { ...form, ...patch };
  if (next.profile !== form.profile) {
    next.mode = form.mode === "ask" ? "ask" : "proposal";
    next.model = undefined;
    next.effort = undefined;
  }
  return next;
}
function refreshedForm(form: Request, status: PanDaemonStatus): Request {
  if (!status.profiles.includes(form.profile)) {
    return editForm(form, { profile: "" });
  }
  const model = modelsFor(status, form.profile).find((item) => item.name === form.model);
  const effort = form.effort && model?.efforts.includes(form.effort) ? form.effort : undefined;
  return { ...form, model: model?.name, effort };
}
function screenshot() {
  const viewport = document.querySelector(".studio > .canvas");
  const board = viewport?.querySelector("canvas[aria-label='PCB viewport']");
  if (!viewport || !board) {
    throw new Error("Missing viewport");
  }
  // Read WebGL pixels before the browser clears the drawing buffer.
  flushSync(() => board.dispatchEvent(new Event("pan:capture")));
  return capture(viewport);
}
function capture(viewport: Element) {
  const bounds = viewport.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  canvas.width = bounds.width;
  canvas.height = bounds.height;
  try {
    const ctx = canvas.getContext("2d");
    for (const el of viewport.querySelectorAll("canvas")) {
      const box = el.getBoundingClientRect();
      ctx?.drawImage(el, box.x - bounds.x, box.y - bounds.y, box.width, box.height);
    }
    return canvas.toDataURL("image/png").split(",")[1];
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
export function request({ selection, viewport, ...form }: Request): PanPromptRequest {
  const state = studio.getState();
  const selectedIds = selection ? state.selection : [];
  const captureBoard = viewport && state.viewMode !== "schematic";
  return { ...form, selectedIds, viewportPngBase64: captureBoard ? screenshot() : undefined };
}
interface ConnectionState {
  form: Request;
  status: PanDaemonStatus;
}
export function canSend({ status, form }: ConnectionState, requested = form) {
  return (
    status.connected &&
    status.profiles.includes(form.profile) &&
    form.profile === requested.profile &&
    form.model === requested.model &&
    form.effort === requested.effort
  );
}
function refreshedConnection(prev: ConnectionState, next: PanDaemonStatus): ConnectionState {
  if (!next.connected) {
    const { profiles, catalog } = prev.status;
    return { status: { ...next, profiles, catalog }, form: prev.form };
  }
  const status = { ...next, catalog: next.catalog ?? prev.status.catalog };
  return { status, form: refreshedForm(prev.form, status) };
}
async function requestStatus(start: boolean): Promise<PanDaemonStatus> {
  if (!rpc) {
    return { connected: false, profiles: [] };
  }
  try {
    return start ? await rpc.request.panStartDaemon() : await rpc.request.panStatus();
  } catch {
    return { connected: false, profiles: [], error: "Cannot check Pan status" };
  }
}
function nextBoard(form: Request): Request {
  return { ...form, prompt: "", viewport: false, mode: form.mode === "ask" ? "ask" : "proposal" };
}
function useDiscovery(open: boolean) {
  const [state, setState] = useState<ConnectionState>({
    form: initial,
    status: { connected: false, profiles: [] },
  });
  const auto = useStudioStore((s) => s.settings.panAutoConnect);
  const latest = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async (start: boolean) => {
    latest.current += 1;
    const id = latest.current;
    setRefreshing(true);
    const next = await requestStatus(start);
    if (id !== latest.current) {
      return undefined;
    }
    setRefreshing(false);
    setState((prev) => refreshedConnection(prev, next));
    return next;
  }, []);
  useEffect(() => {
    if (rpc && auto && (open || !latest.current)) {
      void refresh(false);
    }
  }, [auto, open, refresh]);
  return { state, setState, refresh, refreshing, auto };
}
export function useConnection(open: boolean, projectKey: string) {
  const [project, setProject] = useState(projectKey);
  const writable = useStudioStore((s) => Boolean(s.project.projectDir && !s.project.readOnly));
  const { state, setState, refresh, refreshing, auto } = useDiscovery(open);
  const edits = useRef(0);
  useLayoutEffect(
    () => () => {
      edits.current += 1;
    },
    [projectKey, writable],
  );
  if (project !== projectKey) {
    setProject(projectKey);
    setState({ ...state, form: nextBoard(state.form) });
  } else if (!writable && state.form.mode === "cli-loop") {
    setState({ ...state, form: { ...state.form, mode: "proposal" } });
  }
  const change = (patch: Partial<Request>) => {
    edits.current += 1;
    setState((prev) => ({ ...prev, form: editForm(prev.form, patch) }));
  };
  const reconnect = async () => {
    const before = edits.current;
    const next = await refresh(false);
    if (before !== edits.current) {
      return undefined;
    }
    return next ? refreshedConnection(state, next) : null;
  };
  return { ...state, refresh, refreshing, auto, change, reconnect, writable };
}
