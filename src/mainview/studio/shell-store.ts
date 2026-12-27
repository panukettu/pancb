import { useSyncExternalStore } from "react";

import type { FootprintParams } from "../../shared/footprints/index.ts";
import type { StarterChoice } from "../../shared/model/index.ts";
import { SETTINGS_KEY } from "../../shared/settings.ts";
import type { BoardOp, BoardSide, EmbeddedFootprint, Point2D } from "../../types.ts";
import { devicePlacementOps } from "../device-placement.ts";
import { focusedTextField } from "../pending-field.ts";
import {
  attempt,
  commands,
  isDraftBusy,
  loadStarterTemplate,
  studio,
  togglePan,
} from "../store.ts";
import type { CameraPreset } from "../viewport/types.ts";
import { addedIds, holeOps, placePartOps, slotOps } from "./actions.ts";
import { openGuides } from "./guides-store.ts";
import { silkscreenMarkOps } from "./silkscreen-marks.ts";
import type { ContextAction, Dock, PartCategory, ShellPlacement, ShellState } from "./types.ts";
import { activeDock, dockPanel } from "./view-model.ts";

export const dockKeys: Record<string, Dock> = {
  "meta+1": "items",
  "meta+2": "parts",
  "meta+3": "finish",
  "meta+4": "fab",
};

let state: ShellState = {
  dark: true,
  settingsOpen: false,
  placement: null,
  activeSide: "top",
  showAirwires: true,
  cursor: null,
  route: null,
  hover: { kind: "none" },
  camera: null,
  camera3d: false,
};
const listeners = new Set<() => void>();

