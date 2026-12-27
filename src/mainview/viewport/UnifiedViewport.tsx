import {
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

import { runDrc } from "../../shared/drc/index.ts";
import { padMatchesPin } from "../../shared/footprints/index.ts";
import {
  contourBBox,
  pointInPolygon,
  sampleContour,
  segmentDistanceMm,
} from "../../shared/model/geometry.ts";
import { applyBoardPatch } from "../../shared/model/ops.ts";
import { normalizeDeg } from "../../shared/model/units.ts";
import { refillRouteOps, searchBoard } from "../../shared/routing/autoroute.ts";
import { getBoardCopper, padLayers } from "../../shared/routing/connectivity.ts";
import type { BoardDocument, BoardOp, CopperLayer, Point2D } from "../../types.ts";
import { findAlignmentGuides, snapPointToGrid, type AlignmentGuide } from "../canvas2d/spatial.ts";
import { diffMarkers, type DiffMarker } from "../canvas2d/webgl-renderer.ts";
import { commitPendingField } from "../pending-field.ts";
import { cursorLabel } from "../studio/view-model.ts";
import { studioRenderer } from "./board-scene.ts";
import {
  fitStudioCamera,
  flatView,
  focusStudioCamera,
  lerpCameraState,
  orbitCamera,
  orbitCameraAround,
  panCamera,
  panCameraAround,
  resizeStudioCamera,
  screenToBoardPlane,
  surfaceZ,
  visibleSide,
  zoomCameraAtPointer,
  type Point3D,
  type StudioCameraState,
} from "./camera.ts";
import { GizmoOverlay } from "./GizmoOverlay.tsx";
import {
  boardIndex,
  buildDirectRouteOps,
  distance,
  extractBoardMetrics,
  filletBoardOutline,
  hitHandle,
  hitTestBoard,
  manipulator,
  midpoint,
  moveOps,
  offset,
  resizeBoardOutline,
  rotationOps,
  rotationSweep,
  sizeOps,
  switchLayer,
  type Handle,
  type Manipulator,
} from "./hit-test.ts";
import type {
  ActiveSelectionTarget,
  CameraPreset,
  Placement,
  HoverTarget,
  UnifiedViewportProps,
} from "./types.ts";
import { ViewCube } from "./ViewCube.tsx";

interface Props extends UnifiedViewportProps {
  markers?: DiffMarker[];
}
type Camera = StudioCameraState;
type PadTarget = Extract<HoverTarget, { kind: "pad" }>;
interface Gesture {
  pointer: number;
  screen: Point2D;
  start: Point2D;
  target: HoverTarget;
  handle: Handle;
  item?: Manipulator;
  camera: Camera;
  navigation?: "pan" | "orbit";
  pivot?: Point3D;
}
interface Route {
  pad: PadTarget;
  layer: CopperLayer;
  vias: Point2D[];
  end: Point2D;
  destination?: PadTarget;
}
interface Preview {
  sweep?: ReturnType<typeof rotationSweep>;
  ops: BoardOp[];
  guides: AlignmentGuide[];
}
interface ViewState extends Preview {
  camera: Camera;
  hover: HoverTarget;
  selected: HoverTarget;
  preview?: BoardDocument;
  origin?: Manipulator;
  route?: Route;
  hoveredHandle?: Handle;
  activeHandle?: Handle;
  placement?: Placement | null;
  pointer?: Point2D;
}
const none: HoverTarget = { kind: "none" };
const empty: Preview = { ops: [], guides: [], sweep: undefined };
function initial(props: Props): ViewState {
  return {
    placement: props.placement,
    camera: fitStudioCamera(props.doc, 800, 600, props.activeSide),
    hover: none,
    selected: none,
    ...empty,
  };
}
function boardPoint(doc: BoardDocument, camera: Camera, pos: Point2D) {
  return screenToBoardPlane(camera, pos.x, pos.y, surfaceZ(doc, camera));
}
function local(canvas: HTMLCanvasElement, e: MouseEvent) {
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}
function pick(doc: BoardDocument, camera: Camera, p: Point2D, side = visibleSide(camera)) {
  return hitTestBoard(doc, side, p, Math.min(1, 5 / camera.orthoZoom));
}
function selection(target: HoverTarget, screenPos: Point2D): ActiveSelectionTarget {
  if (target.kind === "pad") {
    return { kind: target.kind, id: target.componentId, padNumber: target.padNumber, screenPos };
  }
  return { ...target, screenPos };
}
function isAnchorOf(doc: BoardDocument, artId: string, target: HoverTarget) {
  return (
    target.kind === "component" &&
    doc.art.some((a) => a.id === artId && a.anchorComponentId === target.id)
  );
}
function resolve3dHit(doc: BoardDocument, hit: HoverTarget, body?: HoverTarget) {
  if (!body) {
    return hit;
  }
  return hit.kind === "art" && isAnchorOf(doc, hit.id, body) ? hit : body;
}
function itemFor(doc: BoardDocument, state: ViewState, props: Props) {
  const { camera } = state;
  const [id] = props.selection;
  if (!id || props.padNumber || props.netId) {
    return undefined;
  }
  const part = doc.components.find((c) => c.id === id);
  if (part && part.side !== visibleSide(camera)) {
    return undefined;
  }
  return manipulator(doc, id, camera.orthoZoom);
}
function navigation(e: PointerEvent) {
  if (e.button === 1 || (e.button === 2 && e.shiftKey)) {
    return "pan";
  }
  if (e.button === 2 || e.altKey) {
    return "orbit";
  }
  return undefined;
}
function grid(props: Props, p: Point2D) {
  return props.snapEnabled ? snapPointToGrid(p, props.gridMm, "mm", props.doc.meta.datum) : p;
}
function snap(props: Props, camera: Camera, raw: Point2D, handle: Handle = "move", id?: string) {
  if (!props.snapEnabled) {
    return { position: raw, guides: [] };
  }
  const { doc } = props;
  const position = grid(props, raw);
  const targets = [...doc.components, ...doc.board.mountingHoles].filter((c) => c.id !== id);
  const guides = findAlignmentGuides(raw, targets, 5 / camera.orthoZoom).filter(
    (a) => handle === "move" || handle === "xy" || a.axis === handle,
  );
  for (const guide of guides) {
    position[guide.axis] = guide.from[guide.axis];
  }
  return { position, guides: guides.map((a) => ({ ...a, to: position })) };
}
function align(props: Props, g: Gesture, m: Manipulator, delta: Point2D): Preview {
  const { position, guides } = snap(props, g.camera, offset(m.center, delta), g.handle, m.id);
  if (g.handle === "x") {
    position.y = m.center.y;
  }
  if (g.handle === "y") {
    position.x = m.center.x;
  }
  return { guides, ops: moveOps(props.doc, m, position) };
}
function isReadOnly(props: Pick<UnifiedViewportProps, "proposal" | "readOnly">) {
  return Boolean(props.proposal || props.readOnly);
}
function nextPlacement(current: Placement | null | undefined, next: Placement | null | undefined) {
  if (current?.kind === "part" && next?.kind === "part") {
    return { ...next, side: current.side, rotDeg: current.rotDeg };
  }
  return next;
}

function activePlacement(props: Props, state: ViewState) {
  return isReadOnly(props) ? null : state.placement;
}
function ghostAt(props: Props, state: ViewState, pos = state.pointer) {
  const { camera } = state;
  const placement = activePlacement(props, state);
  if (!placement || !pos) {
    return undefined;
  }
  const raw = boardPoint(props.doc, camera, pos);
  if (!raw) {
    return undefined;
  }
  const { position, guides } = snap(props, camera, raw);
  return { ...placement, ...position, guides };
}
function angle(center: Point2D, p: Point2D) {
  return (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
}
function resized(doc: BoardDocument, m: Manipulator, delta: Point2D) {
  if (!m.rim || !m.size) {
    return [];
  }
  const axis = offset(m.rim, m.center, -1);
  const along = (delta.x * axis.x + delta.y * axis.y) / m.extent;
  return sizeOps(doc, m, m.size + along * (m.kind === "slot" ? 1 : 2));
}
function outlineDrag(props: Props, g: Gesture, delta: Point2D) {
  const { doc } = props;
  const { target } = g;
  const metrics = extractBoardMetrics(doc);
  if (target.kind === "edge") {
    const e = metrics.edges[target.edgeIndex];
    return e
      ? resizeBoardOutline(doc, target.edgeIndex, grid(props, offset(e.mid, delta))[e.axis])
      : [];
  }
  if (target.kind === "corner") {
    const dx = target.pos.x === metrics.minX ? delta.x : -delta.x;
    const dy = target.pos.y === metrics.minY ? delta.y : -delta.y;
    return filletBoardOutline(doc, target.radiusMm + (dx + dy) / (2 - Math.SQRT2));
  }
  return [];
}
function edit(props: Props, g: Gesture, p: Point2D, previous?: number): Preview {
  const { item: m, handle } = g;
  const delta = offset(p, g.start, -1);
  if (!m) {
    return { ...empty, ops: outlineDrag(props, g, delta) };
  }
  if (handle === "rotate") {
    const sweep = rotationSweep(
      m.angle ?? 0,
      angle(m.center, g.start),
      angle(m.center, p),
      props.snapEnabled,
      previous,
    );
    return { ...empty, sweep, ops: rotationOps(m.id, sweep.angle) };
  }
  if (handle === "size") {
    return { ...empty, ops: resized(props.doc, m, delta) };
  }
  return align(props, g, m, delta);
}
function preview(doc: BoardDocument, change: Preview) {
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops: change.ops });
  return result.ok ? { ...change, preview: result.document } : { ...empty, preview: undefined };
}
function layerOf(route: Route) {
  return route.vias.length % 2 === 0 ? route.layer : switchLayer(route.layer);
}
function routeOps(doc: BoardDocument, r: Route) {
  const board = searchBoard(doc, r.pad.netId ?? "");
  return buildDirectRouteOps(board, r.pad, r.end, r.layer, r.vias);
}
function finishRoute(props: Props, ops: BoardOp[]) {
  const result = refillRouteOps(props.doc, ops);
  if ("splitNetId" in result) {
    const net = props.doc.nets.find((n) => n.id === result.splitNetId)?.name ?? "existing copper";
    props.onError(
      `Route rejected. Refilling the pour would disconnect ${net}. Route around it or switch layers.`,
    );
  } else if ("issue" in result) {
    const at = cursorLabel(result.issue, props.units);
    props.onError(`Route rejected. ${result.issue.message} near ${at}. Move the path or its vias.`);
  } else {
    props.onDispatch(result.ops, "Route pads");
  }
}
function routeTarget(props: Props, camera: Camera, r: Route, p: Point2D): Route {
  const side = layerOf(r) === "B.Cu" ? "bottom" : "top";
  const hit = pick(props.doc, camera, p, side);
  const destination =
    hit.kind === "pad" && hit.netId === r.pad.netId && distance(hit, r.pad) > 0.001
      ? hit
      : undefined;
  const end = destination ?? grid(props, p);
  return { ...r, end, destination };
}
function routeHint(props: Props, r: Route | undefined, ops: BoardOp[]) {
  const netId = r?.pad.netId;
  props.onRouteHint({
    active: Boolean(r),
    netId,
    netName: props.doc.nets.find((n) => n.id === netId)?.name,
    layer: r ? layerOf(r) : props.activeLayer,
    segmentCount: ops.filter((o) => o.op === "add-track").length,
  });
}
function shortcut(props: Props, id: string, key: string) {
  const c = props.doc.components.find((part) => part.id === id);
  if (!c || c.locked) {
    return;
  }
  if (key === "r") {
    props.onDispatch(rotationOps(id, normalizeDeg(c.rotDeg + 90)), "Rotate component");
  }
  if (key === "f") {
    const side = c.side === "top" ? "bottom" : "top";
    props.onDispatch([{ op: "update-component", id, patch: { side } }], "Flip component");
  }
}
const ORBIT_DEG_PER_PX = 0.22;

