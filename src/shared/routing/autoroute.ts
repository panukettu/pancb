import type {
  Airwire,
  BoardDocument,
  BoardLayer,
  BoardOp,
  ConnectivityReport,
  DrcReport,
  Net,
  TrackSegment,
  Via,
} from "../../types.ts";
import { runDrc } from "../drc/drc.ts";
import { computeConnectivity, distance, getBoardCopper, type Copper } from "./connectivity.ts";
import { fillAllZones } from "./pours.ts";
import { walkaroundRoute } from "./router.ts";

export interface PadRef {
  componentId: string;
  number: string;
}

export interface RouteOptions {
  widthMm?: number;
  clearanceMm?: number;
}

export interface RouteBlocker {
  code: string;
  netId: string;
  from?: PadRef;
  to?: PadRef;
  layer?: BoardLayer;
  itemIds: string[];
}

export interface NetRoute {
  netId: string;
  groups: PadRef[][];
  airwires: Airwire[];
  trackIds: string[];
  viaIds: string[];
  blockers: RouteBlocker[];
}

export interface RouteResult {
  ops: BoardOp[];
  nets: NetRoute[];
  blockers: RouteBlocker[];
  connectivity: ConnectivityReport;
  drc: DrcReport;
}

interface State {
  doc: BoardDocument;
  drc: DrcReport;
  blockers: RouteBlocker[];
}

interface Pair {
  from: Copper;
  to: Copper;
}

interface Path {
  tracks: TrackSegment[];
  vias: Via[];
}

function initial(doc: BoardDocument): State {
  const filled = fillAllZones(doc);
  return { doc: filled, drc: runDrc(filled), blockers: [] };
}

function padRef(pad: Copper): PadRef {
  return { componentId: pad.id, number: pad.pad?.number ?? "" };
}

function padAt(doc: BoardDocument, ref: PadRef) {
  return getBoardCopper(doc).route.find(
    (p) => p.kind === "pad" && p.id === ref.componentId && p.pad?.number === ref.number,
  );
}

function islands(doc: BoardDocument, netId: string) {
  const { copper, groups } = getBoardCopper(doc);
  const pads = copper.filter((p) => p.kind === "pad" && p.netId === netId);
  return [...Map.groupBy(pads, (p) => groups.root(p)).values()];
}

function operations(before: BoardDocument, after: BoardDocument) {
  const ops: BoardOp[] = [];
  for (const track of after.routes.tracks.slice(before.routes.tracks.length)) {
    ops.push({ op: "add-track", track });
  }
  for (const via of after.routes.vias.slice(before.routes.vias.length)) {
    ops.push({ op: "add-via", via });
  }
  for (const [i, zone] of after.routes.zones.entries()) {
    if (
      JSON.stringify(zone.filledPolygons) !== JSON.stringify(before.routes.zones[i]?.filledPolygons)
    ) {
      ops.push({ op: "upsert-zone", zone });
    }
  }
  return ops;
}

function netReport(state: State, netId: string, ops: BoardOp[], wires: Airwire[]): NetRoute {
  const { doc, blockers } = state;
  return {
    netId,
    groups: islands(doc, netId).map((group) => group.map(padRef)),
    airwires: wires.filter((w) => w.netId === netId),
    trackIds: ops.flatMap((o) =>
      o.op === "add-track" && o.track.netId === netId ? [o.track.id] : [],
    ),
    viaIds: ops.flatMap((o) => (o.op === "add-via" && o.via.netId === netId ? [o.via.id] : [])),
    blockers: blockers.filter((b) => b.netId === netId),
  };
}

function result(before: BoardDocument, state: State, ids: string[]): RouteResult {
  const { doc, blockers, drc } = state;
  const ops = operations(before, doc);
  const connectivity = computeConnectivity(doc);
  const nets = ids.map((id) => netReport(state, id, ops, connectivity.airwires));
  return { ops, nets, blockers, connectivity, drc };
}

function endpoints({ from, to }: Pair) {
  return { netId: from.netId, from: padRef(from), to: padRef(to) };
}

function walk(
  doc: BoardDocument,
  pair: Pair,
  options: RouteOptions,
  blockers: RouteBlocker[],
): Path | undefined {
  const { from, to } = pair;
  for (const layer of from.layers.filter((l) => to.layers.includes(l))) {
    const itemIds: string[] = [];
    const tracks = walkaroundRoute(
      doc,
      {
        ...options,
        netId: from.netId,
        start: from.point,
        end: to.point,
        layer,
        mode: "45deg",
      },
      itemIds,
    );
    if (tracks.length) {
      return { tracks, vias: [] };
    }
    const code = itemIds.length ? "clearance" : "copper-to-edge";
    blockers.push({ ...endpoints(pair), layer, code, itemIds });
  }
  return undefined;
}

