import { runDrc } from "../../shared/drc/index.ts";
import { buildFabPackage } from "../../shared/export/index.ts";
import type { ExportFabRequest } from "../../shared/rpc.ts";
import type { BoardDocument } from "../../types.ts";
import { rpc } from "../rpc.ts";
import { download, studio } from "../store.ts";

function checkBoard(doc: BoardDocument) {
  const { project, pendingProposal, reviewBase } = studio.getState();
  if (project.document !== doc || project.agentLocked || pendingProposal || reviewBase) {
    throw new Error("Check the current board before exporting");
  }
}

async function nativeZip(doc: BoardDocument, fab: ExportFabRequest) {
  const report = await rpc?.request.exportFab(fab);
  checkBoard(doc);
  if (report?.drcBlocked || report?.drcErrors) {
    throw new Error("DRC blocked export");
  }
  if (!report?.zipPath) {
    throw new Error("Export cancelled");
  }
  return [report.zipPath, ...report.warnings].join(" · ");
}

export async function exportZip(options: ExportFabRequest) {
  const { doc } = studio;
  await studio.flush();
  checkBoard(doc);
  const { errors, unroutedCount } = runDrc(doc);
  if (errors || unroutedCount) {
    throw new Error("DRC blocked export");
  }

  const result = rpc ? await nativeZip(doc, options) : browserZip(doc, options);
  studio.update({ fab: options });
  return result;
}

function browserZip(doc: BoardDocument, options: ExportFabRequest) {
  const pkg = buildFabPackage(doc, { ...options, drcErrors: 0 });
  download(pkg.report.zipPath, new Uint8Array(pkg.zipBytes));
  return ["Download requested", pkg.report.zipPath, ...pkg.report.warnings].join(" · ");
}
