import type {
  BoardDocument,
  BoardLayer,
  ClosedContour,
  ComponentInstance,
  ContourEdge,
  FootprintGraphic,
  Pad,
  Point2D,
  TrackSegment,
} from "../../types.ts";
import { fromPaths64, offsetPaths, polygonsWithHoles, toPaths64 } from "../art/geometry.ts";
import { compileAllArt } from "../art/recipes.ts";
import { textGeometryPolygons } from "../art/typography.ts";
import { checkFootprintCopper } from "../footprints/editor.ts";
import {
  pointInPolygon,
  pointsBBox,
  polygonArea,
  signedArea,
  slotLands,
} from "../model/geometry.ts";
import { stackupConflict } from "../model/stackup.ts";
import { arcPoints, getBoardCopper, nm as roundedNm, padShape } from "../routing/connectivity.ts";
import { circleThrough, closedEdges, transform } from "./dxf-svg.ts";
import { padsOf, placedLayer } from "./excellon.ts";

type Polarity = "dark" | "clear";

export interface ArtLayer {
  layer: BoardLayer;
  points: Point2D[];
  polarity: Polarity;
  holes?: Point2D[][];
}

export interface GerberOptions {
  artLayers?: ArtLayer[];
}

interface Layer {
  ext: string;
  layer: BoardLayer;
  fn: string;
}

function layers(count: number): Layer[] {
  const inner: Layer[] = [
    { layer: "In1.Cu", ext: "G1", fn: "Copper,L2,Inr" },
    { layer: "In2.Cu", ext: "G2", fn: "Copper,L3,Inr" },
  ];
  return [
    { layer: "F.Cu", ext: "GTL", fn: "Copper,L1,Top" },
    ...(count === 4 ? inner : []),
    { layer: "B.Cu", ext: "GBL", fn: `Copper,L${count},Bot` },
    { layer: "F.Mask", ext: "GTS", fn: "Soldermask,Top" },
    { layer: "B.Mask", ext: "GBS", fn: "Soldermask,Bot" },
    { layer: "F.SilkS", ext: "GTO", fn: "Legend,Top" },
    { layer: "B.SilkS", ext: "GBO", fn: "Legend,Bot" },
    { layer: "F.Paste", ext: "GTP", fn: "Paste,Top" },
    { layer: "B.Paste", ext: "GBP", fn: "Paste,Bot" },
    { layer: "Edge.Cuts", ext: "GKO", fn: "Profile,NP" },
  ];
}

export function boardName(doc: BoardDocument) {
  return doc.meta.name.replace(/[^A-Za-z0-9_-]+/g, "_") || "board";
}

function fitsGerber(nanometers: number) {
  return Math.abs(nanometers) < 10_000_000_000;
}

function nm(n: number) {
  const result = roundedNm(n);
  if (!fitsGerber(result)) {
    throw new RangeError("Gerber 4.6 overflow");
  }
  return result;
}

function xy(p: Point2D) {
  return `X${nm(p.x)}Y${nm(p.y)}`;
}

function mm(n: number) {
  return (nm(n) / 1_000_000).toFixed(6);
}

function circle(d: number) {
  return `C,${mm(d)}`;
}

function close(points: Point2D[]) {
  const [p] = points;
  const last = points.at(-1);
  return p && (last?.x !== p.x || last.y !== p.y) ? [...points, p] : points;
}

interface VoidRing {
  first: Point2D;
  ring: Point2D[];
}

function leftmost(points: Point2D[]): VoidRing {
  const ring = close(points).slice(0, -1);
  const [first] = ring.toSorted((a, b) => a.x - b.x || a.y - b.y);
  if (!first) {
    throw new Error("Empty region hole");
  }
  const index = ring.indexOf(first);
  return { first, ring: [...ring.slice(index), ...ring.slice(0, index), first] };
}

function* crossings(path: Point2D[], y: number) {
  for (const [index, b] of path.entries()) {
    const a = path[index - 1];
    if (a && y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y)) {
      const x =
        a.y === b.y
          ? Math.max(a.x, b.x)
          : Math.round(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
      yield { x, index };
    }
  }
}

