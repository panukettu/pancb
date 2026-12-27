import type { BodyPrimitive3D, Pad, Point2D } from "../../types.ts";
import { usbCModel } from "../footprints/connectors.ts";
import {
  assembleFootprint,
  box3d,
  cutoutBox,
  cylinder3d,
  withFootprintId,
} from "../footprints/ipc7351.ts";
import { hole, PITCH } from "./templates-grid.ts";

interface Socket {
  name: string;
  pins: number;
  spacing: number;
  width: number;
  length: number;
  style: "pico" | "compact" | "camera";
}

function socketPads({ pins, spacing, style }: Socket): Pad[] {
  return Array.from({ length: 2 * pins }, (_, i) => {
    const right = i < pins;
    const x = ((right ? 1 : -1) * spacing) / 2;
    const y = ((right ? i : 2 * pins - 1 - i) - (pins - 1) / 2) * PITCH;
    const number = style === "camera" ? ((i + pins) % (2 * pins)) + 1 : i + 1;
    const pad = hole(String(number), x, y);
    if (number === 1) {
      pad.shape = "rect";
    }
    return pad;
  });
}

function block(
  name: string,
  at: Point2D,
  z: number,
  size: [number, number, number],
  color: string,
) {
  const [w, h, dz] = size;
  return box3d({ name, at, z, size: { w, h }, dz, color });
}

const metal = "#c5c8ca";
const graphite = "#282b31";

function carrier(spec: Socket, pads: Pad[]) {
  const { pins, spacing, width, length, style } = spec;
  const color = style === "pico" ? "#167457" : "#343841";
  return [
    ...[-1, 1].map((side) =>
      block("socket", { x: (side * spacing) / 2, y: 0 }, 0, [2.54, pins * PITCH, 8.5], graphite),
    ),
    block("module", { x: 0, y: 0 }, 8.5, [width, length, 1], color),
    ...pads.map((at) =>
      cylinder3d({
        name: `pin-${at.number}`,
        at,
        z: 9.5,
        radius: 0.72,
        axis: "z",
        height: 0.1,
        color: "#eac573",
      }),
    ),
  ];
}

function cameraParts(): BodyPrimitive3D[] {
  return [
    block("WROOM-1", { x: 0, y: 15 }, 9.5, [18, 19, 3.2], metal),
    block("FPC", { x: 0, y: -16 }, 9.5, [17, 4, 2], "#ece4d4"),
    block("ribbon", { x: 0, y: -10 }, 11.5, [12, 12, 0.25], "#ce8041"),
    block("camera", { x: 0, y: -3 }, 11.75, [10, 10, 3], graphite),
    cylinder3d({
      name: "lens",
      at: { x: 0, y: -3 },
      z: 14.75,
      radius: 4,
      axis: "z",
      height: 3,
      color: "#10141a",
    }),
    cylinder3d({
      name: "glass",
      at: { x: 0, y: -3 },
      z: 17.75,
      radius: 2.5,
      axis: "z",
      height: 0.2,
      color: "#334058",
    }),
  ];
}

function controllerParts({ style, length }: Socket) {
  if (style === "camera") {
    return cameraParts();
  }
  const pico = style === "pico";
  const chip = pico ? 7 : 5;
  return [
    block("MCU", { x: 0, y: pico ? -3 : 1 }, 9.5, [chip, chip, 0.9], graphite),
    block("boot", { x: -4.8, y: pico ? -14 : -2 }, 9.5, [2.8, 3.4, 1.6], metal),
    block(
      "radio",
      { x: 0, y: length / 2 - 5 },
      9.5,
      pico ? [12, 8, 1.8] : [5, 2, 1],
      pico ? metal : "#b44934",
    ),
  ];
}

export function moduleSocket(spec: Socket) {
  const { name, style, length } = spec;
  const pads = socketPads(spec);
  const micro = style === "pico";
  const front = -length / 2 - 1;
  const port = micro
    ? [block("Micro USB", { x: 0, y: front + 3.5 }, 9.5, [7.8, 7, 2.6], metal)]
    : usbCModel(9.5, front, 7);
  const plug = cutoutBox({
    name: "USB plug",
    at: { x: 0, y: front - 10 },
    size: { w: 12.4, h: 20 },
    z: 7.8,
    dz: 6.5,
  });
  const solids = [...carrier(spec, pads), ...port, ...controllerParts(spec)];
  const fp = assembleFootprint({
    name,
    family: "module",
    packageKey: name,
    mount: "tht",
    pads,
    courtyardExcess: 0.2,
    detailed: solids,
    cutoutTools: [plug],
  });
  fp.model3d.envelopes = solids;
  return withFootprintId(fp);
}
