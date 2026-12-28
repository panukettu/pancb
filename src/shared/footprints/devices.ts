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
import { BOARD_PIN_MAPS } from "./board-pin-maps.ts";
import { generateFootprint } from "./catalog.ts";
import { DISCRETE_DEVICES } from "./discrete-devices.ts";
import type { FootprintParams } from "./ipc7351.ts";
import {
  findPadNetConflicts,
  footprintPinNumbers,
  padMatchesPin,
  padPinNumbers,
  resolveLogicalPinNetId,
} from "./pads.ts";
import { POWER_DEVICES } from "./power-devices.ts";
import { TI_DEVICES } from "./ti-devices.ts";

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
    kind: "datasheet",
    manufacturer: "NanJing Top Power ASIC Corp.",
    mpn: "TP4057-42-SOT236",
    document: "TP4057 (500mA Linear Li-Ion Battery Charger) Datasheet",
    revision: "REV_2.2",
    url: "https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf",
    verifiedAt: "2026-12-21",
    limitations: [
      "Verified specifically for NanJing Top Power ASIC Corp. TP4057-42-SOT236 (4.2V float, marking 57bM, SOT-23-6L, REV_2.2); other TP4057 vendors, voltage options, or packages are not verified by this entry.",
      "IPC-7351B SOT-23-6 land pattern matches datasheet pitch (0.95 mm), lead span (E1 2.65-2.95 mm), lead dimensions (L 0.30-0.60 mm, b 0.30-0.50 mm), and counterclockwise pin 1-6 order; 3D body height uses conservative 1.45 mm vs datasheet A max 1.250 mm.",
      "Datasheet page 4 contains an erratum in the STDBY text; pages 2, 3, 5, 7, and 9 confirm STDBY pulls low on charge termination/standby.",
    ],
  },
  sourcing: {
    manufacturer: "NanJing Top Power ASIC Corp.",
    mpn: "TP4057-42-SOT236",
    description: "500mA single-cell 4.2V Li-Ion linear battery charger, SOT-23-6",
  },
};

const GCT_USB4125 = {
  category: "connector-usb",
  refPrefix: "J",
  packageName: "USB4125",
  footprintFamily: "gct-usb4125",
  footprintParams: {},
  keywords: [
    "usb-c",
    "type-c",
    "usb4125",
    "gct",
    "6p",
    "6-pin",
    "6-contact",
    "power",
    "charging",
    "receptacle",
    "horizontal",
    "hybrid",
    "smt",
  ],
  pins: [
    {
      number: "B12",
      name: "GND",
      function: "Ground return",
      direction: "ground",
      requirement: "required",
      landNumber: "B12",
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
      number: "A9",
      name: "VBUS",
      function: "USB bus power (3.00A max collectively with B9)",
      direction: "power-out",
      requirement: "required",
      landNumber: "A9",
    },
    {
      number: "A12",
      name: "GND",
      function: "Ground return",
      direction: "ground",
      requirement: "required",
      landNumber: "A12",
    },
    {
      number: "S1",
      name: "SHELL",
      function: "Metallic shield mounting stakes (datasheet pin table lists GND)",
      direction: "shield",
      requirement: "optional",
      landNumber: "S1",
    },
  ] satisfies DevicePin[],
};

function usb4125(mpn: string, stakeMm: number): DeviceDefinition {
  const manufacturer = "Global Connector Technology, Ltd (GCT)";
  const description = `6-contact USB-C power receptacle with ${stakeMm.toFixed(2)} mm shell stakes`;
  return {
    ...GCT_USB4125,
    id: `gct-${mpn.toLowerCase()}`,
    name: `GCT ${mpn} 6-Contact USB-C Power Receptacle`,
    description,
    defaultValue: mpn,
    source: {
      kind: "datasheet",
      manufacturer,
      mpn,
      document: "USB4125 Type C Receptacle, Horizontal, SMT, For Power Charging Only",
      revision: "A6",
      url: "https://gct.co/files/drawings/usb4125.pdf",
      verifiedAt: "2026-12-22",
      limitations: [
        "GCT sheet 1 gives one recommended PCB layout. Its ordering grid specifies 1.00 mm shell stakes for a blank suffix and 1.90 mm for 0190. Check mechanical fit separately.",
        "Power-only 6-contact receptacle with one contact per land (B12, B9, A5, B5, A9, A12) and no USB 2.0/SuperSpeed data lines. Standalone power-sink use requires independent 5.1k Rd resistors on A5 and B5.",
      ],
    },
    sourcing: { manufacturer, mpn, description },
  };
}

