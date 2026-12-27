import { defaultFootprint } from "../shared/footprints/catalog.ts";
import {
  generateDeviceFootprint,
  generateFootprint,
  type FootprintParams,
} from "../shared/footprints/index.ts";
import {
  createComponent,
  createDeviceComponent,
  sameBoardItem,
  type DevicePlacementOptions,
} from "../shared/model/index.ts";
import { catalogPlacementOps, rawPartPrefix, type CatalogMatch } from "../shared/parts.ts";
import type { BoardDocument, BoardOp, BoardSide, EmbeddedFootprint } from "../types.ts";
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

function canReuseParametric(
  existing: EmbeddedFootprint | undefined,
  fp: EmbeddedFootprint,
  reuseParametric: boolean,
) {
  return (
    reuseParametric &&
    existing !== undefined &&
    fp.provenance?.source === "parametric" &&
    sameBoardItem(existing, fp)
  );
}

export function embedFootprintOps(
  doc: BoardDocument,
  fp: EmbeddedFootprint,
  side: BoardSide,
  reuseParametric = false,
): BoardOp[] {
  const existing = Object.hasOwn(doc.footprints, fp.id) ? doc.footprints[fp.id] : undefined;
  const prefix = rawPartPrefix(fp);
  if (canReuseParametric(existing, fp, reuseParametric) && existing) {
    return [{ op: "add-component", component: createComponent(doc, existing, { prefix, side }) }];
  }
  const footprint = existing ? { ...fp, id: crypto.randomUUID() } : fp;
  const component = createComponent(doc, footprint, { prefix, side });
  return [
    { op: "upsert-footprint", footprint },
    { op: "add-component", component },
  ];
}
