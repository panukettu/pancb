import {
  type Camera,
  Euler,
  MathUtils,
  OrthographicCamera,
  PerspectiveCamera,
  Quaternion,
  Vector3,
} from "three";

import { contourBBox } from "../../shared/model/geometry.ts";
import { localToBoard } from "../../shared/model/units.ts";
import type { BBox2D, BoardDocument, BoardSide, Point2D } from "../../types.ts";
import { boxCorners } from "../canvas2d/spatial.ts";
import type { CameraPreset } from "./types.ts";

interface CameraFrame {
  widthPx: number;
  heightPx: number;
  insetLeft?: number;
  insetRight?: number;
  insetBottom?: number;
}
export interface StudioCameraState extends CameraFrame {
  targetX: number;
  targetY: number;
  targetZ: number;
  yawDeg: number;
  pitchDeg: number;
  distance: number;
  orthoZoom: number;
}
export interface Point3D extends Point2D {
  z: number;
}
export const PRESET_CAMERAS = {
  top: { pitchDeg: 0, yawDeg: 0 },
  bottom: { pitchDeg: 180, yawDeg: 0 },
  iso: { pitchDeg: 46, yawDeg: -32 },
  front: { pitchDeg: 78, yawDeg: 0 },
};

function fittedSpan(pixels: number, inset: number) {
  return MathUtils.clamp(pixels - 2 * inset, pixels * 0.6, pixels * 0.79);
}
function assemblySpan(doc: BoardDocument, box: BBox2D) {
  const x = box.minX + box.maxX;
  const y = box.minY + box.maxY;
  let width = box.maxX - box.minX;
  let height = box.maxY - box.minY;
  for (const part of doc.components) {
    const courtyard = doc.footprints[part.footprintId]?.courtyard;
    for (const point of courtyard ? boxCorners(courtyard) : []) {
      const p = localToBoard(point, part);
      width = Math.max(width, Math.abs(2 * p.x - x));
      height = Math.max(height, Math.abs(2 * p.y - y));
    }
  }
  return { width, height };
}
function fittedZoom(doc: BoardDocument, box: BBox2D, widthPx: number, heightPx: number) {
  const { width, height } = assemblySpan(doc, box);
  return Math.min(
    fittedSpan(widthPx, 156) / (box.maxX - box.minX),
    fittedSpan(heightPx, 112) / (box.maxY - box.minY),
    fittedSpan(widthPx, 118) / width,
    fittedSpan(heightPx, 85) / height,
  );
}
function isoZoom(box: BBox2D, width: number, height: number) {
  const { minX, maxX, minY, maxY } = box;
  const { yawDeg } = PRESET_CAMERAS.iso;
  const w = maxX - minX;
  const h = maxY - minY;
  const yaw = Math.abs(MathUtils.degToRad(yawDeg));
  const spanX = w * Math.cos(yaw) + h * Math.sin(yaw);
  const spanY = h * Math.cos(yaw) + w * Math.sin(yaw);
  return 0.7 * Math.min(width / spanX, height / spanY);
}
function frame(widthPx: number, heightPx: number, open?: boolean): CameraFrame {
  const insetBottom = open === false ? Math.min(104, heightPx * 0.2) : 0;
  const insetRight = open ? Math.min(352, widthPx * 0.52) : 0;
  return { widthPx, heightPx, insetLeft: 0, insetRight, insetBottom };
}
function frameZoom(doc: BoardDocument, box: BBox2D, view: CameraFrame, iso: boolean) {
  const width = view.widthPx - (view.insetRight ?? 0);
  const height = view.heightPx - (view.insetBottom ?? 0);
  return iso ? isoZoom(box, width, height) : fittedZoom(doc, box, width, height);
}
export function resizeStudioCamera(
  doc: BoardDocument,
  camera: StudioCameraState,
  widthPx: number,
  heightPx: number,
  panOpen?: boolean,
): StudioCameraState {
  const box = contourBBox(doc.board.outline);
  const next = frame(widthPx, heightPx, panOpen);
  const iso = !flatView(camera);
  const relativeZoom = camera.orthoZoom / frameZoom(doc, box, camera, iso);
  return { ...camera, ...next, orthoZoom: relativeZoom * frameZoom(doc, box, next, iso) };
}
export function fitStudioCamera(
  doc: BoardDocument,
  widthPx: number,
  heightPx: number,
  preset: CameraPreset = "top",
  panOpen?: boolean,
): StudioCameraState {
  const box = contourBBox(doc.board.outline);
  const { minX, maxX, minY, maxY } = box;
  const { pitchDeg, yawDeg } = PRESET_CAMERAS[preset];
  const view = frame(widthPx, heightPx, panOpen);
  const orthoZoom = frameZoom(doc, box, view, preset === "iso");
  return {
    ...view,
    targetX: (minX + maxX) / 2,
    targetY: (minY + maxY) / 2,
    targetZ: doc.stackup.thicknessMm / 2,
    pitchDeg,
    yawDeg,
    orthoZoom,
    distance: (Math.max(widthPx, heightPx) * 1.25) / orthoZoom,
  };
}

