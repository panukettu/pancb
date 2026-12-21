import { rotatePoint } from "../../shared/art/geometry.ts";
import { generateHangerTabFeature, importSanitizedSvg } from "../../shared/art/index.ts";
import {
  type FamilyGroup,
  type FootprintFamilyInfo,
  type FootprintParams,
  type ParamSpec,
  generateFootprint,
  listFootprintFamilies,
  padMatchesPin,
  padPinNumbers,
} from "../../shared/footprints/index.ts";
import { contourBBox, rectContour, roundedRectContour } from "../../shared/model/index.ts";
import { createComponent, nextRef } from "../../shared/model/placement.ts";
import type {
  ArtGeometry,
  ArtItem,
  BoardDocument,
  BoardOp,
  BoardSide,
  BoardSlot,
  ClosedContour,
  ComponentInstance,
  EmbeddedFootprint,
  FinishRecipe,
  MountingHole,
  Point2D,
} from "../../types.ts";
import {
  defaultMarkForPart,
  detachArtOps,
  markSpec,
  rotateArtGeometry,
  silkscreenMarkOps,
} from "./silkscreen-marks.ts";
import type {
  ContextAction,
  FinishPreset,
  HoleSize,
  PartCategory,
  RecipeSwatch,
  SelectionTarget,
} from "./types.ts";
import { boardCenter } from "./view-model.ts";

export const PART_CATEGORIES: Record<PartCategory, FamilyGroup[]> = {
  "HMI & Synth": ["hmi"],
  Connectors: ["connectors"],
  Passives: ["smd-passives", "tht-passives"],
  ICs: ["leaded-ics", "arrays", "discretes"],
  Mechanical: ["mechanical"],
};
const REF_PREFIX: Record<PartCategory, string> = {
  "HMI & Synth": "SW",
  Connectors: "J",
  Passives: "R",
  ICs: "U",
  Mechanical: "H",
};
export const FINISH_PRESETS: FinishPreset[] = [
  {
    label: "TE Matte Black + ENIG Gold",
    maskColor: "matte-black",
    finish: "enig",
    silkColor: "white",
  },
  {
    label: "OP-1 Matte White + Gold",
    maskColor: "matte-white",
    finish: "enig",
    silkColor: "black",
  },
  { label: "Studio Green + HASL", maskColor: "green", finish: "hasl-leadfree", silkColor: "white" },
  { label: "Midnight Blue + ENIG", maskColor: "blue", finish: "enig", silkColor: "white" },
  { label: "Signal Red + Gold", maskColor: "red", finish: "enig", silkColor: "white" },
  {
    label: "Matte Black + Black Silk",
    maskColor: "matte-black",
    finish: "enig",
    silkColor: "black",
  },
  {
    label: "Royal Purple + ENIG",
    maskColor: "purple",
    finish: "enig",
    silkColor: "white",
  },
];
export const RECIPE_SWATCHES: RecipeSwatch[] = [
  { recipe: "enig-gold", label: "ENIG Gold", color: "#d9a938" },
  { recipe: "raised-mask", label: "Raised Mask", color: "#3a3a36" },
  { recipe: "matte-substrate", label: "Matte", color: "#b9a77f" },
  { recipe: "silkscreen", label: "Silk", color: "#f4f3ee" },
  { recipe: "light-window", label: "Light Window", color: "#fff3c4" },
  { recipe: "cutout", label: "Cutout", color: "#efeee9" },
];
export const HOLE_SIZES: HoleSize[] = [
  { label: "M2 2.2", drillMm: 2.2 },
  { label: "M2.5 2.7", drillMm: 2.7 },
  { label: "M3 3.2", drillMm: 3.2 },
  { label: "M4 4.3", drillMm: 4.3 },
];
const FILLETS = [0, 2, 4, 6];

interface PartCardEntry {
  family: FootprintFamilyInfo;
  footprint: EmbeddedFootprint;
}
const categoryCardsCache = new Map<PartCategory, readonly PartCardEntry[]>();

export function partCards(category: PartCategory) {
  const cached = categoryCardsCache.get(category);
  if (cached) {
    return cached;
  }
  const groups = PART_CATEGORIES[category];
  const cards = listFootprintFamilies()
    .filter((family) => groups.includes(family.group))
    .map((family) => ({ family, footprint: generateFootprint(family.id) }));
  categoryCardsCache.set(category, cards);
  return cards;
}