function cutTo(path: Point2D[], { first, ring }: VoidRing) {
  let x = -Infinity;
  let index = 0;
  for (const hit of crossings(path, first.y)) {
    if (hit.x <= first.x && hit.x > x) {
      ({ x, index } = hit);
    }
  }
  if (!index) {
    throw new Error("Hole outside Gerber region");
  }
  return { index, bridge: { x, y: first.y }, ring };
}

function cutRows(path: Point2D[], ring: Point2D[], pending: VoidRing[]) {
  const { minY, maxY } = pointsBBox(ring);
  const vertices = [...path, ...ring, ...pending.flatMap((hole) => hole.ring)];
  const levels = new Set(vertices.filter((p) => minY <= p.y && p.y <= maxY).map((p) => p.y));
  const rows = [];
  let bottom = minY;
  for (const top of [...levels].toSorted((a, b) => a - b)) {
    const y = Math.round((top + bottom) / 2);
    if (bottom < y && y < top) {
      rows.push({ y, height: top - bottom });
    }
    bottom = top;
  }
  return rows.toSorted((a, b) => b.height - a.height);
}

function blocked(first: Point2D, hole: VoidRing) {
  return (
    hole.first.x < first.x && [...crossings(hole.ring, first.y)].some((hit) => hit.x < first.x)
  );
}

function alternateCut(path: Point2D[], ring: Point2D[], pending: VoidRing[]) {
  for (const { y } of cutRows(path, ring, pending)) {
    const [hit] = [...crossings(ring, y)].toSorted((a, b) => a.x - b.x);
    if (!hit) {
      throw new Error("Empty Gerber scanline");
    }
    const first = { x: hit.x, y };
    if (!pending.some((hole) => blocked(first, hole))) {
      const loop = [first, ...ring.slice(hit.index), ...ring.slice(1, hit.index), first];
      return cutTo(path, { first, ring: loop });
    }
  }
  throw new Error("No unobstructed Gerber cut-in");
}

function joinHole(path: Point2D[], hole: VoidRing, pending: VoidRing[]) {
  const cut = cutTo(path, hole);
  // Gerber §4.10.3 forbids a third segment ending at a cut endpoint.
  const visits = path.filter((p, i) => i > 0 && p.x === cut.bridge.x && p.y === cut.bridge.y);
  const { index, bridge, ring } = visits.length > 1 ? alternateCut(path, hole.ring, pending) : cut;
  return [...path.slice(0, index), bridge, ...ring, bridge, ...path.slice(index)];
}

// RS-274X unions separate contours. Retrace the bridge exactly to leave the hole unpainted.
function cutIns(points: Point2D[], holes: Point2D[][]) {
  const [outer = [], ...voids] = toPaths64([points, ...holes]);
  let path = close(outer);
  const winding = Math.sign(signedArea(path));
  const rings = voids
    .map((hole) => leftmost(Math.sign(signedArea(hole)) === winding ? hole.toReversed() : hole))
    .toSorted((a, b) => a.first.x - b.first.x);
  for (let hole = rings.shift(); hole; hole = rings.shift()) {
    path = joinHole(path, hole, rings);
  }
  const unique = path.filter((p, i) => p.x !== path[i - 1]?.x || p.y !== path[i - 1]?.y);
  return fromPaths64([unique])[0] ?? [];
}

class Plot {
  private readonly apertures = new Map<string, number>();
  private readonly definitions: string[] = [];
  readonly body: string[] = [];
  private polarity: Polarity = "dark";
  use(spec: string) {
    let id = this.apertures.get(spec);
    if (!id) {
      id = 10 + this.apertures.size;
      this.apertures.set(spec, id);
      const macro = spec.includes("*");
      if (macro) {
        this.definitions.push(`%AMPad${id}*${spec}%`);
      }
      const type = macro ? `Pad${id}` : spec;
      this.definitions.push(`%ADD${id}${type}*%`);
    }
    this.body.push(`D${id}*`);
  }

  set(polarity: Polarity) {
    if (this.polarity !== polarity) {
      this.body.push(polarity === "dark" ? "%LPD*%" : "%LPC*%");
      this.polarity = polarity;
    }
  }

  flash(p: Point2D, spec: string) {
    this.use(spec);
    this.body.push(`${xy(p)}D03*`);
  }

  stroke(points: Point2D[], width: number) {
    this.use(circle(width));
    this.path(points);
  }

