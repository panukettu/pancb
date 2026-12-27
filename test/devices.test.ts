import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { createDesignDraftManager } from "../src/bun/design-draft.ts";
import { createPcbTools } from "../src/bun/pcb-tools.ts";
import { importNetlistOps, sharedPinNetPatch } from "../src/mainview/panels/netlist-ops.ts";
import { NetlistPanel } from "../src/mainview/panels/NetlistPanel.tsx";
import { studio } from "../src/mainview/store.ts";
import { validatePinNets } from "../src/pan/parts.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { emitGerberLayers, parseGerber } from "../src/shared/export/index.ts";
import { deviceSourcingIssue } from "../src/shared/footprints/devices.ts";
import {
  checkBoardPinCoverage,
  findPadNetConflicts,
  generateDeviceFootprint,
  generateFootprint,
  getDevice,
  listDevices,
  padPinNumbers,
  primitiveBounds,
  searchDevices,
  validateComponentPinNets,
} from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createComponent,
  createDeviceComponent,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { pinRouting } from "../src/shared/pin-routing.ts";
import { computeConnectivity } from "../src/shared/routing/index.ts";
import { driveTp4057Charger } from "./fixtures/tp4057-tools.ts";

describe("verified devices and pin coverage", () => {
  test("catalog keeps unique device IDs and exact manufacturer codes", () => {
    const devices = listDevices();
    expect(new Set(devices.map((d) => d.id)).size).toBe(devices.length);
    const sourced = devices.filter((d) => d.source.kind === "datasheet");
    expect(sourced.map((d) => d.id)).toEqual(
      expect.arrayContaining([
        "toppwr-tp4057-42-sot236",
        "gct-usb4125-gf-a",
        "gct-usb4125-gf-a-0190",
        "ti-sn74hc00d",
        "ti-sn74hc04d",
        "ti-sn74hc08d",
        "ti-sn74hc14d",
        "ti-sn74hc164d",
        "ti-sn74hc138d",
        "ti-sn74hc165d",
        "ti-sn74hc595d",
        "ti-tlc555cp",
        "ti-cd4017be",
        "ti-tl494cn",
        "ti-lm348n",
        "st-l7805acv",
        "diodes-dmn3051l-7",
      ]),
    );
    const codes = sourced.map(({ source }) => source.mpn!.toUpperCase());
    expect(new Set(codes).size).toBe(sourced.length);
    for (const { id, source, sourcing } of sourced) {
      expect(sourcing).toMatchObject({ manufacturer: source.manufacturer, mpn: source.mpn });
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.revision).toBeTruthy();
      expect(source.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(source.limitations.length).toBeGreaterThan(0);
      expect(searchDevices(source.mpn!)[0]?.device.id).toBe(id);
    }
    expect(getDevice("gct-usb4110-gf-a")).toBeUndefined();
  });

  test("board pin maps stay available without assigning a manufacturer code", () => {
    const maps = listDevices().filter((d) => d.source.kind === "board-convention");
    expect(maps.map((d) => d.id)).toEqual(
      expect.arrayContaining([
        "chip-resistor",
        "chip-capacitor",
        "led-0603-k1",
        "header-1x2-2.54",
        "jst-ph-2-vertical",
        "test-pad",
      ]),
    );
    for (const device of maps) {
      expect(device.sourcing).toBeUndefined();
      expect(device.source.mpn).toBeUndefined();
    }
  });

  test("every catalog device places with complete logical pin and land coverage", () => {
    for (const device of listDevices()) {
      const doc = createEmptyBoard();
      const { footprint, component } = createDeviceComponent(doc, device.id);
      doc.footprints[footprint.id] = footprint;
      doc.components.push(component);
      const coverage = checkBoardPinCoverage(doc);
      expect(coverage.unknownFunctions).toEqual([]);
      const pins = [
        ...coverage.missingRequired,
        ...coverage.unassignedOptional,
        ...coverage.unassignedNoConnect,
      ];
      expect(pins).toHaveLength(device.pins.length);
      for (const pin of device.pins) {
        expect(pins).toContainEqual(
          expect.objectContaining({
            pinNumber: pin.number,
            pinName: pin.name,
            landNumber: pin.landNumber,
            requirement: pin.requirement,
          }),
        );
        expect(pin.function.trim()).toBeTruthy();
      }
    }
  });

  test("catalog rejects incompatible variants and retains keyword searches", () => {
    expect(() => generateDeviceFootprint("led-0603-k1", { size: "0805-reverse" })).toThrow(/fixed/);
    expect(() => generateDeviceFootprint("jst-ph-2-vertical", { pins: "3" })).toThrow(/fixed/);
    expect(() =>
      generateDeviceFootprint("toppwr-tp4057-42-sot236", { package: "SOT-23-5" }),
    ).toThrow(/package|fixed|incompatible/i);
    expect(generateDeviceFootprint("toppwr-tp4057-42-sot236", { density: "M" }).density).toBe("M");
    expect(() => generateDeviceFootprint("gct-usb4125-gf-a", { mount: "mid-mount" })).toThrow(
      /unknown|mount|incompatible/i,
    );

    expect(searchDevices("TP4057")[0]?.device.id).toBe("toppwr-tp4057-42-sot236");
    expect(searchDevices("usb-c 6-pin")[0]?.device.id).toBe("gct-usb4125-gf-a");
    expect(
      searchDevices("")
        .map((hit) => hit.device.id)
        .toSorted(),
    ).toEqual(
      listDevices()
        .map((d) => d.id)
        .toSorted(),
    );
  });

  test("manufacturer pin tables retain their device identity and source revisions", () => {
    const tp4057 = getDevice("toppwr-tp4057-42-sot236");
    expect(tp4057).toBeDefined();
    expect(tp4057?.packageName).toBe("SOT-23-6");
    expect(tp4057?.source).toMatchObject({
      manufacturer: "NanJing Top Power ASIC Corp.",
      mpn: "TP4057-42-SOT236",
      revision: "REV_2.2",
      url: "https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf",
    });
    expect(tp4057?.source.limitations.length).toBeGreaterThan(0);
    expect(tp4057?.pins.map((p) => [p.number, p.name, p.landNumber, p.requirement])).toEqual([
      ["1", "CHRG", "1", "optional"],
      ["2", "GND", "2", "required"],
      ["3", "BAT", "3", "required"],
      ["4", "VCC", "4", "required"],
      ["5", "STDBY", "5", "optional"],
      ["6", "PROG", "6", "required"],
    ]);

    const usbc6 = getDevice("gct-usb4125-gf-a");
    expect(usbc6).toBeDefined();
    expect(usbc6?.source).toMatchObject({
      manufacturer: "Global Connector Technology, Ltd (GCT)",
      mpn: "USB4125-GF-A",
      revision: "A6",
      url: "https://gct.co/files/drawings/usb4125.pdf",
    });
    expect(usbc6?.source.limitations.length).toBeGreaterThan(0);
    expect(usbc6?.pins.map((p) => [p.number, p.name, p.landNumber, p.requirement])).toEqual([
      ["B12", "GND", "B12", "required"],
      ["B9", "VBUS", "B9", "required"],
      ["A5", "CC1", "A5", "required"],
      ["B5", "CC2", "B5", "required"],
      ["A9", "VBUS", "A9", "required"],
      ["A12", "GND", "A12", "required"],
      ["S1", "SHELL", "S1", "optional"],
    ]);
  });

  test("GCT USB4125-GF-A footprint matches Rev A6 drawing land pattern, orientation, and single-contact pins", () => {
    const fp = generateDeviceFootprint("gct-usb4125-gf-a");
    const contacts = fp.pads.filter((p) => p.mount === "smd");
    const stakes = fp.pads.filter((p) => p.mount === "tht");
    const pegs = fp.pads.filter((p) => p.mount === "npth");

    expect(contacts).toHaveLength(6);
    expect(stakes).toHaveLength(4);
    expect(pegs).toHaveLength(0);

    // No invented shared aliases on a single-contact-per-land connector
    expect(contacts.every((p) => p.pinNumbers === undefined)).toBe(true);

    // Exact Rev A6 left-to-right pad order (top view, mouth facing -Y) and pad dimensions
    expect(contacts.map((p) => [p.number, p.x, p.widthMm, p.heightMm])).toEqual([
      ["B12", -2.75, 0.8, 1.2],
      ["B9", -1.52, 0.76, 1.2],
      ["A5", -0.5, 0.7, 1.2],
      ["B5", 0.5, 0.7, 1.2],
      ["A9", 1.52, 0.76, 1.2],
      ["A12", 2.75, 0.8, 1.2],
    ]);
    expect(new Set(contacts.map((p) => p.y)).size).toBe(1);

    // Exact Rev A6 shell stakes: 8.64 mm X span, 3.80 mm Y row spacing, 1.10x1.70 pad, 0.60x1.20 slot
    const stakeXs = [...new Set(stakes.map((p) => p.x))].toSorted((a, b) => a - b);
    const stakeYs = [...new Set(stakes.map((p) => p.y))].toSorted((a, b) => a - b);
    expect(stakeXs).toEqual([-4.32, 4.32]);
    expect(stakeYs).toHaveLength(2);
    expect(stakeYs[1]! - stakeYs[0]!).toBeCloseTo(3.8, 6);
    for (const stake of stakes) {
      expect(stake).toMatchObject({
        number: "S1",
        shape: "oval",
        widthMm: 1.1,
        heightMm: 1.7,
        drillMm: 0.6,
        slotLengthMm: 1.2,
      });
    }

    // Contact pad top edge sits 0.68 mm behind rear stake centerline; front stake sits 2.60 mm behind mouth
    const contactTopY = contacts[0]!.y + contacts[0]!.heightMm / 2;
    expect(contactTopY - stakeYs[1]!).toBeCloseTo(0.68, 6);
    const shell = fp.model3d.detailed.find((s) => s.name === "shell-mid");
    expect(shell).toBeDefined();
    const shellBounds = primitiveBounds(shell!);
    expect(stakeYs[0]! - shellBounds.minY).toBeCloseTo(2.6, 6);
    expect(shellBounds.maxY - shellBounds.minY).toBeCloseTo(6.8, 6);
    expect(fp.model3d.bodyHeightMm).toBeCloseTo(3.16, 6);

    // Passes DRC with zero mask-sliver/clearance/annular-ring errors and single copper/mask per land
    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "GND", name: "GND", netClass: "power" },
      { id: "VBUS", name: "VBUS", netClass: "power" },
      { id: "CC1", name: "CC1", netClass: "signal" },
      { id: "CC2", name: "CC2", netClass: "signal" },
    );
    const { component } = createDeviceComponent(doc, "gct-usb4125-gf-a", {
      at: { x: 25, y: 20 },
      pinNets: {
        B12: "GND",
        B9: "VBUS",
        A5: "CC1",
        B5: "CC2",
        A9: "VBUS",
        A12: "GND",
        S1: "GND",
      },
    });
    const placed = applyBoardPatch(doc, {
      baseRevision: doc.revision,
      ops: [
        { op: "upsert-footprint", footprint: fp },
        { op: "add-component", component },
      ],
    });
    expect(placed.ok).toBe(true);
    if (placed.ok) {
      expect(checkBoardPinCoverage(placed.document).missingRequired).toEqual([]);
      expect(checkBoardPinCoverage(placed.document).unknownFunctions).toEqual([]);
      const drc = runDrc(placed.document);
      expect(drc.violations.filter((v) => v.code !== "unconnected")).toEqual([]);
      const gerbers = emitGerberLayers(placed.document);
      const topCu = parseGerber(Object.entries(gerbers).find(([k]) => k.endsWith(".GTL"))![1]);
      const topMask = parseGerber(Object.entries(gerbers).find(([k]) => k.endsWith(".GTS"))![1]);
      expect(topCu.flashes).toHaveLength(10);
      expect(topMask.flashes).toHaveLength(10);
    }
  });

  test("TP4057 SOT-23-6 land geometry and counterclockwise pin orientation are usable and pass DRC", () => {
    const fp = generateDeviceFootprint("toppwr-tp4057-42-sot236");
    expect(fp.pads.map((p) => p.number)).toEqual(["1", "2", "3", "4", "5", "6"]);
    const byPin = new Map(fp.pads.map((p) => [p.number, p]));
    const p1 = byPin.get("1")!;
    const p2 = byPin.get("2")!;
    const p3 = byPin.get("3")!;
    const p4 = byPin.get("4")!;
    const p5 = byPin.get("5")!;
    const p6 = byPin.get("6")!;

    // Counterclockwise JEDEC/datasheet order: 1-2-3 down left side, 4-5-6 up right side, 0.95 mm pitch
    expect(p1.x).toBeLessThan(0);
    expect(p1.x).toBe(p2.x);
    expect(p2.x).toBe(p3.x);
    expect(p4.x).toBeGreaterThan(0);
    expect(p4.x).toBe(p5.x);
    expect(p5.x).toBe(p6.x);
    expect(p1.y - p2.y).toBeCloseTo(0.95, 6);
    expect(p2.y - p3.y).toBeCloseTo(0.95, 6);
    expect(p5.y - p4.y).toBeCloseTo(0.95, 6);
    expect(p6.y - p5.y).toBeCloseTo(0.95, 6);
    expect(fp.pin1Pos).toEqual({ x: p1.x, y: p1.y });

    // Toe span exceeds datasheet E1 max (2.95 mm) and heel gap fits inside E1 min - 2*L max (1.45 mm)
    const toeSpan = p6.x + p6.widthMm / 2 - (p1.x - p1.widthMm / 2);
    const heelGap = p6.x - p6.widthMm / 2 - (p1.x + p1.widthMm / 2);
    expect(toeSpan).toBeGreaterThan(2.95);
    expect(heelGap).toBeLessThan(1.45);
    expect(p1.heightMm).toBeGreaterThan(0.5);

    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "GND", name: "GND", netClass: "power" },
      { id: "VBUS", name: "VBUS", netClass: "power" },
      { id: "VBAT", name: "VBAT", netClass: "power" },
      { id: "PROG", name: "PROG", netClass: "signal" },
      { id: "CHRG", name: "CHRG", netClass: "signal" },
      { id: "STDBY", name: "STDBY", netClass: "signal" },
    );

    const { footprint, component } = createDeviceComponent(doc, "toppwr-tp4057-42-sot236", {
      at: { x: 20, y: 20 },
    });
    doc.footprints[footprint.id] = footprint;
    doc.components.push(component);

    expect(runDrc(doc).violations).toEqual([]);
    expect(computeConnectivity(doc).unroutedCount).toBe(0);

    const unwired = checkBoardPinCoverage(doc);
    expect(unwired.missingRequired.map((e) => e.pinNumber)).toEqual(["2", "3", "4", "6"]);
    expect(unwired.unassignedOptional.map((e) => e.pinNumber)).toEqual(["1", "5"]);
    expect(unwired.unknownFunctions).toEqual([]);

    component.pinNets = { 2: "GND", 3: "VBAT", 4: "VBUS", 6: "PROG" };
    const minimal = checkBoardPinCoverage(doc);
    expect(minimal.missingRequired).toEqual([]);
    expect(minimal.unassignedOptional.map((e) => e.pinNumber)).toEqual(["1", "5"]);
    expect(minimal.unknownFunctions).toEqual([]);

    const genericFp = generateFootprint("sot", { package: "SOT-23-6" });
    doc.footprints[genericFp.id] = genericFp;
    doc.components.push({
      id: "u-generic",
      ref: "U2",
      value: "TP4057",
      footprintId: genericFp.id,
      x: 35,
      y: 20,
      rotDeg: 0,
      side: "top",
      mount: "smd",
      locked: false,
      dnp: false,
      pinNets: { 1: "CHRG", 2: "GND", 3: "VBAT", 4: "VBUS", 5: "STDBY", 6: "PROG" },
    });

    const withGeneric = checkBoardPinCoverage(doc);
    expect(withGeneric.unknownFunctions.filter((e) => e.ref === "U2")).toHaveLength(6);

    const wrongFp = generateFootprint("sot", { package: "SOT-23-5" });
    doc.footprints[wrongFp.id] = wrongFp;
    doc.components.push({
      id: "u-mismatch",
      ref: "U3",
      value: "TP4057",
      footprintId: wrongFp.id,
      deviceId: "toppwr-tp4057-42-sot236",
      x: 45,
      y: 20,
      rotDeg: 0,
      side: "top",
      mount: "smd",
      locked: false,
      dnp: false,
      pinNets: { 2: "GND", 3: "VBAT", 4: "VBUS" },
    });
    const mismatched = checkBoardPinCoverage(doc);
    expect(mismatched.unknownFunctions.some((e) => e.ref === "U3" && e.pinNumber === "6")).toBe(
      true,
    );
    expect(mismatched.missingRequired.some((e) => e.ref === "U3" && e.pinNumber === "6")).toBe(
      true,
    );
  });

  test("generic USB-C 6P shared lands preserve logical aliases across Pan validation, NetlistPanel, DRC, Gerber, and pinRouting", () => {
    const fp = generateFootprint("usb-c", { pins: "6" });
    const contacts = fp.pads.filter((p) => /^[AB]?\d+$/.test(p.number));
    expect(contacts).toHaveLength(6);
    expect(contacts.flatMap(padPinNumbers)).toEqual([
      "A12",
      "B1",
      "A9",
      "B4",
      "A5",
      "B5",
      "B9",
      "A4",
      "B12",
      "A1",
    ]);

    const doc = createEmptyBoard();
    doc.nets.push(
      { id: "GND", name: "GND", netClass: "power" },
      { id: "VBUS", name: "VBUS", netClass: "power" },
      { id: "CC1", name: "CC1", netClass: "signal" },
      { id: "CC2", name: "CC2", netClass: "signal" },
    );
    const component = {
      id: "j1-generic",
      ref: "J1",
      value: "USB-C-6P",
      footprintId: fp.id,
      x: 25,
      y: 20,
      rotDeg: 0,
      side: "top" as const,
      mount: fp.mount,
      locked: false,
      dnp: false,
      pinNets: {
        A12: "GND",
        B1: "GND",
        A9: "VBUS",
        A5: "CC1",
        B5: "CC2",
        B9: "VBUS",
        B12: "GND",
      },
    };
    const placed = applyBoardPatch(doc, {
      baseRevision: doc.revision,
      ops: [
        { op: "upsert-footprint", footprint: fp },
        { op: "add-component", component },
      ],
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) {
      return;
    }

    const board = placed.document;

    // Pan validatePinNets accepts secondary aliases and rejects conflicting shared-land nets
    expect(() => validatePinNets(board, fp, { B1: "GND", B4: "VBUS" })).not.toThrow();
    expect(() => validatePinNets(board, fp, { A12: "GND", B1: "VBUS" })).toThrow(/conflict/i);
    expect(() => validatePinNets(board, fp, { Z9: "GND" })).toThrow(/Unknown pin/);

    const reassigned = sharedPinNetPatch(board.components[0]!, fp, "B1", "VBUS");
    expect(reassigned["A12"]).toBe("VBUS");
    expect(reassigned["B1"]).toBe("VBUS");
    const cleared = sharedPinNetPatch(board.components[0]!, fp, "B1", "");
    expect(cleared["A12"]).toBeUndefined();
    expect(cleared["B1"]).toBeUndefined();

    const saved = studio.getState();
    studio.update({
      project: { ...saved.project, document: board },
      selection: [component.id],
    });
    const html = renderToStaticMarkup(createElement(NetlistPanel));
    studio.update(saved);
    expect(html).toContain("Pin A12");
    expect(html).toContain("Pin B1");

    const drc = runDrc(board);
    expect(drc.violations.filter((v) => v.code === "mask-sliver")).toEqual([]);
    expect(drc.violations.filter((v) => v.code === "clearance")).toEqual([]);

    const gerbers = emitGerberLayers(board);
    const topCu = parseGerber(Object.entries(gerbers).find(([k]) => k.endsWith(".GTL"))![1]);
    const topMask = parseGerber(Object.entries(gerbers).find(([k]) => k.endsWith(".GTS"))![1]);
    expect(topCu.padCount).toBe(10);
    expect(topCu.flashes).toHaveLength(10);
    expect(new Set(topCu.flashes.map((f) => `${f.x},${f.y}`)).size).toBe(10);
    expect(topMask.flashes).toHaveLength(12);
    expect(new Set(topMask.flashes.map((f) => `${f.x},${f.y}`)).size).toBe(12);

    const routing = pinRouting(board).get(component.id);
    expect(routing?.get("A12")).toBe("Unrouted");
    expect(routing?.get("B1")).toBe("Unrouted");
    expect(routing?.get("A5")).toBe("Single pin");
    expect([...(routing?.values() ?? [])]).not.toContain("Connected");

    const conflictPinNets = { ...component.pinNets, B1: "VBUS" };
    expect(findPadNetConflicts(fp, conflictPinNets)).toHaveLength(1);
    expect(validateComponentPinNets(board, fp, conflictPinNets)[0]?.code).toBe(
      "shared-pad-net-conflict",
    );

    const rejected = applyBoardPatch(board, {
      baseRevision: board.revision,
      ops: [{ op: "update-component", id: component.id, patch: { pinNets: conflictPinNets } }],
    });
    expect(rejected).toMatchObject({ ok: false, code: "validation" });

    const serialized = JSON.parse(serializeBoardDocument(board)) as ReturnType<
      typeof createEmptyBoard
    >;
    serialized.components[0]!.pinNets["B1"] = "VBUS";
    expect(parseBoardDocument(serialized).ok).toBe(false);
    expect(runDrc(serialized).violations.map((v) => v.code)).toContain("shared-pad-net-conflict");
  });
});

