import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import {
  buildBoardSummary,
  buildPanPrompt,
  connectPanWs,
  createPanBridge,
  discoverPanDaemon,
  extractProposalPatch,
  startPanDaemon,
  verifyProposal,
} from "../src/pan/index.ts";
import { createDialReferenceBoard } from "../src/shared/model/index.ts";
import type { PanPermissionPrompt, PanTranscriptChunk } from "../src/shared/rpc.ts";
import type { BoardPatch } from "../src/types.ts";

const token = "test-pan-secret";
const sessionId = "codex:board";
const promptId = "edit";
const doc = createDialReferenceBoard();
const request = {
  profile: "codex",
  model: "board-model",
  effort: "high",
  prompt: "Move SW1",
  selectedIds: ["SW1"],
  includeDrc: true,
};
const patch: BoardPatch = {
  baseRevision: doc.revision,
  ops: [
    { op: "update-component", id: "SW1", patch: { x: 0, y: 0 } },
    { op: "remove-mounting-hole", id: "H2" },
    { op: "add-mounting-hole", hole: { id: "H3", x: 60, y: 6, drillMm: 3, plated: false } },
  ],
};
const proposalText = JSON.stringify(patch);
const brief = buildPanPrompt(doc, { ...request, mode: "proposal" });

interface Rpc {
  id: number;
  method: string;
  params: unknown[];
}
interface StartParams {
  text: string;
  images?: string[];
}

interface AssistantReply {
  text: string;
}
type Socket = Bun.ServerWebSocket;
type Scenario =
  | AssistantReply
  | "proposal"
  | "uncached"
  | "catalog-timeout"
  | "profiles-failed"
  | "bad-model"
  | "bad-effort"
  | "bad-profile"
  | "permission"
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

function streamPatch(ws: Socket, text: string) {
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
  if (scenario === "proposal" || scenario === "uncached") {
    streamPatch(ws, proposalText);
  }
  ws.send(
    JSON.stringify({ id, result: { sessions: [{ id: sessionId }], group: null, errors: [] } }),
  );
  if (scenario === "permission") {
    const options = [{ id: "once", kind: "allow", label: "Allow once" }];
    const prompt = {
      sessionId,
      id: promptId,
      kind: "permission",
      title: "Edit",
      detail: "board.json",
      options,
      at: Date.now(),
    };
    ws.send(JSON.stringify({ seq: nextSequence(), event: { type: "prompt", prompt } }));
  } else if (typeof scenario === "object") {
    streamPatch(ws, scenario.text);
  }
}

function handleRpc(ws: Socket, rpc: Rpc, scenario: Scenario) {
  calls.push(rpc);
  if (scenario === "pending") {
    return;
  }
  if (rpc.method === "start") {
    start(ws, rpc.id, scenario);
    return;
  }
  ws.send(JSON.stringify({ id: rpc.id, result: null }));
  if (rpc.method === "answer") {
    emit(ws, { type: "prompt_resolved", promptId });
    end(ws);
  }
}

