import { z } from "zod";

import { runDrc } from "../../shared/drc/drc.ts";
import { circuitComponents, type LogicalPin } from "../../shared/electrical.ts";
import { deviceSourcingIssue } from "../../shared/footprints/devices.ts";
import {
  checkBoardPinCoverage,
  getDevice,
  padMatchesPin,
  validateComponentPinNets,
} from "../../shared/footprints/index.ts";
import { deriveBoardOps } from "../../shared/model/patch-diff.ts";
import { pinRouting } from "../../shared/pin-routing.ts";
import { getBoardCopper } from "../../shared/routing/connectivity.ts";
import {
  computeConnectivity,
  fillAllZones,
  resolvePadPosition,
} from "../../shared/routing/index.ts";
import type {
  BoardDocument,
  ComponentInstance,
  PinCoverageEntry,
  PinCoverageReport,
} from "../../types.ts";
import type { DraftBlocker } from "../design-draft.ts";
import { edit, fail, id, publish, stamp, tool, writable, type Context } from "./contract.ts";
import { findComponent } from "./parts.ts";

function evidence(c: ComponentInstance, pin: LogicalPin) {
  const definition = c.deviceId ? getDevice(c.deviceId) : undefined;
  const entry = definition?.pins.find((p) => p.number === pin.number);
  if (entry && pin.pads.some((p) => padMatchesPin(p, entry.landNumber))) {
    return entry;
  }
  return { function: null, landNumber: pin.pads[0]?.number, requirement: "unknown" };
}

function pinsOf(doc: BoardDocument) {
  const routing = pinRouting(doc);
  return circuitComponents(doc).flatMap(({ component, pins }) =>
    pins.map((pin) => ({
      ...evidence(component, pin),
      componentId: component.id,
      ref: component.ref,
      deviceId: component.deviceId,
      number: pin.number,
      netId: pin.net?.id ?? null,
      positions: pin.pads.map((p) => resolvePadPosition(component, p)),
      routing: routing.get(component.id)?.get(pin.number),
    })),
  );
}

function pinBlockers(entries: PinCoverageEntry[], code: string, message: string): DraftBlocker[] {
  return entries.map((p) => ({
    code,
    message: `${p.ref}.${p.pinNumber} ${message}`,
    itemIds: [p.componentId],
  }));
}

function coverageBlockers(
  coverage: PinCoverageReport,
  pins: ReturnType<typeof pinsOf>,
): DraftBlocker[] {
  const isolated = pins.filter((p) => p.requirement === "required" && p.routing === "Single pin");
  const noConnect = coverage.assigned.filter((p) => p.requirement === "no-connect");
  return [
    ...pinBlockers(coverage.missingRequired, "missing_required", "requires a net."),
    ...pinBlockers(coverage.unknownFunctions, "unknown_function", "has no verified pin function."),
    ...pinBlockers(noConnect, "no_connect", "must remain unassigned."),
    ...isolated.map((p) => ({
      code: "isolated_required",
      message: `${p.ref}.${p.number} is the only pin on its net.`,
      itemIds: [p.componentId],
    })),
  ];
}

function assignmentBlockers(doc: BoardDocument): DraftBlocker[] {
  return doc.components.flatMap((c) => {
    const footprint = doc.footprints[c.footprintId];
    if (!footprint) {
      return [];
    }
    const issues = validateComponentPinNets(doc, footprint, c.pinNets);
    return issues.map(({ code, message }) => ({
      code,
      message: `${c.ref} ${message}`,
      itemIds: [c.id],
    }));
  });
}

function sourcingBlockers(doc: BoardDocument): DraftBlocker[] {
  return doc.components.flatMap((c) => {
    const issue = deviceSourcingIssue(c);
    return issue
      ? [{ code: issue.code, message: `${c.ref} ${issue.message}`, itemIds: [c.id] }]
      : [];
  });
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

function check(doc: BoardDocument, assignments: DraftBlocker[]) {
  const pins = pinsOf(doc);
  const unassigned = pins.filter((p) => !p.netId);
  const coverage = checkBoardPinCoverage(doc);
  const { unknownFunctions } = coverage;
  const connectivity = computeConnectivity(doc);
  const drc = runDrc(doc);
  const errors = drc.violations.filter((v) => v.severity === "error");
  const blockers: DraftBlocker[] = [
    ...coverageBlockers(coverage, pins),
    ...assignments,
    ...sourcingBlockers(doc),
    ...errors.map(({ code, message, itemIds }) => ({ code, message, itemIds })),
  ];
  return {
    pins,
    coverage,
    unassigned,
    unknownFunctions,
    connectivity,
    groups: islands(doc),
    drc,
    blockers,
  };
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

async function validate(ctx: Context, args: z.infer<typeof stamp>, submitting = false) {
  writable(ctx, args);
  const assignments = assignmentBlockers(ctx.snapshot.document);
  const [invalid] = assignments;
  if (submitting && invalid) {
    fail(invalid.code, invalid.message, "pinNets", invalid.itemIds);
  }
  const update = await publish(ctx, ({ workingDocument }) => refill(workingDocument));
  const checks = check(update.document, assignments);
  ctx.drafts.recordDrcResult(args.draftId, update.data.version, checks.drc);
  return { data: { ...update.data, ...checks } };
}

const submission = stamp.extend({ label: id.optional() });

async function submit(ctx: Context, args: z.infer<typeof submission>) {
  const { data } = await validate(ctx, args, true);
  ctx.signal?.throwIfAborted();
  const { blockers, drc: _, ...details } = data;
  const result = await ctx.drafts.submit({
    draftId: args.draftId,
    expectedVersion: data.version,
    label: args.label,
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
      ...details,
      reviewId,
      version: previewVersion,
      completion,
      blockers,
      changes,
      drcBefore,
      drcAfter,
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
    "Refill zones and check pin coverage, mapping evidence, fixed MPNs, connectivity and DRC.",
    stamp,
    validate,
  ),
  submit_proposal: tool(
    "Recheck and freeze this draft for user review, including remaining blockers. Ends edits.",
    submission,
    submit,
  ),
};
