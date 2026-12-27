import { describe, expect, test } from "bun:test";

import { createDesignDraftManager } from "../src/bun/design-draft.ts";
import { createPcbTools } from "../src/bun/pcb-tools.ts";
import { defaultMarkForPart } from "../src/mainview/studio/silkscreen-marks.ts";
import { getFabProfile, runDrc } from "../src/shared/drc/index.ts";
import {
  checkBoardPinCoverage,
  generateDeviceFootprint,
  generateFootprint,
  getDevice,
  listDevices,
  primitiveBounds,
  searchDevices,
  searchFootprints,
  validateFootprint,
} from "../src/shared/footprints/index.ts";
import { footprintId } from "../src/shared/footprints/ipc7351.ts";
import {
  applyBoardPatch,
  createComponent,
  createDeviceComponent,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import type { FabProfileId, IpcDensity } from "../src/types.ts";

interface ExpectedDiscrete {
  id: string;
  query: string;
  mpn: string;
  manufacturer: string;
  packageName: string;
  refPrefix: string;
  pins: [string, string, string][];
  badOverride: Record<string, string | number | boolean>;
}

const EXPECTED_DISCRETES: readonly ExpectedDiscrete[] = [
  {
    id: "onsemi-2n3904ta",
    query: "2N3904",
    mpn: "2N3904TA",
    manufacturer: "onsemi",
    packageName: "TO-92-3 Leadformed (CASE 135AR)",
    refPrefix: "Q",
    pins: [
      ["1", "E", "passive"],
      ["2", "B", "input"],
      ["3", "C", "passive"],
    ],
    badOverride: { package: "TO-92" },
  },
  {
    id: "onsemi-2n3906ta",
    query: "2N3906",
    mpn: "2N3906TA",
    manufacturer: "onsemi",
    packageName: "TO-92-3 Leadformed (ZA03F)",
    refPrefix: "Q",
    pins: [
      ["1", "E", "passive"],
      ["2", "B", "input"],
      ["3", "C", "passive"],
    ],
    badOverride: { orientation: "horizontal" },
  },
  {
    id: "onsemi-mmbt3904lt1g",
    query: "MMBT3904",
    mpn: "MMBT3904LT1G",
    manufacturer: "onsemi",
    packageName: "SOT-23 (TO-236 / CASE 318)",
    refPrefix: "Q",
    pins: [
      ["1", "B", "input"],
      ["2", "E", "passive"],
      ["3", "C", "passive"],
    ],
    badOverride: { package: "SOT-23-5" },
  },
  {
    id: "onsemi-mmbt3906lt1g",
    query: "MMBT3906",
    mpn: "MMBT3906LT1G",
    manufacturer: "onsemi",
    packageName: "SOT-23 (TO-236 / CASE 318)",
    refPrefix: "Q",
    pins: [
      ["1", "B", "input"],
      ["2", "E", "passive"],
      ["3", "C", "passive"],
    ],
    badOverride: { package: "SOT-323" },
  },
  {
    id: "diodes-mmbt5551-7-f",
    query: "MMBT5551",
    mpn: "MMBT5551-7-F",
    manufacturer: "Diodes Incorporated",
    packageName: "SOT-23",
    refPrefix: "Q",
    pins: [
      ["1", "B", "input"],
      ["2", "E", "passive"],
      ["3", "C", "passive"],
    ],
    badOverride: { package: "SOT-23-6" },
  },
  {
    id: "vishay-1n4148-tap",
    query: "1N4148",
    mpn: "1N4148-TAP",
    manufacturer: "Vishay Semiconductors",
    packageName: "DO-35 (DO-204AH)",
    refPrefix: "D",
    pins: [
      ["1", "K", "passive"],
      ["2", "A", "passive"],
    ],
    badOverride: { pitch: 10.16 },
  },
  {
    id: "onsemi-1n4007g",
    query: "1N4007",
    mpn: "1N4007G",
    manufacturer: "onsemi",
    packageName: "DO-41 (CASE 59-10)",
    refPrefix: "D",
    pins: [
      ["1", "K", "passive"],
      ["2", "A", "passive"],
    ],
    badOverride: { polarized: false },
  },
  {
    id: "onsemi-1n5819g",
    query: "1N5819",
    mpn: "1N5819G",
    manufacturer: "onsemi",
    packageName: "DO-41 (CASE 59-10)",
    refPrefix: "D",
    pins: [
      ["1", "K", "passive"],
      ["2", "A", "passive"],
    ],
    badOverride: { leadDiameter: 0.55 },
  },
  {
    id: "vishay-ss14-m3-ia",
    query: "SS14",
    mpn: "SS14-M3/IA",
    manufacturer: "Vishay Semiconductors",
    packageName: "SMA-1 (DO-214AC)",
    refPrefix: "D",
    pins: [
      ["1", "K", "passive"],
      ["2", "A", "passive"],
    ],
    badOverride: { package: "SMC" },
  },
  {
    id: "mdd-ss34",
    query: "SS34",
    mpn: "SS34",
    manufacturer: "Microdiode Electronics (Shenzhen)",
    packageName: "SMA (DO-214AC)",
    refPrefix: "D",
    pins: [
      ["1", "K", "passive"],
      ["2", "A", "passive"],
    ],
    badOverride: { package: "SMB" },
  },
  {
    id: "infineon-irlz44npbf",
    query: "IRLZ44N",
    mpn: "IRLZ44NPbF",
    manufacturer: "Infineon Technologies AG",
    packageName: "TO-220 (PG-TO220-3-U05)",
    refPrefix: "Q",
    pins: [
      ["1", "G", "input"],
      ["2", "D", "passive"],
      ["3", "S", "passive"],
    ],
    badOverride: { orientation: "horizontal" },
  },
];

function draftTools(document = createEmptyBoard()) {
  const drafts = createDesignDraftManager();
  const project = { projectDir: null, document, dirty: false, readOnly: false };
  const started = drafts.beginDraft({ project, sessionId: "discretes", turnId: "test" });
  if (!started.ok) {
    throw new Error(started.error);
  }
  return { tools: createPcbTools(drafts), stamp: { draftId: started.draftId, version: 0 } };
}

async function invoke(
  tools: ReturnType<typeof createPcbTools>,
  name: string,
  args: unknown,
  fails = false,
) {
  const result = await tools.call(name, args);
  const { text } = result.content[0];
  expect(result.isError ?? false, text.slice(0, 200)).toBe(fails);
  return JSON.parse(text);
}

describe("verified discrete devices", () => {
  test("registers all 11 common discretes with datasheet evidence, search ranking, and strict overrides", () => {
    const ids = new Set(listDevices().map((d) => d.id));
    for (const item of EXPECTED_DISCRETES) {
      expect(ids.has(item.id), item.id).toBe(true);
      const device = getDevice(item.id);
      expect(device, item.id).toBeDefined();
      expect(device?.refPrefix).toBe(item.refPrefix);
      expect(device?.packageName).toBe(item.packageName);
      expect(device?.source).toMatchObject({
        kind: "datasheet",
        manufacturer: item.manufacturer,
        mpn: item.mpn,
      });
      expect(device?.source.url.startsWith("https://")).toBe(true);
      expect(device?.source.revision).toBeTruthy();
      expect(device?.source.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(device?.source.limitations.length).toBeGreaterThan(0);
      expect(device?.sourcing).toMatchObject({
        manufacturer: item.manufacturer,
        mpn: item.mpn,
      });
      expect(device?.pins.map((p) => [p.number, p.name, p.direction])).toEqual(item.pins);
      expect(device?.pins.every((p) => p.requirement === "required")).toBe(true);

      expect(searchDevices(item.query)[0]?.device.id, item.query).toBe(item.id);
      expect(searchDevices(item.mpn)[0]?.device.id, item.mpn).toBe(item.id);

      expect(() => generateDeviceFootprint(item.id, item.badOverride), item.id).toThrow(/fixed/);
      expect(generateDeviceFootprint(item.id, { density: "M" }).density).toBe("M");
    }
  });

  test("TO-92 and TO-220 transistors match drawing pitch, lead diagonal drill clearance, pin order, and silk orientation", () => {
    const densities: IpcDensity[] = ["L", "N", "M"];

    for (const id of ["onsemi-2n3904ta", "onsemi-2n3906ta"]) {
      const fp = generateDeviceFootprint(id);
      expect(fp.pads.map((p) => [p.number, p.x, p.y, p.shape])).toEqual([
        ["1", -2.54, 0, "rect"],
        ["2", 0, 0, "oval"],
        ["3", 2.54, 0, "oval"],
      ]);
      expect(fp.pin1Pos).toEqual({ x: -2.54, y: 0 });
      for (const density of densities) {
        const variant = generateDeviceFootprint(id, { density });
        for (const pad of variant.pads) {
          expect(pad.drillMm!).toBeGreaterThanOrEqual(0.95);
        }
      }
      const flatSideLines = fp.graphics.filter(
        (g) =>
          g.layer === "F.SilkS" &&
          g.kind === "line" &&
          g.points?.every((pt) => pt.y < -1.2 && Math.abs(pt.y - g.points![0]!.y) < 1e-6),
      );
      expect(flatSideLines.length).toBeGreaterThanOrEqual(2);
    }

    const mosfet = generateDeviceFootprint("infineon-irlz44npbf");
    expect(mosfet.pads.map((p) => [p.number, p.x, p.y, p.shape])).toEqual([
      ["1", -2.54, 0, "rect"],
      ["2", 0, 0, "oval"],
      ["3", 2.54, 0, "oval"],
    ]);
    expect(mosfet.pin1Pos).toEqual({ x: -2.54, y: 0 });
    for (const density of densities) {
      const variant = generateDeviceFootprint("infineon-irlz44npbf", { density });
      for (const pad of variant.pads) {
        expect(pad.drillMm!).toBeGreaterThanOrEqual(1.35);
      }
      expect(variant.courtyard.minX).toBeLessThanOrEqual(-5.335);
      expect(variant.courtyard.maxX).toBeGreaterThanOrEqual(5.335);
      expect(variant.courtyard.minY).toBeLessThanOrEqual(-2.8);
      expect(variant.courtyard.maxY).toBeGreaterThanOrEqual(2.92);
    }
    const mosfetEnv = primitiveBounds(mosfet.model3d.envelopes[0]!);
    expect(mosfetEnv.minX).toBeLessThanOrEqual(-5.335);
    expect(mosfetEnv.maxX).toBeGreaterThanOrEqual(5.335);
    expect(mosfetEnv.minY).toBeLessThanOrEqual(-2.8);
    expect(mosfetEnv.maxY).toBeGreaterThanOrEqual(2.92);
    expect(mosfet.model3d.bodyHeightMm).toBeCloseTo(20.57, 6);
    expect(() => generateDeviceFootprint("infineon-irlz44npbf", { bodyWidth: 10 })).toThrow(
      /fixed/,
    );
    expect(() => generateDeviceFootprint("infineon-irlz44npbf", { bodyBack: 2.25 })).toThrow(
      /fixed/,
    );
    const tabLines = mosfet.graphics.filter(
      (g) =>
        g.layer === "F.SilkS" &&
        g.kind === "line" &&
        g.points?.every((pt) => pt.y > 2 && Math.abs(pt.y - g.points![0]!.y) < 1e-6),
    );
    expect(tabLines.length).toBeGreaterThanOrEqual(2);
    expect(getDevice("infineon-irlz44npbf")?.pins[1]?.notes).toMatch(/tab/i);
  });

  test("SOT-23 transistors preserve counterclockwise B-E-C pin order and fit datasheet lead envelopes", () => {
    for (const id of ["onsemi-mmbt3904lt1g", "onsemi-mmbt3906lt1g", "diodes-mmbt5551-7-f"]) {
      const fp = generateDeviceFootprint(id);
      const byPin = new Map(fp.pads.map((p) => [p.number, p]));
      const p1 = byPin.get("1")!;
      const p2 = byPin.get("2")!;
      const p3 = byPin.get("3")!;

      expect(p1.x).toBeLessThan(0);
      expect(p2.x).toBe(p1.x);
      expect(p3.x).toBeGreaterThan(0);
      expect(p1.y).toBeCloseTo(0.95, 6);
      expect(p2.y).toBeCloseTo(-0.95, 6);
      expect(p3.y).toBe(0);
      expect(fp.pin1Pos).toEqual({ x: p1.x, y: p1.y });
      expect(fp.jlcpcbRotationOffsetDeg).toBe(180);

      const toeSpan = p3.x + p3.widthMm / 2 - (p1.x - p1.widthMm / 2);
      const heelGap = p3.x - p3.widthMm / 2 - (p1.x + p1.widthMm / 2);
      expect(toeSpan).toBeGreaterThan(2.64);
      expect(heelGap).toBeLessThan(1);
      expect(p1.heightMm).toBeGreaterThan(0.51);
    }
  });

  test("axial and SMA diodes put cathode on pin 1 with verified pitch, drill/land, and silk polarity", () => {
    const d4148 = generateDeviceFootprint("vishay-1n4148-tap");
    expect(d4148.pads.map((p) => [p.number, p.x, p.shape, p.drillMm])).toEqual([
      ["1", -3.81, "rect", 0.75],
      ["2", 3.81, "circle", 0.75],
    ]);
    expect(d4148.pin1Pos).toEqual({ x: -3.81, y: 0 });
    expect(
      d4148.graphics.some(
        (g) =>
          g.layer === "F.SilkS" &&
          g.kind === "line" &&
          g.points?.[0]?.x === g.points?.[1]?.x &&
          g.points![0]!.x < 0 &&
          g.points![0]!.x > -1.7,
      ),
    ).toBe(true);

    for (const id of ["onsemi-1n4007g", "onsemi-1n5819g"]) {
      const fp = generateDeviceFootprint(id);
      expect(fp.pads.map((p) => [p.number, p.x, p.shape, p.drillMm])).toEqual([
        ["1", -5.08, "rect", 1.1],
        ["2", 5.08, "circle", 1.1],
      ]);
      expect(fp.pin1Pos).toEqual({ x: -5.08, y: 0 });
      expect(
        fp.graphics.some(
          (g) =>
            g.layer === "F.SilkS" &&
            g.kind === "line" &&
            g.points?.[0]?.x === g.points?.[1]?.x &&
            g.points![0]!.x < 0 &&
            g.points![0]!.x > -2.6,
        ),
      ).toBe(true);
    }

    const ss14 = generateDeviceFootprint("vishay-ss14-m3-ia");
    const ss34 = generateDeviceFootprint("mdd-ss34");
    for (const fp of [ss14, ss34]) {
      const [p1, p2] = fp.pads;
      expect(p1?.number).toBe("1");
      expect(p2?.number).toBe("2");
      expect(p1!.x).toBeLessThan(0);
      expect(p2!.x).toBeGreaterThan(0);
      expect(fp.pin1Pos).toEqual({ x: p1!.x, y: p1!.y });
      expect(fp.jlcpcbRotationOffsetDeg).toBe(180);
      expect(fp.id).toBe(footprintId(fp));
      expect(
        fp.graphics.some(
          (g) =>
            g.layer === "F.SilkS" &&
            g.kind === "line" &&
            g.points?.[0]?.x === g.points?.[1]?.x &&
            g.points![0]!.x < p1!.x - p1!.widthMm / 2,
        ),
      ).toBe(true);
    }

    const [s14p1, s14p2] = ss14.pads;
    expect(s14p1!.heightMm).toBeGreaterThanOrEqual(1.68);
    expect(s14p1!.widthMm).toBeGreaterThanOrEqual(1.52);
    expect(s14p2!.x + s14p2!.widthMm / 2 - (s14p1!.x - s14p1!.widthMm / 2)).toBeGreaterThanOrEqual(
      5.6,
    );
    expect(s14p2!.x - s14p2!.widthMm / 2 - (s14p1!.x + s14p1!.widthMm / 2)).toBeLessThanOrEqual(
      1.88,
    );
    expect(ss14.model3d.bodyHeightMm).toBeCloseTo(2.9, 6);
    expect(ss14.courtyard.maxY - ss14.courtyard.minY).toBeGreaterThan(2.79);

    const [s34p1, s34p2] = ss34.pads;
    expect(s34p1!.heightMm).toBeCloseTo(1.68, 6);
    expect(s34p1!.widthMm).toBeCloseTo(1.52, 6);
    expect(s34p2!.x - s34p1!.x).toBeCloseTo(3.93, 6);
    expect(s34p2!.x - s34p2!.widthMm / 2 - (s34p1!.x + s34p1!.widthMm / 2)).toBeCloseTo(2.41, 6);
    expect(s34p2!.x + s34p2!.widthMm / 2 - (s34p1!.x - s34p1!.widthMm / 2)).toBeCloseTo(5.45, 6);
    expect(ss34.model3d.bodyHeightMm).toBeCloseTo(2.45, 6);
    expect(ss34.courtyard.maxY - ss34.courtyard.minY).toBeGreaterThan(2.8);

    expect(() => generateDeviceFootprint("vishay-ss14-m3-ia", { padWidth: 1.56 })).toThrow(/fixed/);
    expect(() => generateDeviceFootprint("mdd-ss34", { padSpan: 3.38 })).toThrow(/fixed/);
    expect(() => generateFootprint("diode", { package: "SMA", padLength: 4, padSpan: 4 })).toThrow(
      /span|narrow/i,
    );
  });

  test("places all 11 discretes cleanly with full pin coverage, multi-profile DRC, cathode silk defaults, and persistence", () => {
    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "VCC", name: "VCC", netClass: "power" },
      { id: "GND", name: "GND", netClass: "power" },
      { id: "SIG", name: "SIG", netClass: "signal" },
    );

    const ops = [];
    const seenFootprints = new Set<string>();
    const diodeComponents = [];

    for (const [index, item] of EXPECTED_DISCRETES.entries()) {
      const col = index % 4;
      const row = Math.floor(index / 4);
      const pinNets: Record<string, string> =
        item.pins.length === 3
          ? { "1": "SIG", "2": "GND", "3": "VCC" }
          : { "1": "VCC", "2": "GND" };
      const { footprint, component } = createDeviceComponent(doc, item.id, {
        at: { x: 8 + col * 14.5, y: 8 + row * 12 },
        pinNets,
      });
      component.ref = `${item.refPrefix}${index + 1}`;
      expect(validateFootprint(footprint).filter((i) => i.severity === "error")).toEqual([]);
      if (!seenFootprints.has(footprint.id)) {
        seenFootprints.add(footprint.id);
        ops.push({ op: "upsert-footprint" as const, footprint });
      }
      ops.push({ op: "add-component" as const, component });
      if (item.refPrefix === "D") {
        diodeComponents.push({ footprint, component });
      }
    }

    const placed = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
    expect(placed.ok).toBe(true);
    if (!placed.ok) {
      return;
    }

    for (const { footprint, component } of diodeComponents) {
      expect(defaultMarkForPart(footprint, component)).toBe("cathode");
    }

    const coverage = checkBoardPinCoverage(placed.document);
    expect(coverage.missingRequired).toEqual([]);
    expect(coverage.unknownFunctions).toEqual([]);
    expect(coverage.conflicts).toEqual([]);
    expect(coverage.assigned).toHaveLength(28);

    const profiles: FabProfileId[] = ["jlcpcb-2l-std", "pcbway-2l-std", "generic-2l"];
    for (const profileId of profiles) {
      const board = {
        ...placed.document,
        meta: { ...placed.document.meta, fabProfileId: profileId },
        rules: getFabProfile(profileId),
      };
      const nonAirwire = runDrc(board).violations.filter((v) => v.code !== "unconnected");
      expect(nonAirwire, profileId).toEqual([]);
    }

    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(placed.document)));
    expect(parsed.ok && !parsed.readOnly).toBe(true);
    if (parsed.ok && !parsed.readOnly) {
      expect(parsed.document.components).toHaveLength(11);
      expect(parsed.document.components.map((c) => [c.deviceId, c.sourcing?.mpn])).toEqual(
        EXPECTED_DISCRETES.map((d) => [d.id, d.mpn]),
      );
    }
  });

  test("MCP part tools search, inspect, place, and reject cross-MPN sourcing conflicts for discrete devices", async () => {
    const { tools, stamp } = draftTools();
    const { parts } = await invoke(tools, "search_parts", { query: "IRLZ44N" });
    expect(parts[0]).toMatchObject({
      partId: "infineon-irlz44npbf",
      fixedMpn: "IRLZ44NPbF",
      mapping: "verified",
    });

    const inspected = await invoke(tools, "inspect_part", { partId: "mdd-ss34" });
    expect(inspected).toMatchObject({
      fixedMpn: "SS34",
      mapping: "verified",
      mount: "smd",
    });

    const placed = await invoke(tools, "place_components", {
      ...stamp,
      components: [
        { partId: "onsemi-2n3904ta" },
        { partId: "vishay-ss14-m3-ia" },
        { partId: "infineon-irlz44npbf" },
      ],
    });
    expect(placed.components).toMatchObject([
      { deviceId: "onsemi-2n3904ta", sourcing: { mpn: "2N3904TA" } },
      { deviceId: "vishay-ss14-m3-ia", sourcing: { mpn: "SS14-M3/IA" } },
      { deviceId: "infineon-irlz44npbf", sourcing: { mpn: "IRLZ44NPbF" } },
    ]);

    const conflict = await invoke(
      tools,
      "place_components",
      {
        draftId: stamp.draftId,
        version: placed.version,
        components: [{ partId: "vishay-ss14-m3-ia", value: "SS34" }],
      },
      true,
    );
    expect(conflict.errors[0]).toMatchObject({
      code: "sourcing_mismatch",
      path: "value",
      value: "SS34",
      hint: expect.stringContaining("mdd-ss34"),
    });
  });

  test("preserves generic TO-220 geometry/search and coexists L7805ACV, IRLZ44NPbF, and generic TO-220 through reopen without ID collision", () => {
    expect(searchFootprints("TO-220")[0]).toMatchObject({
      familyId: "to-tht",
      params: { package: "TO-220" },
    });
    expect(searchFootprints("TO-92")[0]).toMatchObject({
      familyId: "to-tht",
      params: { package: "TO-92" },
    });

    const genericN = generateFootprint("to-tht", { package: "TO-220", orientation: "vertical" });
    const genericM = generateFootprint("to-tht", {
      package: "TO-220",
      orientation: "vertical",
      density: "M",
    });
    const l7805 = generateDeviceFootprint("st-l7805acv");
    const irlzN = generateDeviceFootprint("infineon-irlz44npbf");
    const irlzM = generateDeviceFootprint("infineon-irlz44npbf", { density: "M" });

    expect(genericN.name).toBe("TO-220_Vertical_N");
    expect(genericN.id).toMatch(/^to-220-vertical-n-[0-9a-f]{12}$/);
    expect(genericN.id).toBe(
      generateFootprint("to-tht", { package: "TO-220", orientation: "vertical" }).id,
    );
    expect(genericN.pads.map((p) => p.drillMm)).toEqual([1.2, 1.2, 1.2]);
    expect(genericN.courtyard).toEqual({ minX: -5.25, minY: -2.5, maxX: 5.25, maxY: 2.5 });
    expect(genericN.model3d.bodyHeightMm).toBe(18.4);

    expect(l7805.name).toBe("TO-220_Vertical_M");
    expect(l7805.id).toMatch(/^to-220-vertical-m-[0-9a-f]{12}$/);
    expect(l7805.id).toBe(genericM.id);
    expect(l7805.pads.map((p) => p.drillMm)).toEqual([1.25, 1.25, 1.25]);
    expect(l7805.courtyard).toEqual({ minX: -5.5, minY: -2.75, maxX: 5.5, maxY: 2.75 });
    expect(l7805.model3d.bodyHeightMm).toBe(18.4);

    expect(irlzN.id).not.toBe(genericN.id);
    expect(irlzN.pads.map((p) => p.drillMm)).toEqual([1.4, 1.4, 1.4]);
    expect(irlzM.id).not.toBe(l7805.id);
    expect(irlzM.pads.map((p) => p.drillMm)).toEqual([1.45, 1.45, 1.45]);

    expect(() => generateDeviceFootprint("infineon-irlz44npbf", { leadDiameter: 1 })).toThrow(
      /fixed/,
    );
    expect(() => generateDeviceFootprint("st-l7805acv", { leadDiameter: 1.18 })).toThrow(/fixed/);
    expect(() => generateFootprint("to-tht", { package: "TO-92", leadDiameter: 1.5 })).toThrow(
      /pitch|fit/i,
    );

    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "VIN", name: "VIN", netClass: "power" },
      { id: "V5", name: "V5", netClass: "power" },
      { id: "GND", name: "GND", netClass: "power" },
      { id: "GATE", name: "GATE", netClass: "signal" },
      { id: "LOAD", name: "LOAD", netClass: "power" },
    );

    const reg = createDeviceComponent(doc, "st-l7805acv", {
      at: { x: 12, y: 12 },
      pinNets: { "1": "VIN", "2": "GND", "3": "V5" },
    });
    const fetN = createDeviceComponent(doc, "infineon-irlz44npbf", {
      at: { x: 28, y: 12 },
      pinNets: { "1": "GATE", "2": "LOAD", "3": "GND" },
    });
    const fetM = createDeviceComponent(doc, "infineon-irlz44npbf", {
      at: { x: 44, y: 12 },
      footprintParams: { density: "M" },
      pinNets: { "1": "GATE", "2": "LOAD", "3": "GND" },
    });
    const genericComp = createComponent(doc, genericN, {
      prefix: "Q",
      at: { x: 28, y: 28 },
      value: "TO-220",
    });
    fetM.component.ref = "Q2";
    genericComp.ref = "Q3";

    const placed = applyBoardPatch(doc, {
      baseRevision: doc.revision,
      ops: [
        { op: "upsert-footprint", footprint: reg.footprint },
        { op: "upsert-footprint", footprint: fetN.footprint },
        { op: "upsert-footprint", footprint: fetM.footprint },
        { op: "upsert-footprint", footprint: genericN },
        { op: "add-component", component: reg.component },
        { op: "add-component", component: fetN.component },
        { op: "add-component", component: fetM.component },
        { op: "add-component", component: genericComp },
      ],
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) {
      return;
    }

    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(placed.document)));
    expect(parsed.ok && !parsed.readOnly).toBe(true);
    if (!parsed.ok || parsed.readOnly) {
      return;
    }

    const reopened = parsed.document;
    expect(Object.keys(reopened.footprints)).toHaveLength(4);
    const drillsFor = (id: string) =>
      reopened.footprints[reopened.components.find((c) => c.id === id)!.footprintId]!.pads.map(
        (p) => p.drillMm,
      );
    expect(drillsFor(reg.component.id)).toEqual([1.25, 1.25, 1.25]);
    expect(drillsFor(fetN.component.id)).toEqual([1.4, 1.4, 1.4]);
    expect(drillsFor(fetM.component.id)).toEqual([1.45, 1.45, 1.45]);
    expect(drillsFor(genericComp.id)).toEqual([1.2, 1.2, 1.2]);
    expect(runDrc(reopened).violations.filter((v) => v.code !== "unconnected")).toEqual([]);
  });

  test("preserves generic SMA search/geometry and coexists SS14-M3/IA, MDD SS34, and generic SMA through reopen", () => {
    expect(searchFootprints("SMA")[0]).toMatchObject({
      familyId: "diode",
      params: { package: "SMA" },
    });

    const genericSma = generateFootprint("diode", { package: "SMA" });
    expect(genericSma.id).toBe(footprintId(genericSma));
    expect(genericSma.pads[0]).toMatchObject({ widthMm: 2.21, heightMm: 1.56 });
    expect(genericSma.model3d.bodyHeightMm).toBe(2.3);

    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "VCC", name: "VCC", netClass: "power" },
      { id: "GND", name: "GND", netClass: "power" },
    );
    const d14 = createDeviceComponent(doc, "vishay-ss14-m3-ia", {
      at: { x: 14, y: 14 },
      pinNets: { "1": "VCC", "2": "GND" },
    });
    const d34 = createDeviceComponent(doc, "mdd-ss34", {
      at: { x: 30, y: 14 },
      pinNets: { "1": "VCC", "2": "GND" },
    });
    const genericComp = createComponent(doc, genericSma, {
      prefix: "D",
      at: { x: 46, y: 14 },
      value: "SMA",
    });
    d34.component.ref = "D2";
    genericComp.ref = "D3";

    expect(new Set([d14.footprint.id, d34.footprint.id, genericSma.id]).size).toBe(3);

    const placed = applyBoardPatch(doc, {
      baseRevision: doc.revision,
      ops: [
        { op: "upsert-footprint", footprint: d14.footprint },
        { op: "upsert-footprint", footprint: d34.footprint },
        { op: "upsert-footprint", footprint: genericSma },
        { op: "add-component", component: d14.component },
        { op: "add-component", component: d34.component },
        { op: "add-component", component: genericComp },
      ],
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) {
      return;
    }

    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(placed.document)));
    expect(parsed.ok && !parsed.readOnly).toBe(true);
    if (!parsed.ok || parsed.readOnly) {
      return;
    }

    const reopened = parsed.document;
    expect(Object.keys(reopened.footprints)).toHaveLength(3);
    const padSizeFor = (id: string) => {
      const p =
        reopened.footprints[reopened.components.find((c) => c.id === id)!.footprintId]!.pads[0]!;
      return [p.widthMm, p.heightMm];
    };
    expect(padSizeFor(d14.component.id)).toEqual([2.1, 1.7]);
    expect(padSizeFor(d34.component.id)).toEqual([1.52, 1.68]);
    expect(padSizeFor(genericComp.id)).toEqual([2.21, 1.56]);
    expect(runDrc(reopened).violations.filter((v) => v.code !== "unconnected")).toEqual([]);
  });
});