function wheelDelta(value: number, deltaMode: number, max: number) {
  const scaled = deltaMode === 0 ? value : value * 16;
  return Math.max(-max, Math.min(max, scaled));
}
function wheelCamera(e: WheelEvent, cam: Camera, pos: Point2D, z: number) {
  if (e.shiftKey) {
    return panCamera(
      cam,
      -wheelDelta(e.deltaX, e.deltaMode, 120) * 0.75,
      -wheelDelta(e.deltaY, e.deltaMode, 120) * 0.75,
    );
  }
  if (e.altKey) {
    return orbitCamera(
      cam,
      -wheelDelta(e.deltaX, e.deltaMode, 120),
      wheelDelta(e.deltaY, e.deltaMode, 120),
      ORBIT_DEG_PER_PX,
    );
  }
  const delta = wheelDelta(e.deltaY, e.deltaMode, e.ctrlKey ? 60 : 120);
  const rate = e.ctrlKey ? 0.005 : 0.0012;
  return zoomCameraAtPointer(cam, pos.x, pos.y, Math.exp(-delta * rate), z);
}
function navigationPivot(doc: BoardDocument, camera: Camera, start: Point2D | null): Point3D {
  const { minX, maxX, minY, maxY } = contourBBox(doc.board.outline);
  const pad = Math.max(maxX - minX, maxY - minY) * 0.5;
  const nearBoard =
    start !== null &&
    start.x >= minX - pad &&
    start.x <= maxX + pad &&
    start.y >= minY - pad &&
    start.y <= maxY + pad;
  if (nearBoard) {
    return { x: start.x, y: start.y, z: surfaceZ(doc, camera) };
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: doc.stackup.thicknessMm / 2 };
}
function navigationCamera(g: Gesture, p: Point2D) {
  const d = offset(p, g.screen, -1);
  if (g.navigation !== "orbit") {
    return g.pivot
      ? panCameraAround(g.camera, g.screen, p, g.pivot)
      : panCamera(g.camera, d.x, d.y);
  }
  return g.pivot
    ? orbitCameraAround(g.camera, d.x, -d.y, g.pivot, ORBIT_DEG_PER_PX)
    : orbitCamera(g.camera, d.x, -d.y, ORBIT_DEG_PER_PX);
}
function currentPreset(camera: Camera): CameraPreset {
  return flatView(camera) ? visibleSide(camera) : "iso";
}
function hoverId(target: HoverTarget) {
  if ("id" in target) {
    return target.id;
  }
  if (target.kind === "edge") {
    return target.edgeIndex;
  }
  return target.kind === "corner" ? target.cornerIndex : undefined;
}
function sameHover(a: HoverTarget, b: HoverTarget) {
  if (a.kind === "pad" && b.kind === "pad") {
    return (
      a.componentId === b.componentId && a.padNumber === b.padNumber && a.x === b.x && a.y === b.y
    );
  }
  return a.kind === b.kind && hoverId(a) === hoverId(b);
}
function landLayers(doc: BoardDocument, target: PadTarget): CopperLayer[] {
  const part = doc.components.find((c) => c.id === target.componentId);
  const pads = part ? doc.footprints[part.footprintId]?.pads : undefined;
  const land = pads?.find((pad) => padMatchesPin(pad, target.padNumber));
  return land ? padLayers(doc, land, part?.side === "bottom") : [];
}
function editableTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.matches("input,textarea,select") || target.isContentEditable)
  );
}
function editableKey(e: KeyboardEvent) {
  return e.isComposing || editableTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey;
}
interface TouchPair {
  center: Point2D;
  span: number;
}
function touchPair(points: Map<number, Point2D>): TouchPair | undefined {
  const [a, b] = points.values();
  return a && b ? { center: midpoint(a, b), span: distance(a, b) } : undefined;
}
function touchCamera(camera: Camera, from: TouchPair, to: TouchPair, z: number) {
  const d = offset(to.center, from.center, -1);
  const moved = flatView(camera)
    ? panCamera(camera, d.x, d.y)
    : orbitCamera(camera, d.x, -d.y, ORBIT_DEG_PER_PX);
  return zoomCameraAtPointer(moved, to.center.x, to.center.y, to.span / Math.max(1, from.span), z);
}

