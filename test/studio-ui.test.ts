import { expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { buildSpatialIndex, pickInBox, boxCorners } from "../src/mainview/canvas2d/spatial.ts";
import { createStudioStore, studio } from "../src/mainview/store.ts";
import {
  FINISH_PRESETS,
  PART_CATEGORIES,
  contextActions,
  partCards,
  placePartOps,
  presetOps,
} from "../src/mainview/studio/actions.ts";
import {
  openStarter,
  runCommand,
  runMenuCommand,
  startHolePlacement,
  startLabelPlacement,
  startPlacement,
  startSlotPlacement,
} from "../src/mainview/studio/shell-store.ts";
import {
  SILKSCREEN_MARKS,
  defaultMarkForPart,
  silkscreenMarkOps,
} from "../src/mainview/studio/silkscreen-marks.ts";
import { StudioShell } from "../src/mainview/studio/StudioShell.tsx";
import type { PartCategory, SelectionTarget } from "../src/mainview/studio/types.ts";
import {
  barPosition,
  emptyDrc,
  footprintThumbnail,
  resolveTarget,
} from "../src/mainview/studio/view-model.ts";
import { PartCard } from "../src/mainview/studio/VisualPartsDock.tsx";
import type { UnifiedViewportProps } from "../src/mainview/viewport/types.ts";
import { compileAllArt } from "../src/shared/art/index.ts";
import { getFabProfile, runDrc } from "../src/shared/drc/index.ts";
import { emitExcellonFiles, parseExcellon } from "../src/shared/export/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  STARTER_TEMPLATES,
  localToBoard,
  pointsBBox,
  applyBoardPatch,
  computeProposalDiff,
  createDeviceComponent,
  createDialReferenceBoard,
  parseBoardDocument,
  createStarterTemplate,
} from "../src/shared/model/index.ts";
import type { BoardDocument, BoardOp, DrcViolation } from "../src/types.ts";

function apply(doc: BoardDocument, ops: BoardOp[]) {
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.document;
}
function act(doc: BoardDocument, target: SelectionTarget, label: string) {
  const action = contextActions(doc, target).find((a) => a.label === label);
  if (!action) {
    throw new Error(`Missing action ${label}`);
  }
  return apply(doc, action.ops());
}

let viewport: UnifiedViewportProps | undefined;
function MockViewport(props: UnifiedViewportProps) {
  viewport = props;
  return createElement("canvas", { "aria-label": "PCB viewport" });
}
function render() {
  return renderToStaticMarkup(createElement(StudioShell, { Viewport: MockViewport }));
}

test("part cards render real footprint thumbnails and place repeated components in separate open spots", () => {
  const ec11 = generateFootprint("ec11");
  const thumb = footprintThumbnail(ec11);
  expect(thumb.pads).toHaveLength(ec11.pads.length);
  expect(thumb.viewBox.split(" ").map(Number).every(Number.isFinite)).toBe(true);
  expect(thumb.pin1).not.toBeNull();
  const categories = Object.keys(PART_CATEGORIES) as PartCategory[];
  expect(categories.every((c) => partCards(c).length > 0)).toBe(true);
  let doc = createDialReferenceBoard();
  const small = generateFootprint("tact-switch");
  const before = doc.components.length;
  doc = apply(doc, placePartOps(doc, small, "HMI & Synth", "top"));
  doc = apply(doc, placePartOps(doc, small, "HMI & Synth", "bottom"));
  const [a, b] = doc.components.slice(before);
  expect(doc.components).toHaveLength(before + 2);
  expect(a?.footprintId).toBe(b?.footprintId);
  expect(a?.ref).not.toBe(b?.ref);
  expect([a?.x, a?.y]).not.toEqual([b?.x, b?.y]);
});

test("finish presets update the stackup as one undoable edit", () => {
  const store = createStudioStore();
  for (const preset of FINISH_PRESETS) {
    store.edit(presetOps(preset));
    const { maskColor, finish, silkColor } = store.doc.stackup;
    expect({ maskColor, finish, silkColor }).toEqual({
      maskColor: preset.maskColor,
      finish: preset.finish,
      silkColor: preset.silkColor,
    });
  }
  store.undo();
  const previous = FINISH_PRESETS.at(-2);
  if (!previous) {
    throw new Error("Expected at least two finish presets");
  }
  expect(store.doc.stackup.maskColor).toBe(previous.maskColor);
  expect(FINISH_PRESETS.map((p) => p.label)).toContain("Royal Purple + ENIG");

  const saved = studio.getState();
  try {
    studio.showPanel("art");
    expect(render()).toContain("<span>Custom</span>");
    studio.edit([
      { op: "set-stackup", stackup: { maskColor: "yellow", finish: "osp", silkColor: "yellow" } },
    ]);
    const customHtml = render();
    expect(customHtml).toContain("Solder mask");
    expect(customHtml).toContain("Copper finish");
    expect(customHtml).toContain("Silkscreen");
    expect(customHtml).toContain("OSP Copper");
  } finally {
    studio.update(saved);
  }
});

