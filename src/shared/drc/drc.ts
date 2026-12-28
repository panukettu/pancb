import { area, difference, intersect, type Paths64 } from "clipper2-ts";

import type {
  BoardDocument,
  ComponentInstance,
  CopperLayer,
  DrcReport,
  DrcSeverity,
  DrcViolation,
  FootprintGraphic,
  Pad,
  Point2D,
} from "../../types.ts";
import { edgeCuts } from "../art/edge-cuts.ts";
import { resolveAnchoredArt } from "../art/motifs.ts";
import { artCopper, artShapePaths, compileAllArt } from "../art/recipes.ts";
import { deviceSourcingIssue } from "../footprints/devices.ts";
import { copperGraphicIssue } from "../footprints/editor.ts";
import { findPadNetConflicts } from "../footprints/pads.ts";
import { createHasher, mixInt, mixStr, type Hasher } from "../model/geometry-hash.ts";
import { SLOT_RING_MM } from "../model/geometry.ts";
import { INNER_LAYER_ERROR, stackupConflict } from "../model/stackup.ts";
import { boardAreaIndex, isInsideBoardArea, type BoardAreaIndex } from "../routing/board-area.ts";
import {
  ANALYTICAL_SAFETY_MM,
  GAP_BOX_PAD_NM,
  SpatialIndex,
  TOUCH_MM,
  TOUCH_NM,
  arcPoints,
  boxesOverlap,
  circle,
  commonLayer,
  copperLayers,
  copperBounds,
  drillPaths,
  segmentToSegmentDist,
  getBoardCopper,
  keepoutCopper,
  netClearanceMap,
  nm,
  offset,
  overlaps,
  padGeometry,
  pathsBounds,
  pointToPrimitiveGap,
  polygon,
  primitiveSurfaceGap,
  rectangle,
  resolvePadPosition,
  rule,
  stroke,
  toMm,
  toNm,
  trackNearDrill,
  transform,
  type BoardCopperCache,
  type Box64,
  type ComponentPose,
  type Copper,
  type Drill,
} from "../routing/connectivity.ts";
import { mechanicalRules } from "./profiles.ts";

export interface DrcOptions {
  autoClipSilk?: boolean;
}

interface Location {
  id: string;
  point: Point2D;
  layers: CopperLayer[];
}

function issue(
  code: string,
  message: string,
  a: Location,
  b?: Location,
  severity: DrcSeverity = "error",
  point = a.point,
): DrcViolation {
  const itemIds = b ? [a.id, b.id] : [a.id];
  const layer = b ? a.layers.find((l) => b.layers.includes(l)) : a.layers[0];
  const id = [code, ...itemIds, layer, nm(point.x), nm(point.y)].join(":");
  return { id, code, message, severity, itemIds, layer, x: point.x, y: point.y };
}

function textBounds(center: Point2D, size: number, text: string, rotation: number): Paths64 {
  const w = size * text.length * 0.65;
  if (w === 0 || size === 0) {
    return [];
  }
  return [rectangle(-w / 2, -size / 2, w, size).map((p) => toNm(transform(center, p, rotation)))];
}

function clearedCopper(doc: BoardDocument): Copper[] {
  return compileAllArt(doc)
    .layers.filter((l) => l.polarity === "clear" && l.layer.endsWith(".Cu"))
    .map(({ layer, polygons, sourceArtId }) => ({
      kind: "art",
      netId: "",
      id: sourceArtId,
      layers: copperLayers(doc).filter((l) => l === layer),
      paths: polygons.map((ring) => ring.map(toNm)),
      point: polygons[0]?.[0] ?? { x: 0, y: 0 },
    }));
}

function clearingChecks(doc: BoardDocument, route: Copper[]) {
  const index = new SpatialIndex(route.filter((i) => !unplated(i)));
  return clearedCopper(doc).flatMap((art) =>
    index
      .nearBox(pathsBounds(art.paths))
      .filter((item) => commonLayer(art, item) && overlaps(art.paths, item.paths))
      .map((item) =>
        issue("art-cuts-copper", `Artwork removes copper from a ${item.kind}`, art, item),
      ),
  );
}

