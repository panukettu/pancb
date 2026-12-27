import type {
  BoardDocument,
  ClosedContour,
  ComponentInstance,
  FootprintGraphic,
  Pad,
  Point2D,
  TrackSegment,
} from "../../types.ts";
import { resolvePadNetId } from "../footprints/pads.ts";
import { nmToPoint, pointToNm } from "../model/units.ts";
import { closedEdges, mechanicalLoops } from "./dxf-svg.ts";
import { placePad, placedLayer } from "./excellon.ts";
import { flattenCubic } from "./gerber.ts";

function quote(s: string) {
  return JSON.stringify(s);
}

function xy(p: Point2D) {
  return `${p.x} ${-p.y}`;
}

function points(list: Point2D[]) {
  return list.map((p) => `(xy ${xy(p)})`).join(" ");
}

function profile(loop: ClosedContour) {
  const result: string[] = [];
  let from = loop.start;
  for (const e of closedEdges(loop)) {
    let kind = `line (start ${xy(from)}) (end ${xy(e.to)})`;
    if (e.kind === "arc") {
      kind = `arc (start ${xy(from)}) (mid ${xy(e.mid)}) (end ${xy(e.to)})`;
    }
    if (e.kind === "bezier") {
      kind = `curve (pts ${points([from, e.cp1, e.cp2, e.to])})`;
    }
    result.push(`(gr_${kind} (stroke (width 0.05) (type default)) (layer "Edge.Cuts"))`);
    from = e.to;
  }
  return result;
}

function drill(p: Pad) {
  if (!p.drillMm) {
    return "";
  }
  if (!p.slotLengthMm) {
    return `(drill ${p.drillMm})`;
  }
  const sizes = p.heightMm > p.widthMm ? [p.drillMm, p.slotLengthMm] : [p.slotLengthMm, p.drillMm];
  return `(drill oval ${sizes.join(" ")})`;
}

function extra(p: Pad) {
  if (p.shape === "roundrect") {
    return `(roundrect_rratio ${p.roundRectRatio ?? 0.25})`;
  }
  if (p.shape === "trapezoid") {
    return `(rect_delta 0 ${p.trapezoidDeltaMm ?? 0})`;
  }
  if (p.shape === "polygon") {
    return `(options (clearance outline) (anchor rect)) (primitives (gr_poly (pts ${points(p.polygon ?? [])}) (width 0) (fill yes)))`;
  }
  return "";
}

function pasteMargin(p: Pad) {
  if (
    p.mount !== "smd" ||
    p.pasteMarginMm === undefined ||
    !p.layers.some((l) => l.endsWith(".Paste"))
  ) {
    return "";
  }
  return ` (solder_paste_margin ${p.pasteMarginMm})`;
}

function padEntry(p: Pad, net: number, name: string) {
  const kind = { tht: "thru_hole", smd: "smd", npth: "np_thru_hole" }[p.mount];
  const shape = p.shape === "polygon" ? "custom" : p.shape;
  const size = p.shape === "polygon" ? "0.01 0.01" : `${p.widthMm} ${p.heightMm}`;
  const layers = p.mount === "smd" ? p.layers.map(quote).join(" ") : '"*.Cu" "*.Mask"';
  return `(pad ${quote(p.number)} ${kind} ${shape} (at ${xy(p)} ${p.rotDeg}) (size ${size}) ${drill(p)} (layers ${layers}) ${extra(p)}${pasteMargin(p)} (net ${net} ${quote(name)}))`;
}

function pastePolygon(g: FootprintGraphic, bottom: boolean) {
  if (g.kind !== "polygon" || !g.layer.endsWith(".Paste") || !g.points?.length) {
    return [];
  }
  const local = g.points.map(({ x, y }) => nmToPoint(pointToNm({ x: bottom ? -x : x, y })));
  const layer = placedLayer(g.layer, bottom);
  const stroke = `(stroke (width ${g.fill ? 0 : g.widthMm}) (type solid))`;
  return [
    `(fp_poly (pts ${points(local)}) ${stroke} (fill ${g.fill ? "solid" : "none"}) (layer ${quote(layer)}))`,
  ];
}