interface PendingDraw {
  state: ViewState;
  props: Props;
}
class Studio {
  private props: Props;
  private state: ViewState;
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: ReturnType<typeof studioRenderer>;
  private readonly publish: (state: ViewState) => void;
  private readonly touches = new Map<number, Point2D>();
  private gesture?: Gesture;
  private animation = 0;
  private drawHandle = 0;
  private drawScheduled = false;
  private drawnState?: ViewState;
  private drawnProps?: Props;
  private pendingDraw?: PendingDraw;
  private pinchScale = 1;
  private sized = false;
  private reported3d?: boolean;
  private lastOutline?: Point2D;
  private readonly events = new AbortController();
  private readonly observer = new ResizeObserver(() => this.resize());
  constructor(
    canvas: HTMLCanvasElement,
    overlay: HTMLCanvasElement,
    props: Props,
    publish: (state: ViewState) => void,
  ) {
    this.canvas = canvas;
    this.renderer = studioRenderer(canvas, overlay);
    this.props = props;
    this.publish = publish;
    this.state = initial(props);
    this.resize();
    this.observer.observe(canvas);
    this.listen();
  }
  private listen() {
    const { canvas } = this;
    const { signal } = this.events;
    this.listenNavigation(canvas, signal);
    canvas.addEventListener("pointerdown", this.press, { signal });
    canvas.addEventListener("pointermove", (e) => this.move(e), { signal });
    canvas.addEventListener("pointerup", (e) => this.up(e), { signal });
    canvas.addEventListener("pointercancel", () => this.cancel(), { signal });
    canvas.addEventListener("pointerleave", (e) => this.leave(e.relatedTarget), { signal });
    canvas.addEventListener("pan:capture", () => this.capture(), { signal });
    this.canvas.ownerDocument.addEventListener("keydown", (e) => this.key(e), { signal });
    globalThis.addEventListener("blur", () => this.cancel(), { signal });
  }
  private listenNavigation(canvas: HTMLCanvasElement, signal: AbortSignal) {
    canvas.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    canvas.addEventListener("dblclick", (e) => this.doubleClick(e), { signal });
    canvas.addEventListener("wheel", (e) => this.wheel(e), { signal, passive: false });
    canvas.addEventListener(
      "gesturestart",
      (e) => {
        e.preventDefault();
        this.pinchScale = 1;
      },
      { signal, passive: false },
    );
    canvas.addEventListener("gesturechange", (e) => this.pinch(e), { signal, passive: false });
  }
  private pinch(e: Event) {
    e.preventDefault();
    if (
      this.touches.size ||
      !("scale" in e) ||
      typeof e.scale !== "number" ||
      !(e.scale > 0 && this.pinchScale > 0)
    ) {
      return;
    }
    globalThis.cancelAnimationFrame?.(this.animation);
    const { camera } = this.state;
    const pos =
      e instanceof MouseEvent
        ? local(this.canvas, e)
        : { x: camera.widthPx / 2, y: camera.heightPx / 2 };
    const factor = Math.max(0.85, Math.min(1.18, e.scale / this.pinchScale));
    this.setCamera(
      zoomCameraAtPointer(camera, pos.x, pos.y, factor, surfaceZ(this.props.doc, camera)),
    );
    this.pinchScale = e.scale;
  }
  dispose() {
    globalThis.cancelAnimationFrame?.(this.animation);
    globalThis.cancelAnimationFrame?.(this.drawHandle);
    this.drawHandle = 0;
    this.drawScheduled = false;
    this.pendingDraw = undefined;
    this.renderer.dispose();
    this.events.abort();
    this.observer.disconnect();
  }
  private isDrawn(state: ViewState, props: Props) {
    return !this.drawScheduled && this.drawnState === state && this.drawnProps === props;
  }
  draw(state: ViewState, props: Props) {
    if (this.isDrawn(state, props)) {
      return;
    }
    if (!this.drawnProps || typeof requestAnimationFrame !== "function") {
      this.drawImmediate(state, props);
      return;
    }
    this.pendingDraw = { state, props };
    if (!this.drawScheduled) {
      this.drawScheduled = true;
      this.drawHandle = requestAnimationFrame(() => this.flushDraw());
    }
  }
  private capture() {
    const pending = this.pendingDraw;
    this.drawImmediate(this.state, pending?.props ?? this.props, true);
  }
  private drawImmediate(state: ViewState, props: Props, forceRender = false) {
    globalThis.cancelAnimationFrame?.(this.drawHandle);
    this.drawHandle = 0;
    this.drawScheduled = false;
    this.pendingDraw = undefined;
    this.renderNow(state, props, forceRender);
  }
  private flushDraw() {
    this.drawScheduled = false;
    this.drawHandle = 0;
    const pending = this.pendingDraw;
    this.pendingDraw = undefined;
    if (pending) {
      this.renderNow(pending.state, pending.props);
    }
  }
  private renderNow(state: ViewState, props: Props, forceRender = false) {
    const doc = state.preview ?? props.doc;
    this.drawnState = state;
    this.drawnProps = props;
    this.renderer.draw(
      {
        ...props,
        doc,
        camera: state.camera,
        hover: state.route?.pad ?? state.hover,
        route: state.route ? state.ops : [],
        editing: Boolean(state.preview),
        activeSide: visibleSide(state.camera),
      },
      forceRender,
    );
  }
  private update(patch: Partial<ViewState>) {
    const previous = this.state.hover;
    this.state = { ...this.state, ...patch };
    if (patch.hover && !sameHover(previous, patch.hover)) {
      this.props.onHoverChange(patch.hover);
    }
    this.publish(this.state);
  }
  sync(props: Props) {
    const old = this.props;
    this.props = props;
    if (
      props.inactive !== old.inactive ||
      old.doc !== props.doc ||
      old.placement !== props.placement ||
      old.proposal !== props.proposal
    ) {
      this.cancel();
    }
    if (old.placement !== props.placement) {
      this.update({ placement: nextPlacement(this.state.placement, props.placement) });
    }
    if (old.selection !== props.selection && props.selection.length) {
      this.update({ selected: none });
    }
    this.syncCamera(props, old);
  }
  private syncFrame(props: Props, old: Props) {
    if (props.panOpen !== old.panOpen) {
      const { widthPx, heightPx } = this.state.camera;
      this.resizeCamera(widthPx, heightPx);
    }
  }
  private syncCamera(props: Props, old: Props) {
    this.syncFrame(props, old);
    this.syncPreset(props, old);
    if (
      props.proposal === old.proposal &&
      props.focusPoint &&
      old.focusPoint !== props.focusPoint
    ) {
      this.animate(
        focusStudioCamera(props.doc, this.state.camera, props.focusPoint, props.dockOpen),
      );
    }
  }
  private syncPreset(props: Props, old: Props) {
    if (props.cameraRequest && props.cameraRequest.nonce !== old.cameraRequest?.nonce) {
      this.preset(props.cameraRequest.preset);
    } else if (
      props.activeSide !== old.activeSide &&
      visibleSide(this.state.camera) !== props.activeSide
    ) {
      this.preset(props.activeSide);
    }
  }
  private resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const { camera } = this.state;
    if (!w || !h) {
      return;
    }
    if (this.sized) {
      if (camera.widthPx !== w || camera.heightPx !== h) {
        this.resizeCamera(w, h);
      }
      return;
    }
    this.sized = true;
    this.fitInitial(w, h);
  }
  private resizeCamera(w: number, h: number) {
    globalThis.cancelAnimationFrame?.(this.animation);
    const { doc, panOpen } = this.props;
    this.update({ camera: resizeStudioCamera(doc, this.state.camera, w, h, panOpen) });
  }
  private fitInitial(w: number, h: number) {
    const preset = this.props.cameraRequest?.preset ?? this.props.activeSide;
    const fitted = fitStudioCamera(this.props.doc, w, h, preset, this.props.panOpen);
    const point = this.props.focusPoint;
    const camera = point
      ? focusStudioCamera(this.props.doc, fitted, point, this.props.dockOpen)
      : fitted;
    this.report3d(!flatView(camera));
    this.update({ camera });
  }
  private report3d(in3d: boolean) {
    if (in3d !== this.reported3d) {
      this.reported3d = in3d;
      this.props.onCamera3dChange?.(in3d);
    }
  }
  private setCamera(camera: Camera) {
    this.lastOutline = undefined;
    const side = visibleSide(camera);
    if (side !== visibleSide(this.state.camera)) {
      this.props.onActiveSideChange(side);
    }
    this.report3d(!flatView(camera));
    this.update({ camera, hover: none, hoveredHandle: undefined });
  }
  private animate(to: Camera) {
    globalThis.cancelAnimationFrame?.(this.animation);
    if (typeof requestAnimationFrame !== "function") {
      this.setCamera(to);
      return;
    }
    const from = this.state.camera;
    const start = performance.now();
    this.animation = requestAnimationFrame((now) => this.tween(from, to, start, now));
  }
  private tween(from: Camera, to: Camera, start: number, now: number) {
    const t = Math.max(0, Math.min(1, (now - start) / 320));
    this.setCamera(lerpCameraState(from, to, t * t * (3 - 2 * t)));
    this.drawImmediate(this.state, this.props);
    if (t < 1) {
      this.animation = requestAnimationFrame((next) => this.tween(from, to, start, next));
    }
  }
  orbit(camera: Camera) {
    globalThis.cancelAnimationFrame?.(this.animation);
    this.setCamera(camera);
  }
  preset(preset: CameraPreset) {
    const { widthPx, heightPx } = this.state.camera;
    this.report3d(preset !== "top" && preset !== "bottom");
    this.animate(fitStudioCamera(this.props.doc, widthPx, heightPx, preset, this.props.panOpen));
  }
  private fit() {
    this.preset(currentPreset(this.state.camera));
  }
  private wheel(e: WheelEvent) {
    e.preventDefault();
    globalThis.cancelAnimationFrame?.(this.animation);
    const { camera } = this.state;
    this.setCamera(wheelCamera(e, camera, local(this.canvas, e), surfaceZ(this.props.doc, camera)));
  }
  private doubleClick(e: MouseEvent) {
    const { doc } = this.props;
    const { camera } = this.state;
    const pos = local(this.canvas, e);
    const p = boardPoint(doc, camera, pos);
    if (p && this.target(p, pos).kind === "none") {
      this.fit();
    }
  }
  private select(target: HoverTarget, pos: Point2D) {
    const active = selection(target, pos);
    if (!isReadOnly(this.props)) {
      this.update({ selected: target, hover: target });
    }
    this.props.onSelect(active.id ? [active.id] : [], active);
  }
  private readonly press = (e: PointerEvent) => {
    commitPendingField();
    globalThis.cancelAnimationFrame?.(this.animation);
    this.down(e);
  };
  private down(e: PointerEvent) {
    const pos = local(this.canvas, e);
    this.canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === "touch") {
      this.touches.set(e.pointerId, pos);
    }
    if (this.touches.size > 1) {
      this.resetEdit();
      return;
    }
    if (activePlacement(this.props, this.state) && e.button === 2) {
      this.props.onCancelPlacement?.();
      return;
    }
    this.startPointer(e, pos);
  }
  private startPointer(e: PointerEvent, pos: Point2D) {
    const { camera } = this.state;
    const start = boardPoint(this.props.doc, camera, pos);
    const nav = navigation(e);
    if (!start && !nav) {
      return;
    }
    this.begin({
      pointer: e.pointerId,
      screen: pos,
      start: start ?? pos,
      camera,
      navigation: nav,
      pivot: nav ? navigationPivot(this.props.doc, camera, start) : undefined,
      target: none,
      handle: "move",
    });
  }
  private begin(g: Gesture) {
    if (g.navigation) {
      this.gesture = g;
      return;
    }
    if (isReadOnly(this.props)) {
      this.select(this.pickSelection(g), g.screen);
      return;
    }
    if (this.state.placement) {
      this.gesture = g;
      this.update({ pointer: g.screen });
      return;
    }
    this.startEdit(g);
  }
  private handleAt(p: Point2D) {
    if (isReadOnly(this.props)) {
      return undefined;
    }
    const item = itemFor(this.props.doc, this.state, this.props);
    const handle = item && hitHandle(item, p, 7 / item.zoom);
    return item && handle ? { item, handle } : undefined;
  }
  private refreshHandle(pos: Point2D) {
    const p = boardPoint(this.props.doc, this.state.camera, pos);
    this.update({ hoveredHandle: p ? this.handleAt(p)?.handle : undefined });
  }
  private pickSelection(g: Gesture): HoverTarget {
    const { doc, showAirwires } = this.props;
    const target = this.target(g.start, g.screen);
    if (!showAirwires || target.kind !== "none") {
      return target;
    }
    const { airwires } = getBoardCopper(doc).connectivity;
    const wire = airwires.find(
      (w) => segmentDistanceMm(g.start, w.from, w.to) * g.camera.orthoZoom <= 3,
    );
    return wire ? { kind: "net", id: wire.netId } : target;
  }
  private startEdit(g: Gesture) {
    const { doc } = this.props;
    const hit = this.handleAt(g.start);
    const target = hit ? itemTarget(doc, hit.item) : this.pickSelection(g);
    const item = "id" in target ? manipulator(doc, target.id, g.camera.orthoZoom) : undefined;
    this.gesture = { ...g, item, target, handle: hit?.handle ?? "move" };
    this.select(target, g.screen);
    this.update({ activeHandle: item ? this.gesture.handle : undefined, hoveredHandle: undefined });
    if (target.kind === "pad") {
      this.startRoute(target);
    }
  }
  private startRoute(pad: PadTarget) {
    if (!pad.netId) {
      return;
    }
    const { doc, activeLayer } = this.props;
    const layers = landLayers(doc, pad);
    const layer = layers.includes(activeLayer) ? activeLayer : (layers[0] ?? activeLayer);
    const route = { pad, layer, vias: [], end: { x: pad.x, y: pad.y } };
    this.update({ route });
    routeHint(this.props, route, []);
  }
  private multiTouch(e: PointerEvent, pos: Point2D) {
    if (e.pointerType !== "touch" || !this.touches.has(e.pointerId)) {
      return false;
    }
    const from = touchPair(this.touches);
    this.touches.set(e.pointerId, pos);
    const to = touchPair(this.touches);
    if (!from || !to) {
      return false;
    }
    const { camera } = this.state;
    this.setCamera(touchCamera(camera, from, to, surfaceZ(this.props.doc, camera)));
    return true;
  }
  private move(e: PointerEvent) {
    const pos = local(this.canvas, e);
    if (this.multiTouch(e, pos)) {
      return;
    }
    const g = this.gesture;
    if (g?.navigation) {
      this.setCamera(navigationCamera(g, pos));
      return;
    }
    this.pointMove(pos, g);
  }
  private pointMove(pos: Point2D, g?: Gesture) {
    if (activePlacement(this.props, this.state)) {
      this.update({ pointer: pos });
      const ghost = ghostAt(this.props, this.state, pos);
      this.props.onCursorMove(ghost ? { x: ghost.x, y: ghost.y } : null);
      return;
    }
    const p = boardPoint(this.props.doc, this.state.camera, pos);
    this.props.onCursorMove(p);
    if (!p) {
      return;
    }
    if (g) {
      this.drag(g, pos, p);
    } else {
      this.hover(p, pos);
    }
  }
  private sceneStale() {
    return (
      (this.drawnState?.preview ?? this.drawnProps?.doc) !== (this.state.preview ?? this.props.doc)
    );
  }
  private target(p: Point2D, pos: Point2D) {
    const { doc } = this.props;
    const { camera } = this.state;
    const hit = pick(doc, camera, p);
    if (hit.kind === "pad" || hit.kind === "hole" || hit.kind === "slot" || flatView(camera)) {
      return hit;
    }
    if (this.sceneStale()) {
      this.drawImmediate(this.state, this.props);
    }
    return resolve3dHit(doc, hit, this.renderer.body(pos, camera, visibleSide(camera)));
  }
  private hover(p: Point2D, pos: Point2D) {
    const hoveredHandle = this.handleAt(p)?.handle;
    const hover = hoveredHandle ? none : this.target(p, pos);
    if (hoveredHandle) {
      this.lastOutline = undefined;
    }
    if (!hoveredHandle && this.keepDimension(hover, pos)) {
      return;
    }
    if (hoveredHandle === this.state.hoveredHandle && sameHover(hover, this.state.hover)) {
      return;
    }
    this.update({ hover, hoveredHandle });
  }
  private keepDimension(hover: HoverTarget, pos: Point2D) {
    if (document.activeElement?.hasAttribute("data-dimension")) {
      return true;
    }
    if (hover.kind === "none" && this.lastOutline && distance(pos, this.lastOutline) < 64) {
      return true;
    }
    this.lastOutline = hover.kind === "edge" || hover.kind === "corner" ? pos : undefined;
    return false;
  }
  private leave(related: EventTarget | null) {
    if (related instanceof Element && related.hasAttribute("data-dimension")) {
      return;
    }
    if (!this.gesture) {
      this.props.onCursorMove(null);
      this.update({ hover: none, hoveredHandle: undefined, pointer: undefined });
    }
  }
  private drag(g: Gesture, pos: Point2D, p: Point2D) {
    if (this.state.route) {
      this.drawRoute(routeTarget(this.props, this.state.camera, this.state.route, p));
      return;
    }
    if (
      g.target.kind === "net" ||
      g.target.kind === "none" ||
      (!this.state.preview && distance(pos, g.screen) < 2)
    ) {
      return;
    }
    const change = edit(this.props, g, p, this.state.sweep?.delta);
    this.update({ ...preview(this.props.doc, change), origin: g.item, pointer: pos });
  }
  private drawRoute(route: Route) {
    const ops = routeOps(this.props.doc, route);
    this.update({ route, ops });
    routeHint(this.props, route, ops);
  }
  private via() {
    const r = this.state.route;
    if (!r || !this.state.ops.length || r.destination) {
      return;
    }
    const last = r.vias.at(-1) ?? r.pad;
    if (distance(last, r.end) > 0.001) {
      this.drawRoute({ ...r, vias: [...r.vias, r.end] });
    }
  }
  private up(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    const g = this.gesture;
    if (!g || g.pointer !== e.pointerId) {
      return;
    }
    const pos = local(this.canvas, e);
    if (!g.navigation && this.state.placement) {
      this.drop(pos);
    } else if (!g.navigation) {
      this.finish(g, pos);
    }
    this.resetEdit();
    if (!this.state.placement && e.pointerType !== "touch") {
      this.refreshHandle(pos);
    }
  }
  private drop(pos: Point2D) {
    const ghost = ghostAt(this.props, this.state, pos);
    if (ghost && pointInPolygon(ghost, sampleContour(this.props.doc.board.outline))) {
      const { x, y, rotDeg, side } = ghost;
      this.props.onConfirmPlacement?.({ x, y }, rotDeg, side);
    }
  }
  private finish(g: Gesture, pos: Point2D) {
    const p = boardPoint(this.props.doc, this.state.camera, pos);
    if (!p || distance(pos, g.screen) < 2) {
      return;
    }
    this.drag(g, pos, p);
    const { ops, route } = this.state;
    if (route?.destination && ops.length) {
      finishRoute(this.props, ops);
    } else if (!route && ops.length) {
      this.props.onDispatch(ops, `Edit ${g.target.kind}`);
    }
  }
  private resetEdit() {
    this.lastOutline = undefined;
    this.gesture = undefined;
    if (this.state.route) {
      routeHint(this.props, undefined, []);
    }
    this.update({
      ...empty,
      pointer: this.props.placement ? this.state.pointer : undefined,
      origin: undefined,
      preview: undefined,
      route: undefined,
      hover: none,
      activeHandle: undefined,
      hoveredHandle: undefined,
    });
  }
  private cancel() {
    this.touches.clear();
    this.resetEdit();
  }
  private key(e: KeyboardEvent) {
    if (this.props.inactive || editableKey(e) || e.repeat) {
      return;
    }
    const key = e.key.toLowerCase();
    const placement = activePlacement(this.props, this.state);
    if (placement) {
      this.placeKey(key, placement);
      return;
    }
    this.command(key);
  }
  private command(key: string) {
    if (key === "escape") {
      this.cancel();
      this.select(none, { x: 0, y: 0 });
      return;
    }
    if (key === "e") {
      this.via();
      return;
    }
    if (!this.gesture) {
      this.editKey(key);
    }
  }
  private placeKey(key: string, placement: Placement) {
    if (key === "escape") {
      this.props.onCancelPlacement?.();
    } else if (key === "r") {
      this.update({ placement: { ...placement, rotDeg: normalizeDeg(placement.rotDeg + 90) } });
    } else if (key === "f") {
      const side = placement.side === "top" ? "bottom" : "top";
      this.update({ placement: { ...placement, side } });
    }
  }
  private editKey(key: string) {
    if (key === "0") {
      this.fit();
      return;
    }

    const m = itemFor(this.props.doc, this.state, this.props);
    if (m?.kind === "component" && !isReadOnly(this.props)) {
      shortcut(this.props, m.id, key);
    } else if (key === "f") {
      this.preset(visibleSide(this.state.camera) === "top" ? "bottom" : "top");
    }
  }
}
function itemTarget(doc: BoardDocument, m: Manipulator): HoverTarget {
  const { kind, id } = m;
  if (kind === "component") {
    return { kind, id, ref: doc.components.find((c) => c.id === id)?.ref ?? id };
  }
  return { kind, id };
}
function pointerCursor({ activeHandle, hoveredHandle, hover, placement, route }: ViewState) {
  const handle = activeHandle ?? hoveredHandle;
  if (!handle) {
    if (hover.kind === "net") {
      return "pointer";
    }
    return placement || route || hover.kind === "pad" || hover.kind === "none"
      ? "crosshair"
      : "move";
  }
  return handleCursor(handle, Boolean(activeHandle));
}
function handleCursor(handle: Handle, active: boolean) {
  if (handle === "x") {
    return "ew-resize";
  }
  if (handle === "y") {
    return "ns-resize";
  }
  if (handle === "size") {
    return "nwse-resize";
  }
  return active ? "grabbing" : "grab";
}
type CanvasRef = RefObject<HTMLCanvasElement | null>;
function useStudio(canvas: CanvasRef, overlay: CanvasRef, props: Props) {
  const [state, setState] = useState(() => initial(props));
  const controller = useRef<Studio | null>(null);
  useLayoutEffect(() => {
    if (!controller.current && canvas.current && overlay.current) {
      controller.current = new Studio(canvas.current, overlay.current, props, setState);
    }
    controller.current?.draw(state, props);
  }, [canvas, overlay, props, state]);
  useLayoutEffect(
    () => () => {
      controller.current?.dispose();
      controller.current = null;
    },
    [],
  );
  useLayoutEffect(() => controller.current?.sync(props), [props]);
  return {
    state,
    onPreset: (preset: CameraPreset) => controller.current?.preset(preset),
    onOrbit: (camera: Camera) => controller.current?.orbit(camera),
  };
}
function overlayTarget(state: ViewState) {
  const { selected, hover } = state;
  if (hover.kind === "none" && (selected.kind === "corner" || selected.kind === "edge")) {
    return selected;
  }
  return hover;
}
const fill: CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  display: "block",
};
function overlayProps(props: Props, state: ViewState) {
  const doc = state.preview ?? props.doc;
  return {
    ...props,
    doc,
    readOnly: isReadOnly(props),
    camera: state.camera,
    activeSide: visibleSide(state.camera),
    item: itemFor(doc, state, props),
    placement: activePlacement(props, state),
    ghost: ghostAt(props, state),
    sweep: state.sweep,
    origin: state.origin,
    pointer: state.pointer,
    hoveredHandle: state.hoveredHandle,
    activeHandle: state.activeHandle,
    hover: overlayTarget(state),
    guides: state.guides,
    dragging: Boolean(state.preview),
  };
}
function useViewportProps(input: UnifiedViewportProps): Props {
  const { doc, proposal } = input;
  const review = useMemo(() => {
    if (!proposal) {
      return undefined;
    }
    const { previewDoc } = proposal;
    return {
      doc: previewDoc,
      drc: runDrc(previewDoc),
      markers: diffMarkers(boardIndex(doc), proposal, boardIndex(previewDoc)),
    };
  }, [doc, proposal]);
  return useMemo(() => ({ ...input, ...review }), [input, review]);
}
function Viewport(input: UnifiedViewportProps) {
  const props = useViewportProps(input);
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const { state, onPreset, onOrbit } = useStudio(canvas, overlay, props);

  const cursor = isReadOnly(props) ? "default" : pointerCursor(state);
  const background = props.darkStudio ? "#141413" : "#efeee9";
  return (
    <div
      style={{ ...fill, position: "relative", background, overflow: "hidden", userSelect: "none" }}
    >
      <canvas
        ref={canvas}
        aria-label="PCB viewport"
        style={{ ...fill, cursor, touchAction: "none" }}
      />
      <canvas ref={overlay} aria-hidden="true" style={{ ...fill, pointerEvents: "none" }} />
      <GizmoOverlay {...overlayProps(props, state)} />
      <ViewCube
        {...props}
        camera={state.camera}
        onPreset={onPreset}
        onOrbit={onOrbit}
        onToggleNets={props.onToggleAirwires}
      />
    </div>
  );
}
export const UnifiedViewport = memo(Viewport);
