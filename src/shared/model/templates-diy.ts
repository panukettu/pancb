import type { BoardDocument } from "../../types.ts";
import { inmp441Footprint } from "../footprints/inmp441.ts";
import {
  part,
  pinXY,
  placeRegulator,
  tieTactPin1,
  via,
  type TracePath,
  type XY,
} from "./templates-gadgets.ts";
import { grid, label, place, trace } from "./templates-grid.ts";

function mixerChannels(doc: BoardDocument) {
  const fader = part("fader", { travel: "30" });
  const btn = part("tact-switch");
  const led = part("tht-led", { size: "3mm" });
  const res = part("chip", { size: "0603" });
  for (const [i, x] of [18, 38, 58].entries()) {
    const n = i + 1;
    const ch = `CH${n}`;
    const ledNet = `LED${n}`;
    place(doc, fader, {
      ref: `RV${n}`,
      value: "10k",
      x,
      y: 31,
      rotDeg: 90,
      pinNets: { 1: "GND", 2: ch, 3: "3V3" },
    });
    place(doc, btn, { ref: `SW${n}`, value: `M${n}`, x: x + 10, y: 10, pinNets: { 1: "GND" } });
    place(doc, led, {
      ref: `D${n}`,
      value: "Red",
      x: x + 10,
      y: 22,
      pinNets: { 1: "GND", 2: ledNet },
    });
    place(doc, res, {
      ref: `R${n}`,
      value: "1k",
      x: x + 10,
      y: 28,
      rotDeg: -90,
      pinNets: { 1: "3V3", 2: ledNet },
    });
  }
}

function mixerBus(doc: BoardDocument) {
  place(doc, part("header", { rows: 1, pinsPerRow: 8 }), {
    ref: "J1",
    value: "Mixer Bus",
    x: 78,
    y: 29,
    pinNets: { 1: "3V3", 2: "CH1", 3: "CH2", 4: "CH3", 8: "GND" },
  });
}

function routeMixerChannels(doc: BoardDocument) {
  for (const n of [1, 2, 3]) {
    tieTactPin1(doc, `SW${n}`);
    trace(doc, `LED${n}`, "F.Cu", 0.3, pinXY(doc, `R${n}`, "2"), pinXY(doc, `D${n}`, "2"));
  }
  const ch1: TracePath = [
    pinXY(doc, "RV1", "2"),
    [21, 55],
    [75, 55],
    [75, 35.35],
    pinXY(doc, "J1", "2"),
  ];
  const ch2: TracePath = [
    pinXY(doc, "RV2", "2"),
    [41, 53.5],
    [73.5, 53.5],
    [73.5, 32.81],
    pinXY(doc, "J1", "3"),
  ];
  const ch3: TracePath = [
    pinXY(doc, "RV3", "2"),
    [61, 52],
    [72, 52],
    [72, 30.27],
    pinXY(doc, "J1", "4"),
  ];
  trace(doc, "CH1", "F.Cu", 0.3, ...ch1);
  trace(doc, "CH2", "F.Cu", 0.3, ...ch2);
  trace(doc, "CH3", "F.Cu", 0.3, ...ch3);
}

function routeMixerRails(doc: BoardDocument) {
  const v3: XY = [70, 28.8];
  const j1 = pinXY(doc, "J1", "1");
  via(doc, "3V3", v3);
  trace(doc, "3V3", "B.Cu", 0.45, pinXY(doc, "RV1", "3"), [15, 55], [78, 55], j1);
  trace(doc, "3V3", "B.Cu", 0.45, pinXY(doc, "RV2", "3"), [35, 55]);
  trace(doc, "3V3", "B.Cu", 0.45, pinXY(doc, "RV3", "3"), [55, 55]);
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.35,
    pinXY(doc, "R1", "1"),
    pinXY(doc, "R2", "1"),
    pinXY(doc, "R3", "1"),
    v3,
  );
  trace(doc, "3V3", "B.Cu", 0.4, v3, [70, 37.89], j1);
}

