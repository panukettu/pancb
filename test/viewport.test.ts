import { expect, test } from "bun:test";

import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Color,
  GridHelper,
  InstancedMesh,
  Light,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Raycaster,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";

import { buildBoard3DGroup } from "../src/mainview/canvas3d/mesh-builder.ts";
import { placePartOps } from "../src/mainview/studio/actions.ts";
import { emptyDrc } from "../src/mainview/studio/view-model.ts";
import {
  buildStudioScene,
  disposeSceneGroup,
  sceneNeedsRebuild,
  updateStudioFloor,
  updateStudioView,
} from "../src/mainview/viewport/board-scene.ts";
import {
  boardToScreenPoint,
  cubeOrbit,
  fitStudioCamera,
  focusStudioCamera,
  lerpCameraState,
  panCamera,
  panCameraAround,
  screenToBoardPlane,
  syncThreeCamera,
  zoomCameraAtPointer,
} from "../src/mainview/viewport/camera.ts";
import { GizmoOverlay } from "../src/mainview/viewport/GizmoOverlay.tsx";
import {
  buildDirectRouteOps,
  rotationSweep,
  clusterViolations,
  extractBoardMetrics,
  filletBoardOutline,
  hitTestBoard,
  hitHandle,
  manipulator,
  moveOps,
  sizeOps,
  resizeBoardOutline,
} from "../src/mainview/viewport/hit-test.ts";
import { ViewCube } from "../src/mainview/viewport/ViewCube.tsx";
import { runDrc } from "../src/shared/drc/index.ts";
import { padsOf } from "../src/shared/export/excellon.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createComponent,
  createDialReferenceBoard,
  createEmptyBoard,
  createStarterTemplate,
  rectContour,
  sampleContour,
  STARTER_TEMPLATES,
} from "../src/shared/model/index.ts";
import { fillAllZones, insertLayerSwitchVia } from "../src/shared/routing/index.ts";
import type { BoardDocument, BoardOp } from "../src/types.ts";

const doc = createDialReferenceBoard();
function applied(board: BoardDocument, ops: BoardOp[]) {
  const result = applyBoardPatch(board, { baseRevision: board.revision, ops });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.document;
}

for (const preset of ["top", "bottom", "iso"] as const) {
  test(`${preset} picks the rendered board plane and keeps the pointer anchored on zoom`, () => {
    const state = fitStudioCamera(doc, 940, 670, preset);
    const camera = preset === "iso" ? new PerspectiveCamera() : new OrthographicCamera();
    syncThreeCamera(camera, state);
    for (const z of [0, doc.stackup.thicknessMm, 6]) {
      const point = { x: 18.25, y: 29, z };
      const { x, y } = boardToScreenPoint(state, point);
      const ndc = new Vector3(point.x, point.y, z).project(camera);
      expect(x).toBeCloseTo((1 + ndc.x) * 470, 5);
      expect(y).toBeCloseTo((1 - ndc.y) * 335, 5);
      const zoomed = zoomCameraAtPointer(state, x, y, 1.8, z);
      for (const view of [state, zoomed]) {
        const picked = screenToBoardPlane(view, x, y, z);
        expect(picked?.x).toBeCloseTo(point.x, 2);
        expect(picked?.y).toBeCloseTo(point.y, 2);
      }
    }
  });
}
test("camera takes the short path through yaw zero and interpolates tilt", () => {
  const start = { ...fitStudioCamera(doc, 800, 600), yawDeg: 350 };
  const end = { ...start, yawDeg: 10, pitchDeg: 46 };
  const middle = lerpCameraState(start, end, 0.5);
  expect(middle.yawDeg % 360).toBeCloseTo(0);
  expect(middle.pitchDeg).toBeCloseTo(23);
  expect(lerpCameraState(start, end, 1)).toEqual(end);
});
test("panCamera preserves target on zero delta and pans accurately on top and iso views", () => {
  for (const preset of ["top", "iso"] as const) {
    const start = fitStudioCamera(doc, 940, 670, preset);
    const still = panCamera(start, 0, 0);
    expect(still.targetX).toBeCloseTo(start.targetX, 6);
    expect(still.targetY).toBeCloseTo(start.targetY, 6);
    expect(still.targetZ).toBeCloseTo(start.targetZ, 6);

    const moved = panCamera(start, 10, 0);
    const cam = preset === "iso" ? new PerspectiveCamera() : new OrthographicCamera();
    syncThreeCamera(cam, start);
    const expected = new Vector3(-10, 0, 0)
      .applyQuaternion(cam.quaternion)
      .divideScalar(start.orthoZoom);
    expect(moved.targetX).toBeCloseTo(start.targetX + expected.x, 6);
    expect(moved.targetY).toBeCloseTo(start.targetY + expected.y, 6);
    expect(moved.targetZ).toBeCloseTo(start.targetZ + expected.z, 6);

    const anchor = { x: start.targetX, y: start.targetY, z: start.targetZ };
    const before = boardToScreenPoint(start, anchor);
    const after = boardToScreenPoint(moved, anchor);
    expect(after.x - before.x).toBeCloseTo(10, 4);
    expect(after.y - before.y).toBeCloseTo(0, 4);
  }
});
test("a target panned off the board keeps the board in front of the near plane at low tilt", () => {
  const iso = fitStudioCamera(doc, 1280, 720, "iso");
  const panned = panCamera(iso, 0, -600);
  const close = {
    ...panned,
    pitchDeg: 5,
    targetX: iso.targetX,
    targetY: iso.targetY,
    distance: 40,
  };
  const point = screenToBoardPlane(close, 640, 360, doc.stackup.thicknessMm);
  const camera = syncThreeCamera(new PerspectiveCamera(), close);
  const depth = new Vector3(point?.x, point?.y, doc.stackup.thicknessMm).project(camera).z;
  expect(point).not.toBeNull();
  expect(depth).toBeGreaterThan(-1);
});
function hit(x: number, y: number) {
  return hitTestBoard(doc, "top", { x, y }, 0.1);
}
test("Dial picks pads before bodies and respects side and exact geometry", () => {
  expect(hit(19, 12.5)).toMatchObject({ kind: "pad", padNumber: "2" });
  expect(hit(19, 20)).toMatchObject({ kind: "component", ref: "SW_ENC1" });
  expect(hit(52, 15)).toEqual({ kind: "none" });
  expect(hitTestBoard(doc, "bottom", { x: 52, y: 15 }, 0.1).kind).toBe("component");
  expect(hit(5, 35)).toMatchObject({ kind: "hole", id: "H1" });
  expect(hit(47, 35).kind).toBe("slot");
  expect(hit(53, 26).kind).toBe("art");
  expect(hit(1.17, 1.17)).toMatchObject({ kind: "corner", radiusMm: 4 });
  expect(hit(-1.17, 1.17).kind).toBe("none");
  expect(hit(0, 0).kind).toBe("corner");
  expect(hit(32, 40)).toMatchObject({ kind: "edge", lengthMm: 64 });
  expect(hit(0, 20)).toMatchObject({ kind: "edge", lengthMm: 40 });
});
test("moving an edge keeps the opposite edge and radius fixed, then refillets", () => {
  const edge = hit(0, 20);
  if (edge.kind !== "edge") {
    throw new Error("Missing edge");
  }
  const ops = resizeBoardOutline(doc, edge.edgeIndex, -8);
  expect(ops).toMatchObject([{ op: "set-outline" }]);
  const resized = applied(doc, ops);
  expect(extractBoardMetrics(resized)).toMatchObject({
    minX: -8,
    maxX: 64,
    widthMm: 72,
    heightMm: 40,
    radiusMm: 4,
  });
  const next = filletBoardOutline(resized, 6);
  expect(next).toMatchObject([{ op: "set-outline" }]);
  expect(extractBoardMetrics(applied(resized, next))).toMatchObject({ widthMm: 72, radiusMm: 6 });
});
test("a single route transaction connects two ground pads through a layer switch", () => {
  const start = hit(19, 12.5);
  if (start.kind !== "pad") {
    throw new Error("Missing pad");
  }
  const via = { x: 19, y: 17 };
  const end = hit(24.6, 20);
  if (end.kind !== "pad") {
    throw new Error("Missing target");
  }
  const ops = buildDirectRouteOps(doc, start, end, "F.Cu", [via]);
  const { tracks, vias } = applied(doc, ops).routes;
  expect(vias).toMatchObject([{ ...via, layers: ["F.Cu", "B.Cu"], netId: start.netId }]);
  expect(tracks[0]).toMatchObject({ start: { x: 19, y: 12.5 }, end: via, layer: "F.Cu" });
  expect(tracks.at(-1)).toMatchObject({ end: { x: 24.6, y: 20 }, layer: "B.Cu" });
  expect(buildDirectRouteOps(doc, start, { x: -5, y: 20 }, "F.Cu", [via])).toEqual([]);
});
test("crossing the floor updates grid z in place without rebuilding the 3D scene", () => {
  const camera = fitStudioCamera(doc, 800, 600, "top");
  const base = {
    doc,
    camera,
    proposal: null,
    hover: { kind: "none" as const },
    route: [],
    activeSide: "top" as const,
    photoMode: false,
    darkStudio: false,
    backlight: false,
    showCutoutTools: false,
    editing: false,
  };
  const floor = { ...base, camera: { ...camera, pitchDeg: 90 } };
  const underside = { ...camera, pitchDeg: 90.1 };
  expect(sceneNeedsRebuild(floor, { ...base, camera: underside, activeSide: "bottom" })).toBe(
    false,
  );
  const scene = buildStudioScene(doc, { activeSide: "top" });
  const grid = scene.getObjectByName("Studio_Grid");
  expect(grid?.position.z).toBeCloseTo(-0.5, 5);
  updateStudioFloor(scene, doc, "bottom");
  expect(grid?.position.z).toBeCloseTo(doc.stackup.thicknessMm + 0.5, 5);
});
const pointerScript = `
  function pointer(type, x, y, button = 0) {
    const canvas = document.querySelector("canvas");
    canvas.setPointerCapture = () => {};
    const pos = screen(x, y);
    flushSync(() => canvas.dispatchEvent(new PointerEvent(type, {
      pointerId: 1, clientX: pos.x, clientY: pos.y, button,
    })));
  }
`;
const browserEntry = `
  import { createRoot } from "react-dom/client";
  import { flushSync } from "react-dom";
  import { UnifiedViewport } from "./src/mainview/viewport/UnifiedViewport.tsx";
  import { ViewCube } from "./src/mainview/viewport/ViewCube.tsx";
  import { boardToScreenPoint, fitStudioCamera } from "./src/mainview/viewport/camera.ts";
  import { buildStudioScene, studioRenderer, updateStudioView } from "./src/mainview/viewport/board-scene.ts";
  import { computeProposalDiff, createDialReferenceBoard } from "./src/shared/model/index.ts";
  const root = createRoot(document.body);
  const doc = createDialReferenceBoard();
  const issue = { id: "a", code: "EDGE", x: 5, y: 35, itemIds: ["H1"], message: "Near edge" };
  const hover = [];
  const edits = [];
  const proposal = computeProposalDiff(doc, { baseRevision: doc.revision, ops: [
    { op: "remove-mounting-hole", id: "H1" },
    { op: "add-mounting-hole", hole: { id: "H3", x: 32, y: 35, drillMm: 3, plated: false } },
    { op: "update-component", id: "SW1", patch: { x: 32 } },
  ] });
  const props = {
    doc, drc: { violations: [issue] }, activeSide: "top", selection: [], units: "mm",
    onHoverChange: target => hover.push(target.kind), onCursorMove() {}, onActiveSideChange() {},
    onSelect() {}, onRouteHint() {}, onToggleAirwires() {}, onDispatch: ops => edits.push(...ops),
  };
  const mount = (focusPoint, options) => flushSync(() =>
    root.render(<UnifiedViewport {...props} focusPoint={focusPoint} {...options} />));
  const top = fitStudioCamera(doc, 960, 720);
  const screen = (x, y) => boardToScreenPoint(top, {x, y, z: doc.stackup.thicknessMm});
  ${pointerScript}
  function drag(x, y, toX, toY, button) {
    pointer("pointerdown", x, y, button);
    pointer("pointermove", toX, toY, button);
    pointer("pointerup", toX, toY, button);
  }
  function zoom(x, y) {
    const pos = screen(x, y);
    flushSync(() => document.querySelector("canvas").dispatchEvent(new WheelEvent("wheel", {
      clientX: pos.x, clientY: pos.y, ctrlKey: true, deltaY: -70,
    })));
  }
  const mountCube = events => flushSync(() =>
    root.render(<ViewCube camera={fitStudioCamera(doc, 960, 720)}
      onOrbit={camera => events.push(camera.yawDeg)} onPreset={preset => events.push(preset)} />));
  Object.assign(window, {
    mount, mountCube, hover, edits, doc, proposal, flushSync, buildStudioScene, studioRenderer,
    updateStudioView, boardToScreenPoint, fitStudioCamera, screenPoint: screen, pointer, drag, zoom,
  });
`;
async function viewportScript(entry: string) {
  const { outputs } = await Bun.build({
    entrypoints: ["./viewport-browser.tsx"],
    files: { "./viewport-browser.tsx": entry },
    format: "iife",
    target: "browser",
    minify: true,
  });
  return outputs[0]!;
}
async function loadViewport(view: Bun.WebView) {
  const script = await viewportScript(browserEntry);
  await view.navigate("data:text/html,<body style=margin:0>");
  await view.evaluate(`(() => { ${await script.text()} })()`);
}

