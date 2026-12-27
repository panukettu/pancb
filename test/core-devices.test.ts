import { expect, test } from "bun:test";

import { runDrc } from "../src/shared/drc/index.ts";
import {
  checkBoardPinCoverage,
  generateDeviceFootprint,
  generateFootprint,
  searchDevices,
} from "../src/shared/footprints/index.ts";
import {
  createDeviceComponent,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import type { BoardDocument, EmbeddedFootprint } from "../src/types.ts";

interface PinTable {
  mpn: string;
  pkg: string;
  names: string;
  optional: number[];
}

const quad = "1A 1B 1Y 2A 2B 2Y GND 3Y 3A 3B 4Y 4A 4B VCC";
const hex = "1A 1Y 2A 2Y 3A 3Y GND 4Y 4A 5Y 5A 6Y 6A VCC";
const tables: PinTable[] = [
  { mpn: "SN74HC00D", pkg: "SOIC-14", names: quad, optional: [3, 6, 8, 11] },
  { mpn: "SN74HC04D", pkg: "SOIC-14", names: hex, optional: [2, 4, 6, 8, 10, 12] },
  { mpn: "SN74HC08D", pkg: "SOIC-14", names: quad, optional: [3, 6, 8, 11] },
  { mpn: "SN74HC14D", pkg: "SOIC-14", names: hex, optional: [2, 4, 6, 8, 10, 12] },
  {
    mpn: "SN74HC164D",
    pkg: "SOIC-14",
    names: "A B QA QB QC QD GND CLK CLR QE QF QG QH VCC",
    optional: [3, 4, 5, 6, 10, 11, 12, 13],
  },
  {
    mpn: "SN74HC138D",
    pkg: "SOIC-16",
    names: "A B C G2A G2B G1 Y7 GND Y6 Y5 Y4 Y3 Y2 Y1 Y0 VCC",
    optional: [7, 9, 10, 11, 12, 13, 14, 15],
  },
  {
    mpn: "SN74HC165D",
    pkg: "SOIC-16",
    names: "SH/LD CLK E F G H /QH GND QH SER A B C D CLK_INH VCC",
    optional: [7, 9],
  },
  {
    mpn: "SN74HC595D",
    pkg: "SOIC-16",
    names: "QB QC QD QE QF QG QH GND QH' SRCLR SRCLK RCLK OE SER QA VCC",
    optional: [1, 2, 3, 4, 5, 6, 7, 9, 15],
  },
  {
    mpn: "TLC555CP",
    pkg: "PDIP-8",
    names: "GND TRIG OUT RESET CONT THRES DISCH VDD",
    optional: [3, 5, 7],
  },
  {
    mpn: "CD4017BE",
    pkg: "PDIP-16",
    names: "5 1 0 2 6 7 3 VSS 8 4 9 CARRY_OUT CLOCK_INHIBIT CLOCK RESET VDD",
    optional: [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12],
  },
  {
    mpn: "TL494CN",
    pkg: "PDIP-16",
    names: "1IN+ 1IN- FEEDBACK DTC CT RT GND C1 E1 E2 C2 VCC OUTPUT_CTRL REF 2IN- 2IN+",
    optional: [8, 9, 10, 11, 14],
  },
  {
    mpn: "LM348N",
    pkg: "PDIP-14",
    names: "1OUT 1IN- 1IN+ VCC+ 2IN+ 2IN- 2OUT 3OUT 3IN- 3IN+ VCC- 4IN+ 4IN- 4OUT",
    optional: [1, 7, 8, 14],
  },
  { mpn: "L7805ACV", pkg: "TO-220", names: "INPUT GROUND OUTPUT", optional: [] },
  { mpn: "DMN3051L-7", pkg: "SOT-23", names: "G S D", optional: [] },
];

function checkDualRow(fp: EmbeddedFootprint, count: number, smd: boolean) {
  const pitch = smd ? 1.27 : 2.54;
  const half = count / 2;
  for (const [i, pad] of fp.pads.entries()) {
    const rowIndex = i < half ? i : count - i - 1;
    expect(pad.y).toBeCloseTo(((half - 1) / 2 - rowIndex) * pitch, 5);
    expect(Math.sign(pad.x)).toBe(i < half ? -1 : 1);
    expect(pad.mount).toBe(smd ? "smd" : "tht");
    if (smd) {
      expect(2 * Math.abs(pad.x) + pad.widthMm).toBeGreaterThan(6.2);
      expect(2 * Math.abs(pad.x) - pad.widthMm).toBeLessThan(5.8 - 2 * 1.27);
      expect(pad.heightMm).toBeGreaterThan(0.51);
    } else {
      expect(Math.abs(pad.x)).toBe(3.81);
      expect(pad.drillMm).toBeGreaterThan(Math.hypot(0.53, 0.38));
    }
  }
  if (smd) {
    expect(fp.model3d.detailed.find((p) => p.name === "body")).toMatchObject({
      dx: 3.9,
      dy: count === 14 ? 8.65 : 9.9,
    });
    expect(fp.model3d.bodyHeightMm).toBe(1.75);
  }
}

function checkPackage(fp: EmbeddedFootprint, pkg: string, count: number) {
  expect(fp.pads.map((p) => p.number)).toEqual(
    Array.from({ length: count }, (_, i) => String(i + 1)),
  );
  const [first, second, third] = fp.pads;
  expect(fp.pin1Pos).toEqual({ x: first!.x, y: first!.y });
  if (pkg === "TO-220") {
    expect(fp.pads.map((p) => [p.x, p.y])).toEqual([
      [-2.54, 0],
      [0, 0],
      [2.54, 0],
    ]);
    for (const pad of fp.pads) {
      expect(pad.drillMm).toBeGreaterThan(Math.hypot(0.88, 0.7));
    }
  } else if (pkg === "SOT-23") {
    expect(first!.x).toBeLessThan(0);
    expect(second!.x).toBe(first!.x);
    expect(third!.x).toBe(-first!.x);
    expect(fp.pads.map((p) => p.y)).toEqual([0.95, -0.95, 0]);
    expect(third!.x - first!.x + first!.widthMm).toBeGreaterThan(2.5);
    expect(first!.heightMm).toBeGreaterThan(0.51);
  } else {
    checkDualRow(fp, count, pkg.startsWith("SOIC"));
  }
}

function reopen(doc: BoardDocument) {
  const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(doc)));
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  if (parsed.readOnly) {
    throw new Error(parsed.readOnlyReason);
  }
  return parsed.document;
}

