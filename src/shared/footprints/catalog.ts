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

export function contactPitch(fp: EmbeddedFootprint) {
  const pitch = /_P(?<mm>\d+(?:\.\d+)?)mm/u.exec(fp.name)?.groups?.["mm"];
  if (pitch) {
    return Number(pitch);
  }
  if (!["usb-c", "micro-usb", "amass-xt30u"].includes(fp.family)) {
    return undefined;
  }
  const contacts = fp.pads.filter((p) => p.number && p.number !== "S1");
  const gaps = contacts.slice(1).map((p, i) => Math.abs(p.x - (contacts[i]?.x ?? p.x)));
  const steps = gaps.filter((gap) => gap > 0).toSorted((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)];
}

export function pinCount(fp: EmbeddedFootprint) {
  const pins = /(?:_|-)(?<pins>\d+)(?:P_|-1EP)/u.exec(fp.name)?.groups?.["pins"];
  if (pins) {
    return Number(pins);
  }
  const contacts = fp.pads.filter(
    (p) => p.number && p.number !== "MP" && !(fp.family.includes("usb") && p.number === "S1"),
  );
  return new Set(contacts.map((p) => p.number)).size;
}

function supports(spec: ParamSpec, value: number) {
  if (spec.kind === "enum") {
    return spec.options.some((option) => Number(option) === value);
  }
  return (
    spec.kind === "number" &&
    value >= spec.min &&
    value <= spec.max &&
    (spec.multipleOf === undefined || value % spec.multipleOf === 0)
  );
}

function pinVariant(family: FootprintFamilyInfo, count: number) {
  const pins = family.params.find((s) => s.key === "pins" || s.key === "pinsPerRow");
  if (!pins) {
    return undefined;
  }
  if (supports(pins, count)) {
    return { [pins.key]: pins.kind === "enum" ? String(count) : count };
  }
  if (pins.key === "pinsPerRow" && supports(pins, count / 2)) {
    return { rows: 2, pinsPerRow: count / 2 };
  }
  return undefined;
}

const defaults = new Map<string, EmbeddedFootprint>();

export function defaultFootprint(family: FootprintFamilyInfo) {
  let fp = defaults.get(family.id);
  if (!fp) {
    fp = generateFootprint(family.id);
    defaults.set(family.id, fp);
  }
  return fp;
}

function pitchVariant(family: FootprintFamily, mm: number) {
  const pitch = family.params.find((spec) => spec.key === "pitch");
  if (pitch?.kind === "enum") {
    const option = pitch.options.find((p) => Number(p) === mm);
    return option ? { pitch: option } : undefined;
  }
  if (pitch?.kind === "number" && supports(pitch, mm)) {
    return { pitch: mm };
  }
  return contactPitch(defaultFootprint(family)) === mm ? {} : undefined;
}

function compact(text: string) {
  return text.replaceAll(/[-\s]/gu, "");
}

const entries = FAMILIES.map((family) => ({
  family,
  text: [family.id, family.label, family.mount, ...family.keywords].join(" ").toLowerCase(),
  options: family.params
    .filter((spec): spec is EnumParam => spec.kind === "enum" && spec.key !== "density")
    .flatMap(({ key, options }) =>
      options.map((value) => ({ key, value, token: compact(value.toLowerCase()) })),
    ),
}));

type SearchEntry = (typeof entries)[number];

const packageNames = new Map(
  entries.flatMap(({ options }) =>
    options
      .filter((option) => option.key === "package")
      .map(({ token, value }) => [token, value.toLowerCase()] as const),
  ),
);
const sizes = new Set(
  entries.flatMap(({ options }) =>
    options
      .filter(({ key, value }) => key === "size" && /^\d{4,5}$/u.test(value))
      .map(({ value }) => value),
  ),
);

export function isPackageVariant(word: string) {
  return sizes.has(word) || packageNames.has(compact(word));
}

const pinFamilies = new Set(
  FAMILIES.filter(
    (family) =>
      family.group !== "connectors" &&
      family.params.some((spec) => spec.key === "pins" && spec.kind === "number"),
  ).map((family) => family.id),
);

function numberedPackage(word: string) {
  return /^(?<id>[a-z]+)(?<count>\d+)(?:p|pin)?$/u.exec(compact(word))?.groups;
}