function routeBoard() {
  const board = createEmptyBoard();
  board.nets = [
    { id: "s", name: "Signal", netClass: "signal" },
    { id: "g", name: "GND", netClass: "power" },
  ];
  const pad = generateFootprint("test-point");
  board.footprints[pad.id] = pad;
  for (const [x, y, net] of [
    [18, 20, "s"],
    [46, 20, "s"],
    [32, 10, "g"],
    [32, 30, "g"],
  ] as const) {
    board.components.push(
      createComponent(board, pad, {
        prefix: "TP",
        at: { x, y },
        pinNets: { "1": net },
      }),
    );
  }
  board.routes.vias.push(insertLayerSwitchVia(board, "s", { x: 24, y: 20 }, "F.Cu", "B.Cu"));
  board.routes.zones.push({
    id: "pour",
    netId: "g",
    layer: "F.Cu",
    priority: 1,
    clearanceMm: 0.15,
    outline: sampleContour(rectContour(30, 0, 4, 40)),
    thermalStyle: "solid",
    thermalGapMm: 0.3,
    thermalSpokeMm: 0.2,
    fillStyle: "solid",
    removeIslands: false,
  });
  return fillAllZones(board);
}

function routeEntry(board: BoardDocument) {
  return `
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { App } from "./src/mainview/App.tsx";
    import { studio } from "./src/mainview/store.ts";
    import { boardToScreenPoint, fitStudioCamera } from "./src/mainview/viewport/camera.ts";
    const doc = ${JSON.stringify(board)};
    studio.replace({ ...studio.getState().project, document: doc });
    flushSync(() => createRoot(document.querySelector("#root")).render(<App/>));
    const camera = fitStudioCamera(doc, innerWidth, innerHeight, "top", studio.getState().panDrawerOpen);
    const screen = (x, y) => boardToScreenPoint(camera, {x, y, z: doc.stackup.thicknessMm});
    ${pointerScript}
    window.board = () => studio.doc;
    window.route = (...vias) => {
      pointer("pointerdown", 18, 20);
      for (const x of vias) {
        pointer("pointermove", x, 20);
        flushSync(() => document.dispatchEvent(new KeyboardEvent("keydown", {key:"e"})));
      }
      pointer("pointermove", 46, 20);
      const preview = document.querySelector(".hints")?.textContent;
      pointer("pointerup", 46, 20);
      return {preview, error: document.querySelector("[role=alert]")?.textContent ?? ""};
    };
  `;
}

interface RouteAttempt {
  preview: string;
  error: string;
}

test.each([
  ["the ground pour would split", "route()", /disconnect.*GND.*switch layers/i],
  ["a via violates drill spacing", "route(24.5, 40)", /hole spacing below 0\.25 mm.*X .*Y .*mm/i],
] as const)("drag routing reports when %s and lets the user retry", async (_, drag, reason) => {
  const board = routeBoard();
  await using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(Bun.file("src/mainview/index.html")),
      "/index.css": new Response(Bun.file("src/mainview/index.css")),
      "/index.js": new Response(await viewportScript(routeEntry(board)), {
        headers: { "content-type": "text/javascript" },
      }),
    },
  });
  using view = new Bun.WebView({ width: 960, height: 720 });
  await view.navigate(server.url.href);
  const { preview, error } = await view.evaluate<RouteAttempt>(drag);
  expect(preview).toMatch(/ROUTING Signal.*[1-9] seg/);
  expect(error).toMatch(reason);
  expect(await view.evaluate("board().revision")).toEqual(board.revision);
  expect(await view.evaluate("board().routes")).toEqual(board.routes);
  expect(await view.evaluate("route(26, 40).error")).toBe("");
  const done = await view.evaluate<BoardDocument>("board()");
  expect(done.revision).toBe(board.revision + 1);
  expect(runDrc(done)).toMatchObject({ errors: 0, unroutedCount: 0 });
});

