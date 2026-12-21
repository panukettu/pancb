import { z } from "zod";

import type { ArtItem, BoardDocument, BoardOp, ComponentInstance } from "../../types.ts";
import { edit, fail, id, stamp } from "./contract.ts";
import { findComponent, unlocked } from "./parts.ts";

const item = z.strictObject({
  kind: z.enum(["component", "art"]),
  id,
});
type RemovalRequest = z.infer<typeof item>;

type ResolvedRemoval =
  | { kind: "component"; op: number; item: ComponentInstance }
  | { kind: "art"; op: number; item: ArtItem };

function findArt(doc: BoardDocument, artId: string, op: number): ArtItem {
  const found = doc.art.find((a) => a.id === artId);
  if (!found) {
    fail(
      "unknown_art",
      "Use an art or label ID from inspect_board or inspect_selection.",
      "id",
      artId,
      op,
    );
  }
  if (found.locked) {
    fail("locked", `${found.name ?? found.id} is locked.`, "id", found.id, op);
  }
  return found;
}

function resolveRemoval(
  doc: BoardDocument,
  request: RemovalRequest,
  op: number,
  seen: Set<string>,
): ResolvedRemoval {
  if (seen.has(request.id)) {
    fail("duplicate_id", "List each item once.", "id", request.id, op);
  }
  seen.add(request.id);
  if (request.kind === "component") {
    const c = findComponent(doc, request.id, op, "id");
    unlocked(c, op, "id");
    return { kind: "component", op, item: c };
  }
  return { kind: "art", op, item: findArt(doc, request.id, op) };
}

function checkAnchoredArt(doc: BoardDocument, resolved: ResolvedRemoval[]) {
  const artIds = new Set(resolved.filter((r) => r.kind === "art").map((r) => r.item.id));
  for (const entry of resolved.filter((r) => r.kind === "component")) {
    const blocking = doc.art.filter(
      (a) => a.anchorComponentId === entry.item.id && !artIds.has(a.id),
    );
    if (blocking.length) {
      fail(
        "anchored_art",
        `${entry.item.ref} has anchored art (${blocking.map((a) => a.id).join(", ")}). Include those art IDs in remove_items.`,
        "id",
        entry.item.id,
        entry.op,
      );
    }
  }
}

function remove(doc: BoardDocument, requests: RemovalRequest[]) {
  const seen = new Set<string>();
  const resolved = requests.map((req, i) => resolveRemoval(doc, req, i, seen));
  checkAnchoredArt(doc, resolved);
  const artOps: BoardOp[] = resolved
    .filter((r) => r.kind === "art")
    .map((r) => ({ op: "remove-art", id: r.item.id }));
  const componentOps: BoardOp[] = resolved
    .filter((r) => r.kind === "component")
    .map((r) => ({ op: "remove-component", id: r.item.id }));
  const removed = resolved.map((r) =>
    r.kind === "component"
      ? { kind: r.kind, id: r.item.id, ref: r.item.ref }
      : { kind: r.kind, id: r.item.id, name: r.item.name },
  );
  return { ops: [...artOps, ...componentOps], data: { removed } };
}

export const removeItems = edit(
  "Remove unlocked components and art or labels by kind and ID. Components with anchored art require including those art IDs in the same call. Unrelated nets, routes and items remain untouched.",
  stamp.extend({ items: z.array(item).min(1) }),
  ({ workingDocument }, args) => remove(workingDocument, args.items),
);
