import type {
  ArtItem,
  BoardDocument,
  BoardSlot,
  PanelFeature,
  Net,
  TrackSegment,
  Via,
  CopperZone,
  Keepout,
  BoardOp,
  BoardPatch,
  ComponentInstance,
  MountingHole,
  PanProposalDiff,
  PatchErrorCode,
  PatchResult,
} from "../../types.ts";
import { deviceSourcingIssue } from "../footprints/devices.ts";
import { followAnchor } from "./anchored-art.ts";
import {
  boardDocumentSchema,
  boardItems,
  boardPatchSchema,
  sameBoardItem,
  CURRENT_SCHEMA_VERSION,
} from "./schema.ts";
import { mmToNm, nmToMm } from "./units.ts";

export interface PatchOptions {
  readOnly?: boolean;
}
interface Identified {
  id: string;
}
interface Lockable extends Identified {
  locked?: boolean;
}
type Edit = Extract<BoardOp, { patch: unknown }>;
type Restore<T> = (item: T) => BoardOp;
type Removal = (id: string) => BoardOp;

class PatchError extends Error {
  readonly code: PatchErrorCode;
  constructor(code: PatchErrorCode, message: string) {
    super(message);
    this.name = "PatchError";
    this.code = code;
  }
}

function lookup<T extends Identified>(items: T[], id: string) {
  const index = items.findIndex((i) => i.id === id);
  const item = items[index];
  if (!item) {
    throw new PatchError("not-found", `Missing ID ${id}`);
  }
  return { item, index };
}

function unlock(item: Lockable): BoardOp[] {
  if (!item.locked) {
    return [];
  }
  const { id } = item;
  return "ref" in item
    ? [{ op: "update-component", id, patch: { locked: false } }]
    : [{ op: "update-art", id, patch: { locked: false } }];
}

function collection<T extends Identified>(put: Restore<T>, drop: Removal) {
  return {
    add(items: T[], item: T): BoardOp[] {
      if (items.some((other) => other.id === item.id)) {
        throw new PatchError("validation", `Duplicate ID ${item.id}`);
      }
      items.push(item);
      return [...unlock(item), drop(item.id)];
    },
    upsert(items: T[], item: T): BoardOp[] {
      const index = items.findIndex((other) => other.id === item.id);
      const prior = items[index];
      if (!prior) {
        items.push(item);
        return [drop(item.id)];
      }
      items[index] = item;
      return [put(prior)];
    },
    remove(items: T[], id: string): BoardOp[] {
      const { item, index } = lookup(items, id);
      if ("locked" in item && item.locked) {
        throw new PatchError("locked", `Locked ID ${id}`);
      }
      items.splice(index, 1);
      // BoardOp adds append. Reinsert the suffix to retain draw order on serialized replay.
      const tail = items.slice(index);
      return [
        ...tail.toReversed().flatMap((next) => [...unlock(next), drop(next.id)]),
        put(item),
        ...tail.map(put),
      ];
    },
  };
}

const slots = collection<BoardSlot>(
  (slot) => ({ op: "add-slot", slot }),
  (id) => ({ op: "remove-slot", id }),
);
const holes = collection<MountingHole>(
  (hole) => ({ op: "add-mounting-hole", hole }),
  (id) => ({ op: "remove-mounting-hole", id }),
);
const features = collection<PanelFeature>(
  (feature) => ({ op: "add-panel-feature", feature }),
  (id) => ({ op: "remove-panel-feature", id }),
);
const nets = collection<Net>(
  (net) => ({ op: "upsert-net", net }),
  (id) => ({ op: "remove-net", id }),
);
const components = collection<ComponentInstance>(
  (component) => ({ op: "add-component", component }),
  (id) => ({ op: "remove-component", id }),
);
const tracks = collection<TrackSegment>(
  (track) => ({ op: "add-track", track }),
  (id) => ({ op: "remove-track", id }),
);
const vias = collection<Via>(
  (via) => ({ op: "add-via", via }),
  (id) => ({ op: "remove-via", id }),
);
const zones = collection<CopperZone>(
  (zone) => ({ op: "upsert-zone", zone }),
  (id) => ({ op: "remove-zone", id }),
);
const artwork = collection<ArtItem>(
  (art) => ({ op: "add-art", art }),
  (id) => ({ op: "remove-art", id }),
);
const keepouts = collection<Keepout>(
  (keepout) => ({ op: "add-keepout", keepout }),
  (id) => ({ op: "remove-keepout", id }),
);

