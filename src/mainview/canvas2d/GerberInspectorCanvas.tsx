import { useEffect, useRef, useState } from "react";

import type { GerberLayer, inspectFabZip } from "../../shared/export/gerber-parser.ts";
import type { BoardDocument, BoardSide, Point2D } from "../../types.ts";
import { CanvasToolbar } from "./BoardCanvas2D.tsx";
import { fitBoardCamera, type Camera2D } from "./spatial.ts";

export type FabInspection = ReturnType<typeof inspectFabZip>;
export interface GerberInspectorCanvasProps {
  doc: BoardDocument;
  inspection: FabInspection;
  side?: BoardSide;
  className?: string;
}
type Context = CanvasRenderingContext2D;
type Draw = GerberLayer["draws"][number];
type Arc = GerberLayer["arcs"][number];
type Region = GerberLayer["regions"][number];
type Aperture = GerberLayer["apertures"][number];

function polarity(ctx: Context, value: Draw["polarity"]) {
  ctx.globalCompositeOperation = value === "dark" ? "source-over" : "destination-out";
}
function segment(ctx: Context, a: Point2D, b: Point2D, width: number) {
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.lineWidth = width;
  ctx.stroke();
}
function sweep(ctx: Context, { start, end, center, clockwise }: Arc) {
  const from = Math.atan2(start.y - center.y, start.x - center.x);
  const to = Math.atan2(end.y - center.y, end.x - center.x);
  const radius = Math.hypot(start.x - center.x, start.y - center.y);
  const full = clockwise ? -2 * Math.PI : 2 * Math.PI;
  ctx.arc(center.x, center.y, radius, from, from === to ? from + full : to, clockwise);
}
function edgeKey(a: Point2D, b: Point2D) {
  return `${a.x},${a.y}/${b.x},${b.y}`;
}
function region(ctx: Context, r: Region) {
  const arcs = new Map(r.arcs.map((a) => [edgeKey(a.start, a.end), a]));
  polarity(ctx, r.polarity);
  ctx.beginPath();
  for (const ring of r.contours) {
    contour(ctx, ring, arcs);
  }
  ctx.fill("evenodd");
}
function contour(ctx: Context, ring: Point2D[], arcs: Map<string, Arc>) {
  const [first, ...rest] = ring;
  if (!first) {
    return;
  }
  ctx.moveTo(first.x, first.y);
  let start = first;
  for (const point of rest) {
    const arc = arcs.get(edgeKey(start, point));
    start = point;
    if (arc) {
      sweep(ctx, arc);
    } else {
      ctx.lineTo(point.x, point.y);
    }
  }
  ctx.closePath();
}
function disk(ctx: Context, x: number, y: number, d: number) {
  ctx.beginPath();
  ctx.arc(x, y, d / 2, 0, Math.PI * 2);
  ctx.fill();
}
function macroOutline(ctx: Context, n: number[]) {
  ctx.beginPath();
  for (let i = 3; i < n.length - 1; i += 2) {
    ctx.lineTo(n[i] ?? 0, n[i + 1] ?? 0);
  }
  ctx.closePath();
  ctx.fill();
}
function primitive(ctx: Context, n: number[]) {
  const [, exposure] = n;
  if (!exposure) {
    return;
  }
  ctx.save();
  ctx.rotate(((n.at(-1) ?? 0) * Math.PI) / 180);
  macroShape(ctx, n);
  ctx.restore();
}
function macroShape(ctx: Context, n: number[]) {
  const [kind, , w = 0, h = 0, x = 0, y = 0] = n;
  if (kind === 1) {
    disk(ctx, h, x, w);
  }
  if (kind === 21) {
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
  }
  if (kind === 4) {
    macroOutline(ctx, n);
  }
}
function aperture(ctx: Context, a: Aperture) {
  if (a.macro) {
    for (const cmd of a.macro.split("*")) {
      primitive(ctx, cmd.split(",").map(Number));
    }
    return;
  }
  const [w = 0, h = w] = a.parameters;
  const radius = a.shape === "R" ? 0 : Math.min(w, h) / 2;
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, radius);
  ctx.fill();
}
function flashes(ctx: Context, l: GerberLayer) {
  for (const flash of l.flashes) {
    const tool = l.apertures[flash.aperture];
    if (tool) {
      ctx.save();
      polarity(ctx, flash.polarity);
      ctx.translate(flash.x, flash.y);
      aperture(ctx, tool);
      ctx.restore();
    }
  }
}
function plot(ctx: Context, l: GerberLayer) {
  ctx.lineCap = "round";
  for (const d of l.draws) {
    polarity(ctx, d.polarity);
    segment(ctx, d.start, d.end, l.apertures[d.aperture]?.parameters[0] ?? 0.1);
  }
  arcs(ctx, l);
  flashes(ctx, l);
  for (const r of l.regions) {
    region(ctx, r);
  }
}
function arcs(ctx: Context, l: GerberLayer) {
  for (const a of l.arcs) {
    polarity(ctx, a.polarity);
    ctx.lineWidth = l.apertures[a.aperture]?.parameters[0] ?? 0.1;
    ctx.beginPath();
    sweep(ctx, a);
    ctx.stroke();
  }
}
function drills(ctx: Context, inspection: FabInspection) {
  ctx.lineCap = "round";
  for (const [name, file] of Object.entries(inspection.drills)) {
    const color = /NPTH/i.test(name) ? "#63c5ef" : "#100f11";
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    for (const h of file.holes) {
      disk(ctx, h.x, h.y, h.diameterMm);
    }
    for (const slot of file.slots) {
      segment(ctx, slot.start, slot.end, slot.widthMm);
    }
  }
}
function arrow(ctx: Context, x: number, y: number, angle: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.strokeStyle = "#b9ff9d";
  ctx.fillStyle = "#b9ff9d";
  disk(ctx, 0, 0, 0.42);
  segment(ctx, { x: 0, y: 0 }, { x: 2, y: 0 }, 0.12);
  segment(ctx, { x: 1.55, y: 0.31 }, { x: 2, y: 0 }, 0.12);
  segment(ctx, { x: 1.55, y: -0.31 }, { x: 2, y: 0 }, 0.12);
  ctx.restore();
}
/** JLCPCB files measure bottom angles from the bottom; the board is drawn from the top. */
function bottomTurn(side: BoardSide, vendor: string) {
  return side === "bottom" && vendor === "JLCPCB" ? -1 : 1;
}
function centroids(
  ctx: Context,
  doc: BoardDocument,
  side: BoardSide,
  assembly: NonNullable<FabInspection["assembly"]>,
) {
  const parts = new Map(doc.components.map((part) => [part.ref, part]));
  const turn = bottomTurn(side, assembly.vendor);
  for (const row of assembly.placements) {
    const part = parts.get(row.ref);
    if (part && row.side === side) {
      const pin = doc.footprints[part.footprintId]?.pin1Pos ?? { x: 1, y: 0 };
      const base = Math.atan2(pin.y, side === "bottom" ? -pin.x : pin.x);
      arrow(ctx, row.x, row.y, base + (turn * row.angle * Math.PI) / 180);
    }
  }
}