let home: string;
let sequence = 0;
function nextSequence() {
  sequence += 1;
  return sequence;
}
const calls: Rpc[] = [];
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
        const hello = {
          epoch: "e",
          seq: sequence,
          heartbeatMs: scenario === "silent" ? 20 : 10_000,
          resync: false,
        };
        ws.send(JSON.stringify({ hello }));
        ws.send(JSON.stringify({ heartbeat: sequence }));
      },
      message(ws, raw) {
        handleRpc(ws, JSON.parse(String(raw)), scenario);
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
  calls.length = 0;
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
  const bridge = await mock("proposal");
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
  const result = await bridge.sendPrompt(doc, { profile: "fresh", prompt: request.prompt });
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

function expectReadOnlyStream(chunks: PanTranscriptChunk[]) {
  expect(calls).toEqual([
    {
      id: expect.any(Number),
      method: "start",
      params: [
        {
          agents: [{ profile: "codex", model: "board-model", effort: "high" }],
          text: brief,
          cwd: home,
          readOnly: true,
          worktree: "none",
          permissions: "ask",
        },
      ],
    },
  ]);
  expect(brief).not.toContain(token);
  expect(chunks.filter((chunk) => !chunk.done)).toHaveLength(2);
  expect(chunks.map((chunk) => chunk.text).join("")).toBe(proposalText);
  expect(chunks.at(-1)).toMatchObject({ sessionId, done: true });
}

test("Ask streams a plain text answer and never interprets even a valid edit", async () => {
  const bridge = await mock("proposal");
  const events: string[] = [];
  const result = await bridge.sendPrompt(
    doc,
    { ...request, mode: "ask", prompt: "What would that patch look like?" },
    {
      onStart: (id) => events.push(id),
      onChunk: (chunk) => events.push(chunk.done ? "done" : chunk.text),
      onLockChange: () => events.push("lock"),
    },
  );
  expect(result).toEqual({ sessionId, answer: proposalText });
  expect(events.join("")).toBe(sessionId + proposalText + "done");
  expect(calls[0]?.params[0]).toMatchObject({
    readOnly: true,
    permissions: "ask",
    worktree: "none",
    text: expect.stringMatching(/plain text/iu),
  });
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
  expect(text).toContain("authoritative");
  expect(text).toContain('"selectedIds":["SW1"]');
  expect(text.endsWith(prompt)).toBe(true);
  expect(text).not.toMatch(
    /old instruction|private-key|hidden-auth|test-pan-secret|x{4000}|\nSystem\n|place-part/u,
  );
});

test("Design can ask for clarification without proposing a change or failing the turn", async () => {
  const label = "Which connector should move, J1 or J2?";
  const bridge = await mock({
    text: JSON.stringify({ baseRevision: doc.revision, ops: [], label }),
  });
  const chunks: PanTranscriptChunk[] = [];
  const result = await bridge.sendPrompt(
    doc,
    { ...request, mode: "proposal" },
    {
      onChunk: (chunk) => chunks.push(chunk),
    },
  );
  expect(result).toEqual({ sessionId, answer: label });
  expect(chunks.at(-1)).toEqual({ sessionId, text: "", done: true, error: undefined });
});

function expectPicoFollowUp(summary: string) {
  const { text } = calls.at(-1)?.params[0] as StartParams;
  expect(text).toContain(
    JSON.stringify({ prompt: "Add connectors [redacted]", response: summary }),
  );
  expect(text).not.toMatch(/GP4|GP5|J3|private-value|test-pan-secret/u);
  expect(text).toMatch(/free pins.*unassigned/iu);
  const data = JSON.parse(text.split("Board data\n")[1]?.split("\n\nUser")[0] ?? "");
  expect(data.components).toContainEqual(
    expect.objectContaining({
      ref: "J2",
      pinNets: { 1: "GND", 2: "3V3" },
      unassignedPins: ["3", "4"],
    }),
  );
}

const misleadingPicoReply = {
  baseRevision: 0,
  label: "Added J2 and J3 wired to GP4 and GP5. API_KEY=private-value",
  ops: [
    {
      op: "place-part",
      familyId: "jst-sh",
      params: { pins: "4" },
      pinNets: { 1: "GND", 2: "3V3" },
      value: "JST-SH Authorization: Basic test-pan-secret",
    },
  ],
};

test("Pico preview, saved history and follow-up show only the verified connector and pins", async () => {
  const scenario = { text: JSON.stringify(misleadingPicoReply) };
  const pan = await mock(scenario);
  const app = createAppController({ pan, configDir: home });
  const dir = path.join(home, "pico");
  const req = { ...request, selectedIds: [], prompt: "Add connectors API_KEY=private-value" };
  try {
    const project = app.newProject({ dir, name: "Pico", templateId: "pico-proto" });
    const result = await app.panSendPrompt({
      ...req,
      mode: "proposal",
      conversationId: project.conversationId ?? "",
    });
    if (!result.proposal?.patch.label) {
      throw new Error(result.error ?? "Missing preview summary");
    }
    const { label } = result.proposal.patch;
    expect(label).toMatch(/^Preview.*Add J2.*JST-SH \[redacted\]\) at/u);
    expect(label).toMatch(/pin 1 GND, pin 2 3V3, pin 3 unassigned, pin 4 unassigned/iu);
    expect(label).not.toMatch(/GP4|GP5|J3|wired|MP|private-value|test-pan-secret/u);
    expect(result.answer).toBe(label);
    expect(app.getProject().document.components).toEqual(project.document.components);
    expect(app.applyPatch(result.proposal.patch).ok).toBe(true);
    const conversationId = app.openProject(dir).conversationId ?? "";
    expect(app.panHistory({ conversationId })).toEqual([
      { prompt: "Add connectors [redacted]", response: label },
    ]);
    scenario.text = "J2 pins 3 and 4.";
    const ask = await app.panSendPrompt({
      ...req,
      conversationId,
      mode: "ask",
      prompt: "Which pins are free?",
    });
    expect(ask.answer).toBe(scenario.text);
    expectPicoFollowUp(label);
  } finally {
    app.close();
  }
});

