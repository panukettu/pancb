import { defaultFootprint } from "../shared/footprints/catalog.ts";
import {
  generateDeviceFootprint,
  generateFootprint,
  type FootprintParams,
} from "../shared/footprints/index.ts";
import { createDeviceComponent, type DevicePlacementOptions } from "../shared/model/index.ts";
import { catalogPlacementOps, type CatalogMatch } from "../shared/parts.ts";
import type { BoardDocument, BoardOp } from "../types.ts";
import { message } from "./store.ts";

export function partPreview(
  { family, device }: Pick<CatalogMatch, "family" | "device">,
  params: Partial<FootprintParams>,
) {
  try {
    if (device) {
      return generateDeviceFootprint(device.id, params);
    }
    return Object.keys(params).length
      ? generateFootprint(family.id, params)
      : defaultFootprint(family);
  } catch (error) {
    return message(error);
  }
}

export function devicePlacementOps(
  doc: BoardDocument,
  id: string,
  options: DevicePlacementOptions,
): BoardOp[] {
  const placement = createDeviceComponent(doc, id, options);
  const ops = catalogPlacementOps(doc, placement);
  if (!ops) {
    throw new Error(`The embedded lands differ from ${placement.footprint.name}`);
  }
  return ops;
}
