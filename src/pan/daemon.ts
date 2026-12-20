import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import type { PanPermissionPrompt, PanPromptRequest, PanTranscriptChunk } from "../shared/rpc.ts";
import type {
  BoardDocument,
  PanDaemonStatus,
  PanMode,
  PanModel,
  PanProposalDiff,
} from "../types.ts";
import { buildPanPrompt, extractProposalPatch, verifyDesignReply } from "./prompts.ts";

const defaultHome = path.join(homedir(), ".pan");
const rpcTimeout = 10_000;

type Frame = Record<string, unknown>;

function record(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface PanEndpoint {
  url: string;
  token: string;
}

interface Daemon {
  port: number;
  pid: number;
  token: string;
}

function validDaemon(info: unknown): info is Daemon {
  if (!record(info)) {
    return false;
  }
  const { port, pid, token } = info;
  return (
    Number.isSafeInteger(port) &&
    Number(port) > 0 &&
    Number(port) <= 65_535 &&
    Number.isSafeInteger(pid) &&
    Number(pid) > 0 &&
    typeof token === "string" &&
    /^[\w.-]+$/u.test(token)
  );
}

async function liveDaemon(home: string) {
  try {
    const info: unknown = await Bun.file(path.join(home, "daemon.json")).json();
    if (!validDaemon(info)) {
      return null;
    }
    const response = await fetch(`http://127.0.0.1:${info.port}/health`, {
      signal: AbortSignal.timeout(500),
      redirect: "error",
      proxy: false,
    });
    const data: unknown = await response.json();
    return response.ok && record(data) && data["pid"] === info.pid ? info : null;
  } catch {
    return null;
  }
}

async function query(
  { port, token }: Daemon,
  method: "version" | "profiles" | "catalog",
): Promise<unknown> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/rpc/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "[]",
      redirect: "error",
      proxy: false,
      signal: AbortSignal.timeout(500),
    });
    const data: unknown = await response.json();
    return response.ok && record(data) ? data["result"] : null;
  } catch {
    return null;
  }
}

function endpoint({ port, token }: Daemon): PanEndpoint {
  return { url: `ws://127.0.0.1:${port}/ws`, token };
}

const credential = /\b(?:pan\.bearer\.|bearer\s+|sk-[\w-]{16,}|[\da-f]{64}\b)/iu;
const credentialField =
  /\b[\w-]*(?:authorization|token|password|secret|api[_ -]?key)["']?\s*[:=]/iu;

function publicText(value: unknown, token: string): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    !value.includes(token) &&
    !credential.test(value) &&
    !credentialField.test(value)
  );
}

function profileIds(result: unknown, token: string) {
  if (!Array.isArray(result)) {
    return undefined;
  }
  const ids = result.filter(record).map((profile) => profile["id"]);
  return [...new Set(ids.filter((id): id is string => publicText(id, token)))];
}

function publicModels(models: unknown[], token: string): PanModel[] {
  const choices = new Map<string, PanModel>();
  for (const { name, label, efforts } of models.filter(record)) {
    if (publicText(name, token) && publicText(label, token) && Array.isArray(efforts)) {
      const levels = efforts.filter((level): level is string => publicText(level, token));
      choices.set(name, { name, label, efforts: [...new Set(levels)] });
    }
  }
  return [...choices.values()];
}

function publicCatalog(result: unknown, profiles: string[], token: string) {
  if (!record(result)) {
    return undefined;
  }
  const entries = profiles.flatMap((id) => {
    const models = result[id];
    return Array.isArray(models) ? [[id, publicModels(models, token)] as const] : [];
  });
  return Object.fromEntries(entries);
}

function offline(error: string): PanDaemonStatus {
  return { connected: false, profiles: [], error };
}

async function verifiedVersion(info: Daemon) {
  const version = await query(info, "version");
  if (!publicText(version, info.token)) {
    return null;
  }
  return version;
}

