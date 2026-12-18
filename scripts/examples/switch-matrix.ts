import type { BoardBuilder, GridCell } from "../../src/cli/sdk.ts";

const ROWS = 4;
const COLS = 4;
const PITCH = 19.05;
const ORIGIN = { x: 14, y: 78 };

function keyNets(cell: GridCell) {
  return { 1: `COL${cell.col}`, 2: `K${cell.index + 1}` };
}

function diodeNets(cell: GridCell) {
  return { 1: `ROW${cell.row}`, 2: `K${cell.index + 1}` };
}

function ledNets(cell: GridCell) {
  return { 1: `LROW${cell.row}`, 2: `LCOL${cell.col}` };
}

function headerNets() {
  const groups = ["ROW", "COL", "LROW", "LCOL"].flatMap((prefix) =>
    Array.from({ length: 4 }, (_, i) => `${prefix}${i}`),
  );
  return Object.fromEntries(groups.map((net, i) => [String(i + 1), net]));
}

/** 4×4 MX macro pad: key matrix with per-key diodes and a multiplexed reverse-mount LED matrix. */
export default function build(sdk: BoardBuilder) {
  const grid = { rows: ROWS, cols: COLS, pitchX: PITCH, pitchY: -PITCH };
  sdk
    .meta({ name: "Macro Pad 4x4" })
    .fabProfile("jlcpcb-2l-std")
    .stackup({ maskColor: "matte-black", finish: "enig" })
    .roundedOutline(92, 92, 4);
  for (const [x, y] of [
    [3.5, 3.5],
    [88.5, 3.5],
    [88.5, 88.5],
    [3.5, 88.5],
  ]) {
    sdk.addMountingHole({ x: x ?? 0, y: y ?? 0, drillMm: 3.2 });
  }
  sdk
    .placeGrid({
      ...grid,
      refPrefix: "SW",
      value: "MX",
      footprint: { familyId: "key-switch", params: { type: "mx" } },
      origin: ORIGIN,
      pinNets: keyNets,
    })
    .placeGrid({
      ...grid,
      refPrefix: "D",
      value: "1N4148W",
      footprint: { familyId: "diode", params: { package: "SOD-123" } },
      origin: { x: ORIGIN.x, y: ORIGIN.y - PITCH / 2 },
      pinNets: diodeNets,
    })
    .placeGrid({
      ...grid,
      refPrefix: "LED",
      value: "SK6812-REV",
      footprint: { familyId: "smd-led", params: { size: "0603", style: "reverse" } },
      origin: { x: ORIGIN.x, y: ORIGIN.y - 5.08 },
      side: "bottom",
      pinNets: ledNets,
    })
    .place(
      "J1",
      "Matrix 2x8",
      { familyId: "header", params: { rows: 2, pinsPerRow: 8 } },
      {
        x: 86,
        y: 49.4,
        pinNets: headerNets(),
      },
    );
}
