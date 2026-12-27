import type {
  BodyPrimitive3D,
  EmbeddedFootprint,
  IpcDensity,
  MountType,
  Pad,
  Point2D,
} from "../../types.ts";
import {
  COLORS,
  DENSITY_PARAM,
  IPC_FILLETS,
  IPC_THT,
  type FootprintDraft,
  type FootprintFamily,
  type FootprintParams,
  type Size,
  assembleFootprint,
  box3d,
  cutoutBox,
  cutoutCylinder,
  cylinder3d,
  densityOf,
  dualRowPads,
  enumNumber,
  flag,
  fmt,
  mm,
  npthPad,
  num,
  pick,
  rowPoints,
  smdPad,
  text,
  thtLand,
  thtPad,
  toeDelta,
  withoutPaste,
} from "./ipc7351.ts";

interface PadSite {
  number: string;
  at: Point2D;
}

const sites = (numbers: string[], points: Point2D[]): PadSite[] =>
  numbers.map((number, i) => ({ number, at: points[i] ?? { x: 0, y: 0 } }));

const quad = (x: number, y: number): Point2D[] => [
  { x: -x, y },
  { x, y },
  { x: -x, y: -y },
  { x, y: -y },
];

function thtSites(list: PadSite[], lead: number, density: IpcDensity): Pad[] {
  const land = thtLand(lead, density);
  return list.map((site) =>
    thtPad({ ...site, size: { w: land.pad, h: land.pad }, drill: land.drill }),
  );
}

const smdSites = (list: PadSite[], size: Size): Pad[] =>
  list.map((site) => smdPad({ ...site, size, shape: "rect" }));

interface TactVariant {
  mount: MountType;
  pads: (density: IpcDensity) => Pad[];
  body: Size;
  height: number;
  stem: BodyPrimitive3D;
}

const topStem = (radius: number, z: number): BodyPrimitive3D =>
  cutoutCylinder({ at: { x: 0, y: 0 }, z, radius, height: 20, axis: "z", name: "tact-stem" });

const sideStem = (front: number, size: Size, z: number): BodyPrimitive3D =>
  cutoutBox({
    at: { x: 0, y: front - 10 },
    z,
    size: { w: size.w, h: 20 },
    dz: size.h,
    name: "tact-stem",
  });

// The switch joins the two legs across its long axis, so each row is one contact.
const TACT_LEGS = ["1", "1", "2", "2"];

const TACT_VARIANTS: Record<string, TactVariant> = {
  "6x6": {
    mount: "tht",
    pads: (density) => thtSites(sites(TACT_LEGS, quad(3.25, 2.25)), 0.8, density),
    body: { w: 6, h: 6 },
    height: 3.5,
    stem: topStem(1.75, 3.5),
  },
  "4.5x4.5": {
    mount: "smd",
    pads: () => smdSites(sites(TACT_LEGS, quad(3, 1.25)), { w: 1.2, h: 0.8 }),
    body: { w: 4.5, h: 4.5 },
    height: 3.5,
    stem: topStem(1.3, 2.5),
  },
  side: {
    mount: "smd",
    pads: () => [
      ...smdSites(
        sites(
          ["1", "2"],
          [
            { x: -2.25, y: 1 },
            { x: 2.25, y: 1 },
          ],
        ),
        { w: 1, h: 1.2 },
      ),
      ...smdSites(
        sites(
          ["MP", "MP"],
          [
            { x: -3.4, y: -0.8 },
            { x: 3.4, y: -0.8 },
          ],
        ),
        { w: 0.8, h: 1.4 },
      ),
    ],
    body: { w: 6, h: 3.5 },
    height: 3.5,
    stem: sideStem(-1.75, { w: 2.4, h: 1.5 }, 1),
  },
  "evq-p": {
    mount: "smd",
    pads: () => [
      ...smdSites(
        sites(
          ["1", "2"],
          [
            { x: -1.45, y: 0.75 },
            { x: 1.45, y: 0.75 },
          ],
        ),
        { w: 0.7, h: 1 },
      ),
      ...smdSites(
        sites(
          ["MP", "MP"],
          [
            { x: -1.9, y: -0.65 },
            { x: 1.9, y: -0.65 },
          ],
        ),
        { w: 0.8, h: 0.9 },
      ),
    ],
    body: { w: 3.5, h: 2.9 },
    height: 1.35,
    stem: sideStem(-1.45, { w: 1.2, h: 0.8 }, 0.3),
  },
};

