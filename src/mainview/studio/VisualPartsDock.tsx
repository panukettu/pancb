import { memo, useState } from "react";

import type {
  FootprintParams,
  FootprintFamilyInfo,
  ParamSpec,
} from "../../shared/footprints/index.ts";
import { availableParams } from "../../shared/parts.ts";
import type { DeviceDefinition, EmbeddedFootprint } from "../../types.ts";
import { partPreview } from "../device-placement.ts";
import { FootprintPanel, Parameter } from "../panels/FootprintPanel.tsx";
import {
  CONNECTOR_FILTERS,
  PART_GROUPS,
  DEVICE_FILTERS,
  type PartFilter,
  type BrowserCategory,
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
  device?: DeviceDefinition;
  label: string;
  params: Partial<FootprintParams>;
  armed?: boolean;
  category: PartCategory;
}
function PackageSpec({
  params,
  device,
  footprint,
}: Pick<CardProps, "params" | "device" | "footprint">) {
  const variant = params["package"] ?? params["size"] ?? device?.packageName;
  return (
    <small className="dock-spec">
      {device && (
        <>
          {device.source.manufacturer ?? "Board map"}
          <br />
        </>
      )}
      {typeof variant === "string" && `${variant} · `}
      {partSpec(footprint)}
    </small>
  );
}

export function PartCard({ footprint, label, category, params, device, armed = false }: CardProps) {
  return (
    <button
      type="button"
      className="part-card"
      aria-pressed={armed}
      onClick={() =>
        armed ? cancelPlacement() : startPlacement(footprint, category, params, device?.id)
      }
    >
      <FootprintThumb footprint={footprint} />
      <div>
        <strong>{label}</strong>
        {device && <small className="part-description">{device.description}</small>}
      </div>
      <PackageSpec params={params} device={device} footprint={footprint} />
      <span>{armed ? "Placing… · Cancel" : "Place on Board"}</span>
    </button>
  );
}

interface VariantProps {
  device?: DeviceDefinition;
  category: PartCategory;
  family: FootprintFamilyInfo;
  initial: Partial<FootprintParams>;
  placement?: ShellPartPlacement;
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
    footprint: placement?.footprint ?? partPreview(props, initial),
  }));
  const change = (next: Partial<FootprintParams>) => {
    const footprint = partPreview(props, next);
    setDraft({ params: next, footprint });
    if (placement && typeof footprint !== "string") {
      updateShell({ placement: { ...placement, footprint, params: next } });
    }
  };
  return { ...draft, change };
}
function Variant(props: VariantProps) {
  const { family, category, placement, device } = props;
  const label = device?.source.mpn ?? device?.name ?? family.label;
  const { params, footprint: fp, change } = useVariant(props);
  return (
    <article aria-label={label} className="part">
      {typeof fp === "string" ? (
        <p className="error">
          {label} · {fp}
        </p>
      ) : (
        <PartCard
          footprint={fp}
          label={label}
          device={device}
          category={category}
          params={params}
          armed={Boolean(placement)}
        />
      )}
      <div className="part-options">
        {availableParams(family, device)
          .filter(quickParam)
          .map((spec) => (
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
  category: BrowserCategory;
  group: PartFilter;
  query: string;
}
function browse(filter: BrowserFilter) {
  const { category, group, query } = filter;
  const rawPlacement = shellState().placement;
  const placement = rawPlacement?.kind === "part" ? rawPlacement : null;
  const matches = searchParts(category, group, query);
  const active = matches.find(
    (c) =>
      c.family.id === placement?.footprint.family &&
      c.device?.id === placement.deviceId &&
      Object.entries(c.params).every(([key, value]) => placement.params[key] === value),
  );
  const ordered =
    active && !query.trim() ? [active, ...matches.filter((c) => c !== active)] : matches;
  return { filter, ordered, active };
}

function Results({ ordered, active }: ReturnType<typeof browse>) {
  const placement = useShell((s) => (s.placement?.kind === "part" ? s.placement : undefined));
  return (
    <>
      {ordered.map((card) => {
        const armed = card === active ? placement : undefined;
        const id = card.device?.id ?? card.family.id;
        return (
          <VariantCard
            key={armed ? id : `${id}-${JSON.stringify(card.params)}`}
            family={card.family}
            category={card.category}
            device={card.device}
            initial={armed?.params ?? card.params}
            placement={armed}
          />
        );
      })}
      {!ordered.length && <p>No matches</p>}
    </>
  );
}
function initialCategory(): BrowserCategory {
  const p = shellState().placement;
  if (p?.kind !== "part") {
    return "HMI & Synth";
  }
  return p.deviceId ? "Devices" : p.category;
}

interface FilterProps extends BrowserFilter {
  change: (filter: BrowserFilter) => void;
}

function Filters({ category, group, query, change }: FilterProps) {
  const choose = (next: BrowserCategory) => change({ category: next, group: "All", query: "" });
  const setGroup = (next: PartFilter) => change({ category, group: next, query: "" });
  return (
    <div className="dock-filters">
      <div className="part-search">
        <input
          type="search"
          aria-label="Search parts"
          placeholder="Search parts"
          value={query}
          onChange={(e) => change({ category, group, query: e.target.value })}
        />
        <button
          type="button"
          className="chip"
          aria-pressed={category === "Devices"}
          onClick={() => choose("Devices")}
        >
          Devices
        </button>
      </div>
      <Chips labels={PART_GROUPS} active={category} choose={choose} />
      {category === "Devices" && <Chips labels={DEVICE_FILTERS} active={group} choose={setGroup} />}
      {category === "Connectors" && (
        <Chips labels={CONNECTOR_FILTERS} active={group} choose={setGroup} />
      )}
    </div>
  );
}

export function VisualPartsDock() {
  const [results, setResults] = useState(() =>
    browse({
      category: initialCategory(),
      group: "All",
      query: "",
    }),
  );
  return (
    <Sheet title="Parts">
      <Filters {...results.filter} change={(next) => setResults(browse(next))} />
      <Results {...results} />
      <Tools />
    </Sheet>
  );
}
