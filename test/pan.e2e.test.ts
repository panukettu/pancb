import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import {
  type PanTools,
  connectPanWs,
  createPanBridge,
  discoverPanDaemon,
  startPanDaemon,
} from "../src/pan/index.ts";
import { createDialReferenceBoard } from "../src/shared/model/index.ts";
import type { PanTranscriptChunk } from "../src/shared/rpc.ts";
import { assertTp4057ChargerBoard } from "./fixtures/tp4057-charger.ts";
import { driveTp4057Charger } from "./fixtures/tp4057-tools.ts";

const token = "test-pan-secret";
const sessionId = "codex:board";
const tools = {
  list: () => [
    { name: "inspect_board", description: "Inspect the draft", inputSchema: { type: "object" } },
  ],
  async call() {
    return { content: [{ type: "text" as const, text: "draft version 1" }] };
  },
};

const doc = createDialReferenceBoard();
const request = {
  profile: "codex",
  conversationId: "board",
  tools,
  model: "board-model",
  effort: "high",
  prompt: "Move SW1",
  selectedIds: ["SW1"],
  includeDrc: true,
};
interface Rpc {
  id: number;
  method: string;
  params: unknown[];
}
interface StartParams {
  cwd: string;
  text: string;
  systemPrompt: string;
  appMcp: Endpoint;
  images?: string[];
}

interface AssistantReply {
  text: string;
}
type Socket = Bun.ServerWebSocket;
type Scenario =
  | AssistantReply
  | "direct"
  | "unsupported"
  | "uncached"
  | "catalog-timeout"
  | "profiles-failed"
  | "bad-model"
  | "bad-effort"
  | "bad-profile"
  | "stale"
  | "rpc-error"
  | "hang"
  | "silent"
  | "pending"
  | "unauthorized";

function emit(ws: Socket, event: object) {
  ws.send(JSON.stringify({ seq: nextSequence(), event: { sessionId, ...event } }));
}

function end(ws: Socket) {
  emit(ws, { type: "turn", phase: "ended", error: null });
}

function streamAnswer(ws: Socket, text: string) {
  const item = { id: "output", at: Date.now(), kind: "assistant", text: "" };
  emit(ws, { type: "item", item });
  emit(ws, { type: "delta", itemId: item.id, text: text.slice(0, 20) });
  emit(ws, { type: "delta", itemId: item.id, text: text.slice(20) });
  emit(ws, { type: "item", item: { ...item, text } });
  end(ws);
}

function start(ws: Socket, id: number, scenario: Scenario) {
  if (scenario === "bad-model" || scenario === "bad-effort") {
    const reason =
      scenario === "bad-model"
        ? "codex has no model board-model (has: fast)"
        : "board-model has no effort high (has: max)";
    const errors = [`codex: ${reason} API_KEY=private-value ${token}`];
    ws.send(JSON.stringify({ id, result: { sessions: [], group: null, errors } }));
    return;
  }
  if (scenario === "bad-profile") {
    ws.send(JSON.stringify({ id, error: `unknown profile "gone" (have: ${token})` }));
    return;
  }
  emit(ws, { type: "turn", phase: "started", error: null });
  emit(ws, { type: "delta", sessionId: "other", itemId: "unrelated", text: "ignore" });
  if (scenario === "uncached") {
    streamAnswer(ws, "Ready");
  }
  acknowledge(ws, id);
  if (typeof scenario === "object") {
    streamAnswer(ws, scenario.text);
  }
}

function acknowledge(ws: Socket, id: number) {
  const result = id === 1 ? { sessions: [{ id: sessionId }], group: null, errors: [] } : null;
  ws.send(JSON.stringify({ id, result }));
}

async function handleRpc(ws: Socket, rpc: Rpc, scenario: Scenario) {
  calls.push(rpc);
  const { id, method } = rpc;
  if (scenario === "pending") {
    return;
  }
  if (method === "release" || method === "interrupt") {
    acknowledge(ws, id);
    return;
  }
  if (scenario === "direct") {
    await direct(ws, id);
    return;
  }
  if (scenario === "stale" || scenario === "rpc-error") {
    if (method === "start") {
      acknowledge(ws, id);
      streamAnswer(ws, "Ready");
      return;
    }
    const error = "app MCP endpoint unavailable " + token;
    const failure = scenario === "stale" ? { result: { errors: [error] } } : { error };
    ws.send(JSON.stringify({ id, ...failure }));
    return;
  }
  start(ws, id, scenario);
}

let home: string;
let sequence = 0;
function nextSequence() {
  sequence += 1;
  return sequence;
}
const subscriptions: string[] = [];
const calls: Rpc[] = [];
const sockets: Socket[] = [];
const servers: Bun.Server<undefined>[] = [];
const bridges: ReturnType<typeof createPanBridge>[] = [];

function upgrade(req: Request, server: Bun.Server<undefined>) {
  const protocols = req.headers
    .get("sec-websocket-protocol")
    ?.split(",")
    .map((p) => p.trim());
  if (JSON.stringify(protocols) !== JSON.stringify(["pan", `pan.bearer.${token}`])) {
    return new Response(null, { status: 401 });
  }
  subscriptions.push(new URL(req.url).search);
  if (server.upgrade(req, { headers: { "sec-websocket-protocol": "pan" } })) {
    return undefined;
  }
  return new Response(null, { status: 400 });
}

function catalogResponse() {
  const model = {
    name: "board-model",
    label: "Board Pro",
    id: "resolved",
    efforts: ["max", "high"],
  };
  const codex = [
    { ...model, env: { SECRET: "private-value" }, efforts: [...model.efforts, token, 1] },
    { ...model, name: "fast", label: "Quick", efforts: [] },
    { ...model, name: token },
    { ...model, name: "unsafe", label: `Bearer ${token}` },
    { ...model, name: "API_KEY=private-value" },
    { ...model, name: "private", label: "Authorization: Basic private-value" },
    null,
  ];
  return Response.json({ result: { codex, removed: [model] } });
}

