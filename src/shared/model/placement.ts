import { difference, type Paths64 } from "clipper2-ts";

import type {
  BoardDocument,
  BoardSide,
  ComponentInstance,
  ComponentSourcing,
  DeviceDefinition,
  EmbeddedFootprint,
  Keepout,
  Point2D,
  TrackSegment,
} from "../../types.ts";
import { footprintSilk, silkPadHits } from "../drc/drc.ts";
import { mechanicalRules } from "../drc/profiles.ts";
import { generateDeviceFootprint, getDevice } from "../footprints/devices.ts";
import type { FootprintParams } from "../footprints/ipc7351.ts";
import { boardAreaIndex, isInsideBoardArea } from "../routing/board-area.ts";
import {
  type ComponentPose,
  SpatialIndex,
  circle,
  copperLayers,
  drillPaths,
  netClearanceMap,
  padGeometry,
  padLayers,
  pathsBounds,
  polygon,
  rectangle,
  rule,
  stroke,
  touches,
  trackAndViaCopper,
  trackNearDrill,
} from "../routing/connectivity.ts";
import { expandCopper } from "../routing/pours.ts";
import { artObstacles } from "../routing/router.ts";
import { contourBBox, holeDiameter, slotLands } from "./geometry.ts";
import { localToBoard, nmToPoint, pointToNm } from "./units.ts";

const STEP_MM = 2.54;
function* spiral(doc: BoardDocument) {
  const { minX, minY, maxX, maxY } = contourBBox(doc.board.outline);
  const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  const limit = Math.ceil(Math.max(maxX - minX, maxY - minY) / (2 * STEP_MM));
  let [x, y] = [0, 0];
  let [dx, dy] = [1, 0];
  for (let i = 0; i < (2 * limit + 1) ** 2; i += 1) {
    yield { x: center.x + x * STEP_MM, y: center.y + y * STEP_MM };
    x += dx;
    y += dy;
    if (x === y || (x < 0 && x === -y) || (x > 0 && x === 1 - y)) {
      [dx, dy] = [-dy, dx];
    }
  }
}

function courtyard(footprint: EmbeddedFootprint, pose: ComponentPose): Paths64 {
  const { minX, minY, maxX, maxY } = footprint.courtyard;
  const corners = rectangle(minX, minY, maxX - minX, maxY - minY);
  return [corners.map((p) => pointToNm(localToBoard(p, pose)))];
}

function placedPads(doc: BoardDocument, footprint: EmbeddedFootprint, pose: ComponentPose) {
  return footprint.pads.filter((p) => p.mount !== "npth").map((p) => padGeometry(doc, pose, p));
}

function cutsBoard(part: EmbeddedFootprint) {
  return part.graphics.some((g) => g.layer === "Edge.Cuts");
}

function singleFace(part: EmbeddedFootprint) {
  return (
    part.mount === "smd" &&
    !cutsBoard(part) &&
    part.pads.every((p) => p.mount === "smd" && !p.drillMm && !p.layers.includes("B.Cu"))
  );
}

interface PlacementObstacle {
  paths: Paths64;
  track?: { segment: TrackSegment; clearanceMm: number };
}

function componentObstacles(doc: BoardDocument, oppositeAllowed?: BoardSide) {
  const items: PlacementObstacle[] = [];
  const pads = [];
  const silk = [];
  for (const component of doc.components) {
    const part = doc.footprints[component.footprintId];
    if (part && (component.side !== oppositeAllowed || !singleFace(part))) {
      items.push({ paths: courtyard(part, component) });
    }
    if (part) {
      pads.push(...placedPads(doc, part, component));
      silk.push(...footprintSilk(component, part.graphics));
    }
  }
  return { items, pads: new SpatialIndex(pads), silk };
}

function copperObstacles(
  doc: BoardDocument,
  layers: Set<Keepout["layer"]>,
  pinNets: ComponentInstance["pinNets"],
) {
  const gaps = netClearanceMap(doc);
  const gap = Math.max(
    doc.rules.minClearanceMm,
    ...Object.values(pinNets).map((n) => gaps.get(n) ?? 0),
  );
  const routes = trackAndViaCopper(doc)
    .filter((item) => item.layers.some((l) => layers.has(l)))
    .map((item) => {
      const clearanceMm = Math.max(gap, gaps.get(item.netId) ?? 0);
      const track = item.track && { segment: item.track, clearanceMm };
      return { paths: expandCopper(item, clearanceMm), track };
    });
  const slots = slotLands(doc.board.slots).map(({ start, end, widthMm }) => ({
    paths: stroke([start, end], widthMm + 2 * gap),
  }));
  const mounts = doc.board.mountingHoles.map((hole) => ({
    paths: circle(hole, holeDiameter(hole) / 2 + gap),
  }));
  return [...routes, ...slots, ...mounts, ...artObstacles(doc, (l) => layers.has(l), gap, gaps)];
}

function occupiedLayers(doc: BoardDocument, footprint: EmbeddedFootprint, side: BoardSide) {
  const layers = cutsBoard(footprint)
    ? copperLayers(doc)
    : footprint.pads.flatMap((pad) => padLayers(doc, pad, side === "bottom"));
  return new Set<Keepout["layer"]>(layers);
}

