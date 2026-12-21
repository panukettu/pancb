import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { FAB_PROFILES } from "../../shared/drc/index.ts";
import { APP_ICON_IDS } from "../../shared/settings.ts";
import type { AppIcon } from "../../types.ts";
import { Choice, Toggle } from "../panels/InspectorPanel.tsx";
import { configure, useStudioStore } from "../store.ts";
import { Keybindings } from "./Keybindings.tsx";
import { KeyHint } from "./KeyHint.tsx";
import { CloseIcon, DialogButton, Icon } from "./Sheet.tsx";
import { updateShell, useShell } from "./shell-store.ts";
import { GRID_STEPS, gridLabel } from "./view-model.ts";

export function SettingsButton() {
  const open = useShell((s) => s.settingsOpen);
  return (
    <DialogButton
      action="settings.open"
      className="pill glass icon"
      aria-label="Settings"
      aria-expanded={open}
    >
      <Icon path="M2 4h3m4 0h5M2 12h6m4 0h2M9 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0m3 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0" />
      <span className="tool-label">Settings</span>
      <KeyHint command="settings.open" />
    </DialogButton>
  );
}

export function Settings() {
  const open = useShell((s) => s.settingsOpen);
  return open ? <SettingsDialog /> : null;
}

function dismiss(dialog: HTMLDialogElement | null) {
  dialog?.close();
  updateShell({ settingsOpen: false });
}

function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
  event.stopPropagation();
  if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.repeat) {
    event.preventDefault();
    dismiss(event.currentTarget);
  }
}

function useSettingsDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    document.querySelector(".canvas canvas")?.dispatchEvent(new PointerEvent("pointercancel"));
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus();
  }, []);
  return dialog;
}

interface HeadingProps extends TabsProps {
  close: () => void;
}

function Heading({ close, ...tabsProps }: HeadingProps) {
  return (
    <div className="sheet-head">
      <h2>Settings</h2>
      <Tabs {...tabsProps} />
      <button
        type="button"
        className="icon"
        aria-label="Close settings"
        title="Close · Esc"
        onClick={close}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

function SettingsDialog() {
  const dialog = useSettingsDialog();
  const [active, setActive] = useState<Tab>("General");
  return (
    <dialog
      className="settings"
      aria-label="Settings"
      ref={dialog}
      onCancel={(event) => dismiss(event.currentTarget)}
      onKeyDown={handleKey}
    >
      <Heading active={active} select={setActive} close={() => dismiss(dialog.current)} />
      <div
        className="sheet-body"
        role="tabpanel"
        key={active}
        id="settings-panel"
        aria-labelledby={`settings-${active}`}
        tabIndex={0}
      >
        {active === "General" ? <General /> : <Keybindings />}
      </div>
    </dialog>
  );
}

const tabs = ["General", "Keybindings"] as const;
type Tab = (typeof tabs)[number];
interface TabsProps {
  active: Tab;
  select: (tab: Tab) => void;
}

function Tabs({ active, select }: TabsProps) {
  return (
    <div className="chips" role="tablist" aria-label="Settings sections">
      {tabs.map((tab) => (
        <button
          key={tab}
          id={`settings-${tab}`}
          type="button"
          className="chip"
          role="tab"
          aria-selected={tab === active}
          aria-controls="settings-panel"
          tabIndex={tab === active ? 0 : -1}
          onClick={(event) => {
            event.currentTarget.focus();
            select(tab);
          }}
          onKeyDown={(event) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const first =
                event.key === "Home" || (event.key !== "End" && active === "Keybindings");
              document.getElementById(first ? "settings-General" : "settings-Keybindings")?.click();
            }
          }}
        >
          {tab}
        </button>
      ))}
    </div>
  );
}

const profiles = Object.values(FAB_PROFILES).map((p) => p.profileId);
function BoardSettings() {
  const settings = useStudioStore((s) => s.settings);
  const { gridMm, units } = settings;
  const steps = [...new Set([...GRID_STEPS.map((step) => step.gridMm), gridMm])];
  return (
    <section>
      <h3>Board</h3>
      <Choice
        label="Working units"
        value={units}
        options={["mm", "mil"] as const}
        change={(value) => configure({ units: value })}
      />
      <Choice
        label="Grid"
        value={String(gridMm)}
        options={steps.map(String)}
        names={steps.map((step) => gridLabel({ gridMm: step, units }))}
        change={(value) => configure({ gridMm: Number(value) })}
      />
      <Toggle
        label="Snap to grid"
        value={settings.snapEnabled}
        change={(snapEnabled) => configure({ snapEnabled })}
      />
      <Choice
        label="Default fab for new boards"
        value={settings.defaultFabProfile}
        options={profiles}
        change={(defaultFabProfile) => configure({ defaultFabProfile })}
      />
    </section>
  );
}

function WorkspaceSettings() {
  const settings = useStudioStore((s) => s.settings);
  return (
    <section>
      <h3>Workspace</h3>
      <Toggle
        label="Tool labels"
        value={settings.showToolLabels}
        change={(showToolLabels) => configure({ showToolLabels })}
      />
      <Toggle
        label="Keyboard shortcuts"
        value={settings.showShortcuts}
        change={(showShortcuts) => configure({ showShortcuts })}
      />
      <Toggle
        label="Hover tips"
        value={settings.showTips}
        change={(showTips) => configure({ showTips })}
      />
    </section>
  );
}

const iconNames: Record<AppIcon, string> = {
  primary: "Obsidian glyph",
  secondary: "Pixel craft",
  tertiary: "Swiss cutout",
};

function AppIconPicker() {
  const selected = useStudioStore((s) => s.settings.appIcon);
  return (
    <div className="binding" role="group" aria-labelledby="app-icon-label">
      <span id="app-icon-label">App icon</span>
      <span>
        {APP_ICON_IDS.map((appIcon) => (
          <button
            type="button"
            className="chip"
            key={appIcon}
            aria-pressed={selected === appIcon}
            onClick={() => configure({ appIcon })}
          >
            <img src={`icons/${appIcon}.png`} width="32" height="32" alt="" />
            {iconNames[appIcon]}
          </button>
        ))}
      </span>
    </div>
  );
}

function General() {
  const settings = useStudioStore((s) => s.settings);
  return (
    <>
      <WorkspaceSettings />
      <BoardSettings />
      <section>
        <h3>Application</h3>
        <AppIconPicker />
        <Toggle
          label="Automatic updates"
          value={settings.autoUpdate}
          change={(autoUpdate) => configure({ autoUpdate })}
        />
        <Toggle
          label="Auto-connect to Pan"
          value={settings.panAutoConnect}
          change={(panAutoConnect) => configure({ panAutoConnect })}
        />
        <Toggle
          label="High refresh rate"
          value={settings.fullFrameRate}
          change={(fullFrameRate) => configure({ fullFrameRate })}
        />
      </section>
    </>
  );
}
