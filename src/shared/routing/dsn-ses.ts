import type {
  BoardDocument,
  BoardOp,
  ComponentInstance,
  CopperLayer,
  EmbeddedFootprint,
  Net,
  Pad,
  Point2D,
  TrackSegment,
  Via,
} from "../../types.ts";
import { edgeCuts } from "../art/edge-cuts.ts";
import { mechanicalRules } from "../drc/profiles.ts";
import { resolvePadNetId } from "../footprints/pads.ts";
import { holeDiameter, mouseBites, SLOT_RING_MM } from "../model/geometry.ts";
import {
  clearance,
  contourPoints,
  copperLayers,
  getBoardCopper,
  nm,
  padLayers,
  padShape,
  pointsMm,
  stroke,
  trackPoints,
} from "./connectivity.ts";
import { insertLayerSwitchVia } from "./router.ts";

function quote(s: string) {
  return JSON.stringify(s);
}
function um(value: number) {
  return Math.round(value * 1000);
}
function xy(pt: Point2D) {
  return `${um(pt.x)} ${um(pt.y)}`;
}
function coords(points: Point2D[]) {
  return points.map(xy).join(" ");
}
function viaName(v: Via) {
  return `via_${um(v.diameterMm)}_${um(v.drillMm)}_${v.layers.join("_")}`;
}
function viaTypes(doc: BoardDocument) {
  const defaults = doc.nets.map((n) =>
    insertLayerSwitchVia(doc, n.id, { x: 0, y: 0 }, "F.Cu", "B.Cu"),
  );
  return new Map([...defaults, ...doc.routes.vias].map((v) => [viaName(v), v]));
}

function viaStack(doc: BoardDocument, v: Via) {
  const layers = copperLayers(doc);
  const indices = v.layers.map((l) => layers.indexOf(l));
  const span = layers.slice(Math.min(...indices), Math.max(...indices) + 1);
  const shapes = span.map((l) => `(shape (circle ${l} ${um(v.diameterMm)}))`);
  return `(padstack ${quote(viaName(v))} ${shapes.join(" ")} (attach off))`;
}
function stackId(fp: EmbeddedFootprint, i: number) {
  return quote(`pad_${fp.id}_${i}`);
}
function stack(doc: BoardDocument, fp: EmbeddedFootprint, pad: Pad, i: number) {
  const outline = coords(pointsMm(padShape(pad))[0] ?? []);
  const shapes = padLayers(doc, pad).map((l) =>
    pad.shape === "circle"
      ? `(shape (circle ${l} ${um(pad.widthMm)}))`
      : `(shape (polygon ${l} 0 ${outline}))`,
  );
  return `(padstack ${stackId(fp, i)} ${shapes.join(" ")})`;
}
function library(doc: BoardDocument, vias: Map<string, Via>) {
  const entries: string[] = [];
  for (const fp of Object.values(doc.footprints)) {
    const pins = fp.pads.map(
      (pad, i) => `(pin ${stackId(fp, i)} (rotate ${pad.rotDeg}) ${quote(pad.number)} ${xy(pad)})`,
    );
    entries.push(`(image ${quote(fp.id)} ${pins.join(" ")})`);
    entries.push(...fp.pads.map((pad, i) => stack(doc, fp, pad, i)));
  }
  return `(library ${entries.join("\n")} ${[...vias.values()].map((v) => viaStack(doc, v)).join("\n")})`;
}

function placement(doc: BoardDocument) {
  const groups = Map.groupBy(doc.components, (c) => c.footprintId);
  const rows: string[] = [];
  for (const [id, components] of groups) {
    const places = components.map(
      (c) => `(place ${quote(c.ref)} ${xy(c)} ${c.side === "top" ? "front" : "back"} ${c.rotDeg})`,
    );
    rows.push(`(component ${quote(id)} ${places.join(" ")})`);
  }
  return `(placement ${rows.join("\n")})`;
}

function pinName(name: string) {
  return /^[a-z0-9_.]+$/iu.test(name) ? name : quote(name);
}
function componentNetPins(doc: BoardDocument, c: ComponentInstance, netId: string): string[] {
  const fp = doc.footprints[c.footprintId];
  if (!fp) {
    return [];
  }
  const refs = fp.pads
    .filter(
      (pad) => pad.number && pad.mount !== "npth" && resolvePadNetId(pad, c.pinNets) === netId,
    )
    .map((pad) => `${pinName(c.ref)}-${pinName(pad.number)}`);
  return [...new Set(refs)];
}

