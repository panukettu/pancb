import type { DeviceDefinition, DevicePin, PinDirection } from "../../types.ts";

interface PinSpec {
  number: string;
  name: string;
  function: string;
  direction: PinDirection;
  notes?: string;
}

interface DiscreteSpec {
  id: string;
  name: string;
  description: string;
  category: string;
  refPrefix: string;
  defaultValue: string;
  packageName: string;
  footprintFamily: string;
  footprintParams: DeviceDefinition["footprintParams"];
  keywords: string[];
  pins: PinSpec[];
  manufacturer: string;
  mpn: string;
  document: string;
  revision: string;
  url: string;
  limitations: string[];
}

const VERIFIED_AT = "2026-12-27";

function requiredPin(spec: PinSpec): DevicePin {
  return {
    number: spec.number,
    name: spec.name,
    function: spec.function,
    direction: spec.direction,
    requirement: "required",
    landNumber: spec.number,
    ...(spec.notes ? { notes: spec.notes } : {}),
  };
}

function discreteDevice(spec: DiscreteSpec): DeviceDefinition {
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    category: spec.category,
    refPrefix: spec.refPrefix,
    defaultValue: spec.defaultValue,
    packageName: spec.packageName,
    footprintFamily: spec.footprintFamily,
    footprintParams: spec.footprintParams,
    keywords: spec.keywords,
    pins: spec.pins.map(requiredPin),
    source: {
      kind: "datasheet",
      manufacturer: spec.manufacturer,
      mpn: spec.mpn,
      document: spec.document,
      revision: spec.revision,
      url: spec.url,
      verifiedAt: VERIFIED_AT,
      limitations: spec.limitations,
    },
    sourcing: {
      manufacturer: spec.manufacturer,
      mpn: spec.mpn,
      description: spec.description,
    },
  };
}

const TO92_BJT_PINS: PinSpec[] = [
  { number: "1", name: "E", function: "Emitter terminal", direction: "passive" },
  { number: "2", name: "B", function: "Base control input", direction: "input" },
  { number: "3", name: "C", function: "Collector terminal", direction: "passive" },
];

const SOT23_BJT_PINS: PinSpec[] = [
  { number: "1", name: "B", function: "Base control input", direction: "input" },
  { number: "2", name: "E", function: "Emitter terminal", direction: "passive" },
  { number: "3", name: "C", function: "Collector terminal", direction: "passive" },
];

function diodePins(cathodeNotes: string): PinSpec[] {
  return [
    {
      number: "1",
      name: "K",
      function: "Cathode terminal",
      direction: "passive",
      notes: cathodeNotes,
    },
    { number: "2", name: "A", function: "Anode terminal", direction: "passive" },
  ];
}

