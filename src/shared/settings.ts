import type { AppIcon, AppSettings, KeybindingEntry, ThemeId } from "../types.ts";

export const APP_ICON_IDS: AppIcon[] = ["primary", "secondary", "tertiary"];

export interface ThemePalette {
  id: ThemeId;
  label: string;
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  ink: string;
  muted: string;
  accent: string;
  copperTop: string;
  copperBottom: string;
  copperInner1: string;
  copperInner2: string;
  silk: string;
  mask: string;
  gold: string;
  error: string;
}

export const THEME_PALETTES: Record<ThemeId, ThemePalette> = {
  "overload-graphite": {
    id: "overload-graphite",
    label: "Overload Graphite",
    bg: "#121211",
    surface: "#1a1a18",
    surfaceAlt: "#232320",
    border: "#32322d",
    ink: "#ecebe4",
    muted: "#9b9990",
    accent: "#ff5500",
    copperTop: "#e6483c",
    copperBottom: "#3d8ce6",
    copperInner1: "#e0b34c",
    copperInner2: "#9d6ee6",
    silk: "#f2f1ea",
    mask: "#161614",
    gold: "#d9a938",
    error: "#ff4438",
  },
  "overload-abyss": {
    id: "overload-abyss",
    label: "Overload Abyss",
    bg: "#0b0e14",
    surface: "#121722",
    surfaceAlt: "#1a2130",
    border: "#283247",
    ink: "#e6edf7",
    muted: "#8794ad",
    accent: "#ff6622",
    copperTop: "#f0544f",
    copperBottom: "#4ea8de",
    copperInner1: "#f4d35e",
    copperInner2: "#b388eb",
    silk: "#eef2f8",
    mask: "#0f1520",
    gold: "#e6b84c",
    error: "#ff4d5a",
  },
  "overload-ash": {
    id: "overload-ash",
    label: "Overload Ash (Light)",
    bg: "#f4f3ee",
    surface: "#ffffff",
    surfaceAlt: "#eae8e0",
    border: "#d1cec4",
    ink: "#161614",
    muted: "#5e5d58",
    accent: "#ff5500",
    copperTop: "#c9382c",
    copperBottom: "#2569b8",
    copperInner1: "#b3841c",
    copperInner2: "#7342b8",
    silk: "#20201d",
    mask: "#2a2a27",
    gold: "#c49222",
    error: "#cc2b22",
  },
  "overload-ember": {
    id: "overload-ember",
    label: "Overload Ember",
    bg: "#161110",
    surface: "#201917",
    surfaceAlt: "#2b211e",
    border: "#3e2f2b",
    ink: "#f2ebe6",
    muted: "#a69288",
    accent: "#ff6b2b",
    copperTop: "#f25f4c",
    copperBottom: "#56a3a6",
    copperInner1: "#e9b84a",
    copperInner2: "#c084fc",
    silk: "#f7f1ec",
    mask: "#1c1513",
    gold: "#e0ab3e",
    error: "#ff4438",
  },
  "overload-jade": {
    id: "overload-jade",
    label: "Overload Jade",
    bg: "#0e1513",
    surface: "#151f1c",
    surfaceAlt: "#1c2a26",
    border: "#2a3e38",
    ink: "#e8f2ee",
    muted: "#87a399",
    accent: "#38c996",
    copperTop: "#eb5e55",
    copperBottom: "#4ea8de",
    copperInner1: "#e8c547",
    copperInner2: "#a882dd",
    silk: "#edf5f2",
    mask: "#0f241c",
    gold: "#dfb243",
    error: "#ff5555",
  },
};

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "overload-graphite",
  appIcon: "primary",
  units: "mm",
  gridMm: 0.5,
  snapEnabled: true,
  autoUpdate: true,
  fullFrameRate: true,
  defaultFabProfile: "jlcpcb-2l-std",
  panAutoConnect: true,
  showToolLabels: true,
  showShortcuts: true,
  showTips: true,
};

export const SETTINGS_KEY = "Meta+,";
export const DEFAULT_KEYBINDINGS: KeybindingEntry[] = [
  { command: "settings.open", key: SETTINGS_KEY },
  { command: "palette.open", key: "Meta+k" },
  { command: "pan.toggle", key: "Meta+l" },
  { command: "file.save", key: "Meta+s" },
  { command: "edit.undo", key: "Meta+z" },
  { command: "edit.redo", key: "Meta+Shift+z" },
  { command: "tool.select", key: "Escape" },
  { command: "tool.place", key: "a" },
  { command: "tool.route", key: "x" },
  { command: "tool.zone", key: "z" },
  { command: "tool.measure", key: "m" },
  { command: "component.rotate", key: "r" },
  { command: "component.flip", key: "f" },
  { command: "route.via", key: "e" },
  { command: "view.toggle3d", key: "3" },
  { command: "view.photoMode", key: "p" },
  { command: "view.zoomFit", key: "0" },
];

export const THEME_IDS: ThemeId[] = [
  "overload-graphite",
  "overload-abyss",
  "overload-ash",
  "overload-ember",
  "overload-jade",
];

function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && value in THEME_PALETTES;
}

function validGridMm(gridMm: number | undefined): number {
  return typeof gridMm === "number" && gridMm > 0 ? gridMm : DEFAULT_SETTINGS.gridMm;
}

export function mergeSettings(partial: Partial<AppSettings>): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...partial,
    theme: isThemeId(partial.theme) ? partial.theme : DEFAULT_SETTINGS.theme,
    appIcon: APP_ICON_IDS.find((id) => id === partial.appIcon) ?? DEFAULT_SETTINGS.appIcon,
    units: partial.units === "mil" ? "mil" : "mm",
    gridMm: validGridMm(partial.gridMm),
  };
}