function routeMixerGround(doc: BoardDocument) {
  trace(doc, "GND", "B.Cu", 0.5, pinXY(doc, "RV1", "1"), [21, 5], [78, 5], pinXY(doc, "J1", "8"));
  for (const n of [1, 2, 3]) {
    const rv = pinXY(doc, `RV${n}`, "1");
    const left = pinXY(doc, `SW${n}`, "1", 0);
    const right = pinXY(doc, `SW${n}`, "1", 1);
    const x = right[0] + 1.75;
    const d = pinXY(doc, `D${n}`, "1");
    trace(doc, "GND", "B.Cu", 0.45, rv, [rv[0], 5]);
    trace(doc, "GND", "B.Cu", 0.4, right, [x, right[1]], [x, 5]);
    trace(doc, "GND", "B.Cu", 0.4, d, [d[0], 16], [left[0], 16], left);
  }
}

export function faderMixer(doc: BoardDocument) {
  mixerChannels(doc);
  mixerBus(doc);
  routeMixerChannels(doc);
  routeMixerRails(doc);
  routeMixerGround(doc);
  label(doc, "3-CH FADER MIXER", 38, 56, 1.1);
}

function touchDeckPads(doc: BoardDocument) {
  const slider = part("touch-pad", { shape: "slider", segments: 5 });
  const sliderNets = { 1: "S1", 2: "S2", 3: "S3", 4: "S4", 5: "S5" };
  place(doc, slider, { ref: "TP1", value: "Slider 5-Seg", x: 24, y: 28, pinNets: sliderNets });
  const pad = part("touch-pad", { shape: "circle", size: 8 });
  place(doc, pad, { ref: "TP2", value: "Touch A", x: 14, y: 12, pinNets: { 1: "T1" } });
  place(doc, pad, { ref: "TP3", value: "Touch B", x: 28, y: 12, pinNets: { 1: "T2" } });
  place(doc, pad, { ref: "TP4", value: "Touch C", x: 42, y: 12, pinNets: { 1: "T3" } });
}

function touchDeckPorts(doc: BoardDocument) {
  place(doc, part("jst-sh", { pins: "4" }), {
    ref: "J1",
    value: "Qwiic",
    x: 58,
    y: 5.5,
    pinNets: { 1: "GND", 2: "3V3" },
  });
  const busNets = {
    1: "S1",
    2: "S2",
    3: "S3",
    4: "S4",
    5: "S5",
    6: "T1",
    7: "T2",
    8: "T3",
    9: "3V3",
    10: "GND",
  };
  place(doc, part("header", { rows: 1, pinsPerRow: 10 }), {
    ref: "J2",
    value: "Touch Bus",
    x: 70,
    y: 21,
    pinNets: busNets,
  });
}

function routeTouchSlider(doc: BoardDocument) {
  for (const i of [1, 2, 3, 4, 5]) {
    const p = pinXY(doc, "TP1", String(i));
    const j = pinXY(doc, "J2", String(i));
    const v: XY = [p[0] + 2, p[1]];
    const laneY = 35.5 - i * 1.1;
    via(doc, `S${i}`, v);
    trace(
      doc,
      `S${i}`,
      "B.Cu",
      0.25,
      v,
      [v[0], laneY],
      [62 - i * 1.1, laneY],
      [62 - i * 1.1, j[1]],
      j,
    );
  }
}

function routeTouchButtons(doc: BoardDocument) {
  for (const [i, ref] of ["TP2", "TP3", "TP4"].entries()) {
    const p = pinXY(doc, ref, "1");
    const j = pinXY(doc, "J2", String(i + 6));
    const y = 19.5 - i * 1.4;
    via(doc, `T${i + 1}`, p);
    trace(doc, `T${i + 1}`, "B.Cu", 0.25, p, [p[0], y], [63 - i * 1.2, y], [63 - i * 1.2, j[1]], j);
  }
}

function routeTouchQwiic(doc: BoardDocument) {
  const vg: XY = [56.5, 9.5];
  const v3: XY = [57.5, 12];
  via(doc, "GND", vg);
  via(doc, "3V3", v3);
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "J1", "1"), vg);
  trace(doc, "GND", "B.Cu", 0.4, vg, [70, 9.5], pinXY(doc, "J2", "10"));
  trace(doc, "3V3", "F.Cu", 0.4, pinXY(doc, "J1", "2"), v3);
  trace(doc, "3V3", "B.Cu", 0.4, v3, [70, 12], pinXY(doc, "J2", "9"));
}

