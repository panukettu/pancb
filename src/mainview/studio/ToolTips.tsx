import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { rpc } from "../rpc.ts";
import { useStudioStore } from "../store.ts";
import { SILKSCREEN_MARKS } from "./silkscreen-marks.ts";

const markHelp = Object.fromEntries(SILKSCREEN_MARKS.map((m) => [m.buttonLabel, m.tooltip]));

const help: Record<string, string> = {
  Templates: "Start from an example design or a blank board.",
  Save: "Choose a name and location on the first save. Later saves update the same project.",
  Undo: "Reverse the last board edit.",
  Redo: "Reapply the most recent undone edit.",
  Board: "Place components, assign nets and route traces on the physical board.",
  Schematic: "Follow logical connections. Select a symbol or pin to find it on the board.",
  "Design rules": "Check clearances and routing against the board’s fabrication profile.",
  Export: "Check design rules and create manufacturing ZIPs or a 3D STEP file.",
  "Pan AI": "Choose a provider and review suggested changes before applying them.",
  Ask: "Ask a question about this board and the current selection.",
  Design: "Request a proposed change. Review the board and rule checks before accepting it.",
  "Expand Pan": "Open the conversation and provider settings.",
  "Pan settings": "Choose the provider, model and access for your next message.",
  "Clear conversation": "Clear the conversation for this project.",
  Guides: "Build a coin-cell LED blinker from an empty board through Gerber export.",
  Settings: "Adjust the workspace, grid and board defaults or look up keybindings.",
  "Dark studio": "Switch to a dark workspace. Board finishes stay the same.",
  "Light studio": "Switch to a light workspace. Board finishes stay the same.",
  Items: "Find, select and lock objects on this board. Inspect nets and unrouted connections.",
  Parts: "Choose a footprint and its dimensions, then click the board to place it.",
  Airwires: "Show which pads still need a copper connection.",
  "Fill Copper Pour": "Recalculate existing copper zones around the current tracks and pads.",
  "Export .dsn":
    "Save a Specctra design for external routing. Import the routed session as a .ses file.",
  "Finish & Art": "Choose solder mask, surface finish and silk. Add text, dials and cutouts.",
  Gerber: "Inspect the current fabrication layers, drills and assembly placements.",
  "Find commands": "Search for a command, template, panel or fabrication profile.",
  "View top": "Look straight down at the front copper layer.",
  "View bottom": "Turn the board over to work on the back.",
  "View front": "Inspect the board and component heights from the edge.",
  "View iso": "Inspect the assembly in 3D. Drag the cube to orbit.",
  PARTS: "Show or hide 3D component bodies to inspect the bare board.",
  PHOTO: "Preview the board finish without editing overlays.",
  LED: "Preview light through board windows.",
  CUTOUTS: "Show component cutout tools for enclosure design.",
  NETS: "Show airwires between pads that still need copper. Drag between pads to route.",
  Grid: "Set the spacing between snap points on the board.",
  Snap: "Align edits to the grid and nearby components.",
  Units: "Switch measurements between millimetres and mils.",
  "+ Part": "Open the footprint library and choose a part to place.",
  "+ Hole": "Add a mounting hole. Select it to choose the drill size and plating.",
  "+ Slot": "Add a slot and adjust its position and dimensions on the board.",
  "+ Label": "Add a silkscreen text label on the active side.",
  Marks: "Attach a silkscreen mark to this part so it follows the part.",
  Finish: "Choose board colours, finishes and artwork.",
  "ENIG Gold": "Use exposed copper for this artwork. Choose an ENIG board finish for gold plating.",
  "Raised Mask": "Leave copper under the solder mask to lift the surface.",
  Matte: "Clear copper under the artwork on this side of the board.",
  Silk: "Print the artwork in the board’s silkscreen colour.",
  "Light Window":
    "Open the mask and clear copper on both outer faces. Check inner layers separately.",
  Cutout: "Route the shape through the board. Check its clearance from copper and mounting points.",
  "Flip Side": "Move the selected artwork to the other face.",
  Detach: "Unanchor this mark from its component so it stays at its board position.",
  NPTH: "Non-plated through hole. Toggle to request plating.",
  Plated: "The hole wall receives metal plating. Toggle for an unplated hole.",
  ...markHelp,
  "+ Hanger Tab": "Add a breakaway hanging tab to the board.",
  "↻ 90°": "Rotate the selected part by a quarter turn.",
  "⇄ Flip": "Move the selected part to the opposite face of the board.",
  "🔒 Lock": "Toggle protection against moving or rotating this part.",
  DNP: "Do not populate. Keep the footprint on the board and omit it from assembly lists.",
  "⧉ Dup": "Create a copy with a new reference designator.",
  "⌫ Delete": "Remove this item and any attached artwork.",
  Specs: "Set position, angle, part numbers and the JLCPCB rotation offset.",
  Net: "Assign this pin to a net. Drag between pads on the same net to route.",
  "Run DRC": "Check the board against the selected fabrication rules.",
  "Gerber Self-Inspector": "Check the layer preview and placements for the current export target.",
  "Export STEP (Shapr3D)": "Write an enclosure model with cutout tools to check mechanical fit.",
  "Export STEP": "Write a mechanical model for enclosure and fit checks.",
  "Export ZIP": "Write Gerbers, drills and the selected vendor’s assembly files.",
  "JLCPCB ZIP": "Export a JLCPCB package using the board’s current design rules.",
  "PCBWay ZIP": "Export a PCBWay package using the board’s current design rules.",
  "Fit schematic": "Fit the whole circuit in the available space.",
  "Zoom in": "Enlarge the schematic.",
  "Zoom out": "Show more of the schematic.",
};