  path(points: Point2D[]) {
    const [first, ...rest] = points;
    if (first) {
      this.body.push(`G01${xy(first)}D02*`);
    }
    for (const p of rest) {
      this.body.push(`${xy(p)}D01*`);
    }
  }

  region(points: Point2D[], polarity: Polarity = "dark", holes: Point2D[][] = []) {
    if (points.length < 3) {
      throw new Error("Invalid Gerber region");
    }
    this.set(polarity);
    this.body.push("G36*");
    this.path(cutIns(points, holes));
    this.body.push("G37*");
    this.set("dark");
  }

  regions(paths: Point2D[][], polarity: Polarity = "dark") {
    for (const { outer, holes } of polygonsWithHoles(paths, false)) {
      this.region(outer, polarity, holes);
    }
  }

  file(fn: string) {
    const polarity = fn.startsWith("Soldermask,") ? "Negative" : "Positive";
    return [
      "%TF.GenerationSoftware,pancb,pancb,1*%",
      `%TF.FileFunction,${fn}*%`,
      `%TF.FilePolarity,${polarity}*%`,
      "%FSLAX46Y46*%",
      "%MOMM*%",
      ...this.definitions,
      "%LPD*%",
      "G75*",
      ...this.body,
      "M02*",
      "",
    ].join("\n");
  }
}

type Cubic = Extract<ContourEdge, { kind: "bezier" }>;

function cubicPoint(a: Point2D, e: Cubic, t: number) {
  const v = 1 - t;
  return {
    x: v ** 3 * a.x + 3 * v * v * t * e.cp1.x + 3 * v * t * t * e.cp2.x + t ** 3 * e.to.x,
    y: v ** 3 * a.y + 3 * v * v * t * e.cp1.y + 3 * v * t * t * e.cp2.y + t ** 3 * e.to.y,
  };
}

export function flattenCubic(a: Point2D, e: Cubic) {
  const points = [a, e.cp1, e.cp2, e.to];
  let length = 0;
  for (const [i, p] of points.entries()) {
    const next = points[i + 1] ?? p;
    length += Math.hypot(next.x - p.x, next.y - p.y);
  }
  const count = Math.max(1, Math.ceil(Math.sqrt(length * 150)));
  return Array.from({ length: count }, (_, i) => cubicPoint(a, e, (i + 1) / count));
}

function drawLines(plot: Plot, points: Point2D[]) {
  for (const p of points) {
    plot.body.push(`G01${xy(p)}D01*`);
  }
}

function drawEdge(plot: Plot, a: Point2D, e: ContourEdge) {
  if (e.kind !== "arc") {
    drawLines(plot, e.kind === "line" ? [e.to] : flattenCubic(a, e));
    return;
  }
  const { center, clockwise } = circleThrough(a, e.mid, e.to);
  const i = roundedNm(center.x) - nm(a.x);
  const j = roundedNm(center.y) - nm(a.y);
  if (!fitsGerber(i) || !fitsGerber(j)) {
    drawLines(plot, arcPoints(a, e.mid, e.to).slice(1));
    return;
  }
  const mode = clockwise ? "G02" : "G03";
  plot.body.push(`${mode}${xy(e.to)}I${i}J${j}D01*`);
}

function drawLoop(plot: Plot, loop: ClosedContour) {
  plot.use(circle(0.05));
  let from = loop.start;
  plot.body.push(`G01${xy(from)}D02*`);
  for (const edge of closedEdges(loop)) {
    drawEdge(plot, from, edge);
    from = edge.to;
  }
}

function trackEdge(t: TrackSegment): ContourEdge {
  if (t.kind === "arc" && t.mid) {
    return { kind: "arc", to: t.end, mid: t.mid };
  }
  if (t.kind === "bezier" && t.cp1 && t.cp2) {
    return { kind: "bezier", to: t.end, cp1: t.cp1, cp2: t.cp2 };
  }
  if (t.kind !== "line") {
    throw new Error(`Incomplete track ${t.id}`);
  }
  return { kind: "line", to: t.end };
}

interface Pour {
  path: Point2D[];
  holes: Point2D[][];
  area: number;
  filled: boolean;
}

