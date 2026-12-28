import type { BoardDocument, Pad, Point2D } from "../../types.ts";
import { MM_TO_NM } from "./units.ts";

const HASH_PRIME_1 = 16_777_619;
const HASH_PRIME_2 = 1_597_334_677;

export interface Hasher {
  h1: number;
  h2: number;
  n: number;
}

export function createHasher(): Hasher {
  return { h1: 17, h2: 31, n: 0 };
}

export function mixInt(h: Hasher, value: number) {
  h.h1 = Math.imul(h.h1 + value, HASH_PRIME_1);
  h.h2 = Math.imul(h.h2 + value, HASH_PRIME_2);
  h.n += 1;
}

export function mixNum(h: Hasher, value: number) {
  mixInt(h, Math.round(value * MM_TO_NM));
}

function mixNumOpt(h: Hasher, value?: number) {
  if (value === undefined) {
    mixInt(h, 0);
    return;
  }
  mixInt(h, 1);
  mixNum(h, value);
}

export function mixStr(h: Hasher, value = "\0") {
  let { h1, h2 } = h;
  const len = value.length;
  h1 = Math.imul(h1 + len, HASH_PRIME_1);
  h2 = Math.imul(h2 + len, HASH_PRIME_2);
  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 + code, HASH_PRIME_1);
    h2 = Math.imul(h2 + code, HASH_PRIME_2);
  }
  h.h1 = h1;
  h.h2 = h2;
  h.n += len + 1;
}

export function hashPoints(h: Hasher, pts: Point2D[]) {
  mixInt(h, pts.length);
  for (const pt of pts) {
    mixNum(h, pt.x);
    mixNum(h, pt.y);
  }
}

function hashPadExtras(h: Hasher, pad: Pad) {
  mixNumOpt(h, pad.drillMm);
  mixNumOpt(h, pad.slotLengthMm);
  mixNumOpt(h, pad.maskExpandMm);
  mixNumOpt(h, pad.roundRectRatio);
  mixNumOpt(h, pad.trapezoidDeltaMm);
  hashPoints(h, pad.polygon ?? []);
  hashLayers(h, pad.layers);
}

function hashPad(h: Hasher, pad: Pad) {
  mixStr(h, pad.number);
  hashLayers(h, pad.pinNumbers ?? []);
  mixNum(h, pad.x);
  mixNum(h, pad.y);
  mixNum(h, pad.widthMm);
  mixNum(h, pad.heightMm);
  mixNum(h, pad.rotDeg);
  mixStr(h, pad.shape);
  mixStr(h, pad.mount);
  hashPadExtras(h, pad);
}

function hashLayers(h: Hasher, layers: string[]) {
  mixInt(h, layers.length);
  for (const layer of layers) {
    mixStr(h, layer);
  }
}

export function hashPinNets(h: Hasher, pinNets: Record<string, string>) {
  for (const pin in pinNets) {
    if (Object.hasOwn(pinNets, pin)) {
      mixStr(h, pin);
      mixStr(h, pinNets[pin] ?? "");
    }
  }
}

export function hashFootprintOnce(h: Hasher, doc: BoardDocument, fpId: string, seen: Set<string>) {
  if (seen.has(fpId)) {
    return;
  }
  seen.add(fpId);
  const pads = doc.footprints[fpId]?.pads ?? [];
  mixInt(h, pads.length);
  for (const pad of pads) {
    hashPad(h, pad);
  }
}

export function hashPointOpt(h: Hasher, pt?: Point2D) {
  if (!pt) {
    mixInt(h, 0);
    return;
  }
  mixInt(h, 1);
  mixNum(h, pt.x);
  mixNum(h, pt.y);
}
