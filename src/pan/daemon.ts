import { mkdtempDisposableSync } from "node:fs";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import type { PanPromptRequest, PanTranscriptChunk } from "../shared/rpc.ts";
import type { BoardDocument, PanDaemonStatus, PanModel } from "../types.ts";
import { CorrectionLoop } from "./corrections.ts";
import { PcbMcpServer, type PanTools } from "./mcp.ts";
import { buildPanPrompt, type PanPrompt, systemPrompt } from "./prompts.ts";
import { redactCredentials } from "./redaction.ts";

export type { PanTools } from "./mcp.ts";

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
    return new WebSocket(`ws://127.0.0.1:${port}/ws?events=none`, ["pan", `pan.bearer.${token}`]);
  } catch {
    throw new Error("Cannot open pan WebSocket");
  }
}

interface Pending {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

class PanSocket {
  private readonly ws: WebSocket;
  private readonly timeoutMs: number;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private heartbeatMs = 0;
  private watchdog?: ReturnType<typeof setTimeout>;
  readonly closed = new AbortController();
  onEvent?: (event: Frame) => void;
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
      const timer =
        method === "hello"
          ? setTimeout(() => this.close("Pan hello timed out"), this.timeoutMs)
          : undefined;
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
      waiter.reject(rpcError(waiter.method, frame["error"]));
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
    if (!record(hello) || hello["appMcp"] !== true) {
      this.close("Upgrade Pan to use app MCP sessions.");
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
      this.onEvent?.(frame["event"]);
    }
    clearTimeout(this.watchdog);
    if (!this.closed.signal.aborted) {
      this.watchdog = setTimeout(() => this.close("Pan heartbeat timed out"), this.heartbeatMs * 3);
    }
  }

  private send(method: string, ...params: unknown[]) {
    if (this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Pan connection closed");
    }
    this.nextId += 1;
    const id = this.nextId;
    this.ws.send(JSON.stringify({ id, method, params }));
    return id;
  }

  async call(method: string, params: unknown) {
    return this.wait(this.send(method, params), method);
  }

  release(sessionId: string, interrupt: boolean) {
    if (sessionId && this.ws.readyState === WebSocket.OPEN) {
      if (interrupt) {
        this.send("interrupt", sessionId);
      }
      this.send("release", sessionId);
    }
    this.close();
  }