interface Surface extends Location {
  paths: Paths64;
  width?: number;
  axisAligned?: boolean;
}

function courtyard(doc: BoardDocument, c: ComponentInstance): Surface[] {
  const box = doc.footprints[c.footprintId]?.courtyard;
  if (!box) {
    return [];
  }
  const { minX, minY, maxX, maxY } = box;
  const shape = rectangle(minX, minY, maxX - minX, maxY - minY);
  const pts = shape.map((p) => toNm(resolvePadPosition(c, p)));
  const path = c.side === "bottom" ? pts.toReversed() : pts;
  return [
    {
      id: c.id,
      point: c,
      layers: [c.side === "top" ? "F.Cu" : "B.Cu"],
      paths: [path],
      axisAligned: c.rotDeg % 90 === 0,
    },
  ];
}

function strictBoxOverlap(a: Box64, b: Box64): boolean {
  return a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top;
}

function courtyardsOverlap(a: Surface, b: Surface): boolean {
  if (a.axisAligned && b.axisAligned) {
    return strictBoxOverlap(pathsBounds(a.paths), pathsBounds(b.paths));
  }
  return overlaps(a.paths, b.paths);
}

function courtyardChecks(doc: BoardDocument) {
  const boxes = doc.components.flatMap((c) => courtyard(doc, c));
  const index = new SpatialIndex(boxes);
  return boxes.flatMap((a) =>
    index
      .nearBox(pathsBounds(a.paths))
      .filter((b) => a.id < b.id && a.layers[0] === b.layers[0] && courtyardsOverlap(a, b))
      .map((b) => issue("courtyard-overlap", "Component courtyards overlap", a, b)),
  );
}

function graphicPoints(g: FootprintGraphic, points = g.points ?? []) {
  const [a, b, c] = points;
  if (!a || !b) {
    return points;
  }
  if (g.kind === "rect") {
    return rectangle(a.x, a.y, b.x - a.x, b.y - a.y);
  }
  if (g.kind === "arc" && c) {
    return arcPoints(a, b, c);
  }
  return points;
}

function centeredGraphic(g: FootprintGraphic, center: Point2D, rotation: number) {
  if (g.kind === "circle") {
    const r = g.radiusMm ?? 0;
    const disk = circle(center, r + g.widthMm / 2);
    return g.fill || r <= g.widthMm / 2
      ? disk
      : difference(disk, circle(center, r - g.widthMm / 2), rule);
  }
  return textBounds(center, g.fontSizeMm ?? 1, g.text ?? "", rotation);
}

function graphicPaths(c: ComponentPose, g: FootprintGraphic) {
  const center = resolvePadPosition(c, g.center ?? g.points?.[0] ?? { x: 0, y: 0 });
  if (g.kind === "circle" || g.kind === "text") {
    return centeredGraphic(g, center, c.rotDeg);
  }
  const points = graphicPoints(g).map((p) => resolvePadPosition(c, p));
  return g.fill
    ? polygon(points)
    : stroke(points, g.widthMm, g.kind === "rect" || g.kind === "polygon");
}

type LayerShape = Pick<Surface, "paths" | "layers">;

export function footprintSilk(c: ComponentPose, graphics: FootprintGraphic[]) {
  return graphics
    .filter((g) => g.layer === "F.SilkS" || g.layer === "B.SilkS")
    .map((g) => {
      const front = (g.layer === "F.SilkS") === (c.side === "top");
      const layers: CopperLayer[] = [front ? "F.Cu" : "B.Cu"];
      return { paths: graphicPaths(c, g), layers, width: g.widthMm };
    });
}

function silks(doc: BoardDocument): Surface[] {
  const surfaces: Surface[] = doc.art
    .filter((a) => a.finishRecipe === "silkscreen")
    .map((a) => {
      const paths = artShapePaths(resolveAnchoredArt(doc, a));
      return {
        id: a.id,
        point: toMm(paths[0]?.[0] ?? { x: 0, y: 0 }),
        paths,
        layers: [a.side === "top" ? "F.Cu" : "B.Cu"],
        width: a.geometry.kind === "polyline" ? a.geometry.widthMm : undefined,
      };
    });
  for (const c of doc.components) {
    const graphics = doc.footprints[c.footprintId]?.graphics ?? [];
    for (const silk of footprintSilk(c, graphics)) {
      surfaces.push({ id: c.id, point: c, ...silk });
    }
  }
  return surfaces;
}

