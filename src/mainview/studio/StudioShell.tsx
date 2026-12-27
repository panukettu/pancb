import { type ComponentType, memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { getDevice } from "../../shared/footprints/index.ts";
import type { DraftPreviewSnapshot } from "../../shared/rpc.ts";
import type { BoardOp, BoardSide, Point2D, UpdateState } from "../../types.ts";
import { CommandPalette } from "../panels/CommandPalette.tsx";
import { GerberView } from "../panels/ExportPanel.tsx";
import { PanDrawer } from "../panels/PanDrawer.tsx";
import { proposalAdditions } from "../proposal.ts";
import {
  activeDocument,
  checkDrc,
  configure,
  installUpdate,
  isDraftBusy,
  studio,
  togglePan,
  useCircuitSelection,
  useStudioStore,
  visibleSelection,
  type StudioState,
} from "../store.ts";
import type { ActiveSelectionTarget, HoverTarget, RouteSessionHint } from "../viewport/types.ts";
import { FabDock } from "./FabDock.tsx";
import { FloatingContextBar } from "./FloatingContextBar.tsx";
import { useGuideVisibility } from "./guides-store.ts";
import { Guides } from "./Guides.tsx";
import { ItemsDock } from "./ItemsDock.tsx";
import { KeyHint } from "./KeyHint.tsx";
import { SchematicHost, ViewSwitch } from "./SchematicHost.tsx";
import { Settings, SettingsButton } from "./Settings.tsx";
import { CloseIcon, DialogButton, Icon } from "./Sheet.tsx";
import {
  cancelPlacement,
  confirmPlacement,
  finishEscape,
  hasModalOverlay,
  runCommand,
  shellState,
  shortcut,
  toggleDock,
  updateShell,
  useShell,
} from "./shell-store.ts";
import { TemplatePicker } from "./TemplatePicker.tsx";
import { ToolTips } from "./ToolTips.tsx";
import type { Dock, RailEntry, ShellPlacement, StudioShellProps } from "./types.ts";
import {
  activeDock,
  boardSizeLabel,
  cursorLabel,
  emptyDrc,
  gridLabel,
  GRID_STEPS,
  coordinates,
} from "./view-model.ts";
import { VisualFinishDock } from "./VisualFinishDock.tsx";
import { VisualPartsDock } from "./VisualPartsDock.tsx";

const DOCKS: Record<Dock, ComponentType> = {
  items: ItemsDock,
  parts: VisualPartsDock,
  finish: VisualFinishDock,
  fab: FabDock,
};
const RAIL: RailEntry[] = [
  { dock: "items", glyph: "M2 3h1m3 0h8M2 8h1m3 0h8M2 13h1m3 0h8", label: "Items" },
  { dock: "parts", glyph: "M2 8h12M8 2v12", label: "Parts" },
  { dock: "finish", glyph: "M8 2a6 6 0 1 1 0 12 6 6 0 1 1 0-12v12m3-10v8", label: "Finish & Art" },
];
const handlers = {
  onConfirmPlacement: confirmPlacement,
  onCancelPlacement: cancelPlacement,
  onSelect: (selection: string[], target?: ActiveSelectionTarget) => {
    studio.update({ selection, target: target ?? null });
  },
  onDispatch: (ops: BoardOp[]) => {
    studio.edit(ops);
  },
  onError: studio.fail,
  onCursorMove: (cursor: Point2D | null) => updateShell({ cursor }),
  onHoverChange: (hover: HoverTarget) => updateShell({ hover }),
  onRouteHint: (route: RouteSessionHint) => updateShell({ route }),
  onActiveSideChange: (activeSide: BoardSide) => updateShell({ activeSide }),
  onCamera3dChange: (camera3d: boolean) => updateShell({ camera3d }),
  onTogglePhoto: () => studio.update({ photoMode: !studio.getState().photoMode }),
  onToggleBacklight: () => studio.update({ backlight: !studio.getState().backlight }),
  onToggleCutouts: () => studio.update({ showCutoutTools: !studio.getState().showCutoutTools }),
  onToggleParts: () => studio.update({ showParts: !studio.getState().showParts }),
  onToggleAirwires: () => updateShell({ showAirwires: !shellState().showAirwires }),
};

function useStudioEffects() {
  useEffect(() => {
    globalThis.focus?.();
    document.addEventListener("keydown", shortcut, true);
    document.body.addEventListener("keydown", finishEscape);
    return () => {
      document.removeEventListener("keydown", shortcut, true);
      document.body.removeEventListener("keydown", finishEscape);
    };
  }, []);
}
function DrcScheduler() {
  const doc = useStudioStore((s) => s.project.document);
  useEffect(() => {
    const { drc } = studio.getState();
    if (drc?.revision === doc.revision && drc.profileId === doc.rules.profileId) {
      return undefined;
    }
    const timer = setTimeout(checkDrc, 150);
    return () => clearTimeout(timer);
  }, [doc]);
  return null;
}
function viewportDoc(state: StudioState) {
  return !state.pendingProposal && state.liveDraft
    ? state.liveDraft.document
    : state.project.document;
}
function viewportDrc(state: StudioState) {
  if (state.pendingProposal) {
    return state.draftReview?.drcAfter ?? state.drc;
  }
  if (state.liveDraft) {
    return state.liveDraft.drc.status === "ready" ? state.liveDraft.drc.report : null;
  }
  return state.drc;
}

function useViewportBoard() {
  const doc = useStudioStore(viewportDoc);
  const drc = useStudioStore(viewportDrc);
  const proposal = useStudioStore((s) => s.pendingProposal);
  const readOnly = useStudioStore((s) => Boolean(s.liveDraft && !s.pendingProposal));
  const selection = useStudioStore((s) => visibleSelection(s).selection);
  const { selected, removedFrom } = useCircuitSelection();
  const activeLayer = useStudioStore((s) => s.activeLayer);
  const focusPoint = useStudioStore((s) => visibleSelection(s).focus);
  const fallbackDrc = useMemo(() => emptyDrc(doc), [doc]);
  return {
    doc,
    drc: drc ?? fallbackDrc,
    proposal,
    readOnly,
    selection,
    padNumber: selected.padNumber,
    netId: selected.netId,
    removedFrom,
    activeLayer,
    focusPoint,
  };
}
function useViewportFlags() {
  const inactive = useStudioStore((s) => s.viewMode === "schematic" || hasModalOverlay(s));
  const dockOpen = useStudioStore((s) => !s.collapsed);
  const panOpen = useStudioStore((s) => s.panDrawerOpen);
  const gridMm = useStudioStore((s) => s.settings.gridMm);
  const units = useStudioStore((s) => s.settings.units);
  const snapEnabled = useStudioStore((s) => s.settings.snapEnabled);
  const photoMode = useStudioStore((s) => s.photoMode);
  const backlight = useStudioStore((s) => s.backlight);
  const showCutoutTools = useStudioStore((s) => s.showCutoutTools);
  const showParts = useStudioStore((s) => s.showParts);
  return {
    inactive,
    dockOpen,
    panOpen,
    gridMm,
    units,
    snapEnabled,
    photoMode,
    backlight,
    showCutoutTools,
    showParts,
  };
}
function ViewportHostView({ Viewport }: StudioShellProps) {
  const board = useViewportBoard();
  const flags = useViewportFlags();
  const placement = useShell((x) => x.placement);
  const activeSide = useShell((x) => x.activeSide);
  const showAirwires = useShell((x) => x.showAirwires);
  const dark = useShell((x) => x.dark);
  const camera = useShell((x) => x.camera);
  const settingsOpen = useShell((x) => x.settingsOpen);
  return (
    <Viewport
      {...handlers}
      {...board}
      {...flags}
      inactive={flags.inactive || settingsOpen}
      placement={placement}
      activeSide={activeSide}
      showAirwires={showAirwires}
      darkStudio={dark}
      cameraRequest={camera}
    />
  );
}
const ViewportHost = memo(ViewportHostView);
function History() {
  const canUndo = useStudioStore((s) => Boolean(s.undoStack && !isDraftBusy(s)));
  const canRedo = useStudioStore((s) => Boolean(s.redoStack && !isDraftBusy(s)));
  return (
    <>
      <button
        type="button"
        className="icon"
        aria-label="Undo"
        disabled={!canUndo}
        onClick={() => studio.undo()}
      >
        <Icon path="M6 2 2 6l4 4M2 6h7a5 5 0 0 1 5 5v2" />
        <span className="tool-label">Undo</span>
        <KeyHint command="edit.undo" />
      </button>
      <button
        type="button"
        className="icon"
        aria-label="Redo"
        disabled={!canRedo}
        onClick={() => studio.redo()}
      >
        <Icon path="m10 2 4 4-4 4m4-4H7a5 5 0 0 0-5 5v2" />
        <span className="tool-label">Redo</span>
        <KeyHint command="edit.redo" />
      </button>
    </>
  );
}
function IdentityView() {
  const doc = useStudioStore((s) => activeDocument(s));
  const dirty = useStudioStore((s) => s.project.dirty);
  const templatesOpen = useStudioStore((s) => Boolean(s.templatePicker));
  return (
    <div className="pill glass identity">
      <i className="mark" aria-hidden="true" />
      <b>pancb</b>
      <span className="name" title={doc.meta.name}>
        {doc.meta.name}
      </span>
      {dirty && (
        <span className="unsaved" role="img" aria-label="Unsaved edits">
          *
        </span>
      )}
      <small className="badge">{boardSizeLabel(doc)}</small>
      <DialogButton action="templates.open" aria-label="Templates" aria-expanded={templatesOpen}>
        Templates <KeyHint command="templates.open" />
      </DialogButton>
      <History />
      <button type="button" aria-label="Save" onClick={() => runCommand("file.save")}>
        Save <KeyHint command="file.save" />
      </button>
    </div>
  );
}
export const Identity = memo(IdentityView);
function ThemeButton() {
  const dark = useShell((s) => s.dark);
  const title = dark ? "Light studio" : "Dark studio";
  const sun =
    "M11 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 1v1m0 12v1M1 8h1m12 0h1M3 3l1 1m8 8 1 1M3 13l1-1m8-8 1-1";
  const moon = "M14 9.5A6.2 6.2 0 0 1 6.5 2 6.2 6.2 0 1 0 14 9.5Z";
  return (
    <button
      type="button"
      className="pill glass icon"
      aria-label={title}
      onClick={() => updateShell({ dark: !dark })}
    >
      <Icon path={dark ? sun : moon} />
      <span className="tool-label">{dark ? "Light" : "Dark"}</span>
    </button>
  );
}
function DrcButton() {
  const errors = useStudioStore((s) => s.drc?.errors);
  const fab = useStudioStore((s) => activeDock(s.activePanel, s.collapsed) === "fab");
  return (
    <button
      type="button"
      className="pill glass board-action"
      aria-label="Design rules"
      aria-expanded={fab}
      onClick={() => runCommand("drc.toggle")}
    >
      DRC <b className={errors ? "hot" : "ok"}>{errors ?? "…"}</b> <KeyHint command="drc.toggle" />
    </button>
  );
}
function GuidesButton() {
  const visibility = useGuideVisibility();
  return (
    <button
      type="button"
      className="pill glass icon guide-button"
      aria-label="Guides"
      aria-expanded={visibility === "open"}
      onClick={() => runCommand("guides.open")}
    >
      <Icon path="M8 4Q5 2 1 3v10q4-1 7 1 3-2 7-1V3Q11 2 8 4Zm0 0v10" />
      <span className="tool-label">Guides</span>
      <KeyHint command="guides.open" />
    </button>
  );
}
function ActionsView() {
  const panDrawerOpen = useStudioStore((s) => s.panDrawerOpen);
  const fab = useStudioStore((s) => activeDock(s.activePanel, s.collapsed) === "fab");
  return (
    <div className="top-right">
      <DrcButton />
      <button
        type="button"
        className="pill glass board-action"
        aria-label="Export"
        aria-pressed={fab}
        onClick={() => toggleDock("fab")}
      >
        Export <KeyHint command="dock.fab" />
      </button>
      <button
        type="button"
        className="pill glass"
        aria-label="Pan AI"
        aria-pressed={panDrawerOpen}
        onClick={togglePan}
      >
        Pan AI <KeyHint command="pan.toggle" />
      </button>
      <GuidesButton />
      <SettingsButton />
      <ThemeButton />
    </div>
  );
}
export const Actions = memo(ActionsView);
function RailTools() {
  const gerber = useStudioStore((s) => s.viewMode === "gerber");
  const paletteOpen = useStudioStore((s) => s.paletteOpen);
  return (
    <>
      <button
        type="button"
        aria-label="Gerber"
        aria-pressed={gerber}
        onClick={() => studio.setView("gerber")}
      >
        <Icon path="M2 5h12M2 11h12M6 2 4 14m8-12-2 12" />
        <span className="tool-label">Gerber</span>
      </button>
      <DialogButton action="palette.open" aria-label="Find commands" aria-expanded={paletteOpen}>
        <Icon path="M6 6H4a2 2 0 1 1 2-2v8a2 2 0 1 1-2-2h8a2 2 0 1 1-2 2V4a2 2 0 1 1 2 2H6Z" />
        <KeyHint command="palette.open" />
        <span className="tool-label">Find</span>
      </DialogButton>
    </>
  );
}
function RailView() {
  const dock = useStudioStore((s) => activeDock(s.activePanel, s.collapsed));
  return (
    <nav className="rail glass" aria-label="Studio">
      {RAIL.map((r) => (
        <button
          type="button"
          key={r.dock}
          aria-label={r.label}
          aria-pressed={dock === r.dock}
          onClick={() => toggleDock(r.dock)}
        >
          <Icon path={r.glyph} />
          <KeyHint command={`dock.${r.dock}`} />
          <span className="tool-label">{r.dock === "finish" ? "Finish" : r.label}</span>
        </button>
      ))}
      <RailTools />
    </nav>
  );
}
export const Rail = memo(RailView);
function hoverLabel(hover: HoverTarget) {
  if (hover.kind === "pad") {
    return `PAD ${hover.padNumber}`;
  }
  if (hover.kind === "component") {
    return hover.ref;
  }
  return hover.kind === "none" ? "" : hover.kind.toUpperCase();
}
function GridControl() {
  const gridMm = useStudioStore((s) => s.settings.gridMm);
  const units = useStudioStore((s) => s.settings.units);
  const snapEnabled = useStudioStore((s) => s.settings.snapEnabled);
  const steps = GRID_STEPS.map((step) => step.gridMm);
  if (!steps.includes(gridMm)) {
    steps.push(gridMm);
  }
  return (
    <>
      <label className="inline" title={`Grid ${gridLabel({ gridMm, units })}`}>
        Grid
        <select
          aria-label="Grid"
          value={gridMm}
          onChange={(e) => configure({ gridMm: Number(e.target.value) })}
        >
          {steps.map((step) => (
            <option key={step} value={step}>
              {gridLabel({ gridMm: step, units })}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        title="Snap to grid"
        aria-pressed={snapEnabled}
        onClick={() => configure({ snapEnabled: !snapEnabled })}
      >
        Snap
      </button>
    </>
  );
}
function TelemetryView() {
  const units = useStudioStore((s) => s.settings.units);
  const cursor = useShell((s) => s.cursor);
  const hover = useShell((s) => s.hover);
  const side = useShell((s) => s.activeSide);
  const { x, y } = coordinates(cursor, units);
  const next = units === "mm" ? "mil" : "mm";
  return (
    <div className="pill glass telemetry">
      <b className="side" data-side={side}>
        {side === "top" ? "Top" : "Bottom"}
      </b>
      <GridControl />
      <output className="cursor" aria-live="off" aria-label={cursorLabel(cursor, units)}>
        X<span>{x}</span>Y<span>{y}</span>
      </output>
      <button
        type="button"
        className="units"
        aria-label="Units"
        title={`Switch to ${next}`}
        onClick={() => configure({ units: next })}
      >
        {units}
      </button>
      <output>{hoverLabel(hover)}</output>
    </div>
  );
}
const Telemetry = memo(TelemetryView);
function RouteHint() {
  const route = useShell((s) => s.route);
  const show = useStudioStore((s) => s.settings.showShortcuts);
  if (!route?.active) {
    return null;
  }
  return (
    <div className="hint glass">
      <b>ROUTING {route.netName ?? "NET"}</b> · {route.layer} · {route.segmentCount} seg
      {show && (
        <>
          {" "}
          · <KeyHint command="route.via" /> Via · <kbd>Esc</kbd> Cancel
        </>
      )}
    </div>
  );
}
function draftDrcText(draft: DraftPreviewSnapshot) {
  return draft.drc.status === "ready" ? `DRC ${draft.drc.report.errors} errors` : "DRC pending";
}
function ProposalHint() {
  const p = useStudioStore((s) => s.pendingProposal);
  const review = useStudioStore((s) => s.draftReview);
  const live = useStudioStore((s) => s.liveDraft);
  if (!p) {
    if (!live) {
      return null;
    }
    const { counts } = live;
    return (
      <div className="hint glass preview-hint" role="status">
        <b>Draft v{live.previewVersion}</b> {counts.routedNets} routed · {counts.airwires} airwires
        {" · "}
        {draftDrcText(live)}
      </div>
    );
  }
  const { counts } = proposalAdditions(p);
  const summary = [...counts, `~${p.movedIds.length}`, `−${p.removedIds.length}`].join(" · ");
  const title = review?.completion === "incomplete" ? "Incomplete" : "Preview";
  return (
    <div className="hint glass preview-hint">
      <b>{title}</b> {summary} · DRC {p.drcBefore} → {p.drcAfter}
      <button type="button" className="key primary" onClick={() => studio.acceptProposal()}>
        Accept
      </button>
      <button type="button" className="key" onClick={() => studio.discardProposal()}>
        Discard
      </button>
    </div>
  );
}
function SaveNotice() {
  const notice = useStudioStore((s) => s.notice);
  useEffect(() => {
    if (!notice) {
      return undefined;
    }
    const timer = setTimeout(() => studio.update({ notice: "" }), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  return notice ? (
    <div className="hint glass" role="status">
      {notice}
    </div>
  ) : null;
}
function updateLabel({ phase, version, manual }: UpdateState) {
  if (phase === "ready") {
    return `Update v${version} ready`;
  }
  if (phase === "applying") {
    return "Restarting…";
  }
  if (!manual || phase === "idle") {
    return null;
  }
  return phase === "downloading" ? `Downloading v${version}…` : "Checking for updates…";
}
function UpdateHint() {
  const appUpdate = useStudioStore((s) => s.appUpdate);
  const label = appUpdate && updateLabel(appUpdate);
  if (!label) {
    return null;
  }
  return (
    <div className="hint glass update-hint" role="status">
      {label}
      {appUpdate.phase === "ready" && (
        <>
          <button type="button" className="key primary" onClick={installUpdate}>
            Restart
          </button>
          <button
            type="button"
            className="icon"
            aria-label="Dismiss update"
            title="Dismiss"
            onClick={() => studio.update({ appUpdate: null })}
          >
            <CloseIcon />
          </button>
        </>
      )}
    </div>
  );
}
function StatusHint() {
  const readOnly = useStudioStore((s) => s.project.readOnly);
  const readOnlyReason = useStudioStore((s) => s.project.readOnlyReason);
  const error = useStudioStore((s) => s.error);
  return (
    <>
      {readOnly && <div className="hint glass">READ-ONLY · {readOnlyReason}</div>}
      {error && (
        <div className="hint glass" role="alert">
          {error}
          <button
            type="button"
            className="icon"
            aria-label="Dismiss error"
            title="Dismiss"
            onClick={() => studio.update({ error: "" })}
          >
            <CloseIcon />
          </button>
        </div>
      )}
    </>
  );
}
function closeGerber() {
  studio.setView("2d");
}
function GerberModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="gerber"
      aria-label="Gerber Self-Inspector"
      onCancel={closeGerber}
    >
      <div className="sheet-head">
        <h2>Gerber Self-Inspector</h2>
        <button
          type="button"
          className="icon"
          aria-label="Close Gerber"
          title="Close · Esc"
          onClick={closeGerber}
        >
          <CloseIcon />
        </button>
      </div>
      <GerberView />
    </dialog>
  );
}
function useDockSpace(dock: Dock | null) {
  const pan = useStudioStore((s) => s.panDrawerOpen);
  const previous = useRef(dock);
  useLayoutEffect(() => {
    const openedDock = previous.current !== dock;
    previous.current = dock;
    const workspace = document.querySelector(".studio");
    if (!workspace || !dock || !pan) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      if (workspace.clientWidth < 960) {
        studio.update(openedDock ? { panDrawerOpen: false } : { collapsed: true });
      }
    });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [dock, pan]);
}

function OverlaysView() {
  const schematic = useStudioStore((s) => s.viewMode === "schematic");
  const dock = useStudioStore((s) =>
    s.viewMode === "schematic" ? null : activeDock(s.activePanel, s.collapsed),
  );
  const paletteOpen = useStudioStore((s) => s.paletteOpen);
  const templatesOpen = useStudioStore((s) => Boolean(s.templatePicker));
  const gerber = useStudioStore((s) => s.viewMode === "gerber");
  useDockSpace(dock);
  const Active = dock ? DOCKS[dock] : null;
  return (
    <>
      {Active && <Active />}
      <PanDrawer />
      <Guides />
      <ToolTips />
      {!schematic && paletteOpen && <CommandPalette />}
      {templatesOpen && <TemplatePicker />}
      {gerber && <GerberModal />}
    </>
  );
}
const Overlays = memo(OverlaysView);
function placementLabel(placement: ShellPlacement) {
  if (placement.kind === "hole") {
    return `Mounting Hole (${placement.drillMm} mm)`;
  }
  if (placement.kind === "slot") {
    return `Slot (${placement.lengthMm} × ${placement.widthMm} mm)`;
  }
  if (placement.kind === "label") {
    return "Silkscreen Label";
  }
  const device = placement.deviceId && getDevice(placement.deviceId);
  return device
    ? `${device.source.mpn ?? device.name} · ${placement.footprint.name}`
    : placement.footprint.name;
}
function Hints() {
  const schematic = useStudioStore((s) => s.viewMode === "schematic");
  const reviewing = useStudioStore((s) => isDraftBusy(s));
  const placement = useShell((s) => s.placement);
  return (
    <div className="hints">
      {placement && !schematic && !reviewing && (
        <div role="status" className="hint glass placement">
          <b>Placing {placementLabel(placement)}</b>
          <button type="button" className="key" onClick={cancelPlacement}>
            Cancel
          </button>
        </div>
      )}
      {!schematic && <RouteHint />}
      <ProposalHint />
      <SaveNotice />
      <UpdateHint />
      <StatusHint />
    </div>
  );
}

export function StudioShell({ Viewport }: StudioShellProps) {
  useStudioEffects();
  const labels = useStudioStore((s) => s.settings.showToolLabels);
  const shortcuts = useStudioStore((s) => s.settings.showShortcuts);
  const dark = useShell((s) => s.dark);
  const schematic = useStudioStore((s) => s.viewMode === "schematic");
  const project = useStudioStore((s) => s.panProjectKey);
  const reviewing = useStudioStore((s) => isDraftBusy(s));
  const placement = useShell((s) => s.placement);
  return (
    <div
      className="studio"
      data-labels={labels}
      data-shortcuts={shortcuts}
      data-schematic={schematic}
      data-theme={dark ? "dark" : "light"}
    >
      <DrcScheduler />
      <div className="canvas" inert={schematic}>
        <ViewportHost Viewport={Viewport} />
      </div>
      <SchematicHost key={project} />
      <header className="studio-header">
        <Identity />
        <ViewSwitch />
        <Actions />
      </header>
      <Hints />
      {!schematic && <Rail />}
      {!schematic && <Telemetry />}
      {!schematic && !reviewing && !placement && <FloatingContextBar />}
      <Overlays />
      <Settings />
    </div>
  );
}
