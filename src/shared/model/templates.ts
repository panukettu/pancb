import type { BoardDocument } from "../../types.ts";
import { createEmptyBoard } from "./fixtures.ts";
import { roundedRectContour } from "./geometry.ts";
import { benchBarrelPsu, field21700, motorDriver, portable18650 } from "./templates-battery.ts";
import {
  dataloggerSdRtc,
  faderMixer,
  groveSensorHub,
  keychainBadge,
  touchSliderDeck,
  voiceMicAmp,
} from "./templates-diy.ts";
import { macropad, oledHandheld, pocketSynth, powerHub, sensorNode } from "./templates-gadgets.ts";
import { perfboard } from "./templates-grid.ts";
import { camera, compact, pico, raspberryPi } from "./templates-mcu.ts";
import { breadboard } from "./templates-power.ts";

export type StarterTemplateId =
  | "pico-proto"
  | "rpi-nano-proto"
  | "esp32-c6-proto"
  | "esp32-c3-supermini-proto"
  | "esp32-s3-supermini-proto"
  | "esp32-s3-cam-n16r8-proto"
  | "half-breadboard-usbc"
  | "proto-4x6"
  | "macropad-4key"
  | "sensor-node-qwiic"
  | "pocket-synth-ctrl"
  | "oled-handheld"
  | "power-hub-xt30"
  | "portable-18650-base"
  | "field-21700-node"
  | "fader-mixer-3ch"
  | "touch-slider-deck"
  | "datalogger-sd-rtc"
  | "voice-mic-amp"
  | "motor-driver-dual"
  | "grove-sensor-hub"
  | "keychain-coin-badge"
  | "bench-barrel-psu";

export type StarterChoice = StarterTemplateId | "empty";

export interface StarterTemplateInfo {
  id: StarterTemplateId;
  name: string;
  shortLabel: string;
  category: "mcu" | "power" | "proto";
  sizeLabel: string;
  summary: string;
  boardWidthMm: number;
  boardHeightMm: number;
  create: () => BoardDocument;
}

export const DEFAULT_STARTER_TEMPLATE_ID = "half-breadboard-usbc";

interface Design extends Omit<StarterTemplateInfo, "sizeLabel" | "create"> {
  layout: (doc: BoardDocument) => void;
  inset?: number;
  drill?: number;
  radius?: number;
}

function starter(design: Design): StarterTemplateInfo {
  const { layout, inset = 3.5, drill = 2.7, radius = 3, ...info } = design;
  const { boardWidthMm: w, boardHeightMm: h } = info;
  return {
    ...info,
    sizeLabel: `${w} × ${h} mm`,
    create: () => {
      const doc = createEmptyBoard(info.name);
      doc.board.outline = roundedRectContour(w, h, radius);
      doc.board.mountingHoles = [inset, h - inset].flatMap((y, row) =>
        [inset, w - inset].map((x, col) => ({
          id: `H${2 * row + col + 1}`,
          x,
          y,
          drillMm: drill,
          plated: false,
          screwHeadMm: drill === 3.2 ? 6 : 5,
        })),
      );
      layout(doc);
      return doc;
    },
  };
}

