import type {
  BoardDocument,
  ComponentInstance,
  DeviceDefinition,
  DevicePin,
  DeviceSearchHit,
  EmbeddedFootprint,
  Pad,
  PinCoverageEntry,
  PinCoverageReport,
  PinNetValidationIssue,
} from "../../types.ts";
import { generateFootprint } from "./catalog.ts";
import type { FootprintParams } from "./ipc7351.ts";
import {
  findPadNetConflicts,
  footprintPinNumbers,
  padMatchesPin,
  padPinNumbers,
  resolveLogicalPinNetId,
} from "./pads.ts";

const TP4057_42_SOT236: DeviceDefinition = {
  id: "toppwr-tp4057-42-sot236",
  name: "TP4057 500mA Li-Ion Battery Charger (SOT-23-6)",
  description: "500mA constant-current/constant-voltage linear single-cell 4.2V Li-Ion charger",
  category: "power-charger",
  refPrefix: "U",
  defaultValue: "TP4057",
  packageName: "SOT-23-6",
  footprintFamily: "sot",
  footprintParams: { package: "SOT-23-6" },
  keywords: [
    "tp4057",
    "tp4057-42-sot236",
    "charger",
    "li-ion",
    "lipo",
    "battery",
    "500ma",
    "sot-23-6",
    "sot23-6",
    "toppwr",
  ],
  pins: [
    {
      number: "1",
      name: "CHRG",
      function: "Open-drain charge status output (active low while charging)",
      direction: "open-drain",
      requirement: "optional",
      landNumber: "1",
    },
    {
      number: "2",
      name: "GND",
      function: "Ground terminal",
      direction: "ground",
      requirement: "required",
      landNumber: "2",
    },
    {
      number: "3",
      name: "BAT",
      function: "Battery connection and 4.2V float charge current output",
      direction: "power-out",
      requirement: "required",
      landNumber: "3",
    },
    {
      number: "4",
      name: "VCC",
      function: "Positive input supply voltage (4.0V-9V, bypass with >=10uF)",
      direction: "power-in",
      requirement: "required",
      landNumber: "4",
    },
    {
      number: "5",
      name: "STDBY",
      function: "Open-drain charge termination/standby status output (active low when terminated)",
      direction: "open-drain",
      requirement: "optional",
      landNumber: "5",
    },
    {
      number: "6",
      name: "PROG",
      function: "Charge current setting (RPROG to GND), monitor, and shutdown input",
      direction: "bidirectional",
      requirement: "required",
      landNumber: "6",
      notes: "Floating PROG pulls high internally to 2.7V and shuts down charging.",
    },
  ],
  source: {
    manufacturer: "NanJing Top Power ASIC Corp.",
    mpn: "TP4057-42-SOT236",
    document: "TP4057 (500mA Linear Li-Ion Battery Charger) Datasheet",
    revision: "REV_2.2",
    url: "https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf",
    verifiedAt: "2026-12-21",
    limitations: [
      "Verified specifically for NanJing Top Power ASIC Corp. TP4057-42-SOT236 (4.2V float, marking 57bM, SOT-23-6L, REV_2.2); other TP4057 vendors, voltage options, or packages are not verified by this entry.",
      "Mapped onto the generic IPC-7351B SOT-23-6 land pattern (height 1.45 mm vs datasheet A max 1.250 mm; span 2.6-3.0 mm vs datasheet E1 2.65-2.95 mm); confirm mechanical land geometry before production.",
      "Datasheet page 4 contains an erratum in the STDBY text; pages 2, 3, 5, 7, and 9 confirm STDBY pulls low on charge termination/standby.",
    ],
  },
  sourcing: {
    manufacturer: "NanJing Top Power ASIC Corp.",
    mpn: "TP4057-42-SOT236",
    description: "500mA single-cell 4.2V Li-Ion linear battery charger, SOT-23-6",
  },
};