function obstacles(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  side: BoardSide,
  pinNets: ComponentInstance["pinNets"],
) {
  const layers = occupiedLayers(doc, footprint, side);
  const opposite = side === "bottom" ? "top" : "bottom";
  const { items, pads, silk } = componentObstacles(
    doc,
    singleFace(footprint) ? opposite : undefined,
  );
  items.push(...copperObstacles(doc, layers, pinNets));
  for (const { layer, shape } of doc.keepouts) {
    if (!layer.endsWith(".Cu") || layers.has(layer)) {
      items.push({ paths: polygon(shape) });
    }
  }
  const holes = footprint.pads.filter((p) => p.mount === "npth");
  const { npthTrackGap } = mechanicalRules(doc);
  return { index: new SpatialIndex(items), pads, silk, holes, npthTrackGap };
}

function clearsTracks(
  doc: BoardDocument,
  pose: ComponentPose,
  { holes, index, npthTrackGap }: ReturnType<typeof obstacles>,
) {
  return holes.every((pad) => {
    const { drill } = padGeometry(doc, pose, pad);
    if (!drill) {
      return true;
    }
    return !index
      .near(drillPaths(drill), npthTrackGap)
      .some(
        ({ track }) =>
          track && trackNearDrill(track.segment, drill, Math.max(npthTrackGap, track.clearanceMm)),
      );
  });
}

function clearsFootprint(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  pose: ComponentPose,
  existing: ReturnType<typeof obstacles>,
) {
  if (!clearsTracks(doc, pose, existing)) {
    return false;
  }
  const gap = doc.rules.minSilkToPadMm;
  const silk = footprintSilk(pose, footprint.graphics);
  if (silk.some((s) => silkPadHits(s, existing.pads, gap).length)) {
    return false;
  }
  const pads = new SpatialIndex(placedPads(doc, footprint, pose));
  return !existing.silk.some((s) => silkPadHits(s, pads, gap).length);
}

export function openSpot(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  side: BoardSide,
  rotDeg = 0,
  pinNets: ComponentInstance["pinNets"] = {},
): Point2D {
  const area = boardAreaIndex(doc, doc.rules.minCopperToEdgeMm);
  const existing = obstacles(doc, footprint, side, pinNets);
  for (const at of spiral(doc)) {
    const pose = { ...at, side, rotDeg };
    const paths = courtyard(footprint, pose);
    if (
      !existing.index.near(paths).some((item) => touches(paths, item.paths)) &&
      (isInsideBoardArea(area, pathsBounds(paths)) || !difference(paths, area.area, rule).length) &&
      clearsFootprint(doc, footprint, pose, existing)
    ) {
      return nmToPoint(pointToNm(at));
    }
  }
  throw new Error(`No open space for ${footprint.name} on the 2.54 mm grid`);
}

export function nextRef(doc: BoardDocument, prefix: string) {
  const refs = new Set(doc.components.map((c) => c.ref.toUpperCase()));
  const key = prefix.toUpperCase();
  let n = 1;
  while (refs.has(`${key}${n}`)) {
    n += 1;
  }
  return `${prefix}${n}`;
}

export interface PlacementOptions {
  prefix: string;
  at?: Point2D;
  side?: BoardSide;
  rotDeg?: number;
  value?: string;
  pinNets?: ComponentInstance["pinNets"];
  deviceId?: string;
  sourcing?: ComponentSourcing;
}

export function createComponent(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  options: PlacementOptions,
): ComponentInstance {
  const {
    prefix,
    at,
    side = "top",
    rotDeg = 0,
    value = footprint.name,
    pinNets = {},
    deviceId,
    sourcing,
  } = options;
  return {
    ...(at ?? openSpot(doc, footprint, side, rotDeg, pinNets)),
    id: crypto.randomUUID(),
    ref: nextRef(doc, prefix),
    footprintId: footprint.id,
    ...(deviceId ? { deviceId } : {}),
    mount: footprint.mount,
    value,
    side,
    rotDeg,
    pinNets,
    ...(sourcing ? { sourcing: { ...sourcing } } : {}),
    locked: false,
    dnp: false,
  };
}

export interface DevicePlacementOptions {
  at?: Point2D;
  side?: BoardSide;
  rotDeg?: number;
  value?: string;
  pinNets?: ComponentInstance["pinNets"];
  prefix?: string;
  footprintParams?: Partial<FootprintParams>;
}

export interface DevicePlacementResult {
  device: DeviceDefinition;
  footprint: EmbeddedFootprint;
  component: ComponentInstance;
}

export function createDeviceComponent(
  doc: BoardDocument,
  deviceId: string,
  options: DevicePlacementOptions = {},
): DevicePlacementResult {
  const device = getDevice(deviceId);
  if (!device) {
    throw new Error(`Unknown device ${deviceId}`);
  }
  const footprint = generateDeviceFootprint(deviceId, options.footprintParams);
  const component = createComponent(doc, footprint, {
    prefix: options.prefix ?? device.refPrefix,
    at: options.at,
    side: options.side,
    rotDeg: options.rotDeg,
    value: options.value ?? device.defaultValue,
    pinNets: options.pinNets,
    deviceId: device.id,
    sourcing: device.sourcing,
  });
  return { device, footprint, component };
}
