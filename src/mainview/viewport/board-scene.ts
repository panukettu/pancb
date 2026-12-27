import {
  type BufferGeometry,
  type Material,
  type Object3D,
  type Texture,
  AmbientLight,
  BackSide,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  GridHelper,
  InstancedMesh,
  Light,
  Line,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

import { circlePolygon, fromPaths64, strokePaths } from "../../shared/art/geometry.ts";
import { padsOf } from "../../shared/export/excellon.ts";
import { slotLands, contourBBox, sampleContour } from "../../shared/model/geometry.ts";
import { clearance, trackPoints } from "../../shared/routing/connectivity.ts";
import type { BoardDocument, BoardOp, BoardSide, Pad, Point2D } from "../../types.ts";
import { type PickItem, canvasArt, padPolygon, uiFont } from "../canvas2d/spatial.ts";
import {
  boardVoids,
  type DiffMarker,
  maskColors,
  metalColor,
  padDrill,
  silkColors,
  silkPaths,
} from "../canvas2d/webgl-renderer.ts";
import {
  type BoardInputs,
  boardChanges,
  buildBoard3D,
  moveParts,
  sameGeometry,
  updateBoard3D,
} from "../canvas3d/mesh-builder.ts";
import { boardToScreenPoint, flatView, syncThreeCamera, type StudioCameraState } from "./camera.ts";
import { boardIndex } from "./hit-test.ts";
import type { HoverTarget } from "./types.ts";

interface StudioOptions {
  darkStudio?: boolean;
  backlight?: boolean;
  photoMode?: boolean;
  showCutoutTools?: boolean;
  showParts?: boolean;
  editing?: boolean;
  activeSide?: BoardSide;
}
export interface Frame extends StudioOptions {
  doc: BoardDocument;
  camera: StudioCameraState;
  hover: HoverTarget;
  route: BoardOp[];
  markers?: DiffMarker[];
  activeSide: BoardSide;
}
type Context = CanvasRenderingContext2D;
type Project = (p: Point2D) => Point2D;
interface Paint {
  ctx: Context;
  project: Project;
}
interface Surface extends Paint, BoardInputs {
  scale?: number;
  opts: StudioOptions;
  side: BoardSide;
}
interface RenderRig {
  perspective: PerspectiveCamera;
  ortho: OrthographicCamera;
  raycaster: Raycaster;
  pointer: Vector2;
}
type SheetName = BoardSide | "shadow";
type Sheets = Partial<Record<SheetName, Plane>>;

const sky = "#1f7ae0";
const orange = "#ff5500";
const DARK_SHADOW_OPACITY = 176 / 255;
const LIGHT_SHADOW_OPACITY = 64 / 255;

function background(opts: StudioOptions) {
  return opts.darkStudio ? "#141413" : "#efeee9";
}
function path({ ctx, project }: Paint, points: Point2D[]) {
  const [first] = points;
  if (!first) {
    return;
  }
  const a = project(first);
  ctx.moveTo(a.x, a.y);
  for (const p of points) {
    const b = project(p);
    ctx.lineTo(b.x, b.y);
  }
}
function fill(p: Paint, rings: Point2D[][], color: string) {
  const { ctx } = p;
  ctx.beginPath();
  for (const ring of rings) {
    path(p, ring);
    ctx.closePath();
  }
  ctx.fillStyle = color;
  ctx.fill("evenodd");
}
function trace(p: Paint, points: Point2D[], width: number, color: string) {
  const { ctx } = p;
  ctx.beginPath();
  path(p, points);
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.stroke();
}
function face(side: BoardSide) {
  return side === "top" ? "F.Cu" : "B.Cu";
}
function routePalette(side: BoardSide, opts: StudioOptions, tinted: boolean) {
  if (tinted) {
    return { track: "#ffffff", zone: "#ffffff59" };
  }
  if (opts.photoMode) {
    return { track: "#ffffff21", zone: "#ffffff0d" };
  }
  const color = sideColor(side);
  return { track: color, zone: `${color}59` };
}
function stroke(s: Surface, points: Point2D[], width: number, color: string) {
  if (s.scale) {
    trace(s, points, width * s.scale, color);
  } else {
    fill(s, fromPaths64(strokePaths([points], width)), color);
  }
}
function routes(s: Surface, tinted: boolean) {
  const { doc, side, opts } = s;
  const layer = face(side);
  const { track, zone: zoneColor } = routePalette(side, opts, tinted);
  for (const zone of doc.routes.zones.toSorted((a, b) => a.priority - b.priority)) {
    if (zone.layer === layer) {
      fill(s, zone.filledPolygons ?? [zone.outline], zoneColor);
    }
  }
  for (const t of doc.routes.tracks) {
    if (t.layer === layer) {
      stroke(s, trackPoints(t), t.widthMm, track);
    }
  }
}
function sideColor(side: BoardSide) {
  return side === "top" ? "#d97042" : "#458cdf";
}
function disk(s: Surface, point: Point2D, diameter: number, color: string) {
  if (!s.scale) {
    fill(s, [circlePolygon(point, diameter / 2)], color);
    return;
  }
  const { ctx } = s;
  const { x, y } = s.project(point);
  ctx.beginPath();
  ctx.arc(x, y, (diameter * s.scale) / 2, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}
function land(s: Surface, pad: Pad, metal: string) {
  if (pad.shape === "circle") {
    disk(s, pad, Math.min(pad.widthMm, pad.heightMm), metal);
  } else {
    fill(s, [padPolygon(pad)], metal);
  }
}
function lands(s: Surface) {
  const { doc, pads, side } = s;
  const metal = metalColor(doc.stackup);
  for (const pad of pads) {
    if (pad.mount === "tht" || (pad.mount === "smd" && pad.layers.includes(face(side)))) {
      land(s, pad, metal);
    }
  }
  for (const v of doc.routes.vias) {
    disk(s, v, v.diameterMm, metal);
  }
  mountingLands(s, metal);
}
function mountingLands(s: Surface, metal: string) {
  const { doc } = s;
  for (const h of doc.board.mountingHoles) {
    if (h.plated && h.padMm) {
      disk(s, h, h.padMm, metal);
    }
  }
  for (const { start, end, widthMm } of slotLands(doc.board.slots)) {
    stroke(s, [start, end], widthMm, metal);
  }
}
function artColor(s: Surface, id: string) {
  const recipe = s.doc.art.find((a) => a.id === id)?.finishRecipe;
  if (recipe === "light-window") {
    return s.opts.backlight ? "#ffdb78b0" : "#dcc79560";
  }
  if (recipe === "enig-gold") {
    return "#d9a938";
  }
  return recipe === "raised-mask" ? "#ffffff14" : maskColors[s.doc.stackup.maskColor];
}
function graphics(s: Surface) {
  const silk = s.side === "top" ? "F.SilkS" : "B.SilkS";
  const ink = silkColors[s.doc.stackup.silkColor];
  for (const l of s.art) {
    if (l.layer === face(s.side)) {
      fill(s, l.polygons, artColor(s, l.sourceArtId));
    }
    if (l.layer === silk) {
      fill(s, l.polygons, l.polarity === "dark" ? ink : maskColors[s.doc.stackup.maskColor]);
    }
  }
  for (const c of s.doc.components) {
    fill(s, silkPaths(s.doc, c, silk), ink);
  }
}
function padHole(s: Surface, pad: Pad) {
  if (!pad.drillMm || pad.mount === "smd") {
    return;
  }
  if ((pad.slotLengthMm ?? 0) <= pad.drillMm) {
    disk(s, pad, pad.drillMm, "#000");
    return;
  }
  const { diameter, start, end } = padDrill(pad);
  stroke(s, [start, end], diameter, "#000");
}
function surface(s: Surface, mask: boolean) {
  const { ctx, doc } = s;
  ctx.save();
  clipOutline(s);
  if (mask) {
    fill(s, [sampleContour(doc.board.outline)], maskColors[doc.stackup.maskColor]);
  }
  routes(s, !mask && !s.opts.editing);
  if (mask || s.opts.editing) {
    lands(s);
    graphics(s);
  } else {
    revealFinish(s);
  }
  eraseHoles(s);
  ctx.restore();
}
function revealFinish(s: Surface) {
  const { ctx, doc, art, side } = s;
  for (const layer of art) {
    if (layer.layer === face(side)) {
      const recipe = doc.art.find((a) => a.id === layer.sourceArtId)?.finishRecipe;
      const reveal = layer.polarity === "clear" || recipe === "enig-gold";
      ctx.globalCompositeOperation = reveal ? "destination-out" : "source-over";
      fill(s, layer.polygons, reveal ? "#000" : artColor(s, layer.sourceArtId));
    }
  }
  ctx.globalCompositeOperation = "destination-out";
  lands(s);
}
function clipOutline(s: Surface) {
  const { ctx, doc } = s;
  ctx.beginPath();
  path(s, sampleContour(doc.board.outline));
  ctx.clip();
}
function eraseHoles(s: Surface) {
  const { ctx, doc, pads, art } = s;
  ctx.globalCompositeOperation = "destination-out";
  for (const ring of boardVoids(doc, art)) {
    fill(s, [ring], "#000");
  }
  for (const pad of pads) {
    padHole(s, pad);
  }
  for (const via of doc.routes.vias) {
    disk(s, via, via.drillMm, "#000");
  }
}
function textureContext(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Missing texture canvas");
  }
  return ctx;
}
function newSheetTexture(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 8;
  map.addEventListener("dispose", () => {
    canvas.width = 0;
    canvas.height = 0;
  });
  return { map, ctx: textureContext(canvas) };
}
function sheetTexture(map: Texture | null | undefined, width: number, height: number) {
  if (!(map instanceof CanvasTexture) || map.image.width !== width || map.image.height !== height) {
    map?.dispose();
    return newSheetTexture(width, height);
  }
  const ctx = textureContext(map.image);
  ctx.resetTransform();
  ctx.clearRect(0, 0, width, height);
  map.needsUpdate = true;
  return { map, ctx };
}
function sheet(doc: BoardDocument, sheets: Sheets, name: SheetName, scale: number, margin = 0) {
  const { minX, minY, maxX, maxY } = contourBBox(doc.board.outline);
  const width = maxX - minX + 2 * margin;
  const height = maxY - minY + 2 * margin;
  const density = Math.min(scale, 2048 / Math.max(width, height));
  const { map, ctx } = sheetTexture(
    sheets[name]?.material.map,
    Math.ceil(width * density),
    Math.ceil(height * density),
  );
  ctx.scale(ctx.canvas.width / width, -ctx.canvas.height / height);
  ctx.translate(margin - minX, -maxY - margin);
  return { ctx, map, width, height, x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}
function plane(sheetData: ReturnType<typeof sheet>, z: number, side: BoardSide) {
  const { map } = sheetData;
  const material = new MeshBasicMaterial({
    map,
    transparent: true,
    depthWrite: false,
    side: side === "top" ? FrontSide : BackSide,
  });
  const mesh = new Mesh(new PlaneGeometry(), material);
  placePlane(mesh, sheetData, z);
  return mesh;
}
type Plane = Mesh<PlaneGeometry, MeshBasicMaterial>;
function placePlane(mesh: Plane, data: ReturnType<typeof sheet>, z: number) {
  mesh.material.map = data.map;
  mesh.scale.set(data.width, data.height, 1);
  mesh.position.set(data.x, data.y, z);
}
function identity(p: Point2D) {
  return p;
}
type Changes = ReturnType<typeof boardChanges>;
function paintFace(studio: StudioScene, inputs: BoardInputs, opts: StudioOptions, side: BoardSide) {
  const { doc } = inputs;
  const gap = doc.stackup.copperOz * 0.035 + 0.016;
  const z = side === "top" ? doc.stackup.thicknessMm + gap : -gap;
  const data = sheet(doc, studio.faces, side, opts.editing ? 24 : 48);
  surface({ ...inputs, side, opts, ctx: data.ctx, project: identity, scale: 1 }, false);
  const existing = studio.faces[side];
  if (existing) {
    placePlane(existing, data, z);
  } else {
    const mesh = plane(data, z, side);
    mesh.name = `Surface_${side}`;
    studio.scene.add(mesh);
    studio.faces[side] = mesh;
  }
}
function skins(studio: StudioScene, inputs: BoardInputs, opts: StudioOptions, changes: Changes) {
  for (const side of ["top", "bottom"] as const) {
    const dirty = changes?.[side];
    if (!dirty || dirty.routes || dirty.pads || (opts.editing && dirty.silk)) {
      paintFace(studio, inputs, opts, side);
    }
  }
}
function paintShadow(doc: BoardDocument, ctx: Context) {
  ctx.filter = "blur(9px)";
  ctx.translate(0.35, -0.65);
  fill({ ctx, project: identity }, [sampleContour(doc.board.outline)], "#ffffff");
}
function shadow(studio: StudioScene, doc: BoardDocument) {
  const data = sheet(doc, studio.faces, "shadow", 6, 6);
  paintShadow(doc, data.ctx);
  if (studio.faces.shadow) {
    placePlane(studio.faces.shadow, data, -0.35);
    return;
  }
  const mesh = plane(data, -0.35, "top");
  mesh.name = "Studio_Shadow";
  mesh.material.side = DoubleSide;
  mesh.renderOrder = -1;
  studio.faces.shadow = mesh;
  studio.scene.add(mesh);
}
function studioGrid(doc: BoardDocument) {
  const { minX, maxX, minY, maxY } = contourBBox(doc.board.outline);
  const pitch = 2 * 10 ** Math.floor(Math.log10(Math.max(maxX - minX, maxY - minY) / 20));
  const grid = new GridHelper(600 * pitch, 600, 0x95_95_90, 0x95_95_90);
  grid.name = "Studio_Grid";
  grid.rotation.x = Math.PI / 2;
  grid.position.set(
    Math.round((minX + maxX) / 2 / pitch) * pitch,
    Math.round((minY + maxY) / 2 / pitch) * pitch,
    -0.5,
  );
  grid.material.transparent = true;
  grid.material.depthWrite = false;
  grid.renderOrder = -2;
  return grid;
}
function draftAssembly(doc: BoardDocument) {
  const footprints = Object.fromEntries(
    Object.entries(doc.footprints).map(([id, f]) => [id, { ...f, pads: [], graphics: [] }]),
  );
  return { ...doc, footprints, art: [], routes: { tracks: [], zones: [], vias: [] } };
}
function studioEnvironment(renderer: WebGLRenderer) {
  const generator = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = generator.fromScene(room, 0.02);
  room.dispose();
  generator.dispose();
  return environment;
}
function directional(
  name: string,
  color: string,
  intensity: number,
  pos: [number, number, number],
) {
  const light = new DirectionalLight(color, intensity);
  light.name = name;
  light.position.set(pos[0], pos[1], pos[2]);
  return light;
}
function lightStudio(scene: Scene) {
  const ambient = new AmbientLight("#ffffff", 0.48);
  ambient.name = "Studio_Ambient";
  scene.add(
    ambient,
    directional("Studio_Key", "#fff5e7", 1.85, [-4, -6, 9]),
    directional("Studio_Fill", "#eff5ff", 1.9, [4, 5, -8]),
    directional("Studio_Rim", "#d0e7ff", 0.9, [6, 3, 2]),
    directional("Studio_Backlight", "#ffe394", 0, [0, 0, -8]),
  );
}
function setLight(scene: Scene, name: string, intensity: number) {
  const light = scene.getObjectByName(name);
  if (light instanceof Light) {
    light.intensity = intensity;
  }
}
const LIGHT_PROFILES = {
  standard: { ambient: 0.48, key: 1.85, fill: 1.9, rimScale: 1, envScale: 1 },
  photo: { ambient: 0.36, key: 2.15, fill: 1.65, rimScale: 1.15, envScale: 1.2 },
};
function updateStudioLights(scene: Scene, opts: StudioOptions) {
  const profile = opts.photoMode ? LIGHT_PROFILES.photo : LIGHT_PROFILES.standard;
  const dark = Boolean(opts.darkStudio);
  setLight(scene, "Studio_Ambient", profile.ambient);
  setLight(scene, "Studio_Key", profile.key);
  setLight(scene, "Studio_Fill", profile.fill);
  setLight(scene, "Studio_Rim", (dark ? 1.25 : 0.9) * profile.rimScale);
  setLight(scene, "Studio_Backlight", opts.backlight ? 1.1 : 0);
  scene.environmentIntensity = (dark ? 0.56 : 0.65) * profile.envScale;
}
function setGroupVisible(scene: Scene, name: string, visible: boolean) {
  const group = scene.getObjectByName(name);
  if (group) {
    group.visible = visible;
  }
}
function updateStudioSurfaces(scene: Scene, opts: StudioOptions) {
  const pane = scene.getObjectByName("light-window");
  if (pane instanceof Mesh && pane.material instanceof MeshStandardMaterial) {
    pane.material.emissiveIntensity = opts.backlight ? 1.8 : 0;
    pane.material.opacity = opts.backlight ? 0.93 : 0.63;
  }
  const partsVisible = opts.showParts !== false;
  setGroupVisible(scene, "Cutout_Tools", Boolean(opts.showCutoutTools));
  setGroupVisible(scene, "Components_Top", partsVisible);
  setGroupVisible(scene, "Components_Bottom", partsVisible);
  updateSkinTint(scene, opts);
}
function updateSkinTint(scene: Scene, opts: StudioOptions) {
  for (const side of ["top", "bottom"] as const) {
    const mesh = scene.getObjectByName(`Surface_${side}`);
    if (mesh instanceof Mesh && mesh.material instanceof MeshBasicMaterial) {
      const neutral = Boolean(opts.editing || opts.photoMode);
      mesh.material.color.set(neutral ? "#ffffff" : sideColor(side));
      mesh.material.opacity = !opts.editing && opts.photoMode ? 0.13 : 1;
    }
  }
}
function updateStudioBackdrop(scene: Scene, opts: StudioOptions) {
  const bg = background(opts);
  if (scene.background instanceof Color) {
    scene.background.set(bg);
  } else {
    scene.background = new Color(bg);
  }
  const grid = scene.getObjectByName("Studio_Grid");
  if (grid instanceof GridHelper) {
    grid.visible = !opts.photoMode;
    grid.material.opacity = opts.darkStudio ? 0.12 : 0.19;
  }
  const drop = scene.getObjectByName("Studio_Shadow");
  if (drop instanceof Mesh && drop.material instanceof MeshBasicMaterial) {
    drop.material.color.set(opts.darkStudio ? "#000000" : "#302817");
    drop.material.opacity = opts.darkStudio ? DARK_SHADOW_OPACITY : LIGHT_SHADOW_OPACITY;
  }
}
export function updateStudioFloor(scene: Scene, doc: BoardDocument, activeSide: BoardSide) {
  const bottom = activeSide === "bottom";
  const grid = scene.getObjectByName("Studio_Grid");
  if (grid) {
    grid.position.z = bottom ? doc.stackup.thicknessMm + 0.5 : -0.5;
  }
  const drop = scene.getObjectByName("Studio_Shadow");
  if (drop) {
    drop.position.z = bottom ? doc.stackup.thicknessMm + 0.35 : -0.35;
  }
}
export function updateStudioView(scene: Scene, doc: BoardDocument, opts: StudioOptions = {}) {
  updateStudioFloor(scene, doc, opts.activeSide ?? "top");
  updateStudioBackdrop(scene, opts);
  updateStudioLights(scene, opts);
  updateStudioSurfaces(scene, opts);
}
interface StudioScene {
  scene: Scene;
  grid?: GridHelper;
  faces: Sheets;
  board?: ReturnType<typeof buildBoard3D>;
  inputs?: BoardInputs;
}
function createStudioScene(): StudioScene {
  const scene = new Scene();
  lightStudio(scene);
  return { scene, faces: {} };
}
export function buildStudioScene(doc: BoardDocument, opts: StudioOptions = {}) {
  const studio = createStudioScene();
  populateScene(studio, doc, opts);
  return studio.scene;
}
function updateFloor(studio: StudioScene, doc: BoardDocument) {
  const previous = studio.inputs?.doc.board.outline;
  if (sameGeometry(previous, doc.board.outline)) {
    return;
  }
  if (!previous || !sameGeometry(contourBBox(previous), contourBBox(doc.board.outline))) {
    studio.grid?.removeFromParent();
    studio.grid?.dispose();
    studio.grid = studioGrid(doc);
    studio.scene.add(studio.grid);
  }
  if (typeof document !== "undefined") {
    shadow(studio, doc);
  }
}
function replaceBoard(studio: StudioScene, inputs: BoardInputs, opts: StudioOptions) {
  if (studio.board) {
    studio.board.group.removeFromParent();
    disposeSceneGroup(studio.board.group);
  }
  studio.board = buildBoard3D(inputs.doc, {
    backlight: opts.backlight,
    includeCutoutTools: true,
    detail: "detailed",
    art: inputs.art,
    pads: inputs.pads,
  });
  studio.scene.add(studio.board.group);
}
function syncBoard(
  studio: StudioScene,
  inputs: BoardInputs,
  opts: StudioOptions,
  changes: Changes,
) {
  if (!studio.board || !changes) {
    const assembly = opts.editing ? { doc: draftAssembly(inputs.doc), art: [], pads: [] } : inputs;
    replaceBoard(studio, assembly, opts);
  } else if (opts.editing) {
    moveParts(studio.board.group, inputs.doc);
  } else {
    disposeSceneGroup(updateBoard3D(studio.board, inputs, changes));
  }
}
function populateScene(studio: StudioScene, doc: BoardDocument, opts: StudioOptions, prev?: Frame) {
  const inputs = { doc, art: canvasArt(doc), pads: doc.components.flatMap((c) => padsOf(doc, c)) };
  const changes =
    studio.inputs && prev?.editing === opts.editing
      ? boardChanges(studio.inputs, inputs)
      : undefined;
  updateFloor(studio, doc);
  syncBoard(studio, inputs, opts, changes);
  if (typeof document !== "undefined") {
    skins(studio, inputs, opts, changes);
  }
  studio.inputs = inputs;
  updateStudioView(studio.scene, doc, opts);
}
function freeMaterial(material: Material) {
  if (material instanceof MeshBasicMaterial) {
    material.map?.dispose();
  }
  material.dispose();
}
function collectObjectResources(
  o: Object3D,
  geometries: Set<BufferGeometry>,
  materials: Set<Material>,
) {
  if (o instanceof Mesh || o instanceof Line) {
    geometries.add(o.geometry);
    const list: Material[] = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of list) {
      materials.add(m);
    }
    if (o instanceof InstancedMesh) {
      o.dispose();
    }
  }
}
export function disposeSceneGroup(root: Object3D) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  root.traverse((o) => collectObjectResources(o, geometries, materials));
  for (const g of geometries) {
    g.dispose();
  }
  for (const m of materials) {
    freeMaterial(m);
  }
  root.clear();
}

