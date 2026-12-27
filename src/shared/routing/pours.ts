import { area, difference, intersect, union, type Paths64 } from "clipper2-ts";

import type { BBox2D, BoardDocument, CopperZone, Point2D } from "../../types.ts";
import { artCopper } from "../art/recipes.ts";
import { boardArea } from "./board-area.ts";
import {
  GAP_BOX_PAD_NM,
  OFFSET_MARGIN_MM,
  SpatialIndex,
  TOUCH_MM,
  boxesOverlap,
  circumscribedCircle,
  copperBounds,
  getBoardCopper,
  keepoutCopper,
  netClearanceMap,
  nm,
  offset,
  pathsBounds,
  pointsMm,
  polygon,
  rectangle,
  rule,
  splitIslands,
  toNm,
  touches,
  type Box64,
  type Copper,
} from "./connectivity.ts";

interface PourContext {
  doc: BoardDocument;
  netClearance: Map<string, number>;
  items: Copper[];
  area: Paths64;
}

function zoneGap(ctx: PourContext, a: string, b: string, base: number): number {
  const ca = ctx.netClearance.get(a) ?? 0;
  const cb = ctx.netClearance.get(b) ?? 0;
  return Math.max(base, ctx.doc.rules.minClearanceMm, ca, cb);
}

export function expandCopper(item: Copper, gapMm: number): Paths64 {
  if (item.radiusMm !== undefined) {
    return circumscribedCircle(item.point, item.radiusMm + gapMm);
  }
  return offset(item.paths, item.kind === "art" ? gapMm + OFFSET_MARGIN_MM : gapMm);
}

function spokes(pad: Copper, zone: CopperZone, gap: Paths64, extension = 0) {
  const { left, top, right, bottom } = pathsBounds(gap);
  const { x, y } = toNm(pad.point);
  const w = nm(zone.thermalSpokeMm);
  return [
    rectangle(left - extension, y - Math.round(w / 2), right - left + 2 * extension, w),
    rectangle(x - Math.round(w / 2), top - extension, w, bottom - top + 2 * extension),
  ];
}

function thermalCuts(pad: Copper, zone: CopperZone): Paths64 {
  if (zone.thermalStyle === "solid") {
    return [];
  }
  const gap = expandCopper(pad, zone.thermalGapMm);
  if (zone.thermalStyle === "none") {
    return gap;
  }
  return difference(gap, spokes(pad, zone, gap), rule);
}

function obstacle(ctx: PourContext, z: CopperZone, zBox: Box64, item: Copper): Paths64 {
  if (!item.layers.includes(z.layer)) {
    return [];
  }
  if (item.netId === z.netId && !item.isolated && item.kind !== "keepout") {
    const padHit =
      item.kind === "pad" &&
      boxesOverlap(copperBounds(item), zBox, nm(z.thermalGapMm) + GAP_BOX_PAD_NM);
    return padHit ? thermalCuts(item, z) : [];
  }
  const gap = zoneGap(ctx, z.netId, item.netId, z.clearanceMm);
  if (!boxesOverlap(copperBounds(item), zBox, nm(gap) + GAP_BOX_PAD_NM)) {
    return [];
  }
  return expandCopper(item, gap);
}

function hatchSpokes(z: CopperZone, items: Copper[], pitch: number) {
  if (z.thermalStyle !== "relief") {
    return [];
  }
  const pads = items.filter(
    (i) => i.kind === "pad" && i.netId === z.netId && i.layers.includes(z.layer),
  );
  return pads.flatMap((pad) => spokes(pad, z, pad.paths, pitch + nm(z.thermalGapMm)));
}

function hatch(z: CopperZone, paths: Paths64, items: Copper[]) {
  const pitch = nm(z.hatchPitchMm ?? 1);
  const width = nm(z.hatchWidthMm ?? 0.25);
  if (pitch <= 0 || width <= 0) {
    throw new RangeError("Hatch pitch and width must be positive");
  }
  const { left, right, top, bottom } = pathsBounds(paths);
  const bars: Paths64 = [];
  for (let x = Math.floor(left / pitch) * pitch; x <= right + pitch; x += pitch) {
    bars.push(rectangle(x - Math.round(width / 2), top, width, bottom - top));
  }
  for (let y = Math.floor(top / pitch) * pitch; y <= bottom + pitch; y += pitch) {
    bars.push(rectangle(left, y - Math.round(width / 2), right - left, width));
  }
  bars.push(...hatchSpokes(z, items, pitch));
  return intersect(paths, bars, rule);
}

function pourOrder(a: CopperZone, b: CopperZone) {
  if (a.priority !== b.priority || a.id === b.id) {
    return b.priority - a.priority;
  }
  return a.id < b.id ? -1 : 1;
}

