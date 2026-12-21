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
} from "../../types.ts";
import { generateDeviceFootprint, getDevice } from "../footprints/devices.ts";
import type { FootprintParams } from "../footprints/ipc7351.ts";
import { boardAreaIndex, isInsideBoardArea } from "../routing/board-area.ts";
import {
  SpatialIndex,
  circle,
  padLayers,
  pathsBounds,
  polygon,
  rectangle,
  rule,
  touches,
} from "../routing/connectivity.ts";
import { contourBBox } from "./geometry.ts";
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

type Pose = Pick<ComponentInstance, "x" | "y" | "side" | "rotDeg">;

function courtyard(footprint: EmbeddedFootprint, pose: Pose): Paths64 {
  const { minX, minY, maxX, maxY } = footprint.courtyard;
  const corners = rectangle(minX, minY, maxX - minX, maxY - minY);
  return [corners.map((p) => pointToNm(localToBoard(p, pose)))];
}

function obstacles(doc: BoardDocument, footprint: EmbeddedFootprint, side: BoardSide) {
  const layers = new Set<Keepout["layer"]>(
    footprint.pads.flatMap((pad) => padLayers(doc, pad, side === "bottom")),
  );
  const items = [];
  for (const component of doc.components) {
    const part = doc.footprints[component.footprintId];
    if (part) {
      items.push({ paths: courtyard(part, component) });
    }
  }
  for (const hole of doc.board.mountingHoles) {
    items.push({ paths: circle(hole, (hole.padMm ?? hole.drillMm) / 2) });
  }
  for (const { layer, shape } of doc.keepouts) {
    if (!layer.endsWith(".Cu") || layers.has(layer)) {
      items.push({ paths: polygon(shape) });
    }
  }
  return new SpatialIndex(items);
}

export function openSpot(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  side: BoardSide,
  rotDeg = 0,
): Point2D {
  const area = boardAreaIndex(doc, doc.rules.minCopperToEdgeMm);
  const index = obstacles(doc, footprint, side);
  for (const at of spiral(doc)) {
    const paths = courtyard(footprint, { ...at, side, rotDeg });
    if (
      !index.near(paths).some((item) => touches(paths, item.paths)) &&
      (isInsideBoardArea(area, pathsBounds(paths)) || !difference(paths, area.area, rule).length)
    ) {
      return nmToPoint(pointToNm(at));
    }
  }
  throw new Error(`No open space for ${footprint.name} on the 2.54 mm grid`);
}

export function nextRef(doc: BoardDocument, prefix: string) {
  const refs = new Set(doc.components.map((c) => c.ref.toUpperCase()));
  let n = 1;
  while (refs.has(`${prefix}${n}`)) {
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
    ...(at ?? openSpot(doc, footprint, side, rotDeg)),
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