export const CONNECTOR_FILTERS = ["All", "JST", "Molex", "USB", "Headers", "Terminals"] as const;
export type ConnectorFilter = (typeof CONNECTOR_FILTERS)[number];

function connectorGroup(id: string): ConnectorFilter {
  if (id.startsWith("jst")) {
    return "JST";
  }
  if (id.startsWith("molex-")) {
    return "Molex";
  }
  if (id.includes("usb")) {
    return "USB";
  }
  if (id.includes("header") || ["edac-140", "grove"].includes(id)) {
    return "Headers";
  }
  return id.includes("terminal") ? "Terminals" : "All";
}

function contactPitch(fp: EmbeddedFootprint) {
  const pitch = /_P(?<mm>\d+(?:\.\d+)?)mm/u.exec(fp.name)?.groups?.["mm"];
  if (pitch) {
    return Number(pitch);
  }
  if (!["usb-c", "micro-usb", "amass-xt30u"].includes(fp.family)) {
    return undefined;
  }
  const contacts = fp.pads.filter((p) => p.number && p.number !== "S1");
  const gaps = contacts.slice(1).map((p, i) => Math.abs(p.x - (contacts[i]?.x ?? p.x)));
  const steps = gaps.filter((gap) => gap > 0).toSorted((a, b) => a - b);
  return steps[Math.floor(steps.length / 2)];
}

function pinCount(fp: EmbeddedFootprint) {
  const pins = /(?:_|-)(?<pins>\d+)(?:P_|-1EP)/u.exec(fp.name)?.groups?.["pins"];
  if (pins) {
    return Number(pins);
  }
  const contacts = fp.pads.filter(
    (p) => p.number && p.number !== "MP" && !(fp.family === "micro-usb" && p.number === "S1"),
  );
  return new Set(contacts.map((p) => p.number)).size;
}

function millimeters(pitch: number) {
  return `${pitch.toFixed(Math.round(pitch * 1000) % 10 === 0 ? 2 : 3)}mm`;
}
const specCache = new WeakMap<EmbeddedFootprint, string>();

export function partSpec(fp: EmbeddedFootprint) {
  const cached = specCache.get(fp);
  if (cached !== undefined) {
    return cached;
  }
  const pitch = contactPitch(fp);
  const count = pinCount(fp);
  const spec = [count && `${count}P`, pitch && millimeters(pitch), fp.mount.toUpperCase()]
    .filter(Boolean)
    .join(" · ");
  specCache.set(fp, spec);
  return spec;
}

export const PART_GROUPS = Object.keys(PART_CATEGORIES).filter((c): c is PartCategory =>
  Object.hasOwn(PART_CATEGORIES, c),
);
function pitchChoices(family: FootprintFamilyInfo) {
  const pitch = family.params.find((p) => p.key === "pitch");
  return pitch?.kind === "enum" ? pitch.options : [];
}
export interface CatalogPart extends PartCardEntry {
  category: PartCategory;
  group: ConnectorFilter;
  pitches: readonly string[];
  search: string;
}
let catalogCache: readonly CatalogPart[] | null = null;

export function partCatalog(): readonly CatalogPart[] {
  if (catalogCache) {
    return catalogCache;
  }
  catalogCache = PART_GROUPS.flatMap((category) =>
    partCards(category).map(({ family, footprint }) => ({
      category,
      family,
      footprint,
      group: connectorGroup(family.id),
      pitches: pitchChoices(family),
      search: [family.label, family.id, ...family.keywords, partSpec(footprint)]
        .join(" ")
        .toLowerCase(),
    })),
  );
  return catalogCache;
}

function supports(spec: ParamSpec, value: number) {
  if (spec.kind === "enum") {
    return spec.options.some((option) => Number(option) === value);
  }
  return (
    spec.kind === "number" &&
    value >= spec.min &&
    value <= spec.max &&
    value % (spec.multipleOf ?? 1) === 0
  );
}

