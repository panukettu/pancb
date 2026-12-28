import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import { createProject, loadProject, modelReader, saveBoardAtomic } from "../src/bun/project.ts";
import { createStudioStore } from "../src/mainview/store.ts";
import { placePartOps, assignNetOps, svgImportOps } from "../src/mainview/studio/actions.ts";
import { silkscreenMarkOps } from "../src/mainview/studio/silkscreen-marks.ts";
import { importSanitizedSvg } from "../src/shared/art/index.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  createStarterTemplate,
  type StarterChoice,
} from "../src/shared/model/index.ts";
import { fillAllZones } from "../src/shared/routing/index.ts";
import type { BoardDocument, BoardOp } from "../src/types.ts";

const root = mkdtempSync(join(tmpdir(), "pancb-edit-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The real store talking to the real desktop controller, with the RPC's JSON in between. */
async function desktop(templateId: StarterChoice) {
  const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  let store: ReturnType<typeof createStudioStore> | undefined;
  const controller = createAppController({
    configDir: join(root, "config"),
    send: {
      projectChanged: (project) => {
        const copy = wire(project);
        queueMicrotask(() => store?.receiveProject(copy));
      },
    },
  });
  controller.newProject({ name: "Undo", templateId });
  await Bun.sleep(1);
  store = createStudioStore(wire(controller.getProject()), async ({ patch }) =>
    wire(controller.applyPatch(wire(patch))),
  );
  const settle = async () => {
    await store?.flush();
    await Bun.sleep(1);
  };
  return { store, controller, settle };
}

test("undo on an unsaved starter keeps redo and later edits", async () => {
  const { store, controller, settle } = await desktop("pico-proto");
  const [track] = store.doc.routes.tracks;
  store.edit([{ op: "remove-track", id: track?.id ?? "" }]);
  await settle();
  store.undo();
  await settle();
  expect(store.getState().redoStack).not.toBeNull();
  store.edit([{ op: "set-meta", meta: { author: "kept" } }]);
  await settle();
  expect(store.doc.meta.author).toBe("kept");
  expect(controller.getProject().document.meta.author).toBe("kept");
  controller.close();
});

test("undo restores an off-grid part and its dial exactly", async () => {
  const { store, controller, settle } = await desktop("empty");
  const at = { x: 20.12345678912, y: 20.98765432198 };
  store.edit(placePartOps(store.doc, generateFootprint("ec11"), "HMI & Synth", "top", at, 0));
  const [part] = store.doc.components;
  store.edit(
    silkscreenMarkOps("dial-300", { doc: store.doc, recipe: "silkscreen", side: "top", part }),
  );
  await settle();
  store.edit([{ op: "update-component", id: part?.id ?? "", patch: { x: 25.1 } }]);
  await settle();
  store.undo();
  await settle();
  expect(store.getState().undoStack).not.toBeNull();
  expect(controller.getProject().document.components[0]?.x).toBe(at.x);
  controller.close();
});

test("picking a net by ID wins over another net's name", () => {
  const doc = createEmptyBoard("Nets");
  doc.nets = [
    { id: "A", name: "B", netClass: "signal" },
    { id: "B", name: "C", netClass: "signal" },
  ];
  const ops = placePartOps(doc, generateFootprint("soic"), "ICs", "top", { x: 20, y: 20 }, 0);
  const placed = applyBoardPatch(doc, { baseRevision: 0, ops });
  if (!placed.ok) throw new Error(placed.error);
  const [part] = placed.document.components;
  if (!part) throw new Error("Missing part");
  expect(assignNetOps(placed.document, part, "1", "B")).toEqual([
    { op: "update-component", id: part.id, patch: { pinNets: { 1: "B" } } },
  ]);
});

function project(name: string) {
  const dir = join(root, name);
  createProject(dir, createStarterTemplate("half-breadboard-usbc"));
  return dir;
}

function load(dir: string) {
  const loaded = loadProject(dir);
  if ("unsupportedLayout" in loaded) throw new Error(loaded.readOnlyReason);
  return loaded.document;
}

const author = (value: string): BoardOp[] => [{ op: "set-meta", meta: { author: value } }];

test("a conflicting disk change keeps the external board and explains the rejected edit", async () => {
  const { store, controller, settle } = await desktop("empty");
  try {
    const dir = project("reload");
    controller.openProject(dir);
    await settle();
    const before = load(dir);
    const external = {
      ...before,
      revision: before.revision + 1,
      meta: { ...before.meta, author: "External" },
    };
    saveBoardAtomic(dir, external, before.revision);
    expect(store.edit(author("Local"))).toBeTrue();
    await settle();
    expect(store.doc.meta.author).toBe("External");
    expect(store.getState().error).toMatch(/changed on disk.*edit/i);
    expect(store.getState().undoStack).toBeNull();
    controller.newProject({ name: "Next", templateId: "empty" });
    await settle();
    expect(store.getState().error).toBe("");
  } finally {
    controller.close();
  }
});

test("a save based on an older revision never replaces a newer board", () => {
  const dir = project("conflict");
  const document = load(dir);
  const edit = (value: string) => {
    const result = applyBoardPatch(document, {
      baseRevision: document.revision,
      ops: author(value),
    });
    if (!result.ok) throw new Error(result.error);
    return result.document;
  };
  saveBoardAtomic(dir, edit("first"), document.revision);
  expect(() => saveBoardAtomic(dir, edit("second"), document.revision)).toThrow("changed on disk");
  expect(load(dir).meta.author).toBe("first");
  expect(existsSync(join(dir, ".pancb.lock"))).toBe(false);
});

test("a lock left by a dead process does not block saving", async () => {
  const dir = project("stale-lock");
  const child = Bun.spawn(["true"]);
  await child.exited;
  writeFileSync(join(dir, ".pancb.lock"), String(child.pid));
  const document = load(dir);
  saveBoardAtomic(dir, document);
  expect(existsSync(join(dir, ".pancb.lock"))).toBe(false);
});

test("exports and STEP models stay inside the project", async () => {
  const dir = project("links");
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.step"), "secret");
  rmSync(join(dir, "exports"), { recursive: true, force: true });
  symlinkSync(outside, join(dir, "exports"));
  const app = createAppController({ configDir: join(root, "config") });
  try {
    app.openProject(dir);
    await expect(app.exportFab({ target: "jlcpcb" })).rejects.toThrow("escapes");
    expect(readdirSync(outside)).toEqual(["secret.step"]);
  } finally {
    app.close();
  }
  expect(() => modelReader(dir)("../outside/secret.step")).toThrow("Invalid");
});

const svg = (body: string, attrs = 'width="20mm" height="20mm" viewBox="0 0 20 20"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;

function bounds(text: string) {
  const result = importSanitizedSvg(text);
  if (!result.ok) throw new Error(result.errors.join());
  const { minX, minY, maxX, maxY } = result.bounds;
  return [minX, minY, maxX, maxY].map((value) => Math.round(value * 10) / 10);
}

test("packed arc flags and a lone width keep SVG shapes in proportion", () => {
  const circle = '<path d="M2 10a8 8 0 0116 0 8 8 0 01-16 0z"/>';
  expect(bounds(svg(circle))).toEqual([2, 2, 18, 18]);
  expect(bounds(svg(circle, 'width="40mm" viewBox="0 0 20 20"'))).toEqual([4, 4, 36, 36]);
});

test("hidden SVG shapes stay hidden and unsupported structure is reported", () => {
  const visible = '<rect x="1" y="1" width="2" height="2"/>';
  const hidden =
    '<path class="b" d="M5 5h9v9h-9z"/><rect fill="transparent" width="19" height="19"/>';
  const style = "<style>.a, .b{fill:none}</style>";
  expect(bounds(svg(style + visible + hidden))).toEqual([1, 17, 3, 19]);
  expect(importSanitizedSvg(svg(`<style>g > path{fill:none}</style>${visible}`)).ok).toBe(false);
  expect(importSanitizedSvg(svg(`<svg x="5">${visible}</svg>`)).ok).toBe(false);
});

test("an SVG takes the chosen finish", () => {
  const ops = svgImportOps(
    svg('<rect width="5" height="5"/>'),
    { x: 0, y: 0 },
    "top",
    "silkscreen",
  );
  expect(ops).toMatchObject([{ op: "add-art", art: { finishRecipe: "silkscreen" } }]);
});

const fixture = `
  import {createRoot} from "react-dom/client";
  import {App} from "./src/mainview/App.tsx";
  import {studio} from "./src/mainview/store.ts";
  import {requestCamera, runMenuCommand} from "./src/mainview/studio/shell-store.ts";
  import {placePartOps} from "./src/mainview/studio/actions.ts";
  import {silkscreenMarkOps} from "./src/mainview/studio/silkscreen-marks.ts";
  import {generateFootprint} from "./src/shared/footprints/index.ts";
  import {fillAllZones} from "./src/shared/routing/index.ts";
  import {createEmptyBoard} from "./src/shared/model/index.ts";
  import {boardToScreenPoint, fitStudioCamera} from "./src/mainview/viewport/camera.ts";
  studio.replace({...studio.getState().project, document: createEmptyBoard()});
  createRoot(document.querySelector("#root")).render(<App />);
  Object.assign(window, {studio, requestCamera, runMenuCommand, fillAllZones});
  window.place = (side, x, y) => {
    const ops = placePartOps(studio.doc, generateFootprint("soic"), "ICs", side, {x, y}, 0);
    studio.edit(ops);
    return ops.at(-1).component.id;
  };
  window.pill = () => {
    const point = {x: 20, y: 20};
    studio.edit(silkscreenMarkOps("pill", {doc: studio.doc, recipe: "silkscreen", side: "top", point}));
    return studio.doc.art.at(-1).id;
  };
  window.at = (x, y, side = "top") => boardToScreenPoint(
    fitStudioCamera(studio.doc, innerWidth, innerHeight, side, false),
    {x, y, z: side === "top" ? studio.doc.stackup.thicknessMm : 0});
  window.pointer = (type, p, options) => {
    const canvas = document.querySelector("canvas[aria-label='PCB viewport']");
    canvas.setPointerCapture = () => {};
    canvas.dispatchEvent(new PointerEvent(type,
      {pointerId: 1, bubbles: true, clientX: p.x, clientY: p.y, ...options}));
  };
  window.sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  window.openSpecs = async id => {
    studio.update({selection: [id]});
    await sleep(50);
    document.querySelector(".specs summary").click();
    await sleep(50);
  };
`;
let server: Bun.Server<undefined>;

beforeAll(async () => {
  const bundle = await Bun.build({
    entrypoints: ["fixture.tsx"],
    files: { "fixture.tsx": fixture },
    target: "browser",
    format: "iife",
  });
  const css = await Bun.file("src/mainview/index.css").text();
  const html = `<!doctype html><meta charset="utf-8"><style>${css}</style><div id="root"></div><script src="/f.js"></script>`;
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(html, { headers: { "content-type": "text/html" } }),
      "/f.js": new Response(bundle.outputs[0], { headers: { "content-type": "text/javascript" } }),
    },
  });
});
afterAll(async () => server.stop(true));