function merge<T extends object>(item: T, patch: Partial<T>) {
  const updated = { ...item, ...patch };
  const previous: Partial<T> = {};
  for (const key in patch) {
    if (Object.hasOwn(patch, key)) {
      previous[key] = item[key];
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      Reflect.deleteProperty(updated, key);
    }
  }
  return { updated, previous };
}

function update<T extends Lockable>(items: T[], id: string, patch: Partial<NoInfer<T>>) {
  const { item, index } = lookup(items, id);
  if (item.locked && patch.locked !== false) {
    throw new PatchError("locked", `Locked ID ${id}`);
  }
  const { updated, previous } = merge(item, patch);
  items[index] = updated;
  return { item, updated, previous };
}

function platedHole(doc: BoardDocument, hole: MountingHole): MountingHole {
  if (!hole.plated || hole.padMm !== undefined) {
    return hole;
  }
  const ring = Math.max(0.5, doc.rules.minAnnularRingMm);
  return { ...hole, padMm: nmToMm(mmToNm(hole.drillMm + 2 * ring)) };
}

function editHole(doc: BoardDocument, id: string, patch: Partial<MountingHole>) {
  const holes = doc.board.mountingHoles;
  const { item } = lookup(holes, id);
  if (patch.plated === undefined || patch.plated === item.plated || "padMm" in patch) {
    return update(holes, id, patch);
  }
  const padMm = patch.plated ? platedHole(doc, { ...item, ...patch }).padMm : undefined;
  return update(holes, id, { ...patch, padMm });
}

function edit(doc: BoardDocument, op: Edit): BoardOp[] {
  const { id } = op;
  if (op.op === "update-mounting-hole") {
    const { previous } = editHole(doc, id, op.patch);
    return [{ op: op.op, id, patch: previous }];
  }
  if (op.op === "update-art") {
    const { updated, previous } = update(doc.art, id, op.patch);
    const restore: BoardOp = { op: op.op, id, patch: previous };
    return updated.locked && previous.locked === undefined
      ? [...unlock(updated), restore]
      : [restore];
  }
  return moveComponent(doc, op);
}

function moveComponent(doc: BoardDocument, op: OpMap["update-component"]): BoardOp[] {
  const { id } = op;
  const { item, updated, previous } = update(doc.components, id, op.patch);
  const moved = updated.x !== item.x || updated.y !== item.y;
  const restore: BoardOp[] = [{ op: op.op, id, patch: previous }];
  if (moved || updated.side !== item.side) {
    doc.art = doc.art.map((art) => {
      if (art.anchorComponentId !== id) {
        return art;
      }
      if (moved && art.locked) {
        throw new PatchError("locked", `Locked ID ${art.id}`);
      }
      const next = followAnchor(art, item, updated);
      if (moved && !sameOrigin(followAnchor(next, updated, item), art)) {
        restore.push({ op: "update-art", id: art.id, patch: { geometry: art.geometry } });
      }
      return next;
    });
  }
  return restore;
}

/** Moving rounds to 1 nm, so a finer original position cannot be recovered by moving back. */
function sameOrigin(a: ArtItem, b: ArtItem) {
  return JSON.stringify(a.geometry) === JSON.stringify(b.geometry);
}

function changeFootprint(
  doc: BoardDocument,
  op: Extract<BoardOp, { op: "upsert-footprint" | "remove-footprint" }>,
): BoardOp[] {
  const id = op.op === "remove-footprint" ? op.id : op.footprint.id;
  const prior = Object.hasOwn(doc.footprints, id) ? doc.footprints[id] : undefined;
  if (op.op === "remove-footprint") {
    if (!prior) {
      throw new PatchError("not-found", `Missing footprint ${id}`);
    }
    Reflect.deleteProperty(doc.footprints, id);
  } else {
    doc.footprints = { ...doc.footprints, [id]: op.footprint };
  }
  return prior ? [{ op: "upsert-footprint", footprint: prior }] : [{ op: "remove-footprint", id }];
}

