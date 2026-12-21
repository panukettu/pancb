import { useMemo, useState } from "react";

import { runDrc } from "../../shared/drc/index.ts";
import { buildFabPackage, inspectFabZip } from "../../shared/export/index.ts";
import type { ExportFabRequest } from "../../shared/rpc.ts";
import type { BoardDocument, StepExportMode, StepExportReport } from "../../types.ts";
import { GerberInspectorCanvas } from "../canvas2d/GerberInspectorCanvas.tsx";
import { rpc } from "../rpc.ts";
import { attempt, message, studio, useStudioStore } from "../store.ts";
import { Choice, Toggle } from "./InspectorPanel.tsx";
import { exportZip } from "./write-fab.ts";

function previewPackage(doc: BoardDocument, options: ExportFabRequest) {
  const { errors, unroutedCount } = runDrc(doc);
  return buildFabPackage(doc, {
    ...options,
    drcErrors: errors || unroutedCount,
    allowDrcOverride: true,
  });
}
function inspect(doc: BoardDocument, options: ExportFabRequest) {
  try {
    const pkg = previewPackage(doc, options);
    return inspectFabZip(pkg.zipBytes);
  } catch (error) {
    return message(error);
  }
}
export function GerberView() {
  const {
    project: { document: doc },
    fab,
  } = useStudioStore();
  const result = useMemo(() => inspect(doc, fab), [doc, fab]);
  if (typeof result === "string") {
    return <p role="alert">{result}</p>;
  }
  return <GerberInspectorCanvas doc={doc} inspection={result} />;
}
interface ReportProps {
  report: StepExportReport;
}
function StepReport({ report: r }: ReportProps) {
  const b = r.bboxMm;
  return (
    <section className="report">
      <strong className={r.completeFit ? "" : "warning"}>
        {r.completeFit ? "Complete fit" : "Incomplete fit"}
      </strong>
      <p>
        {r.solidCount} solids · {r.volumeMm3.toFixed(2)} mm³
      </p>
      <p>
        Bounds [{b.minX}, {b.minY}, {b.minZ}] → [{b.maxX}, {b.maxY}, {b.maxZ}] mm
      </p>
      <p>Round trip {r.roundtripOk ? "passed" : (r.roundtripError ?? "failed")}</p>
      {r.placeholders.length > 0 && (
        <p className="warning">Placeholders · {r.placeholders.join(", ")}</p>
      )}
      <p>{r.warnings.join(" · ")}</p>
      <output>{r.path}</output>
    </section>
  );
}
const modes: StepExportMode[] = ["board-only", "enclosure-fit", "detailed-assembly"];
async function writeStep(mode: StepExportMode, setReport: (r: StepExportReport) => void) {
  if (!rpc) {
    throw new Error("STEP export requires the desktop kernel");
  }
  await studio.flush();
  const { showCutoutTools } = studio.getState();
  setReport(await rpc.request.exportStep({ mode, includeCutoutTools: showCutoutTools }));
}
function Step() {
  const { showCutoutTools } = useStudioStore();
  const [mode, setMode] = useState<StepExportMode>("enclosure-fit");
  const [report, setReport] = useState<StepExportReport>();
  return (
    <>
      <h3 id="step">STEP AP214 / 3D</h3>
      <Choice label="Mode" value={mode} options={modes} change={setMode} />
      <Toggle
        label="Cutout_Tools"
        value={showCutoutTools}
        change={(v) => studio.update({ showCutoutTools: v })}
      />
      <button
        type="button"
        className="key primary"
        onClick={() => void attempt(async () => writeStep(mode, setReport))}
      >
        Export STEP
      </button>
      {report && <StepReport report={report} />}
    </>
  );
}
function gate({ drc, liveDraft, pendingProposal }: ReturnType<typeof studio.getState>) {
  if (pendingProposal) {
    return "Awaiting Pan review";
  }
  if (liveDraft) {
    return "Pan draft in progress";
  }
  if (!drc) {
    return "Awaiting current DRC";
  }
  if (drc.errors || drc.unroutedCount) {
    return `Blocked · ${drc.errors} errors · ${drc.unroutedCount} unrouted`;
  }
  return "";
}
async function writeFab(setReport: (text: string) => void, target?: ExportFabRequest["target"]) {
  const state = studio.getState();
  const blocked = gate(state);
  if (blocked) {
    throw new Error(blocked);
  }
  setReport("");
  const fab = target ? { ...state.fab, target } : state.fab;
  setReport(await exportZip(fab));
}
interface QuickZipsProps {
  setReport: (text: string) => void;
}
export function QuickZips({ setReport }: QuickZipsProps) {
  const reason = gate(useStudioStore());
  return (
    <fieldset className="pair" disabled={Boolean(reason)} title={reason}>
      <button type="button" onClick={() => void attempt(async () => writeFab(setReport, "jlcpcb"))}>
        JLCPCB ZIP
      </button>
      <button type="button" onClick={() => void attempt(async () => writeFab(setReport, "pcbway"))}>
        PCBWay ZIP
      </button>
    </fieldset>
  );
}
function Options() {
  const { fab } = useStudioStore();
  const change = (patch: Partial<ExportFabRequest>) => studio.update({ fab: { ...fab, ...patch } });
  return (
    <>
      <Choice
        label="Target"
        value={fab.target}
        options={["jlcpcb", "pcbway", "generic"] as const}
        names={["JLCPCB", "PCBWay", "Generic"]}
        change={(target) => change({ target })}
      />
      <Toggle
        label=".kicad_pcb"
        value={Boolean(fab.includeKicadPcb)}
        change={(includeKicadPcb) => change({ includeKicadPcb })}
      />
      <Toggle
        label="IPC-D-356"
        value={Boolean(fab.includeIpc356)}
        change={(includeIpc356) => change({ includeIpc356 })}
      />
    </>
  );
}
export function ExportPanel() {
  const [report, setReport] = useState("");
  const state = useStudioStore();
  const blocked = gate(state);
  return (
    <div className="export-controls">
      <Step key={state.project.document.revision} />
      <h3 id="fab">Fabrication</h3>
      {blocked && <output className="warning">{blocked}</output>}
      <Options />
      <button
        type="button"
        className="primary"
        disabled={Boolean(blocked)}
        onClick={() => void attempt(async () => writeFab(setReport))}
      >
        Export ZIP
      </button>
      <output>{report}</output>
    </div>
  );
}