export const DISCRETE_DEVICES: readonly DeviceDefinition[] = [
  discreteDevice({
    id: "onsemi-2n3904ta",
    name: "onsemi 2N3904TA NPN General-Purpose BJT (TO-92 Leadformed)",
    description:
      "40V 200mA NPN general-purpose amplifier and switching transistor, leadformed TO-92",
    category: "transistor-bjt",
    refPrefix: "Q",
    defaultValue: "2N3904",
    packageName: "TO-92-3 Leadformed (CASE 135AR)",
    footprintFamily: "to-tht",
    footprintParams: { package: "TO-92-Wide", orientation: "vertical", leadDiameter: 0 },
    keywords: ["2n3904", "2n3904ta", "npn", "bjt", "transistor", "to-92", "to92", "tht", "onsemi"],
    pins: TO92_BJT_PINS,
    manufacturer: "onsemi",
    mpn: "2N3904TA",
    document: "2N3904 NPN General-Purpose Amplifier Datasheet (2N3904/D)",
    revision: "Rev. 3 (2024-10)",
    url: "https://www.onsemi.com/download/data-sheet/pdf/2n3904-d.pdf",
    limitations: [
      "Verified specifically for leadformed onsemi 2N3904TA (CASE 135AR, 2.40-2.80 mm pitch, 2.54 mm nominal); straight-lead 2N3904BU (CASE 135AN, 1.27 mm pitch) uses a different footprint.",
      "Viewing the flat face (-Y side on silkscreen) with leads down, leads run left-to-right 1=E, 2=B, 3=C. Rectangular leads (0.36-0.56 x 0.30-0.52 mm, max diagonal 0.764 mm) clear the 1.00 mm nominal drill (0.95-1.05 mm across L/N/M).",
      "3D vertical body height uses 7.9 mm (5.33 mm max body + 2.54 mm min leadform); worst-case seated height reaches 8.77 mm with max 3.44 mm leadform standoff.",
    ],
  }),
  discreteDevice({
    id: "onsemi-2n3906ta",
    name: "onsemi 2N3906TA PNP General-Purpose BJT (TO-92 Leadformed)",
    description:
      "40V 200mA PNP general-purpose amplifier and switching transistor, leadformed TO-92",
    category: "transistor-bjt",
    refPrefix: "Q",
    defaultValue: "2N3906",
    packageName: "TO-92-3 Leadformed (ZA03F)",
    footprintFamily: "to-tht",
    footprintParams: { package: "TO-92-Wide", orientation: "vertical", leadDiameter: 0 },
    keywords: [
      "2n3906",
      "2n3906ta",
      "pnp",
      "bjt",
      "transistor",
      "to-92",
      "to92",
      "tht",
      "onsemi",
      "fairchild",
    ],
    pins: TO92_BJT_PINS,
    manufacturer: "onsemi",
    mpn: "2N3906TA",
    document: "2N3906 / MMBT3906 / PZT3906 PNP General-Purpose Amplifier Datasheet",
    revision: "Rev. 1.2.2 (2014-04)",
    url: "https://www.onsemi.com/download/data-sheet/pdf/2n3906-d.pdf",
    limitations: [
      "Verified specifically for leadformed onsemi (Fairchild) 2N3906TA (Figure 17 ZA03F / JEDEC MS-013 AC, 2.40-2.80 mm pitch, 2.54 mm nominal); straight-lead bulk 2N3906BU (Figure 16 ZA03D, 1.27 mm pitch) uses a different footprint.",
      "Viewing the flat face (-Y side on silkscreen) with leads down, leads run left-to-right 1=E, 2=B, 3=C. Rectangular leads (0.36-0.56 x 0.30-0.52 mm, max diagonal 0.764 mm) clear the 1.00 mm nominal drill (0.95-1.05 mm across L/N/M).",
      "3D vertical body height uses 7.9 mm (5.33 mm max body + 2.54 mm min leadform); worst-case seated height reaches 8.77 mm with max 3.44 mm leadform standoff.",
    ],
  }),
  discreteDevice({
    id: "onsemi-mmbt3904lt1g",
    name: "onsemi MMBT3904LT1G NPN General-Purpose BJT (SOT-23)",
    description: "40V 200mA NPN general-purpose amplifier and switching transistor, SOT-23",
    category: "transistor-bjt",
    refPrefix: "Q",
    defaultValue: "MMBT3904",
    packageName: "SOT-23 (TO-236 / CASE 318)",
    footprintFamily: "sot",
    footprintParams: { package: "SOT-23" },
    keywords: [
      "mmbt3904",
      "mmbt3904lt1g",
      "3904",
      "npn",
      "bjt",
      "transistor",
      "sot-23",
      "sot23",
      "smd",
      "onsemi",
    ],
    pins: SOT23_BJT_PINS,
    manufacturer: "onsemi",
    mpn: "MMBT3904LT1G",
    document:
      "MMBT3904L, SMMBT3904L General Purpose Transistor NPN Silicon Datasheet (MMBT3904LT1/D)",
    revision: "Rev. 15 (2026-09)",
    url: "https://www.onsemi.com/download/data-sheet/pdf/mmbt3904lt1-d.pdf",
    limitations: [
      "Verified specifically for onsemi MMBT3904LT1G (marking 1AM, CASE 318 Style 6, 3,000/reel); pinout is 1=Base, 2=Emitter, 3=Collector in counterclockwise top-view order.",
      "IPC-7351B SOT-23 land pattern matches CASE 318 pitch (0.95 mm half-pitch, 1.90 mm pin 1-2), span (HE 2.10-2.64 mm), lead length (L 0.30-0.55 mm), and lead width (b 0.37-0.50 mm); 3D body height is 1.10 mm vs CASE 318 A max 1.11 mm.",
    ],
  }),
  discreteDevice({
    id: "onsemi-mmbt3906lt1g",
    name: "onsemi MMBT3906LT1G PNP General-Purpose BJT (SOT-23)",
    description: "40V 200mA PNP general-purpose amplifier and switching transistor, SOT-23",
    category: "transistor-bjt",
    refPrefix: "Q",
    defaultValue: "MMBT3906",
    packageName: "SOT-23 (TO-236 / CASE 318)",
    footprintFamily: "sot",
    footprintParams: { package: "SOT-23" },
    keywords: [
      "mmbt3906",
      "mmbt3906lt1g",
      "3906",
      "pnp",
      "bjt",
      "transistor",
      "sot-23",
      "sot23",
      "smd",
      "onsemi",
    ],
    pins: SOT23_BJT_PINS,
    manufacturer: "onsemi",
    mpn: "MMBT3906LT1G",
    document:
      "MMBT3906L, SMMBT3906L General Purpose Transistor PNP Silicon Datasheet (MMBT3906LT1/D)",
    revision: "Rev. 15 (2026-09)",
    url: "https://www.onsemi.com/download/data-sheet/pdf/mmbt3906lt1-d.pdf",
    limitations: [
      "Verified specifically for onsemi MMBT3906LT1G (marking 2A, CASE 318 Style 6, 3,000/reel); pinout is 1=Base, 2=Emitter, 3=Collector in counterclockwise top-view order.",
      "IPC-7351B SOT-23 land pattern matches CASE 318 pitch (0.95 mm half-pitch, 1.90 mm pin 1-2), span (HE 2.10-2.64 mm), lead length (L 0.30-0.55 mm), and lead width (b 0.37-0.50 mm); 3D body height is 1.10 mm vs CASE 318 A max 1.11 mm.",
    ],
  }),
  discreteDevice({
    id: "diodes-mmbt5551-7-f",
    name: "Diodes Inc. MMBT5551-7-F 160V NPN BJT (SOT-23)",
    description: "160V 600mA high-voltage NPN amplifier and switching transistor, SOT-23",
    category: "transistor-bjt",
    refPrefix: "Q",
    defaultValue: "MMBT5551",
    packageName: "SOT-23",
    footprintFamily: "sot",
    footprintParams: { package: "SOT-23" },
    keywords: [
      "mmbt5551",
      "mmbt5551-7-f",
      "5551",
      "npn",
      "bjt",
      "high-voltage",
      "transistor",
      "sot-23",
      "sot23",
      "smd",
      "diodes",
    ],
    pins: SOT23_BJT_PINS,
    manufacturer: "Diodes Incorporated",
    mpn: "MMBT5551-7-F",
    document: "MMBT5551 NPN High-Voltage Transistor in SOT23 Datasheet (DS30061)",
    revision: "Rev. 15 - 2 (2025-02)",
    url: "https://www.diodes.com/datasheet/download/MMBT5551.pdf",
    limitations: [
      "Verified specifically for Diodes Incorporated MMBT5551-7-F (marking K4N, SOT23, 3,000/reel); top-view pinout rotated to IPC-7351B orientation maps 1=Base, 2=Emitter, 3=Collector.",
      "IPC-7351B SOT-23 land pattern fits Diodes SOT23 dimensions (span C 2.30-2.50 mm, lead L1 0.25-0.55 mm, width A 0.37-0.51 mm, height K1 max 1.10 mm); verify creepage and clearance for >50V designs separately.",
    ],
  }),
  discreteDevice({
    id: "vishay-1n4148-tap",
    name: "Vishay 1N4148-TAP Fast Switching Signal Diode (DO-35)",
    description: "100V 150mA average (300mA continuous) fast switching silicon diode, DO-35 axial",
    category: "diode-signal",
    refPrefix: "D",
    defaultValue: "1N4148",
    packageName: "DO-35 (DO-204AH)",
    footprintFamily: "axial",
    footprintParams: {
      pitch: 7.62,
      orientation: "horizontal",
      bodyLength: 3.4,
      bodyDiameter: 1.75,
      leadDiameter: 0.55,
      polarized: true,
    },
    keywords: [
      "1n4148",
      "1n4148-tap",
      "diode",
      "signal",
      "switching",
      "do-35",
      "do35",
      "do-204ah",
      "axial",
      "tht",
      "vishay",
    ],
    pins: diodePins(
      "Black cathode band on package body; pin 1 is rectangular pad with silk cathode band.",
    ),
    manufacturer: "Vishay Semiconductors",
    mpn: "1N4148-TAP",
    document: "1N4148 Small Signal Fast Switching Diodes Datasheet (Doc 81857)",
    revision: "Rev. 1.6 (2024-11-07)",
    url: "https://www.vishay.com/docs/81857/1n4148.pdf",
    limitations: [
      "Verified specifically for Vishay Semiconductors 1N4148-TAP (marking V4148, DO-35 / DO-204AH, ammopack); tape-and-reel option 1N4148TR uses the same package.",
      "Horizontal 7.62 mm (0.300 in) mounting pitch leaves 2.11 mm bend clearance per side beyond the 3.4 mm max body length; 0.75 mm nominal drill (0.70-0.80 mm across L/N/M) clears the 0.55 mm max lead diameter.",
      "Pin 1 = Cathode (K), Pin 2 = Anode (A) follows IPC-7351B diode polarity convention; datasheet identifies terminals by black cathode band without numeric pin labels.",
    ],
  }),
  discreteDevice({
    id: "onsemi-1n4007g",
    name: "onsemi 1N4007G 1A 1000V Standard Recovery Rectifier (DO-41)",
    description: "1000V 1.0A axial-lead glass passivated standard recovery rectifier diode, DO-41",
    category: "diode-rectifier",
    refPrefix: "D",
    defaultValue: "1N4007",
    packageName: "DO-41 (CASE 59-10)",
    footprintFamily: "axial",
    footprintParams: {
      pitch: 10.16,
      orientation: "horizontal",
      bodyLength: 5.2,
      bodyDiameter: 2.7,
      leadDiameter: 0.86,
      polarized: true,
    },
    keywords: [
      "1n4007",
      "1n4007g",
      "diode",
      "rectifier",
      "1000v",
      "1a",
      "do-41",
      "do41",
      "axial",
      "tht",
      "onsemi",
    ],
    pins: diodePins("Polarity band denotes cathode (CASE 59-10 Style 1 pin 1)."),
    manufacturer: "onsemi",
    mpn: "1N4007G",
    document:
      "1N4001-1N4007 Axial-Lead Glass Passivated Standard Recovery Rectifiers Datasheet (1N4001/D)",
    revision: "Rev. 18 (2024-06)",
    url: "https://www.onsemi.com/download/data-sheet/pdf/1n4001-d.pdf",
    limitations: [
      "Verified specifically for active Pb-free onsemi 1N4007G (CASE 59-10 Style 1, JEDEC DO-41, 1,000/bag); non-G 1N4007 is discontinued.",
      "Horizontal 10.16 mm (0.400 in) pitch provides 2.48 mm per side beyond the 5.20 mm max body length, clearing the 1.27 mm max uncontrolled lead zone (F); 1.10 mm nominal drill (1.05-1.15 mm across L/N/M) clears the 0.86 mm max lead diameter.",
      "Verify high-voltage clearance and creepage separately when operating near the 1000V VRRM rating.",
    ],
  }),
  discreteDevice({
    id: "onsemi-1n5819g",
    name: "onsemi 1N5819G 1A 40V Schottky Barrier Rectifier (DO-41)",
    description: "40V 1.0A axial-lead Schottky barrier rectifier diode, DO-41",
    category: "diode-schottky",
    refPrefix: "D",
    defaultValue: "1N5819",
    packageName: "DO-41 (CASE 59-10)",
    footprintFamily: "axial",
    footprintParams: {
      pitch: 10.16,
      orientation: "horizontal",
      bodyLength: 5.2,
      bodyDiameter: 2.7,
      leadDiameter: 0.86,
      polarized: true,
    },
    keywords: [
      "1n5819",
      "1n5819g",
      "diode",
      "schottky",
      "rectifier",
      "40v",
      "1a",
      "do-41",
      "do41",
      "axial",
      "tht",
      "onsemi",
    ],
    pins: diodePins("Polarity band denotes cathode (CASE 59-10 Style 1 pin 1)."),
    manufacturer: "onsemi",
    mpn: "1N5819G",
    document: "1N5817, 1N5818, 1N5819 Axial Lead Schottky Barrier Rectifiers Datasheet (1N5817/D)",
    revision: "Rev. 11 (2021-08)",
    url: "https://www.onsemi.com/download/data-sheet/pdf/1n5817-d.pdf",
    limitations: [
      "Verified specifically for Pb-free onsemi 1N5819G (CASE 59-10 Style 1, JEDEC DO-41, 1,000/bag).",
      "Horizontal 10.16 mm (0.400 in) pitch provides 2.48 mm per side beyond the 5.20 mm max body length, clearing the 1.27 mm max uncontrolled lead zone (F); 1.10 mm nominal drill (1.05-1.15 mm across L/N/M) clears the 0.86 mm max lead diameter.",
    ],
  }),
  discreteDevice({
    id: "vishay-ss14-m3-ia",
    name: "Vishay SS14-M3/IA 1A 40V Schottky Rectifier (SMA)",
    description: "40V 1.0A surface-mount Schottky barrier rectifier diode, SMA-1 (DO-214AC)",
    category: "diode-schottky",
    refPrefix: "D",
    defaultValue: "SS14",
    packageName: "SMA-1 (DO-214AC)",
    footprintFamily: "diode",
    footprintParams: {
      package: "SMA",
      padLength: 2.1,
      padWidth: 1.7,
      padSpan: 3.7,
      bodyLength: 4.6,
      bodyWidth: 2.79,
      bodyHeight: 2.9,
    },
    keywords: [
      "ss14",
      "ss14-m3/ia",
      "diode",
      "schottky",
      "rectifier",
      "40v",
      "1a",
      "sma",
      "sma-1",
      "do-214ac",
      "smd",
      "vishay",
    ],
    pins: diodePins("Color band denotes cathode end; pin 1 is -X pad with silk cathode bar."),
    manufacturer: "Vishay Semiconductors",
    mpn: "SS14-M3/IA",
    document:
      "SS14HM3_B/IA, SS14-M3/IA Surface-Mount Schottky Barrier Rectifier Datasheet (Doc 98678)",
    revision: "2025-03-12",
    url: "https://www.vishay.com/docs/98678/ss14hm3_bia_ss14-m3ia.pdf",
    limitations: [
      "Verified specifically for Vishay Semiconductors SS14-M3/IA (marking S4, SMA-1 / DO-214AC Doc 97292 Rev. 19-Feb-2025, 7,500/reel); automotive SS14HM3_B/IA shares the same outline.",
      "Fixed lands (2.10 x 1.70 mm at 3.70 mm pitch: 5.80 mm outer span, 1.60 mm inner gap) satisfy Vishay Doc 97292 Mounting Pad Layout minimums/maximums (1.52 mm min length, 1.68 mm min width, 1.88 mm max gap, 5.28 mm ref span) and clear the 4.80-5.60 mm package span and 1.25-1.65 mm lead width; density selects courtyard excess only.",
      "Body and 3D envelope use Doc 97292 maximum package dimensions (4.60 x 2.79 x 2.90 mm).",
    ],
  }),
  discreteDevice({
    id: "mdd-ss34",
    name: "MDD SS34 3A 40V Schottky Rectifier (SMA)",
    description: "40V 3.0A surface-mount Schottky barrier rectifier diode, SMA (DO-214AC)",
    category: "diode-schottky",
    refPrefix: "D",
    defaultValue: "SS34",
    packageName: "SMA (DO-214AC)",
    footprintFamily: "diode",
    footprintParams: {
      package: "SMA",
      padLength: 1.52,
      padWidth: 1.68,
      padSpan: 3.93,
      bodyLength: 4.5,
      bodyWidth: 2.8,
      bodyHeight: 2.45,
    },
    keywords: [
      "ss34",
      "mdd",
      "microdiode",
      "diode",
      "schottky",
      "rectifier",
      "40v",
      "3a",
      "sma",
      "do-214ac",
      "smd",
    ],
    pins: diodePins("Color band denotes cathode end; pin 1 is -X pad with silk cathode bar."),
    manufacturer: "Microdiode Electronics (Shenzhen)",
    mpn: "SS34",
    document: "SS32 THRU SS3200 Surface Mount Schottky Barrier Rectifier Datasheet (DO-214AC/SMA)",
    revision: "Rev:2025A6 (2025-09-09)",
    url: "https://www.microdiode.com/file/products/pdf/MDD-SS32%20THRU%20SS3200%20SMA%20250909.pdf",
    limitations: [
      "Verified specifically for Microdiode Electronics (Shenzhen) SS34 in JEDEC DO-214AC/SMA (marking MDD SS34); other manufacturers' SS34 parts (including Vishay Doc 88751 and onsemi Case 403AG) use the larger SMC (DO-214AB) package and do not fit this SMA footprint.",
      "MDD datasheet lists SS34 without separate packing suffixes (5,000/13-inch reel in packing table).",
      "Fixed lands match MDD page 3 Suggested Pad Layout verbatim (B=1.52 mm length, A=1.68 mm width, C=3.93 mm pitch, D=2.41 mm inner gap, E=5.45 mm outer span); note A=1.68 mm is 0.02 mm narrower than the 1.70 mm max lead width on page 1, and density selects courtyard excess only. Body and 3D envelope use page 1 maximum dimensions (4.50 x 2.80 x 2.45 mm).",
    ],
  }),
  discreteDevice({
    id: "infineon-irlz44npbf",
    name: "Infineon IRLZ44NPbF 55V 47A Logic-Level N-MOSFET (TO-220)",
    description:
      "55V 47A 22mOhm logic-level gate drive N-channel HEXFET power MOSFET, TO-220 vertical",
    category: "transistor-mosfet",
    refPrefix: "Q",
    defaultValue: "IRLZ44N",
    packageName: "TO-220 (PG-TO220-3-U05)",
    footprintFamily: "to-tht",
    footprintParams: {
      package: "TO-220",
      orientation: "vertical",
      leadDiameter: 1.18,
      bodyWidth: 10.67,
      bodyFront: 2.8,
      bodyBack: 2.92,
      bodyHeight: 20.57,
    },
    keywords: [
      "irlz44n",
      "irlz44npbf",
      "mosfet",
      "nmos",
      "n-channel",
      "logic-level",
      "hexfet",
      "to-220",
      "to220",
      "tht",
      "infineon",
    ],
    pins: [
      { number: "1", name: "G", function: "Logic-level gate control input", direction: "input" },
      {
        number: "2",
        name: "D",
        function: "Drain terminal (internally connected to metal mounting tab)",
        direction: "passive",
        notes: "Metal mounting tab on the +Y (back) side is electrically connected to Drain.",
      },
      { number: "3", name: "S", function: "Source terminal", direction: "passive" },
    ],
    manufacturer: "Infineon Technologies AG",
    mpn: "IRLZ44NPbF",
    document: "IRLZ44NPbF HEXFET Power MOSFET Datasheet",
    revision: "Rev. 2.1 (2026-08-12)",
    url: "https://www.infineon.com/assets/row/public/documents/24/49/infineon-irlz44n-datasheet-en.pdf",
    limitations: [
      "Verified specifically for vertical-mount Infineon IRLZ44NPbF (PG-TO220-3-U05, 50/tube); horizontal bent-lead mounting is not verified by this entry.",
      "Viewing the marked front face (-Y side) with leads down, pins run left-to-right 1=Gate, 2=Drain, 3=Source on 2.54 mm pitch; silkscreen tab bar on +Y marks the metal heatsink tab (live at Drain potential).",
      "Lower leads (b 0.38-1.01 mm, c 0.36-0.61 mm, max diagonal 1.180 mm) clear the 1.40 mm nominal drill (1.35-1.45 mm across L/N/M). Body, 3D envelope, and courtyard cover PG-TO220-3-U05 worst-case dimensions relative to leads: E max 10.67 mm (±5.335 mm X), A2 max 2.92 mm behind leads (+Y), worst-case A max - A2 min 2.80 mm in front of leads (-Y), and seated height D max + L1 max = 20.57 mm with upper lead shoulders (b1 up to 1.78 mm, L1 3.56-4.06 mm) above the board.",
    ],
  }),
];