function generateTact(params: FootprintParams): EmbeddedFootprint {
  const name = text(params, "variant");
  const variant = pick(TACT_VARIANTS, name);
  const density = densityOf(params);
  return assembleFootprint({
    name: `SW_Tactile_${name}_${density}`,
    family: "tact-switch",
    packageKey: `tact-${name}`,
    mount: variant.mount,
    density,
    pads: variant.pads(density),
    body: { size: variant.body, height: variant.height, color: COLORS.body },
    courtyardExcess: IPC_THT[density].courtyard,
    cutoutTools: [variant.stem],
  });
}

interface KeySwitch {
  center: number;
  pegs: Point2D[];
  peg: number;
  pins: Point2D[];
  lead: number;
  socketHole: number;
  socketPads: Point2D[];
  socketPad: Size;
  body: Size;
  height: number;
  plate: { size: Size; z: number };
  keycap: { size: Size; z: number };
}

const KEY_SWITCHES: Record<string, KeySwitch> = {
  mx: {
    center: 4,
    pegs: [
      { x: -5.08, y: 0 },
      { x: 5.08, y: 0 },
    ],
    peg: 1.7,
    pins: [
      { x: -3.81, y: 2.54 },
      { x: 2.54, y: 5.08 },
    ],
    lead: 1.3,
    socketHole: 3.05,
    socketPads: [
      { x: -7.085, y: 2.54 },
      { x: 5.842, y: 5.08 },
    ],
    socketPad: { w: 2.55, h: 2.5 },
    body: { w: 15.6, h: 15.6 },
    height: 11.6,
    plate: { size: { w: 14, h: 14 }, z: 3.5 },
    keycap: { size: { w: 18, h: 18 }, z: 6.6 },
  },
  choc: {
    center: 3.45,
    pegs: [
      { x: -5.5, y: 0 },
      { x: 5.5, y: 0 },
    ],
    peg: 1.9,
    pins: [
      { x: 0, y: 5.9 },
      { x: 5, y: 3.8 },
    ],
    lead: 1,
    socketHole: 3,
    socketPads: [
      { x: -3.275, y: 5.9 },
      { x: 8.275, y: 3.8 },
    ],
    socketPad: { w: 2.6, h: 2.6 },
    body: { w: 15, h: 15 },
    height: 8,
    plate: { size: { w: 13.8, h: 13.8 }, z: 1 },
    keycap: { size: { w: 17.5, h: 16.5 }, z: 5 },
  },
};

const onBottom = (pad: Pad): Pad => ({ ...pad, layers: ["B.Cu", "B.Paste", "B.Mask"] });

function keyPads(key: KeySwitch, hotswap: boolean, density: IpcDensity): Pad[] {
  const holes = [
    npthPad({ at: { x: 0, y: 0 }, drill: key.center }),
    ...key.pegs.map((at) => npthPad({ at, drill: key.peg })),
  ];
  if (!hotswap) {
    return [...holes, ...thtSites(sites(["1", "2"], key.pins), key.lead, density)];
  }
  const sockets = key.pins.map((at) => npthPad({ at, drill: key.socketHole }));
  const lands = smdSites(sites(["1", "2"], key.socketPads), key.socketPad);
  return [...holes, ...sockets, ...lands.map(onBottom)];
}

function keyCutouts(key: KeySwitch): BodyPrimitive3D[] {
  return [
    cutoutBox({
      at: { x: 0, y: 0 },
      z: key.plate.z,
      size: key.plate.size,
      dz: 1.5,
      name: "switch-plate",
    }),
    cutoutBox({
      at: { x: 0, y: 0 },
      z: key.keycap.z,
      size: key.keycap.size,
      dz: 20,
      name: "switch-stem",
    }),
  ];
}