test("a retained edge target hides radius controls after a custom outline proposal", () => {
  const store = createStudioStore();
  store.update({ target: { kind: "edge" } });
  const start = { x: 0, y: 0 };
  const points = [
    { x: 60, y: 0 },
    { x: 60, y: 20 },
    { x: 30, y: 20 },
    { x: 30, y: 40 },
    { x: 0, y: 40 },
    start,
  ];
  const outline = { start, edges: points.map((to) => ({ kind: "line" as const, to })) };
  store.propose(
    computeProposalDiff(store.doc, { baseRevision: 0, ops: [{ op: "set-outline", outline }] }),
  );
  store.acceptProposal();
  const { selection, target } = store.getState();
  const actions = contextActions(store.doc, resolveTarget(store.doc, selection, target));
  expect(actions.map((a) => a.label)).toContain("Add Slot");
  expect(actions.some((a) => /^R\d/u.test(a.label))).toBeFalse();
});

test("context actions edit components, holes, art and the board edge", () => {
  const doc = createDialReferenceBoard();
  const [part] = doc.components;
  const [art] = doc.art;
  if (!part || !art) {
    throw new Error("Dial fixture");
  }
  const component: SelectionTarget = { kind: "component", id: part.id, padNumber: "" };
  expect(act(doc, component, "↻ 90°").components[0]?.rotDeg).toBe((part.rotDeg + 90) % 360);
  const locked = act(doc, component, "🔒 Lock");
  const deleted = act(locked, component, "⌫ Delete");
  expect(deleted.components.some((c) => c.id === part.id)).toBe(false);
  expect(deleted.art.some((a) => a.anchorComponentId === part.id)).toBe(false);
  expect(act(doc, component, "⧉ Dup").components).toHaveLength(doc.components.length + 1);
  const hole: SelectionTarget = { kind: "hole", id: "H1", padNumber: "" };
  const sized = act(act(doc, hole, "M2.5 2.7"), hole, "NPTH");
  expect(sized.board.mountingHoles[0]).toMatchObject({ drillMm: 2.7, plated: true });
  const slot: SelectionTarget = { kind: "slot", id: "slot", padNumber: "" };
  expect(act(doc, slot, "M3 3.2").board.slots[0]?.widthMm).toBe(3.2);
  const item: SelectionTarget = { kind: "art", id: art.id, padNumber: "" };
  const gold = act(act(doc, item, "ENIG Gold"), item, "Flip Side").art[0];
  expect(gold).toMatchObject({
    finishRecipe: "enig-gold",
    side: art.side === "top" ? "bottom" : "top",
  });
  const edge: SelectionTarget = { kind: "board", id: "", padNumber: "" };
  const square = act(doc, edge, "R0");
  expect(square.board.outline.edges.some((e) => e.kind === "arc")).toBe(false);
  expect(contextActions(square, edge).find((a) => a.label === "R0")?.pressed).toBe(true);
});

test.each([
  ["default", [29.6, 30.4, 31.2, 32, 32.8, 33.6, 34.4]],
  ["saved", [29.9, 30.95, 32, 33.05, 34.1]],
] as const)("context actions edit the Dial hanger with %s drill clearance", (rules, xs) => {
  const dial = createDialReferenceBoard();
  if (rules === "saved") {
    dial.rules.minHoleToHoleMm = 0.5;
  }
  const loaded = parseBoardDocument(dial);
  if (!loaded.ok || loaded.readOnly) {
    throw new Error("Cannot edit Dial fixture");
  }
  const doc = loaded.document;
  const hung = act(doc, { kind: "board", id: "", padNumber: "" }, "Hanger Tab");
  expect(runDrc(hung).violations).toEqual(runDrc(doc).violations);
  const { holes } = parseExcellon(emitExcellonFiles(hung).npth);
  const tab = holes.filter((h) => h.y >= 40).sort((a, b) => a.y - b.y || a.x - b.x);
  expect(tab).toEqual([
    ...xs.map((x) => ({ x, y: 40, diameterMm: 0.5 })),
    { x: 32, y: 45, diameterMm: 3.6 },
  ]);
});