const DEVICES: readonly DeviceDefinition[] = [
  TP4057_42_SOT236,
  usb4125("USB4125-GF-A", 1),
  usb4125("USB4125-GF-A-0190", 1.9),
  ...DISCRETE_DEVICES,
  ...BOARD_PIN_MAPS,
  ...TI_DEVICES,
  ...POWER_DEVICES,
];

const VALUE_TOKEN = /[A-Z0-9]+(?:[-/][A-Z0-9]+)*/gu;
const CODE_TOKEN = /^[A-Z0-9]+(?:[-/][A-Z0-9]+)*$/u;

function recordAlias(counts: Map<string, string[]>, alias: string, id: string) {
  const ids = counts.get(alias);
  if (ids) {
    ids.push(id);
    return;
  }
  counts.set(alias, [id]);
}

function recordDeviceCode(
  codes: Map<string, string>,
  aliases: Map<string, string[]>,
  device: DeviceDefinition,
) {
  if (device.source.kind !== "datasheet") {
    return;
  }
  codes.set(device.source.mpn.toUpperCase(), device.id);
  const alias = device.defaultValue.trim().toUpperCase();
  if (CODE_TOKEN.test(alias)) {
    recordAlias(aliases, alias, device.id);
  }
}

function indexDeviceCodes(devices: readonly DeviceDefinition[]) {
  const codes = new Map<string, string>();
  const aliases = new Map<string, string[]>();
  for (const device of devices) {
    recordDeviceCode(codes, aliases, device);
  }
  for (const [alias, [onlyId, secondId]] of aliases) {
    if (onlyId && !secondId && !codes.has(alias)) {
      codes.set(alias, onlyId);
    }
  }
  return codes;
}

const DEVICES_BY_ID = new Map(DEVICES.map((device) => [device.id, device]));
const DEVICE_CODES = indexDeviceCodes(DEVICES);

export function listDevices(): readonly DeviceDefinition[] {
  return DEVICES;
}

export function getDevice(deviceId: string): DeviceDefinition | undefined {
  return DEVICES_BY_ID.get(deviceId);
}

interface CodeMatchContext {
  deviceId: string;
  ownCodes: Set<string>;
  codes: ReadonlyMap<string, string>;
}

interface SourcingConflict {
  field: string;
  value: string;
  actual: string;
}

function spanIndicesCovered(covered: Set<number>, start: number, len: number) {
  for (let i = start; i < start + len; i += 1) {
    if (covered.has(i)) {
      return true;
    }
  }
  return false;
}

function markSpanCovered(covered: Set<number>, start: number, len: number) {
  for (let i = start; i < start + len; i += 1) {
    covered.add(i);
  }
}

function checkSlashSpan(
  span: string,
  start: number,
  len: number,
  covered: Set<number>,
  ctx: CodeMatchContext,
): string | undefined {
  if (ctx.ownCodes.has(span)) {
    markSpanCovered(covered, start, len);
    return undefined;
  }
  const target = ctx.codes.get(span);
  return target && target !== ctx.deviceId ? span : undefined;
}