const GCT_USB4125_GF_A: DeviceDefinition = {
  id: "gct-usb4125-gf-a",
  name: "GCT USB4125-GF-A 6-Contact USB-C Power Receptacle",
  description: "Horizontal hybrid SMT 6-contact USB Type-C receptacle for power charging only",
  category: "connector-usb",
  refPrefix: "J",
  defaultValue: "USB4125-GF-A",
  packageName: "USB-C-6P",
  footprintFamily: "usb-c",
  footprintParams: { pins: "6", mount: "hybrid", profile: "standard" },
  keywords: [
    "usb-c",
    "type-c",
    "usb4125",
    "usb4125-gf-a",
    "gct",
    "6p",
    "6-pin",
    "6-contact",
    "power",
    "charging",
    "receptacle",
  ],
  pins: [
    {
      number: "A12",
      name: "GND",
      function: "Ground return",
      direction: "ground",
      requirement: "required",
      landNumber: "A12",
    },
    {
      number: "B1",
      name: "GND",
      function: "Ground return (shared land with A12)",
      direction: "ground",
      requirement: "required",
      landNumber: "A12",
      notes: "Shared physical land on generic usb-c 6P footprint; USB4125 populates A12.",
    },
    {
      number: "A9",
      name: "VBUS",
      function: "USB bus power (3.00A max collectively with B9)",
      direction: "power-out",
      requirement: "required",
      landNumber: "A9",
    },
    {
      number: "B4",
      name: "VBUS",
      function: "USB bus power (shared land with A9)",
      direction: "power-out",
      requirement: "required",
      landNumber: "A9",
      notes: "Shared physical land on generic usb-c 6P footprint; USB4125 populates A9.",
    },
    {
      number: "A5",
      name: "CC1",
      function: "Configuration Channel 1 (5.1k Rd to GND for sink)",
      direction: "bidirectional",
      requirement: "required",
      landNumber: "A5",
    },
    {
      number: "B5",
      name: "CC2",
      function: "Configuration Channel 2 (5.1k Rd to GND for sink)",
      direction: "bidirectional",
      requirement: "required",
      landNumber: "B5",
    },
    {
      number: "B9",
      name: "VBUS",
      function: "USB bus power (3.00A max collectively with A9)",
      direction: "power-out",
      requirement: "required",
      landNumber: "B9",
    },
    {
      number: "A4",
      name: "VBUS",
      function: "USB bus power (shared land with B9)",
      direction: "power-out",
      requirement: "required",
      landNumber: "B9",
      notes: "Shared physical land on generic usb-c 6P footprint; USB4125 populates B9.",
    },
    {
      number: "B12",
      name: "GND",
      function: "Ground return",
      direction: "ground",
      requirement: "required",
      landNumber: "B12",
    },
    {
      number: "A1",
      name: "GND",
      function: "Ground return (shared land with B12)",
      direction: "ground",
      requirement: "required",
      landNumber: "B12",
      notes: "Shared physical land on generic usb-c 6P footprint; USB4125 populates B12.",
    },
    {
      number: "S1",
      name: "SHELL",
      function: "Metallic shield mounting stakes (datasheet pin table lists GND)",
      direction: "shield",
      requirement: "optional",
      landNumber: "S1",
    },
  ],
  source: {
    manufacturer: "Global Connector Technology, Ltd (GCT)",
    mpn: "USB4125-GF-A",
    document: "USB4125 Type C Receptacle, Horizontal, SMT, For Power Charging Only",
    revision: "A6",
    url: "https://gct.co/files/drawings/usb4125.pdf",
    verifiedAt: "2026-12-21",
    limitations: [
      "Electrical pin functions (A5=CC1, B5=CC2, A9/B9=VBUS, A12/B12=GND, SHELL=GND) verified from GCT USB4125 Rev A6 drawing (product page https://gct.co/product/usb4125).",
      "Mapped onto the generic parametric usb-c 6P hybrid footprint; mechanical dimensions differ from the GCT USB4125 recommended PCB layout (GCT uses single-sided B12/B9/A5/B5/A9/A12 pads at x=+/-2.75/+/-1.52/+/-0.50 mm, 3.80 mm stake row spacing, and no NPTH pegs, whereas generic usb-c 6P uses 1.0 mm contact pitch, shared outer aliases, 4.18 mm stake spacing, and two 0.65 mm NPTH pegs). Verify mechanical footprint against manufacturer drawing before fabrication.",
      "Power-only 6-contact receptacle without USB 2.0 (D+/D-) or SuperSpeed data lines; standalone power-sink use requires independent 5.1k Rd resistors on CC1 (A5) and CC2 (B5).",
    ],
  },
  sourcing: {
    manufacturer: "Global Connector Technology, Ltd (GCT)",
    mpn: "USB4125-GF-A",
    description: "6-contact horizontal hybrid SMT USB Type-C power-only receptacle",
  },
};

