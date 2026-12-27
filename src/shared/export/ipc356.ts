import type { BoardDocument, Net, Pad, Point2D } from "../../types.ts";
import { resolvePadNetId } from "../footprints/pads.ts";
import { platedSlotPad } from "../model/geometry.ts";
import { padsOf } from "./excellon.ts";

function units(mm: number, width = 4) {
  const value = String(Math.round(Math.abs(mm) / 0.00254));
  if (value.length > width) {
    throw new RangeError("IPC-D-356 field overflow");
  }
  return value.padStart(width, "0");
}

function coordinate(n: number) {
  return `${n < 0 ? "-" : "+"}${units(n, 6)}`;
}

function field(name: string, width: number) {
  return name
    .replaceAll(/[^!-~]/gu, "_")
    .slice(0, width)
    .padEnd(width);
}

function* availableAliases(nets: Net[]): Generator<string, never> {
  const reserved = new Set(nets.map((n) => n.name.toUpperCase()));
  for (let i = 1; i < 36 ** 4; i += 1) {
    const alias = `N${i.toString(36).toUpperCase().padStart(4, "0")}`;
    if (!reserved.has(alias)) {
      yield alias;
    }
  }
  throw new RangeError("IPC-D-356A alias space exhausted");
}

function aliasRecord(alias: string, name: string) {
  const source = name.replaceAll(/[^ -~]/gu, "_");
  if (source.length > 58) {
    throw new RangeError(`IPC-D-356A NNAME field overflow for ${name}`);
  }
  return `P  NNAME${alias} ${source}`;
}

function netNames(nets: Net[]) {
  const available = availableAliases(nets);
  const signals = new Map<string, string>();
  const aliases: string[] = [];
  const names = Map.groupBy(nets, (n) => n.name.toUpperCase());
  for (const { id, name } of nets.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const key = name.toUpperCase();
    if (/^[!-~]{1,14}$/u.test(name) && key !== "N/C" && names.get(key)?.length === 1) {
      signals.set(id, name);
    } else {
      const alias = available.next().value;
      signals.set(id, alias);
      aliases.push(aliasRecord(alias, name));
    }
  }
  return { signals, aliases };
}

function testRecord(p: Pad, name: string, ref: string, bottom: number) {
  const drilled = p.mount !== "smd";
  const code = drilled ? "317" : "327";
  const pin = p.number ? `-${field(p.number, 4)} ` : "     M";
  const hole = drilled ? `D${units(p.drillMm ?? 0)}P` : "      ";
  const side = p.layers.includes("F.Cu") ? 1 : bottom;
  const access = drilled ? 0 : side;
  const rotation = String(((Math.round(p.rotDeg) % 360) + 360) % 360).padStart(3, "0");
  const size = `X${units(p.widthMm)}Y${units(p.shape === "circle" ? 0 : p.heightMm)}`;
  return `${code}${name.padEnd(14)}   ${field(ref, 6)}${pin}${hole}A${String(access).padStart(2, "0")}X${coordinate(p.x)}Y${coordinate(p.y)}${size}R${rotation} S${mask(p)}`;
}

function mask(p: Pad) {
  return Number(!p.layers.includes("F.Mask")) + 2 * Number(!p.layers.includes("B.Mask"));
}

interface Drill extends Point2D {
  drillMm: number;
}

function roundPad(hole: Drill, diameter: number, layers: Pad["layers"]): Pad {
  return {
    number: "",
    x: hole.x,
    y: hole.y,
    rotDeg: 0,
    widthMm: diameter,
    heightMm: diameter,
    drillMm: hole.drillMm,
    mount: "tht",
    layers,
    shape: "circle",
  };
}

function mechanicalRecords(doc: BoardDocument) {
  const bottom = doc.stackup.layers;
  const lines = doc.board.mountingHoles
    .filter((hole) => hole.plated)
    .map((h) => {
      const pad = roundPad(h, h.padMm ?? h.drillMm, h.padMm ? ["F.Mask", "B.Mask"] : []);
      return testRecord(pad, "N/C", "", bottom);
    });
  for (const slot of doc.board.slots) {
    if (slot.plated) {
      lines.push(testRecord(platedSlotPad(slot), "N/C", "", bottom));
    }
  }
  return lines;
}

function testRecords(doc: BoardDocument, signals: Map<string, string>) {
  const bottom = doc.stackup.layers;
  const lines = mechanicalRecords(doc);
  for (const c of doc.components) {
    for (const p of padsOf(doc, c).filter((pad) => pad.mount !== "npth")) {
      const net = signals.get(resolvePadNetId(p, c.pinNets)) ?? "N/C";
      lines.push(testRecord(p, net, c.ref, bottom));
    }
  }
  for (const v of doc.routes.vias) {
    const pad = roundPad(v, v.diameterMm, v.layers);
    lines.push(testRecord(pad, signals.get(v.netId) ?? "N/C", "VIA", bottom));
  }
  return lines.toSorted((a, b) => a.slice(3, 17).localeCompare(b.slice(3, 17)));
}

export function emitIpc356(doc: BoardDocument) {
  const { signals, aliases } = netNames(doc.nets);
  const job = field(doc.meta.name, 63);
  const lines = [
    `P  JOB   ${job}`,
    "P  CODE  00",
    "P  UNITS CUST 0",
    `P  TITLE ${job}`,
    `P  NUM   ${job}`,
    `P  REV   ${field(doc.meta.revisionLabel, 63)}`,
    "P  VER   IPC-D-356A",
    "P  IMAGE PRIMARY",
    ...aliases,
    ...testRecords(doc, signals),
    "999",
  ];
  return lines.map((line) => `${line.padEnd(80)}\r\n`).join("");
}
