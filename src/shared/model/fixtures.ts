import type {
  ArtItem,
  BoardDocument,
  BodyPrimitive3D,
  ComponentInstance,
  DesignRules,
  EmbeddedFootprint,
  FabProfileId,
  Net,
  Pad,
  Point2D,
} from "../../types.ts";
import { roundedRectContour, rectContour } from "./geometry.ts";
import { CURRENT_SCHEMA_VERSION } from "./schema.ts";

function designRules(profileId: FabProfileId): DesignRules {
  return {
    profileId,
    qualified: "experimental",
    effectiveDate: "2026-12-15",
    minTrackWidthMm: 0.15,
    minClearanceMm: 0.15,
    minViaDiameterMm: 0.6,
    minViaDrillMm: 0.3,
    minAnnularRingMm: 0.13,
    minHoleDiameterMm: 0.3,
    minHoleToHoleMm: 0.5,
    minCopperToEdgeMm: 0.3,
    minMaskSliverMm: 0.1,
    minSilkWidthMm: 0.15,
    minSilkToPadMm: 0.15,
    autoClipSilk: true,
  };
}

export function createEmptyBoard(name = "Untitled"): BoardDocument {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision: 0,
    meta: { name, revisionLabel: "A", fabProfileId: "jlcpcb-2l-std", datum: { x: 0, y: 0 } },
    stackup: {
      layers: 2,
      thicknessMm: 1.6,
      copperOz: 1,
      finish: "enig",
      maskColor: "matte-black",
      silkColor: "white",
      substrate: "fr4",
    },
    board: {
      outline: rectContour(0, 0, 64, 40),
      cutouts: [],
      slots: [],
      mountingHoles: [],
      panelFeatures: [],
    },
    nets: [],
    components: [],
    footprints: {},
    routes: { tracks: [], vias: [], zones: [] },
    art: [],
    keepouts: [],
    rules: designRules("jlcpcb-2l-std"),
  };
}

function nets(names: string[]): Net[] {
  return names.map((name) => ({
    id: name,
    name,
    netClass: ["GND", "3V3"].includes(name) ? "power" : "signal",
  }));
}

function through(number: string, x: number, y: number, drillMm = 1): Pad {
  const widthMm = drillMm + 0.8;
  return {
    number,
    x,
    y,
    drillMm,
    widthMm,
    heightMm: widthMm,
    shape: number === "1" ? "rect" : "circle",
    rotDeg: 0,
    mount: "tht",
    layers: ["F.Cu", "B.Cu", "F.Mask", "B.Mask"],
  };
}

function smd(number: string, x: number, y: number, widthMm = 1, heightMm = 1.2): Pad {
  return {
    number,
    x,
    y,
    widthMm,
    heightMm,
    shape: "rect",
    rotDeg: 0,
    mount: "smd",
    layers: ["F.Cu", "F.Paste", "F.Mask"],
  };
}

interface PackageBody {
  width: number;
  depth: number;
  height: number;
  offset?: Point2D;
  color?: string;
}

function footprint(id: string, family: string, pads: Pad[], body: PackageBody): EmbeddedFootprint {
  const { width: dx, depth: dy, height: dz, offset = { x: 0, y: 0 }, color = "#29292b" } = body;
  const envelope: BodyPrimitive3D = { kind: "box", ...offset, z: dz / 2, dx, dy, dz, color };
  const [pin] = pads;
  const courtyard = {
    minX: offset.x - dx / 2 - 0.25,
    minY: offset.y - dy / 2 - 0.25,
    maxX: offset.x + dx / 2 + 0.25,
    maxY: offset.y + dy / 2 + 0.25,
  };
  for (const p of pads) {
    courtyard.minX = Math.min(courtyard.minX, p.x - p.widthMm / 2 - 0.25);
    courtyard.maxX = Math.max(courtyard.maxX, p.x + p.widthMm / 2 + 0.25);
    courtyard.minY = Math.min(courtyard.minY, p.y - p.heightMm / 2 - 0.25);
    courtyard.maxY = Math.max(courtyard.maxY, p.y + p.heightMm / 2 + 0.25);
  }
  return {
    id,
    name: id,
    family,
    mount: pin?.mount === "tht" ? "tht" : "smd",
    verified: false,
    jlcpcbRotationOffsetDeg: 0,
    pin1Pos: pin ? { x: pin.x, y: pin.y } : undefined,
    courtyard,
    pads,
    graphics: [],
    model3d: { bodyHeightMm: dz, envelopes: [envelope], detailed: [envelope], cutoutTools: [] },
    provenance: { source: "parametric" },
  };
}