function rigCamera(rig: RenderRig, s: StudioCameraState) {
  return syncThreeCamera(flatView(s) ? rig.ortho : rig.perspective, s);
}
function drawing(ctx: Context, frame: Frame, rig: RenderRig): Paint {
  const { camera, doc, activeSide } = frame;
  const cam = rigCamera(rig, camera);
  const z = activeSide === "top" ? doc.stackup.thicknessMm : 0;
  return { ctx, project: (p) => boardToScreenPoint(camera, { x: p.x, y: p.y, z }, cam) };
}
function padRings(p: Paint, f: Frame) {
  const { hover } = f;
  if (hover.kind === "pad") {
    drawRings(p, f, hover);
  }
}
function connected(item: PickItem, hover: Extract<HoverTarget, { kind: "pad" }>) {
  return (
    hover.netId &&
    item.netId === hover.netId &&
    (item.center?.x !== hover.x || item.center.y !== hover.y)
  );
}
function drawRings(p: Paint, f: Frame, hover: Extract<HoverTarget, { kind: "pad" }>) {
  for (const item of boardIndex(f.doc).items) {
    if (item.kind === "pad" && item.center && connected(item, hover)) {
      const { minX, minY, maxX, maxY } = item.bounds;
      const r = Math.max(maxX - minX, maxY - minY) / 2 + 0.18;
      const ring = circlePolygon(item.center, r, 0.01);
      trace(p, [...ring, ring[0] ?? item.center], 1.5, sky);
    }
  }
}
function ribbon(p: Paint, f: Frame, op: BoardOp) {
  if (op.op === "add-track") {
    const { start, end, widthMm, netId, layer } = op.track;
    const points = [start, end];
    const scale = f.camera.orthoZoom;
    trace(p, points, (widthMm + 2 * clearance(f.doc, netId)) * scale, "#ff9b4050");
    trace(p, points, Math.max(1.5, widthMm * scale), layer === "B.Cu" ? sky : orange);
  }
  if (op.op === "add-via") {
    fill(
      p,
      [circlePolygon(op.via, op.via.diameterMm / 2), circlePolygon(op.via, op.via.drillMm / 2)],
      "#ffba40",
    );
  }
}
function changeOutline(p: Paint, marker: DiffMarker) {
  const { ctx } = p;
  ctx.beginPath();
  for (const ring of marker.paths) {
    path(p, ring);
    ctx.closePath();
  }
  ctx.setLineDash(marker.symbol === "−" ? [5, 3] : []);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = "#14141399";
  ctx.stroke();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = marker.color;
  ctx.stroke();
}
function changeSymbol({ ctx, project }: Paint, marker: DiffMarker) {
  const { minX, minY, maxX, maxY } = marker.bounds;
  const a = project({ x: minX, y: maxY });
  const b = project({ x: maxX, y: minY });
  if (Math.hypot(a.x - b.x, a.y - b.y) < 30) {
    return;
  }
  ctx.beginPath();
  ctx.arc(a.x, a.y, 7, 0, Math.PI * 2);
  ctx.fillStyle = "#141413";
  ctx.fill();
  ctx.fillStyle = marker.color;
  ctx.fillText(marker.symbol, a.x, a.y);
}
function changes(p: Paint, markers: DiffMarker[]) {
  const { ctx } = p;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.font = uiFont("bold 13px");
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const marker of markers) {
    changeOutline(p, marker);
    changeSymbol(p, marker);
  }
  ctx.restore();
}
function marks(p: Paint, f: Frame) {
  if (f.markers) {
    changes(p, f.markers);
  }
  padRings(p, f);
  for (const op of f.route) {
    ribbon(p, f, op);
  }
}
function drawGrid(p: Paint, camera: StudioCameraState) {
  const r = Math.hypot(camera.widthPx, camera.heightPx) / camera.orthoZoom;
  const step = 10 ** Math.floor(Math.log10(r / 20));
  const x = Math.floor(camera.targetX / step) * step;
  const y = Math.floor(camera.targetY / step) * step;
  for (let i = -r + (r % step); i <= r; i += step) {
    trace(
      p,
      [
        { x: x + i, y: y - r },
        { x: x + i, y: y + r },
      ],
      0.6,
      "#88888840",
    );
    trace(
      p,
      [
        { x: x - r, y: y + i },
        { x: x + r, y: y + i },
      ],
      0.6,
      "#88888840",
    );
  }
}
function fallback(p: Paint, f: Frame) {
  const { doc, camera } = f;
  const { ctx } = p;
  drawGrid(p, camera);
  ctx.shadowColor = "#0003";
  ctx.shadowBlur = 12;
  fill(p, [sampleContour(doc.board.outline)], maskColors[doc.stackup.maskColor]);
  ctx.shadowBlur = 0;
  surface(
    {
      ...p,
      scale: flatView(camera) ? camera.orthoZoom : undefined,
      doc,
      opts: f,
      side: f.activeSide,
      art: canvasArt(doc),
      pads: doc.components.flatMap((c) => padsOf(doc, c)),
    },
    true,
  );
}
export function sceneNeedsRebuild(a: Frame | undefined, b: Frame) {
  return !(a?.doc === b.doc && a.editing === b.editing);
}
const VIEW_KEYS = [
  "activeSide",
  "darkStudio",
  "photoMode",
  "backlight",
  "showCutoutTools",
  "showParts",
] as const;
function viewModeChanged(a: Frame | undefined, b: Frame) {
  return VIEW_KEYS.some((key) => a?.[key] !== b[key]);
}
function renderBoard(
  renderer: WebGLRenderer | null,
  scene: Scene | undefined,
  cam: StudioCameraState,
  ratio: number,
  rig: RenderRig,
) {
  if (!renderer || !scene) {
    return;
  }
  const canvas = renderer.domElement;
  if (
    canvas.width !== Math.floor(cam.widthPx * ratio) ||
    canvas.height !== Math.floor(cam.heightPx * ratio)
  ) {
    renderer.setPixelRatio(ratio);
    renderer.setSize(cam.widthPx, cam.heightPx, false);
  }
  renderer.render(scene, rigCamera(rig, cam));
}
function bodyUnderPointer(
  scene: Scene,
  rig: RenderRig,
  doc: BoardDocument,
  camera: StudioCameraState,
  activeSide: BoardSide,
  pos: Point2D,
): HoverTarget | undefined {
  const group = scene.getObjectByName(
    activeSide === "top" ? "Components_Top" : "Components_Bottom",
  );
  if (!group || !group.visible || !group.children.length) {
    return undefined;
  }
  rig.pointer.set((2 * pos.x) / camera.widthPx - 1, 1 - (2 * pos.y) / camera.heightPx);
  rig.raycaster.setFromCamera(rig.pointer, rigCamera(rig, camera));
  const [hit] = rig.raycaster.intersectObjects(group.children);
  return hitComponent(doc, hit?.object.parent ?? null);
}
function hitComponent(doc: BoardDocument, parent: Object3D | null): HoverTarget | undefined {
  if (!parent) {
    return undefined;
  }
  const rawId = parent.userData["componentId"];
  if (typeof rawId === "string" && rawId) {
    return { kind: "component", id: rawId, ref: parent.name };
  }
  const part = doc.components.find((c) => c.ref === parent.name);
  return part ? { kind: "component", id: part.id, ref: part.ref } : undefined;
}
function syncScene(state: RendererState, next: Frame) {
  const { studio, previous } = state;
  if (!studio) {
    return false;
  }
  if (sceneNeedsRebuild(previous, next)) {
    populateScene(studio, next.doc, next, previous);
    return true;
  }
  if (viewModeChanged(previous, next)) {
    updateStudioView(studio.scene, next.doc, next);
    return true;
  }
  return false;
}
function hasOverlayContent(f: Frame, noGl: boolean) {
  return noGl || Boolean(f.markers?.length) || f.hover.kind === "pad" || f.route.length > 0;
}
function createRig(): RenderRig {
  return {
    perspective: new PerspectiveCamera(),
    ortho: new OrthographicCamera(),
    raycaster: new Raycaster(),
    pointer: new Vector2(),
  };
}
interface RendererState {
  renderer: WebGLRenderer | null;
  environment: ReturnType<typeof studioEnvironment> | null;
  ctx: Context;
  rig: RenderRig;
  studio?: StudioScene;
  previous?: Frame;
  overlayDirty: boolean;
}
function shouldRenderBoard(state: RendererState, f: Frame, dirty: boolean, forceRender: boolean) {
  return forceRender || dirty || state.previous?.camera !== f.camera;
}
function drawFrame(state: RendererState, f: Frame, forceRender = false) {
  const ratio = Math.min(3, globalThis.devicePixelRatio || 1);
  const dirty = syncScene(state, f);
  if (shouldRenderBoard(state, f, dirty, forceRender)) {
    renderBoard(state.renderer, state.studio?.scene, f.camera, ratio, state.rig);
  }
  state.overlayDirty = drawOverlay(
    state.ctx,
    f,
    ratio,
    !state.renderer,
    state.rig,
    state.overlayDirty,
  );
  state.previous = f;
}
function pickBody(
  state: RendererState,
  pos: Point2D,
  camera?: StudioCameraState,
  activeSide?: BoardSide,
) {
  const { studio, previous, rig } = state;
  const scene = studio?.scene;
  if (!scene || !previous) {
    return undefined;
  }
  return bodyUnderPointer(
    scene,
    rig,
    previous.doc,
    camera ?? previous.camera,
    activeSide ?? previous.activeSide,
    pos,
  );
}
function disposeRenderer(state: RendererState) {
  if (state.studio) {
    disposeSceneGroup(state.studio.scene);
    state.studio = undefined;
  }
  state.previous = undefined;
  state.environment?.dispose();
  state.renderer?.dispose();
}
export function studioRenderer(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement) {
  const context = canvas.getContext("webgl2", { antialias: true });
  const renderer = context ? new WebGLRenderer({ canvas, context, antialias: true }) : null;
  const environment = renderer ? studioEnvironment(renderer) : null;
  const studio = renderer ? createStudioScene() : undefined;
  if (studio && environment) {
    studio.scene.environment = environment.texture;
  }
  const state: RendererState = {
    renderer,
    environment,
    studio,
    ctx: textureContext(overlay),
    rig: createRig(),
    overlayDirty: true,
  };
  return {
    body(pos: Point2D, camera?: StudioCameraState, activeSide?: BoardSide) {
      return pickBody(state, pos, camera, activeSide);
    },
    draw(f: Frame, forceRender = false) {
      drawFrame(state, f, forceRender);
    },
    dispose() {
      disposeRenderer(state);
      canvas.width = 0;
      canvas.height = 0;
      overlay.width = 0;
      overlay.height = 0;
    },
  };
}
function resizeOverlay(ctx: Context, widthPx: number, heightPx: number, ratio: number) {
  const w = Math.round(widthPx * ratio);
  const h = Math.round(heightPx * ratio);
  if (ctx.canvas.width === w && ctx.canvas.height === h) {
    return false;
  }
  ctx.canvas.width = w;
  ctx.canvas.height = h;
  return true;
}
function paintOverlay(ctx: Context, f: Frame, noGl: boolean, rig: RenderRig) {
  const p = drawing(ctx, f, rig);
  if (noGl) {
    fallback(p, f);
  }
  marks(p, f);
}
function drawOverlay(
  ctx: Context,
  f: Frame,
  ratio: number,
  noGl: boolean,
  rig: RenderRig,
  wasDirty: boolean,
) {
  const { widthPx, heightPx } = f.camera;
  const resized = resizeOverlay(ctx, widthPx, heightPx, ratio);
  const active = hasOverlayContent(f, noGl);
  if (!active && !wasDirty && !resized) {
    return false;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, widthPx, heightPx);
  if (active) {
    paintOverlay(ctx, f, noGl, rig);
  }
  return active;
}
