import { z } from "zod";

import type {
  BoardDocument,
  BoardOp,
  BoardPatch,
  AppSettings,
  KeybindingEntry,
  ClosedContour,
  Point2D,
} from "../../types.ts";
import { findPadNetConflicts } from "../footprints/pads.ts";
import { APP_ICON_IDS, THEME_IDS } from "../settings.ts";
import { polygonArea, sampleContourNm } from "./geometry.ts";
import { MM_TO_NM } from "./units.ts";

export const CURRENT_SCHEMA_VERSION = 1;

const number = z.number();
const positive = number.positive();
const nonnegative = number.nonnegative();
const count = z.int().positive();
const index = z.int().nonnegative();
const id = z.string().min(1);
const text = z.string();
const bool = z.boolean();
const coord = number
  .min(-Number.MAX_SAFE_INTEGER / MM_TO_NM)
  .max(Number.MAX_SAFE_INTEGER / MM_TO_NM);
const xy = { x: coord, y: coord };
const point = z.strictObject(xy);
const size = { widthMm: positive, heightMm: positive };
const side = z.enum(["top", "bottom"]);
const copper = z.enum(["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]);
const layer = z.enum([
  ...copper.options,
  "F.Mask",
  "B.Mask",
  "F.Paste",
  "B.Paste",
  "F.SilkS",
  "B.SilkS",
  "F.CrtYd",
  "B.CrtYd",
  "Edge.Cuts",
]);
const profile = z.enum([
  "jlcpcb-2l-std",
  "jlcpcb-2l-adv",
  "jlcpcb-4l-std",
  "jlcpcb-4l-adv",
  "pcbway-2l-std",
  "pcbway-4l-std",
  "generic-2l",
]);
const mount = z.enum(["smd", "tht", "hybrid", "mechanical"]);

export const appSettingsSchema = z.strictObject({
  theme: z.enum(THEME_IDS),
  appIcon: z.enum(APP_ICON_IDS),
  units: z.enum(["mm", "mil"]),
  gridMm: positive,
  snapEnabled: bool,
  autoUpdate: bool,
  fullFrameRate: bool,
  defaultFabProfile: profile,
  panAutoConnect: bool,
  showToolLabels: bool,
  showShortcuts: bool,
  showTips: bool,
}) satisfies z.ZodType<AppSettings>;
export const keybindingsSchema = z.array(
  z.strictObject({ command: id, key: id, when: text.optional() }),
) satisfies z.ZodType<KeybindingEntry[]>;

const meta = z.strictObject({
  name: text,
  revisionLabel: text,
  fabProfileId: profile,
  datum: point,
  author: text.optional(),
});
const stackup = z.strictObject({
  layers: z.literal([2, 4]),
  thicknessMm: positive,
  copperOz: z.literal([1, 2]),
  finish: z.enum(["enig", "hasl", "hasl-leadfree", "osp"]),
  maskColor: z.enum([
    "matte-black",
    "black",
    "green",
    "white",
    "matte-white",
    "red",
    "blue",
    "yellow",
    "purple",
  ]),
  silkColor: z.enum(["white", "black", "yellow"]),
  substrate: z.enum(["fr4", "aluminum"]),
});
const rules = z.strictObject({
  profileId: profile,
  qualified: z.enum(["experimental", "stable"]),
  effectiveDate: text,
  minTrackWidthMm: positive,
  minClearanceMm: nonnegative,
  minViaDiameterMm: positive,
  minViaDrillMm: positive,
  minAnnularRingMm: nonnegative,
  minHoleDiameterMm: positive,
  minHoleToHoleMm: nonnegative,
  minCopperToEdgeMm: nonnegative,
  minMaskSliverMm: nonnegative,
  minSilkWidthMm: positive,
  minSilkToPadMm: nonnegative,
  autoClipSilk: bool,
});
const net = z.strictObject({
  id,
  name: id,
  netClass: id,
  minWidthMm: positive.optional(),
  clearanceMm: nonnegative.optional(),
  viaDiameterMm: positive.optional(),
  viaDrillMm: positive.optional(),
});

function validContour(value: ClosedContour) {
  try {
    const last = value.edges.at(-1);
    if (!last || distinct(value.start, last.to)) {
      return false;
    }
    return polygonArea(sampleContourNm(value)) > 0;
  } catch {
    return false;
  }
}

function distinct(a: Point2D, b: Point2D) {
  return (
    Math.round(a.x * MM_TO_NM) !== Math.round(b.x * MM_TO_NM) ||
    Math.round(a.y * MM_TO_NM) !== Math.round(b.y * MM_TO_NM)
  );
}
const polygon = z
  .array(point)
  .min(3)
  .refine((points) => polygonArea(points) > 0, "Degenerate polygon");
const edge = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("line"), to: point }),
  z.strictObject({ kind: z.literal("arc"), mid: point, to: point }),
  z.strictObject({ kind: z.literal("bezier"), cp1: point, cp2: point, to: point }),
]);
const contour = z
  .strictObject({ start: point, edges: z.array(edge).min(1) })
  .refine(validContour, "Invalid contour");
