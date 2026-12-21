import { z } from "zod";

import {
  generateFootprint,
  listFootprintFamilies,
  searchFootprints,
} from "../../shared/footprints/catalog.ts";
import { createComponent } from "../../shared/model/placement.ts";
import { nmToPoint, pointToNm } from "../../shared/model/units.ts";
import { padLayers, resolvePadPosition } from "../../shared/routing/connectivity.ts";
import type { BoardDocument, BoardOp, ComponentInstance, EmbeddedFootprint } from "../../types.ts";
import { component, edit, fail, id, location, stamp, tool } from "./contract.ts";

const families = new Map(listFootprintFamilies().map((f) => [f.id, f]));
const parameter = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const part = z.strictObject({ partId: id, params: z.record(id, parameter).optional() });
const pose = {
  at: location.optional(),
  side: component.side.optional(),
  rotDeg: component.rotDeg.optional(),
};
const placement = part.extend({ ...pose, ref: id.optional(), value: id.optional() });
const movement = z
  .strictObject({ componentId: id, ...pose })
  .refine(
    (m) => m.at !== undefined || m.side !== undefined || m.rotDeg !== undefined,
    "Supply at, side or rotDeg",
  );
type Placement = z.infer<typeof placement>;

export function findComponent(
  doc: BoardDocument,
  componentId: string,
  op = 0,
  path = "componentId",
) {
  const found = doc.components.find((c) => c.id === componentId);
  if (!found) {
    fail("unknown_component", "Use a component ID from inspect_board.", path, componentId, op);
  }
  return found;
}

export function unlocked(c: ComponentInstance, op: number, path = "componentId") {
  if (c.locked) {
    fail("locked", `${c.ref} is locked.`, path, c.id, op);
  }
}

export function describe(doc: BoardDocument, c: ComponentInstance) {
  const fp = doc.footprints[c.footprintId];
  const pads = fp?.pads.map((p) => ({
    number: p.number,
    ...resolvePadPosition(c, p),
    layers: padLayers(doc, p, c.side === "bottom"),
    mount: p.mount,
    widthMm: p.widthMm,
    heightMm: p.heightMm,
  }));
  const { id: componentId, ref, value, side, x, y, rotDeg, locked, pinNets, footprintId } = c;
  return {
    id: componentId,
    ref,
    value,
    side,
    x,
    y,
    rotDeg,
    locked,
    pinNets,
    footprintId,
    partId: fp?.family,
    pads,
  };
}

function catalogPart({ partId, params }: z.infer<typeof part>, op: number) {
  if (!families.has(partId)) {
    fail("unknown_part", "Use partId from search_parts.", "partId", partId, op);
  }
  try {
    return generateFootprint(partId, params);
  } catch (error) {
    const hint = error instanceof Error ? error.message : "Check the part parameters.";
    return fail("invalid_params", hint, "params", params, op);
  }
}

function search(query: string, limit: number) {
  const seen = new Set<string>();
  const parts = [];
  for (const match of searchFootprints(query)) {
    const { familyId: partId, params } = match;
    if (!seen.has(partId)) {
      seen.add(partId);
      parts.push({ partId, ...families.get(partId), suggestedParams: params, mapping: "unknown" });
    }
    if (parts.length >= limit) {
      break;
    }
  }
  return parts;
}

function prefix(fp: EmbeddedFootprint) {
  if (fp.family.endsWith("-led")) {
    return "D";
  }
  const group = families.get(fp.family)?.group;
  if (group === "connectors") {
    return "J";
  }
  return group?.endsWith("passives") ? "R" : "U";
}

function origin(doc: BoardDocument, at: Placement["at"], op: number) {
  if (!at || !("relativeTo" in at)) {
    return at;
  }
  const anchor = [...doc.components, ...doc.board.mountingHoles].find(
    (item) => item.id === at.relativeTo,
  );
  if (!anchor) {
    fail(
      "unknown_anchor",
      "Use a component or mounting hole ID.",
      "at.relativeTo",
      at.relativeTo,
      op,
    );
  }
  return nmToPoint(pointToNm({ x: anchor.x + at.dx, y: anchor.y + at.dy }));
}

function instance(doc: BoardDocument, fp: EmbeddedFootprint, p: Placement, op: number) {
  if (p.ref && doc.components.some((c) => c.ref.toUpperCase() === p.ref?.toUpperCase())) {
    fail("duplicate_ref", "Use a unique reference or omit ref.", "ref", p.ref, op);
  }
  const at = origin(doc, p.at, op);
  try {
    const c = createComponent(doc, fp, {
      prefix: prefix(fp),
      at,
      value: p.value,
      side: p.side,
      rotDeg: p.rotDeg,
    });
    return { ...c, ref: p.ref ?? c.ref };
  } catch (error) {
    return fail(
      "placement",
      error instanceof Error ? error.message : "Supply coordinates.",
      "at",
      p.at,
      op,
    );
  }
}

function place(board: BoardDocument, placements: Placement[]) {
  const ops: BoardOp[] = [];
  const doc = { ...board, components: [...board.components], footprints: { ...board.footprints } };
  const components = placements.map((p, i) => {
    const generated = catalogPart(p, i);
    const existing = doc.footprints[generated.id];
    const fp = existing ?? generated;
    if (!existing) {
      doc.footprints[fp.id] = fp;
      ops.push({ op: "upsert-footprint", footprint: fp });
    }
    const c = instance(doc, fp, p, i);
    doc.components.push(c);
    ops.push({ op: "add-component", component: c });
    return describe(doc, c);
  });
  return { ops, data: { components } };
}

function move(doc: BoardDocument, moves: z.infer<typeof movement>[]) {
  const ops: BoardOp[] = [];
  const updated = new Map<string, ComponentInstance>();
  for (const [i, m] of moves.entries()) {
    const c = updated.get(m.componentId) ?? findComponent(doc, m.componentId, i);
    unlocked(c, i);
    const at = origin(doc, m.at, i);
    const patch = { ...at, side: m.side ?? c.side, rotDeg: m.rotDeg ?? c.rotDeg };
    ops.push({ op: "update-component", id: c.id, patch });
    updated.set(c.id, { ...c, ...patch });
  }
  const components = [...updated.values()].map((c) => describe(doc, c));
  return { ops, data: { components } };
}

export const partTools = {
  search_parts: tool(
    "Find footprint families, packages, suggested parameters and pin mapping status.",
    z.strictObject({ query: z.string(), limit: z.int().min(1).max(50).default(10) }),
    (_, args) => ({ data: { parts: search(args.query, args.limit) } }),
  ),
  inspect_part: tool(
    "Generate a catalog variant and inspect its local lands and mapping evidence.",
    part,
    (_, args) => {
      const { name, id: footprintId, pads, courtyard, mount } = catalogPart(args, 0);
      return {
        data: {
          ...args,
          name,
          footprintId,
          pads,
          courtyard,
          mount,
          mapping: "unknown",
          parameters: families.get(args.partId)?.params,
        },
      };
    },
  ),
  place_components: edit(
    "Place catalog parts in mm. Omit at for automatic placement, or use relativeTo with a component ID.",
    stamp.extend({ components: z.array(placement).min(1) }),
    ({ workingDocument }, args) => place(workingDocument, args.components),
  ),
  move_components: edit(
    "Move or rotate components or change sides. Relative offsets use the current draft in mm.",
    stamp.extend({ components: z.array(movement).min(1) }),
    ({ workingDocument }, args) => move(workingDocument, args.components),
  ),
};
