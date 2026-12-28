import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

import type * as Brep from "brepjs";
import type { AnyShape, Dimension, OcctWasmHandle, Vec3, Shape3D, Edge } from "brepjs";
import type { OcctKernel, ShapeHandle, Color3, XCAFDocument, LabelTag } from "occt-wasm";

import { edgeLoops } from "../shared/export/dxf-svg.ts";
import { boardDrills } from "../shared/model/geometry.ts";
import type {
  BoardDocument,
  ClosedContour,
  ContourEdge,
  Point2D,
  BoardSlot,
  ComponentInstance,
  BodyPrimitive3D,
  EmbeddedFootprint,
  StepExportOptions,
  StepExportReport,
  Transform3D,
  BBox3D,
} from "../types.ts";
import { maskColors } from "./render-png.ts";

/** Reads a STEP model named by the board. The caller decides which files a board may open. */
export type ModelReader = (file: string) => Uint8Array;

interface Runtime {
  kernel: OcctKernel;
  initMs: number;
}
let cad: typeof Brep;
let pending: Promise<Runtime> | undefined;

function suppressKernelStdout(): () => void {
  const host: unknown = Reflect.get(globalThis, "console");
  if (typeof host !== "object" || host === null) {
    return () => {
      // No host console to restore.
    };
  }
  const original: unknown = Reflect.get(host, "log");
  Reflect.set(host, "log", () => {
    // Discard Emscripten OCCT STEP transfer banner from stdout.
  });
  return () => {
    Reflect.set(host, "log", original);
  };
}

async function initialize(): Promise<Runtime> {
  const start = performance.now();
  cad = await import("brepjs");
  const { OcctKernel } = await import("occt-wasm");
  const asset = await import("occt-wasm/dist/occt-wasm.wasm" satisfies string, {
    with: { type: "file" },
  });
  const wasm = new URL(asset.default, import.meta.url);
  const restore = suppressKernelStdout();
  try {
    const kernel = await OcctKernel.init({ wasm });
    cad.registerKernel("occt-wasm", cad.OcctWasmAdapter.fromKernel(kernel));
    return { kernel, initMs: performance.now() - start };
  } finally {
    restore();
  }
}

export async function initOcctKernel() {
  pending ??= initialize();
  return await pending;
}

function xyz({ x, y }: Point2D, z: number): Vec3 {
  return [x, y, z];
}

function edgeAt(start: Point2D, edge: ContourEdge, z: number): Edge {
  const a = xyz(start, z);
  const b = xyz(edge.to, z);
  if (edge.kind === "arc") {
    return cad.threePointArc(a, xyz(edge.mid, z), b);
  }
  if (edge.kind === "bezier") {
    return cad.unwrap(cad.bezier([a, xyz(edge.cp1, z), xyz(edge.cp2, z), b]));
  }
  return cad.line(a, b);
}

function profileEdges(loop: ClosedContour, z: number, scope: Brep.DisposalScope) {
  let from = loop.start;
  const edges: Edge[] = [];
  for (const e of loop.edges) {
    edges.push(scope.track(edgeAt(from, e, z)));
    from = e.to;
  }
  if (from.x !== loop.start.x || from.y !== loop.start.y) {
    edges.push(scope.track(cad.line(xyz(from, z), xyz(loop.start, z))));
  }
  return edges;
}

function slab(loop: ClosedContour, height: number, z = 0) {
  using scope = new cad.DisposalScope();
  using wire = cad.unwrap(cad.wireLoop(profileEdges(loop, z, scope)));
  if (!cad.isPlanarWire(wire)) {
    throw new Error("Non-planar board profile");
  }
  using face = cad.unwrap(cad.face(wire));
  return cad.unwrap(cad.extrude(face, [0, 0, height]));
}

function shift(p: Point2D, x: number, y: number) {
  return { x: p.x + x, y: p.y + y };
}

function stadium({ start: a, end: b, widthMm }: BoardSlot): ClosedContour {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const x = (Math.cos(angle) * widthMm) / 2;
  const y = (Math.sin(angle) * widthMm) / 2;
  const start = shift(a, y, -x);
  return {
    start,
    edges: [
      { kind: "line", to: shift(b, y, -x) },
      { kind: "arc", mid: shift(b, x, y), to: shift(b, -y, x) },
      { kind: "line", to: shift(a, -y, x) },
      { kind: "arc", mid: shift(a, -x, -y), to: start },
    ],
  };
}