const slot = z
  .strictObject({ id, start: point, end: point, widthMm: positive, plated: bool })
  .refine((value) => distinct(value.start, value.end), "Zero length slot");
const hole = z.strictObject({
  id,
  ...xy,
  drillMm: positive,
  padMm: positive.optional(),
  plated: bool,
  viaStitchCount: index.optional(),
  screwHeadMm: positive.optional(),
});
const feature = z.strictObject({
  id,
  kind: z.enum(["hanger-tab", "mouse-bite", "v-score"]),
  ...xy,
  ...size,
  rotDeg: number,
  holeCount: count.optional(),
  holeDiameterMm: positive.optional(),
  holePitchMm: positive.optional(),
});

const pad = z
  .strictObject({
    number: text,
    pinNumbers: z.array(id).min(2).optional(),
    ...xy,
    ...size,
    rotDeg: number,
    shape: z.enum(["rect", "roundrect", "circle", "oval", "trapezoid", "polygon"]),
    roundRectRatio: nonnegative.max(0.5).optional(),
    trapezoidDeltaMm: number.optional(),
    polygon: polygon.optional(),
    mount: z.enum(["smd", "tht", "npth"]),
    drillMm: positive.optional(),
    slotLengthMm: positive.optional(),
    maskExpandMm: number.optional(),
    pasteMarginMm: number.optional(),
    pasteSegmented: z.strictObject({ rows: count, cols: count, gapMm: nonnegative }).optional(),
    layers: z.array(layer),
  })
  .refine((p) => p.shape !== "polygon" || p.polygon !== undefined, "Missing polygon")
  .refine(
    (p) =>
      p.pinNumbers === undefined ||
      (p.mount !== "npth" &&
        new Set(p.pinNumbers).size === p.pinNumbers.length &&
        p.pinNumbers.includes(p.number)),
    "Invalid shared pad pinNumbers",
  );
const graphic = z.strictObject({
  layer,
  kind: z.enum(["line", "rect", "circle", "arc", "polygon", "text"]),
  points: z.array(point).optional(),
  center: point.optional(),
  radiusMm: positive.optional(),
  widthMm: nonnegative,
  fill: bool.optional(),
  text: text.optional(),
  fontSizeMm: positive.optional(),
});
const xyz = { ...xy, z: coord };
const transform = z.strictObject({ ...xyz, rx: number, ry: number, rz: number });
const box = { ...xyz, name: text.optional(), dx: positive, dy: positive, dz: positive };
const cylinder = {
  ...xyz,
  name: text.optional(),
  radiusMm: positive,
  heightMm: positive,
  axis: z.enum(["x", "y", "z"]).optional(),
};
const primitive = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("box"), ...box, rotDeg: number.optional(), color: text }),
  z.strictObject({ kind: z.literal("cylinder"), ...cylinder, color: text }),
  z.strictObject({ kind: z.literal("cutout-box"), ...box, clearanceMm: nonnegative }),
  z.strictObject({ kind: z.literal("cutout-cylinder"), ...cylinder, clearanceMm: nonnegative }),
]);
const model3d = z.strictObject({
  bodyHeightMm: nonnegative,
  envelopes: z.array(primitive),
  detailed: z.array(primitive),
  cutoutTools: z.array(primitive),
  stepOverridePath: text.optional(),
  stepOffset: transform.optional(),
});
const courtyard = z
  .strictObject({ minX: coord, minY: coord, maxX: coord, maxY: coord })
  .refine((b) => b.minX <= b.maxX && b.minY <= b.maxY, "Inverted courtyard");
