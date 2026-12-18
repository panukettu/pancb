import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import type { PanPermissionPrompt, PanPermissionResolved } from "../../shared/rpc.ts";
import { onPanPermission, onPanPermissionResolved, rpc } from "../rpc.ts";
import { attempt, studio, useStudioStore } from "../store.ts";
import { CloseIcon, Icon } from "../studio/Sheet.tsx";
import { openStarter } from "../studio/shell-store.ts";
import { boardSizeLabel } from "../studio/view-model.ts";
import { usePanConversation } from "../use-pan-conversation.ts";
import { canSend, type FormProps, request, useConnection } from "./pan-request.ts";
import { PanSettings } from "./PanSettings.tsx";
import { Proposal } from "./Proposal.tsx";

async function reply(prompt: PanPermissionPrompt, choice: string, done: () => void) {
  const { sessionId, promptId } = prompt;
  const result = await rpc?.request.panReplyPrompt({ sessionId, promptId, choice });
  if (!result?.ok) {
    throw new Error("Permission reply failed");
  }
  done();
}
function usePermissions() {
  const [prompts, setPrompts] = useState<PanPermissionPrompt[]>([]);
  const remove = ({ sessionId, promptId }: PanPermissionResolved) =>
    setPrompts((list) => list.filter((p) => p.sessionId !== sessionId || p.promptId !== promptId));
  useEffect(
    () =>
      onPanPermission((prompt) => {
        studio.update({ panDrawerOpen: true });
        setPrompts((list) => [...list, prompt]);
      }),
    [],
  );
  useEffect(() => onPanPermissionResolved(remove), []);
  return { prompts, remove };
}
interface PermissionProps {
  sessionId?: string;
}
function Permissions({ sessionId }: PermissionProps) {
  const { prompts, remove } = usePermissions();
  const prompt = prompts.find((p) => p.sessionId === sessionId);
  if (!prompt) {
    return null;
  }
  const done = () => remove(prompt);
  return (
    <section className="report">
      <h3>{prompt.title}</h3>
      <p>{prompt.detail}</p>
      {prompt.options.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => void attempt(async () => reply(prompt, option, done))}
        >
          {option}
        </button>
      ))}
    </section>
  );
}
type Conversation = ReturnType<typeof usePanConversation>;

function PanMark() {
  return <Icon path="M2 12V6l4-4h5a3 3 0 0 1 0 6H8l-3 3v3m2-9h3M9 12h5m-2-2v4" />;
}

interface TitleProps {
  chat: Conversation;
  settings: boolean;
  toggle: () => void;
  connected: boolean;
}
function Clear({ chat }: ChatProps) {
  return (
    <button
      type="button"
      className="icon"
      aria-label="Clear conversation"
      title="Clear conversation"
      disabled={chat.busy}
      onClick={() => chat.clear()}
    >
      <Icon path="M2 4h12M6 4V2h4v2M4 6l.6 8h6.8l.6-8M7 7v4m2-4v4" />
    </button>
  );
}
function PanTitle({ chat, settings, toggle, connected }: TitleProps) {
  return (
    <header className="pan-title">
      <PanMark />
      <h2>Pan AI</h2>
      {chat.messages.length > 0 && <NewBoard compact />}
      {chat.messages.length > 0 && <Clear chat={chat} />}
      <button
        type="button"
        className="pan-options"
        aria-label="Pan settings"
        aria-expanded={settings}
        title="Pan settings"
        onClick={toggle}
      >
        {!connected && "Offline"}
        <Icon path="M2 5h3m3 0h6M2 11h6m3 0h3M5 3.5h3v3H5zM8 9.5h3v3H8z" />
      </button>
      <button
        type="button"
        className="icon"
        aria-label="Close Pan"
        title="Close · Esc"
        onClick={() => studio.update({ panDrawerOpen: false })}
      >
        <CloseIcon />
      </button>
    </header>
  );
}

interface NewBoardProps {
  compact?: boolean;
}
function NewBoard({ compact }: NewBoardProps) {
  const locked = useStudioStore(
    (s) => s.project.agentLocked || (!rpc && s.project.dirty) || Boolean(s.pendingProposal),
  );
  return (
    <button
      type="button"
      className={compact ? "icon" : undefined}
      aria-label="New board"
      title="New board"
      disabled={locked}
      onClick={() => void openStarter("empty")}
    >
      <Icon path="M3 8h10M8 3v10" />
      {!compact && "New board"}
    </button>
  );
}
function Board() {
  const doc = useStudioStore((s) => s.project.document);
  const review = useStudioStore((s) => s.pendingProposal);
  if (review) {
    return null;
  }
  return (
    <div className="pan-board">
      <Icon path="M2 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM5 2v4l2 2h2m2 6v-3H7m2-6h5" />
      <strong>{doc.meta.name}</strong>
      <small>
        {boardSizeLabel(doc)} · {doc.stackup.layers} layers
      </small>
      <NewBoard />
    </div>
  );
}

interface LogProps {
  chat: Conversation;
  visible: boolean;
}
function Messages({ chat, visible }: LogProps) {
  const { messages, busy } = chat;
  const output = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const log = output.current;
    if (log && visible && follow.current) {
      log.scrollTop = log.scrollHeight;
    }
  }, [messages, visible]);
  return (
    <div
      className="turn-log"
      role="log"
      ref={output}
      hidden={!visible}
      onScroll={({ currentTarget: log }) => {
        follow.current = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
      }}
    >
      {!messages.length && !busy && <Board />}
      {messages.map(({ prompt, response, error }, i) => (
        <article key={i}>
          {prompt && <p>{prompt}</p>}
          {response && <pre>{response}</pre>}
          {error && <div role="alert">{error}</div>}
        </article>
      ))}
      {chat.clearError && <div role="alert">{chat.clearError}</div>}
    </div>
  );
}

