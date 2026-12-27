import type { BoardDocument, BoardOp, DeviceDefinition } from "../types.ts";
import {
  listFootprintFamilies,
  searchFootprints,
  type FootprintFamilyInfo,
} from "./footprints/catalog.ts";
import { listDevices, searchDevices } from "./footprints/devices.ts";
import type { FootprintParams } from "./footprints/ipc7351.ts";
import type { DevicePlacementResult } from "./model/placement.ts";
import { sameBoardItem } from "./model/schema.ts";

export const partFamilies: ReadonlyMap<string, FootprintFamilyInfo> = new Map(
  listFootprintFamilies().map((f) => [f.id, f]),
);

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

function sizedDevices(query: string, size: string) {
  const matches = [];
  for (const { device } of searchDevices(query.replace(size, ""))) {
    const match = deviceMatch(device);
    const spec = availableParams(match.family, device).find((p) => p.key === "size");
    if (spec?.kind === "enum" && spec.options.includes(size)) {
      matches.push({ ...match, params: { size } });
    }
  }
  return matches;
}

function matchingDevices(query: string) {
  const size = query.split(/\s+/u).find((token) => /^\d{4,5}$/u.test(token));
  const matches = new Map(
    searchDevices(query).map(({ device }) => [device.id, deviceMatch(device)]),
  );
  if (size) {
    for (const match of sizedDevices(query, size)) {
      matches.set(match.device.id, match);
    }
  }
  const devices = [...matches.values()];
  const exact = devices.find((hit) => hit.device.source.mpn?.toLowerCase() === query);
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
  const phrase = query.trim().toLowerCase();
  const hits = searchFootprints(phrase);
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
