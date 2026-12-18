import { useCallback, useMemo, useState } from "react";

import { useCamera } from "./camera.ts";
import { Drawing } from "./Drawing.tsx";
import { layout, LABEL, type Diagram, type SymbolBox } from "./layout.ts";
import { Search } from "./Search.tsx";
import type { CircuitSelection, SchematicProps, SheetPart } from "./types.ts";

function selectionText({ circuit, selection }: SchematicProps) {
  const part = circuit.parts.find((p) => p.id === selection.componentIds[0]);
  const pin = part?.pins.find((p) => p.number === selection.padNumber);
  if (pin) {
    return [part?.ref, pin.number, pin.name, pin.net?.name ?? "Unassigned"]
      .filter(Boolean)
      .join(" · ");
  }
  if (part) {
    return `${part.ref} · ${part.value}`;
  }
  return circuit.nets.find((net) => net.id === selection.netId)?.name;
}

function Readout(props: SchematicProps) {
  const { selection, circuit } = props;
  const selected = selectionText(props);
  const part = circuit.parts.find((p) => p.id === selection.componentIds[0]);
  const pin = part?.pins.find((p) => p.number === selection.padNumber);
  return (
    <div className="sc-readout">
      <span title={selected}>
        {selected ?? `${circuit.parts.length} parts · ${circuit.nets.length} nets`}
      </span>
      <span aria-label="PCB routing">
        PCB · {pin?.routing && `${pin.routing} · `}
        {circuit.unroutedCount} unrouted
      </span>
    </div>
  );
}

function locate(diagram: Diagram, selection: CircuitSelection) {
  for (const box of diagram.boxes) {
    if (box.part.id === selection.componentIds[0]) {
      const single = box.terminals.every((pin) => pin.side === 1);
      const offset = single ? 64 : 0;
      return { x: box.x + offset, y: box.y + box.height / 2, width: single ? 356 : 274 };
    }
    const pin = box.terminals.find((p) => p.pin.net?.id === selection.netId && selection.netId);
    if (pin && box.part.change !== "removed") {
      return { x: box.x + pin.side * LABEL, y: box.y + pin.y, width: 262 };
    }
  }
  return undefined;
}

function sheet(parts: SheetPart[], opened: Set<string>, selection: CircuitSelection) {
  const expanded = new Set(opened);
  if (selection.padNumber !== undefined && selection.componentIds[0]) {
    expanded.add(selection.componentIds[0]);
  }
  const diagram = layout(parts, expanded);
  if (selection.netId && !locate(diagram, selection)) {
    const hidden = parts.find(
      (p) => p.symbol === "grid" && p.pins.some((pin) => pin.net?.id === selection.netId),
    );
    if (hidden) {
      expanded.add(hidden.id);
      return layout(parts, expanded);
    }
  }
  return diagram;
}

function useLayout({ selection, circuit, onSelect, active }: SchematicProps) {
  const [opened, setOpened] = useState(new Set<string>());
  const diagram = useMemo(
    () => sheet(circuit.parts, opened, selection),
    [circuit.parts, opened, selection],
  );
  const camera = useCamera(diagram, active);
  const handleLocate = (target: CircuitSelection) => {
    const point = locate(sheet(circuit.parts, opened, target), target);
    if (point) {
      camera.focus(point);
    }
    onSelect(target);
  };
  const { reset } = camera;
  const handleToggle = useCallback(
    ({ part, compact }: SymbolBox) => {
      const next = new Set(opened);
      if (compact) {
        next.add(part.id);
      } else {
        next.delete(part.id);
      }
      reset();
      setOpened(next);
      onSelect({ componentIds: [part.id] });
    },
    [opened, onSelect, reset],
  );
  return { diagram, camera, handleLocate, handleToggle };
}

interface ZoomProps {
  camera: ReturnType<typeof useCamera>;
}

function Zoom({ camera }: ZoomProps) {
  return (
    <>
      <button type="button" aria-label="Zoom out" onClick={() => camera.scale(0.8)}>
        −
      </button>
      <output>{Math.round(camera.zoom * 100)}%</output>
      <button type="button" aria-label="Zoom in" onClick={() => camera.scale(1.25)}>
        +
      </button>
      <button type="button" aria-label="Fit schematic" onClick={() => camera.reset()}>
        Fit
      </button>
    </>
  );
}

export function Schematic(props: SchematicProps) {
  const { circuit, selection, onSelect, active } = props;
  const { diagram, camera, handleLocate, handleToggle } = useLayout(props);
  return (
    <section className="schematic" aria-label="Schematic sheet" hidden={!active}>
      <div className="sc-tools">
        <Search circuit={circuit} onLocate={handleLocate} />
        <Zoom camera={camera} />
      </div>
      <svg {...camera.svg} className="sc-paper" aria-label="Circuit">
        <g transform={camera.transform}>
          <Drawing
            diagram={diagram}
            selection={selection}
            onSelect={onSelect}
            onToggle={handleToggle}
          />
        </g>
        {!diagram.boxes.length && (
          <text x="50%" y="50%" textAnchor="middle">
            No components
          </text>
        )}
      </svg>
      <Readout {...props} />
    </section>
  );
}