async function statusOf(info: Daemon | null): Promise<PanDaemonStatus> {
  if (!info) {
    return offline("No local pan daemon is running");
  }
  const version = await verifiedVersion(info);
  if (!version) {
    return offline("Cannot verify pan daemon version");
  }
  const [ids, models] = await Promise.all([query(info, "profiles"), query(info, "catalog")]);
  const profiles = profileIds(ids, info.token);
  if (!profiles) {
    return offline("Cannot load Pan profiles");
  }
  const status = { connected: true, url: endpoint(info).url, pid: info.pid, version, profiles };
  const catalog = publicCatalog(models, profiles, info.token);
  return catalog ? { ...status, catalog } : { ...status, error: "Pan model catalog unavailable" };
}

export async function discoverPanDaemon(panHome = defaultHome) {
  return statusOf(await liveDaemon(panHome));
}

async function spawnDaemon(home: string) {
  // Apps opened from Finder get a PATH without the pan install directory.
  const installed = path.join(home, "bin", "pan");
  const command = (await Bun.file(installed).exists()) ? installed : "pan";
  const child = Bun.spawn([command, "serve"], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    env: { ...process.env, PAN_HOME: home },
  });
  child.unref();
}

export interface PanStartOptions {
  spawn?: (home: string) => void | Promise<void>;
  timeoutMs?: number;
}

export async function startPanDaemon(panHome = defaultHome, options: PanStartOptions = {}) {
  const existing = await liveDaemon(panHome);
  if (existing) {
    return statusOf(existing);
  }
  try {
    await (options.spawn ?? spawnDaemon)(panHome);
  } catch {
    return offline("Cannot start pan serve");
  }
  return waitForDaemon(panHome, options.timeoutMs ?? 15_000);
}

async function waitForDaemon(panHome: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await liveDaemon(panHome);
    if (info) {
      return statusOf(info);
    }
    await Bun.sleep(Math.min(150, Math.max(0, deadline - Date.now())));
  }
  return offline("Timed out starting pan serve");
}

function openSocket({ url, token }: PanEndpoint) {
  const match = /^ws:\/\/(?:127\.0\.0\.1|localhost):(?<port>\d{1,5})\/ws$/u.exec(url);
  const port = Number(match?.groups?.["port"]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Expected a loopback pan WebSocket URL");
  }
  try {
    return new WebSocket(`ws://127.0.0.1:${port}/ws?events=all`, ["pan", `pan.bearer.${token}`]);
  } catch {
    throw new Error("Cannot open pan WebSocket");
  }
}

interface Pending {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class PanSocket {
  private readonly ws: WebSocket;
  private readonly timeoutMs: number;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private heartbeatMs = 0;
  private watchdog?: ReturnType<typeof setTimeout>;
  private controller?: ReadableStreamDefaultController<Frame>;
  readonly events = new ReadableStream<Frame>({
    start: (controller) => {
      this.controller = controller;
    },
  });
  readonly ready: Promise<unknown>;

  constructor(ws: WebSocket, timeoutMs: number) {
    this.timeoutMs = Math.min(timeoutMs, rpcTimeout);
    this.ws = ws;
    this.ready = this.wait(0, "hello");
    ws.addEventListener("message", (message) => this.receive(String(message.data)));
    ws.addEventListener("close", () => this.close());
    ws.addEventListener("error", () => this.close());
  }

  private async wait(id: number, method: string) {
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => this.close("Pan RPC timed out"), this.timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
    });
  }

  private settle(id: number, frame: Frame) {
    const waiter = this.pending.get(id);
    if (!waiter) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(waiter.timer);
    if ("error" in frame) {
      waiter.reject(
        waiter.method === "start" ? startError(frame["error"]) : new Error("Pan RPC failed"),
      );
    } else {
      waiter.resolve(frame["result"]);
    }
  }

  private hello(frame: Frame) {
    const { hello } = frame;
    const period = record(hello) && hello["heartbeatMs"];
    if (typeof period !== "number" || !Number.isFinite(period) || period <= 0) {
      this.close("Invalid pan hello");
      return;
    }
    this.heartbeatMs = period;
    this.settle(0, { result: hello });
  }

  private receive(raw: string) {
    try {
      const frame: unknown = JSON.parse(raw);
      if (!record(frame)) {
        throw new Error("Invalid frame");
      }
      this.dispatch(frame);
    } catch {
      this.close("Invalid pan frame");
    }
  }

  private dispatch(frame: Frame) {
    if (!this.heartbeatMs) {
      this.hello(frame);
    } else if (typeof frame["id"] === "number") {
      this.settle(frame["id"], frame);
    } else if (record(frame["event"])) {
      this.controller?.enqueue(frame["event"]);
    }
    clearTimeout(this.watchdog);
    if (this.controller) {
      this.watchdog = setTimeout(() => this.close("Pan heartbeat timed out"), this.heartbeatMs * 3);
    }
  }

  async call(method: string, ...params: unknown[]) {
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Pan connection closed");
    }
    this.nextId += 1;
    const id = this.nextId;
    this.ws.send(JSON.stringify({ id, method, params }));
    return this.wait(id, method);
  }

  close(reason = "Pan connection closed") {
    if (!this.controller) {
      return;
    }
    clearTimeout(this.watchdog);
    const error = new Error(reason);
    this.controller.error(error);
    this.controller = undefined;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
    this.ws.close();
  }
}

