import type {
  BoardDocument,
  BoardLayer,
  ComponentInstance,
  Pad,
  PanelFeature,
  Point2D,
} from "../../types.ts";
import { transform } from "./dxf-svg.ts";

export function placedLayer(layer: BoardLayer, bottom: boolean): BoardLayer {
  if (!bottom) {
    return layer;
  }
  const pairs: Partial<Record<BoardLayer, BoardLayer>> = {
    "F.Cu": "B.Cu",
    "F.Paste": "B.Paste",
    "F.Mask": "B.Mask",
    "F.SilkS": "B.SilkS",
    "F.CrtYd": "B.CrtYd",
    "In1.Cu": "In2.Cu",
    "B.Cu": "F.Cu",
    "B.Paste": "F.Paste",
    "B.Mask": "F.Mask",
    "B.SilkS": "F.SilkS",
    "B.CrtYd": "F.CrtYd",
    "In2.Cu": "In1.Cu",
  };
  return pairs[layer] ?? layer;
}

export function placePad(pad: Pad, c: ComponentInstance): Pad {
  const bottom = c.side === "bottom";
  return {
    ...pad,
    ...transform(pad, c, c.rotDeg, bottom),
    rotDeg: c.rotDeg + (bottom ? -pad.rotDeg : pad.rotDeg),
    layers: pad.layers.map((layer) => placedLayer(layer, bottom)),
    polygon: pad.polygon?.map((p) => ({ x: bottom ? -p.x : p.x, y: p.y })),
  };
}

interface Hit {
  start: Point2D;
  end?: Point2D;
  diameter: number;
  plated: boolean;
}

function drillPad(p: Pad, ref: string): Hit[] {
  if (p.mount === "smd") {
    return [];
  }
  if (!p.drillMm) {
    throw new Error(`Missing drill for ${ref} pad ${p.number}`);
  }
  const diameter = p.drillMm;
  const plated = p.mount === "tht";
  const half = ((p.slotLengthMm ?? 0) - diameter) / 2;
  if (half <= 0) {
    return [{ start: p, diameter, plated }];
  }
  const angle = p.rotDeg + (p.heightMm > p.widthMm ? 90 : 0);
  return [
    {
      start: transform({ x: -half, y: 0 }, p, angle),
      end: transform({ x: half, y: 0 }, p, angle),
      diameter,
      plated,
    },
  ];
}

function bites(f: PanelFeature): Hit[] {
  if (f.kind !== "mouse-bite") {
    return [];
  }
  const count = f.holeCount ?? 5;
  const pitch = f.holePitchMm ?? 1;
  return Array.from({ length: count }, (_, i) => ({
    start: transform({ x: (i - (count - 1) / 2) * pitch, y: 0 }, f, f.rotDeg),
    diameter: f.holeDiameterMm ?? 0.5,
    plated: false,
  }));
}

export function padsOf(doc: BoardDocument, c: ComponentInstance) {
  const fp = doc.footprints[c.footprintId];
  if (!fp) {
    throw new Error(`Missing footprint for ${c.ref}`);
  }
  return fp.pads.map((p) => placePad(p, c));
}

function hits(doc: BoardDocument): Hit[] {
  const { mountingHoles, slots, panelFeatures } = doc.board;
  return [
    ...mountingHoles.map((h) => ({ start: h, diameter: h.drillMm, plated: h.plated })),
    ...slots.map((s) => ({ start: s.start, end: s.end, diameter: s.widthMm, plated: s.plated })),
    ...doc.routes.vias.map((v) => ({ start: v, diameter: v.drillMm, plated: true })),
    ...doc.components.flatMap((c) => padsOf(doc, c).flatMap((p) => drillPad(p, c.ref))),
    ...panelFeatures.flatMap(bites),
  ];
}

function fixed(n: number) {
  if (!Number.isFinite(n) || Math.abs(n) >= 10_000) {
    throw new RangeError("Excellon coordinate overflow");
  }
  return n.toFixed(6);
}

function coord({ x, y }: Point2D) {
  return `X${fixed(x)}Y${fixed(y)}`;
}

function groupHits(holes: Hit[]) {
  const tools = new Map<string, string[]>();
  for (const hit of holes) {
    const key = hit.diameter.toFixed(3);
    const lines = tools.get(key) ?? [];
    lines.push(hit.end ? `${coord(hit.start)}G85${coord(hit.end)}` : coord(hit.start));
    tools.set(key, lines);
  }
  return tools;
}

function drillFile(holes: Hit[], plated: boolean) {
  const tools = groupHits(holes.filter((h) => h.plated === plated));
  const header = ["M48", "METRIC", "G90", plated ? ";TYPE=PLATED" : ";TYPE=NON_PLATED"];
  const body = ["%"];
  for (const [i, [diameter, lines]] of [...tools].entries()) {
    const tool = `T${String(i + 1).padStart(2, "0")}`;
    header.push(`${tool}C${diameter}`);
    body.push(tool, ...lines);
  }
  return [...header, ...body, "M30", ""].join("\n");
}

export function emitExcellonFiles(doc: BoardDocument) {
  const all = hits(doc);
  return {
    pth: drillFile(all, true),
    npth: drillFile(all, false),
  };
}