const editBurst = `(() => {
    const pending = new Map();
    let id = 0;
    window.requestAnimationFrame = cb => {
      id += 1;
      pending.set(id, cb);
      return id;
    };
    window.cancelAnimationFrame = key => pending.delete(key);
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === "webgl2" ? null : getContext.call(this, type, ...args);
    };
    mount();
    const [board, overlay] = document.querySelectorAll("canvas");
    board.dispatchEvent(new Event("pan:capture"));
    const ctx = overlay.getContext("2d");
    const clear = ctx.clearRect.bind(ctx);
    let draws = 0;
    ctx.clearRect = (...args) => { draws += 1; clear(...args); };
    const before = overlay.toDataURL();
    for (let i = 0; i < 10; i += 1) mount(null, {doc: structuredClone(doc)});
    mount(null, {doc: proposal.previewDoc});
    const queued = [draws, pending.size];
    for (const [key, cb] of pending) {
      pending.delete(key);
      cb(performance.now());
    }
    const changed = overlay.toDataURL() !== before;
    mount();
    board.dispatchEvent(new Event("pan:capture"));
    const restored = overlay.toDataURL() === before;
    const captured = draws;
    window.requestAnimationFrame = undefined;
    window.cancelAnimationFrame = undefined;
    mount(null, {doc: proposal.previewDoc});
    const immediate = overlay.toDataURL() !== before;
    return {queued, changed, captured, pending: pending.size, restored, immediate};
  })()`;
test("viewport batches edits until the next frame and capture flushes the latest edit", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(editBurst);
  expect(result).toEqual({
    queued: [0, 1],
    changed: true,
    captured: 2,
    pending: 0,
    restored: true,
    immediate: true,
  });
});

test("Pan preview cuts the new hole and marks changes at their locations on the flat fallback canvas", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      return type === "webgl2" ? null : getContext.call(this, type, ...args);
    };
    mount(null, {proposal});
    const ctx = document.querySelectorAll("canvas")[1].getContext("2d");
    const scale = ctx.canvas.width / 960;
    return [[5, 35], [32, 35], [32, 25], [43, 25]].map(([x, y]) => {
      const p = screenPoint(x, y);
      const cx = Math.round(p.x * scale);
      const cy = Math.round(p.y * scale);
      const alpha = ctx.getImageData(cx, cy, 1, 1).data[3];
      const r = Math.round(48 * scale);
      const pixels = ctx.getImageData(cx - r, cy - r, 2 * r, 2 * r).data;
      let red = false;
      let green = false;
      let amber = false;
      for (let i = 0; i < pixels.length; i += 4) {
        red ||= pixels[i] > 200 && pixels[i + 1] < 130;
        green ||= pixels[i + 1] > 180 && pixels[i] < 130;
        amber ||= pixels[i] > 240 && pixels[i + 1] > 170 && pixels[i + 2] < 120;
      }
      return {alpha, red, green, amber};
    });
  })()`);
  expect(result).toMatchObject([
    { alpha: 255, red: true, green: false },
    { alpha: 0, red: false, green: true },
    { amber: true },
    { amber: false },
  ]);
});
test("Pan preview shows the proposed 3D assembly and nets, then restores the board on discard", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const cameraRequest = {preset: "iso", nonce: 1};
    const views = [{}, {proposal}, {}, {doc: proposal.previewDoc}];
    const [before, preview, discarded, accepted] = views.map(options => {
      mount(null, {cameraRequest, showAirwires: true, ...options});
      const canvas = document.querySelector("canvas");
      canvas.dispatchEvent(new Event("pan:capture"));
      return {
        board: canvas.toDataURL(),
        nets: document.querySelector('[stroke="#41cde4"]').getAttribute("d"),
        stale: document.body.textContent.includes("Near edge"),
      };
    });
    return {
      changed: preview.board !== before.board && preview.nets !== before.nets,
      matches: preview.board === accepted.board && preview.nets === accepted.nets,
      restored: discarded.board === before.board && discarded.nets === before.nets,
      originalPins: [before.stale, preview.stale, discarded.stale],
    };
  })()`);
  expect(result).toEqual({
    changed: true,
    matches: true,
    restored: true,
    originalPins: [true, false, true],
  });
});
test("Enter keeps an unchanged mil drill and converts edits at board resolution", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const board = applied(createStarterTemplate("pico-proto"), [
    { op: "add-mounting-hole", hole: { id: "X", x: 2, y: 25, drillMm: 0.5, plated: false } },
  ]);
  const result = await view.evaluate(`(() => {
    const enter = (name, value) => {
      const button = document.querySelector('button[data-dimension][aria-label^="' + name + ' "]');
      flushSync(() => button.click());
      const input = document.querySelector('input[data-dimension]');
      if (value !== undefined) input.value = value;
      flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
    };
    mount(null, {doc:${JSON.stringify(board)},selection:["X"],units:"mil"});
    enter("Drill");
    const untouched = edits.splice(0);
    enter("Drill", "23.622047");
    mount(null, {selection:["SW1"],units:"mil"});
    enter("Rotation");
    enter("Rotation","45.1234567");
    return {untouched, edits};
  })()`);
  expect(result).toMatchObject({
    untouched: [],
    edits: [
      { op: "update-mounting-hole", patch: { drillMm: 0.6 } },
      { op: "update-component", patch: { rotDeg: 45.123457 } },
    ],
  });
  expect(runDrc(board).errors).toBe(0);
});

