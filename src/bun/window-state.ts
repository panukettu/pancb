import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

export interface WindowFrame {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export const DEFAULT_WINDOW_FRAME = { width: 680, height: 520 };

const frameSchema = z.object({
  width: z.number().min(280).transform(Math.round),
  height: z.number().min(180).transform(Math.round),
  x: z.unknown().optional(),
  y: z.unknown().optional(),
});

function normalizeFrame(value: unknown): WindowFrame | undefined {
  const { data } = frameSchema.safeParse(value);
  if (!data) {
    return undefined;
  }
  const { width, height, x, y } = data;
  if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
    return { width, height, x: Math.round(x), y: Math.round(y) };
  }
  return { width, height };
}

export function parseWindowFrame(raw: string): WindowFrame | undefined {
  try {
    return normalizeFrame(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

export function loadWindowFrame(file: string): WindowFrame {
  try {
    return parseWindowFrame(readFileSync(file, "utf8")) ?? { ...DEFAULT_WINDOW_FRAME };
  } catch {
    return { ...DEFAULT_WINDOW_FRAME };
  }
}

export function saveWindowFrame(file: string, frame: WindowFrame) {
  const normalized = normalizeFrame(frame);
  if (normalized) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(normalized)}\n`);
    } catch {
      // Window preferences are best effort.
    }
  }
}