test.each([
  ["CSV", "ref,pin,net\nJ1,B1,AGND\nJ1,A4,VBUS", "ref,pin,net\nJ1,A12,GND\nJ1,B1,AGND"],
  [
    "KiCad",
    "(export (nets (net (name AGND) (node (ref J1) (pin A12))) (net (name VBUS) (node (ref J1) (pin B9)))))",
    "(nets (net (name GND) (node (ref J1) (pin B1))) (net (name AGND) (node (ref J1) (pin A12))))",
  ],
])("%s import reconciles each shared land and rejects conflicting rows", (_, text, conflict) => {
  const doc = createEmptyBoard();
  const fp = generateFootprint("usb-c", { pins: "6" });
  doc.footprints[fp.id] = fp;
  doc.nets = ["GND", "AGND", "VBUS", "CC1"].map((id) => ({ id, name: id, netClass: "signal" }));
  doc.components.push(
    createComponent(doc, fp, {
      prefix: "J",
      pinNets: { A12: "GND", B1: "GND", B9: "VBUS", A5: "CC1" },
    }),
  );
  const ops = importNetlistOps(doc, text);
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) throw new Error(result.error);
  expect(result.document.components[0]?.pinNets).toEqual({
    A12: "AGND",
    B1: "AGND",
    A4: "VBUS",
    B9: "VBUS",
    A5: "CC1",
  });
  expect(() => importNetlistOps(doc, conflict)).toThrow(/conflict/i);
});

