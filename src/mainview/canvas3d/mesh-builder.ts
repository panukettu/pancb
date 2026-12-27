import { intersect, FillRule, type Paths64 } from "clipper2-ts";
import earcut from "earcut";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from "three";

import {
  circlePolygon,
  fromPaths64,
  simplifyPaths,
  strokePaths,
  subtractPaths,
  toPaths64,
} from "../../shared/art/geometry.ts";
import { padsOf, placedLayer } from "../../shared/export/excellon.ts";
import { COLORS } from "../../shared/footprints/ipc7351.ts";
import {
  boardDrills,
  slotLands,
  contourBBox,
  pointInPolygon,
  pointsBBox,
  sampleContour,
  sampleContourNm,
  segmentDistanceMm,
} from "../../shared/model/geometry.ts";
import { nmToMm } from "../../shared/model/units.ts";
import { splitIslands, trackShape } from "../../shared/routing/connectivity.ts";
import type {
  BBox2D,
  BoardDocument,
  BoardSide,
  BodyPrimitive3D,
  ComponentInstance,
  Pad,
  Point2D,
  PointNm,
  Stackup,
} from "../../types.ts";
import { canvasArt, padPolygon, type CanvasArt } from "../canvas2d/spatial.ts";
import {
  boardVoids,
  maskColors,
  metalColor,
  padDrill,
  silkColors,
  silkPaths,
} from "../canvas2d/webgl-renderer.ts";

export interface Board3DOptions {
  backlight?: boolean;
  includeCutoutTools?: boolean;
  detail?: "envelopes" | "detailed";
  art?: CanvasArt;
  pads?: Pad[];
}
interface BuildPool {
  materials: Map<string, MeshStandardMaterial>;
  unitBox?: BoxGeometry;
  unitCylinder?: CylinderGeometry;
}
interface AssemblyGroups {
  top: Group;
  bottom: Group;
  tools: Group;
}
interface SafeZone {
  outline: Point2D[];
  box: BBox2D;
  axisRect: boolean;
  blocked: BBox2D[];
  holes: BBox2D[];
}
interface Annulus {
  x: number;
  y: number;
  outer: number;
  inner: number;
}
interface RectPad {
  x: number;
  y: number;
  w: number;
  h: number;
  rotDeg: number;
  side: BoardSide;
}
interface CirclePad {
  x: number;
  y: number;
  r: number;
  side: BoardSide;
}
interface FinishBatches {
  rings: Map<string, Annulus[]>;
  rects: RectPad[];
  circles: CirclePad[];
  fallback: Record<Face, Point2D[][]>;
}
export interface BoardInputs {
  doc: BoardDocument;
  art: CanvasArt;
  pads: Pad[];
}
interface BoardScene extends BoardInputs {
  group: Group;
  substrate: Paths64;
  windows: Paths64;
  pool: BuildPool;
  safe: SafeZone;
}
type Face = "F.Cu" | "B.Cu";

const UP = new Vector3(0, 1, 0);
const Z_AXIS = new Vector3(0, 0, 1);
const CYL_TO_Z = new Quaternion().setFromUnitVectors(UP, Z_AXIS);
const SCRATCH_AXIS = new Vector3();
const SCRATCH_POS = new Vector3();
const SCRATCH_SCALE = new Vector3();
const SCRATCH_QUAT = new Quaternion();
const SCRATCH_MAT = new Matrix4();
const IDENTITY_QUAT = new Quaternion();

