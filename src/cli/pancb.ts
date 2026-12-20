#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import paths from "node:path";
import { parseArgs } from "node:util";

import { sendCliSocketRequest, type CliRequest } from "../bun/cli-server.ts";
import {
  BoardConflictError,
  createProject,
  loadProject,
  modelReader,
  safeProjectPath,
  saveBoardAtomic,
} from "../bun/project.ts";
import { exportBoardStep, renderBoardPng } from "../kernel/index.ts";
import { runDrc } from "../shared/drc/index.ts";
import { buildFabPackage, emitDxf, emitKicadPcb, emitSvg } from "../shared/export/index.ts";
import {
  applyBoardPatch,
  boardItems,
  boardPatchSchema,
  contourBBox,
  createDialReferenceBoard,
  createEmptyBoard,
  createEsp32ReferenceBoard,
  STARTER_TEMPLATES,
  type PatchOptions,
} from "../shared/model/index.ts";
import { computeConnectivity, exportSpecctraDsn } from "../shared/routing/index.ts";
import type { BoardDocument, FabTarget, PatchErrorCode, StepExportMode } from "../types.ts";
import { runBoardScript } from "./sdk.ts";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: Record<string, string | undefined>;
}

interface CommandResult {
  code: number;
  output: unknown;
  text?: string;
}

type View = "top" | "bottom" | "3d";

export type PatchReport =
  | { ok: true; revision: number; appliedOps: number; drcErrors: number; unroutedCount: number }
  | { ok: false; code: PatchErrorCode; error: string };

const OPTIONS = {
  socket: { type: "string" },
  template: { type: "string" },
  name: { type: "string" },
  selection: { type: "string" },
  json: { type: "boolean" },
  top: { type: "boolean" },
  bottom: { type: "boolean" },
  "3d": { type: "boolean" },
  backlight: { type: "boolean" },
  width: { type: "string" },
  height: { type: "string" },
  png: { type: "string" },
  out: { type: "string" },
  mode: { type: "string" },
  "cutout-tools": { type: "boolean" },
  "allow-drc-override": { type: "boolean" },
} as const;

const TEMPLATES: Record<string, () => BoardDocument> = {
  empty: () => createEmptyBoard(),
  dial: createDialReferenceBoard,
  esp32: createEsp32ReferenceBoard,
  ...Object.fromEntries(STARTER_TEMPLATES.map(({ id, create }) => [id, create])),
};

const USAGE = `usage: pancb <command> [args] [--socket <path>]
  init <dir> [--template ${Object.keys(TEMPLATES).join("|")}] [--name <name>]
  inspect [projectDir] [--selection id1,id2] [--json]
  patch <ops.json> [projectDir]
  script <file.ts> [projectDir]
  check [projectDir] | drc [projectDir]
  render [projectDir] [--top] [--bottom] [--3d] [--backlight] [--width N] [--height N] --png <out.png>
  export <step|gerber|jlc|pcbway|dsn|dxf|svg|kicad> [projectDir] [--out <path>]
         [--mode board-only|enclosure-fit|detailed-assembly] [--cutout-tools] [--allow-drc-override]
`;

const STEP_MODES: StepExportMode[] = ["board-only", "enclosure-fit", "detailed-assembly"];
const FAB_TARGETS: Record<string, FabTarget> = {
  gerber: "generic",
  jlc: "jlcpcb",
  pcbway: "pcbway",
};
const TEXT_EXPORTS: Record<string, { ext: string; emit: (doc: BoardDocument) => string }> = {
  dsn: { ext: "dsn", emit: exportSpecctraDsn },
  dxf: { ext: "dxf", emit: emitDxf },
  svg: { ext: "svg", emit: emitSvg },
  kicad: { ext: "kicad_pcb", emit: emitKicadPcb },
};
const LIVE_COMMANDS = new Set(["inspect", "drc", "patch"]);

function parse(argv: string[]) {
  return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
}

type Parsed = ReturnType<typeof parse>;

interface Context {
  command: string;
  args: string[];
  values: Parsed["values"];
  io: CliIo;
}

function context(argv: string[], io: CliIo): Context {
  const { values, positionals } = parse(argv);
  const [command = "", ...args] = positionals;
  return { command, args, values, io };
}

function cwdPath(ctx: Context, path: string) {
  return paths.resolve(ctx.io.cwd, path);
}

function required(value: string | undefined, label: string) {
  if (!value) {
    throw new Error(`Missing ${label}`);
  }
  return value;
}