export function touchSliderDeck(doc: BoardDocument) {
  touchDeckPads(doc);
  touchDeckPorts(doc);
  routeTouchSlider(doc);
  routeTouchButtons(doc);
  routeTouchQwiic(doc);
  label(doc, "CAPACITIVE TOUCH DECK", 36, 39, 1.05);
}

function dataloggerParts(doc: BoardDocument) {
  const sdNets = { 2: "CS", 3: "MOSI", 4: "3V3", 5: "SCK", 6: "GND", 7: "MISO" };
  place(doc, part("microsd"), {
    ref: "J1",
    value: "MicroSD",
    x: 11,
    y: 22,
    rotDeg: -90,
    pinNets: sdNets,
  });
  place(doc, part("cr2032-holder"), {
    ref: "BT1",
    value: "CR2032 RTC",
    x: 35,
    y: 29,
    pinNets: { 1: "VBAT", 2: "GND" },
  });
  place(doc, part("jst-sh", { pins: "4" }), {
    ref: "J2",
    value: "Qwiic",
    x: 35,
    y: 5.5,
    pinNets: { 1: "GND", 2: "3V3" },
  });
  const busNets = { 1: "3V3", 2: "GND", 3: "VBAT", 4: "CS", 5: "MOSI", 6: "SCK", 7: "MISO" };
  place(doc, part("header", { rows: 1, pinsPerRow: 8 }), {
    ref: "J3",
    value: "SPI/RTC",
    x: 59,
    y: 22,
    pinNets: busNets,
  });
  grid(doc, { ref: "P1", x: 24, y: 15, cols: 9, rows: 2 });
}

function routeDataloggerRtc(doc: BoardDocument) {
  const b1 = pinXY(doc, "BT1", "1", 0);
  const b2 = pinXY(doc, "BT1", "1", 1);
  const vbat: TracePath = [
    b1,
    [b1[0], 41],
    [b2[0], 41],
    b2,
    [53, 29],
    [53, 25.81],
    pinXY(doc, "J3", "3"),
  ];
  trace(doc, "VBAT", "F.Cu", 0.4, ...vbat);
  const vg1: XY = [35, 29];
  via(doc, "GND", vg1);
  trace(doc, "GND", "B.Cu", 0.45, vg1, [54, 29], [54, 28.35], pinXY(doc, "J3", "2"));
}

function routeDataloggerQwiic(doc: BoardDocument) {
  const vg2: XY = [33.5, 9.5];
  const v3: XY = [34.5, 8.5];
  via(doc, "GND", vg2);
  via(doc, "3V3", v3);
  trace(doc, "GND", "F.Cu", 0.4, pinXY(doc, "J2", "1"), vg2);
  trace(doc, "GND", "B.Cu", 0.4, vg2, [62, 9.5], [62, 28.35], pinXY(doc, "J3", "2"));
  trace(doc, "3V3", "F.Cu", 0.4, pinXY(doc, "J2", "2"), v3);
  trace(doc, "3V3", "B.Cu", 0.4, v3, [63.5, 8.5], [63.5, 30.89], pinXY(doc, "J3", "1"));
}

function routeDataloggerSpiBus(doc: BoardDocument) {
  const bus: [string, string, string, number, number][] = [
    ["CS", "2", "4", 21.6, 23.27],
    ["MOSI", "3", "5", 24.2, 20.73],
    ["SCK", "5", "6", 22.9, 18.8],
    ["MISO", "7", "7", 17.6, 17.5],
  ];
  for (const [i, [net, sPin, hPin, vx, laneY]] of bus.entries()) {
    const p = pinXY(doc, "J1", sPin);
    const j = pinXY(doc, "J3", hPin);
    const v: XY = [vx, p[1]];
    via(doc, net, v);
    trace(doc, net, "F.Cu", 0.25, p, v);
    const jog: XY[] =
      laneY === j[1]
        ? []
        : [
            [51 + i, laneY],
            [51 + i, j[1]],
          ];
    trace(doc, net, "B.Cu", 0.25, v, [vx, laneY], ...jog, j);
  }
}

