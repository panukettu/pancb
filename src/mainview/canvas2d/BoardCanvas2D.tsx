import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  bboxCenter,
  circlePolygon,
  fromPaths64,
  rotatePoint,
  strokePaths,
} from "../../shared/art/geometry.ts";
import {
  contourBBox,
  pointsBBox,
  roundedRectContour,
  sampleContour,
} from "../../shared/model/geometry.ts";
import {
  computeConnectivity,
  fillZone,
  insertLayerSwitchVia,
  walkaroundRoute,
  type RouteRequest,
} from "../../shared/routing/index.ts";
import { DEFAULT_SETTINGS, THEME_PALETTES } from "../../shared/settings.ts";
import type {
  AppSettings,
  ArtGeometry,
  ArtItem,
  BBox2D,
  BoardDocument,
  BoardLayer,
  BoardOp,
  BoardSide,
  BoardSlot,
  ClosedContour,
  CopperLayer,
  CopperZone,
  DrcViolation,
  PanProposalDiff,
  Point2D,
  TrackSegment,
  Via,
} from "../../types.ts";
import { drawHudOverlay, type HudState, type Measurement } from "./hud-overlay.ts";
import {
  boxCorners,
  buildSpatialIndex,
  canvasArt,
  findAlignmentGuides,
  fitBoardCamera,
  pickAtPoint,
  pickInBox,
  screenToBoard,
  snapPointToGrid,
  zoomAroundPointer,
  type BoardIndex,
  type Camera2D,
  type PickItem,
} from "./spatial.ts";
import {
  buildRenderBatches,
  diffMarkers,
  WebGL2BoardRenderer,
  type RenderOptions,
} from "./webgl-renderer.ts";

type Tool = "select" | "outline" | "route" | "zone" | "measure";
type Feature = "hole" | "slot" | "cutout" | "board";
type Mode = NonNullable<RenderOptions["mode"]>;
interface Tools {
  tool: Tool;
  feature: Feature;
  routeMode: RouteRequest["mode"];
  layer: CopperLayer;
  focus: boolean;
  mode: Mode;
  netId: string;
}
export interface BoardCanvas2DProps {
  doc: BoardDocument;
  onOps: (ops: BoardOp[]) => void;
  onSelectionChange?: (ids: string[]) => void;
  settings?: AppSettings;
  className?: string;
  tool?: Tool;
  outlineFeature?: Feature;
  routeMode?: RouteRequest["mode"];
  layer?: CopperLayer;
  focusLayer?: BoardLayer;
  mode?: Mode;
  side?: BoardSide;
  netId?: string;
  violations?: DrcViolation[];
  diff?: PanProposalDiff;
  drillMm?: number;
  slotWidthMm?: number;
  cornerRadiusMm?: number;
  trackWidthMm?: number;
}
interface Config extends Tools {
  props: BoardCanvas2DProps;
  settings: AppSettings;
  setTools: (change: Partial<Tools>) => void;
}
interface Move {
  kind: "move";
  start: Point2D;
  item: PickItem;
  pivot: Point2D;
  targets: Point2D[];
}
interface Routing {
  kind: "route";
  req: RouteRequest;
  tracks: TrackSegment[];
  preview: TrackSegment[];
  vias: Via[];
}
interface Outline {
  kind: "outline";
  start: Point2D;
  feature: Feature;
  id?: string;
  handle?: boolean;
}
type Gesture =
  | Move
  | Routing
  | Outline
  | { kind: "pan" | "measure" | "box" | "zone"; start: Point2D };