function activeSilkPaths(paths: Paths64, pads: LayerShape[], gapNm: number): Paths64 {
  if (paths.length <= 1 || paths.some((p) => area(p) <= 0)) {
    return paths;
  }
  const padBoxes = pads.map((pad) => pathsBounds(pad.paths));
  const margin = gapNm + GAP_BOX_PAD_NM;
  return paths.filter((p) => {
    const box = pathsBounds([p]);
    return padBoxes.some((pb) => boxesOverlap(box, pb, margin));
  });
}

export function silkPadHits<T extends LayerShape>(
  s: LayerShape,
  pads: SpatialIndex<T>,
  minGap: number,
): T[] {
  const near = pads
    .nearBox(pathsBounds(s.paths), minGap)
    .filter((p) => p.layers.some((l) => s.layers.includes(l)));
  if (near.length === 0) {
    return [];
  }
  const active = activeSilkPaths(s.paths, near, nm(minGap));
  if (active.length === 0) {
    return [];
  }
  const halo = offset(active, minGap);
  return near.filter((p) => overlaps(halo, p.paths));
}

function silkChecks(doc: BoardDocument, items: Copper[], auto: boolean) {
  const pads = new SpatialIndex(items.filter((i) => i.kind === "pad"));
  const violations: DrcViolation[] = [];
  for (const s of silks(doc)) {
    if (s.width && s.width < doc.rules.minSilkWidthMm) {
      violations.push(issue("silk-width", "Silk stroke is too thin", s));
    }
    for (const pad of silkPadHits(s, pads, doc.rules.minSilkToPadMm)) {
      violations.push(
        auto
          ? issue("silk-auto-clip", "Clip silk at pad opening", s, pad, "warning", pad.point)
          : issue("silk-over-pad", "Silk overlaps pad clearance", s, pad, "error", pad.point),
      );
    }
  }
  return violations;
}

function thinRing(i: Copper, drill: Drill, min: number) {
  if (drill.kind === "npth") {
    return false;
  }
  if (i.slot) {
    return nm(SLOT_RING_MM) < nm(min);
  }
  const diameter = i.via?.diameterMm ?? i.hole?.padMm;
  if (diameter !== undefined) {
    return nm((diameter - drill.diameterMm) / 2) < nm(min);
  }
  return !i.pad || thinPadRing(i.pad, i.paths, drill, min);
}

function thinPadRing(pad: Pad, paths: Paths64, drill: Drill, min: number) {
  if (pad.shape === "polygon" || pad.shape === "trapezoid") {
    return difference(offset(drillPaths(drill), min), paths, rule).length > 0;
  }
  const width = Math.min(pad.widthMm, pad.heightMm);
  const length = pad.shape === "circle" ? width : Math.max(pad.widthMm, pad.heightMm);
  const side = width - drill.diameterMm;
  const end = length - (pad.slotLengthMm ?? drill.diameterMm);
  return nm(Math.min(side, end) / 2) < nm(min);
}

function drillMinimum({ doc, mechanical }: Scan, item: Copper, drill: Drill) {
  if (drill.end) {
    return drill.kind === "npth" ? mechanical.nonPlatedSlot : mechanical.platedSlot;
  }
  if (drill.kind === "npth") {
    return mechanical.nonPlatedHole;
  }
  return item.via ? doc.rules.minViaDrillMm : doc.rules.minHoleDiameterMm;
}

function drillChecks(scan: Scan, i: Copper, drill: Drill) {
  const errors: DrcViolation[] = [];
  const min = drillMinimum(scan, i, drill);
  if (drill.diameterMm < min) {
    const feature = drill.end ? "Slot width" : "Drill diameter";
    errors.push(issue("drill-size", `${feature} below ${min} mm`, i));
  }
  if (i.via && i.via.diameterMm < scan.doc.rules.minViaDiameterMm) {
    errors.push(issue("via-diameter", "Via diameter below minimum", i));
  }
  const ring = drill.kind === "via" ? scan.mechanical.viaRing : scan.mechanical.pthRing;
  if (thinRing(i, drill, ring)) {
    errors.push(issue("annular-ring", `Annular ring below ${ring} mm`, i));
  }
  return errors;
}