  close(reason = "Pan connection closed") {
    if (this.closed.signal.aborted) {
      return;
    }
    clearTimeout(this.watchdog);
    const error = new Error(reason);
    this.closed.abort(error);
    this.onEvent = undefined;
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
  const close = () => socket.close();
  signal?.addEventListener("abort", close, { once: true });
  try {
    await socket.ready;
  } finally {
    signal?.removeEventListener("abort", close);
  }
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
  conversationId: string;
  reviewOutcome?: PanPrompt["reviewOutcome"];
  tools: PanTools;
}

export interface PanCallbacks {
  onStart?: (sessionId: string) => void;
  onChunk?: (chunk: PanTranscriptChunk) => void;
}

export interface PanResult {
  sessionId: string;
  answer?: string;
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

function rpcError(method: string, reason: unknown) {
  if (typeof reason === "string" && /mcp/iu.test(reason)) {
    return new Error("Pan could not attach the PCB tools or reach their MCP endpoint.");
  }
  if (method === "send") {
    return new Error("Pan session unavailable. Send again to start a new session.");
  }
  return startError(typeof reason === "string" ? reason : "");
}

function startError(message: string) {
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

function checkResult(method: string, result: unknown) {
  const errors = record(result) && result["errors"];
  if (Array.isArray(errors) && errors.length) {
    throw rpcError(method, errors[0]);
  }
}

function startedId(result: unknown, secrets: string[]): string {
  checkResult("start", result);
  const sessions = record(result) && result["sessions"];
  const first: unknown = Array.isArray(sessions) && sessions[0];
  if (!record(first) || typeof first["id"] !== "string" || !first["id"]) {
    throw rpcError("start", null);
  }
  const { id } = first;
  if (secrets.some((secret) => id.includes(secret))) {
    throw new Error("Invalid Pan session ID");
  }
  return id;
}

function partialSuffix(text: string, secret: string) {
  for (let size = Math.min(text.length, secret.length - 1); size > 0; size -= 1) {
    if (text.endsWith(secret.slice(0, size))) {
      return size;
    }
  }
  return 0;
}

class Transcript {
  private readonly items = new Map<string, string | null>();
  private latest = "";
  private pending = "";
  private readonly secrets: string[];

  constructor(secrets: string[]) {
    this.secrets = secrets;
  }

  private clean(text: string) {
    let output = text;
    for (const secret of this.secrets) {
      output = output.replaceAll(secret, "[redacted]");
    }
    return output;
  }

  chunk(text: string, final = false) {
    const combined = this.clean(this.pending + text);
    const held = final
      ? 0
      : Math.max(...this.secrets.map((secret) => partialSuffix(combined, secret)));
    const split = combined.length - held;
    this.pending = combined.slice(split);
    return redactCredentials(combined.slice(0, split));
  }

  get answer() {
    return redactCredentials(this.clean(this.text.trim()));
  }

  private get text() {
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
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  readonly corrections: CorrectionLoop;
  private readonly callbacks: PanCallbacks;
  private readonly timeoutMs: number;
  private timer?: ReturnType<typeof setTimeout>;
  private stream?: ReadableStreamDefaultController<Frame>;
  private readonly events = new ReadableStream<Frame>({
    start: (stream) => {
      this.stream = stream;
    },
  });
  sessionId = "";

  constructor(callbacks: PanCallbacks, timeoutMs = 120_000) {
    this.corrections = new CorrectionLoop(timeoutMs, (reason) => this.stop(reason));
    this.callbacks = callbacks;
    this.timeoutMs = timeoutMs;
  }

  progress = () => {
    clearTimeout(this.timer);
    if (!this.signal.aborted) {
      this.timer = setTimeout(() => this.stop("Pan turn timed out"), this.timeoutMs);
    }
  };

  receive(event: Frame) {
    this.stream?.enqueue(event);
  }

  stop(reason: string) {
    if (this.signal.aborted) {
      return;
    }
    clearTimeout(this.timer);
    const error = new Error(reason);
    this.stream?.error(error);
    this.controller.abort(error);
  }

  private emit(text: string) {
    if (text) {
      this.callbacks.onChunk?.({ sessionId: this.sessionId, text, done: false });
    }
  }

  private deliver(event: Frame, transcript: Transcript) {
    const { type, item } = event;
    if (type === "turn" && event["phase"] === "ended") {
      if (event["error"]) {
        throw new Error("Pan turn failed");
      }
      this.emit(transcript.chunk("", true));
      const { answer } = transcript;
      return answer ? { sessionId: this.sessionId, answer } : { sessionId: this.sessionId };
    }
    const text = transcript.update(event);
    if (text || (record(item) && item["kind"] === "tool")) {
      this.progress();
    }
    this.emit(transcript.chunk(text));
    return undefined;
  }

  async follow(sessionId: string, secrets: string[]) {
    const transcript = new Transcript(secrets);
    this.signal.throwIfAborted();
    this.sessionId = sessionId;
    this.callbacks.onStart?.(sessionId);
    for await (const event of this.events) {
      this.signal.throwIfAborted();
      if (exited(event["session"], sessionId)) {
        throw new Error("Pan provider session closed");
      }
      const result = event["sessionId"] === sessionId ? this.deliver(event, transcript) : undefined;
      if (result) {
        return result;
      }
    }
    throw new Error("Pan stream ended unexpectedly");
  }

  failure(error: unknown) {
    const reason = this.signal.aborted ? this.signal.reason : error;
    return {
      sessionId: this.sessionId,
      error: reason instanceof Error ? reason.message : "Pan failed",
    };
  }

  finish() {
    clearTimeout(this.timer);
    this.stream = undefined;
    this.corrections.clear();
    this.controller.abort();
  }
}

function bindingKey(req: PanRequest, info: Daemon) {
  const { conversationId, profile, model, effort } = req;
  return JSON.stringify([conversationId, profile, model, effort, info.pid, info.port, info.token]);
}

function exited(session: unknown, id: string) {
  return (
    record(session) &&
    session["id"] === id &&
    (session["attached"] === false || session["state"] === "closed")
  );
}

class PanBinding {
  readonly key: string;
  private readonly socket: PanSocket;
  private readonly mcp: PcbMcpServer;
  private readonly cwd: string;
  private readonly secrets: string[];
  private turn?: PanTurn;
  private id = "";

  constructor(socket: PanSocket, key: string, token: string) {
    const workspace = mkdtempDisposableSync(path.resolve(tmpdir(), "pancb-agent-"));
    this.cwd = workspace.path;
    socket.closed.signal.addEventListener("abort", () => workspace.remove(), { once: true });
    this.mcp = new PcbMcpServer();
    const { headers, url } = this.mcp.endpoint;
    this.secrets = [token, headers.Authorization.slice(7), url, new URL(url).origin];
    this.key = key;
    this.socket = socket;
    socket.onEvent = (event) => this.receive(event);
    socket.closed.signal.addEventListener(
      "abort",
      () => {
        this.mcp.close();
        this.turn?.stop(socket.closed.signal.reason.message);
      },
      { once: true },
    );
  }

  get closed() {
    return this.socket.closed.signal.aborted;
  }

  private receive(event: Frame) {
    const { session, type } = event;
    if (type === "session" && exited(session, this.id)) {
      this.socket.close("Pan provider session closed");
      return;
    }
    if (type === "turn" || type === "delta" || type === "item" || type === "session") {
      this.turn?.receive(event);
    }
  }

  private async send(req: PanRequest, text: string, images?: string[]) {
    const { profile, model, effort } = req;
    const { cwd } = this;
    const context = JSON.stringify([text, cwd, profile, model, effort]);
    if (this.secrets.some((secret) => context.includes(secret))) {
      throw new Error("Request contains a Pan credential");
    }
    if (this.id) {
      checkResult("send", await this.socket.call("send", { ids: [this.id], text, images }));
      return;
    }
    this.id = startedId(
      await this.socket.call("start", {
        agents: [{ profile, model, effort }],
        text,
        images,
        cwd,
        readOnly: true,
        worktree: "none",
        permissions: "ask",
        appMcp: this.mcp.endpoint,
        systemPrompt,
      }),
      this.secrets,
    );
  }

  private begin(turn: PanTurn, tools: PanTools) {
    this.turn = turn;
    turn.sessionId = this.id;
    this.mcp.turn = {
      tools,
      signal: turn.signal,
      progress: turn.progress,
      corrections: turn.corrections,
    };
    turn.signal.addEventListener("abort", this.close, { once: true });
    turn.progress();
  }

  async run(turn: PanTurn, doc: BoardDocument, req: PanRequest, images?: string[]) {
    const history = this.id ? undefined : req.history;
    const text = buildPanPrompt(doc, { ...req, history, mode: req.mode ?? "proposal" });
    this.begin(turn, req.tools);
    await this.send(req, text, images);
    const result = await turn.follow(this.id, this.secrets);
    turn.signal.removeEventListener("abort", this.close);
    this.turn = undefined;
    this.mcp.turn = undefined;
    return result;
  }

  close = () => {
    if (!this.closed) {
      this.socket.release(this.id, Boolean(this.turn));
    }
  };
}

class PanBridge {
  private readonly options: PanBridgeOptions;
  private binding?: PanBinding;
  private active?: PanTurn;
  private closed = false;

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
    if (this.closed) {
      return { sessionId: "", error: "Pan bridge closed" };
    }
    if (this.active) {
      return { sessionId: "", error: "Pan is already running a turn" };
    }
    const turn = new PanTurn(callbacks, this.options.timeoutMs);
    this.active = turn;
    const result = await this.run(turn, doc, req);
    callbacks.onChunk?.({ sessionId: result.sessionId, text: "", done: true, error: result.error });
    return result;
  }

  private async run(turn: PanTurn, doc: BoardDocument, req: PanRequest): Promise<PanResult> {
    try {
      return await this.execute(turn, doc, req);
    } catch (error) {
      const result = turn.failure(error);
      if (this.active === turn) {
        this.reset();
      }
      return result;
    } finally {
      if (this.active === turn) {
        this.active = undefined;
      }
      turn.finish();
    }
  }

  private async execute(turn: PanTurn, doc: BoardDocument, req: PanRequest) {
    if (!req.profile?.trim() || req.profile === "all") {
      throw new Error("Select one pan profile");
    }
    const png = req.viewportPngBase64;
    await using directory =
      png === undefined
        ? undefined
        : await mkdtempDisposable(path.resolve(tmpdir(), "pancb-viewport-"));
    const images =
      directory && png !== undefined ? [await writeViewport(directory.path, png)] : undefined;
    const binding = await this.connect(turn, req);
    turn.signal.throwIfAborted();
    return await binding.run(turn, doc, req, images);
  }

  private async connect(turn: PanTurn, req: PanRequest) {
    const info = await liveDaemon(this.options.panHome ?? defaultHome);
    if (!info || !(await verifiedVersion(info))) {
      throw new Error("Pan daemon unavailable");
    }
    turn.signal.throwIfAborted();
    const key = bindingKey(req, info);
    if (!this.binding || this.binding.closed || this.binding.key !== key) {
      this.binding?.close();
      return this.openBinding(turn.signal, info, key);
    }
    return this.binding;
  }

  private async openBinding(signal: AbortSignal, info: Daemon, key: string) {
    const socket = await connectPanWs(endpoint(info), signal, this.options.timeoutMs);
    try {
      signal.throwIfAborted();
      socket.closed.signal.throwIfAborted();
      this.binding = new PanBinding(socket, key, info.token);
      return this.binding;
    } catch (error) {
      socket.close();
      throw error;
    }
  }

  async cancelSession(sessionId: string) {
    if (!this.active || this.active.sessionId !== sessionId) {
      return { ok: false };
    }
    this.active.stop("Pan turn cancelled");
    return { ok: true };
  }

  reset() {
    this.active?.stop("Pan connection closed");
    this.active = undefined;
    this.binding?.close();
    this.binding = undefined;
  }

  close() {
    this.closed = true;
    this.reset();
  }
}

export function createPanBridge(options: PanBridgeOptions = {}) {
  return new PanBridge(options);
}
