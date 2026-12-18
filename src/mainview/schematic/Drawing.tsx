import { memo, type ReactNode } from "react";

import { assignmentLabel } from "../../shared/electrical.ts";
import type { Net } from "../../types.ts";
import {
  EDGE,
  HEADER,
  LABEL,
  powerNet,
  type Diagram,
  type Rail,
  type SymbolBox,
  type Terminal,
} from "./layout.ts";
import { Mark } from "./Marks.tsx";
import type { SchematicProps } from "./types.ts";

interface DrawingProps extends Pick<SchematicProps, "selection" | "onSelect"> {
  diagram: Diagram;
  onToggle: (box: SymbolBox) => void;
}

interface SymbolProps extends Omit<DrawingProps, "diagram"> {
  box: SymbolBox;
}

interface PinProps extends SymbolProps {
  terminal: Terminal;
}

interface TargetProps {
  children: ReactNode;
  label: string;
  pressed?: boolean;
  onPick: () => void;
  className: string;
  transform?: string;
  "data-net-id"?: string;
  "data-pin"?: string;
}

function Target({ label, pressed, children, onPick, ...props }: TargetProps) {
  return (
    <g
      {...props}
      role="button"
      aria-label={label}
      aria-pressed={pressed}
      tabIndex={0}
      onClick={onPick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPick();
        }
      }}
    >
      <title>{label}</title>
      {children}
    </g>
  );
}

