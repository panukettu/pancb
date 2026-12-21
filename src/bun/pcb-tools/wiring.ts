import { z } from "zod";

import {
  checkBoardPinCoverage,
  findPadNetConflicts,
  footprintPinNumbers,
  padMatchesPin,
  padPinNumbers,
} from "../../shared/footprints/index.ts";
import type { BoardDocument, BoardOp, EmbeddedFootprint, Net } from "../../types.ts";
import { edit, fail, id, native, padRef, stamp } from "./contract.ts";
import { findComponent, unlocked } from "./parts.ts";

const group = z
  .strictObject({
    netId: z.union([id, z.null()]).optional(),
    name: id.optional(),
    netClass: id.optional(),
    minWidthMm: native.nets.element.shape.minWidthMm,
    pins: z.array(padRef).min(1),
  })
  .refine(
    (g) => g.netId === null || Boolean(g.netId || g.name),
    "Supply an existing netId, a net name, or netId: null to unassign.",
  )
  .refine(
    (g) =>
      g.netId !== null ||
      (g.name === undefined && g.netClass === undefined && g.minWidthMm === undefined),
    "Omit name, netClass and minWidthMm when unassigning with netId: null.",
  );
type Group = z.infer<typeof group>;
type PinTarget = string | null;
type Assignments = Map<string, Record<string, PinTarget>>;

function resolveNet(nets: Net[], g: Group, i: number) {
  const matches = nets.filter((n) => (g.netId ? n.id === g.netId : n.name === g.name));
  const [net] = matches;
  if (g.netId && !net) {
    fail("unknown_net", "Omit netId to create a named net.", "netId", g.netId, i);
  }
  if (matches.length > 1) {
    fail("ambiguous_net", "Specify netId for this duplicate name.", "name", g.name, i);
  }
  if (net) {
    return existing(net, g, i);
  }
  return {
    id: crypto.randomUUID(),
    name: g.name ?? "",
    netClass: g.netClass ?? "Default",
    minWidthMm: g.minWidthMm,
  };
}

function existing(net: Net, g: Group, i: number) {
  if (g.name && net.name !== g.name) {
    fail("net_mismatch", `Use ${net.name} or omit name.`, "name", g.name, i);
  }
  if (g.netClass && net.netClass !== g.netClass) {
    fail("net_mismatch", `Existing net class is ${net.netClass}.`, "netClass", g.netClass, i);
  }
  if (g.minWidthMm !== undefined && net.minWidthMm !== g.minWidthMm) {
    fail(
      "net_mismatch",
      "Omit minWidthMm to use the existing net width.",
      "minWidthMm",
      g.minWidthMm,
      i,
    );
  }
  return net;
}

function targetPinNumbers(fp: EmbeddedFootprint | undefined, number: string, target: PinTarget) {
  if (target !== null || !fp) {
    return [number];
  }
  const aliases = fp.pads.filter((p) => padMatchesPin(p, number)).flatMap((p) => padPinNumbers(p));
  return [...new Set([number, ...aliases])];
}

interface PinTargetRecord {
  changes: Assignments;
  componentId: string;
  numbers: string[];
  target: PinTarget;
  pinNumber: string;
  path: string;
  op: number;
}

function recordPinTargets(rec: PinTargetRecord) {
  const pins = { ...rec.changes.get(rec.componentId) };
  for (const number of rec.numbers) {
    if (Object.hasOwn(pins, number) && pins[number] !== rec.target) {
      fail(
        "conflicting_pin",
        "Assign or unassign each pin once per call.",
        `${rec.path}.number`,
        rec.pinNumber,
        rec.op,
      );
    }
    pins[number] = rec.target;
  }
  rec.changes.set(rec.componentId, pins);
}

function assign(doc: BoardDocument, g: Group, target: PinTarget, i: number, changes: Assignments) {
  for (const [j, pin] of g.pins.entries()) {
    const path = `pins[${j}]`;
    const c = findComponent(doc, pin.componentId, i, `${path}.componentId`);
    unlocked(c, i, `${path}.componentId`);
    const fp = doc.footprints[c.footprintId];
    const numbers = new Set(fp && footprintPinNumbers(fp));
    if (!numbers.has(pin.number)) {
      fail(
        "unknown_pin",
        `${c.ref} has pins ${[...numbers].join(", ")}`,
        `${path}.number`,
        pin.number,
        i,
      );
    }
    recordPinTargets({
      changes,
      componentId: c.id,
      numbers: targetPinNumbers(fp, pin.number, target),
      target,
      pinNumber: pin.number,
      path,
      op: i,
    });
  }
}