test("clicking the moved switch selects its preview without starting an edit", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const selections = [];
    mount(null, {proposal, onSelect: ids => selections.push(ids)});
    drag(32, 25, 34, 25, 0);
    return {selections, edits};
  })()`);
  expect(result).toEqual({ selections: [["SW1"]], edits: [] });
});
test("Pan preview suspends placement and resumes its rotation on discard", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const footprint = doc.footprints[doc.components[0].footprintId];
    const placement = {footprint, rotDeg: 0, side: "top"};
    const drops = [];
    const options = {placement, onConfirmPlacement: (_, angle) => drops.push(angle)};
    mount(null, options);
    flushSync(() => document.dispatchEvent(new KeyboardEvent("keydown", {key: "r"})));
    mount(null, {...options, proposal});
    drag(30, 20, 32, 20, 0);
    const ghost = !!document.querySelector("output");
    mount(null, options);
    drag(30, 20, 32, 20, 0);
    return {drops, ghost};
  })()`);
  expect(result).toEqual({ drops: [90], ghost: false });
});
test("Pan preview cancels edits, picks visible geometry and keeps navigation and selection", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const selection = ["SW1"];
    mount(null, {selection});
    pointer("pointerdown", 43, 25);
    pointer("pointermove", 41, 25);
    mount(null, {selection, proposal});
    pointer("pointerup", 39, 25);
    drag(43, 25, 40, 25, 0);
    document.dispatchEvent(new KeyboardEvent("keydown", {key: "r"}));
    pointer("pointermove", 32, 35);
    const picked = hover.at(-1);
    const editable = !!document.querySelector("button[data-dimension]:enabled, input[data-dimension]");
    drag(32, 35, 35, 35, 1);
    pointer("pointermove", 35, 35);
    const panned = hover.at(-1);
    zoom(32, 35);
    pointer("pointermove", 38, 35);
    const zoomed = hover.at(-1);
    drag(30, 15, 35, 30, 2);
    const orbit = document.querySelector(".cube-face").parentElement.style.transform;
    const previewEdits = edits.length;
    mount(null, {selection});
    const restored = document.querySelector(".cube-face").parentElement.style.transform === orbit;
    document.dispatchEvent(new KeyboardEvent("keydown", {key: "r"}));
    return {picked, editable, panned, zoomed, orbit, restored, previewEdits, edit: edits.at(-1)?.id};
  })()`);
  expect(result).toMatchObject({
    picked: "hole",
    editable: false,
    panned: "hole",
    zoomed: "hole",
    orbit: expect.stringMatching(/rotateX\([1-9]/u),
    restored: true,
    previewEdits: 0,
    edit: "SW1",
  });
});
async function wireProjection(view: Bun.WebView, open: boolean, width: number, height: number) {
  return view.evaluate<[number, number, number]>(`(async () => {
    document.body.style.width = "${width}px";
    document.body.style.height = "${height}px";
    mount(null, {panOpen: ${open}, showAirwires: true});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const wires = document.querySelector('[stroke="#41cde4"]');
    const start = wires.getPointAtLength(0);
    return [start.x, start.y, wires.getTotalLength()];
  })()`);
}

test.each(["top", "iso"] as const)(
  "zoomed %s view keeps its framing across Pan toggles and resizes",
  async (preset) => {
    using view = new Bun.WebView({ width: 960, height: 720 });
    await loadViewport(view);
    await view.evaluate(`(() => {
    mount(null, {panOpen: false, cameraRequest: {preset: "${preset}", nonce: 1}, showAirwires: true});
    zoom(31, 21);
    drag(30, 20, 32, 19, 1);
    drag(30, 20, 32, ${preset === "iso" ? 17 : 20}, 2);
  })()`);
    const original = fitStudioCamera(doc, 960, 720, preset, false);
    const [x, y, length] = await wireProjection(view, false, 960, 720);
    expect(length).toBeGreaterThan(0);
    for (const [open, w, h] of [
      [true, 960, 720],
      [true, 680, 520],
      [false, 680, 520],
      [true, 680, 520],
      [false, 960, 720],
    ] as const) {
      const fit = fitStudioCamera(doc, w, h, preset, open);
      const scale = fit.orthoZoom / original.orthoZoom;
      const cx = (w - (fit.insetRight ?? 0)) / 2;
      const cy = (h - (fit.insetBottom ?? 0)) / 2;
      const [left, top, total] = await wireProjection(view, open, w, h);
      expect(left).toBeCloseTo(cx + (x - 480) * scale, 2);
      expect(top).toBeCloseTo(cy + (y - 308) * scale, 2);
      expect(total).toBeCloseTo(length * scale, 2);
      expect(Math.abs(left - cx)).toBeLessThan(cx);
      expect(Math.abs(top - cy)).toBeLessThan(cy);
    }
  },
);
test("freeze and discard preserve the camera without replaying an old focus request", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const wireX = "document.querySelector('[stroke=\"#41cde4\"]').getPointAtLength(0).x";
  const pin = 'parseFloat(document.querySelector(".drc-pin button").style.left)';
  await view.evaluate("mount(null, {panOpen: true, showAirwires: true})");
  const fitted = await view.evaluate<number>(wireX);
  await view.evaluate(`(() => {
    window.requestAnimationFrame = cb => cb(performance.now() + 400);
    window.__focus = {x: 5, y: 35};
    window.__holeProposal = { ...proposal, previewDoc: { ...doc, board: { ...doc.board, mountingHoles: [...doc.board.mountingHoles, { id: "H3", x: 32, y: 35, drillMm: 3, plated: false }] } } };
    mount(window.__focus, {panOpen: true, showAirwires: true});
  })()`);
  const focused = await view.evaluate<number>(wireX);
  const focusedPin = await view.evaluate<number>(pin);
  expect(focused).not.toBeCloseTo(fitted);
  // Freezing a proposal keeps the current camera framing
  await view.evaluate(
    "mount(null, {panOpen: true, showAirwires: true, proposal: window.__holeProposal})",
  );
  const onFreeze = await view.evaluate<number>(wireX);
  expect(onFreeze).toBeCloseTo(focused);
  // Panning during review and discarding preserves the panned camera without replaying __focus
  await view.evaluate(`flushSync(() => document.querySelector("canvas").dispatchEvent(
    new WheelEvent("wheel", {shiftKey: true, deltaX: 80})))`);
  const afterPan = await view.evaluate<number>(wireX);
  expect(afterPan).not.toBeCloseTo(focused);
  await view.evaluate("mount(window.__focus, {panOpen: true, showAirwires: true})");
  const onDiscard = await view.evaluate<number>(wireX);
  const onDiscardPin = await view.evaluate<number>(pin);
  expect(onDiscard).toBeCloseTo(afterPan);
  expect(onDiscardPin).not.toBeCloseTo(focusedPin);
});

test("a fresh DRC focus request recenters the same violation after panning", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const pin = 'parseFloat(document.querySelector(".drc-pin button").style.left)';
  await view.evaluate("mount({x:5, y:35})");
  expect(await view.evaluate(pin)).toBeCloseTo(480);
  await view.evaluate(`flushSync(() => document.querySelector("canvas").dispatchEvent(
    new WheelEvent("wheel", {shiftKey: true, deltaX: 80})))`);
  expect(await view.evaluate(pin)).not.toBeCloseTo(480);
  await view.evaluate("window.requestAnimationFrame = cb => cb(performance.now() + 400)");
  await view.evaluate("mount({x:5, y:35})");
  expect(await view.evaluate(pin)).toBeCloseTo(480);
});
test("idle pointer moves publish just one hover change per target", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const { x, y } = boardToScreenPoint(camera, { x: 47, y: 35, z: 0 });
  await view.evaluate("mount(null)");
  const changes = await view.evaluate(`(() => {
    const canvas = document.querySelector("canvas");
    for (const clientX of [${x}, ${x + 1}, ${x + 2}, 10, 11, ${x}]) {
      canvas.dispatchEvent(new PointerEvent("pointermove", {clientX, clientY: ${y}}));
    }
    canvas.dispatchEvent(new WheelEvent("wheel", {deltaX: 80}));
    canvas.dispatchEvent(new PointerEvent("pointermove", {clientX: 10, clientY: 10}));
    return hover;
  })()`);
  expect(changes).toEqual(["slot", "none", "slot", "none"]);
});
test("ViewCube releases capture on cancel and suppresses only the drag click", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const events = [];
    mountCube(events);
    const face = document.querySelector(".cube-face");
    let captured = false;
    face.setPointerCapture = () => captured = true;
    face.hasPointerCapture = () => captured;
    face.releasePointerCapture = () => captured = false;
    const send = (type, clientX = 0) => face.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, clientX, detail: 1 }));
    send("pointerdown");
    send("pointercancel");
    const released = !captured;
    captured = true;
    send("pointermove", 40);
    send("pointerdown");
    send("pointermove", 80);
    send("pointerup");
    send("lostpointercapture");
    send("click");
    const afterDrag = events.slice();
    send("click");
    return { released, captured, afterDrag, events };
  })()`);
  expect(result).toEqual({
    released: true,
    captured: false,
    afterDrag: [-32],
    events: [-32, "top"],
  });
});
test("clear finishes expose the lit board even over copper", async () => {
  using view = new Bun.WebView();
  await loadViewport(view);
  const alpha = await view.evaluate(`["matte-substrate", "light-window"].map(recipe => {
    doc.art.find(a => a.id === "window").finishRecipe = recipe;
    doc.routes.tracks = [{layer:"F.Cu", widthMm:1, start:{x:50,y:27}, end:{x:58,y:27}}];
    const surface = buildStudioScene(doc).getObjectByName("Surface_top");
    const canvas = surface.material.map.image;
    const ctx = canvas.getContext("2d");
    return [50.5, 53].map(x => ctx.getImageData(x * canvas.width / 64, 13 * canvas.height / 40, 1, 1).data[3]);
  })`);
  expect(alpha).toEqual([
    [255, 0],
    [255, 0],
  ]);
});

test("selected 1.5 mm test point exposes five handles over its routable pad", () => {
  const fp = generateFootprint("test-point", { style: "pad", diameter: 1.5 });
  const point = { x: 32, y: 20 };
  const placed = applied(doc, placePartOps(doc, fp, "Mechanical", "top", point));
  const id = placed.components.at(-1)?.id ?? "";
  const board = applied(placed, [
    { op: "update-component", id, patch: { pinNets: { "1": "GND" } } },
  ]);
  const zoom = 8;
  const m = manipulator(board, id, zoom);
  if (!m) {
    throw new Error("Missing test point");
  }
  expect(hitTestBoard(board, "top", m.center, 0)).toMatchObject({ kind: "pad", netId: "GND" });
  expect(m.extent).toBeGreaterThanOrEqual(58 / zoom);
  for (const [x, y, handle] of [
    [0, 0, "move"],
    [0.34, 0.34, "xy"],
    [0.6, 0, "x"],
    [0, 0.6, "y"],
    [1, 0, "rotate"],
  ] as const) {
    expect(
      hitHandle(m, { x: m.center.x + x * m.extent, y: m.center.y + y * m.extent }, 7 / zoom),
    ).toBe(handle);
  }
});
test("small hole, slot and artwork have separate move and resize targets", () => {
  for (const id of ["H1", "slot", doc.art[0]?.id ?? ""]) {
    const m = manipulator(doc, id, 4);
    if (!m?.rim || !m.size) {
      throw new Error("Missing resize handle");
    }
    expect(hitHandle(m, m.center, 7 / 4)).toBe("move");
    expect(hitHandle(m, m.rim, 7 / 4)).toBe("size");
    const to = { x: m.center.x + 2, y: m.center.y - 1 };
    const moved = applied(doc, moveOps(doc, m, to));
    const center = manipulator(moved, id, 4)?.center;
    expect(center?.x).toBeCloseTo(to.x, 2);
    expect(center?.y).toBeCloseTo(to.y, 2);
    const next = applied(doc, sizeOps(doc, m, m.size * 1.5));
    expect(manipulator(next, id, 4)?.size).toBeCloseTo(m.size * 1.5, 1);
  }
});
test("encoder shaft, USB-C shell and tongue stay sculpted while editing", () => {
  const board = createStarterTemplate("half-breadboard-usbc");
  const encoder = applied(
    board,
    placePartOps(board, generateFootprint("ec11"), "HMI & Synth", "top", { x: 43, y: 28 }),
  );
  for (const editing of [false, true]) {
    const scene = buildStudioScene(encoder, { editing });
    expect(scene.getObjectByName("shaft")).toBeDefined();
    const port = scene.getObjectByName("J1");
    expect(port?.getObjectByName("shell-left")).toBeDefined();
    expect(port?.getObjectByName("tongue-mid")).toBeDefined();
  }
});

