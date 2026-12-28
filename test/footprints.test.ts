import { describe, expect, test } from "bun:test";

import {
  type FootprintParams,
  addEditorPad,
  bgaRowLabel,
  createCustomFootprint,
  generateFootprint,
  importKicadMod,
  listFootprintFamilies,
  markFootprintVerified,
  padBox,
  padPinNumbers,
  primitiveBounds,
  recomputeCourtyard,
  removeEditorPad,
  searchFootprints,
  setFootprint3DOffset,
  updateEditorPad,
  validateFootprint,
} from "../src/shared/footprints/index.ts";
import { applyBoardPatch, createEmptyBoard } from "../src/shared/model/index.ts";
import type { BBox2D, BodyPrimitive3D, EmbeddedFootprint, IpcDensity } from "../src/types.ts";

const errorsOf = (fp: EmbeddedFootprint) =>
  validateFootprint(fp).filter((issue) => issue.severity === "error");

const area = (box: BBox2D): number => (box.maxX - box.minX) * (box.maxY - box.minY);

const outerX = (fp: EmbeddedFootprint): number =>
  Math.max(...fp.pads.map((pad) => padBox(pad).maxX));

function variantsOf(familyId: string): Partial<FootprintParams>[] {
  const family = listFootprintFamilies().find((candidate) => candidate.id === familyId);
  const enums = (family?.params ?? []).flatMap((spec) =>
    spec.kind === "enum" ? spec.options.map((option) => ({ [spec.key]: option })) : [],
  );
  return [{}, ...enums];
}

const tool = (fp: EmbeddedFootprint, name: string): BodyPrimitive3D | undefined =>
  fp.model3d.cutoutTools.find((primitive) => primitive.name === name);

