import type { Net, Point2D } from "../../types.ts";
import type { SheetPart, SheetPin } from "./types.ts";

export const EDGE = 108;
const PITCH = 24;
export const HEADER = 46;
export const LABEL = EDGE + 80;
const GAP = 30;
const COLUMN = 660;

export interface Terminal extends Point2D {
  side: number;
  pin: SheetPin;
  count?: number;
}

export interface SymbolBox extends Point2D {
  part: SheetPart;
  height: number;
  terminals: Terminal[];
  compact: boolean;
  discrete: boolean;
}

export interface Rail {
  net: Net;
  x: number;
  taps: number[];
}

export interface Diagram {
  boxes: SymbolBox[];
  rails: Rail[];
  left: number;
  width: number;
  height: number;
}

export function powerNet(net: Net) {
  return (
    /^(?:[+-]?\d+(?:\.\d+)?V\d*|[ADP]?GND|V(?:CC|BUS|DD|SS|IN|BAT|SYS|EE|OUT)\d*)$/i.test(
      net.name,
    ) || net.netClass.toLowerCase() === "power"
  );
}

function originalNet(pin: SheetPin) {
  return pin.previousNet === undefined ? pin.net : pin.previousNet;
}

function membership(part: SheetPart) {
  const assignments =
    part.change === "added" ? part.pins.map((p) => p.net) : part.pins.map(originalNet);
  return new Set(assignments.flatMap((net) => (net ? [net.id] : [])));
}

function terminal(pin: SheetPin, side: number, row: number): Terminal {
  return { pin, side, x: side * EDGE, y: HEADER + 18 + row * PITCH };
}

function summaryPins(part: SheetPart) {
  const groups = Map.groupBy(part.pins, (p) => JSON.stringify([p.net?.id, p.previousNet]));
  const rows = [...groups.values()].toSorted(
    (a, b) => Number(b[0]?.previousNet !== undefined) - Number(a[0]?.previousNet !== undefined),
  );
  const shown = rows.length > 3 ? rows.slice(0, 2) : rows;
  const pins: Terminal[] = [];
  for (const group of shown) {
    const [pin] = group;
    if (pin) {
      pins.push({
        ...terminal(pin, 1, pins.length),
        count: group.length,
      });
    }
  }
  return pins;
}

function symbolBox(part: SheetPart, expanded: Set<string>): SymbolBox {
  const compact = part.symbol === "grid" && !expanded.has(part.id);
  const discrete = part.pins.length === 2 && !["connector", "block", "grid"].includes(part.symbol);
  const split = discrete || part.pins.length > 8;
  const rows = split ? Math.ceil(part.pins.length / 2) : part.pins.length;
  const terminals = compact
    ? summaryPins(part)
    : part.pins.map((pin, index) =>
        terminal(
          pin,
          split && index < rows ? -1 : 1,
          split && index >= rows ? part.pins.length - 1 - index : index,
        ),
      );
  const lines = compact ? 3 : Math.max(1, rows);
  const height = HEADER + lines * PITCH + 12;
  return { x: 0, y: 0, part, terminals, height, compact, discrete };
}

function closest(remaining: Map<SymbolBox, Set<string>>, previous: Set<string>) {
  let best = -1;
  let next: SymbolBox | undefined;
  for (const [box, nets] of remaining) {
    const score = nets.intersection(previous).size;
    if (score > best) {
      best = score;
      next = box;
    }
  }
  return next;
}

function ordered(boxes: SymbolBox[]) {
  const sorted = boxes.toSorted(
    (a, b) => b.height - a.height || a.part.id.localeCompare(b.part.id),
  );
  const remaining = new Map(sorted.map((box) => [box, membership(box.part)]));
  const result: SymbolBox[] = [];
  let previous = new Set<string>();
  for (let box = closest(remaining, previous); box; box = closest(remaining, previous)) {
    previous = remaining.get(box) ?? new Set();
    result.push(box);
    remaining.delete(box);
  }
  return result;
}

function columnLimit(original: SymbolBox[]) {
  let size = 0;
  for (const box of original) {
    size += box.height + GAP;
  }
  return Math.max(720, Math.sqrt(size * COLUMN * 0.75));
}

function place(boxes: SymbolBox[]) {
  const original = boxes.filter((box) => box.part.change !== "added");
  const added = boxes.filter((box) => box.part.change === "added");
  const limit = columnLimit(original);
  let x = 0;
  let y = 0;
  for (const box of [...ordered(original), ...ordered(added)]) {
    if (y && y + box.height > limit) {
      x += COLUMN;
      y = 0;
    }
    box.x = x;
    box.y = y;
    y += box.height + GAP;
  }
}

interface Tap extends Point2D {
  side: number;
  net: Net;
}

function taps(box: SymbolBox): Tap[] {
  if (box.part.change === "removed") {
    return [];
  }
  return box.terminals.flatMap(({ pin, side, y }) =>
    pin.net ? [{ net: pin.net, side, x: box.x, y: box.y + y }] : [],
  );
}

function rails(bank: Tap[]) {
  const tracks: number[] = [0, 0, 0];
  const result: Rail[] = [];
  const groups = Map.groupBy(
    bank.toSorted((a, b) => a.y - b.y),
    (tap) => tap.net.id,
  );
  for (const group of groups.values()) {
    const [first] = group;
    const last = group.at(-1);
    const lane = tracks.findIndex((end) => first && end < first.y);
    if (first && last && group.length > 1 && lane !== -1 && last.y - first.y < 680) {
      tracks[lane] = last.y;
      const x = first.x + first.side * (EDGE + 34 + lane * 15);
      result.push({ net: first.net, x, taps: group.map((tap) => tap.y) });
    }
  }
  return result;
}

function extent(box: SymbolBox, side: number) {
  const pins = box.terminals.filter((t) => t.side === side);
  if (pins.some((t) => t.pin.net || t.pin.previousNet !== undefined)) {
    const longest = Math.max(...pins.map(({ pin }) => pin.net?.name.length ?? 0));
    const changed = pins.some(({ pin }) => pin.previousNet !== undefined);
    return LABEL + (changed ? 130 : 16 + Math.min(12, longest) * 8.6);
  }
  return EDGE + (pins.length ? 28 : 0);
}

export function layout(parts: SheetPart[], expanded: Set<string>): Diagram {
  const boxes = parts.map((part) => symbolBox(part, expanded));
  place(boxes);
  const banks = Map.groupBy(boxes.flatMap(taps), (tap) => tap.x + tap.side);
  const left = Math.min(0, ...boxes.map((b) => b.x - extent(b, -1)));
  const right = Math.max(0, ...boxes.map((b) => b.x + extent(b, 1)));
  const height = Math.max(0, ...boxes.map((b) => b.y + b.height));
  return { boxes, rails: [...banks.values()].flatMap(rails), left, width: right - left, height };
}
