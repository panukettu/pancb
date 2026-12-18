import {
  componentChanges,
  sameAssignment,
  type ComponentChange,
  type LogicalPin,
} from "../shared/electrical.ts";
import { contourBBox } from "../shared/model/index.ts";
import type { BoardDocument, BoardMeta, ComponentInstance, Net, Point2D } from "../types.ts";
import { validatePinNets } from "./parts.ts";
import { redactCredentials as redact } from "./redaction.ts";

function position({ x, y }: Point2D) {
  return `(${x}, ${y}) mm`;
}

function netName(pin: LogicalPin) {
  return pin.net ? redact(pin.net.name) : "unassigned";
}

function pinLabel(pin: LogicalPin, previous?: LogicalPin) {
  const name = netName(pin);
  const label = `pin ${redact(pin.number)}`;
  if (!previous) {
    return `${label} ${name}`;
  }
  if (sameAssignment(pin, previous)) {
    return "";
  }
  if (pin.net && previous.net && pin.net.name === previous.net.name) {
    return `${label} ${name} (${redact(previous.net.id)} → ${redact(pin.net.id)})`;
  }
  return `${label} ${netName(previous)} → ${name}`;
}

function pinChanges(pins: LogicalPin[], previous: LogicalPin[]) {
  const prior = new Map(previous.map((pin) => [pin.number, pin]));
  const labels = pins.map((pin) => {
    const label = pinLabel(pin, prior.get(pin.number));
    prior.delete(pin.number);
    return label;
  });
  for (const pin of prior.values()) {
    labels.push(`${pinLabel(pin)} → removed`);
  }
  return labels.filter(Boolean).join(", ");
}

function valueLabel(value: string) {
  return redact(value) || "empty";
}

function assemblyChanges(before: ComponentInstance, after: ComponentInstance) {
  return [
    before.dnp !== after.dnp && (after.dnp ? "DNP" : "populate"),
    before.locked !== after.locked && (after.locked ? "locked" : "unlocked"),
  ];
}

function editLabel(before: ComponentInstance, after: ComponentInstance) {
  const moved = before.x !== after.x || before.y !== after.y;
  const ref =
    before.ref === after.ref ? redact(after.ref) : `${redact(before.ref)} → ${redact(after.ref)}`;
  return [
    moved ? `Move ${ref} to ${position(after)}` : `Update ${ref}`,
    before.value !== after.value && `${valueLabel(before.value)} → ${valueLabel(after.value)}`,
    before.footprintId !== after.footprintId && `footprint ${redact(after.footprintId)}`,
    before.side !== after.side && `${after.side} side`,
    before.rotDeg !== after.rotDeg && `${after.rotDeg}°`,
    ...assemblyChanges(before, after),
  ]
    .filter(Boolean)
    .join(" · ");
}

function componentLabel(doc: BoardDocument, change: ComponentChange) {
  const { component, pins } = change;
  const { ref, value, footprintId, pinNets } = component;
  if (change.kind === "removed") {
    return `Remove ${redact(ref)}`;
  }
  const footprint = doc.footprints[footprintId];
  if (footprint) {
    validatePinNets(doc, footprint, pinNets);
  }
  const previous = change.kind === "modified" ? change.previous : undefined;
  const label = previous
    ? editLabel(previous.component, component)
    : `Add ${redact(ref)} (${redact(value || footprintId)}) at ${position(component)}`;
  return [label, pinChanges(pins, previous?.pins ?? [])].filter(Boolean).join(" · ");
}

function metadataLabels(before: BoardMeta, after: BoardMeta) {
  return [
    before.name !== after.name &&
      (after.name ? `Rename to ${redact(after.name)}` : "Clear board name"),
    before.revisionLabel !== after.revisionLabel && `Set revision ${redact(after.revisionLabel)}`,
    before.fabProfileId !== after.fabProfileId && `Set fabrication profile ${after.fabProfileId}`,
    !Bun.deepEquals(before.datum, after.datum) && `Set datum to ${position(after.datum)}`,
    before.author !== after.author && "Update author",
  ];
}

function boardLabels(before: BoardDocument, after: BoardDocument) {
  const { minX, minY, maxX, maxY } = contourBBox(after.board.outline);
  return [
    ...metadataLabels(before.meta, after.meta),
    !Bun.deepEquals(before.board.outline, after.board.outline) &&
      `Set the board outline to ${maxX - minX} × ${maxY - minY} mm`,
    !Bun.deepEquals(before.board.cutouts, after.board.cutouts) && "Update cutouts",
    !Bun.deepEquals(before.stackup, after.stackup) && "Update stackup",
    !Bun.deepEquals(before.rules, after.rules) && "Update design rules",
  ];
}

interface Item {
  id: string;
}

function itemChanges<T extends Item>(before: T[], after: T[]) {
  const prior = new Map(before.map((item) => [item.id, item]));
  const added: T[] = [];
  const modified: [T, T][] = [];
  for (const item of after) {
    const old = prior.get(item.id);
    prior.delete(item.id);
    if (!old) {
      added.push(item);
    } else if (!Bun.deepEquals(old, item)) {
      modified.push([old, item]);
    }
  }
  return { added, modified, removed: [...prior.values()] };
}

function netLabels(before: Net[], after: Net[]) {
  const { added, modified, removed } = itemChanges(before, after);
  return [
    ...added.map((net) => `Add net ${redact(net.name)}`),
    ...modified.map(([old, net]) =>
      old.name === net.name
        ? `Update net ${redact(net.name)}`
        : `Rename net ${redact(old.name)} → ${redact(net.name)}`,
    ),
    ...removed.map((net) => `Remove net ${redact(net.name)}`),
  ];
}

function otherItems(doc: BoardDocument): Record<string, Item[]> {
  return {
    slot: doc.board.slots,
    "mounting hole": doc.board.mountingHoles,
    "panel feature": doc.board.panelFeatures,
    track: doc.routes.tracks,
    via: doc.routes.vias,
    zone: doc.routes.zones,
    artwork: doc.art,
    keepout: doc.keepouts,
  };
}

function itemLabels(before: BoardDocument, after: BoardDocument) {
  const original = otherItems(before);
  return Object.entries(otherItems(after)).flatMap(([kind, items]) => {
    const { added, modified, removed } = itemChanges(original[kind] ?? [], items);
    return [
      added.length && `Add ${kind}`,
      modified.length && `Update ${kind}`,
      removed.length && `Remove ${kind}`,
    ];
  });
}

export function previewLabel(before: BoardDocument, after: BoardDocument) {
  const labels = [
    ...boardLabels(before, after),
    ...componentChanges(before, after).map((change) => componentLabel(after, change)),
    ...netLabels(before.nets, after.nets),
    ...itemLabels(before, after),
  ].filter(Boolean);
  if (!labels.length && !Bun.deepEquals(before.footprints, after.footprints)) {
    labels.push("Update footprints");
  }
  return `Preview · ${labels.join(". ") || "No board changes"}`;
}