function generateKeySwitch(params: FootprintParams): EmbeddedFootprint {
  const type = text(params, "type");
  const key = pick(KEY_SWITCHES, type);
  const hotswap = text(params, "mount") === "hotswap";
  const density = densityOf(params);
  return assembleFootprint({
    name: `SW_${type === "mx" ? "Cherry_MX" : "Kailh_Choc"}_${hotswap ? "Hotswap" : "Soldered"}_${density}`,
    family: "key-switch",
    packageKey: `key-${type}`,
    mount: hotswap ? "hybrid" : "tht",
    density,
    pads: keyPads(key, hotswap, density),
    body: { size: key.body, height: key.height, color: COLORS.body },
    courtyardExcess: IPC_THT[density].courtyard,
    silk: false,
    cutoutTools: keyCutouts(key),
  });
}

function slideSwitch(density: IpcDensity): Partial<FootprintDraft> {
  const lugs = [-4.1, 4.1].map((x) =>
    thtPad({
      number: "MP",
      at: { x, y: 0 },
      size: { w: 1.8, h: 2.6 },
      drill: 1,
      slot: 1.8,
      shape: "oval",
    }),
  );
  return {
    pads: [
      ...thtSites(sites(["1", "2", "3"], rowPoints("bottom", 3, 2, 0)), 0.7, density),
      ...lugs,
    ],
    body: { size: { w: 8.6, h: 3.6 }, height: 3.5, color: COLORS.metal },
    cutoutTools: [
      cutoutBox({
        at: { x: 0, y: 0 },
        z: 3.5,
        size: { w: 5, h: 2 },
        dz: 20,
        name: "slide-actuator",
      }),
    ],
  };
}

function toggleSwitch(density: IpcDensity): Partial<FootprintDraft> {
  return {
    pads: thtSites(sites(["1", "2", "3"], rowPoints("bottom", 3, 4.7, 0)), 1.4, density),
    body: { size: { w: 13, h: 8 }, height: 10, color: COLORS.metal },
    detailed: [
      box3d({
        at: { x: 0, y: 0 },
        z: 0,
        size: { w: 13, h: 8 },
        dz: 10,
        color: COLORS.body,
        name: "body",
      }),
      cylinder3d({
        at: { x: 0, y: 0 },
        z: 10,
        radius: 3,
        height: 9,
        axis: "z",
        color: COLORS.metal,
        name: "bushing",
      }),
    ],
    cutoutTools: [
      cutoutCylinder({
        at: { x: 0, y: 0 },
        z: 10,
        radius: 3.2,
        height: 20,
        axis: "z",
        name: "toggle-bushing",
      }),
    ],
  };
}

function generateSwitch(params: FootprintParams): EmbeddedFootprint {
  const kind = text(params, "kind");
  const density = densityOf(params);
  const layout = kind === "toggle" ? toggleSwitch(density) : slideSwitch(density);
  return assembleFootprint({
    ...layout,
    name: `SW_${kind === "toggle" ? "Toggle_SPDT" : "Slide_SPDT"}_${density}`,
    family: "switch",
    packageKey: `switch-${kind}`,
    mount: "tht",
    density,
    pads: layout.pads ?? [],
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
  });
}

interface ShaftSpec {
  housing: Size;
  housingHeight: number;
  bushing: number;
  shaft: number;
  shaftHeight: number;
  name: string;
}

function shaftCutout(spec: ShaftSpec): BodyPrimitive3D {
  const height = spec.shaftHeight - spec.housingHeight + 10;
  const at = { x: 0, y: 0 };
  return cutoutCylinder({
    at,
    axis: "z",
    z: spec.housingHeight,
    radius: spec.bushing,
    height,
    name: spec.name,
  });
}

function shaftModel(spec: ShaftSpec): Pick<FootprintDraft, "detailed" | "cutoutTools"> {
  const at = { x: 0, y: 0 };
  const bushingHeight = Math.min(5, spec.shaftHeight - spec.housingHeight - 1);
  const top = spec.housingHeight + bushingHeight;
  const column = { at, axis: "z" as const, color: COLORS.metal };
  return {
    detailed: [
      box3d({
        at,
        z: 0,
        size: spec.housing,
        dz: spec.housingHeight,
        color: COLORS.metal,
        name: "housing",
      }),
      cylinder3d({
        ...column,
        z: spec.housingHeight,
        radius: spec.bushing,
        height: bushingHeight,
        name: "bushing",
      }),
      cylinder3d({
        ...column,
        z: top,
        radius: spec.shaft,
        height: spec.shaftHeight - top,
        name: "shaft",
      }),
    ],
    cutoutTools: [shaftCutout(spec)],
  };
}