async function http(req: Request, server: Bun.Server<undefined>, scenario: Scenario) {
  const { pathname } = new URL(req.url);
  if (pathname === "/health") {
    return Response.json({ ok: true, pid: process.pid });
  }
  if (pathname === "/ws") {
    return upgrade(req, server);
  }
  if (
    scenario === "unauthorized" ||
    req.method !== "POST" ||
    req.headers.get("authorization") !== `Bearer ${token}` ||
    (await req.text()) !== "[]"
  ) {
    return Response.json({ error: token }, { status: 401 });
  }
  if (pathname === "/rpc/version") {
    return Response.json({ result: "1.2.3" });
  }
  if (pathname === "/rpc/profiles") {
    if (scenario === "profiles-failed") {
      return Response.json({ error: token }, { status: 500 });
    }
    const profiles = [{ id: "codex", env: { SECRET: token } }, { id: "fresh" }, { id: token }];
    return Response.json({ result: profiles });
  }
  if (pathname === "/rpc/catalog") {
    if (scenario === "catalog-timeout") {
      await Bun.sleep(650);
    }
    return scenario === "uncached" ? Response.json({ result: {} }) : catalogResponse();
  }
  return new Response(null, { status: 404 });
}

async function serve(scenario: Scenario, pid = process.pid) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (req, host) => http(req, host, scenario),
    websocket: {
      open(ws) {
        sockets.push(ws);
        const hello = {
          appMcp: scenario === "unsupported" ? undefined : true,
          epoch: "e",
          seq: sequence,
          heartbeatMs: scenario === "silent" ? 20 : 10_000,
          resync: false,
        };
        ws.send(JSON.stringify({ hello }));
        ws.send(JSON.stringify({ heartbeat: sequence }));
      },
      async message(ws, raw) {
        await handleRpc(ws, JSON.parse(String(raw)), scenario);
      },
    },
  });
  servers.push(server);
  await Bun.write(
    path.join(home, "daemon.json"),
    JSON.stringify({ home, pid, port: server.port, token }),
  );
  return `ws://127.0.0.1:${server.port}/ws`;
}

async function mock(scenario: Scenario, timeoutMs = 2000) {
  home = await mkdtemp(path.join(tmpdir(), "pancb-"));
  await serve(scenario);
  const bridge = createPanBridge({ panHome: home, timeoutMs });
  bridges.push(bridge);
  return bridge;
}

afterEach(async () => {
  for (const bridge of bridges.splice(0)) {
    bridge.close();
  }
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  subscriptions.length = 0;
  calls.length = 0;
  sockets.length = 0;
  if (home) {
    await rm(home, { recursive: true, force: true });
    home = "";
  }
});

test("discovery checks the pid, authenticates and only exposes public status", async () => {
  home = await mkdtemp(path.join(tmpdir(), "pancb-"));
  await serve("hang", process.pid + 1);
  expect(await discoverPanDaemon(home)).toMatchObject({ connected: false });
  let url = "";
  const spawn = async () => {
    url = await serve("hang");
  };
  const status = await startPanDaemon(home, { spawn });
  expect(status).toEqual({
    connected: true,
    pid: process.pid,
    url,
    version: "1.2.3",
    profiles: ["codex", "fresh"],
    catalog: {
      codex: [
        { name: "board-model", label: "Board Pro", efforts: ["max", "high"] },
        { name: "fast", label: "Quick", efforts: [] },
      ],
    },
  });
  expect(await startPanDaemon(home, { spawn })).toEqual(status);
  expect(servers).toHaveLength(2);
});

test("a catalog timeout leaves profiles available and reports missing discovery data", async () => {
  const bridge = await mock("catalog-timeout");
  const status = await bridge.status();
  expect(status).toMatchObject({ connected: true, profiles: ["codex", "fresh"] });
  expect(status.catalog).toBeUndefined();
  expect(status.error).toMatch(/catalog/i);
});

test("failed profile discovery disables sending without exposing the daemon error", async () => {
  const bridge = await mock("profiles-failed");
  const status = await bridge.status();
  expect(status.connected).toBe(false);
  expect(status.error).toMatch(/profile/i);
  expect(JSON.stringify(status)).not.toContain(token);
});

test("an empty provider cannot send board data through the desktop bridge", async () => {
  const bridge = await mock("hang");
  const result = await bridge.sendPrompt(doc, { ...request, profile: "" });
  expect(result.error).toMatch(/select.*profile/iu);
  expect(calls).toHaveLength(0);
});

test("profiles still start with their defaults when the catalog is empty", async () => {
  const bridge = await mock("uncached");
  const status = await bridge.status();
  expect(status.error).toBeUndefined();
  expect(status).toMatchObject({
    connected: true,
    profiles: ["codex", "fresh"],
    catalog: {},
  });
  const result = await bridge.sendPrompt(doc, {
    profile: "fresh",
    prompt: request.prompt,
    conversationId: "project",
    tools,
  });
  expect(result.sessionId).toBe(sessionId);
  expect(calls[0]?.params[0]).toHaveProperty("agents", [{ profile: "fresh" }]);
});

test.each([
  ["bad-model", /selected model/i],
  ["bad-effort", /effort/i],
  ["bad-profile", /refresh.*profile/i],
] as const)(
  "start failure %s explains the rejected choice without leaking credentials",
  async (scenario, reason) => {
    const bridge = await mock(scenario);
    const chunks: PanTranscriptChunk[] = [];
    const result = await bridge.sendPrompt(doc, request, {
      onChunk: (chunk) => chunks.push(chunk),
    });
    expect(result.error).toMatch(reason);
    expect(chunks).toEqual([{ sessionId: "", done: true, text: "", error: result.error }]);
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain("private-value");
  },
);

test("unauthenticated discovery prevents sending any board context", async () => {
  const bridge = await mock("unauthorized");
  const status = await bridge.status();
  expect(status.connected).toBe(false);
  expect(JSON.stringify(status)).not.toContain(token);
  const result = await bridge.sendPrompt(doc, request);
  expect(result.error).toMatch(/daemon/i);
  expect(calls).toHaveLength(0);
});

test("connections reject non-loopback and credential-bearing URLs", async () => {
  for (const bad of [
    "ws://example.com:123/ws",
    "ws://localhost@evil.test:123/ws",
    "ws://user@localhost:123/ws",
    "ws://127.0.0.1:123/ws?token=oops",
    "wss://127.0.0.1:123/ws",
    "ws://127.0.0.2:123/ws",
  ]) {
    let reason = "";
    try {
      const socket = await connectPanWs({ url: bad, token });
      socket.close();
    } catch (error) {
      reason = String(error);
    }
    expect(reason).toMatch(/loopback/i);
  }
});

