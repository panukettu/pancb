import { CONNECTOR_FAMILIES } from "../../shared/footprints/connectors.ts";
import { getDevice, padMatchesPin } from "../../shared/footprints/index.ts";
import type { ComponentInstance, EmbeddedFootprint } from "../../types.ts";
import type { SymbolKind } from "./types.ts";

const symbols = new Map<string, SymbolKind>([
  ["protoboard", "grid"],
  ["resistor", "resistor"],
  ["capacitor", "capacitor"],
  ["tantalum", "capacitor"],
  ["smd-electrolytic", "capacitor"],
  ["radial-cap", "capacitor"],
  ["inductor", "inductor"],
  ["molded-inductor", "inductor"],
  ["diode", "diode"],
  ["led", "led"],
  ["smd-led", "led"],
  ["tht-led", "led"],
  ["switch", "switch"],
  ["tact-switch", "switch"],
  ["key-switch", "switch"],
  ["edge-finger", "connector"],
]);
for (const { id } of CONNECTOR_FAMILIES) {
  symbols.set(id, "connector");
}

const passives = new Map<string, SymbolKind>([
  ["R", "resistor"],
  ["C", "capacitor"],
  ["L", "inductor"],
  ["D", "diode"],
]);

function passiveSymbol({ ref, value }: ComponentInstance): SymbolKind {
  const unit = /^\s*\d+(?:\.\d+)?\s*[pnuµm]?(?<unit>[fh])\b/iu.exec(value)?.groups?.["unit"];
  if (unit) {
    return unit.toUpperCase() === "F" ? "capacitor" : "inductor";
  }
  const prefix = /^[a-z]+/iu.exec(ref)?.[0].toUpperCase();
  return passives.get(prefix ?? "") ?? "block";
}

export function symbolKind(
  family: string,
  component: ComponentInstance,
  count: number,
): SymbolKind {
  if (count === 2 && (family === "chip" || family === "axial")) {
    return passiveSymbol(component);
  }
  return symbols.get(family) ?? "block";
}

function numbered(names: string, prefix = "") {
  return new Map(names.split(" ").map((name, i) => [`${prefix}${i + 1}`, name]));
}

// Raspberry Pi Pico 2 W pinout, RP-008305-DS.
const pico = numbered(
  "GP0 GP1 GND GP2 GP3 GP4 GP5 GND GP6 GP7 " +
    "GP8 GP9 GND GP10 GP11 GP12 GP13 GND GP14 GP15 " +
    "GP16 GP17 GND GP18 GP19 GP20 GP21 GND GP22 RUN " +
    "GP26 GP27 AGND GP28 ADC_VREF 3V3(OUT) 3V3_EN GND VSYS VBUS",
);

// USB Type-C Cable and Connector Specification 2.0, table 3-4.
const usbC = new Map([
  ...numbered("GND TXp1 TXn1 VBUS CC1 Dp1 Dn1 SBU1 VBUS RXn2 RXp2 GND", "A"),
  ...numbered("GND TXp2 TXn2 VBUS CC2 Dp2 Dn2 SBU2 VBUS RXn1 RXp1 GND", "B"),
  ["A1/B12", "GND"],
  ["B1/A12", "GND"],
  ["A4/B9", "VBUS"],
  ["B4/A9", "VBUS"],
  ["S1", "Shield"],
]);

// Diodes Incorporated AP2112, DS39724, SOT25.
const ap2112 = numbered("VIN GND EN NC VOUT");

export function pinNames(fp: EmbeddedFootprint, component: ComponentInstance) {
  const device = component.deviceId ? getDevice(component.deviceId) : undefined;
  if (device) {
    return new Map(
      device.pins
        .filter(
          (pin) =>
            pin.number !== pin.name &&
            fp.pads.some(
              (pad) => padMatchesPin(pad, pin.number) && padMatchesPin(pad, pin.landNumber),
            ),
        )
        .map((pin) => [pin.number, pin.name]),
    );
  }
  return templatePinNames(fp, component);
}

function templatePinNames(fp: EmbeddedFootprint, component: ComponentInstance) {
  if (fp.provenance?.source !== "parametric") {
    return undefined;
  }
  if (fp.family === "module" && fp.name === "Pico-2W") {
    return pico;
  }
  if (fp.family === "usb-c") {
    return usbC;
  }
  if (fp.name === "SOT-23-5_N" && component.value === "AP2112K-3.3") {
    return ap2112;
  }
  return undefined;
}