function cutout(
  doc: BoardDocument,
  op: Extract<BoardOp, { op: "add-cutout" | "remove-cutout" }>,
): BoardOp[] {
  const { cutouts } = doc.board;
  const index = op.index ?? cutouts.length;
  if (index > cutouts.length) {
    throw new PatchError("not-found", "Invalid cutout index");
  }
  if (op.op === "add-cutout") {
    cutouts.splice(index, 0, op.contour);
    return [{ op: "remove-cutout", index }];
  }
  const [contour] = cutouts.splice(index, 1);
  if (!contour) {
    throw new PatchError("not-found", "Missing cutout");
  }
  return [{ op: "add-cutout", index, contour }];
}

type OpMap = { [Op in BoardOp as Op["op"]]: Op };
type Handlers = { [K in keyof OpMap]: (doc: BoardDocument, op: OpMap[K]) => BoardOp[] };
const handlers: Handlers = {
  "set-meta": (doc, op) => {
    const fields = op.meta.author === "" ? { ...op.meta, author: undefined } : op.meta;
    const { updated, previous } = merge(doc.meta, fields);
    doc.meta = updated;
    return [{ op: op.op, meta: previous }];
  },
  "set-rules": (doc, op) => {
    const { updated, previous } = merge(doc.rules, op.rules);
    doc.rules = updated;
    return [{ op: op.op, rules: previous }];
  },
  "set-stackup": (doc, op) => {
    const { updated, previous } = merge(doc.stackup, op.stackup);
    doc.stackup = updated;
    return [{ op: op.op, stackup: previous }];
  },
  "set-outline": (doc, op) => {
    const { outline } = doc.board;
    doc.board.outline = op.outline;
    return [{ op: op.op, outline }];
  },
  "add-cutout": cutout,
  "remove-cutout": cutout,
  "add-slot": (doc, op) => slots.add(doc.board.slots, op.slot),
  "remove-slot": (doc, op) => slots.remove(doc.board.slots, op.id),
  "add-mounting-hole": (doc, op) => holes.add(doc.board.mountingHoles, platedHole(doc, op.hole)),
  "update-mounting-hole": edit,
  "remove-mounting-hole": (doc, op) => holes.remove(doc.board.mountingHoles, op.id),
  "add-panel-feature": (doc, op) => features.add(doc.board.panelFeatures, op.feature),
  "remove-panel-feature": (doc, op) => features.remove(doc.board.panelFeatures, op.id),
  "upsert-net": (doc, op) => nets.upsert(doc.nets, op.net),
  "remove-net": (doc, op) => nets.remove(doc.nets, op.id),
  "upsert-footprint": changeFootprint,
  "remove-footprint": changeFootprint,
  "add-component": (doc, op) => components.add(doc.components, op.component),
  "update-component": edit,
  "remove-component": (doc, op) => components.remove(doc.components, op.id),
  "add-track": (doc, op) => tracks.add(doc.routes.tracks, op.track),
  "remove-track": (doc, op) => tracks.remove(doc.routes.tracks, op.id),
  "add-via": (doc, op) => vias.add(doc.routes.vias, op.via),
  "remove-via": (doc, op) => vias.remove(doc.routes.vias, op.id),
  "upsert-zone": (doc, op) => zones.upsert(doc.routes.zones, op.zone),
  "remove-zone": (doc, op) => zones.remove(doc.routes.zones, op.id),
  "add-art": (doc, op) => artwork.add(doc.art, op.art),
  "update-art": edit,
  "remove-art": (doc, op) => artwork.remove(doc.art, op.id),
  "add-keepout": (doc, op) => keepouts.add(doc.keepouts, op.keepout),
  "remove-keepout": (doc, op) => keepouts.remove(doc.keepouts, op.id),
};

type Operation<K extends keyof OpMap> = { [P in K]: OpMap[P] & { op: P } }[K];