function encoderPads() {
  return [
    through("1", -2.5, -7.5),
    through("2", 0, -7.5),
    through("3", 2.5, -7.5),
    through("4", -2.5, 7),
    through("5", 2.5, 7),
    through("6", -5.6, 0, 2.2),
    through("7", 5.6, 0, 2.2),
  ];
}

function encoder() {
  const fp = footprint("EC11", "encoder", encoderPads(), {
    width: 12,
    depth: 11,
    height: 6.5,
    color: "#aaa9a1",
  });
  const shaft: BodyPrimitive3D = {
    kind: "cylinder",
    x: 0,
    y: 0,
    z: 13.5,
    radiusMm: 3,
    heightMm: 14,
    color: "#d1d2cb",
  };
  fp.model3d.bodyHeightMm = 20.5;
  fp.model3d.envelopes.push(shaft);
  fp.model3d.detailed.push(shaft);
  fp.model3d.cutoutTools.push({
    kind: "cutout-cylinder",
    x: 0,
    y: 0,
    z: 13.5,
    radiusMm: 3.5,
    heightMm: 14,
    clearanceMm: 0.25,
  });
  return fp;
}

function header() {
  const pads = Array.from({ length: 8 }, (_, i) => through(String(i + 1), 0, (3.5 - i) * 2.54));
  return footprint("HDR-1x08-RA", "header", pads, {
    width: 9,
    depth: 20.32,
    height: 2.54,
    offset: { x: 3.5, y: 0 },
  });
}

function chip(id: string, family: string) {
  return footprint(id, family, [smd("1", -1, 0), smd("2", 1, 0)], {
    width: 2,
    depth: 1.25,
    height: 0.8,
  });
}

function dialFootprints() {
  const diode = chip("LED-0805", "led");
  diode.graphics.push({
    kind: "line",
    layer: "F.SilkS",
    widthMm: 0.2,
    points: [
      { x: -1.9, y: -0.8 },
      { x: -1.9, y: 0.8 },
    ],
  });
  const button = footprint(
    "TACT-6",
    "switch",
    [
      through("1", -3.25, 2.25),
      through("2", 3.25, 2.25),
      through("3", -3.25, -2.25),
      through("4", 3.25, -2.25),
    ],
    { width: 6, depth: 6, height: 4.3 },
  );
  return {
    dial: encoder(),
    button,
    connector: header(),
    diode,
    resistor: chip("R-0805", "resistor"),
  };
}

function part(
  ref: string,
  fp: EmbeddedFootprint,
  x: number,
  y: number,
  pins: string[],
): ComponentInstance {
  const pinNets = Object.fromEntries(pins.map((net, i) => [String(i + 1), net]));
  return {
    id: ref,
    ref,
    value: fp.name,
    footprintId: fp.id,
    x,
    y,
    side: "top",
    rotDeg: 0,
    mount: fp.mount,
    locked: false,
    dnp: false,
    pinNets,
  };
}

function dialParts(doc: BoardDocument) {
  const fps = dialFootprints();
  const { dial, button, connector, diode, resistor } = fps;
  const names = ["GND", "3V3", "ENC_A", "ENC_B", "ENC_SW", "KEY1", "KEY2", "KEY3"];
  doc.nets = nets(names);
  doc.footprints = Object.fromEntries(Object.values(fps).map((fp) => [fp.id, fp]));
  doc.components = [
    part("SW_ENC1", dial, 19, 20, ["ENC_A", "GND", "ENC_B", "ENC_SW", "GND", "GND", "GND"]),
    ...[1, 2, 3].map((i) =>
      part(`SW${i}`, button, 43, 33 - i * 8, [`KEY${i}`, "GND", `KEY${i}`, "GND"]),
    ),
    part("J1", connector, 61, 20, names),
    { ...part("D1", diode, 52, 15, ["GND", "KEY3"]), side: "bottom", rotDeg: 90 },
    { ...part("R_DNP", resistor, 52, 21, ["3V3", "KEY3"]), dnp: true, value: "1k" },
  ];
}

