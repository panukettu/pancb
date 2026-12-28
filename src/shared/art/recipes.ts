import { getBoundsPaths, type Paths64 } from "clipper2-ts";

import type {
  ArtGeometry,
  ArtItem,
  BBox2D,
  BoardDocument,
  BoardLayer,
  BoardSide,
  ComponentInstance,
  CopperLayer,
  DrcViolation,
  FinishRecipe,
  Pad,
  PadShape,
  Point2D,
  TrackSegment,
} from "../../types.ts";
import { resolvePadNetId } from "../footprints/pads.ts";
import {
  createHasher,
  hashFootprintOnce,
  hashPinNets,
  hashPointOpt,
  hashPoints,
  mixInt,
  mixNum,
  mixStr,
  type Hasher,
} from "../model/geometry-hash.ts";
import { boardDrills, holeDiameter } from "../model/geometry.ts";
import { nmToPoint } from "../model/units.ts";
import type { Copper } from "../routing/connectivity.ts";
import {
  arcPoints,
  arcThroughPoints,
  bboxCenter,
  CURVE_TOLERANCE_MM,
  circlePolygon,
  flattenCubic,
  framePoint,
  fromPaths64,
  NM_PER_MM,
  offsetPaths,
  polygonBounds,
  roundedRectPolygon,
  strokePaths,
  subtractPaths,
  toPaths64,
  unionPaths,
} from "./geometry.ts";
import {
  generateLinearRulerPolygons,
  generateRadialTicksPolygons,
  resolveAnchoredArt,
} from "./motifs.ts";
import { textGeometryPolygons } from "./typography.ts";

export type ArtPolarity = "dark" | "clear";

export interface CompiledArtLayer {
  layer: BoardLayer;
  polarity: ArtPolarity;
  polygons: Point2D[][];
  sourceArtId: string;
}

export interface CompiledArt {
  layers: CompiledArtLayer[];
  issues: DrcViolation[];
}

type LayerRole = "copper" | "mask" | "silk" | "edge";

interface RecipeOutput {
  role: LayerRole;
  polarity: ArtPolarity;
  bothSides: boolean;
}

interface ArtShape {
  paths: Paths64;
  polarity: ArtPolarity;
}

interface CachedArt {
  stamp: string;
  result: CompiledArt;
}

const artDocCache = new WeakMap<BoardDocument, CachedArt>();

const out = (role: LayerRole, polarity: ArtPolarity, bothSides = false): RecipeOutput => ({
  role,
  polarity,
  bothSides,
});

const RECIPE_OUTPUTS: Record<FinishRecipe, RecipeOutput[]> = {
  "enig-gold": [out("copper", "dark"), out("mask", "dark")],
  "raised-mask": [out("copper", "dark")],
  "matte-substrate": [out("copper", "clear")],
  silkscreen: [out("silk", "dark")],
  "light-window": [out("copper", "clear", true), out("mask", "dark", true)],
  cutout: [out("edge", "dark")],
};

const COPPER_INTENT_RECIPES = new Set<FinishRecipe>(["enig-gold", "raised-mask"]);

const SIDE_LAYERS: Record<BoardSide, Record<LayerRole, BoardLayer>> = {
  top: { copper: "F.Cu", mask: "F.Mask", silk: "F.SilkS", edge: "Edge.Cuts" },
  bottom: { copper: "B.Cu", mask: "B.Mask", silk: "B.SilkS", edge: "Edge.Cuts" },
};

const COPPER_ORDER: CopperLayer[] = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"];

const KEEPOUT_MARGIN_MM = CURVE_TOLERANCE_MM + 0.001;

const PAD_RADIUS: Record<PadShape, (pad: Pad) => number> = {
  rect: () => 0,
  trapezoid: () => 0,
  polygon: () => 0,
  circle: (pad) => Math.min(pad.widthMm, pad.heightMm) / 2,
  oval: (pad) => Math.min(pad.widthMm, pad.heightMm) / 2,
  roundrect: (pad) => (pad.roundRectRatio ?? 0.25) * Math.min(pad.widthMm, pad.heightMm),
};