export async function connectPanWs(
  target: PanEndpoint,
  signal?: AbortSignal,
  timeoutMs = rpcTimeout,
) {
  signal?.throwIfAborted();
  const socket = new PanSocket(openSocket(target), timeoutMs);
  signal?.addEventListener("abort", () => socket.close(), { once: true });
  await socket.ready;
  return socket;
}

export interface PanBridgeOptions {
  panHome?: string;
  timeoutMs?: number;
}

export interface PanRequest extends Partial<PanPromptRequest> {
  profile: string;
  prompt: string;
  projectDir?: string | null;
}

export interface PanCallbacks {
  onStart?: (sessionId: string) => void;
  onChunk?: (chunk: PanTranscriptChunk) => void;
  onPermission?: (prompt: PanPermissionPrompt) => void;
  onPermissionResolved?: (sessionId: string, promptId: string) => void;
  onLockChange?: (locked: boolean) => void;
}

export interface PanResult {
  sessionId: string;
  answer?: string;
  proposal?: PanProposalDiff;
  error?: string;
}

async function writeViewport(directory: string, base64: string) {
  const png = Buffer.from(base64, "base64");
  if (png.toString("base64") !== base64 || png.toString("hex", 0, 8) !== "89504e470d0a1a0a") {
    throw new Error("Invalid viewport PNG");
  }
  const file = path.join(directory, "viewport.png");
  await writeFile(file, png, { mode: 0o600, flag: "wx" });
  return file;
}

function startParams(doc: BoardDocument, request: PanRequest, mode: PanMode, images?: string[]) {
  const { profile, model, effort, projectDir } = request;
  if (mode === "cli-loop" && (!projectDir || !path.isAbsolute(projectDir))) {
    throw new Error("Save the project before granting workspace access");
  }
  if (!profile?.trim() || profile === "all") {
    throw new Error("Select one pan profile");
  }
  return {
    agents: [{ profile, model, effort }],
    text: buildPanPrompt(doc, { ...request, mode }),
    images,
    cwd: projectDir ?? process.cwd(),
    readOnly: mode !== "cli-loop",
    worktree: "none",
    permissions: "ask",
  };
}

function startError(reason: unknown) {
  const message = typeof reason === "string" ? reason : "";
  if (/unknown profile/iu.test(message)) {
    return new Error("Pan does not recognize this profile. Refresh and select a profile.");
  }
  if (/\b(?:effort|thought_level)\b/iu.test(message)) {
    return new Error("Pan rejected the selected effort. Refresh or use the model default.");
  }
  if (/\bmodel\b/iu.test(message)) {
    return new Error("Pan rejected the selected model. Refresh or use the profile default.");
  }
  if (/unauthorized|authentication|log[ -]?in|api[_ -]?key/iu.test(message)) {
    return new Error("Pan could not authenticate. Check the profile credentials.");
  }
  return new Error("Pan could not start a session. Check the profile and its agent installation.");
}

function startedId(result: unknown): string {
  const sessions = record(result) && result["sessions"];
  const first: unknown = Array.isArray(sessions) && sessions[0];
  if (!record(first) || typeof first["id"] !== "string" || !first["id"]) {
    const errors = record(result) && result["errors"];
    throw startError(Array.isArray(errors) ? errors[0] : undefined);
  }
  return first["id"];
}

