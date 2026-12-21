import type { EmbeddedFootprint, Pad, PadNetConflict } from "../../types.ts";

export function padPinNumbers(pad: Pad): string[] {
  if (pad.mount === "npth") {
    return [];
  }
  if (pad.pinNumbers && pad.pinNumbers.length > 0) {
    return pad.pinNumbers;
  }
  return pad.number ? [pad.number] : [];
}

export function footprintPinNumbers(footprint: EmbeddedFootprint): string[] {
  const pins = footprint.pads.flatMap(padPinNumbers);
  return [...new Set(pins)];
}

export function padMatchesPin(pad: Pad, pinNumber: string): boolean {
  return padPinNumbers(pad).includes(pinNumber);
}

function padAssignedEntries(pad: Pad, pinNets: Record<string, string>): [string, string][] {
  const entries: [string, string][] = [];
  for (const pin of padPinNumbers(pad)) {
    const netId = pinNets[pin];
    if (netId) {
      entries.push([pin, netId]);
    }
  }
  return entries;
}

function padNetConflict(pad: Pad, pinNets: Record<string, string>): PadNetConflict | undefined {
  const pins = padPinNumbers(pad);
  if (pins.length < 2) {
    return undefined;
  }
  const entries = padAssignedEntries(pad, pinNets);
  const distinctNets = new Set(entries.map(([, netId]) => netId));
  if (distinctNets.size <= 1) {
    return undefined;
  }
  return {
    padNumber: pad.number,
    pinNumbers: [...pins],
    assigned: Object.fromEntries(entries),
  };
}

export function findPadNetConflicts(
  footprint: EmbeddedFootprint,
  pinNets: Record<string, string>,
): PadNetConflict[] {
  const conflicts: PadNetConflict[] = [];
  for (const pad of footprint.pads) {
    const conflict = padNetConflict(pad, pinNets);
    if (conflict) {
      conflicts.push(conflict);
    }
  }
  return conflicts;
}

export function resolvePadNetId(pad: Pad, pinNets: Record<string, string>): string {
  const entries = padAssignedEntries(pad, pinNets);
  if (entries.length === 0) {
    return "";
  }
  const distinct = new Set(entries.map(([, netId]) => netId));
  return distinct.size === 1 ? (entries[0]?.[1] ?? "") : "";
}

export function resolveLogicalPinNetId(
  footprint: EmbeddedFootprint,
  pinNets: Record<string, string>,
  pinNumber: string,
): string | undefined {
  const direct = pinNets[pinNumber];
  if (direct) {
    return direct;
  }
  const pads = footprint.pads.filter((pad) => padMatchesPin(pad, pinNumber));
  const nets = new Set(
    pads.map((pad) => resolvePadNetId(pad, pinNets)).filter((netId) => netId.length > 0),
  );
  if (nets.size !== 1) {
    return undefined;
  }
  return [...nets][0];
}