test("selection actions clear the gizmo, rail, ViewCube and status strip", () => {
  const size = { width: 900, height: 600 };
  const bar = { width: 604, height: 80 };
  for (const point of [
    { x: 0, y: 12 },
    { x: 880, y: 150 },
    { x: 456, y: 510 },
  ]) {
    const { x, y } = barPosition(point, size, bar);
    expect(x - bar.width / 2).toBeGreaterThanOrEqual(70);
    expect(x + bar.width / 2).toBeLessThanOrEqual(size.width - 110);
    expect(y).toBeGreaterThanOrEqual(64);
    expect(y + bar.height).toBeLessThanOrEqual(size.height - 60);
    expect(y >= point.y + 88 || y + bar.height <= point.y - 88).toBe(true);
  }
});

test("chrome gives icon buttons accessible names and shortcut hints", () => {
  const html = render();
  for (const label of [
    "Undo",
    "Redo",
    "Items",
    "Parts",
    "Finish &amp; Art",
    "Gerber",
    "Find commands",
    "Light studio",
  ]) {
    const button = html.match(
      new RegExp(`<button[^>]*aria-label="${label}"[^>]*>.*?</button>`, "u"),
    )?.[0];
    expect(button).toContain('<svg width="16" height="16"');
    expect(button).toContain('stroke-width="1.5"');
    expect(button).toContain('aria-hidden="true"');
  }
  for (const key of ["⌘Z", "⌘⇧Z", "⌘S", "⌘K", "⌘L", "⌘1", "⌘2", "⌘3", "⌘4"]) {
    expect(html).toMatch(new RegExp(`<kbd[^>]*>${key}</kbd>`, "u"));
  }
});

test("status shows active side, grid selection, snapping and independent units", () => {
  const { settings } = studio.getState();
  render();
  viewport?.onActiveSideChange("bottom");
  viewport?.onCursorMove({ x: -2.54, y: 25.4 });
  studio.setSettings({ units: "mil" });
  const html = render();
  expect(html).toContain("Bottom");
  expect(html).toContain("-100.00");
  expect(html).toContain("1000.00");
  expect(html).toMatch(/<select[^>]*aria-label="Grid"/u);
  expect(html).toContain('aria-label="Units"');
  expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Snap/u);
  expect(viewport?.gridMm).toBe(settings.gridMm);
  studio.setSettings(settings);
  viewport?.onActiveSideChange("top");
  viewport?.onCursorMove(null);
});

test("DRC toggles Manufacturing and focuses the first error", () => {
  const saved = studio.getState();
  const violation: DrcViolation = {
    id: "v",
    code: "unconnected",
    message: "Unconnected net",
    x: 18,
    y: 20,
    itemIds: ["C1"],
    severity: "error",
  };
  studio.update({
    collapsed: true,
    drc: { ...emptyDrc(studio.doc), errors: 1, unroutedCount: 1, violations: [violation] },
  });
  expect(render()).toMatch(/DRC <b[^>]*>1<\/b>/u);
  runCommand("drc.toggle");
  expect(render()).toContain('aria-label="Manufacturing"');
  expect(viewport?.focusPoint).toEqual({ x: 18, y: 20 });
  expect(viewport?.selection).toEqual(["C1"]);
  runCommand("drc.toggle");
  expect(render()).not.toContain('aria-label="Manufacturing"');
  studio.update(saved);
});

test("Escape dismisses a dock before cancelling a pending placement", () => {
  startPlacement(generateFootprint("ec11"), "HMI & Synth");
  studio.showPanel("netlist");
  runCommand("tool.select");
  expect(render()).not.toContain('class="sheet glass"');
  expect(viewport?.placement).toBeTruthy();
  runCommand("tool.select");
  render();
  expect(viewport?.placement).toBeNull();
});

test("studio shell floats every control over a full-bleed viewport", () => {
  studio.update({ selection: [], activePanel: "inspector", collapsed: false });
  const html = render();
  expect(viewport?.doc).toBe(studio.doc);
  expect(viewport?.drc.violations).toEqual([]);
  for (const text of [
    "Half Breadboard + USB-C 5V/3V3",
    "86 × 56 mm",
    "Templates",
    "+ Part",
    "+ Hole",
    "Pan AI",
    "⌘K",
    "Grid 0.5 mm",
  ]) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain("ROUTING");
  runCommand("view.zoomFit");
  render();
  expect(viewport?.cameraRequest).toEqual({ preset: "top", nonce: 1 });
});

test("viewport selection drives the floating context bar", () => {
  const [part] = studio.doc.components;
  const pin = studio.doc.footprints[part?.footprintId ?? ""]?.pads[0]?.number ?? "";
  render();
  viewport?.onSelect([part?.id ?? ""], { kind: "pad", id: part?.id, padNumber: pin });
  const pad = render();
  expect(pad).toContain(`${part?.ref}.${pin}`);
  expect(pad).not.toContain("Drag pad to route");
  expect(pad).toContain('aria-label="Net"');
  viewport?.onSelect([part?.id ?? ""], { kind: "component", id: part?.id });
  const html = render();
  expect(html).toContain(`${part?.ref} · ${part?.value}`);
  expect(html).toContain("+ Dial Scale");
  expect(html).toContain("Marks</summary>");
  viewport?.onSelect([], { kind: "edge", edgeIndex: 0 });
  expect(render()).toContain("Hanger Tab");
  viewport?.onRouteHint({ active: true, netName: "GND", layer: "F.Cu", segmentCount: 2 });
  expect(render()).toContain("ROUTING GND");
  viewport?.onRouteHint({ active: false, layer: "F.Cu", segmentCount: 0 });
});

