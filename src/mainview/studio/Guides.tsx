import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { runDrc } from "../../shared/drc/index.ts";
import type { BoardDocument } from "../../types.ts";
import { exportZip } from "../panels/write-fab.ts";
import { rpc } from "../rpc.ts";
import { type StudioState, message, studio, useStudioStore } from "../store.ts";
import { Discard } from "./Discard.tsx";
import {
  beginGuide,
  blocked,
  checkCurrent,
  move,
  progress,
  steps,
  type Guide,
} from "./guide-board.ts";
import { GuidePreview } from "./GuidePreview.tsx";
import { openGuides, setVisibility, useGuideVisibility } from "./guides-store.ts";
import { CloseIcon, Icon } from "./Sheet.tsx";
import { shellState } from "./shell-store.ts";
import { activeDock } from "./view-model.ts";

const actions = [
  "Draw outline",
  "Place BT1",
  "Place SW1",
  "Place D1",
  "Place R1",
  "Assign nets",
  "Route power",
  "Route LED",
  "Add labels",
];
const total = steps.length + 2;

function minimize() {
  setVisibility("minimized");
}

function exit() {
  setVisibility("closed");
  document.querySelector<HTMLButtonElement>(".guide-button")?.focus({ preventScroll: true });
}

interface Task {
  busy: boolean;
  run: (action: () => Promise<void>) => void;
}

function useTask() {
  const [pending, setPending] = useState<StudioState>();
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setPending(studio.getState());
    setError("");
    try {
      await action();
    } catch (error_) {
      setError(message(error_));
    }
    setPending(undefined);
  }
  return { busy: Boolean(pending), pending, run, error };
}

interface IntroProps extends Task {
  start: (guide: Guide) => void;
}

function useStartButton(active: boolean) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (active) {
      button.current?.focus({ preventScroll: true });
    }
  }, [active]);
  return button;
}

function Intro({ busy, run, start }: IntroProps) {
  const { document: doc, dirty } = useStudioStore((s) => s.project);
  const [discard, setDiscard] = useState<BoardDocument>();
  const confirm = dirty && !rpc && discard === doc;
  const startButton = useStartButton(!confirm && !busy);
  function begin() {
    if (dirty && !rpc && !confirm) {
      setDiscard(doc);
      return;
    }
    run(async () => start(await beginGuide(doc, confirm)));
  }
  if (confirm) {
    return <Discard doc={doc} busy={busy} begin={begin} cancel={() => setDiscard(undefined)} />;
  }
  return (
    <>
      <GuidePreview />
      <h2>Hold to blink</h2>
      <p>
        Build a 3 V coin-cell board that flashes a red LED while you hold the button. Route the
        copper, check the board and export Gerbers.
      </p>
      <button
        type="button"
        ref={startButton}
        className="key primary"
        disabled={busy}
        onClick={begin}
      >
        Start on a new empty board
      </button>
    </>
  );
}

interface ProgressProps {
  index: number;
}

function Progress({ index }: ProgressProps) {
  return (
    <div className="guide-progress">
      <h3>{index === total ? "Complete" : `Step ${index + 1} of ${total}`}</h3>
      <progress max={total} value={index} aria-label="Guide progress" />
    </div>
  );
}

function targetFor(doc: BoardDocument) {
  const { profileId } = doc.rules;
  if (profileId.startsWith("pcbway")) {
    return "pcbway";
  }
  return profileId.startsWith("jlcpcb") ? "jlcpcb" : "generic";
}

const vendors = { jlcpcb: "JLCPCB", pcbway: "PCBWay", generic: "Generic" };

interface Preflight {
  revision: number;
  receipt?: string;
}

interface LessonProps extends Task, ProgressProps {
  doc: BoardDocument;
  checked: boolean;
  onCheck: (result?: Preflight) => void;
}

