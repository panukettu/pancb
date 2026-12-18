import type { PinRouting } from "../../shared/pin-routing.ts";
import type { Net } from "../../types.ts";

export type SymbolKind =
  | "block"
  | "connector"
  | "grid"
  | "resistor"
  | "capacitor"
  | "inductor"
  | "diode"
  | "led"
  | "switch";

export interface SheetPin {
  number: string;
  name?: string;
  net?: Net;
  routing?: PinRouting;
  previousNet?: Net | null;
}

export interface SheetPart {
  id: string;
  ref: string;
  value: string;
  symbol: SymbolKind;
  pins: SheetPin[];
  change?: "added" | "modified" | "removed";
}

export interface Circuit {
  parts: SheetPart[];
  nets: Net[];
  unroutedCount: number;
}

export interface CircuitSelection {
  componentIds: string[];
  padNumber?: string;
  netId?: string;
}

export interface SchematicProps {
  circuit: Circuit;
  selection: CircuitSelection;
  onSelect: (selection: CircuitSelection) => void;
  active: boolean;
}