test("each slide-over dock renders and the shell bundles for the browser", async () => {
  const docks = {
    netlist: "Board Outline &amp; Holes",
    footprints: "HMI &amp; Synth",
    art: "TE Matte Black + ENIG Gold",
    drc: "Export STEP (Shapr3D)",
  } as const;
  for (const [panel, text] of Object.entries(docks)) {
    studio.showPanel(panel as keyof typeof docks);
    expect(render()).toContain(text);
  }
  runCommand("tool.select");
  expect(render()).not.toContain("sheet");
  const result = await Bun.build({
    entrypoints: ["src/mainview/studio/StudioShell.tsx"],
    target: "browser",
  });
  expect(result.success).toBe(true);
});

function count(html: string, pattern: RegExp) {
  return html.match(pattern)?.length ?? 0;
}

test("palette offers the studio camera toggle, Gerber and Esc without inactive commands", () => {
  runCommand("palette.open");
  const palette = render();
  studio.update({ paletteOpen: false });
  expect(palette).toContain("Toggle 3D<kbd>3</kbd>");
  expect(palette).toContain("View · Gerber");
  expect(palette).toContain("<kbd>Esc</kbd>");
  expect(palette).not.toMatch(
    /Panel · inspector|Outline ·|Tool · outline|View · (2d|3d|split)|Theme · Overload/iu,
  );
  runCommand("view.toggle3d");
  render();
  expect(viewport?.cameraRequest?.preset).toBe("iso");
  runCommand("view.toggle3d");
  render();
  expect(viewport?.cameraRequest?.preset).toBe("top");
});

test("template picker previews every starter board and loads it into a fitted viewport", async () => {
  runCommand("palette.open");
  const palette = render();
  for (const t of STARTER_TEMPLATES) {
    expect(palette).toContain(`Template: ${t.name}`);
  }
  studio.update({ paletteOpen: false });
  runCommand("templates.open");
  const html = render();
  for (const t of STARTER_TEMPLATES) {
    expect(html).toContain(t.shortLabel);
    expect(html).toContain(t.sizeLabel);
  }
  expect(html).toContain("Blank Board");
  expect(count(html, /class="template-thumb"/gu)).toBe(STARTER_TEMPLATES.length + 1);
  const docs = STARTER_TEMPLATES.map((t) => t.create());
  const pads = docs.flatMap((d) => d.components.flatMap((c) => d.footprints[c.footprintId]?.pads));
  expect(count(html, /class="pad"/gu)).toBe(pads.length);
  expect(count(html, /class="track"/gu)).toBe(docs.flatMap((d) => d.routes.tracks).length);
  for (const id of ["pico-proto", "proto-4x6"] as const) {
    const nonce = viewport?.cameraRequest?.nonce ?? 0;
    await openStarter(id);
    render();
    expect(viewport?.doc).toEqual(createStarterTemplate(id));
    expect(viewport?.cameraRequest).toEqual({ preset: "top", nonce: nonce + 1 });
    expect(runDrc(studio.doc)).toMatchObject({ errors: 0, unroutedCount: 0 });
  }
  expect(studio.getState()).toMatchObject({ templatePicker: null, undoStack: null, selection: [] });
  expect(render()).not.toContain("Starter templates");
});

test("standalone Blank Board uses the preferred profile while templates keep theirs", async () => {
  const saved = studio.getState();
  try {
    studio.update({ settings: { ...saved.settings, defaultFabProfile: "jlcpcb-4l-adv" } });
    await openStarter("empty");
    expect(studio.doc).toMatchObject({
      meta: { fabProfileId: "jlcpcb-4l-adv" },
      stackup: { layers: 4 },
      rules: getFabProfile("jlcpcb-4l-adv"),
    });
    await openStarter("proto-4x6");
    expect(studio.doc.rules).toEqual(getFabProfile("jlcpcb-2l-std"));
  } finally {
    studio.update(saved);
  }
});