function minimumWidth(scan: Scan, id: string) {
  const min = scan.netMinWidth.get(id) ?? 0;
  return Math.max(min, scan.doc.rules.minTrackWidthMm);
}

function untagged(item: Copper) {
  return item.kind === "art" && !item.netId && !item.isolated;
}

function unplated(i: Copper) {
  return i.kind === "hole" && !i.hole?.plated && !i.slot?.plated;
}

function edgeIndex(scan: Scan, item: Copper): BoardAreaIndex {
  if (unplated(item)) {
    scan.drillArea ??= boardAreaIndex(scan.doc, 0, { slots: [], panelFeatures: [] });
    return scan.drillArea;
  }
  if (item.slot) {
    const { board, rules } = scan.doc;
    const slots = board.slots.filter((slot) => slot.id !== item.id);
    return boardAreaIndex(scan.doc, rules.minCopperToEdgeMm, {
      slots,
      panelFeatures: board.panelFeatures,
    });
  }
  return scan.areaIndex;
}

function edgeViolation(scan: Scan, item: Copper): DrcViolation | undefined {
  const index = edgeIndex(scan, item);
  if (isInsideBoardArea(index, copperBounds(item))) {
    return undefined;
  }
  const outside = difference(item.paths, index.area, rule)[0]?.[0];
  if (!outside) {
    return undefined;
  }
  if (unplated(item)) {
    return issue(
      "hole-to-edge",
      "Drill extends outside board material",
      item,
      undefined,
      "error",
      toMm(outside),
    );
  }
  return issue(
    "copper-to-edge",
    "Copper enters board edge clearance",
    item,
    undefined,
    "error",
    toMm(outside),
  );
}

function itemChecks(scan: Scan, item: Copper) {
  const violations = item.drill ? drillChecks(scan, item, item.drill) : [];
  if (item.track && item.track.widthMm < minimumWidth(scan, item.netId)) {
    violations.push(issue("track-width", "Track below net minimum width", item));
  }
  if (untagged(item)) {
    violations.push(
      issue("art-net", "Copper art needs a net or isolated copper designation", item),
    );
  }
  const edge = edgeViolation(scan, item);
  if (edge) {
    violations.push(edge);
  }
  return violations;
}

function cachedOffset(scan: Scan, paths: Paths64, gapMm: number): Paths64 {
  const gapNm = nm(gapMm);
  let byGap = scan.offsets.get(paths);
  const existing = byGap?.get(gapNm);
  if (existing) {
    return existing;
  }
  const inflated = offset(paths, gapMm);
  if (!byGap) {
    byGap = new Map();
    scan.offsets.set(paths, byGap);
  }
  byGap.set(gapNm, inflated);
  return inflated;
}

function pairClearance(scan: Scan, netA: string, netB: string): number {
  const a = scan.netClearance.get(netA) ?? 0;
  const b = scan.netClearance.get(netB) ?? 0;
  return Math.max(scan.doc.rules.minClearanceMm, a, b);
}

function tooFar(a: Copper, b: Copper, gapMm: number): boolean {
  if (!boxesOverlap(copperBounds(a), copperBounds(b), nm(gapMm) + GAP_BOX_PAD_NM)) {
    return true;
  }
  const dist = primitiveSurfaceGap(a, b);
  return dist !== undefined && dist > gapMm + ANALYTICAL_SAFETY_MM;
}

function maskLayers(pad: Pad, pose: ComponentPose) {
  const layers: CopperLayer[] = [];
  if (pad.layers.includes("F.Mask")) {
    layers.push(pose.side === "top" ? "F.Cu" : "B.Cu");
  }
  if (pad.layers.includes("B.Mask")) {
    layers.push(pose.side === "top" ? "B.Cu" : "F.Cu");
  }
  return layers;
}

