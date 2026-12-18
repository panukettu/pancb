import { useStudioStore } from "../store.ts";
import { menuKeys, shortcutLabel, useActiveKeys } from "./shortcuts.ts";

type Row = [label: string, ...keys: string[]];
interface Group {
  title: string;
  rows: Row[];
}

const labels: Record<string, string> = {
  "settings.open": "Settings",
  "guides.open": "Guides",
  "file.new": "New project",
  "file.open": "Open project",
  "file.save": "Save board",
  "edit.undo": "Undo",
  "edit.redo": "Redo",
  "text.cut": "Cut text",
  "text.copy": "Copy text",
  "text.paste": "Paste text",
  "text.selectAll": "Select all text",
  "palette.open": "Command palette · Board",
  "pan.toggle": "Toggle Pan AI",
  "app.quit": "Quit PanCB",

  "dock.items": "Items",
  "dock.parts": "Parts",
  "dock.finish": "Finish & Art",
  "dock.fab": "Manufacturing",
  "tool.place": "Open Parts",
  "tool.select": "Dismiss overlay or clear selection",
  "component.rotate": "Rotate selection 90°",
  "component.flip": "Flip selection",
  "view.2d": "Top view",
  "view.3d": "Isometric view",
  "view.backlight": "Backlight",
  "view.toggle3d": "Toggle 3D",
  "view.photoMode": "Photo preview",
  "view.parts": "Toggle 3D parts",
  "view.zoomFit": "Fit top view",
  "drc.run": "Run DRC",
  "drc.toggle": "Design rules",
  "templates.open": "Templates",
  "export.step": "Open STEP export",
  "export.fab": "Open fabrication export",
  "tool.route": "Route tool",
  "tool.zone": "Zone tool",
  "tool.measure": "Measure tool",
  "route.via": "Via command",
};

function GroupRows({ title, rows }: Group) {
  const visible = rows.filter((row) => row.length > 1);
  if (!visible.length) {
    return null;
  }
  return (
    <section>
      <h3>{title}</h3>
      {visible.map(([label, ...keys], i) => (
        <div className="binding" key={i}>
          {label}
          <span>
            {keys.map((key) => (
              <kbd key={key}>{shortcutLabel(key)}</kbd>
            ))}
          </span>
        </div>
      ))}
    </section>
  );
}

function labelFor(command: string) {
  return Object.hasOwn(labels, command) ? (labels[command] ?? command) : command;
}

const menu: Row[] = Object.entries(menuKeys).map(([command, key]) => [labelFor(command), key]);

function useGroups(): Group[] {
  const bindings = useStudioStore((s) => s.keybindings);
  const keys = useActiveKeys();
  const docks: Row[] = [];
  const board: Row[] = [["Alternate ⌘ modifier in studio bindings", "Control"]];
  for (const [command, chords] of keys) {
    const extra = chords.filter((key) => key.toLowerCase() !== menuKeys[command]?.toLowerCase());
    const rows = command.startsWith("dock.") ? docks : board;
    if (command !== "route.via") {
      rows.push([labelFor(command), ...extra]);
    }
  }
  const inactive: Row[] = bindings
    .filter(
      ({ command, key }) =>
        !keys.get(command)?.some((chord) => chord.toLowerCase() === key.toLowerCase()),
    )
    .map(({ command, key }) => [labelFor(command), key]);
  return [
    { title: "macOS menu", rows: menu },
    { title: "Board docks", rows: docks },
    { title: "Studio shortcuts", rows: board },
    ...contexts(
      bindings.map((b) => b.key.toLowerCase()),
      keys.get("tool.select") ?? [],
      keys.get("route.via") ?? [],
    ),
    { title: "Unavailable in this studio", rows: inactive },
  ];
}

function navigation(taken: string[]): Group {
  const fit = taken.includes("0") ? [] : ["0"];
  const side = ["f", "Shift+f"].filter((key) => !taken.includes(key.toLowerCase()));
  const rotate = ["r", "Shift+r"].filter((key) => !taken.includes(key.toLowerCase()));
  return {
    title: "Selection & camera",
    rows: [
      ["Select an item or clear on empty space", "Click"],
      ["Move selection or handle", "Drag"],
      ["Rotate visible component", ...rotate],
      ["Flip component or switch board side", ...side],
      ["Orbit", "Alt+Drag", "Right drag", "Alt+Scroll"],
      ["Pan", "Shift+Drag", "Middle drag", "Shift+Scroll", "Two-finger scroll"],
      ["Zoom", "Wheel", "Pinch", "Meta+Scroll", "Control+Scroll"],
      ["Fit current view", ...fit],
      ["Fit view on empty space", "Double-click"],
      ["Orbit view cube", "Drag"],
    ],
  };
}

function contexts(taken: string[], dismiss: string[], boundVias: string[]): Group[] {
  const via = ["e", "Shift+e"].filter((key) => !taken.includes(key.toLowerCase()));
  return [
    navigation(taken),
    {
      title: "Placement",
      rows: [
        ["Place footprint", "Click"],
        ["Rotate 90°", "r"],
        ["Flip side", "f"],
        ["Cancel placement", "Escape", "Right click"],
      ],
    },
    {
      title: "Routing",
      rows: [
        ["Connect pads on the same net", "Drag pad to pad"],
        ["Add via while dragging", ...boundVias, ...via],
        ["Cancel route", "Escape"],
      ],
    },
    ...overlays(dismiss),
  ];
}

function overlays(dismiss: string[]): Group[] {
  return [
    {
      title: "Fields & overlays",
      rows: [
        ["Apply dimension, property or net", "Enter"],
        ["Leave field or dismiss DRC pin", "Escape"],
        ["Dismiss specs or dock", ...dismiss],
        ["Close Settings, Templates or Gerber", "Escape"],
        ["Minimize guide", "Escape"],
        ["Change Settings tab", "ArrowLeft", "ArrowRight", "Home", "End"],
        ["Move focus", "Tab", "Shift+Tab"],
      ],
    },
    {
      title: "Command palette · Board",
      rows: [
        ["Select command", "ArrowUp", "ArrowDown"],
        ["Run command", "Enter"],
        ["Close palette", "Escape"],
      ],
    },
    ...panAndSchematic(dismiss),
  ];
}

function panAndSchematic(dismiss: string[]): Group[] {
  return [
    {
      title: "Pan AI",
      rows: [
        ["Send prompt", "Enter"],
        ["New line", "Shift+Enter"],
        ["Leave prompt", "Escape"],
        ["Close drawer", ...dismiss],
      ],
    },
    {
      title: "Schematic",
      rows: [
        ["Choose focused symbol, pin or net", "Enter", "Space"],
        ["Locate first search result", "Enter"],
        ["Dismiss search", "Escape"],
        ["Clear selection", ...dismiss],
        ["Pan sheet", "Drag"],
        ["Zoom sheet", "Wheel"],
      ],
    },
  ];
}

export function Keybindings() {
  const groups = useGroups();
  return (
    <>
      {groups.map((group) => (
        <GroupRows key={group.title} {...group} />
      ))}
    </>
  );
}
