import { crc32, deflateSync } from "node:zlib";

import type {
  FootprintGraphic,
  BoardDocument,
  MaskColor,
  ClosedContour,
  Point2D,
  ContourEdge,
  ArtGeometry,
  ArtItem,
  ComponentInstance,
  Pad,
  TrackSegment,
  BodyPrimitive3D,
} from "../types.ts";

export const maskColors: Record<MaskColor, string> = {
  "matte-black": "#272932",
  black: "#171922",
  green: "#136448",
  blue: "#175da1",
  white: "#e5e6db",
  "matte-white": "#deded8",
  red: "#a42c38",
  yellow: "#e4bf33",
  purple: "#5b387e",
};

export function artCutouts(doc: BoardDocument): ClosedContour[] {
  const loops: ClosedContour[] = [];
  for (const item of doc.art) {
    if (item.finishRecipe === "cutout" && item.geometry.kind === "polygon") {
      const [start, ...rest] = item.geometry.points;
      loops.push(polygonLoop(start, rest));
    }
  }
  return loops;
}

function polygonLoop(start: Point2D | undefined, rest: Point2D[]): ClosedContour {
  if (!start) {
    throw new Error("Missing cutout vertices");
  }
  return { start, edges: rest.map((to) => ({ kind: "line", to })) };
}

export interface RenderOptions {
  view: "top" | "bottom" | "3d";
  width?: number;
  height?: number;
  backlight?: boolean;
}

type Point = Point2D;

const bg = "#15181f";

const tau = 2 * Math.PI;

