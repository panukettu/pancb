import type { BoardDocument, BoardOp } from "../../types.ts";
import type { RouteBlocker, RouteOwnership } from "./autoroute.ts";
import { copperGroups, getBoardCopper } from "./connectivity.ts";

function routeIds(doc: BoardDocument) {
  return new Set([...doc.routes.tracks, ...doc.routes.vias].map((item) => item.id));
}

export function operations(before: BoardDocument, after: BoardDocument) {
  const ops: BoardOp[] = [];
  const original = routeIds(before);
  const final = routeIds(after);
  for (const track of before.routes.tracks.filter((t) => !final.has(t.id))) {
    ops.push({ op: "remove-track", id: track.id });
  }
  for (const via of before.routes.vias.filter((v) => !final.has(v.id))) {
    ops.push({ op: "remove-via", id: via.id });
  }
  for (const track of after.routes.tracks.filter((t) => !original.has(t.id))) {
    ops.push({ op: "add-track", track });
  }
  for (const via of after.routes.vias.filter((v) => !original.has(v.id))) {
    ops.push({ op: "add-via", via });
  }
  return [...ops, ...zoneOps(before, after)];
}

function zoneOps(before: BoardDocument, after: BoardDocument) {
  const ops: BoardOp[] = [];
  for (const [i, zone] of after.routes.zones.entries()) {
    if (
      JSON.stringify(zone.filledPolygons) !== JSON.stringify(before.routes.zones[i]?.filledPolygons)
    ) {
      ops.push({ op: "upsert-zone", zone });
    }
  }
  return ops;
}

export interface Conflict {
  order: string[];
  remove: Set<string>;
}

export function protectedIds(doc: BoardDocument, options: RouteOwnership) {
  return routeIds(doc)
    .difference(new Set(options.draftRouteIds))
    .union(new Set(options.lockedRouteIds));
}

export function editable(doc: BoardDocument, locked: Set<string>) {
  const routes = getBoardCopper(doc).route.filter((i) => i.via || i.track);
  const groups = copperGroups(routes);
  const grouped = Map.groupBy(routes, (item) => groups.root(item));
  return [...grouped].filter(([, items]) => items.every((i) => !locked.has(i.id)));
}

export function conflicts(
  doc: BoardDocument,
  blockers: RouteBlocker[],
  ids: string[],
  locked: Set<string>,
) {
  if (!blockers.length) {
    return [];
  }
  const routes = editable(doc, locked);
  const candidates: Conflict[] = [];
  for (const [netId, hits] of Map.groupBy(blockers, (b) => b.netId)) {
    const blocked = new Set(hits.flatMap((b) => b.itemIds));
    const hitsOnRoutes = routes.filter(
      ([root, group]) =>
        root.netId !== netId && ids.includes(root.netId) && group.some((i) => blocked.has(i.id)),
    );
    for (const [root, group] of hitsOnRoutes) {
      candidates.push({ order: [netId, root.netId], remove: new Set(group.map((i) => i.id)) });
    }
  }
  return candidates;
}

export function without(doc: BoardDocument, remove: Set<string>): BoardDocument {
  const tracks = doc.routes.tracks.filter((t) => !remove.has(t.id));
  const vias = doc.routes.vias.filter((v) => !remove.has(v.id));
  return { ...doc, routes: { ...doc.routes, tracks, vias } };
}