test("a cursor drop uses the exact point while automatic placement clears the breadboard", () => {
  const doc = createStarterTemplate("half-breadboard-usbc");
  const fp = generateFootprint("usb-c");
  const at = { x: 23.125, y: 11.75 };
  const dropped = apply(doc, placePartOps(doc, fp, "Connectors", "top", at));
  expect(dropped.components.at(-1)).toMatchObject(at);
  const added = apply(doc, placePartOps(doc, fp, "Connectors", "top")).components.at(-1);
  if (!added) {
    throw new Error("Missing connector");
  }
  const bounds = pointsBBox(boxCorners(fp.courtyard).map((p) => localToBoard(p, added)));
  const hits = pickInBox(buildSpatialIndex(doc), bounds);
  expect(hits.filter((h) => h.kind === "component" || h.kind === "hole")).toHaveLength(0);
  expect(
    Math.min(bounds.minX, bounds.minY, 86 - bounds.maxX, 56 - bounds.maxY),
  ).toBeGreaterThanOrEqual(doc.rules.minCopperToEdgeMm);
  expect(() => placePartOps(doc, generateFootprint("ec11"), "HMI & Synth", "top")).toThrow(
    /space/i,
  );
});
test("parts dock offers variants and card click previews before confirming a flipped drop", () => {
  studio.showPanel("footprints");
  const html = render();
  expect(html).toContain("Place on Board");
  expect(html).toContain("variant<select");
  expect(html).toContain('value="4.5x4.5"');
  expect(html).toContain('type="search"');
  const before = studio.doc;
  const footprint = generateFootprint("test-point", { style: "loop" });
  const card = PartCard({
    footprint,
    label: "Test point",
    category: "Mechanical",
    params: { style: "loop" },
  });
  card.props.onClick();
  expect(render()).toContain(`Placing ${footprint.name}`);
  expect(
    viewport?.placement && "footprint" in viewport.placement && viewport.placement.footprint,
  ).toEqual(footprint);
  expect(studio.getState().collapsed).toBe(true);
  expect(studio.doc).toBe(before);
  viewport?.onCancelPlacement?.();
  render();
  expect(viewport?.placement).toBeNull();
  expect(studio.doc).toBe(before);
  card.props.onClick();
  render();
  const point = { x: 27.5, y: 19 };
  viewport?.onConfirmPlacement?.(point, 90, "bottom");
  render();
  expect(viewport?.placement).toBeNull();
  const part = studio.doc.components.at(-1);
  if (!part) {
    throw new Error("Missing placed part");
  }
  expect(part).toMatchObject({ ...point, rotDeg: 90, side: "bottom", footprintId: footprint.id });
  expect(viewport?.selection).toEqual([part.id]);
  expect(viewport?.activeSide).toBe("bottom");
  studio.undo();
});

