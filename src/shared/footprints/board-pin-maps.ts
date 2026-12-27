import type { DeviceDefinition, DevicePin, DeviceSource } from "../../types.ts";
import { seq } from "./ipc7351.ts";

function evidence(document: string, url: string, limitation: string): DeviceSource {
  return {
    kind: "board-convention",
    document,
    url,
    verifiedAt: "2026-12-27",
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

const chipSizes = ["01005", "0201", "0402", "0603", "0805", "1206", "1210", "2010", "2512"];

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
    keywords: [...chipSizes, "smd", "nonpolar", kind === "capacitor" ? "mlcc" : "resistive"],
    pins: ["1", "2"].map((n) => terminal(n, n, `Nonpolar ${kind} terminal`)),
    source: evidence(
      "PanCB power supply chip components and twoTerminalPads",
      "src/shared/model/templates-supply.ts",
      "Pin interchangeability only. Check package, ratings and clearance. The 01005 gap is 0.16–0.20 mm depending on density.",
    ),
  };
}

const cathodeFirst = {
  refPrefix: "D",
  pins: [terminal("1", "K", "Cathode"), terminal("2", "A", "Anode")],
};

function led(size: string): DeviceDefinition {
  return {
    ...cathodeFirst,
    id: `led-${size}-k1`,
    name: `${size} LED, cathode on pad 1`,
    category: "indicator",
    defaultValue: "LED",
    description: "Top-emitting LED with cathode K on pad 1 and anode A on pad 2",
    packageName: size,
    footprintFamily: "smd-led",
    footprintParams: { size },
    keywords: ["indicator", "diode", "smd", "k1", "a2"],
    source: evidence(
      "PanCB generateSmdLed uses twoTerminalPads with the supply template D1 convention",
      "src/shared/footprints/passives.ts",
      "Top mount only. Check the chosen LED's polarity markings against the board cathode.",
    ),
  };
}

function smdDiode(pkg: string): DeviceDefinition {
  const key = pkg.toLowerCase();
  return {
    ...cathodeFirst,
    id: `diode-${key}-k1`,
    name: `${pkg} diode, cathode on pad 1`,
    category: "diode",
    defaultValue: "Diode",
    description: "Polarized SMD diode with cathode K on pad 1 and anode A on pad 2",
    packageName: pkg,
    footprintFamily: "diode",
    footprintParams: pkg === "SOD-523" ? { package: pkg, density: "N" } : { package: pkg },
    keywords: [key.replace("-", ""), "smd", "k1", "a2"],
    source: evidence(
      "PanCB generateDiode uses polarized twoTerminalFootprint with pad 1 on the left",
      "src/shared/footprints/discretes.ts",
      "For two-terminal polarized diodes. Check the actual package dimensions and cathode mark.",
    ),
  };
}

interface AxialOutline {
  pkg: string;
  bodyLength: number;
  bodyDiameter: number;
  leadDiameter: number;
  pitch: number;
  drawing: string;
}

const axialOutlines: AxialOutline[] = [
  {
    pkg: "DO-35",
    bodyLength: 3.9,
    bodyDiameter: 1.75,
    leadDiameter: 0.55,
    pitch: 10.16,
    drawing: "Vishay 84001 Rev 1.3 and 81857 Rev 1.6, combined maximum dimensions",
  },
  {
    pkg: "DO-41",
    bodyLength: 5.2,
    bodyDiameter: 2.7,
    leadDiameter: 0.86,
    pitch: 10.16,
    drawing: "Vishay 88503, 29-Apr-2020, p. 4",
  },
  {
    pkg: "DO-15",
    bodyLength: 7.6,
    bodyDiameter: 3.6,
    leadDiameter: 0.86,
    pitch: 12.7,
    drawing: "Vishay 88642, 16-Jun-2020, p. 4",
  },
  {
    pkg: "DO-201AD",
    bodyLength: 9.5,
    bodyDiameter: 5.3,
    leadDiameter: 1.32,
    pitch: 15.24,
    drawing: "Vishay 88516, 19-Dec-2025, p. 4",
  },
];

