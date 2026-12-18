import {
  STARTER_TEMPLATES,
  contourBBox,
  createEmptyBoard,
  localToBoard,
  sampleContour,
  type StarterChoice,
} from "../../shared/model/index.ts";
import { resolvePadPosition } from "../../shared/routing/index.ts";
import type {
  AppSettings,
  BoardDocument,
  ComponentInstance,
  DrcReport,
  EmbeddedFootprint,
  Pad,
  Point2D,
  TrackSegment,
} from "../../types.ts";
import { boxCorners, padPolygon } from "../canvas2d/spatial.ts";
import type { Panel } from "../store.ts";
import type { ActiveSelectionTarget } from "../viewport/types.ts";
import type {
  BoardPreview,
  Dock,
  GridStep,
  PreviewPad,
  PreviewTrack,
  SelectionTarget,
  TemplateCard,
  Thumbnail,
  ViewportSize,
} from "./types.ts";

const BAR_MARGIN = { left: 72, right: 112, top: 68, bottom: 64 };
const GIZMO_GAP = 96;

export const GRID_STEPS: GridStep[] = [
  { gridMm: 0.1, units: "mm", label: "0.1 mm" },
  { gridMm: 0.25, units: "mm", label: "0.25 mm" },
  { gridMm: 0.5, units: "mm", label: "0.5 mm" },
  { gridMm: 1, units: "mm", label: "1.0 mm" },
  { gridMm: 0.254, units: "mil", label: "10 mil" },
];

const DOCK_PANELS: Record<Dock, Panel> = {
  items: "netlist",
  parts: "footprints",
  finish: "art",
  fab: "drc",
};
const PANEL_DOCKS: Partial<Record<Panel, Dock>> = {
  netlist: "items",
  footprints: "parts",
  art: "finish",
  drc: "fab",
  export: "fab",
};

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function flipped(p: Point2D) {
  return `${round(p.x)},${round(-p.y)}`;
}

const thumbnailCache = new WeakMap<EmbeddedFootprint, Thumbnail>();
const boardPreviewCache = new WeakMap<BoardDocument, BoardPreview>();

function buildThumbnail(fp: EmbeddedFootprint): Thumbnail {
  const { minX, minY, maxX, maxY } = fp.courtyard;
  const width = maxX - minX;
  const height = maxY - minY;
  const pad = Math.max(width, height) * 0.08;
  const viewBox = [minX - pad, -maxY - pad, width + 2 * pad, height + 2 * pad].map(round);
  const [first] = fp.pads;
  const pin1 = fp.pin1Pos ?? first;
  return {
    viewBox: viewBox.join(" "),
    courtyard: { x: round(minX), y: round(-maxY), width: round(width), height: round(height) },
    pads: fp.pads.map((p) => padPolygon(p).map(flipped).join(" ")),
    pin1: pin1 ? { x: round(pin1.x), y: round(-pin1.y) } : null,
  };
}

export function footprintThumbnail(fp: EmbeddedFootprint): Thumbnail {
  const cached = thumbnailCache.get(fp);
  if (cached) {
    return cached;
  }
  const thumbnail = buildThumbnail(fp);
  thumbnailCache.set(fp, thumbnail);
  return thumbnail;
}

// SMD pads have no drill, so the ring stroke covers the full disc.
function previewPad(component: ComponentInstance, pad: Pad): PreviewPad {
  const { x, y } = resolvePadPosition(component, pad);
  const outer = Math.min(pad.widthMm, pad.heightMm) / 2;
  const drill = (pad.drillMm ?? 0) / 2;
  return { cx: round(x), cy: round(-y), r: round((outer + drill) / 2), ring: round(outer - drill) };
}

function previewTrack(track: TrackSegment): PreviewTrack {
  const points = [track.start, track.mid, track.end].filter((p) => p !== undefined);
  return { points: points.map(flipped).join(" "), widthMm: track.widthMm };
}

function buildBoardPreview(doc: BoardDocument): BoardPreview {
  const { outline, mountingHoles } = doc.board;
  const { minX, minY, maxX, maxY } = contourBBox(outline);
  const margin = Math.max(maxX - minX, maxY - minY) * 0.03;
  const box = [minX - margin, -maxY - margin, maxX - minX + 2 * margin, maxY - minY + 2 * margin];
  return {
    viewBox: box.map(round).join(" "),
    outline: sampleContour(outline).map(flipped).join(" "),
    holes: mountingHoles.map((h) => ({ cx: round(h.x), cy: round(-h.y), r: round(h.drillMm / 2) })),
    pads: doc.components.flatMap((c) =>
      (doc.footprints[c.footprintId]?.pads ?? []).map((p) => previewPad(c, p)),
    ),
    tracks: doc.routes.tracks.map(previewTrack),
  };
}

export interface StarterTemplatePreview extends Omit<TemplateCard, "summary"> {
  name: string;
  layers: number;
  parts: number;
  bodies: readonly string[];
}

const starterPreviewCache = new Map<StarterChoice, StarterTemplatePreview>();
let starterPreviewsCache: readonly StarterTemplatePreview[] | null = null;

function starterSpecs(doc: BoardDocument) {
  const bodies = doc.components.flatMap((c) => {
    const fp = doc.footprints[c.footprintId];
    if (!fp || fp.family === "protoboard") {
      return [];
    }
    const corners = boxCorners(fp.courtyard).map((p) => localToBoard(p, c));
    return [corners.map((p) => `${p.x},${-p.y}`).join(" ")];
  });
  return {
    name: doc.meta.name,
    preview: boardPreview(doc),
    layers: doc.stackup.layers,
    parts: doc.components.length,
    bodies,
  };
}