function mergePinNets(existingNets: Record<string, string>, patch: Record<string, PinTarget>) {
  const next = { ...existingNets };
  for (const [number, target] of Object.entries(patch)) {
    if (target === null) {
      Reflect.deleteProperty(next, number);
    } else {
      next[number] = target;
    }
  }
  return next;
}

function sharedLands(doc: BoardDocument, groups: Group[], changes: Assignments) {
  for (const [key, pins] of changes) {
    const c = findComponent(doc, key);
    const fp = doc.footprints[c.footprintId];
    const [conflict] = fp ? findPadNetConflicts(fp, mergePinNets(c.pinNets, pins)) : [];
    if (conflict) {
      conflictField(groups, key, conflict.pinNumbers);
    }
  }
}

function conflictField(groups: Group[], componentId: string, numbers: string[]) {
  for (const [i, group] of [...groups.entries()].toReversed()) {
    const j = group.pins.findLastIndex(
      (pin) => pin.componentId === componentId && numbers.includes(pin.number),
    );
    if (j !== -1) {
      fail(
        "shared-pad-net-conflict",
        `Assign one net to all aliases on this land: ${numbers.join(", ")}.`,
        `pins[${j}].number`,
        group.pins[j]?.number,
        i,
      );
    }
  }
}

function unresolvedPins(doc: BoardDocument, changes: Assignments) {
  const components = doc.components.map((c) => {
    const pins = changes.get(c.id);
    return pins ? { ...c, pinNets: mergePinNets(c.pinNets, pins) } : c;
  });
  const coverage = checkBoardPinCoverage({ ...doc, components });
  return [...coverage.missingRequired, ...coverage.unassignedUnknown];
}

interface ConnectState {
  doc: BoardDocument;
  ops: BoardOp[];
  available: Net[];
  changes: Assignments;
  nets: Net[];
}

function connectGroup(state: ConnectState, g: Group, i: number) {
  if (g.netId === null) {
    assign(state.doc, g, null, i, state.changes);
    return;
  }
  const net = resolveNet(state.available, g, i);
  if (!state.available.includes(net)) {
    state.ops.push({ op: "upsert-net", net });
    state.available.push(net);
  }
  assign(state.doc, g, net.id, i, state.changes);
  state.nets.push(net);
}

function connect(doc: BoardDocument, groups: Group[]) {
  const state: ConnectState = {
    doc,
    ops: [],
    available: [...doc.nets],
    changes: new Map(),
    nets: [],
  };
  for (const [i, g] of groups.entries()) {
    connectGroup(state, g, i);
  }
  sharedLands(doc, groups, state.changes);
  const assignments = applyAssignments(doc, state.changes, state.ops);
  return {
    ops: state.ops,
    data: { nets: state.nets, assignments, unresolved: unresolvedPins(doc, state.changes) },
  };
}

function pinChanged(existingNets: Record<string, string>, number: string, target: PinTarget) {
  return target === null ? Object.hasOwn(existingNets, number) : existingNets[number] !== target;
}

function applyAssignments(doc: BoardDocument, changes: Assignments, ops: BoardOp[]) {
  const assignments = [];
  for (const [componentId, pins] of changes) {
    const c = findComponent(doc, componentId);
    const changed = Object.entries(pins).filter(([number, target]) =>
      pinChanged(c.pinNets, number, target),
    );
    if (changed.length) {
      ops.push({
        op: "update-component",
        id: c.id,
        patch: { pinNets: mergePinNets(c.pinNets, pins) },
      });
      assignments.push(...changed.map(([number, netId]) => ({ componentId, number, netId })));
    }
  }
  return assignments;
}

export const connectPins = edit(
  "Assign or unassign component pin numbers by net. Reuse an ID, create a net by name with optional minWidthMm, or supply netId: null to unassign (clearing all aliases on a shared land). Other pins retain their assignments.",
  stamp.extend({ nets: z.array(group).min(1) }),
  ({ workingDocument }, args) => connect(workingDocument, args.nets),
);
