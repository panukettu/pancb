import type {
  ArtItem,
  BoardDocument,
  BoardMeta,
  BoardOp,
  BoardPatch,
  ClosedContour,
  ComponentInstance,
  EmbeddedFootprint,
  MountingHole,
  Point2D,
} from "../../types.ts";
import { serializeBoardDocument } from "./schema.ts";
import { mmToNm, nmToMm } from "./units.ts";

export interface DeriveBoardPatchOptions {
  label?: string;
  source?: BoardPatch["source"];
}

interface Identified {
  id: string;
}

interface ArrayDiffSpec<T extends Identified> {
  remove: (item: T) => BoardOp[];
  add: (item: T) => BoardOp;
  update?: (before: T, after: T) => BoardOp[] | null;
}

function sortedFields(_key: string, value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

function sameValue(before: unknown, after: unknown) {
  return (
    before === after || JSON.stringify(before, sortedFields) === JSON.stringify(after, sortedFields)
  );
}

export function sameBoardContent(before: BoardDocument, after: BoardDocument) {
  if (before === after) {
    return true;
  }
  return (
    serializeBoardDocument({ ...before, revision: 0 }) ===
    serializeBoardDocument({ ...after, revision: 0 })
  );
}

function hasRemovedKey<T extends object>(before: T, after: T) {
  for (const [key, value] of Object.entries(before)) {
    if (value !== undefined && Reflect.get(after, key) === undefined) {
      return true;
    }
  }
  return false;
}

function changedFields<T extends object>(before: T, after: T): Partial<T> {
  const patch: Partial<T> = {};
  for (const [key, value] of Object.entries(after)) {
    if (key !== "id" && !sameValue(Reflect.get(before, key), value)) {
      Reflect.set(patch, key, value);
    }
  }
  return patch;
}

function translatePoint(point: Point2D, delta: Point2D): Point2D {
  return {
    x: nmToMm(mmToNm(point.x) + mmToNm(delta.x)),
    y: nmToMm(mmToNm(point.y) + mmToNm(delta.y)),
  };
}

function shiftAnchoredItem(item: ArtItem, delta: Point2D): ArtItem {
  const { geometry } = item;
  if (geometry.kind === "radial-ticks") {
    const center = translatePoint({ x: geometry.cx, y: geometry.cy }, delta);
    return { ...item, geometry: { ...geometry, cx: center.x, cy: center.y } };
  }
  if (geometry.kind === "linear-ruler") {
    return { ...item, geometry: { ...geometry, ...translatePoint(geometry, delta) } };
  }
  return item;
}

function hasLockedAnchoredArt(art: ArtItem[], componentId: string) {
  return art.some(
    (item) =>
      item.anchorComponentId === componentId &&
      item.locked &&
      (item.geometry.kind === "radial-ticks" || item.geometry.kind === "linear-ruler"),
  );
}

function applyComponentMoveToArt(art: ArtItem[], componentId: string, delta: Point2D): ArtItem[] {
  if (!delta.x && !delta.y) {
    return art;
  }
  return art.map((item) =>
    item.anchorComponentId === componentId ? shiftAnchoredItem(item, delta) : item,
  );
}

function unlockComponent(item: ComponentInstance): BoardOp[] {
  return item.locked ? [{ op: "update-component", id: item.id, patch: { locked: false } }] : [];
}

function unlockArt(item: ArtItem): BoardOp[] {
  return item.locked ? [{ op: "update-art", id: item.id, patch: { locked: false } }] : [];
}

function updateComponentOps(
  artState: { items: ArtItem[] },
  before: ComponentInstance,
  after: ComponentInstance,
): BoardOp[] | null {
  const moved = before.x !== after.x || before.y !== after.y;
  if (hasRemovedKey(before, after) || (moved && hasLockedAnchoredArt(artState.items, before.id))) {
    return null;
  }
  if (moved) {
    const delta = { x: after.x - before.x, y: after.y - before.y };
    artState.items = applyComponentMoveToArt(artState.items, before.id, delta);
  }
  const patch = changedFields(before, after);
  if (before.locked && after.locked) {
    return [
      { op: "update-component", id: before.id, patch: { locked: false } },
      { op: "update-component", id: before.id, patch: { ...patch, locked: true } },
    ];
  }
  return [{ op: "update-component", id: before.id, patch }];
}

function updateArtOps(before: ArtItem, after: ArtItem): BoardOp[] | null {
  if (hasRemovedKey(before, after)) {
    return null;
  }
  const patch = changedFields(before, after);
  if (before.locked && after.locked) {
    return [
      { op: "update-art", id: before.id, patch: { locked: false } },
      { op: "update-art", id: before.id, patch: { ...patch, locked: true } },
    ];
  }
  return [{ op: "update-art", id: before.id, patch }];
}

function updateHoleOps(before: MountingHole, after: MountingHole): BoardOp[] | null {
  if (hasRemovedKey(before, after)) {
    return null;
  }
  return [{ op: "update-mounting-hole", id: before.id, patch: changedFields(before, after) }];
}

function prefixStep<T extends Identified>(
  prev: T | undefined,
  next: T | undefined,
  update?: (before: T, after: T) => BoardOp[] | null,
): BoardOp[] | null {
  if (!prev || !next || prev.id !== next.id) {
    return null;
  }
  if (sameValue(prev, next)) {
    return [];
  }
  return update ? update(prev, next) : null;
}

function scanPrefix<T extends Identified>(
  remaining: T[],
  after: T[],
  update?: (before: T, after: T) => BoardOp[] | null,
) {
  const ops: BoardOp[] = [];
  let index = 0;
  const limit = Math.min(remaining.length, after.length);
  while (index < limit) {
    const step = prefixStep(remaining[index], after[index], update);
    if (!step) {
      break;
    }
    ops.push(...step);
    index += 1;
  }
  return { index, ops };
}

function diffById<T extends Identified>(
  before: T[],
  after: T[],
  spec: ArrayDiffSpec<T>,
): BoardOp[] {
  const afterIds = new Set(after.map((item) => item.id));
  const removed = before.filter((item) => !afterIds.has(item.id));
  const remaining = before.filter((item) => afterIds.has(item.id));
  const { index, ops: inPlace } = scanPrefix(remaining, after, spec.update);
  const removedOps = removed.toReversed().flatMap(spec.remove);
  const suffixRemove = remaining.slice(index).toReversed().flatMap(spec.remove);
  const suffixAdd = after.slice(index).map(spec.add);
  return [...removedOps, ...inPlace, ...suffixRemove, ...suffixAdd];
}

function metaOps(before: BoardMeta, after: BoardMeta): BoardOp[] {
  if (sameValue(before, after)) {
    return [];
  }
  const meta = changedFields(before, after);
  if (before.author !== undefined && after.author === undefined) {
    meta.author = "";
  }
  return [{ op: "set-meta", meta }];
}

function settingsOps(before: BoardDocument, after: BoardDocument): BoardOp[] {
  const ops = metaOps(before.meta, after.meta);
  if (!sameValue(before.stackup, after.stackup)) {
    ops.push({ op: "set-stackup", stackup: after.stackup });
  }
  if (!sameValue(before.rules, after.rules)) {
    ops.push({ op: "set-rules", rules: after.rules });
  }
  return ops;
}

function cutoutOps(before: ClosedContour[], after: ClosedContour[]): BoardOp[] {
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    sameValue(before[prefix], after[prefix])
  ) {
    prefix += 1;
  }
  const remove = before
    .slice(prefix)
    .map((_, offset): BoardOp => ({ op: "remove-cutout", index: prefix + offset }))
    .toReversed();
  const add = after.slice(prefix).map((contour): BoardOp => ({ op: "add-cutout", contour }));
  return [...remove, ...add];
}