function append(doc: BoardDocument, path: Path) {
  const tracks = [...doc.routes.tracks, ...path.tracks];
  const vias = [...doc.routes.vias, ...path.vias];
  return fillAllZones({ ...doc, routes: { ...doc.routes, tracks, vias } });
}

function newErrors(before: DrcReport, after: DrcReport) {
  const existing = new Set(before.violations.map((v) => v.id));
  return after.violations.filter(
    (v) => v.severity === "error" && v.code !== "unconnected" && !existing.has(v.id),
  );
}

function connect(state: State, pair: Pair, options: RouteOptions) {
  const blockers: RouteBlocker[] = [];
  const path = walk(state.doc, pair, options, blockers);
  if (!path) {
    state.blockers.push(...blockers);
    return false;
  }
  return verify(state, pair, path);
}

function verify(state: State, pair: Pair, path: Path) {
  const doc = append(state.doc, path);
  const drc = runDrc(doc);
  const errors = newErrors(state.drc, drc);
  if (drc.unroutedCount >= state.drc.unroutedCount) {
    state.blockers.push({
      ...endpoints(pair),
      code: "unconnected",
      itemIds: [pair.from.id, pair.to.id],
    });
    return false;
  }
  if (errors.length) {
    state.blockers.push(
      ...errors.map(({ code, layer, itemIds }) => ({ ...endpoints(pair), code, layer, itemIds })),
    );
    return false;
  }
  state.doc = doc;
  state.drc = drc;
  return true;
}

function invalid(doc: BoardDocument, net: Net | undefined, options: RouteOptions) {
  if (!net) {
    return "unknown-net";
  }
  if (doc.stackup.layers !== 2) {
    return "unsupported-stackup";
  }
  const min = Math.max(doc.rules.minTrackWidthMm, net.minWidthMm ?? 0);
  if ((options.widthMm ?? min) < min) {
    return "track-width";
  }
  return undefined;
}

function valid(state: State, netId: string, options: RouteOptions) {
  const net = state.doc.nets.find((n) => n.id === netId);
  const code = invalid(state.doc, net, options);
  if (code) {
    state.blockers.push({ netId, code, itemIds: [netId] });
  }
  return !code;
}

function endpointNet(a?: Copper, b?: Copper) {
  return a?.netId ?? b?.netId ?? "";
}

function resolvePair(state: State, from: PadRef, to: PadRef): Pair | undefined {
  const a = padAt(state.doc, from);
  const b = padAt(state.doc, to);
  if (a && b && a.netId && a.netId === b.netId) {
    return { from: a, to: b };
  }
  const code = a && b ? "net-mismatch" : "unknown-pad";
  const netId = endpointNet(a, b);
  state.blockers.push({ netId, code, from, to, itemIds: [from.componentId, to.componentId] });
  return undefined;
}

export function routeConnection(
  doc: BoardDocument,
  from: PadRef,
  to: PadRef,
  options: RouteOptions = {},
): RouteResult {
  const state = initial(doc);
  const pair = resolvePair(state, from, to);
  if (!pair) {
    return result(doc, state, []);
  }
  const { netId } = pair.from;
  const { groups } = getBoardCopper(state.doc);
  if (valid(state, netId, options) && groups.root(pair.from) !== groups.root(pair.to)) {
    connect(state, pair, options);
  }
  return result(doc, state, [netId]);
}

function pairs(doc: BoardDocument, netId: string) {
  const groups = islands(doc, netId);
  const links = groups.flatMap((group, i) =>
    group.flatMap((from) =>
      groups
        .slice(i + 1)
        .flat()
        .map((to) => ({ from, to, length: distance(from.point, to.point) })),
    ),
  );
  return links.toSorted((a, b) => a.length - b.length);
}

function joinNet(state: State, netId: string, options: RouteOptions) {
  if (!valid(state, netId, options)) {
    return;
  }
  const start = state.blockers.length;
  while (pairs(state.doc, netId).some((pair) => connect(state, pair, options))) {
    state.blockers.length = start;
  }
}

export function routeNet(
  doc: BoardDocument,
  netId: string,
  options: RouteOptions = {},
): RouteResult {
  const state = initial(doc);
  joinNet(state, netId, options);
  return result(doc, state, [netId]);
}