test.each([
  ["ask", "  ", /no answer/iu],
  ["proposal", '{"baseRevision":0,"ops":[],"label":"  "}', /no changes/iu],
  ["proposal", '{"baseRevision":1,"ops":[],"label":"Obsolete"}', /revision/iu],
] as const)("%s reports an unusable reply (%s)", async (mode, text, reason) => {
  const bridge = await mock({ text });
  expect(await bridge.sendPrompt(doc, { ...request, mode })).toEqual({
    sessionId,
    error: expect.stringMatching(reason),
  });
});

test("CLI loop returns the final assistant summary", async () => {
  const answer = "Moved SW1 up 2 mm.";
  const bridge = await mock({ text: answer });
  const result = await bridge.sendPrompt(doc, { ...request, mode: "cli-loop", projectDir: home });
  expect(result).toEqual({ sessionId, answer });
});

const viewportPngBase64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test.each(["proposal", "hang"] as const)(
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
      expect(result.proposal?.addedIds).toEqual(["H3"]);
    }
  },
);

test("invalid viewport data never reaches Pan", async () => {
  const bridge = await mock("proposal");
  const result = await bridge.sendPrompt(doc, { ...request, viewportPngBase64: "bm90IFBORw==" });
  expect(result.error).toMatch(/PNG/u);
  expect(calls).toHaveLength(0);
});

test("default read-only turn streams only its own output and matches the offline preview", async () => {
  const bridge = await mock("proposal");
  const chunks: PanTranscriptChunk[] = [];
  expect(JSON.stringify(await bridge.status())).not.toContain(token);
  const result = await bridge.sendPrompt(
    doc,
    { ...request, projectDir: home },
    { onChunk: (chunk) => chunks.push(chunk) },
  );
  expectReadOnlyStream(chunks);
  const verified = verifyProposal(doc, patch);
  expect(verified.ok).toBe(true);
  if (verified.ok) {
    expect(result).toEqual({ sessionId, proposal: verified.proposal });
  }
  expect(result.proposal).toMatchObject({
    addedIds: ["H3"],
    movedIds: ["SW1"],
    removedIds: ["H2"],
    drcBefore: 23,
    drcAfter: 26,
  });
  expect(result.proposal?.patch.label).toContain("Move SW1");
  expect(result.proposal?.patch.label).toContain("Add mounting hole");
  expect(result.proposal?.patch.label).toContain("Remove mounting hole");
  expect(result.proposal?.previewDoc.revision).toBe(1);
  expect(doc.revision).toBe(0);
});

test.each([
  ["bare fence", `\`\`\`\n${proposalText}\n\`\`\``],
  ["lead-in", `Here is the proposal:\n${proposalText}`],
] as const)("daemon and clipboard preview the same proposal with a %s", async (_, text) => {
  const bridge = await mock({ text });
  const result = await bridge.sendPrompt(doc, request);
  const pasted = verifyProposal(doc, extractProposalPatch(text));
  if (!pasted.ok) {
    throw new Error(pasted.error);
  }
  expect(result).toEqual({ sessionId, proposal: pasted.proposal });
  expect(result.proposal?.movedIds).toEqual(["SW1"]);
});

