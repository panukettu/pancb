import { z } from "zod";

import { footprintPinNumbers, findPadNetConflicts } from "../../shared/footprints/index.ts";
import type { BoardDocument, BoardOp, Net } from "../../types.ts";
import { edit, fail, id, native, padRef, stamp } from "./contract.ts";
import { findComponent, unlocked } from "./parts.ts";

const group = z
  .strictObject({
    netId: id.optional(),
    name: id.optional(),
    netClass: id.optional(),
    minWidthMm: native.nets.element.shape.minWidthMm,
    pins: z.array(padRef).min(1),
  })
  .refine((g) => g.netId || g.name, "Supply an existing netId or a net name.");
type Group = z.infer<typeof group>;
type Assignments = Map<string, Record<string, string>>;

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

function assign(doc: BoardDocument, g: Group, net: Net, i: number, changes: Assignments) {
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
    const pins = changes.get(c.id) ?? {};
    if (Object.hasOwn(pins, pin.number) && pins[pin.number] !== net.id) {
      fail("conflicting_pin", "Assign each pin to a single net.", `${path}.number`, pin.number, i);
    }
    changes.set(c.id, { ...pins, [pin.number]: net.id });
  }
}

function sharedLands(doc: BoardDocument, groups: Group[], changes: Assignments) {
  for (const [key, pins] of changes) {
    const c = findComponent(doc, key);
    const fp = doc.footprints[c.footprintId];
    const [conflict] = fp ? findPadNetConflicts(fp, { ...c.pinNets, ...pins }) : [];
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

function connect(doc: BoardDocument, groups: Group[]) {
  const ops: BoardOp[] = [];
  const available = [...doc.nets];
  const changes: Assignments = new Map();
  const nets = groups.map((g, i) => {
    const net = resolveNet(available, g, i);
    if (!available.includes(net)) {
      ops.push({ op: "upsert-net", net });
      available.push(net);
    }
    assign(doc, g, net, i, changes);
    return net;
  });
  sharedLands(doc, groups, changes);
  const assignments = applyAssignments(doc, changes, ops);
  return { ops, data: { nets, assignments, unresolved: [] } };
}

function applyAssignments(doc: BoardDocument, changes: Assignments, ops: BoardOp[]) {
  const assignments = [];
  for (const [componentId, pins] of changes) {
    const c = findComponent(doc, componentId);
    const changed = Object.entries(pins).filter(([number, netId]) => c.pinNets[number] !== netId);
    if (changed.length) {
      ops.push({ op: "update-component", id: c.id, patch: { pinNets: { ...c.pinNets, ...pins } } });
      assignments.push(...changed.map(([number, netId]) => ({ componentId, number, netId })));
    }
  }
  return assignments;
}

export const connectPins = edit(
  "Assign component pin numbers by net. Reuse an ID or create a net by name with optional minWidthMm. Other pins retain their assignments.",
  stamp.extend({ nets: z.array(group).min(1) }),
  ({ workingDocument }, args) => connect(workingDocument, args.nets),
);