function networkNet(doc: BoardDocument, n: Net) {
  const pins = doc.components.flatMap((c) => componentNetPins(doc, c, n.id));
  const width = Math.max(n.minWidthMm ?? 0, doc.rules.minTrackWidthMm);
  const via = insertLayerSwitchVia(doc, n.id, { x: 0, y: 0 }, "F.Cu", "B.Cu");
  return `(net ${quote(n.name)} (pins ${pins.join(" ")}))
(class ${quote(`${n.netClass}_${n.id}`)} ${quote(n.name)} (circuit (use_via ${quote(viaName(via))})) (rule (width ${um(width)}) (clearance ${um(clearance(doc, n.id))})))`;
}

function boundaries(doc: BoardDocument) {
  const outline = contourPoints(doc.board.outline);
  const xs = outline.map((p) => um(p.x));
  const ys = outline.map((p) => um(p.y));
  const bounds = `(boundary (rect pcb ${Math.min(...xs)} ${Math.min(...ys)} ${Math.max(...xs)} ${Math.max(...ys)}))`;
  const contours = [doc.board.outline, ...doc.board.cutouts].map(contourPoints);
  const rings = [...contours, ...edgeCuts(doc).loops].map((points) => {
    const [first] = points;
    const last = points.at(-1);
    const open = first && (last?.x !== first.x || last.y !== first.y);
    return `(boundary (path signal 0 ${coords(open ? [...points, first] : points)}))`;
  });
  return [bounds, ...rings];
}

function drillKeepouts(doc: BoardDocument, edge: number) {
  const holes = doc.board.mountingHoles;
  const ids = new Set([...holes, ...doc.board.slots, ...doc.keepouts].map((item) => item.id));
  const bites = doc.board.panelFeatures.flatMap((feature) =>
    mouseBites(feature).map((hole, index) => {
      let id = `${feature.id}-${index + 1}`;
      while (ids.has(id)) {
        id += "_";
      }
      ids.add(id);
      return { id, point: hole, diameter: hole.drillMm + 2 * edge };
    }),
  );
  const layers = copperLayers(doc);
  const mounts = holes.map((h) => ({ id: h.id, point: h, diameter: holeDiameter(h) }));
  return [...mounts, ...bites].flatMap(({ id, point, diameter }) =>
    layers.map((l) => `(keepout ${quote(id)} (circle ${l} ${um(diameter)} ${xy(point)}))`),
  );
}

function npthWireKeepouts(doc: BoardDocument) {
  const { npthTrackGap } = mechanicalRules(doc);
  if (npthTrackGap <= doc.rules.minClearanceMm) {
    return [];
  }
  const mounts = new Set(doc.board.mountingHoles.map((h) => h.id));
  const rule = `(rule (clearance ${um(npthTrackGap)} (type area_wire)))`;
  return getBoardCopper(doc).route.flatMap(({ id, pad, drill, layers }) => {
    if (drill?.kind !== "npth") {
      return [];
    }
    if (!pad && !mounts.has(id) && doc.rules.minCopperToEdgeMm >= npthTrackGap) {
      return [];
    }
    const { start, end, diameterMm } = drill;
    return layers.map((layer) => {
      const shape = end
        ? `(path ${layer} ${um(diameterMm)} ${xy(start)} ${xy(end)})`
        : `(circle ${layer} ${um(diameterMm)} ${xy(start)})`;
      return `(wire_keepout ${shape} ${rule})`;
    });
  });
}

function mechanicalKeepouts(doc: BoardDocument) {
  const layers = copperLayers(doc);
  const edge = Math.max(0, doc.rules.minCopperToEdgeMm - doc.rules.minClearanceMm);
  const slots = doc.board.slots.flatMap((slot) => {
    const extra = Math.max(edge, slot.plated ? SLOT_RING_MM : 0);
    const paths = stroke([slot.start, slot.end], slot.widthMm + 2 * extra);
    return pointsMm(paths).flatMap((ring) =>
      layers.map((l) => `(keepout ${quote(slot.id)} (polygon ${l} 0 ${coords(ring)}))`),
    );
  });
  return [...drillKeepouts(doc, edge), ...slots, ...npthWireKeepouts(doc)];
}