function requiredNets(doc: BoardDocument, count: number, optional: number[]) {
  const pinNets: Record<string, string> = {};
  for (let i = 1; i <= count; i++) {
    if (!optional.includes(i)) {
      const id = `net-${i}`;
      doc.nets.push({ id, name: id, netClass: "signal" });
      pinNets[i] = id;
    }
  }
  return pinNets;
}

for (const { mpn, pkg, names, optional } of tables) {
  test(`${mpn} places on ${pkg} and preserves pin functions and net assignments on reopen`, () => {
    const hit = searchDevices(mpn.toLowerCase())[0];
    expect(hit?.device.source.mpn).toBe(mpn);
    const doc = createEmptyBoard();
    const pinNames = names.split(" ").map((name) => name.replaceAll("_", " "));
    const pinNets = requiredNets(doc, pinNames.length, optional);
    const { device, component, footprint } = createDeviceComponent(doc, hit!.device.id, {
      pinNets,
    });
    expect(device.packageName).toBe(pkg);
    checkPackage(footprint, pkg, pinNames.length);
    doc.components.push(component);
    doc.footprints[footprint.id] = footprint;
    const reopened = reopen(doc);
    expect(reopened.components[0]).toMatchObject({
      deviceId: device.id,
      value: mpn,
      sourcing: { mpn },
      pinNets,
    });
    expect(runDrc(reopened).violations).toEqual([]);
    const coverage = checkBoardPinCoverage(reopened);
    expect(coverage.missingRequired).toEqual([]);
    expect(coverage.unassignedNoConnect).toEqual([]);
    expect(coverage.unassignedOptional.map((pin) => Number(pin.pinNumber))).toEqual(optional);
    const pins = [...coverage.assigned, ...coverage.unassignedOptional].toSorted(
      (a, b) => Number(a.pinNumber) - Number(b.pinNumber),
    );
    expect(pins.map((pin) => pin.pinName)).toEqual(pinNames);
    for (const [i, pin] of pins.entries()) {
      expect(pin.landNumber).toBe(String(i + 1));
      expect(pin.netId).toBe(pinNets[i + 1]);
      expect(pin.requirement).toBe(pin.netId ? "required" : "optional");
    }
  });
}

test("fixed devices cannot change lead count, span, exposed pad, row spacing or package", () => {
  for (const params of [
    { pins: 16 },
    { pitch: 0.65 },
    { spanMax: 10 },
    { epWidth: 2, epLength: 2 },
    { leadWidthMin: 0.25 },
  ]) {
    expect(() => generateDeviceFootprint("ti-sn74hc00d", params)).toThrow(/fixed/);
  }
  expect(generateDeviceFootprint("ti-sn74hc00d", { pins: undefined }).pads).toHaveLength(14);
  expect(() => generateDeviceFootprint("ti-tlc555cp", { rowSpacing: "10.16" })).toThrow(/fixed/);
  expect(() => generateDeviceFootprint("st-l7805acv", { orientation: "horizontal" })).toThrow(
    /fixed/,
  );
  expect(() => generateDeviceFootprint("diodes-dmn3051l-7", { package: "SOT-323" })).toThrow(
    /fixed/,
  );
});

test("a 19.69 mm DIP-14 body fits the courtyard without changing the generic footprint", () => {
  const generic = generateFootprint("dip", { pins: 14 });
  const longer = generateFootprint("dip", { pins: 14, bodyLength: 19.69 });
  expect(generic.name).toBe("DIP-14_W7.62mm_N");
  expect(longer.id).not.toBe(generic.id);
  expect(longer.pads).toEqual(generic.pads);
  expect(longer.courtyard.maxY - longer.courtyard.minY).toBeGreaterThan(19.69);
  expect(generateDeviceFootprint("ti-lm348n").id).toBe(longer.id);
  expect(() => generateDeviceFootprint("ti-lm348n", { bodyLength: 17.78 })).toThrow(/fixed/);
});