function footprint(doc: BoardDocument, c: ComponentInstance, nets: Map<string, number>) {
  const fp = doc.footprints[c.footprintId];
  if (!fp) {
    throw new Error(`Unknown footprint ${c.footprintId}`);
  }
  const pads = fp.pads.map((p) => {
    const local = placePad(p, { ...c, x: 0, y: 0, rotDeg: 0 });
    const net = nets.get(resolvePadNetId(p, c.pinNets)) ?? 0;
    return padEntry(
      { ...local, rotDeg: c.rotDeg + local.rotDeg },
      net,
      doc.nets[net - 1]?.name ?? "",
    );
  });
  const bottom = c.side === "bottom";
  const side = bottom ? "B" : "F";
  const paste = fp.graphics.flatMap((g) => pastePolygon(g, bottom));
  return `(footprint ${quote(fp.name)} (layer "${side}.Cu") (at ${xy(c)} ${c.rotDeg}) (property "Reference" ${quote(c.ref)} (at 0 0) (layer "${side}.SilkS")) (property "Value" ${quote(c.value)} (at 0 0) (layer "${side}.Fab")) ${[...paste, ...pads].join(" ")})`;
}

function track(t: TrackSegment, net: number) {
  const attrs = `(width ${t.widthMm}) (layer ${quote(t.layer)}) (net ${net})`;
  if (t.kind === "arc" && t.mid) {
    return [`(arc (start ${xy(t.start)}) (mid ${xy(t.mid)}) (end ${xy(t.end)}) ${attrs})`];
  }
  const ends =
    t.cp1 && t.cp2
      ? flattenCubic(t.start, { kind: "bezier", to: t.end, cp1: t.cp1, cp2: t.cp2 })
      : [t.end];
  let from = t.start;
  const result: string[] = [];
  for (const p of ends) {
    result.push(`(segment (start ${xy(from)}) (end ${xy(p)}) ${attrs})`);
    from = p;
  }
  return result;
}

function routes(doc: BoardDocument, nets: Map<string, number>) {
  const { tracks, vias, zones } = doc.routes;
  return [
    ...tracks.flatMap((t) => track(t, nets.get(t.netId) ?? 0)),
    ...vias.map(
      (v) =>
        `(via (at ${xy(v)}) (size ${v.diameterMm}) (drill ${v.drillMm}) (layers "F.Cu" "B.Cu") (net ${nets.get(v.netId) ?? 0}))`,
    ),
    ...zones.map(
      (z) =>
        `(zone (net ${nets.get(z.netId) ?? 0}) (layer ${quote(z.layer)}) (connect_pads (clearance ${z.clearanceMm})) (polygon (pts ${points(z.outline)})))`,
    ),
  ];
}

function layerTable(doc: BoardDocument) {
  const inner = doc.stackup.layers === 4 ? '(1 "In1.Cu" signal) (2 "In2.Cu" signal)' : "";
  return `(layers (0 "F.Cu" signal) ${inner} (31 "B.Cu" signal) (34 "B.Paste" user) (35 "F.Paste" user) (36 "B.SilkS" user) (37 "F.SilkS" user) (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user) (48 "B.Fab" user) (49 "F.Fab" user))`;
}

export function emitKicadPcb(doc: BoardDocument) {
  const { mountingHoles } = doc.board;
  const nets = new Map(doc.nets.map((n, i) => [n.id, i + 1]));
  return [
    `(kicad_pcb (version 20240108) (generator "pancb") (general (thickness ${doc.stackup.thicknessMm}))`,
    layerTable(doc),
    '(net 0 "")',
    ...doc.nets.map((n, i) => `(net ${i + 1} ${quote(n.name)})`),
    ...mechanicalLoops(doc).flatMap(profile),
    ...mountingHoles.map(
      (h) =>
        `(footprint "MountingHole" (layer "F.Cu") (at ${xy(h)}) (pad "" ${h.plated ? "thru_hole" : "np_thru_hole"} circle (at 0 0) (size ${h.padMm ?? h.drillMm} ${h.padMm ?? h.drillMm}) (drill ${h.drillMm}) (layers "*.Cu" "*.Mask")))`,
    ),
    ...doc.components.map((c) => footprint(doc, c, nets)),
    ...routes(doc, nets),
    ")",
    "",
  ].join("\n");
}