function structure(doc: BoardDocument, vias: Map<string, Via>) {
  const layers = copperLayers(doc).map((l) => `(layer ${l} (type signal))`);
  const edges = boundaries(doc);
  const keepouts = doc.keepouts.flatMap((k) =>
    copperLayers(doc)
      .filter((l) => k.layer === "all-copper" || k.layer === l)
      .map((l) => `(keepout ${quote(k.id)} (polygon ${l} 0 ${coords(k.shape)}))`),
  );
  keepouts.push(...mechanicalKeepouts(doc));
  const via = vias.size ? `(via ${[...vias.keys()].map(quote).join(" ")})` : "";
  return `(structure ${layers.join("\n")} ${edges.join("\n")} ${keepouts.join("\n")} ${via}
(rule (width ${um(doc.rules.minTrackWidthMm)}) (clearance ${um(doc.rules.minClearanceMm)})))`;
}
function wiring(doc: BoardDocument) {
  const nets = new Map(doc.nets.map((n) => [n.id, quote(n.name)]));
  const tracks = doc.routes.tracks.map(
    (t) =>
      `(wire (path ${t.layer} ${um(t.widthMm)} ${coords(trackPoints(t))}) (net ${nets.get(t.netId)}) (type route))`,
  );
  const vias = doc.routes.vias.map(
    (v) => `(via ${quote(viaName(v))} ${xy(v)} (net ${nets.get(v.netId)}) (type route))`,
  );
  return `(wiring ${[...tracks, ...vias].join("\n")})`;
}

export function exportSpecctraDsn(doc: BoardDocument): string {
  const vias = viaTypes(doc);
  return [
    `(pcb ${quote(doc.meta.name)}`,
    '(parser (string_quote ") (space_in_quoted_tokens on) (host_cad pancb))',
    "(resolution um 1) (unit um)",
    structure(doc, vias),
    placement(doc),
    library(doc, vias),
    `(network ${doc.nets.map((n) => networkNet(doc, n)).join("\n")})`,
    wiring(doc),
    ")",
  ].join("\n");
}

