import type { FootprintGraphic, Pad } from "../../types.ts";
import { arcPoints, circlePolygon } from "../art/geometry.ts";
import {
  COLORS,
  assembleFootprint,
  cutoutCylinder,
  npthPad,
  pin1Dot,
  smdPad,
  withoutPaste,
} from "./ipc7351.ts";

// DS-INMP441-00 Rev 1.1, figures 14–16. Mirror the package underside for the PCB top view.
const PORT = { x: -1.29, y: 0 };
const RING_MID = 0.63;

function lands(numbers: string[], y: number): Pad[] {
  return numbers.map((number, i) => {
    const x = PORT.x + 1.05 * (y > 0 ? 3 - i : i);
    const pad = smdPad({ number, at: { x, y }, size: { w: 0.4, h: 0.6 }, shape: "rect" });
    return { ...pad, pasteMarginMm: -0.025 };
  });
}

function rim(radius: number) {
  const points = circlePolygon({ x: 0, y: RING_MID }, radius, 0.001);
  return [...points, ...points.slice(0, 1)];
}

function groundRing(): Pad {
  // Put the routing anchor on copper, clear of the acoustic drill.
  const at = { x: PORT.x, y: -RING_MID };
  const pad = smdPad({ number: "5", at, size: { w: 1.56, h: 1.56 }, shape: "polygon" });
  return { ...withoutPaste(pad), polygon: [...rim(0.78), ...rim(0.48).toReversed()] };
}

function stencilArc(radius: number, angle: number) {
  const gap = Math.asin(0.1 / radius);
  const arc = { center: PORT, radius, startRad: angle + gap, sweepRad: Math.PI - 2 * gap };
  return arcPoints(arc, 0.001);
}

function stencilHalf(angle: number): FootprintGraphic {
  const points = [...stencilArc(0.8, angle), ...stencilArc(0.525, angle).toReversed()];
  return { layer: "F.Paste", kind: "polygon", points, fill: true, widthMm: 0 };
}

export function inmp441Footprint() {
  const port = { at: PORT, radius: 0.5, axis: "z" as const, name: "mic-port" };
  return assembleFootprint({
    name: "INMP441_LGA-9_4.72x3.76mm_BottomPort",
    family: "mems-mic",
    packageKey: "inmp441",
    mount: "smd",
    pads: [
      ...lands(["1", "2", "3", "4"], 1.33),
      groundRing(),
      ...lands(["6", "7", "8", "9"], -1.33),
      npthPad({ at: PORT, drill: 0.5 }),
    ],
    body: { size: { w: 4.72, h: 3.76 }, height: 1.05, color: COLORS.metal },
    courtyardExcess: 0.25,
    silk: false,
    graphics: [
      pin1Dot({ x: 2.9, y: 1.33 }),
      stencilHalf(Math.PI / 4),
      stencilHalf((5 * Math.PI) / 4),
    ],
    cutoutTools: [cutoutCylinder({ ...port, z: -20, height: 18.4 })],
  });
}