function projectDir(ctx: Context, index: number) {
  return cwdPath(ctx, ctx.args[index] ?? ".");
}

function openBoard(dir: string) {
  const loaded = loadProject(dir);
  if ("unsupportedLayout" in loaded) {
    throw new Error(`Unsupported board layout: ${loaded.readOnlyReason}`);
  }
  return loaded;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeOutput(path: string, data: string | Uint8Array) {
  mkdirSync(paths.dirname(path), { recursive: true });
  writeFileSync(path, data);
  return { path, bytes: typeof data === "string" ? Buffer.byteLength(data) : data.length };
}

function fileStem(doc: BoardDocument) {
  return (
    doc.meta.name
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-|-$/gu, "") || "board"
  );
}

function exitCodeOf(value: unknown) {
  if (typeof value !== "object" || value === null) {
    return 0;
  }
  const failed = "ok" in value && value.ok === false;
  const errors = "errors" in value && typeof value.errors === "number" ? value.errors : 0;
  return failed || errors > 0 ? 1 : 0;
}

function boardSummary(doc: BoardDocument) {
  const bbox = contourBBox(doc.board.outline);
  return {
    widthMm: bbox.maxX - bbox.minX,
    heightMm: bbox.maxY - bbox.minY,
    bbox,
    cutouts: doc.board.cutouts.length,
    slots: doc.board.slots.length,
    mountingHoles: doc.board.mountingHoles.length,
    panelFeatures: doc.board.panelFeatures.length,
  };
}

function netSummary(doc: BoardDocument) {
  return doc.nets.map(({ id, name, netClass }) => ({
    id,
    name,
    netClass,
    pins: doc.components.flatMap((c) =>
      Object.entries(c.pinNets)
        .filter(([, net]) => net === id)
        .map(([pad]) => `${c.ref}.${pad}`),
    ),
  }));
}

function componentSummary(doc: BoardDocument) {
  return doc.components.map(({ id, ref, value, footprintId, x, y, rotDeg, side, dnp }) => ({
    id,
    ref,
    value,
    footprintId,
    x,
    y,
    rotDeg,
    side,
    dnp,
  }));
}

function artSummary(doc: BoardDocument) {
  return doc.art.map(({ id, name, finishRecipe, side, geometry, anchorComponentId }) => ({
    id,
    name,
    kind: geometry.kind,
    finishRecipe,
    side,
    anchorComponentId,
  }));
}

/** Compact agent-facing board summary; `selection` IDs are expanded to their full objects. */
export function inspectBoard(doc: BoardDocument, selection: string[] = []) {
  const connectivity = computeConnectivity(doc);
  const drc = runDrc(doc);
  const picked = new Set(selection);
  return {
    ok: true,
    schemaVersion: doc.schemaVersion,
    revision: doc.revision,
    meta: doc.meta,
    stackup: doc.stackup,
    board: boardSummary(doc),
    nets: netSummary(doc),
    components: componentSummary(doc),
    footprints: Object.keys(doc.footprints),
    routes: {
      tracks: doc.routes.tracks.length,
      vias: doc.routes.vias.length,
      zones: doc.routes.zones.length,
    },
    art: artSummary(doc),
    airwires: connectivity.airwires,
    unroutedCount: connectivity.unroutedCount,
    drc: { errors: drc.errors, warnings: drc.warnings },
    selected: boardItems(doc).filter((item) => picked.has(item.id)),
  };
}

function inspectText(summary: ReturnType<typeof inspectBoard>) {
  const { meta, board, stackup, routes, drc } = summary;
  return [
    `${meta.name} rev ${summary.revision} · ${board.widthMm.toFixed(2)}×${board.heightMm.toFixed(2)} mm · ${stackup.layers}L ${meta.fabProfileId}`,
    `nets ${summary.nets.length} · components ${summary.components.length} · tracks ${routes.tracks} · vias ${routes.vias} · zones ${routes.zones} · art ${summary.art.length}`,
    `airwires ${summary.unroutedCount} · drc ${drc.errors} errors, ${drc.warnings} warnings`,
    "",
  ].join("\n");
}

