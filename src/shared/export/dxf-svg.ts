import type { BoardDocument, BoardSlot, ClosedContour, ContourEdge, Point2D } from "../../types.ts";
import { edgeCuts } from "../art/edge-cuts.ts";
import { boardDrills, pointsBBox } from "../model/geometry.ts";

export function transform(p: Point2D, origin: Point2D, degrees: number, mirror = false) {
  const a = (degrees * Math.PI) / 180;
  const x = mirror ? -p.x : p.x;
  return {
    x: origin.x + x * Math.cos(a) - p.y * Math.sin(a),
    y: origin.y + x * Math.sin(a) + p.y * Math.cos(a),
  };
}

export function circleThrough(a: Point2D, m: Point2D, b: Point2D) {
  const u = m.x - a.x;
  const v = m.y - a.y;
  const x = b.x - a.x;
  const y = b.y - a.y;
  const d = 2 * (u * y - v * x);
  if (!d) {
    throw new Error("Degenerate circular arc");
  }
  const h = (u * u + v * v) / d;
  const k = (x * x + y * y) / d;
  const center = { x: a.x + h * y - k * v, y: a.y + k * u - h * x };
  return { center, radius: Math.hypot(center.x - a.x, center.y - a.y), clockwise: d < 0 };
}

export function closedEdges(loop: ClosedContour) {
  const last = loop.edges.at(-1)?.to;
  if (!last || last.x !== loop.start.x || last.y !== loop.start.y) {
    const closing: ContourEdge = { kind: "line", to: loop.start };
    return [...loop.edges, closing];
  }
  return loop.edges;
}

export function slotContour(slot: BoardSlot): ClosedContour {
  const { start: a, end: b, widthMm } = slot;
  const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  const r = widthMm / 2;
  const start = transform({ x: 0, y: -r }, a, angle);
  return {
    start,
    edges: [
      { kind: "line", to: transform({ x: 0, y: -r }, b, angle) },
      {
        kind: "arc",
        mid: transform({ x: r, y: 0 }, b, angle),
        to: transform({ x: 0, y: r }, b, angle),
      },
      { kind: "line", to: transform({ x: 0, y: r }, a, angle) },
      { kind: "arc", mid: transform({ x: -r, y: 0 }, a, angle), to: start },
    ],
  };
}

export function mechanicalLoops(doc: BoardDocument) {
  const { outline, cutouts, slots } = doc.board;
  return [outline, ...cutouts, ...slots.map(slotContour), ...edgeLoops(doc)];
}

export function edgeLoops(doc: BoardDocument) {
  return edgeCuts(doc).loops.map(polygonLoop);
}

function polygonLoop(points: Point2D[]): ClosedContour {
  const [start, ...rest] = points;
  if (!start) {
    throw new Error("Missing cutout vertices");
  }
  return { start, edges: rest.map((to) => ({ kind: "line", to })) };
}

function fmt(n: number) {
  return Number(n.toFixed(7));
}

function xy(p: Point2D) {
  return `${fmt(p.x)} ${fmt(p.y)}`;
}

function svgEdge(a: Point2D, e: ContourEdge) {
  if (e.kind === "line") {
    return `L${xy(e.to)}`;
  }
  if (e.kind === "bezier") {
    return `C${xy(e.cp1)} ${xy(e.cp2)} ${xy(e.to)}`;
  }
  const { radius, clockwise } = circleThrough(a, e.mid, e.to);
  const large = (e.mid.x - a.x) * (e.mid.x - e.to.x) + (e.mid.y - a.y) * (e.mid.y - e.to.y) > 0;
  return `A${fmt(radius)} ${fmt(radius)} 0 ${Number(large)} ${Number(!clockwise)} ${xy(e.to)}`;
}

function svgLoop(loop: ClosedContour) {
  let from = loop.start;
  let path = `M${xy(from)}`;
  for (const e of loop.edges) {
    path += svgEdge(from, e);
    from = e.to;
  }
  return `${path}Z`;
}

function radians(center: Point2D, p: Point2D) {
  return Math.atan2(p.y - center.y, p.x - center.x);
}

function sweep(value: number) {
  const turn = 2 * Math.PI;
  return ((value % turn) + turn) % turn;
}