function pinVariant(family: FootprintFamilyInfo, count: number) {
  const pins = family.params.find((s) => s.key === "pins" || s.key === "pinsPerRow");
  if (!pins) {
    return undefined;
  }
  if (supports(pins, count)) {
    return { [pins.key]: pins.kind === "enum" ? String(count) : count };
  }
  if (pins.key === "pinsPerRow" && supports(pins, count / 2)) {
    return { rows: 2, pinsPerRow: count / 2 };
  }
  return undefined;
}

function searchTokens(query: string) {
  const term = query
    .trim()
    .toLowerCase()
    .replace(/(?<![.\d])(?<count>\d+)\s*-?pins?\b/gu, "$<count>p");
  const tokens = term.split(/\s+/u);
  const pins = tokens.find((t) => /^\d+p$/u.test(t));
  const pitch = tokens.find((t) => /^\d+(?:\.\d+(?:mm)?|mm)$/u.test(t));
  return {
    term,
    words: tokens.filter((t) => t !== pins && t !== pitch),
    count: Number(pins?.slice(0, -1)),
    pitch,
    millimeters: Number(pitch?.replace("mm", "")),
  };
}
function requestedVariant(
  card: CatalogPart,
  { count, pitch, millimeters: mm }: ReturnType<typeof searchTokens>,
): Partial<FootprintParams> | undefined {
  const option = card.pitches.find((p) => Number(p) === mm);
  if (pitch && !option && !card.search.includes(pitch)) {
    return undefined;
  }
  const pins = count && pinCount(card.footprint) !== count ? pinVariant(card.family, count) : {};
  return option && pins ? { ...pins, pitch: option } : pins;
}
export function searchParts(
  cards: readonly CatalogPart[],
  category: PartCategory,
  group: ConnectorFilter,
  query: string,
) {
  const tokens = searchTokens(query);
  const results = [];
  for (const card of cards) {
    const matches = tokens.term
      ? tokens.words.every((word) => card.search.includes(word))
      : card.category === category && (group === "All" || card.group === group);
    const params = matches && requestedVariant(card, tokens);
    if (params) {
      results.push({ ...card, params });
    }
  }
  return results;
}

export function staggerPoint(doc: BoardDocument): Point2D {
  const center = boardCenter(doc);
  const n = doc.components.length + doc.board.mountingHoles.length + doc.art.length;
  const column = n % 4;
  const row = Math.trunc(n / 4) % 3;
  return { x: center.x + (column - 1.5) * 4, y: center.y + (1 - row) * 4 };
}

export function placePartOps(
  doc: BoardDocument,
  footprint: EmbeddedFootprint,
  category: PartCategory,
  side: BoardSide,
  at?: Point2D,
  rotDeg?: number,
): BoardOp[] {
  const embedded = Object.hasOwn(doc.footprints, footprint.id);
  const component = createComponent(doc, footprint, {
    prefix: REF_PREFIX[category],
    side,
    at,
    rotDeg,
  });
  const upsert: BoardOp[] = embedded ? [] : [{ op: "upsert-footprint", footprint }];
  return [...upsert, { op: "add-component", component }];
}

export function addedIds(ops: BoardOp[]) {
  return ops.flatMap((op) => {
    if (op.op === "add-component") {
      return [op.component.id];
    }
    if (op.op === "add-art") {
      return [op.art.id];
    }
    if (op.op === "add-mounting-hole") {
      return [op.hole.id];
    }
    return op.op === "add-slot" ? [op.slot.id] : [];
  });
}

export function presetOps(preset: FinishPreset): BoardOp[] {
  const { maskColor, finish, silkColor } = preset;
  return [{ op: "set-stackup", stackup: { maskColor, finish, silkColor } }];
}

/** Reflects an import across its own centre so bottom-side artwork reads from the bottom. */
function flipGeometry(g: ArtGeometry, mirror: number): ArtGeometry {
  const flip = (points: Point2D[]) => points.map((p) => ({ x: mirror - p.x, y: p.y }));
  if (g.kind === "polygon") {
    return { ...g, points: flip(g.points), holes: g.holes?.map(flip) };
  }
  return g.kind === "polyline" ? { ...g, points: flip(g.points) } : g;
}