function drawPour(plot: Plot, paths: Point2D[][]) {
  const sorted = paths
    .map((path) => ({ path, area: polygonArea(path) }))
    .toSorted((a, b) => b.area - a.area);
  const rings: Pour[] = [];
  for (const { path, area } of sorted) {
    const [p] = path;
    if (!p) {
      throw new Error("Empty copper ring");
    }
    const parent = rings.findLast((other) => other.area > area && pointInPolygon(p, other.path));
    if (parent?.filled) {
      parent.holes.push(path);
    }
    rings.push({ path, area, holes: [], filled: !parent?.filled });
  }
  for (const ring of rings.filter((item) => item.filled)) {
    plot.region(ring.path, "dark", ring.holes);
  }
}

function routes(plot: Plot, doc: BoardDocument, layer: BoardLayer) {
  const { zones, tracks, vias } = doc.routes;
  for (const z of zones
    .filter((item) => item.layer === layer)
    .toSorted((a, b) => a.priority - b.priority)) {
    if (!z.filledPolygons) {
      throw new Error(`Refill copper zone ${z.id} before export`);
    }
    drawPour(plot, z.filledPolygons);
  }
  for (const t of tracks.filter((item) => item.layer === layer)) {
    plot.use(circle(t.widthMm));
    plot.body.push(`G01${xy(t.start)}D02*`);
    drawEdge(plot, t.start, trackEdge(t));
  }
  for (const v of vias) {
    plot.flash(v, circle(v.diameterMm));
  }
}

function rectangle(w: number, h: number, delta = 0) {
  const a = w / 2;
  const b = h / 2;
  const d = delta / 2;
  return [
    { x: -a - d, y: -b },
    { x: a + d, y: -b },
    { x: a - d, y: b },
    { x: -a + d, y: b },
  ];
}

function outlineMacro(points: Point2D[], rotation: number) {
  const coords = close(points).flatMap((p) => [mm(p.x), mm(p.y)]);
  return `4,1,${points.length},${coords.join(",")},${mm(rotation)}*`;
}

function rounded(w: number, h: number, r: number, rot: number) {
  const angle = mm(rot);
  const dx = w - 2 * r;
  const dy = h - 2 * r;
  const bars = [];
  if (dx > 0) {
    bars.push(`21,1,${mm(dx)},${mm(h)},0,0,${angle}*`);
  }
  if (dy > 0) {
    bars.push(`21,1,${mm(w)},${mm(dy)},0,0,${angle}*`);
  }
  const corners = rectangle(dx, dy).map((p) => `1,1,${mm(2 * r)},${mm(p.x)},${mm(p.y)},${angle}*`);
  return [...bars, ...corners].join("");
}

function aperture(p: Pad, w: number, h: number) {
  if (p.shape === "circle") {
    return circle(w);
  }
  if (p.shape === "trapezoid") {
    return outlineMacro(rectangle(w, h, p.trapezoidDeltaMm), p.rotDeg);
  }
  if (p.shape === "roundrect") {
    const r = Math.min(w, h) * Math.min(0.5, p.roundRectRatio ?? 0.25);
    if (r > 0) {
      return rounded(w, h, r, p.rotDeg);
    }
  }
  return simpleAperture(p, w, h);
}

function simpleAperture(p: Pad, w: number, h: number) {
  if (p.shape === "oval" && p.rotDeg) {
    return rounded(w, h, Math.min(w, h) / 2, p.rotDeg);
  }
  if (p.rotDeg) {
    return outlineMacro(rectangle(w, h), p.rotDeg);
  }
  return `${p.shape === "oval" ? "O" : "R"},${mm(w)}X${mm(h)}`;
}

function segmentPaste(plot: Plot, p: Pad, w: number, h: number) {
  const grid = p.pasteSegmented;
  if (!grid) {
    return;
  }
  const { rows, cols, gapMm } = grid;
  const dx = (w + gapMm) / cols;
  const dy = (h + gapMm) / rows;
  if (dx <= gapMm || dy <= gapMm) {
    throw new Error("Invalid paste grid");
  }
  const spec = aperture(p, dx - gapMm, dy - gapMm);
  for (let i = 0; i < rows * cols; i += 1) {
    const local = {
      x: ((i % cols) - (cols - 1) / 2) * dx,
      y: (Math.floor(i / cols) - (rows - 1) / 2) * dy,
    };
    plot.flash(transform(local, p, p.rotDeg), spec);
  }
}