function lessonCopy(index: number, doc: BoardDocument) {
  const step = steps[index];
  if (step) {
    return { ...step, action: actions[index] ?? step.title };
  }
  if (index === steps.length) {
    return {
      title: "Check the board",
      instruction: "Check trace spacing, pad clearances and any remaining airwires before export.",
      action: "Run DRC",
    };
  }
  return {
    title: "Export Gerbers",
    instruction: `Create a local ${vendors[targetFor(doc)]} ZIP with the Gerbers and drill files.`,
    action: "Export Gerber ZIP",
  };
}

async function exportGuide(doc: BoardDocument) {
  const { includeKicadPcb, includeIpc356 } = studio.getState().fab;
  return exportZip({ target: targetFor(doc), includeKicadPcb, includeIpc356 });
}

function Lesson({ index, doc, busy, run, checked, onCheck }: LessonProps) {
  const drc = useMemo(() => runDrc(doc), [doc]);
  const { title, instruction, action } = lessonCopy(index, doc);
  function back() {
    run(async () => {
      if (checked) {
        onCheck();
      } else {
        await move(doc);
      }
    });
  }
  async function advance() {
    const step = steps[index];
    if (step) {
      await move(doc, step.ops);
      return;
    }
    checkCurrent(doc);
    studio.receiveDrc(drc);
    if (drc.errors || drc.unroutedCount) {
      throw new Error("Resolve the remaining DRC errors and airwires.");
    }
    const receipt = checked ? await exportGuide(doc) : undefined;
    onCheck({ revision: doc.revision, receipt });
  }
  return (
    <LessonView
      {...{ index, busy, drc, back, title, instruction, action }}
      advance={() => run(advance)}
    />
  );
}

interface LessonViewProps extends ProgressProps {
  busy: boolean;
  title: string;
  instruction: string;
  action: string;
  drc: ReturnType<typeof runDrc>;
  back: () => void;
  advance: () => void;
}

function LessonView(props: LessonViewProps) {
  const { index, busy, title, instruction, action, drc, back, advance } = props;
  return (
    <>
      <Progress index={index} />
      <div aria-live="polite" className="guide-copy">
        <h2>{title}</h2>
        <p>{instruction}</p>
        {drc.unroutedCount > 0 && (
          <p>With Nets on, airwires show where DRC found missing copper.</p>
        )}
      </div>
      <div className="guide-checks">
        <small>DRC · {drc.errors} errors</small>
        <small>{drc.unroutedCount} unrouted</small>
      </div>
      <div className="row">
        <button
          type="button"
          className="key"
          aria-label="Back"
          onClick={back}
          disabled={busy || !index}
        >
          <Icon path="M10 3L5 8l5 5" />
          Back
        </button>
        <button type="button" className="key primary" disabled={busy} onClick={advance}>
          {busy ? "Working…" : action}
        </button>
      </div>
    </>
  );
}

function GuideHeader({ busy }: Pick<Task, "busy">) {
  return (
    <header className="sheet-head">
      <h2>Guides</h2>
      <button
        type="button"
        className="icon"
        aria-label="Minimize guide"
        title="Minimize · Esc"
        onClick={minimize}
      >
        <Icon path="M3 11h10" />
      </button>
      <button
        type="button"
        className="icon"
        aria-label="Exit guide"
        title="Exit guide"
        onClick={exit}
        disabled={busy}
      >
        <CloseIcon />
      </button>
    </header>
  );
}

function editing() {
  const { placement, route } = shellState();
  return (
    placement || route?.active || document.querySelector("dialog[open],.specs[open],.marks[open]")
  );
}

function handleEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing || editing()) {
    return;
  }
  if (
    event.target instanceof Element &&
    event.target.closest("input,textarea,select,[contenteditable=true]")
  ) {
    return;
  }
  event.stopPropagation();
  event.preventDefault();
  minimize();
}

