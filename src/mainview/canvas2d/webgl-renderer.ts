import earcut from "earcut";

import {
  bboxCenter,
  circlePolygon,
  fromPaths64,
  polygonsWithHoles,
  strokePaths,
  type PolygonWithHoles,
} from "../../shared/art/geometry.ts";
import { textGeometryPolygons } from "../../shared/art/typography.ts";
import { placedLayer, placePad } from "../../shared/export/excellon.ts";
import { boardDrills, slotLands, sampleContour } from "../../shared/model/geometry.ts";
import { localToBoard } from "../../shared/model/units.ts";
import { arcPoints, trackPoints, transform } from "../../shared/routing/connectivity.ts";
import { DEFAULT_SETTINGS, THEME_PALETTES, type ThemePalette } from "../../shared/settings.ts";
import type {
  BBox2D,
  BoardDocument,
  BoardLayer,
  BoardSide,
  ComponentInstance,
  CopperLayer,
  FootprintGraphic,
  MaskColor,
  Pad,
  PanProposalDiff,
  Point2D,
  Stackup,
} from "../../types.ts";
import {
  boxCorners,
  buildSpatialIndex,
  canvasArt,
  padPolygon,
  type Camera2D,
  type BoardIndex,
  type CanvasArt,
  type PickItem,
} from "./spatial.ts";

