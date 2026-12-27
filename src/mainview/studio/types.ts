import type { ComponentType } from "react";

import type { FootprintParams } from "../../shared/footprints/index.ts";
import type { StarterChoice, StarterTemplateInfo } from "../../shared/model/index.ts";
import type {
  BoardOp,
  FinishRecipe,
  MaskColor,
  Point2D,
  SilkColor,
  SurfaceFinish,
} from "../../types.ts";
import type {
  CameraPreset,
  HolePlacement,
  HoverTarget,
  LabelPlacement,
  PartPlacement,
  RouteSessionHint,
  SlotPlacement,
  UnifiedViewportProps,
} from "../viewport/types.ts";

export type Dock = "items" | "parts" | "finish" | "fab";
export type PartCategory = "HMI & Synth" | "Connectors" | "Passives" | "ICs" | "Mechanical";
export type SelectionKind = "none" | "component" | "pad" | "hole" | "slot" | "art" | "board";

export type ShellPartPlacement = PartPlacement & {
  kind: "part";
  category: PartCategory;
  deviceId?: string;
  params: Partial<FootprintParams>;
};
export type ShellPlacement = ShellPartPlacement | HolePlacement | SlotPlacement | LabelPlacement;

export interface ShellState {
  placement: ShellPlacement | null;
  dark: boolean;
  settingsOpen: boolean;
  activeSide: UnifiedViewportProps["activeSide"];
  showAirwires: boolean;
  cursor: Point2D | null;
  route: RouteSessionHint | null;
  hover: HoverTarget;
  camera: { preset: CameraPreset; nonce: number } | null;
  camera3d: boolean;
}

export interface SelectionTarget {
  kind: SelectionKind;
  id: string;
  padNumber: string;
}

export interface ContextAction {
  command?: string;
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  color?: string;
  ops: () => BoardOp[];
}

export interface FinishPreset {
  label: string;
  maskColor: MaskColor;
  finish: SurfaceFinish;
  silkColor: SilkColor;
}

export interface RecipeSwatch {
  recipe: FinishRecipe;
  label: string;
  color: string;
}

export interface Thumbnail {
  viewBox: string;
  courtyard: { x: number; y: number; width: number; height: number };
  pads: string[];
  pin1: Point2D | null;
}

export interface GridStep {
  gridMm: number;
  units: "mm" | "mil";
  label: string;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface HoleSize {
  label: string;
  drillMm: number;
}

export interface StudioShellProps {
  Viewport: ComponentType<UnifiedViewportProps>;
}

export interface RailEntry {
  dock: Dock;
  glyph: string;
  label: string;
}

export interface PreviewHole {
  cx: number;
  cy: number;
  r: number;
}

export interface PreviewPad extends PreviewHole {
  ring: number;
}

export interface PreviewTrack {
  points: string;
  widthMm: number;
}

export interface BoardPreview {
  viewBox: string;
  outline: string;
  holes: PreviewHole[];
  pads: PreviewPad[];
  tracks: PreviewTrack[];
}

export type TemplateFilter = "all" | StarterTemplateInfo["category"];

export interface FilterOption {
  id: TemplateFilter;
  label: string;
}

export interface TemplateCard extends Pick<
  StarterTemplateInfo,
  "shortLabel" | "sizeLabel" | "summary"
> {
  id: StarterChoice;
  category: TemplateFilter;
  preview: BoardPreview;
}