export function svgImportOps(text: string, point: Point2D, side: BoardSide, recipe: FinishRecipe) {
  const parsed = importSanitizedSvg(text, { ...point, side, defaultRecipe: recipe, recipeMap: {} });
  if (!parsed.ok) {
    throw new Error(parsed.errors.join(" · "));
  }
  const mirror = parsed.bounds.minX + parsed.bounds.maxX;
  return parsed.items.map((item): BoardOp => ({
    op: "add-art",
    art: {
      ...item,
      id: crypto.randomUUID(),
      finishRecipe: recipe,
      geometry: side === "bottom" ? flipGeometry(item.geometry, mirror) : item.geometry,
      isolatedCopper: true,
    },
  }));
}

export function holeOps(
  doc: BoardDocument,
  at?: Point2D,
  drillMm = 3.2,
  plated = false,
): BoardOp[] {
  const hole: MountingHole = {
    ...(at ?? staggerPoint(doc)),
    id: crypto.randomUUID(),
    drillMm,
    plated,
  };
  return [{ op: "add-mounting-hole", hole }];
}

export function slotOps(
  doc: BoardDocument,
  at?: Point2D,
  rotDeg = 0,
  lengthMm = 6,
  widthMm = 1,
  plated = false,
): BoardOp[] {
  const center = at ?? staggerPoint(doc);
  const half = rotatePoint({ x: lengthMm / 2, y: 0 }, rotDeg);
  const slot: BoardSlot = {
    id: crypto.randomUUID(),
    start: { x: center.x - half.x, y: center.y - half.y },
    end: { x: center.x + half.x, y: center.y + half.y },
    widthMm,
    plated,
  };
  return [{ op: "add-slot", slot }];
}

export function cutoutOps(doc: BoardDocument): BoardOp[] {
  const { x, y } = boardCenter(doc);
  return [{ op: "add-cutout", contour: rectContour(x - 3, y - 2, 6, 4) }];
}

function topEdgeIndex(shape: ClosedContour, y: number) {
  const { edges, start } = shape;
  return edges.findIndex(
    (e, i) => e.kind === "line" && e.to.y === y && (edges[i - 1]?.to ?? start).y === y,
  );
}

function tabOutline(shape: ClosedContour, tab: Point2D[], y: number) {
  const { edges, start } = shape;
  const index = topEdgeIndex(shape, y);
  const from = edges[index - 1]?.to ?? start;
  const to = edges[index]?.to;
  const { x } = topCenter(shape);
  if (!to || Math.min(from.x, to.x) > x - 7 || Math.max(from.x, to.x) < x + 7) {
    throw new Error("Hanger requires a 14 mm straight top edge");
  }
  const path = [...tab.slice(1), ...tab.slice(0, 1)];
  const points = from.x > to.x ? path : path.toReversed();
  const insert = points.map((p) => ({ kind: "line" as const, to: p }));
  return { start, edges: edges.toSpliced(index, 0, ...insert) };
}

function topCenter(shape: ClosedContour) {
  const b = contourBBox(shape);
  return { x: (b.minX + b.maxX) / 2, y: b.maxY };
}

export function hangerOps(doc: BoardDocument): BoardOp[] {
  const { outline } = doc.board;
  const { x, y } = topCenter(outline);
  const tab = generateHangerTabFeature({
    id: crypto.randomUUID(),
    x,
    y,
    rotDeg: 0,
    widthMm: 14,
    heightMm: 9,
    bitePitchMm: Math.max(0.8, doc.rules.minHoleToHoleMm + 0.55),
  });
  return [
    { op: "set-outline", outline: tabOutline(outline, tab.outline, y) },
    { op: "add-panel-feature", feature: tab.tab },
    ...tab.drills.map((hole): BoardOp => ({ op: "add-mounting-hole", hole })),
    ...tab.slots.map((slot): BoardOp => ({ op: "add-slot", slot })),
  ];
}

export function filletRadius(doc: BoardDocument) {
  const { outline } = doc.board;
  const b = contourBBox(outline);
  return outline.edges.some((e) => e.kind === "arc") ? outline.start.x - b.minX : 0;
}

function filletOps(doc: BoardDocument, radius: number): BoardOp[] {
  const b = contourBBox(doc.board.outline);
  const origin = { x: b.minX, y: b.minY };
  const outline = roundedRectContour(b.maxX - b.minX, b.maxY - b.minY, radius, origin);
  return [{ op: "set-outline", outline }];
}