describe("parametric footprint families", () => {
  test("every family and package variant generates a valid, uniquely named IPC footprint", () => {
    const families = listFootprintFamilies();
    expect(families.length).toBeGreaterThanOrEqual(40);
    const outputsById = new Map<string, string>();
    for (const family of families) {
      for (const params of variantsOf(family.id)) {
        const fp = generateFootprint(family.id, params);
        const label = `${family.id} ${JSON.stringify(params)}`;
        expect(errorsOf(fp), label).toEqual([]);
        expect(fp.verified).toBe(false);
        expect(fp.provenance?.source).toBe("parametric");
        expect(
          fp.graphics.some((g) => g.layer === "F.CrtYd" && g.kind === "rect"),
          label,
        ).toBe(true);
        if (fp.model3d.detailed.length > 0) {
          const [envelope] = fp.model3d.envelopes;
          expect(envelope, label).toBeDefined();
          const outer = primitiveBounds(envelope ?? fp.model3d.detailed[0]!);
          for (const part of fp.model3d.detailed) {
            const inner = primitiveBounds(part);
            expect(inner.minZ).toBeGreaterThanOrEqual(outer.minZ - 1e-6);
            expect(inner.maxZ).toBeLessThanOrEqual(outer.maxZ + 1e-6);
          }
          expect(fp.model3d.bodyHeightMm, label).toBeGreaterThan(0);
        }
        const output = JSON.stringify([fp.pads, fp.model3d]);
        expect(outputsById.get(fp.id) ?? output, `id collision ${fp.id}`).toBe(output);
        outputsById.set(fp.id, output);
      }
    }
    expect(outputsById.size).toBeGreaterThan(200);
  });

  test("all enum variants and boundary parameter models pass board schema validation", () => {
    const empty = createEmptyBoard();
    const cases: [string, Partial<FootprintParams>][] = [
      ["tht-led", { orientation: "right-angle" }],
      ["amass-xt30u", { style: "right-angle" }],
      ["potentiometer", { shaftHeight: 10 }],
      ["bga", { height: 0.2 }],
      ["wlcsp", { land: 1 }],
    ];
    for (const family of listFootprintFamilies()) {
      for (const params of variantsOf(family.id)) {
        cases.push([family.id, params]);
      }
    }
    for (const [familyId, params] of cases) {
      const footprint = generateFootprint(familyId, params);
      const result = applyBoardPatch(empty, {
        baseRevision: empty.revision,
        ops: [{ op: "upsert-footprint", footprint }],
      });
      expect(result.ok, `${familyId} ${JSON.stringify(params)}`).toBe(true);
    }
  });

  const PAD_COUNTS: [string, Partial<FootprintParams>, number][] = [
    ["chip", { size: "01005" }, 2],
    ["chip-array", { size: "0603x4" }, 8],
    ["sot", { package: "SOT-23" }, 3],
    ["sot", { package: "SOT-23-5" }, 5],
    ["sot", { package: "SOT-363" }, 6],
    ["power-tab", { package: "SOT-223" }, 4],
    ["power-tab", { package: "DPAK" }, 3],
    ["diode", { package: "SMC" }, 2],
    ["to-tht", { package: "TO-220", orientation: "horizontal" }, 4],
    ["soic", { pins: 14 }, 14],
    ["tssop", { pins: 20, epWidth: 3, epLength: 4 }, 21],
    ["lqfp", { pins: 144 }, 144],
    ["tqfp", { pins: 32 }, 32],
    ["dip", { pins: 40, rowSpacing: "15.24" }, 40],
    ["sip", { pins: 9 }, 9],
    ["qfn", {}, 42],
    ["dfn", { thermalVias: false }, 9],
    ["bga", { rows: 4, cols: 4, depopulate: ["B2:C3"] }, 12],
    ["wlcsp", { rows: 3, cols: 3, depopulate: ["B2"] }, 8],
    ["header", { rows: 2, pinsPerRow: 20 }, 40],
    ["header", { pitch: "1.27", pinsPerRow: 6, style: "smd" }, 6],
    ["jst", { series: "SH", pins: 4 }, 6],
    ["usb-c", { pins: "16" }, 18],
    ["usb-c", { pins: "24" }, 30],
    ["ec11", {}, 7],
    ["ec11", { switch: false }, 5],
    ["key-switch", { type: "choc", mount: "hotswap" }, 7],
    ["castellated-module", { module: "RP2040" }, 40],
    ["mounting-hole", { size: "M3", style: "pth-via" }, 9],
    ["touch-pad", { shape: "slider", segments: 6 }, 6],
    ["edge-finger", { count: 8, bothSides: true }, 16],
  ];

  test.each(PAD_COUNTS)("%s %o has %d pads", (family, params, count) => {
    expect(generateFootprint(family, params).pads).toHaveLength(count);
  });

  test("0603 nominal land matches the IPC-7351B Z/G/X solve", () => {
    const fp = generateFootprint("chip", { size: "0603", density: "N" });
    expect(fp.pads.map((pad) => [pad.x, pad.y, pad.widthMm, pad.heightMm])).toEqual([
      [-0.8, 0, 0.81, 0.91],
      [0.8, 0, 0.81, 0.91],
    ]);
    expect(fp.name).toBe("CHIP_0603_1608Metric_N");
  });

  const DENSITY_FAMILIES: [string, Partial<FootprintParams>][] = [
    ["chip", { size: "0805" }],
    ["soic", {}],
    ["qfn", {}],
    ["diode", { package: "SMA" }],
    ["bga", {}],
    ["dip", {}],
  ];

  test.each(DENSITY_FAMILIES)("%s lands and courtyard grow from L to N to M", (family, params) => {
    const densities: IpcDensity[] = ["L", "N", "M"];
    const fps = densities.map((density) => generateFootprint(family, { ...params, density }));
    const extents = fps.map(outerX);
    const courtyards = fps.map((fp) => area(fp.courtyard));
    expect(extents[0]).toBeLessThanOrEqual(extents[1]!);
    expect(extents[1]).toBeLessThanOrEqual(extents[2]!);
    expect(courtyards[0]).toBeLessThan(courtyards[1]!);
    expect(courtyards[1]).toBeLessThan(courtyards[2]!);
    expect(fps.map((fp) => fp.density)).toEqual(densities);
  });

  test("BGA row letters skip I, O, Q, S, X and Z and roll over to AA", () => {
    const labels = Array.from({ length: 22 }, (_, i) => bgaRowLabel(i));
    expect(labels.slice(0, 20).join("")).toBe("ABCDEFGHJKLMNPRTUVWY");
    expect(labels.slice(20)).toEqual(["AA", "AB"]);
    const fp = generateFootprint("bga", { rows: 22, cols: 2, depopulate: ["AA1"] });
    const numbers = fp.pads.map((pad) => pad.number);
    expect(numbers).toContain("Y2");
    expect(numbers).toContain("AB1");
    expect(numbers).not.toContain("AA1");
    expect(numbers.some((n) => /^[IOQSXZ]\d/.test(n))).toBe(false);
    expect(fp.pin1Pos).toEqual({ x: fp.pads[0]!.x, y: fp.pads[0]!.y });
  });

  test("BGA NSMD vs SMD mask mode", () => {
    const nsmd = generateFootprint("bga", { maskMode: "nsmd" }).pads[0]!;
    const smd = generateFootprint("bga", { maskMode: "smd" }).pads[0]!;
    expect(nsmd.maskExpandMm).toBeGreaterThan(0);
    expect(smd.maskExpandMm).toBeLessThan(0);
    expect(smd.widthMm + 2 * smd.maskExpandMm!).toBeCloseTo(nsmd.widthMm, 6);
  });

  test("QFN exposed pad carries a segmented paste grid and tented thermal vias", () => {
    const fp = generateFootprint("qfn", {});
    const ep = fp.pads.find((pad) => pad.number === "33" && pad.mount === "smd");
    expect(ep?.pasteSegmented).toEqual({ rows: 3, cols: 3, gapMm: 0.2 });
    const vias = fp.pads.filter((pad) => pad.number === "33" && pad.mount === "tht");
    expect(vias).toHaveLength(9);
    expect(vias.every((via) => via.drillMm === 0.3 && !via.layers.includes("F.Mask"))).toBe(true);
    const custom = generateFootprint("qfn", { pasteRows: 2, pasteCols: 4, thermalVias: false });
    expect(custom.pads.find((pad) => pad.number === "33")?.pasteSegmented).toEqual({
      rows: 2,
      cols: 4,
      gapMm: 0.2,
    });
    expect(custom.pads).toHaveLength(33);
  });

  test("USB-C shield uses plated oval slots and exports a plug cutout tool", () => {
    const fp = generateFootprint("usb-c", { pins: "16", mount: "mid-mount" });
    const slots = fp.pads.filter((pad) => pad.shape === "oval" && pad.mount === "tht");
    expect(slots).toHaveLength(4);
    for (const slot of slots) {
      expect(slot.slotLengthMm!).toBeGreaterThan(slot.drillMm!);
      expect(slot.layers).toContain("F.Cu");
      expect(slot.layers).toContain("B.Cu");
    }
    expect(fp.mount).toBe("hybrid");
    const plug = tool(fp, "usb-c-plug");
    expect(plug?.kind).toBe("cutout-box");
    expect(primitiveBounds(plug!).maxY).toBeLessThan(Math.min(...fp.pads.map((p) => p.y)));
    expect(fp.graphics.some((g) => g.layer === "Edge.Cuts")).toBe(true);
    expect(primitiveBounds(fp.model3d.envelopes[0]!).minZ).toBeLessThan(0);
  });

  test("EC11 exports a concentric shaft cutout tool above the bushing", () => {
    const fp = generateFootprint("ec11", { shaftHeight: 25 });
    const shaft = tool(fp, "ec11-shaft");
    expect(shaft).toMatchObject({
      kind: "cutout-cylinder",
      x: 0,
      y: 0,
      axis: "z",
      clearanceMm: 0.3,
    });
    expect(primitiveBounds(shaft!).maxZ).toBeGreaterThanOrEqual(25);
    expect(fp.model3d.bodyHeightMm).toBe(25);
    expect(fp.pads.filter((pad) => pad.number === "MP" && pad.slotLengthMm)).toHaveLength(2);
  });

  test("HMI and connector parts ship enclosure cutout tools", () => {
    const tools: [string, Partial<FootprintParams>, string][] = [
      ["key-switch", { type: "mx" }, "switch-stem"],
      ["key-switch", { type: "choc", mount: "hotswap" }, "switch-plate"],
      ["audio-jack", { contacts: "TRRS" }, "audio-plug"],
      ["tact-switch", { variant: "side" }, "tact-stem"],
      ["display", { module: "oled-1.3" }, "display-window"],
      ["smd-led", { size: "0805-reverse" }, "led-light-window"],
      ["mounting-hole", { size: "M2.5" }, "screw-head"],
    ];
    for (const [family, params, name] of tools) {
      expect(tool(generateFootprint(family, params), name), `${family} ${name}`).toBeDefined();
    }
  });

  test("reverse-mount LED draws a board aperture", () => {
    const fp = generateFootprint("smd-led", { size: "1206-reverse" });
    const aperture = fp.graphics.find((g) => g.layer === "Edge.Cuts" && g.kind === "rect");
    expect(aperture).toBeDefined();
    const [a, b] = aperture!.points!;
    expect(b!.x - a!.x).toBeGreaterThan(0.5);
    expect(primitiveBounds(fp.model3d.detailed[0]!).minZ).toBeLessThan(0);
  });

  test("JLCPCB zero-rotation offsets follow the package table", () => {
    expect(generateFootprint("sot", { package: "SOT-23" }).jlcpcbRotationOffsetDeg).toBe(180);
    expect(generateFootprint("soic").jlcpcbRotationOffsetDeg).toBe(270);
    expect(generateFootprint("qfn").jlcpcbRotationOffsetDeg).toBe(270);
    expect(generateFootprint("chip").jlcpcbRotationOffsetDeg).toBe(0);
  });

  test("invalid wizard params fail loudly", () => {
    expect(() => generateFootprint("soic", { pins: 7 })).toThrow(/pins/);
    expect(() => generateFootprint("lqfp", { pins: 144, bodySize: 7 })).toThrow(/do not fit/);
    expect(() => generateFootprint("axial", { pitch: 5.08 })).toThrow(/pitch/);
    expect(() => generateFootprint("chip", { colour: "red" })).toThrow(/unknown/);
    expect(() => generateFootprint("nope")).toThrow(/unknown footprint family/);
    expect(() => generateFootprint("bga", { depopulate: ["I3"] })).toThrow(/JEDEC/);
  });

  test("search ranks exact package variants first", () => {
    expect(searchFootprints("0603")[0]).toMatchObject({
      familyId: "chip",
      params: { size: "0603" },
    });
    expect(searchFootprints("sot-223")[0]).toMatchObject({
      familyId: "power-tab",
      params: { package: "SOT-223" },
    });
    expect(searchFootprints("rotary encoder")[0]?.familyId).toBe("ec11");
    expect(searchFootprints("")).toHaveLength(listFootprintFamilies().length);
  });
});