const footprint = z.strictObject({
  id,
  name: id,
  family: text,
  mount,
  density: z.enum(["L", "N", "M"]).optional(),
  verified: bool,
  jlcpcbRotationOffsetDeg: number,
  pin1Pos: point.optional(),
  courtyard,
  pads: z.array(pad),
  graphics: z.array(graphic),
  model3d,
  provenance: z
    .strictObject({
      source: z.enum(["parametric", "editor", "kicad_mod"]),
      originPath: text.optional(),
      license: text.optional(),
      importedAt: text.optional(),
    })
    .optional(),
});
const component = z.strictObject({
  id,
  ref: id,
  value: text,
  footprintId: id,
  deviceId: id.optional(),
  ...xy,
  rotDeg: number,
  side,
  mount,
  locked: bool,
  dnp: bool,
  pinNets: z.record(id, id),
  sourcing: z
    .strictObject({
      lcsc: text.optional(),
      manufacturer: text.optional(),
      mpn: text.optional(),
      description: text.optional(),
    })
    .optional(),
  jlcpcbRotationOverrideDeg: number.optional(),
  model3dOverride: z.strictObject({ stepPath: id, offset: transform.optional() }).optional(),
});

const track = z
  .strictObject({
    id,
    netId: id,
    layer: copper,
    widthMm: positive,
    kind: z.enum(["line", "arc", "bezier"]),
    start: point,
    end: point,
    mid: point.optional(),
    cp1: point.optional(),
    cp2: point.optional(),
    teardrop: bool.optional(),
  })
  .refine((t) => distinct(t.start, t.end), "Zero length track")
  .refine(
    (t) => t.kind !== "arc" || (t.mid && polygonArea([t.start, t.mid, t.end]) > 0),
    "Invalid arc",
  )
  .refine((t) => t.kind !== "bezier" || (t.cp1 && t.cp2), "Missing control points");
const via = z
  .strictObject({
    id,
    netId: id,
    ...xy,
    diameterMm: positive,
    drillMm: positive,
    layers: z.tuple([copper, copper]),
    teardrop: bool.optional(),
  })
  .refine((v) => v.diameterMm > v.drillMm && v.layers[0] !== v.layers[1], "Invalid via");
const zone = z.strictObject({
  id,
  netId: id,
  layer: copper,
  priority: number,
  clearanceMm: nonnegative,
  thermalStyle: z.enum(["relief", "solid", "none"]),
  thermalGapMm: nonnegative,
  thermalSpokeMm: nonnegative,
  fillStyle: z.enum(["solid", "hatched"]),
  hatchPitchMm: positive.optional(),
  hatchWidthMm: positive.optional(),
  removeIslands: bool,
  outline: polygon,
  filledPolygons: z.array(polygon).optional(),
});
const ticks = { count, majorEvery: count, strokeWidthMm: positive };
const geometry = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("polygon"),
    points: polygon,
    holes: z.array(polygon).optional(),
  }),
  z.strictObject({
    kind: z.literal("polyline"),
    points: z.array(point).min(2),
    widthMm: positive,
    closed: bool.optional(),
  }),
  z.strictObject({
    kind: z.literal("text"),
    text,
    ...xy,
    fontSizeMm: positive,
    rotDeg: number,
    pill: bool.optional(),
    knockout: bool.optional(),
    fontFamily: text.optional(),
  }),
  z
    .strictObject({
      kind: z.literal("radial-ticks"),
      cx: coord,
      cy: coord,
      innerRadiusMm: nonnegative,
      outerRadiusMm: positive,
      ...ticks,
      startAngleDeg: number,
      endAngleDeg: number,
      majorLengthMm: positive,
      labels: z.array(text).optional(),
    })
    .refine((a) => a.innerRadiusMm < a.outerRadiusMm, "Inverted scale"),
  z.strictObject({
    kind: z.literal("linear-ruler"),
    ...xy,
    lengthMm: positive,
    rotDeg: number,
    ...ticks,
    tickHeightMm: positive,
  }),
  z.strictObject({
    kind: z.literal("halftone"),
    ...xy,
    ...size,
    dots: z.array(z.strictObject({ ...xy, r: positive })),
  }),
]);
const art = z.strictObject({
  id,
  name: text.optional(),
  finishRecipe: z.enum([
    "enig-gold",
    "raised-mask",
    "matte-substrate",
    "silkscreen",
    "light-window",
    "cutout",
  ]),
  side,
  geometry,
  anchorComponentId: id.optional(),
  anchorOffset: point.optional(),
  netId: id.optional(),
  isolatedCopper: bool.optional(),
  locked: bool.optional(),
});
const keepout = z.strictObject({
  id,
  layer: z.enum([...layer.options, "all-copper", "3d-envelope"]),
  shape: polygon,
  maxHeightMm: nonnegative.optional(),
  reason: text.optional(),
});