function geometryShape(geom: ArtGeometry, mirrored: boolean): ArtShape {
  switch (geom.kind) {
    case "polygon": {
      const outer = unionPaths(toPaths64([geom.points]));
      return { paths: subtractPaths(outer, toPaths64(geom.holes ?? [])), polarity: "dark" };
    }
    case "polyline": {
      return {
        paths: strokePaths([geom.points], geom.widthMm, geom.closed ?? false),
        polarity: "dark",
      };
    }
    case "text": {
      const text = textGeometryPolygons(geom, mirrored);
      return { paths: unionPaths(toPaths64(text.polygons)), polarity: text.polarity };
    }
    case "radial-ticks": {
      return {
        paths: unionPaths(toPaths64(generateRadialTicksPolygons(geom, mirrored))),
        polarity: "dark",
      };
    }
    case "linear-ruler": {
      return { paths: unionPaths(toPaths64(generateLinearRulerPolygons(geom))), polarity: "dark" };
    }
    default: {
      const dots = geom.dots.map((d) => circlePolygon(d, d.r));
      return { paths: unionPaths(toPaths64(dots)), polarity: "dark" };
    }
  }
}

/** Outline of artwork whose anchor is already resolved. */
export function artShapePaths(art: ArtItem): Paths64 {
  return artShape(art).paths;
}

function hasPourCuts(doc: BoardDocument) {
  return (
    doc.routes.zones.length &&
    doc.art.some((a) =>
      RECIPE_OUTPUTS[a.finishRecipe].some((o) => o.role === "copper" && o.polarity === "clear"),
    )
  );
}

export function pourArtStamp(doc: BoardDocument) {
  return hasPourCuts(doc) ? artStamp(doc) : "";
}

export function copperCuts(doc: BoardDocument) {
  const cuts = new Map<BoardLayer, Paths64>();
  if (!hasPourCuts(doc)) {
    return cuts;
  }
  const layers = compileAllArt(doc).layers.filter((l) => l.layer.endsWith(".Cu"));
  for (const { layer, polarity, polygons } of layers) {
    const previous = cuts.get(layer);
    if (polarity === "clear") {
      cuts.set(layer, unionPaths([...(previous ?? []), ...toPaths64(polygons)]));
    } else if (previous) {
      cuts.set(layer, subtractPaths(previous, toPaths64(polygons)));
    }
  }
  return cuts;
}

export function artCopper(doc: BoardDocument): Copper[] {
  return doc.art
    .filter((a) => COPPER_INTENT_RECIPES.has(a.finishRecipe))
    .map((a) => {
      const paths = artShapePaths(resolveAnchoredArt(doc, a));
      return {
        kind: "art",
        isolated: a.isolatedCopper,
        netId: a.netId ?? "",
        id: a.id,
        layers: [copperLayerOf(a.side)],
        paths,
        point: nmToPoint(paths[0]?.[0] ?? { x: 0, y: 0 }),
      };
    });
}

function artShape({ geometry, side }: ArtItem): ArtShape {
  return geometryShape(geometry, side === "bottom");
}

function buildNetClearanceMap(doc: BoardDocument): Map<string, number> {
  const map = new Map<string, number>();
  for (const net of doc.nets) {
    if (net.clearanceMm !== undefined) {
      map.set(net.id, net.clearanceMm);
    }
  }
  return map;
}

function clearanceFromMap(
  doc: BoardDocument,
  netMap: Map<string, number>,
  netId: string | undefined,
): number {
  const netGap = netId === undefined ? 0 : (netMap.get(netId) ?? 0);
  return Math.max(doc.rules.minClearanceMm, netGap) + KEEPOUT_MARGIN_MM;
}

function boxHits(a: BBox2D, b: BBox2D, pad: number): boolean {
  return (
    a.maxX + pad >= b.minX &&
    b.maxX + pad >= a.minX &&
    a.maxY + pad >= b.minY &&
    b.maxY + pad >= a.minY
  );
}

function pointHitsBox(p: Point2D, radius: number, box: BBox2D): boolean {
  return (
    p.x + radius >= box.minX &&
    p.x - radius <= box.maxX &&
    p.y + radius >= box.minY &&
    p.y - radius <= box.maxY
  );
}

