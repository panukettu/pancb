import { memo, useMemo, useState } from "react";

import { exportSpecctraDsn, fillAllZones, importSpecctraSes } from "../../shared/routing/index.ts";
import type { BoardDocument, BoardOp, CopperLayer, Point2D } from "../../types.ts";
import {
  activeDocument,
  attempt,
  download,
  studio,
  useStudioStore,
  visibleSelection,
} from "../store.ts";
import { boardIndex } from "../viewport/hit-test.ts";
import { Sheet } from "./Sheet.tsx";
import { commit, updateShell, useShell } from "./shell-store.ts";
import { boardSizeLabel } from "./view-model.ts";

const LAYERS: CopperLayer[] = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"];

function select(id: string, focus: Point2D | null) {
  studio.update({ selection: [id], focus });
}
interface DocProps {
  doc: BoardDocument;
}
function LayersView({ doc }: DocProps) {
  const activeLayer = useStudioStore((s) => s.activeLayer);
  const copper = LAYERS.filter((l) => doc.stackup.layers === 4 || !l.startsWith("In"));
  return (
    <div className="chips">
      {copper.map((l) => (
        <button
          type="button"
          key={l}
          className="chip"
          aria-pressed={l === activeLayer}
          onClick={() => studio.update({ activeLayer: l })}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
const Layers = memo(LayersView);
async function loadSes(file: File) {
  commit(importSpecctraSes(studio.doc, await file.text()));
}
function pour() {
  commit(fillAllZones(studio.doc).routes.zones.map((zone) => ({ op: "upsert-zone", zone })));
}
function Routing() {
  return (
    <div className="chips">
      <button type="button" className="key" onClick={() => void attempt(pour)}>
        Fill Copper Pour
      </button>
      <button
        type="button"
        className="key"
        onClick={() => void attempt(() => download("board.dsn", exportSpecctraDsn(studio.doc)))}
      >
        Export .dsn
      </button>
      <label className="key file">
        Import .ses
        <input
          type="file"
          accept=".ses"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.currentTarget.value = "";
            if (file) {
              void attempt(async () => loadSes(file));
            }
          }}
        />
      </label>
    </div>
  );
}
function NetToolsView() {
  const airwires = useShell((s) => s.showAirwires);
  return (
    <>
      <button
        type="button"
        className="key"
        aria-pressed={airwires}
        onClick={() => updateShell({ showAirwires: !airwires })}
      >
        Airwires
      </button>
      <Routing />
    </>
  );
}
const NetTools = memo(NetToolsView);

const FILTERS = ["All", "Parts", "Nets", "Art", "Mech"] as const;
type Filter = (typeof FILTERS)[number];
interface Item {
  id: string;
  label: string;
  meta: string;
  nets?: string;
  side?: string;
  locked?: boolean;
  lock?: BoardOp;
  flip?: BoardOp;
}
interface Group {
  kind: Exclude<Filter, "All">;
  title: string;
  items: Item[];
}

function mechanical({ board }: BoardDocument): Item[] {
  return [
    ...board.mountingHoles.map((h) => ({
      id: h.id,
      label: `${h.id} · Hole ⌀${h.drillMm}`,
      meta: h.plated ? "PTH" : "NPTH",
    })),
    ...board.slots.map((s) => ({
      id: s.id,
      label: `Slot ${s.widthMm} mm`,
      meta: s.plated ? "PTH" : "NPTH",
    })),
    ...board.cutouts.map((_, i) => ({ id: String(i), label: `Cutout ${i + 1}`, meta: "" })),
  ];
}

function parts(doc: BoardDocument): Item[] {
  const names = new Map(doc.nets.map((n) => [n.id, n.name]));
  return doc.components.map((p) => ({
    id: p.id,
    label: p.ref,
    meta: p.value,
    side: p.side === "top" ? "TOP" : "BOT",
    nets: [...new Set(Object.values(p.pinNets).map((id) => names.get(id)))]
      .filter(Boolean)
      .join(" · "),
    locked: p.locked,
    lock: { op: "update-component", id: p.id, patch: { locked: !p.locked } },
    flip: {
      op: "update-component",
      id: p.id,
      patch: { side: p.side === "top" ? "bottom" : "top" },
    },
  }));
}
function nets(doc: BoardDocument): Item[] {
  const counts = new Map<string, number>();
  for (const part of doc.components) {
    for (const id of Object.values(part.pinNets)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return doc.nets.map((n) => ({
    id: n.id,
    label: n.name,
    meta: `${counts.get(n.id) ?? 0} pins · ${n.netClass}`,
  }));
}
function artwork(doc: BoardDocument): Item[] {
  return doc.art.map((a) => ({
    id: a.id,
    label: a.name ?? (a.geometry.kind === "text" ? a.geometry.text : a.geometry.kind),
    meta: a.finishRecipe,
    locked: a.locked,
    lock: { op: "update-art", id: a.id, patch: { locked: !a.locked } },
  }));
}
function groups(doc: BoardDocument): Group[] {
  return [
    { kind: "Mech", title: "Board Outline & Holes", items: mechanical(doc) },
    { kind: "Parts", title: "Components", items: parts(doc) },
    { kind: "Nets", title: "Nets & Airwires", items: nets(doc) },
    { kind: "Art", title: "Artwork", items: artwork(doc) },
  ];
}
function focus(item: Item, kind: Filter) {
  const hit = boardIndex(activeDocument(studio.getState())).items.find((p) =>
    kind === "Nets" ? p.netId === item.id : p.id === item.id,
  );
  if (!hit) {
    select(item.id, null);
    return;
  }
  const { minX, minY, maxX, maxY } = hit.bounds;
  select(item.id, hit.center ?? { x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
}

function edit(op: BoardOp) {
  void attempt(() => commit([op]));
}
interface RowProps {
  item: Item;
  kind: Filter;
  selected: boolean;
}
function Lock({ item }: Pick<RowProps, "item">) {
  const { lock, locked, label } = item;
  if (!lock) {
    return null;
  }
  return (
    <button
      type="button"
      className="lock"
      aria-label={locked ? `Unlock ${label}` : `Lock ${label}`}
      aria-pressed={Boolean(locked)}
      onClick={() => edit(lock)}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <rect x="3" y="7" width="10" height="8" rx="2" />
        <path d={locked ? "M5 7V4a3 3 0 0 1 6 0v3" : "M5 7V4a3 3 0 0 1 6 0"} />
      </svg>
    </button>
  );
}
function ItemRowView({ item, kind, selected }: RowProps) {
  const { label, meta, locked, side, nets: connections, flip } = item;
  return (
    <div className="row item-row">
      <button
        type="button"
        className="item"
        aria-pressed={selected}
        title={`Focus ${label} · ${meta}`}
        onClick={() => focus(item, kind)}
      >
        <b>{label}</b>
        <small>{meta}</small>
        {connections && <small title={connections}>{connections}</small>}
      </button>
      {flip && (
        <button
          type="button"
          className="badge"
          aria-label={`Flip ${label}`}
          disabled={locked}
          onClick={() => edit(flip)}
        >
          {side}
        </button>
      )}
      <Lock item={item} />
    </div>
  );
}
const ItemRow = memo(ItemRowView);

interface SectionProps extends Group {
  selectedIds: ReadonlySet<string>;
  sizeLabel: string;
}
function SectionView({ title, kind, items, selectedIds, sizeLabel }: SectionProps) {
  return (
    <details className="item-section" open>
      <summary>
        {title}
        <small>{items.length}</small>
        {kind === "Mech" && <small>{sizeLabel}</small>}
      </summary>
      {kind === "Nets" && <NetTools />}
      {items.map((item) => (
        <ItemRow key={item.id} kind={kind} item={item} selected={selectedIds.has(item.id)} />
      ))}
    </details>
  );
}
const Section = memo(SectionView);
function visible(groupsList: Group[], filter: Filter, query: string) {
  const term = query.trim().toLowerCase();
  return groupsList
    .filter((g) => filter === "All" || g.kind === filter)
    .map((g) => ({
      ...g,
      items: g.items.filter((i) =>
        [i.label, i.meta, i.nets, i.side, i.id].join(" ").toLowerCase().includes(term),
      ),
    }))
    .filter((g) => !term || g.items.length);
}
interface FilterProps {
  filter: Filter;
  setFilter: (value: Filter) => void;
}
function Filters({ filter, setFilter }: FilterProps) {
  return (
    <div className="chips">
      {FILTERS.map((f) => (
        <button
          type="button"
          className="chip"
          key={f}
          aria-pressed={filter === f}
          onClick={() => setFilter(f)}
        >
          {f}
        </button>
      ))}
    </div>
  );
}
export function ItemsDock() {
  const doc = useStudioStore(activeDocument);
  const selection = useStudioStore((s) => visibleSelection(s).selection);
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");
  const catalog = useMemo(() => groups(doc), [doc]);
  const sections = useMemo(() => visible(catalog, filter, query), [catalog, filter, query]);
  const selectedIds = useMemo(() => new Set(selection), [selection]);
  const sizeLabel = useMemo(() => boardSizeLabel(doc), [doc]);
  return (
    <Sheet title="Items">
      <div className="dock-filters">
        <input
          type="search"
          aria-label="Filter items"
          placeholder="Filter items"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Filters filter={filter} setFilter={setFilter} />
      </div>
      <Layers doc={doc} />
      {sections.map((g) => (
        <Section key={g.kind} {...g} selectedIds={selectedIds} sizeLabel={sizeLabel} />
      ))}
      {!sections.length && <p>No matches</p>}
    </Sheet>
  );
}
