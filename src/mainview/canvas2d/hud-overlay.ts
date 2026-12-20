import { bboxCenter } from "../../shared/art/geometry.ts";
import { contourBBox } from "../../shared/model/geometry.ts";
import { clearance, computeConnectivity, trackPoints } from "../../shared/routing/connectivity.ts";
import { DEFAULT_SETTINGS, THEME_PALETTES } from "../../shared/settings.ts";
import type {
  Airwire,
  AppSettings,
  BBox2D,
  BoardDocument,
  DrcViolation,
  Point2D,
  TrackSegment,
  Via,
} from "../../types.ts";
import { boardToScreen, boxCorners, type AlignmentGuide, type Camera2D } from "./spatial.ts";
import type { DiffMarker } from "./webgl-renderer.ts";

export interface Measurement {
  start: Point2D;
  end: Point2D;
}
export interface HudState {
  doc: BoardDocument;
  camera: Camera2D;
  settings?: AppSettings;
  airwires?: Airwire[];
  violations?: DrcViolation[];
  selection?: BBox2D[];
  guides?: AlignmentGuide[];
  measure?: Measurement;
  route?: TrackSegment[];
  vias?: Via[];
  markers?: DiffMarker[];
  preview?: Point2D[][];
  photo?: boolean;
}
type Context = CanvasRenderingContext2D;
interface Hud {
  ctx: Context;
  camera: Camera2D;
}
function path(ctx: Context, points: Point2D[]) {
  ctx.beginPath();
  for (const point of points) {
    ctx.lineTo(point.x, point.y);
  }
}
function line(ctx: Context, points: Point2D[], color: string, width = 1) {
  path(ctx, points);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}