const shortJack = "gct-usb4125-gf-a";
const longJack = "gct-usb4125-gf-a-0190";

function deviceDraft(document = createEmptyBoard()) {
  const drafts = createDesignDraftManager();
  const project = { projectDir: null, document, dirty: false, readOnly: false };
  const started = drafts.beginDraft({ project, sessionId: "parts", turnId: "test" });
  if (!started.ok) {
    throw new Error(started.error);
  }
  return { drafts, tools: createPcbTools(drafts), stamp: { draftId: started.draftId, version: 0 } };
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

const tiLogicCodes = [
  ["SN74HC00D", "SN74HC00DR"],
  ["SN74HC04D", "SN74HC04DR"],
  ["SN74HC08D", "SN74HC08DR"],
  ["SN74HC14D", "SN74HC14DR"],
  ["SN74HC164D", "SN74HC164DR"],
  ["SN74HC138D", "SN74HC138DR"],
  ["SN74HC165D", "SN74HC165DR"],
  ["SN74HC595D", "SN74HC595DR"],
] as const;

async function inspectTiCode(tools: ReturnType<typeof createPcbTools>, mpn: string) {
  const { parts } = await invoke(tools, "search_parts", { query: mpn.toLowerCase(), limit: 1 });
  const partId = `ti-${mpn.toLowerCase()}`;
  expect(parts[0]).toMatchObject({ partId, fixedMpn: mpn, sourcing: { mpn } });
  const part = await invoke(tools, "inspect_part", { partId });
  expect(part).toMatchObject({ fixedMpn: mpn, device: { source: { mpn } } });
  return part;
}

for (const [historical, reel] of tiLogicCodes) {
  test(`MCP prefers ${reel} and places it alongside ${historical} with shared lands`, async () => {
    const { tools, drafts, stamp } = deviceDraft();
    const { parts } = await invoke(tools, "search_parts", { query: historical.slice(0, -1) });
    expect(parts[0]?.fixedMpn).toBe(reel);
    const active = await inspectTiCode(tools, reel);
    const original = await inspectTiCode(tools, historical);
    expect(active.device.source.limitations.join(" ")).toMatch(/\bactive\b/i);
    expect(original.device.source.limitations.join(" ")).toMatch(/obsolete|historical/i);
    expect(active.device.pins).toEqual(original.device.pins);
    expect(active.footprintId).toBe(original.footprintId);
    const components = [active, original].map(({ partId }, i) => ({
      partId,
      at: { x: 15 + i * 20, y: 20 },
    }));
    await invoke(tools, "place_components", { ...stamp, components });
    const doc = drafts.getSnapshot()!.document;
    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(doc)));
    if (!parsed.ok || parsed.readOnly) {
      throw new Error("TI pair did not reopen");
    }
    expect(parsed.document.components).toMatchObject(
      [reel, historical].map((mpn) => ({
        deviceId: `ti-${mpn.toLowerCase()}`,
        footprintId: original.footprintId,
        value: mpn,
        sourcing: { manufacturer: "Texas Instruments", mpn },
      })),
    );
    expect(runDrc(parsed.document).violations).toEqual([]);
  });
}