const documentShape = z.strictObject({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  revision: index,
  meta,
  stackup,
  board: z.strictObject({
    outline: contour,
    cutouts: z.array(contour),
    slots: z.array(slot),
    mountingHoles: z.array(hole),
    panelFeatures: z.array(feature),
  }),
  nets: z.array(net),
  components: z.array(component),
  footprints: z.record(id, footprint),
  routes: z.strictObject({ tracks: z.array(track), vias: z.array(via), zones: z.array(zone) }),
  art: z.array(art),
  keepouts: z.array(keepout),
  rules,
});

export function boardItems(doc: BoardDocument) {
  return [
    ...doc.board.slots,
    ...doc.board.mountingHoles,
    ...doc.board.panelFeatures,
    ...doc.nets,
    ...doc.components,
    ...Object.values(doc.footprints),
    ...doc.routes.tracks,
    ...doc.routes.vias,
    ...doc.routes.zones,
    ...doc.art,
    ...doc.keepouts,
  ];
}

function validReferences(doc: BoardDocument) {
  const nets = new Set(doc.nets.map((n) => n.id));
  const components = new Set(doc.components.map((c) => c.id));
  const routes = [...doc.routes.tracks, ...doc.routes.vias, ...doc.routes.zones];
  return (
    Object.entries(doc.footprints).every(([key, fp]) => key === fp.id) &&
    doc.components.every(
      (c) =>
        Object.hasOwn(doc.footprints, c.footprintId) &&
        Object.values(c.pinNets).every((n) => nets.has(n)),
    ) &&
    routes.every((r) => nets.has(r.netId)) &&
    doc.art.every(
      (a) =>
        (!a.anchorComponentId || components.has(a.anchorComponentId)) &&
        (!a.netId || nets.has(a.netId)),
    )
  );
}

function hasNoSharedPadNetConflicts(doc: BoardDocument) {
  return doc.components.every((c) => {
    const fp = doc.footprints[c.footprintId];
    return !fp || findPadNetConflicts(fp, c.pinNets).length === 0;
  });
}

function innerLayer(name: string) {
  return name === "In1.Cu" || name === "In2.Cu";
}

function usesInnerLayer(doc: BoardDocument) {
  const { tracks, vias, zones } = doc.routes;
  return (
    tracks.some((t) => innerLayer(t.layer)) ||
    vias.some((v) => v.layers.some(innerLayer)) ||
    zones.some((z) => innerLayer(z.layer)) ||
    doc.keepouts.some((k) => innerLayer(k.layer)) ||
    doc.components.some((c) => {
      const fp = doc.footprints[c.footprintId];
      return (
        fp?.pads.some((p) => p.mount === "smd" && p.layers.some(innerLayer)) ||
        fp?.graphics.some((g) => innerLayer(g.layer))
      );
    })
  );
}

export const boardDocumentSchema = documentShape
  .refine(
    (doc) => doc.stackup.layers === 4 || !usesInnerLayer(doc),
    "Inner copper or keepouts require a four-layer stackup",
  )
  .refine((doc) => {
    const ids = boardItems(doc).map((item) => item.id);
    return new Set(ids).size === ids.length;
  }, "Duplicate board ID")
  .refine(validReferences, {
    message: "Missing board reference",
    params: { missingReference: true },
  })
  .refine(
    hasNoSharedPadNetConflicts,
    "Conflicting nets assigned to shared physical pad",
  ) satisfies z.ZodType<BoardDocument>;

