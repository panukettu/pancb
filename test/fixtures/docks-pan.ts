import { createDesignDraftManager, type DraftEvent } from "../../src/bun/design-draft.ts";
import { createPcbTools } from "../../src/bun/pcb-tools.ts";
import { createStarterTemplate } from "../../src/shared/model/index.ts";
import type { BoardOp, ComponentInstance } from "../../src/types.ts";

export const panBridge = `
window.connectPan = () => {
  rpc = {request: {
    panStatus: async () => ({ connected: true, profiles: ["test"] }),
    panSendPrompt: async (req) => {
      window.sent = req;
      if (req.mode === "ask") return { sessionId: "test" };
      return new Promise(resolve => { window.finish = resolve; });
    },
    panDiscardDraft: async (req) => {
      window.discarded = req;
      return { ok: true };
    },
  }};
};
window.deliver = (event) => {
  draftEvent.emit(event);
  if (event.kind === "frozen") window.finish({ sessionId: event.review.sessionId, review: event.review });
};
`;

export type FrozenEvent = Extract<DraftEvent, { kind: "frozen" }>;
type Drafts = ReturnType<typeof createDesignDraftManager>;
interface ToolCall {
  name: string;
  args: object;
}
export type PicoEdit = ToolCall | BoardOp[] | { connectors: number };

async function call(drafts: Drafts, { name, args }: ToolCall) {
  const snapshot = drafts.getSnapshot();
  if (!snapshot) {
    throw new Error("Missing Pico draft");
  }
  const { draftId, previewVersion: version } = snapshot;
  const result = await createPcbTools(drafts).call(name, { draftId, version, ...args });
  if (result.isError) {
    throw new Error(result.content[0].text);
  }
  return result.content[0].text;
}

async function placeConnectors(drafts: Drafts, count: number) {
  const components = Array.from({ length: count }, () => ({
    partId: "jst-sh",
    params: { pins: "4" },
  }));
  const placed = await call(drafts, { name: "place_components", args: { components } });
  const parts: Pick<ComponentInstance, "id">[] = JSON.parse(placed).components;
  const nets = ["GND", "3V3"].map((netId, index) => ({
    netId,
    pins: parts.map(({ id: componentId }) => ({ componentId, number: String(index + 1) })),
  }));
  await call(drafts, { name: "connect_pins", args: { nets } });
}

export async function picoDraft(edit: PicoEdit) {
  const events: DraftEvent[] = [];
  const drafts = createDesignDraftManager({ onEvent: (event) => events.push(event) });
  const document = createStarterTemplate("pico-proto");
  const project = { document, projectDir: null, dirty: false, readOnly: false };
  const started = drafts.beginDraft({ project, sessionId: "test", turnId: "turn" });
  if (!started.ok) {
    throw new Error(started.error);
  }
  if (Array.isArray(edit)) {
    const result = await drafts.applyBatch({ draftId: started.draftId, ops: edit });
    if (!result.ok) {
      throw new Error(result.error);
    }
  } else if ("connectors" in edit) {
    await placeConnectors(drafts, edit.connectors);
  } else {
    await call(drafts, edit);
  }
  await call(drafts, { name: "submit_proposal", args: {} });
  const frozen = events.pop();
  if (frozen?.kind !== "frozen") {
    throw new Error("Missing frozen review");
  }
  return { events, frozen };
}