const camera = fitStudioCamera(doc, 960, 720);
const noop = () => undefined;
function cube(view: typeof camera) {
  return renderToStaticMarkup(
    createElement(ViewCube, {
      camera: view,
      darkStudio: false,
      photoMode: false,
      backlight: false,
      showAirwires: false,
      showCutoutTools: false,
      showParts: false,
      onTogglePhoto: noop,
      onToggleBacklight: noop,
      onToggleCutouts: noop,
      onToggleParts: noop,
      onToggleNets: noop,
      onPreset: noop,
      onOrbit: noop,
    }),
  );
}
test("ViewCube ignores click jitter and orbits to ISO, clearing the preset off axis", () => {
  expect(cubeOrbit(camera, 2, 3)).toBeUndefined();
  const iso = cubeOrbit(camera, 80, 115);
  if (!iso) {
    throw new Error("Missing cube drag");
  }
  expect(iso).toMatchObject({ yawDeg: -32, pitchDeg: 46 });
  expect(cube({ ...iso, yawDeg: 328 })).toMatch(/aria-label="View iso" aria-pressed="true"/u);
  expect(cube({ ...iso, pitchDeg: 53 })).not.toContain('aria-pressed="true"');
  for (const preset of ["top", "bottom", "front"] as const) {
    expect(cube(fitStudioCamera(doc, 960, 720, preset))).toContain(
      `aria-label="View ${preset}" aria-pressed="true"`,
    );
  }
});