function ec11Pads(withSwitch: boolean, density: IpcDensity): Pad[] {
  const encoder = sites(["A", "C", "B"], rowPoints("bottom", 3, 2.5, 7.5));
  const push = withSwitch
    ? sites(
        ["S1", "S2"],
        [
          { x: -2.5, y: 7 },
          { x: 2.5, y: 7 },
        ],
      )
    : [];
  const tabs = [-5.7, 5.7].map((x) =>
    thtPad({
      number: "MP",
      at: { x, y: 0 },
      size: { w: 3.2, h: 4 },
      drill: 2,
      slot: 2.8,
      shape: "oval",
    }),
  );
  return [...thtSites([...encoder, ...push], 0.8, density), ...tabs];
}

function generateEc11(params: FootprintParams): EmbeddedFootprint {
  const withSwitch = flag(params, "switch");
  const shaftHeight = num(params, "shaftHeight");
  const density = densityOf(params);
  const housing = { w: 11.7, h: 12 };
  return assembleFootprint({
    ...shaftModel({
      housing,
      housingHeight: 6.5,
      bushing: 3.5,
      shaft: 3,
      shaftHeight,
      name: "ec11-shaft",
    }),
    name: `RotaryEncoder_EC11${withSwitch ? "E-Switch" : ""}_Vertical_H${fmt(shaftHeight)}mm_${density}`,
    family: "ec11",
    packageKey: "ec11",
    mount: "tht",
    density,
    pads: ec11Pads(withSwitch, density),
    body: { size: housing, height: shaftHeight, color: COLORS.metal },
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
    pin1Number: "A",
  });
}

function potPads(density: IpcDensity): Pad[] {
  const tab = { size: { w: 2, h: 3 }, drill: 1.2, slot: 2.2, shape: "oval" as const };
  return [
    ...thtSites(sites(["1", "2", "3"], rowPoints("bottom", 3, 2.5, 6.5)), 0.8, density),
    ...[-4.4, 4.4].map((x) => thtPad({ ...tab, number: "MP", at: { x, y: 0.5 } })),
  ];
}

function generatePot(params: FootprintParams): EmbeddedFootprint {
  const shaftHeight = num(params, "shaftHeight");
  const density = densityOf(params);
  const housing = { w: 9.5, h: 11 };
  return assembleFootprint({
    ...shaftModel({
      housing,
      housingHeight: 6.8,
      bushing: 3.5,
      shaft: 3,
      shaftHeight,
      name: "pot-shaft",
    }),
    name: `Potentiometer_9mm_Vertical_H${fmt(shaftHeight)}mm_${density}`,
    family: "potentiometer",
    packageKey: "pot-9mm",
    mount: "tht",
    density,
    pads: potPads(density),
    body: { size: housing, height: shaftHeight, color: COLORS.metal },
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
  });
}

function generateFader(params: FootprintParams): EmbeddedFootprint {
  const travel = enumNumber(params, "travel");
  const density = densityOf(params);
  const length = travel + 15;
  const x = length / 2 - 2;
  const pins = sites(
    ["1", "2", "3", "MP"],
    [
      { x: -x, y: -3 },
      { x, y: -3 },
      { x, y: 3 },
      { x: -x, y: 3 },
    ],
  );
  return assembleFootprint({
    name: `Fader_${fmt(travel)}mm_Travel_${density}`,
    family: "fader",
    packageKey: "fader",
    mount: "tht",
    density,
    pads: thtSites(pins, 0.8, density),
    body: { size: { w: length, h: 9 }, height: 7, color: COLORS.metal },
    courtyardExcess: IPC_THT[density].courtyard,
    pin1Mark: true,
    cutoutTools: [
      cutoutBox({
        at: { x: 0, y: 0 },
        z: 7,
        size: { w: travel + 2, h: 1.6 },
        dz: 20,
        name: "fader-slot",
      }),
    ],
  });
}