function routeDataloggerSdPower(doc: BoardDocument) {
  const sd3v3 = pinXY(doc, "J1", "4");
  const sdGnd = pinXY(doc, "J1", "6");
  const v3s: XY = [19, sd3v3[1]];
  const vgs: XY = [20.3, sdGnd[1]];
  via(doc, "3V3", v3s);
  via(doc, "GND", vgs);
  trace(doc, "3V3", "F.Cu", 0.25, sd3v3, v3s);
  trace(doc, "GND", "F.Cu", 0.25, sdGnd, vgs);
  trace(doc, "3V3", "B.Cu", 0.35, v3s, [19, 38], [55, 38], [55, 30.89], pinXY(doc, "J3", "1"));
  trace(doc, "GND", "B.Cu", 0.35, vgs, [20.3, 36], [53, 36], [53, 29], [54, 29]);
}

export function dataloggerSdRtc(doc: BoardDocument) {
  dataloggerParts(doc);
  routeDataloggerRtc(doc);
  routeDataloggerQwiic(doc);
  routeDataloggerSpiBus(doc);
  routeDataloggerSdPower(doc);
  label(doc, "SD + RTC DATA LOGGER", 33, 41.8, 1);
}

function voiceMicAudioParts(doc: BoardDocument) {
  const micNets = {
    1: "MIC_SCK",
    2: "MIC_SD",
    3: "MIC_WS",
    4: "GND",
    5: "GND",
    6: "GND",
    7: "3V3",
    8: "3V3",
    9: "GND",
  };
  place(doc, inmp441Footprint(), {
    ref: "MK1",
    value: "INMP441",
    x: 14,
    y: 24,
    pinNets: micNets,
  });
  place(doc, part("chip", { size: "0402" }), {
    ref: "C1",
    value: "100nF X7R",
    x: 13.307,
    y: 21,
    rotDeg: 180,
    pinNets: { 1: "3V3", 2: "GND" },
  });
  place(doc, part("chip", { size: "0603" }), {
    ref: "R2",
    value: "100k",
    x: 23.5,
    y: 18.93,
    rotDeg: -90,
    pinNets: { 1: "MIC_SD", 2: "GND" },
  });
}

function voiceMicControls(doc: BoardDocument) {
  place(doc, part("audio-jack"), {
    ref: "J1",
    value: "3.5mm TRS",
    x: 26,
    y: 37,
    rotDeg: 180,
    pinNets: { S: "GND" },
  });
  place(doc, part("potentiometer"), {
    ref: "RV1",
    value: "10k Vol",
    x: 43,
    y: 34,
    pinNets: { 1: "GND", 3: "3V3" },
  });
}

function voiceMicUiParts(doc: BoardDocument) {
  place(doc, part("tact-switch"), {
    ref: "SW1",
    value: "PTT",
    x: 28,
    y: 12,
    pinNets: { 1: "GND", 2: "PTT" },
  });
  place(doc, part("chip", { size: "0603" }), {
    ref: "R1",
    value: "1k",
    x: 14,
    y: 12,
    pinNets: { 1: "3V3", 2: "LED" },
  });
  const led = part("smd-led", { size: "0603" });
  place(doc, led, {
    ref: "D1",
    value: "Red",
    x: 20,
    y: 12,
    rotDeg: 180,
    pinNets: { 1: "GND", 2: "LED" },
  });
  const busNets = { 1: "3V3", 2: "GND", 3: "MIC_SCK", 4: "MIC_WS", 5: "MIC_SD", 6: "PTT" };
  place(doc, part("header", { rows: 1, pinsPerRow: 8 }), {
    ref: "J2",
    value: "Audio Bus",
    x: 55,
    y: 21,
    pinNets: busNets,
  });
}

function routeVoiceMicSignals(doc: BoardDocument) {
  tieTactPin1(doc, "SW1");
  const ptt: TracePath = [
    pinXY(doc, "SW1", "2", 0),
    pinXY(doc, "SW1", "2", 1),
    [33.5, 9.75],
    [33.5, 17.19],
    pinXY(doc, "J2", "6"),
  ];
  trace(doc, "PTT", "B.Cu", 0.3, ...ptt);
  trace(doc, "LED", "F.Cu", 0.25, pinXY(doc, "R1", "2"), pinXY(doc, "D1", "2"));
}