interface ArcSpan {
  start: Point2D;
  end: Point2D;
  center: Point2D;
  clockwise: boolean;
}

export function arcExtrema(arc: ArcSpan) {
  const points: Point2D[] = [];
  const { start, end, center, clockwise } = arc;
  const r = Math.hypot(start.x - center.x, start.y - center.y);
  const a = radians(center, start);
  const sign = clockwise ? -1 : 1;
  const full = Math.PI * 2;
  const span = sweep(sign * (radians(center, end) - a)) || full;
  for (let i = 0; i < 4; i += 1) {
    const t = (i * Math.PI) / 2;
    if (sweep(sign * (t - a)) <= span) {
      points.push({
        x: center.x + Math.round(Math.cos(t)) * r,
        y: center.y + Math.round(Math.sin(t)) * r,
      });
    }
  }
  return points;
}

function svgBounds(loop: ClosedContour) {
  let { start } = loop;
  const points = [loop.start];
  for (const e of loop.edges) {
    if (e.kind === "arc") {
      const { center, clockwise } = circleThrough(start, e.mid, e.to);
      points.push(...arcExtrema({ start, center, end: e.to, clockwise }));
    }
    if (e.kind === "bezier") {
      points.push(e.cp1, e.cp2);
    }
    points.push(e.to);
    start = e.to;
  }
  const { minX, maxX, minY, maxY } = pointsBBox(points);
  return { minX, maxY, width: maxX - minX, height: maxY - minY };
}

export function emitSvg(doc: BoardDocument) {
  const { minX, maxY, width, height } = svgBounds(doc.board.outline);
  const paths = mechanicalLoops(doc).map(svgLoop).join(" ");
  const holes = boardDrills(doc.board).map(
    (h) => `<circle cx="${h.x}" cy="${h.y}" r="${h.drillMm / 2}"/>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="${minX} ${-maxY} ${width} ${height}"><g transform="scale(1,-1)" fill="none" stroke="black" stroke-width="0.05"><path d="${paths}"/>${holes.join("")}</g></svg>`;
}

function pointCodes(p: Point2D, i = 0) {
  return [10 + i, fmt(p.x), 20 + i, fmt(p.y), 30 + i, 0];
}

function angle(p: Point2D, center: Point2D) {
  return ((radians(center, p) * 180) / Math.PI + 360) % 360;
}

function dxfEdge(from: Point2D, e: ContourEdge) {
  if (e.kind === "line") {
    return [0, "LINE", 8, "Outline", ...pointCodes(from), ...pointCodes(e.to, 1)];
  }
  if (e.kind === "bezier") {
    const header = [0, "SPLINE", 8, "Outline", 70, 8, 71, 3, 72, 8, 73, 4, 74, 0];
    const knots = [0, 0, 0, 0, 1, 1, 1, 1].flatMap((k) => [40, k]);
    const controls = [from, e.cp1, e.cp2, e.to].flatMap((p) => pointCodes(p));
    return [...header, ...knots, ...controls];
  }
  const { center, clockwise, radius } = circleThrough(from, e.mid, e.to);
  const [start, end] = clockwise ? [e.to, from] : [from, e.to];
  return [
    0,
    "ARC",
    8,
    "Outline",
    ...pointCodes(center),
    40,
    fmt(radius),
    50,
    angle(start, center),
    51,
    angle(end, center),
  ];
}

function dxfLoop(loop: ClosedContour) {
  let from = loop.start;
  const result: (string | number)[] = [];
  for (const e of closedEdges(loop)) {
    result.push(...dxfEdge(from, e));
    from = e.to;
  }
  return result;
}

export function emitDxf(doc: BoardDocument) {
  const holes = boardDrills(doc.board).flatMap((h) => [
    0,
    "CIRCLE",
    8,
    "Holes",
    ...pointCodes(h),
    40,
    h.drillMm / 2,
  ]);
  return [
    0,
    "SECTION",
    2,
    "HEADER",
    9,
    "$INSUNITS",
    70,
    4,
    0,
    "ENDSEC",
    0,
    "SECTION",
    2,
    "ENTITIES",
    ...mechanicalLoops(doc).flatMap(dxfLoop),
    ...holes,
    0,
    "ENDSEC",
    0,
    "EOF",
    "",
  ].join("\n");
}