const GCT_USB4110_GF_A: DeviceDefinition = {
  id: "gct-usb4110-gf-a",
  name: "GCT USB4110-GF-A 16-Contact USB-C USB 2.0 Receptacle",
  description: "Top-mount SMT 16-contact USB Type-C receptacle for USB 2.0 and power",
  category: "connector-usb",
  refPrefix: "J",
  defaultValue: "USB4110-GF-A",
  packageName: "USB-C-16P",
  footprintFamily: "usb-c",
  footprintParams: { pins: "16", mount: "smd", profile: "standard" },
  keywords: [
    "usb-c",
    "type-c",
    "usb4110",
    "usb4110-gf-a",
    "gct",
    "16p",
    "16-pin",
    "usb2",
    "receptacle",
  ],
  pins: [
    {
      number: "A1",
      name: "GND",
      function: "Ground return",
      direction: "ground",
      requirement: "required",
      landNumber: "A1",
    },
    {
      number: "B12",
      name: "GND",
      function: "Ground return (shared land with A1)",
      direction: "ground",
      requirement: "required",
      landNumber: "A1",
    },
    {
      number: "A4",
      name: "VBUS",
      function: "USB bus power (5.00A max collectively)",
      direction: "power-out",
      requirement: "required",
      landNumber: "A4",
    },
    {
      number: "B9",
      name: "VBUS",
      function: "USB bus power (shared land with A4)",
      direction: "power-out",
      requirement: "required",
      landNumber: "A4",
    },
    {
      number: "B8",
      name: "SBU2",
      function: "Sideband Use 2",
      direction: "bidirectional",
      requirement: "optional",
      landNumber: "B8",
    },
    {
      number: "A5",
      name: "CC1",
      function: "Configuration Channel 1",
      direction: "bidirectional",
      requirement: "required",
      landNumber: "A5",
    },
    {
      number: "B7",
      name: "Dn2",
      function: "USB 2.0 Data Negative (side B)",
      direction: "bidirectional",
      requirement: "optional",
      landNumber: "B7",
    },
    {
      number: "A6",
      name: "Dp1",
      function: "USB 2.0 Data Positive (side A)",
      direction: "bidirectional",
      requirement: "optional",
      landNumber: "A6",
    },
    {
      number: "A7",
      name: "Dn1",
      function: "USB 2.0 Data Negative (side A)",
      direction: "bidirectional",
      requirement: "optional",
      landNumber: "A7",
    },
    {
      number: "B6",
      name: "Dp2",
      function: "USB 2.0 Data Positive (side B)",
      direction: "bidirectional",
      requirement: "optional",
      landNumber: "B6",
    },
    {
      number: "A8",
      name: "SBU1",
      function: "Sideband Use 1",
      direction: "bidirectional",
      requirement: "optional",
      landNumber: "A8",
    },
    {
      number: "B5",
      name: "CC2",
      function: "Configuration Channel 2",
      direction: "bidirectional",
      requirement: "required",
      landNumber: "B5",
    },
    {
      number: "B4",
      name: "VBUS",
      function: "USB bus power (5.00A max collectively)",
      direction: "power-out",
      requirement: "required",
      landNumber: "B4",
    },
    {
      number: "A9",
      name: "VBUS",
      function: "USB bus power (shared land with B4)",
      direction: "power-out",
      requirement: "required",
      landNumber: "B4",
    },
    {
      number: "B1",
      name: "GND",
      function: "Ground return",
      direction: "ground",
      requirement: "required",
      landNumber: "B1",
    },
    {
      number: "A12",
      name: "GND",
      function: "Ground return (shared land with B1)",
      direction: "ground",
      requirement: "required",
      landNumber: "B1",
    },
    {
      number: "S1",
      name: "SHELL",
      function: "Metallic shield pads (datasheet pin table lists GND)",
      direction: "shield",
      requirement: "optional",
      landNumber: "S1",
    },
  ],
  source: {
    manufacturer: "Global Connector Technology, Ltd (GCT)",
    mpn: "USB4110-GF-A",
    document: "USB4110 USB Type C Receptacle for USB 2.0, SMT Type, PCB Top Mount",
    revision: "B4",
    url: "https://gct.co/files/drawings/usb4110.pdf",
    verifiedAt: "2026-12-21",
    limitations: [
      "Electrical pin functions and shared land pairs (A1/B12, A4/B9, B4/A9, B1/A12) verified from GCT USB4110 Rev B4 drawing (product page https://gct.co/product/usb4110).",
      "Mapped onto the generic parametric usb-c 16P smd footprint; pad lengths (1.45 mm vs GCT 1.15 mm), outer contact centers (+/-3.25/+/-2.45 mm vs GCT +/-3.20/+/-2.40 mm), and shield pad geometry differ from the GCT USB4110 recommended PCB layout. Verify mechanical footprint against manufacturer drawing before fabrication.",
    ],
  },
  sourcing: {
    manufacturer: "Global Connector Technology, Ltd (GCT)",
    mpn: "USB4110-GF-A",
    description: "16-contact top-mount SMT USB Type-C USB 2.0 receptacle",
  },
};

