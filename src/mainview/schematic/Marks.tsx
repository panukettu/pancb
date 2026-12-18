import type { SheetPart } from "./types.ts";

interface MarkProps {
  part: SheetPart;
}

function diode(part: SheetPart) {
  const [first, second] = part.pins;
  const cathode = part.pins.find((pin) => /^(?:k|cathode|c|-)$/i.test(pin.name ?? ""));
  const anode = part.pins.find((pin) => /^(?:a|anode|\+)$/i.test(pin.name ?? ""));
  const fallback = anode ? anode === first : first?.number === "2";
  const reverse = cathode ? cathode === second : fallback;
  return (
    <g transform={reverse ? "scale(-1 1)" : undefined}>
      <path d="M-108 0H-14 M14 0H108 M-14 -16V16 M-14 0L14 -16V16Z" />
      {part.symbol === "led" && (
        <path d="M-22 -8l-11 -11m1 6l-1 -6l6 1 M-31 -5l-11 -11m1 6l-1 -6l6 1" />
      )}
    </g>
  );
}

export function Mark({ part }: MarkProps) {
  switch (part.symbol) {
    case "resistor": {
      return <path d="M-108 0H-30l5 -10l10 20l10 -20l10 20l10 -20l10 20l5 -10H108" />;
    }
    case "capacitor": {
      return <path d="M-108 0H-6 M-6 -17V17 M6 -17V17 M6 0H108" />;
    }
    case "inductor": {
      return (
        <path d="M-108 0H-32a8 10 0 0 1 16 0a8 10 0 0 1 16 0a8 10 0 0 1 16 0a8 10 0 0 1 16 0H108" />
      );
    }
    case "switch": {
      return (
        <g>
          <path d="M-108 0H-23 M-17 -2L17 -16 M23 0H108" />
          <circle cx="-20" r="3" />
          <circle cx="20" r="3" />
        </g>
      );
    }
    default: {
      return diode(part);
    }
  }
}