interface DisplayModule {
  size: Size;
  holes: Point2D;
  header: number;
  headerY: number;
  glass: Size;
  active: Size;
  activeY: number;
}

const DISPLAYS: Record<string, DisplayModule> = {
  "oled-0.96": {
    size: { w: 27.3, h: 27.8 },
    holes: { x: 11.75, y: 11.9 },
    header: 4,
    headerY: 12,
    glass: { w: 26.7, h: 19.3 },
    active: { w: 21.74, h: 11.2 },
    activeY: -0.6,
  },
  "oled-1.3": {
    size: { w: 35.4, h: 33.5 },
    holes: { x: 15.2, y: 14.25 },
    header: 4,
    headerY: 14.5,
    glass: { w: 34.5, h: 23 },
    active: { w: 29.42, h: 14.7 },
    activeY: -1,
  },
  "lcd-1.54": {
    size: { w: 31, h: 40 },
    holes: { x: 13, y: 17.5 },
    header: 8,
    headerY: 18,
    glass: { w: 31, h: 33 },
    active: { w: 27.72, h: 27.72 },
    activeY: -1.5,
  },
};

const DISPLAY_STANDOFF = 2.5;

function displayModel(module: DisplayModule): Pick<FootprintDraft, "detailed" | "cutoutTools"> {
  const pcbTop = DISPLAY_STANDOFF + 1.2;
  const glassAt = { x: 0, y: module.activeY };
  return {
    detailed: [
      box3d({
        at: { x: 0, y: 0 },
        z: DISPLAY_STANDOFF,
        size: module.size,
        dz: 1.2,
        color: COLORS.pcb,
        name: "module-pcb",
      }),
      box3d({
        at: glassAt,
        z: pcbTop,
        size: module.glass,
        dz: 1.5,
        color: COLORS.glass,
        name: "glass",
      }),
    ],
    cutoutTools: [
      cutoutBox({
        at: glassAt,
        z: pcbTop + 1.5,
        size: module.active,
        dz: 20,
        name: "display-window",
      }),
    ],
  };
}

function generateDisplay(params: FootprintParams): EmbeddedFootprint {
  const name = text(params, "module");
  const module = pick(DISPLAYS, name);
  const density = densityOf(params);
  const header = thtSites(
    sites(
      Array.from({ length: module.header }, (_, i) => String(i + 1)),
      rowPoints("bottom", module.header, 2.54, -module.headerY),
    ),
    0.8,
    density,
  );
  const holes = [-1, 1].flatMap((sx) =>
    [-1, 1].map((sy) =>
      npthPad({ at: { x: sx * module.holes.x, y: sy * module.holes.y }, drill: 2.2 }),
    ),
  );
  return assembleFootprint({
    ...displayModel(module),
    name: `Display_${name}_Module_${density}`,
    family: "display",
    packageKey: `display-${name}`,
    mount: "tht",
    density,
    pads: [...header, ...holes],
    body: { size: module.size, height: DISPLAY_STANDOFF + 2.7, color: COLORS.pcb },
    courtyardExcess: IPC_THT[density].courtyard,
    silk: false,
  });
}

interface CrystalSize {
  pads: 2 | 4;
  pad: Size;
  at: Point2D;
  body: Size;
  height: number;
}

const CRYSTALS: Record<string, CrystalSize> = {
  "2016": {
    pads: 4,
    pad: { w: 0.9, h: 0.8 },
    at: { x: 0.725, y: 0.55 },
    body: { w: 2, h: 1.6 },
    height: 0.5,
  },
  "3225": {
    pads: 4,
    pad: { w: 1.4, h: 1.15 },
    at: { x: 1.1, y: 0.8 },
    body: { w: 3.2, h: 2.5 },
    height: 0.8,
  },
  "5032": {
    pads: 2,
    pad: { w: 2, h: 2.4 },
    at: { x: 1.85, y: 0 },
    body: { w: 5, h: 3.2 },
    height: 1.2,
  },
};