function routeMicI2s(doc: BoardDocument) {
  const sck = pinXY(doc, "MK1", "1");
  const ws = pinXY(doc, "MK1", "3");
  const sd = pinXY(doc, "MK1", "2");
  const from: XY = [sd[0], 26.25];
  const to: XY = [23.5, 21];
  via(doc, "MIC_SD", from);
  via(doc, "MIC_SD", to);
  trace(doc, "MIC_SD", "F.Cu", 0.25, sd, from);
  trace(doc, "MIC_SD", "B.Cu", 0.25, from, [18.25, 26.25], to);
  trace(doc, "MIC_SD", "F.Cu", 0.25, to, pinXY(doc, "R2", "1"), pinXY(doc, "J2", "5"));
  trace(doc, "MIC_SCK", "F.Cu", 0.25, sck, [18, sck[1]], [18.52, 24.81], pinXY(doc, "J2", "3"));
  trace(
    doc,
    "MIC_WS",
    "F.Cu",
    0.25,
    ws,
    [ws[0], 24.5],
    [14.26, 24],
    [18, 24],
    [19.73, 22.27],
    pinXY(doc, "J2", "4"),
  );
}

function routeVoiceMic3v3(doc: BoardDocument) {
  const vm3: XY = [8, 24.9];
  via(doc, "3V3", vm3);
  trace(doc, "3V3", "F.Cu", 0.35, vm3, [8, 12], pinXY(doc, "R1", "1"));
  trace(
    doc,
    "3V3",
    "F.Cu",
    0.35,
    [8, 19.5],
    [13.76, 19.5],
    pinXY(doc, "C1", "1"),
    pinXY(doc, "MK1", "7"),
    pinXY(doc, "MK1", "8"),
  );
  const rail: TracePath = [
    vm3,
    [8, 27.3],
    [34, 27.3],
    [34, 24.5],
    [45.5, 24.5],
    pinXY(doc, "RV1", "3"),
    [51, 28],
    [51, 29.89],
    pinXY(doc, "J2", "1"),
  ];
  trace(doc, "3V3", "B.Cu", 0.45, ...rail);
}

function routeMicReturns(doc: BoardDocument) {
  const bypass: XY = [11.5, 21];
  const gnd: XY = [17.1, 22.67];
  const pull: XY = [21.5, 18.13];
  for (const point of [bypass, gnd, pull]) {
    via(doc, "GND", point);
  }
  trace(doc, "GND", "F.Cu", 0.3, pinXY(doc, "MK1", "4"), [12.71, 24.63]);
  trace(
    doc,
    "GND",
    "F.Cu",
    0.3,
    pinXY(doc, "MK1", "5"),
    pinXY(doc, "MK1", "6"),
    pinXY(doc, "C1", "2"),
    bypass,
  );
  trace(doc, "GND", "F.Cu", 0.35, pinXY(doc, "MK1", "9"), gnd);
  trace(doc, "GND", "B.Cu", 0.45, gnd, [17.1, 21], bypass, [11.5, 6], [21.5, 6]);
  trace(doc, "GND", "F.Cu", 0.35, pinXY(doc, "R2", "2"), pull);
  trace(doc, "GND", "B.Cu", 0.4, pull, [21.5, 14.25]);
}

function routeVoiceMicGround(doc: BoardDocument) {
  const vdg: XY = [21.5, 9.5];
  via(doc, "GND", vdg);
  trace(doc, "GND", "F.Cu", 0.35, pinXY(doc, "D1", "1"), [21.5, 12], vdg);
  trace(doc, "GND", "B.Cu", 0.5, [21.5, 6], vdg, [21.5, 14.25], pinXY(doc, "SW1", "1", 0));
  trace(doc, "GND", "B.Cu", 0.5, [21.5, 6], [58.5, 6], [58.5, 27.35], pinXY(doc, "J2", "2"));
  const jack: TracePath = [
    pinXY(doc, "J1", "S"),
    [28.3, 39],
    [54.5, 39],
    [54.5, 34],
    [58.5, 34],
    [58.5, 27.35],
  ];
  trace(doc, "GND", "B.Cu", 0.5, ...jack);
  trace(doc, "GND", "B.Cu", 0.45, pinXY(doc, "RV1", "1"), [40.5, 31], [35, 31], [35, 39]);
}