function expansion(p: Pad, layer: BoardLayer, paste: boolean) {
  const margin = paste ? p.pasteMarginMm : p.maskExpandMm;
  return layer.endsWith(".Cu") ? 0 : 2 * (margin ?? 0);
}

function drawPad(plot: Plot, p: Pad, layer: BoardLayer) {
  if (!p.layers.includes(layer) || (p.mount === "npth" && !layer.endsWith(".Mask"))) {
    return;
  }
  const paste = layer.endsWith(".Paste");
  const extra = expansion(p, layer, paste);
  const w = p.widthMm + extra;
  const h = p.heightMm + extra;
  if (p.shape === "polygon") {
    polygonPad(plot, p, extra / 2);
  } else if (w > 0 && h > 0) {
    padImage(plot, p, paste, w, h);
  }
}

function polygonPad(plot: Plot, p: Pad, margin: number) {
  const outline = padShape(p);
  const paths = margin === 0 ? outline : offsetPaths(outline, margin);
  plot.regions(fromPaths64(paths).map((ring) => ring.map((pt) => transform(pt, p, p.rotDeg))));
}

function padImage(plot: Plot, p: Pad, paste: boolean, w: number, h: number) {
  if (paste && p.pasteSegmented) {
    segmentPaste(plot, p, w, h);
  } else {
    plot.flash(p, aperture(p, w, h));
  }
}

function compiledLayers(doc: BoardDocument): ArtLayer[] {
  return compileAllArt(doc).layers.flatMap(({ layer, polarity, polygons }) =>
    polygonsWithHoles(polygons, false).map(({ outer, holes }) => ({
      layer,
      polarity,
      points: outer,
      holes,
    })),
  );
}

function artwork(plot: Plot, layer: BoardLayer, compiled: ArtLayer[]) {
  const shapes = compiled.filter((item) => item.layer === layer);
  if (layer === "Edge.Cuts") {
    for (const ring of shapes.flatMap((a) => [a.points, ...(a.holes ?? [])])) {
      plot.stroke(close(ring), 0.05);
    }
    return;
  }
  for (const a of shapes) {
    plot.region(a.points, a.polarity, a.holes);
  }
}

function graphicText(plot: Plot, g: FootprintGraphic, c: ComponentInstance) {
  const { polygons } = textGeometryPolygons({
    kind: "text",
    ...(g.points?.[0] ?? g.center ?? { x: 0, y: 0 }),
    text: g.text ?? "",
    rotDeg: 0,
    fontSizeMm: g.fontSizeMm ?? 1,
  });
  const paths = polygons.map((path) =>
    path.map((p) => transform(p, c, c.rotDeg, c.side === "bottom")),
  );
  plot.regions(paths);
}

function graphicPoints(g: FootprintGraphic) {
  const points = g.points ?? [];
  const [a, b] = points;
  if (g.kind === "rect" && a && b) {
    return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a];
  }
  return g.kind === "polygon" ? close(points) : points;
}

function graphic(plot: Plot, g: FootprintGraphic, c: ComponentInstance) {
  const points = graphicPoints(g).map((p) => transform(p, c, c.rotDeg, c.side === "bottom"));
  const origin = transform(g.center ?? { x: 0, y: 0 }, c, c.rotDeg, c.side === "bottom");
  if (g.kind === "text") {
    graphicText(plot, g, c);
  } else if (g.kind === "circle") {
    graphicCircle(plot, g, origin);
  } else {
    graphicStroke(plot, g, points);
  }
}

function graphicStroke(plot: Plot, g: FootprintGraphic, points: Point2D[]) {
  const [a, m, b] = points;
  if (g.kind === "arc" && a && m && b) {
    plot.stroke([a], g.widthMm);
    drawEdge(plot, a, { kind: "arc", mid: m, to: b });
  } else if (g.fill) {
    plot.region(points);
  } else {
    plot.stroke(points, g.widthMm);
  }
}

function graphicCircle(plot: Plot, g: FootprintGraphic, center: Point2D) {
  const r = g.radiusMm ?? 0;
  if (g.fill) {
    plot.flash(center, circle(r * 2));
    return;
  }
  const a = { x: center.x + r, y: center.y };
  const b = { x: center.x - r, y: center.y };
  plot.stroke([a], g.widthMm);
  drawEdge(plot, a, { kind: "arc", to: b, mid: { x: center.x, y: center.y + r } });
  drawEdge(plot, b, { kind: "arc", to: a, mid: { x: center.x, y: center.y - r } });
}

