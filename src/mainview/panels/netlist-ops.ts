import {
  padMatchesPin,
  padPinNumbers,
  parseSExpr,
  type SExpr,
} from "../../shared/footprints/index.ts";
import type {
  BoardDocument,
  BoardOp,
  ComponentInstance,
  EmbeddedFootprint,
  Net,
} from "../../types.ts";

interface Wire {
  ref: string;
  pin: string;
  net: string;
}

function children(list: SExpr[], name: string) {
  return list.filter((item): item is SExpr[] => Array.isArray(item) && item[0] === name);
}

function atom(list: SExpr[], key: string) {
  const value = children(list, key)[0]?.[1];
  if (typeof value !== "string" || !value) {
    throw new Error(`Missing ${key}`);
  }
  return value;
}

function kicad(text: string) {
  const root = parseSExpr(text);
  const nets = children(root, "nets")[0] ?? root;
  return children(nets, "net").flatMap((n) =>
    children(n, "node").map((node) => ({
      ref: atom(node, "ref"),
      pin: atom(node, "pin"),
      net: atom(n, "name"),
    })),
  );
}

function csv(text: string): Wire[] {
  const rows = text
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line) =>
      line
        .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/u)
        .map((cell) => cell.trim().replace(/^"|"$/gu, "").replaceAll('""', '"')),
    );
  const header = rows[0]?.map((v) => v.toLowerCase()) ?? [];
  const columns = ["ref", "pin", "net"];
  const named = columns.every((key) => header.includes(key));
  const indices = named ? columns.map((k) => header.indexOf(k)) : [0, 1, 2];
  return rows.slice(Number(named)).map((row) => {
    const [ref, pin, net] = indices.map((i) => row[i]);
    if (!ref || !pin || !net) {
      throw new Error("CSV requires ref, pin, net");
    }
    return { ref, pin, net };
  });
}

function resolvePart(doc: BoardDocument, { ref, pin }: Wire) {
  const part = doc.components.find((p) => p.ref === ref);
  const fp = part && doc.footprints[part.footprintId];
  const pad = fp?.pads.find((p) => padMatchesPin(p, pin));
  if (!part || !pad) {
    throw new Error(`Unknown pin ${ref}.${pin}`);
  }
  return { part, pins: padPinNumbers(pad) };
}

function readWires(text: string) {
  const wires = text.startsWith("(") ? kicad(text) : csv(text);
  if (!wires.length) {
    throw new Error("No pin assignments");
  }
  return wires;
}

function resolveNet(nets: Map<string, Net>, ops: BoardOp[], name: string) {
  const existing = nets.get(name);
  if (existing) {
    return existing;
  }
  const net = { id: crypto.randomUUID(), name, netClass: "signal" };
  ops.push({ op: "upsert-net", net });
  nets.set(name, net);
  return net;
}

type Assignments = Map<ComponentInstance, ComponentInstance["pinNets"]>;

function assignLand(assignments: Assignments, part: ComponentInstance, pins: string[], net: Net) {
  const changes = assignments.get(part) ?? {};
  for (const pin of pins) {
    if (Object.hasOwn(changes, pin) && changes[pin] !== net.id) {
      throw new Error(`Conflicting nets for ${part.ref}.${pin}`);
    }
    changes[pin] = net.id;
  }
  assignments.set(part, changes);
}

export function importNetlistOps(doc: BoardDocument, text: string): BoardOp[] {
  const wires = readWires(text);
  const nets = new Map(doc.nets.map((n) => [n.name, n]));
  const assignments: Assignments = new Map();
  const ops: BoardOp[] = [];
  for (const wire of wires) {
    const { part, pins } = resolvePart(doc, wire);
    const net = resolveNet(nets, ops, wire.net);
    assignLand(assignments, part, pins, net);
  }
  for (const [part, changes] of assignments) {
    const pinNets = { ...part.pinNets, ...changes };
    ops.push({ op: "update-component", id: part.id, patch: { pinNets } });
  }
  return ops;
}

export function sharedPinNetPatch(
  part: ComponentInstance,
  fp: EmbeddedFootprint | undefined,
  pin: string,
  net: string,
): ComponentInstance["pinNets"] {
  const pinNets = { ...part.pinNets };
  const pad = fp?.pads.find((candidate) => padMatchesPin(candidate, pin));
  const targets = pad ? padPinNumbers(pad) : [pin];
  for (const target of targets) {
    if (net) {
      pinNets[target] = net;
    } else {
      Reflect.deleteProperty(pinNets, target);
    }
  }
  return pinNets;
}