function trackPath(track: TrackSegment): Point2D[] {
  const { start, end, mid, cp1, cp2 } = track;
  if (track.kind === "arc" && mid !== undefined) {
    return arcPoints(arcThroughPoints(start, mid, end), CURVE_TOLERANCE_MM);
  }
  if (track.kind === "bezier" && cp1 !== undefined && cp2 !== undefined) {
    return [start, ...flattenCubic(start, cp1, cp2, end, CURVE_TOLERANCE_MM)];
  }
  return [start, end];
}

function trackApproxBox(track: TrackSegment): BBox2D {
  const pts = [track.start, track.end];
  if (track.mid) {
    pts.push(track.mid);
  }
  if (track.cp1 && track.cp2) {
    pts.push(track.cp1, track.cp2);
  }
  return polygonBounds([pts]);
}

function trackKeepoutFor(
  doc: BoardDocument,
  netMap: Map<string, number>,
  t: TrackSegment,
  clipBox?: BBox2D,
): Paths64 {
  const gap = clearanceFromMap(doc, netMap, t.netId);
  const pad = t.widthMm / 2 + gap;
  if (clipBox && t.kind !== "arc" && !boxHits(trackApproxBox(t), clipBox, pad)) {
    return [];
  }
  return strokePaths([trackPath(t)], t.widthMm + 2 * gap);
}

function trackKeepouts(
  doc: BoardDocument,
  netMap: Map<string, number>,
  layer: CopperLayer,
  netId?: string,
  clipBox?: BBox2D,
): Paths64 {
  const outPaths: Paths64 = [];
  for (const t of doc.routes.tracks) {
    if (t.layer === layer && t.netId !== netId) {
      outPaths.push(...trackKeepoutFor(doc, netMap, t, clipBox));
    }
  }
  return outPaths;
}

function viaSpansLayer(pair: [CopperLayer, CopperLayer], layerIndex: number): boolean {
  const a = COPPER_ORDER.indexOf(pair[0]);
  const b = COPPER_ORDER.indexOf(pair[1]);
  return layerIndex >= Math.min(a, b) && layerIndex <= Math.max(a, b);
}

function viaKeepouts(
  doc: BoardDocument,
  netMap: Map<string, number>,
  layer: CopperLayer,
  netId?: string,
  clipBox?: BBox2D,
): Paths64 {
  const index = COPPER_ORDER.indexOf(layer);
  const polys: Point2D[][] = [];
  for (const v of doc.routes.vias) {
    const radius = v.diameterMm / 2 + clearanceFromMap(doc, netMap, v.netId);
    const active = v.netId !== netId && viaSpansLayer(v.layers, index);
    if (active && (!clipBox || pointHitsBox(v, radius, clipBox))) {
      polys.push(circlePolygon(v, radius));
    }
  }
  return toPaths64(polys);
}

function componentPoint(comp: ComponentInstance, p: Point2D): Point2D {
  const local = comp.side === "bottom" ? { x: -p.x, y: p.y } : p;
  return framePoint({ x: comp.x, y: comp.y, rotDeg: comp.rotDeg }, local);
}

function padOnLayer(pad: Pad, side: BoardSide, layer: CopperLayer): boolean {
  const flipped: Record<CopperLayer, CopperLayer> = {
    "F.Cu": "B.Cu",
    "B.Cu": "F.Cu",
    "In1.Cu": "In1.Cu",
    "In2.Cu": "In2.Cu",
  };
  return pad.mount === "tht" || pad.layers.includes(side === "bottom" ? flipped[layer] : layer);
}

function padOutline(comp: ComponentInstance, pad: Pad): Point2D[] {
  const local =
    pad.shape === "polygon" && pad.polygon !== undefined
      ? pad.polygon
      : roundedRectPolygon(pad.widthMm, pad.heightMm, PAD_RADIUS[pad.shape](pad));
  const padFrame = { x: pad.x, y: pad.y, rotDeg: pad.rotDeg };
  return local.map((p) => componentPoint(comp, framePoint(padFrame, p)));
}