function boardActions(doc: BoardDocument): ContextAction[] {
  const radius = filletRadius(doc);
  return [
    ...FILLETS.map((r) => ({
      label: `R${r}`,
      pressed: Math.abs(radius - r) < 0.01,
      ops: () => filletOps(doc, r),
    })),
    { label: "Add Cutout", ops: () => cutoutOps(doc) },
    { label: "Add Slot", ops: () => slotOps(doc) },
    { label: "Hanger Tab", ops: () => hangerOps(doc) },
  ];
}

function unlockFirst(item: { id: string; locked?: boolean }, kind: "component" | "art"): BoardOp[] {
  if (!item.locked) {
    return [];
  }
  const { id } = item;
  return kind === "component"
    ? [{ op: "update-component", id, patch: { locked: false } }]
    : [{ op: "update-art", id, patch: { locked: false } }];
}

function patchPart(part: ComponentInstance, patch: Partial<ComponentInstance>) {
  return (): BoardOp[] => [{ op: "update-component", id: part.id, patch }];
}

function duplicate(doc: BoardDocument, part: ComponentInstance): BoardOp[] {
  const prefix = /^[A-Z]+/iu.exec(part.ref)?.[0] ?? "U";
  const component = {
    ...part,
    id: crypto.randomUUID(),
    ref: nextRef(doc, prefix.toUpperCase()),
    x: part.x + 3,
    y: part.y - 3,
    locked: false,
  };
  return [{ op: "add-component", component }];
}

function removePartOps(doc: BoardDocument, part: ComponentInstance): BoardOp[] {
  const anchored = doc.art.filter((a) => a.anchorComponentId === part.id);
  return [
    ...anchored.flatMap((a): BoardOp[] => [
      ...unlockFirst(a, "art"),
      { op: "remove-art", id: a.id },
    ]),
    ...unlockFirst(part, "component"),
    { op: "remove-component", id: part.id },
  ];
}

const oppositeSide = (side: BoardSide): BoardSide => (side === "top" ? "bottom" : "top");

/** Marks anchored to a part move to the other face with it. */
export function flipPartOps(doc: BoardDocument, part: ComponentInstance): BoardOp[] {
  const marks = doc.art.filter((a) => a.anchorComponentId === part.id);
  return [
    { op: "update-component", id: part.id, patch: { side: oppositeSide(part.side) } },
    ...marks.flatMap((mark): BoardOp[] => [
      ...unlockFirst(mark, "art"),
      {
        op: "update-art",
        id: mark.id,
        patch: { side: oppositeSide(mark.side), ...(mark.locked && { locked: true }) },
      },
    ]),
  ];
}

function componentActions(doc: BoardDocument, part: ComponentInstance): ContextAction[] {
  const defaultKind = defaultMarkForPart(doc.footprints[part.footprintId], part);
  const spec = markSpec(defaultKind);
  return [
    {
      label: "↻ 90°",
      command: "component.rotate",
      disabled: part.locked,
      ops: patchPart(part, { rotDeg: (part.rotDeg + 90) % 360 }),
    },
    {
      label: "⇄ Flip",
      command: "component.flip",
      disabled: part.locked,
      ops: () => flipPartOps(doc, part),
    },
    {
      label: spec.buttonLabel,
      ops: () =>
        silkscreenMarkOps(defaultKind, { doc, recipe: "silkscreen", side: part.side, part }),
    },
    { label: "🔒 Lock", pressed: part.locked, ops: patchPart(part, { locked: !part.locked }) },
    { label: "DNP", pressed: part.dnp, ops: patchPart(part, { dnp: !part.dnp }) },
    { label: "⧉ Dup", ops: () => duplicate(doc, part) },
    { label: "⌫ Delete", ops: () => removePartOps(doc, part) },
  ];
}

function holeActions(hole: MountingHole): ContextAction[] {
  const { id } = hole;
  return [
    ...HOLE_SIZES.map((size) => ({
      label: size.label,
      pressed: hole.drillMm === size.drillMm,
      ops: (): BoardOp[] => [{ op: "update-mounting-hole", id, patch: { drillMm: size.drillMm } }],
    })),
    {
      label: hole.plated ? "Plated" : "NPTH",
      pressed: hole.plated,
      ops: (): BoardOp[] => [{ op: "update-mounting-hole", id, patch: { plated: !hole.plated } }],
    },
    { label: "⌫ Delete", ops: (): BoardOp[] => [{ op: "remove-mounting-hole", id }] },
  ];
}