const FLAT_TILT_DEG = 1.5;

function signedDegrees(degrees: number) {
  const angle = degrees % 360;
  return Math.abs(angle) <= 180 ? angle : angle - Math.sign(angle) * 360;
}
export function visibleSide({ pitchDeg }: StudioCameraState): BoardSide {
  return Math.abs(signedDegrees(pitchDeg)) > 90 ? "bottom" : "top";
}
export function surfaceZ(doc: BoardDocument, camera: StudioCameraState) {
  return visibleSide(camera) === "top" ? doc.stackup.thicknessMm : 0;
}
function tiltFromFlat({ pitchDeg }: StudioCameraState) {
  const pitch = Math.abs(signedDegrees(pitchDeg));
  return Math.min(pitch, 180 - pitch);
}
export function flatView(s: StudioCameraState) {
  return tiltFromFlat(s) < FLAT_TILT_DEG;
}
function cameraDistance(s: StudioCameraState) {
  const tilt = tiltFromFlat(s);
  if (tilt < FLAT_TILT_DEG) {
    return Math.max(100, s.distance);
  }
  return s.distance / MathUtils.clamp((tilt - FLAT_TILT_DEG) / 32, 0.01, 1);
}
const PART_REACH_MM = 50;
const SCRATCH_ORTHO = new OrthographicCamera();
const SCRATCH_PERSP = new PerspectiveCamera();
const SCRATCH_TARGET = new Vector3();
const SCRATCH_V1 = new Vector3();
const SCRATCH_V2 = new Vector3();
const SCRATCH_EULER = new Euler();
const SCRATCH_Q0 = new Quaternion();
const SCRATCH_Q1 = new Quaternion();

// Layers sit microns apart, so the near plane follows the dolly while clearing parts and an off-board target.
function nearPlane(s: StudioCameraState, d: number) {
  const reach = 2 * (s.distance + Math.abs(s.targetZ)) + PART_REACH_MM;
  return Math.max(d / 1000, d - reach);
}
function lens(cam: Camera, s: StudioCameraState, d: number) {
  const x = s.widthPx / (2 * s.orthoZoom);
  const y = s.heightPx / (2 * s.orthoZoom);
  const far = 2 * d + 2000;
  if (flatView(s)) {
    const ortho = cam instanceof OrthographicCamera ? cam : SCRATCH_ORTHO;
    Object.assign(ortho, { left: -x, right: x, top: y, bottom: -y, near: 0.01, far, zoom: 1 });
    return ortho;
  }
  const orbit = cam instanceof PerspectiveCamera ? cam : SCRATCH_PERSP;
  Object.assign(orbit, {
    fov: MathUtils.radToDeg(2 * Math.atan(y / d)),
    aspect: x / y,
    near: nearPlane(s, d),
    far,
    zoom: 1,
  });
  return orbit;
}
export function syncThreeCamera(cam: Camera, s: StudioCameraState) {
  const d = cameraDistance(s);
  const projection = lens(cam, s, d);
  const { widthPx: w, heightPx: h, insetLeft = 0, insetRight = 0, insetBottom = 0 } = s;
  projection.setViewOffset(w, h, (insetRight - insetLeft) / 2, insetBottom / 2, w, h);
  cam.projectionMatrix.copy(projection.projectionMatrix);
  cam.projectionMatrixInverse.copy(projection.projectionMatrixInverse);
  cam.rotation.set(MathUtils.degToRad(s.pitchDeg), 0, MathUtils.degToRad(s.yawDeg), "ZYX");
  cam.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
  cam.position
    .set(0, 0, d)
    .applyQuaternion(cam.quaternion)
    .add(SCRATCH_TARGET.set(s.targetX, s.targetY, s.targetZ));
  cam.updateMatrixWorld(true);
  return cam;
}
function scratchCamera(s: StudioCameraState) {
  return syncThreeCamera(flatView(s) ? SCRATCH_ORTHO : SCRATCH_PERSP, s);
}
export function studioCamera(s: StudioCameraState) {
  return syncThreeCamera(flatView(s) ? new OrthographicCamera() : new PerspectiveCamera(), s);
}

