import type { EmbeddedFootprint } from "../../types.ts";
import { CONNECTOR_FAMILIES } from "./connectors.ts";
import { DISCRETE_FAMILIES } from "./discretes.ts";
import { HMI_FAMILIES } from "./hmi.ts";
import { IC_FAMILIES } from "./ics.ts";
import {
  type EnumParam,
  type FootprintFamily,
  type FootprintParams,
  type ParamSpec,
  resolveParams,
} from "./ipc7351.ts";
import { MECHANICAL_FAMILIES } from "./mechanical.ts";
import { PASSIVE_FAMILIES } from "./passives.ts";

const FAMILIES: FootprintFamily[] = [
  ...PASSIVE_FAMILIES,
  ...DISCRETE_FAMILIES,
  ...IC_FAMILIES,
  ...CONNECTOR_FAMILIES,
  ...HMI_FAMILIES,
  ...MECHANICAL_FAMILIES,
];

export type FootprintFamilyInfo = Omit<FootprintFamily, "generate">;

export function listFootprintFamilies(): FootprintFamilyInfo[] {
  return FAMILIES.map(({ id, label, group, mount, keywords, params }) => ({
    id,
    label,
    group,
    mount,
    keywords,
    params,
  }));
}

export interface FootprintSearchHit {
  familyId: string;
  label: string;
  params: Partial<FootprintParams>;
  score: number;
}

interface SearchEntry {
  hit: Omit<FootprintSearchHit, "score">;
  text: string;
  option?: string;
}

const isVariant = (spec: ParamSpec): spec is EnumParam =>
  spec.kind === "enum" && spec.key !== "density";

function familyEntries(family: FootprintFamily): SearchEntry[] {
  const base = { familyId: family.id, label: family.label, params: {} };
  const text = [family.id, family.label, ...family.keywords].join(" ").toLowerCase();
  const variants = family.params.filter(isVariant).flatMap((spec) =>
    spec.options.map((option) => ({
      hit: { ...base, label: `${family.label} ${option}`, params: { [spec.key]: option } },
      text: `${text} ${option.toLowerCase()}`,
      option: option.toLowerCase(),
    })),
  );
  return [{ hit: base, text }, ...variants];
}

const ENTRIES = FAMILIES.flatMap(familyEntries);

function scoreOf(entry: SearchEntry, tokens: string[], phrase: string): number {
  if (!tokens.every((token) => entry.text.includes(token))) {
    return 0;
  }
  if (entry.option === phrase) {
    return 3;
  }
  return entry.option !== undefined && tokens.some((token) => entry.option?.includes(token))
    ? 2
    : 1;
}

/** Ranks families and their package variants (enum options) against a free-text query. */
export function searchFootprints(query: string): FootprintSearchHit[] {
  const phrase = query.trim().toLowerCase();
  const tokens = phrase.split(/\s+/).filter((token) => token.length > 0);
  return ENTRIES.map((entry) => ({ ...entry.hit, score: scoreOf(entry, tokens, phrase) }))
    .filter((hit) => hit.score > 0 && (tokens.length > 0 || Object.keys(hit.params).length === 0))
    .toSorted((a, b) => b.score - a.score);
}

/** Generates an unverified parametric footprint after validating params against the family spec. */
export function generateFootprint(
  familyId: string,
  params: Partial<FootprintParams> = {},
): EmbeddedFootprint {
  const family = FAMILIES.find((candidate) => candidate.id === familyId);
  if (!family) {
    throw new Error(`unknown footprint family ${familyId}`);
  }
  return family.generate(resolveParams(family.params, params));
}
