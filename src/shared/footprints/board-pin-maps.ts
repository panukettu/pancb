import type { DeviceDefinition, DevicePin, DeviceSource } from "../../types.ts";

function evidence(document: string, url: string, limitation: string): DeviceSource {
  return {
    kind: "board-convention",
    document,
    url,
    verifiedAt: "2026-12-21",
    limitations: [limitation],
  };
}

function terminal(number: string, name: string, role: string): DevicePin {
  return {
    number,
    name,
    function: role,
    landNumber: number,
    direction: "passive",
    requirement: "required",
  };
}

function chip(kind: "resistor" | "capacitor", refPrefix: string): DeviceDefinition {
  return {
    id: `chip-${kind}`,
    name: `Nonpolar chip ${kind}`,
    category: "passive",
    refPrefix,
    defaultValue: kind,
    description: `Two interchangeable terminals of a nonpolar ${kind}`,
    packageName: "SMD chip",
    footprintFamily: "chip",
    footprintParams: {},
    keywords: ["0603", "0805", "nonpolar", kind === "capacitor" ? "mlcc" : "resistive"],
    pins: ["1", "2"].map((n) => terminal(n, n, `Nonpolar ${kind} terminal`)),
    source: evidence(
      "PanCB power supply chip components and twoTerminalPads",
      "src/shared/model/templates-supply.ts",
      "Pin interchangeability only. Check the selected value, package and ratings separately.",
    ),
  };
}

const led: DeviceDefinition = {
  id: "led-0603-k1",
  name: "0603 LED, cathode on pad 1",
  category: "indicator",
  refPrefix: "D",
  defaultValue: "LED",
  description: "Top-emitting LED with cathode K on pad 1 and anode A on pad 2",
  packageName: "0603",
  footprintFamily: "smd-led",
  footprintParams: { size: "0603" },
  keywords: ["indicator", "diode", "smd", "K1", "A2"],
  pins: [terminal("1", "K", "Cathode"), terminal("2", "A", "Anode")],
  source: evidence(
    "PanCB power supply D1 and R3, pad 1 on GND and pad 2 fed through R3",
    "src/shared/model/templates-supply.ts",
    "Board pad convention only. Verify polarity marks and ratings for the chosen LED.",
  ),
};

const header: DeviceDefinition = {
  id: "header-1x2-2.54",
  name: "Straight 1x2 pin header",
  category: "connector",
  refPrefix: "J",
  defaultValue: "Header",
  description: "Two numbered through-hole contacts",
  packageName: "1x2 2.54 mm",
  footprintFamily: "header",
  footprintParams: { pitch: "2.54", rows: 1, pinsPerRow: 2, style: "straight", gender: "pin" },
  keywords: ["2-pin", "tht"],
  pins: [terminal("1", "1", "Contact 1"), terminal("2", "2", "Contact 2")],
  source: evidence(
    "PanCB headerPoints and headerPads",
    "src/shared/footprints/connectors-header.ts",
    "Contact numbering only. The board defines the signal on each contact.",
  ),
};

const ph: DeviceDefinition = {
  id: "jst-ph-2-vertical",
  name: "JST PH 2-pin vertical header",
  category: "connector",
  refPrefix: "J",
  defaultValue: "JST PH",
  description: "Two numbered through-hole contacts with rectangular pad 1",
  packageName: "PH 2.00 mm vertical",
  footprintFamily: "jst-ph",
  footprintParams: { pins: "2", mount: "tht", style: "vertical", pitch: "2.00" },
  keywords: ["2p", "tht", "wire-to-board"],
  pins: [terminal("1", "1", "Contact 1"), terminal("2", "2", "Contact 2")],
  source: evidence(
    "PanCB JST_PH and thtWirePads",
    "src/shared/footprints/connectors-wire.ts",
    "Contact numbering only. Verify mating orientation and actual cable and pack polarity separately.",
  ),
};

const probe: DeviceDefinition = {
  id: "test-pad",
  name: "Single test pad",
  category: "test",
  refPrefix: "TP",
  defaultValue: "Test point",
  description: "Exposed copper probe contact without paste",
  packageName: "Round SMD pad",
  footprintFamily: "test-point",
  footprintParams: { style: "pad" },
  keywords: ["probe", "testpoint"],
  pins: [terminal("1", "TP", "Probe contact")],
  source: evidence(
    "PanCB generateTestPoint pad variant",
    "src/shared/footprints/mechanical.ts",
    "The connected net determines the signal under test.",
  ),
};

export const BOARD_PIN_MAPS = [
  chip("resistor", "R"),
  chip("capacitor", "C"),
  led,
  header,
  ph,
  probe,
];