function packageName(word: string) {
  const numbered = numberedPackage(word);
  if (numbered?.["id"] && pinFamilies.has(numbered["id"])) {
    return `${numbered["id"]}-${numbered["count"]}`;
  }
  return packageNames.get(compact(word));
}

function packageQuery(query: string) {
  const phrase = query
    .trim()
    .toLowerCase()
    .replace(/(?<![.\d])(?<count>\d+)\s*-?pins?\b/gu, "$<count>-pin")
    .replace(/\bdo[-\s]?(?<outline>\d+[a-z]*)\b/gu, "do-$<outline>");
  const tokens: string[] = [];
  for (const word of phrase.split(/\s+/u)) {
    const previous = tokens.at(-1);
    const joined =
      previous &&
      (pinFamilies.has(previous)
        ? packageName(previous + word)
        : packageNames.get(compact(previous + word)));
    if (joined) {
      tokens.pop();
    }
    tokens.push(joined ?? packageName(word) ?? word);
  }
  return tokens.join(" ");
}

function matchToken(
  { family, text, options }: SearchEntry,
  word: string,
): Partial<FootprintParams> | undefined {
  const token = compact(word);
  const option = options.find((o) => o.token === token);
  if (option) {
    return { [option.key]: option.value };
  }
  if (/^\d+p$/u.test(word)) {
    const pins = Number(word.slice(0, -1));
    return (
      pinVariant(family, pins) ?? (pinCount(defaultFootprint(family)) === pins ? {} : undefined)
    );
  }
  if (/^\d+(?:\.\d+(?:mm)?|mm)$/u.test(word)) {
    return pitchVariant(family, Number(word.replace("mm", ""))) ?? textMatch(text, word);
  }
  return textMatch(text, word);
}

function textMatch(text: string, word: string) {
  // DO outlines require package dimensions the generic axial defaults cannot supply.
  return text.includes(word) && !/^do-\d/u.test(word) ? {} : undefined;
}

function matchWords(entry: SearchEntry, phrase: string) {
  const params: Partial<FootprintParams> = {};
  for (const word of phrase.split(/\s+/u)) {
    const numbered = numberedPackage(word);
    const match: Partial<FootprintParams> | undefined =
      numbered?.["id"] === entry.family.id
        ? pinVariant(entry.family, Number(numbered["count"]))
        : matchToken(entry, word);
    if (
      !match ||
      Object.keys(match).some((key) => params[key] !== undefined && params[key] !== match[key])
    ) {
      return undefined;
    }
    Object.assign(params, match);
  }
  return params;
}

function familyHit(entry: SearchEntry, phrase: string): FootprintSearchHit | undefined {
  const { family } = entry;
  const { id: familyId, label } = family;
  const token = compact(phrase);
  const option = entry.options.find((o) => o.token === token);
  if (option) {
    return {
      familyId,
      label: `${label} ${option.value}`,
      params: { [option.key]: option.value },
      score: 3,
    };
  }
  const numbered = numberedPackage(token);
  if (numbered?.["id"] === familyId && family.params.some((s) => s.key === "pins")) {
    const pins = pinVariant(family, Number(numbered["count"]));
    return pins && { familyId, label: `${label}-${numbered["count"]}`, params: pins, score: 3 };
  }
  return matchFamily(entry, phrase);
}

function matchFamily(entry: SearchEntry, phrase: string) {
  const { id: familyId, label } = entry.family;
  const params = matchWords(entry, phrase);
  if (!params) {
    return undefined;
  }
  const values = Object.values(params);
  const words = phrase.split(" ");
  const familyPitch =
    words.length === 2 && words.includes(familyId) && params["pitch"] !== undefined;
  const score = phrase === familyId || familyPitch ? 3 : Number(values.length > 0) + 1;
  return { familyId, label: [label, ...values].join(" "), params, score };
}

export function searchPackages(query: string) {
  const phrase = packageQuery(query);
  const familyQuery = phrase.replace(/(?<count>\d+)-pin\b/gu, "$<count>p");
  const hits = entries
    .map((entry) => familyHit(entry, familyQuery))
    .filter((hit) => hit !== undefined)
    .toSorted((a, b) => b.score - a.score);
  return { phrase, hits };
}

export function searchFootprints(query: string): FootprintSearchHit[] {
  return searchPackages(query).hits;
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
