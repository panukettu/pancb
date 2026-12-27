import type { DeviceDefinition, DevicePin, PinDirection, PinRequirement } from "../../types.ts";

type Terminal = [name: string, direction: PinDirection, role: string, requirement?: PinRequirement];

interface TiPart {
  mpn: string;
  description: string;
  category: string;
  keywords: string[];
  sheet: string;
  revision: string;
  date: string;
  footprintFamily: "soic" | "dip";
  terminals: Terminal[];
  limitations: string[];
}

function pin(
  [name, direction, role, requirement = "required"]: Terminal,
  index: number,
): DevicePin {
  const number = String(index + 1);
  return { number, landNumber: number, name, direction, function: role, requirement };
}

function narrowSoic(pins: number) {
  return {
    pins,
    pitch: 1.27,
    bodyWidth: 3.9,
    bodyLength: pins === 14 ? 8.65 : 9.9,
    height: 1.75,
    spanMin: 5.8,
    spanMax: 6.2,
    leadMin: 0.4,
    leadMax: 1.27,
    leadWidthMin: 0.31,
    leadWidthMax: 0.51,
    epWidth: 0,
    epLength: 0,
  };
}

function tiDevice(part: TiPart): DeviceDefinition {
  const { mpn, category, description, footprintFamily, revision, limitations } = part;
  const manufacturer = "Texas Instruments";
  const pins = part.terminals.length;
  const soic = footprintFamily === "soic";
  const pdipLength = pins === 8 ? 10.16 : 19.69;
  const packageName = soic ? `SOIC-${pins}` : `PDIP-${pins}`;
  return {
    id: `ti-${mpn.toLowerCase()}`,
    name: `${mpn} ${description} (${packageName})`,
    description,
    category,
    refPrefix: "U",
    defaultValue: mpn,
    packageName,
    footprintFamily,
    footprintParams: soic ? narrowSoic(pins) : { pins, rowSpacing: "7.62", bodyLength: pdipLength },
    keywords: ["ti", part.sheet, ...part.keywords],
    pins: part.terminals.map(pin),
    source: {
      kind: "datasheet",
      manufacturer,
      mpn,
      document: `${part.sheet.toUpperCase()} data sheet (${part.date})`,
      revision,
      url: `https://www.ti.com/lit/ds/symlink/${part.sheet}.pdf`,
      verifiedAt: "2026-12-27",
      limitations,
    },
    sourcing: { manufacturer, mpn, description },
  };
}

const ground: Terminal = ["GND", "ground", "Ground return"];
const supply: Terminal = ["VCC", "power-in", "Positive supply"];
const vdd: Terminal = ["VDD", "power-in", "Positive supply"];

function output(name: string, role: string): Terminal {
  return [name, "output", role, "optional"];
}

function quadGates(gate: string): Terminal[] {
  return [
    ["1A", "input", "Gate 1 input A"],
    ["1B", "input", "Gate 1 input B"],
    output("1Y", `Gate 1 ${gate} output`),
    ["2A", "input", "Gate 2 input A"],
    ["2B", "input", "Gate 2 input B"],
    output("2Y", `Gate 2 ${gate} output`),
    ground,
    output("3Y", `Gate 3 ${gate} output`),
    ["3A", "input", "Gate 3 input A"],
    ["3B", "input", "Gate 3 input B"],
    output("4Y", `Gate 4 ${gate} output`),
    ["4A", "input", "Gate 4 input A"],
    ["4B", "input", "Gate 4 input B"],
    supply,
  ];
}

function inverters(input: string): Terminal[] {
  return [
    ["1A", "input", input],
    output("1Y", "Inverted 1A"),
    ["2A", "input", input],
    output("2Y", "Inverted 2A"),
    ["3A", "input", input],
    output("3Y", "Inverted 3A"),
    ground,
    output("4Y", "Inverted 4A"),
    ["4A", "input", input],
    output("5Y", "Inverted 5A"),
    ["5A", "input", input],
    output("6Y", "Inverted 6A"),
    ["6A", "input", input],
    supply,
  ];
}

const narrowD =
  "Narrow D package with 3.9 mm body and 1.27 mm pitch. Lands use IPC gull-wing goals. Tie unused CMOS inputs to a defined logic level.";