function crystalPads(crystal: CrystalSize, density: IpcDensity): Pad[] {
  const grow = toeDelta("leadless", density);
  const size = { w: crystal.pad.w + grow, h: crystal.pad.h };
  const x = crystal.at.x + grow / 2;
  if (crystal.pads === 2) {
    return smdSites(
      sites(
        ["1", "2"],
        [
          { x: -x, y: 0 },
          { x, y: 0 },
        ],
      ),
      size,
    );
  }
  const { y } = crystal.at;
  return smdSites(
    sites(
      ["1", "2", "3", "4"],
      [
        { x: -x, y: -y },
        { x, y: -y },
        { x, y },
        { x: -x, y },
      ],
    ),
    size,
  );
}

function generateCrystal(params: FootprintParams): EmbeddedFootprint {
  const size = text(params, "size");
  const crystal = pick(CRYSTALS, size);
  const density = densityOf(params);
  return assembleFootprint({
    name: `Crystal_SMD_${size}-${crystal.pads}Pin_${density}`,
    family: "crystal",
    packageKey: `crystal-${size}`,
    mount: "smd",
    density,
    pads: crystalPads(crystal, density),
    body: { size: crystal.body, height: crystal.height, color: COLORS.metal },
    courtyardExcess: IPC_FILLETS.leadless[density].courtyard,
    pin1Mark: true,
  });
}

const COIN_HOLDER: Size = { w: 23, h: 21 };

function coinCellPads(): Pad[] {
  const tab = { size: { w: 2.6, h: 3.8 }, shape: "rect" as const };
  const minus = smdPad({
    number: "2",
    at: { x: 0, y: 0 },
    size: { w: 10, h: 10 },
    shape: "circle",
  });
  return [
    ...[-13.2, 13.2].map((x) => smdPad({ ...tab, number: "1", at: { x, y: 0 } })),
    withoutPaste(minus),
  ];
}

function coinCellModel(): Pick<FootprintDraft, "detailed" | "cutoutTools"> {
  const at = { x: 0, y: 0 };
  return {
    detailed: [
      box3d({ at, z: 0, size: COIN_HOLDER, dz: 4.2, color: COLORS.body, name: "holder" }),
      cylinder3d({
        at,
        z: 0.6,
        radius: 10,
        height: 3.2,
        axis: "z",
        color: COLORS.metal,
        name: "coin",
      }),
    ],
    cutoutTools: [
      cutoutCylinder({ at, z: 4.2, radius: 10.5, height: 10, axis: "z", name: "battery-door" }),
    ],
  };
}

function generateCoinCell(): EmbeddedFootprint {
  return assembleFootprint({
    ...coinCellModel(),
    name: "BatteryHolder_CR2032_SMD",
    family: "cr2032-holder",
    packageKey: "cr2032",
    mount: "smd",
    pads: coinCellPads(),
    body: { size: COIN_HOLDER, height: 4.2, color: COLORS.body },
    courtyardExcess: 0.25,
  });
}

interface CellSpec {
  body: Size;
  height: number;
  pinSpan: number;
  cellLength: number;
  cellRadius: number;
  drill: number;
  wrapColor: string;
}

const CYLINDRICAL_CELLS: Record<string, CellSpec> = {
  "18650": {
    body: { w: 77, h: 20.6 },
    height: 14.5,
    pinSpan: 72.4,
    cellLength: 65,
    cellRadius: 9,
    drill: 1.6,
    wrapColor: "#2e6fb8",
  },
  "21700": {
    body: { w: 82.6, h: 23.8 },
    height: 16.5,
    pinSpan: 78,
    cellLength: 70,
    cellRadius: 10.5,
    drill: 1.7,
    wrapColor: "#2c8c64",
  },
};

function cellCradleBoxes(spec: CellSpec) {
  const half = spec.body.w / 2;
  const wall: Size = { w: 2.2, h: spec.body.h };
  const dz = spec.height - 2.5;
  return [
    box3d({ at: { x: 0, y: 0 }, z: 0, size: spec.body, dz: 2.5, color: COLORS.body, name: "base" }),
    box3d({
      at: { x: -half + 1.1, y: 0 },
      z: 2.5,
      size: wall,
      dz,
      color: COLORS.body,
      name: "pos",
    }),
    box3d({ at: { x: half - 1.1, y: 0 }, z: 2.5, size: wall, dz, color: COLORS.body, name: "neg" }),
  ];
}

