import { z } from "zod";

import { padMatchesPin } from "../../shared/footprints/pads.ts";
import {
  routeNet,
  routeAll,
  routeConnection,
  ripUp,
  type RouteResult,
} from "../../shared/routing/autoroute.ts";
import type { DraftExecutionContext } from "../design-draft.ts";
import { edit, id, padRef, stamp, fail } from "./contract.ts";
import { findComponent } from "./parts.ts";

const constraints = z.strictObject({
  widthMm: z.number().positive().optional(),
  clearanceMm: z.number().nonnegative().optional(),
  viaCost: z.number().nonnegative().optional(),
  viaDiameterMm: z.number().positive().optional(),
  viaDrillMm: z.number().positive().optional(),
  maxNodes: z.int().min(1).max(200_000).optional(),
  gridMm: z.number().min(0.000001).optional(),
});

function ownership({ baseDocument, workingDocument }: DraftExecutionContext) {
  const base = baseDocument.routes;
  const current = workingDocument.routes;
  const lockedRouteIds = [...base.tracks, ...base.vias].map((t) => t.id);
  const original = new Set(lockedRouteIds);
  const draftRouteIds = [...current.tracks, ...current.vias]
    .map((t) => t.id)
    .filter((key) => !original.has(key));
  return { draftRouteIds, lockedRouteIds };
}

const fields = new Map<string, keyof z.infer<typeof constraints>>([
  ["track-width", "widthMm"],
  ["drill-size", "viaDrillMm"],
  ["via-diameter", "viaDiameterMm"],
  ["annular-ring", "viaDiameterMm"],
]);

function routed(result: RouteResult, options?: z.infer<typeof constraints>) {
  for (const { code, netId } of result.blockers) {
    const field = fields.get(code);
    if (field) {
      fail(
        code,
        `Check the board and net ${netId} minimums, including annular ring.`,
        `constraints.${field}`,
        options?.[field],
      );
    }
    if (code === "net-mismatch") {
      fail(code, "Assign both pins to the same net first.", "to", result.blockers[0]?.to);
    }
  }
  const { ops, ...data } = result;
  const tracks = ops.flatMap((op) => (op.op === "add-track" ? [op.track] : []));
  const vias = ops.flatMap((op) => (op.op === "add-via" ? [op.via] : []));
  return { ops, data: { ...data, tracks, vias } };
}

function requireNet(ctx: DraftExecutionContext, netId: string, path = "netId") {
  if (!ctx.workingDocument.nets.some((net) => net.id === netId)) {
    fail("unknown_net", "Select a net ID from inspect_board.", path, netId);
  }
}

function endpoint(ctx: DraftExecutionContext, ref: z.infer<typeof padRef>, path: string) {
  const doc = ctx.workingDocument;
  const c = findComponent(doc, ref.componentId, 0, `${path}.componentId`);
  if (!doc.footprints[c.footprintId]?.pads.some((p) => padMatchesPin(p, ref.number))) {
    fail("unknown_pin", "Use an electrical pin from inspect_pins.", `${path}.number`, ref.number);
  }
}

export const routeTools = {
  route_net: edit(
    "Connect the remaining copper groups of a net. Dimensions in mm.",
    stamp.extend({ netId: id, constraints: constraints.optional() }),
    (ctx, args) => {
      requireNet(ctx, args.netId);
      return routed(routeNet(ctx.workingDocument, args.netId, args.constraints), args.constraints);
    },
  ),
  route_connection: edit(
    "Route two pads assigned to the same net.",
    stamp.extend({ from: padRef, to: padRef, constraints: constraints.optional() }),
    (ctx, args) => {
      endpoint(ctx, args.from, "from");
      endpoint(ctx, args.to, "to");
      return routed(
        routeConnection(ctx.workingDocument, args.from, args.to, args.constraints),
        args.constraints,
      );
    },
  ),
  route_all: edit(
    "Route all or selected nets with bounded retries of draft copper.",
    stamp.extend({
      netIds: z.array(id).min(1).optional(),
      constraints: constraints.optional(),
      maxRetries: z.int().min(0).max(8).optional(),
    }),
    (ctx, args) => {
      for (const [i, netId] of (args.netIds ?? []).entries()) {
        requireNet(ctx, netId, `netIds[${i}]`);
      }
      return routed(
        routeAll(ctx.workingDocument, {
          ...args.constraints,
          netIds: args.netIds,
          maxRetries: args.maxRetries,
          ...ownership(ctx),
        }),
        args.constraints,
      );
    },
  ),
  rip_up: edit(
    "Remove only editable draft tracks and vias of a net.",
    stamp.extend({ netId: id }),
    (ctx, args) => {
      requireNet(ctx, args.netId);
      return routed(ripUp(ctx.workingDocument, args.netId, ownership(ctx)));
    },
  ),
};