function badge(ctx: Context, p: Point2D, text: string, color: string) {
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = "#101316ec";
  ctx.beginPath();
  ctx.roundRect(p.x - w / 2, p.y - 9, w, 18, 4);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, p.x, p.y);
}
function grid({ ctx, camera: c }: Hud, settings: AppSettings, datum: Point2D) {
  const origin = boardToScreen(c, datum);
  const raw = settings.gridMm * c.zoomPxPerMm;
  if (!(raw > 0)) {
    return;
  }
  const pitch = raw * 2 ** Math.max(0, Math.ceil(Math.log2(10 / raw)));
  ctx.fillStyle = `${THEME_PALETTES[settings.theme].muted}74`;
  for (let x = origin.x % pitch; x < c.widthPx; x += pitch) {
    for (let y = origin.y % pitch; y < c.heightPx; y += pitch) {
      ctx.fillRect(Math.round(x), Math.round(y), 1.25, 1.25);
    }
  }
}
function dimension(ctx: Context, a: Point2D, b: Point2D, label: string, color: string) {
  const dx = a.x === b.x ? 4 : 0;
  const dy = dx ? 0 : 4;
  line(ctx, [a, b], color);
  for (const p of [a, b]) {
    line(
      ctx,
      [
        { x: p.x - dx, y: p.y - dy },
        { x: p.x + dx, y: p.y + dy },
      ],
      color,
    );
  }
  badge(ctx, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, label, color);
}
function mm(n: number) {
  return `${Number(n.toFixed(3))} mm`;
}
function mechanics({ ctx, camera }: Hud, doc: BoardDocument, color: string) {
  const { x, y } = boardToScreen(camera, doc.meta.datum);
  line(
    ctx,
    [
      { x: x - 10, y },
      { x: x + 10, y },
    ],
    "#ff6c36",
    2,
  );
  line(
    ctx,
    [
      { x, y: y - 10 },
      { x, y: y + 10 },
    ],
    "#51ce98",
    2,
  );
  const b = contourBBox(doc.board.outline);
  const lo = boardToScreen(camera, { x: b.minX, y: b.minY });
  const hi = boardToScreen(camera, { x: b.maxX, y: b.maxY });
  const top = hi.y - 18;
  const right = hi.x + 25;
  dimension(ctx, { x: lo.x, y: top }, { x: hi.x, y: top }, mm(b.maxX - b.minX), color);
  dimension(ctx, { x: right, y: lo.y }, { x: right, y: hi.y }, mm(b.maxY - b.minY), color);
}
function measure({ ctx, camera }: Hud, { start, end }: Measurement) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const a = boardToScreen(camera, start);
  const b = boardToScreen(camera, end);
  const corner = { x: b.x, y: a.y };
  ctx.setLineDash([3, 3]);
  line(ctx, [a, corner, b], "#80dfff");
  ctx.setLineDash([]);
  line(ctx, [a, b], "#80dfff", 1.5);
  const text = `ΔX ${mm(dx)}   ΔY ${mm(dy)}   ↗ ${mm(Math.hypot(dx, dy))}`;
  const margin = ctx.measureText(text).width / 2 + 6;
  badge(
    ctx,
    {
      x: Math.max(margin, Math.min(camera.widthPx - margin, (a.x + b.x) / 2)),
      y: Math.max(10, Math.min(a.y, b.y) - 16),
    },
    text,
    "#80dfff",
  );
}
function selected({ ctx, camera }: Hud, b: BBox2D) {
  const corners = boxCorners(b).map((p) => boardToScreen(camera, p));
  const [first] = corners;
  if (!first) {
    return;
  }
  line(ctx, [...corners, first], "#57bdff", 1.5);
  for (const p of corners) {
    ctx.fillStyle = "#57bdff";
    ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
  }
}
function violations({ ctx, camera }: Hud, issues: DrcViolation[]) {
  for (const issue of issues) {
    const p = boardToScreen(camera, issue);
    const color = issue.severity === "error" ? "#ff5e52" : "#ffbd50";
    const label = { x: p.x, y: p.y - 20 };
    line(ctx, [p, label], color, 2);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
    badge(ctx, label, issue.code, color);
  }
}
function routing({ ctx, camera: c }: Hud, state: HudState) {
  for (const track of state.route ?? []) {
    const points = trackPoints(track).map((p) => boardToScreen(c, p));
    const color = track.layer === "F.Cu" ? "#ff6657" : "#62b3ff";
    const size = track.widthMm * c.zoomPxPerMm;
    line(ctx, points, `${color}52`, size + 2 * clearance(state.doc, track.netId) * c.zoomPxPerMm);
    line(ctx, points, color, Math.max(1, size));
  }
  viaRings(ctx, c, state.vias ?? []);
}
function viaRings(ctx: Context, c: Camera2D, vias: Via[]) {
  for (const via of vias) {
    const p = boardToScreen(c, via);
    ctx.strokeStyle = "#f1bf63";
    ctx.lineWidth = ((via.diameterMm - via.drillMm) * c.zoomPxPerMm) / 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, ((via.diameterMm + via.drillMm) * c.zoomPxPerMm) / 4, 0, Math.PI * 2);
    ctx.stroke();
  }
}
function engineering(h: Hud, state: HudState) {
  const { doc, camera: c, settings = DEFAULT_SETTINGS } = state;
  const palette = THEME_PALETTES[settings.theme];
  grid(h, settings, doc.meta.datum);
  mechanics(h, doc, palette.muted);
  for (const wire of state.airwires ?? computeConnectivity(doc).airwires) {
    line(h.ctx, [boardToScreen(c, wire.from), boardToScreen(c, wire.to)], "#81dcdb96");
  }
  violations(h, state.violations ?? []);
}
function feedback(h: Hud, s: HudState) {
  const { ctx, camera: c } = h;
  for (const g of s.guides ?? []) {
    dimension(ctx, boardToScreen(c, g.from), boardToScreen(c, g.to), mm(g.distanceMm), "#ff67b0");
  }
  for (const b of s.selection ?? []) {
    selected(h, b);
  }
  for (const points of s.preview ?? []) {
    line(
      ctx,
      points.map((p) => boardToScreen(c, p)),
      "#79c9ff",
      2,
    );
  }
  labels(h, s);
}
function labels({ ctx, camera: c }: Hud, s: HudState) {
  for (const m of s.markers ?? []) {
    badge(ctx, boardToScreen(c, bboxCenter(m.bounds)), m.label, m.color);
  }
  if (s.measure) {
    measure({ ctx, camera: c }, s.measure);
  }
  routing({ ctx, camera: c }, s);
}
export function drawHudOverlay(ctx: Context, state: HudState) {
  const { camera } = state;
  const hud = { ctx, camera };
  ctx.save();
  ctx.setTransform(
    ctx.canvas.width / camera.widthPx,
    0,
    0,
    ctx.canvas.height / camera.heightPx,
    0,
    0,
  );
  ctx.clearRect(0, 0, camera.widthPx, camera.heightPx);
  style(ctx);
  if (!state.photo) {
    engineering(hud, state);
  }
  feedback(hud, state);
  ctx.restore();
}
function style(ctx: Context) {
  ctx.font = `11px ${getComputedStyle(ctx.canvas).fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
}