test("MCP inspects and places narrow SN74HC595D and rejects package and MPN swaps", async () => {
  const { tools, stamp } = deviceDraft();
  const { parts } = await invoke(tools, "search_parts", { query: "595 shift register" });
  const partId = "ti-sn74hc595d";
  expect(parts[0]).toMatchObject({ fixedMpn: "SN74HC595DR", mapping: "verified" });
  expect(parts).toContainEqual(
    expect.objectContaining({ partId, fixedMpn: "SN74HC595D", mapping: "verified" }),
  );
  const inspected = await invoke(tools, "inspect_part", { partId });
  expect(inspected.parameters).toMatchObject([{ key: "density" }]);
  expect(inspected.device.pins[8]).toMatchObject({
    name: "QH'",
    landNumber: "9",
    direction: "output",
    requirement: "optional",
  });
  expect(inspected.device.pins[12]).toMatchObject({
    name: "OE",
    direction: "input",
    function: expect.stringContaining("Active-low"),
  });
  for (const [component, code] of [
    [{ partId, params: { bodyWidth: 7.5 } }, "invalid_params"],
    [{ partId, value: "SN74HC165D" }, "sourcing_mismatch"],
    [{ partId, value: "SN74HC595DR" }, "sourcing_mismatch"],
    [{ partId: "ti-sn74hc595dr", value: "SN74HC595D" }, "sourcing_mismatch"],
  ] as const) {
    const request = { ...stamp, components: [component] };
    const rejected = await invoke(tools, "place_components", request, true);
    expect(rejected).toMatchObject({ applied: 0, version: 0, errors: [{ code }] });
  }
  const placed = await invoke(tools, "place_components", {
    ...stamp,
    components: [{ partId, value: "Display driver" }],
  });
  expect(placed.components[0]).toMatchObject({
    partId,
    footprintId: inspected.footprintId,
    value: "Display driver",
    sourcing: { mpn: "SN74HC595D" },
  });
  expect(placed.components[0].pads[8]).toMatchObject({ number: "9", pinNumbers: ["9"] });
});

