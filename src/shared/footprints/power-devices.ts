import type { DeviceDefinition } from "../../types.ts";

const regulator = {
  manufacturer: "STMicroelectronics",
  mpn: "L7805ACV",
  description: "5 V positive linear regulator in single-gauge TO-220",
};

const mosfet = {
  manufacturer: "Diodes Incorporated",
  mpn: "DMN3051L-7",
  description: "30 V N-channel enhancement-mode MOSFET in SOT-23",
};

export const POWER_DEVICES: DeviceDefinition[] = [
  {
    id: "st-l7805acv",
    name: "L7805ACV 5 V linear regulator (TO-220)",
    description: regulator.description,
    category: "power-regulator",
    refPrefix: "U",
    defaultValue: regulator.mpn,
    packageName: "TO-220",
    footprintFamily: "to-tht",
    footprintParams: { package: "TO-220", orientation: "vertical", density: "M", leadDiameter: 0 },
    keywords: ["st", "7805", "5v", "regulator", "tht"],
    pins: [
      {
        number: "1",
        landNumber: "1",
        name: "INPUT",
        direction: "power-in",
        function: "Unregulated positive input",
        requirement: "required",
      },
      {
        number: "2",
        landNumber: "2",
        name: "GROUND",
        direction: "ground",
        function: "Ground return shared with the metal tab",
        requirement: "required",
      },
      {
        number: "3",
        landNumber: "3",
        name: "OUTPUT",
        direction: "power-out",
        function: "Regulated 5 V output",
        requirement: "required",
      },
    ],
    source: {
      kind: "datasheet",
      manufacturer: regulator.manufacturer,
      mpn: regulator.mpn,
      document: "L78 Positive voltage regulator ICs (February 2025)",
      revision: "DS0422 Rev 38",
      url: "https://www.st.com/resource/en/datasheet/l78.pdf",
      verifiedAt: "2026-12-27",
      limitations: [
        "Table 27 selects single-gauge TO-220. Face the marked front toward −Y with the grounded tab toward +Y (Figure 2).",
        "Vertical 2.54 mm pitch and 1.25 mm drills for leads up to 0.88 × 0.70 mm (Table 20). Check finished hole tolerances, heatsink clearance and tab isolation separately.",
      ],
    },
    sourcing: regulator,
  },
  {
    id: "diodes-dmn3051l-7",
    name: "DMN3051L-7 N-channel MOSFET (SOT-23)",
    description: mosfet.description,
    category: "transistor",
    refPrefix: "Q",
    defaultValue: mosfet.mpn,
    packageName: "SOT-23",
    footprintFamily: "sot",
    footprintParams: { package: "SOT-23" },
    keywords: ["mosfet", "nmos", "n-channel", "sot23"],
    pins: [
      {
        number: "1",
        landNumber: "1",
        name: "G",
        direction: "input",
        function: "Gate control relative to source",
        requirement: "required",
      },
      {
        number: "2",
        landNumber: "2",
        name: "S",
        direction: "passive",
        function: "Source and body diode anode",
        requirement: "required",
      },
      {
        number: "3",
        landNumber: "3",
        name: "D",
        direction: "passive",
        function: "Drain and body diode cathode",
        requirement: "required",
      },
    ],
    source: {
      kind: "datasheet",
      manufacturer: mosfet.manufacturer,
      mpn: mosfet.mpn,
      document: "DMN3051L N-channel enhancement mode MOSFET (June 2019)",
      revision: "DS31347 Rev. 6 - 2",
      url: "https://www.diodes.com/datasheet/download/DMN3051L.pdf",
      verifiedAt: "2026-12-27",
      limitations: [
        "Page 1 labels terminals with letters. Rotate its top view clockwise 90° for gate at upper left, source at lower left and drain at right.",
        "IPC SOT-23 lands differ from the suggested pads on page 5. The 1.90 mm gate-to-source pitch falls within the 1.78–2.05 mm lead spacing.",
      ],
    },
    sourcing: mosfet,
  },
];