export function updateShell(changes: Partial<ShellState>) {
  state = { ...state, ...changes };
  for (const listener of listeners) {
    listener();
  }
}
export function shellState() {
  return state;
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useShell<T>(select: (s: ShellState) => T) {
  return useSyncExternalStore(
    subscribe,
    () => select(state),
    () => select(state),
  );
}

export function currentDock() {
  const { activePanel, collapsed } = studio.getState();
  return activeDock(activePanel, collapsed);
}
export function closeDock() {
  studio.update({ collapsed: true });
}
export function toggleDock(dock: Dock) {
  if (currentDock() === dock) {
    closeDock();
  } else {
    studio.showPanel(dockPanel(dock));
  }
}

export function startPlacement(
  footprint: EmbeddedFootprint,
  category: PartCategory,
  params: Partial<FootprintParams> = {},
  deviceId?: string,
) {
  closeDock();
  updateShell({
    placement: {
      kind: "part",
      footprint,
      category,
      params,
      deviceId,
      side: state.activeSide,
      rotDeg: 0,
    },
    hover: { kind: "none" },
  });
}
export function startHolePlacement() {
  closeDock();
  updateShell({
    placement: { kind: "hole", drillMm: 3.2, plated: false, side: state.activeSide, rotDeg: 0 },
    hover: { kind: "none" },
  });
}
export function startSlotPlacement() {
  closeDock();
  updateShell({
    placement: {
      kind: "slot",
      lengthMm: 6,
      widthMm: 1,
      plated: false,
      side: state.activeSide,
      rotDeg: 0,
    },
    hover: { kind: "none" },
  });
}
export function startLabelPlacement() {
  closeDock();
  updateShell({
    placement: { kind: "label", text: "LABEL", fontSizeMm: 1.5, side: state.activeSide, rotDeg: 0 },
    hover: { kind: "none" },
  });
}
export function cancelPlacement() {
  updateShell({ placement: null });
}
function placementOps(placement: ShellPlacement, point: Point2D, rotDeg: number, side: BoardSide) {
  const { doc } = studio;
  if (placement.kind === "hole") {
    return holeOps(doc, point, placement.drillMm, placement.plated);
  }
  if (placement.kind === "slot") {
    return slotOps(doc, point, rotDeg, placement.lengthMm, placement.widthMm, placement.plated);
  }
  if (placement.kind === "label") {
    return silkscreenMarkOps("label", { doc, recipe: "silkscreen", side, point, rotDeg });
  }
  if (placement.deviceId) {
    return devicePlacementOps(doc, placement.deviceId, {
      footprintParams: placement.params,
      at: point,
      rotDeg,
      side,
    });
  }
  return placePartOps(doc, placement.footprint, placement.category, side, point, rotDeg);
}
export function confirmPlacement(point: Point2D, rotDeg: number, side: BoardSide) {
  const { placement } = state;
  if (!placement) {
    return;
  }
  void attempt(() => {
    const ops = placementOps(placement, point, rotDeg, side);
    if (studio.edit(ops)) {
      selectAdded(ops);
      updateShell({ placement: null, activeSide: side });
    }
  });
}

export function requestCamera(preset: CameraPreset) {
  updateShell({
    camera: { preset, nonce: (state.camera?.nonce ?? 0) + 1 },
    camera3d: preset !== "top" && preset !== "bottom",
  });
}

export function commit(ops: BoardOp[]) {
  if (studio.edit(ops)) {
    selectAdded(ops);
  }
}
function selectAdded(ops: BoardOp[]) {
  const ids = addedIds(ops);
  if (ids.length) {
    studio.update({ selection: ids });
  }
}
export function runAction(action: ContextAction) {
  void attempt(() => commit(action.ops()));
}

export async function openStarter(id: StarterChoice) {
  await attempt(async () => {
    if (await loadStarterTemplate(id)) {
      cancelPlacement();
      requestCamera("top");
    }
  });
}

function toggleDrc() {
  if (currentDock() === "fab") {
    closeDock();
    return;
  }
  const { drc } = studio.getState();
  const first = drc?.violations.find((v) => v.severity === "error");
  if (first) {
    studio.update({ selection: first.itemIds, focus: { x: first.x, y: first.y } });
  }
  commands["drc.run"]?.();
}

const OPEN_POPOVER = ".specs[open],.marks[open]";

function dismissSpecs() {
  const panels = globalThis.document?.querySelectorAll<HTMLDetailsElement>(OPEN_POPOVER);
  if (!panels?.length) {
    return false;
  }
  for (const panel of panels) {
    const input = panel.querySelector<HTMLInputElement>("input:focus");
    if (input) {
      input.value = input.defaultValue;
    }
    panel.open = false;
  }
  panels[0]?.querySelector("summary")?.focus();
  return true;
}

function escape() {
  if (dismissSpecs()) {
    return;
  }
  if (currentDock()) {
    closeDock();
    return;
  }
  if (studio.getState().panDrawerOpen) {
    studio.update({ panDrawerOpen: false });
    return;
  }
  if (state.placement) {
    cancelPlacement();
  } else {
    commands["tool.select"]?.();
  }
}
const studioCommands: Record<string, () => void> = {
  ...commands,
  "dock.items": () => toggleDock("items"),
  "dock.parts": () => toggleDock("parts"),
  "dock.finish": () => toggleDock("finish"),
  "dock.fab": () => toggleDock("fab"),
  "guides.open": openGuides,
  "settings.open": () => updateShell({ settingsOpen: true }),
  "tool.select": escape,
  "drc.toggle": toggleDrc,
  "view.zoomFit": () => {
    studio.update({ focus: null });
    requestCamera("top");
  },
  "view.2d": () => requestCamera("top"),
  "view.3d": () => requestCamera("iso"),
  "view.backlight": () => studio.update({ backlight: !studio.getState().backlight }),
  "view.parts": () => studio.update({ showParts: !studio.getState().showParts }),
  "view.toggle3d": () => requestCamera(state.camera3d ? "top" : "iso"),
  "tool.place": () => studio.showPanel(dockPanel("parts")),
};
export function hasCommand(id: string) {
  return Object.hasOwn(studioCommands, id);
}

export function hasModalOverlay(s = studio.getState()) {
  return s.paletteOpen || Boolean(s.templatePicker) || s.viewMode === "gerber";
}
function isBusyBlockedCommand(id: string) {
  return id.startsWith("edit.") || id === "component.rotate" || id === "component.flip";
}
function allowed(id: string) {
  const current = studio.getState();
  const { viewMode } = current;
  if (isDraftBusy(current) && isBusyBlockedCommand(id)) {
    return false;
  }
  if (id.startsWith("dock.") && hasModalOverlay()) {
    return false;
  }
  return (
    viewMode !== "schematic" ||
    id.startsWith("file.") ||
    id.startsWith("edit.") ||
    ["settings.open", "guides.open", "templates.open", "pan.toggle", "tool.select"].includes(id)
  );
}
/** The native menu takes ⌘Z before a focused field sees it. */
function fieldHistory(id: string) {
  if (!focusedTextField() || (id !== "edit.undo" && id !== "edit.redo")) {
    return false;
  }
  document.execCommand(id.slice("edit.".length));
  return true;
}
export function runMenuCommand(id: string) {
  if (fieldHistory(id)) {
    return;
  }
  if (id.startsWith("dock.")) {
    const dock = id.slice(5);
    const chord = Object.entries(dockKeys).find(([, value]) => value === dock)?.[0];
    const override = chord
      ? studio.getState().keybindings.find((b) => b.key.toLowerCase() === chord)
      : undefined;
    if (override) {
      runCommand(override.command);
      return;
    }
  }
  runCommand(id);
}
export function runCommand(id: string) {
  if (state.settingsOpen || !hasCommand(id) || !allowed(id)) {
    return;
  }
  if (id === "tool.select" && studio.getState().viewMode === "schematic") {
    if (studio.getState().panDrawerOpen) {
      togglePan();
    } else {
      studio.update({ selection: [] });
    }
    return;
  }
  studioCommands[id]?.();
}

function keyName(event: KeyboardEvent) {
  const modifiers = [
    event.metaKey || event.ctrlKey ? "Meta" : "",
    event.altKey ? "Alt" : "",
    event.shiftKey ? "Shift" : "",
  ];
  return [...modifiers, event.key].filter(Boolean).join("+").toLowerCase();
}
function typing(event: KeyboardEvent) {
  const editing =
    event.target instanceof HTMLElement &&
    event.target.matches("input,textarea,select,[contenteditable=true]");
  return editing && ((!event.metaKey && !event.ctrlKey) || event.key.toLowerCase() === "z");
}
function ignored(event: KeyboardEvent) {
  if (hasModalOverlay()) {
    if (event.key === "Escape") {
      event.stopPropagation();
    }
    return true;
  }
  if (event.key === "Escape") {
    return yieldEscape(event, studio.getState().panDrawerOpen);
  }
  return Boolean(state.placement && ["r", "f"].includes(keyName(event))) || typing(event);
}
function localEscape(event: KeyboardEvent) {
  return (
    typing(event) || (event.target instanceof Element && Boolean(event.target.closest(".drc-pin")))
  );
}
function yieldEscape(event: KeyboardEvent, panOpen: boolean) {
  if (event.repeat) {
    event.stopPropagation();
    return true;
  }
  if (localEscape(event)) {
    return true;
  }
  if (currentDock() || panOpen || state.placement || document.querySelector(OPEN_POPOVER)) {
    return false;
  }
  return Boolean(state.route?.active);
}
export function finishEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing || !localEscape(event)) {
    return;
  }
  event.stopPropagation();
  event.preventDefault();
  if (event.target instanceof HTMLElement && event.target === document.activeElement) {
    event.target.blur();
  }
  if (event.target instanceof Element && event.target.closest(OPEN_POPOVER)) {
    dismissSpecs();
  }
}
function handlesShortcut(command: string | undefined, dock: Dock | undefined) {
  if (studio.getState().viewMode === "schematic") {
    return command && allowed(command);
  }
  return command || dock;
}

function intercept(event: KeyboardEvent) {
  if (state.settingsOpen) {
    if (!(event.target instanceof Element && event.target.closest("dialog.settings"))) {
      event.stopImmediatePropagation();
    }
    return true;
  }
  if (!event.bubbles || event.isComposing) {
    return true;
  }
  if (keyName(event) === SETTINGS_KEY.toLowerCase()) {
    event.preventDefault();
    event.stopPropagation();
    runCommand("settings.open");
    return true;
  }
  return ignored(event);
}

export function shortcut(event: KeyboardEvent) {
  if (intercept(event)) {
    return;
  }
  const key = keyName(event);
  const binding = studio.getState().keybindings.find((b) => b.key.toLowerCase() === key);
  const dock = dockKeys[key];
  if (!handlesShortcut(binding?.command, dock)) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (binding) {
    runCommand(binding.command);
  } else if (dock) {
    toggleDock(dock);
  }
}