function Mode({ form, change }: FormProps) {
  const ask = form.mode === "ask";
  return (
    <div role="group" aria-label="Pan mode" className="pan-mode">
      <button type="button" aria-pressed={ask} onClick={() => change({ mode: "ask" })}>
        Ask
      </button>
      <button type="button" aria-pressed={!ask} onClick={() => change({ mode: "proposal" })}>
        Design
      </button>
    </div>
  );
}
function showSelection(chip: HTMLOutputElement) {
  const { selection } = studio.getState();
  const [id] = selection;
  const ref = id && studio.doc.components.find((part) => part.id === id)?.ref;
  const label = selection.length > 1 ? `${selection.length} selected` : ref || id || "";
  if (label !== chip.value) {
    chip.value = label;
    chip.title = label;
  }
}
function watchSelection(chip: HTMLOutputElement | null) {
  if (!chip) {
    return undefined;
  }
  showSelection(chip);
  return studio.subscribe(() => showSelection(chip));
}

function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
}

interface ComposerProps extends FormProps {
  chat: Conversation;
  open: boolean;
  blocked: boolean;
  send: () => void;
}
function Expand() {
  return (
    <button
      type="button"
      aria-label="Expand Pan"
      className="icon"
      title="Expand Pan · ⌘L"
      onClick={() => studio.update({ panDrawerOpen: true })}
    >
      <PanMark />
    </button>
  );
}
function Composer({ chat, open, form, change, blocked, send }: ComposerProps) {
  const review = useStudioStore((s) => Boolean(s.pendingProposal));
  const disabled = review || !form.prompt.trim() || blocked;
  return (
    <form
      className="pan-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && !chat.busy) {
          send();
        }
      }}
    >
      {!open && <Expand />}
      {form.selection && (
        <output className="pan-selection" aria-label="Selection" ref={watchSelection} />
      )}
      <textarea
        aria-label="Pan prompt"
        rows={open ? 3 : 1}
        placeholder={form.mode === "ask" ? "Ask about this board…" : "Describe a board edit…"}
        value={form.prompt}
        onChange={(e) => change({ prompt: e.target.value })}
        onKeyDown={submitOnEnter}
      />
      <Mode form={form} change={change} />
      {form.mode === "cli-loop" && <strong className="pan-write">Write</strong>}
      <Send chat={chat} disabled={disabled} />
    </form>
  );
}
interface SendProps extends ChatProps {
  disabled: boolean;
}
function Send({ chat, disabled }: SendProps) {
  if (chat.busy) {
    return (
      <button
        type="button"
        className="pan-send"
        aria-label="Cancel"
        title="Cancel"
        disabled={!chat.canCancel}
        onClick={() => void attempt(chat.cancel)}
      >
        <Icon path="M4 4h8v8H4z" />
      </button>
    );
  }
  return (
    <button
      className="pan-send primary"
      type="submit"
      disabled={disabled}
      aria-label="Send"
      title="Send · Enter"
    >
      <Icon path="M8 14V2m-5 5 5-5 5 5" />
    </button>
  );
}

interface ChatProps {
  chat: Conversation;
}
interface WorkspaceProps extends ChatProps {
  connection: ReturnType<typeof useConnection>;
  open: boolean;
}
async function dispatch(chat: Conversation, { form, change }: FormProps) {
  const turn = chat.start(request(form));
  change({ prompt: "", mode: form.mode === "ask" ? "ask" : "proposal" });
  await turn;
}

async function sendPrompt(
  chat: Conversation,
  connection: ReturnType<typeof useConnection>,
  setSettings: (visible: boolean) => void,
) {
  const { status, auto, reconnect, change } = connection;
  const next = !status.connected && auto ? await reconnect() : connection;
  const { panProjectKey, pendingProposal } = studio.getState();
  if (next === undefined || panProjectKey !== chat.projectKey || pendingProposal) {
    return;
  }
  const ready = next && canSend(next, connection.form);
  studio.update({ panDrawerOpen: true });
  setSettings(!ready);
  if (ready) {
    await dispatch(chat, { form: next.form, change });
  }
}
function Workspace({ chat, connection, open }: WorkspaceProps) {
  const [settings, setSettings] = useState(false);
  const { status, refreshing } = connection;
  const showingSettings = open && settings;
  const blocked = refreshing || (showingSettings && !canSend(connection));
  const send = () => void attempt(async () => sendPrompt(chat, connection, setSettings));
  return (
    <aside className={open ? "pan glass" : "pan-bar glass"} aria-label="Pan AI">
      {open && (
        <PanTitle
          chat={chat}
          settings={settings}
          connected={status.connected}
          toggle={() => setSettings(!settings)}
        />
      )}
      <Messages chat={chat} visible={open && !settings} />
      <div hidden={!showingSettings} className="pan-scroll">
        <PanSettings {...connection} close={() => setSettings(false)} />
      </div>
      <div hidden={!open} className="pan-review">
        <Permissions sessionId={chat.sessionId} />
        <Proposal />
      </div>
      {chat.busy && (
        <div className="pan-progress" role="status">
          {chat.progress}
        </div>
      )}
      <Composer {...connection} chat={chat} open={open} blocked={blocked} send={send} />
    </aside>
  );
}
export function PanDrawer() {
  const chat = usePanConversation();
  const open = useStudioStore((s) => s.panDrawerOpen);
  const connection = useConnection(open, chat.projectKey);
  return <Workspace key={chat.projectKey} chat={chat} connection={connection} open={open} />;
}