function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng({ width, height, stride, pixels }: Raster) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2], 8);
  filterRows(pixels, stride);
  return new Uint8Array(
    Buffer.concat([
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(pixels)),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

function filterRows(pixels: Uint8Array, stride: number) {
  for (let row = 0; row < pixels.length; row += stride) {
    pixels[row] = 1;
    // PNG Sub needs the unfiltered pixel to the left.
    for (let i = row + stride - 1; i > row + 3; i -= 1) {
      pixels[i] = (pixels[i] ?? 0) - (pixels[i - 3] ?? 0);
    }
  }
}

function mapLocal(p: Point, at: Point, degrees: number, flip = false) {
  const a = (degrees * tau) / 360;
  const x = flip ? -p.x : p.x;
  return {
    x: at.x + x * Math.cos(a) - p.y * Math.sin(a),
    y: at.y + x * Math.sin(a) + p.y * Math.cos(a),
  };
}

function polar(p: Point, r: number, a: number) {
  return { x: p.x + r * Math.cos(a), y: p.y + r * Math.sin(a) };
}

function arcCenter(a: Point, m: Point, b: Point) {
  const x = m.x - a.x;
  const y = m.y - a.y;
  const u = b.x - a.x;
  const v = b.y - a.y;
  const d = 2 * (x * v - y * u);
  const s = (x * x + y * y) / d;
  const t = (u * u + v * v) / d;
  return { x: a.x + s * v - t * y, y: a.y + t * x - s * u, ccw: d > 0 };
}

function arc(a: Point, m: Point, b: Point) {
  const c = arcCenter(a, m, b);
  const r = Math.hypot(a.x - c.x, a.y - c.y);
  const start = Math.atan2(a.y - c.y, a.x - c.x);
  const span = Math.atan2(b.y - c.y, b.x - c.x) - start;
  const sweep = c.ccw ? (span + tau) % tau : (span - tau) % tau;
  const n = Math.max(2, Math.ceil(Math.abs(sweep) * Math.sqrt(r / 0.04)));
  return Array.from({ length: n }, (_, i) => polar(c, r, start + (sweep * (i + 1)) / n));
}

function blend(a: Point, b: Point, t: number) {
  return { x: a.x * (1 - t) + b.x * t, y: a.y * (1 - t) + b.y * t };
}

function cubic(a: Point, b: Point, c: Point, d: Point) {
  return Array.from({ length: 64 }, (_, i) => {
    const t = (i + 1) / 64;
    const mid = blend(b, c, t);
    return blend(blend(blend(a, b, t), mid, t), blend(mid, blend(c, d, t), t), t);
  });
}

function flatten(a: Point, e: ContourEdge) {
  if (e.kind === "arc") {
    return arc(a, e.mid, e.to);
  }
  if (e.kind === "bezier") {
    return cubic(a, e.cp1, e.cp2, e.to);
  }
  return [e.to];
}

function contour(loop: ClosedContour) {
  const points = [loop.start];
  let from = loop.start;
  for (const e of loop.edges) {
    points.push(...flatten(from, e));
    from = e.to;
  }
  return points;
}

function rectangle(p: Point, w: number, h: number) {
  return [
    { x: p.x - w / 2, y: p.y - h / 2 },
    { x: p.x + w / 2, y: p.y - h / 2 },
    { x: p.x + w / 2, y: p.y + h / 2 },
    { x: p.x - w / 2, y: p.y + h / 2 },
  ];
}

function disk(p: Point, r: number) {
  return Array.from({ length: 40 }, (_, i) => polar(p, r, (i * tau) / 40));
}

function capsule(a: Point, b: Point, r: number) {
  const theta = Math.atan2(b.y - a.y, b.x - a.x);
  return [a, b].flatMap((p, i) =>
    Array.from({ length: 17 }, (_, j) => polar(p, r, theta + Math.PI * (0.5 + i + j / 16))),
  );
}

function color(hex: string) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [Math.floor(n / 65_536), Math.floor(n / 256) % 256, n % 256];
}

function shaded(hex: string, shade: number) {
  const tint = color(hex)
    .map((n) =>
      Math.round(n * shade)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  return `#${tint}`;
}

function project(p: Point, o: RenderOptions, z: number) {
  if (o.view === "3d") {
    return { x: ((p.x - p.y) * Math.sqrt(3)) / 2, y: (p.x + p.y) / 2 + z };
  }
  return { x: o.view === "bottom" ? -p.x : p.x, y: p.y };
}

function bounds(points: Point[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.max(...ys),
    bottom: Math.min(...ys),
  };
}

function intersections(paths: Point[][], y: number) {
  const xs: number[] = [];
  for (const path of paths) {
    let a = path.at(-1);
    for (const b of path) {
      intersect(xs, a, b, y);
      a = b;
    }
  }
  return xs.toSorted((a, b) => a - b);
}

function intersect(xs: number[], a: Point | undefined, b: Point, y: number) {
  if (a && a.y > y !== b.y > y) {
    xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
  }
}

class Raster {
  readonly options: RenderOptions;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly stride: number;
  private readonly scale: number;
  private readonly x: number;
  private readonly y: number;
  constructor(o: RenderOptions, outline: Point[], t: number) {
    this.options = o;
    this.width = o.width ?? 1024;
    this.height = o.height ?? 768;
    if (
      !Number.isSafeInteger(this.width) ||
      !Number.isSafeInteger(this.height) ||
      this.width < 1 ||
      this.height < 1
    ) {
      throw new RangeError("Invalid image dimensions");
    }
    this.stride = this.width * 3 + 1;
    this.pixels = new Uint8Array(this.stride * this.height);
    const b = bounds(outline.flatMap((p) => [project(p, o, 0), project(p, o, -t)]));
    this.scale =
      Math.min(this.width / (b.right - b.left), this.height / (b.top - b.bottom)) *
      (o.view === "3d" ? 0.78 : 0.92);
    this.x = (this.width - (b.left + b.right) * this.scale) / 2;
    this.y = (this.height + (b.top + b.bottom) * this.scale) / 2;
    this.clear();
  }

  clear() {
    const rgb = color(bg);
    for (let i = 1; i < this.stride; i += 3) {
      this.pixels.set(rgb, i);
    }
    for (let i = this.stride; i < this.pixels.length; i += this.stride) {
      this.pixels.copyWithin(i, 0, this.stride);
    }
  }

  screen(p: Point, z: number) {
    const v = project(p, this.options, z);
    return { x: this.x + v.x * this.scale, y: this.y - v.y * this.scale };
  }

  fill(path: Point[], hex: string, z = 0, holes: Point[][] = []) {
    const shapes = [path, ...holes].map((ring) => ring.map((p) => this.screen(p, z)));
    this.scan(shapes, hex);
  }

  scan(shapes: Point[][], hex: string) {
    const b = bounds(shapes.flat());
    const rgb = color(hex);
    for (let y = Math.max(0, Math.floor(b.bottom)); y < Math.min(this.height, b.top); y += 1) {
      const xs = intersections(shapes, y + 0.5);
      for (let i = 1; i < xs.length; i += 2) {
        this.span(y, xs[i - 1] ?? 0, xs[i] ?? 0, rgb);
      }
    }
  }

  span(y: number, left: number, right: number, rgb: number[]) {
    const end = Math.min(this.width, Math.round(right));
    for (let x = Math.max(0, Math.round(left)); x < end; x += 1) {
      this.pixels.set(rgb, y * this.stride + 1 + x * 3);
    }
  }

  stroke(points: Point[], width: number, hex: string) {
    let [a] = points;
    for (const b of points.slice(1)) {
      if (a) {
        this.fill(capsule(a, b, width / 2), hex);
      }
      a = b;
    }
  }

  walls(base: Point[], top: Point[], hex: string) {
    for (const [i, b] of base.entries()) {
      const a = base.at(i - 1);
      const u = top.at(i - 1);
      const v = top[i];
      if (a && u && v) {
        const shade = 0.76 + ((b.y - a.y) * 0.22) / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        this.scan([[a, b, v, u]], shaded(hex, shade));
      }
    }
  }

  solid(path: Point[], z: number, h: number, hex: string) {
    if (this.options.view === "3d") {
      const base = path.map((p) => this.screen(p, z));
      const top = path.map((p) => this.screen(p, z + h));
      this.walls(base, top, hex);
    }
    this.fill(path, hex, z + h);
  }
}

function trackPath(t: TrackSegment) {
  if (t.mid) {
    return [t.start, ...arc(t.start, t.mid, t.end)];
  }
  if (t.cp1 && t.cp2) {
    return [t.start, ...cubic(t.start, t.cp1, t.cp2, t.end)];
  }
  return [t.start, t.end];
}

function copper(r: Raster, doc: BoardDocument) {
  const layer = r.options.view === "bottom" ? "B.Cu" : "F.Cu";
  const relief = doc.stackup.maskColor.includes("white") ? "#c1c3ba" : "#54665e";
  for (const z of doc.routes.zones.filter((zone) => zone.layer === layer)) {
    const [outer, ...rings] = z.filledPolygons ?? [z.outline];
    if (outer) {
      r.fill(outer, relief, 0, rings);
    }
  }
  for (const t of doc.routes.tracks.filter((track) => track.layer === layer)) {
    r.stroke(trackPath(t), t.widthMm, relief);
  }
  for (const v of doc.routes.vias) {
    r.fill(disk(v, v.diameterMm / 2), relief);
  }
}

function trapezoid(p: Pad) {
  const delta = (p.trapezoidDeltaMm ?? 0) / 2;
  return rectangle({ x: 0, y: 0 }, p.widthMm, p.heightMm).map((pt) => ({
    x: pt.x - Math.sign(pt.x * pt.y) * delta,
    y: pt.y,
  }));
}

function padShape(p: Pad) {
  if (p.polygon) {
    return p.polygon;
  }
  if (p.shape === "circle") {
    return disk({ x: 0, y: 0 }, p.widthMm / 2);
  }
  if (p.shape === "trapezoid") {
    return trapezoid(p);
  }
  return roundedPad(p);
}

function roundedPad(p: Pad) {
  const { widthMm: w, heightMm: h } = p;
  const ratio = p.shape === "oval" ? 0.5 : 0.25;
  const r = p.shape === "rect" ? 0 : Math.min(w, h) * (p.roundRectRatio ?? ratio);
  const points = rectangle({ x: 0, y: 0 }, w - r * 2, h - r * 2);
  if (r === 0) {
    return points;
  }
  return points.flatMap((pt, i) =>
    Array.from({ length: 9 }, (_, j) => polar(pt, r, Math.PI * (1 + i / 2 + j / 16))),
  );
}

function local(p: Point, c: ComponentInstance) {
  return mapLocal(p, c, c.rotDeg, c.side === "bottom");
}

function drawPad(r: Raster, p: Pad, c: ComponentInstance, metal: string) {
  const onSide = (c.side === "bottom") === (r.options.view === "bottom");
  const copperLayer = onSide ? "F.Cu" : "B.Cu";
  if (p.mount === "tht" || (p.layers.includes(copperLayer) && p.mount !== "npth")) {
    r.fill(
      padShape(p).map((pt) => local(mapLocal(pt, p, p.rotDeg), c)),
      metal,
    );
  }
  if (p.drillMm) {
    const d = ((p.slotLengthMm ?? p.drillMm) - p.drillMm) / 2;
    const a = p.rotDeg + (p.widthMm < p.heightMm ? 90 : 0);
    const ends = [-d, d].map((x) => local(mapLocal({ x, y: 0 }, p, a), c));
    r.stroke(ends, p.drillMm, bg);
  }
}

function lands(r: Raster, doc: BoardDocument, metal: string, silk: string) {
  for (const c of doc.components) {
    const fp = doc.footprints[c.footprintId];
    if (!fp) {
      throw new Error("Missing footprint");
    }
    const same = (c.side === "bottom") === (r.options.view === "bottom");
    const layer = same ? "F.SilkS" : "B.SilkS";
    for (const p of fp.pads) {
      drawPad(r, p, c, metal);
    }
    for (const g of fp.graphics.filter((graphic) => graphic.layer === layer)) {
      drawGraphic(r, g, c, silk);
    }
  }
}

function drill(r: Raster, doc: BoardDocument, metal: string) {
  for (const v of doc.routes.vias) {
    r.fill(disk(v, v.drillMm / 2), bg);
  }
  for (const h of doc.board.mountingHoles) {
    if (h.padMm) {
      r.fill(disk(h, h.padMm / 2), metal);
    }
    r.fill(disk(h, h.drillMm / 2), bg);
  }
  for (const loop of doc.board.cutouts) {
    r.fill(contour(loop), bg);
  }
  for (const s of doc.board.slots) {
    r.fill(capsule(s.start, s.end, s.widthMm / 2), bg);
  }
}

function ticks(
  r: Raster,
  g: Extract<ArtGeometry, { kind: "linear-ruler" | "radial-ticks" }>,
  hex: string,
) {
  const full = g.kind === "radial-ticks" && Math.abs(g.endAngleDeg - g.startAngleDeg) === 360;
  const count = Math.max(1, full ? g.count : g.count - 1);
  for (let i = 0; i < g.count; i += 1) {
    const major = i % g.majorEvery === 0;
    if (g.kind === "linear-ruler") {
      const x = (g.lengthMm * i) / count;
      r.stroke(
        [0, g.tickHeightMm * (major ? 1 : 0.6)].map((y) => mapLocal({ x, y }, g, g.rotDeg)),
        g.strokeWidthMm,
        hex,
      );
    } else {
      const angle =
        ((g.startAngleDeg + ((g.endAngleDeg - g.startAngleDeg) * i) / count) * tau) / 360;
      const inner = major ? g.outerRadiusMm - g.majorLengthMm : g.innerRadiusMm;
      r.stroke(
        [inner, g.outerRadiusMm].map((rad) => polar({ x: g.cx, y: g.cy }, rad, angle)),
        g.strokeWidthMm,
        hex,
      );
    }
  }
}

function paint(r: Raster, g: ArtGeometry, hex: string) {
  if (g.kind === "polygon") {
    r.fill(g.points, hex, 0, g.holes);
  } else if (g.kind === "polyline") {
    const [first] = g.points;
    r.stroke(g.closed && first ? [...g.points, first] : g.points, g.widthMm, hex);
  } else if (g.kind === "halftone") {
    for (const d of g.dots) {
      r.fill(disk({ x: g.x + d.x, y: g.y + d.y }, d.r), hex);
    }
  } else if (g.kind === "text") {
    lettering(r, g, hex);
  } else {
    ticks(r, g, hex);
  }
}

function bodies(r: Raster, doc: BoardDocument) {
  const top = doc.components
    .filter((c) => c.side === "top" && !c.dnp)
    .toSorted((a, b) => b.x + b.y - a.x - a.y);
  for (const c of top) {
    const model = doc.footprints[c.footprintId]?.model3d;
    const primitives = model?.detailed.length ? model.detailed : model?.envelopes;
    for (const p of primitives ?? []) {
      body(r, p, c);
    }
  }
}

function body(r: Raster, p: BodyPrimitive3D, c: ComponentInstance) {
  if (p.kind === "box") {
    const points = rectangle({ x: 0, y: 0 }, p.dx, p.dy).map((pt) =>
      local(mapLocal(pt, p, p.rotDeg ?? 0), c),
    );
    r.solid(points, p.z, p.dz, p.color);
  }
  if (p.kind === "cylinder") {
    if (p.axis && p.axis !== "z") {
      horizontalCylinder(r, p, c);
      return;
    }
    r.solid(disk(local(p, c), p.radiusMm), p.z, p.heightMm, p.color);
  }
}

function horizontalCylinder(
  r: Raster,
  p: Extract<BodyPrimitive3D, { kind: "cylinder" }>,
  c: ComponentInstance,
) {
  const rim = disk({ x: 0, y: 0 }, p.radiusMm);
  const ends = [0, p.heightMm].map((distance) =>
    rim.map((q) => {
      const offset = p.axis === "x" ? { x: distance, y: q.x } : { x: q.x, y: distance };
      const at = local({ x: p.x + offset.x, y: p.y + offset.y }, c);
      return r.screen(at, p.z + q.y);
    }),
  );
  const [a, b] = ends;
  if (!a || !b) {
    return;
  }
  const [near, far] = (a[0]?.y ?? 0) > (b[0]?.y ?? 0) ? [a, b] : [b, a];
  r.walls(far, near, p.color);
  r.scan([near], p.color);
}

function anchored(doc: BoardDocument, item: ArtItem): ArtGeometry {
  const g = item.geometry;
  if (!item.anchorComponentId) {
    return g;
  }
  const c = doc.components.find((part) => part.id === item.anchorComponentId);
  if (!c) {
    throw new Error(`Missing art anchor ${item.anchorComponentId}`);
  }
  const offset = item.anchorOffset ?? { x: 0, y: 0 };
  const x = c.x + offset.x;
  const y = c.y + offset.y;
  if (g.kind === "radial-ticks") {
    return { ...g, cx: x, cy: y };
  }
  return g.kind === "linear-ruler" ? { ...g, x, y } : g;
}

function finishes(r: Raster, doc: BoardDocument, silk: string) {
  const colors = {
    "enig-gold": "#e9b64d",
    "raised-mask": "#545661",
    "matte-substrate": maskColors[doc.stackup.maskColor],
    silkscreen: silk,
    "light-window": r.options.backlight ? "#fff0ad" : "#9d945f",
    cutout: bg,
  };
  const side = r.options.view === "bottom" ? "bottom" : "top";
  for (const item of doc.art) {
    if (
      item.side === side ||
      item.finishRecipe === "light-window" ||
      item.finishRecipe === "cutout"
    ) {
      paint(r, anchored(doc, item), colors[item.finishRecipe]);
    }
  }
}

export function renderBoardPng(doc: BoardDocument, options: RenderOptions): Uint8Array {
  const outline = contour(doc.board.outline);
  const t = doc.stackup.thicknessMm;
  const r = new Raster(options, outline, t);
  const metal = doc.stackup.finish === "enig" ? "#efbf63" : "#c3cad0";
  const silk = { white: "#fafaf3", black: "#161719", yellow: "#ffd752" }[doc.stackup.silkColor];
  r.solid(outline, -t, t, maskColors[doc.stackup.maskColor]);
  paintLayers(r, doc, metal, silk);
  if (options.view === "3d") {
    bodies(r, doc);
  }
  return encodePng(r);
}

const strokes: Record<string, string> = {
  A: "6028 35",
  B: "601254786",
  C: "2068",
  D: "601586",
  E: "2068 34",
  F: "602 34",
  G: "206854",
  H: "06 28 35",
  I: "02 17 68",
  J: "0286",
  K: "06 625 38",
  L: "068",
  M: "60428",
  N: "6082",
  O: "02860",
  P: "60253",
  Q: "02860 48",
  R: "6025348",
  S: "203586",
  T: "02 17",
  U: "0682",
  V: "072",
  W: "06482",
  X: "08 26",
  Y: "047 24",
  Z: "0268",
  "0": "028602",
  "1": "317 68",
  "2": "025368",
  "3": "0286 45",
  "4": "035 28",
  "5": "203586",
  "6": "206853",
  "7": "027",
  "8": "02860 35",
  "9": "82035",
  "-": "35",
  "+": "35 17",
  ".": "78",
};

function lettering(r: Raster, g: Extract<ArtGeometry, { kind: "text" }>, hex: string) {
  const unit = g.fontSizeMm / 3;
  const width = g.text.length * unit * 2.5;
  if (g.pill) {
    r.fill(
      capsule(
        mapLocal({ x: -width / 2, y: 0 }, g, g.rotDeg),
        mapLocal({ x: width / 2, y: 0 }, g, g.rotDeg),
        unit * 2,
      ),
      hex,
    );
  }
  for (const [i, char] of g.text.toUpperCase().split("").entries()) {
    const shape = strokes[char] ?? "";
    for (const line of shape.split(" ")) {
      const path = line
        .split("")
        .map(Number)
        .map((n) =>
          mapLocal(
            {
              x: (i * 2.5 + 0.5 + (n % 3) * 0.75) * unit - width / 2,
              y: (1 - Math.floor(n / 3)) * unit,
            },
            g,
            g.rotDeg,
          ),
        );
      r.stroke(path, unit * 0.36, g.knockout ? bg : hex);
    }
  }
}

function graphicPath(g: FootprintGraphic, c: ComponentInstance) {
  const path = (g.points ?? []).map((p) => local(p, c));
  const [a, m, b] = path;
  if (!a || !m) {
    return path;
  }
  if (g.kind === "arc" && b) {
    return [a, ...arc(a, m, b)];
  }
  if (g.kind === "rect") {
    return [a, { x: m.x, y: a.y }, m, { x: a.x, y: m.y }, a];
  }
  return path;
}

function drawGraphic(r: Raster, g: FootprintGraphic, c: ComponentInstance, hex: string) {
  const at = local(g.center ?? g.points?.[0] ?? { x: 0, y: 0 }, c);
  if (g.text) {
    lettering(
      r,
      { kind: "text", text: g.text, fontSizeMm: g.fontSizeMm ?? 1, rotDeg: c.rotDeg, ...at },
      hex,
    );
    return;
  }
  const path = g.radiusMm ? disk(at, g.radiusMm) : graphicPath(g, c);
  if (g.fill) {
    r.fill(path, hex);
  } else {
    r.stroke(path, g.widthMm, hex);
  }
}

function paintLayers(r: Raster, doc: BoardDocument, metal: string, silk: string) {
  copper(r, doc);
  lands(r, doc, metal, silk);
  finishes(r, doc, silk);
  drill(r, doc, metal);
}