function padOutsideBox(center: Point2D, pad: Pad, clearance: number, clipBox?: BBox2D): boolean {
  if (!clipBox || pad.shape === "polygon") {
    return false;
  }
  const reach = Math.hypot(pad.widthMm / 2, pad.heightMm / 2) + (pad.drillMm ?? 0) / 2 + clearance;
  return !pointHitsBox(center, reach, clipBox);
}

function singlePadKeepout(
  comp: ComponentInstance,
  pad: Pad,
  layer: CopperLayer,
  clearance: number,
  clipBox?: BBox2D,
): Paths64 {
  const center = componentPoint(comp, pad);
  if (padOutsideBox(center, pad, clearance, clipBox)) {
    return [];
  }
  const shapes: Point2D[][] = [];
  if (padOnLayer(pad, comp.side, layer)) {
    shapes.push(padOutline(comp, pad));
  }
  if (pad.drillMm !== undefined) {
    shapes.push(circlePolygon(center, pad.drillMm / 2));
  }
  return shapes.length > 0 ? offsetPaths(toPaths64(shapes), clearance) : [];
}

function padKeepouts(
  doc: BoardDocument,
  netMap: Map<string, number>,
  comp: ComponentInstance,
  layer: CopperLayer,
  netId?: string,
  clipBox?: BBox2D,
): Paths64 {
  const pads = doc.footprints[comp.footprintId]?.pads ?? [];
  const outPaths: Paths64 = [];
  for (const pad of pads) {
    const padNet = resolvePadNetId(pad, comp.pinNets) || undefined;
    if ((padNet ?? "") !== netId) {
      const gap = clearanceFromMap(doc, netMap, padNet);
      outPaths.push(...singlePadKeepout(comp, pad, layer, gap, clipBox));
    }
  }
  return outPaths;
}

function holeKeepouts(doc: BoardDocument, netMap: Map<string, number>, clipBox?: BBox2D): Paths64 {
  const gap = clearanceFromMap(doc, netMap, undefined);
  const polys: Point2D[][] = [];
  for (const h of boardDrills(doc.board)) {
    const radius = holeDiameter(h) / 2 + gap;
    if (!clipBox || pointHitsBox(h, radius, clipBox)) {
      polys.push(circlePolygon(h, radius));
    }
  }
  return toPaths64(polys);
}

function computeKeepouts(
  doc: BoardDocument,
  netMap: Map<string, number>,
  layer: CopperLayer,
  netId?: string,
  clipBox?: BBox2D,
): Paths64 {
  const all = [
    ...trackKeepouts(doc, netMap, layer, netId, clipBox),
    ...viaKeepouts(doc, netMap, layer, netId, clipBox),
    ...doc.components.flatMap((comp) => padKeepouts(doc, netMap, comp, layer, netId, clipBox)),
    ...holeKeepouts(doc, netMap, clipBox),
  ];
  return all.length > 0 ? unionPaths(all) : [];
}

export function foreignCopperKeepouts(
  doc: BoardDocument,
  layer: CopperLayer,
  netId?: string,
): Paths64 {
  return computeKeepouts(doc, buildNetClearanceMap(doc), layer, netId);
}

function copperLayerOf(side: BoardSide): CopperLayer {
  return side === "top" ? "F.Cu" : "B.Cu";
}

function pathsBoxMm(paths: Paths64): BBox2D | undefined {
  if (paths.length === 0) {
    return undefined;
  }
  const b = getBoundsPaths(paths);
  if (b.left > b.right) {
    return undefined;
  }
  return {
    minX: b.left / NM_PER_MM,
    minY: b.top / NM_PER_MM,
    maxX: b.right / NM_PER_MM,
    maxY: b.bottom / NM_PER_MM,
  };
}