function permission(value: unknown, sessionId: string): PanPermissionPrompt | undefined {
  if (!record(value) || value["sessionId"] !== sessionId) {
    return undefined;
  }
  const { id, title, detail, options } = value;
  if (
    typeof id !== "string" ||
    typeof title !== "string" ||
    typeof detail !== "string" ||
    !Array.isArray(options)
  ) {
    return undefined;
  }
  const choices = options.filter(record).map((option) => option["id"]);
  return {
    sessionId,
    promptId: id,
    title,
    detail,
    options: choices.filter((choice): choice is string => typeof choice === "string"),
  };
}

function turnResult(doc: BoardDocument, sessionId: string, mode: PanMode, text: string): PanResult {
  if (mode === "proposal") {
    return { sessionId, ...verifyDesignReply(doc, extractProposalPatch(text)) };
  }
  const answer = text.trim();
  if (answer) {
    return { sessionId, answer };
  }
  return mode === "ask" ? { sessionId, error: "Pan returned no answer." } : { sessionId };
}

class Transcript {
  private readonly items = new Map<string, string | null>();
  private latest = "";

  get text() {
    return this.items.get(this.latest) ?? "";
  }

  update(event: Frame) {
    const { type, item, itemId, text } = event;
    if (type === "item" && record(item)) {
      return this.replace(item);
    }
    if (
      type !== "delta" ||
      typeof itemId !== "string" ||
      typeof text !== "string" ||
      this.items.get(itemId) === null
    ) {
      return "";
    }
    this.latest = itemId;
    this.items.set(itemId, this.text + text);
    return text;
  }

  private replace(item: Frame) {
    const { id, kind, text } = item;
    if (typeof id !== "string") {
      return "";
    }
    if (kind !== "assistant" || typeof text !== "string") {
      this.items.set(id, null);
      return "";
    }
    this.latest = id;
    const previous = this.text;
    this.items.set(id, text);
    return text.startsWith(previous) ? text.slice(previous.length) : text;
  }
}

class PanTurn {
  private readonly mode: PanMode;
  sessionId = "";
  private readonly callbacks: PanCallbacks;
  private readonly transcript = new Transcript();
  private readonly permissions = new Set<string>();
  private readonly shutdown = new AbortController();
  private socket?: PanSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private cancelled?: string;

  constructor(request: PanRequest, callbacks: PanCallbacks) {
    this.callbacks = callbacks;
    this.mode = request.mode ?? "proposal";
  }

  get cli() {
    return this.mode === "cli-loop";
  }

  async run(doc: BoardDocument, req: PanRequest, options: PanBridgeOptions): Promise<PanResult> {
    let result: PanResult;
    try {
      result = await this.execute(doc, req, options);
    } catch (error) {
      result = {
        sessionId: this.sessionId,
        error: this.cancelled ?? (error instanceof Error ? error.message : "Pan failed"),
      };
    } finally {
      clearTimeout(this.timer);
      this.shutdown.abort();
      if (this.cli && this.socket) {
        this.callbacks.onLockChange?.(false);
      }
    }
    const { sessionId, error } = result;
    this.callbacks.onChunk?.({ sessionId, text: "", error, done: true });
    return result;
  }

  private async execute(doc: BoardDocument, req: PanRequest, options: PanBridgeOptions) {
    const png = req.viewportPngBase64;
    await using directory =
      png === undefined
        ? undefined
        : await mkdtempDisposable(path.resolve(tmpdir(), "pancb-viewport-"));
    const images =
      directory && png !== undefined ? [await writeViewport(directory.path, png)] : undefined;
    const params = startParams(doc, req, this.mode, images);
    this.socket = await this.connect(params, options);
    if (this.cli) {
      this.callbacks.onLockChange?.(true);
    }
    this.sessionId = startedId(await this.socket.call("start", params));
    return await this.follow(doc, this.socket, options.timeoutMs);
  }

  private async connect(params: ReturnType<typeof startParams>, options: PanBridgeOptions) {
    const info = await liveDaemon(options.panHome ?? defaultHome);
    if (!info || this.shutdown.signal.aborted || !(await verifiedVersion(info))) {
      throw new Error("Pan daemon unavailable");
    }
    if (JSON.stringify(params).includes(info.token)) {
      throw new Error("Request contains a pan credential");
    }
    return connectPanWs(endpoint(info), this.shutdown.signal, options.timeoutMs);
  }