test.each([
  [
    "Unexpected key at ops[0].",
    JSON.stringify({ ...patch, ops: [{ ...patch.ops[0], [token]: "private-value" }] }),
  ],
  ["Invalid operation type at ops[0].op.", JSON.stringify({ ...patch, ops: [{ op: token }] })],
  [
    "Invalid JSON. Expected a single proposal object.",
    `{"baseRevision":0,"ops":[Bearer ${token}]}`,
  ],
  [
    "Missing ID [redacted]",
    JSON.stringify({ ...patch, ops: [{ op: "remove-component", id: `Bearer ${token}` }] }),
  ],
  [
    "Proposal failed board validation.",
    JSON.stringify({ ...patch, ops: [{ ...patch.ops[0], patch: { footprintId: "missing" } }] }),
  ],
] as const)("daemon reports a safe failure for %s", async (error, text) => {
  const bridge = await mock({ text });
  const chunks: PanTranscriptChunk[] = [];
  const result = await bridge.sendPrompt(doc, request, {
    onChunk: (chunk) => chunks.push(chunk),
  });
  expect(result).toEqual({ sessionId, error });
  expect(chunks.at(-1)).toEqual({ sessionId, done: true, text: "", error });
});

test("pasting multiple proposals or an array never selects a proposal", () => {
  const fenced = `\`\`\`json\n${proposalText}\n\`\`\``;
  for (const text of [
    `${proposalText}\n${proposalText}`,
    `${fenced}\n${fenced}`,
    `${proposalText}\n${fenced}`,
    `${fenced}\n${proposalText}`,
    `[${proposalText}]`,
  ]) {
    expect(() => extractProposalPatch(text)).toThrow();
  }
});

test("a stale proposal never gets a preview", async () => {
  const bridge = await mock({ text: JSON.stringify({ ...patch, baseRevision: 1 }) });
  expect(await bridge.sendPrompt(doc, request)).toEqual({
    sessionId,
    error: expect.stringMatching(/revision/i),
  });
});

test("CLI access requires a workspace before starting", async () => {
  const bridge = await mock("hang");
  const result = await bridge.sendPrompt(doc, { ...request, mode: "cli-loop" });
  expect(result.error).toMatch(/project/i);
  expect(calls).toHaveLength(0);
});

test("CLI loop relays inline decisions through answer", async () => {
  const bridge = await mock("permission");
  const locks: boolean[] = [];
  const resolved: string[] = [];
  const permissions: PanPermissionPrompt[] = [];
  const result = await bridge.sendPrompt(
    doc,
    { ...request, mode: "cli-loop", projectDir: home },
    {
      onLockChange: (locked) => locks.push(locked),
      onPermission: (prompt) => {
        permissions.push(prompt);
        void bridge.replyPermission(prompt.sessionId, prompt.promptId, "once");
      },
      onPermissionResolved: (_session, id) => resolved.push(id),
    },
  );
  expect(result).toEqual({ sessionId });
  expect(locks).toEqual([true, false]);
  expect(permissions).toEqual([
    { sessionId, promptId, title: "Edit", detail: "board.json", options: ["once"] },
  ]);
  expect(resolved).toEqual([promptId]);
  expect(calls[0]?.params[0]).toMatchObject({
    readOnly: false,
    worktree: "none",
    cwd: home,
    text: expect.stringContaining("pancb inspect"),
  });
  expect(calls[1]).toMatchObject({
    method: "answer",
    params: [{ sessionId, promptId, optionId: "once" }],
  });
});

test("a resolved permission cannot be answered again while its session is active", async () => {
  const bridge = await mock("permission");
  const result = await bridge.sendPrompt(doc, request, {
    onPermission: () => {
      void bridge.replyPermission(sessionId, promptId, "once");
    },
    onPermissionResolved: () => {
      void bridge.replyPermission(sessionId, promptId, "once");
    },
  });
  expect(result.sessionId).toBe(sessionId);
  await servers[0]?.stop();
  expect(calls.filter((call) => call.method === "answer")).toHaveLength(1);
});

test("closing the bridge interrupts the agent and releases the lock once", async () => {
  const bridge = await mock("hang");
  const locks: boolean[] = [];
  const result = await bridge.sendPrompt(
    doc,
    { ...request, mode: "cli-loop", projectDir: home },
    {
      onStart: () => bridge.close(),
      onLockChange: (locked) => locks.push(locked),
    },
  );
  expect(result.error).toMatch(/closed/i);
  expect(locks).toEqual([true, false]);
  await servers[0]?.stop();
  expect(calls.at(-1)).toMatchObject({ method: "interrupt", params: [sessionId] });
});

