import { zipSync, strToU8 } from "fflate";

import type { BoardDocument, FabExportArtifact, FabExportReport, FabTarget } from "../../types.ts";
import { emitBomCpl } from "./bom-cpl.ts";
import { emitExcellonFiles } from "./excellon.ts";
import { boardName, emitGerberLayers, type GerberOptions } from "./gerber.ts";
import { emitIpc356 } from "./ipc356.ts";
import { emitKicadPcb } from "./kicad-pcb.ts";

export interface FabOptions extends GerberOptions {
  target: FabTarget;
  outputDir?: string;
  drcErrors: number;
  allowDrcOverride?: boolean;
  includeKicadPcb?: boolean;
  includeIpc356?: boolean;
}

export interface FabPackage {
  zipBytes: Uint8Array;
  files: Record<string, Uint8Array>;
  report: FabExportReport;
}

function add(pkg: FabPackage, filename: string, kind: FabExportArtifact["kind"], text: string) {
  const data = strToU8(text);
  pkg.files[filename] = data;
  pkg.report.artifacts.push({ filename, kind, bytes: data.length });
}

function reportFor(doc: BoardDocument, opts: FabOptions): FabExportReport {
  const { target, drcErrors, outputDir = "" } = opts;
  const prefix = outputDir ? `${outputDir.replace(/\/$/, "")}/` : "";
  const zipPath = `${prefix}${boardName(doc)}-${target}.zip`;
  const warnings = drcErrors ? [`DRC override: ${drcErrors} errors`] : [];
  const { profileId } = doc.rules;
  const { layers } = doc.stackup;
  if (target !== "generic" && !profileId.startsWith(`${target}-${layers}l-`)) {
    warnings.push(`DRC used ${profileId} for a ${target} ${layers}-layer export`);
  }
  return {
    target,
    drcErrors,
    outputDir,
    zipPath,
    warnings,
    artifacts: [],
    drcBlocked: false,
    bomRows: 0,
    cplRows: 0,
    excludedDnp: doc.components.filter((c) => c.dnp).map((c) => c.ref),
  };
}

function assembly(pkg: FabPackage, doc: BoardDocument, target: FabTarget) {
  const data = emitBomCpl(doc, target);
  pkg.report.bomRows = data.bomRows;
  pkg.report.cplRows = data.cplRows;
  add(pkg, `bom-${target}.csv`, "bom", data.bom);
  add(pkg, `cpl-${target}.csv`, "cpl", data.cpl);
  if (target === "pcbway") {
    add(pkg, "tht-pcbway.csv", "notes", data.notes);
  }
}

function fabrication(pkg: FabPackage, doc: BoardDocument, opts: FabOptions) {
  const base = boardName(doc);
  for (const [name, text] of Object.entries(emitGerberLayers(doc, opts))) {
    add(pkg, name, "gerber", text);
  }
  const { pth, npth } = emitExcellonFiles(doc);
  add(pkg, `${base}-PTH.drl`, "drill", pth);
  add(pkg, `${base}-NPTH.drl`, "drill", npth);
  if (opts.includeKicadPcb) {
    add(pkg, `${base}.kicad_pcb`, "kicad", emitKicadPcb(doc));
  }
  if (opts.includeIpc356) {
    add(pkg, `${base}.ipc`, "ipc356", emitIpc356(doc));
  }
}

export function buildFabPackage(doc: BoardDocument, options: FabOptions): FabPackage {
  const { drcErrors, target } = options;
  if (drcErrors > 0 && !options.allowDrcOverride) {
    throw new Error(`DRC blocked export: ${drcErrors} errors`);
  }
  const report = reportFor(doc, options);
  const pkg: FabPackage = { report, files: {}, zipBytes: new Uint8Array() };
  if (target !== "generic") {
    assembly(pkg, doc, target);
  }

  fabrication(pkg, doc, options);
  pkg.zipBytes = zipSync(pkg.files, { mtime: new Date(2000, 0, 1) });
  report.artifacts.push({
    filename: `${boardName(doc)}-${target}.zip`,
    kind: "zip",
    bytes: pkg.zipBytes.length,
  });
  return pkg;
}
