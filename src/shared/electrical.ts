import type { BoardDocument, ComponentInstance, EmbeddedFootprint, Net, Pad } from "../types.ts";
import { padPinNumbers, resolveLogicalPinNetId } from "./footprints/pads.ts";
import { sameBoardItem } from "./model/schema.ts";

export interface LogicalPin {
  number: string;
  pads: Pad[];
  net?: Net;
}

export interface CircuitComponent {
  component: ComponentInstance;
  pins: LogicalPin[];
}

export type ComponentChange =
  | (CircuitComponent & { kind: "added" | "removed" })
  | (CircuitComponent & { kind: "modified"; previous: CircuitComponent });

export type ReviewedComponent = ComponentChange | (CircuitComponent & { kind?: undefined });

function pushPinPad(byPin: Map<string, Pad[]>, pin: string, pad: Pad): void {
  const list = byPin.get(pin);
  if (list) {
    list.push(pad);
    return;
  }
  byPin.set(pin, [pad]);
}

function padsByLogicalPin(footprint?: EmbeddedFootprint): Map<string, Pad[]> {
  const byPin = new Map<string, Pad[]>();
  for (const pad of footprint?.pads ?? []) {
    for (const pin of padPinNumbers(pad)) {
      pushPinPad(byPin, pin, pad);
    }
  }
  return byPin;
}

function logicalComponents(doc: BoardDocument): CircuitComponent[] {
  const nets = new Map(doc.nets.map((net) => [net.id, net]));
  return doc.components.map((component) => {
    const footprint = doc.footprints[component.footprintId];
    const pins: LogicalPin[] = [];
    for (const [number, pads] of padsByLogicalPin(footprint)) {
      const netId = footprint
        ? resolveLogicalPinNetId(footprint, component.pinNets, number)
        : undefined;
      const net = netId ? nets.get(netId) : undefined;
      if (number !== "MP" || net) {
        pins.push({ number, pads, net });
      }
    }
    return { component, pins };
  });
}

export function sameAssignment(a: LogicalPin, b: LogicalPin) {
  return a.net?.id === b.net?.id;
}

export function previousNet(pin: LogicalPin, prior?: LogicalPin) {
  if (!prior || sameAssignment(pin, prior)) {
    return undefined;
  }
  return prior.net ?? null;
}

export function assignmentLabel(net?: Net, previous?: Net | null) {
  const current = net ? net.name : "Unassigned";
  if (previous === undefined) {
    return current;
  }
  if (net && previous?.name === net.name) {
    return `${current} (${previous.id} → ${net.id})`;
  }
  const prior = previous ? previous.name : "Unassigned";
  return `${prior} → ${current}`;
}

function changed(previous: CircuitComponent, current: CircuitComponent) {
  const { component, pins } = current;
  if (!sameBoardItem(previous.component, component) || pins.length !== previous.pins.length) {
    return true;
  }
  const prior = new Map(previous.pins.map((pin) => [pin.number, pin]));
  return pins.some((pin) => {
    const old = prior.get(pin.number);
    return !old || !sameAssignment(old, pin);
  });
}

function reviewPart(part: CircuitComponent, previous?: CircuitComponent): ReviewedComponent {
  if (!previous) {
    return { ...part, kind: "added" };
  }
  return changed(previous, part) ? { ...part, kind: "modified", previous } : part;
}

export function circuitComponents(
  doc: BoardDocument,
  original?: BoardDocument,
): ReviewedComponent[] {
  const active = logicalComponents(doc);
  if (!original) {
    return active;
  }
  const originals = new Map(logicalComponents(original).map((part) => [part.component.id, part]));
  const parts = active.map((part) => {
    const previous = originals.get(part.component.id);
    originals.delete(part.component.id);
    return reviewPart(part, previous);
  });
  for (const part of originals.values()) {
    parts.push({ ...part, kind: "removed" });
  }
  return parts;
}

export function componentChanges(before: BoardDocument, after: BoardDocument): ComponentChange[] {
  return circuitComponents(after, before).filter((part) => part.kind !== undefined);
}