function mergeBoxes(a: BBox2D | undefined, b: BBox2D | undefined): BBox2D | undefined {
  if (!a) {
    return b;
  }
  if (!b) {
    return a;
  }
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function copperIntentIssues(art: ArtItem, paths: Paths64): DrcViolation[] {
  if (
    !COPPER_INTENT_RECIPES.has(art.finishRecipe) ||
    art.netId !== undefined ||
    art.isolatedCopper === true
  ) {
    return [];
  }
  const center = paths.length > 0 ? bboxCenter(polygonBounds(fromPaths64(paths))) : { x: 0, y: 0 };
  return [
    {
      id: `art-copper-intent-${art.id}`,
      code: "art-copper-intent",
      severity: "error",
      message: `${art.finishRecipe} art "${art.id}" bears copper: set netId or isolatedCopper: true`,
      ...center,
      layer: copperLayerOf(art.side),
      itemIds: [art.id],
    },
  ];
}

function outputLayers(output: RecipeOutput, side: BoardSide): BoardLayer[] {
  return output.bothSides
    ? [SIDE_LAYERS.top[output.role], SIDE_LAYERS.bottom[output.role]]
    : [SIDE_LAYERS[side][output.role]];
}

function buildCompiledArt(art: ArtItem, shape: ArtShape, finalPaths: Paths64): CompiledArt {
  const polygons = fromPaths64(finalPaths);
  const layers = RECIPE_OUTPUTS[art.finishRecipe].flatMap((output) =>
    outputLayers(output, art.side).map((layer) => ({
      layer,
      polarity: output.role === "silk" ? shape.polarity : output.polarity,
      polygons,
      sourceArtId: art.id,
    })),
  );
  return { layers, issues: copperIntentIssues(art, shape.paths) };
}

export function compileArtItem(doc: BoardDocument, item: ArtItem): CompiledArt {
  const art = resolveAnchoredArt(doc, item);
  const shape = artShape(art);
  if (!COPPER_INTENT_RECIPES.has(art.finishRecipe)) {
    return buildCompiledArt(art, shape, shape.paths);
  }
  const clipBox = pathsBoxMm(shape.paths);
  const keepouts = computeKeepouts(
    doc,
    buildNetClearanceMap(doc),
    copperLayerOf(art.side),
    art.netId,
    clipBox,
  );
  const paths = keepouts.length > 0 ? subtractPaths(shape.paths, keepouts) : shape.paths;
  return buildCompiledArt(art, shape, paths);
}

interface PreparedArt {
  art: ArtItem;
  shape: ArtShape;
  key?: string;
}

function prepareArtItems(doc: BoardDocument) {
  const prepared: PreparedArt[] = [];
  const groupBoxes = new Map<string, BBox2D | undefined>();
  for (const item of doc.art) {
    const art = resolveAnchoredArt(doc, item);
    const shape = artShape(art);
    const isCopper = COPPER_INTENT_RECIPES.has(art.finishRecipe);
    const key = isCopper ? `${copperLayerOf(art.side)}:${art.netId ?? ""}` : undefined;
    if (key !== undefined) {
      groupBoxes.set(key, mergeBoxes(groupBoxes.get(key), pathsBoxMm(shape.paths)));
    }
    prepared.push({ art, shape, key });
  }
  return { prepared, groupBoxes };
}

function computeAllArtUncached(doc: BoardDocument): CompiledArt {
  const { prepared, groupBoxes } = prepareArtItems(doc);
  const netMap = groupBoxes.size > 0 ? buildNetClearanceMap(doc) : new Map<string, number>();
  const keepoutCache = new Map<string, Paths64>();
  const layers: CompiledArtLayer[] = [];
  const issues: DrcViolation[] = [];
  for (const entry of prepared) {
    const finalPaths = applyEntryKeepout(doc, netMap, entry, groupBoxes, keepoutCache);
    const compiled = buildCompiledArt(entry.art, entry.shape, finalPaths);
    layers.push(...compiled.layers);
    issues.push(...compiled.issues);
  }
  return { layers, issues };
}

function applyEntryKeepout(
  doc: BoardDocument,
  netMap: Map<string, number>,
  entry: PreparedArt,
  groupBoxes: Map<string, BBox2D | undefined>,
  keepoutCache: Map<string, Paths64>,
): Paths64 {
  if (entry.key === undefined) {
    return entry.shape.paths;
  }
  let keepouts = keepoutCache.get(entry.key);
  if (keepouts === undefined) {
    const layer = copperLayerOf(entry.art.side);
    keepouts = computeKeepouts(doc, netMap, layer, entry.art.netId, groupBoxes.get(entry.key));
    keepoutCache.set(entry.key, keepouts);
  }
  return keepouts.length > 0 ? subtractPaths(entry.shape.paths, keepouts) : entry.shape.paths;
}

function hashPolygonGeometry(h: Hasher, g: Extract<ArtGeometry, { kind: "polygon" }>): void {
  hashPoints(h, g.points);
  mixInt(h, g.holes?.length ?? 0);
  for (const hole of g.holes ?? []) {
    hashPoints(h, hole);
  }
}

function hashPolylineGeometry(h: Hasher, g: Extract<ArtGeometry, { kind: "polyline" }>): void {
  hashPoints(h, g.points);
  mixNum(h, g.widthMm);
  mixInt(h, g.closed ? 1 : 0);
}

function hashMotifGeometry(
  h: Hasher,
  g: Exclude<ArtGeometry, { kind: "polygon" | "polyline" }>,
): void {
  switch (g.kind) {
    case "text": {
      hashTextGeometry(h, g);
      return;
    }
    case "radial-ticks": {
      hashRadialTicks(h, g);
      return;
    }
    case "linear-ruler": {
      hashLinearRuler(h, g);
      return;
    }
    default: {
      hashHalftone(h, g);
    }
  }
}

function hashArtGeometry(h: Hasher, g: ArtGeometry): void {
  mixStr(h, g.kind);
  if (g.kind === "polygon") {
    hashPolygonGeometry(h, g);
    return;
  }
  if (g.kind === "polyline") {
    hashPolylineGeometry(h, g);
    return;
  }
  hashMotifGeometry(h, g);
}

function hashTextGeometry(h: Hasher, g: Extract<ArtGeometry, { kind: "text" }>): void {
  mixStr(h, g.text);
  mixNum(h, g.x);
  mixNum(h, g.y);
  mixNum(h, g.fontSizeMm);
  mixNum(h, g.rotDeg);
  mixStr(h, g.fontFamily ?? "");
  mixInt(h, g.pill ? 1 : 0);
  mixInt(h, g.knockout ? 1 : 0);
}

function hashRadialTicks(h: Hasher, g: Extract<ArtGeometry, { kind: "radial-ticks" }>): void {
  mixNum(h, g.cx);
  mixNum(h, g.cy);
  mixNum(h, g.innerRadiusMm);
  mixNum(h, g.outerRadiusMm);
  mixInt(h, g.count);
  mixNum(h, g.startAngleDeg);
  mixNum(h, g.endAngleDeg);
  mixInt(h, g.majorEvery);
  mixNum(h, g.majorLengthMm);
  mixNum(h, g.strokeWidthMm);
  mixStr(h, (g.labels ?? []).join("|"));
}

function hashLinearRuler(h: Hasher, g: Extract<ArtGeometry, { kind: "linear-ruler" }>): void {
  mixNum(h, g.x);
  mixNum(h, g.y);
  mixNum(h, g.lengthMm);
  mixInt(h, g.count);
  mixInt(h, g.majorEvery);
  mixNum(h, g.tickHeightMm);
  mixNum(h, g.strokeWidthMm);
  mixNum(h, g.rotDeg);
}

function hashHalftone(h: Hasher, g: Extract<ArtGeometry, { kind: "halftone" }>): void {
  mixNum(h, g.x);
  mixNum(h, g.y);
  mixNum(h, g.widthMm);
  mixNum(h, g.heightMm);
  mixInt(h, g.dots.length);
  for (const d of g.dots) {
    mixNum(h, d.x);
    mixNum(h, d.y);
    mixNum(h, d.r);
  }
}

function hashAnchor(h: Hasher, doc: BoardDocument, art: ArtItem): void {
  if (art.anchorComponentId === undefined) {
    mixInt(h, 0);
    return;
  }
  mixStr(h, art.anchorComponentId);
  mixNum(h, art.anchorOffset?.x ?? 0);
  mixNum(h, art.anchorOffset?.y ?? 0);
  const comp = doc.components.find((c) => c.id === art.anchorComponentId);
  if (comp) {
    mixNum(h, comp.x);
    mixNum(h, comp.y);
    mixNum(h, comp.rotDeg);
    mixStr(h, comp.side);
  }
}

function hashCopperContext(h: Hasher, doc: BoardDocument): void {
  mixNum(h, doc.rules.minClearanceMm);
  mixInt(h, doc.nets.length);
  for (const n of doc.nets) {
    mixStr(h, n.id);
    mixNum(h, n.clearanceMm ?? -1);
  }
  hashTracks(h, doc.routes.tracks);
  hashVias(h, doc.routes.vias);
  hashComponents(h, doc);
  hashHoles(h, doc);
}

function hashTracks(h: Hasher, tracks: TrackSegment[]): void {
  mixInt(h, tracks.length);
  for (const t of tracks) {
    mixStr(h, t.netId);
    mixStr(h, t.layer);
    mixStr(h, t.kind);
    mixNum(h, t.widthMm);
    hashPointOpt(h, t.start);
    hashPointOpt(h, t.end);
    hashPointOpt(h, t.mid);
    hashPointOpt(h, t.cp1);
    hashPointOpt(h, t.cp2);
  }
}

function hashVias(h: Hasher, vias: BoardDocument["routes"]["vias"]): void {
  mixInt(h, vias.length);
  for (const v of vias) {
    mixStr(h, v.netId);
    mixStr(h, v.layers[0]);
    mixStr(h, v.layers[1]);
    mixNum(h, v.x);
    mixNum(h, v.y);
    mixNum(h, v.diameterMm);
  }
}

function hashComponents(h: Hasher, doc: BoardDocument): void {
  const seen = new Set<string>();
  mixInt(h, doc.components.length);
  for (const c of doc.components) {
    mixStr(h, c.footprintId);
    mixStr(h, c.side);
    mixNum(h, c.x);
    mixNum(h, c.y);
    mixNum(h, c.rotDeg);
    hashFootprintOnce(h, doc, c.footprintId, seen);
    hashPinNets(h, c.pinNets);
  }
}

function hashHoles(h: Hasher, doc: BoardDocument): void {
  const drills = boardDrills(doc.board);
  mixInt(h, drills.length);
  for (const m of drills) {
    mixNum(h, m.x);
    mixNum(h, m.y);
    mixNum(h, holeDiameter(m));
  }
}

function hashArtItem(h: Hasher, doc: BoardDocument, item: ArtItem): boolean {
  mixStr(h, item.id);
  mixStr(h, item.side);
  mixStr(h, item.finishRecipe);
  mixStr(h, item.netId ?? "");
  mixInt(h, item.isolatedCopper ? 1 : 0);
  hashAnchor(h, doc, item);
  hashArtGeometry(h, item.geometry);
  return COPPER_INTENT_RECIPES.has(item.finishRecipe);
}

function artStamp(doc: BoardDocument): string {
  const h = createHasher();
  let needsCopper = false;
  mixInt(h, doc.art.length);
  for (const item of doc.art) {
    if (hashArtItem(h, doc, item)) {
      needsCopper = true;
    }
  }
  if (needsCopper) {
    hashCopperContext(h, doc);
  }
  return `${h.h1}:${h.h2}:${h.n}`;
}

function cloneCompiledArt(compiled: CompiledArt): CompiledArt {
  return {
    layers: compiled.layers.map((l) => ({ ...l })),
    issues: [...compiled.issues],
  };
}

export function compileAllArt(doc: BoardDocument): CompiledArt {
  if (doc.art.length === 0) {
    return { layers: [], issues: [] };
  }
  const stamp = artStamp(doc);
  const cached = artDocCache.get(doc);
  if (cached && cached.stamp === stamp) {
    return cloneCompiledArt(cached.result);
  }
  const result = computeAllArtUncached(doc);
  artDocCache.set(doc, { stamp, result });
  return cloneCompiledArt(result);
}
