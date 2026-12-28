import { useLayoutEffect, useRef, useState, type MouseEvent, type ToggleEvent } from "react";

import { footprintPinNumbers, resolveLogicalPinNetId } from "../../shared/footprints/index.ts";
import type {
  ArtGeometry,
  ArtItem,
  BoardDocument,
  ComponentInstance,
  Point2D,
} from "../../types.ts";
import { Field, MpnField, PartIdentity, TextField, Toggle } from "../panels/InspectorPanel.tsx";
import { pinNames } from "../schematic/symbols.ts";
import { attempt, togglePan, useStudioStore } from "../store.ts";
import { manipulator, moveOps } from "../viewport/hit-test.ts";
import { assignNetOps, contextActions } from "./actions.ts";
import { KeyHint } from "./KeyHint.tsx";
import {
  commit,
  runAction,
  startHolePlacement,
  startLabelPlacement,
  startSlotPlacement,
  toggleDock,
} from "./shell-store.ts";
import {
  type AnchorSnap,
  SILKSCREEN_MARKS,
  type SilkscreenMarkKind,
  anchorSnapOffset,
  defaultMarkForPart,
  silkscreenMarkOps,
} from "./silkscreen-marks.ts";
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
function QuickBar() {
  return (
    <>
      <button type="button" className="key primary" onClick={() => toggleDock("parts")}>
        + Part <KeyHint command="tool.place" />
      </button>
      <button type="button" className="key" onClick={startHolePlacement}>
        + Hole
      </button>
      <button type="button" className="key" onClick={startSlotPlacement}>
        + Slot
      </button>
      <button type="button" className="key" onClick={startLabelPlacement}>
        + Label
      </button>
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
const OPEN_POPOVER = ".specs[open],.marks[open]";

function closeSiblingSpecs(panel: HTMLDetailsElement) {
  for (const other of panel.parentElement?.querySelectorAll<HTMLDetailsElement>(OPEN_POPOVER) ??
    []) {
    if (other !== panel) {
      other.open = false;
    }
  }
}
function focusSpecs(event: ToggleEvent<HTMLDetailsElement>) {
  const panel = event.currentTarget;
  if (!panel.open) {
    return;
  }
  closeSiblingSpecs(panel);
  if (panel.querySelector("fieldset:focus-within")) {
    return;
  }
  const input = panel.querySelector("input");
  input?.focus({ preventScroll: true });
  input?.select();
}
function orderedMarks(defaultKind: SilkscreenMarkKind) {
  return [
    ...SILKSCREEN_MARKS.filter((m) => m.kind === defaultKind),
    ...SILKSCREEN_MARKS.filter((m) => m.kind !== defaultKind),
  ];
}
function MarksPopover({ doc, part }: PartProps & DocProps) {
  const defaultKind = defaultMarkForPart(doc.footprints[part.footprintId], part);
  const pick = (kind: SilkscreenMarkKind, event: MouseEvent<HTMLButtonElement>) => {
    void attempt(() =>
      commit(silkscreenMarkOps(kind, { doc, recipe: "silkscreen", side: part.side, part })),
    );
    event.currentTarget.closest("details")?.removeAttribute("open");
  };
  return (
    <details
      className="marks"
      onToggle={(event) => event.currentTarget.open && closeSiblingSpecs(event.currentTarget)}
    >
      <summary title="Silkscreen marks">Marks</summary>
      <div className="pair glass marks-grid">
        {orderedMarks(defaultKind).map((mark) => (
          <button
            type="button"
            key={mark.kind}
            className={mark.kind === defaultKind ? "key primary" : "key"}
            onClick={(event) => pick(mark.kind, event)}
          >
            {mark.buttonLabel}
          </button>
        ))}
      </div>
    </details>
  );
}
interface ArtProps {
  art: ArtItem;
}
interface TextMarkFieldsProps extends ArtProps {
  g: Extract<ArtGeometry, { kind: "text" }>;
}
interface DialMarkFieldsProps extends ArtProps {
  g: Extract<ArtGeometry, { kind: "radial-ticks" }>;
}
interface RulerMarkFieldsProps extends ArtProps {
  g: Extract<ArtGeometry, { kind: "linear-ruler" }>;
}
function patchArt(art: ArtItem, geometry: ArtGeometry) {
  void attempt(() => commit([{ op: "update-art", id: art.id, patch: { geometry } }]));
}
function TextMarkFields({ art, g }: TextMarkFieldsProps) {
  return (
    <>
      <TextField label="Text" value={g.text} change={(text) => patchArt(art, { ...g, text })} />
      <Field
        label="Size mm"
        value={g.fontSizeMm}
        change={(fontSizeMm) => fontSizeMm > 0 && patchArt(art, { ...g, fontSizeMm })}
      />
      <Field label="Rot °" value={g.rotDeg} change={(rotDeg) => patchArt(art, { ...g, rotDeg })} />
      <Toggle
        label="Pill"
        value={Boolean(g.pill)}
        change={(pill) => patchArt(art, { ...g, pill })}
      />
    </>
  );
}
function DialMarkFields({ art, g }: DialMarkFieldsProps) {
  const span = g.outerRadiusMm - g.innerRadiusMm;
  return (
    <>
      <Field
        label="Ticks"
        value={g.count}
        change={(n) => n >= 2 && patchArt(art, { ...g, count: Math.round(n) })}
      />
      <Field
        label="Radius mm"
        value={g.innerRadiusMm}
        change={(r) => r > 0 && patchArt(art, { ...g, innerRadiusMm: r, outerRadiusMm: r + span })}
      />
      <Field
        label="Start °"
        value={g.startAngleDeg}
        change={(startAngleDeg) => patchArt(art, { ...g, startAngleDeg })}
      />
      <Field
        label="End °"
        value={g.endAngleDeg}
        change={(endAngleDeg) => patchArt(art, { ...g, endAngleDeg })}
      />
    </>
  );
}
function RulerMarkFields({ art, g }: RulerMarkFieldsProps) {
  return (
    <>
      <Field
        label="Length mm"
        value={g.lengthMm}
        change={(lengthMm) => lengthMm > 0 && patchArt(art, { ...g, lengthMm })}
      />
      <Field
        label="Ticks"
        value={g.count}
        change={(n) => n >= 2 && patchArt(art, { ...g, count: Math.round(n) })}
      />
      <Field label="Rot °" value={g.rotDeg} change={(rotDeg) => patchArt(art, { ...g, rotDeg })} />
    </>
  );
}
const ANCHOR_SNAPS: readonly { snap: AnchorSnap; label: string }[] = [
  { snap: "top", label: "Top" },
  { snap: "bottom", label: "Bottom" },
  { snap: "left", label: "Left" },
  { snap: "right", label: "Right" },
  { snap: "center", label: "Center" },
];
function patchArtItem(art: ArtItem, changes: Partial<ArtItem>) {
  void attempt(() => commit([{ op: "update-art", id: art.id, patch: changes }]));
}
function AnchoredPositionFields({ doc, art }: DocProps & ArtProps) {
  const offset = art.anchorOffset ?? { x: 0, y: 0 };
  const setOffset = (next: Point2D) => patchArtItem(art, { anchorOffset: next });
  return (
    <>
      <Field label="Offset X mm" value={offset.x} change={(x) => setOffset({ ...offset, x })} />
      <Field label="Offset Y mm" value={offset.y} change={(y) => setOffset({ ...offset, y })} />
      <div className="snap-row" aria-label="Snap around component">
        {ANCHOR_SNAPS.map(({ snap, label }) => (
          <button
            type="button"
            key={snap}
            className="key"
            onClick={() => setOffset(anchorSnapOffset(doc, art, snap))}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}
function FreePositionFields({ doc, art }: DocProps & ArtProps) {
  const handle = manipulator(doc, art.id, 10);
  if (!handle) {
    return null;
  }
  const move = (next: Point2D) => void attempt(() => commit(moveOps(doc, handle, next)));
  return (
    <>
      <Field label="X mm" value={handle.center.x} change={(x) => move({ ...handle.center, x })} />
      <Field label="Y mm" value={handle.center.y} change={(y) => move({ ...handle.center, y })} />
    </>
  );
}
function ArtSpecs({ doc, art }: DocProps & ArtProps) {
  const g = art.geometry;
  return (
    <details className="specs" onToggle={focusSpecs}>
      <summary title="Mark specs">Specs</summary>
      <fieldset className="pair glass" disabled={art.locked}>
        {art.anchorComponentId ? (
          <AnchoredPositionFields doc={doc} art={art} />
        ) : (
          <FreePositionFields doc={doc} art={art} />
        )}
        {g.kind === "text" && <TextMarkFields art={art} g={g} />}
        {g.kind === "radial-ticks" && <DialMarkFields art={art} g={g} />}
        {g.kind === "linear-ruler" && <RulerMarkFields art={art} g={g} />}
      </fieldset>
    </details>
  );
}
function ClearStalePins({ part, doc }: PartProps & DocProps) {
  const readOnly = useStudioStore((s) => s.project.readOnly);
  const fp = doc.footprints[part.footprintId];
  if (!fp) {
    return null;
  }
  const pins = new Set(footprintPinNumbers(fp));
  const assignments = Object.entries(part.pinNets);
  const valid = assignments.filter(([pin]) => pins.has(pin));
  if (valid.length === assignments.length) {
    return null;
  }
  return (
    <button
      type="button"
      disabled={readOnly}
      onClick={() => patch(part, { pinNets: Object.fromEntries(valid) })}
    >
      Clear stale pins
    </button>
  );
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
        <PartIdentity part={part} />
        <TextField
          label="LCSC"
          value={sourcing.lcsc ?? ""}
          change={(lcsc) => patch(part, { sourcing: { ...sourcing, lcsc } })}
        />
        <MpnField part={part} />
        <ClearStalePins part={part} doc={doc} />
      </fieldset>
    </details>
  );
}
interface PadProps extends DocProps, PartProps {
  pin: string;
}
function NetPicker({ doc, part, pin }: PadProps) {
  const assign = (name: string) => void attempt(() => commit(assignNetOps(doc, part, pin, name)));
  const fp = doc.footprints[part.footprintId];
  const current = (fp && resolveLogicalPinNetId(fp, part.pinNets, pin)) ?? part.pinNets[pin] ?? "";
  return (
    <>
      <label className="inline net" data-connected={Boolean(current)}>
        Net
        <select aria-label="Net" value={current} onChange={(e) => assign(e.target.value)}>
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
  const fp = doc.footprints[part.footprintId];
  const name = fp && pinNames(fp, part)?.get(pin);
  return (
    <>
      <b className="badge">
        {part.ref}.{pin}
        {name && ` · ${name}`}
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
interface TargetExtrasProps extends TargetProps {
  part?: ComponentInstance;
}
function TargetExtras({ doc, target, part }: TargetExtrasProps) {
  if (target.kind === "component" && part) {
    return (
      <>
        <MarksPopover doc={doc} part={part} />
        <Specs key={part.id} doc={doc} part={part} />
      </>
    );
  }
  const art = target.kind === "art" ? doc.art.find((a) => a.id === target.id) : undefined;
  return art ? <ArtSpecs key={art.id} doc={doc} art={art} /> : null;
}
function Body({ doc, target }: TargetProps) {
  if (target.kind === "none") {
    return <QuickBar />;
  }
  const part = doc.components.find((c) => c.id === target.id);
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
      <TargetExtras doc={doc} target={target} part={part} />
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
  const doc = useStudioStore((s) => s.project.document);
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