export const boardOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set-meta"), meta: meta.partial() }),
  z.strictObject({ op: z.literal("set-stackup"), stackup: stackup.partial() }),
  z.strictObject({ op: z.literal("set-rules"), rules: rules.partial() }),
  z.strictObject({ op: z.literal("set-outline"), outline: contour }),
  z.strictObject({ op: z.literal("add-cutout"), index: index.optional(), contour }),
  z.strictObject({ op: z.literal("remove-cutout"), index }),
  z.strictObject({ op: z.literal("add-slot"), slot }),
  z.strictObject({ op: z.literal("remove-slot"), id }),
  z.strictObject({ op: z.literal("add-mounting-hole"), hole }),
  z.strictObject({
    op: z.literal("update-mounting-hole"),
    id,
    patch: hole.omit({ id: true }).partial(),
  }),
  z.strictObject({ op: z.literal("remove-mounting-hole"), id }),
  z.strictObject({ op: z.literal("add-panel-feature"), feature }),
  z.strictObject({ op: z.literal("remove-panel-feature"), id }),
  z.strictObject({ op: z.literal("upsert-net"), net }),
  z.strictObject({ op: z.literal("remove-net"), id }),
  z.strictObject({ op: z.literal("upsert-footprint"), footprint }),
  z.strictObject({ op: z.literal("remove-footprint"), id }),
  z.strictObject({ op: z.literal("add-component"), component }),
  z.strictObject({
    op: z.literal("update-component"),
    id,
    patch: component.omit({ id: true }).partial(),
  }),
  z.strictObject({ op: z.literal("remove-component"), id }),
  z.strictObject({ op: z.literal("add-track"), track }),
  z.strictObject({ op: z.literal("remove-track"), id }),
  z.strictObject({ op: z.literal("add-via"), via }),
  z.strictObject({ op: z.literal("remove-via"), id }),
  z.strictObject({ op: z.literal("upsert-zone"), zone }),
  z.strictObject({ op: z.literal("remove-zone"), id }),
  z.strictObject({ op: z.literal("add-art"), art }),
  z.strictObject({ op: z.literal("update-art"), id, patch: art.omit({ id: true }).partial() }),
  z.strictObject({ op: z.literal("remove-art"), id }),
  z.strictObject({ op: z.literal("add-keepout"), keepout }),
  z.strictObject({ op: z.literal("remove-keepout"), id }),
]) satisfies z.ZodType<BoardOp>;

export const boardPatchSchema = z.strictObject({
  baseRevision: index,
  ops: z.array(boardOpSchema),
  label: text.optional(),
  source: z.enum(["ui", "pan", "script"]).optional(),
}) satisfies z.ZodType<BoardPatch>;

export type BoardParseResult =
  | { ok: true; document: BoardDocument; readOnly: boolean; readOnlyReason?: string }
  | {
      ok: true;
      readOnly: true;
      unsupportedLayout: true;
      document: z.infer<typeof header>;
      readOnlyReason: string;
    }
  | { ok: false; error: string };

const header = z.looseObject({ schemaVersion: index });

function migrateV0(raw: z.infer<typeof header>) {
  return { revision: 0, art: [], keepouts: [], ...raw, schemaVersion: 1 };
}

const futureShape = documentShape.extend({ schemaVersion: index });

function hasBoardShape(raw: unknown): raw is BoardDocument {
  const result = futureShape.safeParse(raw);
  return result.success || result.error.issues.every((issue) => issue.code === "unrecognized_keys");
}

export function parseBoardDocument(raw: unknown): BoardParseResult {
  const version = header.safeParse(raw);
  if (!version.success) {
    return { ok: false, error: version.error.message };
  }
  const { schemaVersion } = version.data;
  if (schemaVersion > CURRENT_SCHEMA_VERSION) {
    return parseFuture(version.data);
  }
  const parsed = boardDocumentSchema.safeParse(schemaVersion === 0 ? migrateV0(version.data) : raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.message };
  }
  return { ok: true, document: parsed.data, readOnly: false };
}

function parseFuture(raw: z.infer<typeof header>): BoardParseResult {
  const readOnlyReason = `Schema version ${raw.schemaVersion} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`;
  const document = structuredClone(raw);
  if (hasBoardShape(document)) {
    return { ok: true, readOnly: true, document, readOnlyReason };
  }
  return { ok: true, readOnly: true, document, readOnlyReason, unsupportedLayout: true };
}

function sortedFields(_key: string, value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

type BoardItem = ReturnType<typeof boardItems>[number];

export function sameBoardItem(before: BoardItem, after: BoardItem) {
  return (
    before === after || JSON.stringify(before, sortedFields) === JSON.stringify(after, sortedFields)
  );
}

export function serializeBoardDocument(doc: BoardDocument) {
  return `${JSON.stringify(doc, sortedFields, 2)}\n`;
}
