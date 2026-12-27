import type { BoardDocument, Net, Pad, Point2D } from "../../types.ts";
import { resolvePadNetId } from "../footprints/pads.ts";
import { platedSlotPad } from "../model/geometry.ts";
import { copperLayers } from "../routing/connectivity.ts";
import { padsOf } from "./excellon.ts";

const UNIT_MM = 0.00254;

function units(mm: number, label: string, width = 4) {
  const value = String(Math.round(Math.abs(mm) / UNIT_MM));
  if (!Number.isFinite(mm) || value.length > width) {
    const max = ((10 ** width - 1) * UNIT_MM).toFixed(5);
    throw new RangeError(
      `IPC-D-356A ${label} of ${mm} mm cannot fit ${width} digits (maximum ${max} mm). Disable IPC export or reduce the dimension.`,
    );
  }
  return value.padStart(width, "0");
}

function coordinate(n: number, label: string) {
  return `${n < 0 ? "-" : "+"}${units(n, label, 6)}`;
}

function checkIdentifier(value: string, label: string, width: number) {
  if (value.length > width || !/^[!-~]+$/u.test(value)) {
    throw new RangeError(
      `IPC-D-356A ${label} must use 1 to ${width} printable ASCII characters without spaces. Rename it or disable IPC export.`,
    );
  }
}

function jobField(name: string) {
  return name
    .replaceAll(/[^!-~]/gu, "_")
    .slice(0, 63)
    .padEnd(63);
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

interface Contact {
  pad: Pad;
  name: string;
  ref: string;
  item: string;
}

function testRecord({ pad: p, name, ref, item }: Contact, access = 0) {
  const drilled = p.mount !== "smd";
  const code = drilled ? "317" : "327";
  const pin = p.number ? `-${p.number.padEnd(4)} ` : "     M";
  const hole = drilled ? `D${units(p.drillMm ?? 0, `${item} drill diameter`)}P` : "      ";
  const position = `X${coordinate(p.x, `${item} X coordinate`)}Y${coordinate(p.y, `${item} Y coordinate`)}`;
  const rotation = String(((Math.round(p.rotDeg) % 360) + 360) % 360).padStart(3, "0");
  const size = `X${units(p.widthMm, `${item} X size`)}Y${units(p.shape === "circle" ? 0 : p.heightMm, `${item} Y size`)}`;
  return `${code}${name.padEnd(14)}   ${ref.padEnd(6)}${pin}${hole}A${String(access).padStart(2, "0")}${position}${size}R${rotation} S${mask(p)}`;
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
  const lines = doc.board.mountingHoles
    .filter((hole) => hole.plated)
    .map((h) => {
      const pad = roundPad(h, h.padMm ?? h.drillMm, h.padMm ? ["F.Mask", "B.Mask"] : []);
      return testRecord({ pad, name: "N/C", ref: "", item: `mounting hole ${h.id}` });
    });
  for (const slot of doc.board.slots) {
    if (slot.plated) {
      lines.push(
        testRecord({ pad: platedSlotPad(slot), name: "N/C", ref: "", item: `slot ${slot.id}` }),
      );
    }
  }
  return lines;
}

function padRecords(doc: BoardDocument, contact: Contact) {
  const { pad, ref, item } = contact;
  if (ref.toUpperCase() === "VIA") {
    throw new RangeError(
      `IPC-D-356A ${item} uses the reserved VIA reference. Rename it or disable IPC export.`,
    );
  }
  checkIdentifier(ref, `${item} reference`, 6);
  if (pad.number) {
    checkIdentifier(pad.number, `${item} pin`, 4);
  }
  if (pad.mount === "tht") {
    return [testRecord(contact)];
  }
  return copperLayers(doc).flatMap((layer, i) =>
    pad.layers.includes(layer) ? [testRecord(contact, i + 1)] : [],
  );
}

function testRecords(doc: BoardDocument, signals: Map<string, string>) {
  const lines = mechanicalRecords(doc);
  for (const c of doc.components) {
    for (const p of padsOf(doc, c).filter((pad) => pad.mount !== "npth")) {
      const net = signals.get(resolvePadNetId(p, c.pinNets)) ?? "N/C";
      const item = `pad ${c.ref}.${p.number}`;
      lines.push(...padRecords(doc, { pad: p, name: net, ref: c.ref, item }));
    }
  }
  for (const v of doc.routes.vias) {
    const pad = roundPad(v, v.diameterMm, v.layers);
    lines.push(
      testRecord({ pad, name: signals.get(v.netId) ?? "N/C", ref: "VIA", item: `via ${v.id}` }),
    );
  }
  return lines.toSorted((a, b) => a.slice(3, 17).localeCompare(b.slice(3, 17)));
}

export function emitIpc356(doc: BoardDocument) {
  const { signals, aliases } = netNames(doc.nets);
  const job = jobField(doc.meta.name);
  const lines = [
    `P  JOB   ${job}`,
    "P  CODE  00",
    "P  UNITS CUST 0",
    `P  TITLE ${job}`,
    `P  NUM   ${job}`,
    `P  REV   ${jobField(doc.meta.revisionLabel)}`,
    "P  VER   IPC-D-356A",
    "P  IMAGE PRIMARY",
    ...aliases,
    ...testRecords(doc, signals),
    "999",
  ];
  return lines.map((line) => `${line.padEnd(80)}\r\n`).join("");
}
