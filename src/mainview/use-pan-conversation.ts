import { useMemo, useSyncExternalStore } from "react";

import type {
  FrozenDraftReview,
  PanExchange,
  PanPromptRequest,
  PanTranscriptChunk,
} from "../shared/rpc.ts";
import type { BoardDocument, PanProposalDiff } from "../types.ts";
import { onPanChunk, rpc } from "./rpc.ts";
import { attempt, message, studio, useStudioStore } from "./store.ts";

interface Message extends PanExchange {
  error?: string;
}

interface Turn {
  mode: PanPromptRequest["mode"];
  sessionId?: string;
  cancelled?: boolean;
  progress: string;
}

function progressFor(mode: Turn["mode"], chunk: PanTranscriptChunk) {
  if (chunk.done) {
    return "Finishing";
  }
  if (mode === "ask") {
    return "Answering";
  }
  return chunk.text ? "Preparing preview" : "Reading board";
}

function finish(messages: Message[], answer: Partial<Message>) {
  const last = messages.at(-1);
  return last ? messages.with(messages.length - 1, { ...last, ...answer }) : messages;
}

function streamResponse(messages: Message[], mode: Turn["mode"], text: string) {
  if (mode !== "ask" || !text) {
    return messages;
  }
  const response = (messages.at(-1)?.response ?? "") + text;
  return finish(messages, { response });
}

function applyTurnProposal(
  doc: BoardDocument,
  review?: FrozenDraftReview,
  proposal?: PanProposalDiff,
) {
  if (review) {
    if (studio.doc.revision !== review.baseRevision) {
      throw new Error("Board changed during Pan proposal");
    }
    studio.receiveDraftReview(review);
    return;
  }
  if (proposal && !studio.getState().pendingProposal) {
    if (studio.doc !== doc) {
      throw new Error("Board changed during Pan proposal");
    }
    studio.propose(proposal);
  }
}

interface ConversationState {
  messages: Message[];
  clearError?: string;
  turn?: Turn;
}

class Conversation {
  private state: ConversationState = { messages: [] };
  private readonly subscribers = new Set<() => void>();
  private history?: Promise<void>;
  readonly projectKey: string;

  constructor(key: string) {
    this.projectKey = key;
  }

  private update(state: ConversationState) {
    this.state = state;
    for (const notify of this.subscribers) {
      notify();
    }
  }

  private get current() {
    return studio.getState().panProjectKey === this.projectKey;
  }

  private readonly load = async () => {
    const history = await rpc?.request.panHistory({ conversationId: this.projectKey });
    if (this.current && history) {
      this.update({ ...this.state, messages: [...history, ...this.state.messages] });
    }
  };

  snapshot = () => this.state;
  subscribe = (notify: () => void) => {
    this.subscribers.add(notify);
    this.history ??= attempt(this.load);
    const unsubscribe = onPanChunk(this.receive);
    return () => {
      unsubscribe();
      this.subscribers.delete(notify);
    };
  };

  private readonly receive = (chunk: PanTranscriptChunk) => {
    const { turn, messages } = this.state;
    if (!turn || !this.current || (turn.sessionId && turn.sessionId !== chunk.sessionId)) {
      return;
    }
    if (turn.cancelled) {
      this.cancelWhenStarted(turn, chunk);
      return;
    }
    this.update({
      turn: { ...turn, sessionId: chunk.sessionId, progress: progressFor(turn.mode, chunk) },
      messages: streamResponse(messages, turn.mode, chunk.text),
    });
  };

  private async send(req: PanPromptRequest, doc: BoardDocument) {
    await Promise.all([this.history, studio.flush()]);
    if (!this.current || studio.doc !== doc) {
      throw new Error("Board changed before sending");
    }
    if (this.state.turn?.cancelled) {
      throw new Error("Pan turn cancelled");
    }
    if (!rpc) {
      throw new Error("Pan requires the desktop bridge");
    }
    return rpc.request.panSendPrompt({ ...req, conversationId: this.projectKey });
  }

  private hasSessionMismatch(turn: Turn | undefined, sessionId: string) {
    return (
      !this.current || !turn || Boolean(turn.sessionId && sessionId && turn.sessionId !== sessionId)
    );
  }

  private checkReply(sessionId: string, error?: string) {
    const { turn } = this.state;
    if (this.hasSessionMismatch(turn, sessionId)) {
      throw new Error("Pan session changed");
    }
    if (turn?.cancelled || error) {
      throw new Error(error ?? "Pan turn cancelled");
    }
  }

  private async submit(req: PanPromptRequest) {
    const { doc } = studio;
    const result = await this.send(req, doc);
    this.checkReply(result.sessionId, result.error);
    applyTurnProposal(doc, result.review, result.proposal);
    return result.answer;
  }

  start = async (req: PanPromptRequest) => {
    if (this.state.turn || !req.prompt.trim()) {
      return;
    }
    this.update({
      turn: { mode: req.mode, progress: "Connecting" },
      messages: [...this.state.messages, { prompt: req.prompt, response: "" }],
    });
    try {
      const answer = await this.submit(req);
      const { messages } = this.state;
      this.update({ messages: answer ? finish(messages, { response: answer }) : messages });
    } catch (error) {
      this.update({ messages: finish(this.state.messages, { error: message(error) }) });
    }
  };

  private cancelWhenStarted(turn: Turn, { sessionId, done }: PanTranscriptChunk) {
    if (!turn.sessionId && sessionId && !done) {
      this.update({ ...this.state, turn: { ...turn, sessionId } });
      void attempt(async () => {
        await rpc?.request.panCancel({ sessionId, conversationId: this.projectKey });
      });
    }
  }

  cancel = async () => {
    const { turn } = this.state;
    if (!turn || turn.cancelled || !this.current) {
      return;
    }
    this.update({ ...this.state, turn: { ...turn, cancelled: true, progress: "Cancelling" } });
    if (turn.sessionId) {
      await rpc?.request.panCancel({ sessionId: turn.sessionId, conversationId: this.projectKey });
    } else if (studio.getState().liveDraft) {
      await rpc?.request.panCancel({ conversationId: this.projectKey });
    }
  };

  clear = () => {
    if (this.state.turn || !this.current) {
      return;
    }
    const previous = this.history;
    this.history = attempt(async () => {
      await previous;
      const result = await rpc?.request.clearPanHistory({ conversationId: this.projectKey });
      if (!this.current || !result) {
        return;
      }
      if (!result.ok) {
        this.update({ ...this.state, clearError: result.error });
      } else {
        const { messages, turn } = this.state;
        this.update({ messages: turn ? messages.slice(-1) : [], turn });
      }
    });
  };
}

export function usePanConversation() {
  const projectKey = useStudioStore((s) => s.panProjectKey);
  const conversation = useMemo(() => new Conversation(projectKey), [projectKey]);
  const { subscribe, snapshot, start, cancel, clear } = conversation;
  const { messages, turn, clearError } = useSyncExternalStore(subscribe, snapshot, snapshot);
  return {
    messages,
    clearError,
    busy: Boolean(turn),
    canCancel: Boolean(turn && !turn.cancelled),
    sessionId: turn?.sessionId,
    progress: turn?.progress ?? "",
    projectKey,
    start,
    cancel,
    clear,
  };
}