const DEVICES: readonly DeviceDefinition[] = [TP4057_42_SOT236, GCT_USB4125_GF_A, GCT_USB4110_GF_A];

const DEVICES_BY_ID = new Map(DEVICES.map((device) => [device.id, device]));

export function listDevices(): readonly DeviceDefinition[] {
  return DEVICES;
}

export function getDevice(deviceId: string): DeviceDefinition | undefined {
  return DEVICES_BY_ID.get(deviceId);
}

function deviceSearchText(device: DeviceDefinition): string {
  return [
    device.id,
    device.name,
    device.description,
    device.category,
    device.packageName,
    device.footprintFamily,
    device.source.manufacturer,
    device.source.mpn,
    ...device.keywords,
    ...device.pins.map((pin) => pin.name),
  ]
    .join(" ")
    .toLowerCase();
}

function scoreDevice(device: DeviceDefinition, tokens: string[], phrase: string): number {
  if (tokens.length === 0) {
    return 1;
  }
  const text = deviceSearchText(device);
  if (!tokens.every((token) => text.includes(token))) {
    return 0;
  }
  if (
    device.id.toLowerCase() === phrase ||
    device.source.mpn.toLowerCase() === phrase ||
    device.defaultValue.toLowerCase() === phrase
  ) {
    return 3;
  }
  const exactToken = tokens.some(
    (token) =>
      device.keywords.includes(token) ||
      device.source.mpn.toLowerCase().includes(token) ||
      device.packageName.toLowerCase() === token,
  );
  return exactToken ? 2 : 1;
}

export function searchDevices(query: string): DeviceSearchHit[] {
  const phrase = query.trim().toLowerCase();
  const tokens = phrase.split(/\s+/).filter((token) => token.length > 0);
  return DEVICES.map((device) => ({ device, score: scoreDevice(device, tokens, phrase) }))
    .filter((hit) => hit.score > 0)
    .toSorted((a, b) => b.score - a.score);
}

