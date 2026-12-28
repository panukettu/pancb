import { useId, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";

import { circlePolygon, fromPaths64, rotatePoint, strokePaths } from "../../shared/art/geometry.ts";
import { textGeometryPolygons } from "../../shared/art/typography.ts";
import {
  degToUdeg,
  localToBoard,
  milToNm,
  mmToNm,
  nmToMm,
  udegToDeg,
} from "../../shared/model/units.ts";
import { computeConnectivity } from "../../shared/routing/connectivity.ts";
import type { BoardOp, DrcViolation, Point2D } from "../../types.ts";
import { boxCorners, padPolygon, type PickItem, type AlignmentGuide } from "../canvas2d/spatial.ts";
import { boardToScreenPoint, studioCamera, type StudioCameraState } from "./camera.ts";
import {
  axisSegment,
  clusterViolations,
  type rotationSweep,
  planeBox,
  type Handle,
  hitHandle,
  boardIndex,
  extractBoardMetrics,
  filletBoardOutline,
  moveOps,
  resizeBoardOutline,
  rotationOps,
  sizeOps,
  type Manipulator,
} from "./hit-test.ts";
import type { HoverTarget, UnifiedViewportProps, Placement } from "./types.ts";

type Ghost = Placement & Point2D & { guides: AlignmentGuide[] };
interface OverlayProps extends Pick<
  UnifiedViewportProps,
  | "selection"
  | "removedFrom"
  | "padNumber"
  | "netId"
  | "placement"
  | "doc"
  | "drc"
  | "onSelect"
  | "onDispatch"
  | "darkStudio"
  | "activeSide"
  | "showAirwires"
  | "snapEnabled"
  | "units"
> {
  camera: StudioCameraState;
  readOnly?: boolean;
  hover: HoverTarget;
  item?: Manipulator;
  guides: AlignmentGuide[];
  dragging: boolean;
  origin?: Manipulator;
  pointer?: Point2D;
  sweep?: ReturnType<typeof rotationSweep>;
  hoveredHandle?: Handle;
  activeHandle?: Handle;
  ghost?: Ghost;
}
interface Drawing extends OverlayProps {
  project: (p: Point2D) => Point2D;
  metrics: ReturnType<typeof extractBoardMetrics>;
}
interface Dimension {
  key: string;
  pos: Point2D;
  value: number;
  prefix?: string;
  degrees?: boolean;
  edit: (value: number) => BoardOp[];
}
interface PillProps {
  dim: Dimension;
  view: Drawing;
  label: string;
  value: number;
}
const blue = "#1f7ae0";
const orange = "#ff5500";
const absolute: CSSProperties = {
  position: "absolute",
  transform: "translate(-50%, -50%)",
  pointerEvents: "auto",
};
function pillStyle(view: Drawing, p: Point2D): CSSProperties {
  return {
    ...absolute,
    left: Math.max(46, Math.min(p.x, view.camera.widthPx - 46)),
    top: Math.max(15, Math.min(p.y, view.camera.heightPx - 15)),
    background: view.darkStudio ? "#272725" : "#fffffff5",
    border: "1px solid #80808045",
    borderRadius: 7,
    color: view.darkStudio ? "#faf9f5" : "#212321",
    boxShadow: "0 2px 6px #0002",
    padding: "3px 7px",
    minHeight: 0,
    minWidth: 0,
    font: "600 11px/15px var(--font)",
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  };
}
function boardValue(value: number, { dim, view, value: displayed }: PillProps) {
  if (value === displayed) {
    return dim.value;
  }
  if (dim.degrees) {
    return udegToDeg(degToUdeg(value));
  }
  return nmToMm(view.units === "mil" ? milToNm(value) : mmToNm(value));
}
function submit(e: KeyboardEvent<HTMLInputElement>, props: PillProps) {
  if (e.key === "Escape") {
    e.currentTarget.blur();
  }
  if (e.key !== "Enter") {
    return;
  }
  const { valueAsNumber } = e.currentTarget;
  if (!Number.isFinite(valueAsNumber)) {
    return;
  }
  const converted = boardValue(valueAsNumber, props);
  const ops = converted === props.dim.value ? [] : props.dim.edit(converted);
  if (ops.length) {
    props.view.onDispatch(ops, props.dim.key);
  }
  e.currentTarget.blur();
}
function selectText(node: HTMLInputElement | null) {
  node?.focus();
  node?.select();
}
function dimensionPill(view: Drawing, dim: Dimension) {
  const scale = view.units === "mil" ? 0.0254 : 1;
  const value = dim.degrees ? dim.value : dim.value / scale;
  const label = dim.degrees
    ? `${Number(value.toFixed(2))}°`
    : `${dim.prefix ?? ""}${value.toFixed(2)} ${view.units}`;
  if (view.readOnly) {
    const style = { ...pillStyle(view, dim.pos), pointerEvents: "none" } as const;
    return (
      <span key={dim.key} style={style}>
        {label}
      </span>
    );
  }
  return (
    <Pill key={dim.key} dim={dim} view={view} label={label} value={Number(value.toFixed(6))} />
  );
}
function Pill(props: PillProps) {
  const [editing, setEditing] = useState(false);
  const { dim, view, label, value } = props;
  const style = pillStyle(view, dim.pos);
  if (editing) {
    return (
      <input
        data-dimension=""
        type="number"
        step="any"
        aria-label={dim.key}
        ref={selectText}
        style={{ ...style, width: 92, outline: `2px solid ${blue}` }}
        defaultValue={value}
        onKeyDown={(e) => submit(e, props)}
        onBlur={() => {
          if (!document.querySelector("dialog[open]")) {
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      data-dimension=""
      aria-label={`${dim.key} ${label}`}
      style={style}
      onClick={() => setEditing(true)}
    >
      {label}
    </button>
  );
}
function outward(point: Point2D, from: Point2D, amount: number) {
  const angle = Math.atan2(point.y - from.y, point.x - from.x);
  return { x: point.x + Math.cos(angle) * amount, y: point.y + Math.sin(angle) * amount };
}
function line(a: Point2D, b: Point2D) {
  return `M${a.x} ${a.y}L${b.x} ${b.y}`;
}
function segment(v: Drawing, a: Point2D, b: Point2D) {
  return line(v.project(a), v.project(b));
}
function polar(center: Point2D, r: number, degrees: number) {
  const a = (degrees * Math.PI) / 180;
  return { x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r };
}
function arc(v: Drawing, center: Point2D, r: number, start = 0, sweep = 360) {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / 4));
  return Array.from({ length: n + 1 }, (_, i) => {
    const p = v.project(polar(center, r, start + (sweep * i) / n));
    return `${i === 0 ? "M" : "L"}${p.x} ${p.y}`;
  }).join("");
}
function tick(v: Drawing, m: Manipulator, i: number) {
  const major = i % 6 === 0;
  const size = i % 3 === 0 ? 0.08 : 0.035;
  const deg = (v.sweep?.start ?? 0) + 15 * i;
  const a = polar(m.center, m.extent, deg);
  const b = polar(m.center, m.extent * (1 - size), deg);
  return <path key={i} d={segment(v, a, b)} strokeWidth={major ? 2.5 : 1} />;
}
function feedback(v: Drawing, h: Handle) {
  const hot = (v.activeHandle ?? v.hoveredHandle) === h;
  return { hot, extra: hot ? 1.5 : 0, opacity: v.activeHandle && !hot ? 0.28 : 1 };
}
function halo(p: Point2D, r: number) {
  return <circle cx={p.x} cy={p.y} r={r} fill="#ffffff38" stroke="#fff" strokeWidth={3} />;
}
function arrow(v: Drawing, m: Manipulator, axis: "x" | "y") {
  const { start, tip } = axisSegment(m, axis);
  const a = v.project(start);
  const b = v.project(tip);
  const color = axis === "x" ? orange : "#0aa870";
  const angle = (180 * Math.atan2(b.y - a.y, b.x - a.x)) / Math.PI;
  const { hot, extra, opacity } = feedback(v, axis);
  const badge = outward(b, a, -12);
  return (
    <g opacity={opacity} stroke={color} fill={color}>
      {hot && halo(badge, 15)}
      <path d={line(a, badge)} strokeWidth={4 + extra} strokeLinecap="round" />
      <path
        d="M0 0L-18 -10L-18 10Z"
        strokeLinejoin="round"
        strokeWidth={1 + extra}
        transform={`translate(${b.x} ${b.y}) rotate(${angle}) scale(${hot ? 1.13 : 1})`}
      />
      <text
        x={badge.x}
        y={badge.y + 3.5}
        fontSize={10}
        fontWeight={900}
        textAnchor="middle"
        stroke="none"
        fill="white"
      >
        {axis.toUpperCase()}
      </text>
    </g>
  );
}
function handle(p: Point2D) {
  return <circle cx={p.x} cy={p.y} r={5} fill={orange} stroke="#fff" strokeWidth={1.5} />;
}
function puck(v: Drawing, m: Manipulator) {
  const { hot, extra, opacity } = feedback(v, "move");
  const p = v.project(m.center);
  return (
    <g opacity={opacity}>
      {hot && halo(p, 16)}
      <circle
        cx={p.x}
        cy={p.y}
        r={10 + extra}
        fill="#ffffffdd"
        stroke="white"
        strokeWidth={2 + extra}
      />
      <circle cx={p.x} cy={p.y} r={7 + extra} fill={hot ? orange : blue} />
    </g>
  );
}
function planar(v: Drawing, m: Manipulator) {
  const { hot, extra, opacity } = feedback(v, "xy");
  const points = projected(v, boxCorners(planeBox(m)));
  return (
    <g opacity={opacity} strokeLinejoin="round">
      {hot && <polygon points={points} fill="none" stroke="white" strokeWidth={7} />}
      <polygon
        points={points}
        stroke={blue}
        strokeWidth={2 + extra}
        fill={blue}
        fillOpacity={hot ? 0.8 : 0.38}
      />
    </g>
  );
}
function rotationGrip(v: Drawing, m: Manipulator, deg: number) {
  const { hot, extra } = feedback(v, "rotate");
  const p = v.project(polar(m.center, m.extent, deg));
  return (
    <g key={deg}>
      {hot && halo(p, 15)}
      <circle
        cx={p.x}
        cy={p.y}
        r={10 + extra}
        stroke="white"
        strokeWidth={1.5 + extra}
        fill={blue}
      />
      <text
        x={p.x}
        y={p.y + 5}
        fill="white"
        stroke="none"
        fontWeight={800}
        textAnchor="middle"
        fontSize={16}
      >
        ↻
      </text>
    </g>
  );
}
function rotationSector(v: Drawing, m: Manipulator) {
  if (!v.sweep) {
    return null;
  }
  const { start, delta } = v.sweep;
  const sweep = delta % 360 || (delta ? Math.sign(delta) * 360 : 0);
  const curve = arc(v, m.center, m.extent, start, sweep);
  const { x, y } = v.project(m.center);
  return (
    <g stroke={orange} strokeLinejoin="round">
      <path d={`${curve}L${x} ${y}Z`} fill={orange} fillOpacity={0.2} />
      <path d={curve} strokeWidth={4} strokeLinecap="round" />
    </g>
  );
}
function rotationRing(v: Drawing, m: Manipulator) {
  const { hot, extra, opacity } = feedback(v, "rotate");
  const ring = arc(v, m.center, m.extent);
  return (
    <g opacity={opacity} stroke={blue} fill="none">
      {hot && <path d={ring} stroke="white" strokeWidth={7} />}
      <path d={ring} strokeWidth={2 + extra} />
      {rotationSector(v, m)}
      {v.snapEnabled && Array.from({ length: 24 }, (_, i) => tick(v, m, i))}
      {!v.sweep && [45, 225].map((deg) => rotationGrip(v, m, deg))}
    </g>
  );
}
function resizeGrip(v: Drawing, m: Manipulator, rim: Point2D) {
  const { hot, extra, opacity } = feedback(v, "size");
  const p = v.project(rim);
  const r = 6 + extra;
  return (
    <g opacity={opacity}>
      <path d={segment(v, m.center, rim)} stroke={orange} strokeWidth={2 + extra} />
      {hot && halo(p, 13)}
      <rect
        x={p.x - r}
        y={p.y - r}
        width={2 * r}
        height={2 * r}
        rx={2}
        fill={orange}
        stroke="white"
        strokeWidth={2 + extra}
      />
    </g>
  );
}
function gizmo(v: Drawing, m: Manipulator) {
  return (
    <g style={{ filter: "drop-shadow(0 1px 2px #0006)" }}>
      {m.rim ? (
        resizeGrip(v, m, m.rim)
      ) : (
        <>
          {rotationRing(v, m)}
          {planar(v, m)}
          {arrow(v, m, "x")}
          {arrow(v, m, "y")}
        </>
      )}
      {puck(v, m)}
    </g>
  );
}
const labels: Record<Handle, string> = {
  move: "Move",
  xy: "Move XY",
  x: "Move X",
  y: "Move Y",
  rotate: "Rotate",
  size: "Resize",
};
function signed(n: number) {
  const value = Number(n.toFixed(2));
  return value > 0 ? `+${value}` : String(value);
}
function deltaLength(v: Drawing, mm: number) {
  return `${signed(v.units === "mil" ? mm / 0.0254 : mm)} ${v.units}`;
}
function liveValue(v: Drawing, m: Manipulator, h: Handle) {
  if (v.sweep) {
    return `${signed(v.sweep.delta)}°`;
  }
  const from = v.origin;
  if (!from) {
    return labels[h];
  }
  if (h === "size" && m.size && from.size) {
    const delta = m.size - from.size;
    return `${m.kind === "hole" ? "ΔØ" : "ΔL"} ${deltaLength(v, delta)}`;
  }
  return moveLabel(v, m, from, h);
}
function moveLabel(v: Drawing, m: Manipulator, from: Manipulator, h: Handle) {
  const dx = `ΔX ${deltaLength(v, m.center.x - from.center.x)}`;
  const dy = `ΔY ${deltaLength(v, m.center.y - from.center.y)}`;
  if (h === "x" || h === "y") {
    return h === "x" ? dx : dy;
  }
  return `${dx}   ${dy}`;
}
function labelPosition(v: Drawing, center: Point2D, extent: number) {
  const { heightPx, widthPx } = v.camera;
  const x = Math.max(135, Math.min(center.x, widthPx - 205));
  const top = center.y - extent - 32;
  const bottom = center.y + extent + 32;
  const preferBottom = v.dragging && v.pointer && v.pointer.y < center.y;
  if (bottom < heightPx - 85 && (preferBottom || top < 72)) {
    return { x, y: Math.max(72, bottom) };
  }
  if (top >= 72) {
    return { x, y: Math.min(top, heightPx - 85) };
  }
  return sideLabel(v.camera, center, extent, preferBottom ? heightPx - 85 : 72);
}
function sideLabel(
  { widthPx, heightPx }: StudioCameraState,
  center: Point2D,
  extent: number,
  fallbackY: number,
) {
  const left = center.x - extent - 120;
  const right = center.x + extent + 120;
  if (left > 130 || right < widthPx - 205) {
    const x = Math.min(left > 130 ? left : right, widthPx - 205);
    return { x, y: Math.max(72, Math.min(center.y, heightPx - 85)) };
  }
  return { x: Math.min(widthPx / 2, widthPx - 205), y: fallbackY };
}
function readout(v: Drawing, pos: Point2D, value: string) {
  return (
    <output
      style={{
        ...pillStyle(v, pos),
        zIndex: 7,
        pointerEvents: "none",
        background: "#142239",
        color: "white",
        padding: "5px 9px",
      }}
    >
      {value}
    </output>
  );
}
function edgeLabel(v: Drawing) {
  const { hover, pointer } = v;
  if (!v.dragging || !pointer) {
    return null;
  }
  const pos = labelPosition(v, pointer, 18);
  if (hover.kind === "corner") {
    return readout(v, pos, `ΔR ${deltaLength(v, v.metrics.radiusMm - hover.radiusMm)}`);
  }
  if (hover.kind === "edge") {
    const edge = v.metrics.edges[hover.edgeIndex];
    if (edge) {
      const { axis, mid } = edge;
      return readout(
        v,
        pos,
        `Δ${axis.toUpperCase()} ${deltaLength(v, mid[axis] - hover.mid[axis])}`,
      );
    }
  }
  return null;
}
function handleLabel(v: Drawing) {
  const h = v.activeHandle ?? v.hoveredHandle;
  const m = v.item;
  if (!h || !m) {
    return edgeLabel(v);
  }
  const center = v.project(m.center);
  return readout(v, labelPosition(v, center, m.extent * m.zoom), liveValue(v, m, h));
}
function corner(v: Drawing, index: number) {
  const { minX, minY, radiusMm: r, corners } = v.metrics;
  const vertex = corners[index] ?? { x: minX, y: minY };
  const dx = vertex.x === minX ? 1 : -1;
  const dy = vertex.y === minY ? 1 : -1;
  const center = { x: vertex.x + dx * r, y: vertex.y + dy * r };
  const start = 180 + index * 90;
  const pos = polar(center, r, start + 45);
  return { center, start, pos, r };
}
function targetItem(v: Drawing) {
  const { hover } = v;
  const { items } = boardIndex(v.doc);
  if (hover.kind === "pad") {
    return items.find(
      (i) =>
        i.kind === "pad" &&
        i.componentId === hover.componentId &&
        i.number === hover.padNumber &&
        i.center?.x === hover.x &&
        i.center.y === hover.y,
    );
  }
  if ("id" in hover) {
    return items.find((i) => i.kind === hover.kind && i.id === hover.id);
  }
  return undefined;
}
const contourCache = new WeakMap<PickItem, Point2D[][]>();
function strokeContours(item: PickItem, radius: number) {
  const cached = contourCache.get(item);
  if (cached) {
    return cached;
  }
  const contours = fromPaths64(strokePaths(item.paths, 2 * radius));
  contourCache.set(item, contours);
  return contours;
}
function itemPath(v: Drawing, item: PickItem) {
  const { radius, paths } = item;
  const [center] = paths[0] ?? [];
  if (radius && center && item.kind !== "slot" && item.kind !== "track") {
    return `${arc(v, center, radius)}Z`;
  }
  const contours = radius ? strokeContours(item, radius) : paths;
  return contours.map((points) => `M${projected(v, points, "L")}Z`).join("");
}
function selectionPath(kind: string, d: string, stroke: string) {
  if (!d) {
    return null;
  }
  return (
    <g strokeLinejoin="round">
      <path d={d} stroke="#141413ad" strokeWidth={4} fill="none" />
      <path
        data-selection={kind}
        d={d}
        stroke={stroke}
        strokeWidth={2}
        fill={stroke}
        fillOpacity={0.22}
      />
    </g>
  );
}

function selectedPad(v: Drawing, item: PickItem) {
  if (!v.padNumber || item.componentId !== v.selection[0]) {
    return false;
  }
  return item.number === v.padNumber || Boolean(item.pinNumbers?.includes(v.padNumber));
}

function selectedComponent(v: Drawing, item: PickItem) {
  return !v.padNumber && item.kind === "component" && v.selection.includes(item.id);
}

function selectionItems(v: Drawing) {
  return boardIndex(v.removedFrom ?? v.doc).items;
}

function selectedGeometry(v: Drawing) {
  const { selection, netId } = v;
  if (!selection.length && !netId) {
    return null;
  }
  const paths = { component: "", pad: "", net: "" };
  for (const item of selectionItems(v)) {
    if (netId && item.netId === netId) {
      paths.net += itemPath(v, item);
    }
    if (selectedPad(v, item)) {
      paths.pad += itemPath(v, item);
    }
    if (selectedComponent(v, item)) {
      paths.component += itemPath(v, item);
    }
  }
  return (
    <>
      {selectionPath("net", paths.net, "#41cde4")}
      {selectionPath("component", paths.component, orange)}
      {selectionPath("pad", paths.pad, orange)}
    </>
  );
}
function highlightPath(v: Drawing) {
  const { hover, metrics } = v;
  if (hover.kind === "none") {
    return "";
  }
  if (hover.kind === "edge") {
    const e = metrics.edges[hover.edgeIndex];
    return e ? segment(v, e.start, e.end) : "";
  }
  if (hover.kind === "corner") {
    const { center, start, r } = corner(v, hover.cornerIndex);
    return arc(v, center, r, start, 90);
  }
  const item = targetItem(v);
  return item ? itemPath(v, item) : "";
}
function highlight(v: Drawing) {
  const { hover } = v;
  const d = highlightPath(v);
  if (!d) {
    return null;
  }
  const stroke = v.dragging || hover.kind === "pad" ? orange : blue;
  const fill = hover.kind === "corner" || hover.kind === "edge" ? "none" : stroke;
  return (
    <g strokeLinejoin="round" strokeLinecap="round" fill="none">
      <path d={d} stroke="#ffffffad" strokeWidth={4} />
      <path
        data-hover={hover.kind}
        d={d}
        stroke={stroke}
        strokeWidth={2}
        fill={fill}
        fillOpacity={0.12}
        fillRule="evenodd"
      />
      {hover.kind === "corner" && handle(v.project(corner(v, hover.cornerIndex).pos))}
    </g>
  );
}
function projected(v: Drawing, points: Point2D[], separator = " ") {
  return points
    .map((p) => v.project(p))
    .map((p) => `${p.x},${p.y}`)
    .join(separator);
}
function boardCenter(v: Drawing) {
  const { minX, minY, maxX, maxY } = v.metrics;
  return v.project({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
}
function compactDimensions(v: Drawing, horizontal: boolean) {
  const { insetRight, widthPx } = v.camera;
  if (!insetRight || widthPx - insetRight >= 650 || v.hover.kind === "edge") {
    return undefined;
  }
  const center = boardCenter(v);
  const top = v.project({ x: v.metrics.minX, y: v.metrics.maxY });
  return {
    prefix: horizontal ? "W " : "H ",
    pos: { x: center.x + (horizontal ? -46 : 46), y: Math.min(top.y, 2 * center.y - top.y) - 26 },
  };
}
function boardDimensions(v: Drawing): Dimension[] {
  const { hover, metrics, doc } = v;
  if (hover.kind === "corner") {
    const c = corner(v, hover.cornerIndex);
    return [
      {
        key: "Fillet radius",
        pos: outward(v.project(c.pos), boardCenter(v), 46),
        prefix: "R",
        value: c.r,
        edit: (r) => filletBoardOutline(doc, r),
      },
    ];
  }
  const indices = hover.kind === "edge" ? [hover.edgeIndex] : [2, 3];
  return indices.flatMap((i) => {
    const e = metrics.edges[i];
    if (!e) {
      return [];
    }
    const horizontal = e.axis === "y";
    const origin = horizontal ? metrics.minX : metrics.minY;
    return [
      {
        key: horizontal ? "Board width" : "Board height",
        pos: outward(v.project(e.mid), boardCenter(v), horizontal ? 26 : 48),
        ...compactDimensions(v, horizontal),
        value: e.lengthMm,
        edit: (n: number) => resizeBoardOutline(doc, horizontal ? 1 : 2, origin + n),
      },
    ];
  });
}
function references(v: Drawing, m: Manipulator) {
  const { minX, minY } = v.metrics;
  return { x: { ...m.center, x: minX }, y: { ...m.center, y: minY } };
}
function datumPosition(v: Drawing, m: Manipulator, reference: Point2D) {
  const center = v.project(m.center);
  const end = v.project(reference);
  const angle = Math.atan2(end.y - center.y, end.x - center.x);
  const radius = m.extent * m.zoom + 24 + 30 * Math.abs(Math.cos(angle));
  const dy = radius * Math.sin(angle);
  const toolbarTop = v.camera.heightPx - (v.camera.insetBottom ?? 0) - 146;
  const above = center.y + dy > toolbarTop && dy > 0 && center.y - dy > 70;
  return { x: center.x + radius * Math.cos(angle), y: center.y + (above ? -dy : dy) };
}
function datum(v: Drawing, m: Manipulator, axis: "x" | "y"): Dimension {
  const a = references(v, m)[axis];
  const label = axis.toUpperCase();
  return {
    key: `${m.id} ${label}`,
    prefix: `Δ${label} `,
    pos: datumPosition(v, m, a),
    value: m.center[axis] - a[axis],
    edit: (n) => moveOps(v.doc, m, { ...m.center, [axis]: a[axis] + n }),
  };
}
const sizeLabels = { hole: "Drill", slot: "Slot length", art: "Art diagonal", component: "Size" };
function dimensions(v: Drawing): Dimension[] {
  const { item: m, hover } = v;
  if (!m || hover.kind === "edge" || hover.kind === "corner") {
    return boardDimensions(v);
  }
  const dims = [datum(v, m, "x"), datum(v, m, "y")];
  const tip = v.project({ x: m.center.x + m.extent, y: m.center.y });
  const pos = outward(tip, v.project(m.center), 44);
  if (m.angle !== undefined) {
    dims.push({
      key: "Rotation",
      pos,
      degrees: true,
      value: m.angle,
      edit: (n) => rotationOps(m.id, n),
    });
  }
  if (m.size !== undefined) {
    const hole = m.kind === "hole";
    dims.push({
      key: sizeLabels[m.kind],
      prefix: hole ? "Ø" : "",
      pos,
      value: m.size,
      edit: (n) => sizeOps(v.doc, m, n),
    });
  }
  return dims;
}
function dragGuides(v: Drawing, m: Manipulator) {
  const { origin, activeHandle: h } = v;
  if (!origin || h === "rotate") {
    return null;
  }
  const span = m.extent + 42 / m.zoom;
  const { x, y } = m.center;
  return (
    <g strokeDasharray="5 4" strokeWidth={1.4}>
      {h !== "y" && <path d={segment(v, { x: x - span, y }, { x: x + span, y })} stroke={orange} />}
      {h !== "x" && (
        <path d={segment(v, { x, y: y - span }, { x, y: y + span })} stroke="#12bc88" />
      )}
      <path d={segment(v, origin.center, m.center)} stroke={blue} />
    </g>
  );
}
function construction(v: Drawing) {
  const { item: m, guides } = v;
  if (!m) {
    return null;
  }
  const { x, y } = references(v, m);
  return (
    <>
      {v.dragging ? (
        dragGuides(v, m)
      ) : (
        <path
          d={segment(v, m.center, x) + segment(v, m.center, y)}
          stroke={blue}
          strokeDasharray="3 3"
        />
      )}
      {alignment(v, guides)}
      {gizmo(v, m)}
    </>
  );
}
interface PinProps {
  view: Drawing;
  issues: DrcViolation[];
  first: DrcViolation;
}
const pinCss = `
.drc-pin [role="tooltip"] { display: none; }
.drc-pin:focus-within [role="tooltip"], .drc-pin:hover [role="tooltip"] { display: grid; }
.drc-pin:hover button svg, .drc-pin:focus-within button svg { transform: scale(1.25); }
.drc-pin:hover [role="tooltip"] { z-index: 8 !important; }
`;
function pinButtonStyle(screenPos: Point2D): CSSProperties {
  return {
    ...absolute,
    top: screenPos.y,
    left: screenPos.x,
    width: 18,
    height: 18,
    minHeight: 0,
    minWidth: 0,
    padding: 0,
    background: "transparent",
    border: "none",
    boxShadow: "none",
    display: "grid",
    placeItems: "center",
  };
}
function pinIcon(issues: DrcViolation[], dark: boolean) {
  const stroke = issues.some((i) => i.severity === "error") ? orange : "#c9972c";
  const halo = dark ? "#141413cc" : "#fcfbf8dd";
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <polygon points="8,2.2 13.8,8 8,13.8 2.2,8" fill={halo} stroke={stroke} strokeWidth="1.4" />
      <circle cx="8" cy="8" r="1.6" fill={stroke} />
    </svg>
  );
}
function tooltipStyle(view: Drawing, p: Point2D): CSSProperties {
  const { widthPx, heightPx } = view.camera;
  const above = p.y > heightPx / 2;
  const width = Math.min(290, widthPx - 32);
  const leftInset = widthPx > 500 ? 68 : 12;
  const rightInset = widthPx > 500 ? 114 : 12;
  const top = Math.max(64, Math.min(above ? p.y - 9 : p.y + 9, heightPx - 60));
  return {
    ...pillStyle(view, p),
    width,
    top,
    left: Math.max(width / 2 + leftInset, Math.min(p.x, widthPx - width / 2 - rightInset)),
    maxHeight: above ? top - 64 : heightPx - 60 - top,
    overflowY: "auto",
    transform: above ? "translate(-50%, -100%)" : "translateX(-50%)",
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    boxShadow: "0 3px 14px #0003",
    padding: 8,
    gap: 6,
    zIndex: 7,
  };
}
function selectionKind(kind: PickItem["kind"] | undefined) {
  return kind === "component" || kind === "art" || kind === "hole" || kind === "slot"
    ? kind
    : "none";
}
function issueItem(view: Drawing, issue: DrcViolation, id: string) {
  const { items } = boardIndex(view.doc);
  if (issue.code === "unconnected") {
    const part = view.doc.components.find((c) => id.startsWith(`${c.ref}.`));
    if (part) {
      return items.find((i) => i.componentId === part.id && `${part.ref}.${i.number}` === id);
    }
  }
  return items.find((i) => i.id === id);
}
function inspectIssue(view: Drawing, issue: DrcViolation) {
  const items = issue.itemIds.map((id) => issueItem(view, issue, id));
  const ids = issue.itemIds.map((id, i) => items[i]?.componentId ?? id);
  const selection = [...new Set(ids)];
  const [id] = selection;
  const [item] = items;
  const target = { id, screenPos: view.project(issue) };
  if (item?.kind === "pad") {
    view.onSelect(selection, {
      ...target,
      kind: "pad",
      padNumber: item.number,
    });
    return;
  }
  view.onSelect(selection, { ...target, kind: selectionKind(item?.kind) });
}
function overHandle(view: Drawing, first: DrcViolation) {
  const { item, hoveredHandle, activeHandle } = view;
  return item && (hoveredHandle || activeHandle) && hitHandle(item, first, 14 / item.zoom);
}
function Pin({ view, issues, first }: PinProps) {
  const id = useId();
  const [index, setIndex] = useState(-1);
  const current = index >= 0 && index < issues.length ? index : -1;
  const next = (current + 1) % issues.length;
  const pos = view.project(first);
  if (current < 0 && overHandle(view, first)) {
    return null;
  }
  return (
    <div className="drc-pin">
      <button
        type="button"
        aria-label={`DRC · ${issues.length}`}
        aria-describedby={id}
        style={pinButtonStyle(pos)}
        onClick={(e) => {
          e.currentTarget.focus();
          setIndex(next);
          inspectIssue(view, issues[next] ?? first);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.currentTarget.blur();
          }
        }}
        onBlur={() => setIndex(-1)}
      >
        {pinIcon(issues, view.darkStudio)}
      </button>
      <div role="tooltip" id={id} style={tooltipStyle(view, pos)}>
        {issueDetails(issues, current)}
      </div>
    </div>
  );
}
function issueDetails(issues: DrcViolation[], index: number) {
  const current = issues[index];
  const visible = current ? [current] : issues;
  return visible.map((issue) => (
    <div
      key={issue.id}
      style={{
        borderLeft: `2px solid ${issue.severity === "error" ? orange : "#c9972c"}`,
        paddingLeft: 8,
      }}
    >
      <strong>
        {issue.code} {current && issues.length > 1 && `${index + 1}/${issues.length}`}
      </strong>
      <div style={{ font: "500 12px/1.4 var(--font)" }}>{issue.message}</div>
    </div>
  ));
}
interface PinsProps {
  view: Drawing;
}
function Pins({ view }: PinsProps) {
  const { violations } = view.drc;
  const clusters = useMemo(() => clusterViolations(violations), [violations]);
  return (
    <>
      <style>{pinCss}</style>
      {clusters.map((issues) => {
        const [first] = issues;
        return first && <Pin key={first.id} view={view} issues={issues} first={first} />;
      })}
    </>
  );
}
function alignment(v: Drawing, guides: AlignmentGuide[]) {
  return guides.map((g) => (
    <path key={g.axis} d={segment(v, g.from, g.to)} stroke="#ed4c99" strokeWidth={1.5} />
  ));
}
function isPartPlacement(p?: Placement | null): p is Extract<Placement, { footprint: unknown }> {
  return Boolean(p && "footprint" in p);
}
function slotGhostOutline(g: Extract<Ghost, { kind: "slot" }>) {
  const half = rotatePoint({ x: g.lengthMm / 2, y: 0 }, g.rotDeg);
  const a = { x: g.x - half.x, y: g.y - half.y };
  const b = { x: g.x + half.x, y: g.y + half.y };
  return fromPaths64(strokePaths([[a, b]], g.widthMm))[0] ?? [];
}
function ghostOutlines(g: Ghost): Point2D[][] {
  if (isPartPlacement(g)) {
    return [boxCorners(g.footprint.courtyard).map((pt) => localToBoard(pt, g))];
  }
  if (g.kind === "hole") {
    return [circlePolygon(g, g.drillMm / 2)];
  }
  if (g.kind === "slot") {
    return [slotGhostOutline(g)];
  }
  const { text, x, y, fontSizeMm, rotDeg } = g;
  const geometry = { kind: "text" as const, text, x, y, fontSizeMm, rotDeg };
  return textGeometryPolygons(geometry, g.side === "bottom").polygons;
}
function ghostPads(v: Drawing, g: Extract<Ghost, { footprint: unknown }>, pads: Point2D[][]) {
  return (
    <g stroke="#ffdc8d" fill="#eaa634" fillOpacity={0.82}>
      {pads.map((pad, i) => (
        <polygon
          key={i}
          points={projected(
            v,
            pad.map((p) => localToBoard(p, g)),
          )}
        />
      ))}
    </g>
  );
}
function ghostShape(v: Drawing, g: Ghost, outlines: Point2D[][], pads: Point2D[][]) {
  const pin = isPartPlacement(g) ? (g.footprint.pin1Pos ?? g.footprint.pads[0]) : undefined;
  const dot = pin && v.project(localToBoard(pin, g));
  return (
    <g style={{ filter: "drop-shadow(0 1px 2px #0006)" }}>
      {alignment(v, g.guides)}
      {outlines.map((pts, i) => (
        <g key={i}>
          <polygon points={projected(v, pts)} fill="none" stroke="#092748" strokeWidth={4} />
          <polygon
            points={projected(v, pts)}
            stroke="#bee6ff"
            strokeWidth={2}
            fill={blue}
            fillOpacity={0.28}
          />
        </g>
      ))}
      {isPartPlacement(g) && ghostPads(v, g, pads)}
      {crosshair(v.project(g))}
      {dot && (
        <circle cx={dot.x} cy={dot.y} r={3.5} fill={orange} stroke="white" strokeWidth={1.5} />
      )}
    </g>
  );
}
function crosshair({ x, y }: Point2D) {
  const d = "M-14 0H-3M3 0H14M0 -14V-3M0 3V14";
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d={d} stroke="#102237" strokeWidth={3} />
      <path d={d} stroke="white" strokeWidth={1.3} />
      <circle r={2} fill={orange} stroke="white" />
    </g>
  );
}
function placementOverlay(v: Drawing, pads: Point2D[][]) {
  const g = v.ghost;
  const { widthPx, heightPx } = v.camera;
  const outlines = g ? ghostOutlines(g) : [];
  const lower = heightPx - 146;
  const low = outlines.some((pts) => pts.some((pt) => v.project(pt).y > lower - 28));
  const upper = widthPx <= 550 ? 196 : 138;
  const pos = { x: widthPx / 2, y: low ? Math.min(upper, lower) : lower };
  const style: CSSProperties = {
    ...absolute,
    left: pos.x,
    top: pos.y,
    pointerEvents: "none",
  };
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      <svg width="100%" height="100%" aria-hidden="true">
        {selectedGeometry(v)}
        {g && ghostShape(v, g, outlines, pads)}
      </svg>
      <output style={style} className="placement-keys hint glass">
        <span>
          <kbd>R</kbd> 90° · <kbd>F</kbd> Side · <kbd>Esc</kbd> Cancel
        </span>
        {g && `${g.rotDeg}° ${g.side.toUpperCase()}`}
      </output>
    </div>
  );
}
export function GizmoOverlay(props: OverlayProps) {
  const { doc, camera, activeSide, showAirwires } = props;
  const footprint = isPartPlacement(props.placement) ? props.placement.footprint : undefined;
  const pads = useMemo(() => footprint?.pads.map(padPolygon) ?? [], [footprint]);
  const wires = useMemo(
    () => (showAirwires ? computeConnectivity(doc).airwires : []),
    [doc, showAirwires],
  );
  const z = activeSide === "top" ? doc.stackup.thicknessMm : 0;
  const cam = studioCamera(camera);
  const view: Drawing = {
    ...props,
    metrics: extractBoardMetrics(doc),
    project: (p) => boardToScreenPoint(camera, { x: p.x, y: p.y, z }, cam),
  };
  if (props.placement) {
    return placementOverlay(view, pads);
  }
  return controls(view, wires);
}
function controls(view: Drawing, wires: ReturnType<typeof computeConnectivity>["airwires"]) {
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      <svg width="100%" height="100%" aria-hidden="true">
        <path
          d={wires.map((w) => segment(view, w.from, w.to)).join("")}
          stroke="#41cde4"
          opacity={0.66}
          strokeDasharray="4 3"
        />
        {view.netId && (
          <path
            d={wires
              .filter((w) => w.netId === view.netId)
              .map((w) => segment(view, w.from, w.to))
              .join("")}
            stroke="#41cde4"
            strokeWidth={2.5}
            strokeDasharray="4 3"
          />
        )}
        {selectedGeometry(view)}
        {highlight(view)}
        {construction(view)}
      </svg>
      {!view.dragging && <Pins view={view} />}
      {handleLabel(view)}
      {!view.dragging && dimensions(view).map((dim) => dimensionPill(view, dim))}
    </div>
  );
}