function pooledMaterial(
  pool: BuildPool,
  key: string,
  create: () => MeshStandardMaterial,
): MeshStandardMaterial {
  const cached = pool.materials.get(key);
  if (cached) {
    return cached;
  }
  const created = create();
  pool.materials.set(key, created);
  return created;
}
function unitBox(pool: BuildPool) {
  pool.unitBox ??= new BoxGeometry(1, 1, 1);
  return pool.unitBox;
}
function unitCylinder(pool: BuildPool) {
  pool.unitCylinder ??= new CylinderGeometry(1, 1, 1, 24);
  return pool.unitCylinder;
}
interface Extrusion {
  positions: BufferAttribute;
  indices: number[];
  depth: number;
  vertex: number;
}
function addEdge(base: Extrusion, previous: PointNm, point: PointNm, coords: number[]) {
  const { positions, indices, depth, vertex: i } = base;
  const x = nmToMm(point.x);
  const y = nmToMm(point.y);
  const a = nmToMm(previous.x);
  const b = nmToMm(previous.y);
  coords.push(x, y);
  // Keep lid and wall vertices separate for sharp edges around drills.
  positions.setXYZ(i, x, y, 0).setXYZ(i + 1, x, y, depth);
  positions.setXYZ(i + 2, a, b, 0).setXYZ(i + 3, x, y, 0);
  positions.setXYZ(i + 4, x, y, depth).setXYZ(i + 5, a, b, depth);
  indices.push(i + 2, i + 3, i + 4, i + 2, i + 4, i + 5);
  base.vertex += 6;
}
function addRing(base: Extrusion, path: PointNm[], coords: number[]) {
  let previous = path.at(-1);
  if (previous) {
    for (const point of path) {
      addEdge(base, previous, point, coords);
      previous = point;
    }
  }
}
function addCaps(indices: number[], caps: number[], offset: number) {
  for (let i = 0; i < caps.length; i += 3) {
    const a = offset + 6 * (caps[i] ?? 0);
    const b = offset + 6 * (caps[i + 1] ?? 0);
    const c = offset + 6 * (caps[i + 2] ?? 0);
    indices.push(c, b, a, a + 1, b + 1, c + 1);
  }
}
function addIsland(base: Extrusion, rings: Paths64) {
  const offset = base.vertex;
  const coords: number[] = [];
  const holes: number[] = [];
  for (const ring of rings) {
    if (coords.length) {
      holes.push(coords.length / 2);
    }
    addRing(base, ring, coords);
  }
  addCaps(base.indices, earcut(coords, holes), offset);
}
function extrude(islands: Paths64[], depth: number) {
  const count = islands.flat().reduce((n, ring) => n + ring.length, 0);
  const positions = new BufferAttribute(new Float32Array(count * 6 * 3), 3);
  const base: Extrusion = { positions, indices: [], depth, vertex: 0 };
  for (const island of islands) {
    addIsland(base, island);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", positions);
  geometry.setIndex(base.indices);
  geometry.computeVertexNormals();
  return geometry;
}
function slab(
  group: Group,
  name: string,
  paths: Paths64,
  createMaterial: () => MeshStandardMaterial,
  z: number,
  depth: number,
) {
  if (!paths.length) {
    return;
  }
  const geometry = extrude(splitIslands(paths), depth);
  const mesh = new Mesh(geometry, createMaterial());
  mesh.name = name;
  mesh.position.z = z;
  group.add(mesh);
}
function drill(p: Pad) {
  if (!p.drillMm || p.mount === "smd") {
    return [];
  }
  const { diameter, length, start, end } = padDrill(p);
  return length > diameter
    ? strokePaths([[start, end]], diameter)
    : toPaths64([circlePolygon(p, diameter / 2, 0.02)]);
}
function isAxisRect(points: Point2D[], box: BBox2D) {
  if (points.length !== 4) {
    return false;
  }
  return points.every(
    (p) => (p.x === box.minX || p.x === box.maxX) && (p.y === box.minY || p.y === box.maxY),
  );
}
function slotBox(start: Point2D, end: Point2D, widthMm: number): BBox2D {
  const r = widthMm / 2;
  return {
    minX: Math.min(start.x, end.x) - r,
    minY: Math.min(start.y, end.y) - r,
    maxX: Math.max(start.x, end.x) + r,
    maxY: Math.max(start.y, end.y) + r,
  };
}
function circleBox(x: number, y: number, r: number): BBox2D {
  return { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
}
function drillBox(p: Pad): BBox2D[] {
  if (!p.drillMm || p.mount === "smd") {
    return [];
  }
  const { diameter, start, end } = padDrill(p);
  return [slotBox(start, end, diameter)];
}
function buildSafeZone(
  doc: BoardDocument,
  art: CanvasArt,
  pads: Pad[],
  windows: Paths64,
): SafeZone {
  const outline = sampleContour(doc.board.outline);
  const box = contourBBox(doc.board.outline);
  const edgeArt = art.filter((l) => l.layer === "Edge.Cuts").flatMap((l) => l.polygons);
  const blocked = [
    ...doc.board.cutouts.map((c) => contourBBox(c)),
    ...doc.board.slots.map((s) => slotBox(s.start, s.end, s.widthMm)),
    ...edgeArt.map(pointsBBox),
    ...fromPaths64(windows).map(pointsBBox),
  ];
  const holes = [
    ...boardDrills(doc.board).map((h) => circleBox(h.x, h.y, h.drillMm / 2)),
    ...doc.routes.vias.map((v) => circleBox(v.x, v.y, v.drillMm / 2)),
    ...pads.flatMap(drillBox),
  ];
  return { outline, box, axisRect: isAxisRect(outline, box), blocked, holes };
}
function clearOfBoxes(boxes: BBox2D[], x: number, y: number, r: number) {
  for (const b of boxes) {
    if (x + r >= b.minX && x - r <= b.maxX && y + r >= b.minY && y - r <= b.maxY) {
      return false;
    }
  }
  return true;
}
function insideOutline(safe: SafeZone, x: number, y: number, r: number) {
  const { box, outline, axisRect } = safe;
  if (x - r <= box.minX || x + r >= box.maxX || y - r <= box.minY || y + r >= box.maxY) {
    return false;
  }
  if (axisRect) {
    return true;
  }
  return pointInPolygon({ x, y }, outline) && clearOfEdges(outline, x, y, r);
}
function clearOfEdges(outline: Point2D[], x: number, y: number, r: number) {
  const p = { x, y };
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length];
    if (b && segmentDistanceMm(p, a, b) <= r) {
      return false;
    }
  }
  return true;
}
function canInstance(safe: SafeZone, x: number, y: number, r: number, checkHoles: boolean) {
  if (!insideOutline(safe, x, y, r) || !clearOfBoxes(safe.blocked, x, y, r)) {
    return false;
  }
  return !checkHoles || clearOfBoxes(safe.holes, x, y, r);
}
function boardScene(doc: BoardDocument, opts: Board3DOptions): BoardScene {
  const group = new Group();
  const art = opts.art ?? canvasArt(doc);
  const pads = opts.pads ?? doc.components.flatMap((c) => padsOf(doc, c));
  const vias = doc.routes.vias.map((v) => circlePolygon(v, v.drillMm / 2, 0.02));
  const holes = [...toPaths64([...boardVoids(doc, art), ...vias]), ...pads.flatMap(drill)];
  const solid = subtractPaths([sampleContourNm(doc.board.outline)], holes);
  const windows = lightWindows(doc, art, solid);
  const safe = buildSafeZone(doc, art, pads, windows);
  const pool: BuildPool = { materials: new Map() };
  return { group, doc, art, pads, windows, substrate: subtractPaths(solid, windows), pool, safe };
}
function lightWindows(doc: BoardDocument, art: CanvasArt, solid: Paths64) {
  const lightIds = new Set(
    doc.art.filter((a) => a.finishRecipe === "light-window").map((a) => a.id),
  );
  if (!lightIds.size) {
    return [];
  }
  const panes = art
    .filter((a) => a.layer === "F.Mask" && lightIds.has(a.sourceArtId))
    .flatMap((a) => a.polygons);
  return panes.length ? intersect(solid, toPaths64(panes), FillRule.NonZero) : [];
}
function mask(pool: BuildPool, stackup: Stackup) {
  return pooledMaterial(pool, `mask:${stackup.maskColor}`, () => {
    const matte = stackup.maskColor.startsWith("matte");
    return new MeshPhysicalMaterial({
      color: new Color(maskColors[stackup.maskColor]).multiplyScalar(0.7),
      roughness: matte ? 0.85 : 0.34,
      metalness: 0,
      specularIntensity: matte ? 0.28 : 0.55,
    });
  });
}
function copperMaterial(pool: BuildPool, stackup: Stackup) {
  return pooledMaterial(pool, `copper:${stackup.maskColor}`, () => {
    const matte = stackup.maskColor.startsWith("matte");
    return new MeshPhysicalMaterial({
      color: new Color(maskColors[stackup.maskColor]).multiplyScalar(0.7 * 1.24),
      roughness: (matte ? 0.85 : 0.34) * 0.78,
      metalness: 0,
      specularIntensity: matte ? 0.28 : 0.55,
    });
  });
}
function metalMaterial(pool: BuildPool, stackup: Stackup) {
  return pooledMaterial(
    pool,
    `metal:${stackup.finish}`,
    () =>
      new MeshStandardMaterial({
        color: metalColor(stackup),
        roughness: stackup.finish === "enig" ? 0.2 : 0.32,
        metalness: stackup.finish === "osp" ? 0.55 : 0.86,
      }),
  );
}
function silkMaterial(pool: BuildPool, stackup: Stackup) {
  return pooledMaterial(
    pool,
    `silk:${stackup.silkColor}`,
    () => new MeshStandardMaterial({ color: silkColors[stackup.silkColor], roughness: 0.8 }),
  );
}
function substrate(scene: BoardScene, backlight: boolean) {
  const { group, doc, windows, pool } = scene;
  const t = doc.stackup.thicknessMm;
  slab(group, "Board_FR4", scene.substrate, () => mask(pool, doc.stackup), 0, t);
  slab(
    group,
    "light-window",
    windows,
    () =>
      new MeshStandardMaterial({
        color: "#c8bc85",
        roughness: 0.55,
        transparent: true,
        opacity: backlight ? 0.93 : 0.63,
        emissive: "#ffd777",
        emissiveIntensity: backlight ? 1.8 : 0,
      }),
    0,
    t,
  );
}
function relief(scene: BoardScene, face: Face) {
  const { routes } = scene.doc;
  const tracks = routes.tracks.filter((t) => t.layer === face).flatMap(trackShape);
  const zones = routes.zones
    .filter((z) => z.layer === face)
    .flatMap((z) => z.filledPolygons ?? [z.outline]);
  const graphics = scene.art.filter((l) => l.layer === face);
  const dark = graphics.filter((l) => l.polarity === "dark").flatMap((l) => l.polygons);
  const clear = graphics.filter((l) => l.polarity === "clear").flatMap((l) => l.polygons);
  return subtractPaths([...tracks, ...toPaths64([...zones, ...dark])], toPaths64(clear));
}
function pushRing(
  rings: Map<string, Annulus[]>,
  x: number,
  y: number,
  outer: number,
  inner: number,
) {
  const key = `${outer.toFixed(4)}:${inner.toFixed(4)}`;
  const list = rings.get(key);
  if (list) {
    list.push({ x, y, outer, inner });
  } else {
    rings.set(key, [{ x, y, outer, inner }]);
  }
}
function classifySmdPad(safe: SafeZone, pad: Pad, batches: FinishBatches) {
  const side: BoardSide = pad.layers.includes("F.Cu") ? "top" : "bottom";
  const face: Face = side === "top" ? "F.Cu" : "B.Cu";
  const radius = Math.hypot(pad.widthMm, pad.heightMm) / 2;
  if (pad.shape === "rect" && canInstance(safe, pad.x, pad.y, radius, true)) {
    batches.rects.push({
      x: pad.x,
      y: pad.y,
      w: pad.widthMm,
      h: pad.heightMm,
      rotDeg: pad.rotDeg,
      side,
    });
    return;
  }
  if (
    pad.shape === "circle" &&
    pad.widthMm === pad.heightMm &&
    canInstance(safe, pad.x, pad.y, pad.widthMm / 2, true)
  ) {
    batches.circles.push({ x: pad.x, y: pad.y, r: pad.widthMm / 2, side });
    return;
  }
  batches.fallback[face].push(padPolygon(pad));
}
function isRoundTht(safe: SafeZone, pad: Pad) {
  const outer = pad.widthMm / 2;
  const { diameter, length } = padDrill(pad);
  const inner = diameter / 2;
  return (
    pad.shape === "circle" &&
    pad.widthMm === pad.heightMm &&
    length === diameter &&
    inner > 0 &&
    outer > inner &&
    canInstance(safe, pad.x, pad.y, outer, false)
  );
}
function classifyPad(safe: SafeZone, pad: Pad, batches: FinishBatches) {
  if (pad.mount === "smd") {
    classifySmdPad(safe, pad, batches);
    return;
  }
  if (pad.mount !== "tht") {
    return;
  }
  if (isRoundTht(safe, pad)) {
    pushRing(batches.rings, pad.x, pad.y, pad.widthMm / 2, (pad.drillMm ?? 0) / 2);
    return;
  }
  const poly = padPolygon(pad);
  batches.fallback["F.Cu"].push(poly);
  batches.fallback["B.Cu"].push(poly);
}
function classifyFinish(scene: BoardScene): FinishBatches {
  const batches: FinishBatches = {
    rings: new Map(),
    rects: [],
    circles: [],
    fallback: { "F.Cu": [], "B.Cu": [] },
  };
  for (const pad of scene.pads) {
    classifyPad(scene.safe, pad, batches);
  }
  classifyViasAndHoles(scene, batches);
  collectGoldArt(scene, batches);
  return batches;
}
function classifyViasAndHoles(scene: BoardScene, batches: FinishBatches) {
  const { safe, doc } = scene;
  for (const v of doc.routes.vias) {
    const outer = v.diameterMm / 2;
    const inner = v.drillMm / 2;
    if (inner > 0 && outer > inner && canInstance(safe, v.x, v.y, outer, false)) {
      pushRing(batches.rings, v.x, v.y, outer, inner);
    } else {
      const poly = circlePolygon(v, outer);
      batches.fallback["F.Cu"].push(poly);
      batches.fallback["B.Cu"].push(poly);
    }
  }
  classifyMounts(scene, batches);
}
function classifyMounts({ safe, doc }: BoardScene, batches: FinishBatches) {
  for (const h of doc.board.mountingHoles) {
    if (h.plated && h.padMm) {
      classifyHolePad(safe, h.x, h.y, h.padMm / 2, h.drillMm / 2, batches);
    }
  }
  for (const { start, end, widthMm } of slotLands(doc.board.slots)) {
    const paths = fromPaths64(strokePaths([[start, end]], widthMm));
    batches.fallback["F.Cu"].push(...paths);
    batches.fallback["B.Cu"].push(...paths);
  }
}
function classifyHolePad(
  safe: SafeZone,
  x: number,
  y: number,
  outer: number,
  inner: number,
  batches: FinishBatches,
) {
  if (inner > 0 && outer > inner && canInstance(safe, x, y, outer, false)) {
    pushRing(batches.rings, x, y, outer, inner);
    return;
  }
  const poly = circlePolygon({ x, y }, outer);
  batches.fallback["F.Cu"].push(poly);
  batches.fallback["B.Cu"].push(poly);
}
function collectGoldArt(scene: BoardScene, batches: FinishBatches) {
  const { doc, art } = scene;
  const goldIds = new Set(doc.art.filter((a) => a.finishRecipe === "enig-gold").map((a) => a.id));
  if (!goldIds.size) {
    return;
  }
  for (const layer of art) {
    if (
      (layer.layer === "F.Cu" || layer.layer === "B.Cu") &&
      layer.polarity === "dark" &&
      goldIds.has(layer.sourceArtId)
    ) {
      batches.fallback[layer.layer].push(...layer.polygons);
    }
  }
}
function ringGeometry(outer: number, inner: number, depth: number) {
  const center = { x: 0, y: 0 };
  const rings = [
    circlePolygon(center, outer, 0.02),
    circlePolygon(center, inner, 0.02).toReversed(),
  ];
  return extrude([toPaths64(rings)], depth);
}
function addInstancedRings(scene: BoardScene, rings: Map<string, Annulus[]>, depth: number) {
  const { group, doc, pool } = scene;
  const t = doc.stackup.thicknessMm;
  const mat = metalMaterial(pool, doc.stackup);
  SCRATCH_SCALE.set(1, 1, 1);
  for (const [key, items] of rings) {
    const [first] = items;
    if (first) {
      const geo = ringGeometry(first.outer, first.inner, depth);
      const mesh = new InstancedMesh(geo, mat, items.length * 2);
      mesh.name = `Finish_Rings_${key}`;
      fillRingMatrices(mesh, items, t, depth);
      group.add(mesh);
    }
  }
}
function fillRingMatrices(mesh: InstancedMesh, items: Annulus[], t: number, depth: number) {
  let idx = 0;
  for (const item of items) {
    SCRATCH_POS.set(item.x, item.y, t);
    SCRATCH_MAT.compose(SCRATCH_POS, IDENTITY_QUAT, SCRATCH_SCALE);
    mesh.setMatrixAt(idx, SCRATCH_MAT);
    idx += 1;
    SCRATCH_POS.set(item.x, item.y, -depth);
    SCRATCH_MAT.compose(SCRATCH_POS, IDENTITY_QUAT, SCRATCH_SCALE);
    mesh.setMatrixAt(idx, SCRATCH_MAT);
    idx += 1;
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
}
function setRectMatrix(mesh: InstancedMesh, i: number, pad: RectPad, t: number, depth: number) {
  SCRATCH_POS.set(pad.x, pad.y, pad.side === "top" ? t + depth / 2 : -depth / 2);
  SCRATCH_QUAT.setFromAxisAngle(Z_AXIS, (pad.rotDeg * Math.PI) / 180);
  SCRATCH_SCALE.set(pad.w, pad.h, depth);
  SCRATCH_MAT.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
  mesh.setMatrixAt(i, SCRATCH_MAT);
}
function addInstancedRects(scene: BoardScene, rects: RectPad[], depth: number) {
  if (!rects.length) {
    return;
  }
  const { group, doc, pool } = scene;
  const t = doc.stackup.thicknessMm;
  const mesh = new InstancedMesh(unitBox(pool), metalMaterial(pool, doc.stackup), rects.length);
  mesh.name = "Finish_Rects";
  for (const [i, pad] of rects.entries()) {
    setRectMatrix(mesh, i, pad, t, depth);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
}
function setCircleMatrix(mesh: InstancedMesh, i: number, pad: CirclePad, t: number, depth: number) {
  SCRATCH_POS.set(pad.x, pad.y, pad.side === "top" ? t + depth / 2 : -depth / 2);
  SCRATCH_SCALE.set(pad.r, depth, pad.r);
  SCRATCH_MAT.compose(SCRATCH_POS, CYL_TO_Z, SCRATCH_SCALE);
  mesh.setMatrixAt(i, SCRATCH_MAT);
}
function addInstancedCircles(scene: BoardScene, circles: CirclePad[], depth: number) {
  if (!circles.length) {
    return;
  }
  const { group, doc, pool } = scene;
  const t = doc.stackup.thicknessMm;
  const mesh = new InstancedMesh(
    unitCylinder(pool),
    metalMaterial(pool, doc.stackup),
    circles.length,
  );
  mesh.name = "Finish_Circles";
  for (const [i, pad] of circles.entries()) {
    setCircleMatrix(mesh, i, pad, t, depth);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
}
function silkscreen(scene: BoardScene, face: Face) {
  const layer = face === "F.Cu" ? "F.SilkS" : "B.SilkS";
  const lines = scene.doc.components.flatMap((c) => silkPaths(scene.doc, c, layer));
  const silk = scene.art.filter((l) => l.layer === layer);
  const ink = silk.filter((l) => l.polarity === "dark").flatMap((l) => l.polygons);
  const clear = silk.filter((l) => l.polarity === "clear").flatMap((l) => l.polygons);
  return subtractPaths(toPaths64([...lines, ...ink]), toPaths64(clear));
}
function surface(
  scene: BoardScene,
  face: Face,
  name: string,
  paths: Paths64,
  createMaterial: () => MeshStandardMaterial,
  depth: number,
) {
  if (!paths.length) {
    return;
  }
  const clipped = intersect(paths, scene.substrate, FillRule.NonZero);
  slab(
    scene.group,
    `${face}_${name}`,
    clipped,
    createMaterial,
    face === "F.Cu" ? scene.doc.stackup.thicknessMm : -depth,
    depth,
  );
}
function finish(scene: BoardScene, changes: Changes) {
  const stack = scene.doc.stackup;
  const depth = 0.035 * stack.copperOz + 0.009;
  const batches = classifyFinish(scene);
  if (!changes) {
    addInstancedRings(scene, batches.rings, depth);
  }
  const instances = layer(scene, "SMD_Instances");
  addInstancedRects(instances, batches.rects, depth);
  addInstancedCircles(instances, batches.circles, depth);
  for (const side of ["top", "bottom"] as const) {
    if (!changes || changes[side].pads) {
      finishSurface(scene, batches, side === "top" ? "F.Cu" : "B.Cu", depth);
    }
  }
}
function finishSurface(scene: BoardScene, batches: FinishBatches, face: Face, depth: number) {
  const rest = simplifyPaths(toPaths64(batches.fallback[face]), 0.01);
  const target = layer(scene, `${face}_FinishLayer`);
  surface(target, face, "finish", rest, () => metalMaterial(target.pool, scene.doc.stackup), depth);
}
function copper(scene: BoardScene, face: Face) {
  const stack = scene.doc.stackup;
  const depth = 0.035 * stack.copperOz;
  surface(
    scene,
    face,
    "relief",
    relief(scene, face),
    () => copperMaterial(scene.pool, stack),
    depth,
  );
}
function silk(scene: BoardScene, face: Face) {
  const stack = scene.doc.stackup;
  const depth = 0.035 * stack.copperOz + 0.024;
  surface(
    scene,
    face,
    "silk",
    silkscreen(scene, face),
    () => silkMaterial(scene.pool, stack),
    depth,
  );
}
function clearance(pool: BuildPool) {
  return pooledMaterial(
    pool,
    "clearance",
    () =>
      new MeshStandardMaterial({
        color: "#ff751c",
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
        roughness: 0.5,
      }),
  );
}
function bodyMaterial(pool: BuildPool, color: string) {
  return pooledMaterial(pool, `body:${color}`, () => {
    const metal = color === COLORS.metal || color === COLORS.gold || color === COLORS.aluminium;
    if (metal) {
      return new MeshStandardMaterial({ color, metalness: 0.82, roughness: 0.25 });
    }
    return new MeshPhysicalMaterial({
      color: new Color(color).multiplyScalar(0.72),
      roughness: 0.58,
      specularIntensity: 0.35,
    });
  });
}
function primitive(pool: BuildPool, p: BodyPrimitive3D) {
  const gap = "clearanceMm" in p ? p.clearanceMm : 0;
  const material = "color" in p ? bodyMaterial(pool, p.color) : clearance(pool);
  if ("dx" in p) {
    const mesh = new Mesh(unitBox(pool), material);
    mesh.scale.set(p.dx + 2 * gap, p.dy + 2 * gap, p.dz + 2 * gap);
    mesh.position.set(p.x, p.y, p.z + p.dz / 2);
    mesh.rotation.z = p.kind === "box" ? ((p.rotDeg ?? 0) * Math.PI) / 180 : 0;
    return mesh;
  }
  return cylinder(pool, p, gap, material);
}
function cylinder(
  pool: BuildPool,
  p: Extract<BodyPrimitive3D, { radiusMm: number }>,
  gap: number,
  material: MeshStandardMaterial,
) {
  const radius = p.radiusMm + gap;
  const mesh = new Mesh(unitCylinder(pool), material);
  mesh.scale.set(radius, p.heightMm + 2 * gap, radius);
  SCRATCH_AXIS.set(0, 0, 0);
  SCRATCH_AXIS[p.axis ?? "z"] = 1;
  mesh.quaternion.setFromUnitVectors(UP, SCRATCH_AXIS);
  mesh.position.set(p.x, p.y, p.z).addScaledVector(SCRATCH_AXIS, p.heightMm / 2);
  return mesh;
}
function positionPart(part: Group, c: ComponentInstance, thickness: number) {
  part.name = c.ref;
  part.userData["componentId"] = c.id;
  part.position.set(c.x, c.y, c.side === "top" ? thickness : 0);
  part.rotation.set(0, c.side === "top" ? 0 : Math.PI, (c.rotDeg * Math.PI) / 180, "ZYX");
}
function placed(
  pool: BuildPool,
  c: ComponentInstance,
  pieces: BodyPrimitive3D[],
  thickness: number,
) {
  const part = new Group();
  positionPart(part, c, thickness);
  for (const p of pieces) {
    const mesh = primitive(pool, p);
    mesh.name = p.name ?? p.kind;
    part.add(mesh);
  }
  return part;
}
function addComponent(
  scene: BoardScene,
  c: ComponentInstance,
  opts: Board3DOptions,
  sides: AssemblyGroups,
) {
  const { doc, pool } = scene;
  const fp = doc.footprints[c.footprintId];
  if (!fp) {
    return;
  }
  const spec = fp.model3d;
  const parts = opts.detail === "detailed" && spec.detailed.length ? spec.detailed : spec.envelopes;
  const t = doc.stackup.thicknessMm;
  (c.side === "top" ? sides.top : sides.bottom).add(placed(pool, c, parts, t));
  if (opts.includeCutoutTools && spec.cutoutTools.length) {
    sides.tools.add(placed(pool, c, spec.cutoutTools, t));
  }
}
function screwHeads(scene: BoardScene, tools: Group) {
  const { doc, pool } = scene;
  for (const h of doc.board.mountingHoles) {
    if (h.screwHeadMm) {
      const mesh = primitive(pool, {
        kind: "cutout-cylinder",
        x: h.x,
        y: h.y,
        z: doc.stackup.thicknessMm,
        heightMm: h.drillMm,
        radiusMm: h.screwHeadMm / 2,
        clearanceMm: 0.3,
      });
      mesh.name = `Screw_${h.id}`;
      tools.add(mesh);
    }
  }
}
function namedGroup(name: string) {
  const group = new Group();
  group.name = name;
  return group;
}
function assembly(scene: BoardScene, opts: Board3DOptions) {
  const sides: AssemblyGroups = {
    top: namedGroup("Components_Top"),
    bottom: namedGroup("Components_Bottom"),
    tools: namedGroup("Cutout_Tools"),
  };
  scene.group.add(sides.top, sides.bottom);
  for (const c of scene.doc.components) {
    if (!c.dnp) {
      addComponent(scene, c, opts, sides);
    }
  }
  if (opts.includeCutoutTools) {
    screwHeads(scene, sides.tools);
    scene.group.add(sides.tools);
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
export function sameGeometry(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) && a.length === b.length && a.every((value, i) => sameGeometry(value, b[i]))
    );
  }
  return isRecord(a) && isRecord(b) && !Array.isArray(b) && sameFields(a, b);
}
function sameFields(a: Record<string, unknown>, b: Record<string, unknown>) {
  for (const key in a) {
    if (Object.hasOwn(a, key) && !sameGeometry(a[key], b[key])) {
      return false;
    }
  }
  for (const key in b) {
    if (Object.hasOwn(b, key) && !Object.hasOwn(a, key)) {
      return false;
    }
  }
  return true;
}
function assemblyLayout(doc: BoardDocument) {
  return doc.components.map(({ id, footprintId, side, dnp }) => ({ id, footprintId, side, dnp }));
}
function fixedBoard({ doc, pads, art }: BoardInputs) {
  return {
    board: doc.board,
    stackup: doc.stackup,
    vias: doc.routes.vias,
    holes: pads.filter((p) => p.mount !== "smd"),
    art,
    recipes: doc.art,
    footprints: doc.footprints,
    assembly: assemblyLayout(doc),
  };
}
function silkPlacements(doc: BoardDocument, face: Face) {
  const layer = face === "F.Cu" ? "F.SilkS" : "B.SilkS";
  return doc.components
    .filter((c) =>
      doc.footprints[c.footprintId]?.graphics.some(
        (g) => placedLayer(g.layer, c.side === "bottom") === layer,
      ),
    )
    .map(({ x, y, rotDeg, side, footprintId }) => ({ x, y, rotDeg, side, footprintId }));
}
function routesOn(doc: BoardDocument, face: Face) {
  return {
    tracks: doc.routes.tracks.filter((t) => t.layer === face),
    zones: doc.routes.zones.filter((z) => z.layer === face),
  };
}
function smdOn(pads: Pad[], face: Face) {
  return pads.filter((p) => p.mount === "smd" && p.layers.includes(face));
}
function faceChanges(a: BoardInputs, b: BoardInputs, face: Face) {
  return {
    routes: !sameGeometry(routesOn(a.doc, face), routesOn(b.doc, face)),
    pads: !sameGeometry(smdOn(a.pads, face), smdOn(b.pads, face)),
    silk: !sameGeometry(silkPlacements(a.doc, face), silkPlacements(b.doc, face)),
  };
}
export function boardChanges(a: BoardInputs, b: BoardInputs) {
  if (!sameGeometry(fixedBoard(a), fixedBoard(b))) {
    return undefined;
  }
  return { top: faceChanges(a, b, "F.Cu"), bottom: faceChanges(a, b, "B.Cu") };
}
type Changes = ReturnType<typeof boardChanges>;
function layer(scene: BoardScene, name: string) {
  const group = namedGroup(name);
  scene.group.add(group);
  return { ...scene, group, pool: { materials: new Map<string, MeshStandardMaterial>() } };
}
function faceLayers(scene: BoardScene, side: BoardSide, changes: Changes) {
  const face = side === "top" ? "F.Cu" : "B.Cu";
  if (!changes || changes[side].routes) {
    copper(layer(scene, `${face}_CopperLayer`), face);
  }
  if (!changes || changes[side].silk) {
    silk(layer(scene, `${face}_SilkLayer`), face);
  }
}
function layers(scene: BoardScene, changes?: Changes) {
  if (!changes || changes.top.pads || changes.bottom.pads) {
    finish(scene, changes);
  }
  faceLayers(scene, "top", changes);
  faceLayers(scene, "bottom", changes);
}
export function buildBoard3D(doc: BoardDocument, opts: Board3DOptions) {
  const scene = boardScene(doc, opts);
  scene.group.name = doc.meta.name;
  substrate(scene, opts.backlight ?? false);
  layers(scene);
  assembly(scene, opts);
  return scene;
}
export function moveParts(group: Group, doc: BoardDocument) {
  group.name = doc.meta.name;
  const components = new Map(doc.components.map((c) => [c.id, c]));
  for (const part of group.children.flatMap((child) => child.children)) {
    const component = components.get(part.userData["componentId"]);
    if (component && part instanceof Group) {
      part.name = component.ref;
      positionPart(part, component, doc.stackup.thicknessMm);
    }
  }
}
export function updateBoard3D(scene: BoardScene, next: BoardInputs, changes: NonNullable<Changes>) {
  Object.assign(scene, next);
  moveParts(scene.group, next.doc);
  const replacements = new Group();
  const obsolete = new Group();
  layers({ ...scene, group: replacements }, changes);
  const updated = [...replacements.children];
  for (const child of updated) {
    const old = scene.group.children.find((item) => item.name === child.name);
    if (old) {
      obsolete.add(old);
    }
    scene.group.add(child);
  }
  return obsolete;
}
export function buildBoard3DGroup(doc: BoardDocument, opts: Board3DOptions = {}) {
  return buildBoard3D(doc, opts).group;
}
