import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { FAB_PROFILES } from "../../shared/drc/index.ts";
import { STARTER_TEMPLATES } from "../../shared/model/index.ts";
import { rpc } from "../rpc.ts";
import { panels, studio } from "../store.ts";
import { KeyHint } from "../studio/KeyHint.tsx";
import { openStarter, runCommand } from "../studio/shell-store.ts";

interface Command {
  label: string;
  id?: string;
  run: () => void;
}
const labels: Record<string, string> = {
  "settings.open": "Settings",
  "guides.open": "Guides",
  "tool.place": "Place footprint",
  "tool.select": "Select",
  "view.toggle3d": "Toggle 3D",
  "view.zoomFit": "Zoom to fit",
  "view.photoMode": "Photo preview",
  "view.parts": "Toggle 3D parts",
  "component.rotate": "Rotate component",
  "component.flip": "Flip component",
  "edit.undo": "Undo",
  "edit.redo": "Redo",
  "file.save": "Save board",
  "drc.run": "Run DRC",
  "export.step": "Export STEP AP214",
  "export.fab": "Export fabrication ZIP",
  "pan.toggle": "Toggle Pan AI",
  "templates.open": "Browse templates",
};
const templates: Command[] = [
  ...STARTER_TEMPLATES.map(({ id, name }) => ({
    label: `Template: ${name}`,
    run: () => void openStarter(id),
  })),
  { label: "Template: Blank Board", run: () => void openStarter("empty") },
];
function actions(): Command[] {
  const files = rpc ? { "file.new": "New project", "file.open": "Open project" } : {};
  return [
    ...Object.entries({ ...labels, ...files }).map(([id, label]) => ({
      label,
      id,
      run: () => runCommand(id),
    })),
    ...templates,
    { label: "View · Gerber", run: () => studio.setView("gerber") },
    ...panels
      .filter((p) => p !== "inspector")
      .map((p) => ({ label: `Panel · ${p}`, run: () => studio.showPanel(p) })),
    ...Object.values(FAB_PROFILES).map((p) => ({
      label: `Fab profile · ${p.profileId}`,
      run: () => studio.profile(p.profileId),
    })),
  ];
}
function matches(label: string, query: string) {
  const text = label.toLowerCase();
  let cursor = 0;
  for (const char of query.toLowerCase().trim()) {
    const index = text.indexOf(char, cursor);
    if (index === -1) {
      return false;
    }
    cursor = index + 1;
  }
  return true;
}
function close() {
  document.querySelector<HTMLDialogElement>("dialog.command-palette")?.close();
  studio.update({ paletteOpen: false });
}
function run(action: Command) {
  close();
  action.run();
}
function navigate(e: KeyboardEvent, list: Command[], index: number, select: (i: number) => void) {
  if (e.nativeEvent.isComposing) {
    return;
  }
  const current = list[index];
  if (e.key === "Enter" && current) {
    e.preventDefault();
    run(current);
  }
  if (list.length && ["ArrowUp", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    select((index + list.length + (e.key === "ArrowUp" ? -1 : 1)) % list.length);
  }
}
function useDialog(index: number, query: string) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [index, query]);
  return dialog;
}
export function CommandPalette() {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const allActions = useMemo(() => actions(), []);
  const list = useMemo(
    () => allActions.filter((item) => matches(item.label, query)),
    [allActions, query],
  );
  const dialog = useDialog(index, query);
  return (
    <dialog className="command-palette" ref={dialog} onCancel={close} aria-label="Command palette">
      <div className="row">
        <input
          role="combobox"
          aria-label="Search commands"
          aria-expanded
          aria-controls="commands"
          aria-autocomplete="list"
          aria-activedescendant={list.length ? `command-${index}` : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => navigate(e, list, index, setIndex)}
          placeholder="Search commands"
        />
        <button type="button" onClick={close}>
          Esc
        </button>
      </div>
      <Results list={list} index={index} />
    </dialog>
  );
}
interface ResultsProps {
  list: Command[];
  index: number;
}
function Results({ list, index }: ResultsProps) {
  return (
    <div className="menu" id="commands" role="listbox" aria-label="Commands">
      {list.map((action, i) => (
        <button
          type="button"
          key={action.label}
          role="option"
          id={`command-${i}`}
          tabIndex={-1}
          aria-selected={i === index}
          onClick={() => run(action)}
        >
          {action.label}
          {action.id && <KeyHint command={action.id} />}
        </button>
      ))}
      {!list.length && <p>No commands</p>}
    </div>
  );
}