async function open() {
  const view = new Bun.WebView({ width: 1280, height: 900 });
  await view.navigate(server.url.href);
  await view.evaluate("sleep(150)");
  return view;
}

test("a typed Specs value survives a canvas press and menu Undo stays in the field", async () => {
  using view = await open();
  await view.evaluate('(async () => { await openSpecs(place("top", 20, 20)); })()');
  await view.evaluate("document.activeElement.select()");
  await view.type("23.5");
  await view.evaluate('runMenuCommand("edit.undo")');
  expect(await view.evaluate("studio.doc.components.length")).toBe(1);
  await view.evaluate("document.activeElement.select()");
  await view.type("23.5");
  await view.evaluate('pointer("pointerdown", at(-6, 5), {button: 0, buttons: 1})');
  expect(await view.evaluate("studio.doc.components[0].x")).toBe(23.5);
});

test("clearing a pill label leaves the studio running", async () => {
  using view = await open();
  await view.evaluate("(async () => { await openSpecs(pill()); })()");
  await view.evaluate(`(() => {
    const field = [...document.querySelectorAll(".specs input")]
      .find(input => input.closest("label").textContent === "Text");
    field.focus();
    field.value = "";
    field.blur();
  })()`);
  await view.evaluate("sleep(100)");
  expect(await view.evaluate("studio.doc.art[0].geometry.text")).toBe("");
  expect(await view.evaluate("document.querySelector('#root').childElementCount")).toBeGreaterThan(
    0,
  );
});

