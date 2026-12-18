import type { ArtGeometry, HalftoneDot, Point2D } from "../../types.ts";
import {
  CURVE_TOLERANCE_MM,
  fromPaths64,
  offsetPaths,
  simplifyPaths,
  toPaths64,
  unionPaths,
} from "./geometry.ts";

export interface GrayImage {
  width: number;
  height: number;
  pixels: Uint8Array;
}

export type FabTarget = "silkscreen" | "copper";

export const FAB_MIN_FEATURE_MM: Record<FabTarget, number> = { silkscreen: 0.15, copper: 0.127 };

export interface HalftoneOptions {
  x: number;
  y: number;
  widthMm: number;
  pitchMm: number;
  target: FabTarget;
}

export interface VectorizeOptions {
  x: number;
  y: number;
  widthMm: number;
  target: FabTarget;
  threshold?: number;
}

export interface VectorizedBitmap {
  polygons: Point2D[][];
  widthMm: number;
  heightMm: number;
}

type HalftoneGeometry = Extract<ArtGeometry, { kind: "halftone" }>;

interface DarknessGrid {
  cols: number;
  rows: number;
  pitchMm: number;
  values: Float64Array;
}

const DITHER_DOT_RATIO = 0.6;
const DITHER_GAP_RATIO = 1 - DITHER_DOT_RATIO;
const BAYER_4X4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function rowDarkness(image: GrayImage, row: number, x0: number, x1: number): number {
  let sum = 0;
  for (let x = x0; x < x1; x += 1) {
    sum += 255 - (image.pixels[row * image.width + x] ?? 255);
  }
  return sum;
}

function cellDarkness(image: GrayImage, col: number, row: number, cellPx: number): number {
  const x0 = Math.min(image.width - 1, Math.floor(col * cellPx));
  const y0 = Math.min(image.height - 1, Math.floor(row * cellPx));
  const x1 = Math.max(x0 + 1, Math.min(image.width, Math.floor((col + 1) * cellPx)));
  const y1 = Math.max(y0 + 1, Math.min(image.height, Math.floor((row + 1) * cellPx)));
  let sum = 0;
  for (let y = y0; y < y1; y += 1) {
    sum += rowDarkness(image, y, x0, x1);
  }
  return sum / ((x1 - x0) * (y1 - y0) * 255);
}

function sampleGrid(image: GrayImage, widthMm: number, pitchMm: number): DarknessGrid {
  const mmPerPx = widthMm / image.width;
  const cellPx = pitchMm / mmPerPx;
  const cols = Math.max(1, Math.round(widthMm / pitchMm));
  const rows = Math.max(1, Math.round((image.height * mmPerPx) / pitchMm));
  const values = Float64Array.from({ length: cols * rows }, (_, i) =>
    cellDarkness(image, i % cols, Math.floor(i / cols), cellPx),
  );
  return { cols, rows, pitchMm, values };
}

function cellCenter(grid: DarknessGrid, index: number, origin: Point2D): Point2D {
  const col = index % grid.cols;
  const row = Math.floor(index / grid.cols);
  return {
    x: origin.x + (col + 0.5) * grid.pitchMm,
    y: origin.y + (grid.rows - row - 0.5) * grid.pitchMm,
  };
}

function toGeometry(
  grid: DarknessGrid,
  options: HalftoneOptions,
  dots: HalftoneDot[],
): HalftoneGeometry {
  return {
    kind: "halftone",
    x: options.x,
    y: options.y,
    widthMm: grid.cols * grid.pitchMm,
    heightMm: grid.rows * grid.pitchMm,
    dots,
  };
}

export function clampDotRadius(radiusMm: number, pitchMm: number, minFeatureMm: number): number {
  const diameter = 2 * radiusMm;
  if (diameter < minFeatureMm / 2) {
    return 0;
  }
  if (diameter < minFeatureMm) {
    return minFeatureMm / 2;
  }
  const gap = pitchMm - diameter;
  return gap > 0 && gap < minFeatureMm ? pitchMm / Math.SQRT2 : radiusMm;
}

export function generateDotScreenHalftone(
  image: GrayImage,
  options: HalftoneOptions,
): HalftoneGeometry {
  const minFeature = FAB_MIN_FEATURE_MM[options.target];
  const pitchMm = Math.max(options.pitchMm, 2 * minFeature);
  const grid = sampleGrid(image, options.widthMm, pitchMm);
  const dots = Array.from(grid.values, (darkness, i) => ({
    ...cellCenter(grid, i, options),
    r: clampDotRadius(pitchMm * Math.sqrt(darkness / Math.PI), pitchMm, minFeature),
  }));
  return toGeometry(
    grid,
    options,
    dots.filter((d) => d.r > 0),
  );
}