const signalPads = (fp: EmbeddedFootprint) =>
  fp.pads.filter((pad) => /^[AB]?\d+$/.test(pad.number));

function spacing(values: number[]): number {
  const distinct = [...new Set(values)].toSorted((a, b) => a - b);
  return Math.min(...distinct.slice(1).map((value, i) => value - distinct[i]!));
}

const colorsOf = (fp: EmbeddedFootprint) =>
  new Set(fp.model3d.detailed.flatMap((part) => ("color" in part ? [part.color] : [])));

interface WireCase {
  family: string;
  pins: number[];
  pitches: string[];
  mounts: ("smd" | "tht")[];
  styles: string[];
}

const WIRE_CASES: WireCase[] = [
  {
    family: "jst-sh",
    pins: [2, 3, 4, 5, 6, 8, 10],
    pitches: ["1.00"],
    mounts: ["smd"],
    styles: ["vertical", "right-angle"],
  },
  { family: "jst-achl", pins: [2], pitches: ["1.20"], mounts: ["smd"], styles: ["right-angle"] },
  {
    family: "jst-achf",
    pins: [3, 4, 6],
    pitches: ["1.20"],
    mounts: ["smd"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "molex-pico-ezmate",
    pins: [2, 3, 4],
    pitches: ["1.20"],
    mounts: ["smd"],
    styles: ["vertical"],
  },
  {
    family: "jst-gh",
    pins: [2, 3, 4, 5, 6],
    pitches: ["1.25"],
    mounts: ["smd"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "molex-picoblade",
    pins: [2, 3, 4, 6, 8],
    pitches: ["1.25"],
    mounts: ["smd", "tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "jst-zh",
    pins: [2, 3, 4, 5, 6],
    pitches: ["1.50"],
    mounts: ["smd", "tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "jst-ph",
    pins: [2, 3, 4, 6],
    pitches: ["2.00"],
    mounts: ["smd", "tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "jst-pa",
    pins: [2, 3, 4, 6],
    pitches: ["2.00"],
    mounts: ["tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "edac-140",
    pins: [2],
    pitches: ["2.00"],
    mounts: ["tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "grove",
    pins: [4],
    pitches: ["2.00"],
    mounts: ["smd", "tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "jst-xh",
    pins: [2, 3, 4, 5, 6, 8],
    pitches: ["2.50"],
    mounts: ["tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "jst-sm",
    pins: [2, 3, 4, 5, 6, 8],
    pitches: ["2.54"],
    mounts: ["tht"],
    styles: ["vertical", "right-angle"],
  },
  {
    family: "molex-nano-fit",
    pins: [2, 3, 4],
    pitches: ["2.54", "2.50"],
    mounts: ["tht"],
    styles: ["vertical", "right-angle"],
  },
];

type WireVariant = { pins: string; pitch: string; mount: string; style: string };

function wireVariants(c: WireCase): WireVariant[] {
  return c.pins.flatMap((pins) =>
    c.pitches.flatMap((pitch) =>
      c.mounts.flatMap((mount) =>
        c.styles.map((style) => ({ pins: String(pins), pitch, mount, style })),
      ),
    ),
  );
}

describe("connector families", () => {
  test("flat copper-only footprints carry no 3D body", () => {
    const flats: [string, Partial<FootprintParams>][] = [
      ["test-point", { style: "pad" }],
      ["fiducial", {}],
      ["solder-jumper", { pads: "3" }],
      ["touch-pad", { shape: "slider" }],
      ["edge-finger", { bothSides: true }],
      ["routed-slot", { plated: true }],
    ];
    for (const [family, params] of flats) {
      const { model3d } = generateFootprint(family, params);
      expect(model3d.envelopes, family).toEqual([]);
      expect(model3d.detailed, family).toEqual([]);
      expect(model3d.bodyHeightMm, family).toBe(0);
    }
    expect(generateFootprint("test-point", { style: "loop" }).model3d.bodyHeightMm).toBeGreaterThan(
      5,
    );
  });

  test.each(WIRE_CASES)("$family covers every pin count, pitch, mount and style", (c) => {
    for (const params of wireVariants(c)) {
      const fp = generateFootprint(c.family, params);
      const label = `${c.family} ${JSON.stringify(params)}`;
      const signals = signalPads(fp);
      expect(errorsOf(fp), label).toEqual([]);
      expect(signals, label).toHaveLength(Number(params.pins));
      expect(
        signals.every((pad) => pad.mount === params.mount),
        label,
      ).toBe(true);
      expect(
        fp.pads.filter((pad) => pad.number === "MP"),
        label,
      ).toHaveLength(params.mount === "smd" ? 2 : 0);
      if (signals.length > 1) {
        expect(spacing(signals.map((pad) => pad.x)), label).toBeCloseTo(Number(params.pitch), 6);
      }
      const contacts = fp.model3d.detailed.filter((part) => part.name?.startsWith("contact-"));
      expect(contacts, label).toHaveLength(Number(params.pins));
      expect(fp.model3d.cutoutTools, label).toHaveLength(1);
    }
  });

  test("unsupported ESP32-C3-MINI is absent from module search and generation", () => {
    expect(searchFootprints("ESP32-C3-MINI")).toEqual([]);
    expect(searchFootprints("esp32").map((hit) => hit.familyId)).not.toContain(
      "castellated-module",
    );
    expect(generateFootprint("castellated-module").name).not.toContain("ESP32");
    expect(() => generateFootprint("castellated-module", { module: "ESP32-C3-MINI" })).toThrow();
  });

  test("both JST XH entry points use the B4B-XH-A row, mounting holes and asymmetric housing", () => {
    const direct = generateFootprint("jst-xh", { pins: "4" });
    const umbrella = generateFootprint("jst", { series: "XH", pins: 4 });
    expect(umbrella).toEqual(direct);
    expect(direct.pads.map((p) => p.x)).toEqual([-3.75, -1.25, 1.25, 3.75]);
    expect(direct.pads[0]).toMatchObject({ number: "1", shape: "rect", drillMm: 0.95 });
    expect(generateFootprint("jst-xh").pads[0]?.drillMm).toBe(1);
    expect(tool(direct, "jst-xh-plug")).toMatchObject({ dx: 12.4, dy: 5.75, y: -0.525, z: 7 });
    expect(() => generateFootprint("jst-xh", { pitch: "2.54" })).toThrow();
    expect(searchFootprints("JST XH 2.54mm")).toEqual([]);
  });

  test("S4B-XH-A mouth and mating clearance start 9.2 mm from the pin row", () => {
    const fp = generateFootprint("jst-xh", { style: "right-angle", pins: "4" });
    expect(fp.pads.map((p) => p.x)).toEqual([-3.75, -1.25, 1.25, 3.75]);
    expect(fp.pads[0]?.drillMm).toBe(0.95);
    const envelope = primitiveBounds(fp.model3d.envelopes[0]!);
    expect(envelope.minY).toBeCloseTo(-9.2);
    expect(envelope.maxY).toBeCloseTo(2.3);
    expect(envelope.maxZ).toBeCloseTo(6.1);
    const clearance = primitiveBounds(tool(fp, "jst-xh-plug")!);
    expect(clearance.maxY).toBeCloseTo(-9.2);
    expect(clearance.maxZ).toBeCloseTo(6.1);
  });

  test("legacy jst series map onto the dedicated families", () => {
    const legacy = generateFootprint("jst", { series: "SH", pins: 4 });
    const dedicated = generateFootprint("jst-sh", { pins: "4" });
    expect(legacy.id).toBe(dedicated.id);
    expect(legacy.pads).toEqual(dedicated.pads);
  });

  test.each([
    [
      "header",
      "2.54",
      [
        [1, 20],
        [1, 40],
        [2, 5],
        [2, 6],
        [2, 20],
      ],
    ],
    [
      "pin-header-127",
      "1.27",
      [
        [1, 2],
        [1, 40],
        [2, 10],
      ],
    ],
  ] as const)(
    "%s at %s mm builds THT straight, right-angle and SMD grids",
    (family, pitch, grids) => {
      for (const [rows, pinsPerRow] of grids) {
        for (const style of ["straight", "right-angle", "smd"]) {
          const params =
            family === "header" ? { pitch, rows, pinsPerRow, style } : { rows, pinsPerRow, style };
          const fp = generateFootprint(family, params);
          const label = `${family} ${rows}x${pinsPerRow} ${style}`;
          expect(errorsOf(fp), label).toEqual([]);
          expect(fp.pads, label).toHaveLength(rows * pinsPerRow);
          expect(fp.mount, label).toBe(style === "smd" ? "smd" : "tht");
          expect(spacing(fp.pads.map((pad) => pad.y)), label).toBeCloseTo(Number(pitch), 6);
          expect(
            fp.model3d.detailed.filter((part) => part.name?.startsWith("pin-")).length,
          ).toBeGreaterThan(0);
        }
      }
    },
  );

  test("screw terminals cover 2.54 mm and wider pitches with screw heads and wire entries", () => {
    for (const pitch of ["2.54", "3.5", "5.0", "5.08"]) {
      for (const pins of [2, 3, 4, 6, 8, 12]) {
        const fp = generateFootprint("screw-terminal", { pitch, pins, color: "blue" });
        expect(errorsOf(fp)).toEqual([]);
        expect(fp.pads).toHaveLength(pins);
        expect(spacing(fp.pads.map((pad) => pad.x))).toBeCloseTo(Number(pitch), 6);
        expect(
          fp.model3d.detailed.filter((part) => part.name?.startsWith("screw-slot-")),
        ).toHaveLength(pins);
        expect(
          fp.model3d.detailed.filter((part) => part.name?.startsWith("wire-entry-")),
        ).toHaveLength(pins);
      }
    }
    expect(generateFootprint("screw-terminal").name).toContain("P2.54mm");
    for (const pins of [2, 3, 4, 5, 6]) {
      const fp = generateFootprint("pcb-screw-terminal", { pins });
      expect(fp.pads.map((pad) => pad.drillMm)).toEqual(Array.from({ length: pins }, () => 1));
      expect(spacing(fp.pads.map((pad) => pad.x))).toBeCloseTo(2.54, 6);
    }
  });

  test.each(["male", "female"])("Amass XT30UPB %s uses the vertical keyed PCB layout", (gender) => {
    const fp = generateFootprint("amass-xt30u", { style: "vertical", gender });
    const male = gender === "male";
    expect(errorsOf(fp)).toEqual([]);
    expect(fp.name).toBe(male ? "Amass_XT30UPB-M_Vertical" : "Amass_XT30UPB-F_Vertical");
    expect(
      fp.pads.map((pad) => [pad.number, pad.x, pad.y, pad.mount, pad.drillMm, pad.widthMm]),
    ).toEqual([
      ["1", -2.5, 0, "tht", 1.8, 3.8],
      ["2", 2.5, 0, "tht", 1.8, 3.8],
    ]);
    expect(colorsOf(fp).has("#f2c229")).toBe(true);
    const { detailed, envelopes } = fp.model3d;
    expect(detailed.filter((part) => part.name?.startsWith("contact-"))).toHaveLength(2);
    if (male) {
      expect(detailed.find((p) => p.name === "lead-1")).toMatchObject({ radiusMm: 0.8, z: -3 });
      expect(detailed.find((p) => p.name === "contact-1")).toMatchObject({ radiusMm: 1.075 });
    }
    expect(envelopes[0]).toMatchObject({ dx: 10.2, dy: 5.6, z: -3 });
    expect(fp.model3d.bodyHeightMm).toBe(male ? 10.7 : 9.4);
    const keys = detailed.filter((part) => part.name?.startsWith("d-key-"));
    expect(keys.map((k) => [Math.sign(k.x), Math.sign(k.y)])).toEqual([
      [1, -1],
      [1, 1],
    ]);
  });

  test.each(["male", "female"])(
    "Amass XT30PW %s has separate support holes and polarized contacts",
    (gender) => {
      const fp = generateFootprint("amass-xt30u", { style: "right-angle", gender });
      const male = gender === "male";
      const y = male ? -10 : -5;
      const positive = male ? 2.5 : -2.5;
      expect(errorsOf(fp)).toEqual([]);
      expect(fp.pads.map((p) => [p.mount, p.number, p.x, p.y, p.drillMm])).toEqual([
        ["tht", "1", positive, 0, 1.8],
        ["tht", "2", -positive, 0, 1.8],
        ["npth", "", -5.5, y, 1.1],
        ["npth", "", 5.5, y, 1.1],
      ]);
      expect(fp.model3d.detailed.filter((part) => part.name?.startsWith("contact-"))).toHaveLength(
        2,
      );
      const envelope = fp.model3d.envelopes[0]!;
      expect(envelope).toMatchObject({ dx: 13.3, dy: male ? 13.95 : 14.9, z: -3 });
      expect(primitiveBounds(envelope).minY).toBeCloseTo(male ? -13.05 : -14, 5);
      expect(fp.model3d.detailed.find((p) => p.name === "lead-1")).toMatchObject({ radiusMm: 0.8 });
      expect(colorsOf(fp).has("#f2c229")).toBe(true);
    },
  );

  const USB_C_CONTACTS: [string, number, number][] = [
    ["6", 6, 10],
    ["8", 8, 12],
    ["16", 12, 16],
    ["20", 20, 20],
    ["24", 24, 24],
  ];

  test.each(USB_C_CONTACTS)(
    "USB-C %sP builds %d physical lands preserving %d logical contacts across every mount and profile",
    (pins, physicalLands, logicalContacts) => {
      for (const mount of ["hybrid", "smd", "tht", "mid-mount"]) {
        for (const profile of ["short", "standard", "long", "vertical-90deg"]) {
          const label = `usb-c ${pins} ${mount} ${profile}`;
          if (mount === "mid-mount" && profile === "vertical-90deg") {
            expect(() => generateFootprint("usb-c", { pins, mount, profile }), label).toThrow(
              /mid-mount/,
            );
            continue;
          }
          const fp = generateFootprint("usb-c", { pins, mount, profile });
          const signals = signalPads(fp);
          expect(errorsOf(fp), label).toEqual([]);
          expect(signals, label).toHaveLength(physicalLands);
          expect(signals.flatMap(padPinNumbers), label).toHaveLength(logicalContacts);
          expect(new Set(signals.map((pad) => `${pad.x},${pad.y}`)).size, label).toBe(
            physicalLands,
          );
          expect(
            signals.every((pad) => pad.mount === (mount === "tht" ? "tht" : "smd")),
            label,
          ).toBe(true);
          expect(fp.mount, label).toBe(mount === "smd" || mount === "tht" ? mount : "hybrid");
          const rowA = signals.filter((pad) =>
            padPinNumbers(pad).some((pin) => pin.startsWith("A")),
          );
          expect(spacing(rowA.map((pad) => pad.x)), label).toBeCloseTo(pins === "6" ? 1 : 0.5, 6);
        }
      }
    },
  );

  test("USB-C profiles change the shell depth and the upright profile plugs in from above", () => {
    const depthOf = (profile: string) => {
      const shell = generateFootprint("usb-c", { profile }).model3d.detailed.find(
        (p) => p.name === "shell-mid",
      );
      return shell?.kind === "box" ? shell.dy : 0;
    };
    expect(depthOf("short")).toBeLessThan(depthOf("standard"));
    expect(depthOf("standard")).toBeLessThan(depthOf("long"));
    const upright = generateFootprint("usb-c", { profile: "vertical-90deg" });
    const shell = upright.model3d.detailed.filter((p) => p.name?.startsWith("shell-end-"));
    expect(shell.every((p) => p.kind === "cylinder" && p.axis === "z")).toBe(true);
    expect(primitiveBounds(tool(upright, "usb-c-plug")!).minZ).toBeGreaterThan(
      upright.model3d.bodyHeightMm - 0.1,
    );
  });

  test("micro-USB builds SMD, hybrid, THT and mid-mount, horizontal and upright", () => {
    for (const mount of ["smd", "hybrid", "tht", "mid-mount"]) {
      for (const profile of ["standard", "vertical-90deg"]) {
        if (mount === "mid-mount" && profile === "vertical-90deg") {
          continue;
        }
        const fp = generateFootprint("micro-usb", { mount, profile });
        const label = `micro-usb ${mount} ${profile}`;
        expect(errorsOf(fp), label).toEqual([]);
        expect(signalPads(fp), label).toHaveLength(5);
        expect(fp.mount, label).toBe(mount === "smd" || mount === "tht" ? mount : "hybrid");
      }
    }
    expect(
      generateFootprint("micro-usb", { mount: "mid-mount" }).graphics.some(
        (g) => g.layer === "Edge.Cuts",
      ),
    ).toBe(true);
  });

  test("every requested connector family is searchable", () => {
    const ids = [
      ...WIRE_CASES.map((c) => c.family),
      "pin-header-127",
      "header",
      "screw-terminal",
      "amass-xt30u",
      "pcb-screw-terminal",
      "usb-c",
      "micro-usb",
    ];
    expect(new Set(ids).size).toBe(21);
    for (const id of ids) {
      expect(
        searchFootprints(id.replaceAll("-", " ")).some((hit) => hit.familyId === id),
        id,
      ).toBe(true);
    }
  });
});

describe("inline footprint editor", () => {
  test("builds a verified mixed-mount connector from editor operations", () => {
    let fp = createCustomFootprint({ name: "Panel Jack Custom" });
    fp = addEditorPad(fp, {
      number: "1",
      x: -3,
      y: 0,
      widthMm: 1.6,
      heightMm: 0.9,
      shape: "roundrect",
      roundRectRatio: 0.2,
      mount: "smd",
      pasteMarginMm: -0.05,
    });
    fp = addEditorPad(fp, {
      number: "2",
      x: 0,
      y: 0,
      widthMm: 1.8,
      heightMm: 1.8,
      shape: "circle",
      mount: "tht",
      drillMm: 1,
    });
    fp = addEditorPad(fp, {
      number: "SH",
      x: 3,
      y: 0,
      widthMm: 1.2,
      heightMm: 2.6,
      shape: "oval",
      mount: "tht",
      drillMm: 0.6,
      slotLengthMm: 2,
    });
    fp = addEditorPad(fp, {
      number: "3",
      x: 0,
      y: -3,
      widthMm: 2,
      heightMm: 2,
      rotDeg: 45,
      shape: "polygon",
      polygon: [
        { x: -1, y: -1 },
        { x: 1, y: -1 },
        { x: 0, y: 1 },
      ],
      mount: "smd",
      maskExpandMm: 0.1,
    });
    fp = addEditorPad(fp, {
      number: "4",
      x: 0,
      y: 3,
      widthMm: 1.4,
      heightMm: 1,
      shape: "trapezoid",
      trapezoidDeltaMm: 0.3,
      mount: "smd",
    });
    fp = addEditorPad(fp, {
      number: "",
      x: -3,
      y: 3,
      widthMm: 1.5,
      heightMm: 1.5,
      shape: "circle",
      mount: "npth",
      drillMm: 1.5,
    });
    expect(fp.mount).toBe("hybrid");
    expect(fp.provenance?.source).toBe("editor");
    expect(() => markFootprintVerified(fp)).toThrow(/courtyard/);

    fp = setFootprint3DOffset(recomputeCourtyard(fp), { x: 0, y: 0, z: 0.4, rx: 0, ry: 0, rz: 90 });
    const verified = markFootprintVerified(fp);
    expect(verified.verified).toBe(true);
    expect(validateFootprint(verified)).toEqual([]);
    expect(verified.model3d.stepOffset?.rz).toBe(90);
    expect(verified.courtyard.minX).toBeLessThanOrEqual(-3.8 - 0.25);
    expect(verified.graphics.filter((g) => g.layer === "F.CrtYd")).toHaveLength(1);

    const remounted = updateEditorPad(verified, 1, { mount: "smd", drillMm: undefined });
    expect(remounted.verified).toBe(false);
    expect(remounted.pads[1]?.layers).toEqual(["F.Cu", "F.Paste", "F.Mask"]);
    expect(removeEditorPad(remounted, 2).mount).toBe("smd");
  });

  test("rejects pads that cannot be fabricated", () => {
    const fp = createCustomFootprint({ name: "Broken" });
    const base = { number: "1", x: 0, y: 0, widthMm: 1, heightMm: 1, shape: "circle" as const };
    expect(() => addEditorPad(fp, { ...base, mount: "tht", drillMm: 1.2 })).toThrow(/annular/);
    expect(() => addEditorPad(fp, { ...base, mount: "tht" })).toThrow(/drill/);
    expect(() =>
      addEditorPad(fp, { ...base, shape: "polygon", mount: "smd", polygon: [] }),
    ).toThrow(/polygon/);
    expect(() =>
      addEditorPad(fp, { ...base, mount: "tht", drillMm: 0.5, slotLengthMm: 0.3 }),
    ).toThrow(/slot/);
  });
});

const KICAD_VALID = String.raw`(footprint "Jack_Custom_MountingSlot"
  (version 20240108) (generator "pcbnew")
  (layer "F.Cu")
  (descr "test \"quoted\" footprint")
  (attr through_hole)
  (fp_text reference "REF**" (at 0 -4) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (fp_text user "hide" (at 2 -4) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (fp_line (start -4 -2) (end 4 -2) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
  (fp_line (start -4 2) (end 4 2) (stroke (width 0.1) (type solid)) (layer "F.Fab"))
  (fp_rect (start -5 -3.5) (end 5 4) (stroke (width 0.05) (type solid)) (fill none) (layer "F.CrtYd"))
  (fp_circle (center 0 0) (end 1 0) (stroke (width 0.12) (type solid)) (fill none) (layer "F.SilkS"))
  (fp_arc (start -1 0) (mid 0 1) (end 1 0) (stroke (width 0.12) (type solid)) (layer "F.SilkS"))
  (fp_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (stroke (width 0) (type solid)) (fill solid) (layer "F.SilkS"))
  (pad "1" smd roundrect (at -2.5 1.5 90) (size 1.2 0.8) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25) (solder_mask_margin 0.05) (solder_paste_margin -0.03))
  (pad "2" thru_hole circle (at 0 1.5) (size 1.7 1.7) (drill 1) (layers "*.Cu" "*.Mask") (net 1 "GND"))
  (pad "SH" thru_hole oval (at 3 -1) (size 1.2 2.4) (drill oval 0.6 1.8) (layers "*.Cu" "*.Mask"))
  (pad "" np_thru_hole circle (at 0 -1) (size 1.5 1.5) (drill 1.5) (layers "*.Cu" "*.Mask"))
  (pad "3" smd custom (at -3 -1) (size 0.5 0.5) (layers "F.Cu" "F.Mask")
    (options (clearance outline) (anchor rect))
    (primitives (gr_poly (pts (xy -0.5 -0.5) (xy 0.5 -0.5) (xy 0 0.7)) (width 0) (fill yes))))
  (model "\${KICAD9_3DMODEL_DIR}/Custom.3dshapes/Jack.step" (offset (xyz 0 0 0.5)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 90)))
)`;

const KICAD_LOSSY = String.raw`(module Legacy_Pad (layer F.Cu) (tedit 5A02FF57)
  (fp_arc (start 0 0) (end 1 0) (angle 90) (layer F.SilkS) (width 0.12))
  (fp_curve (pts (xy 0 0) (xy 1 1) (xy 2 1) (xy 3 0)) (layer F.SilkS) (width 0.12))
  (pad 1 smd roundrect (at 0 0) (size 1 1) (layers F.Cu F.Paste F.Mask) (roundrect_rratio 0.25) (chamfer_ratio 0.2) (chamfer top_left))
  (pad 2 smd rect (at 2 0) (size 1 1) (layers F.Cu F.Paste F.Mask))
)`;

describe(".kicad_mod importer", () => {
  test("embeds a frozen SMD + THT + oval-slot footprint with provenance", () => {
    const result = importKicadMod(KICAD_VALID, {
      originPath: "/libs/Custom.pretty/Jack_Custom_MountingSlot.kicad_mod",
      license: "CC-BY-SA-4.0",
      importedAt: "2026-12-15T00:00:00.000Z",
    });
    if (!result.ok) {
      throw new Error(result.unsupportedPrimitives.join(", "));
    }
    const fp = result.footprint;
    expect(result.unsupportedPrimitives).toEqual([]);
    expect(result.warnings.some((w) => w.includes("F.Fab"))).toBe(true);
    expect(fp.provenance).toEqual({
      source: "kicad_mod",
      originPath: "/libs/Custom.pretty/Jack_Custom_MountingSlot.kicad_mod",
      license: "CC-BY-SA-4.0",
      importedAt: "2026-12-15T00:00:00.000Z",
    });
    expect(Object.isFrozen(fp)).toBe(true);
    expect(Object.isFrozen(fp.pads[0])).toBe(true);
    expect(fp.mount).toBe("hybrid");
    expect(fp.pads.map((pad) => [pad.number, pad.mount, pad.shape])).toEqual([
      ["1", "smd", "roundrect"],
      ["2", "tht", "circle"],
      ["SH", "tht", "oval"],
      ["", "npth", "circle"],
      ["3", "smd", "polygon"],
    ]);
    expect(fp.pads[0]).toMatchObject({
      x: -2.5,
      y: -1.5,
      rotDeg: 90,
      roundRectRatio: 0.25,
      maskExpandMm: 0.05,
      pasteMarginMm: -0.03,
    });
    expect(fp.pads[1]?.layers).toEqual(["F.Cu", "B.Cu", "F.Mask", "B.Mask"]);
    expect(fp.pads[2]).toMatchObject({ drillMm: 0.6, slotLengthMm: 1.8 });
    const copper = fp.pads[4]?.polygon;
    expect(copper).toEqual(
      expect.arrayContaining([
        { x: -0.5, y: 0.5 },
        { x: 0, y: -0.7 },
        { x: 0.25, y: -0.25 },
      ]),
    );
    expect(fp.courtyard).toEqual({ minX: -5, minY: -4, maxX: 5, maxY: 3.5 });
    expect(fp.graphics.find((g) => g.kind === "text")?.text).toBe("hide");
    expect(fp.graphics.map((g) => g.kind).toSorted()).toEqual([
      "arc",
      "circle",
      "line",
      "polygon",
      "rect",
      "text",
    ]);
    expect(fp.model3d.stepOverridePath).toBe("${KICAD9_3DMODEL_DIR}/Custom.3dshapes/Jack.step");
    expect(fp.model3d.stepOffset).toEqual({ x: 0, y: 0, z: 0.5, rx: 0, ry: 0, rz: 90 });
    expect(errorsOf(fp)).toEqual([]);
  });

  test("reports unsupported primitives and blocks silent lossy import", () => {
    const blocked = importKicadMod(KICAD_LOSSY);
    expect(blocked).toEqual({
      ok: false,
      unsupportedPrimitives: ["fp_curve", "pad.chamfer"],
      warnings: expect.any(Array),
    });
    const lossy = importKicadMod(KICAD_LOSSY, {
      allowLossy: true,
      importedAt: "2026-12-15T00:00:00.000Z",
    });
    expect(lossy.ok).toBe(true);
    expect(lossy.unsupportedPrimitives).toEqual(["fp_curve", "pad.chamfer"]);
    if (lossy.ok) {
      expect(lossy.footprint.pads).toHaveLength(2);
      expect(lossy.footprint.graphics.find((g) => g.kind === "arc")?.points).toEqual([
        { x: 1, y: 0 },
        { x: 0.707, y: -0.707 },
        { x: 0, y: -1 },
      ]);
    }
  });

  test("graphics-only footprints have a usable courtyard including stroke width", () => {
    const result = importKicadMod(`(footprint Logo
      (fp_line (start 0 0) (end 5 0) (stroke (width 0.2)) (layer F.SilkS))
      (fp_circle (center 1 1) (end 1 2) (width 0.2) (layer F.Mask)))`);
    if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
    const { footprint } = result;
    expect(footprint.courtyard.minY).toBeLessThanOrEqual(-2.1);
    expect(footprint.courtyard.maxX).toBeGreaterThanOrEqual(5.1);
    expect(
      applyBoardPatch(createEmptyBoard(), {
        baseRevision: 0,
        ops: [{ op: "upsert-footprint", footprint }],
      }).ok,
    ).toBeTrue();
  });

  test("imports without usable geometry fail even when lossy import is enabled", () => {
    const result = importKicadMod(
      "(footprint Blank (fp_line (start 0 0) (end 1 0) (layer F.Fab)))",
      { allowLossy: true },
    );
    expect(result.ok).toBeFalse();
    expect(result.unsupportedPrimitives.join()).toMatch(/bounds/);
  });

  test("only visible rotated labels warn about losing their angle", () => {
    const result = importKicadMod(`(footprint Mark
      (pad 1 smd rect (at 0 0) (size 1 1) (layers F.Cu))
      (fp_text user "AB" (at 1 2 90) (layer F.SilkS))
      (fp_text user "CD" (at 1 2 0) (layer F.SilkS))
      (fp_text user "EF" (at 1 2 -45) (layer F.SilkS) hide))`);
    expect(result.ok).toBeTrue();
    expect(result.warnings.filter((w) => /rotat/i.test(w))).toEqual([
      expect.stringMatching(/AB.*90/),
    ]);
  });

  test("rejects malformed S-expressions", () => {
    expect(() => importKicadMod("(footprint x (pad 1 smd rect)")).toThrow(/S-expression/);
    expect(() => importKicadMod("(symbol x)")).toThrow(/footprint/);
  });
});