test("a drag zoomed halfway commits where the preview showed it", async () => {
  using view = await open();
  const result = await view.evaluate<{ preview: number; committed: number }>(`(async () => {
    place("top", 20, 20);
    studio.update({selection: []});
    await sleep(50);
    const a = at(20, 20), b = {x: a.x + 60, y: a.y}, c = {x: a.x + 180, y: a.y};
    pointer("pointerdown", a, {button: 0, buttons: 1});
    pointer("pointermove", {x: a.x + 30, y: a.y}, {buttons: 1});
    pointer("pointermove", b, {buttons: 1});
    const wheel = {deltaY: -600, clientX: b.x, clientY: b.y, bubbles: true, cancelable: true};
    document.querySelector("canvas").dispatchEvent(new WheelEvent("wheel", wheel));
    pointer("pointermove", c, {buttons: 1});
    await sleep(60);
    const label = [...document.querySelectorAll("output")].map(o => o.textContent).join(" ");
    const preview = Number(/ΔX \\+?([-\\d.]+)/u.exec(label)?.[1]);
    pointer("pointerup", c, {button: 0});
    await sleep(60);
    return {preview, committed: studio.doc.components[0].x - 20};
  })()`);
  expect(result.committed).toBeCloseTo(result.preview, 2);
});

test("dragging between bottom pads routes and refills the bottom plane together", async () => {
  using view = await open();
  const board = await view.evaluate<BoardDocument>(`(async () => {
    const ids = [place("bottom", 15, 20), place("bottom", 32, 20)];
    studio.edit([{op: "upsert-net", net: {id: "N", name: "N", netClass: "signal"}},
      ...ids.map(id => ({op: "update-component", id, patch: {pinNets: {"1": "N"}}}))]);
    studio.edit([
      {op:"upsert-net",net:{id:"G",name:"GND",netClass:"power"}},
      {op:"upsert-zone",zone:{id:"plane",netId:"G",layer:"B.Cu",priority:1,
        outline:[{x:1,y:1},{x:63,y:1},{x:63,y:39},{x:1,y:39}], clearanceMm:0.3,
        thermalStyle:"solid",thermalGapMm:0.3,thermalSpokeMm:0.3,removeIslands:false,fillStyle:"solid"}}
    ]);
    studio.edit([{op:"upsert-zone",zone:fillAllZones(studio.doc).routes.zones[0]}]);
    requestCamera("bottom");
    await sleep(600);
    const [a, b] = ids.map(id => {
      const part = studio.doc.components.find(c => c.id === id);
      const pad = studio.doc.footprints[part.footprintId].pads.find(p => p.number === "1");
      return at(part.x - pad.x, part.y + pad.y, "bottom");
    });
    pointer("pointerdown", a, {button: 0, buttons: 1});
    pointer("pointermove", {x: (a.x + b.x) / 2, y: a.y}, {buttons: 1});
    pointer("pointermove", b, {buttons: 1});
    await sleep(50);
    pointer("pointerup", b, {button: 0});
    await sleep(50);
    return studio.doc;
  })()`);
  const layers = board.routes.tracks.map((track) => track.layer);
  expect(layers.length).toBeGreaterThan(0);
  expect(new Set(layers)).toEqual(new Set(["B.Cu"]));
  expect(board.routes.zones[0]?.filledPolygons?.length).toBeGreaterThan(0);
  expect(board.routes.zones).toEqual(fillAllZones(board).routes.zones);
  expect(runDrc(board).errors).toBe(0);
});

