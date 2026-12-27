import type { EmbeddedFootprint, Pad, Point2D } from "../../types.ts";
import {
  COLORS,
  type FootprintDraft,
  type FootprintFamily,
  type FootprintParams,
  type Size,
  assembleFootprint,
  centered,
  cutoutCylinder,
  cylinder3d,
  flag,
  fmt,
  mm,
  npthPad,
  num,
  pick,
  smdPad,
  text,
  thtPad,
  withoutPaste,
} from "./ipc7351.ts";

interface ScrewSize {
  drill: number;
  head: number;
  headHeight: number;
}

const SCREWS: Record<string, ScrewSize> = {
  M2: { drill: 2.2, head: 3.8, headHeight: 1.3 },
  "M2.5": { drill: 2.7, head: 4.5, headHeight: 1.5 },
  M3: { drill: 3.2, head: 5.5, headHeight: 1.65 },
  M4: { drill: 4.3, head: 7, headHeight: 2.2 },
};

const STITCH_VIAS = 8;
const STITCH_DRILL = 0.4;

function stitchVias(pad: number): Pad[] {
  const radius = pad / 2 - 0.5;
  return Array.from({ length: STITCH_VIAS }, (_, i) => {
    const angle = (2 * Math.PI * i) / STITCH_VIAS;
    const at = { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
    const via = thtPad({ number: "1", at, size: { w: 0.8, h: 0.8 }, drill: STITCH_DRILL });
    return { ...via, layers: via.layers.filter((layer) => layer.endsWith(".Cu")) };
  });
}

function holePads(screw: ScrewSize, style: string): Pick<FootprintDraft, "pads" | "vias"> {
  const at = { x: 0, y: 0 };
  if (style === "npth") {
    return { pads: [npthPad({ at, drill: screw.drill })] };
  }
  const stitched = style === "pth-via";
  const pad = mm(screw.head + (stitched ? 1 : 0.5));
  const land = thtPad({ number: "1", at, size: { w: pad, h: pad }, drill: screw.drill });
  return { pads: [land], vias: stitched ? stitchVias(pad) : [] };
}

function screwModel(screw: ScrewSize): Pick<FootprintDraft, "body" | "cutoutTools"> {
  const at = { x: 0, y: 0 };
  return {
    body: {
      size: { w: screw.head, h: screw.head },
      height: screw.headHeight,
      round: true,
      color: COLORS.metal,
    },
    cutoutTools: [
      cutoutCylinder({
        at,
        z: 0,
        radius: screw.head / 2,
        height: screw.headHeight + 2,
        axis: "z",
        name: "screw-head",
      }),
      cutoutCylinder({
        at,
        z: -12,
        radius: screw.drill / 2,
        height: 12,
        axis: "z",
        name: "screw-shaft",
      }),
    ],
  };
}

function generateMountingHole(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const style = text(params, "style");
  const screw = pick(SCREWS, size);
  return assembleFootprint({
    ...screwModel(screw),
    name: `MountingHole_${size}_${fmt(screw.drill)}mm_${style.toUpperCase()}`,
    family: "mounting-hole",
    packageKey: "mounting-hole",
    mount: "mechanical",
    ...holePads(screw, style),
    courtyardExcess: 0.25,
    silk: false,
  });
}

function generateFiducial(params: FootprintParams): EmbeddedFootprint {
  const diameter = num(params, "diameter");
  const opening = Math.max(num(params, "maskOpening"), diameter);
  const pad = smdPad({
    number: "",
    at: { x: 0, y: 0 },
    size: { w: diameter, h: diameter },
    shape: "circle",
  });
  return assembleFootprint({
    name: `Fiducial_${fmt(diameter)}mm_Mask${fmt(opening)}mm`,
    family: "fiducial",
    packageKey: "fiducial",
    mount: "mechanical",
    pads: [{ ...withoutPaste(pad), maskExpandMm: mm((opening - diameter) / 2) }],
    courtyardExcess: mm((opening - diameter) / 2 + 0.1),
  });
}

function generateTestPoint(params: FootprintParams): EmbeddedFootprint {
  const diameter = num(params, "diameter");
  const loop = text(params, "style") === "loop";
  const size = { w: diameter, h: diameter };
  const at = { x: 0, y: 0 };
  const pad = loop
    ? thtPad({
        number: "1",
        at,
        size: { w: Math.max(diameter, 1.8), h: Math.max(diameter, 1.8) },
        drill: 1,
      })
    : withoutPaste(smdPad({ number: "1", at, size, shape: "circle" }));
  return assembleFootprint({
    name: `TestPoint_${loop ? "Loop" : "Pad"}_D${fmt(diameter)}mm`,
    family: "test-point",
    packageKey: "test-point",
    mount: loop ? "tht" : "smd",
    pads: [pad],
    courtyardExcess: 0.25,
    detailed: loop
      ? [
          cylinder3d({
            at,
            z: 0,
            radius: 0.8,
            height: 10,
            axis: "z",
            color: COLORS.metal,
            name: "loop",
          }),
        ]
      : [],
  });
}

const enumCount = (params: FootprintParams, key: string): number =>
  Number.parseInt(text(params, key), 10);

function generateSolderJumper(params: FootprintParams): EmbeddedFootprint {
  const count = enumCount(params, "pads");
  const size = { w: 0.9, h: 1.4 };
  const pads = centered(count, 1.2).map((x, i) =>
    withoutPaste(smdPad({ number: String(i + 1), at: { x, y: 0 }, size })),
  );
  return assembleFootprint({
    name: `SolderJumper-${count}_P1.2mm_Open`,
    family: "solder-jumper",
    packageKey: "solder-jumper",
    mount: "smd",
    pads,
    courtyardExcess: 0.25,
  });
}

function edgeFingerPads(count: number, pitch: number, size: Size, back: boolean): Pad[] {
  return centered(count, pitch).map((x, i) => {
    const pad = withoutPaste(
      smdPad({
        number: String(back ? count + i + 1 : i + 1),
        at: { x, y: size.h / 2 },
        size,
        shape: "rect",
      }),
    );
    return back ? { ...pad, layers: ["B.Cu", "B.Mask"] } : pad;
  });
}

function generateEdgeFingers(params: FootprintParams): EmbeddedFootprint {
  const count = num(params, "count");
  const pitch = num(params, "pitch");
  const size = { w: num(params, "width"), h: num(params, "length") };
  const both = flag(params, "bothSides");
  return assembleFootprint({
    name: `EdgeFingers_${count}x_P${fmt(pitch)}mm${both ? "_DoubleSided" : ""}`,
    family: "edge-finger",
    packageKey: "edge-finger",
    mount: "smd",
    pads: [
      ...edgeFingerPads(count, pitch, size, false),
      ...(both ? edgeFingerPads(count, pitch, size, true) : []),
    ],
    courtyardExcess: 0.25,
  });
}

function chevron(width: number, height: number, gap: number): Point2D[] {
  const a = (width - gap) / 2;
  const depth = height / 4;
  return [
    { x: -a, y: height / 2 },
    { x: a, y: height / 2 },
    { x: a + depth, y: 0 },
    { x: a, y: -height / 2 },
    { x: -a, y: -height / 2 },
    { x: -a + depth, y: 0 },
  ].map((p) => ({ x: mm(p.x), y: mm(p.y) }));
}

function touchPads(shape: string, size: number, segments: number): Pad[] {
  const at = { x: 0, y: 0 };
  const square = { w: size, h: size };
  if (shape !== "slider") {
    return [
      smdPad({ number: "1", at, size: square, shape: shape === "circle" ? "circle" : "roundrect" }),
    ];
  }
  const pitch = size / 2;
  const polygon = chevron(pitch, size, 0.5);
  return centered(segments, pitch).map((x, i) => ({
    ...smdPad({
      number: String(i + 1),
      at: { x, y: 0 },
      size: { w: pitch + size / 4, h: size },
      shape: "polygon",
    }),
    polygon,
  }));
}

function generateTouchPad(params: FootprintParams): EmbeddedFootprint {
  const shape = text(params, "shape");
  const size = num(params, "size");
  const segments = num(params, "segments");
  const pads = touchPads(shape, size, segments).map((pad) => ({
    ...pad,
    layers: pad.layers.filter((layer) => layer === "F.Cu"),
  }));
  return assembleFootprint({
    name: `TouchPad_${shape}_${fmt(size)}mm${shape === "slider" ? `_${segments}seg` : ""}`,
    family: "touch-pad",
    packageKey: "touch-pad",
    mount: "smd",
    pads,
    courtyardExcess: 0.5,
  });
}

function generateSlot(params: FootprintParams): EmbeddedFootprint {
  const length = num(params, "length");
  const width = Math.min(num(params, "width"), length);
  const plated = flag(params, "plated");
  const at = { x: 0, y: 0 };
  const pad = plated
    ? thtPad({
        number: "1",
        at,
        size: { w: length + 0.6, h: width + 0.6 },
        drill: width,
        slot: length,
        shape: "oval",
      })
    : npthPad({ at, drill: width, slot: length });
  return assembleFootprint({
    name: `Slot_${fmt(length)}x${fmt(width)}mm_${plated ? "PTH" : "NPTH"}`,
    family: "routed-slot",
    packageKey: "routed-slot",
    mount: plated ? "tht" : "mechanical",
    pads: [pad],
    courtyardExcess: 0.25,
  });
}

export const MECHANICAL_FAMILIES: FootprintFamily[] = [
  {
    id: "mounting-hole",
    label: "Mounting hole",
    group: "mechanical",
    mount: "mechanical",
    keywords: ["mounting", "hole", "screw", "standoff", "m2", "m2.5", "m3", "m4"],
    params: [
      { key: "size", kind: "enum", default: "M3", options: Object.keys(SCREWS) },
      { key: "style", kind: "enum", default: "npth", options: ["npth", "pth", "pth-via"] },
    ],
    generate: generateMountingHole,
  },
  {
    id: "fiducial",
    label: "Fiducial",
    group: "mechanical",
    mount: "mechanical",
    keywords: ["fiducial", "assembly", "vision", "marker"],
    params: [
      { key: "diameter", kind: "number", default: 1, min: 0.5, max: 3 },
      { key: "maskOpening", kind: "number", default: 2, min: 1, max: 6 },
    ],
    generate: generateFiducial,
  },
  {
    id: "test-point",
    label: "Test point",
    group: "mechanical",
    mount: "smd",
    keywords: ["test", "point", "probe", "pogo", "loop"],
    params: [
      { key: "style", kind: "enum", default: "pad", options: ["pad", "loop"] },
      { key: "diameter", kind: "number", default: 1.5, min: 0.5, max: 3 },
    ],
    generate: generateTestPoint,
  },
  {
    id: "solder-jumper",
    label: "Solder jumper",
    group: "mechanical",
    mount: "smd",
    keywords: ["jumper", "solder", "bridge", "config"],
    params: [{ key: "pads", kind: "enum", default: "2", options: ["2", "3"] }],
    generate: generateSolderJumper,
  },
  {
    id: "edge-finger",
    label: "Edge fingers",
    group: "mechanical",
    mount: "smd",
    keywords: ["edge", "finger", "card edge", "gold", "connector"],
    params: [
      { key: "count", kind: "number", default: 10, min: 1, max: 40, multipleOf: 1 },
      { key: "pitch", kind: "number", default: 2.54, min: 0.5, max: 5.08 },
      { key: "width", kind: "number", default: 1.5, min: 0.3, max: 4 },
      { key: "length", kind: "number", default: 5, min: 1, max: 15 },
      { key: "bothSides", kind: "boolean", default: false },
    ],
    generate: generateEdgeFingers,
  },
  {
    id: "touch-pad",
    label: "Capacitive touch pad",
    group: "mechanical",
    mount: "smd",
    keywords: ["touch", "capacitive", "slider", "button", "sense"],
    params: [
      { key: "shape", kind: "enum", default: "circle", options: ["circle", "rect", "slider"] },
      { key: "size", kind: "number", default: 10, min: 4, max: 30 },
      { key: "segments", kind: "number", default: 5, min: 2, max: 12, multipleOf: 1 },
    ],
    generate: generateTouchPad,
  },
  {
    id: "routed-slot",
    label: "Routed slot",
    group: "mechanical",
    mount: "mechanical",
    keywords: ["slot", "routed", "milled", "oval", "cutout"],
    params: [
      { key: "length", kind: "number", default: 6, min: 1, max: 50 },
      { key: "width", kind: "number", default: 1.2, min: 0.5, max: 6 },
      { key: "plated", kind: "boolean", default: false },
    ],
    generate: generateSlot,
  },
];