test("a missing start reply times out and releases the workspace", async () => {
  const bridge = await mock("pending", 100);
  const locks: boolean[] = [];
  const result = await bridge.sendPrompt(
    doc,
    { ...request, mode: "cli-loop", projectDir: home },
    {
      onLockChange: (locked) => locks.push(locked),
    },
  );
  expect(result.error).toMatch(/timed out/i);
  expect(locks).toEqual([true, false]);
}, 1000);

test("an open permission prompt pauses the idle timeout", async () => {
  const bridge = await mock("permission", 100);
  const result = await bridge.sendPrompt(doc, request, {
    onPermission: async () => {
      await Bun.sleep(250);
      await bridge.replyPermission(sessionId, promptId, "once");
    },
  });
  expect(result.error ?? "").not.toMatch(/timed out/i);
  expect(calls.filter((call) => call.method === "answer")).toHaveLength(1);
});

test("timeout interrupts an unfinished turn", async () => {
  const bridge = await mock("hang", 100);
  expect(await bridge.sendPrompt(doc, request)).toEqual({
    sessionId,
    error: expect.stringMatching(/timed out/i),
  });
  expect(calls.at(-1)).toMatchObject({ method: "interrupt", params: [sessionId] });
});

test("explicit cancellation interrupts the turn and releases the workspace lock", async () => {
  const bridge = await mock("hang");
  const locks: boolean[] = [];
  const result = await bridge.sendPrompt(
    doc,
    { ...request, mode: "cli-loop", projectDir: home },
    {
      onStart: (id) => {
        void bridge.cancelSession(id);
      },
      onLockChange: (locked) => locks.push(locked),
    },
  );
  expect(result).toEqual({ sessionId, error: expect.stringMatching(/cancel/i) });
  expect(locks).toEqual([true, false]);
  expect(calls.at(-1)).toMatchObject({ method: "interrupt", params: [sessionId] });
});

test("silent daemon fails the heartbeat watchdog before the turn timeout", async () => {
  const bridge = await mock("silent");
  const result = await bridge.sendPrompt(doc, request);
  expect(result.error).toMatch(/heartbeat/i);
});

test("clipboard and panqe share the compact brief and dry-run verification offline", () => {
  const board = createDialReferenceBoard();
  board.meta.author = token;
  const prompt = buildPanPrompt(board, { ...request, mode: "proposal" });
  expect(prompt).toBe(brief);
  expect(prompt).toContain('"baseRevision":0');
  expect(prompt).toContain('"op"');
  const summary = buildBoardSummary(board, request);
  expect(prompt).toContain(summary);
  expect(JSON.parse(summary)).toMatchObject({
    widthMm: 64,
    heightMm: 40,
    stackup: board.stackup,
    unroutedCount: 23,
    components: expect.arrayContaining([expect.objectContaining({ id: "SW1", selected: true })]),
    violations: expect.any(Array),
  });
  expect(JSON.parse(buildBoardSummary(board, { includeDrc: false }))).not.toHaveProperty(
    "violations",
  );
  const fenced = extractProposalPatch(`Proposal\n\`\`\`json\n${proposalText}\n\`\`\``);
  expect(verifyProposal(board, fenced)).toEqual(
    verifyProposal(board, extractProposalPatch(proposalText)),
  );
});

test("pasted proposals reject unknown operations and missing board references", () => {
  const board = createDialReferenceBoard();
  expect(() => extractProposalPatch('{"baseRevision":0,"ops":[{"op":"invalid"}]}')).toThrow();
  expect(
    verifyProposal(board, { baseRevision: 0, ops: [{ op: "remove-component", id: "missing" }] }).ok,
  ).toBe(false);
});

test("credentials in pasted text and component metadata stay out of offline briefs", () => {
  const board = createDialReferenceBoard();
  const [component] = board.components;
  if (!component) {
    throw new Error("Missing component");
  }
  component.value = `Bearer ${token}`;
  const prompt = buildPanPrompt(board, {
    mode: "proposal",
    prompt: `Move SW1 pan.bearer.${token} API_KEY=private-value`,
  });
  expect(prompt).not.toContain(token);
  expect(prompt).not.toContain("private-value");
  expect(prompt).toContain("Move SW1");
});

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