function placementLabel({ assembly }: FabInspection) {
  if (!assembly) {
    return "";
  }
  const count = assembly.placements.length;
  return `${assembly.vendor} · ${count} placement${count === 1 ? "" : "s"}`;
}

function frame(ctx: Context, c: Camera2D, side: BoardSide) {
  ctx.translate(c.widthPx / 2, c.heightPx / 2);
  ctx.scale(side === "bottom" ? -c.zoomPxPerMm : c.zoomPxPerMm, -c.zoomPxPerMm);
  ctx.translate(-c.centerX, -c.centerY);
}
function layer(ctx: Context, film: Context, l: GerberLayer, color: string) {
  film.save();
  film.clearRect(0, 0, film.canvas.width, film.canvas.height);
  film.setTransform(ctx.getTransform());
  film.fillStyle = color;
  film.strokeStyle = color;
  plot(film, l);
  film.restore();
  ctx.save();
  ctx.resetTransform();
  ctx.drawImage(film.canvas, 0, 0);
  ctx.restore();
}
function stack(ctx: Context, inspection: FabInspection, side: BoardSide) {
  const surface = document.createElement("canvas");
  surface.width = ctx.canvas.width;
  surface.height = ctx.canvas.height;
  try {
    const film = surface.getContext("2d");
    if (film) {
      drawLayers(ctx, film, inspection, side);
    }
  } finally {
    surface.width = 0;
    surface.height = 0;
  }
}
function drawLayers(ctx: Context, film: Context, inspection: FabInspection, side: BoardSide) {
  const prefix = side === "top" ? "GT" : "GB";
  const colors = {
    [`${prefix}L`]: "#d58947",
    [`${prefix}S`]: "#ffdd78b0",
    [`${prefix}P`]: "#d7e8f388",
    [`${prefix}O`]: "#fffafa",
    GKO: "#9baabd",
  };
  for (const [ext, color] of Object.entries(colors)) {
    for (const [, l] of Object.entries(inspection.layers).filter(([file]) =>
      file.toUpperCase().endsWith(`.${ext}`),
    )) {
      layer(ctx, film, l, color);
    }
  }
}
function draw(
  canvas: HTMLCanvasElement,
  doc: BoardDocument,
  inspection: FabInspection,
  side: BoardSide,
  showCpl: boolean,
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }
  canvas.width = Math.max(1, canvas.clientWidth * globalThis.devicePixelRatio);
  canvas.height = Math.max(1, canvas.clientHeight * globalThis.devicePixelRatio);
  ctx.fillStyle = "#16181d";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  frame(ctx, fitBoardCamera(doc, canvas.width, canvas.height), side);
  stack(ctx, inspection, side);
  drills(ctx, inspection);
  if (showCpl && inspection.assembly) {
    centroids(ctx, doc, side, inspection.assembly);
  }
}
function useInspector(
  doc: BoardDocument,
  inspection: FabInspection,
  face: BoardSide,
  cpl: boolean,
) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) {
      return undefined;
    }
    const observer = new ResizeObserver(() => draw(canvas, doc, inspection, face, cpl));
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [doc, inspection, face, cpl]);
  return ref;
}
function summary({ padCount, slotCount }: FabInspection, drillCount: number) {
  const counts = [
    ["pad", padCount],
    ["slot", slotCount],
    ["drill", drillCount],
  ] as const;
  return counts.map(([name, n]) => `${n} ${name}${n === 1 ? "" : "s"}`).join(" · ");
}
export function GerberInspectorCanvas(props: GerberInspectorCanvasProps) {
  const { doc, inspection, side = "top", className } = props;
  const [face, setFace] = useState(side);
  const [cpl, setCpl] = useState(true);
  const ref = useInspector(doc, inspection, face, cpl);
  const count = Object.values(inspection.drills).flatMap((d) => d.holes).length;
  return (
    <div
      className={className}
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      <CanvasToolbar label="Gerber layers">
        <button type="button" aria-pressed={face === "top"} onClick={() => setFace("top")}>
          Top
        </button>
        <button type="button" aria-pressed={face === "bottom"} onClick={() => setFace("bottom")}>
          Bottom
        </button>
        {inspection.assembly && (
          <button type="button" aria-pressed={cpl} onClick={() => setCpl(!cpl)}>
            CPL
          </button>
        )}
        <output>{placementLabel(inspection)}</output>
        <output>{summary(inspection, count)}</output>
      </CanvasToolbar>
      <canvas
        aria-label="Gerber verification"
        ref={ref}
        style={{ flex: 1, minHeight: 0, width: "100%" }}
      />
    </div>
  );
}
