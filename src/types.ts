export type Nm = number;
export type Udeg = number;

export interface Point2D {
  x: number;
  y: number;
}

export interface PointNm {
  x: Nm;
  y: Nm;
}

export interface BBox2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BBox3D extends BBox2D {
  minZ: number;
  maxZ: number;
}

export type ContourEdge =
  | { kind: "line"; to: Point2D }
  | { kind: "arc"; to: Point2D; mid: Point2D }
  | { kind: "bezier"; cp1: Point2D; cp2: Point2D; to: Point2D };

export interface ClosedContour {
  start: Point2D;
  edges: ContourEdge[];
}

export interface BoardSlot {
  id: string;
  start: Point2D;
  end: Point2D;
  widthMm: number;
  plated: boolean;
}

export interface MountingHole {
  id: string;
  x: number;
  y: number;
  drillMm: number;
  padMm?: number;
  plated: boolean;
  viaStitchCount?: number;
  screwHeadMm?: number;
}

export interface PanelFeature {
  id: string;
  kind: "hanger-tab" | "mouse-bite" | "v-score";
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  rotDeg: number;
  holeCount?: number;
  holeDiameterMm?: number;
  holePitchMm?: number;
}

export type BoardSide = "top" | "bottom";
export type CopperLayer = "F.Cu" | "In1.Cu" | "In2.Cu" | "B.Cu";
export type BoardLayer =
  | CopperLayer
  | "F.Mask"
  | "B.Mask"
  | "F.Paste"
  | "B.Paste"
  | "F.SilkS"
  | "B.SilkS"
  | "F.CrtYd"
  | "B.CrtYd"
  | "Edge.Cuts";

export type SurfaceFinish = "enig" | "hasl" | "hasl-leadfree" | "osp";
export type MaskColor =
  | "matte-black"
  | "black"
  | "green"
  | "white"
  | "matte-white"
  | "red"
  | "blue"
  | "yellow"
  | "purple";
export type SilkColor = "white" | "black" | "yellow";

export interface Stackup {
  layers: 2 | 4;
  thicknessMm: number;
  copperOz: 1 | 2;
  finish: SurfaceFinish;
  maskColor: MaskColor;
  silkColor: SilkColor;
  substrate: "fr4" | "aluminum";
}

export type FabProfileId =
  | "jlcpcb-2l-std"
  | "jlcpcb-2l-adv"
  | "jlcpcb-4l-std"
  | "jlcpcb-4l-adv"
  | "pcbway-2l-std"
  | "pcbway-4l-std"
  | "generic-2l";

export interface BoardMeta {
  name: string;
  revisionLabel: string;
  fabProfileId: FabProfileId;
  datum: Point2D;
  author?: string;
}

export interface Net {
  id: string;
  name: string;
  netClass: string;
  minWidthMm?: number;
  clearanceMm?: number;
  viaDiameterMm?: number;
  viaDrillMm?: number;
}

export interface DesignRules {
  profileId: FabProfileId;
  qualified: "experimental" | "stable";
  effectiveDate: string;
  minTrackWidthMm: number;
  minClearanceMm: number;
  minViaDiameterMm: number;
  minViaDrillMm: number;
  minAnnularRingMm: number;
  minHoleDiameterMm: number;
  minHoleToHoleMm: number;
  minCopperToEdgeMm: number;
  minMaskSliverMm: number;
  minSilkWidthMm: number;
  minSilkToPadMm: number;
  autoClipSilk: boolean;
}

export type PadShape = "rect" | "roundrect" | "circle" | "oval" | "trapezoid" | "polygon";
export type PadMount = "smd" | "tht" | "npth";

export interface PasteGrid {
  rows: number;
  cols: number;
  gapMm: number;
}