  private async follow(
    doc: BoardDocument,
    socket: PanSocket,
    timeoutMs = 120_000,
  ): Promise<PanResult> {
    const { sessionId } = this;
    this.callbacks.onStart?.(sessionId);
    this.watchIdle(timeoutMs);
    for await (const event of socket.events) {
      if (event["type"] === "prompt") {
        this.prompt(event["prompt"]);
      } else if (event["sessionId"] === sessionId && this.deliver(event)) {
        return this.complete(doc, event);
      }
      this.watchIdle(timeoutMs);
    }
    throw new Error("Pan stream ended unexpectedly");
  }

  private watchIdle(timeoutMs: number) {
    clearTimeout(this.timer);
    if (this.permissions.size === 0 && !this.cancelled) {
      this.timer = setTimeout(() => {
        void this.cancel("Pan turn timed out");
      }, timeoutMs);
    }
  }

  private complete(doc: BoardDocument, event: Frame): PanResult {
    const { sessionId } = this;
    if (this.cancelled || event["error"]) {
      return { sessionId, error: this.cancelled ?? "Pan turn failed" };
    }
    return turnResult(doc, sessionId, this.mode, this.transcript.text);
  }

  private prompt(value: unknown) {
    const prompt = permission(value, this.sessionId);
    if (prompt && !this.cancelled) {
      this.permissions.add(prompt.promptId);
      this.callbacks.onPermission?.(prompt);
    }
  }

  private deliver(event: Frame) {
    const { sessionId } = this;
    if (this.cancelled || event["type"] === "turn") {
      return event["phase"] === "ended";
    }
    if (event["type"] === "prompt_resolved" && typeof event["promptId"] === "string") {
      this.permissions.delete(event["promptId"]);
      this.callbacks.onPermissionResolved?.(sessionId, event["promptId"]);
    }
    const text = this.transcript.update(event);
    if (text) {
      this.callbacks.onChunk?.({ sessionId, text, done: false });
    }
    return false;
  }

  async answer(promptId: string, optionId: string) {
    if (!this.socket || this.cancelled || !this.permissions.has(promptId)) {
      return { ok: false };
    }
    try {
      await this.socket.call("answer", { sessionId: this.sessionId, promptId, optionId });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  async cancel(reason: string) {
    if (!this.socket || this.cancelled) {
      return { ok: false };
    }
    this.cancelled = reason;
    clearTimeout(this.timer);
    try {
      await this.socket.call("interrupt", this.sessionId);
      return { ok: true };
    } catch {
      return { ok: false };
    } finally {
      this.socket.close(reason);
    }
  }

  close() {
    if (this.sessionId) {
      void this.cancel("Pan connection closed");
    }
    this.shutdown.abort();
  }
}

class PanBridge {
  private readonly options: PanBridgeOptions;
  private readonly turns = new Set<PanTurn>();

  constructor(options: PanBridgeOptions) {
    this.options = options;
  }

  async status() {
    return discoverPanDaemon(this.options.panHome);
  }

  async sendPrompt(
    doc: BoardDocument,
    req: PanRequest,
    callbacks: PanCallbacks = {},
  ): Promise<PanResult> {
    const turn = new PanTurn(req, callbacks);
    if (turn.cli && [...this.turns].some((active) => active.cli)) {
      return { sessionId: "", error: "Pan is already editing this project" };
    }
    this.turns.add(turn);
    try {
      return await turn.run(doc, req, this.options);
    } finally {
      this.turns.delete(turn);
    }
  }

  private session(id: string) {
    return [...this.turns].find((turn) => turn.sessionId === id && id.length > 0);
  }

  async replyPermission(sessionId: string, promptId: string, choice: string) {
    return this.session(sessionId)?.answer(promptId, choice) ?? { ok: false };
  }

  async cancelSession(sessionId: string) {
    return this.session(sessionId)?.cancel("Pan turn cancelled") ?? { ok: false };
  }

  close() {
    for (const turn of this.turns) {
      turn.close();
    }
    this.turns.clear();
  }
}

export function createPanBridge(options: PanBridgeOptions = {}) {
  return new PanBridge(options);
}
