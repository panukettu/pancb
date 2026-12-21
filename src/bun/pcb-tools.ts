import { boardTools } from "./pcb-tools/board.ts";
import { checkTools } from "./pcb-tools/checks.ts";
import { fail, RequestError, type Drafts, type Output } from "./pcb-tools/contract.ts";
import { partTools } from "./pcb-tools/parts.ts";
import { routeTools } from "./pcb-tools/routing.ts";
import { connectPins } from "./pcb-tools/wiring.ts";

const registry = new Map(
  Object.entries({
    ...boardTools,
    ...partTools,
    connect_pins: connectPins,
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
  drafts: Drafts,
  tool: string,
  error: unknown,
  signal?: AbortSignal,
): CallToolResult {
  const snapshot = drafts.getSnapshot();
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

function active(drafts: Drafts) {
  const snapshot = drafts.getSnapshot();
  if (!snapshot) {
    fail("not-active", "No current working draft.");
  }
  return snapshot;
}

class PcbTools {
  private readonly tools = registry;
  private readonly drafts: Drafts;
  private readonly options: PcbToolOptions;
  constructor(drafts: Drafts, options: PcbToolOptions) {
    this.drafts = drafts;
    this.options = options;
  }

  list() {
    return [...this.tools].map(([name, { description, inputSchema }]) => ({
      name,
      description,
      inputSchema: structuredClone(inputSchema),
    }));
  }

  async call(name: string, args: unknown, signal?: AbortSignal): Promise<CallToolResult> {
    try {
      signal?.throwIfAborted();
      const tool = this.tools.get(name);
      if (!tool) {
        fail("unknown_tool", "Choose a name from tools/list.", "name", name);
      }
      const { drafts } = this;
      const snapshot = active(drafts);
      const selection = this.options.getSelection?.() ?? null;
      const { data, png }: Output = await tool.execute(
        { drafts, snapshot, signal, selection },
        args,
      );
      return reply(
        { tool: name, draftId: snapshot.draftId, version: snapshot.previewVersion, ...data },
        png,
      );
    } catch (error) {
      return failure(this.drafts, name, error, signal);
    }
  }
}

export function createPcbTools(drafts: Drafts, options: PcbToolOptions = {}) {
  return new PcbTools(drafts, options);
}