export interface Pad {
  number: string;
  pinNumbers?: string[];
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  rotDeg: number;
  shape: PadShape;
  roundRectRatio?: number;
  trapezoidDeltaMm?: number;
  polygon?: Point2D[];
  mount: PadMount;
  drillMm?: number;
  slotLengthMm?: number;
  maskExpandMm?: number;
  pasteMarginMm?: number;
  pasteSegmented?: PasteGrid;
  layers: BoardLayer[];
}

export interface FootprintGraphic {
  layer: BoardLayer;
  kind: "line" | "rect" | "circle" | "arc" | "polygon" | "text";
  points?: Point2D[];
  center?: Point2D;
  radiusMm?: number;
  widthMm: number;
  fill?: boolean;
  text?: string;
  fontSizeMm?: number;
}

export type BodyPrimitive3D =
  | {
      kind: "box";
      x: number;
      y: number;
      z: number;
      dx: number;
      dy: number;
      dz: number;
      rotDeg?: number;
      color: string;
      name?: string;
    }
  | {
      kind: "cylinder";
      x: number;
      y: number;
      z: number;
      radiusMm: number;
      heightMm: number;
      axis?: "x" | "y" | "z";
      color: string;
      name?: string;
    }
  | {
      kind: "cutout-box";
      x: number;
      y: number;
      z: number;
      dx: number;
      dy: number;
      dz: number;
      clearanceMm: number;
      name?: string;
    }
  | {
      kind: "cutout-cylinder";
      x: number;
      y: number;
      z: number;
      radiusMm: number;
      heightMm: number;
      axis?: "x" | "y" | "z";
      clearanceMm: number;
      name?: string;
    };

export interface Transform3D {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
}

export interface Footprint3DSpec {
  bodyHeightMm: number;
  envelopes: BodyPrimitive3D[];
  detailed: BodyPrimitive3D[];
  cutoutTools: BodyPrimitive3D[];
  stepOverridePath?: string;
  stepOffset?: Transform3D;
}

export interface FootprintProvenance {
  source: "parametric" | "editor" | "kicad_mod";
  originPath?: string;
  license?: string;
  importedAt?: string;
}

export type MountType = "smd" | "tht" | "hybrid" | "mechanical";
export type IpcDensity = "L" | "N" | "M";

export interface EmbeddedFootprint {
  id: string;
  name: string;
  family: string;
  mount: MountType;
  density?: IpcDensity;
  verified: boolean;
  jlcpcbRotationOffsetDeg: number;
  pin1Pos?: Point2D;
  courtyard: BBox2D;
  pads: Pad[];
  graphics: FootprintGraphic[];
  model3d: Footprint3DSpec;
  provenance?: FootprintProvenance;
}

export interface ComponentSourcing {
  lcsc?: string;
  manufacturer?: string;
  mpn?: string;
  description?: string;
}

export interface ComponentModelOverride {
  stepPath: string;
  offset?: Transform3D;
}

export interface ComponentInstance {
  id: string;
  ref: string;
  value: string;
  footprintId: string;
  deviceId?: string;
  x: number;
  y: number;
  rotDeg: number;
  side: BoardSide;
  mount: MountType;
  locked: boolean;
  dnp: boolean;
  pinNets: Record<string, string>;
  sourcing?: ComponentSourcing;
  jlcpcbRotationOverrideDeg?: number;
  model3dOverride?: ComponentModelOverride;
}

export interface TrackSegment {
  id: string;
  netId: string;
  layer: CopperLayer;
  widthMm: number;
  kind: "line" | "arc" | "bezier";
  start: Point2D;
  end: Point2D;
  mid?: Point2D;
  cp1?: Point2D;
  cp2?: Point2D;
  teardrop?: boolean;
}

export interface Via {
  id: string;
  netId: string;
  x: number;
  y: number;
  diameterMm: number;
  drillMm: number;
  layers: [CopperLayer, CopperLayer];
  teardrop?: boolean;
}