/** Validates and applies a BoardPatch, reporting the DRC state of the result. */
export function patchBoard(doc: BoardDocument, input: unknown, options: PatchOptions = {}) {
  const parsed = boardPatchSchema.safeParse(input);
  if (!parsed.success) {
    const report: PatchReport = { ok: false, code: "validation", error: parsed.error.message };
    return { report, document: doc };
  }
  const result = applyBoardPatch(doc, { source: "cli", ...parsed.data }, options);
  if (!result.ok) {
    const report: PatchReport = { ok: false, code: result.code, error: result.error };
    return { report, document: doc };
  }
  const drc = runDrc(result.document);
  const report: PatchReport = {
    ok: true,
    revision: result.document.revision,
    appliedOps: result.summary.appliedOps,
    drcErrors: drc.errors,
    unroutedCount: drc.unroutedCount,
  };
  return { report, document: result.document };
}

function commitPatch(dir: string, input: unknown) {
  const loaded = openBoard(dir);
  const { report, document } = patchBoard(loaded.document, input, { readOnly: loaded.readOnly });
  if (!report.ok) {
    return { report, document };
  }
  try {
    saveBoardAtomic(dir, document, loaded.document.revision);
    return { report, document };
  } catch (error) {
    if (!(error instanceof BoardConflictError)) {
      throw error;
    }
    const stale: PatchReport = { ok: false, code: "stale-revision", error: error.message };
    return { report: stale, document: loaded.document };
  }
}

function init(ctx: Context): CommandResult {
  const dir = cwdPath(ctx, required(ctx.args[0], "project directory"));
  const template = ctx.values.template ?? "empty";
  const create = TEMPLATES[template];
  if (!create) {
    throw new Error(`Unknown template ${template}`);
  }
  const doc = create();
  doc.meta.name = ctx.values.name ?? doc.meta.name;
  createProject(dir, doc);
  return { code: 0, output: { ok: true, projectDir: dir, template, name: doc.meta.name } };
}

function inspect(ctx: Context): CommandResult {
  const { document } = openBoard(projectDir(ctx, 0));
  const selection = ctx.values.selection?.split(",").filter(Boolean) ?? [];
  const summary = inspectBoard(document, selection);
  return { code: 0, output: summary, text: ctx.values.json ? undefined : inspectText(summary) };
}

function patch(ctx: Context): CommandResult {
  const input = readJson(cwdPath(ctx, required(ctx.args[0], "ops.json")));
  const { report } = commitPatch(projectDir(ctx, 1), input);
  return { code: report.ok ? 0 : 1, output: report };
}

async function script(ctx: Context): Promise<CommandResult> {
  const file = cwdPath(ctx, required(ctx.args[0], "script file"));
  const dir = projectDir(ctx, 1);
  const sdk = await runBoardScript(file, openBoard(dir).document);
  const { report, document } = commitPatch(dir, sdk.toPatch());
  const counts = {
    components: document.components.length,
    nets: document.nets.length,
    art: document.art.length,
    footprints: Object.keys(document.footprints).length,
  };
  return { code: report.ok ? 0 : 1, output: { ...report, script: file, ...counts } };
}

function check(ctx: Context): CommandResult {
  const loaded = openBoard(projectDir(ctx, 0));
  const { document } = loaded;
  const drc = runDrc(document);
  const output = {
    ok: drc.errors === 0,
    schemaVersion: document.schemaVersion,
    revision: document.revision,
    readOnly: loaded.readOnly,
    readOnlyReason: loaded.readOnlyReason,
    drcErrors: drc.errors,
    drcWarnings: drc.warnings,
    unroutedCount: drc.unroutedCount,
  };
  return { code: exitCodeOf(output), output };
}

function drc(ctx: Context): CommandResult {
  const report = runDrc(openBoard(projectDir(ctx, 0)).document);
  return { code: exitCodeOf(report), output: report };
}