test("Items, the context bar and the viewport flip locked marks with their owner exactly once", async () => {
  using view = await open();
  await view.evaluate(`(() => {
    const id = place("top", 20, 20);
    studio.edit([{op:"add-art", art: {id:"legend", anchorComponentId:id, locked:true,
      finishRecipe:"silkscreen", side:"top",
      geometry:{kind:"text", text:"IC", fontSizeMm:1, x:0, y:0, rotDeg:0}}}]);
    studio.update({selection:[id]});
  })()`);
  const faces = "[studio.doc.components[0].side, studio.doc.art[0].side, studio.doc.art[0].locked]";
  await view.click('[aria-label="Items"]');
  await view.click('[aria-label="Flip U1"]');
  expect(await view.evaluate(faces)).toEqual(["bottom", "bottom", true]);
  await view.click('[title^="Focus U1 ·"]');
  await view.click('[aria-label="Close Items"]');
  await view.evaluate(
    `[...document.querySelectorAll(".context button")].find(b => b.innerText.startsWith("⇄ Flip")).click()`,
  );
  expect(await view.evaluate(faces)).toEqual(["top", "top", true]);
  await view.evaluate("document.activeElement.blur()");
  await view.press("f");
  expect(await view.evaluate(faces)).toEqual(["bottom", "bottom", true]);
});