function boardShape(doc: BoardDocument, scope: Brep.DisposalScope) {
  const { board, stackup } = doc;
  const t = stackup.thicknessMm;
  let shape = scope.track(slab(board.outline, t));
  const loops = [...board.cutouts, ...board.slots.map(stadium), ...edgeLoops(doc)];
  for (const loop of loops) {
    using tool = slab(loop, t + 2, -1);
    shape = scope.track(cad.unwrap(cad.cut(shape, tool)));
  }
  for (const hole of boardDrills(board)) {
    using tool = cad.cylinder(hole.drillMm / 2, t + 2, { at: xyz(hole, -1) });
    shape = scope.track(cad.unwrap(cad.cut(shape, tool)));
  }
  const solids = cad.getSolids(shape);
  return solids.length === 1 && solids[0] ? solids[0] : shape;
}

type Shape = AnyShape<Dimension>;

interface Part {
  name: string;
  shape: Shape;
  color?: Color3;
  children?: Part[];
}

interface Assembly {
  scope: Brep.DisposalScope;
  root: Part;
  placeholders: string[];
  warnings: string[];
}

function rgb(hex: string): Color3 {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  if (!Number.isFinite(value)) {
    return [0.35, 0.35, 0.35];
  }
  return [
    Math.floor(value / 65_536) / 255,
    (Math.floor(value / 256) % 256) / 255,
    (value % 256) / 255,
  ];
}

function group(scope: Brep.DisposalScope, name: string, children: Part[]): Part {
  return { name, shape: scope.track(cad.compound(children.map((c) => c.shape))), children };
}

function primitive(p: BodyPrimitive3D): Shape3D {
  const gap = "clearanceMm" in p ? p.clearanceMm : 0;
  if ("dx" in p) {
    using block = cad.box(p.dx + gap * 2, p.dy + gap * 2, p.dz + gap * 2, { centered: true });
    const rot = p.kind === "box" ? p.rotDeg : 0;
    using rotated = rot ? cad.rotate(block, rot) : undefined;
    return cad.translate(rotated ?? block, xyz(p, p.z + p.dz / 2));
  }
  const axes: Record<string, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  const axis = axes[p.axis ?? "z"] ?? [0, 0, 1];
  const at: Vec3 = [p.x - gap * axis[0], p.y - gap * axis[1], p.z - gap * axis[2]];
  return cad.cylinder(p.radiusMm + gap, p.heightMm + gap * 2, { at, axis });
}

function offsetShape(shape: Shape, o: Transform3D): Shape {
  using rx = cad.rotate(shape, o.rx, { axis: [1, 0, 0] });
  using ry = cad.rotate(rx, o.ry, { axis: [0, 1, 0] });
  using rz = cad.rotate(ry, o.rz);
  return cad.translate(rz, xyz(o, o.z));
}

function place(shape: Shape, { c, t, assembly }: Placement): Shape {
  const top = c.side === "top";
  using flipped = top ? undefined : cad.rotate(shape, 180, { axis: [0, 1, 0] });
  using rotated = cad.rotate(flipped ?? shape, c.rotDeg);
  return assembly.scope.track(cad.translate(rotated, xyz(c, top ? t : 0)));
}

interface Placement {
  c: ComponentInstance;
  fp?: EmbeddedFootprint;
  t: number;
  options: StepExportOptions;
  readModel?: ModelReader;
  assembly: Assembly;
}

function primitivePart(p: BodyPrimitive3D, placement: Placement, name: string): Part {
  const color = "color" in p ? rgb(p.color) : rgb("#db6b26");
  using body = primitive(p);
  return { name, shape: place(body, placement), color };
}