function dispatch<K extends keyof OpMap>(doc: BoardDocument, op: Operation<K>) {
  return handlers[op.op](doc, op);
}

function draft(doc: BoardDocument): BoardDocument {
  const { board, routes } = doc;
  return {
    ...doc,
    revision: doc.revision + 1,
    board: {
      ...board,
      cutouts: [...board.cutouts],
      slots: [...board.slots],
      mountingHoles: [...board.mountingHoles],
      panelFeatures: [...board.panelFeatures],
    },
    routes: { tracks: [...routes.tracks], vias: [...routes.vias], zones: [...routes.zones] },
    components: [...doc.components],
    nets: [...doc.nets],
    art: [...doc.art],
    keepouts: [...doc.keepouts],
    footprints: { ...doc.footprints },
  };
}

export function boardChanges(before: BoardDocument, after: BoardDocument) {
  const from = new Map(boardItems(before).map((item) => [item.id, item]));
  const to = new Map(boardItems(after).map((item) => [item.id, item]));
  const addedIds = [...to.keys()].filter((id) => !from.has(id));
  const movedIds = [...to.values()]
    .filter((item) => {
      const previous = from.get(item.id);
      return previous && !sameBoardItem(previous, item);
    })
    .map((item) => item.id);
  const removedIds = [...from.keys()].filter((id) => !to.has(id));
  return { addedIds, movedIds, removedIds };
}

interface HistoryStep {
  from: symbol;
  to: symbol;
  changes: Partial<BoardDocument>;
  inverseOps: BoardOp[];
  affectedIds: string[];
}

const history = new WeakMap<BoardOp[], HistoryStep>();
const versions = new WeakMap<BoardDocument, symbol>();

function reuse<T extends object>(before: T, after: T): T {
  const keys = Object.keys(after);
  if (Object.keys(before).length !== keys.length) {
    return after;
  }
  return keys.every(
    (key) => Object.hasOwn(before, key) && Reflect.get(before, key) === Reflect.get(after, key),
  )
    ? before
    : after;
}

function reuseList<T>(before: T[], after: T[]) {
  return before.length === after.length && after.every((item, i) => item === before[i])
    ? before
    : after;
}

function shareGeometry(from: BoardDocument, to: BoardDocument) {
  const { board, routes } = from;
  to.board.cutouts = reuseList(board.cutouts, to.board.cutouts);
  to.board.slots = reuseList(board.slots, to.board.slots);
  to.board.panelFeatures = reuseList(board.panelFeatures, to.board.panelFeatures);
  to.board.mountingHoles = reuseList(board.mountingHoles, to.board.mountingHoles);
  to.board = reuse(board, to.board);
  to.routes.tracks = reuseList(routes.tracks, to.routes.tracks);
  to.routes.vias = reuseList(routes.vias, to.routes.vias);
  to.routes.zones = reuseList(routes.zones, to.routes.zones);
  to.routes = reuse(routes, to.routes);
}

function shareUnchanged(from: BoardDocument, to: BoardDocument) {
  shareGeometry(from, to);
  to.footprints = reuse(from.footprints, to.footprints);
  to.components = reuseList(from.components, to.components);
  to.keepouts = reuseList(from.keepouts, to.keepouts);
  to.nets = reuseList(from.nets, to.nets);
  to.art = reuseList(from.art, to.art);
}

function changes(from: BoardDocument, to: BoardDocument): Partial<BoardDocument> {
  return Object.fromEntries(
    Object.entries(to).filter(
      ([key, value]) => key !== "revision" && value !== Reflect.get(from, key),
    ),
  );
}

function freezeTree(value: unknown) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) {
      freezeTree(child);
    }
    Object.freeze(value);
  }
}