test("USB4125 ordering codes select distinct sourcing and the same drawing land pattern", async () => {
  const { tools, stamp } = deviceDraft();
  const query = "USB4125-GF-A-0190";
  const { parts } = await invoke(tools, "search_parts", { query });
  expect(parts[0]).toMatchObject({
    partId: longJack,
    fixedMpn: query,
    sourcing: { mpn: query },
    source: {
      kind: "datasheet",
      mpn: query,
      revision: "A6",
      url: "https://gct.co/files/drawings/usb4125.pdf",
    },
  });
  const a = await invoke(tools, "inspect_part", { partId: shortJack });
  const b = await invoke(tools, "inspect_part", { partId: longJack });
  expect(a.fixedMpn).toBe("USB4125-GF-A");
  expect(a.device.description).toContain("1.00 mm");
  expect(b.device.description).toContain("1.90 mm");
  expect(b.pads).toEqual(a.pads);
  const placed = await invoke(tools, "place_components", {
    ...stamp,
    components: [
      { partId: shortJack, value: "USB-C 5V input" },
      { partId: longJack },
      { partId: "toppwr-tp4057-42-sot236", value: "TP4057-42" },
      { partId: "chip-resistor", value: "10k 1%" },
    ],
  });
  expect(placed.components).toMatchObject([
    { value: "USB-C 5V input", sourcing: { mpn: "USB4125-GF-A" } },
    { value: query, sourcing: { mpn: query } },
    { value: "TP4057-42", sourcing: { mpn: "TP4057-42-SOT236" } },
    { value: "10k 1%" },
  ]);
});

