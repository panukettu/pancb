import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";

import { studio, useStudioStore } from "../store.ts";
import { Discard } from "./Discard.tsx";
import { CloseIcon } from "./Sheet.tsx";
import { openStarter } from "./shell-store.ts";
import type { BoardPreview, FilterOption, TemplateFilter } from "./types.ts";
import { starterTemplateCards, type StarterTemplatePreview } from "./view-model.ts";

const FILTERS: FilterOption[] = [
  { id: "all", label: "All" },
  { id: "mcu", label: "MCU" },
  { id: "power", label: "Power" },
  { id: "proto", label: "Proto" },
];

function close() {
  document.querySelector<HTMLDialogElement>("dialog.templates")?.close();
  studio.update({ templatePicker: null });
}

interface ThumbProps {
  preview: BoardPreview;
  bodies: readonly string[];
}
function BoardThumbView({ preview, bodies }: ThumbProps) {
  return (
    <svg className="template-thumb" viewBox={preview.viewBox} aria-hidden="true">
      <polygon className="board" points={preview.outline} />
      {preview.tracks.map((t, i) => (
        <polyline key={`t${i}`} className="track" points={t.points} strokeWidth={t.widthMm} />
      ))}
      {bodies.map((points, i) => (
        <polygon className="component" key={i} points={points} />
      ))}
      {preview.pads.map((p, i) => (
        <circle key={`p${i}`} className="pad" cx={p.cx} cy={p.cy} r={p.r} strokeWidth={p.ring} />
      ))}
      {preview.holes.map((h, i) => (
        <circle key={`h${i}`} className="hole" cx={h.cx} cy={h.cy} r={h.r} />
      ))}
    </svg>
  );
}
const BoardThumb = memo(BoardThumbView);

interface FilterProps {
  filter: TemplateFilter;
  setFilter: (filter: TemplateFilter) => void;
}
function Filters({ filter, setFilter }: FilterProps) {
  return (
    <div className="chips">
      {FILTERS.map(({ id, label }) => (
        <button
          type="button"
          key={id}
          className="chip"
          aria-pressed={id === filter}
          onClick={() => setFilter(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

interface StarterProps {
  card: StarterTemplatePreview;
  active: boolean;
}
function StarterCardView({ card, active }: StarterProps) {
  return (
    <button
      type="button"
      className="template-card"
      aria-current={active}
      onClick={() => void openStarter(card.id)}
    >
      <BoardThumb preview={card.preview} bodies={card.bodies} />
      <b>
        {card.shortLabel}
        {active && <i>Current</i>}
      </b>
      <span className="template-specs">
        <small>{card.sizeLabel}</small>
        <small>{card.layers} layers</small>
        <small>
          {card.parts} {card.parts === 1 ? "part" : "parts"}
        </small>
      </span>
    </button>
  );
}
const StarterCard = memo(StarterCardView);

function Choices() {
  const choice = useStudioStore((s) => s.templatePicker);
  const doc = useStudioStore((s) => s.project.document);
  if (choice && choice !== "choose") {
    return (
      <div className="sheet-body">
        <Discard doc={doc} busy={false} begin={() => void openStarter(choice)} cancel={close} />
      </div>
    );
  }
  return <TemplateList />;
}

function TemplateList() {
  const activeName = useStudioStore((s) => s.project.document.meta.name);
  const [filter, setFilter] = useState<TemplateFilter>("all");
  const cards = starterTemplateCards();
  const visible = useMemo(
    () => cards.filter((c) => filter === "all" || c.category === filter || c.category === "all"),
    [cards, filter],
  );
  return (
    <>
      <Filters filter={filter} setFilter={setFilter} />
      <div className="template-grid">
        {visible.map((card) => (
          <StarterCard key={card.id} card={card} active={card.name === activeName} />
        ))}
      </div>
    </>
  );
}

export function TemplatePicker() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="templates" aria-label="Starter templates" onCancel={close}>
      <div className="sheet-head">
        <h2>Templates</h2>
        <button
          type="button"
          className="icon"
          title="Close · Esc"
          aria-label="Close templates"
          onClick={close}
        >
          <CloseIcon />
        </button>
      </div>
      <Choices />
    </dialog>
  );
}