function replaceSlot(slot: BoardSlot, patch: Partial<BoardSlot>): BoardOp[] {
  return [
    { op: "remove-slot", id: slot.id },
    { op: "add-slot", slot: { ...slot, ...patch } },
  ];
}

function slotActions(slot: BoardSlot): ContextAction[] {
  return [
    ...HOLE_SIZES.map((size) => ({
      label: size.label,
      pressed: slot.widthMm === size.drillMm,
      ops: () => replaceSlot(slot, { widthMm: size.drillMm }),
    })),
    {
      label: slot.plated ? "Plated" : "NPTH",
      pressed: slot.plated,
      ops: () => replaceSlot(slot, { plated: !slot.plated }),
    },
    { label: "⌫ Delete", ops: (): BoardOp[] => [{ op: "remove-slot", id: slot.id }] },
  ];
}

function artActions(doc: BoardDocument, art: ArtItem): ContextAction[] {
  const { id } = art;
  const detach: ContextAction[] = art.anchorComponentId
    ? [{ label: "Detach", ops: () => [...unlockFirst(art, "art"), ...detachArtOps(doc, art)] }]
    : [];
  return [
    ...RECIPE_SWATCHES.map((swatch) => ({
      label: swatch.label,
      color: swatch.color,
      pressed: art.finishRecipe === swatch.recipe,
      ops: (): BoardOp[] => [
        ...unlockFirst(art, "art"),
        { op: "update-art", id, patch: { finishRecipe: swatch.recipe } },
      ],
    })),
    {
      label: "↻ 90°",
      ops: (): BoardOp[] => [
        ...unlockFirst(art, "art"),
        { op: "update-art", id, patch: { geometry: rotateArtGeometry(art.geometry, 90) } },
      ],
    },
    {
      label: "Flip Side",
      ops: (): BoardOp[] => [
        ...unlockFirst(art, "art"),
        { op: "update-art", id, patch: { side: art.side === "top" ? "bottom" : "top" } },
      ],
    },
    ...detach,
    { label: "⌫ Delete", ops: () => [...unlockFirst(art, "art"), { op: "remove-art", id }] },
  ];
}

function itemActions(doc: BoardDocument, id: string): ContextAction[] {
  const hole = doc.board.mountingHoles.find((h) => h.id === id);
  if (hole) {
    return holeActions(hole);
  }
  const slot = doc.board.slots.find((s) => s.id === id);
  if (slot) {
    return slotActions(slot);
  }
  const art = doc.art.find((a) => a.id === id);
  return art ? artActions(doc, art) : [];
}

export function contextActions(doc: BoardDocument, target: SelectionTarget): ContextAction[] {
  if (target.kind === "board") {
    return boardActions(doc);
  }
  const part = doc.components.find((c) => c.id === target.id);
  if (target.kind === "component" && part) {
    return componentActions(doc, part);
  }
  return itemActions(doc, target.id);
}

function updatePinTargets(
  pinNets: Record<string, string>,
  targets: string[],
  netId: string | undefined,
) {
  for (const target of targets) {
    if (netId) {
      pinNets[target] = netId;
    } else {
      Reflect.deleteProperty(pinNets, target);
    }
  }
}

export function assignNetOps(
  doc: BoardDocument,
  part: ComponentInstance,
  pin: string,
  name: string,
): BoardOp[] {
  const pinNets = { ...part.pinNets };
  const trimmed = name.trim();
  const existing =
    doc.nets.find((n) => n.id === trimmed) ?? doc.nets.find((n) => n.name === trimmed);
  const net = existing ?? { id: crypto.randomUUID(), name: trimmed, netClass: "signal" };
  const create: BoardOp[] = existing || !trimmed ? [] : [{ op: "upsert-net", net }];
  const pad = doc.footprints[part.footprintId]?.pads.find((candidate) =>
    padMatchesPin(candidate, pin),
  );
  updatePinTargets(pinNets, pad ? padPinNumbers(pad) : [pin], trimmed ? net.id : undefined);
  return [...create, { op: "update-component", id: part.id, patch: { pinNets } }];
}