function cylindricalCellModel(spec: CellSpec): Pick<FootprintDraft, "detailed" | "cutoutTools"> {
  const z = 2.5 + spec.cellRadius;
  const start = -spec.cellLength / 2;
  const bay = { w: spec.body.w + 2, h: spec.body.h + 2 };
  return {
    detailed: [
      ...cellCradleBoxes(spec),
      cylinder3d({
        at: { x: start, y: 0 },
        z,
        radius: spec.cellRadius,
        height: spec.cellLength,
        axis: "x",
        color: spec.wrapColor,
        name: "cell",
      }),
      cylinder3d({
        at: { x: start - 1.4, y: 0 },
        z,
        radius: 3.4,
        height: 1.4,
        axis: "x",
        color: COLORS.metal,
        name: "pos-cap",
      }),
    ],
    cutoutTools: [
      cutoutBox({ at: { x: 0, y: 0 }, z: spec.height, size: bay, dz: 12, name: "bay" }),
    ],
  };
}

function generateCylindricalCell(params: FootprintParams): EmbeddedFootprint {
  const cell = text(params, "cell");
  const spec = pick(CYLINDRICAL_CELLS, cell);
  const halfPin = spec.pinSpan / 2;
  const size = { w: spec.drill * 2, h: spec.drill * 2 };
  const pads = [
    thtPad({ number: "1", at: { x: -halfPin, y: 0 }, size, drill: spec.drill }),
    thtPad({ number: "2", at: { x: halfPin, y: 0 }, size, drill: spec.drill }),
  ];
  return assembleFootprint({
    ...cylindricalCellModel(spec),
    name: `BatteryHolder_${cell}_THT`,
    family: "battery-holder",
    packageKey: `cell-${cell}`,
    mount: "tht",
    pads,
    body: { size: spec.body, height: spec.height, color: COLORS.body },
    courtyardExcess: 0.5,
  });
}

function openRing(radius: number): Point2D[] {
  return Array.from({ length: 33 }, (_, i) => {
    const angle = (10 + i * 10.625) * (Math.PI / 180);
    return { x: mm(radius * Math.cos(angle)), y: mm(radius * Math.sin(angle)) };
  });
}

/** Open ground ring: solid copper under the port would cover the sound hole. */
function portRing(): Pad {
  const [inner, outer] = [0.48, 0.75];
  return {
    ...smdPad({ number: "G", at: { x: 0, y: 0 }, size: { w: 2 * outer, h: 2 * outer } }),
    shape: "polygon",
    polygon: [...openRing(outer), ...openRing(inner).toReversed()],
  };
}

function micPort(bottom: boolean): Pick<FootprintDraft, "pads" | "cutoutTools"> {
  const at = { x: 0, y: 0 };
  const port = { at, radius: 0.5, axis: "z" as const, name: "mic-port" };
  if (!bottom) {
    return { pads: [], cutoutTools: [cutoutCylinder({ ...port, z: 0.98, height: 20 })] };
  }
  return {
    pads: [portRing(), npthPad({ at, drill: 0.5 })],
    cutoutTools: [cutoutCylinder({ ...port, z: -20, height: 18 })],
  };
}

function generateMic(params: FootprintParams): EmbeddedFootprint {
  const bottom = text(params, "port") === "bottom";
  const port = micPort(bottom);
  return assembleFootprint({
    name: `MEMS_Mic_3.5x2.65mm_${bottom ? "BottomPort" : "TopPort"}`,
    family: "mems-mic",
    packageKey: "mems-mic",
    mount: "smd",
    pads: [...dualRowPads(6, 0.9, { length: 0.6, width: 0.5, rowSpan: 2.5 }), ...port.pads],
    body: { size: { w: 3.5, h: 2.65 }, height: 0.98, color: COLORS.metal },
    courtyardExcess: 0.25,
    pin1Mark: true,
    cutoutTools: port.cutoutTools,
  });
}

const keysOf = (table: Record<string, unknown>): string[] => Object.keys(table);