function useGuideFocus(active: boolean, minimized: boolean, busy: boolean) {
  useLayoutEffect(() => {
    if (active && !busy && document.activeElement === document.body) {
      document
        .querySelector<HTMLElement>(".guide-panel button.primary:enabled")
        ?.focus({ preventScroll: true });
    }
  }, [active, busy]);
  useLayoutEffect(() => {
    if (active || minimized) {
      const selector = minimized ? ".guide-resume" : ".guide-panel button.primary:enabled";
      const target =
        document.querySelector<HTMLElement>(selector) ??
        document.querySelector<HTMLElement>(".guide-panel button");
      target?.focus({ preventScroll: true });
    }
  }, [active, minimized]);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    globalThis.addEventListener("keydown", handleEscape, true);
    return () => globalThis.removeEventListener("keydown", handleEscape, true);
  }, [active]);
}

interface TutorialProps {
  minimized: boolean;
}

function covered({ panDrawerOpen, activePanel, collapsed, viewMode }: StudioState) {
  return panDrawerOpen || (viewMode !== "schematic" && Boolean(activeDock(activePanel, collapsed)));
}

function warning(guide: Guide | undefined, state: StudioState, index: number) {
  if (guide && guide.key !== state.panProjectKey) {
    return "Project changed. Exit this guide before starting another.";
  }
  if (index < 0) {
    return "Board changed. Undo your edits to resume or exit the guide.";
  }
  return blocked(state);
}

interface FinishProps {
  receipt: string;
}

function Finish({ receipt }: FinishProps) {
  return (
    <>
      <Progress index={total} />
      <h2>Gerber ZIP created</h2>
      <output>{receipt}</output>
      <button type="button" className="key primary" onClick={exit}>
        Finish guide
      </button>
    </>
  );
}

function useTutorial() {
  const [guide, setGuide] = useState<Guide>();
  const [check, setCheck] = useState<Preflight>();
  const task = useTask();
  const actual = useStudioStore();
  const state = task.pending ?? actual;
  const doc = state.project.document;
  const stage = guide ? progress(guide, state) : 0;
  const checked = stage === steps.length && check?.revision === doc.revision;
  const receipt = checked ? check.receipt : undefined;
  const index = receipt ? total : stage + Number(checked);
  return {
    guide,
    setGuide,
    task,
    hidden: covered(actual),
    doc,
    checked,
    receipt,
    index,
    onCheck: setCheck,
    reason: warning(guide, state, stage),
  };
}

function Resume({ index }: ProgressProps) {
  return (
    <button
      type="button"
      className="guide-resume pill glass"
      aria-label="Resume guide"
      onClick={openGuides}
    >
      <Icon path="M3 2h10v12H3ZM6 2v12" />
      Guides{" "}
      {index >= 0 && (
        <b>
          {index}/{total}
        </b>
      )}
    </button>
  );
}

function Content({
  guide,
  setGuide,
  task,
  doc,
  checked,
  receipt,
  index,
  onCheck,
  reason,
}: ReturnType<typeof useTutorial>) {
  if (reason) {
    return <p role="status">{reason}</p>;
  }
  if (!guide) {
    return <Intro {...task} start={setGuide} />;
  }
  if (receipt) {
    return <Finish receipt={receipt} />;
  }
  return <Lesson {...task} {...{ doc, index, checked, onCheck }} />;
}

function Tutorial({ minimized }: TutorialProps) {
  const tutorial = useTutorial();
  const { guide, index, task, hidden } = tutorial;
  useGuideFocus(!minimized && !hidden, minimized && !hidden, task.busy);
  if (hidden) {
    return null;
  }
  if (minimized) {
    return <Resume index={guide ? index : -1} />;
  }
  return (
    <aside aria-label="Guides" className="guide-panel glass">
      <GuideHeader busy={task.busy} />
      <div className="sheet-body">
        <Content {...tutorial} />
        {!tutorial.reason && task.error && <p role="alert">{task.error}</p>}
      </div>
    </aside>
  );
}

export function Guides() {
  const visibility = useGuideVisibility();
  return visibility === "closed" ? null : <Tutorial minimized={visibility === "minimized"} />;
}