export const STARTER_TEMPLATES: StarterTemplateInfo[] = [
  starter({
    id: "pico-proto",
    name: "Pico / Pico 2W Protoboard",
    shortLabel: "Pico / Pico 2W",
    category: "mcu",
    boardWidthMm: 60,
    boardHeightMm: 45,
    summary: "Pico and Pico W socket with edge USB access and VBUS, 3V3 and ground strips.",
    layout: pico,
  }),
  starter({
    id: "rpi-nano-proto",
    name: "RPi Nano / Zero Protoboard",
    shortLabel: "RPi Nano / Zero",
    category: "mcu",
    boardWidthMm: 65,
    boardHeightMm: 30,
    summary:
      "40-pin GPIO header, plated matrix and three supply rails on the Zero mounting pattern.",
    layout: raspberryPi,
  }),
  starter({
    id: "esp32-c6-proto",
    name: "ESP32-C6 Protoboard",
    shortLabel: "ESP32-C6",
    category: "mcu",
    boardWidthMm: 56,
    boardHeightMm: 40,
    summary: "Compact 22-pin socket with 15.24 mm row spacing, power strips and antenna clearance.",
    layout: (doc) => compact(doc, "C6"),
  }),
  starter({
    id: "esp32-c3-supermini-proto",
    name: "ESP32-C3 SuperMini Protoboard",
    shortLabel: "C3 SuperMini",
    category: "mcu",
    boardWidthMm: 46,
    boardHeightMm: 38,
    summary: "16-pin C3 carrier with USB-C overhang and a copper-free antenna area.",
    layout: (doc) => compact(doc, "C3"),
  }),
  starter({
    id: "esp32-s3-supermini-proto",
    name: "ESP32-S3 SuperMini Protoboard",
    shortLabel: "S3 SuperMini",
    category: "mcu",
    boardWidthMm: 46,
    boardHeightMm: 38,
    summary: "16-pin S3 carrier with USB-C overhang and a copper-free antenna area.",
    layout: (doc) => compact(doc, "S3"),
  }),
  starter({
    id: "esp32-s3-cam-n16r8-proto",
    name: "ESP32-S3 CAM (N16R8) Protoboard",
    shortLabel: "S3 CAM",
    category: "mcu",
    boardWidthMm: 68,
    boardHeightMm: 50,
    drill: 3.2,
    inset: 4,
    summary:
      "44-pin CAM socket with 25.4 mm row spacing and clearance for the lens, flex and antenna.",
    layout: camera,
  }),
  starter({
    id: "half-breadboard-usbc",
    name: "Half Breadboard + USB-C 5V/3V3",
    shortLabel: "USB-C Breadboard",
    category: "power",
    boardWidthMm: 86,
    boardHeightMm: 56,
    drill: 3.2,
    inset: 4,
    summary: "25 linked column pairs, USB-C power, regulated 3V3 and a DIP channel.",
    layout: breadboard,
  }),
  starter({
    id: "proto-4x6",
    name: "4×6 cm Dual-Sided Protoboard",
    shortLabel: "4×6 cm Proto",
    category: "proto",
    boardWidthMm: 60,
    boardHeightMm: 40,
    radius: 2,
    inset: 3,
    summary: "240 isolated plated holes on a 2.54 mm pitch with indexed rows and columns.",
    layout: perfboard,
  }),
  starter({
    id: "macropad-4key",
    name: "4-Key + Encoder Macropad Base",
    shortLabel: "4-Key Macropad",
    category: "proto",
    boardWidthMm: 68,
    boardHeightMm: 48,
    summary: "2×2 MX switch matrix with diodes, EC11 rotary encoder and 8-pin MCU breakout.",
    layout: macropad,
  }),
  starter({
    id: "sensor-node-qwiic",
    name: "LiPo + Dual Qwiic Sensor Node",
    shortLabel: "Qwiic Sensor Node",
    category: "mcu",
    boardWidthMm: 56,
    boardHeightMm: 38,
    summary:
      "LiPo battery input, slide switch, 3.3V LDO, dual Qwiic I2C ports with pull-ups and proto grid.",
    layout: sensorNode,
  }),
  starter({
    id: "pocket-synth-ctrl",
    name: "Pocket Synth / Audio Controller",
    shortLabel: "Pocket Synth",
    category: "proto",
    boardWidthMm: 76,
    boardHeightMm: 48,
    summary: "3.5 mm TRS audio jack, two 9 mm pots, EC11 encoder, two buttons and control bus.",
    layout: pocketSynth,
  }),
  starter({
    id: "oled-handheld",
    name: "OLED + D-Pad Pocket Handheld",
    shortLabel: "OLED Handheld",
    category: "proto",
    boardWidthMm: 82,
    boardHeightMm: 46,
    summary:
      '0.96" OLED, D-pad and A/B buttons. Switched 1S LiPo (3.7–4.2V) with a 3.3V LDO for OLED and Qwiic.',
    layout: oledHandheld,
  }),
  starter({
    id: "power-hub-xt30",
    name: "XT30 Dual-Rail Power Hub",
    shortLabel: "XT30 Power Hub",
    category: "power",
    boardWidthMm: 64,
    boardHeightMm: 42,
    drill: 3.2,
    inset: 4,
    summary:
      "Regulated 5V DC only at XT30. Switched 5V and regulated 3.3V on screw terminals and JST-XH.",
    layout: powerHub,
  }),
  starter({
    id: "portable-18650-base",
    name: "18650 Portable Power Base",
    shortLabel: "18650 Power Base",
    category: "power",
    boardWidthMm: 102,
    boardHeightMm: 48,
    drill: 3.2,
    inset: 4,
    summary:
      "18650 Li-ion cell holder, power switch, 3.3V LDO, status LED, Qwiic, screw terminal and proto area.",
    layout: portable18650,
  }),
  starter({
    id: "field-21700-node",
    name: "21700 High-Capacity Field Node",
    shortLabel: "21700 Field Node",
    category: "power",
    boardWidthMm: 108,
    boardHeightMm: 54,
    drill: 3.2,
    inset: 4,
    summary:
      "21700 cell holder, power switch, 3.3V LDO, XT30 aux out, Grove + Qwiic ports and proto grid.",
    layout: field21700,
  }),
  starter({
    id: "fader-mixer-3ch",
    name: "3-Channel Fader Mixer Base",
    shortLabel: "3-Ch Fader Mixer",
    category: "proto",
    boardWidthMm: 86,
    boardHeightMm: 58,
    summary: "Three 30 mm slide faders, mute buttons, 3 mm channel LEDs and 8-pin control header.",
    layout: faderMixer,
  }),
  starter({
    id: "touch-slider-deck",
    name: "Capacitive Touch Slider Deck",
    shortLabel: "Touch Slider Deck",
    category: "proto",
    boardWidthMm: 78,
    boardHeightMm: 42,
    summary:
      "5-segment capacitive touch slider, three circular touch pads, Qwiic and 10-pin sense bus.",
    layout: touchSliderDeck,
  }),
  starter({
    id: "datalogger-sd-rtc",
    name: "MicroSD + CR2032 Data Logger",
    shortLabel: "SD + RTC Logger",
    category: "mcu",
    boardWidthMm: 66,
    boardHeightMm: 44,
    summary:
      "MicroSD socket, CR2032 RTC backup holder, Qwiic sensor port, SPI header and proto strip.",
    layout: dataloggerSdRtc,
  }),
  starter({
    id: "voice-mic-amp",
    name: "MEMS Mic + Audio Gadget Base",
    shortLabel: "MEMS Mic + Audio",
    category: "proto",
    boardWidthMm: 62,
    boardHeightMm: 42,
    summary:
      "Bottom-port INMP441 on the left I2S channel, 3.5 mm TRS audio jack, volume pot and PTT button.",
    layout: voiceMicAmp,
  }),
  starter({
    id: "motor-driver-dual",
    name: "Dual MOSFET Motor Driver Base",
    shortLabel: "Dual Motor Driver",
    category: "power",
    boardWidthMm: 72,
    boardHeightMm: 48,
    drill: 3.2,
    inset: 4,
    summary:
      "DC barrel input, dual TO-220 MOSFET stages, SMA flyback diodes, motor terminals and logic bus.",
    layout: motorDriver,
  }),
  starter({
    id: "grove-sensor-hub",
    name: "4-Port Grove Sensor Hub",
    shortLabel: "4-Port Grove Hub",
    category: "mcu",
    boardWidthMm: 70,
    boardHeightMm: 44,
    summary: "Four 4-pin Grove ports, JST-PH input, 3.3V LDO and 8-pin MCU breakout bus.",
    layout: groveSensorHub,
  }),
  starter({
    id: "keychain-coin-badge",
    name: "CR2032 Coin-Cell Wearable Badge",
    shortLabel: "CR2032 Badge",
    category: "proto",
    boardWidthMm: 52,
    boardHeightMm: 36,
    summary: "CR2032 holder, slide power switch, dual tactile buttons and three status LEDs.",
    layout: keychainBadge,
  }),
  starter({
    id: "bench-barrel-psu",
    name: "DC Barrel Bench Power Base",
    shortLabel: "Barrel Bench PSU",
    category: "power",
    boardWidthMm: 68,
    boardHeightMm: 44,
    drill: 3.2,
    inset: 4,
    summary:
      "DC barrel jack, power switch, SOT-223 3.3V regulator, screw terminals and proto area.",
    layout: benchBarrelPsu,
  }),
];

export function createStarterTemplate(id: StarterTemplateId): BoardDocument {
  const template = STARTER_TEMPLATES.find((t) => t.id === id);
  if (!template) {
    throw new Error(`Unknown starter template ${id}`);
  }
  return template.create();
}