function mechanicalOps(before: BoardDocument, after: BoardDocument): BoardOp[] {
  const from = before.board;
  const to = after.board;
  if (sameValue(from, to)) {
    return [];
  }
  const outline: BoardOp[] = sameValue(from.outline, to.outline)
    ? []
    : [{ op: "set-outline", outline: to.outline }];
  return [
    ...outline,
    ...cutoutOps(from.cutouts, to.cutouts),
    ...diffById(from.slots, to.slots, {
      remove: ({ id }) => [{ op: "remove-slot", id }],
      add: (slot) => ({ op: "add-slot", slot }),
    }),
    ...diffById(from.mountingHoles, to.mountingHoles, {
      remove: ({ id }) => [{ op: "remove-mounting-hole", id }],
      add: (hole) => ({ op: "add-mounting-hole", hole }),
      update: updateHoleOps,
    }),
    ...diffById(from.panelFeatures, to.panelFeatures, {
      remove: ({ id }) => [{ op: "remove-panel-feature", id }],
      add: (feature) => ({ op: "add-panel-feature", feature }),
    }),
  ];
}

function footprintOps(
  before: Record<string, EmbeddedFootprint>,
  after: Record<string, EmbeddedFootprint>,
): BoardOp[] {
  const ops: BoardOp[] = [];
  for (const id of Object.keys(before)) {
    if (!Object.hasOwn(after, id)) {
      ops.push({ op: "remove-footprint", id });
    }
  }
  for (const [id, footprint] of Object.entries(after)) {
    if (!Object.hasOwn(before, id) || !sameValue(before[id], footprint)) {
      ops.push({ op: "upsert-footprint", footprint });
    }
  }
  return ops;
}

