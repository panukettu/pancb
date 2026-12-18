import { useLayoutEffect, useRef, useState, type ToggleEvent } from "react";

import type { BoardDocument, ComponentInstance, Point2D } from "../../types.ts";
import { Field, TextField } from "../panels/InspectorPanel.tsx";
import { attempt, togglePan, useStudioStore } from "../store.ts";
import { assignNetOps, contextActions, quickActions } from "./actions.ts";
import { KeyHint } from "./KeyHint.tsx";
import { commit, runAction, toggleDock, useShell } from "./shell-store.ts";
import type { ContextAction, SelectionTarget } from "./types.ts";
import { barPosition, resolveTarget } from "./view-model.ts";

interface ActionsProps {
  actions: ContextAction[];
}
function Actions({ actions }: ActionsProps) {
  return (
    <>
      {actions.map((action) => (
        <button
          type="button"
          key={action.label}
          className="key"
          aria-pressed={action.pressed}
          disabled={action.disabled}
          onClick={() => runAction(action)}
        >
          {action.color && <i className="swatch" style={{ background: action.color }} />}
          {action.label}
          {!action.disabled && action.command && <KeyHint command={action.command} />}
        </button>
      ))}
    </>
  );
}
interface DocProps {
  doc: BoardDocument;
}
function QuickBar({ doc }: DocProps) {
  const side = useShell((s) => s.activeSide);
  return (
    <>
      <button type="button" className="key primary" onClick={() => toggleDock("parts")}>
        + Part <KeyHint command="tool.place" />
      </button>
      <Actions actions={quickActions(doc, side)} />
      <button type="button" className="key" onClick={() => toggleDock("finish")}>
        Finish <KeyHint command="dock.finish" />
      </button>
      <button type="button" className="key" onClick={togglePan}>
        Pan AI <KeyHint command="pan.toggle" />
      </button>
    </>
  );
}
interface PartProps {
  part: ComponentInstance;
}
function patch(part: ComponentInstance, changes: Partial<ComponentInstance>) {
  void attempt(() => commit([{ op: "update-component", id: part.id, patch: changes }]));
}
function focusSpecs(event: ToggleEvent<HTMLDetailsElement>) {
  const panel = event.currentTarget;
  if (panel.open) {
    const input = panel.querySelector("input");
    input?.focus({ preventScroll: true });
    input?.select();
  }
}
function Specs({ part, doc }: PartProps & DocProps) {
  const sourcing = part.sourcing ?? {};
  return (
    <details className="specs" onToggle={focusSpecs}>
      <summary title="Component specs">Specs</summary>
      <fieldset className="pair glass" disabled={part.locked}>
        <Field label="X mm" value={part.x} change={(x) => patch(part, { x })} />
        <Field label="Y mm" value={part.y} change={(y) => patch(part, { y })} />
        <Field label="Rot °" value={part.rotDeg} change={(rotDeg) => patch(part, { rotDeg })} />
        <Field
          label="JLCPCB offset °"
          value={
            part.jlcpcbRotationOverrideDeg ??
            doc.footprints[part.footprintId]?.jlcpcbRotationOffsetDeg ??
            0
          }
          change={(v) => patch(part, { jlcpcbRotationOverrideDeg: v })}
        />
        <TextField
          label="LCSC"
          value={sourcing.lcsc ?? ""}
          change={(lcsc) => patch(part, { sourcing: { ...sourcing, lcsc } })}
        />
        <TextField
          label="MPN"
          value={sourcing.mpn ?? ""}
          change={(mpn) => patch(part, { sourcing: { ...sourcing, mpn } })}
        />
      </fieldset>
    </details>
  );
}
interface PadProps extends DocProps, PartProps {
  pin: string;
}
function NetPicker({ doc, part, pin }: PadProps) {
  const assign = (name: string) => void attempt(() => commit(assignNetOps(doc, part, pin, name)));
  return (
    <>
      <label className="inline net" data-connected={Boolean(part.pinNets[pin])}>
        Net
        <select
          aria-label="Net"
          value={part.pinNets[pin] ?? ""}
          onChange={(e) => assign(e.target.value)}
        >
          <option value="">—</option>
          {doc.nets.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </select>
      </label>
      <NewNet assign={assign} />
    </>
  );
}
interface NewNetProps {
  assign: (name: string) => void;
}
function NewNet({ assign }: NewNetProps) {
  const [draft, setDraft] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        assign(draft);
        setDraft("");
      }}
    >
      <input
        aria-label="New net"
        placeholder="+ net"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
    </form>
  );
}
function PadBar({ doc, part, pin }: PadProps) {
  return (
    <>
      <b className="badge">
        {part.ref}.{pin}
      </b>
      <NetPicker key={`${part.id}.${pin}`} doc={doc} part={part} pin={pin} />
    </>
  );
}
const LABELS: Record<SelectionTarget["kind"], string> = {
  none: "",
  component: "",
  pad: "",
  hole: "Hole",
  slot: "Slot",
  art: "Art",
  board: "Board Edge",
};
interface TargetProps extends DocProps {
  target: SelectionTarget;
}
function Body({ doc, target }: TargetProps) {
  const part = doc.components.find((c) => c.id === target.id);
  if (target.kind === "none") {
    return <QuickBar doc={doc} />;
  }
  if (target.kind === "pad" && part) {
    return <PadBar doc={doc} part={part} pin={target.padNumber} />;
  }
  const badge = part ? `${part.ref} · ${part.value}` : LABELS[target.kind];
  return (
    <>
      <b className="badge" title={badge}>
        {badge}
      </b>
      <Actions actions={contextActions(doc, target)} />
      {part && target.kind === "component" && <Specs key={part.id} doc={doc} part={part} />}
    </>
  );
}
function positionBar(bar: HTMLElement, area: HTMLElement, screen: Point2D) {
  const bounds = area.getBoundingClientRect();
  const point = { x: screen.x - bounds.left, y: screen.y };
  const rect = bar.getBoundingClientRect();
  const { x, y } = barPosition(point, bounds, rect);
  bar.style.left = `${x}px`;
  bar.style.top = `${y}px`;
  const spaceAbove = y - 68;
  const spaceBelow = bounds.height - y - rect.height - 64;
  const below = spaceAbove < 210 && spaceBelow > spaceAbove;
  bar.toggleAttribute("data-below", below);
  bar.toggleAttribute("data-left", point.x > x + 24);
}
function useAnchor(screen?: Point2D) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    const area = bar?.parentElement;
    if (!bar || !area || !screen) {
      return undefined;
    }
    const observer = new ResizeObserver(() => positionBar(bar, area, screen));
    observer.observe(bar);
    observer.observe(area);
    return () => {
      observer.disconnect();
      bar.style.removeProperty("top");
      bar.style.removeProperty("left");
      bar.removeAttribute("data-below");
      bar.removeAttribute("data-left");
    };
  }, [screen]);
  return ref;
}
export function FloatingContextBar() {
  const doc = useStudioStore((s) => s.reviewBase ?? s.project.document);
  const selection = useStudioStore((s) => s.selection);
  const active = useStudioStore((s) => s.target);
  const target = resolveTarget(doc, selection, active);
  const anchored = target.kind === "board" || (target.kind !== "none" && target.id === active?.id);
  const screen = anchored ? active?.screenPos : undefined;
  const ref = useAnchor(screen);
  return (
    <div className="context-area">
      <div
        ref={ref}
        role="toolbar"
        aria-label="Selection actions"
        className={screen ? "context glass anchored" : "context glass"}
      >
        <Body doc={doc} target={target} />
      </div>
    </div>
  );
}