export function boardToScreenPoint(
  s: StudioCameraState,
  p: Point3D,
  cam = scratchCamera(s),
): Point2D {
  const v = SCRATCH_V1.set(p.x, p.y, p.z).project(cam);
  return { x: ((1 + v.x) * s.widthPx) / 2, y: ((1 - v.y) * s.heightPx) / 2 };
}
export function screenToBoardPlane(
  s: StudioCameraState,
  screenX: number,
  screenY: number,
  planeZ: number,
): Point2D | null {
  const camera = scratchCamera(s);
  const x = (2 * screenX) / s.widthPx - 1;
  const y = 1 - (2 * screenY) / s.heightPx;
  const near = SCRATCH_V1.set(x, y, -1).unproject(camera);
  const dir = SCRATCH_V2.set(x, y, 0).unproject(camera).sub(near).normalize();
  if (Math.abs(dir.z) < 1e-8) {
    return null;
  }
  const t = (planeZ - near.z) / dir.z;
  return t < 0 ? null : { x: near.x + t * dir.x, y: near.y + t * dir.y };
}
export function orbitCamera(
  s: StudioCameraState,
  dx: number,
  dy: number,
  degPerPx = 0.4,
): StudioCameraState {
  return {
    ...s,
    yawDeg: (s.yawDeg - dx * degPerPx) % 360,
    pitchDeg: (s.pitchDeg + dy * degPerPx) % 360,
  };
}
function orientationOf(s: StudioCameraState, out: Quaternion) {
  SCRATCH_EULER.set(MathUtils.degToRad(s.pitchDeg), 0, MathUtils.degToRad(s.yawDeg), "ZYX");
  return out.setFromEuler(SCRATCH_EULER);
}
function depthScale(s: StudioCameraState, localZ: number) {
  if (flatView(s)) {
    return 1;
  }
  const d = cameraDistance(s);
  return (d + localZ) / d;
}
export function orbitCameraAround(
  s: StudioCameraState,
  dx: number,
  dy: number,
  pivot: Point3D,
  degPerPx = 0.4,
): StudioCameraState {
  const next = orbitCamera(s, dx, dy, degPerPx);
  const local = SCRATCH_V1.set(s.targetX - pivot.x, s.targetY - pivot.y, s.targetZ - pivot.z);
  local.applyQuaternion(orientationOf(s, SCRATCH_Q0).invert());
  const s0 = depthScale(s, local.z);
  const s1 = depthScale(next, local.z);
  if (s0 > 0.05 && s1 > 0.05) {
    local.set(local.x * (s1 / s0), local.y * (s1 / s0), local.z);
  }
  local.applyQuaternion(orientationOf(next, SCRATCH_Q1));
  return {
    ...next,
    targetX: pivot.x + local.x,
    targetY: pivot.y + local.y,
    targetZ: pivot.z + local.z,
  };
}
export function panCamera(s: StudioCameraState, dx: number, dy: number): StudioCameraState {
  const { quaternion } = scratchCamera(s);
  const offset = SCRATCH_V1.set(-dx, dy, 0).applyQuaternion(quaternion).divideScalar(s.orthoZoom);
  return {
    ...s,
    targetX: s.targetX + offset.x,
    targetY: s.targetY + offset.y,
    targetZ: s.targetZ + offset.z,
  };
}
function panScreenAt(s: StudioCameraState, dx: number, dy: number, pivot: Point3D) {
  const q = orientationOf(s, SCRATCH_Q0);
  const inv = SCRATCH_Q1.copy(q).invert();
  const local = SCRATCH_V1.set(s.targetX - pivot.x, s.targetY - pivot.y, s.targetZ - pivot.z);
  local.applyQuaternion(inv);
  const scale = MathUtils.clamp(depthScale(s, local.z), 0.1, 4) / s.orthoZoom;
  const delta = SCRATCH_V2.set(-dx, dy, 0).applyQuaternion(q).multiplyScalar(scale);
  return {
    ...s,
    targetX: s.targetX + delta.x,
    targetY: s.targetY + delta.y,
    targetZ: s.targetZ + delta.z,
  };
}
export function panCameraAround(
  s: StudioCameraState,
  from: Point2D,
  to: Point2D,
  pivot: Point3D,
): StudioCameraState {
  return panScreenAt(s, to.x - from.x, to.y - from.y, pivot);
}
export function focusStudioCamera(
  doc: BoardDocument,
  s: StudioCameraState,
  point: Point2D,
  dockOpen = false,
): StudioCameraState {
  const orthoZoom = Math.max(s.orthoZoom, 30);
  const distance = Math.max(40, (s.distance * s.orthoZoom) / orthoZoom);
  const insetLeft = dockOpen && s.widthPx >= 750 ? Math.min(424, s.widthPx * 0.45) : 0;
  const insetBottom = Math.max(s.insetBottom ?? 0, Math.min(136, s.heightPx * 0.22));
  return {
    ...s,
    targetX: point.x,
    targetY: point.y,
    targetZ: surfaceZ(doc, s),
    orthoZoom,
    distance,
    insetLeft,
    insetBottom,
  };
}
export function zoomCameraAtPointer(
  s: StudioCameraState,
  x: number,
  y: number,
  factor: number,
  z = s.targetZ,
): StudioCameraState {
  const orthoZoom = MathUtils.clamp(s.orthoZoom * factor, 0.02, 2000);
  const next = { ...s, orthoZoom, distance: Math.max(40, (s.distance * s.orthoZoom) / orthoZoom) };
  if (tiltFromFlat(s) > 78) {
    return next;
  }
  const before = screenToBoardPlane(s, x, y, z);
  const after = screenToBoardPlane(next, x, y, z);
  const shift = before && after ? Math.hypot(before.x - after.x, before.y - after.y) : Infinity;
  if (!before || !after || shift > Math.max(s.widthPx, s.heightPx) / orthoZoom) {
    return next;
  }
  return {
    ...next,
    targetX: s.targetX + before.x - after.x,
    targetY: s.targetY + before.y - after.y,
  };
}
function lerpInset(a: number | undefined, b: number | undefined, t: number) {
  return MathUtils.lerp(a ?? 0, b ?? 0, t);
}
export function lerpCameraState(
  a: StudioCameraState,
  b: StudioCameraState,
  t: number,
): StudioCameraState {
  if (t <= 0) {
    return a;
  }
  if (t >= 1) {
    return b;
  }
  return {
    ...b,
    yawDeg: a.yawDeg + signedDegrees(b.yawDeg - a.yawDeg) * t,
    pitchDeg: a.pitchDeg + signedDegrees(b.pitchDeg - a.pitchDeg) * t,
    distance: MathUtils.lerp(a.distance, b.distance, t),
    orthoZoom: MathUtils.lerp(a.orthoZoom, b.orthoZoom, t),
    targetX: MathUtils.lerp(a.targetX, b.targetX, t),
    targetY: MathUtils.lerp(a.targetY, b.targetY, t),
    targetZ: MathUtils.lerp(a.targetZ, b.targetZ, t),
    insetLeft: lerpInset(a.insetLeft, b.insetLeft, t),
    insetRight: lerpInset(a.insetRight, b.insetRight, t),
    insetBottom: lerpInset(a.insetBottom, b.insetBottom, t),
  };
}

export function cubeOrbit(camera: StudioCameraState, dx: number, dy: number, dragging = false) {
  return dragging || Math.hypot(dx, dy) >= 4 ? orbitCamera(camera, dx, dy) : undefined;
}

export function matchesPreset(camera: StudioCameraState, preset: CameraPreset) {
  const { pitchDeg, yawDeg } = PRESET_CAMERAS[preset];
  return (
    Math.abs(signedDegrees(camera.yawDeg - yawDeg)) < 0.1 &&
    Math.abs(signedDegrees(camera.pitchDeg - pitchDeg)) < 0.1
  );
}