function buildStarterPreview(id: StarterChoice): StarterTemplatePreview {
  if (id === "empty") {
    const blank = createEmptyBoard();
    return {
      id: "empty",
      category: "all",
      shortLabel: "Blank Board",
      sizeLabel: boardSizeLabel(blank),
      ...starterSpecs(blank),
    };
  }
  const entry = STARTER_TEMPLATES.find((t) => t.id === id);
  if (!entry) {
    throw new Error(`Unknown starter template: ${id}`);
  }
  return {
    id: entry.id,
    category: entry.category,
    shortLabel: entry.shortLabel,
    sizeLabel: entry.sizeLabel,
    ...starterSpecs(entry.create()),
  };
}

export function starterTemplatePreview(id: StarterChoice): StarterTemplatePreview {
  const cached = starterPreviewCache.get(id);
  if (cached) {
    return cached;
  }
  const card = buildStarterPreview(id);
  starterPreviewCache.set(id, card);
  return card;
}

export function starterTemplateCards(): readonly StarterTemplatePreview[] {
  starterPreviewsCache ??= [
    ...STARTER_TEMPLATES.map((entry) => starterTemplatePreview(entry.id)),
    starterTemplatePreview("empty"),
  ];
  return starterPreviewsCache;
}

export function boardPreview(doc: BoardDocument): BoardPreview {
  const cached = boardPreviewCache.get(doc);
  if (cached) {
    return cached;
  }
  const preview = buildBoardPreview(doc);
  boardPreviewCache.set(doc, preview);
  return preview;
}

export function gridLabel({ gridMm, units }: Pick<AppSettings, "gridMm" | "units">) {
  const step = GRID_STEPS.find((s) => s.gridMm === gridMm && s.units === units);
  const value = units === "mil" ? round(gridMm / 0.0254) : gridMm;
  return step?.label ?? `${value} ${units}`;
}

export function coordinates(point: Point2D | null, units: AppSettings["units"]) {
  const factor = units === "mil" ? 1 / 0.0254 : 1;
  return {
    x: point ? (point.x * factor).toFixed(2) : "—",
    y: point ? (point.y * factor).toFixed(2) : "—",
  };
}

export function cursorLabel(point: Point2D | null, units: AppSettings["units"]) {
  const { x, y } = coordinates(point, units);
  return `X ${x}  Y ${y} ${units}`;
}

export function boardSizeLabel(doc: BoardDocument) {
  const b = contourBBox(doc.board.outline);
  return `${round(b.maxX - b.minX)} × ${round(b.maxY - b.minY)} mm`;
}

export function boardCenter(doc: BoardDocument): Point2D {
  const b = contourBBox(doc.board.outline);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

export function emptyDrc(doc: BoardDocument): DrcReport {
  return {
    revision: doc.revision,
    profileId: doc.rules.profileId,
    qualified: doc.rules.qualified,
    errors: 0,
    warnings: 0,
    unroutedCount: 0,
    violations: [],
    durationMs: 0,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function barPosition(
  screen: Point2D,
  size: ViewportSize,
  bar: ViewportSize = { width: 400, height: 44 },
): Point2D {
  const { left, right, bottom } = BAR_MARGIN;
  const top = size.width <= 550 ? 104 : BAR_MARGIN.top;
  const half = Math.min(bar.width, size.width - left - right) / 2;
  const maxY = size.height - bottom - bar.height;
  const above = screen.y - GIZMO_GAP - bar.height;
  const below = screen.y + GIZMO_GAP;
  const preferAbove = above >= top || (below > maxY && top - above < below - maxY);
  return {
    x: clamp(screen.x, left + half, size.width - right - half),
    y: clamp(preferAbove ? above : below, top, maxY),
  };
}

export function dockPanel(dock: Dock) {
  return DOCK_PANELS[dock];
}

export function activeDock(panel: Panel, collapsed: boolean): Dock | null {
  return collapsed ? null : (PANEL_DOCKS[panel] ?? null);
}

function kindOf(doc: BoardDocument, id: string): SelectionTarget["kind"] {
  if (doc.components.some((c) => c.id === id)) {
    return "component";
  }
  if (doc.board.mountingHoles.some((h) => h.id === id)) {
    return "hole";
  }
  if (doc.board.slots.some((s) => s.id === id)) {
    return "slot";
  }
  return doc.art.some((a) => a.id === id) ? "art" : "none";
}

function padOf(target: ActiveSelectionTarget | null, id: string) {
  return target?.kind === "pad" && target.id === id ? (target.padNumber ?? "") : "";
}

function onBoard(target: ActiveSelectionTarget | null) {
  return target?.kind === "edge" || target?.kind === "corner";
}

export function resolveTarget(
  doc: BoardDocument,
  selection: string[],
  target: ActiveSelectionTarget | null,
): SelectionTarget {
  if (onBoard(target)) {
    return { kind: "board", id: "", padNumber: "" };
  }
  const [id = ""] = selection;
  const kind = id ? kindOf(doc, id) : "none";
  const padNumber = kind === "component" ? padOf(target, id) : "";
  return { kind: padNumber ? "pad" : kind, id, padNumber };
}