test("a conflicting order code rejects the entire placement with a usable part ID", async () => {
  const { tools, stamp } = deviceDraft();
  const value = "USB4125-GF-A-0190";
  const components = [{ partId: "test-pad" }, { partId: shortJack, value }];
  const rejected = await invoke(tools, "place_components", { ...stamp, components }, true);
  expect(rejected).toMatchObject({
    applied: 0,
    version: 0,
    errors: [
      {
        op: 1,
        path: "value",
        code: "sourcing_mismatch",
        value,
        hint: expect.stringContaining(longJack),
      },
    ],
  });
  expect((await invoke(tools, "inspect_board", {})).components).toEqual([]);
  const reverse = await invoke(
    tools,
    "place_components",
    {
      ...stamp,
      components: [{ partId: longJack, value: "GCT usb4125-gf-a (input)" }],
    },
    true,
  );
  expect(reverse.errors[0].hint).toContain("USB4125-GF-A-0190");
  const fixed = await invoke(tools, "place_components", {
    ...stamp,
    components: [{ partId: longJack, value: "GCT usb4125-gf-a-0190 (input)" }],
  });
  expect(fixed.components[0].sourcing.mpn).toBe(value);
});

test("existing value and sourcing conflicts block DRC and submission on a fully routed board", async () => {
  const base = deviceDraft();
  await driveTp4057Charger(base.tools);
  const board = structuredClone(base.drafts.getReview()!.proposal.previewDoc);
  const jack = board.components.find((c) => c.ref === "J1")!;
  const ic = board.components.find((c) => c.ref === "U1")!;
  jack.value = "USB4125-GF-A-0190";
  ic.sourcing!.mpn = "OTHER-IC";
  board.components.find((c) => c.ref === "R1")!.sourcing = { mpn: "RC0603FR-075K1L" };
  const { tools, stamp, drafts } = deviceDraft(board);
  const update = await invoke(tools, "add_labels", {
    ...stamp,
    labels: [{ text: "REV B", at: { x: 52, y: 32 }, side: "top", fontSizeMm: 1 }],
  });
  const current = { ...stamp, version: update.version };
  const checks = await invoke(tools, "validate_board", current);
  expect(checks.drc.errors).toBe(2);
  expect(checks.connectivity.airwires).toEqual([]);
  const review = await invoke(tools, "submit_proposal", current);
  expect(review.completion).toBe("incomplete");
  expect(checks.blockers[1].message).toContain("OTHER-IC");
  expect(review.blockers).toEqual(checks.blockers);
  expect(drafts.getReview()?.blockers).toEqual(checks.blockers);
  expect(checks.blockers).toMatchObject([
    { code: "sourcing_mismatch", itemIds: [jack.id], message: expect.stringContaining(longJack) },
    {
      code: "sourcing_mismatch",
      itemIds: [ic.id],
      message: expect.stringContaining("TP4057-42-SOT236"),
    },
  ]);
});