test("cursor updates refresh the readout without rendering the viewport again", async () => {
  const entry = "./cursor.tsx";
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
    files: {
      [entry]: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { StudioShell } from "./src/mainview/studio/StudioShell.tsx";
        let renders = 0;
        function Viewport({ onCursorMove }) {
          return <button onClick={() => onCursorMove({ x: 17, y: 29 })}>{++renders}</button>;
        }
        const root = createRoot(document.body);
        flushSync(() => root.render(<StudioShell Viewport={Viewport} />));
        const button = document.querySelector(".canvas button");
        const before = button.textContent;
        flushSync(() => button.click());
        window.result = [before, button.textContent, document.querySelector(".cursor").textContent];
      `,
    },
  });
  const view = new Bun.WebView();
  try {
    await view.navigate("about:blank");
    const [before, after, readout] = await view.evaluate<string[]>(
      `(() => { ${await bundle.outputs[0]?.text()}
return window.result; })()`,
    );
    expect(readout).toContain("17.00");
    expect(after).toBe(before);
  } finally {
    view.close();
  }
});

test("Schematic keeps Pan and history available while suspending board commands", () => {
  const saved = studio.getState();
  try {
    studio.replace({ ...saved.project, document: createDialReferenceBoard() });
    studio.showPanel("netlist");
    studio.update({ selection: ["SW1"], panDrawerOpen: true });
    const before = studio.doc;
    expect(render()).toContain('aria-label="Schematic"');
    studio.setView("schematic");
    for (const id of ["component.rotate", "tool.place", "view.photoMode", "palette.open"]) {
      runCommand(id);
    }
    const html = render();
    expect(html).toContain('aria-label="Board"');
    expect(html).toContain('aria-label="Schematic sheet"');
    expect(html).toContain('aria-label="Pan mode"');
    expect(html).toContain('aria-label="Undo"');
    expect(html).not.toMatch(/aria-label="(Studio|Items|Grid|Selection actions|Find commands)"/u);
    expect(studio.doc).toBe(before);
    expect(studio.getState().undoStack).toBeNull();
    studio.setView("2d");
    expect(render()).toContain("Nets &amp; Airwires");
    expect(viewport?.selection).toEqual(["SW1"]);
    expect(viewport?.photoMode).toBe(false);
  } finally {
    studio.update(saved);
  }
});

async function mountStudio(view: Bun.WebView) {
  const entry = "./switch.tsx";
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    minify: true,
    files: {
      [entry]: `
        import {createRoot} from "react-dom/client";
        import {flushSync} from "react-dom";
        import {App} from "./src/mainview/App.tsx";
        import {studio} from "./src/mainview/store.ts";
        import {createDialReferenceBoard} from "./src/shared/model/index.ts";
        studio.replace({...studio.getState().project, document: createDialReferenceBoard()});
        studio.update({selection: ["SW1"]});
        const root = createRoot(document.body);
        flushSync(() => root.render(<App />));
        window.reset = () => flushSync(() => studio.replace(studio.getState().project));
        window.board = document.querySelector(".canvas canvas");
        window.boardAngle = () => document.querySelector(".cube-face").parentElement.style.transform;
        flushSync(() => board.dispatchEvent(new WheelEvent("wheel", {altKey: true, deltaY: 100})));
      `,
    },
  });
  const css = await Bun.file("src/mainview/index.css").text();
  await view.navigate("data:text/html,<!doctype html><body></body>");
  await view.evaluate(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
    ${await result.outputs[0]?.text()}
  })()`);
}

async function clearSheet(view: Bun.WebView, width: number) {
  const clear = await view.evaluate(`(() => {
    document.querySelector(".studio").style.width = "${width}px";
    const host = document.querySelector(".schematic-host").getBoundingClientRect();
    const chrome = document.querySelectorAll(".studio-header, .pan, .pan-bar, .hints");
    const readout = document.querySelector(".sc-readout").getBoundingClientRect();
    return readout.height > 0 && readout.bottom <= host.bottom && host.width > 250 && host.height > 180 && host.right <= ${width} &&
      [...chrome].every(el => {
        const rect = el.getBoundingClientRect();
        return rect.bottom <= host.top || rect.top >= host.bottom || rect.left >= host.right;
      });
  })()`);
  expect(clear).toBe(true);
}

test("view switch keeps both canvases mounted, fits beside Pan and resets the sheet per project", async () => {
  using view = new Bun.WebView({ width: 1280, height: 600 });
  await mountStudio(view);
  const angle = await view.evaluate<string>("boardAngle()");
  expect(angle).toContain("22deg");
  await view.click('[aria-label="Schematic"]');
  await view.evaluate(
    `void (window.sheet = document.querySelector('[aria-label="Schematic sheet"]'))`,
  );
  await clearSheet(view, 1280);
  await view.click('button[aria-label="Pan AI"]');
  await view.click('[aria-label="Light studio"]');
  await clearSheet(view, 680);
  await view.click('[aria-label="Pan settings"]');
  expect(
    await view.evaluate(
      'document.querySelector(".pan-settings").innerText.includes("Viewport PNG")',
    ),
  ).toBe(false);
  await view.evaluate(
    `document.dispatchEvent(new KeyboardEvent("keydown", {key: "r", bubbles: true}))`,
  );
  await view.click('[aria-label="Board"]');
  expect(
    await view.evaluate("board.isConnected && sheet.isConnected && board.clientWidth === 680"),
  ).toBe(true);
  expect(await view.evaluate("boardAngle()")).toBe(angle);
  expect(await view.evaluate('document.querySelector(".context").innerText')).toContain("SW1");
  expect(await view.evaluate(`document.querySelector('[aria-label="Undo"]').disabled`)).toBe(true);
  await view.click('[aria-label="Schematic"]');
  expect(await view.evaluate("sheet.isConnected && board.clientWidth === 680")).toBe(true);
  await view.evaluate("reset()");
  expect(await view.evaluate("sheet.isConnected")).toBe(false);
});

test("a removed pin can be inspected in review without becoming a live selection", () => {
  const saved = studio.getState();
  try {
    const doc = createDialReferenceBoard();
    studio.replace({ ...saved.project, document: doc });
    studio.propose(
      computeProposalDiff(doc, {
        baseRevision: doc.revision,
        ops: [{ op: "remove-component", id: "SW1" }],
      }),
    );
    studio.handleCircuitSelection({ componentIds: ["SW1"], padNumber: "1", netId: "KEY1" });
    render();
    expect(viewport?.selection).toEqual(["SW1"]);
    expect(viewport?.padNumber).toBe("1");
    expect(viewport?.netId).toBe("KEY1");
    expect(studio.getState().selection).toEqual([]);
    studio.acceptProposal();
    render();
    expect(viewport?.selection).toEqual([]);
    expect(viewport?.netId).toBeUndefined();
  } finally {
    studio.update(saved);
  }
});

test("dock commands toggle docks directly while menu actions honor key overrides without recursion", () => {
  const saved = studio.getState();
  try {
    studio.update({ activePanel: "inspector", collapsed: true, photoMode: false });
    runMenuCommand("dock.items");
    expect(studio.getState()).toMatchObject({ activePanel: "netlist", collapsed: false });
    runMenuCommand("dock.items");
    expect(studio.getState().collapsed).toBe(true);
    runMenuCommand("dock.parts");
    expect(studio.getState()).toMatchObject({ activePanel: "footprints", collapsed: false });
    runMenuCommand("dock.finish");
    expect(studio.getState()).toMatchObject({ activePanel: "art", collapsed: false });
    runMenuCommand("dock.fab");
    expect(studio.getState()).toMatchObject({ activePanel: "drc", collapsed: false });
    studio.update({
      keybindings: [
        { command: "view.photoMode", key: "Meta+2" },
        { command: "dock.parts", key: "p" },
      ],
      collapsed: true,
    });
    runMenuCommand("dock.parts");
    expect(studio.getState()).toMatchObject({ photoMode: true, collapsed: true });
    runCommand("dock.parts");
    expect(studio.getState()).toMatchObject({ activePanel: "footprints", collapsed: false });
    studio.update({
      keybindings: [
        { command: "dock.parts", key: "Meta+1" },
        { command: "dock.items", key: "Meta+2" },
      ],
      collapsed: true,
    });
    runMenuCommand("dock.items");
    expect(studio.getState()).toMatchObject({ activePanel: "footprints", collapsed: false });
    runMenuCommand("dock.parts");
    expect(studio.getState()).toMatchObject({ activePanel: "netlist", collapsed: false });
  } finally {
    studio.update(saved);
  }
});

test("viewport stays inactive behind modals and syncs 3D camera and airwire toggles with studio shell", () => {
  const saved = studio.getState();
  try {
    studio.update({ viewMode: "2d", paletteOpen: false, templatePicker: null });
    render();
    expect(viewport?.inactive).toBe(false);
    for (const patch of [
      { paletteOpen: true },
      { paletteOpen: false, templatePicker: "choose" as const },
      { templatePicker: null, viewMode: "gerber" as const },
    ]) {
      studio.update(patch);
      render();
      expect(viewport?.inactive).toBe(true);
    }
    studio.update({ viewMode: "2d" });
    render();
    expect(viewport?.inactive).toBe(false);

    viewport?.onCamera3dChange?.(true);
    runCommand("view.toggle3d");
    render();
    expect(viewport?.cameraRequest?.preset).toBe("top");
    viewport?.onCamera3dChange?.(false);
    runCommand("view.toggle3d");
    render();
    expect(viewport?.cameraRequest?.preset).toBe("iso");

    const beforeAirwires = viewport?.showAirwires;
    viewport?.onToggleAirwires();
    render();
    expect(viewport?.showAirwires).toBe(!beforeAirwires);
    viewport?.onToggleAirwires();
    render();
    expect(viewport?.showAirwires).toBe(beforeAirwires);
  } finally {
    studio.update(saved);
  }
});

test("silkscreen marks pick sensible per-part defaults and compile cleanly", () => {
  const doc = createDialReferenceBoard();
  const savedQuick = studio.getState();
  try {
    studio.update({ selection: [], target: null });
    const quickHtml = render();
    expect(quickHtml).toContain("+ Label");
    expect(quickHtml).not.toContain("+ Dial");

    startHolePlacement();
    expect(render()).toContain("Placing Mounting Hole");
    viewport?.onConfirmPlacement?.({ x: 14, y: 12 }, 0, "top");
    expect(studio.doc.board.mountingHoles.at(-1)).toMatchObject({ x: 14, y: 12, drillMm: 3.2 });

    startSlotPlacement();
    expect(render()).toContain("Placing Slot");
    viewport?.onConfirmPlacement?.({ x: 24, y: 18 }, 90, "top");
    const placedSlot = studio.doc.board.slots.at(-1);
    expect(placedSlot?.start.x).toBeCloseTo(24, 4);
    expect((placedSlot?.end.y ?? 0) - (placedSlot?.start.y ?? 0)).toBeCloseTo(6, 4);

    startLabelPlacement();
    expect(render()).toContain("Placing Silkscreen Label");
    viewport?.onConfirmPlacement?.({ x: 30, y: 22 }, 90, "bottom");
    expect(studio.doc.art.at(-1)).toMatchObject({
      side: "bottom",
      geometry: { kind: "text", text: "LABEL", x: 30, y: 22, rotDeg: 90 },
    });
  } finally {
    studio.update(savedQuick);
  }

  const byRef = (ref: string) => {
    const part = doc.components.find((c) => c.ref === ref);
    if (!part) {
      throw new Error(`missing ${ref}`);
    }
    return contextActions(doc, { kind: "component", id: part.id, padNumber: "" }).map(
      (a) => a.label,
    );
  };
  expect(byRef("SW_ENC1")).toContain("+ Dial Scale");
  expect(byRef("J1")).toContain("+ Pin 1");
  expect(byRef("D1")).toContain("+ Cathode");
  expect(byRef("D1")).not.toContain("+ Polarity +");
  expect(byRef("R_DNP")).toContain("+ Ref Label");
  expect(byRef("SW1")).toContain("+ Ref Label");

  expect(defaultMarkForPart(generateFootprint("fader"))).toBe("fader-scale");
  expect(defaultMarkForPart(generateFootprint("battery-holder"))).toBe("polarity");
  expect(defaultMarkForPart(generateFootprint("jst-ph"))).toBe("pin1");
  expect(defaultMarkForPart(generateFootprint("soic"))).toBe("pin1");
  expect(defaultMarkForPart(generateFootprint("ec11"))).toBe("dial-300");
  expect(defaultMarkForPart(generateFootprint("chip"))).toBe("label");
  expect(defaultMarkForPart(generateFootprint("axial", { polarized: false }))).toBe("label");
  expect(defaultMarkForPart(generateFootprint("tantalum"))).toBe("polarity");

  const { footprint: verifiedLedFp, component: verifiedLed } = createDeviceComponent(
    doc,
    "led-0603-k1",
    { at: { x: 20, y: 20 }, rotDeg: 180 },
  );
  const ledDoc = apply(doc, [
    { op: "upsert-footprint", footprint: verifiedLedFp },
    { op: "add-component", component: verifiedLed },
  ]);
  expect(defaultMarkForPart(verifiedLedFp, verifiedLed)).toBe("cathode");
  const ledLabels = contextActions(ledDoc, {
    kind: "component",
    id: verifiedLed.id,
    padNumber: "",
  }).map((a) => a.label);
  expect(ledLabels).toContain("+ Cathode");
  expect(ledLabels).not.toContain("+ Polarity +");
  const savedLedUi = studio.getState();
  try {
    studio.update({
      project: { ...savedLedUi.project, document: ledDoc },
      selection: [verifiedLed.id],
      target: { kind: "component", id: verifiedLed.id },
    });
    const ledHtml = render();
    expect(ledHtml).toContain('class="key primary">+ Cathode<');
  } finally {
    studio.update(savedLedUi);
  }

  const part = doc.components.find((c) => c.ref === "D1")!;
  let next = doc;
  for (const spec of SILKSCREEN_MARKS) {
    const anchoredOps = silkscreenMarkOps(spec.kind, {
      doc: next,
      recipe: "silkscreen",
      side: part.side,
      part,
    });
    const freeOps = silkscreenMarkOps(spec.kind, {
      doc: next,
      recipe: "silkscreen",
      side: "top",
    });
    next = apply(next, [...anchoredOps, ...freeOps]);
  }
  expect(parseBoardDocument(next).ok).toBe(true);
  expect(compileAllArt(next).layers.length).toBeGreaterThan(0);
  expect(SILKSCREEN_MARKS.length).toBeGreaterThanOrEqual(16);

  const pin1Art = next.art.find((a) => a.name === "Pin 1" && a.anchorComponentId === part.id)!;
  const artTarget: SelectionTarget = { kind: "art", id: pin1Art.id, padNumber: "" };
  const actions = contextActions(next, artTarget).map((a) => a.label);
  expect(actions).toContain("↻ 90°");
  expect(actions).toContain("Detach");

  const rotated = act(next, artTarget, "↻ 90°");
  expect(rotated.art.find((a) => a.id === pin1Art.id)?.geometry).not.toEqual(pin1Art.geometry);
  const detached = act(next, artTarget, "Detach");
  expect(detached.art.find((a) => a.id === pin1Art.id)?.anchorComponentId).toBeUndefined();

  const saved = studio.getState();
  try {
    studio.update({
      project: { ...saved.project, document: next },
      selection: [pin1Art.id],
      target: { kind: "art", id: pin1Art.id },
    });
    const pinHtml = render();
    expect(pinHtml).toContain('title="Mark specs"');
    expect(pinHtml).toContain("Offset X mm");
    expect(pinHtml).toContain("Offset Y mm");
    expect(pinHtml).toContain(">Center<");

    const labelArt = next.art.find((a) => a.geometry.kind === "text" && a.geometry.text === "D1")!;
    studio.update({
      project: { ...saved.project, document: next },
      selection: [labelArt.id],
      target: { kind: "art", id: labelArt.id },
    });
    const html = render();
    expect(html).toContain('title="Mark specs"');
    expect(html).toContain('value="D1"');
  } finally {
    studio.update(saved);
  }
});