function maskPaths(doc: BoardDocument, pose: ComponentPose, pad: Pad, paths: Paths64): Paths64 {
  const margin = pad.maskExpandMm ?? 0;
  if (pad.shape === "polygon") {
    return offset(padGeometry(doc, pose, pad).paths, margin);
  }
  if (!margin && pad.mount !== "npth") {
    return paths;
  }
  const widthMm = pad.widthMm + 2 * margin;
  const heightMm = pad.heightMm + 2 * margin;
  if (Math.min(widthMm, heightMm) <= 0) {
    return [];
  }
  return padGeometry(doc, pose, { ...pad, widthMm, heightMm }).paths;
}

function maskOpening(doc: BoardDocument, item: Copper, pose?: ComponentPose): Surface | undefined {
  const { pad, id, point, paths } = item;
  if (item.hole?.plated || item.slot?.plated) {
    return { id, point, paths, layers: ["F.Cu", "B.Cu"] };
  }
  if (!pad || !pose) {
    return undefined;
  }
  const layers = maskLayers(pad, pose);
  if (!layers.length) {
    return undefined;
  }
  return { id, point, layers, paths: maskPaths(doc, pose, pad, paths) };
}

function sameTerminal(a: Copper, b: Copper) {
  const number = a.pad?.number;
  return (
    a.kind === "pad" &&
    b.kind === "pad" &&
    a.id === b.id &&
    a.netId === b.netId &&
    Boolean(number) &&
    number === b.pad?.number
  );
}

interface Opening extends Surface {
  item: Copper;
  order: number;
}

function maskOpenings(doc: BoardDocument, items: Copper[]) {
  const components = new Map(doc.components.map((c) => [c.id, c]));
  const openings: Opening[] = [];
  for (const item of items) {
    const opening = maskOpening(doc, item, components.get(item.id));
    if (opening?.paths.length) {
      openings.push({ ...opening, item, order: openings.length });
    }
  }
  return openings;
}

function maskSliver(scan: Scan, a: Opening, b: Opening) {
  if (a.order >= b.order || !a.layers.some((layer) => b.layers.includes(layer))) {
    return false;
  }
  if (sameTerminal(a.item, b.item) && overlaps(a.paths, b.paths)) {
    return false;
  }
  return overlaps(cachedOffset(scan, a.paths, scan.doc.rules.minMaskSliverMm), b.paths);
}

function maskChecks(scan: Scan, items: Copper[]) {
  const openings = maskOpenings(scan.doc, items);
  const index = new SpatialIndex(openings);
  return openings.flatMap((a) =>
    index
      .near(a.paths, scan.doc.rules.minMaskSliverMm)
      .filter((b) => maskSliver(scan, a, b))
      .map((b) => issue("mask-sliver", "Solder mask dam too narrow", a, b)),
  );
}

function drillGap({ mechanical }: Scan, a: Drill, b: Drill) {
  if (a.kind === "pth" && b.kind === "pth") {
    return mechanical.padGap;
  }
  if (a.kind === "via" && b.kind === "via") {
    return mechanical.viaGap;
  }
  return mechanical.holeGap;
}

function drillSpacing(scan: Scan, a: Copper, b: Copper) {
  const x = a.drill;
  const y = b.drill;
  if (!x || !y) {
    return undefined;
  }
  const gap = drillGap(scan, x, y);
  const distance = segmentToSegmentDist(x.start, x.end ?? x.start, y.start, y.end ?? y.start);
  if (nm(distance - (x.diameterMm + y.diameterMm) / 2) < nm(gap)) {
    return issue("hole-to-hole", `Hole spacing below ${gap} mm`, a, b);
  }
  return undefined;
}

function copperClearance(scan: Scan, a: Copper, b: Copper, gap: number): DrcViolation[] {
  if (tooFar(a, b, gap)) {
    return [];
  }
  const hit = intersect(cachedOffset(scan, a.paths, gap), b.paths, rule)[0]?.[0];
  if (!hit) {
    return [];
  }
  const code = a.kind === "art" || b.kind === "art" ? "art-clearance" : "clearance";
  return [issue(code, `Copper spacing below ${gap} mm`, a, b, "error", toMm(hit))];
}