interface Preview extends Partial<HudState> {
  ops?: BoardOp[];
}
function plus(a: Point2D, b: Point2D) {
  return { x: a.x + b.x, y: a.y + b.y };
}
function minus(a: Point2D, b: Point2D) {
  return { x: a.x - b.x, y: a.y - b.y };
}
function distance(a: Point2D, b: Point2D) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
function closed(pts: Point2D[]) {
  const [first] = pts;
  return first ? [...pts, first] : [];
}
function shiftArt(g: ArtGeometry, d: Point2D): ArtGeometry {
  if (g.kind === "radial-ticks") {
    return { ...g, cx: g.cx + d.x, cy: g.cy + d.y };
  }
  if (g.kind === "polygon") {
    return {
      ...g,
      points: g.points.map((p) => plus(p, d)),
      holes: g.holes?.map((r) => r.map((p) => plus(p, d))),
    };
  }
  if (g.kind === "polyline") {
    return { ...g, points: g.points.map((p) => plus(p, d)) };
  }
  if (g.kind === "halftone") {
    return { ...g, ...plus(g, d), dots: g.dots.map((p) => ({ ...plus(p, d), r: p.r })) };
  }
  return { ...g, ...plus(g, d) };
}
function artPatch(doc: BoardDocument, a: ArtItem, d: Point2D) {
  const component = doc.components.find((c) => c.id === a.anchorComponentId);
  if (component) {
    const offset = a.anchorOffset ?? { x: 0, y: 0 };
    return { anchorOffset: plus(offset, rotatePoint(d, -component.rotDeg)) };
  }
  return { geometry: shiftArt(a.geometry, d) };
}
function shiftContour(c: ClosedContour, d: Point2D): ClosedContour {
  return {
    start: plus(c.start, d),
    edges: c.edges.map((edge) => {
      const to = plus(edge.to, d);
      if (edge.kind === "arc") {
        return { ...edge, mid: plus(edge.mid, d), to };
      }
      if (edge.kind === "bezier") {
        return { ...edge, cp1: plus(edge.cp1, d), cp2: plus(edge.cp2, d), to };
      }
      return { ...edge, to };
    }),
  };
}
function slotOps(slot: BoardSlot, existing?: string): BoardOp[] {
  const ops: BoardOp[] = [];
  if (existing) {
    ops.push({ op: "remove-slot", id: existing });
  }
  return [...ops, { op: "add-slot", slot }];
}
function cutOps(contour: ClosedContour, id?: string): BoardOp[] {
  if (id === undefined) {
    return [{ op: "add-cutout", contour }];
  }
  const index = Number(id);
  return [
    { op: "remove-cutout", index },
    { op: "add-cutout", contour, index },
  ];
}
function mechanicalMove(doc: BoardDocument, item: PickItem, d: Point2D): BoardOp[] {
  const { id, kind } = item;
  const slot = doc.board.slots.find((s) => s.id === id);
  if (kind === "slot" && slot) {
    return slotOps({ ...slot, start: plus(slot.start, d), end: plus(slot.end, d) }, id);
  }
  const cut = doc.board.cutouts[Number(id)];
  if (kind === "cutout" && cut) {
    return cutOps(shiftContour(cut, d), id);
  }
  return [];
}
function moveOps(doc: BoardDocument, g: Move, d: Point2D): BoardOp[] {
  const { id, kind } = g.item;
  const patch = plus(g.pivot, d);
  if (kind === "component") {
    return [{ op: "update-component", id, patch }];
  }
  if (kind === "hole") {
    return [{ op: "update-mounting-hole", id, patch }];
  }
  const art = doc.art.find((a) => a.id === id);
  if (kind === "art" && art) {
    return [{ op: "update-art", id, patch: artPatch(doc, art, d) }];
  }
  return mechanicalMove(doc, g.item, d);
}
function moveGesture(doc: BoardDocument, item: PickItem, start: Point2D): Move | undefined {
  const { id, kind } = item;
  const part = doc.components.find((c) => c.id === id);
  if (
    part?.locked ||
    doc.art.some((a) => (a.id === id || a.anchorComponentId === id) && a.locked)
  ) {
    return undefined;
  }
  if (!["component", "art", "hole", "slot", "cutout"].includes(kind)) {
    return undefined;
  }
  const targets = [...doc.components, ...doc.board.mountingHoles].filter((p) => p.id !== id);
  const center = kind === "component" ? part : undefined;
  return {
    kind: "move",
    item,
    start,
    pivot: center ?? bboxCenter(item.bounds),
    targets: [...targets, doc.meta.datum],
  };
}
function snap(config: Config, p: Point2D) {
  const { settings, props } = config;
  return settings.snapEnabled ? snapPointToGrid(p, settings.gridMm, "mm", props.doc.meta.datum) : p;
}
function dragPaths(item: PickItem) {
  const [path] = item.paths;
  const first = path?.[0];
  if (!path || !first || !item.radius) {
    return item.paths;
  }
  return path.length === 1
    ? [circlePolygon(first, item.radius)]
    : fromPaths64(strokePaths([path], item.radius * 2));
}
function move(config: Config, g: Move, p: Point2D, tolerance: number): Preview {
  const target = snap(config, plus(g.pivot, minus(p, g.start)));
  const guides = config.settings.snapEnabled
    ? findAlignmentGuides(target, g.targets, tolerance)
    : [];
  for (const guide of guides) {
    target[guide.axis] = guide.from[guide.axis];
  }
  const d = minus(target, g.pivot);
  if (!d.x && !d.y) {
    return { guides };
  }
  const selection = [pointsBBox(boxCorners(g.item.bounds).map((pt) => plus(pt, d)))];
  const preview = dragPaths(g.item).map((r) => closed(r.map((pt) => plus(pt, d))));
  return { selection, guides, preview, ops: moveOps(config.props.doc, g, d) };
}
function resizeStart(g: Outline, b: BBox2D) {
  const center = bboxCenter(b);
  return { x: g.start.x < center.x ? b.maxX : b.minX, y: g.start.y < center.y ? b.maxY : b.minY };
}
function rectangle(props: BoardCanvas2DProps, g: Outline, p: Point2D): Preview {
  const board = g.feature === "board";
  const existing = board ? props.doc.board.outline : props.doc.board.cutouts[Number(g.id)];
  const start = existing ? resizeStart(g, contourBBox(existing)) : g.start;
  const { minX: x, minY: y } = pointsBBox([start, p]);
  const w = Math.abs(start.x - p.x);
  const h = Math.abs(start.y - p.y);
  if (!w || !h) {
    return {};
  }
  const contour = roundedRectContour(w, h, Math.min(props.cornerRadiusMm ?? 0, w / 2, h / 2), {
    x,
    y,
  });
  return {
    selection: [contourBBox(contour)],
    preview: [closed(sampleContour(contour))],
    ops: board ? [{ op: "set-outline", outline: contour }] : cutOps(contour, g.id),
  };
}
function holePreview(props: BoardCanvas2DProps, g: Outline, p: Point2D): Preview {
  const existing = props.doc.board.mountingHoles.find((h) => h.id === g.id);
  const start = existing ?? g.start;
  const radius = g.handle
    ? Math.max(Math.abs(start.x - p.x), Math.abs(start.y - p.y))
    : distance(start, p);
  const drillMm = radius * 2 || existing?.drillMm || props.drillMm || 3;
  const hole = { ...start, id: crypto.randomUUID(), drillMm, plated: false };
  const op: BoardOp = existing
    ? { op: "update-mounting-hole", id: existing.id, patch: { drillMm } }
    : { op: "add-mounting-hole", hole };
  return { ops: [op], preview: [closed(circlePolygon(start, drillMm / 2))] };
}
function slotPreview(props: BoardCanvas2DProps, g: Outline, p: Point2D): Preview {
  const s = props.doc.board.slots.find((slot) => slot.id === g.id);
  let { start } = g;
  if (s) {
    start = distance(g.start, s.start) < distance(g.start, s.end) ? s.end : s.start;
  }
  if (!distance(start, p)) {
    return {};
  }
  const slot = resizedSlot(s, props, start, p);
  return {
    ops: slotOps(slot, g.id),
    preview: fromPaths64(strokePaths([[start, p]], slot.widthMm)).map(closed),
  };
}
function resizedSlot(
  s: BoardSlot | undefined,
  props: BoardCanvas2DProps,
  start: Point2D,
  p: Point2D,
) {
  const widthMm = s?.widthMm ?? props.slotWidthMm ?? 1.6;
  return {
    id: s?.id ?? crypto.randomUUID(),
    start,
    end: p,
    widthMm,
    plated: s?.plated ?? false,
  };
}
function outline(props: BoardCanvas2DProps, g: Outline, p: Point2D) {
  if (g.feature === "slot") {
    return slotPreview(props, g, p);
  }
  if (g.feature === "hole") {
    return holePreview(props, g, p);
  }
  return rectangle(props, g, p);
}
function beginRoute(config: Config, start: Point2D, item?: PickItem): Routing | undefined {
  const { layer, routeMode, netId, props } = config;
  const net = item?.netId ?? netId;
  if (!net) {
    return undefined;
  }
  const pos = item?.center ?? start;
  const req = {
    netId: net,
    start: pos,
    end: pos,
    mode: routeMode,
    layer,
    widthMm: props.trackWidthMm,
  };
  return { kind: "route", req, tracks: [], preview: [], vias: [] };
}
function route(doc: BoardDocument, g: Routing, p: Point2D): Preview {
  if (distance(g.req.end, p)) {
    g.req.end = p;
    g.preview = walkaroundRoute(doc, g.req);
  }
  const tracks = [...g.tracks, ...g.preview];
  const ops: BoardOp[] = tracks.map((track) => ({ op: "add-track", track }));
  for (const via of g.vias) {
    ops.push({ op: "add-via", via });
  }
  return { route: tracks, vias: g.vias, ops };
}
function changeLayer(doc: BoardDocument, g: Routing) {
  const { layer, netId, end } = g.req;
  const next = layer === "F.Cu" ? "B.Cu" : "F.Cu";
  if (!g.preview.length) {
    return;
  }
  g.tracks.push(...g.preview);
  g.vias.push(insertLayerSwitchVia(doc, netId, end, layer, next));
  g.preview = [];
  g.req = { ...g.req, start: end, layer: next };
}
function zoneOps(config: Config, points: Point2D[]): BoardOp[] {
  const { doc } = config.props;
  if (!config.netId) {
    return [];
  }
  const zone: CopperZone = {
    id: crypto.randomUUID(),
    netId: config.netId,
    layer: config.layer,
    outline: points,
    priority: doc.routes.zones.length,
    thermalStyle: "relief",
    thermalGapMm: 0.25,
    thermalSpokeMm: 0.3,
    clearanceMm: doc.rules.minClearanceMm,
    removeIslands: false,
    fillStyle: "solid",
  };
  zone.filledPolygons = fillZone(doc, zone);
  return [{ op: "upsert-zone", zone }];
}