function scanSlashLength(
  parts: string[],
  len: number,
  covered: Set<number>,
  ctx: CodeMatchContext,
): string | undefined {
  for (let start = 0; start + len <= parts.length; start += 1) {
    const found = spanIndicesCovered(covered, start, len)
      ? undefined
      : checkSlashSpan(parts.slice(start, start + len).join("/"), start, len, covered, ctx);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function conflictingSlashCode(token: string, ctx: CodeMatchContext): string | undefined {
  const parts = token.split("/");
  const covered = new Set<number>();
  for (let len = parts.length - 1; len >= 1; len -= 1) {
    const found = scanSlashLength(parts, len, covered, ctx);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function conflictingToken(token: string, ctx: CodeMatchContext): string | undefined {
  if (ctx.ownCodes.has(token)) {
    return undefined;
  }
  const direct = ctx.codes.get(token);
  if (direct) {
    return direct === ctx.deviceId ? undefined : token;
  }
  return token.includes("/") ? conflictingSlashCode(token, ctx) : undefined;
}

function conflictingMpn(
  { sourcing, value }: ComponentInstance,
  expected: string,
  ctx: CodeMatchContext,
): SourcingConflict | undefined {
  const supplied = sourcing?.mpn?.trim();
  if (supplied && supplied.toUpperCase() !== expected) {
    return { field: "sourcing.mpn", value: supplied, actual: supplied.toUpperCase() };
  }
  const tokens = value.toUpperCase().match(VALUE_TOKEN) ?? [];
  for (const token of tokens) {
    const actual = conflictingToken(token, ctx);
    if (actual) {
      return { field: "value", value, actual };
    }
  }
  return undefined;
}

function ownDeviceCodes(device: DeviceDefinition, expected: string): Set<string> {
  const own = new Set([expected]);
  const alias = device.defaultValue.trim().toUpperCase();
  if (CODE_TOKEN.test(alias)) {
    own.add(alias);
  }
  return own;
}

function lookupCatalogDevice(
  deviceId: string | undefined,
  catalog: readonly DeviceDefinition[],
): DeviceDefinition | undefined {
  if (!deviceId) {
    return undefined;
  }
  return catalog === DEVICES ? getDevice(deviceId) : catalog.find((item) => item.id === deviceId);
}

function formatSourcingIssue(
  device: DeviceDefinition,
  mpn: string,
  conflict: SourcingConflict,
  codes: ReadonlyMap<string, string>,
) {
  const { field, value, actual } = conflict;
  const candidate = codes.get(actual);
  const alternative = candidate && candidate !== device.id ? candidate : undefined;
  const correction = alternative
    ? `Select partId ${alternative} for ${actual} or use ${mpn} for ${device.id}.`
    : `Use ${mpn} for ${device.id} or select a device with matching sourcing.`;
  return {
    code: "sourcing_mismatch",
    field,
    value,
    message: `${field} specifies ${actual}. ${correction}`,
  };
}

export function deviceSourcingIssue(
  component: ComponentInstance,
  catalog: readonly DeviceDefinition[] = DEVICES,
) {
  const device = lookupCatalogDevice(component.deviceId, catalog);
  if (device?.source.kind !== "datasheet") {
    return undefined;
  }
  const codes = catalog === DEVICES ? DEVICE_CODES : indexDeviceCodes(catalog);
  const { mpn } = device.source;
  const expected = mpn.toUpperCase();
  const ctx: CodeMatchContext = {
    deviceId: device.id,
    ownCodes: ownDeviceCodes(device, expected),
    codes,
  };
  const conflict = conflictingMpn(component, expected, ctx);
  return conflict ? formatSourcingIssue(device, mpn, conflict, codes) : undefined;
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
    device.source.mpn?.toLowerCase() === phrase ||
    device.defaultValue.toLowerCase() === phrase
  ) {
    return 3;
  }
  const exactToken = tokens.some(
    (token) =>
      device.keywords.includes(token) ||
      device.source.mpn?.toLowerCase().includes(token) ||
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

function assertCompatibleOverrides(
  device: DeviceDefinition,
  overrides: Partial<FootprintParams>,
): void {
  for (const [key, value] of Object.entries(overrides)) {
    if (
      value !== undefined &&
      Object.hasOwn(device.footprintParams, key) &&
      device.footprintParams[key] !== value
    ) {
      throw new Error(
        `Cannot override fixed footprint parameter ${key} on verified device ${device.id}`,
      );
    }
  }
}

export function generateDeviceFootprint(
  deviceId: string,
  paramOverrides: Partial<FootprintParams> = {},
): EmbeddedFootprint {
  const device = getDevice(deviceId);
  if (!device) {
    throw new Error(`Unknown device ${deviceId}`);
  }
  assertCompatibleOverrides(device, paramOverrides);
  return generateFootprint(device.footprintFamily, {
    ...paramOverrides,
    ...device.footprintParams,
  });
}

function pinNetEntryIssue(
  footprint: EmbeddedFootprint,
  validPins: Set<string>,
  validNets: Set<string> | undefined,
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
  if (validNets && !validNets.has(netId)) {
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
  return validateFootprintPinNets(footprint, pinNets, new Set(doc.nets.map((net) => net.id)));
}

export function validateFootprintPinNets(
  footprint: EmbeddedFootprint,
  pinNets: ComponentInstance["pinNets"],
  validNets?: Set<string>,
): PinNetValidationIssue[] {
  const validPins = new Set(footprintPinNumbers(footprint));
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