function placeholder(p: Placement, name: string): Part {
  const { fp } = p;
  const b = fp?.courtyard ?? { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  const h = fp?.model3d.bodyHeightMm || 1;
  using block = cad.box(Math.max(0.1, b.maxX - b.minX), Math.max(0.1, b.maxY - b.minY), h);
  using body = cad.translate(block, [b.minX, b.minY, 0]);
  const shape = place(body, p);
  return { name, shape, color: rgb("#da4491") };
}

async function vendorShape(p: Placement, filename: string): Promise<Shape> {
  const data = p.readModel?.(filename);
  if (!data) {
    throw new Error("Save the project to use its STEP models");
  }
  using imported = cad.unwrap(await cad.importSTEP(new Blob([new Uint8Array(data)])));
  if (cad.getSolids(imported).length === 0) {
    throw new Error("No solids in STEP model");
  }
  const offset = p.c.model3dOverride ? p.c.model3dOverride.offset : p.fp?.model3d.stepOffset;
  using shifted = offset ? offsetShape(imported, offset) : undefined;
  return place(shifted ?? imported, p);
}

function componentPieces(p: Placement) {
  const model = p.fp?.model3d;
  const detailed = p.options.mode === "detailed-assembly";
  return detailed && model?.detailed.length ? model.detailed : model?.envelopes;
}

function modelParts(p: Placement, name: string): Part {
  const pieces = componentPieces(p);
  if (!pieces?.length) {
    if (!p.assembly.placeholders.includes(p.c.ref)) {
      p.assembly.placeholders.push(p.c.ref);
    }
    return placeholder(p, name);
  }
  const parts = pieces.map((body, i) => primitivePart(body, p, body.name ?? `Body_${i + 1}`));
  const [single] = parts;
  return single && parts.length === 1 ? { ...single, name } : group(p.assembly.scope, name, parts);
}

async function componentPart(p: Placement): Promise<Part> {
  const { c, fp, options, assembly } = p;
  const name = [c.ref, c.value, fp?.name ?? c.footprintId].join("_");
  const file = overridePath(p);
  if (options.mode === "detailed-assembly" && file) {
    try {
      return { name, shape: await vendorShape(p, file), color: rgb("#777777") };
    } catch (error) {
      assembly.warnings.push(`${c.ref}: ${String(error)}`);
      assembly.placeholders.push(c.ref);
    }
  }
  return modelParts(p, name);
}

function overridePath({ c, fp }: Placement) {
  return c.model3dOverride?.stepPath ?? fp?.model3d.stepOverridePath;
}

function screwTools(doc: BoardDocument, scope: Brep.DisposalScope): Part[] {
  return doc.board.mountingHoles.flatMap((h) =>
    h.screwHeadMm
      ? [
          {
            name: `Screw_${h.id}`,
            color: rgb("#db6b26"),
            shape: scope.track(
              cad.cylinder(h.screwHeadMm / 2 + 0.3, h.drillMm + 0.6, {
                at: xyz(h, doc.stackup.thicknessMm - 0.3),
              }),
            ),
          },
        ]
      : [],
  );
}

async function assemblyTree(
  doc: BoardDocument,
  options: StepExportOptions,
  scope: Brep.DisposalScope,
  readModel?: ModelReader,
): Promise<Assembly> {
  const board = {
    name: "Board_FR4",
    shape: boardShape(doc, scope),
    color: rgb(maskColors[doc.stackup.maskColor]),
  };
  const assembly: Assembly = { scope, root: board, placeholders: [], warnings: [] };
  if (options.mode === "board-only") {
    return assembly;
  }
  assembly.root = await populate(doc, options, assembly, readModel);
  return assembly;
}

async function populate(
  doc: BoardDocument,
  options: StepExportOptions,
  assembly: Assembly,
  readModel?: ModelReader,
) {
  const sides: Record<ComponentInstance["side"], Part[]> = { top: [], bottom: [] };
  const tools = options.includeCutoutTools ?? options.mode === "enclosure-fit";
  const cutters = tools ? screwTools(doc, assembly.scope) : [];
  for (const c of doc.components.filter((part) => !part.dnp)) {
    const p = {
      c,
      fp: doc.footprints[c.footprintId],
      t: doc.stackup.thicknessMm,
      options,
      readModel,
      assembly,
    };
    sides[c.side].push(await componentPart(p));
    if (tools) {
      cutters.push(
        ...(p.fp?.model3d.cutoutTools ?? []).map((tool, i) =>
          primitivePart(tool, p, `${c.ref}_${tool.name ?? i + 1}`),
        ),
      );
    }
  }
  return assemblyRoot(doc.meta.name, assembly, sides.top, sides.bottom, cutters);
}

function assemblyRoot(
  name: string,
  { root, scope }: Assembly,
  top: Part[],
  bottom: Part[],
  tools: Part[],
) {
  const children = [root];
  if (top.length) {
    children.push(group(scope, "Components_Top", top));
  }
  if (bottom.length) {
    children.push(group(scope, "Components_Bottom", bottom));
  }
  if (tools.length) {
    children.push(group(scope, "Cutout_Tools", tools));
  }
  return group(scope, name, children);
}

function validHandle(id: number): id is ShapeHandle {
  return Number.isInteger(id) && id > 0;
}

function handle(shape: Shape) {
  const wrapped: OcctWasmHandle = shape.wrapped;
  if (!validHandle(wrapped.id)) {
    throw new Error("Invalid OCCT shape");
  }
  return wrapped.id;
}

function ascii(name: string) {
  return name.replace(/[^ -~]/g, "_").slice(0, 100);
}

function decorate(doc: XCAFDocument, label: LabelTag, part: Part) {
  const proto = doc.getReferredLabel(label) ?? label;
  doc.setName(label, ascii(part.name));
  doc.setName(proto, ascii(part.name));
  if (part.color) {
    doc.setColor(proto, part.color);
  }
  if (part.children) {
    const labels = doc.getChildren(proto);
    for (const [i, child] of part.children.entries()) {
      decorate(doc, labels[i] ?? missingLabel(child), child);
    }
  }
}

function missingLabel(child: Part): never {
  throw new Error(`Missing XCAF label for ${child.name}`);
}

function stepText(kernel: OcctKernel, root: Part) {
  const doc = kernel.createXCAFDocument();
  try {
    const label = doc.addShape(handle(root.shape), {
      name: ascii(root.name),
      assembly: Boolean(root.children),
    });
    decorate(doc, label, root);
    return doc.exportSTEP();
  } finally {
    doc.close();
  }
}

interface Measurements {
  solidCount: number;
  volumeMm3: number;
  bboxMm: BBox3D;
}

function measure(shape: Shape): Measurements {
  const solids = cad.getSolids(shape);
  let volumeMm3 = 0;
  for (const solid of solids) {
    volumeMm3 += cad.unwrap(cad.measureVolume(solid));
  }
  const b = cad.getBounds(shape);
  return {
    solidCount: solids.length,
    volumeMm3,
    bboxMm: { minX: b.xMin, minY: b.yMin, minZ: b.zMin, maxX: b.xMax, maxY: b.yMax, maxZ: b.zMax },
  };
}

async function verify(text: string, source: Measurements) {
  try {
    using imported = cad.unwrap(await cad.importSTEP(new Blob([text])));
    const result = measure(imported);
    const axes: (keyof BBox3D)[] = ["minX", "minY", "minZ", "maxX", "maxY", "maxZ"];
    const ok =
      source.solidCount === result.solidCount &&
      Math.abs(source.volumeMm3 - result.volumeMm3) <= source.volumeMm3 * 0.001 &&
      axes.every((axis) => Math.abs(source.bboxMm[axis] - result.bboxMm[axis]) <= 0.01);
    return ok
      ? { roundtripOk: true }
      : {
          roundtripOk: false,
          roundtripError: `STEP re-import mismatch: ${JSON.stringify(result)}`,
        };
  } catch (error) {
    return { roundtripOk: false, roundtripError: String(error) };
  }
}

async function buildStep(doc: BoardDocument, options: StepExportOptions, readModel?: ModelReader) {
  const { kernel } = await initOcctKernel();
  using scope = new cad.DisposalScope();
  const { root, placeholders, warnings } = await assemblyTree(doc, options, scope, readModel);
  const source = measure(root.shape);
  const text = stepText(kernel, root);
  return { text, source, placeholders, warnings };
}

export async function exportBoardStep(
  doc: BoardDocument,
  options: StepExportOptions,
  readModel?: ModelReader,
  flag: "w" | "wx" = "w",
): Promise<StepExportReport> {
  const { text, source, placeholders, warnings } = await buildStep(doc, options, readModel);
  const check = await verify(text, source);
  const output = options.outputPath;
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, text, { flag });
  return {
    path: output,
    mode: options.mode,
    bytes: Buffer.byteLength(text),
    ...source,
    ...check,
    completeFit: check.roundtripOk && placeholders.length === 0,
    placeholders,
    omittedDnp: doc.components.filter((c) => c.dnp).map((c) => c.ref),
    warnings,
  };
}

async function buildMeshes(doc: BoardDocument, outDir: string) {
  await initOcctKernel();
  using scope = new cad.DisposalScope();
  const { root } = await assemblyTree(
    doc,
    { mode: "detailed-assembly", outputPath: outDir },
    scope,
  );
  const options = { binary: true, tolerance: 0.01, angularTolerance: 0.2 };
  const stl = cad.unwrap(cad.exportSTL(root.shape, options));
  const glb = cad.exportGlb(cad.mesh(root.shape, options));
  return { glb, stl };
}

export async function exportBoardGlbAndStl(doc: BoardDocument, outDir: string) {
  const { glb, stl } = await buildMeshes(doc, outDir);
  const glbPath = path.join(outDir, "board.glb");
  const stlPath = path.join(outDir, "board.stl");
  await mkdir(outDir, { recursive: true });
  await writeFile(glbPath, new Uint8Array(glb));
  await writeFile(stlPath, new Uint8Array(await stl.arrayBuffer()));
  return { glbPath, stlPath };
}
