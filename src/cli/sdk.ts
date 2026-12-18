import paths from "node:path";
import { pathToFileURL } from "node:url";

import { generateHangerTabFeature, type HangerTabInput } from "../shared/art/index.ts";
import { getFabProfile, runDrc, type DrcOptions } from "../shared/drc/index.ts";
import { generateFootprint, type FootprintParams } from "../shared/footprints/index.ts";
import {
  applyBoardPatch,
  boardItems,
  createEmptyBoard,
  roundedRectContour,
  sampleContour,
} from "../shared/model/index.ts";
import { fillAllZones } from "../shared/routing/index.ts";
import type {
  ArtItem,
  BoardDocument,
  BoardMeta,
  BoardOp,
  BoardPatch,
  BoardSide,
  BoardSlot,
  ClosedContour,
  ComponentInstance,
  ComponentSourcing,
  CopperLayer,
  CopperZone,
  FabProfileId,
  FinishRecipe,
  MountingHole,
  Net,
  Point2D,
  Stackup,
  Via,
} from "../types.ts";

export interface FootprintSpec {
  familyId: string;
  params?: Partial<FootprintParams>;
}

/** An embedded footprint ID, or a parametric family that gets generated and embedded on first use. */
export type FootprintRef = string | FootprintSpec;

/** Pad number → net ID or net name. Unknown net names are created on the fly. */
export type PinNets = Record<string, string>;

export interface PlaceOptions {
  x: number;
  y: number;
  rotDeg?: number;
  side?: BoardSide;
  dnp?: boolean;
  locked?: boolean;
  pinNets?: PinNets;
  sourcing?: ComponentSourcing;
}

interface ArrayOptions {
  refPrefix: string;
  value: string;
  footprint: FootprintRef;
  startIndex?: number;
  side?: BoardSide;
}

export interface GridCell {
  row: number;
  col: number;
  index: number;
  ref: string;
  x: number;
  y: number;
}

/** Row-major matrix; cell (row, col) sits at origin + (col·pitchX, row·pitchY). */
export interface GridOptions extends ArrayOptions {
  rows: number;
  cols: number;
  pitchX: number;
  pitchY: number;
  origin: Point2D;
  rotDeg?: number;
  pinNets?: (cell: GridCell) => PinNets;
}

export interface PolarCell {
  index: number;
  ref: string;
  x: number;
  y: number;
  angleDeg: number;
}

/** Components on a circle; a sweep of 360° or more closes the ring without doubling the end. */
export interface PolarOptions extends ArrayOptions {
  count: number;
  center: Point2D;
  radiusMm: number;
  startAngleDeg?: number;
  endAngleDeg?: number;
  rotationOffsetDeg?: number;
  pinNets?: (cell: PolarCell) => PinNets;
}

export interface RadialDialOptions {
  innerRadiusMm: number;
  id?: string;
  count?: number;
  startAngleDeg?: number;
  endAngleDeg?: number;
  majorEvery?: number;
  tickLengthMm?: number;
  majorLengthMm?: number;
  strokeWidthMm?: number;
  labels?: string[];
  finishRecipe?: FinishRecipe;
  side?: BoardSide;
  offset?: Point2D;
}

export interface RectCutout {
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  radiusMm?: number;
}

export type CutoutSpec = ClosedContour | RectCutout;
export type ArtInput = Omit<ArtItem, "id"> & { id?: string };
export type SlotInput = Omit<BoardSlot, "id" | "plated"> & { id?: string; plated?: boolean };
export type MountingHoleInput = Omit<MountingHole, "id" | "plated"> & {
  id?: string;
  plated?: boolean;
};
export type HangerTabOptions = Omit<HangerTabInput, "id" | "rotDeg"> & {
  id?: string;
  rotDeg?: number;
};

export interface RouteOptions {
  layer?: CopperLayer;
  widthMm?: number;
}

export interface ViaOptions {
  diameterMm?: number;
  drillMm?: number;
  layers?: Via["layers"];
}

export type ZoneOptions = Partial<Omit<CopperZone, "id" | "netId" | "filledPolygons">> & {
  net: string;
  id?: string;
};

export type BoardScript = (sdk: BoardBuilder) => unknown;

const DIAL_DEFAULTS = {
  count: 41,
  startAngleDeg: -60,
  endAngleDeg: 240,
  majorEvery: 5,
  tickLengthMm: 1.5,
  majorLengthMm: 2.5,
  strokeWidthMm: 0.2,
  finishRecipe: "silkscreen",
} satisfies Partial<RadialDialOptions>;