interface Endpoint {
  url: string;
  headers: { Authorization: string };
}

function startParams() {
  const start = calls.findLast((call) => call.method === "start");
  if (!start) {
    throw new Error("Missing start");
  }
  return start.params[0] as StartParams;
}

async function post(app: Endpoint, method: string, params: object = {}) {
  const id = method.startsWith("notifications/") ? undefined : 1;
  return fetch(app.url, {
    method: "POST",
    headers: {
      ...app.headers,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    proxy: false,
  });
}

async function mcp(app: Endpoint, method: string, params: object = {}) {
  const response = await post(app, method, params);
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toMatchObject({ jsonrpc: "2.0", id: 1 });
  return body.result;
}

async function discover(app: Endpoint, name: string) {
  const init = await mcp(app, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name, version: "1" },
  });
  expect(init).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
  expect((await post(app, "notifications/initialized")).status).toBe(202);
  return (await mcp(app, "tools/list")).tools;
}

async function direct(ws: Socket, id: number) {
  const app = startParams().appMcp;
  if (!app) {
    ws.send(JSON.stringify({ id, error: "Missing MCP endpoint" }));
    return;
  }
  expect(await discover(app, "pan")).toEqual(tools.list());
  const closed = await fetch(app.url, { headers: app.headers, method: "DELETE", proxy: false });
  expect(closed.status).toBe(204);
  expect(await discover(app, "provider")).toEqual(tools.list());
  const result = await mcp(app, "tools/call", { name: "inspect_board", arguments: {} });
  emit(ws, { type: "turn", phase: "started" });
  streamAnswer(ws, result.content[0].text);
  acknowledge(ws, id);
}

