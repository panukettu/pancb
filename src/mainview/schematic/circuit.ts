import { circuitComponents, previousNet, type ReviewedComponent } from "../../shared/electrical.ts";
import { pinRouting, type PinRouting } from "../../shared/pin-routing.ts";
import { getBoardCopper } from "../../shared/routing/connectivity.ts";
import type { BoardDocument, EmbeddedFootprint } from "../../types.ts";
import { pinNames, symbolKind } from "./symbols.ts";
import type { Circuit, SheetPart } from "./types.ts";

function sheetPart(
  part: ReviewedComponent,
  footprint: EmbeddedFootprint,
  routing?: Map<string, PinRouting>,
): SheetPart {
  const { component, pins, kind } = part;
  const { id, ref, value } = component;
  const names = pinNames(footprint, component);
  const previous = kind === "modified" ? part.previous.pins : [];
  const prior = new Map(previous.map((pin) => [pin.number, pin]));
  return {
    id,
    ref,
    value,
    symbol: symbolKind(footprint.family, component, pins.length),
    change: kind,
    pins: pins.map((pin) => ({
      number: pin.number,
      name: names?.get(pin.number),
      net: pin.net,
      routing: routing?.get(pin.number),
      previousNet: previousNet(pin, prior.get(pin.number)),
    })),
  };
}

export function buildCircuit(doc: BoardDocument, original?: BoardDocument): Circuit {
  const parts: SheetPart[] = [];
  const routing = pinRouting(doc);
  for (const part of circuitComponents(doc, original)) {
    const { id, footprintId } = part.component;
    const source = part.kind === "removed" ? original : doc;
    const footprint = source?.footprints[footprintId];
    if (footprint && part.pins.length) {
      parts.push(sheetPart(part, footprint, routing.get(id)));
    }
  }
  const { unroutedCount } = getBoardCopper(doc).connectivity;
  return { parts, nets: [...doc.nets], unroutedCount };
}