export interface CopperZone {
  id: string;
  netId: string;
  layer: CopperLayer;
  priority: number;
  clearanceMm: number;
  thermalStyle: "relief" | "solid" | "none";
  thermalGapMm: number;
  thermalSpokeMm: number;
  fillStyle: "solid" | "hatched";
  hatchPitchMm?: number;
  hatchWidthMm?: number;
  removeIslands: boolean;
  outline: Point2D[];
  filledPolygons?: Point2D[][];
}

export type FinishRecipe =
  | "enig-gold"
  | "raised-mask"
  | "matte-substrate"
  | "silkscreen"
  | "light-window"
  | "cutout";

export interface HalftoneDot {
  x: number;
  y: number;
  r: number;
}

export type ArtGeometry =
  | { kind: "polygon"; points: Point2D[]; holes?: Point2D[][] }
  | { kind: "polyline"; points: Point2D[]; widthMm: number; closed?: boolean }
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      fontSizeMm: number;
      rotDeg: number;
      pill?: boolean;
      knockout?: boolean;
      fontFamily?: string;
    }
  | {
      kind: "radial-ticks";
      cx: number;
      cy: number;
      innerRadiusMm: number;
      outerRadiusMm: number;
      count: number;
      startAngleDeg: number;
      endAngleDeg: number;
      majorEvery: number;
      majorLengthMm: number;
      strokeWidthMm: number;
      labels?: string[];
    }
  | {
      kind: "linear-ruler";
      x: number;
      y: number;
      lengthMm: number;
      rotDeg: number;
      count: number;
      tickHeightMm: number;
      majorEvery: number;
      strokeWidthMm: number;
    }
  | {
      kind: "halftone";
      x: number;
      y: number;
      widthMm: number;
      heightMm: number;
      dots: HalftoneDot[];
    };

export interface ArtItem {
  id: string;
  name?: string;
  finishRecipe: FinishRecipe;
  side: BoardSide;
  geometry: ArtGeometry;
  anchorComponentId?: string;
  anchorOffset?: Point2D;
  netId?: string;
  isolatedCopper?: boolean;
  locked?: boolean;
}

export interface Keepout {
  id: string;
  layer: BoardLayer | "all-copper" | "3d-envelope";
  shape: Point2D[];
  maxHeightMm?: number;
  reason?: string;
}

export interface BoardGeometry {
  outline: ClosedContour;
  cutouts: ClosedContour[];
  slots: BoardSlot[];
  mountingHoles: MountingHole[];
  panelFeatures: PanelFeature[];
}

export interface BoardRoutes {
  tracks: TrackSegment[];
  vias: Via[];
  zones: CopperZone[];
}

export interface BoardDocument {
  schemaVersion: number;
  revision: number;
  meta: BoardMeta;
  stackup: Stackup;
  board: BoardGeometry;
  nets: Net[];
  components: ComponentInstance[];
  footprints: Record<string, EmbeddedFootprint>;
  routes: BoardRoutes;
  art: ArtItem[];
  keepouts: Keepout[];
  rules: DesignRules;
}