function short(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function PinText(props: PinProps) {
  const { box, terminal } = props;
  const { pin, side, count } = terminal;
  if (count) {
    return (
      <text x="-32" y="5" textAnchor="end">
        {count} {pin.net ? "pins" : "free"}
      </text>
    );
  }
  if (box.discrete) {
    const name = [pin.number, pin.name].join(" ");
    return (
      <text x={-side * 4} y="-6" textAnchor={side === 1 ? "end" : "start"}>
        {short(name, 7)}
      </text>
    );
  }
  return <Contact {...props} />;
}

function Contact({ box, terminal }: PinProps) {
  const { pin, side } = terminal;
  const anchor = side === 1 ? "end" : "start";
  const connector = box.part.symbol === "connector";
  const socket = box.part.pins.length > 8 ? 0 : 14;
  const offset = connector ? 10 + socket : 10;
  const nameX = offset + Math.max(26, Math.min(5, pin.number.length) * 9 + 6);
  return (
    <g textAnchor={anchor}>
      {connector && <circle className="sc-socket" cx={-side * socket} r="5" />}
      <text x={-side * offset} y="5" className="sc-number">
        {short(pin.number, 5)}
      </text>
      {pin.name && (
        <text x={-side * nameX} y="5">
          {short(pin.name, Math.floor((98 - nameX) / 8.6))}
        </text>
      )}
    </g>
  );
}

function pinSelected({ box, terminal, selection }: PinProps) {
  const { pin } = terminal;
  if (selection.padNumber !== undefined) {
    return selection.componentIds.includes(box.part.id) && selection.padNumber === pin.number;
  }
  return pin.net !== undefined && pin.net.id === selection.netId && box.part.change !== "removed";
}

function Pin(props: PinProps) {
  const { box, terminal, onSelect, onToggle } = props;
  const { part } = box;
  const { pin, side, x, y, count } = terminal;
  const label = [
    part.ref,
    count ? `${count} pins` : pin.number,
    pin.name,
    assignmentLabel(pin.net, pin.previousNet),
  ]
    .filter(Boolean)
    .join(" · ");
  const width = box.discrete ? 55 : 96;
  return (
    <Target
      transform={`translate(${x} ${y})`}
      className={pin.previousNet === undefined ? "sc-pin" : "sc-pin sc-changed"}
      data-pin={count ? undefined : pin.number}
      label={label}
      pressed={pinSelected(props)}
      onPick={() =>
        count
          ? onToggle(box)
          : onSelect({ componentIds: [part.id], padNumber: pin.number, netId: pin.net?.id })
      }
    >
      <rect x={side === 1 ? -width : -26} y="-11" width={width + 26} height="22" rx="4" />
      <path d={`M0 0h${side * 20}`} />
      <circle cx={side * 20} r="3.7" className={pin.net ? "sc-joined" : "sc-open"} />
      <PinText {...props} />
    </Target>
  );
}

function netStyle(net: Net) {
  if (/^[ADP]?GND$/i.test(net.name)) {
    return "sc-ground";
  }
  return powerNet(net) ? "sc-power" : "sc-signal";
}

function Lost({ terminal }: Pick<PinProps, "terminal">) {
  const { pin, side, y } = terminal;
  return pin.previousNet ? (
    <text className="sc-lost" x={side * LABEL} y={y + 5} textAnchor={side === 1 ? "start" : "end"}>
      {short(pin.previousNet.name, 10)} → ∅
    </text>
  ) : null;
}

function netLabel(net: Net, previous?: Net | null) {
  if (previous === undefined) {
    return short(net.name, 12);
  }
  if (previous?.name === net.name) {
    return `${short(previous.id, 5)} → ${short(net.id, 5)}`;
  }
  return `${short(previous?.name ?? "∅", 5)} → ${short(net.name, 5)}`;
}

function NetLabel({ box, terminal, selection, onSelect }: PinProps) {
  const { pin, side, y } = terminal;
  const { net } = pin;
  if (!net) {
    return <Lost terminal={terminal} />;
  }
  const label = netLabel(net, pin.previousNet);
  const width = label.length * 8.6 + 16;
  return (
    <g
      className={netStyle(net)}
      transform={`translate(${side * LABEL} ${y})`}
      data-removed={box.part.change === "removed"}
    >
      <path className="sc-wire" d={`M0 0h${side * (EDGE + 20 - LABEL)}`} />
      <Target
        className="sc-label"
        data-net-id={net.id}
        label={assignmentLabel(pin.net, pin.previousNet)}
        pressed={selection.netId === net.id && box.part.change !== "removed"}
        onPick={() => onSelect({ componentIds: [], netId: net.id })}
      >
        <path transform={`scale(${side} 1)`} d={`M0 0l7 -10H${width}v20H7Z`} />
        <text x={side * 11} y="5" textAnchor={side === 1 ? "start" : "end"}>
          {label}
        </text>
      </Target>
    </g>
  );
}

function GridToggle({ box, onToggle }: SymbolProps) {
  const { compact, part } = box;
  return (
    <Target
      className="sc-toggle"
      transform="translate(92 18)"
      label={`${compact ? "Expand" : "Collapse"} ${part.ref}`}
      onPick={() => onToggle(box)}
    >
      <rect x="-14" y="-14" width="28" height="28" rx="6" />
      <path d={compact ? "M-6 0H6M0 -6V6" : "M-6 0H6"} />
    </Target>
  );
}

function Heading({ box }: Pick<SymbolProps, "box">) {
  const { part } = box;
  return (
    <>
      <text x={-EDGE} y="16" className="sc-ref">
        {short(part.ref, 10)}
      </text>
      <text x={-EDGE} y="35" className="sc-value">
        {short(part.value, part.symbol === "grid" ? 20 : 25)}
      </text>
      {part.change && (
        <text className="sc-badge" x={part.symbol === "grid" ? 64 : EDGE} y="15" textAnchor="end">
          {part.change[0]?.toUpperCase()}
          {part.change.slice(1)}
        </text>
      )}
    </>
  );
}

function Body({ box, selection, onSelect }: SymbolProps) {
  const { part, height, discrete } = box;
  return (
    <Target
      label={`${part.ref} · ${part.value}`}
      className="sc-symbol"
      pressed={selection.componentIds.includes(part.id)}
      onPick={() => onSelect({ componentIds: [part.id] })}
    >
      <rect
        className="sc-halo"
        x={-EDGE - 6}
        y="-5"
        width={EDGE * 2 + 12}
        height={height + 12}
        rx="8"
      />
      <Heading box={box} />
      {discrete ? (
        <g className="sc-mark" transform={`translate(0 ${HEADER + 18})`}>
          <Mark part={part} />
        </g>
      ) : (
        <rect
          className="sc-body"
          x={-EDGE}
          y={HEADER}
          width={2 * EDGE}
          height={height - HEADER}
          rx="3"
        />
      )}
    </Target>
  );
}

function GridSummary({ box }: Pick<SymbolProps, "box">) {
  let hidden = box.part.pins.length;
  for (const { count } of box.terminals) {
    hidden -= count ?? 0;
  }
  return (
    <g className="sc-count">
      <path
        d="M-94 65h52M-94 76h52M-94 87h52"
        stroke="currentColor"
        strokeWidth="4"
        strokeDasharray="0.1 11"
        strokeLinecap="round"
      />
      {hidden > 0 && (
        <text x="76" y="117" textAnchor="end">
          + {hidden} pins
        </text>
      )}
      <text x="-98" y="114">
        {box.part.pins.length} pins
      </text>
    </g>
  );
}

function Component(props: SymbolProps) {
  const { box } = props;
  const { part, terminals } = box;
  return (
    <g data-change={part.change}>
      <g transform={`translate(${box.x} ${box.y})`}>
        {terminals.map((terminal) => (
          <NetLabel key={terminal.y * terminal.side} {...props} terminal={terminal} />
        ))}
      </g>
      <g data-ref={part.ref} transform={`translate(${box.x} ${box.y})`}>
        <Body {...props} />
        {terminals.map((terminal) => (
          <Pin key={terminal.y * terminal.side} {...props} terminal={terminal} />
        ))}
        {box.compact && <GridSummary box={box} />}
        {part.symbol === "grid" && <GridToggle {...props} />}
      </g>
    </g>
  );
}

interface BusProps extends Pick<DrawingProps, "selection" | "onSelect"> {
  rail: Rail;
}

function Bus({ rail, selection, onSelect }: BusProps) {
  const { net, x, taps } = rail;
  return (
    <Target
      label={net.name}
      className={`sc-bus ${netStyle(net)}`}
      pressed={net.id === selection.netId}
      onPick={() => onSelect({ componentIds: [], netId: net.id })}
    >
      <line x1={x} y1={taps[0]} x2={x} y2={taps.at(-1)} />
      {taps.map((y) => (
        <circle key={y} cx={x} cy={y} r="4" />
      ))}
    </Target>
  );
}

function DrawingView({ diagram, ...props }: DrawingProps) {
  return (
    <>
      {diagram.boxes.map((box) => (
        <Component key={box.part.id} box={box} {...props} />
      ))}
      {diagram.rails.map((rail) => (
        <Bus key={`${rail.x}:${rail.net.id}`} rail={rail} {...props} />
      ))}
    </>
  );
}

export const Drawing = memo(DrawingView);
