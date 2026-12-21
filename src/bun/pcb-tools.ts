import { boardTools } from "./pcb-tools/board.ts";
import { checkTools } from "./pcb-tools/checks.ts";
import { fail, RequestError, type Drafts, type Context } from "./pcb-tools/contract.ts";
import { partTools } from "./pcb-tools/parts.ts";
import { removeItems } from "./pcb-tools/remove.ts";
import { routeTools } from "./pcb-tools/routing.ts";
import { connectPins } from "./pcb-tools/wiring.ts";

const registry = new Map(
  Object.entries({
    ...boardTools,
    ...partTools,
    connect_pins: connectPins,
    remove_items: removeItems,
    ...routeTools,
    ...checkTools,
  }),
);

interface TextContent {
  type: "text";
  text: string;
}

interface ImageContent {
  type: "image";
  data: string;
  mimeType: "image/png";
}

export interface CallToolResult {
  content: [TextContent, ...ImageContent[]];
  isError?: boolean;
}

export interface PcbToolOptions {
  getSelection?: () => string[];
}

function reply(data: object, png?: Uint8Array): CallToolResult {
  const result: CallToolResult = { content: [{ type: "text", text: JSON.stringify(data) }] };
  if (png) {
    result.content.push({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(png).toString("base64"),
    });
  }
  return result;
}

function failure(
  snapshot: ReturnType<Drafts["getSnapshot"]>,
  tool: string,
  error: unknown,
  signal?: AbortSignal,
): CallToolResult {
  const code = signal?.aborted ? "cancelled" : "execution_failed";
  const hint = error instanceof Error ? error.message : "Tool execution failed.";
  const errors =
    error instanceof RequestError ? error.errors : [{ op: 0, path: "", code, value: null, hint }];
  const data = {
    tool,
    draftId: snapshot?.draftId,
    version: snapshot?.previewVersion,
    applied: 0,
    errors,
  };
  return { ...reply(data), isError: true };
}

function list() {
  return [...registry].map(([name, { description, inputSchema }]) => ({
    name,
    description,
    inputSchema: structuredClone(inputSchema),
  }));
}

async function invoke(ctx: Context, name: string, args: unknown) {
  ctx.signal?.throwIfAborted();
  const tool = registry.get(name);
  if (!tool) {
    fail("unknown_tool", "Choose a name from tools/list.", "name", name);
  }
  const { draftId, previewVersion } = ctx.snapshot;
  const { data, png } = await tool.execute(ctx, args);
  if (ctx.drafts.getSnapshot()?.draftId !== draftId) {
    fail("not-active", "Draft was closed during execution.");
  }
  return reply({ tool: name, draftId, version: previewVersion, ...data }, png);
}

export function createPcbTools(drafts: Drafts, options: PcbToolOptions = {}) {
  return {
    list,
    call: async (name: string, args: unknown, signal?: AbortSignal): Promise<CallToolResult> => {
      const snapshot = drafts.getSnapshot();
      try {
        if (!snapshot) {
          fail("not-active", "No current working draft.");
        }
        const selection = options.getSelection?.() ?? null;
        return await invoke({ drafts, snapshot, signal, selection }, name, args);
      } catch (error) {
        const current = drafts.getSnapshot();
        return failure(
          current?.draftId === snapshot?.draftId ? current : snapshot,
          name,
          error,
          signal,
        );
      }
    },
  };
}
