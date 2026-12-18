import { useMemo } from "react";

import { createEmptyBoard } from "../../shared/model/index.ts";
import { guideStages } from "./guide-board.ts";
import { boardPreview } from "./view-model.ts";

function finishedBoard() {
  const { board } = guideStages(createEmptyBoard());
  return { preview: boardPreview(board), components: board.components };
}

interface PartProps {
  refId: string;
}
function Resistor() {
  return (
    <>
      <path d="M-5 0H5" stroke="var(--muted)" />
      <rect x="-3.2" y="-1.2" width="6.4" height="2.4" rx=".6" fill="var(--surface)" />
      <path d="M-2 -1V1M0 -1V1M2 -1V1" stroke="var(--gold)" />
    </>
  );
}
function Part({ refId }: PartProps) {
  switch (refId) {
    case "BT1": {
      return (
        <>
          <circle r="10" className="component" />
          <path d="M-11 -5H11V5H-11Z" fill="var(--muted)" />
          <path d="M-2 0H2M0 -2V2" stroke="var(--surface)" />
        </>
      );
    }
    case "SW1": {
      return (
        <>
          <rect x="-3" y="-3" width="6" height="6" rx=".6" className="component" />
          <circle r="1.8" fill="var(--surface)" />
        </>
      );
    }
    case "D1": {
      return (
        <>
          <circle r="2.9" fill="var(--error)" />
          <path d="M-5 0H-7M5 0H7M-3 -3L-5 -5M3 -3L5 -5M0 -4V-6" stroke="var(--accent)" />
        </>
      );
    }
    default: {
      return <Resistor />;
    }
  }
}

export function GuidePreview() {
  const { preview, components } = useMemo(() => finishedBoard(), []);
  return (
    <svg
      className="template-thumb"
      viewBox={preview.viewBox}
      role="img"
      aria-label="Blinker board with coin cell, button, resistor and red LED"
    >
      <polygon className="board" points={preview.outline} />
      {preview.tracks.map((t, i) => (
        <polyline key={i} className="track" points={t.points} strokeWidth={t.widthMm} />
      ))}
      {preview.pads.map((p, i) => (
        <circle key={i} className="pad" cx={p.cx} cy={p.cy} r={p.r} strokeWidth={p.ring} />
      ))}
      {components.map(({ ref, x, y }) => (
        <g key={ref} transform={`translate(${x} ${-y})`}>
          <Part refId={ref} />
        </g>
      ))}
    </svg>
  );
}