type Overlay = ComponentProps<typeof GizmoOverlay>;
function hud(patch: Partial<Overlay>) {
  return renderToStaticMarkup(
    createElement(GizmoOverlay, {
      doc,
      camera,
      hover: { kind: "none" },
      drc: emptyDrc(doc),
      selection: [],
      onSelect: noop,
      onDispatch: noop,
      activeSide: "top",
      units: "mm",
      guides: [],
      dragging: false,
      darkStudio: false,
      showAirwires: false,
      snapEnabled: true,
      ...patch,
    }),
  );
}
test("rotation sweep shows signed travel across zero with optional 15° snapping", () => {
  const item = manipulator(doc, "SW_ENC1", camera.orthoZoom);
  if (!item) {
    throw new Error("Missing knob");
  }
  const drag = { item, activeHandle: "rotate", dragging: true } as const;
  const sweep = rotationSweep(345, 170, -146, true);
  expect(sweep.angle).toBe(30);
  expect(hud({ ...drag, sweep })).toContain("+45°");
  const free = rotationSweep(0, -175, 96, false);
  expect(free.angle).toBe(271);
  const html = hud({ ...drag, sweep: free, snapEnabled: false });
  expect(html).toContain("-89°");
  expect(html).not.toContain("NaN");
});
function sector(delta: number) {
  const sweep = rotationSweep(0, 0, 0, true, delta);
  const item = manipulator(doc, "SW_ENC1", camera.orthoZoom);
  const html = hud({ sweep, item, activeHandle: "rotate", dragging: true });
  return html.match(/<path d="([^"]+)" fill="#ff5500" fill-opacity="0.2"/u)?.[1];
}
test("two full turns draw a complete sector in the direction of travel", () => {
  expect(sector(360)).not.toEqual(sector(-360));
  for (const delta of [720, -720]) {
    expect(sector(delta)).toEqual(sector(delta / 2));
  }
});
test("drag readouts show signed diameter and fillet deltas above the context bar", () => {
  const origin = manipulator(doc, "H1", camera.orthoZoom);
  if (!origin?.size) {
    throw new Error("Missing drill");
  }
  const item = { ...origin, size: origin.size + 1 };
  const html = hud({ origin, item, dragging: true, activeHandle: "size" });
  expect(html).toMatch(/<output style="[^"]*z-index:7[^"]*">ΔØ \+1 mm/u);
  const hover = hit(0, 0);
  const resized = applied(doc, filletBoardOutline(doc, 3));
  expect(hud({ doc: resized, hover, dragging: true, pointer: { x: 100, y: 90 } })).toContain(
    "ΔR -1 mm",
  );
});
test("placement shortcuts stay below narrow hints and above the bottom bar", () => {
  const placement = {
    footprint: generateFootprint("ec11"),
    category: "HMI & Synth",
    side: "top",
    rotDeg: 0,
  } as const;
  const view = fitStudioCamera(doc, 480, 600);
  const ghost = { ...placement, x: 30, y: -25, guides: [] };
  for (const active of [undefined, ghost]) {
    const html = hud({ camera: view, placement, ghost: active });
    const y = Number(html.match(/<output style="[^"]*top:([\d.]+)px/u)?.[1]);
    expect(y - 17).toBeGreaterThan(156);
    expect(y + 17).toBeLessThan(600 - 50);
  }
});
test("one DRC diamond exposes both messages and preserves each violation's targets", () => {
  const drc = emptyDrc(doc);
  drc.violations = [
    {
      id: "a",
      code: "EDGE",
      severity: "warning",
      message: "Hole near edge",
      x: 5,
      y: 35,
      itemIds: ["H1"],
    },
    {
      id: "b",
      code: "GAP",
      severity: "error",
      message: "Copper gap 0.12 mm",
      x: 6,
      y: 35,
      itemIds: ["SW1"],
    },
  ];
  const html = hud({ drc });
  expect(html.match(/<div role="tooltip"/gu)).toHaveLength(1);
  expect(html).toContain("Hole near edge");
  expect(html).toContain("Copper gap 0.12 mm");
  expect(clusterViolations(drc.violations)).toEqual([drc.violations]);
  const centered = { ...camera, targetX: 5, targetY: 35, orthoZoom: 30 };
  const item = manipulator(doc, "H1", centered.orthoZoom);
  expect(hud({ drc, camera: centered, item })).toContain('aria-label="DRC · 2"');
});
test("DRC tooltip clears the rail, cube and bars and stacks above the context bar", () => {
  const drc = emptyDrc(doc);
  drc.violations = [
    {
      id: "a",
      code: "EDGE",
      severity: "warning",
      message: "Near edge",
      x: 5,
      y: 35,
      itemIds: ["H1"],
    },
  ];
  for (const [x, y, left, top] of [
    [0, 0, 213, 64],
    [960, 720, 701, 660],
  ] as const) {
    const view = {
      ...camera,
      orthoZoom: 10,
      targetX: 5 + (480 - x) / 10,
      targetY: 35 + (y - 360) / 10,
    };
    const html = hud({ drc, camera: view });
    const style = html.match(/role="tooltip" id="[^"]+" style="([^"]+)"/u)?.[1];
    expect(style).toContain(`left:${left}px`);
    expect(style).toContain(`top:${top}px`);
    expect(style).toContain("z-index:7");
    expect(html).toMatch(/\.drc-pin:hover \[role="tooltip"\] \{ z-index: 8/u);
  }
});
test("hover outlines follow the picked geometry including pads, round drills and slots", () => {
  for (const hover of [
    hit(19, 12.5),
    hit(19, 20),
    hit(5, 35),
    hit(47, 35),
    hit(53, 26),
    hit(32, 40),
  ]) {
    const html = hud({ hover });
    expect(html).toMatch(new RegExp(`<path data-hover="${hover.kind}" d="M[^"]+L`, "u"));
    expect(html).not.toContain("NaN");
  }
  expect(hud({})).not.toContain("data-hover");
});
test("rotation keeps the direction of a drag past a half turn", () => {
  const sweep = rotationSweep(0, 0, -135, true, 165);
  expect(sweep.delta).toBe(225);
  expect(sweep.angle).toBe(225);
});
for (const [width, height] of [
  [1200, 800],
  [1280, 720],
] as const) {
  test(`all initial board width pills clear the QuickBar at ${width}×${height}`, () => {
    for (const board of [doc, ...STARTER_TEMPLATES.map((t) => t.create())]) {
      const html = hud({ doc: board, camera: fitStudioCamera(board, width, height) });
      const y = Number(
        html.match(/aria-label="Board width [^"]+" style="[^"]*top:([\d.]+)px/u)?.[1],
      );
      expect(y + 12, board.meta.name).toBeLessThan(height - 64 - 42);
    }
  });
}
test("the fitted breadboard leaves room for the tool rail", () => {
  const board = createStarterTemplate("half-breadboard-usbc");
  const fitted = fitStudioCamera(board, 1200, 800);
  const corner = boardToScreenPoint(fitted, { x: 0, y: 0, z: 0 });
  expect(corner.x - 48 - 36).toBeGreaterThan(60);
});
test("the fitted Dial keeps the overhanging header clear of the cube switches", () => {
  const view = fitStudioCamera(doc, 1200, 800);
  const header = boardToScreenPoint(view, { x: 69.25, y: 30.41, z: 0 });
  expect(header.x).toBeLessThan(1200 - 106);
});
test("toggling darkStudio, backlight, photoMode and showCutoutTools updates the 3D scene in place", () => {
  const cam = fitStudioCamera(doc, 800, 600, "iso");
  const base = {
    doc,
    camera: cam,
    proposal: null,
    hover: { kind: "none" as const },
    route: [],
    activeSide: "top" as const,
    photoMode: false,
    darkStudio: false,
    backlight: false,
    showCutoutTools: false,
    showParts: true,
    editing: false,
  };
  for (const toggle of [
    { darkStudio: true },
    { backlight: true },
    { photoMode: true },
    { showCutoutTools: true },
    { showParts: false },
    {
      darkStudio: true,
      backlight: true,
      photoMode: true,
      showCutoutTools: true,
      showParts: false,
    },
  ]) {
    expect(sceneNeedsRebuild(base, { ...base, ...toggle })).toBe(false);
  }
  expect(sceneNeedsRebuild(base, { ...base, editing: true })).toBe(true);
  expect(sceneNeedsRebuild(base, { ...base, doc: createDialReferenceBoard() })).toBe(true);

  const scene = buildStudioScene(doc, base);
  const board = scene.getObjectByName("Board_FR4");
  const grid = scene.getObjectByName("Studio_Grid");
  const pane = scene.getObjectByName("light-window");
  const tools = scene.getObjectByName("Cutout_Tools");
  const topParts = scene.getObjectByName("Components_Top");
  const bottomParts = scene.getObjectByName("Components_Bottom");
  const back = scene.getObjectByName("Studio_Backlight");
  if (
    !(grid instanceof GridHelper) ||
    !(pane instanceof Mesh && pane.material instanceof MeshStandardMaterial) ||
    !(back instanceof Light) ||
    !tools ||
    !topParts ||
    !bottomParts
  ) {
    throw new Error("Missing studio scene objects");
  }
  expect(tools.visible).toBe(false);
  expect(topParts.visible).toBe(true);
  expect(bottomParts.visible).toBe(true);
  expect(grid.visible).toBe(true);
  expect(pane.material.emissiveIntensity).toBe(0);
  expect(back.intensity).toBe(0);

  updateStudioView(scene, doc, {
    activeSide: "bottom",
    darkStudio: true,
    backlight: true,
    photoMode: true,
    showCutoutTools: true,
    showParts: false,
  });
  expect(scene.getObjectByName("Board_FR4")).toBe(board);
  expect(scene.background).toEqual(new Color("#141413"));
  expect(grid.visible).toBe(false);
  expect(grid.material.opacity).toBeCloseTo(0.12, 5);
  expect(grid.position.z).toBeCloseTo(doc.stackup.thicknessMm + 0.5, 5);
  expect(pane.material.emissiveIntensity).toBeCloseTo(1.8, 5);
  expect(pane.material.opacity).toBeCloseTo(0.93, 5);
  expect(back.intensity).toBeGreaterThan(0);
  expect(tools.visible).toBe(true);
  expect(topParts.visible).toBe(false);
  expect(bottomParts.visible).toBe(false);

  updateStudioView(scene, doc, base);
  expect(scene.background).toEqual(new Color("#efeee9"));
  expect(grid.visible).toBe(true);
  expect(pane.material.emissiveIntensity).toBe(0);
  expect(back.intensity).toBe(0);
  expect(tools.visible).toBe(false);
  expect(topParts.visible).toBe(true);
  expect(bottomParts.visible).toBe(true);
  disposeSceneGroup(scene);
});
test("view-mode toggles preserve Surface and Shadow CanvasTextures without re-rasterizing", async () => {
  using view = new Bun.WebView();
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const scene = buildStudioScene(doc, {
      darkStudio: false, photoMode: false, backlight: false, showCutoutTools: false,
    });
    const top = scene.getObjectByName("Surface_top");
    const shadow = scene.getObjectByName("Studio_Shadow");
    const topMap = top.material.map;
    const shadowMap = shadow.material.map;
    const before = {
      topColor: top.material.color.getHexString(),
      topOpacity: top.material.opacity,
      shadowColor: shadow.material.color.getHexString(),
    };
    updateStudioView(scene, doc, {
      darkStudio: true, photoMode: true, backlight: true, showCutoutTools: true,
    });
    return {
      sameTopMap: top.material.map === topMap,
      sameShadowMap: shadow.material.map === shadowMap,
      before,
      after: {
        topColor: top.material.color.getHexString(),
        topOpacity: top.material.opacity,
        shadowColor: shadow.material.color.getHexString(),
      },
    };
  })()`);
  expect(result).toEqual({
    sameTopMap: true,
    sameShadowMap: true,
    before: { topColor: "d97042", topOpacity: 1, shadowColor: "302817" },
    after: { topColor: "ffffff", topOpacity: 0.13, shadowColor: "000000" },
  });
});
test("dense boards pool materials/geometries, instance repeated pads and dispose each resource once", () => {
  for (const id of ["proto-4x6", "half-breadboard-usbc"] as const) {
    const board = createStarterTemplate(id);
    const scene = buildStudioScene(board, { showCutoutTools: true });
    let meshes = 0;
    let instanced = 0;
    const geos = new Set<BufferGeometry>();
    const mats = new Set<Material>();
    scene.traverse((o) => {
      if (o instanceof Mesh) {
        meshes += 1;
        if (o instanceof InstancedMesh) {
          instanced += 1;
        }
        geos.add(o.geometry);
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          mats.add(m);
        }
      }
    });
    expect(instanced).toBeGreaterThan(0);
    expect(geos.size).toBeLessThan(meshes);
    expect(mats.size).toBeLessThan(meshes);

    const geoDisposes = new Map<BufferGeometry, number>();
    const matDisposes = new Map<Material, number>();
    for (const g of geos) {
      const orig = g.dispose.bind(g);
      g.dispose = () => {
        geoDisposes.set(g, (geoDisposes.get(g) ?? 0) + 1);
        orig();
      };
    }
    for (const m of mats) {
      const orig = m.dispose.bind(m);
      m.dispose = () => {
        matDisposes.set(m, (matDisposes.get(m) ?? 0) + 1);
        orig();
      };
    }
    disposeSceneGroup(scene);
    for (const g of geos) {
      expect(geoDisposes.get(g)).toBe(1);
    }
    for (const m of mats) {
      expect(matDisposes.get(m)).toBe(1);
    }
  }
});
test("SMD pad overlapping a via-in-pad falls back to clipped finish instead of covering the drill", () => {
  const empty = createEmptyBoard();
  const base = generateFootprint("chip");
  const fp = {
    ...base,
    pads: base.pads.map((p) => ({ ...p, shape: "rect" as const })),
  };
  const placed = applied(empty, placePartOps(empty, fp, "Passives", "top", { x: 20, y: 15 }));
  const comp = placed.components[0];
  if (!comp) {
    throw new Error("Missing SMD component");
  }
  const [pad1, pad2] = padsOf(placed, comp);
  if (!pad1 || !pad2) {
    throw new Error("Missing SMD pads");
  }
  const plainGroup = buildBoard3DGroup(placed);
  const plainRects = plainGroup.getObjectByName("Finish_Rects");
  expect(plainRects instanceof InstancedMesh && plainRects.count).toBe(2);
  expect(plainGroup.getObjectByName("F.Cu_finish")).toBeUndefined();
  disposeSceneGroup(plainGroup);

  const withVia = applied(placed, [
    { op: "upsert-net", net: { id: "GND", name: "GND", netClass: "default" } },
    {
      op: "add-via",
      via: {
        id: "V1",
        x: pad1.x,
        y: pad1.y,
        diameterMm: 0.6,
        drillMm: 0.3,
        layers: ["F.Cu", "B.Cu"],
        netId: "GND",
      },
    },
  ]);
  const viaGroup = buildBoard3DGroup(withVia);
  viaGroup.updateMatrixWorld(true);
  const rects = viaGroup.getObjectByName("Finish_Rects");
  expect(rects instanceof InstancedMesh && rects.count).toBe(1);
  expect(viaGroup.getObjectByName("F.Cu_finish")).toBeDefined();

  const boardMeshes = viaGroup.children.filter(
    (c) => c.name !== "Components_Top" && c.name !== "Components_Bottom",
  );
  const down = new Vector3(0, 0, -1);
  const atVia = new Raycaster(new Vector3(pad1.x, pad1.y, 10), down);
  const atPad2 = new Raycaster(new Vector3(pad2.x, pad2.y, 10), down);
  expect(atVia.intersectObjects(boardMeshes, true)).toHaveLength(0);
  expect(
    atPad2.intersectObjects(boardMeshes, true).some((h) => h.object.name === "Finish_Rects"),
  ).toBe(true);
  disposeSceneGroup(viaGroup);
});

test("PCB outlines persist for parts, pins and their nets after the pointer leaves", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const paths = () => [...document.querySelectorAll("path[data-selection]")]
      .filter(path => path.getTotalLength() > 0).map(path => path.dataset.selection);
    const selection = ["SW1"];
    mount(null, {selection, proposal});
    const part = paths();
    mount(null, {selection, padNumber: "1", netId: "KEY1"});
    pointer("pointermove", 0, 0);
    const pin = paths();
    mount(null, {selection: ["KEY1"], netId: "KEY1"});
    const net = paths();
    mount(null);
    return {part, pin, net, cleared: paths()};
  })()`);
  expect(result).toEqual({ part: ["component"], pin: ["net", "pad"], net: ["net"], cleared: [] });
});

