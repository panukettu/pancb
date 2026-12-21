import type { BoardDocument, Pad, Via } from "../../types.ts";
import { resolvePadNetId } from "../footprints/pads.ts";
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

function field(name: string, n: number) {
  return name
    .replaceAll(/[^!-~]/g, "_")
    .slice(0, n)
    .padEnd(n);
}

function testRecord(p: Pad, name: string, ref: string, bottom: number) {
  const drilled = p.mount !== "smd";
  const code = drilled ? "317" : "327";
  const pin = p.number ? `-${field(p.number, 4)}` : "     ";
  const hole = drilled ? `D${units(p.drillMm ?? 0)}P` : "      ";
  const side = p.layers.includes("F.Cu") ? 1 : bottom;
  const access = drilled ? 0 : side;
  const rotation = String((360 - (Math.round(p.rotDeg) % 360)) % 360).padStart(3, "0");
  const size = `X${units(p.widthMm)}Y${units(p.shape === "circle" ? 0 : p.heightMm)}`;
  return `${code}${field(name, 14)}   ${field(ref, 6)}${pin} ${hole}A${String(access).padStart(2, "0")}X${coordinate(p.x)}Y${coordinate(p.y)}${size}R${rotation}S${mask(p)}`;
}

function mask(p: Pad) {
  return Number(!p.layers.includes("F.Mask")) + 2 * Number(!p.layers.includes("B.Mask"));
}

function viaPad(v: Via): Pad {
  return {
    number: "",
    x: v.x,
    y: v.y,
    rotDeg: 0,
    widthMm: v.diameterMm,
    heightMm: v.diameterMm,
    drillMm: v.drillMm,
    mount: "tht",
    layers: v.layers,
    shape: "circle",
  };
}

export function emitIpc356(doc: BoardDocument) {
  const lines = ["C  pancb", "P  CODE 00", "P  UNITS CUST 0", "P  DIM N"];
  const nets = new Map(doc.nets.map((n) => [n.id, n.name]));
  const bottom = doc.stackup.layers;
  for (const c of doc.components) {
    for (const p of padsOf(doc, c).filter((pad) => pad.mount !== "npth")) {
      const net = nets.get(resolvePadNetId(p, c.pinNets)) ?? "N/C";
      lines.push(testRecord(p, net, c.ref, bottom));
    }
  }
  for (const v of doc.routes.vias) {
    lines.push(testRecord(viaPad(v), nets.get(v.netId) ?? "N/C", "VIA", bottom));
  }
  return [...lines, "999", ""].join("\r\n");
}