interface Scope {
  args: string[];
  children: Scope[];
}
function parse(text: string) {
  const root: Scope = { args: [], children: [] };
  const stack = [root];
  const input = text.replace(/\(string_quote\s+"\s*\)/giu, "");
  for (const token of input.matchAll(/"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+/gu)) {
    consume(stack, token[0]);
  }
  const [session] = root.children;
  if (stack.length !== 1 || session?.args[0] !== "session") {
    throw new SyntaxError("Invalid Specctra session");
  }
  return session;
}
function consume(stack: Scope[], token: string) {
  const current = stack.at(-1);
  if (!current) {
    throw new SyntaxError("Unexpected closing parenthesis");
  }
  if (token === "(") {
    const next: Scope = { args: [], children: [] };
    current.children.push(next);
    stack.push(next);
  } else if (token === ")") {
    stack.pop();
  } else {
    current.args.push(token.startsWith('"') ? JSON.parse(token) : token);
  }
}
function child(scope: Scope, name: string) {
  return scope.children.find((c) => c.args[0] === name);
}
function numeric(value: string | undefined) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new SyntaxError("Invalid Specctra coordinate");
  }
  return n;
}
function resolutionArgs(routes: Scope, session: Scope) {
  const resolution = child(routes, "resolution") ?? child(session, "resolution");
  return resolution?.args ?? child(routes, "unit")?.args ?? child(session, "unit")?.args ?? [];
}
function scale(routes: Scope, session: Scope) {
  const [, unit = "um", ticks = "1"] = resolutionArgs(routes, session);
  const units: Record<string, number> = { um: 0.001, mm: 1, mil: 0.0254, inch: 25.4, cm: 10 };
  const size = units[unit];
  if (!size || numeric(ticks) <= 0) {
    throw new SyntaxError("Invalid Specctra resolution");
  }
  return size / numeric(ticks);
}
type ViaSpec = Pick<Via, "diameterMm" | "layers"> & Partial<Pick<Via, "drillMm">>;
function viaSpec(doc: BoardDocument, stack: Scope, factor: number): ViaSpec | undefined {
  const shapes = stack.children.filter((c) => c.args[0] === "shape").map((c) => child(c, "circle"));
  const [first] = shapes;
  if (!first) {
    return undefined;
  }
  const diameterMm = numeric(first.args[2]) * factor;
  const layers = copperLayers(doc).filter((l) => shapes.some((c) => c?.args[1] === l));
  const from = layers[0] ?? "F.Cu";
  const to = layers.at(-1) ?? "B.Cu";
  return { diameterMm, layers: [from, to] };
}
function sessionVias(doc: BoardDocument, routes: Scope, factor: number) {
  const vias = new Map<string, ViaSpec>(viaTypes(doc));
  const stacks = child(routes, "library_out")?.children ?? [];
  for (const stack of stacks) {
    const [, name] = stack.args;
    const spec = viaSpec(doc, stack, factor);
    if (name && spec && !vias.has(name)) {
      vias.set(name, spec);
    }
  }
  return vias;
}
interface Context {
  doc: BoardDocument;
  factor: number;
  vias: Map<string, ViaSpec>;
  netId: string;
}
function position(ctx: Context, args: string[], i: number) {
  return { x: numeric(args[i]) * ctx.factor, y: numeric(args[i + 1]) * ctx.factor };
}
function layerName(doc: BoardDocument, name: string | undefined): CopperLayer {
  const layer = copperLayers(doc).find((l) => l === name);
  if (!layer) {
    throw new SyntaxError(`Unknown routing layer ${name}`);
  }
  return layer;
}
type SessionOp = Extract<BoardOp, { op: "add-track" | "add-via" }>;

function dsnNm(mm: number) {
  return um(mm) * 1000;
}

function trackKey(t: TrackSegment, measure = nm) {
  const endpoints = [t.start, t.end].map(({ x, y }) => `${measure(x)},${measure(y)}`).toSorted();
  return JSON.stringify([t.netId, t.layer, measure(t.widthMm), ...endpoints]);
}

function viaKey(v: Via, position = nm, size = position) {
  return JSON.stringify([
    v.netId,
    v.layers.toSorted(),
    position(v.x),
    position(v.y),
    size(v.diameterMm),
    size(v.drillMm),
  ]);
}

function newRoutes({ tracks, vias }: BoardDocument["routes"], ops: SessionOp[]) {
  const seen = new Set([
    ...tracks.filter((t) => t.kind === "line").flatMap((t) => [trackKey(t), trackKey(t, dsnNm)]),
    // A named DSN via stack restores the original dimensions at the exported position.
    ...vias.flatMap((v) => [viaKey(v), viaKey(v, dsnNm), viaKey(v, dsnNm, nm)]),
  ]);
  return ops.filter((op) => {
    const key = op.op === "add-track" ? trackKey(op.track) : viaKey(op.via);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function wire(ctx: Context, node: Scope): SessionOp[] {
  const path = child(node, "path");
  if (!path || path.args.length < 7 || path.args.length % 2 !== 1) {
    throw new SyntaxError("Invalid wire path");
  }
  const layer = layerName(ctx.doc, path.args[1]);
  const widthMm = numeric(path.args[2]) * ctx.factor;
  const ops: SessionOp[] = [];
  for (let i = 5; i < path.args.length; i += 2) {
    const start = position(ctx, path.args, i - 2);
    const end = position(ctx, path.args, i);
    if (nm(start.x) !== nm(end.x) || nm(start.y) !== nm(end.y)) {
      ops.push({
        op: "add-track",
        track: {
          id: crypto.randomUUID(),
          netId: ctx.netId,
          kind: "line",
          layer,
          widthMm,
          start,
          end,
        },
      });
    }
  }
  return ops;
}
function routed(ctx: Context, node: Scope): SessionOp[] {
  if (node.args[0] === "wire") {
    return wire(ctx, node);
  }
  if (node.args[0] !== "via") {
    return [];
  }
  return [{ op: "add-via", via: sessionVia(ctx, node) }];
}
function sessionVia(ctx: Context, node: Scope): Via {
  const pos = position(ctx, node.args, 2);
  const template = ctx.vias.get(node.args[1] ?? "");
  const via = insertLayerSwitchVia(ctx.doc, ctx.netId, pos, "F.Cu", "B.Cu");
  if (!template) {
    return via;
  }
  return {
    ...via,
    diameterMm: template.diameterMm,
    drillMm: template.drillMm ?? via.drillMm,
    layers: template.layers,
  };
}
export function importSpecctraSes(doc: BoardDocument, sesText: string): BoardOp[] {
  const session = parse(sesText);
  const routes = child(session, "routes") ?? session;
  const network = child(routes, "network_out");
  if (!network) {
    throw new SyntaxError("Missing Specctra network_out");
  }
  const factor = scale(routes, session);
  const vias = sessionVias(doc, routes, factor);
  const ops = network.children
    .filter((n) => n.args[0] === "net")
    .flatMap((net) => netOps(doc, net, factor, vias));
  return newRoutes(doc.routes, ops);
}
function netOps(doc: BoardDocument, net: Scope, factor: number, vias: Map<string, ViaSpec>) {
  const target =
    doc.nets.find((n) => n.name === net.args[1]) ?? doc.nets.find((n) => n.id === net.args[1]);
  if (!target) {
    throw new SyntaxError(`Unknown Specctra net ${net.args[1]}`);
  }
  return net.children.flatMap((n) => routed({ doc, factor, vias, netId: target.id }, n));
}
