import { expect, test } from "bun:test";

import { Box3, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from "three";

import {
  boardToScreen,
  screenToBoard,
  fitBoardCamera,
  zoomAroundPointer,
  snapPointToGrid,
  findAlignmentGuides,
  buildSpatialIndex,
  pickAtPoint,
  pickInBox,
} from "../src/mainview/canvas2d/spatial.ts";
import {
  benchmarkCanvasBuild,
  buildRenderBatches,
} from "../src/mainview/canvas2d/webgl-renderer.ts";
import { buildBoard3DGroup } from "../src/mainview/canvas3d/mesh-builder.ts";
import {
  createDialReferenceBoard,
  createEmptyBoard,
  rectContour,
  polygonArea,
} from "../src/shared/model/index.ts";
import type { Pad, TrackSegment } from "../src/types.ts";

test("Y-up board fits the viewport and stays beneath the cursor at any zoom", () => {
  const doc = createDialReferenceBoard();
  const cam = fitBoardCamera(doc, 800, 600);
  expect(boardToScreen(cam, { x: 32, y: 20 })).toEqual({ x: 400, y: 300 });
  const point = { x: 22.3, y: 31.2 };
  const cursor = boardToScreen(cam, point);
  expect(cursor.y).toBeLessThan(300);
  for (const camera of [cam, zoomAroundPointer(cam, cursor, 2.7)]) {
    const restored = screenToBoard(camera, cursor);
    expect(restored.x).toBeCloseTo(point.x, 10);
    expect(restored.y).toBeCloseTo(point.y, 10);
  }
});
test("snap to metric or mil pitch and align independently to nearby objects", () => {
  const point = { x: -0.51, y: 1.04 };
  expect(snapPointToGrid(point, 0.5)).toEqual({ x: -0.5, y: 1 });
  expect(snapPointToGrid(point, 10, "mil")).toEqual({ x: -0.508, y: 1.016 });
  const guides = findAlignmentGuides(
    point,
    [
      { x: -0.5, y: 7 },
      { x: 9, y: 1 },
      { x: 3, y: 4 },
    ],
    0.05,
  );
  expect(guides.map((g) => g.axis)).toEqual(["x", "y"]);
  expect(guides[0]?.distanceMm).toBeCloseTo(5.96);
});
test("Dial picks mirrored lands, mechanical features and art without filling their bounding boxes", () => {
  const doc = createDialReferenceBoard();
  const index = buildSpatialIndex(doc);
  expect(pickAtPoint(index, { x: 52, y: 16 })[0]).toMatchObject({
    kind: "pad",
    componentId: "D1",
    number: "1",
  });
  expect(pickAtPoint(index, { x: 19, y: 20 }).map((i) => i.id)).toEqual(["SW_ENC1"]);
  expect(pickAtPoint(index, { x: 46, y: 35 })[0]?.kind).toBe("slot");
  expect(pickAtPoint(index, { x: 51.1, y: 26 })[0]?.id).toBe("window");
  expect(pickAtPoint(index, { x: 31.8, y: 20 })[0]?.id).toBe("scale");
  expect(pickAtPoint(index, { x: 6.4, y: 36.4 })).toHaveLength(0);
  expect(pickInBox(index, { minX: 4, minY: 34, maxX: 6, maxY: 36 }).map((i) => i.id)).toEqual([
    "H1",
  ]);
});
function stressBoard() {
  const doc = createEmptyBoard();
  const dial = createDialReferenceBoard();
  doc.nets = dial.nets;
  const part = dial.components.find((c) => c.ref === "D1");
  const fp = dial.footprints["LED-0805"];
  const land = fp?.pads[0];
  if (!fp || !part || !land) {
    throw new Error("Missing test package");
  }
  const pads = Array.from({ length: 20 }, (_, i): Pad => ({
    ...land,
    number: String(i + 1),
    x: i % 10,
    y: Math.floor(i / 10) * 2,
    shape: i % 2 ? "rect" : "circle",
    heightMm: 0.6,
    widthMm: 0.6,
  }));
  doc.footprints[fp.id] = {
    ...fp,
    pads,
    graphics: [],
    courtyard: { minX: -1, minY: -1, maxX: 10, maxY: 3 },
  };
  doc.board.outline = rectContour(0, 0, 320, 120);
  doc.components = Array.from({ length: 500 }, (_, i) => ({
    ...part,
    id: String(i),
    ref: `D${i}`,
    rotDeg: 0,
    x: 2 + (i % 25) * 12,
    y: 2 + Math.floor(i / 25) * 6,
  }));
  doc.routes.tracks = Array.from({ length: 5_000 }, (_, i) => stressTrack(i));
  return doc;
}
function stressTrack(i: number): TrackSegment {
  return {
    id: `T${i}`,
    kind: "line",
    netId: "GND",
    layer: "F.Cu",
    widthMm: 0.15,
    start: { x: i % 100, y: Math.floor(i / 100) },
    end: { x: (i % 100) + 1, y: Math.floor(i / 100) + 1 },
  };
}
test("500 parts, 5k tracks and 10k pads are pickable and batch within a 60 Hz frame at p95", () => {
  const doc = stressBoard();
  const index = buildSpatialIndex(doc);
  expect(index.items.filter((item) => item.kind === "pad")).toHaveLength(10_000);
  expect(index.items).toHaveLength(15_500);
  expect(pickAtPoint(index, { x: 281, y: 118 })[0]?.kind).toBe("pad");
  for (let i = 0; i < 5; i += 1) {
    benchmarkCanvasBuild(doc);
  }
  const frames = Array.from({ length: 20 }, () => benchmarkCanvasBuild(doc));
  expect(frames[0]).toMatchObject({ instanceCount: 15_000, triangleCount: 2 });
  expect(frames.map((f) => f.buildMs).toSorted((a, b) => a - b)[18]).toBeLessThan(16.7);
});
test("the milled opening removes exactly 40 square millimeters of substrate", () => {
  const doc = createEmptyBoard();
  doc.board.cutouts.push(rectContour(10, 10, 5, 8));
  const { triangleVertices } = buildRenderBatches(doc);
  expect(triangleVertices).toBeInstanceOf(Float32Array);
  let area = 0;
  for (let i = 0; i < triangleVertices.length; i += 15) {
    const triangle = [i, i + 5, i + 10].map((j) => ({
      x: triangleVertices[j] ?? NaN,
      y: triangleVertices[j + 1] ?? NaN,
    }));
    area += polygonArea(triangle);
  }
  expect(area).toBe(64 * 40 - 5 * 8);
});
test("a curved trace and its via are picked only on the stroke or annulus", () => {
  const doc = createEmptyBoard();
  doc.nets.push({ id: "n", name: "GND", netClass: "power" });
  const start = { x: 10, y: 15 };
  const end = { x: 20, y: 15 };
  doc.routes.tracks.push({
    id: "track",
    kind: "arc",
    start,
    end,
    mid: { x: 15, y: 20 },
    netId: "n",
    widthMm: 0.3,
    layer: "F.Cu",
  });
  doc.routes.vias.push({
    id: "via",
    netId: "n",
    ...end,
    diameterMm: 0.8,
    drillMm: 0.3,
    layers: ["F.Cu", "B.Cu"],
  });
  const index = buildSpatialIndex(doc);
  expect(pickAtPoint(index, end).map((item) => item.id)).toEqual(["via", "track"]);
  expect(pickAtPoint(index, { x: 15, y: 20 })[0]?.id).toBe("track");
  expect(pickInBox(index, { minX: 14, minY: 16, maxX: 16, maxY: 18 })).toHaveLength(0);
});
test("Dial assembly has a 1.6 mm substrate, true apertures, opposite placements and no DNP", () => {
  const doc = createDialReferenceBoard();
  const group = buildBoard3DGroup(doc);
  const board = group.getObjectByName("Board_FR4");
  if (!(board instanceof Mesh)) {
    throw new Error("Missing substrate");
  }
  const ray = new Raycaster(new Vector3(8, 8, 5), new Vector3(0, 0, -1));
  expect(ray.intersectObject(board).length).toBeGreaterThan(0);
  for (const [x, y] of [
    [5, 35],
    [46, 35],
    [53, 27],
    [16.5, 12.5],
  ] as const) {
    ray.ray.origin.set(x, y, 5);
    expect(ray.intersectObject(board)).toHaveLength(0);
  }
  const bounds = new Box3().setFromObject(board);
  expect(bounds.max.z - bounds.min.z).toBeCloseTo(1.6);
  expect(group.getObjectByName("Components_Top")?.getObjectByName("SW_ENC1")).toBeDefined();
  const led = group.getObjectByName("Components_Bottom")?.getObjectByName("D1");
  if (!led) {
    throw new Error("Missing LED");
  }
  group.updateMatrixWorld();
  expect(new Box3().setFromObject(led).max.z).toBeLessThanOrEqual(bounds.min.z + 0.001);
  expect(group.getObjectByName("R_DNP")).toBeUndefined();
  expect(group.getObjectByName("Cutout_Tools")).toBeUndefined();
});
test("backlighting changes the translucent FR-4 window and optional clearance volumes are visible", () => {
  const doc = createDialReferenceBoard();
  for (const backlight of [false, true]) {
    const group = buildBoard3DGroup(doc, { backlight, includeCutoutTools: true });
    expect(group.getObjectByName("Cutout_Tools")?.children.length).toBeGreaterThan(0);
    const window = group.getObjectByName("light-window");
    if (!(window instanceof Mesh && window.material instanceof MeshStandardMaterial)) {
      throw new Error("Missing window");
    }
    expect(window.material.transparent).toBe(true);
    expect(window.material.emissiveIntensity > 0).toBe(backlight);
  }
});