function clearanceViolation(scan: Scan, a: Copper, b: Copper): DrcViolation[] {
  const gap = pairClearance(scan, a.netId, b.netId);
  const hole = a.track ? b : a;
  const track = a.track ?? b.track;
  if (!track || hole.drill?.kind !== "npth") {
    return copperClearance(scan, a, b, gap);
  }
  const minimum = Math.max(gap, scan.mechanical.npthTrackGap);
  return trackNearDrill(track, hole.drill, minimum)
    ? [issue("clearance", `NPTH to track spacing below ${minimum} mm`, a, b, "error", hole.point)]
    : [];
}

function keepoutViolation(item: Copper, keepout: Copper) {
  return !unplated(item) && overlaps(item.paths, keepout.paths)
    ? [issue("keepout", "Copper intersects keepout", item, keepout)]
    : [];
}

function spacing(scan: Scan, a: Copper, b: Copper): DrcViolation[] {
  const connected = (a.netId && a.netId === b.netId) || sameTerminal(a, b);
  if (connected && !a.isolated && !b.isolated) {
    return [];
  }
  return b.kind === "keepout" ? keepoutViolation(a, b) : clearanceViolation(scan, a, b);
}

function pairChecks(scan: Scan, a: Copper, b: Copper) {
  if (!commonLayer(a, b)) {
    return [];
  }
  const violations = spacing(scan, a, b);
  const collision = drillSpacing(scan, a, b);
  if (collision) {
    violations.push(collision);
  }
  return violations;
}

function endpointBox(p: Point2D, radiusMm: number): Box64 {
  const cx = nm(p.x);
  const cy = nm(p.y);
  const r = nm(radiusMm) + TOUCH_NM;
  return { left: cx - r, top: cy - r, right: cx + r, bottom: cy + r };
}

function checkEndpointNeighbor(p: Point2D, radiusMm: number, o: Copper, close: Copper[]): boolean {
  const gap = pointToPrimitiveGap(p, radiusMm, o);
  if (gap !== undefined && gap < -ANALYTICAL_SAFETY_MM) {
    return true;
  }
  if (gap === undefined || gap <= ANALYTICAL_SAFETY_MM) {
    close.push(o);
  }
  return false;
}

function endpointConnected(p: Point2D, radiusMm: number, same: Copper[]): boolean {
  const box = endpointBox(p, radiusMm);
  const close: Copper[] = [];
  for (const o of same) {
    if (boxesOverlap(box, copperBounds(o)) && checkEndpointNeighbor(p, radiusMm, o, close)) {
      return true;
    }
  }
  return close.length > 0 && endpointTouchesClipper(p, radiusMm, close);
}

function endpointTouchesClipper(p: Point2D, radiusMm: number, close: Copper[]): boolean {
  const cap = circle(p, radiusMm);
  for (const o of close) {
    if (overlaps(cap, o.paths)) {
      return true;
    }
  }
  const halo = offset(cap, TOUCH_MM);
  return close.some((o) => overlaps(halo, o.paths));
}

function dangling(item: Copper, others: Copper[]) {
  if (!item.track) {
    return [];
  }
  const { track } = item;
  const radius = track.widthMm / 2;
  const same = others.filter(
    (o) => o !== item && !o.isolated && commonLayer(o, item) && o.netId === item.netId,
  );
  const free = [track.start, track.end].filter((p) => !endpointConnected(p, radius, same));
  return free.map((p) =>
    issue("dangling-track", "Unterminated track end", item, undefined, "warning", p),
  );
}

function electrical(board: BoardCopperCache) {
  const { copper, groups, connectivity } = board;
  const { airwires, unroutedCount } = connectivity;
  const anchors = new Set(copper.filter((i) => i.kind !== "zone").map((i) => groups.root(i)));
  const islands = copper.filter((i) => i.kind === "zone" && !anchors.has(groups.root(i)));
  const opens = airwires.map((w) =>
    issue(
      "unconnected",
      `Unconnected net ${w.netName}`,
      { id: w.fromRef, point: w.from, layers: [] },
      { id: w.toRef, point: w.to, layers: [] },
    ),
  );
  const violations = [
    ...opens,
    ...islands.map((i) =>
      issue("pour-island", "Unconnected copper island", i, undefined, "warning"),
    ),
  ];
  return { violations, unroutedCount };
}

