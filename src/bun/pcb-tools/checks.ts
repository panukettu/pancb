import { z } from "zod";

import { runDrc } from "../../shared/drc/drc.ts";
import { circuitComponents } from "../../shared/electrical.ts";
import { deriveBoardOps } from "../../shared/model/patch-diff.ts";
import { pinRouting } from "../../shared/pin-routing.ts";
import { getBoardCopper } from "../../shared/routing/connectivity.ts";
import {
  computeConnectivity,
  fillAllZones,
  resolvePadPosition,
} from "../../shared/routing/index.ts";
import type { BoardDocument } from "../../types.ts";
import type { DraftBlocker } from "../design-draft.ts";
import { edit, fail, id, publish, stamp, tool, writable, type Context } from "./contract.ts";
import { findComponent } from "./parts.ts";

function pinsOf(doc: BoardDocument) {
  const routing = pinRouting(doc);
  return circuitComponents(doc).flatMap(({ component, pins }) =>
    pins.map((pin) => ({
      componentId: component.id,
      ref: component.ref,
      number: pin.number,
      netId: pin.net?.id ?? null,
      positions: pin.pads.map((p) => resolvePadPosition(component, p)),
      routing: routing.get(component.id)?.get(pin.number),
      function: null,
    })),
  );
}

type Pin = ReturnType<typeof pinsOf>[number];

function pinBlockers(pins: Pin[], code: string, message: string): DraftBlocker[] {
  return pins.map((p) => ({
    code,
    message: `${p.ref}.${p.number} ${message}`,
    itemIds: [p.componentId],
  }));
}

function islands(doc: BoardDocument) {
  const { copper, groups } = getBoardCopper(doc);
  const pads = copper.filter((item) => item.kind === "pad");
  const nets = Map.groupBy(pads, (p) => p.netId);
  return doc.nets.map(({ id: netId }) => {
    const connected = Map.groupBy(nets.get(netId) ?? [], (p) => groups.root(p));
    return { netId, groups: [...connected.values()].map((group) => group.map((p) => p.ref)) };
  });
}

function check(doc: BoardDocument) {
  const pins = pinsOf(doc);
  const unassigned = pins.filter((p) => !p.netId);
  const unknownFunctions = pins.filter((p) => !p.function);
  const connectivity = computeConnectivity(doc);
  const drc = runDrc(doc);
  const errors = drc.violations.filter((v) => v.severity === "error");
  const blockers: DraftBlocker[] = [
    ...pinBlockers(unassigned, "unassigned", "has no assigned net."),
    ...pinBlockers(unknownFunctions, "unknown_function", "has no verified pin function."),
    ...errors.map(({ code, message, itemIds }) => ({ code, message, itemIds })),
  ];
  return { pins, unassigned, unknownFunctions, connectivity, groups: islands(doc), drc, blockers };
}

function refill(doc: BoardDocument) {
  const filled = fillAllZones(doc);
  const zones = filled.routes.zones.map((zone) => ({
    id: zone.id,
    layer: zone.layer,
    polygons: zone.filledPolygons?.length,
  }));
  return { ops: deriveBoardOps(doc, filled), data: { zones } };
}

async function validate(ctx: Context, args: z.infer<typeof stamp>) {
  writable(ctx, args);
  const update = await publish(ctx, ({ workingDocument }) => refill(workingDocument));
  const checks = check(update.document);
  ctx.drafts.recordDrcResult(args.draftId, update.data.version, checks.drc);
  return { data: { ...update.data, ...checks } };
}

const submission = stamp.extend({ label: id.optional() });

async function submit(ctx: Context, args: z.infer<typeof submission>) {
  writable(ctx, args);
  const { document } = await publish(ctx, () => ({ ops: [] }));
  ctx.signal?.throwIfAborted();
  const { drafts } = ctx;
  const { blockers, drc: _, ...details } = check(fillAllZones(document));
  const result = await drafts.submit({
    draftId: args.draftId,
    expectedVersion: args.version,
    label: args.label,
    refillZones: true,
    completion: blockers.length ? "incomplete" : "ready",
    blockers,
  });
  if (!result.ok) {
    fail(result.code, result.error);
  }
  const { reviewId, previewVersion, completion, proposal, drcBefore, drcAfter } = result.review;
  const { addedIds, movedIds, removedIds } = proposal;
  const changes = { addedIds, movedIds, removedIds, operations: proposal.patch.ops.length };
  return {
    data: {
      reviewId,
      version: previewVersion,
      completion,
      blockers,
      changes,
      drcBefore,
      drcAfter,
      ...details,
    },
  };
}

export const checkTools = {
  inspect_pins: tool(
    "Inspect logical pin numbers, pad positions, assignments, functions and routing status.",
    z.strictObject({ componentId: id.optional() }),
    ({ snapshot }, args) => {
      if (args.componentId) {
        findComponent(snapshot.document, args.componentId);
      }
      const pins = pinsOf(snapshot.document).filter(
        (p) => !args.componentId || p.componentId === args.componentId,
      );
      return { data: { pins } };
    },
  ),
  refill_zones: edit("Refill all copper zones on both sides.", stamp, ({ workingDocument }) =>
    refill(workingDocument),
  ),
  validate_board: tool(
    "Refill zones and check pin coverage, mapping evidence, connectivity and DRC.",
    stamp,
    validate,
  ),
  submit_proposal: tool(
    "Recheck and freeze this draft for user review, including remaining blockers. Ends edits.",
    submission,
    submit,
  ),
};
