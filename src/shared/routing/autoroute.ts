import type {
  Airwire,
  BoardDocument,
  BoardLayer,
  BoardOp,
  ConnectivityReport,
  DrcReport,
  DrcViolation,
  Net,
} from "../../types.ts";
import { runDrc } from "../drc/drc.ts";
import { mechanicalRules } from "../drc/profiles.ts";
import { padMatchesPin } from "../footprints/pads.ts";
import {
  clearance,
  commonLayer,
  computeConnectivity,
  distance,
  getBoardCopper,
  nm,
  overlaps,
  type Copper,
} from "./connectivity.ts";
import {
  defaultPitch,
  defaultViaCost,
  pathCost,
  GridSearch,
  type Pair,
  type Path,
  type Budget,
} from "./grid-search.ts";
import { expandCopper, fillAllZones } from "./pours.ts";
import {
  editable,
  operations,
  protectedIds,
  conflicts,
  without,
  type Conflict,
} from "./recovery.ts";
import { walkaroundRoute } from "./router.ts";

export interface PadRef {
  componentId: string;
  number: string;
}

export interface RouteOptions {
  widthMm?: number;
  clearanceMm?: number;
  viaCost?: number;
  viaDiameterMm?: number;
  viaDrillMm?: number;
  gridMm?: number;
  maxNodes?: number;
}

export interface RouteProgress {
  attempt: number;
  netId: string;
  netAirwires: number;
  remainingAirwires: number;
}

export interface RouteOwnership {
  draftRouteIds?: string[];
  lockedRouteIds?: string[];
}

export interface RouteAllOptions extends RouteOptions, RouteOwnership {
  netIds?: string[];
  maxRetries?: number;
  onProgress?: (event: RouteProgress) => void;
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
  clearanceMm?: number;
}

function budget(options: RouteOptions): Budget {
  return { remaining: Math.min(options.maxNodes ?? 50_000, 200_000) };
}

function initial(doc: BoardDocument, { clearanceMm }: RouteOptions = {}): State {
  const filled = fillAllZones(doc);
  return { doc: filled, drc: runDrc(filled), blockers: [], clearanceMm };
}

function padRef(pad: Copper): PadRef {
  return { componentId: pad.id, number: pad.pad?.number ?? "" };
}

function padAt(doc: BoardDocument, ref: PadRef) {
  return getBoardCopper(doc).route.find(
    (p) =>
      p.kind === "pad" &&
      p.id === ref.componentId &&
      p.pad !== undefined &&
      padMatchesPin(p.pad, ref.number),
  );
}

function islands(doc: BoardDocument, netId: string) {
  const { copper, groups } = getBoardCopper(doc);
  const pads = copper.filter((p) => p.kind === "pad" && p.netId === netId);
  return [...Map.groupBy(pads, (p) => groups.root(p)).values()];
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
  const revision = ops.length ? before.revision + 1 : before.revision;
  return { ops, nets, blockers, connectivity, drc: { ...drc, revision } };
}

function endpoints({ from, to }: Pair) {
  return { netId: from.netId, from: padRef(from), to: padRef(to) };
}