const ZONE_DEFAULTS = {
  layer: "B.Cu",
  priority: 0,
  clearanceMm: 0.3,
  thermalStyle: "relief",
  thermalGapMm: 0.3,
  thermalSpokeMm: 0.4,
  fillStyle: "solid",
  removeIslands: true,
} satisfies Partial<CopperZone>;

function isRectCutout(spec: CutoutSpec): spec is RectCutout {
  return !("start" in spec);
}

function cutoutContour(spec: CutoutSpec): ClosedContour {
  if (!isRectCutout(spec)) {
    return spec;
  }
  return roundedRectContour(spec.widthMm, spec.heightMm, spec.radiusMm ?? 0, spec);
}

function gridCells(opts: GridOptions): GridCell[] {
  const start = opts.startIndex ?? 1;
  return Array.from({ length: opts.rows * opts.cols }, (_, i) => {
    const row = Math.floor(i / opts.cols);
    const col = i % opts.cols;
    return {
      row,
      col,
      index: i,
      ref: `${opts.refPrefix}${start + i}`,
      x: opts.origin.x + col * opts.pitchX,
      y: opts.origin.y + row * opts.pitchY,
    };
  });
}

function polarStep(opts: PolarOptions, span: number) {
  if (Math.abs(span) >= 360) {
    return span / opts.count;
  }
  return opts.count > 1 ? span / (opts.count - 1) : 0;
}

function polarCells(opts: PolarOptions): PolarCell[] {
  const first = opts.startAngleDeg ?? 90;
  const step = polarStep(opts, (opts.endAngleDeg ?? first + 360) - first);
  const start = opts.startIndex ?? 1;
  return Array.from({ length: opts.count }, (_, index) => {
    const angleDeg = first + index * step;
    const rad = (angleDeg * Math.PI) / 180;
    return {
      index,
      angleDeg,
      ref: `${opts.refPrefix}${start + index}`,
      x: opts.center.x + opts.radiusMm * Math.cos(rad),
      y: opts.center.y + opts.radiusMm * Math.sin(rad),
    };
  });
}

function dialArt(anchor: ComponentInstance, id: string, opts: RadialDialOptions): ArtItem {
  const o = { ...DIAL_DEFAULTS, ...opts };
  const offset = o.offset ?? { x: 0, y: 0 };
  return {
    id,
    name: `${anchor.ref} dial`,
    finishRecipe: o.finishRecipe,
    side: o.side ?? anchor.side,
    anchorComponentId: anchor.id,
    anchorOffset: offset,
    geometry: {
      kind: "radial-ticks",
      cx: anchor.x + offset.x,
      cy: anchor.y + offset.y,
      innerRadiusMm: o.innerRadiusMm,
      outerRadiusMm: o.innerRadiusMm + o.tickLengthMm,
      count: o.count,
      startAngleDeg: o.startAngleDeg,
      endAngleDeg: o.endAngleDeg,
      majorEvery: o.majorEvery,
      majorLengthMm: o.majorLengthMm,
      strokeWidthMm: o.strokeWidthMm,
      labels: o.labels,
    },
  };
}

function hangerOps(opts: HangerTabOptions, id: string): BoardOp[] {
  const tab = generateHangerTabFeature({ rotDeg: 0, ...opts, id });
  return [
    { op: "add-panel-feature", feature: tab.tab },
    { op: "add-panel-feature", feature: tab.mouseBite },
    ...tab.drills.map((hole): BoardOp => ({ op: "add-mounting-hole", hole })),
    ...tab.slots.map((slot): BoardOp => ({ op: "add-slot", slot })),
  ];
}

function segments(points: Point2D[]) {
  return points.slice(1).map((end, i) => ({ start: points[i] ?? end, end }));
}

/**
 * Fluent board builder. Every call is validated immediately against the working document, so a bad
 * op fails at the line that produced it; the recorded ops replay as one transactional patch.
 */
export class BoardBuilder {
  readonly #base: BoardDocument;
  readonly #ops: BoardOp[] = [];
  readonly #counters = new Map<string, number>();
  #doc: BoardDocument;

  constructor(initialDoc: BoardDocument) {
    this.#base = structuredClone(initialDoc);
    this.#doc = this.#base;
  }

  /** Working document after every op so far, for lookups inside scripts. */
  get current(): BoardDocument {
    return this.#doc;
  }