test("clicking copper or an airwire selects a net and a hidden viewport ignores board keys", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const track = {id: "wire", netId: "KEY1", layer: "F.Cu", widthMm: 0.3,
      start: {x: 26, y: 33}, end: {x: 36, y: 33}};
    const selections = [];
    mount(null, {doc: {...doc, routes: {...doc.routes, tracks: [track]}},
      onSelect: ids => selections.push(ids)});
    drag(31, 33, 31, 33);
    mount(null, {showAirwires: true, onSelect: ids => selections.push(ids)});
    drag(46.25, 21, 46.25, 21);
    mount(null, {inactive: true, selection: ["SW1"]});
    document.dispatchEvent(new KeyboardEvent("keydown", {key: "r"}));
    return {selections, edits};
  })()`);
  expect(result).toEqual({ selections: [["KEY1"], ["GND"]], edits: [] });
});

test("hiding 3D parts reveals the bare board and skips hidden body raycasts", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    const canvas = document.createElement("canvas");
    const overlay = document.createElement("canvas");
    const renderer = studioRenderer(canvas, overlay);
    const camera = fitStudioCamera(doc, 640, 480, "iso");
    const enc = doc.components.find(c => c.ref === "SW_ENC1");
    const point = boardToScreenPoint(camera, {x: enc.x, y: enc.y, z: doc.stackup.thicknessMm + 4});
    const base = {doc, camera, activeSide: "top", hover: {kind: "none"}, route: []};
    renderer.draw({...base, showParts: true}, true);
    const shownHit = renderer.body(point)?.ref;
    const shownImage = canvas.toDataURL();
    renderer.draw({...base, showParts: false}, true);
    const hiddenHit = renderer.body(point);
    const hiddenImage = canvas.toDataURL();
    renderer.draw({...base, showParts: true}, true);
    const restoredImage = canvas.toDataURL();
    renderer.dispose();
    return {
      shownHit,
      hiddenHit,
      changed: hiddenImage !== shownImage,
      restored: restoredImage === shownImage,
    };
  })()`);
  expect(result).toEqual({
    shownHit: "SW_ENC1",
    hiddenHit: undefined,
    changed: true,
    restored: true,
  });
});

for (const side of ["top", "bottom"] as const) {
  const direction = side === "top" ? "down" : "up";
  test(`right-dragging ${direction} from ${side} tilts into 3D, crosses the edge and returns`, async () => {
    using view = new Bun.WebView({ width: 960, height: 720 });
    await loadViewport(view);
    const result = await view.evaluate(`(() => {
      const sides = [];
      const modes = [];
      const activeSide = "${side}";
      mount(null, {
        activeSide,
        onActiveSideChange: side => sides.push(side),
        onCamera3dChange: in3d => modes.push(in3d),
      });
      const [from, to] = activeSide === "top" ? [32, 8] : [8, 32];
      drag(32, from, 32, to, 2);
      const tilted = modes.at(-1);
      drag(32, from, 32, to, 2);
      drag(32, to, 32, from, 2);
      drag(32, to, 32, from, 2);
      const preset = document.querySelector('[aria-label="View ${side}"]');
      return { tilted, sides, modes, restored: preset.ariaPressed };
    })()`);
    expect(result).toEqual({
      tilted: true,
      sides: [side === "top" ? "bottom" : "top", side],
      modes: [false, true, false],
      restored: "true",
    });
  });
}