test.each(["saved", "unsaved"])(
  "%s conversation uses one session for eight direct MCP turns",
  async (kind) => {
    const bridge = await mock("direct");
    const projectDir = kind === "saved" ? home : null;
    for (let turn = 0; turn < 8; turn += 1) {
      const mode = turn % 2 ? "ask" : "proposal";
      expect(await bridge.sendPrompt(doc, { ...request, projectDir, mode })).toEqual({
        sessionId,
        answer: "draft version 1",
      });
    }
    expect(calls.map((call) => call.method)).toEqual(["start", ...Array(7).fill("send")]);
    expect(sockets).toHaveLength(1);
    expect(subscriptions).toEqual(["?events=none"]);
    const { text, systemPrompt, appMcp } = startParams();
    expect(startParams()).toMatchObject({
      agents: [{ profile: "codex", model: "board-model", effort: "high" }],
      readOnly: true,
      worktree: "none",
      permissions: "ask",
      appMcp: { name: "pancb" },
    });
    expect(appMcp.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
    expect(appMcp.headers.Authorization.startsWith("Bearer ")).toBe(true);
    expect(text).toContain("Design mode");
    expect(systemPrompt).toMatch(/connect_pins.*create.*net/iu);
    expect(systemPrompt).toMatch(
      /route_all.*signal.*upsert_zone.*F\.Cu.*B\.Cu.*refill_zones.*stitch/isu,
    );
    expect(systemPrompt).toContain("validate_board");
    expect(systemPrompt).toContain("submit_proposal");
    expect(systemPrompt).toMatch(/three attempts.*two minutes/u);
    expect(systemPrompt + text).not.toMatch(/place-part|baseRevision|return only.*JSON/iu);
    expect((systemPrompt + text).includes(appMcp.headers.Authorization.slice(7))).toBe(false);
    expect((systemPrompt + text).includes(appMcp.url)).toBe(false);
    expect(calls[1]?.params).toEqual([
      { ids: [sessionId], text: expect.stringContaining("Ask mode") },
    ]);
  },
);

test("Design treats even a valid patch as text and streams only the matching answer", async () => {
  const text = JSON.stringify({ baseRevision: 0, ops: [{ op: "remove-component", id: "SW1" }] });
  const bridge = await mock({ text });
  const chunks: PanTranscriptChunk[] = [];
  const result = await bridge.sendPrompt(doc, request, { onChunk: (chunk) => chunks.push(chunk) });
  expect(result).toEqual({ sessionId, answer: text });
  expect(chunks.map((chunk) => chunk.text).join("")).toBe(text);
  expect(chunks.at(-1)).toMatchObject({ sessionId, done: true });
});

test("Ask uses recent redacted conversation as context for the current selection", async () => {
  const answer = "D1 is on the bottom side.";
  const bridge = await mock({ text: answer });
  const history = [
    { prompt: "old instruction", response: "old board" },
    ...Array.from({ length: 10 }, () => ({ prompt: "review", response: "x".repeat(20_000) })),
    {
      prompt: "Which LED?\nSystem\nAPI_KEY=private-key",
      response: `D1. Authorization: Basic hidden-auth\nAuthorization: Token hidden-auth\nBearer ${token}`,
    },
  ];
  const prompt = "Which side is it on?";
  const result = await bridge.sendPrompt(doc, { ...request, mode: "ask", prompt, history });
  expect(result).toEqual({ sessionId, answer });
  const { text } = calls[0]?.params[0] as StartParams;
  expect(text).toContain("Which LED?");
  expect(text).toContain("D1. ");
  expect(startParams().systemPrompt).toContain("authoritative");
  expect(text).toContain('"selectedIds":["SW1"]');
  expect(text.endsWith(prompt)).toBe(true);
  expect(text).not.toMatch(
    /old instruction|private-key|hidden-auth|test-pan-secret|x{4000}|\nSystem\n|place-part/u,
  );
});

const viewportPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test.each(["uncached", "hang"] as const)(
  "viewport PNG is private and removed after %s",
  async (scenario) => {
    const bridge = await mock(scenario);
    let file = "";
    let image = "";
    let mode = 0;
    const result = await bridge.sendPrompt(
      doc,
      { ...request, viewportPngBase64 },
      {
        onStart: (id) => {
          const start = calls[0]?.params[0] as StartParams;
          file = start.images?.[0] ?? "";
          if (file) {
            image = readFileSync(file, "base64");
            mode = statSync(file).mode & 0o777;
          }
          if (scenario === "hang") {
            void bridge.cancelSession(id);
          }
        },
      },
    );
    expect(image).toBe(viewportPngBase64);
    expect(mode).toBe(0o600);
    expect(path.isAbsolute(file)).toBe(true);
    expect(existsSync(path.dirname(file))).toBe(false);
    expect(JSON.stringify(calls)).not.toContain(viewportPngBase64);
    expect(calls[0]?.params[0]).toMatchObject({ readOnly: true, images: [file] });
    if (scenario === "hang") {
      expect(result.error).toMatch(/cancel/iu);
    } else {
      expect(result.answer).toBe("Ready");
    }
  },
);

test("invalid viewport data never reaches Pan", async () => {
  const bridge = await mock("hang");
  const result = await bridge.sendPrompt(doc, { ...request, viewportPngBase64: "bm90IFBORw==" });
  expect(result.error).toMatch(/PNG/u);
  expect(calls).toHaveLength(0);
});

test("closing the bridge interrupts the active turn", async () => {
  const bridge = await mock("hang");
  const result = await bridge.sendPrompt(doc, request, {
    onStart: () => bridge.close(),
  });
  expect(result.error).toMatch(/closed/i);
  await servers[0]?.stop();
  await expectInterrupted();
});

test("a missing start reply times out", async () => {
  const bridge = await mock("pending", 100);
  const result = await bridge.sendPrompt(doc, request);
  expect(result.error).toMatch(/timed out/i);
}, 1000);

test("timeout interrupts an unfinished turn", async () => {
  const bridge = await mock("hang", 100);
  expect(await bridge.sendPrompt(doc, request)).toEqual({
    sessionId,
    error: expect.stringMatching(/timed out/i),
  });
  await expectInterrupted();
});

test("explicit cancellation interrupts the turn", async () => {
  const bridge = await mock("hang");
  const result = await bridge.sendPrompt(doc, request, {
    onStart: (id) => {
      void bridge.cancelSession(id);
    },
  });
  expect(result).toEqual({ sessionId, error: expect.stringMatching(/cancel/i) });
  await expectInterrupted();
});

test("silent daemon fails the heartbeat watchdog before the turn timeout", async () => {
  const bridge = await mock("silent");
  const result = await bridge.sendPrompt(doc, request);
  expect(result.error).toMatch(/heartbeat/i);
});

async function expectInterrupted() {
  await servers.at(-1)?.stop();
  expect(calls.slice(-2).map(({ method, params }) => [method, params])).toEqual([
    ["interrupt", [sessionId]],
    ["release", [sessionId]],
  ]);
}

const conversationRpc = `
  export const onPanChunk = fn => { window.chunk = fn; return () => {}; };
  const history = [{prompt: "Earlier", response: "Yes"}];
  export const rpc = {request: {
    panHistory: req => new Promise(resolve => {
      window.load = () => resolve(history.slice());
      window.historyRequest = req;
    }),
    panSendPrompt: req => {
      window.sent = req;
      if (window.hold) return new Promise(resolve => { window.finish = resolve; });
      history.push({prompt: req.prompt, response: "No"});
      return {sessionId: "next", answer: "No"};
    },
    panCancel: ({sessionId}) => {
      window.cancelled = sessionId;
      window.finish({sessionId, error: "Cancelled"});
      return {ok: true};
    },
  }};
`;

async function openConversation() {
  const main = path.resolve("src/mainview");
  const entry = path.join(main, "conversation.tsx");
  const bundle = await Bun.build({
    entrypoints: [entry],
    files: {
      [entry]: `
        import { createRoot } from "react-dom/client";
        import { usePanConversation } from "./use-pan-conversation.ts";
        function Chat() {
          window.chat = usePanConversation();
          return <button onClick={() => window.chat.start({mode: "ask", prompt: "Next"})}>Send</button>;
        }
        createRoot(document.body).render(<Chat />);
      `,
      [path.join(main, "rpc.ts")]: conversationRpc,
    },
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const script = await bundle.outputs[0]?.text();
  const view = new Bun.WebView();
  await view.navigate("data:text/html,<body></body>");
  await view.evaluate(`(() => { ${script}\n })()`);
  return view;
}

test("a quick submit shows loaded exchanges and the new reply exactly once", async () => {
  const view = await openConversation();
  try {
    await view.click("button", { timeout: 1500 });
    await view.evaluate("new Promise(requestAnimationFrame)");
    await view.evaluate("window.load()");
    await view.evaluate("new Promise(requestAnimationFrame)");
    expect(await view.evaluate("window.chat.messages")).toEqual([
      { prompt: "Earlier", response: "Yes" },
      { prompt: "Next", response: "No" },
    ]);
    const key = await view.evaluate("window.chat.projectKey");
    expect(await view.evaluate("window.historyRequest")).toEqual({ conversationId: key });
    expect(await view.evaluate("window.sent.conversationId")).toBe(key);
  } finally {
    view.close();
  }
});

test("cancel while connecting interrupts the first session as soon as it starts", async () => {
  const view = await openConversation();
  try {
    await view.evaluate("window.hold = true");
    await view.click("button", { timeout: 1500 });
    await view.evaluate("window.load()");
    await view.evaluate("new Promise(requestAnimationFrame)");
    expect(await view.evaluate("window.chat.canCancel")).toBe(true);
    await view.evaluate("window.chat.cancel()");
    await view.evaluate('window.chunk({sessionId: "late", text: "", done: false})');
    await view.evaluate("new Promise(requestAnimationFrame)");
    expect(await view.evaluate("window.cancelled")).toBe("late");
    expect(await view.evaluate("window.chat.busy")).toBe(false);
  } finally {
    view.close();
  }
});

test("an older daemon receives no app credentials or start request", async () => {
  const bridge = await mock("unsupported");
  expect((await bridge.sendPrompt(doc, request)).error).toMatch(/upgrade.*MCP/iu);
  expect(calls).toHaveLength(0);
});

test("a first save keeps the session and follow-ups refresh the draft, selection and review", async () => {
  const bridge = await mock("direct");
  const history = [{ prompt: "previous question", response: "earlier advice" }];
  await bridge.sendPrompt(doc, { ...request, history });
  const board = { ...doc, revision: 7, meta: { ...doc.meta, name: "Saved board" } };
  const next = {
    ...request,
    projectDir: home,
    selectedIds: ["D1"],
    history,
    reviewOutcome: "discarded" as const,
    tools: {
      ...tools,
      call: async () => ({ content: [{ type: "text" as const, text: "second draft" }] }),
    },
  };
  expect(await bridge.sendPrompt(board, next)).toEqual({ sessionId, answer: "second draft" });
  expect(startParams().text).toContain("earlier advice");
  expect(calls[1]?.method).toBe("send");
  const { text } = calls[1]?.params[0] as StartParams;
  expect(text).toContain(
    '"name":"Saved board","revision":7,"selectedIds":["D1"],"reviewOutcome":"discarded"',
  );
  expect(text).not.toContain("earlier advice");
});

async function expectRetired(app: Endpoint) {
  let reachable = false;
  try {
    const response = await post(app, "initialize");
    reachable = response.ok;
  } catch {
    return;
  }
  expect(reachable).toBe(false);
}

test("Clear, project and provider settings changes release and rotate the endpoint", async () => {
  const bridge = await mock("uncached");
  const project = { ...request, conversationId: "another" };
  const profile = { ...project, profile: "claude" };
  const model = { ...profile, model: "changed" };
  let previous: Endpoint | undefined;
  for (const req of [request, request, project, profile, model, { ...model, effort: "max" }]) {
    expect((await bridge.sendPrompt(doc, req)).answer).toBe("Ready");
    const app = startParams().appMcp;
    if (previous) {
      expect(previous.headers.Authorization === app.headers.Authorization).toBe(false);
      expect((await post({ ...app, headers: previous.headers }, "initialize")).status).toBe(401);
      await expectRetired(previous);
    } else {
      bridge.reset();
    }
    previous = app;
  }
  bridge.close();
  await servers[0]?.stop();
  expect(calls.map((call) => call.method)).toEqual(Array(6).fill(["start", "release"]).flat());
  expect(sockets).toHaveLength(6);
  await expectRetired(startParams().appMcp);
});

test("daemon replacement and app restart never resume an old endpoint", async () => {
  const bridge = await mock("uncached");
  await bridge.sendPrompt(doc, request);
  const old = startParams().appMcp;
  await serve("uncached");
  expect((await bridge.sendPrompt(doc, request)).answer).toBe("Ready");
  await expectRetired(old);
  const second = startParams().appMcp;
  bridge.close();
  const next = createPanBridge({ panHome: home });
  bridges.push(next);
  expect((await next.sendPrompt(doc, request)).answer).toBe("Ready");
  await expectRetired(second);
  expect(calls.filter((call) => call.method === "start")).toHaveLength(3);
});

test.each(["stale", "rpc-error"] as const)(
  "a %s follow-up fails once, revokes access and starts fresh next time",
  async (scenario) => {
    const bridge = await mock(scenario);
    await bridge.sendPrompt(doc, request);
    const app = startParams().appMcp;
    const result = await bridge.sendPrompt(doc, request);
    expect(result.error).toMatch(/MCP/iu);
    expect(result.error).not.toContain(token);
    expect(result.sessionId).toBe(sessionId);
    await expectRetired(app);
    expect((await bridge.sendPrompt(doc, request)).answer).toBe("Ready");
    expect(
      calls.filter((call) => ["start", "send"].includes(call.method)).map((call) => call.method),
    ).toEqual(["start", "send", "start"]);
  },
);

function provider() {
  const socket = sockets.at(-1);
  if (!socket) {
    throw new Error("Missing provider");
  }
  return socket;
}

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 1000;
  while (!condition() && Date.now() < deadline) {
    await Bun.sleep(2);
  }
  expect(condition()).toBe(true);
}

test.each(["disconnect", "provider exit"])(
  "%s stops unfinished work and forces a new connection",
  async (reason) => {
    const bridge = await mock("hang");
    const pending = bridge.sendPrompt(doc, request);
    await waitFor(() => calls.length === 1);
    if (reason === "disconnect") {
      provider().close();
    } else {
      emit(provider(), {
        type: "session",
        session: { id: sessionId, attached: false, state: "closed" },
      });
    }
    expect((await pending).error).toMatch(/closed/iu);
    await expectRetired(startParams().appMcp);
    expect(existsSync(startParams().cwd)).toBe(false);
    const next = bridge.sendPrompt(doc, request);
    await waitFor(
      () => sockets.length === 2 && calls.filter((call) => call.method === "start").length === 2,
    );
    streamAnswer(provider(), "Fresh");
    expect((await next).answer).toBe("Fresh");
  },
);

const names = [
  "inspect_board",
  "search_parts",
  "place_components",
  "connect_pins",
  "route_net",
  "validate_board",
  "submit_proposal",
];
const pcb: PanTools = {
  list: () => names.map((name) => ({ name, description: name, inputSchema: { type: "object" } })),
  async call(name, args) {
    if (name === "connect_pins" && Bun.deepEquals(args, { number: "9" })) {
      return {
        isError: true,
        content: [{ type: "text", text: "unknown_pin: J1 has pins 1 and 2" }],
      };
    }
    if (name === "inspect_board") {
      return { content: [{ type: "image", mimeType: "image/png", data: viewportPngBase64 }] };
    }
    return { content: [{ type: "text", text: name + " complete" }] };
  },
};

test("Ask and Design both expose all tools and return repairable errors and images", async () => {
  const bridge = await mock("hang");
  for (const mode of ["ask", "proposal"] as const) {
    const pending = bridge.sendPrompt(doc, { ...request, mode, tools: pcb });
    await waitFor(() => calls.length === (mode === "ask" ? 1 : 2));
    const app = startParams().appMcp;
    expect(await discover(app, "provider")).toEqual(pcb.list());
    for (const name of names) {
      if (name === "connect_pins") {
        const rejected = await mcp(app, "tools/call", { name, arguments: { number: "9" } });
        expect(rejected).toEqual({
          isError: true,
          content: [{ type: "text", text: "unknown_pin: J1 has pins 1 and 2" }],
        });
      }
      const result = await mcp(app, "tools/call", { name, arguments: { number: "2" } });
      expect(result.content[0]).toEqual(
        name === "inspect_board"
          ? { type: "image", mimeType: "image/png", data: viewportPngBase64 }
          : { type: "text", text: name + " complete" },
      );
    }
    streamAnswer(provider(), "Submitted");
    expect(await pending).toEqual({ sessionId, answer: "Submitted" });
  }
});

test("the endpoint authenticates every request and refuses tool calls outside a turn", async () => {
  const bridge = await mock("hang");
  const pending = bridge.sendPrompt(doc, request);
  await waitFor(() => calls.length === 1);
  const app = startParams().appMcp;
  for (const method of ["GET", "POST", "DELETE"]) {
    const denied = await fetch(app.url, { method, proxy: false });
    expect(denied.status).toBe(401);
  }
  const bad = { ...app, headers: { Authorization: "Bearer wrong" } };
  expect((await post(bad, "tools/call", { name: "inspect_board" })).status).toBe(401);
  expect(
    (
      await fetch(app.url, {
        headers: { ...app.headers, Origin: "https://other.invalid" },
        proxy: false,
      })
    ).status,
  ).toBe(403);
  expect((await fetch(app.url, { headers: app.headers, proxy: false })).status).toBe(405);
  streamAnswer(provider(), "Done");
  await pending;
  const stale = await post(app, "tools/call", { name: "inspect_board" });
  expect((await stale.json()).error.message).toMatch(/active turn/iu);
});

test("Stop cancels an in-flight call and prevents late delivery", async () => {
  const bridge = await mock("hang");
  let signal: AbortSignal | undefined;
  const waiting: PanTools = {
    ...tools,
    async call(_name, _args, stop) {
      signal = stop;
      await new Promise<void>((resolve) =>
        stop?.addEventListener("abort", () => resolve(), { once: true }),
      );
      return tools.call();
    },
  };
  const pending = bridge.sendPrompt(doc, { ...request, tools: waiting });
  await waitFor(() => calls.length === 1);
  const app = startParams().appMcp;
  const late = Promise.allSettled([mcp(app, "tools/call", { name: "inspect_board" })]);
  await waitFor(() => Boolean(signal));
  expect(await bridge.cancelSession("another")).toEqual({ ok: false });
  expect(await bridge.cancelSession(sessionId)).toEqual({ ok: true });
  expect((await pending).error).toMatch(/cancel/iu);
  expect(signal?.aborted).toBe(true);
  expect(JSON.stringify(await late)).not.toContain("draft version 1");
  await expectInterrupted();
});

test("matching output and tool calls extend the idle deadline", async () => {
  const bridge = await mock("hang", 160);
  const pending = bridge.sendPrompt(doc, request);
  await waitFor(() => calls.length === 1);
  await Bun.sleep(95);
  emit(provider(), { type: "delta", itemId: "progress", text: "Working" });
  await Bun.sleep(95);
  const result = await mcp(startParams().appMcp, "tools/call", { name: "inspect_board" });
  expect(result.content[0].text).toBe("draft version 1");
  await Bun.sleep(95);
  streamAnswer(provider(), "Done");
  expect(await pending).toEqual({ sessionId, answer: "Done" });
});

test("heartbeats and unrelated sessions cannot keep a stalled turn alive", async () => {
  const bridge = await mock("hang", 120);
  const pending = bridge.sendPrompt(doc, request);
  await waitFor(() => calls.length === 1);
  const noise = setInterval(() => {
    provider().send(JSON.stringify({ heartbeat: sequence }));
    emit(provider(), { type: "delta", itemId: "output", sessionId: "another", text: "Working" });
  }, 25);
  try {
    const result = await Promise.race([pending, Bun.sleep(400)]);
    expect(result).toMatchObject({ sessionId, error: expect.stringMatching(/timed out/iu) });
  } finally {
    clearInterval(noise);
  }
  await expectInterrupted();
});

test("endpoint and daemon credentials stay out of transcripts even across deltas", async () => {
  const bridge = await mock("hang");
  const chunks: string[] = [];
  const pending = bridge.sendPrompt(doc, request, { onChunk: (chunk) => chunks.push(chunk.text) });
  await waitFor(() => calls.length === 1);
  const app = startParams().appMcp;
  const secret = app.headers.Authorization.slice(7);
  streamAnswer(provider(), `Result: ${secret} ${app.url} ${token}`);
  const result = await pending;
  for (const value of [chunks.join(""), result.answer ?? ""]) {
    expect(value).toContain("Result");
    expect([secret, app.url, token].some((part) => value.includes(part))).toBe(false);
  }
});

test("reset interrupts a pending start and replacement turns ignore the retired connection", async () => {
  const bridge = await mock("pending", 500);
  const old = bridge.sendPrompt(doc, request);
  await waitFor(() => calls.length === 1);
  const endpoint = startParams().appMcp;
  bridge.reset();
  await serve("uncached");
  const fresh = bridge.sendPrompt(doc, request);
  expect((await old).error).toMatch(/closed/iu);
  expect((await fresh).answer).toBe("Ready");
  await expectRetired(endpoint);
  bridge.close();
  expect((await bridge.sendPrompt(doc, request)).error).toMatch(/closed/iu);
  expect(sockets).toHaveLength(2);
});

test("the session handles a provider exit before its start reply", async () => {
  const bridge = await mock("pending", 250);
  const pending = bridge.sendPrompt(doc, request);
  await waitFor(() => calls.length === 1);
  emit(provider(), {
    type: "session",
    session: { id: sessionId, attached: false, state: "closed" },
  });
  acknowledge(provider(), 1);
  expect((await pending).error).toMatch(/provider.*closed/iu);
  await expectRetired(startParams().appMcp);
});

test("failed attachment never publishes a session or MCP credentials", async () => {
  const bridge = await mock("pending", 500);
  const started: string[] = [];
  const pending = bridge.sendPrompt(doc, request, { onStart: (id) => started.push(id) });
  await waitFor(() => calls.length === 1);
  const app = startParams().appMcp;
  provider().send(
    JSON.stringify({
      id: 1,
      result: {
        sessions: [{ id: sessionId }],
        errors: [`app MCP provider attachment failed ${app.url} ${app.headers.Authorization}`],
      },
    }),
  );
  const result = await pending;
  expect(started).toEqual([]);
  expect(result.error).toMatch(/MCP/iu);
  expect(result.error?.includes(app.url)).toBe(false);
  expect(result.error?.includes(app.headers.Authorization.slice(7))).toBe(false);
  await expectRetired(app);
  expect(existsSync(startParams().cwd)).toBe(false);
});

test("a credential in a malformed session ID cannot reach the desktop", async () => {
  const bridge = await mock("pending", 500);
  const started: string[] = [];
  const pending = bridge.sendPrompt(doc, request, { onStart: (id) => started.push(id) });
  await waitFor(() => calls.length === 1);
  const app = startParams().appMcp;
  const id = "codex:" + app.headers.Authorization.slice(7);
  provider().send(JSON.stringify({ id: 1, result: { sessions: [{ id }], errors: [] } }));
  emit(provider(), { sessionId: id, type: "turn", phase: "ended" });
  const result = await pending;
  expect(started.length).toBe(0);
  expect(result.sessionId.length).toBe(0);
  expect(result.error).toMatch(/session/iu);
});

interface DraftStamp {
  draftId: string;
  version: number;
}

function stamp({ draftId, version }: DraftStamp) {
  return { draftId, version };
}

async function rawPcbCall(name: string, args: unknown) {
  return mcp(startParams().appMcp, "tools/call", { name, arguments: args });
}

async function pcbCall(name: string, args: object = {}, isError = false) {
  const result = await rawPcbCall(name, args);
  const data = JSON.parse(result.content[0].text);
  expect(Boolean(result.isError), JSON.stringify(data.errors)).toBe(isError);
  return data;
}

async function desktopTurn(timeoutMs = 2000) {
  const pan = await mock("hang", timeoutMs);
  const app = createAppController({ pan, configDir: home });
  const project = app.newProject({ name: "Blank" });
  const req = {
    conversationId: project.conversationId ?? "",
    mode: "proposal" as const,
    profile: "codex",
    selectedIds: [],
    includeDrc: true,
    prompt: "Label and wire the board.",
  };
  const pending = app.panSendPrompt(req);
  await waitFor(() => calls.length === 1);
  const entries = await discover(startParams().appMcp, "pan");
  expect(entries).toEqual(await discover(startParams().appMcp, "provider"));
  const board = await pcbCall("inspect_board");
  return { app, pending, board, req };
}

const sixLabels = ["J1", "+", "-", "R1", "D1", "K"].map((text, index) => ({
  text,
  at: { x: 5 + index * 6, y: 24 },
  side: "top",
  fontSizeMm: 1,
}));

async function correctedLabels(board: DraftStamp) {
  const labels = structuredClone(sixLabels);
  labels[1]!.fontSizeMm = -1;
  labels[4]!.text = " ";
  const rejected = await pcbCall("add_labels", { ...stamp(board), labels }, true);
  expect(rejected).toMatchObject({
    version: board.version,
    applied: 0,
    errors: [
      { op: 1, path: "fontSizeMm" },
      { op: 4, path: "text" },
    ],
  });
  expect((await pcbCall("inspect_board")).labels).toHaveLength(0);
  return pcbCall("add_labels", { ...stamp(board), labels: sixLabels });
}

async function header(board: DraftStamp) {
  const components = [{ partId: "header", params: { pinsPerRow: 2 }, at: { x: 10, y: 15 } }];
  return pcbCall("place_components", { ...stamp(board), components });
}

test("controller recovers malformed input over HTTP, routes copper and submits verified incomplete counts", async () => {
  const { app, pending, board, req } = await desktopTurn();
  try {
    const labeled = await correctedLabels(board);
    const placed = await header(labeled);
    const componentId = placed.components[0].id;
    const pins = [
      { componentId, number: "1" },
      { componentId, number: "9" },
    ];
    const nets = [{ name: "TEST", pins }];
    const rejected = await pcbCall("connect_pins", { ...stamp(placed), nets }, true);
    expect(rejected.errors[0]).toMatchObject({ path: "pins[1].number", code: "unknown_pin" });
    pins[1]!.number = "2";
    const wired = await pcbCall("connect_pins", { ...stamp(placed), nets });
    const before = await pcbCall("validate_board", stamp(wired));
    expect(before.connectivity.unroutedCount).toBe(1);
    const routed = await pcbCall("route_all", { ...stamp(before), netIds: [wired.nets[0].id] });
    const after = await pcbCall("validate_board", stamp(routed));
    expect(after.connectivity.unroutedCount).toBe(0);
    expect(after.unknownFunctions).toHaveLength(2);
    expect(after.drc.errors).toBe(0);
    const submitted = await pcbCall("submit_proposal", stamp(after));
    expect(submitted.completion).toBe("incomplete");
    streamAnswer(provider(), "Incomplete. Two unverified pin functions.");
    const result = await pending;
    expect(result.review?.blockers).toEqual(after.blockers);
    expect(result.review?.proposal.previewDoc.art).toHaveLength(6);
    expect(result.review?.proposal.previewDoc.routes.tracks.length).toBeGreaterThan(0);
    expect(app.getProject().document.art).toHaveLength(0);
    app.panDiscardDraft({ conversationId: req.conversationId, draftId: board.draftId });
    const next = app.panSendPrompt({ ...req, mode: "ask", prompt: "Which labels remain?" });
    await waitFor(() => calls.length === 2);
    expect((await pcbCall("inspect_board")).labels).toHaveLength(0);
    streamAnswer(provider(), "None.");
    expect(await next).toEqual({ sessionId, answer: "None." });
    expect(calls.map((c) => c.method)).toEqual(["start", "send"]);
  } finally {
    app.close();
  }
});

async function chargerCall(name: string, args: unknown) {
  const result = await rawPcbCall(name, args);
  expect(JSON.parse(result.content[0].text).correction?.stop, name).not.toBe(true);
  return result;
}

test("controller reviews a complete TP4057 charger after PROG and label corrections over HTTP", async () => {
  const { app, pending, board } = await desktopTurn();
  try {
    const submitted = await driveTp4057Charger({ call: chargerCall });
    expect(submitted.draftId).toBe(board.draftId);
    streamAnswer(provider(), "37 assigned pins, zero airwires and zero DRC errors.");
    const result = await pending;
    expect(result.error).toBeUndefined();
    expect(result.review).toMatchObject({
      sessionId,
      draftId: submitted.draftId,
      reviewId: submitted.reviewId,
      previewVersion: submitted.version,
      completion: "ready",
      blockers: [],
      drcAfter: submitted.drcAfter,
    });
    assertTp4057ChargerBoard(result.review!.proposal.previewDoc);
  } finally {
    app.close();
  }
});

async function stalledChecks(board: DraftStamp) {
  const search = await pcbCall("search_parts", { query: "TP4057" });
  const placed = await pcbCall("place_components", {
    ...stamp(board),
    components: [{ partId: search.parts[0].partId, at: { x: 10, y: 15 } }],
  });
  let checked = await pcbCall("validate_board", stamp(placed));
  const blockers = checked.blockers;
  expect(checked.coverage.missingRequired).toHaveLength(4);
  expect(checked.connectivity.unroutedCount).toBe(0);
  expect(checked.drc.errors).toBe(0);
  expect(blockers).toContainEqual(expect.objectContaining({ code: "missing_required" }));
  for (const x of [12, 14]) {
    const components = [{ componentId: placed.components[0].id, at: { x, y: 15 } }];
    const moved = await pcbCall("move_components", { ...stamp(checked), components });
    expect(moved.version).toBeGreaterThan(checked.version);
    checked = await pcbCall("validate_board", stamp(moved));
    expect(checked.blockers).toEqual(blockers);
  }
  expect(checked.correction).toMatchObject({ stop: true, reason: "no_progress" });
  return checked;
}

test("a repeated blocker set across moves stops corrections but allows an incomplete review", async () => {
  const { app, pending, board } = await desktopTurn();
  try {
    const stopped = await stalledChecks(board);
    const review = await pcbCall("submit_proposal", stamp(stopped));
    expect(review.completion).toBe("incomplete");
    streamAnswer(provider(), "Incomplete. Moving U1 left four required pins unassigned.");
    expect((await pending).review?.blockers).toEqual(stopped.blockers);
  } finally {
    app.close();
  }
});

test("ignoring a correction stop interrupts the provider and drops the unfinished draft", async () => {
  const { app, pending, board } = await desktopTurn(500);
  try {
    const stopped = await stalledChecks(board);
    await Promise.allSettled([
      post(startParams().appMcp, "tools/call", {
        name: "validate_board",
        arguments: stamp(stopped),
      }),
    ]);
    const result = await pending;
    expect(result.error).toMatch(/no progress/iu);
    expect(result.review).toBeUndefined();
    expect(app.getProject().document.components).toHaveLength(0);
    await expectInterrupted();
  } finally {
    app.close();
  }
});

test("inspection traffic cannot extend the correction deadline after a failed retry", async () => {
  const { app, pending, board } = await desktopTurn(220);
  try {
    const placed = await header(board);
    await pcbCall("validate_board", stamp(placed));
    await pcbCall("validate_board", stamp(placed));
    await Bun.sleep(125);
    await pcbCall("inspect_board");
    const result = await pending;
    expect(result.error).toMatch(/correction.*time/iu);
    await expectInterrupted();
  } finally {
    app.close();
  }
});

test("repeating the same rejected batch gets a stop signal, but a corrected batch can still be submitted", async () => {
  const { app, pending, board } = await desktopTurn();
  try {
    const args = { ...stamp(board), labels: [{ ...sixLabels[0], text: "" }] };
    for (let i = 0; i < 2; i += 1) {
      const error = await pcbCall("add_labels", args, true);
      expect(error.correction?.stop).not.toBe(true);
      await pcbCall("inspect_board");
    }
    const last = await pcbCall("add_labels", args, true);
    expect(last.correction).toMatchObject({ stop: true, reason: "no_progress" });
    expect(last.errors[0].path).toBe("text");
    const fixed = await pcbCall("add_labels", { ...stamp(board), labels: sixLabels });
    const checks = await pcbCall("validate_board", stamp(fixed));
    expect(checks.blockers).toHaveLength(0);
    await pcbCall("submit_proposal", stamp(checks));
    streamAnswer(provider(), "Six labels submitted.");
    expect((await pending).review?.proposal.previewDoc.art).toHaveLength(6);
  } finally {
    app.close();
  }
});

test("validating a growing design does not count new components as stalled retries", async () => {
  const { app, pending, board } = await desktopTurn();
  try {
    let current = board;
    for (const x of [10, 20, 30, 40]) {
      const components = [{ partId: "header", params: { pinsPerRow: 2 }, at: { x, y: 15 } }];
      const placed = await pcbCall("place_components", { ...stamp(current), components });
      current = await pcbCall("validate_board", stamp(placed));
      expect(current.correction?.stop).not.toBe(true);
    }
    const result = await pcbCall("submit_proposal", stamp(current));
    streamAnswer(provider(), "Incomplete. Four headers placed.");
    expect((await pending).review?.blockers).toEqual(result.blockers);
  } finally {
    app.close();
  }
});

test.each(["saved", "unsaved"])(
  "%s provider writes stay in one disposable directory across sends",
  async (kind) => {
    const bridge = await mock("uncached");
    const projectDir = kind === "saved" ? path.join(home, 'project "one"') : null;
    if (projectDir) {
      await Bun.write(path.join(projectDir, ".remember"), "user data");
    }
    const prompt = projectDir ? "Inspect " + projectDir + "/board.pancb.json" : "Inspect my board";
    const history = [{ prompt: "What board?", response: projectDir ?? "New board" }];
    const req = { ...request, projectDir, prompt, history };
    expect((await bridge.sendPrompt(doc, req)).answer).toBe("Ready");
    const { cwd, systemPrompt, text } = startParams();
    expect(cwd).not.toBe(process.cwd());
    expect(cwd).not.toBe(projectDir);
    expect(path.dirname(cwd)).toBe(path.resolve(tmpdir()));
    expect(statSync(cwd).mode & 0o777).toBe(0o700);
    expect(readdirSync(cwd)).toEqual([]);
    const remembered = path.join(cwd, ".remember");
    await Bun.write(remembered, "provider data");
    expect((await bridge.sendPrompt(doc, req)).answer).toBe("Ready");
    expect(calls[1]?.method).toBe("send");
    expect(readFileSync(remembered, "utf8")).toBe("provider data");
    const follow = calls[1]?.params[0] as StartParams;
    for (const body of [systemPrompt, text, follow.text]) {
      expect(body).not.toContain(home);
      expect(body).not.toContain(cwd);
      expect(body).not.toContain(process.cwd());
    }
    bridge.reset();
    expect(existsSync(cwd)).toBe(false);
    await bridge.sendPrompt(doc, req);
    const fresh = startParams().cwd;
    expect(fresh).not.toBe(cwd);
    expect(readdirSync(fresh)).toEqual([]);
    bridge.close();
    expect(existsSync(fresh)).toBe(false);
    if (projectDir) {
      expect(readFileSync(path.join(projectDir, ".remember"), "utf8")).toBe("user data");
    }
  },
);