export const maskColors: Record<MaskColor, string> = {
  "matte-black": "#191a1c",
  black: "#101115",
  green: "#13633b",
  white: "#eeeedd",
  "matte-white": "#dcdcd5",
  red: "#8b2422",
  blue: "#143879",
  yellow: "#dca921",
  purple: "#5b3079",
};
export const silkColors = { white: "#f5f4e9", black: "#171718", yellow: "#f3cd52" };
export function metalColor(s: Stackup) {
  if (s.finish === "osp") {
    return "#bf784b";
  }
  return s.finish === "enig" ? "#d9a938" : "#c3cad1";
}
export interface DiffMarker {
  bounds: BBox2D;
  color: string;
  label: string;
  symbol: "+" | "↗" | "−";
  paths: Point2D[][];
}
function markerPaths({ kind, paths, radius, bounds }: PickItem) {
  if (kind === "art") {
    return [boxCorners(bounds)];
  }
  if (!radius) {
    return paths;
  }
  const [line] = paths;
  const center = line?.[0];
  if (center && line?.length === 1) {
    return [circlePolygon(center, radius)];
  }
  return fromPaths64(strokePaths(paths, 2 * radius));
}
function markers(index: BoardIndex, ids: string[], symbol: DiffMarker["symbol"], color: string) {
  if (!ids.length) {
    return [];
  }
  const selected = new Set(ids);
  return index.items
    .filter((i) => selected.has(i.id))
    .map((i) => ({
      bounds: i.bounds,
      color,
      symbol,
      label: `${symbol} ${i.id}`,
      paths: markerPaths(i),
    }));
}
export function diffMarkers(
  index: BoardIndex,
  diff: PanProposalDiff,
  preview = buildSpatialIndex(diff.previewDoc),
): DiffMarker[] {
  return [
    ...markers(preview, diff.addedIds, "+", "#4ede97"),
    ...markers(preview, diff.movedIds, "↗", "#ffc858"),
    ...markers(index, diff.removedIds, "−", "#f45a67"),
  ];
}
export function padDrill(p: Pad) {
  const diameter = p.drillMm ?? 0;
  const length = Math.max(diameter, p.slotLengthMm ?? 0);
  const rotation = p.rotDeg + (p.heightMm > p.widthMm ? 90 : 0);
  const half = (length - diameter) / 2;
  return {
    diameter,
    length,
    start: transform(p, { x: -half, y: 0 }, rotation),
    end: transform(p, { x: half, y: 0 }, rotation),
  };
}
export function boardVoids(doc: BoardDocument, art: CanvasArt) {
  const { cutouts, slots } = doc.board;
  return [
    ...cutouts.map((c) => sampleContour(c)),
    ...slots.flatMap((s) => fromPaths64(strokePaths([[s.start, s.end]], s.widthMm))),
    ...boardDrills(doc.board).map((h) => circlePolygon(h, h.drillMm / 2)),
    ...art.filter((l) => l.layer === "Edge.Cuts").flatMap((l) => l.polygons),
  ];
}
function graphicPath(g: FootprintGraphic) {
  const points = g.points ?? [];

  if (g.kind === "circle" && g.center) {
    return circlePolygon(g.center, g.radiusMm ?? 0);
  }
  return strokePoints(g.kind, points);
}
function strokePoints(kind: FootprintGraphic["kind"], points: Point2D[]) {
  const [a, b, c] = points;
  if (kind === "rect" && a && b) {
    return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
  }
  if (kind === "arc" && a && b && c) {
    return arcPoints(a, b, c);
  }
  return points;
}
function ink(g: FootprintGraphic): Point2D[][] {
  if (g.kind === "text") {
    const pos = g.points?.[0] ?? g.center ?? { x: 0, y: 0 };
    return textGeometryPolygons({
      kind: "text",
      ...pos,
      text: g.text ?? "",
      rotDeg: 0,
      fontSizeMm: g.fontSizeMm ?? 1,
    }).polygons;
  }
  const path = graphicPath(g);
  const closed = ["rect", "circle", "polygon"].includes(g.kind);
  return g.fill ? [path] : fromPaths64(strokePaths([path], g.widthMm, closed));
}
export function silkPaths(doc: BoardDocument, c: ComponentInstance, layer: BoardLayer) {
  const graphics = doc.footprints[c.footprintId]?.graphics ?? [];
  return graphics
    .filter((g) => placedLayer(g.layer, c.side === "bottom") === layer)
    .flatMap(ink)
    .map((path) => path.map((p) => localToBoard(p, c)));
}
export interface RenderOptions {
  mode?: "cad" | "photo" | "backlight";
  side?: BoardSide;
  focusLayer?: BoardLayer;
  palette?: ThemePalette;
  markers?: DiffMarker[];
  art?: CanvasArt;
}
const quadStride = 9;
const vertexStride = 5;
type BatchName = "rectInstances" | "circleInstances" | "triangleVertices";
interface Span {
  name: BatchName;
  start: number;
  count: number;
}
export interface RenderBatches {
  rectInstances: Float32Array;
  circleInstances: Float32Array;
  triangleVertices: Float32Array;
  spans: Span[];
  background: string;
}
interface Paint {
  rgb: number;
  alpha: number;
  shine: number;
}
function paint(color: string, alpha = 1, shine = 0): Paint {
  return { rgb: Number.parseInt(color.slice(1), 16), alpha, shine };
}
interface Quad extends Point2D {
  width: number;
  height: number;
  angle: number;
  radius: number;
}
class BufferWriter {
  private data = new Float32Array(2048);
  private size = 0;
  private start = 0;
  private readonly name: BatchName;
  constructor(name: BatchName) {
    this.name = name;
  }
  append(values: number[]) {
    if (this.size + values.length > this.data.length) {
      const larger = new Float32Array(this.data.length * 2);
      larger.set(this.data);
      this.data = larger;
    }
    this.data.set(values, this.size);
    this.size += values.length;
  }
  flush(spans: Span[]) {
    if (this.start < this.size) {
      spans.push({ name: this.name, start: this.start, count: this.size - this.start });
      this.start = this.size;
    }
  }
  finish() {
    return this.data.subarray(0, this.size);
  }
}
class Scene {
  readonly rect = new BufferWriter("rectInstances");
  readonly disc = new BufferWriter("circleInstances");
  readonly triangles = new BufferWriter("triangleVertices");
  readonly spans: Span[] = [];
  readonly theme: ThemePalette;
  readonly opts: RenderOptions;
  readonly doc: BoardDocument;
  readonly photo: boolean;
  readonly face: CopperLayer;
  readonly mask: Paint;
  readonly finish: Paint;
  readonly silk: Paint;
  readonly art: CanvasArt;
  private readonly colors = new Map<CopperLayer, Paint | undefined>();
  constructor(doc: BoardDocument, opts: RenderOptions) {
    this.theme = opts.palette ?? THEME_PALETTES[DEFAULT_SETTINGS.theme];
    this.doc = doc;
    this.opts = opts;
    this.art = opts.art ?? canvasArt(doc);
    this.photo = (opts.mode ?? "cad") !== "cad";
    this.face = opts.side === "bottom" ? "B.Cu" : "F.Cu";
    this.mask = paint(this.photo ? maskColors[doc.stackup.maskColor] : this.theme.surfaceAlt);
    this.finish = paint(metalColor(doc.stackup), 1, 1);
    this.silk = paint(this.photo ? silkColors[doc.stackup.silkColor] : this.theme.silk);
  }
  layer(layer: BoardLayer, color: Paint) {
    const focus = this.opts.focusLayer;
    if (this.photo) {
      return layer.startsWith(this.face.slice(0, 2)) ? color : undefined;
    }
    return focus && focus !== layer ? { ...color, alpha: 0.16 } : color;
  }
  copper(layer: CopperLayer) {
    if (!this.colors.has(layer)) {
      this.colors.set(layer, this.copperPaint(layer));
    }
    return this.colors.get(layer);
  }
  private copperPaint(layer: CopperLayer) {
    const t = this.theme;
    const colors = {
      "F.Cu": t.copperTop,
      "B.Cu": t.copperBottom,
      "In1.Cu": t.copperInner1,
      "In2.Cu": t.copperInner2,
    };
    const relief = paint(maskColors[this.doc.stackup.maskColor], 1, 0.28);
    return this.layer(layer, this.photo ? relief : paint(colors[layer]));
  }
  quad(q: Quad, p: Paint, writer = this.rect) {
    writer.append([q.x, q.y, q.width, q.height, q.angle, q.radius, p.rgb, p.alpha, p.shine]);
  }
  circle(c: Point2D, d: number, p: Paint) {
    this.quad({ x: c.x, y: c.y, width: d, height: d, radius: d / 2, angle: 0 }, p, this.disc);
  }
  polygon({ outer, holes }: PolygonWithHoles, p: Paint) {
    const points = [...outer];
    const starts = holes.map((h) => {
      const start = points.length;
      points.push(...h);
      return start;
    });
    const coords = points.flatMap((pt) => [pt.x, pt.y]);
    for (const index of earcut(coords, starts)) {
      const pt = points[index];
      if (pt) {
        this.triangles.append([pt.x, pt.y, p.rgb, p.alpha, p.shine]);
      }
    }
  }
  fill(paths: Point2D[][], color?: Paint) {
    if (color && paths.length) {
      for (const shape of polygonsWithHoles(paths, false)) {
        this.polygon(shape, color);
      }
    }
  }
  flush() {
    this.triangles.flush(this.spans);
    this.rect.flush(this.spans);
    this.disc.flush(this.spans);
  }
  finishBatches(): RenderBatches {
    this.flush();
    return {
      rectInstances: this.rect.finish(),
      circleInstances: this.disc.finish(),
      triangleVertices: this.triangles.finish(),
      spans: this.spans,
      background: this.theme.bg,
    };
  }
}
function segment(scene: Scene, a: Point2D, b: Point2D, width: number, p: Paint) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  scene.quad(
    {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      width: Math.hypot(dx, dy) + width,
      height: width,
      angle: Math.atan2(dy, dx),
      radius: width / 2,
    },
    p,
  );
}
function zonesOf(scene: Scene) {
  const { zones } = scene.doc.routes;
  for (const zone of zones.toSorted((a, b) => a.priority - b.priority)) {
    const color = scene.copper(zone.layer);
    if (color) {
      scene.fill(zone.filledPolygons ?? [zone.outline], {
        ...color,
        alpha: color.alpha * (scene.photo ? 1 : 0.48),
      });
    }
  }
}
function routes(scene: Scene) {
  zonesOf(scene);
  const { tracks } = scene.doc.routes;
  for (const track of tracks) {
    const color = scene.copper(track.layer);
    if (color) {
      trace(scene, trackPoints(track), track.widthMm, color);
    }
  }
  scene.flush();
}
function trace(scene: Scene, points: Point2D[], width: number, p: Paint) {
  let [prev] = points;
  for (const point of points) {
    if (prev && point !== prev) {
      segment(scene, prev, point, width, p);
    }
    prev = point;
  }
}
function cornerRadius(p: Pad) {
  const side = Math.min(p.widthMm, p.heightMm);
  if (p.shape === "oval") {
    return side / 2;
  }
  return p.shape === "roundrect" ? side * Math.min(0.5, p.roundRectRatio ?? 0.25) : 0;
}
function padBody(scene: Scene, p: Pad, color: Paint) {
  if (p.shape === "circle") {
    scene.circle(p, Math.min(p.widthMm, p.heightMm), color);
  } else if (p.shape === "polygon" || p.shape === "trapezoid") {
    scene.polygon({ outer: padPolygon(p), holes: [] }, color);
  } else {
    scene.quad(
      {
        x: p.x,
        y: p.y,
        width: p.widthMm,
        height: p.heightMm,
        angle: (p.rotDeg * Math.PI) / 180,
        radius: cornerRadius(p),
      },
      color,
    );
  }
}
function landColor(scene: Scene, p: Pad) {
  if (p.mount === "npth") {
    return undefined;
  }
  if (p.mount === "tht") {
    return scene.photo ? scene.finish : paint(scene.theme.gold);
  }
  if (scene.photo) {
    return p.layers.includes(scene.face) ? scene.finish : undefined;
  }
  const layer = p.layers.find((l) => l === "F.Cu" || l === "B.Cu");
  return layer && scene.copper(layer);
}
function lands(scene: Scene) {
  const holes: Pad[] = [];
  for (const c of scene.doc.components) {
    for (const pad of scene.doc.footprints[c.footprintId]?.pads ?? []) {
      addLand(scene, placePad(pad, c), holes);
    }
  }
  platingRings(scene);
  scene.flush();
  return holes;
}
function platingRings(scene: Scene) {
  const plating = scene.photo ? scene.finish : paint(scene.theme.gold);
  for (const v of scene.doc.routes.vias) {
    scene.circle(v, v.diameterMm, plating);
  }
  for (const h of scene.doc.board.mountingHoles) {
    if (h.plated && h.padMm) {
      scene.circle(h, h.padMm, plating);
    }
  }
  for (const { start, end, widthMm } of slotLands(scene.doc.board.slots)) {
    segment(scene, start, end, widthMm, plating);
  }
}
function addLand(scene: Scene, p: Pad, holes: Pad[]) {
  const color = landColor(scene, p);
  if (color) {
    padBody(scene, p, color);
  }
  if (p.drillMm && p.mount !== "smd") {
    holes.push(p);
  }
}
function drills(scene: Scene, holes: Pad[]) {
  const bg = paint(scene.theme.bg);
  for (const pad of holes) {
    const { diameter, length, start, end } = padDrill(pad);
    if (length > diameter) {
      segment(scene, start, end, diameter, bg);
    } else {
      scene.circle(pad, diameter, bg);
    }
  }
  for (const h of [...scene.doc.routes.vias, ...boardDrills(scene.doc.board)]) {
    scene.circle(h, h.drillMm, bg);
  }
  for (const s of scene.doc.board.slots) {
    segment(scene, s.start, s.end, s.widthMm, bg);
  }
  clearCuts(scene, bg);
  scene.flush();
}
function clearCuts(scene: Scene, bg: Paint) {
  if (scene.spans.length === 1) {
    return;
  }
  for (const contour of scene.doc.board.cutouts) {
    scene.polygon({ outer: sampleContour(contour), holes: [] }, bg);
  }
  for (const l of scene.art.filter((a) => a.layer === "Edge.Cuts")) {
    scene.fill(l.polygons, bg);
  }
}
function artColor(scene: Scene, l: CanvasArt[number]) {
  if (l.layer.endsWith("SilkS")) {
    return scene.layer(l.layer, l.polarity === "clear" ? scene.mask : scene.silk);
  }
  if (l.layer !== "F.Cu" && l.layer !== "B.Cu") {
    return undefined;
  }
  return copperArt(scene, l);
}
function copperArt(scene: Scene, l: CanvasArt[number]) {
  const recipe = scene.doc.art.find((a) => a.id === l.sourceArtId)?.finishRecipe;
  if (recipe === "light-window") {
    return scene.layer(
      l.layer,
      paint(
        scene.opts.mode === "backlight" ? "#fff1a1" : "#a8a16b",
        1,
        scene.opts.mode === "backlight" ? 2 : 0,
      ),
    );
  }
  if (l.polarity === "clear") {
    return scene.layer(l.layer, scene.mask);
  }
  return recipe === "enig-gold"
    ? scene.layer(l.layer, scene.finish)
    : scene.copper(l.layer === "F.Cu" ? "F.Cu" : "B.Cu");
}
function artwork(scene: Scene) {
  for (const layer of scene.art) {
    scene.fill(layer.polygons, artColor(scene, layer));
  }
  for (const layer of ["F.SilkS", "B.SilkS"] as const) {
    const color = scene.layer(layer, scene.silk);
    if (color) {
      scene.fill(
        scene.doc.components.flatMap((c) => silkPaths(scene.doc, c, layer)),
        color,
      );
    }
  }
  scene.flush();
}
export function buildRenderBatches(doc: BoardDocument, opts: RenderOptions = {}): RenderBatches {
  const scene = new Scene(doc, opts);
  scene.polygon(
    { outer: sampleContour(doc.board.outline), holes: boardVoids(doc, scene.art) },
    scene.mask,
  );
  scene.flush();
  routes(scene);
  artwork(scene);
  const holes = lands(scene);
  drills(scene, holes);
  markersOverlay(scene, opts.markers ?? []);
  return scene.finishBatches();
}
function markersOverlay(scene: Scene, markers: DiffMarker[]) {
  for (const { bounds: b, color } of markers) {
    scene.quad(
      {
        ...bboxCenter(b),
        width: b.maxX - b.minX + 0.6,
        height: b.maxY - b.minY + 0.6,
        radius: 0.2,
        angle: 0,
      },
      paint(color, 0.48),
    );
  }
}
export function benchmarkCanvasBuild(doc: BoardDocument) {
  const start = performance.now();
  const b = buildRenderBatches(doc);
  return {
    instanceCount: (b.rectInstances.length + b.circleInstances.length) / quadStride,
    triangleCount: b.triangleVertices.length / (3 * vertexStride),
    buildMs: performance.now() - start,
  };
}

