import type { ArtGeometry, ArtItem, BoardDocument, Point2D } from "../../types.ts";
import { type Frame2D, framePoint } from "./geometry.ts";
import { layoutText, textToPolygons } from "./typography.ts";

type RadialTicks = Extract<ArtGeometry, { kind: "radial-ticks" }>;
type LinearRuler = Extract<ArtGeometry, { kind: "linear-ruler" }>;
type TextGeometry = Extract<ArtGeometry, { kind: "text" }>;

const LABEL_GAP_RATIO = 0.35;

function tickRect(frame: Frame2D, lengthMm: number, widthMm: number): Point2D[] {
  const h = widthMm / 2;
  const rad = (frame.rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = lengthMm * cos;
  const ly = lengthMm * sin;
  const nx = -h * sin;
  const ny = h * cos;
  return [
    { x: frame.x - nx, y: frame.y - ny },
    { x: frame.x + lx - nx, y: frame.y + ly - ny },
    { x: frame.x + lx + nx, y: frame.y + ly + ny },
    { x: frame.x + nx, y: frame.y + ny },
  ];
}

function tickAngles(geom: RadialTicks): number[] {
  const sweep = geom.endAngleDeg - geom.startAngleDeg;
  const closed = Math.abs(Math.abs(sweep) - 360) < 1e-9;
  const steps = closed ? geom.count : Math.max(1, geom.count - 1);
  return Array.from({ length: geom.count }, (_, i) => geom.startAngleDeg + (sweep * i) / steps);
}

function isMajor(index: number, majorEvery: number): boolean {
  return majorEvery > 0 && index % majorEvery === 0;
}

function radialLabels(geom: RadialTicks, majorAngles: number[]): Point2D[][] {
  const sizeMm = geom.majorLengthMm;
  const radius = geom.innerRadiusMm + geom.majorLengthMm + sizeMm * (0.5 + LABEL_GAP_RATIO);
  const labels = geom.labels ?? [];
  return majorAngles.slice(0, labels.length).flatMap((deg, i) => {
    const rad = (deg * Math.PI) / 180;
    const text = labels[i] ?? "";
    const placement: TextGeometry = {
      kind: "text",
      text,
      x: geom.cx + radius * Math.cos(rad),
      y: geom.cy + radius * Math.sin(rad),
      fontSizeMm: sizeMm,
      rotDeg: 0,
    };
    return layoutText(placement, textToPolygons(text, sizeMm)).polygons;
  });
}

export function generateRadialTicksPolygons(geom: RadialTicks): Point2D[][] {
  const angles = tickAngles(geom);
  const minorLength = geom.outerRadiusMm - geom.innerRadiusMm;
  const ticks = angles.map((deg, i) => {
    const r = rotateTo(geom.innerRadiusMm, deg);
    const frame = { x: geom.cx + r.x, y: geom.cy + r.y, rotDeg: deg };
    const length = isMajor(i, geom.majorEvery) ? geom.majorLengthMm : minorLength;
    return tickRect(frame, length, geom.strokeWidthMm);
  });
  const majorAngles = angles.filter((_, i) => isMajor(i, geom.majorEvery));
  return [...ticks, ...radialLabels(geom, majorAngles)];
}

function rotateTo(radius: number, deg: number): Point2D {
  const rad = (deg * Math.PI) / 180;
  return { x: radius * Math.cos(rad), y: radius * Math.sin(rad) };
}

export function generateLinearRulerPolygons(geom: LinearRuler): Point2D[][] {
  const steps = Math.max(1, geom.count - 1);
  const ruler: Frame2D = { x: geom.x, y: geom.y, rotDeg: geom.rotDeg };
  return Array.from({ length: geom.count }, (_, i) => {
    const base = framePoint(ruler, { x: (geom.lengthMm * i) / steps, y: 0 });
    const height = isMajor(i, geom.majorEvery) ? geom.tickHeightMm : geom.tickHeightMm / 2;
    return tickRect({ x: base.x, y: base.y, rotDeg: geom.rotDeg + 90 }, height, geom.strokeWidthMm);
  });
}

function placeGeometry(geom: ArtGeometry, frame: Frame2D): ArtGeometry {
  const at = (p: Point2D): Point2D => framePoint(frame, p);
  switch (geom.kind) {
    case "polygon": {
      return { ...geom, points: geom.points.map(at), holes: geom.holes?.map((h) => h.map(at)) };
    }
    case "polyline": {
      return { ...geom, points: geom.points.map(at) };
    }
    case "radial-ticks": {
      const rot = frame.rotDeg;
      return {
        ...geom,
        cx: frame.x,
        cy: frame.y,
        startAngleDeg: geom.startAngleDeg + rot,
        endAngleDeg: geom.endAngleDeg + rot,
      };
    }
    case "linear-ruler": {
      return {
        ...geom,
        x: frame.x,
        y: frame.y,
        rotDeg: geom.rotDeg + frame.rotDeg,
      };
    }
    case "halftone": {
      const dots = geom.dots.map((d) => ({ ...at(d), r: d.r }));
      return { ...geom, ...at(geom), dots };
    }
    default: {
      return { ...geom, ...at(geom), rotDeg: geom.rotDeg + frame.rotDeg };
    }
  }
}

export function resolveAnchoredArt(doc: BoardDocument, art: ArtItem): ArtItem {
  if (art.anchorComponentId === undefined) {
    return art;
  }
  const component = doc.components.find((c) => c.id === art.anchorComponentId);
  if (component === undefined) {
    throw new Error(`art ${art.id} is anchored to missing component ${art.anchorComponentId}`);
  }
  const offset = art.anchorOffset ?? { x: 0, y: 0 };
  const anchor = framePoint({ x: component.x, y: component.y, rotDeg: component.rotDeg }, offset);
  const frame = { x: anchor.x, y: anchor.y, rotDeg: component.rotDeg };
  return { ...art, geometry: placeGeometry(art.geometry, frame) };
}
