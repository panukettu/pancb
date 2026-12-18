import type { BoardDocument } from "../../types.ts";
import { grid, label, line, PITCH } from "./templates-grid.ts";
import { powerSupply } from "./templates-supply.ts";

const left = 17.5;
const cols = 25;

function bank(doc: BoardDocument, ref: string, y: number, letters: string) {
  const colNets = Array.from({ length: cols }, (_, i) => `${letters}-${i + 1}`);
  grid(doc, { ref, x: left, y, cols, rows: 5, colNets });
  for (const [i, letter] of letters.split("").entries()) {
    label(doc, letter, left - 2.5, y - i * PITCH);
    label(doc, letter, 81, y - i * PITCH);
  }
}

function buses(doc: BoardDocument, ref: string, y: number, rowNets: string[]) {
  grid(doc, { ref, x: left, y, cols, rows: 2, rowNets });
  for (const [i, net] of rowNets.entries()) {
    label(doc, net, 13.5, y - i * PITCH);
  }
  line(doc, [16.23, y + 1.45], [78.5, y + 1.45]);
  line(doc, [16.23, y - 3.99], [78.5, y - 3.99]);
}

export function breadboard(doc: BoardDocument) {
  powerSupply(doc);
  label(doc, "HALF BREADBOARD", 48, 53.6, 1.15);
  label(doc, "USB-C  /  5V + 3V3", 48, 2.4, 1);
  buses(doc, "P1", 49.59, ["5V", "GND"]);
  bank(doc, "P2", 41.97, "ABCDE");
  bank(doc, "P3", 24.19, "FGHIJ");
  buses(doc, "P4", 8.95, ["GND", "3V3"]);
  for (let i = 0; i < cols; i += 1) {
    label(doc, String(i + 1), left + i * PITCH, 28, 0.9);
  }
}