function local(canvas: HTMLCanvasElement, event: MouseEvent) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}
function pan(c: Camera2D, delta: Point2D) {
  return {
    ...c,
    centerX: c.centerX - delta.x / c.zoomPxPerMm,
    centerY: c.centerY + delta.y / c.zoomPxPerMm,
  };
}
function model(doc: BoardDocument) {
  const art = canvasArt(doc);
  return {
    doc,
    art,
    index: buildSpatialIndex(doc, art),
    airwires: computeConnectivity(doc).airwires,
  };
}
function display(config: Config, data: ReturnType<typeof model>) {
  const { props, settings, mode, focus, layer } = config;
  const markers = props.diff ? diffMarkers(data.index, props.diff) : [];
  const palette = THEME_PALETTES[settings.theme];
  const focusLayer = focus ? (props.focusLayer ?? layer) : undefined;
  const side = props.side ?? (layer === "B.Cu" ? "bottom" : "top");
  const batches = buildRenderBatches(props.doc, {
    art: data.art,
    palette,
    mode,
    focusLayer,
    side,
    markers,
  });
  return { markers, batches };
}
function changed(a: Config, b: Config) {
  return (
    a.mode !== b.mode ||
    a.focus !== b.focus ||
    a.layer !== b.layer ||
    a.settings.theme !== b.settings.theme ||
    a.props.diff !== b.props.diff ||
    a.props.side !== b.props.side ||
    a.props.focusLayer !== b.props.focusLayer
  );
}
function picked(index: BoardIndex, item?: PickItem) {
  if (item?.componentId) {
    return index.items.find((i) => i.kind === "component" && i.id === item.componentId);
  }
  return item;
}
function resize(canvas: HTMLCanvasElement, width: number, height: number) {
  canvas.width = Math.round(width * globalThis.devicePixelRatio);
  canvas.height = Math.round(height * globalThis.devicePixelRatio);
}
class Studio {
  private config: Config;
  private readonly base: HTMLCanvasElement;
  private readonly hud: HTMLCanvasElement;
  private readonly renderer: WebGL2BoardRenderer;
  private readonly observer: ResizeObserver;
  private readonly events = new AbortController();
  private data: ReturnType<typeof model>;
  private scene: ReturnType<typeof display>;
  private camera: Camera2D;
  private frame = 0;
  private pinchScale = 1;
  private baseDirty = true;
  private space = false;
  private pointer?: number;
  private gesture?: Gesture;
  private cursor: Point2D = { x: 0, y: 0 };
  private zone: Point2D[] = [];
  private selected: PickItem[] = [];
  private ruler?: Measurement;
  private moved = false;
  private down: Point2D = { x: 0, y: 0 };
  constructor(base: HTMLCanvasElement, hud: HTMLCanvasElement, config: Config) {
    this.base = base;
    this.hud = hud;
    this.config = config;
    this.renderer = new WebGL2BoardRenderer(base);
    this.data = model(config.props.doc);
    this.scene = display(config, this.data);
    this.camera = fitBoardCamera(this.data.doc, hud.clientWidth, hud.clientHeight);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(hud);
    this.listen();
  }
  private listen() {
    const { signal } = this.events;
    this.hud.addEventListener("pointerdown", this.begin, { signal });
    this.hud.addEventListener("pointermove", this.drag, { signal });
    this.hud.addEventListener("pointerup", this.end, { signal });
    this.hud.addEventListener("pointercancel", this.cancel, { signal });
    this.hud.addEventListener("wheel", this.wheel, { passive: false, signal });
    this.hud.addEventListener("keydown", this.key, { signal });
    this.hud.addEventListener("keyup", this.release, { signal });
    this.hud.addEventListener("blur", this.cancel, { signal });
    this.hud.addEventListener("gesturestart", this.pinch, { signal, passive: false });
    this.hud.addEventListener("gesturechange", this.pinch, { signal, passive: false });
  }
  private readonly resize = () => {
    const { clientWidth: w, clientHeight: h } = this.hud;
    if (!w || !h) {
      return;
    }
    resize(this.base, w, h);
    resize(this.hud, w, h);
    this.camera =
      this.camera.widthPx && this.camera.heightPx
        ? { ...this.camera, widthPx: w, heightPx: h }
        : fitBoardCamera(this.data.doc, w, h);
    this.schedule(true);
  };
  update(config: Config) {
    const reload = this.data.doc !== config.props.doc;
    if (reload) {
      this.data = model(config.props.doc);
      const ids = new Set(this.selected.map((i) => i.id));
      this.selected = this.data.index.items.filter((i) => ids.has(i.id));
    }
    if (reload || config.tool !== this.config.tool) {
      this.cancel();
    }
    if (reload || changed(config, this.config)) {
      this.scene = display(config, this.data);
      this.baseDirty = true;
    }
    this.config = config;
    this.schedule();
  }
  private schedule(base = false) {
    this.baseDirty ||= base;
    this.frame ||= requestAnimationFrame(this.draw);
  }
  private readonly draw = () => {
    this.frame = 0;
    if (this.baseDirty) {
      this.renderer.render(this.scene.batches, this.camera);
      this.baseDirty = false;
    }
    const ctx = this.hud.getContext("2d");
    if (ctx) {
      drawHudOverlay(ctx, this.overlay());
    }
  };
  private overlay(): HudState {
    const { settings, props, mode } = this.config;
    return {
      doc: this.data.doc,
      camera: this.camera,
      settings,
      airwires: this.data.airwires,
      violations: props.violations,
      markers: this.scene.markers,
      selection: this.selected.map((i) => i.bounds),
      measure: this.ruler,
      photo: mode !== "cad",
      ...this.preview(),
    };
  }
  private get tolerance() {
    return 5 / this.camera.zoomPxPerMm;
  }
  private get point() {
    return screenToBoard(this.camera, this.cursor);
  }
  private hit() {
    return pickAtPoint(this.data.index, this.point, this.tolerance)[0];
  }
  private preview(): Preview {
    const g = this.gesture;
    const p = snap(this.config, this.point);
    if (!g) {
      return this.zone.length ? { preview: [closed([...this.zone, p])] } : {};
    }
    if (g.kind === "route") {
      return route(this.data.doc, g, this.hit()?.center ?? p);
    }
    if (g.kind === "outline") {
      return outline(this.config.props, g, p);
    }
    return this.toolPreview(g, p);
  }
  private toolPreview(g: Gesture, p: Point2D): Preview {
    if (g.kind === "move") {
      return this.moved ? move(this.config, g, this.point, this.tolerance) : {};
    }

    if (g.kind === "measure") {
      return { measure: { start: g.start, end: p } };
    }
    if (g.kind === "box") {
      return { selection: [pointsBBox([g.start, this.point])] };
    }
    return g.kind === "zone" ? { preview: [closed([...this.zone, p])] } : {};
  }
  private select(items: PickItem[]) {
    this.selected = items;
    this.config.props.onSelectionChange?.(items.map((i) => i.id));
  }
  private startGesture(): Gesture | undefined {
    const { tool, feature } = this.config;
    const start = snap(this.config, this.point);
    if (tool === "measure" || tool === "zone") {
      return { kind: tool, start };
    }
    const hit = this.hit();
    if (tool === "route") {
      return beginRoute(this.config, start, hit);
    }
    if (tool === "outline") {
      const item = pickAtPoint(this.data.index, this.point, this.tolerance).find(
        (i) => i.kind === feature,
      );
      return { kind: "outline", feature, id: item?.id, start };
    }
    return this.beginSelect(hit);
  }
  private handle(): Outline | undefined {
    const [item] = this.selected;
    if (!item || this.selected.length !== 1) {
      return undefined;
    }
    const { kind: feature, bounds, id } = item;
    if (feature !== "slot" && feature !== "hole" && feature !== "cutout") {
      return undefined;
    }
    const corner = boxCorners(bounds).find((p) => distance(p, this.point) <= this.tolerance);
    if (!corner) {
      return undefined;
    }
    return { kind: "outline", feature, id, start: corner, handle: true };
  }
  private beginSelect(hit?: PickItem): Gesture | undefined {
    const handle = this.handle();
    if (handle) {
      return handle;
    }
    const item = picked(this.data.index, hit);
    this.select(item ? [item] : []);
    return item ? moveGesture(this.data.doc, item, this.point) : { kind: "box", start: this.point };
  }
  private readonly begin = (event: PointerEvent) => {
    if (this.pointer !== undefined || event.button > 1) {
      return;
    }
    this.hud.focus({ preventScroll: true });
    this.hud.setPointerCapture(event.pointerId);
    this.pointer = event.pointerId;
    this.cursor = local(this.hud, event);
    this.down = this.cursor;
    this.moved = false;
    this.gesture =
      this.space || event.button === 1 ? { kind: "pan", start: this.cursor } : this.startGesture();
    this.schedule();
  };
  private readonly drag = (event: PointerEvent) => {
    if (this.pointer !== undefined && this.pointer !== event.pointerId) {
      return;
    }
    const prev = this.cursor;
    this.cursor = local(this.hud, event);
    this.moved ||= distance(this.cursor, this.down) > 2;
    if (this.gesture?.kind === "pan") {
      this.camera = pan(this.camera, minus(this.cursor, prev));
      this.schedule(true);
    } else if (this.gesture || this.zone.length) {
      this.schedule();
    }
  };
  private readonly end = (event: PointerEvent) => {
    if (this.pointer !== event.pointerId) {
      return;
    }
    this.drag(event);
    const { gesture } = this;
    const result = this.preview();
    this.gesture = undefined;
    this.pointer = undefined;
    if (gesture) {
      this.commit(gesture, result);
    }
    this.schedule();
  };
  private commit(g: Gesture, result: Preview) {
    if (g.kind === "zone") {
      this.vertex();
      return;
    }
    if (g.kind === "box" && this.moved) {
      this.select(pickInBox(this.data.index, pointsBBox([g.start, this.point])));
    }
    if (result.measure) {
      this.ruler = result.measure;
    }
    this.submit(g, result.ops);
  }
  private submit(g: Gesture, ops?: BoardOp[]) {
    if (g.kind === "outline" && !this.moved && (g.id !== undefined || g.feature !== "hole")) {
      return;
    }
    if (ops?.length) {
      this.config.props.onOps(ops);
    }
  }
  private vertex() {
    const p = snap(this.config, this.point);
    const [first] = this.zone;
    const last = this.zone.at(-1);
    if (
      first &&
      last &&
      this.zone.length >= 3 &&
      Math.min(distance(p, first), distance(p, last)) <= this.tolerance
    ) {
      const ops = zoneOps(this.config, this.zone);
      if (ops.length) {
        this.config.props.onOps(ops);
      }
      this.zone = [];
    } else if (!last || distance(last, p) > 0) {
      this.zone.push(p);
    }
  }
  private readonly cancel = () => {
    this.pointer = undefined;
    this.space = false;
    this.gesture = undefined;
    this.ruler = undefined;
    this.zone = [];
    this.schedule();
  };
  private readonly pinch = (event: Event) => {
    event.preventDefault();
    if (event.type === "gesturestart") {
      this.pinchScale = 1;
      return;
    }
    if ("scale" in event && typeof event.scale === "number") {
      const point = event instanceof MouseEvent ? local(this.hud, event) : this.cursor;
      this.camera = zoomAroundPointer(this.camera, point, event.scale / this.pinchScale);
      this.pinchScale = event.scale;
      this.schedule(true);
    }
  };
  private readonly wheel = (event: WheelEvent) => {
    event.preventDefault();
    const zoom =
      event.ctrlKey ||
      event.metaKey ||
      event.deltaMode !== 0 ||
      (!event.deltaX && Math.abs(event.deltaY) >= 50);
    const factor = event.deltaMode ? 0.1 : 0.002;
    const scale = event.ctrlKey ? 0.01 : factor;
    this.camera = zoom
      ? zoomAroundPointer(this.camera, local(this.hud, event), Math.exp(-event.deltaY * scale))
      : pan(this.camera, { x: -event.deltaX, y: -event.deltaY });
    this.schedule(true);
  };
  private readonly release = (event: KeyboardEvent) => {
    if (event.key === " ") {
      this.space = false;
    }
  };
  private readonly key = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === " ") {
      this.space = true;
      event.preventDefault();
    }
    if (key === "escape") {
      this.cancel();
      this.config.setTools({ tool: "select" });
    }
    this.shortcuts(key);
  };
  private shortcuts(key: string) {
    if (key === "e" && this.gesture?.kind === "route") {
      this.preview();
      changeLayer(this.data.doc, this.gesture);
      this.schedule();
    }

    this.viewKeys(key);
  }
  private viewKeys(key: string) {
    const tools: Record<string, Tool> = { m: "measure", z: "zone", x: "route" };
    const tool = tools[key];
    if (tool) {
      this.config.setTools({ tool });
    }
    if (key === "p") {
      this.config.setTools({ mode: this.config.mode === "cad" ? "photo" : "cad" });
    }
    if (key === "0") {
      this.camera = fitBoardCamera(this.data.doc, this.hud.clientWidth, this.hud.clientHeight);
      this.schedule(true);
    }
  }
  dispose() {
    this.events.abort();
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
    this.renderer.dispose();
    resize(this.base, 0, 0);
    resize(this.hud, 0, 0);
  }
}
function useStudio(config: Config) {
  const base = useRef<HTMLCanvasElement>(null);
  const hud = useRef<HTMLCanvasElement>(null);
  const studio = useRef<Studio | null>(null);
  useLayoutEffect(() => {
    if (studio.current) {
      studio.current.update(config);
    } else if (base.current && hud.current) {
      studio.current = new Studio(base.current, hud.current, config);
    }
  });
  useLayoutEffect(
    () => () => {
      studio.current?.dispose();
      studio.current = null;
    },
    [],
  );
  return { base, hud };
}
interface ChoiceProps<T extends string> {
  label: string;
  values: readonly T[];
  value: T;
  onPick: (value: T) => void;
}
function Choice<T extends string>({ label, values, value, onPick }: ChoiceProps<T>) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => {
        const selected = values[event.target.selectedIndex];
        if (selected) {
          onPick(selected);
        }
      }}
    >
      {values.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </select>
  );
}
const modes: Tools["routeMode"][] = ["45deg", "90deg", "any", "arc", "bezier"];
const features: Feature[] = ["hole", "slot", "cutout", "board"];
const layers: CopperLayer[] = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"];
const faces: CopperLayer[] = ["F.Cu", "B.Cu"];
const tools: Tool[] = ["select", "outline", "route", "zone", "measure"];
const views: Mode[] = ["cad", "photo", "backlight"];
function ToolOptions({ tool, props, feature, netId, routeMode, setTools }: Config) {
  return (
    <>
      {tool === "outline" && (
        <Choice
          label="Outline feature"
          values={features}
          value={feature}
          onPick={(v) => setTools({ feature: v })}
        />
      )}
      {tool === "route" && (
        <Choice
          label="Route mode"
          values={modes}
          value={routeMode}
          onPick={(v) => setTools({ routeMode: v })}
        />
      )}
      {(tool === "route" || tool === "zone") && (
        <select
          aria-label="Net"
          value={netId}
          onChange={(event) => setTools({ netId: event.target.value })}
        >
          {props.doc.nets.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </select>
      )}
    </>
  );
}
interface ToolbarProps {
  label: string;
  children: ReactNode;
  settings?: AppSettings;
}
export function CanvasToolbar({ label, children, settings = DEFAULT_SETTINGS }: ToolbarProps) {
  const t = THEME_PALETTES[settings.theme];
  return (
    <div
      role="group"
      aria-label={label}
      className="pcb-tools"
      style={{
        background: t.surface,
        color: t.ink,
        borderBottom: `1px solid ${t.border}`,
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        padding: "6px 9px",
        gap: 4,
        font: "12px var(--font)",
        accentColor: t.accent,
      }}
    >
      <style href="pancb-tools" precedence="canvas">{`
 .pcb-tools :is(button,select){border:1px solid transparent;padding:4px 8px;cursor:pointer;background:transparent;color:inherit;font:inherit;border-radius:4px;text-transform:capitalize}
 .pcb-tools :is(button,select):hover{background:color-mix(in srgb,currentColor 10%,transparent)}
 .pcb-tools button[aria-pressed=true]{color:inherit;border-color:currentColor;background:color-mix(in srgb,currentColor 13%,transparent)}
 .pcb-tools select{border-color:color-mix(in srgb,currentColor 22%,transparent)}
 .pcb-tools option{color:CanvasText;background:Canvas}
 .pcb-tools output{margin-inline-start:auto;font-variant-numeric:tabular-nums}
 `}</style>
      {children}
    </div>
  );
}
function Toolbar(config: Config) {
  const { props, tool, mode, focus, layer, setTools } = config;
  const copper = props.doc.stackup.layers === 4 ? layers : faces;
  return (
    <CanvasToolbar label="PCB tools" settings={config.settings}>
      {tools.map((t) => (
        <button
          type="button"
          key={t}
          aria-pressed={t === tool}
          onClick={() => setTools({ tool: t })}
        >
          {t}
        </button>
      ))}
      <ToolOptions {...config} />
      <Choice
        label="Active layer"
        values={copper}
        value={layer}
        onPick={(v) => setTools({ layer: v })}
      />
      <button type="button" aria-pressed={focus} onClick={() => setTools({ focus: !focus })}>
        Focus
      </button>
      <Choice label="Preview" values={views} value={mode} onPick={(v) => setTools({ mode: v })} />
      <output>{gridLabel(config.settings)}</output>
    </CanvasToolbar>
  );
}
function gridLabel(settings: AppSettings) {
  const step = settings.units === "mil" ? settings.gridMm / 0.0254 : settings.gridMm;
  return `${Number(step.toFixed(4))} ${settings.units}`;
}
function defaultNet(p: BoardCanvas2DProps) {
  return p.netId ?? p.doc.nets[0]?.id ?? "";
}
function defaults(p: BoardCanvas2DProps): Tools {
  return {
    tool: p.tool ?? "select",
    feature: p.outlineFeature ?? "hole",
    mode: p.mode ?? "cad",
    routeMode: p.routeMode ?? "45deg",
    layer: p.layer ?? "F.Cu",
    netId: defaultNet(p),
    focus: Boolean(p.focusLayer),
  };
}
const fill = { position: "absolute", inset: 0, width: "100%", height: "100%" } as const;
export function BoardCanvas2D(props: BoardCanvas2DProps) {
  const [overrides, setOverrides] = useState<Partial<Tools>>({});
  const config: Config = {
    ...defaults(props),
    ...overrides,
    props,
    settings: props.settings ?? DEFAULT_SETTINGS,
    setTools: (change) => setOverrides((prev) => ({ ...prev, ...change })),
  };
  const { base, hud } = useStudio(config);
  return (
    <div
      className={props.className}
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      <Toolbar {...config} />
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <canvas ref={base} aria-hidden="true" style={fill} />
        <canvas
          aria-label="PCB studio"
          tabIndex={0}
          ref={hud}
          style={{ ...fill, touchAction: "none", cursor: "crosshair" }}
        />
      </div>
    </div>
  );
}