export function voiceMicAmp(doc: BoardDocument) {
  voiceMicAudioParts(doc);
  voiceMicControls(doc);
  voiceMicUiParts(doc);
  routeVoiceMicSignals(doc);
  routeMicI2s(doc);
  routeMicReturns(doc);
  routeVoiceMic3v3(doc);
  routeVoiceMicGround(doc);
  label(doc, "MEMS MIC + AUDIO", 31, 2.5, 1);
}

function groveHubParts(doc: BoardDocument) {
  const grove = part("grove");
  for (const [i, x] of [14, 29, 44, 59].entries()) {
    place(doc, grove, {
      ref: `J${i + 1}`,
      value: `Grove ${i + 1}`,
      x,
      y: 37,
      pinNets: { 3: "3V3", 4: "GND" },
    });
  }
  const pwr = part("jst-ph", { pins: "2" });
  place(doc, pwr, {
    ref: "J5",
    value: "Power IN",
    x: 11,
    y: 18,
    rotDeg: -90,
    pinNets: { 1: "VIN", 2: "GND" },
  });
  placeRegulator(doc, 26, 18, "VIN");
  const hdr = part("header", { rows: 1, pinsPerRow: 8 });
  place(doc, hdr, {
    ref: "J6",
    value: "MCU Bus",
    x: 52,
    y: 12,
    rotDeg: 90,
    pinNets: { 1: "3V3", 8: "GND" },
  });
}

function routeGroveHubPower(doc: BoardDocument) {
  trace(
    doc,
    "VIN",
    "F.Cu",
    0.65,
    pinXY(doc, "J5", "1"),
    [20, 19],
    pinXY(doc, "C1", "1"),
    pinXY(doc, "U1", "1"),
  );
  trace(doc, "VIN", "F.Cu", 0.35, [22.5, 18.95], [22.5, 17.05], pinXY(doc, "U1", "3"));
  const rail: TracePath = [
    pinXY(doc, "U1", "5"),
    pinXY(doc, "C2", "1"),
    [32, 31],
    [15, 31],
    pinXY(doc, "J1", "3"),
  ];
  trace(doc, "3V3", "F.Cu", 0.55, ...rail);
  trace(doc, "3V3", "F.Cu", 0.55, [15, 31], [60, 31], pinXY(doc, "J4", "3"));
  for (const ref of ["J2", "J3"]) {
    const p = pinXY(doc, ref, "3");
    trace(doc, "3V3", "F.Cu", 0.5, [p[0], 31], p);
  }
  trace(doc, "3V3", "F.Cu", 0.5, [43.11, 31], pinXY(doc, "J6", "1"));
}

function routeGroveHubGround(doc: BoardDocument) {
  const vg: XY = [26, 14];
  trace(doc, "GND", "F.Cu", 0.45, pinXY(doc, "C1", "2"), [20, 14], [32, 14], pinXY(doc, "C2", "2"));
  trace(doc, "GND", "F.Cu", 0.35, vg, [26, 18], pinXY(doc, "U1", "2"));
  via(doc, "GND", vg);
  const bus: TracePath = [
    pinXY(doc, "J5", "2"),
    [11, 14],
    vg,
    [26, 26],
    [62, 26],
    pinXY(doc, "J4", "4"),
  ];
  trace(doc, "GND", "B.Cu", 0.65, ...bus);
  trace(doc, "GND", "B.Cu", 0.65, [17, 26], pinXY(doc, "J1", "4"), [17, 26], [62, 26]);
  for (const ref of ["J2", "J3"]) {
    const p = pinXY(doc, ref, "4");
    trace(doc, "GND", "B.Cu", 0.5, [p[0], 26], p);
  }
  trace(doc, "GND", "B.Cu", 0.55, [60.89, 26], pinXY(doc, "J6", "8"));
}