function priorityCuts(ctx: PourContext, z: CopperZone, higher: CopperZone[]): Paths64 {
  const cuts: Paths64 = [];
  const priority = higher.filter(
    (other) => other.layer === z.layer && (other.priority > z.priority || other.netId !== z.netId),
  );
  for (const other of priority) {
    const gap =
      other.netId === z.netId
        ? 0
        : zoneGap(ctx, z.netId, other.netId, Math.max(z.clearanceMm, other.clearanceMm)) +
          OFFSET_MARGIN_MM;
    cuts.push(
      ...offset(
        (other.filledPolygons ?? []).map((path) => path.map(toNm)),
        gap,
      ),
    );
  }
  return cuts;
}

function subtractCuts(bounds: Paths64, cuts: Paths64): Paths64 {
  if (cuts.length === 0) {
    return bounds;
  }
  const hasHole = cuts.some((path) => area(path) < 0);
  const clip = hasHole ? union(cuts, rule) : cuts;
  return difference(bounds, clip, rule);
}

function removeFloatingIslands(paths: Paths64, z: CopperZone, items: Copper[]): Paths64 {
  const anchors = items.filter(
    (i) => i.kind !== "art" && i.netId === z.netId && i.layers.includes(z.layer),
  );
  const index = new SpatialIndex(anchors);
  return splitIslands(paths)
    .filter((island) =>
      index.nearBox(pathsBounds(island), TOUCH_MM).some((i) => touches(i.paths, island)),
    )
    .flat();
}

function fill(ctx: PourContext, z: CopperZone, higher: CopperZone[]) {
  const bounds = intersect(polygon(z.outline), ctx.area, rule);
  if (bounds.length === 0) {
    return [];
  }
  const zBox = pathsBounds(bounds);
  const cuts = [
    ...ctx.items.flatMap((item) => obstacle(ctx, z, zBox, item)),
    ...priorityCuts(ctx, z, higher),
  ];
  const solid = subtractCuts(bounds, cuts);
  const paths = z.fillStyle === "hatched" && solid.length > 0 ? hatch(z, solid, ctx.items) : solid;
  return z.removeIslands ? removeFloatingIslands(paths, z, ctx.items) : paths;
}

function poured(doc: BoardDocument, zones: CopperZone[]) {
  const ctx: PourContext = {
    doc,
    netClearance: netClearanceMap(doc),
    items: [...getBoardCopper(doc).route, ...keepoutCopper(doc), ...artCopper(doc)],
    area: boardArea(doc, doc.rules.minCopperToEdgeMm),
  };
  const results = new Map<string, CopperZone>();
  for (const z of zones.toSorted(pourOrder)) {
    const paths = fill(ctx, z, [...results.values()]);
    results.set(z.id, { ...z, filledPolygons: pointsMm(paths) });
  }
  return results;
}

export function fillZone(doc: BoardDocument, zone: CopperZone): Point2D[][] {
  const higher = doc.routes.zones.filter(
    (z) => z.id !== zone.id && z.layer === zone.layer && pourOrder(z, zone) < 0,
  );
  return poured(doc, [...higher, zone]).get(zone.id)?.filledPolygons ?? [];
}

export function fillAllZones(doc: BoardDocument): BoardDocument {
  const results = poured(doc, doc.routes.zones);
  const zones = doc.routes.zones.map((z) => results.get(z.id) ?? z);
  return { ...doc, routes: { ...doc.routes, zones } };
}

function intersects(z: CopperZone, b: BBox2D, margin: number) {
  const { left, right, top, bottom } = pathsBounds([z.outline.map(toNm)]);
  const gap = Math.max(margin, z.clearanceMm, z.thermalGapMm);
  return (
    left <= nm(b.maxX + gap) &&
    right >= nm(b.minX - gap) &&
    top <= nm(b.maxY + gap) &&
    bottom >= nm(b.minY - gap)
  );
}

export function invalidateZonesForBounds(doc: BoardDocument, bbox: BBox2D): BoardDocument {
  const margin = Math.max(doc.rules.minClearanceMm, ...doc.nets.map((n) => n.clearanceMm ?? 0));
  const dirty = doc.routes.zones.filter((z) => intersects(z, bbox, margin));
  const zones = doc.routes.zones.map((z) => {
    if (!dirty.some((d) => d === z || (d.layer === z.layer && pourOrder(d, z) < 0))) {
      return z;
    }
    const { filledPolygons: _, ...empty } = z;
    return empty;
  });
  return { ...doc, routes: { ...doc.routes, zones } };
}
