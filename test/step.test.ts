import { test, expect, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { modelReader } from "../src/bun/project.ts";
import {
  initOcctKernel,
  exportBoardStep,
  exportBoardGlbAndStl,
  renderBoardPng,
} from "../src/kernel/index.ts";
import { dial, component } from "./fab-export.test.ts";

const dir = mkdtempSync(join(tmpdir(), "pancb-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("timed OCCT initialization is shared", async () => {
  const first = await initOcctKernel();
  expect(await initOcctKernel()).toBe(first);
  expect(first.initMs).toBeLessThan(3000);
  expect(first.initMs).toBeGreaterThan(0);
});

test("analytic R4 Dial AP214 roundtrip including the two holes and stadium", async () => {
  const outputPath = join(dir, "dial.step");
  await Bun.write(outputPath, "previous export");
  const report = await exportBoardStep(dial(), {
    mode: "board-only",
    outputPath,
  });
  expect(report.roundtripOk).toBe(true);
  expect(report.solidCount).toBe(1);
  const b = report.bboxMm;
  expect(b.maxX - b.minX).toBeCloseTo(64, 2);
  expect(b.maxY - b.minY).toBeCloseTo(40, 2);
  expect(b.maxZ - b.minZ).toBeCloseTo(1.6, 2);
  const area =
    64 * 40 - 16 * (4 - Math.PI) - 2 * Math.PI * 1.5 ** 2 - 6.4 * 1.6 - Math.PI * 0.8 ** 2;
  expect(report.volumeMm3 / (area * 1.6)).toBeCloseTo(1, 4);
  const text = readFileSync(report.path, "utf8");
  expect(text).toContain("AUTOMOTIVE_DESIGN");
  expect(text).toContain("CYLINDRICAL_SURFACE");
  expect(text).toContain("Board_FR4");
});

test("enclosure tree includes both placement sides and clearance tool", async () => {
  const report = await exportBoardStep(dial(), {
    mode: "enclosure-fit",
    includeCutoutTools: true,
    outputPath: join(dir, "fit.step"),
  });
  const text = readFileSync(report.path, "utf8");
  expect(report.roundtripOk).toBe(true);
  expect(report.completeFit).toBe(true);
  expect(report.omittedDnp).toEqual(["U2"]);
  for (const label of [
    "Board_FR4",
    "Components_Top",
    "Components_Bottom",
    "ENC1_EC11_EC11",
    "Cutout_Tools",
    "COLOUR_RGB",
  ]) {
    expect(text).toContain(label);
  }

  expect(text).not.toContain("U2_");
  expect(report.bboxMm.minZ).toBeCloseTo(-1, 2);
  expect(report.bboxMm.maxZ).toBeCloseTo(20.9, 2);
  expect(report.solidCount).toBe(5);
});

test("detailed assembly merges vendor solids and discloses missing models", async () => {
  const doc = dial();
  const vendor = join(dir, "vendor.step");
  await exportBoardStep(doc, { mode: "board-only", outputPath: vendor });
  component(doc, "ENC1").model3dOverride = { stepPath: "vendor.step" };
  const footprint = doc.footprints["SOT-23"];
  if (!footprint) {
    throw new Error("Missing SOT-23");
  }
  footprint.model3d = {
    bodyHeightMm: 1,
    envelopes: [],
    detailed: [],
    cutoutTools: [],
  };
  const options = { mode: "detailed-assembly", outputPath: join(dir, "detail.step") } as const;
  const report = await exportBoardStep(doc, options, modelReader(dir));
  expect(report.roundtripOk).toBe(true);
  expect(report.bboxMm.maxX).toBeCloseTo(96, 2);
  expect(report.completeFit).toBe(false);
  expect(report.placeholders).toEqual(["U1"]);
});

test("board meshes", async () => {
  const { glbPath, stlPath } = await exportBoardGlbAndStl(dial(), dir);
  expect(readFileSync(glbPath).toString("ascii", 0, 4)).toBe("glTF");
  expect(readFileSync(stlPath).readUInt32LE(80)).toBeGreaterThan(24);
});

test("PNG views have distinct nonblank pixels and respond to backlighting", () => {
  const images = ["top", "bottom", "3d"] as const;
  const results = images.map((view) => renderBoardPng(dial(), { view, width: 320, height: 200 }));
  for (const png of results) {
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const data = inflateSync(png.slice(41, -16));
    expect(data.length).toBe(961 * 200);
    expect(new Set(data).size).toBeGreaterThan(6);
  }

  expect(results[0]).not.toEqual(results[1]);
  expect(results[0]).not.toEqual(
    renderBoardPng(dial(), { view: "top", width: 320, height: 200, backlight: true }),
  );
});

function pixel(png: Uint8Array, x: number, y: number) {
  const bytes = inflateSync(png.slice(41, -16));
  const start = y * (480 * 3 + 1) + 1;
  const rgb = [0, 0, 0];
  for (let i = 0; i <= (x + 1) * 3 - 1; i += 1) {
    rgb[i % 3] = ((rgb[i % 3] ?? 0) + (bytes[start + i] ?? 0)) % 256;
  }
  return rgb;
}

test("R4 top view stays square and aligns the openings to the board datum", () => {
  const png = renderBoardPng(dial(), { view: "top", width: 480, height: 320 });
  const mask = pixel(png, 240, 160);
  const bg = pixel(png, 0, 0);
  expect(bg).not.toEqual(mask);
  expect(pixel(png, 38, 280)).toEqual(mask);
  expect(pixel(png, 28, 155)).toEqual(mask);
  expect(pixel(png, 54, 56)).toEqual(bg);
  expect(pixel(png, 342, 56)).toEqual(bg);
  expect(pixel(png, 240, 260)).toEqual([233, 182, 77]);
  expect(pixel(png, 240, 70)).toEqual([250, 250, 243]);
});

test("the top preview shows the slot finish around an open plated drill", () => {
  const doc = dial();
  doc.board.slots[0]!.plated = true;
  const png = renderBoardPng(doc, { view: "top", width: 480, height: 320 });
  expect(pixel(png, 342, 56)).toEqual(pixel(png, 0, 0));
  expect(pixel(png, 342, 62)).toEqual([239, 191, 99]);
});

test("cubic milling contour survives the AP214 exchange", async () => {
  const doc = dial();
  doc.board.cutouts.push({
    start: { x: 10, y: 10 },
    edges: [
      { kind: "bezier", cp1: { x: 10, y: 14 }, cp2: { x: 14, y: 14 }, to: { x: 14, y: 10 } },
      { kind: "line", to: { x: 10, y: 10 } },
    ],
  });
  const report = await exportBoardStep(doc, {
    mode: "board-only",
    outputPath: join(dir, "cubic.step"),
  });
  expect(report.roundtripOk).toBe(true);
  expect(report.volumeMm3).toBeCloseTo(4031.804314 - 9.6 * 1.6, 2);
  expect(readFileSync(report.path, "utf8")).toContain("B_SPLINE_CURVE");
});

test("overlapping STEP and mesh exports leave the shared kernel with only caller-owned shapes", async () => {
  const { kernel } = await initOcctKernel();
  const marker = kernel.makeBox(1, 2, 3);
  try {
    const initial = kernel.shapeCount;
    const [report] = await Promise.all([
      exportBoardStep(dial(), { mode: "enclosure-fit", outputPath: join(dir, "overlap.step") }),
      exportBoardGlbAndStl(dial(), dir),
    ]);
    expect(report.roundtripOk).toBe(true);
    expect(kernel.shapeCount).toBe(initial);
    await expect(
      exportBoardStep(dial(), { mode: "detailed-assembly", outputPath: dir }),
    ).rejects.toThrow();
    expect(kernel.shapeCount).toBe(initial);
    expect(kernel.isValid(marker)).toBe(true);
  } finally {
    kernel.release(marker);
  }
});

test("desktop STEP exports keep the OCCT heap out of the parent process", async () => {
  const bundle = await Bun.build({ entrypoints: ["src/bun/index.ts"], target: "bun", outdir: dir });
  expect(bundle.success).toBe(true);
  const script = `
    import { createAppController } from "./src/bun/app-controller.ts";
    const app = createAppController({ stepEntry: ${JSON.stringify(join(dir, "index.js"))} });
    const prefix = ${JSON.stringify(join(dir, "desktop-"))};
    Bun.gc(true);
    const start = process.memoryUsage.rss();
    for (let i = 0; i < 3; i++) {
      const outputPath = prefix + i + ".step";
      const report = await app.exportStep({ mode: "enclosure-fit", outputPath });
      if (!report.roundtripOk) {
        throw new Error(report.roundtripError);
      }
    }
    Bun.gc(true);
    process.stdout.write(String(process.memoryUsage.rss() - start));
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
  const result = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  expect(Number(result)).toBeLessThan(64 * 1024 * 1024);
}, 15000);

test("closing the app aborts in-flight STEP workers and framed output ignores stray stdout", async () => {
  const { createAppController } = await import("../src/bun/app-controller.ts");
  const { parseStepOutput, STEP_RESULT_PREFIX } = await import("../src/bun/step-protocol.ts");
  const parsed = parseStepOutput(
    `banner noise\n${STEP_RESULT_PREFIX}{"path":"a.step","roundtripOk":true}\n`,
  );
  expect(parsed.path).toBe("a.step");
  expect(parsed.roundtripOk).toBe(true);

  const slowWorker = join(dir, "slow-step.ts");
  await Bun.write(slowWorker, "await Bun.sleep(30_000);\n");
  const app = createAppController({ stepEntry: slowWorker, stepTimeoutMs: 5_000 });
  const pending = app.exportStep({ mode: "board-only", outputPath: join(dir, "closed.step") });
  await Bun.sleep(50);
  app.close();
  await expect(pending).rejects.toThrow("App closed");
});