function axialDiode({ pkg, drawing, ...dimensions }: AxialOutline): DeviceDefinition {
  const key = pkg.toLowerCase();
  return {
    ...cathodeFirst,
    id: `diode-${key}-k1`,
    name: `${pkg} axial diode, cathode on pad 1`,
    category: "diode",
    defaultValue: "Diode",
    description: `Horizontal polarized diode on ${dimensions.pitch} mm pitch with rectangular cathode pad 1 and anode pad 2`,
    packageName: pkg,
    footprintFamily: "axial",
    footprintParams: { ...dimensions, orientation: "horizontal", polarized: true },
    keywords: [key.replace("-", ""), "tht", "through-hole", "k1", "a2"],
    source: evidence(
      `PanCB generateAxial and thtPair. Outline from ${drawing}.`,
      "src/shared/footprints/passives.ts",
      "Pitch and K1/A2 are board conventions. Check body, lead diameter, bend allowance and band orientation against the actual part.",
    ),
  };
}

function contacts(count: number): DevicePin[] {
  return seq(1, count).map((n) => terminal(n, n, `Contact ${n}`));
}

function header(gender: "pin" | "socket", rows: number, pinsPerRow: number): DeviceDefinition {
  const grid = `${rows}x${pinsPerRow}`;
  const count = rows * pinsPerRow;
  const kind = gender === "pin" ? "header" : "socket";
  return {
    id: `${kind}-${grid}-2.54`,
    name: `Straight ${grid} ${gender} header`,
    category: "connector",
    refPrefix: "J",
    defaultValue: gender === "pin" ? "Header" : "Socket",
    description: `${count} numbered through-hole contacts`,
    packageName: `${grid} 2.54 mm`,
    footprintFamily: "header",
    footprintParams: { pitch: "2.54", rows, pinsPerRow, style: "straight", gender },
    keywords: [gender, grid, `${count}-pin`, "tht", "2.54mm"],
    pins: contacts(count),
    source: evidence(
      "PanCB headerPoints and headerPads",
      "src/shared/footprints/connectors-header.ts",
      "Numbered from rectangular pad 1 across each row and then down. The board defines each signal.",
    ),
  };
}

function screwTerminal(pitch: string, pins: number): DeviceDefinition {
  return {
    id: `screw-terminal-${pins}-${pitch}`,
    name: `${pins}-pin screw terminal block, ${pitch} mm`,
    category: "connector",
    refPrefix: "J",
    defaultValue: "Screw terminal",
    description: "Numbered through-hole contacts with front wire entry",
    packageName: `${pins}P ${pitch} mm`,
    footprintFamily: "screw-terminal",
    footprintParams: { pitch, pins },
    keywords: [`${pins}p`, `${pitch}mm`, "tht", "wire"],
    pins: contacts(pins),
    source: evidence(
      "PanCB terminalFootprint with wire entry toward negative Y",
      "src/shared/footprints/connectors-power.ts",
      "Contacts run left to right from pad 1. Check pitch, wire entry and signal assignments.",
    ),
  };
}

function jst(series: "PH" | "XH", count: number): DeviceDefinition {
  const pitch = series === "PH" ? "2.00" : "2.50";
  const family = `jst-${series.toLowerCase()}`;
  return {
    id: `${family}-${count}-vertical`,
    name: `JST ${series} ${count}-pin vertical header`,
    category: "connector",
    refPrefix: "J",
    defaultValue: `JST ${series}`,
    description: "Numbered through-hole contacts with rectangular pad 1",
    packageName: `${series} ${pitch} mm vertical`,
    footprintFamily: family,
    footprintParams: { pins: String(count), mount: "tht", style: "vertical", pitch },
    keywords: [`${count}p`, `${pitch}mm`, `${Number(pitch).toFixed(1)}mm`, "tht", "wire-to-board"],
    pins: contacts(count),
    source: evidence(
      `PanCB JST_${series} and thtWirePads`,
      "src/shared/footprints/connectors-wire.ts",
      "Contact numbering only. Verify mating orientation and actual cable polarity separately.",
    ),
  };
}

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
  led("0603"),
  header("pin", 1, 2),
  jst("PH", 2),
  probe,
  led("0805"),
  led("1206"),
  ...["SOD-123", "SOD-323", "SOD-523", "SMA", "SMB", "SMC"].map(smdDiode),
  ...axialOutlines.map(axialDiode),
  header("socket", 1, 2),
  ...[3, 4, 6, 8].flatMap((count) => [header("pin", 1, count), header("socket", 1, count)]),
  header("pin", 2, 3),
  header("socket", 2, 3),
  ...["2.54", "3.5", "5.08"].flatMap((pitch) => [screwTerminal(pitch, 2), screwTerminal(pitch, 3)]),
  jst("XH", 2),
  ...[3, 4, 6].flatMap((count) => [jst("PH", count), jst("XH", count)]),
];
