import { z } from "zod";

import { boardDocumentSchema } from "../../shared/model/schema.ts";
import type { BoardOp } from "../../types.ts";
import type {
  createDesignDraftManager,
  DraftExecutionContext,
  DraftPreviewSnapshot,
} from "../design-draft.ts";

export type Drafts = ReturnType<typeof createDesignDraftManager>;
export interface Context {
  drafts: Drafts;
  snapshot: DraftPreviewSnapshot;
  signal?: AbortSignal;
  selection: string[] | null;
}

export interface FieldError {
  op: number;
  path: string;
  code: string;
  value: unknown;
  hint: string;
}

export class RequestError extends Error {
  readonly errors: FieldError[];
  constructor(errors: FieldError[]) {
    super(errors[0]?.hint);
    this.name = "RequestError";
    this.errors = errors;
  }
}

export function fail(code: string, hint: string, path = "", value: unknown = null, op = 0): never {
  throw new RequestError([{ op, path, code, value, hint }]);
}

function suppliedValue(args: unknown, keys: PropertyKey[]) {
  let value = args;
  for (const key of keys) {
    value = value && typeof value === "object" ? Reflect.get(value, key) : null;
  }
  return value ?? null;
}

function fieldError(args: unknown, issue: z.core.$ZodIssue): FieldError {
  const keys = [...issue.path];
  if (issue.code === "unrecognized_keys") {
    keys.push(issue.keys[0] ?? "");
  }
  const [, op] = keys;
  const path = keys
    .slice(typeof op === "number" ? 2 : 0)
    .map((k) => (typeof k === "number" ? `[${k}]` : String(k)))
    .join(".")
    .replaceAll(".[", "[");
  return {
    op: typeof op === "number" ? op : 0,
    path,
    code: issue.code,
    value: suppliedValue(args, keys),
    hint: issue.message,
  };
}

export const native = boardDocumentSchema.shape;
export const component = native.components.element.shape;
export const id = z.string().trim().min(1);
const identity = { draftId: id, version: z.int().nonnegative() };
export const padRef = z.strictObject({ componentId: id, number: id });
const position = z.strictObject({ x: component.x, y: component.y });
export const location = z.union([
  position,
  z.strictObject({ relativeTo: id, dx: component.x, dy: component.y }),
]);

export interface Output {
  data: object;
  png?: Uint8Array;
}

interface Tool {
  description: string;
  inputSchema: Record<string, unknown> & { type: "object" };
  execute: (context: Context, args: unknown) => Output | Promise<Output>;
}

export function tool<S extends z.ZodObject>(
  description: string,
  schema: S,
  run: (ctx: Context, args: z.output<S>) => Output | Promise<Output>,
): Tool {
  return {
    description,
    inputSchema: { ...z.toJSONSchema(schema, { target: "draft-7", io: "input" }), type: "object" },
    execute: async (ctx, args) => {
      const parsed = await schema.safeParseAsync(args);
      ctx.signal?.throwIfAborted();
      if (!parsed.success) {
        throw new RequestError(parsed.error.issues.map((i) => fieldError(args, i)));
      }
      return run(ctx, parsed.data);
    },
  };
}

export function writable({ snapshot, signal }: Context, request: z.infer<typeof stamp>) {
  signal?.throwIfAborted();
  if (request.draftId !== snapshot.draftId) {
    fail("not-active", "Inspect the current draft.", "draftId", request.draftId);
  }
  if (snapshot.phase !== "working") {
    fail("frozen", "The proposal is frozen for review.");
  }
  if (request.version !== snapshot.previewVersion) {
    fail("stale-version", "Inspect the latest draft before retrying.", "version", request.version);
  }
}

export const stamp = z.strictObject(identity);

export interface Change {
  ops: BoardOp[];
  data?: object;
}

type Plan = (context: DraftExecutionContext) => Change;

interface Preparation {
  change?: Change;
  error?: RequestError;
}

function prepare(input: DraftExecutionContext, plan: Plan, out: Preparation, signal?: AbortSignal) {
  signal?.throwIfAborted();
  try {
    out.change = plan(input);
    return out.change.ops;
  } catch (error) {
    if (error instanceof RequestError) {
      out.error = error;
    }
    throw error;
  }
}

export async function publish(ctx: Context, plan: Plan) {
  const { drafts, snapshot, signal } = ctx;
  const out: Preparation = {};
  const result = await drafts.runMutation({
    draftId: snapshot.draftId,
    expectedVersion: snapshot.previewVersion,
    prepare: (input) => prepare(input, plan, out, signal),
  });
  if (out.error) {
    throw out.error;
  }
  if (!result.ok) {
    signal?.throwIfAborted();
    fail(result.code, result.error, "", null, result.opIndex);
  }
  const { document, previewVersion, appliedOps, affectedIds } = result;
  return {
    document,
    data: {
      ...out.change?.data,
      version: previewVersion,
      applied: appliedOps,
      affectedIds,
    },
  };
}

export function edit<S extends z.ZodObject<typeof identity>>(
  description: string,
  schema: S,
  plan: (ctx: DraftExecutionContext, args: z.output<S>) => Change,
) {
  return tool(description, schema, async (ctx, args) => {
    writable(ctx, args);
    return publish(ctx, (input) => plan(input, args));
  });
}
