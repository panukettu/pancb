import { useMemo, useState } from "react";

import { buildCircuit } from "../schematic/circuit.ts";
import { Schematic } from "../schematic/Schematic.tsx";
import {
  activeDocument,
  isDraftBusy,
  studio,
  useCircuitSelection,
  useStudioStore,
} from "../store.ts";

export function ViewSwitch() {
  const schematic = useStudioStore((s) => s.viewMode === "schematic");
  return (
    <nav className="pill glass view-switch" aria-label="View">
      <button
        type="button"
        aria-label="Board"
        aria-pressed={!schematic}
        onClick={() => studio.setView("2d")}
      >
        Board
      </button>
      <button
        type="button"
        aria-label="Schematic"
        aria-pressed={schematic}
        onClick={() => studio.setView("schematic")}
      >
        Schematic
      </button>
    </nav>
  );
}

function SheetView() {
  const active = useStudioStore((s) => s.viewMode === "schematic");
  const doc = useStudioStore((s) => (active ? activeDocument(s) : undefined));
  const original = useStudioStore((s) =>
    active && isDraftBusy(s) ? s.project.document : undefined,
  );
  const circuit = useMemo(
    () => (doc ? buildCircuit(doc, original) : { parts: [], nets: [], unroutedCount: 0 }),
    [doc, original],
  );
  const { selected } = useCircuitSelection(active);
  return (
    <div className="schematic-host" inert={!active}>
      <Schematic
        circuit={circuit}
        selection={selected}
        onSelect={studio.handleCircuitSelection}
        active={active}
      />
    </div>
  );
}

export function SchematicHost() {
  const active = useStudioStore((s) => s.viewMode === "schematic");
  const [visited, setVisited] = useState(active);
  if (active && !visited) {
    setVisited(true);
  }
  return active || visited ? <SheetView /> : null;
}
