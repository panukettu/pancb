import { expect, test } from "bun:test";

import { createDesignDraftManager } from "../src/bun/design-draft.ts";
import { createPcbTools } from "../src/bun/pcb-tools.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import {
  type FootprintParams,
  checkBoardPinCoverage,
  generateDeviceFootprint,
  listFootprintFamilies,
  primitiveBounds,
  searchDevices,
} from "../src/shared/footprints/index.ts";
import {
  createDeviceComponent,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { searchCatalog } from "../src/shared/parts.ts";

function placeMap(query: string) {
  const hit = searchCatalog(query).find(({ device }) => device?.source.kind === "board-convention");
  if (!hit?.device) {
    throw new Error(`No board map for ${query}`);
  }
  const match = hit.device;
  expect(match.source.manufacturer).toBeUndefined();
  expect(match.source.mpn).toBeUndefined();
  expect(match.source.limitations.length).toBeGreaterThan(0);
  const doc = createEmptyBoard();
  const placed = createDeviceComponent(doc, match.id, { footprintParams: hit.params });
  const { component, footprint } = placed;
  expect(component.sourcing).toBeUndefined();
  expect(footprint.verified).toBe(false);
  doc.components.push(component);
  doc.footprints[footprint.id] = footprint;
  const coverage = checkBoardPinCoverage(doc);
  expect(coverage.unknownFunctions).toEqual([]);
  expect(coverage.missingRequired.map((p) => p.landNumber)).toEqual(
    footprint.pads.map((p) => p.number),
  );
  return { ...placed, doc };
}

test("all chip sizes find the same nonpolar maps and place the requested physical size", () => {
  const sizes = listFootprintFamilies()
    .find((f) => f.id === "chip")
    ?.params.find((p) => p.key === "size");
  if (sizes?.kind !== "enum") {
    throw new Error("Missing chip sizes");
  }
  expect(sizes.options).toContain("1206");
  for (const size of sizes.options) {
    for (const [type, ref] of [
      ["resistor", "R1"],
      ["capacitor", "C1"],
    ] as const) {
      const { device, component, footprint, doc } = placeMap(`${size} ${type}`);
      expect(device.id).toBe(`chip-${type}`);
      expect(component.ref).toBe(ref);
      expect(footprint.name).toContain(`CHIP_${size}_`);
      expect(device.pins.map((p) => p.name)).toEqual(["1", "2"]);
      if (size === "1206") {
        expect(runDrc(doc).violations).toEqual([]);
      }
    }
  }
  expect(searchDevices("1206 mlcc")[0]?.device.id).toBe("chip-capacitor");
  expect(searchDevices("1206 polarized capacitor")).toEqual([]);
});

function checkPolarity(query: string) {
  const placed = placeMap(query);
  const { device, footprint, component, doc } = placed;
  expect(component.ref).toBe("D1");
  expect(device.pins).toMatchObject([
    { name: "K", number: "1", landNumber: "1", direction: "passive" },
    { name: "A", number: "2", landNumber: "2", direction: "passive" },
  ]);
  const [k, a] = footprint.pads;
  expect(k!.number).toBe("1");
  expect(k!.x).toBeLessThan(0);
  expect(a!.number).toBe("2");
  expect(a!.x).toBe(-k!.x);
  expect(footprint.pin1Pos).toEqual({ x: k!.x, y: k!.y });
  expect(runDrc(doc).violations).toEqual([]);
  return placed;
}

test("top LEDs and polarized SMD diodes place K on the left and reject package swaps", () => {
  for (const size of ["0603", "0805", "1206"]) {
    const { device, footprint } = checkPolarity(`LED ${size} K1 A2`);
    expect(device.id).toBe(`led-${size}-k1`);
    expect(footprint.name).toBe(`LED_${size}_N`);
    expect(() => generateDeviceFootprint(device.id, { size: "0805-reverse" })).toThrow(/fixed/);
  }
  for (const pkg of ["SOD-123", "SOD-323", "SOD-523", "SMA", "SMB", "SMC"]) {
    const { device, footprint } = checkPolarity(`diode ${pkg} K1`);
    expect(footprint.name).toBe(`D_${pkg}_N`);
    expect(() =>
      generateDeviceFootprint(device.id, { package: pkg === "SMA" ? "SMB" : "SMA" }),
    ).toThrow(/fixed/);
  }
  const sod = generateDeviceFootprint("diode-sod-523-k1", { density: "M" });
  expect(sod.name).toBe("D_SOD-523_M");
  expect(sod.pads).toEqual(generateDeviceFootprint("diode-sod-523-k1").pads);
  expect(searchDevices("reverse 0805 led")).toEqual([]);
});

const outlines = [
  ["DO-35", 3.9, 1.75, 0.55, 10.16, 0.75],
  ["DO-41", 5.2, 2.7, 0.86, 10.16, 1.1],
  ["DO-15", 7.6, 3.6, 0.86, 12.7, 1.1],
  ["DO-201AD", 9.5, 5.3, 1.32, 15.24, 1.55],
] as const;

for (const [pkg, length, diameter, lead, pitch, drill] of outlines) {
  test(`${pkg} uses a horizontal body, cathode marker and holes sized for the drawing`, () => {
    const { device, footprint } = checkPolarity(`axial ${pkg}`);
    expect(searchDevices(pkg.replace("-", "")).map((hit) => hit.device.id)).toContain(device.id);
    expect(device.packageName).toBe(pkg);
    expect(footprint.family).toBe("axial");
    const body = primitiveBounds(footprint.model3d.detailed.find((p) => p.name === "body")!);
    expect(body.maxX - body.minX).toBeCloseTo(length, 5);
    expect(body.maxY - body.minY).toBeCloseTo(diameter, 5);
    expect(
      footprint.graphics.some(({ layer, kind, points }) => {
        const [a, b] = points ?? [];
        return (
          layer === "F.SilkS" &&
          kind === "line" &&
          a &&
          b &&
          a.x === b.x &&
          a.x > body.minX &&
          a.x < 0 &&
          a.y * b.y < 0
        );
      }),
    ).toBe(true);
    expect(footprint.pads).toMatchObject([
      { shape: "rect", x: -pitch / 2, drillMm: drill, mount: "tht" },
      { shape: "circle", x: pitch / 2, drillMm: drill, mount: "tht" },
    ]);
    expect(footprint.pads[0]!.drillMm).toBeGreaterThanOrEqual(lead + 0.2);
    expect(footprint.pads[1]!.x - body.maxX).toBeGreaterThan(1.5);
    for (const override of [
      { polarized: false },
      { orientation: "vertical" },
      { pitch: 5.08 },
      { leadDiameter: 0.4 },
    ]) {
      expect(() => generateDeviceFootprint(device.id, override)).toThrow(/fixed/);
    }
  });
}

interface PartHit {
  partId: string;
  suggestedParams: Partial<FootprintParams>;
}

function startDraft() {
  const drafts = createDesignDraftManager();
  const project = { projectDir: null, document: createEmptyBoard(), dirty: false, readOnly: false };
  const started = drafts.beginDraft({ project, sessionId: "maps", turnId: "test" });
  if (!started.ok) {
    throw new Error(started.error);
  }
  const tools = createPcbTools(drafts);
  return { tools, drafts, draftId: started.draftId };
}

test("MCP search distinguishes 1206 resistor mapping from raw chip geometry", async () => {
  const { tools, drafts, draftId } = startDraft();
  const result = await tools.call("search_parts", { query: "1206 resistor" });
  const { parts } = JSON.parse(result.content[0].text);
  const [mapped] = parts;
  expect(mapped).toMatchObject({
    partId: "chip-resistor",
    source: { kind: "board-convention" },
    suggestedParams: { size: "1206" },
  });
  expect(mapped.fixedMpn).toBeUndefined();
  expect(parts).toContainEqual(expect.objectContaining({ partId: "chip", mapping: "unknown" }));
  const request = { partId: mapped.partId, params: mapped.suggestedParams };
  const part = await tools.call("inspect_part", request);
  const preview = JSON.parse(part.content[0].text);
  expect(preview.name).toBe("CHIP_1206_3216Metric_N");
  const resultPlacement = await tools.call("place_components", {
    draftId,
    version: 0,
    components: [request],
  });
  expect(resultPlacement.isError, resultPlacement.content[0].text).toBeFalsy();
  const board = drafts.getSnapshot()!.document;
  expect(board.components[0]).toMatchObject({
    ref: "R1",
    deviceId: "chip-resistor",
    footprintId: preview.footprintId,
  });
  expect(board.footprints[preview.footprintId]?.pads).toEqual(preview.pads);
});

test("axial polarity and drill variants coexist on a reopened board without borrowing pin functions", async () => {
  const { drafts, tools, draftId } = startDraft();
  const search = await tools.call("search_parts", { query: "DO-41" });
  const hits: PartHit[] = JSON.parse(search.content[0].text).parts;
  const mapped = hits.find((hit) => hit.partId === "diode-do-41-k1")!;
  expect(mapped).toMatchObject({ source: { kind: "board-convention" } });
  const params = { bodyLength: 5.2, bodyDiameter: 2.7, leadDiameter: 0.86, pitch: 10.16 };
  const components = [
    { partId: "axial", params },
    { partId: "axial", params: { ...params, polarized: true, leadDiameter: 0.6 } },
    { partId: mapped.partId, params: mapped.suggestedParams },
    { partId: "axial", params: { ...params, polarized: true }, value: "DO-41" },
  ].map((part, i) => ({ ...part, at: { x: 25, y: 8 + 8 * i } }));
  const result = await tools.call("place_components", { draftId, version: 0, components });
  expect(result.isError, result.content[0].text).toBeFalsy();
  const review = await tools.call("submit_proposal", { draftId, version: 1 });
  expect(review.isError, review.content[0].text).toBeFalsy();
  const saved = serializeBoardDocument(drafts.getReview()!.proposal.previewDoc);
  const parsed = parseBoardDocument(JSON.parse(saved));
  if (!parsed.ok || parsed.readOnly) {
    throw new Error("Board did not reopen");
  }
  const board = parsed.document;
  const lands = board.components.map((c) => board.footprints[c.footprintId]!.pads[0]!);
  expect(lands.map((p) => [p.shape, p.drillMm])).toEqual([
    ["circle", 1.1],
    ["rect", 0.8],
    ["rect", 1.1],
    ["rect", 1.1],
  ]);
  expect(Object.keys(board.footprints)).toHaveLength(3);
  const coverage = checkBoardPinCoverage(board);
  expect(coverage.unknownFunctions).toHaveLength(6);
  expect(coverage.missingRequired.map((p) => p.pinName)).toEqual(["K", "A"]);
  expect(runDrc(board).violations).toEqual([]);
});

test("numbered connector maps preserve physical order without assigning supply polarity", () => {
  for (const [query, count, pitch] of [
    ["screw terminal 5.08 2-pin", 2, 5.08],
    ["screw terminal 3.5 3-pin", 3, 3.5],
    ["screw terminal 2.54 2-pin", 2, 2.54],
    ["JST PH 3-pin 2.0mm", 3, 2],
    ["JST XH 4-pin 2.5mm", 4, 2.5],
  ] as const) {
    const { device, footprint, doc } = placeMap(query);
    expect(footprint.pads).toHaveLength(count);
    expect(footprint.pads[0]!.shape).toBe("rect");
    for (const [i, pad] of footprint.pads.entries()) {
      expect(pad.x).toBeCloseTo((i - (count - 1) / 2) * pitch);
      expect(device.pins[i]).toMatchObject({
        name: String(i + 1),
        direction: "passive",
        function: `Contact ${i + 1}`,
      });
    }
    expect(runDrc(doc).violations).toEqual([]);
    expect(() => generateDeviceFootprint(device.id, { pitch: "3.81" })).toThrow(/fixed/);
  }
  expect(searchDevices("JST XH 2.54")).toEqual([]);
});

test("straight 2.54 mm pin and socket headers count across rows and then down the board", () => {
  for (const gender of ["pin", "socket"]) {
    for (const [rows, pins] of [
      [1, 2],
      [1, 3],
      [1, 4],
      [1, 6],
      [1, 8],
      [2, 3],
    ] as const) {
      const { device, footprint, doc } = placeMap(`${gender} header ${rows}x${pins} 2.54`);
      expect(footprint.name.toLowerCase()).toStartWith(`${gender}-header_${rows}x${pins}_`);
      expect(footprint.pads).toHaveLength(rows * pins);
      for (const [i, pad] of footprint.pads.entries()) {
        expect(pad.x).toBeCloseTo(((i % rows) - (rows - 1) / 2) * 2.54);
        expect(pad.y).toBeCloseTo(((pins - 1) / 2 - Math.floor(i / rows)) * 2.54);
        expect(device.pins[i]!.name).toBe(String(i + 1));
      }
      expect(runDrc(doc).violations).toEqual([]);
      expect(() => generateDeviceFootprint(device.id, { pinsPerRow: 10 })).toThrow(/fixed/);
    }
  }
});
