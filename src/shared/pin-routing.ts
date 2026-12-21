import type { BoardDocument } from "../types.ts";
import { padPinNumbers } from "./footprints/pads.ts";
import { getBoardCopper, type Copper } from "./routing/connectivity.ts";

export type PinRouting = "Unrouted" | "Connected" | "Partial" | "Single pin";

function status(pads: Copper[], connected: Set<Copper>, count: number): PinRouting {
  if (count === 1) {
    return "Single pin";
  }
  const linked = pads.filter((pad) => connected.has(pad)).length;
  if (!linked) {
    return "Unrouted";
  }
  return linked === pads.length ? "Connected" : "Partial";
}

function pinKey(contact: Copper) {
  return JSON.stringify([contact.id, contact.pad?.number]);
}

type Routing = Map<string, Map<string, PinRouting>>;

function assignPinStates(
  part: Map<string, PinRouting>,
  pad: NonNullable<Copper["pad"]>,
  state: PinRouting,
) {
  for (const pin of padPinNumbers(pad)) {
    part.set(pin, state);
  }
}

function recordNet(routing: Routing, net: Copper[], connected: Set<Copper>) {
  const pins = Map.groupBy(net, pinKey);
  for (const contacts of pins.values()) {
    const [first] = contacts;
    if (first?.pad) {
      const part = routing.get(first.id) ?? new Map<string, PinRouting>();
      assignPinStates(part, first.pad, status(contacts, connected, pins.size));
      routing.set(first.id, part);
    }
  }
}

export function pinRouting(doc: BoardDocument): Routing {
  const { copper, groups } = getBoardCopper(doc);
  const pads = copper.filter((item) => item.kind === "pad" && item.netId);
  const islands = Map.groupBy(pads, (pad) => groups.root(pad));
  const linked = [...islands.values()].filter((group) => new Set(group.map(pinKey)).size > 1);
  const connected = new Set(linked.flat());
  const routing: Routing = new Map();
  for (const net of Map.groupBy(pads, (pad) => pad.netId).values()) {
    recordNet(routing, net, connected);
  }
  return routing;
}
