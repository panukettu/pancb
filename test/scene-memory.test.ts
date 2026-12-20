import { expect, test } from "bun:test";

const entry = "./scene-memory.ts";
const browser = `
  import { studioRenderer } from "./src/mainview/viewport/board-scene.ts";
  import { fitStudioCamera } from "./src/mainview/viewport/camera.ts";
  import { createEmptyBoard, createStarterTemplate, rectContour } from "./src/shared/model/index.ts";

  const canvas = document.createElement("canvas");
  const overlay = document.createElement("canvas");
  const renderer = studioRenderer(canvas, overlay);
  const gl = canvas.getContext("webgl2");
  const storage = gl.texStorage2D.bind(gl);
  const textures = new Set();
  let allocatedPixels = 0;
  gl.texStorage2D = (target, levels, format, width, height) => {
    textures.add(gl.getParameter(gl.TEXTURE_BINDING_2D));
    allocatedPixels += width * height;
    storage(target, levels, format, width, height);
  };
  const sheets = new Set();
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, ...args) {
    if (type === "2d" && this !== overlay) sheets.add(this);
    return context.call(this, type, ...args);
  };
  function backingPixels() {
    return [...sheets].reduce((sum, sheet) => sum + sheet.width * sheet.height, 0);
  }
  function capture(doc, activeSide, editing) {
    const camera = fitStudioCamera(doc, 480, 320, activeSide);
    renderer.draw({ doc, camera, activeSide, editing, hover: {kind: "none"}, route: [] }, true);
    return canvas.toDataURL();
  }
  function faces(doc) {
    return ["top", "bottom"].map(side => capture(doc, side, true));
  }
  function track(layer, y) {
    return { id: layer, layer, netId: "GND", kind: "line", widthMm: 1, start: {x: 4, y}, end: {x: 20, y} };
  }

`;
const edits = `
  const original = createEmptyBoard();
  original.board.outline = rectContour(0, 0, 24, 16);
  const edited = structuredClone(original);
  edited.routes.tracks = [track("F.Cu", 4), track("B.Cu", 10)];
  const before = faces(original);
  const after = faces(edited);
  const undo = faces(original);
  const edits = { canvases: sheets.size, allocatedPixels, pixels: backingPixels() };
  const detailed = capture(edited, "top", false);
  const full = backingPixels();
  const resized = structuredClone(edited);
  resized.board.outline = rectContour(0, 0, 32, 16);
  const wider = capture(resized, "top", false);
  const resizedPixels = backingPixels();
  const originalSize = capture(edited, "top", false);
  renderer.dispose();
  window.report = {
    changed: after.map((image, i) => image !== before[i]),
    restored: undo.map((image, i) => image === before[i]),
    resized: wider !== detailed && detailed === originalSize,
    edits, full, resizedPixels, disposed: backingPixels(),
    liveTextures: [...textures].filter(texture => gl.isTexture(texture)).length,
    error: gl.getError(),
  };
`;

const rotation = `
  const buffers = new Set();
  const bufferData = gl.bufferData.bind(gl);
  const upload = gl.texSubImage2D.bind(gl);
  let bytes = 0;
  let uploads = 0;
  gl.bufferData = (target, data, ...rest) => {
    const binding = target === gl.ARRAY_BUFFER ? gl.ARRAY_BUFFER_BINDING : gl.ELEMENT_ARRAY_BUFFER_BINDING;
    buffers.add(gl.getParameter(binding));
    bytes += data.byteLength ?? data;
    bufferData(target, data, ...rest);
  };
  gl.texSubImage2D = (...args) => {
    if (args.at(-1) instanceof HTMLCanvasElement) uploads += 1;
    upload(...args);
  };
  const doc = createStarterTemplate("half-breadboard-usbc");
  const rotated = structuredClone(doc);
  rotated.components.find(c => c.ref === part).rotDeg += 90;
  const before = capture(doc, "top", false);
  const bottom = capture(doc, "bottom", false);
  const initialBytes = bytes;
  uploads = 0;
  const after = capture(rotated, "top", false);
  const back = capture(rotated, "bottom", false);
  const undo = capture(doc, "top", false);
  const redo = capture(rotated, "top", false);
  const pixels = backingPixels();
  renderer.dispose();
  window.report = {
    changed: before !== after, stable: bottom === back, restored: before === undo, repeated: after === redo,
    pixels, allocatedPixels, initialBytes, editBytes: bytes - initialBytes, uploads,
    liveBuffers: [...buffers].filter(b => gl.isBuffer(b)).length,
    released: [...sheets, canvas, overlay].every(c => !c.width && !c.height),
    error: gl.getError(),
  };
`;

async function measure<T>(scenario: string, setup = browser) {
  using view = new Bun.WebView();
  const bundle = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: setup + scenario },
    format: "iife",
    target: "browser",
    minify: true,
  });
  await view.navigate("data:text/html,<body style=margin:0>");
  return await view.evaluate<T>(
    `(() => { ${await bundle.outputs[0]?.text()}\nreturn window.report; })()`,
  );
}