export const HMI_FAMILIES: FootprintFamily[] = [
  {
    id: "tact-switch",
    label: "Tactile switch",
    group: "hmi",
    mount: "hybrid",
    keywords: ["tact", "tactile", "button", "push", "switch", "evq-p", "panasonic"],
    params: [
      { key: "variant", kind: "enum", default: "6x6", options: keysOf(TACT_VARIANTS) },
      DENSITY_PARAM,
    ],
    generate: generateTact,
  },
  {
    id: "key-switch",
    label: "Kailh Choc / Cherry MX key switch",
    group: "hmi",
    mount: "hybrid",
    keywords: ["key", "keyboard", "mx", "cherry", "choc", "kailh", "hotswap", "mechanical"],
    params: [
      { key: "type", kind: "enum", default: "mx", options: keysOf(KEY_SWITCHES) },
      { key: "mount", kind: "enum", default: "soldered", options: ["soldered", "hotswap"] },
      DENSITY_PARAM,
    ],
    generate: generateKeySwitch,
  },
  {
    id: "switch",
    label: "Slide / toggle switch",
    group: "hmi",
    mount: "tht",
    keywords: ["slide", "toggle", "spdt", "switch", "power"],
    params: [
      { key: "kind", kind: "enum", default: "slide", options: ["slide", "toggle"] },
      DENSITY_PARAM,
    ],
    generate: generateSwitch,
  },
  {
    id: "ec11",
    label: "EC11 rotary encoder",
    group: "hmi",
    mount: "tht",
    keywords: ["encoder", "rotary", "ec11", "knob", "alps"],
    params: [
      { key: "switch", kind: "boolean", default: true },
      { key: "shaftHeight", kind: "number", default: 20, min: 12, max: 30 },
      DENSITY_PARAM,
    ],
    generate: generateEc11,
  },
  {
    id: "potentiometer",
    label: "9 mm potentiometer",
    group: "hmi",
    mount: "tht",
    keywords: ["potentiometer", "pot", "knob", "rk09k", "ptv09a", "9mm"],
    params: [{ key: "shaftHeight", kind: "number", default: 15, min: 10, max: 30 }, DENSITY_PARAM],
    generate: generatePot,
  },
  {
    id: "fader",
    label: "Slide potentiometer / fader",
    group: "hmi",
    mount: "tht",
    keywords: ["fader", "slider", "slide", "potentiometer"],
    params: [
      { key: "travel", kind: "enum", default: "30", options: ["15", "20", "30", "45", "60"] },
      DENSITY_PARAM,
    ],
    generate: generateFader,
  },
  {
    id: "display",
    label: "OLED / LCD module",
    group: "hmi",
    mount: "tht",
    keywords: ["display", "oled", "lcd", "screen", "ssd1306", "sh1106", "st7789"],
    params: [
      { key: "module", kind: "enum", default: "oled-0.96", options: keysOf(DISPLAYS) },
      DENSITY_PARAM,
    ],
    generate: generateDisplay,
  },
  {
    id: "crystal",
    label: "SMD crystal",
    group: "hmi",
    mount: "smd",
    keywords: ["crystal", "xtal", "oscillator", "resonator"],
    params: [
      { key: "size", kind: "enum", default: "3225", options: keysOf(CRYSTALS) },
      DENSITY_PARAM,
    ],
    generate: generateCrystal,
  },
  {
    id: "cr2032-holder",
    label: "CR2032 coin cell holder",
    group: "hmi",
    mount: "smd",
    keywords: ["battery", "coin", "cr2032", "holder", "rtc"],
    params: [],
    generate: generateCoinCell,
  },
  {
    id: "battery-holder",
    label: "18650 / 21700 Li-ion cell holder",
    group: "hmi",
    mount: "tht",
    keywords: ["battery", "18650", "21700", "li-ion", "holder", "sled", "power"],
    params: [{ key: "cell", kind: "enum", default: "18650", options: ["18650", "21700"] }],
    generate: generateCylindricalCell,
  },
  {
    id: "mems-mic",
    label: "MEMS microphone",
    group: "hmi",
    mount: "smd",
    keywords: ["microphone", "mic", "mems", "i2s", "pdm", "audio"],
    params: [{ key: "port", kind: "enum", default: "bottom", options: ["bottom", "top"] }],
    generate: generateMic,
  },
];