function positiveInt(value: string | undefined) {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer, got ${value}`);
  }
  return parsed;
}

function views(ctx: Context): View[] {
  const { top, bottom } = ctx.values;
  const picked: View[] = [top && "top", bottom && "bottom", ctx.values["3d"] && "3d"].filter(
    (view): view is View => typeof view === "string",
  );
  return picked.length > 0 ? picked : ["top"];
}

function viewPath(png: string, view: View, count: number) {
  if (count === 1) {
    return png;
  }
  const { dir, name } = paths.parse(png);
  return paths.join(dir, `${name}-${view}.png`);
}

function render(ctx: Context): CommandResult {
  const png = cwdPath(ctx, required(ctx.values.png, "--png <out.png>"));
  const { document } = openBoard(projectDir(ctx, 0));
  const width = positiveInt(ctx.values.width);
  const height = positiveInt(ctx.values.height);
  const backlight = ctx.values.backlight ?? false;
  const selected = views(ctx);
  const files = selected.map((view) => {
    const bytes = renderBoardPng(document, { view, width, height, backlight });
    return { view, ...writeOutput(viewPath(png, view, selected.length), bytes) };
  });
  return { code: 0, output: { ok: true, files } };
}

function isStepMode(value: string): value is StepExportMode {
  return STEP_MODES.some((mode) => mode === value);
}

function exportPath(ctx: Context, dir: string, filename: string) {
  return ctx.values.out
    ? cwdPath(ctx, ctx.values.out)
    : safeProjectPath(dir, paths.join("exports", filename));
}

async function exportStep(ctx: Context, doc: BoardDocument, dir: string): Promise<CommandResult> {
  const mode = ctx.values.mode ?? "board-only";
  if (!isStepMode(mode)) {
    throw new Error(`Unknown STEP mode ${mode}`);
  }
  const report = await exportBoardStep(
    doc,
    {
      mode,
      includeCutoutTools: ctx.values["cutout-tools"] ?? false,
      outputPath: exportPath(ctx, dir, `${fileStem(doc)}.step`),
      projectDir: dir,
    },
    modelReader(dir),
  );
  return { code: report.roundtripOk ? 0 : 1, output: report };
}

function exportFab(ctx: Context, doc: BoardDocument, dir: string, target: FabTarget) {
  const pkg = buildFabPackage(doc, {
    target,
    drcErrors: runDrc(doc).errors,
    allowDrcOverride: ctx.values["allow-drc-override"] ?? false,
  });
  const zip = writeOutput(exportPath(ctx, dir, `${fileStem(doc)}-${target}.zip`), pkg.zipBytes);
  return { code: 0, output: { ok: true, ...pkg.report, zipPath: zip.path } };
}

function exportText(ctx: Context, doc: BoardDocument, dir: string, format: string) {
  const text = TEXT_EXPORTS[format];
  if (!text) {
    throw new Error(`Unknown export format ${format}`);
  }
  const file = writeOutput(exportPath(ctx, dir, `${fileStem(doc)}.${text.ext}`), text.emit(doc));
  return { code: 0, output: { ok: true, format, ...file } };
}

async function exportCommand(ctx: Context): Promise<CommandResult> {
  const format = required(ctx.args[0], "export format");
  const dir = projectDir(ctx, 1);
  const { document } = openBoard(dir);
  const target = FAB_TARGETS[format];
  if (format === "step") {
    return exportStep(ctx, document, dir);
  }
  return target ? exportFab(ctx, document, dir, target) : exportText(ctx, document, dir, format);
}

const COMMANDS: Record<string, (ctx: Context) => CommandResult | Promise<CommandResult>> = {
  init,
  inspect,
  patch,
  script,
  check,
  drc,
  render,
  export: exportCommand,
};

function liveRequest(ctx: Context): CliRequest {
  if (ctx.command !== "patch") {
    return { command: ctx.command === "drc" ? "drc" : "inspect" };
  }
  const input = readJson(cwdPath(ctx, required(ctx.args[0], "ops.json")));
  return { command: "patch", patch: boardPatchSchema.parse(input) };
}

async function live(ctx: Context, socket: string): Promise<CommandResult> {
  const output = await sendCliSocketRequest(socket, liveRequest(ctx));
  return { code: exitCodeOf(output), output };
}

async function dispatch(ctx: Context): Promise<CommandResult> {
  const socket = ctx.values.socket ?? ctx.io.env["PANCB_SOCKET"];
  if (socket && LIVE_COMMANDS.has(ctx.command)) {
    return live(ctx, cwdPath(ctx, socket));
  }
  const command = COMMANDS[ctx.command];
  if (!command) {
    ctx.io.stderr(USAGE);
    throw new Error(`Unknown command ${ctx.command || "(none)"}`);
  }
  return command(ctx);
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function processIo(): CliIo {
  return {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    cwd: process.cwd(),
    env: process.env,
  };
}

/** Runs one CLI command, writing JSON (or inspect text) to stdout, and resolves to the exit code. */
export async function runCli(argv: string[], io: CliIo = processIo()): Promise<number> {
  try {
    const result = await dispatch(context(argv, io));
    io.stdout(result.text ?? `${JSON.stringify(result.output, null, 2)}\n`);
    return result.code;
  } catch (error) {
    io.stderr(`${JSON.stringify({ ok: false, error: message(error) })}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2));
}