function walkPaths(doc: BoardDocument, { from, to }: Pair, options: RouteOptions): Path[] {
  const candidates: Path[] = [];
  for (const layer of from.layers.filter((l) => to.layers.includes(l))) {
    const tracks = walkaroundRoute(doc, {
      widthMm: options.widthMm,
      clearanceMm: options.clearanceMm,
      netId: from.netId,
      start: from.point,
      end: to.point,
      layer,
      mode: "45deg",
    });
    if (tracks.length) {
      candidates.push({ tracks, vias: [] });
    }
  }
  return candidates.toSorted((a, b) => pathCost(a, options) - pathCost(b, options));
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

function tryCandidates(state: State, pair: Pair, candidates: Path[], mark: number): boolean {
  for (const candidate of candidates) {
    if (verify(state, pair, candidate)) {
      state.blockers.length = mark;
      return true;
    }
  }
  return false;
}

function exhausted(state: State, pair: Pair, detours: Path[], mark: number) {
  if (detours.length && tryCandidates(state, pair, detours, mark)) {
    return true;
  }
  state.blockers.push({
    ...endpoints(pair),
    code: "search-limit",
    itemIds: [pair.from.id, pair.to.id],
  });
  return false;
}

function trySearch(
  doc: BoardDocument,
  state: State,
  pair: Pair,
  options: RouteOptions,
  limit: Budget,
  mark: number,
) {
  const walks = walkPaths(doc, pair, options);
  const direct = walks.filter((path) => path.tracks.length <= 2);
  if (direct.length && tryCandidates(state, pair, direct, mark)) {
    return true;
  }
  const detours = walks.filter((path) => path.tracks.length > 2);
  if (!limit.remaining) {
    return exhausted(state, pair, detours, mark);
  }
  const search = new GridSearch(doc, pair, options);
  const path = search.run(limit);
  const ranked = [...detours, ...(path ? [path] : [])].toSorted(
    (a, b) => pathCost(a, options) - pathCost(b, options),
  );
  return ranked.length && tryCandidates(state, pair, ranked, mark)
    ? true
    : failed(state, pair, search, limit);
}

export function searchBoard(doc: BoardDocument, netId: string, gap = 0) {
  if (doc.stackup.layers !== 2 || !doc.routes.zones.length) {
    return doc;
  }
  const zones = doc.routes.zones.filter(
    (z) => z.netId === netId || gap > Math.max(z.clearanceMm, clearance(doc, netId, z.netId)),
  );
  return zones.length === doc.routes.zones.length
    ? doc
    : { ...doc, routes: { ...doc.routes, zones } };
}

function connect(state: State, pair: Pair, options: RouteOptions, limit: Budget) {
  const mark = state.blockers.length;
  const doc = searchBoard(state.doc, pair.from.netId, state.clearanceMm);
  if (trySearch(doc, state, pair, options, limit, mark)) {
    return true;
  }
  return doc !== state.doc && trySearch(state.doc, state, pair, options, limit, mark);
}

function failed(state: State, pair: Pair, search: GridSearch, limit: Budget) {
  const blockers = search.blockers();
  state.blockers.push(...blockers.map((b) => ({ ...endpoints(pair), ...b })));
  if (!limit.remaining || !blockers.length) {
    const code = limit.remaining ? "no-path" : "search-limit";
    state.blockers.push({ ...endpoints(pair), code, itemIds: [pair.from.id, pair.to.id] });
  }
  return false;
}

function joined(doc: BoardDocument, { from, to }: Pair) {
  const { route, groups } = getBoardCopper(doc);
  const a = route.find((p) => p.id === from.id && p.pad === from.pad);
  const b = route.find((p) => p.id === to.id && p.pad === to.pad);
  return a && b && groups.root(a) === groups.root(b);
}

function splitCopper(before: BoardDocument, after: BoardDocument) {
  if (!before.routes.zones.length) {
    return undefined;
  }
  const original = getBoardCopper(before);
  const next = getBoardCopper(after);
  const items = Map.groupBy(next.route, (item) => item.id);
  const groups = new Map<Copper, Copper>();
  return original.route.find((item) => {
    const matched = items.get(item.id)?.find((i) => i.pad === item.pad);
    if (!matched) {
      return true;
    }
    const root = original.groups.root(item);
    const joinedTo = next.groups.root(matched);
    if (groups.has(root) && groups.get(root) !== joinedTo) {
      return true;
    }
    groups.set(root, joinedTo);
    return false;
  });
}

type RouteRefill = { ops: BoardOp[] } | { splitNetId: string } | { issue: DrcViolation };

export function refillRouteOps(doc: BoardDocument, ops: BoardOp[]): RouteRefill {
  if (doc.stackup.layers !== 2 || !doc.routes.zones.length || !ops.length) {
    return { ops };
  }
  const before = initial(doc);
  const after = append(before.doc, {
    tracks: ops.flatMap((op) => (op.op === "add-track" ? [op.track] : [])),
    vias: ops.flatMap((op) => (op.op === "add-via" ? [op.via] : [])),
  });
  const split = splitCopper(before.doc, after);
  if (split) {
    return { splitNetId: split.netId };
  }
  const [issue] = newErrors(before.drc, runDrc(after));
  return issue ? { issue } : { ops: operations(doc, after) };
}

function refillBlocker(doc: BoardDocument, path: Path, gap = 0) {
  if (!doc.routes.zones.length || gap <= doc.rules.minClearanceMm) {
    return undefined;
  }
  const { route, zone } = getBoardCopper(doc);
  const ids = new Set([...path.tracks, ...path.vias].map((item) => item.id));
  for (const item of route.filter((i) => ids.has(i.id))) {
    const halo = expandCopper(item, gap);
    const hit = zone.find(
      (z) => z.netId !== item.netId && commonLayer(z, item) && overlaps(halo, z.paths),
    );
    if (hit) {
      return { code: "clearance", layer: hit.layers[0], itemIds: [hit.id] };
    }
  }
  return undefined;
}

function verify(state: State, pair: Pair, path: Path) {
  const doc = append(state.doc, path);
  const blocker = refillBlocker(doc, path, state.clearanceMm);
  if (blocker) {
    state.blockers.push({ ...endpoints(pair), ...blocker });
    return false;
  }
  return acceptRoute(state, pair, doc);
}

function acceptRoute(state: State, pair: Pair, doc: BoardDocument) {
  const drc = runDrc(doc);
  const errors = newErrors(state.drc, drc);
  if (
    !joined(doc, pair) ||
    drc.unroutedCount >= state.drc.unroutedCount ||
    splitCopper(state.doc, doc)
  ) {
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

function invalidVia(doc: BoardDocument, net: Net, options: RouteOptions) {
  const { rules } = doc;
  const minDrill = Math.max(rules.minViaDrillMm, net.viaDrillMm ?? 0);
  const drill = options.viaDrillMm ?? minDrill;
  const minDiameter = Math.max(rules.minViaDiameterMm, net.viaDiameterMm ?? 0);
  if (drill < minDrill) {
    return "drill-size";
  }
  if (options.viaDiameterMm !== undefined) {
    if (options.viaDiameterMm < minDiameter) {
      return "via-diameter";
    }
    if (nm((options.viaDiameterMm - drill) / 2) < nm(mechanicalRules(doc).viaRing)) {
      return "annular-ring";
    }
  }
  return undefined;
}

function finiteSizes(options: RouteOptions) {
  return [
    options.gridMm,
    options.viaCost,
    options.clearanceMm,
    options.widthMm,
    options.viaDrillMm,
    options.viaDiameterMm,
  ].every((v) => v === undefined || Number.isFinite(v));
}

function invalidLimit({ maxNodes = 50_000 }: RouteOptions) {
  return !Number.isSafeInteger(maxNodes) || maxNodes < 1;
}

function invalidSearch(options: RouteOptions) {
  const { gridMm = defaultPitch, viaCost = defaultViaCost, clearanceMm = 0 } = options;
  return (
    !finiteSizes(options) ||
    nm(gridMm) < 1 ||
    viaCost < 0 ||
    invalidLimit(options) ||
    clearanceMm < 0
  );
}

function invalid(doc: BoardDocument, net: Net | undefined, options: RouteOptions) {
  if (!net) {
    return "unknown-net";
  }
  if (doc.stackup.layers !== 2) {
    return "unsupported-stackup";
  }
  if (invalidSearch(options)) {
    return "invalid-options";
  }
  const min = Math.max(doc.rules.minTrackWidthMm, net.minWidthMm ?? 0);
  if ((options.widthMm ?? min) < min) {
    return "track-width";
  }
  return invalidVia(doc, net, options);
}

function rejected(doc: BoardDocument, ids: string[], blockers: RouteBlocker[]) {
  return result(doc, { doc, drc: runDrc(doc), blockers }, ids);
}

function validate(doc: BoardDocument, ids: string[], options: RouteAllOptions) {
  const { maxRetries = 3 } = options;
  const invalidRetries = !Number.isSafeInteger(maxRetries) || maxRetries < 0;
  return ids.flatMap((netId) => {
    const net = doc.nets.find((n) => n.id === netId);
    const code = invalidRetries ? "invalid-options" : invalid(doc, net, options);
    return code ? [{ netId, code, itemIds: [netId] }] : [];
  });
}

function endpointNet(a?: Copper, b?: Copper) {
  return a?.netId ?? b?.netId ?? "";
}

function resolvePair(doc: BoardDocument, from: PadRef, to: PadRef): Pair | RouteBlocker {
  const a = padAt(doc, from);
  const b = padAt(doc, to);
  if (a && b && a.netId && a.netId === b.netId) {
    return { from: a, to: b };
  }
  const code = a && b ? "net-mismatch" : "unknown-pad";
  const netId = endpointNet(a, b);
  return { netId, code, from, to, itemIds: [from.componentId, to.componentId] };
}

export function routeConnection(
  doc: BoardDocument,
  from: PadRef,
  to: PadRef,
  options: RouteOptions = {},
): RouteResult {
  const pair = resolvePair(doc, from, to);
  if ("code" in pair) {
    return rejected(doc, [], [pair]);
  }
  const { netId } = pair.from;
  const issues = validate(doc, [netId], options);
  if (issues.length) {
    return rejected(doc, [netId], issues);
  }
  const state = initial(doc, options);
  if (!joined(state.doc, pair)) {
    connect(state, pair, options, budget(options));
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

function tryPairs(state: State, pending: Pair[], options: RouteOptions, limit: Budget): boolean {
  for (const [i, pair] of pending.entries()) {
    const left = pending.length - i;
    const share = limit.remaining > 0 ? Math.max(1, Math.floor(limit.remaining / left)) : 0;
    const pairBudget: Budget = { remaining: share };
    const connected = connect(state, pair, options, pairBudget);
    limit.remaining -= share - pairBudget.remaining;
    if (connected) {
      return true;
    }
  }
  return false;
}

function joinNet(state: State, netId: string, options: RouteOptions) {
  const start = state.blockers.length;
  const limit = budget(options);
  while (tryPairs(state, pairs(state.doc, netId), options, limit)) {
    state.blockers.length = start;
  }
}

export function routeNet(
  doc: BoardDocument,
  netId: string,
  options: RouteOptions = {},
): RouteResult {
  return routeAll(doc, { ...options, netIds: [netId] });
}

function priority(doc: BoardDocument, net: Net) {
  const width = Math.max(doc.rules.minTrackWidthMm, net.minWidthMm ?? 0);
  const gap = Math.max(doc.rules.minClearanceMm, net.clearanceMm ?? 0);
  return width + 2 * gap;
}

function order(doc: BoardDocument, options: RouteAllOptions) {
  const ranks = new Map(doc.nets.map((n) => [n.id, priority(doc, n)]));
  const ids = new Set(options.netIds ?? ranks.keys());
  return [...ids].toSorted((a, b) => (ranks.get(b) ?? 0) - (ranks.get(a) ?? 0));
}

function runPass(state: State, ids: string[], options: RouteAllOptions, attempt: number) {
  for (const netId of ids) {
    joinNet(state, netId, options);
    const { airwires, unroutedCount } = getBoardCopper(state.doc).connectivity;
    options.onProgress?.({
      attempt,
      netId,
      netAirwires: airwires.filter((w) => w.netId === netId).length,
      remainingAirwires: unroutedCount,
    });
  }
}

function retry(best: State, conflict: Conflict, options: RouteAllOptions, attempt: number) {
  const candidate = initial(without(best.doc, conflict.remove), options);
  const pending = new Set([...conflict.order, ...best.blockers.map((b) => b.netId)]);
  runPass(candidate, [...pending], options, attempt);
  if (
    candidate.drc.unroutedCount >= best.drc.unroutedCount ||
    newErrors(best.drc, candidate.drc).length
  ) {
    return best;
  }
  const { brokenNets } = getBoardCopper(candidate.doc).connectivity;
  const previous = getBoardCopper(best.doc).connectivity.brokenNets;
  return brokenNets.some((id) => !previous.includes(id)) ? best : candidate;
}

function recover(doc: BoardDocument, first: State, ids: string[], options: RouteAllOptions) {
  const locked = protectedIds(doc, options);
  let best = first;
  let queue = conflicts(best.doc, best.blockers, ids, locked);
  for (let attempt = 1; attempt <= Math.min(options.maxRetries ?? 3, 8); attempt += 1) {
    const conflict = queue.shift();
    if (!conflict) {
      break;
    }
    const candidate = retry(best, conflict, options, attempt);
    if (candidate !== best) {
      best = candidate;
      queue = conflicts(best.doc, best.blockers, ids, locked);
    }
  }
  return best;
}

export function routeAll(doc: BoardDocument, options: RouteAllOptions = {}): RouteResult {
  const ids = order(doc, options);
  const issues = validate(doc, ids, options);
  if (issues.length) {
    return rejected(doc, ids, issues);
  }
  const first = initial(doc, options);
  runPass(first, ids, options, 0);
  const best = ids.length > 1 ? recover(doc, first, ids, options) : first;
  return result(doc, best, ids);
}

export function ripUp(doc: BoardDocument, netId: string, options: RouteOwnership): RouteResult {
  if (!doc.nets.some((n) => n.id === netId)) {
    return rejected(doc, [], [{ netId, code: "unknown-net", itemIds: [netId] }]);
  }
  const locked = protectedIds(doc, options);
  const routes = editable(doc, locked).filter(([root]) => root.netId === netId);
  const remove = new Set(routes.flatMap(([, items]) => items.map((i) => i.id)));
  const state = initial(without(doc, remove));
  const remaining = getBoardCopper(state.doc).route.filter(
    (i) => i.netId === netId && (i.track || i.via),
  );
  if (remaining.length) {
    state.blockers.push({ netId, code: "locked", itemIds: remaining.map((i) => i.id) });
  }
  return result(doc, state, [netId]);
}