function electricalOps(before: BoardDocument, after: BoardDocument): BoardOp[] {
  const from = before.routes;
  const to = after.routes;
  return [
    ...diffById(before.nets, after.nets, {
      remove: ({ id }) => [{ op: "remove-net", id }],
      add: (net) => ({ op: "upsert-net", net }),
      update: (_, net) => [{ op: "upsert-net", net }],
    }),
    ...diffById(from.tracks, to.tracks, {
      remove: ({ id }) => [{ op: "remove-track", id }],
      add: (track) => ({ op: "add-track", track }),
    }),
    ...diffById(from.vias, to.vias, {
      remove: ({ id }) => [{ op: "remove-via", id }],
      add: (via) => ({ op: "add-via", via }),
    }),
    ...diffById(from.zones, to.zones, {
      remove: ({ id }) => [{ op: "remove-zone", id }],
      add: (zone) => ({ op: "upsert-zone", zone }),
      update: (_, zone) => [{ op: "upsert-zone", zone }],
    }),
    ...diffById(before.keepouts, after.keepouts, {
      remove: ({ id }) => [{ op: "remove-keepout", id }],
      add: (keepout) => ({ op: "add-keepout", keepout }),
    }),
  ];
}

export function deriveBoardOps(before: BoardDocument, after: BoardDocument): BoardOp[] {
  if (sameBoardContent(before, after)) {
    return [];
  }
  const artState = { items: before.art };
  const componentOps = diffById(before.components, after.components, {
    remove: (item) => [...unlockComponent(item), { op: "remove-component", id: item.id }],
    add: (component) => ({ op: "add-component", component }),
    update: (prev, next) => updateComponentOps(artState, prev, next),
  });
  return [
    ...settingsOps(before, after),
    ...mechanicalOps(before, after),
    ...footprintOps(before.footprints, after.footprints),
    ...componentOps,
    ...electricalOps(before, after),
    ...diffById(artState.items, after.art, {
      remove: (item) => [...unlockArt(item), { op: "remove-art", id: item.id }],
      add: (art) => ({ op: "add-art", art }),
      update: updateArtOps,
    }),
  ];
}

export function deriveBoardPatch(
  before: BoardDocument,
  after: BoardDocument,
  options: DeriveBoardPatchOptions = {},
): BoardPatch {
  const patch: BoardPatch = {
    baseRevision: before.revision,
    ops: deriveBoardOps(before, after),
  };
  if (options.label !== undefined) {
    patch.label = options.label;
  }
  if (options.source !== undefined) {
    patch.source = options.source;
  }
  return patch;
}