test("Shapr3D navigation orbits on right-drag, pans with Shift/middle, and zooms on any mouse wheel", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate(`(() => {
    mount({x: 5, y: 35});
    const canvas = document.querySelector("canvas");
    const angle = () => document.querySelector(".cube-face").parentElement.style.transform;
    const pinX = () => parseFloat(document.querySelector(".drc-pin button").style.left);
    const startX = pinX();
    // Right-drag right & up on corner pin orbits around that mouse spot without drifting it
    const pinPos = () => {
      const b = document.querySelector(".drc-pin button").style;
      return { x: parseFloat(b.left), y: parseFloat(b.top) };
    };
    canvas.setPointerCapture = () => {};
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerdown", {pointerId: 3, clientX: 400, clientY: 300, button: 2, shiftKey: true})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointermove", {pointerId: 3, clientX: 520, clientY: 380, button: 2, shiftKey: true})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerup", {pointerId: 3, clientX: 520, clientY: 380, button: 2, shiftKey: true})));
    const beforeOrbitPin = pinPos();
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerdown", {pointerId: 4, clientX: beforeOrbitPin.x, clientY: beforeOrbitPin.y, button: 2})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointermove", {pointerId: 4, clientX: beforeOrbitPin.x + 60, clientY: beforeOrbitPin.y - 90, button: 2})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerup", {pointerId: 4, clientX: beforeOrbitPin.x + 60, clientY: beforeOrbitPin.y - 90, button: 2})));
    const afterOrbitPin = pinPos();
    const orbitPivotLocked = Math.hypot(afterOrbitPin.x - beforeOrbitPin.x, afterOrbitPin.y - beforeOrbitPin.y) < 1;
    const rightOrbit = angle();
    // Middle-drag in 3D ISO view keeps the grabbed mouse spot glued 1:1 to the cursor
    const beforeMidPin = pinPos();
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerdown", {pointerId: 5, clientX: beforeMidPin.x, clientY: beforeMidPin.y, button: 1})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointermove", {pointerId: 5, clientX: beforeMidPin.x + 80, clientY: beforeMidPin.y - 50, button: 1})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerup", {pointerId: 5, clientX: beforeMidPin.x + 80, clientY: beforeMidPin.y - 50, button: 1})));
    const afterMidPin = pinPos();
    const middlePanLocked = Math.hypot(afterMidPin.x - (beforeMidPin.x + 80), afterMidPin.y - (beforeMidPin.y - 50)) < 1 && angle() === rightOrbit;
    // Shift + right-drag pans without changing orbit angle
    const beforeShiftX = pinX();
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerdown", {pointerId: 2, clientX: 400, clientY: 300, button: 2, shiftKey: true})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointermove", {pointerId: 2, clientX: 460, clientY: 300, button: 2, shiftKey: true})));
    flushSync(() => canvas.dispatchEvent(new PointerEvent("pointerup", {pointerId: 2, clientX: 460, clientY: 300, button: 2, shiftKey: true})));
    const shiftRightPanned = pinX() > beforeShiftX + 30 && angle() === rightOrbit;
    // Shift + wheel pans without changing orbit angle
    const beforeShiftPan = pinX();
    flushSync(() => canvas.dispatchEvent(new WheelEvent("wheel", {shiftKey: true, deltaX: -50, deltaY: 0})));
    const shiftWheelPanned = pinX() > beforeShiftPan + 20 && angle() === rightOrbit;
    // Small fractional macOS scroll wheel tick AND large tick both zoom without orbiting
    const beforeSmallX = pinX();
    flushSync(() => canvas.dispatchEvent(new WheelEvent("wheel", {clientX: 480, clientY: 360, deltaY: -12.5})));
    const smallWheelZoomed = angle() === rightOrbit && Math.abs(pinX() - beforeSmallX) > 0.2;
    const beforeLargeX = pinX();
    flushSync(() => canvas.dispatchEvent(new WheelEvent("wheel", {clientX: 480, clientY: 360, deltaY: -120})));
    const largeWheelZoomed = angle() === rightOrbit && Math.abs(pinX() - beforeLargeX) > 1;
    return {rightOrbit, orbitPivotLocked, middlePanLocked, shiftRightPanned, shiftWheelPanned, smallWheelZoomed, largeWheelZoomed};
  })()`);
  expect(result).toMatchObject({
    rightOrbit: expect.stringMatching(/rotateX\([1-9].*rotateZ\(-/u),
    orbitPivotLocked: true,
    middlePanLocked: true,
    shiftRightPanned: true,
    shiftWheelPanned: true,
    smallWheelZoomed: true,
    largeWheelZoomed: true,
  });
});

test("Alt+wheel clamps extreme deltas, line-mode Shift+wheel pans, and invalid pinch scales are ignored", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const result = await view.evaluate<{
    clampedPitch: number;
    linePanDelta: number;
    pinchSafe: boolean;
  }>(`(() => {
    mount({x: 5, y: 35});
    const canvas = document.querySelector("canvas");
    const angle = () => document.querySelector(".cube-face").parentElement.style.transform;
    const pinX = () => parseFloat(document.querySelector(".drc-pin button").style.left);
    flushSync(() => canvas.dispatchEvent(new WheelEvent("wheel", {altKey: true, deltaY: 1000})));
    const pitchMatch = /rotateX\\(([\\d.]+)deg\\)/.exec(angle());
    const clampedPitch = pitchMatch ? parseFloat(pitchMatch[1]) : NaN;
    const beforePan = pinX();
    flushSync(() => canvas.dispatchEvent(new WheelEvent("wheel", {shiftKey: true, deltaMode: 1, deltaX: -3, deltaY: 0})));
    const linePanDelta = pinX() - beforePan;
    const beforePinch = pinX();
    const bad = new Event("gesturechange", {cancelable: true});
    Object.defineProperty(bad, "scale", {value: 0});
    flushSync(() => canvas.dispatchEvent(bad));
    const afterPinch = pinX();
    return {clampedPitch, linePanDelta, pinchSafe: Number.isFinite(afterPinch) && Math.abs(afterPinch - beforePinch) < 0.01};
  })()`);
  expect(result.clampedPitch).toBeCloseTo(26.4, 1);
  expect(result.linePanDelta).toBeGreaterThan(20);
  expect(result.pinchSafe).toBe(true);
});

test("interrupting an iso-to-top tween reports actual 3D camera state back", async () => {
  using view = new Bun.WebView({ width: 960, height: 720 });
  await loadViewport(view);
  const reported = await view.evaluate<boolean[]>(`(() => {
    const events = [];
    const frames = [];
    window.requestAnimationFrame = cb => frames.push(cb);
    window.cancelAnimationFrame = () => {};
    mount(null, {cameraRequest: {preset: "iso", nonce: 1}, onCamera3dChange: v => events.push(v)});
    mount(null, {cameraRequest: {preset: "top", nonce: 2}, onCamera3dChange: v => events.push(v)});
    const cb = frames.pop();
    if (cb) cb(performance.now() + 100);
    const canvas = document.querySelector("canvas");
    flushSync(() => canvas.dispatchEvent(new WheelEvent("wheel", {clientX: 480, clientY: 360, deltaY: -40})));
    return events;
  })()`);
  expect(reported.at(-1)).toBe(true);
});

test("anchored silkscreen marks inside a component pick and drag independently", async () => {
  const part = doc.components.find((c) => c.ref === "SW_ENC1")!;
  const cross = {
    id: "mark-cross",
    name: "Crosshair",
    side: "top" as const,
    finishRecipe: "silkscreen" as const,
    anchorComponentId: part.id,
    anchorOffset: { x: 0, y: 0 },
    isolatedCopper: true,
    geometry: {
      kind: "polygon" as const,
      points: [
        { x: -1.5, y: 0.2 },
        { x: -0.2, y: 0.2 },
        { x: -0.2, y: 1.5 },
        { x: 0.2, y: 1.5 },
        { x: 0.2, y: 0.2 },
        { x: 1.5, y: 0.2 },
        { x: 1.5, y: -0.2 },
        { x: 0.2, y: -0.2 },
        { x: 0.2, y: -1.5 },
        { x: -0.2, y: -1.5 },
        { x: -0.2, y: -0.2 },
        { x: -1.5, y: -0.2 },
      ],
    },
  };
  const board = applied(doc, [{ op: "add-art", art: cross }]);
  expect(hitTestBoard(board, "top", { x: part.x, y: part.y }, 0.1)).toMatchObject({
    kind: "art",
    id: "mark-cross",
  });
  const handle = manipulator(board, "mark-cross", 10)!;
  const moved = applied(board, moveOps(board, handle, { x: part.x + 2, y: part.y - 1 }));
  expect(moved.art.find((a) => a.id === "mark-cross")?.anchorOffset).toEqual({ x: 2, y: -1 });
  expect(moved.components.find((c) => c.id === part.id)).toMatchObject({ x: part.x, y: part.y });
});

test("oblique panCameraAround tracks cursor smoothly and focusStudioCamera centers above bottom chrome", () => {
  const iso = fitStudioCamera(doc, 1000, 800, "iso", false);
  for (const pitchDeg of [46, 65, 78]) {
    const cam = { ...iso, pitchDeg };
    const pivot = { x: cam.targetX, y: cam.targetY, z: doc.stackup.thicknessMm };
    const from = boardToScreenPoint(cam, pivot);
    const to = { x: from.x + 80, y: from.y - 220 };
    const after = panCameraAround(cam, from, to, pivot);
    const projected = boardToScreenPoint(after, pivot);
    expect(projected.x).toBeCloseTo(to.x, 1);
    expect(projected.y).toBeCloseTo(to.y, 1);
  }

  const shifted = { ...iso, targetZ: 18 };
  const focused = focusStudioCamera(doc, shifted, { x: 19, y: 20 }, true);
  expect(focused.targetZ).toBe(doc.stackup.thicknessMm);
  const screen = boardToScreenPoint(focused, { x: 19, y: 20, z: doc.stackup.thicknessMm });
  expect(screen.x).toBeGreaterThan(600);
  expect(screen.x).toBeLessThan(800);
  expect(screen.y).toBeGreaterThan(250);
  expect(screen.y).toBeLessThan(380);
});

test.each(["mx", "choc"])("%s hotswap socket lands pick only from the solder face", (type) => {
  const base = createEmptyBoard();
  const fp = generateFootprint("key-switch", { type, mount: "hotswap" });
  const placed = applied(base, placePartOps(base, fp, "HMI & Synth", "top", { x: 20, y: 20 }, 90));
  const pad = fp.pads.find((p) => p.number === "1")!;
  const id = placed.components[0]!.id;
  const flipped = applied(placed, [{ op: "update-component", id, patch: { side: "bottom" } }]);
  const top = { x: 20 - pad.y, y: 20 + pad.x };
  const bottom = { x: 20 - pad.y, y: 20 - pad.x };
  expect(hitTestBoard(placed, "bottom", top, 0.1)).toMatchObject({ kind: "pad", padNumber: "1" });
  expect(hitTestBoard(placed, "top", top, 0.1).kind).toBe("component");
  expect(hitTestBoard(flipped, "top", bottom, 0.1)).toMatchObject({ kind: "pad", padNumber: "1" });
  expect(hitTestBoard(flipped, "bottom", bottom, 0.1).kind).toBe("component");
});