export type BoardOp =
  | { op: "set-meta"; meta: Partial<BoardMeta> }
  | { op: "set-stackup"; stackup: Partial<Stackup> }
  | { op: "set-rules"; rules: Partial<DesignRules> }
  | { op: "set-outline"; outline: ClosedContour }
  | { op: "add-cutout"; index?: number; contour: ClosedContour }
  | { op: "remove-cutout"; index: number }
  | { op: "add-slot"; slot: BoardSlot }
  | { op: "remove-slot"; id: string }
  | { op: "add-mounting-hole"; hole: MountingHole }
  | { op: "update-mounting-hole"; id: string; patch: Partial<Omit<MountingHole, "id">> }
  | { op: "remove-mounting-hole"; id: string }
  | { op: "add-panel-feature"; feature: PanelFeature }
  | { op: "remove-panel-feature"; id: string }
  | { op: "upsert-net"; net: Net }
  | { op: "remove-net"; id: string }
  | { op: "upsert-footprint"; footprint: EmbeddedFootprint }
  | { op: "remove-footprint"; id: string }
  | { op: "add-component"; component: ComponentInstance }
  | { op: "update-component"; id: string; patch: Partial<Omit<ComponentInstance, "id">> }
  | { op: "remove-component"; id: string }
  | { op: "add-track"; track: TrackSegment }
  | { op: "remove-track"; id: string }
  | { op: "add-via"; via: Via }
  | { op: "remove-via"; id: string }
  | { op: "upsert-zone"; zone: CopperZone }
  | { op: "remove-zone"; id: string }
  | { op: "add-art"; art: ArtItem }
  | { op: "update-art"; id: string; patch: Partial<Omit<ArtItem, "id">> }
  | { op: "remove-art"; id: string }
  | { op: "add-keepout"; keepout: Keepout }
  | { op: "remove-keepout"; id: string };

export interface BoardPatch {
  baseRevision: number;
  ops: BoardOp[];
  label?: string;
  source?: "ui" | "pan" | "script";
}

export interface PatchSummary {
  appliedOps: number;
  previousRevision: number;
  nextRevision: number;
  affectedIds: string[];
}

export type PatchErrorCode = "stale-revision" | "validation" | "locked" | "not-found" | "read-only";

export type PatchResult =
  | {
      ok: true;
      document: BoardDocument;
      inverseOps: BoardOp[];
      summary: PatchSummary;
    }
  | {
      ok: false;
      code: PatchErrorCode;
      error: string;
    };

export type DrcSeverity = "error" | "warning";

export interface DrcViolation {
  id: string;
  code: string;
  severity: DrcSeverity;
  message: string;
  x: number;
  y: number;
  layer?: BoardLayer;
  itemIds: string[];
}

export interface DrcReport {
  revision: number;
  profileId: FabProfileId;
  qualified: "experimental" | "stable";
  errors: number;
  warnings: number;
  unroutedCount: number;
  violations: DrcViolation[];
  durationMs: number;
}

export interface Airwire {
  netId: string;
  netName: string;
  from: Point2D;
  to: Point2D;
  fromRef: string;
  toRef: string;
}

export interface ConnectivityReport {
  airwires: Airwire[];
  unroutedCount: number;
  brokenNets: string[];
  connectedPadsByNet: Record<string, number>;
}

export type StepExportMode = "board-only" | "enclosure-fit" | "detailed-assembly";

export interface StepExportOptions {
  mode: StepExportMode;
  includeCutoutTools?: boolean;
  outputPath: string;
  projectDir?: string;
}

export interface StepExportReport {
  path: string;
  mode: StepExportMode;
  bytes: number;
  solidCount: number;
  volumeMm3: number;
  bboxMm: BBox3D;
  roundtripOk: boolean;
  completeFit: boolean;
  placeholders: string[];
  omittedDnp: string[];
  warnings: string[];
  roundtripError?: string;
}

export type FabTarget = "jlcpcb" | "pcbway" | "generic";

export interface FabExportArtifact {
  filename: string;
  kind: "gerber" | "drill" | "bom" | "cpl" | "notes" | "zip" | "kicad" | "ipc356";
  bytes: number;
}

export interface FabExportReport {
  target: FabTarget;
  outputDir: string;
  zipPath: string;
  artifacts: FabExportArtifact[];
  drcBlocked: boolean;
  drcErrors: number;
  warnings: string[];
  bomRows: number;
  cplRows: number;
  excludedDnp: string[];
}

export type ThemeId =
  | "overload-graphite"
  | "overload-abyss"
  | "overload-ash"
  | "overload-ember"
  | "overload-jade";

export type AppIcon = "primary" | "secondary" | "tertiary";