export function generateDeviceFootprint(
  deviceId: string,
  paramOverrides: Partial<FootprintParams> = {},
): EmbeddedFootprint {
  const device = getDevice(deviceId);
  if (!device) {
    throw new Error(`Unknown device ${deviceId}`);
  }
  return generateFootprint(device.footprintFamily, {
    ...device.footprintParams,
    ...paramOverrides,
  });
}

function pinNetEntryIssue(
  footprint: EmbeddedFootprint,
  validPins: Set<string>,
  validNets: Set<string>,
  pinHint: string,
  pin: string,
  netId: string,
): PinNetValidationIssue | undefined {
  if (!validPins.has(pin)) {
    return {
      code: "unknown-pin",
      pin,
      netId,
      message: `Unknown pin ${pin} on ${footprint.name}`,
      hint: pinHint,
    };
  }
  if (!validNets.has(netId)) {
    return {
      code: "unknown-net",
      pin,
      netId,
      message: `Unknown net ${netId} for pin ${pin} on ${footprint.name}`,
    };
  }
  return undefined;
}

function conflictIssue(
  conflict: ReturnType<typeof findPadNetConflicts>[number],
): PinNetValidationIssue {
  const detail = Object.entries(conflict.assigned)
    .map(([pin, netId]) => `${pin}=${netId}`)
    .join(", ");
  return {
    code: "shared-pad-net-conflict",
    pin: conflict.padNumber,
    message: `Shared land ${conflict.padNumber} (${conflict.pinNumbers.join("/")}) has conflicting nets: ${detail}`,
    hint: `Assign a single net to shared pins ${conflict.pinNumbers.join(", ")}`,
  };
}

export function validateComponentPinNets(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  pinNets: ComponentInstance["pinNets"],
): PinNetValidationIssue[] {
  const validPins = new Set(footprintPinNumbers(footprint));
  const validNets = new Set(doc.nets.map((net) => net.id));
  const pinHint = `Available pins: ${[...validPins].join(", ")}`;
  const entryIssues = Object.entries(pinNets).flatMap(([pin, netId]) => {
    const issue = pinNetEntryIssue(footprint, validPins, validNets, pinHint, pin, netId);
    return issue ? [issue] : [];
  });
  return [...entryIssues, ...findPadNetConflicts(footprint, pinNets).map(conflictIssue)];
}

export interface ComponentPinCheckOptions {
  deviceId?: string;
}

export interface BoardPinCoverageOptions {
  deviceOverrides?: Record<string, string>;
}

function emptyReport(): PinCoverageReport {
  return {
    assigned: [],
    missingRequired: [],
    unassignedOptional: [],
    unassignedNoConnect: [],
    unassignedUnknown: [],
    unknownFunctions: [],
    conflicts: [],
  };
}

function addPadForPin(map: Map<string, Pad[]>, pin: string, pad: Pad): void {
  const list = map.get(pin);
  if (list) {
    list.push(pad);
    return;
  }
  map.set(pin, [pad]);
}

function footprintPinLandMap(footprint: EmbeddedFootprint): Map<string, Pad[]> {
  const map = new Map<string, Pad[]>();
  for (const pad of footprint.pads) {
    for (const pin of padPinNumbers(pad)) {
      addPadForPin(map, pin, pad);
    }
  }
  return map;
}

function recordKnownPin(
  report: PinCoverageReport,
  entry: PinCoverageEntry,
  requirement: DevicePin["requirement"],
): void {
  if (entry.netId) {
    report.assigned.push(entry);
    return;
  }
  if (requirement === "required") {
    report.missingRequired.push(entry);
  } else if (requirement === "optional") {
    report.unassignedOptional.push(entry);
  } else {
    report.unassignedNoConnect.push(entry);
  }
}

function recordUnknownPin(report: PinCoverageReport, entry: PinCoverageEntry): void {
  report.unknownFunctions.push(entry);
  if (entry.netId) {
    report.assigned.push(entry);
  } else {
    report.unassignedUnknown.push(entry);
  }
}

