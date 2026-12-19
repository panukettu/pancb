import { memo, useMemo, useState } from "react";

import {
  generateFootprint,
  type FootprintParams,
  type FootprintFamilyInfo,
  type ParamSpec,
} from "../../shared/footprints/index.ts";
import type { EmbeddedFootprint } from "../../types.ts";
import { FootprintPanel, Parameter } from "../panels/FootprintPanel.tsx";
import { message } from "../store.ts";
import {
  CONNECTOR_FILTERS,
  PART_GROUPS,
  type ConnectorFilter,
  partCatalog,
  partSpec,
  searchParts,
} from "./actions.ts";
import { Sheet } from "./Sheet.tsx";
import {
  cancelPlacement,
  shellState,
  startPlacement,
  updateShell,
  useShell,
} from "./shell-store.ts";
import type { PartCategory, ShellPartPlacement } from "./types.ts";
import { footprintThumbnail } from "./view-model.ts";

interface ThumbProps {
  footprint: EmbeddedFootprint;
}
export function FootprintThumb({ footprint }: ThumbProps) {
  const t = footprintThumbnail(footprint);
  const radius = Math.max(t.courtyard.width, t.courtyard.height) * 0.036;
  return (
    <svg className="thumb" viewBox={t.viewBox} aria-hidden="true">
      <rect className="courtyard" {...t.courtyard} />
      {t.pads.map((points, i) => (
        <polygon key={`${footprint.pads[i]?.number}-${i}`} points={points} />
      ))}
      {footprint.pads.map(
        (p, i) =>
          p.drillMm && <circle key={i} className="drill" cx={p.x} cy={-p.y} r={p.drillMm / 2} />,
      )}
      {t.pin1 && <circle className="pin1" cx={t.pin1.x} cy={t.pin1.y} r={radius} />}
    </svg>
  );
}
interface CardProps extends ThumbProps {
  label: string;
  params: Partial<FootprintParams>;
  armed?: boolean;
  category: PartCategory;
}
export function PartCard({ footprint, label, category, params, armed = false }: CardProps) {
  return (
    <button
      type="button"
      className="part-card"
      aria-pressed={armed}
      onClick={() => (armed ? cancelPlacement() : startPlacement(footprint, category, params))}
    >
      <FootprintThumb footprint={footprint} />
      <strong>{label}</strong>
      <small className="dock-spec">{partSpec(footprint)}</small>
      <span>{armed ? "Placing… · Cancel" : "Place on Board"}</span>
    </button>
  );
}

interface VariantProps extends ThumbProps {
  category: PartCategory;
  family: FootprintFamilyInfo;
  initial: Partial<FootprintParams>;
  placement?: ShellPartPlacement;
}
function variant({ family, footprint }: VariantProps, params: Partial<FootprintParams>) {
  try {
    return Object.keys(params).length ? generateFootprint(family.id, params) : footprint;
  } catch (error) {
    return message(error);
  }
}
function quickParam(spec: ParamSpec) {
  if (spec.kind === "enum") {
    return spec.options.length > 1;
  }
  return (
    spec.kind === "boolean" ||
    [
      "pins",
      "pinsPerRow",
      "pitch",
      "rows",
      "cols",
      "diameter",
      "count",
      "size",
      "pads",
      "shaftHeight",
    ].includes(spec.key)
  );
}
function useVariant(props: VariantProps) {
  const { placement, initial } = props;
  const [draft, setDraft] = useState(() => ({
    params: initial,
    footprint: placement?.footprint ?? variant(props, initial),
  }));
  const change = (next: Partial<FootprintParams>) => {
    const footprint = variant(props, next);
    setDraft({ params: next, footprint });
    if (placement && typeof footprint !== "string") {
      updateShell({ placement: { ...placement, footprint, params: next } });
    }
  };
  return { ...draft, change };
}
function Variant(props: VariantProps) {
  const { family, category, placement } = props;
  const { params, footprint: fp, change } = useVariant(props);
  return (
    <article aria-label={family.label} className="part">
      {typeof fp === "string" ? (
        <p className="error">
          {family.label} · {fp}
        </p>
      ) : (
        <PartCard
          footprint={fp}
          label={family.label}
          category={category}
          params={params}
          armed={Boolean(placement)}
        />
      )}
      <div className="part-options">
        {family.params.filter(quickParam).map((spec) => (
          <Parameter
            key={spec.key}
            spec={spec}
            value={params[spec.key] ?? spec.default}
            change={(v) => change({ ...params, [spec.key]: v })}
          />
        ))}
      </div>
    </article>
  );
}
const VariantCard = memo(Variant);

interface ChipProps<T extends string> {
  labels: readonly T[];
  active: T;
  choose: (label: T) => void;
}
function Chips<T extends string>({ labels, active, choose }: ChipProps<T>) {
  return (
    <div className="chips">
      {labels.map((c) => (
        <button
          type="button"
          key={c}
          className="chip"
          aria-pressed={c === active}
          onClick={() => choose(c)}
        >
          {c}
        </button>
      ))}
    </div>
  );
}
function Tools() {
  const [tools, setTools] = useState(false);
  return (
    <>
      <button type="button" className="key" aria-pressed={tools} onClick={() => setTools(!tools)}>
        Wizard · Editor · .kicad_mod
      </button>
      {tools && <FootprintPanel />}
    </>
  );
}

interface BrowserFilter {
  category: PartCategory;
  group: ConnectorFilter;
  query: string;
}
function Results({ category, group, query }: BrowserFilter) {
  const cards = partCatalog();
  const rawPlacement = useShell((s) => s.placement);
  const placement = rawPlacement?.kind === "part" ? rawPlacement : null;
  const matches = useMemo(
    () => searchParts(cards, category, group, query),
    [cards, category, group, query],
  );
  const active = matches.find((c) => c.family.id === placement?.footprint.family);
  return (
    <>
      {active && placement && (
        <VariantCard
          key={active.family.id}
          family={active.family}
          footprint={active.footprint}
          category={active.category}
          initial={placement.params}
          placement={placement}
        />
      )}
      {matches
        .filter((c) => c !== active)
        .map((c) => (
          <VariantCard
            key={`${c.family.id}-${JSON.stringify(c.params)}`}
            family={c.family}
            footprint={c.footprint}
            category={c.category}
            initial={c.params}
          />
        ))}
      {!matches.length && <p>No matches</p>}
    </>
  );
}
export function VisualPartsDock() {
  const [category, setCategory] = useState<PartCategory>(() => {
    const p = shellState().placement;
    return p?.kind === "part" ? p.category : "HMI & Synth";
  });
  const [group, setGroup] = useState<ConnectorFilter>("All");
  const [query, setQuery] = useState("");
  const choose = (c: PartCategory) => {
    setQuery("");
    setGroup("All");
    setCategory(c);
  };
  return (
    <Sheet title="Parts">
      <div className="dock-filters">
        <input
          type="search"
          aria-label="Search parts"
          placeholder="Search parts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Chips labels={PART_GROUPS} active={category} choose={choose} />
        {category === "Connectors" && (
          <Chips labels={CONNECTOR_FILTERS} active={group} choose={setGroup} />
        )}
      </div>
      <Results category={category} group={group} query={query} />
      <Tools />
    </Sheet>
  );
}
