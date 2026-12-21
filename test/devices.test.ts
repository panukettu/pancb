import { describe, expect, test } from "bun:test";

import { runDrc } from "../src/shared/drc/index.ts";
import { emitGerberLayers, parseGerber } from "../src/shared/export/index.ts";
import {
  checkBoardPinCoverage,
  findPadNetConflicts,
  generateDeviceFootprint,
  generateFootprint,
  getDevice,
  listDevices,
  padPinNumbers,
  searchDevices,
  validateComponentPinNets,
} from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createDeviceComponent,
  createEmptyBoard,
  parseBoardDocument,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { pinRouting } from "../src/shared/pin-routing.ts";
import { computeConnectivity } from "../src/shared/routing/index.ts";

describe("verified devices and pin coverage", () => {
  test("catalog exposes independently verified TP4057 and USB-C devices with sources and limitations", () => {
    const devices = listDevices();
    expect(devices.map((d) => d.id)).toEqual(
      expect.arrayContaining(["toppwr-tp4057-42-sot236", "gct-usb4125-gf-a", "gct-usb4110-gf-a"]),
    );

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
    expect(usbc6?.pins.find((p) => p.number === "A5")).toMatchObject({
      name: "CC1",
      landNumber: "A5",
      requirement: "required",
    });
    expect(usbc6?.pins.find((p) => p.number === "B1")).toMatchObject({
      name: "GND",
      landNumber: "A12",
      requirement: "required",
    });

    const usbc16 = getDevice("gct-usb4110-gf-a");
    expect(usbc16?.source).toMatchObject({
      manufacturer: "Global Connector Technology, Ltd (GCT)",
      mpn: "USB4110-GF-A",
      revision: "B4",
      url: "https://gct.co/files/drawings/usb4110.pdf",
    });
    expect(
      generateDeviceFootprint("gct-usb4110-gf-a").pads.filter((p) => /^[AB]?\d+$/.test(p.number)),
    ).toHaveLength(12);

    expect(searchDevices("TP4057")[0]?.device.id).toBe("toppwr-tp4057-42-sot236");
    expect(searchDevices("usb-c 6-pin")[0]?.device.id).toBe("gct-usb4125-gf-a");
    expect(searchDevices("")).toHaveLength(devices.length);
  });

  test("required pin checking catches unassigned required pins and flags unverified packages even when wired", () => {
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

  test("USB-C 6P shared lands preserve logical pins, emit one land/mask shape, reject net conflicts and avoid false connected status", () => {
    const fp = generateDeviceFootprint("gct-usb4125-gf-a");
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
    const { component } = createDeviceComponent(doc, "gct-usb4125-gf-a", {
      at: { x: 25, y: 20 },
      pinNets: {
        A12: "GND",
        B1: "GND",
        A9: "VBUS",
        A5: "CC1",
        B5: "CC2",
        B9: "VBUS",
        B12: "GND",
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
    if (!placed.ok) {
      return;
    }

    const board = placed.document;
    expect(checkBoardPinCoverage(board).missingRequired).toEqual([]);
    expect(checkBoardPinCoverage(board).unknownFunctions).toEqual([]);

    const drc = runDrc(board);
    expect(drc.violations.filter((v) => v.code === "mask-sliver")).toEqual([]);
    expect(drc.violations.filter((v) => v.code === "clearance")).toEqual([]);

    const gerbers = emitGerberLayers(board);
    const topCuFile = Object.entries(gerbers).find(([name]) => name.endsWith(".GTL"))?.[1];
    const topMaskFile = Object.entries(gerbers).find(([name]) => name.endsWith(".GTS"))?.[1];
    expect(topCuFile).toBeDefined();
    expect(topMaskFile).toBeDefined();
    const topCu = parseGerber(topCuFile!);
    const topMask = parseGerber(topMaskFile!);
    expect(topCu.padCount).toBe(10);
    expect(topCu.flashes).toHaveLength(10);
    expect(new Set(topCu.flashes.map((f) => `${f.x},${f.y}`)).size).toBe(10);
    // 6 contact lands + 4 shield legs + 2 NPTH alignment pegs with mask openings
    expect(topMask.flashes).toHaveLength(12);
    expect(new Set(topMask.flashes.map((f) => `${f.x},${f.y}`)).size).toBe(12);

    const routing = pinRouting(board).get(component.id);
    expect(routing?.get("A12")).toBe("Unrouted");
    expect(routing?.get("B1")).toBe("Unrouted");
    expect(routing?.get("A5")).toBe("Single pin");
    expect([...(routing?.values() ?? [])]).not.toContain("Connected");

    // Secondary-only assignment on a shared land still resolves the land net and routes when bridged.
    const secondaryOnly = applyBoardPatch(board, {
      baseRevision: board.revision,
      ops: [
        {
          op: "update-component",
          id: component.id,
          patch: {
            pinNets: {
              B1: "GND",
              B4: "VBUS",
              A5: "CC1",
              B5: "CC2",
              A4: "VBUS",
              A1: "GND",
            },
          },
        },
        {
          op: "add-track",
          track: {
            id: "t-gnd",
            netId: "GND",
            layer: "F.Cu",
            widthMm: 0.3,
            kind: "line",
            start: { x: 22.5, y: 24.045 },
            end: { x: 27.5, y: 24.045 },
          },
        },
      ],
    });
    expect(secondaryOnly.ok).toBe(true);
    if (secondaryOnly.ok) {
      expect(checkBoardPinCoverage(secondaryOnly.document).missingRequired).toEqual([]);
      const routed = pinRouting(secondaryOnly.document).get(component.id);
      expect(routed?.get("A12")).toBe("Connected");
      expect(routed?.get("B1")).toBe("Connected");
      expect(routed?.get("B12")).toBe("Connected");
      expect(routed?.get("A1")).toBe("Connected");
      expect(routed?.get("A9")).toBe("Unrouted");
      expect(routed?.get("B4")).toBe("Unrouted");
    }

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