function remember(
  from: BoardDocument,
  to: BoardDocument,
  ops: BoardOp[],
  undo: BoardOp[],
  affectedIds: string[],
) {
  const inverseOps = structuredClone(undo);
  freezeTree(inverseOps);
  freezeTree(ops);
  Object.freeze(affectedIds);
  shareUnchanged(from, to);
  const previous = versions.get(from) ?? Symbol();
  const next = Symbol();
  versions.set(from, previous);
  versions.set(to, next);
  history.set(inverseOps, {
    from: next,
    to: previous,
    changes: changes(to, from),
    inverseOps: ops,
    affectedIds,
  });
  history.set(ops, {
    from: previous,
    to: next,
    changes: changes(from, to),
    inverseOps,
    affectedIds,
  });
  return inverseOps;
}

function replay(doc: BoardDocument, ops: BoardOp[], step: HistoryStep): PatchResult {
  const document = { ...doc, ...step.changes, revision: doc.revision + 1 };
  versions.set(document, step.to);
  const summary = {
    previousRevision: doc.revision,
    nextRevision: document.revision,
    appliedOps: ops.length,
    affectedIds: step.affectedIds,
  };
  return { ok: true, document, summary, inverseOps: step.inverseOps };
}

function sourcingChanged(old: ComponentInstance | undefined, part: ComponentInstance) {
  return (
    !old ||
    old.deviceId !== part.deviceId ||
    old.value !== part.value ||
    old.sourcing?.mpn !== part.sourcing?.mpn
  );
}

function checkSourcing(before: BoardDocument, after: BoardDocument) {
  const previous = new Map(before.components.map((c) => [c.id, c]));
  for (const part of after.components) {
    const changed = sourcingChanged(previous.get(part.id), part);
    const conflict = changed && deviceSourcingIssue(part);
    if (conflict) {
      throw new PatchError("validation", `${part.ref} ${conflict.message}`);
    }
  }
}

function transact(doc: BoardDocument, patch: BoardPatch): PatchResult {
  const document = draft(doc);
  const undo = patch.ops.map((op) => dispatch(document, op));
  const validation = boardDocumentSchema.safeParse(document);
  if (!validation.success) {
    const code = validation.error.issues.some(
      (issue) => issue.code === "custom" && issue.params?.["missingReference"] === true,
    )
      ? "not-found"
      : "validation";
    return { ok: false, code, error: validation.error.message };
  }
  checkSourcing(doc, document);
  const { addedIds, movedIds, removedIds } = boardChanges(doc, document);
  const affectedIds = [...addedIds, ...movedIds, ...removedIds];
  const summary = {
    previousRevision: doc.revision,
    nextRevision: document.revision,
    appliedOps: patch.ops.length,
    affectedIds,
  };
  const inverseOps = remember(doc, document, patch.ops, undo.toReversed().flat(), affectedIds);
  return { ok: true, document, inverseOps, summary };
}

export function applyBoardPatch(
  doc: BoardDocument,
  patch: BoardPatch,
  options: PatchOptions = {},
): PatchResult {
  if (options.readOnly || doc.schemaVersion > CURRENT_SCHEMA_VERSION) {
    return { ok: false, code: "read-only", error: "Board is read-only" };
  }
  if (patch.baseRevision !== doc.revision) {
    return { ok: false, code: "stale-revision", error: "Board revision changed" };
  }
  const step = history.get(patch.ops);
  if (step && versions.get(doc) === step.from) {
    return replay(doc, patch.ops, step);
  }
  return validateAndApply(doc, patch);
}

function validateAndApply(doc: BoardDocument, patch: BoardPatch): PatchResult {
  const parsed = boardPatchSchema.safeParse(patch);
  if (!parsed.success) {
    return { ok: false, code: "validation", error: parsed.error.message };
  }
  try {
    return transact(doc, parsed.data);
  } catch (error) {
    if (error instanceof PatchError) {
      return { ok: false, code: error.code, error: error.message };
    }
    if (error instanceof RangeError) {
      return { ok: false, code: "validation", error: error.message };
    }
    throw error;
  }
}

export function computeProposalDiff(before: BoardDocument, patch: BoardPatch): PanProposalDiff {
  const result = applyBoardPatch(before, patch);
  if (!result.ok) {
    throw new PatchError(result.code, result.error);
  }
  return {
    patch,
    ...boardChanges(before, result.document),
    drcBefore: 0,
    drcAfter: 0,
    previewDoc: result.document,
  };
}
