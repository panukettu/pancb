import type {
  BoardDocument,
  ComponentInstance,
  CopperLayer,
  EmbeddedFootprint,
  Pad,
  Point2D,
} from "../../types.ts";
import { createCustomFootprint } from "../footprints/editor.ts";
import {
  courtyardOf,
  cylinder3d,
  envelopeOf,
  footprintId,
  mm,
  padBox,
  thtPad,
} from "../footprints/ipc7351.ts";

export const PITCH = 2.54;
type XY = [x: number, y: number];

function point([x, y]: XY): Point2D {
  return { x: mm(x), y: mm(y) };
}

interface Placement extends Point2D {
  ref: string;
  value?: string;
  rotDeg?: number;
  pinNets: ComponentInstance["pinNets"];
  sourcing?: ComponentInstance["sourcing"];
}

function normalizeModel(fp: EmbeddedFootprint) {
  const { model3d } = fp;
  model3d.detailed = model3d.detailed.toSorted((a, b) => a.z - b.z);
  model3d.envelopes = model3d.detailed.filter(
    (p) => fp.family !== "module" || !p.name?.startsWith("pin-"),
  );
  if (fp.provenance?.source === "parametric" && fp.family !== "protoboard") {
    fp.id = footprintId(fp);
  }
}

export function place(doc: BoardDocument, fp: EmbeddedFootprint, at: Placement) {
  const { ref, x, y, rotDeg = 0, value = fp.name, pinNets } = at;
  if (fp.mount !== "mechanical") {
    normalizeModel(fp);
  }
  doc.footprints[fp.id] = fp;
  doc.components.push({
    id: ref,
    ref,
    value,
    x: mm(x),
    y: mm(y),
    rotDeg,
    footprintId: fp.id,
    mount: fp.mount,
    sourcing: at.sourcing,
    pinNets,
    side: "top",
    dnp: fp.mount === "mechanical",
    locked: false,
  });
  for (const id of new Set(Object.values(pinNets))) {
    if (!doc.nets.some((net) => net.id === id)) {
      const netClass = ["GND", "5V", "3V3"].includes(id) ? "power" : "signal";
      doc.nets.push({ id, name: id, netClass });
    }
  }
}

export function trace(
  doc: BoardDocument,
  netId: string,
  layer: CopperLayer,
  widthMm: number,
  ...path: [XY, XY, ...XY[]]
) {
  const { tracks } = doc.routes;
  let start = point(path[0]);
  for (const xy of path.slice(1)) {
    const end = point(xy);
    tracks.push({
      id: `track-${tracks.length + 1}`,
      kind: "line",
      netId,
      layer,
      widthMm,
      start,
      end,
    });
    start = end;
  }
}

interface LabelPose {
  rotDeg: number;
  anchorComponentId?: string;
}

export function label(
  doc: BoardDocument,
  text: string,
  x: number,
  y: number,
  fontSizeMm = 1,
  { rotDeg, anchorComponentId }: LabelPose = { rotDeg: 0 },
) {
  doc.art.push({
    id: `silk-${doc.art.length + 1}`,
    side: "top",
    finishRecipe: "silkscreen",
    anchorComponentId,
    geometry: { kind: "text", text, x: mm(x), y: mm(y), fontSizeMm, rotDeg },
  });
}

export function line(doc: BoardDocument, ...path: [XY, XY, ...XY[]]) {
  doc.art.push({
    id: `silk-${doc.art.length + 1}`,
    side: "top",
    finishRecipe: "silkscreen",
    geometry: { kind: "polyline", points: path.map(point), widthMm: 0.18 },
  });
}

export function hole(number: string, x: number, y: number) {
  return thtPad({ number, at: { x, y }, size: { w: 1.7, h: 1.7 }, drill: 1 });
}

interface Grid extends Point2D {
  ref: string;
  cols: number;
  rows: number;
  rowNets?: string[];
  colNets?: string[];
  pinNets?: Record<string, string>;
}

function gridFootprint({ ref, cols, rows }: Grid, pads: Pad[]) {
  const name = `Proto-${ref}-${cols}x${rows}`;
  const fp = createCustomFootprint({ name, family: "protoboard" });
  fp.pads = pads;
  fp.courtyard = courtyardOf(pads.map(padBox), 0.05);
  fp.provenance = { source: "parametric" };
  const detailed = pads.map((at) =>
    cylinder3d({
      at,
      z: 0,
      radius: 0.85,
      height: 0.035,
      axis: "z",
      name: at.number,
      color: "#dcb667",
    }),
  );
  fp.model3d = {
    bodyHeightMm: 0.035,
    detailed,
    envelopes: [envelopeOf(detailed)],
    cutoutTools: [],
  };
  return fp;
}

export function grid(doc: BoardDocument, spec: Grid) {
  const { ref, cols, rows, x, y, rowNets = [], colNets = [] } = spec;
  const pinNets = { ...spec.pinNets };
  const pads = Array.from({ length: cols * rows }, (_, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const number = `${String.fromCharCode(65 + row)}${col + 1}`;
    const net = rowNets[row] ?? colNets[col];
    if (net) {
      pinNets[number] = net;
    }
    return hole(number, col * PITCH, -row * PITCH);
  });
  place(doc, gridFootprint(spec, pads), { ref, x, y, pinNets });
  for (const [i, net] of rowNets.entries()) {
    const py = y - i * PITCH;
    trace(doc, net, "F.Cu", 0.65, [x, py], [x + (cols - 1) * PITCH, py]);
  }
  for (const [i, net] of colNets.entries()) {
    const px = x + i * PITCH;
    trace(doc, net, "F.Cu", 0.55, [px, y], [px, y - (rows - 1) * PITCH]);
  }
}

export function perfboard(doc: BoardDocument) {
  const x = 30 - 9.5 * PITCH;
  const y = 20 + 5.5 * PITCH;
  grid(doc, { ref: "P1", x, y, cols: 20, rows: 12 });
  for (const edge of [3.8, 36.2]) {
    for (let i = 0; i < 20; i += 1) {
      label(doc, String(i + 1), x + i * PITCH, edge, 0.9);
    }
  }
  for (const edge of [3.5, 56.5]) {
    for (const [i, letter] of "ABCDEFGHIJKL".split("").entries()) {
      label(doc, letter, edge, y - i * PITCH, 1.05);
    }
  }
  line(doc, [8, 1.8], [52, 1.8]);
  line(doc, [8, 38.2], [52, 38.2]);
}
