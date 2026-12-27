import type { BoardDocument, BoardOp, DeviceDefinition, EmbeddedFootprint } from "../types.ts";
import {
  isPackageVariant,
  listFootprintFamilies,
  searchPackages,
  type FootprintFamilyInfo,
} from "./footprints/catalog.ts";
import { listDevices, searchDevices } from "./footprints/devices.ts";
import type { FamilyGroup, FootprintParams } from "./footprints/ipc7351.ts";
import type { DevicePlacementResult } from "./model/placement.ts";
import { sameBoardItem } from "./model/schema.ts";

export const partFamilies: ReadonlyMap<string, FootprintFamilyInfo> = new Map(
  listFootprintFamilies().map((f) => [f.id, f]),
);

const familyPrefixes: Record<string, string> = {
  "chip-array": "RN",
  tantalum: "C",
  "smd-electrolytic": "C",
  "radial-cap": "C",
  "molded-inductor": "L",
  "smd-led": "D",
  "tht-led": "D",
  diode: "D",
  "to-tht": "Q",
  "power-tab": "Q",
  ec11: "ENC",
  potentiometer: "RV",
  fader: "RV",
  display: "DS",
  crystal: "Y",
  "cr2032-holder": "BT",
  "battery-holder": "BT",
  "mems-mic": "MK",
  fiducial: "FID",
  "test-point": "TP",
  "solder-jumper": "JP",
  "edge-finger": "J",
  "touch-pad": "TP",
};

const groupPrefixes: Record<FamilyGroup, string> = {
  "leaded-ics": "U",
  arrays: "U",
  discretes: "U",
  connectors: "J",
  "smd-passives": "R",
  "tht-passives": "R",
  hmi: "SW",
  mechanical: "H",
};

export function rawPartPrefix(fp: EmbeddedFootprint, fallbackGroup?: FamilyGroup) {
  if (fp.family === "sot" && fp.pads.length === 3) {
    return "Q";
  }
  const group = partFamilies.get(fp.family)?.group ?? fallbackGroup;
  return familyPrefixes[fp.family] ?? (group ? groupPrefixes[group] : "U");
}

export interface CatalogMatch {
  family: FootprintFamilyInfo;
  device?: DeviceDefinition;
  label: string;
  params: Partial<FootprintParams>;
}

function familyInfo(id: string) {
  const family = partFamilies.get(id);
  if (!family) {
    throw new Error(`Unknown footprint family ${id}`);
  }
  return family;
}

export function availableParams(family: FootprintFamilyInfo, device?: DeviceDefinition) {
  return family.params.filter(
    (spec) => !device || !Object.hasOwn(device.footprintParams, spec.key),
  );
}

function deviceMatch(device: DeviceDefinition) {
  const family = familyInfo(device.footprintFamily);
  return { family, device, label: device.source.mpn ?? device.name, params: {} };
}

export function deviceCatalog() {
  return listDevices().map(deviceMatch);
}

function fixedPackage(device: DeviceDefinition) {
  const value = device.footprintParams["package"];
  return typeof value === "string" ? value.toLowerCase() : undefined;
}

function variantDevices(words: string[], variant: string) {
  const matches = [];
  const rest = words.filter((word) => word !== variant).join(" ");
  for (const { device } of searchDevices(rest)) {
    const match = deviceMatch(device);
    const size = availableParams(match.family, device).find((p) => p.key === "size");
    if (fixedPackage(device) === variant) {
      matches.push(match);
    } else if (size?.kind === "enum" && size.options.includes(variant)) {
      matches.push({ ...match, params: { size: variant } });
    }
  }
  return matches;
}

function matchingDevices(query: string) {
  const words = query.split(" ");
  const variants = new Set(words.filter(isPackageVariant));
  if (variants.size > 1) {
    return [];
  }
  const matches = new Map(
    searchDevices(query).map(({ device }) => [device.id, deviceMatch(device)]),
  );
  for (const variant of variants) {
    for (const match of variantDevices(words, variant)) {
      matches.set(match.device.id, match);
    }
  }
  const devices = [...matches.values()];
  const exact = devices.find(({ device }) => words.some((word) => exactDevice(device, word)));
  return exact ? [exact, ...devices.filter((hit) => hit !== exact)] : devices;
}

function exactDevice(device: DeviceDefinition | undefined, phrase: string) {
  return device?.source.mpn?.toLowerCase() === phrase || device?.id === phrase;
}

function interleave(first: CatalogMatch[], second: CatalogMatch[]) {
  const results: CatalogMatch[] = [];
  for (let i = 0; i < Math.max(first.length, second.length); i += 1) {
    const a = first[i];
    const b = second[i];
    if (a) {
      results.push(a);
    }
    if (b) {
      results.push(b);
    }
  }
  return results;
}

export function searchCatalog(query: string): CatalogMatch[] {
  const { phrase, hits } = searchPackages(query);
  const generic = hits.map(({ familyId, label, params }) => ({
    family: familyInfo(familyId),
    label,
    params,
  }));
  const devices = matchingDevices(phrase);
  const exact = exactDevice(devices[0]?.device, phrase);
  return !exact && (!phrase || hits[0]?.score === 3)
    ? interleave(generic, devices)
    : interleave(devices, generic);
}

export function catalogPlacementOps(
  doc: BoardDocument,
  { footprint, component }: Pick<DevicePlacementResult, "footprint" | "component">,
): BoardOp[] | undefined {
  const existing = doc.footprints[footprint.id];
  if (
    existing &&
    component.deviceId &&
    !sameBoardItem({ ...footprint, pads: existing.pads }, footprint)
  ) {
    return undefined;
  }
  const ops: BoardOp[] = [];
  if (!existing) {
    ops.push({ op: "upsert-footprint", footprint });
  }
  ops.push({ op: "add-component", component });
  return ops;
}