function ditherPitch(options: HalftoneOptions): number {
  const minFeature = FAB_MIN_FEATURE_MM[options.target];
  return Math.max(options.pitchMm, minFeature / DITHER_DOT_RATIO, minFeature / DITHER_GAP_RATIO);
}

function binaryDots(grid: DarknessGrid, options: HalftoneOptions, on: boolean[]): HalftoneGeometry {
  const r = (grid.pitchMm * DITHER_DOT_RATIO) / 2;
  const dots = on.flatMap((isOn, i) => (isOn ? [{ ...cellCenter(grid, i, options), r }] : []));
  return toGeometry(grid, options, dots);
}

export function generateBayerHalftone(
  image: GrayImage,
  options: HalftoneOptions,
): HalftoneGeometry {
  const grid = sampleGrid(image, options.widthMm, ditherPitch(options));
  const on = Array.from(grid.values, (darkness, i) => {
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    const threshold = ((BAYER_4X4[(row % 4) * 4 + (col % 4)] ?? 0) + 0.5) / 16;
    return darkness > threshold;
  });
  return binaryDots(grid, options, on);
}

function diffuse(grid: DarknessGrid, col: number, row: number, error: number): void {
  const spread: [number, number, number][] = [
    [1, 0, 7],
    [-1, 1, 3],
    [0, 1, 5],
    [1, 1, 1],
  ];
  for (const [dx, dy, weight] of spread) {
    const c = col + dx;
    const r = row + dy;
    if (c >= 0 && c < grid.cols && r < grid.rows) {
      grid.values[r * grid.cols + c] =
        (grid.values[r * grid.cols + c] ?? 0) + (error * weight) / 16;
    }
  }
}

export function generateFloydSteinbergHalftone(
  image: GrayImage,
  options: HalftoneOptions,
): HalftoneGeometry {
  const grid = sampleGrid(image, options.widthMm, ditherPitch(options));
  const on = Array.from(grid.values, () => false);
  for (let i = 0; i < grid.values.length; i += 1) {
    const value = grid.values[i] ?? 0;
    on[i] = value >= 0.5;
    diffuse(grid, i % grid.cols, Math.floor(i / grid.cols), value - (on[i] ? 1 : 0));
  }
  return binaryDots(grid, options, on);
}

function darkRuns(image: GrayImage, row: number, threshold: number): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let x = 0; x <= image.width; x += 1) {
    const dark = x < image.width && (image.pixels[row * image.width + x] ?? 255) < threshold;
    start = runEdge(runs, start, x, dark);
  }
  return runs;
}

function runEdge(runs: [number, number][], start: number, x: number, dark: boolean): number {
  if (dark && start < 0) {
    return x;
  }
  if (!dark && start >= 0) {
    runs.push([start, x]);
    return -1;
  }
  return start;
}

function runRectangles(image: GrayImage, threshold: number, scale: number): Point2D[][] {
  return Array.from({ length: image.height }, (_, row) => row).flatMap((row) => {
    const top = (image.height - row) * scale;
    const bottom = top - scale;
    return darkRuns(image, row, threshold).map(([a, b]) => [
      { x: a * scale, y: bottom },
      { x: b * scale, y: bottom },
      { x: b * scale, y: top },
      { x: a * scale, y: top },
    ]);
  });
}

export function vectorizeBitmap(image: GrayImage, options: VectorizeOptions): VectorizedBitmap {
  const scale = options.widthMm / image.width;
  const half = FAB_MIN_FEATURE_MM[options.target] / 2;
  const cells = runRectangles(image, options.threshold ?? 128, scale).map((poly) =>
    poly.map((p) => ({ x: p.x + options.x, y: p.y + options.y })),
  );
  const merged = unionPaths(toPaths64(cells));
  const opened = offsetPaths(offsetPaths(merged, -half), half);
  const closed = offsetPaths(offsetPaths(opened, half), -half);
  const smooth = simplifyPaths(closed, CURVE_TOLERANCE_MM);
  const polygons = fromPaths64(smooth).filter((poly) => poly.length > 2);
  return { polygons, widthMm: options.widthMm, heightMm: image.height * scale };
}