  get ops(): BoardOp[] {
    return [...this.#ops];
  }

  apply(...ops: BoardOp[]): this {
    const result = applyBoardPatch(this.#doc, { baseRevision: this.#doc.revision, ops });
    if (!result.ok) {
      throw new Error(`${result.code}: ${result.error}`);
    }
    this.#doc = result.document;
    this.#ops.push(...ops);
    return this;
  }

  meta(meta: Partial<BoardMeta>): this {
    return this.apply({ op: "set-meta", meta });
  }

  stackup(stackup: Partial<Stackup>): this {
    return this.apply({ op: "set-stackup", stackup });
  }

  fabProfile(id: FabProfileId): this {
    return this.apply(
      { op: "set-meta", meta: { fabProfileId: id } },
      { op: "set-rules", rules: getFabProfile(id) },
    );
  }

  roundedOutline(widthMm: number, heightMm: number, radiusMm: number, origin?: Point2D): this {
    const outline = roundedRectContour(widthMm, heightMm, radiusMm, origin);
    return this.apply({ op: "set-outline", outline });
  }

  addCutout(spec: CutoutSpec): this {
    return this.apply({ op: "add-cutout", contour: cutoutContour(spec) });
  }

  addSlot(input: SlotInput): this {
    const slot = { plated: false, ...input, id: input.id ?? this.#nextId("slot") };
    return this.apply({ op: "add-slot", slot });
  }

  addMountingHole(input: MountingHoleInput): this {
    const hole = { plated: false, ...input, id: input.id ?? this.#nextId("H") };
    return this.apply({ op: "add-mounting-hole", hole });
  }

  addHangerTab(opts: HangerTabOptions): this {
    return this.apply(...hangerOps(opts, opts.id ?? this.#nextId("tab")));
  }

  net(name: string, opts: Partial<Omit<Net, "id" | "name">> = {}): this {
    const existing = this.#findNet(name);
    const net = { netClass: "signal", ...existing, ...opts, id: existing?.id ?? this.#free(name) };
    return this.apply({ op: "upsert-net", net: { ...net, name: existing?.name ?? name } });
  }

  /** Net ID for an ID or name, creating the net when it does not exist yet. */
  netId(nameOrId: string): string {
    if (!this.#findNet(nameOrId)) {
      this.net(nameOrId);
    }
    return this.#findNet(nameOrId)?.id ?? nameOrId;
  }

  footprint(familyId: string, params: Partial<FootprintParams> = {}): this {
    this.footprintId({ familyId, params });
    return this;
  }

  /** Embedded footprint ID for a reference, generating and embedding parametric footprints once. */
  footprintId(ref: FootprintRef): string {
    if (typeof ref === "string") {
      return ref;
    }
    const footprint = generateFootprint(ref.familyId, ref.params);
    if (!Object.hasOwn(this.#doc.footprints, footprint.id)) {
      this.apply({ op: "upsert-footprint", footprint });
    }
    return footprint.id;
  }

  place(ref: string, value: string, footprint: FootprintRef, opts: PlaceOptions): this {
    const footprintId = this.footprintId(footprint);
    const pinNets = this.#pinNets(opts.pinNets ?? {});
    const component: ComponentInstance = {
      id: ref,
      ref,
      value,
      footprintId,
      x: opts.x,
      y: opts.y,
      rotDeg: opts.rotDeg ?? 0,
      side: opts.side ?? "top",
      mount: this.#doc.footprints[footprintId]?.mount ?? "smd",
      locked: opts.locked ?? false,
      dnp: opts.dnp ?? false,
      pinNets,
      sourcing: opts.sourcing,
    };
    return this.apply({ op: "add-component", component });
  }

  placeGrid(opts: GridOptions): this {
    for (const cell of gridCells(opts)) {
      this.place(cell.ref, opts.value, opts.footprint, {
        ...cell,
        rotDeg: opts.rotDeg,
        side: opts.side,
        pinNets: opts.pinNets?.(cell),
      });
    }
    return this;
  }

  placePolar(opts: PolarOptions): this {
    for (const cell of polarCells(opts)) {
      this.place(cell.ref, opts.value, opts.footprint, {
        ...cell,
        rotDeg: cell.angleDeg + (opts.rotationOffsetDeg ?? 0),
        side: opts.side,
        pinNets: opts.pinNets?.(cell),
      });
    }
    return this;
  }

  /** Links a radial tick scale (41 ticks by default) to a component so it follows every move. */
  addRadialDial(anchorComponentId: string, opts: RadialDialOptions): this {
    const anchor = this.#doc.components.find(
      (c) => c.id === anchorComponentId || c.ref === anchorComponentId,
    );
    if (!anchor) {
      throw new Error(`Missing dial anchor ${anchorComponentId}`);
    }
    const id = opts.id ?? this.#free(`${anchor.id}-dial`);
    return this.apply({ op: "add-art", art: dialArt(anchor, id, opts) });
  }

  addArt(art: ArtInput): this {
    return this.apply({ op: "add-art", art: { ...art, id: art.id ?? this.#nextId("art") } });
  }

  route(net: string, points: Point2D[], opts: RouteOptions = {}): this {
    const netId = this.netId(net);
    const rule = this.#findNet(netId)?.minWidthMm ?? 0.25;
    const widthMm = opts.widthMm ?? Math.max(rule, this.#doc.rules.minTrackWidthMm);
    const layer = opts.layer ?? "F.Cu";
    const ops = segments(points).map(({ start, end }): BoardOp => ({
      op: "add-track",
      track: { id: this.#nextId("trk"), netId, layer, widthMm, kind: "line", start, end },
    }));
    return this.apply(...ops);
  }

  via(net: string, x: number, y: number, opts: ViaOptions = {}): this {
    const { rules } = this.#doc;
    const via: Via = {
      id: this.#nextId("via"),
      netId: this.netId(net),
      x,
      y,
      diameterMm: opts.diameterMm ?? Math.max(rules.minViaDiameterMm, 0.6),
      drillMm: opts.drillMm ?? Math.max(rules.minViaDrillMm, 0.3),
      layers: opts.layers ?? ["F.Cu", "B.Cu"],
    };
    return this.apply({ op: "add-via", via });
  }

  zone(opts: ZoneOptions): this {
    const { net, ...rest } = opts;
    const zone: CopperZone = {
      ...ZONE_DEFAULTS,
      outline: sampleContour(this.#doc.board.outline),
      ...rest,
      id: opts.id ?? this.#nextId("zone"),
      netId: this.netId(net),
    };
    return this.apply({ op: "upsert-zone", zone });
  }

  fillZones(): this {
    const filled = fillAllZones(this.#doc).routes.zones;
    return this.apply(...filled.map((zone): BoardOp => ({ op: "upsert-zone", zone })));
  }

  drc(options?: DrcOptions) {
    return runDrc(this.build(), options);
  }

  build(): BoardDocument {
    const result = applyBoardPatch(this.#base, this.toPatch());
    if (!result.ok) {
      throw new Error(`${result.code}: ${result.error}`);
    }
    return result.document;
  }

  toPatch(baseRevision = this.#base.revision): BoardPatch {
    return { baseRevision, ops: this.ops, source: "script" };
  }

  #findNet(nameOrId: string) {
    return (
      this.#doc.nets.find((n) => n.id === nameOrId) ??
      this.#doc.nets.find((n) => n.name === nameOrId)
    );
  }

  #pinNets(pins: PinNets): PinNets {
    return Object.fromEntries(Object.entries(pins).map(([pad, net]) => [pad, this.netId(net)]));
  }

  #taken() {
    return new Set(boardItems(this.#doc).map((item) => item.id));
  }

  #free(id: string) {
    return this.#taken().has(id) ? this.#nextId(id) : id;
  }

  #nextId(prefix: string) {
    const taken = this.#taken();
    let n = this.#counters.get(prefix) ?? 1;
    while (taken.has(`${prefix}-${n}`)) {
      n += 1;
    }
    this.#counters.set(prefix, n + 1);
    return `${prefix}-${n}`;
  }
}

export function createBoardBuilder(initialDoc: BoardDocument = createEmptyBoard()) {
  return new BoardBuilder(initialDoc);
}

function isBoardScript(value: unknown): value is BoardScript {
  return typeof value === "function";
}

function scriptEntry(mod: unknown) {
  if (typeof mod !== "object" || mod === null) {
    return undefined;
  }
  const entry = "default" in mod ? mod.default : undefined;
  if (isBoardScript(entry)) {
    return entry;
  }
  const build = "build" in mod ? mod.build : undefined;
  return isBoardScript(build) ? build : undefined;
}

/** Imports a board script exporting `default(sdk)` or `build(sdk)` and runs it against a copy of the board. */
export async function runBoardScript(scriptPath: string, initialDoc: BoardDocument) {
  const mod: unknown = await import(pathToFileURL(paths.resolve(scriptPath)).href);
  const entry = scriptEntry(mod);
  if (!entry) {
    throw new Error(`${scriptPath} must export default(sdk) or build(sdk)`);
  }
  const sdk = createBoardBuilder(initialDoc);
  await entry(sdk);
  return sdk;
}