function appendMissingDevicePins(
  report: PinCoverageReport,
  component: ComponentInstance,
  device: DeviceDefinition,
  pinLands: Map<string, Pad[]>,
): void {
  for (const devicePin of device.pins.filter((pin) => !pinLands.has(pin.number))) {
    const entry: PinCoverageEntry = {
      componentId: component.id,
      ref: component.ref,
      pinNumber: devicePin.number,
      landNumber: devicePin.landNumber,
      deviceId: device.id,
      pinName: devicePin.name,
      requirement: devicePin.requirement,
    };
    report.unknownFunctions.push(entry);
    if (devicePin.requirement === "required") {
      report.missingRequired.push(entry);
    }
  }
}

interface PinCoverageContext {
  report: PinCoverageReport;
  component: ComponentInstance;
  footprint: EmbeddedFootprint;
  device?: DeviceDefinition;
  deviceId?: string;
  devicePins: Map<string, DevicePin>;
}

function hasValidPinMapping(
  ctx: PinCoverageContext,
  pads: Pad[],
  devicePin?: DevicePin,
): devicePin is DevicePin {
  return (
    ctx.device !== undefined &&
    devicePin !== undefined &&
    pads.some((pad) => padMatchesPin(pad, devicePin.landNumber))
  );
}

function basePinEntry(
  ctx: PinCoverageContext,
  pinNumber: string,
  pads: Pad[],
  netId?: string,
): PinCoverageEntry {
  return {
    componentId: ctx.component.id,
    ref: ctx.component.ref,
    pinNumber,
    landNumber: pads[0]?.number ?? pinNumber,
    deviceId: ctx.device?.id ?? ctx.deviceId,
    requirement: "unknown",
    netId,
  };
}

function recordFootprintPin(ctx: PinCoverageContext, pinNumber: string, pads: Pad[]): void {
  const netId = resolveLogicalPinNetId(ctx.footprint, ctx.component.pinNets, pinNumber);
  const devicePin = ctx.devicePins.get(pinNumber);
  if (pinNumber === "MP" && !netId && !devicePin) {
    return;
  }
  const base = basePinEntry(ctx, pinNumber, pads, netId);
  if (hasValidPinMapping(ctx, pads, devicePin)) {
    recordKnownPin(
      ctx.report,
      { ...base, pinName: devicePin.name, requirement: devicePin.requirement },
      devicePin.requirement,
    );
    return;
  }
  recordUnknownPin(ctx.report, base);
}

function appendComponentCoverage(
  report: PinCoverageReport,
  component: ComponentInstance,
  footprint: EmbeddedFootprint,
  deviceId?: string,
): void {
  for (const conflict of findPadNetConflicts(footprint, component.pinNets)) {
    report.conflicts.push({ ...conflict, componentId: component.id, ref: component.ref });
  }
  const device = deviceId ? getDevice(deviceId) : undefined;
  const devicePins = new Map(device?.pins.map((pin) => [pin.number, pin]));
  const pinLands = footprintPinLandMap(footprint);
  const ctx: PinCoverageContext = { report, component, footprint, device, deviceId, devicePins };
  for (const [pinNumber, pads] of pinLands) {
    recordFootprintPin(ctx, pinNumber, pads);
  }
  if (device) {
    appendMissingDevicePins(report, component, device, pinLands);
  }
}

export function checkComponentPins(
  component: ComponentInstance,
  footprint: EmbeddedFootprint,
  options: ComponentPinCheckOptions = {},
): PinCoverageReport {
  const report = emptyReport();
  appendComponentCoverage(report, component, footprint, options.deviceId ?? component.deviceId);
  return report;
}

export function checkBoardPinCoverage(
  doc: BoardDocument,
  options: BoardPinCoverageOptions = {},
): PinCoverageReport {
  const report = emptyReport();
  for (const component of doc.components) {
    const footprint = doc.footprints[component.footprintId];
    if (footprint) {
      const deviceId = options.deviceOverrides?.[component.id] ?? component.deviceId;
      appendComponentCoverage(report, component, footprint, deviceId);
    }
  }
  return report;
}