const vertexSource = `#version 300 es
layout(location=0) in vec4 geometry;
layout(location=1) in vec2 shape;
layout(location=2) in vec3 paint;
uniform vec4 view;
uniform bool quad;
out vec2 local;
flat out vec3 box;
flat out vec4 color;
flat out float finish;
void main(){
 vec2 pos=geometry.xy;
 local=vec2(0.);
 box=vec3(0.);
 if(quad){
   vec2 dir=vec2(gl_VertexID%2,gl_VertexID/2)*2.-1.;
   box=vec3(geometry.zw*0.5,shape.y);
   local=dir*box.xy;
   float s=sin(shape.x),c=cos(shape.x);
   pos+=mat2(c,s,-s,c)*local;
 }
 vec3 rgb=mod(floor(paint.x/vec3(65536.,256.,1.)),256.)/255.;
 color=vec4(rgb,paint.y);
 finish=paint.z;
 gl_Position=vec4((pos-view.xy)*view.zw,0.,1.);
}`;
const fragmentSource = `#version 300 es
precision highp float;
in vec2 local;
flat in vec3 box;
flat in vec4 color;
flat in float finish;
out vec4 pixel;
void main(){
 vec2 d=abs(local)-box.xy+box.z;
 float edge=length(max(d,0.))+min(max(d.x,d.y),0.)-box.z;
 float aa=max(fwidth(edge),0.00001);
 float coverage=box.x>0.?1.-smoothstep(-aa,0.,edge):1.;
 float band=pow(0.5+0.5*cos(dot(gl_FragCoord.xy,vec2(0.014,-0.009))),12.);
 float rim=box.x>0.?smoothstep(-3.*aa,0.,edge):0.;
 vec3 lit=color.rgb+finish*(vec3(.055,.045,.02)+vec3(.32,.3,.25)*band+rim*.17);
 if(finish>1.5) lit=color.rgb+vec3(.18,.09,.24)*(1.-rim);
 pixel=vec4(lit,color.a*coverage);
}`;
type GL = WebGL2RenderingContext;
function compile(gl: GL, kind: number, source: string) {
  const shader = gl.createShader(kind);
  if (!shader) {
    throw new Error("Cannot allocate board shader");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(message ?? "Invalid board shader");
  }
  return shader;
}
function link(gl: GL) {
  const program = gl.createProgram();
  try {
    attachShaders(gl, program);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "Cannot link board program");
    }
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}
function attachShaders(gl: GL, program: WebGLProgram) {
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertexSource],
    [gl.FRAGMENT_SHADER, fragmentSource],
  ] as const) {
    const shader = compile(gl, kind, source);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
}
function attribute(gl: GL, index: number, size: number, stride: number, offset: number) {
  gl.enableVertexAttribArray(index);
  gl.vertexAttribPointer(index, size, gl.FLOAT, false, stride * 4, offset * 4);
  gl.vertexAttribDivisor(index, Number(stride === quadStride));
}
function drawSpan(gl: GL, program: WebGLProgram, span: Span) {
  const { start, count, name } = span;
  const quad = name !== "triangleVertices";
  const stride = quad ? quadStride : vertexStride;
  gl.uniform1i(gl.getUniformLocation(program, "quad"), Number(quad));
  attribute(gl, 0, quad ? 4 : 2, stride, start);
  attribute(gl, 2, 3, stride, start + stride - 3);
  if (quad) {
    attribute(gl, 1, 2, stride, start + 4);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count / stride);
  } else {
    gl.disableVertexAttribArray(1);
    gl.drawArrays(gl.TRIANGLES, 0, count / stride);
  }
}
function clear(gl: GL, bg: string) {
  const channels = [1, 3, 5].map((i) => Number.parseInt(bg.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels;
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.clearColor(r, g, b, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
}
class GpuBoard {
  private readonly gl: GL;
  private readonly program: WebGLProgram;
  private readonly buffers: Record<BatchName, WebGLBuffer>;
  private current?: RenderBatches;
  constructor(gl: GL) {
    this.gl = gl;
    this.program = link(gl);
    this.buffers = {
      rectInstances: gl.createBuffer(),
      circleInstances: gl.createBuffer(),
      triangleVertices: gl.createBuffer(),
    };
  }
  render(b: RenderBatches, c: Camera2D) {
    const { gl, program } = this;
    gl.useProgram(program);
    clear(gl, b.background);
    gl.uniform4f(
      gl.getUniformLocation(program, "view"),
      c.centerX,
      c.centerY,
      (2 * c.zoomPxPerMm) / c.widthPx,
      (2 * c.zoomPxPerMm) / c.heightPx,
    );
    if (this.current !== b) {
      this.upload(b);
    }
    for (const span of b.spans) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[span.name]);
      drawSpan(gl, program, span);
    }
  }
  private upload(b: RenderBatches) {
    for (const name of ["rectInstances", "circleInstances", "triangleVertices"] as const) {
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers[name]);
      this.gl.bufferData(this.gl.ARRAY_BUFFER, b[name], this.gl.STATIC_DRAW);
    }
    this.current = b;
  }
  dispose() {
    for (const buffer of Object.values(this.buffers)) {
      this.gl.deleteBuffer(buffer);
    }
    this.gl.useProgram(null);
    this.gl.deleteProgram(this.program);
    this.current = undefined;
  }
}
type Context = CanvasRenderingContext2D;
function fillStyle(ctx: Context, data: Float32Array, i: number) {
  ctx.globalAlpha = data[i + 1] ?? 1;
  const hex = `#${(data[i] ?? 0).toString(16).padStart(6, "0")}`;
  if (!data[i + 2]) {
    ctx.fillStyle = hex;
    return;
  }
  const gradient = ctx.createLinearGradient(-1, -1, 1, 1);
  gradient.addColorStop(0, hex);
  gradient.addColorStop(0.38, "#fff4c4");
  gradient.addColorStop(1, hex);
  ctx.fillStyle = gradient;
}
function fallbackQuads(ctx: Context, data: Float32Array, s: Span) {
  for (let i = s.start; i < s.start + s.count; i += quadStride) {
    const [x = 0, y = 0, w = 0, h = 0, angle = 0, radius = 0] = data.subarray(i, i + 6);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, radius);
    fillStyle(ctx, data, i + 6);
    ctx.fill();
    ctx.restore();
  }
}
function fallbackTriangles(ctx: Context, data: Float32Array, s: Span) {
  for (let i = s.start; i < s.start + s.count; i += 3 * vertexStride) {
    ctx.beginPath();
    ctx.moveTo(data[i] ?? 0, data[i + 1] ?? 0);
    ctx.lineTo(data[i + 5] ?? 0, data[i + 6] ?? 0);
    ctx.lineTo(data[i + 10] ?? 0, data[i + 11] ?? 0);
    fillStyle(ctx, data, i + 2);
    ctx.fill();
  }
}
function fallback(ctx: Context, b: RenderBatches, c: Camera2D) {
  ctx.save();
  ctx.fillStyle = b.background;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.translate(ctx.canvas.width / 2, ctx.canvas.height / 2);
  ctx.scale(
    (c.zoomPxPerMm * ctx.canvas.width) / c.widthPx,
    (-c.zoomPxPerMm * ctx.canvas.height) / c.heightPx,
  );
  ctx.translate(-c.centerX, -c.centerY);
  for (const s of b.spans) {
    if (s.name === "triangleVertices") {
      fallbackTriangles(ctx, b[s.name], s);
    } else {
      fallbackQuads(ctx, b[s.name], s);
    }
  }
  ctx.restore();
}
export class WebGL2BoardRenderer {
  private readonly gpu?: GpuBoard;
  private readonly ctx?: Context;
  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: true });
    if (gl) {
      this.gpu = new GpuBoard(gl);
    } else {
      this.ctx = canvas.getContext("2d") ?? undefined;
    }
  }
  render(batches: RenderBatches, camera: Camera2D) {
    this.gpu?.render(batches, camera);
    if (this.ctx) {
      fallback(this.ctx, batches, camera);
    }
  }
  dispose() {
    this.gpu?.dispose();
  }
}
