import type {
  BoardDocument,
  BoardOp,
  BoardSide,
  CopperLayer,
  DrcReport,
  EmbeddedFootprint,
  PanProposalDiff,
  Point2D,
} from "../../types.ts";

export type CameraPreset = "top" | "bottom" | "iso" | "front";

export type HoverTarget =
  | { kind: "none" }
  | { kind: "net"; id: string }
  | { kind: "pad"; componentId: string; padNumber: string; netId?: string; x: number; y: number }
  | { kind: "component"; id: string; ref: string }
  | { kind: "hole"; id: string }
  | { kind: "slot"; id: string }
  | { kind: "art"; id: string }
  | { kind: "edge"; edgeIndex: number; lengthMm: number; mid: Point2D }
  | { kind: "corner"; cornerIndex: number; radiusMm: number; pos: Point2D };

export interface ActiveSelectionTarget {
  kind: HoverTarget["kind"];
  id?: string;
  padNumber?: string;
  edgeIndex?: number;
  cornerIndex?: number;
  screenPos?: Point2D;
}

export interface RouteSessionHint {
  active: boolean;
  netId?: string;
  netName?: string;
  layer: CopperLayer;
  segmentCount: number;
}

export interface PartPlacement {
  kind?: "part";
  footprint: EmbeddedFootprint;
  category: string;
  rotDeg: number;
  side: BoardSide;
}
export interface HolePlacement {
  kind: "hole";
  drillMm: number;
  plated: boolean;
  rotDeg: number;
  side: BoardSide;
}
export interface SlotPlacement {
  kind: "slot";
  lengthMm: number;
  widthMm: number;
  plated: boolean;
  rotDeg: number;
  side: BoardSide;
}
export interface LabelPlacement {
  kind: "label";
  text: string;
  fontSizeMm: number;
  rotDeg: number;
  side: BoardSide;
}
export type Placement = PartPlacement | HolePlacement | SlotPlacement | LabelPlacement;

export interface UnifiedViewportProps {
  inactive?: boolean;
  readOnly?: boolean;
  removedFrom?: BoardDocument;
  netId?: string;
  padNumber?: string;
  dockOpen?: boolean;
  panOpen?: boolean;
  placement?: Placement | null;
  onConfirmPlacement?: (point: Point2D, rotDeg: number, side: BoardSide) => void;
  onCancelPlacement?: () => void;
  doc: BoardDocument;
  drc: DrcReport;
  proposal: PanProposalDiff | null;
  selection: string[];
  activeSide: BoardSide;
  activeLayer: CopperLayer;
  gridMm: number;
  units: "mm" | "mil";
  snapEnabled: boolean;
  photoMode: boolean;
  backlight: boolean;
  showCutoutTools: boolean;
  showParts?: boolean;
  showAirwires: boolean;
  darkStudio: boolean;
  focusPoint: Point2D | null;
  cameraRequest: { preset: CameraPreset; nonce: number } | null;
  onSelect: (ids: string[], target?: ActiveSelectionTarget) => void;
  onDispatch: (ops: BoardOp[], label?: string) => void;
  onError: (message: string) => void;
  onCursorMove: (point: Point2D | null) => void;
  onHoverChange: (target: HoverTarget) => void;
  onRouteHint: (hint: RouteSessionHint) => void;
  onActiveSideChange: (side: BoardSide) => void;
  onCamera3dChange?: (in3d: boolean) => void;
  onTogglePhoto: () => void;
  onToggleBacklight: () => void;
  onToggleCutouts: () => void;
  onToggleParts?: () => void;
  onToggleAirwires: () => void;
}