test("WebGL edits and undo repaint both faces within one set of canvas and GPU textures", async () => {
  const report = await measure(edits);
  const previewPixels = 2 * 576 * 384 + 216 * 168;
  expect(report).toEqual({
    changed: [true, true],
    restored: [true, true],
    edits: { canvases: 3, allocatedPixels: previewPixels, pixels: previewPixels },
    full: 2 * 1152 * 768 + 216 * 168,
    resized: true,
    resizedPixels: 2 * 1536 * 768 + 264 * 168,
    disposed: 0,
    liveTextures: 0,
    error: 0,
  });
});

interface BufferUsage {
  changed: boolean;
  stable: boolean;
  restored: boolean;
  repeated: boolean;
  pixels: number;
  allocatedPixels: number;
  uploads: number;
  liveBuffers: number;
  released: boolean;
  error: number;
  initialBytes: number;
  editBytes: number;
}

const rotations = [
  { part: "R1", stable: true, uploads: 3, limit: 500_000 },
  { part: "J1", stable: false, uploads: 6, limit: 10_000_000 },
];
test.each(rotations)(
  "rotating $part on the breadboard updates only affected faces",
  async ({ part, stable, uploads, limit }) => {
    const report = await measure<BufferUsage>(`const part = "${part}";` + rotation);
    const pixels = 2 * 2048 * 1334 + 588 * 408;
    expect(report).toEqual({
      changed: true,
      stable,
      restored: true,
      repeated: true,
      pixels,
      allocatedPixels: pixels,
      initialBytes: expect.any(Number),
      editBytes: expect.any(Number),
      uploads,
      liveBuffers: 0,
      released: true,
      error: 0,
    });
    expect(report.initialBytes).toBeLessThan(4_000_000);
    expect(report.editBytes).toBeLessThan(limit);
  },
);

const tilt = `
  const doc = createStarterTemplate("half-breadboard-usbc");
  const sample = document.createElement("canvas");
  sample.width = 960;
  sample.height = 640;
  const pixels = sample.getContext("2d", { willReadFrequently: true });
  function render(side, pitchDeg) {
    const camera = { ...fitStudioCamera(doc, 960, 640, side), pitchDeg };
    renderer.draw({ doc, camera, activeSide: side, hover: {kind: "none"}, route: [] }, true);
    pixels.drawImage(canvas, 0, 0, 960, 640);
    return pixels.getImageData(0, 0, 960, 640).data;
  }
  function changedShare(side, flat, tilted) {
    const a = render(side, flat);
    const b = render(side, tilted);
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) {
      const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      changed += delta > 90 ? 1 : 0;
    }
    return changed / (960 * 640);
  }
  window.report = [changedShare("top", 1.4, 1.6), changedShare("bottom", 178.6, 178.4)];
  renderer.dispose();
`;
test("copper, pads and silkscreen stay intact when the view tilts off top or bottom", async () => {
  for (const share of await measure<number[]>(tilt)) {
    expect(share).toBeLessThan(0.006);
  }
});

const canvases = `
  import { createElement } from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import { BoardCanvas2D } from "./src/mainview/canvas2d/BoardCanvas2D.tsx";
  import { BoardCanvas3D } from "./src/mainview/canvas3d/BoardCanvas3D.tsx";
  import { GerberInspectorCanvas } from "./src/mainview/canvas2d/GerberInspectorCanvas.tsx";
  import { request } from "./src/mainview/panels/pan-request.ts";
  import { createEmptyBoard } from "./src/shared/model/index.ts";

  const doc = createEmptyBoard();
  document.body.className = "studio";
  const host = document.createElement("div");
  host.className = "canvas";
  host.style.cssText = "width:480px;height:320px";
  document.body.append(host);
  const root = createRoot(host);
  const seen = new Set();
  const context = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, ...args) {
    if (type === "2d") seen.add(this);
    return context.call(this, type, ...args);
  };
  const inspection = {drills:{}, layers:{}, padCount:0, slotCount:0};
  window.report = (async () => {
    for (const component of [BoardCanvas2D, BoardCanvas3D, GerberInspectorCanvas]) {
      flushSync(() => root.render(createElement(component, {doc, inspection})));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      for (const canvas of host.querySelectorAll("canvas")) seen.add(canvas);
    }
    const board = host.querySelector("canvas");
    board.setAttribute("aria-label", "PCB viewport");
    const png = request({viewport:true}).viewportPngBase64;
    flushSync(() => root.unmount());
    return {
      captured: png.startsWith("iVBOR"),
      count: seen.size,
      retained: [...seen].filter(c => c.width || c.height).map(c => c.ariaLabel),
    };
  })();
`;

test("unmount and Pan capture release the board, inspector and temporary canvases", async () => {
  const report = await measure(canvases, "");
  expect(report).toEqual({ captured: true, count: 6, retained: [] });
});