function attributedPad(plot: Plot, c: ComponentInstance, p: Pad, layer: BoardLayer) {
  const copper = layer.endsWith(".Cu");
  const through = p.mount === "tht" && copper;
  const pad = through && !p.layers.includes(layer) ? { ...p, layers: [...p.layers, layer] } : p;
  const mark = copper && p.mount !== "npth" && pad.layers.includes(layer);
  if (mark) {
    const key = [c.ref, p.number].map((s) => s.replaceAll(/[^a-zA-Z0-9._+-]/g, "_")).join(",");
    plot.body.push(`%TO.P,${key}*%`);
  }

  drawPad(plot, pad, layer);
  if (mark) {
    plot.body.push("%TD*%");
  }
}

function components(plot: Plot, doc: BoardDocument, layer: BoardLayer) {
  for (const c of doc.components) {
    const fp = doc.footprints[c.footprintId];
    for (const p of padsOf(doc, c)) {
      attributedPad(plot, c, p, layer);
    }
    const graphics =
      fp?.graphics.filter((g) => placedLayer(g.layer, c.side === "bottom") === layer) ?? [];
    for (const g of graphics) {
      graphic(plot, g, c);
    }
  }
}

function clipSilk(plot: Plot, doc: BoardDocument, layer: BoardLayer) {
  const copper = layer === "F.SilkS" ? "F.Cu" : "B.Cu";
  const pads = getBoardCopper(doc).route.filter(
    (i) => i.kind === "pad" && i.layers.includes(copper),
  );
  for (const item of pads) {
    const gap = Math.max(doc.rules.minSilkToPadMm, item.pad?.maskExpandMm ?? 0);
    plot.regions(fromPaths64(offsetPaths(item.paths, gap)), "clear");
  }
}

function platedLands(plot: Plot, doc: BoardDocument) {
  for (const hole of doc.board.mountingHoles) {
    if (hole.plated && hole.padMm) {
      plot.flash(hole, circle(hole.padMm));
    }
  }
  for (const { start, end, widthMm } of slotLands(doc.board.slots)) {
    plot.stroke([start, end], widthMm);
  }
}

function boardFeatures(plot: Plot, doc: BoardDocument, layer: BoardLayer) {
  if (layer === "Edge.Cuts") {
    for (const loop of [doc.board.outline, ...doc.board.cutouts]) {
      drawLoop(plot, loop);
    }
  }
  if (layer.endsWith(".Cu")) {
    routes(plot, doc, layer);
  }
  if (layer.endsWith(".Cu") || layer.endsWith(".Mask")) {
    platedLands(plot, doc);
  }
}

function emitLayer(doc: BoardDocument, { fn, layer }: Layer, art: ArtLayer[]) {
  const plot = new Plot();
  boardFeatures(plot, doc, layer);
  components(plot, doc, layer);
  artwork(plot, layer, art);
  if (doc.rules.autoClipSilk && layer.endsWith(".SilkS") && plot.body.length) {
    clipSilk(plot, doc, layer);
  }
  return plot.file(fn);
}

function checkedStack(doc: BoardDocument) {
  const conflict = stackupConflict(doc);
  if (conflict) {
    throw new Error(`${conflict.id} uses ${conflict.layer} outside the board stackup`);
  }
  const stack = layers(doc.stackup.layers);
  for (const route of [...doc.routes.tracks, ...doc.routes.zones]) {
    if (!stack.some(({ layer }) => layer === route.layer)) {
      throw new Error(`${route.id} uses ${route.layer} outside the board stackup`);
    }
  }
  for (const via of doc.routes.vias) {
    if (!via.layers.includes("F.Cu") || !via.layers.includes("B.Cu")) {
      throw new Error(`Unsupported via ${via.id}: only through vias can be exported`);
    }
  }
  return stack;
}

export function emitGerberLayers(
  doc: BoardDocument,
  options: GerberOptions = {},
): Record<string, string> {
  checkFootprintCopper(doc);
  const stack = checkedStack(doc);
  const art = options.artLayers ?? compiledLayers(doc);
  return Object.fromEntries(
    stack.map((l) => [`${boardName(doc)}.${l.ext}`, emitLayer(doc, l, art)]),
  );
}