export function groveSensorHub(doc: BoardDocument) {
  groveHubParts(doc);
  routeGroveHubPower(doc);
  routeGroveHubGround(doc);
  label(doc, "4-PORT GROVE HUB", 35, 3.2, 1.05);
}

function badgeControls(doc: BoardDocument) {
  place(doc, part("cr2032-holder"), {
    ref: "BT1",
    value: "CR2032",
    x: 18,
    y: 18,
    pinNets: { 1: "VBAT", 2: "GND" },
  });
  place(doc, part("switch"), {
    ref: "SW1",
    value: "Power",
    x: 40,
    y: 30,
    pinNets: { 1: "VBAT", 2: "VCC" },
  });
  const btn = part("tact-switch");
  place(doc, btn, { ref: "SW2", value: "Btn 1", x: 39, y: 19, pinNets: { 1: "GND" } });
  place(doc, btn, { ref: "SW3", value: "Btn 2", x: 39, y: 9, pinNets: { 1: "GND" } });
}

function badgeLeds(doc: BoardDocument) {
  const led = part("smd-led", { size: "0603" });
  const res = part("chip", { size: "0603" });
  for (const [i, y] of [25.5, 18.5, 11.5].entries()) {
    const n = i + 1;
    place(doc, res, {
      ref: `R${n}`,
      value: "470R",
      x: 47.5,
      y,
      rotDeg: -90,
      pinNets: { 1: "VCC", 2: `L${n}` },
    });
    place(doc, led, {
      ref: `D${n}`,
      value: "LED",
      x: 47.5,
      y: y - 3.2,
      rotDeg: 90,
      pinNets: { 1: "GND", 2: `L${n}` },
    });
  }
}

function routeBadgePower(doc: BoardDocument) {
  const b1 = pinXY(doc, "BT1", "1", 0);
  const b2 = pinXY(doc, "BT1", "1", 1);
  trace(
    doc,
    "VBAT",
    "F.Cu",
    0.45,
    b1,
    [b1[0], 29],
    [8, 29],
    [8, 33],
    [38, 33],
    pinXY(doc, "SW1", "1"),
  );
  trace(doc, "VBAT", "F.Cu", 0.45, b2, [b2[0], 33]);
  trace(
    doc,
    "VCC",
    "F.Cu",
    0.4,
    pinXY(doc, "SW1", "2"),
    [40, 26.3],
    [49.5, 26.3],
    [49.5, 12.3],
    pinXY(doc, "R3", "1"),
  );
  trace(doc, "VCC", "F.Cu", 0.35, [49.5, 26.3], pinXY(doc, "R1", "1"));
  trace(doc, "VCC", "F.Cu", 0.35, [49.5, 19.3], pinXY(doc, "R2", "1"));
  for (const n of [1, 2, 3]) {
    trace(doc, `L${n}`, "F.Cu", 0.25, pinXY(doc, `R${n}`, "2"), pinXY(doc, `D${n}`, "2"));
  }
}

function routeBadgeButtons(doc: BoardDocument) {
  for (const ref of ["SW2", "SW3"]) {
    const pin = pinXY(doc, ref, "1", 1);
    tieTactPin1(doc, ref);
    trace(doc, "GND", "B.Cu", 0.45, pin, [45, pin[1]]);
  }
}

function routeBadgeGround(doc: BoardDocument) {
  const vg: XY = [18, 18];
  via(doc, "GND", vg);
  trace(doc, "GND", "B.Cu", 0.5, vg, [18, 4], [45, 4]);
  for (const n of [1, 2, 3]) {
    const p = pinXY(doc, `D${n}`, "1");
    const v: XY = [45, p[1]];
    via(doc, "GND", v);
    trace(doc, "GND", "F.Cu", 0.3, p, v);
    trace(doc, "GND", "B.Cu", 0.35, v, [45, 4]);
  }
}

export function keychainBadge(doc: BoardDocument) {
  badgeControls(doc);
  badgeLeds(doc);
  routeBadgePower(doc);
  routeBadgeButtons(doc);
  routeBadgeGround(doc);
  label(doc, "CR2032 BADGE", 18, 3.2, 0.95);
}