const MAX_CACHED_NEIGHBORS = 128;

interface CachedCheck {
  neighbors: number[];
  issues: DrcViolation[];
}
interface Cache {
  signatures: string[];
  checks: CachedCheck[];
}
interface Scan {
  doc: BoardDocument;
  mechanical: ReturnType<typeof mechanicalRules>;
  areaIndex: BoardAreaIndex;
  index: SpatialIndex<Copper>;
  rank: Map<Copper, number>;
  radius: number;
  netClearance: Map<string, number>;
  netMinWidth: Map<string, number>;
  drillArea?: BoardAreaIndex;
  offsets: Map<Paths64, Map<number, Paths64>>;
  previous?: Cache;
  current?: Cache;
}

function cached(scan: Scan, order: number, neighbors: number[]) {
  const { previous, current } = scan;
  const last = previous?.checks[order];
  if (!last || !previous || !current || last.neighbors.length !== neighbors.length) {
    return undefined;
  }
  const reusable = neighbors.every(
    (rank, i) =>
      rank === last.neighbors[i] && previous.signatures[rank] === current.signatures[rank],
  );
  return reusable ? last.issues : undefined;
}

function checkLocal(scan: Scan, item: Copper, order: number) {
  const { index, rank } = scan;
  const nearby = index.nearBox(copperBounds(item), scan.radius);
  const neighbors = nearby.map((o) => rank.get(o) ?? -1);
  const pairs = nearby.filter((other) => (rank.get(other) ?? 0) > order);
  const issues = cached(scan, order, neighbors) ?? [
    ...itemChecks(scan, item),
    ...pairs.flatMap((b) => pairChecks(scan, item, b)),
    ...dangling(item, nearby),
  ];
  if (scan.current && neighbors.length <= MAX_CACHED_NEIGHBORS) {
    scan.current.checks[order] = { neighbors, issues };
  }
  return issues;
}

function searchRadius(doc: BoardDocument, mechanical: Scan["mechanical"]) {
  const gaps = doc.nets.map((n) => n.clearanceMm ?? 0);
  return Math.max(mechanical.npthTrackGap, mechanical.padGap, mechanical.viaGap, ...gaps);
}

function netMinWidthMap(doc: BoardDocument): Map<string, number> {
  const map = new Map<string, number>();
  for (const net of doc.nets) {
    if (net.minWidthMm !== undefined) {
      map.set(net.id, net.minWidthMm);
    }
  }
  return map;
}

function buildScan(doc: BoardDocument, objects: Copper[], previous?: Cache, current?: Cache): Scan {
  const mechanical = mechanicalRules(doc);
  return {
    doc,
    mechanical,
    areaIndex: boardAreaIndex(doc, doc.rules.minCopperToEdgeMm),
    index: new SpatialIndex(objects),
    radius: searchRadius(doc, mechanical),
    rank: new Map(objects.map((item, i) => [item, i])),
    netClearance: netClearanceMap(doc),
    netMinWidth: netMinWidthMap(doc),
    offsets: new Map(),
    previous,
    current,
  };
}

function mixPaths(hash: Hasher, paths: Paths64) {
  mixInt(hash, paths.length);
  for (const path of paths) {
    mixInt(hash, path.length);
    for (const { x, y } of path) {
      mixInt(hash, x);
      mixInt(hash, Math.floor(x / 2 ** 32));
      mixInt(hash, y);
      mixInt(hash, Math.floor(y / 2 ** 32));
    }
  }
}

function signature(data: unknown, paths?: Paths64) {
  const hash = createHasher();
  mixStr(hash, JSON.stringify(data));
  if (paths) {
    mixPaths(hash, paths);
  }
  return `${hash.h1}:${hash.h2}:${hash.n}`;
}

function localChecks(doc: BoardDocument, items: Copper[], previous?: Cache, current?: Cache) {
  const objects = [...items, ...keepoutCopper(doc)];
  if (current) {
    current.signatures = objects.map(({ paths, ...item }) => signature(item, paths));
  }
  const scan = buildScan(doc, objects, previous, current);
  return [...items.flatMap((item, i) => checkLocal(scan, item, i)), ...maskChecks(scan, items)];
}