const obsolete = "TI lists this exact D code as obsolete in the package option addendum.";

interface LogicPair extends Omit<TiPart, "category" | "footprintFamily" | "limitations" | "mpn"> {
  reelMpn: string;
  historicalMpn: string;
  addendum: string;
  historicalStatus?: string;
  packageNote?: string;
}

function logicPair(pair: LogicPair): DeviceDefinition[] {
  const {
    reelMpn,
    historicalMpn,
    addendum,
    historicalStatus = obsolete,
    packageNote,
    ...part
  } = pair;
  const logic = { ...part, category: "logic", footprintFamily: "soic" } as const;
  const notes = packageNote ? [narrowD, packageNote] : [narrowD];
  const active = `TI's package option addendum (${addendum}) lists ${reelMpn} as active in SOIC (D), 2,500 units per reel.`;
  return [
    tiDevice({ ...logic, mpn: reelMpn, limitations: [...notes, active] }),
    tiDevice({ ...logic, mpn: historicalMpn, limitations: [...notes, historicalStatus] }),
  ];
}

const pdipN =
  "N package with 2.54 mm pitch and 7.62 mm rows. Allow for lead forming and a body up to 19.69 × 6.60 mm and 5.08 mm high. The generic DIP model approximates the body.";

export const TI_DEVICES: DeviceDefinition[] = [
  ...logicPair({
    reelMpn: "SN74HC00DR",
    historicalMpn: "SN74HC00D",
    addendum: "5-Dec-2026",
    description: "Quad two-input NAND gate",
    keywords: ["nand", "2-input"],
    sheet: "sn74hc00",
    revision: "SCLS181H",
    date: "August 2021",
    terminals: quadGates("NAND"),
  }),
  ...logicPair({
    reelMpn: "SN74HC04DR",
    historicalMpn: "SN74HC04D",
    addendum: "22-Dec-2026",
    description: "Hex inverter",
    keywords: ["inverter", "not"],
    sheet: "sn74hc04",
    revision: "SCLS078H",
    date: "April 2021",
    terminals: inverters("Inverter input"),
  }),
  ...logicPair({
    reelMpn: "SN74HC08DR",
    historicalMpn: "SN74HC08D",
    addendum: "22-Dec-2026",
    description: "Quad two-input AND gate",
    keywords: ["and", "2-input"],
    sheet: "sn74hc08",
    revision: "SCLS081J",
    date: "February 2025",
    terminals: quadGates("AND"),
  }),
  ...logicPair({
    reelMpn: "SN74HC14DR",
    historicalMpn: "SN74HC14D",
    addendum: "22-Dec-2026",
    description: "Hex Schmitt-trigger inverter",
    keywords: ["schmitt", "inverter", "not"],
    sheet: "sn74hc14",
    revision: "SCLS085L",
    date: "February 2025",
    terminals: inverters("Schmitt-trigger input"),
  }),
  ...logicPair({
    reelMpn: "SN74HC164DR",
    historicalMpn: "SN74HC164D",
    addendum: "22-Dec-2026",
    description: "8-bit serial-in parallel-out shift register",
    keywords: ["sipo", "shift register"],
    sheet: "sn74hc164",
    revision: "SCLS115G",
    date: "September 2015",
    terminals: [
      ["A", "input", "Serial data gated by B"],
      ["B", "input", "Serial data gated by A"],
      output("QA", "Parallel output A"),
      output("QB", "Parallel output B"),
      output("QC", "Parallel output C"),
      output("QD", "Parallel output D"),
      ground,
      ["CLK", "input", "Rising-edge shift clock"],
      ["CLR", "input", "Active-low asynchronous clear"],
      output("QE", "Parallel output E"),
      output("QF", "Parallel output F"),
      output("QG", "Parallel output G"),
      output("QH", "Parallel output H"),
      supply,
    ],
  }),
  ...logicPair({
    reelMpn: "SN74HC138DR",
    historicalMpn: "SN74HC138D",
    addendum: "22-Dec-2026",
    description: "3-to-8 decoder and demultiplexer",
    keywords: ["decoder", "demux"],
    sheet: "sn74hc138",
    revision: "SCLS107G",
    date: "October 2021",
    terminals: [
      ["A", "input", "Least significant select bit"],
      ["B", "input", "Middle select bit"],
      ["C", "input", "Most significant select bit"],
      ["G2A", "input", "Active-low enable A"],
      ["G2B", "input", "Active-low enable B"],
      ["G1", "input", "Active-high enable"],
      output("Y7", "Active-low decoded output 7"),
      ground,
      output("Y6", "Active-low decoded output 6"),
      output("Y5", "Active-low decoded output 5"),
      output("Y4", "Active-low decoded output 4"),
      output("Y3", "Active-low decoded output 3"),
      output("Y2", "Active-low decoded output 2"),
      output("Y1", "Active-low decoded output 1"),
      output("Y0", "Active-low decoded output 0"),
      supply,
    ],
  }),
  ...logicPair({
    reelMpn: "SN74HC165DR",
    historicalMpn: "SN74HC165D",
    addendum: "5-Dec-2026",
    description: "8-bit parallel-load serial-out shift register",
    keywords: ["piso", "shift register"],
    sheet: "sn74hc165",
    revision: "SCLS116H",
    date: "December 2015",
    packageNote:
      "Drawing 4040047-6/M gives a 3.8–4.0 mm body. The 6.20 mm dimension on page 1 includes leads.",
    historicalStatus:
      "Historical TI code listed at https://www.ti.com/pdfs/logic/logiccrossref.pdf#page=58 and absent from the current package option addendum.",
    terminals: [
      ["SH/LD", "input", "High selects shift, low loads parallel data"],
      ["CLK", "input", "Rising-edge shift clock"],
      ["E", "input", "Parallel input E"],
      ["F", "input", "Parallel input F"],
      ["G", "input", "Parallel input G"],
      ["H", "input", "Parallel input H"],
      output("/QH", "Complementary serial output"),
      ground,
      output("QH", "Serial output"),
      ["SER", "input", "Serial data"],
      ["A", "input", "Parallel input A"],
      ["B", "input", "Parallel input B"],
      ["C", "input", "Parallel input C"],
      ["D", "input", "Parallel input D"],
      ["CLK INH", "input", "Active-high clock inhibit"],
      supply,
    ],
  }),
  ...logicPair({
    reelMpn: "SN74HC595DR",
    historicalMpn: "SN74HC595D",
    addendum: "18-Sep-2026",
    description: "8-bit serial-in shift register with three-state output register",
    keywords: ["sipo", "shift register", "latch"],
    sheet: "sn74hc595",
    revision: "SCLS041J",
    date: "October 2021",
    packageNote: "The DW package has a wider body.",
    historicalStatus:
      "Historical TI code listed at https://www.ti.com/pdfs/logic/logiccrossref.pdf#page=105 and absent from the current package option addendum.",
    terminals: [
      output("QB", "Three-state parallel output B"),
      output("QC", "Three-state parallel output C"),
      output("QD", "Three-state parallel output D"),
      output("QE", "Three-state parallel output E"),
      output("QF", "Three-state parallel output F"),
      output("QG", "Three-state parallel output G"),
      output("QH", "Three-state parallel output H"),
      ground,
      output("QH'", "Serial cascade output from shift register"),
      ["SRCLR", "input", "Active-low asynchronous shift register clear"],
      ["SRCLK", "input", "Rising-edge shift clock"],
      ["RCLK", "input", "Rising-edge storage register clock"],
      ["OE", "input", "Active-low parallel output enable"],
      ["SER", "input", "Serial data"],
      output("QA", "Three-state parallel output A"),
      supply,
    ],
  }),
  tiDevice({
    mpn: "TLC555CP",
    description: "CMOS 555 timer",
    category: "timer",
    keywords: ["monostable", "astable", "oscillator"],
    sheet: "tlc555",
    revision: "SLFS043K",
    date: "January 2026",
    footprintFamily: "dip",
    limitations: [
      "P package with 2.54 mm pitch and 7.62 mm rows. Allow for lead forming, 6.60 mm maximum body width and 5.08 mm height.",
      "CONT has an internal divider and can be left open or bypassed. Tie RESET to VDD when unused.",
    ],
    terminals: [
      ground,
      ["TRIG", "input", "Starts timing below half the control voltage"],
      output("OUT", "Timer output"),
      ["RESET", "input", "Active-low reset"],
      ["CONT", "input", "Comparator threshold control and bypass node", "optional"],
      ["THRES", "input", "Ends timing above the control voltage"],
      ["DISCH", "open-drain", "Timing capacitor discharge switch", "optional"],
      vdd,
    ],
  }),
  tiDevice({
    mpn: "CD4017BE",
    description: "CMOS decade counter with ten decoded outputs",
    category: "logic",
    keywords: ["counter", "divider", "4017"],
    sheet: "cd4017b",
    revision: "SCHS027C",
    date: "February 2004",
    footprintFamily: "dip",
    limitations: [
      pdipN,
      "Output names are decoded counts. The NC pins on the CD4022B diagram apply only to that device.",
    ],
    terminals: [
      output("5", "High for count 5"),
      output("1", "High for count 1"),
      output("0", "High for count 0"),
      output("2", "High for count 2"),
      output("6", "High for count 6"),
      output("7", "High for count 7"),
      output("3", "High for count 3"),
      ["VSS", "ground", "Supply return"],
      output("8", "High for count 8"),
      output("4", "High for count 4"),
      output("9", "High for count 9"),
      output("CARRY OUT", "Divide-by-ten cascade output"),
      ["CLOCK INHIBIT", "input", "Active-high count inhibit"],
      ["CLOCK", "input", "Advances on a rising edge when enabled"],
      ["RESET", "input", "Active-high reset to count zero"],
      vdd,
    ],
  }),
  tiDevice({
    mpn: "TL494CN",
    description: "Pulse-width modulation controller",
    category: "power-controller",
    keywords: ["pwm", "switching"],
    sheet: "tl494",
    revision: "SLVS074J",
    date: "September 2026",
    footprintFamily: "dip",
    limitations: [
      pdipN,
      "Each output transistor exposes both terminals. Connect both terminals of each channel in use.",
    ],
    terminals: [
      ["1IN+", "input", "Error amplifier 1 noninverting input"],
      ["1IN-", "input", "Error amplifier 1 inverting input"],
      ["FEEDBACK", "input", "PWM feedback input"],
      ["DTC", "input", "Dead-time control"],
      ["CT", "passive", "Oscillator timing capacitor"],
      ["RT", "passive", "Oscillator timing resistor"],
      ground,
      output("C1", "Output transistor 1 collector"),
      output("E1", "Output transistor 1 emitter"),
      output("E2", "Output transistor 2 emitter"),
      output("C2", "Output transistor 2 collector"),
      supply,
      ["OUTPUT CTRL", "input", "Selects single-ended or push-pull operation"],
      ["REF", "power-out", "Regulated 5 V reference", "optional"],
      ["2IN-", "input", "Error amplifier 2 inverting input"],
      ["2IN+", "input", "Error amplifier 2 noninverting input"],
    ],
  }),
  tiDevice({
    mpn: "LM348N",
    description: "Quad operational amplifier",
    category: "amplifier",
    keywords: ["op-amp", "opamp", "analog"],
    sheet: "lm348",
    revision: "SLOS058D",
    date: "December 2026",
    footprintFamily: "dip",
    limitations: [pdipN, "Both supply rails are required. VCC- is the negative supply."],
    terminals: [
      output("1OUT", "Amplifier 1 output"),
      ["1IN-", "input", "Amplifier 1 inverting input"],
      ["1IN+", "input", "Amplifier 1 noninverting input"],
      ["VCC+", "power-in", "Positive supply"],
      ["2IN+", "input", "Amplifier 2 noninverting input"],
      ["2IN-", "input", "Amplifier 2 inverting input"],
      output("2OUT", "Amplifier 2 output"),
      output("3OUT", "Amplifier 3 output"),
      ["3IN-", "input", "Amplifier 3 inverting input"],
      ["3IN+", "input", "Amplifier 3 noninverting input"],
      ["VCC-", "power-in", "Negative supply"],
      ["4IN+", "input", "Amplifier 4 noninverting input"],
      ["4IN-", "input", "Amplifier 4 inverting input"],
      output("4OUT", "Amplifier 4 output"),
    ],
  }),
];