interface Tip {
  element: HTMLElement;
  label: string;
  description: string;
}

function toolName(element: HTMLElement) {
  const node = element.querySelector(".swatch") ? element : element.firstChild;
  return element.ariaLabel ?? node?.textContent?.trim() ?? "";
}

function describe(element: HTMLElement): Tip | undefined {
  const name = toolName(element);
  if (element.hasAttribute("data-dimension")) {
    return {
      element,
      label: name,
      description: "Click to enter an exact measurement. Press Enter to apply.",
    };
  }
  if (element.matches(".sheet .chip") || element.closest(".item-row")) {
    return undefined;
  }
  const description =
    name === "Save" && !rpc
      ? "Download a copy of the board JSON. The board keeps its unsaved mark."
      : help[name];
  if (Object.hasOwn(help, name) && description) {
    return { element, label: name, description };
  }
  return undefined;
}

function control(event: Event) {
  const element =
    event.target instanceof Element && event.target.closest<HTMLElement>("button, summary, select");
  if (!element || element.closest("dialog") || !element.closest(".studio")) {
    return undefined;
  }
  return element;
}

type TipEvent = PointerEvent | FocusEvent;
type ShowTip = (tip?: Tip) => void;

function withinControl(event: TipEvent) {
  return event.relatedTarget instanceof Node && control(event)?.contains(event.relatedTarget);
}

function schedule(event: TipEvent, show: ShowTip) {
  if (event instanceof PointerEvent && (event.buttons || event.pointerType === "touch")) {
    return undefined;
  }
  const element = control(event);
  const tip = element && describe(element);
  if (!tip) {
    return undefined;
  }
  return setTimeout(() => {
    if (tip.element.offsetWidth && !document.querySelector("dialog[open]")) {
      show(tip);
    }
  }, 420);
}

function bindDismiss(clear: () => void, options: AddEventListenerOptions) {
  globalThis.addEventListener(
    "keydown",
    (event) => {
      if (
        event instanceof KeyboardEvent &&
        event.key === "Escape" &&
        document.getElementById("studio-help")
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      clear();
    },
    options,
  );
  for (const type of ["pointerdown", "click", "scroll"]) {
    document.addEventListener(type, clear, options);
  }
  for (const type of ["blur", "resize"]) {
    globalThis.addEventListener(type, clear, options);
  }
}

function bind(enter: (event: TipEvent) => void, clear: () => void) {
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  const leave = (event: TipEvent) => {
    if (!withinControl(event)) {
      clear();
    }
  };
  document.addEventListener("pointerover", enter, options);
  document.addEventListener("focusin", enter, options);
  document.addEventListener("pointerout", leave, options);
  document.addEventListener("focusout", leave, options);
  bindDismiss(clear, options);
  return controller;
}

function listen(show: ShowTip) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    clearTimeout(timer);
    show();
  };
  const controller = bind((event) => {
    if (!withinControl(event)) {
      clear();
      timer = schedule(event, show);
    }
  }, clear);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}

function railLeft(node: HTMLElement, box: DOMRect, gap: number) {
  const sheet = document.querySelector(".studio > .sheet")?.getBoundingClientRect();
  const left = (sheet?.right ?? box.right) + gap;
  const cube = document.querySelector(".view-cube")?.getBoundingClientRect();
  if (cube && cube.left > left) {
    node.style.maxWidth = `${Math.min(230, cube.left - left - gap)}px`;
  }
  return left;
}

function position(node: HTMLElement, element: HTMLElement) {
  const box = element.getBoundingClientRect();
  const gap = 9;
  const rail = element.closest(".rail") && railLeft(node, box, gap);
  const { offsetWidth: width, offsetHeight: height } = node;
  let x = box.left + (box.width - width) / 2;
  let y = box.top > innerHeight / 2 ? box.top - height - gap : box.bottom + gap;
  if (rail || element.closest(".view-cube")) {
    x = rail ?? box.left - width - gap;
    y = box.top + (box.height - height) / 2;
  }
  node.style.left = `${Math.max(gap, Math.min(x, innerWidth - width - gap))}px`;
  node.style.top = `${Math.max(gap, Math.min(y, innerHeight - height - gap))}px`;
}

function Bubble({ element, label, description }: Tip) {
  const ref = useRef<HTMLDivElement>(null);
  const key = element.querySelector("kbd")?.textContent;
  useLayoutEffect(() => {
    if (ref.current) {
      position(ref.current, element);
    }
    const previous = element.getAttribute("aria-describedby");
    element.setAttribute("aria-describedby", [previous, "studio-help"].filter(Boolean).join(" "));
    return () => {
      if (previous) {
        element.setAttribute("aria-describedby", previous);
      } else {
        element.removeAttribute("aria-describedby");
      }
    };
  }, [element]);
  return (
    <div ref={ref} id="studio-help" role="tooltip" className="glass">
      <strong>
        {label}
        {key && <kbd>{key}</kbd>}
      </strong>
      {description}
    </div>
  );
}

function ActiveTips() {
  const [tip, setTip] = useState<Tip>();
  useEffect(() => listen(setTip), []);
  return tip ? <Bubble {...tip} /> : null;
}

export function ToolTips() {
  const enabled = useStudioStore((s) => s.settings.showTips);
  return enabled ? <ActiveTips /> : null;
}