export interface AppSettings {
  theme: ThemeId;
  appIcon: AppIcon;
  units: "mm" | "mil";
  gridMm: number;
  snapEnabled: boolean;
  autoUpdate: boolean;
  fullFrameRate: boolean;
  defaultFabProfile: FabProfileId;
  panAutoConnect: boolean;
  showToolLabels: boolean;
  showShortcuts: boolean;
  showTips: boolean;
}

export interface KeybindingEntry {
  command: string;
  key: string;
  when?: string;
}

export interface UpdateState {
  phase: "idle" | "checking" | "downloading" | "ready" | "applying" | "up-to-date" | "error";
  currentVersion: string;
  version?: string;
  message?: string;
  error?: string;
  manual?: boolean;
}

export type CloseChoice = "save" | "discard" | "cancel";

export type PanMode = "ask" | "proposal";

export interface PanModel {
  name: string;
  label: string;
  efforts: string[];
}

export interface PanDaemonStatus {
  connected: boolean;
  url?: string;
  pid?: number;
  version?: string;
  profiles: string[];
  catalog?: Record<string, PanModel[]>;
  error?: string;
}

export interface PanProposalDiff {
  patch: BoardPatch;
  addedIds: string[];
  movedIds: string[];
  removedIds: string[];
  drcBefore: number;
  drcAfter: number;
  previewDoc: BoardDocument;
}

export interface ProjectStatePayload {
  conversationId?: string;
  projectDir: string | null;
  document: BoardDocument;
  dirty: boolean;
  readOnly: boolean;
  readOnlyReason?: string;
}

export type PinRequirement = "required" | "optional" | "no-connect";

export type PinDirection =
  | "power-in"
  | "power-out"
  | "ground"
  | "input"
  | "output"
  | "open-drain"
  | "bidirectional"
  | "passive"
  | "shield"
  | "no-connect";

export interface DevicePin {
  number: string;
  name: string;
  function: string;
  direction: PinDirection;
  requirement: PinRequirement;
  landNumber: string;
  notes?: string;
}

interface PinEvidence {
  document: string;
  revision?: string;
  url: string;
  verifiedAt: string;
  limitations: string[];
}

export type DeviceSource = PinEvidence &
  (
    | { kind: "datasheet"; manufacturer: string; mpn: string }
    | { kind: "board-convention"; manufacturer?: never; mpn?: never }
  );

export interface DeviceDefinition {
  id: string;
  name: string;
  description: string;
  category: string;
  refPrefix: string;
  defaultValue: string;
  packageName: string;
  footprintFamily: string;
  footprintParams: Record<string, string | number | boolean | string[]>;
  keywords: string[];
  pins: DevicePin[];
  source: DeviceSource;
  sourcing?: ComponentSourcing;
}

export interface DeviceSearchHit {
  device: DeviceDefinition;
  score: number;
}

export interface PadNetConflict {
  padNumber: string;
  pinNumbers: string[];
  assigned: Record<string, string>;
}

export type PinNetValidationCode = "unknown-pin" | "unknown-net" | "shared-pad-net-conflict";

export interface PinNetValidationIssue {
  code: PinNetValidationCode;
  pin: string;
  netId?: string;
  message: string;
  hint?: string;
}

export interface PinCoverageEntry {
  componentId: string;
  ref: string;
  pinNumber: string;
  landNumber: string;
  deviceId?: string;
  pinName?: string;
  requirement: PinRequirement | "unknown";
  netId?: string;
}

export interface ComponentPadNetConflict extends PadNetConflict {
  componentId: string;
  ref: string;
}

export interface PinCoverageReport {
  assigned: PinCoverageEntry[];
  missingRequired: PinCoverageEntry[];
  unassignedOptional: PinCoverageEntry[];
  unassignedNoConnect: PinCoverageEntry[];
  unassignedUnknown: PinCoverageEntry[];
  unknownFunctions: PinCoverageEntry[];
  conflicts: ComponentPadNetConflict[];
}