test("sourcing validation rejects contradictory defaultValue aliases and slash-containing MPNs while preserving free text and shared aliases", async () => {
  const { tools, stamp } = deviceDraft();
  for (const [partId, value, expectedHint] of [
    ["onsemi-2n3906ta", "2N3904", "onsemi-2n3904ta"],
    ["onsemi-mmbt3904lt1g", "MMBT3906", "onsemi-mmbt3906lt1g"],
    ["onsemi-1n4007g", "1N5819", "onsemi-1n5819g"],
    ["mdd-ss34", "SS14-M3/IA", "vishay-ss14-m3-ia"],
    ["mdd-ss34", "Vishay SS14-M3/IA (D1)", "vishay-ss14-m3-ia"],
    ["mdd-ss34", "D1/SS14-M3/IA", "vishay-ss14-m3-ia"],
    ["onsemi-2n3906ta", "NPN/2N3904", "onsemi-2n3904ta"],
  ] as const) {
    const rejected = await invoke(
      tools,
      "place_components",
      { ...stamp, components: [{ partId, value }] },
      true,
    );
    expect(rejected.errors[0], `${partId}:${value}`).toMatchObject({
      code: "sourcing_mismatch",
      path: "value",
      value,
      hint: expect.stringContaining(expectedHint),
    });
  }

  const placed = await invoke(tools, "place_components", {
    ...stamp,
    components: [
      { partId: "onsemi-2n3904ta", value: "2N3904/NPN switch" },
      { partId: "vishay-ss14-m3-ia", value: "D1/SS14-M3/IA input" },
      { partId: "mdd-ss34", value: "40V/3A Schottky" },
      { partId: "ti-sn74hc595d", value: "LED driver" },
      { partId: "led-0603-k1", value: "2N3904 status" },
      { partId: "chip-resistor", value: "10k 1%" },
    ],
  });
  expect(placed.components).toHaveLength(6);

  const base2n3904 = getDevice("onsemi-2n3904ta")!;
  if (base2n3904.source.kind !== "datasheet") {
    throw new Error("Expected datasheet source on onsemi-2n3904ta");
  }
  const straightLead = {
    ...base2n3904,
    id: "onsemi-2n3904bu",
    source: { ...base2n3904.source, mpn: "2N3904BU" },
    sourcing: { ...base2n3904.sourcing, mpn: "2N3904BU" },
  };
  const sharedCatalog = [...listDevices(), straightLead];
  const board = createEmptyBoard();
  const { component: qTa } = createDeviceComponent(board, "onsemi-2n3904ta");
  const { component: qPnp } = createDeviceComponent(board, "onsemi-2n3906ta");
  expect(deviceSourcingIssue({ ...qTa, value: "2N3904" }, sharedCatalog)).toBeUndefined();
  expect(deviceSourcingIssue({ ...qPnp, value: "2N3904" }, sharedCatalog)).toBeUndefined();
  expect(deviceSourcingIssue({ ...qTa, value: "2N3904BU" }, sharedCatalog)).toMatchObject({
    code: "sourcing_mismatch",
    field: "value",
    message: expect.stringContaining("onsemi-2n3904bu"),
  });
  expect(deviceSourcingIssue({ ...qTa, value: "2N3906" }, sharedCatalog)).toMatchObject({
    code: "sourcing_mismatch",
    field: "value",
    message: expect.stringContaining("onsemi-2n3906ta"),
  });
  expect(
    deviceSourcingIssue({ ...qTa, sourcing: { ...qTa.sourcing, mpn: "2N3904" } })?.message,
  ).not.toContain("Select partId onsemi-2n3904ta");
});

test("board edits reject contradictory device identity and allow correcting a loaded mismatch", () => {
  const doc = createEmptyBoard();
  const { component, footprint } = createDeviceComponent(doc, "ti-sn74hc595dr");
  doc.footprints[footprint.id] = footprint;
  const conflict = { ...component, value: "SN74HC164DR" };
  const invalid = applyBoardPatch(doc, {
    baseRevision: doc.revision,
    ops: [{ op: "add-component", component: conflict }],
  });
  expect(invalid).toMatchObject({
    ok: false,
    code: "validation",
    error: expect.stringContaining("SN74HC164DR"),
  });
  doc.components = [conflict];
  expect(runDrc(doc).violations).toContainEqual(
    expect.objectContaining({
      severity: "error",
      code: "sourcing_mismatch",
      itemIds: [component.id],
    }),
  );
  const correction = applyBoardPatch(doc, {
    baseRevision: doc.revision,
    ops: [{ op: "update-component", id: component.id, patch: { value: "LED driver" } }],
  });
  if (!correction.ok) throw new Error(correction.error);
  expect(runDrc(correction.document).errors).toBe(0);
});