function componentLocation(part: ComponentInstance, point: Point2D = part): Location {
  return { id: part.id, point, layers: [part.side === "top" ? "F.Cu" : "B.Cu"] };
}

function componentPadConflicts(doc: BoardDocument, component: ComponentInstance): DrcViolation[] {
  const fp = doc.footprints[component.footprintId];
  if (!fp) {
    return [];
  }
  return findPadNetConflicts(fp, component.pinNets).map((conflict) => {
    const pad = fp.pads.find((p) => p.number === conflict.padNumber);
    const point = pad ? resolvePadPosition(component, pad) : { x: component.x, y: component.y };
    const detail = Object.entries(conflict.assigned)
      .map(([pin, netId]) => `${pin}=${netId}`)
      .join(", ");
    return issue(
      "shared-pad-net-conflict",
      `Shared land ${conflict.padNumber} (${conflict.pinNumbers.join("/")}) has conflicting nets: ${detail}`,
      componentLocation(component, point),
    );
  });
}

function componentChecks(doc: BoardDocument): DrcViolation[] {
  const refs = new Map<string, ComponentInstance>();
  return doc.components.flatMap((part) => {
    const errors = componentPadConflicts(doc, part);
    const fp = doc.footprints[part.footprintId];
    const copper = fp && copperGraphicIssue(fp);
    if (copper) {
      errors.push(issue(copper.code, `${part.ref} ${copper.message}`, componentLocation(part)));
    }
    const ref = part.ref.toUpperCase();
    const other = refs.get(ref);
    if (other) {
      errors.push(
        issue(
          "duplicate-reference",
          `References ${part.ref} and ${other.ref} must be unique ignoring case`,
          componentLocation(part),
          componentLocation(other),
        ),
      );
    } else {
      refs.set(ref, part);
    }
    const conflict = deviceSourcingIssue(part);
    if (conflict) {
      errors.push(issue(conflict.code, `${part.ref} ${conflict.message}`, componentLocation(part)));
    }
    return errors;
  });
}

function check(
  doc: BoardDocument,
  options: DrcOptions,
  previous?: Cache,
  current?: Cache,
): DrcReport {
  const start = performance.now();
  const board = getBoardCopper(doc);
  const items = [...board.route, ...board.zone, ...artCopper(doc)];
  const { violations, unroutedCount } = electrical(board);
  const conflict = stackupConflict(doc);
  if (conflict) {
    const { id, layer, point = doc.meta.datum } = conflict;
    violations.push(issue("invalid-stackup", INNER_LAYER_ERROR, { id, point, layers: [layer] }));
  }
  violations.push(
    ...componentChecks(doc),
    ...localChecks(doc, items, previous, current),
    ...clearingChecks(doc, board.route),
    ...courtyardChecks(doc),
    ...silkChecks(doc, items, options.autoClipSilk ?? doc.rules.autoClipSilk),
  );
  const errors = violations.filter((v) => v.severity === "error").length;
  return {
    revision: doc.revision,
    profileId: doc.rules.profileId,
    qualified: doc.rules.qualified,
    errors,
    warnings: violations.length - errors,
    unroutedCount,
    violations,
    durationMs: performance.now() - start,
  };
}

export function runDrc(doc: BoardDocument, options: DrcOptions = {}): DrcReport {
  return check(doc, options);
}

class DrcRunner {
  private revision = -1;
  private cache?: Cache;
  private settings = "";
  async run(doc: BoardDocument, options: DrcOptions = {}): Promise<DrcReport | null> {
    const { revision } = doc;
    this.revision = Math.max(this.revision, revision);
    await Promise.resolve();
    if (revision !== this.revision || revision !== doc.revision) {
      return null;
    }
    const settings = signature([
      doc.board,
      doc.rules,
      doc.nets,
      doc.stackup,
      doc.art,
      edgeCuts(doc),
    ]);
    const current: Cache = { signatures: [], checks: [] };
    const report = check(
      doc,
      options,
      settings === this.settings ? this.cache : undefined,
      current,
    );
    this.cache = current;
    this.settings = settings;
    return report;
  }
}

export function createDrcRunner() {
  return new DrcRunner();
}