function hatch(_: unknown, i: number): ArtItem {
  const x = 34 + i * 0.52;
  return {
    id: `hatch-${i}`,
    name: "ENIG hatch",
    side: "top",
    finishRecipe: "enig-gold",
    isolatedCopper: true,
    geometry: {
      kind: "polyline",
      points: [
        { x, y: 5 },
        { x: x + 2, y: 8 },
      ],
      widthMm: 0.2,
    },
  };
}

function radialScale(anchor: ComponentInstance): ArtItem {
  return {
    id: "scale",
    name: "Dial scale",
    anchorComponentId: anchor.id,
    anchorOffset: { x: 0, y: 0 },
    side: "top",
    finishRecipe: "silkscreen",
    geometry: {
      kind: "radial-ticks",
      cx: anchor.x,
      cy: anchor.y,
      innerRadiusMm: 12,
      outerRadiusMm: 13.5,
      count: 41,
      startAngleDeg: -60,
      endAngleDeg: 240,
      majorEvery: 5,
      majorLengthMm: 2.5,
      strokeWidthMm: 0.2,
    },
  };
}

function dialArt(anchor: ComponentInstance): ArtItem[] {
  return [
    radialScale(anchor),
    {
      id: "window",
      name: "Backlight",
      finishRecipe: "light-window",
      side: "top",
      geometry: {
        kind: "polygon",
        points: [
          { x: 51, y: 25 },
          { x: 56, y: 25 },
          { x: 56, y: 29 },
          { x: 51, y: 29 },
        ],
      },
    },
    ...Array.from({ length: 6 }, hatch),
  ];
}

export function createDialReferenceBoard(): BoardDocument {
  const doc = createEmptyBoard("Dial Board");
  doc.board.outline = roundedRectContour(64, 40, 4);
  doc.board.mountingHoles = [
    { id: "H1", x: 5, y: 35, drillMm: 3, plated: false },
    { id: "H2", x: 59, y: 5, drillMm: 3, plated: false },
  ];
  doc.board.slots = [
    { id: "slot", start: { x: 43.6, y: 35 }, end: { x: 50, y: 35 }, widthMm: 1.6, plated: false },
  ];
  dialParts(doc);
  const [anchor] = doc.components;
  if (anchor) {
    doc.art = dialArt(anchor);
  }
  return doc;
}

function fourLayerBlank() {
  const doc = createEmptyBoard("ESP32-C3");
  doc.stackup.layers = 4;
  doc.meta.fabProfileId = "jlcpcb-4l-std";
  doc.rules = designRules(doc.meta.fabProfileId);
  doc.board.outline = roundedRectContour(48, 32, 2);
  return doc;
}

export function createEsp32ReferenceBoard(): BoardDocument {
  const doc = fourLayerBlank();
  const names = ["GND", "3V3", "TX", "RX", "SDA", "SCL", "EN", "GPIO9"];
  const pads = Array.from({ length: 16 }, (_, i) =>
    smd(String(i + 1), i < 8 ? -8 : 8, (3.5 - (i % 8)) * 1.5, 2, 0.9),
  );
  const module = footprint("ESP32-C3", "module", pads, { width: 16, depth: 18, height: 3.2 });
  const connector = header();
  const bypass = chip("C-0805", "capacitor");
  doc.footprints = Object.fromEntries([module, connector, bypass].map((fp) => [fp.id, fp]));
  doc.nets = nets(names);
  doc.components = [
    part("U1", module, 17, 20, names),
    part("J1", connector, 45, 16, names),
    { ...part("C1", bypass, 6, 16, ["3V3", "GND"]), value: "100nF" },
  ];
  return doc;
}
