import { randomBytes, timingSafeEqual } from "node:crypto";

import type { CorrectionLoop } from "./corrections.ts";

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: object;
}

interface TextContent {
  type: "text";
  text: string;
}

interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface CallToolResult {
  content: (TextContent | ImageContent)[];
  isError?: boolean;
}

export interface PanTools {
  list: () => ToolDefinition[];
  call: (name: string, args: unknown, signal?: AbortSignal) => Promise<CallToolResult>;
}

export interface ToolTurn {
  tools: PanTools;
  corrections: CorrectionLoop;
  signal: AbortSignal;
  progress: () => void;
}

type Id = string | number;

function failure(id: Id | null, code: number, message: string, status = 200) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { status });
}

function reply(id: Id, result: unknown) {
  return Response.json({ jsonrpc: "2.0", id, result });
}

function initialize(id: Id, version: unknown) {
  return reply(id, {
    protocolVersion: version === "2025-03-26" ? version : "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "pancb", version: "1" },
  });
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function invoke(
  turn: ToolTurn,
  id: Id,
  params: Record<string, unknown>,
  client: AbortSignal,
) {
  const { name } = params;
  if (typeof name !== "string" || !name) {
    return failure(id, -32_602, "Missing tool name");
  }
  const signal = AbortSignal.any([turn.signal, client]);
  try {
    signal.throwIfAborted();
    turn.progress();
    const result = await turn.tools.call(name, params["arguments"] ?? {}, signal);
    signal.throwIfAborted();
    return completed(turn, id, name, result);
  } catch {
    return failure(id, -32_603, signal.aborted ? "Turn cancelled" : "PCB tool failed");
  }
}

function completed(turn: ToolTurn, id: Id, name: string, result: CallToolResult) {
  turn.progress();
  turn.corrections.observe(name, result);
  return reply(id, result);
}

function validId(id: unknown): id is Id {
  return typeof id === "string" || typeof id === "number";
}

async function dispatch(frame: unknown, turn: ToolTurn | undefined, client: AbortSignal) {
  if (!record(frame) || frame["jsonrpc"] !== "2.0" || typeof frame["method"] !== "string") {
    return failure(null, -32_600, "Invalid request", 400);
  }
  const { id, params = {} } = frame;
  if (id === undefined) {
    return new Response(null, { status: 202 });
  }
  if (!validId(id)) {
    return failure(null, -32_600, "Invalid request id", 400);
  }
  if (!record(params)) {
    return failure(id, -32_602, "Invalid parameters");
  }
  return respond({ id, method: frame["method"], params }, turn, client);
}

interface RpcRequest {
  id: Id;
  method: string;
  params: Record<string, unknown>;
}

async function respond(
  { id, method, params }: RpcRequest,
  turn: ToolTurn | undefined,
  client: AbortSignal,
) {
  if (method === "initialize") {
    return initialize(id, params["protocolVersion"]);
  }
  if (method === "ping") {
    return reply(id, {});
  }
  if (!turn || turn.signal.aborted) {
    return failure(id, -32_000, "No active turn");
  }
  if (method === "tools/list") {
    return reply(id, { tools: turn.tools.list() });
  }
  if (method === "tools/call") {
    return invoke(turn, id, params, client);
  }
  return failure(id, -32_601, "Method not found");
}

function authenticated(req: Request, authorization: string) {
  const supplied = Buffer.from(req.headers.get("authorization") ?? "");
  return (
    supplied.length === authorization.length &&
    timingSafeEqual(supplied, Buffer.from(authorization))
  );
}

export class PcbMcpServer {
  private readonly server: Bun.Server<undefined>;
  private readonly authorization = `Bearer ${randomBytes(32).toString("hex")}`;
  turn?: ToolTurn;

  constructor() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      development: false,
      fetch: async (req) => this.handle(req),
      error: () => failure(null, -32_603, "MCP request failed", 500),
    });
  }

  get endpoint() {
    return {
      name: "pancb",
      url: `http://127.0.0.1:${this.server.port}/mcp`,
      headers: { Authorization: this.authorization },
    };
  }

  private async handle(req: Request) {
    if (req.headers.get("host") !== `127.0.0.1:${this.server.port}` || req.headers.has("origin")) {
      return new Response(null, { status: 403 });
    }
    if (!authenticated(req, this.authorization)) {
      return new Response(null, { status: 401 });
    }
    if (new URL(req.url).pathname !== "/mcp") {
      return new Response(null, { status: 404 });
    }
    return this.request(req);
  }

  private async request(req: Request) {
    if (req.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (req.method !== "POST") {
      return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
    }
    if (req.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return new Response(null, { status: 415 });
    }
    return this.post(req, this.turn);
  }

  private async post(req: Request, turn?: ToolTurn) {
    let frame: unknown;
    try {
      frame = await req.json();
    } catch {
      return failure(null, -32_700, "Invalid JSON", 400);
    }
    this.server.timeout(req, 0);
    return dispatch(frame, turn, req.signal);
  }

  close() {
    this.turn = undefined;
    void this.server.stop(true);
  }
}
