import { useState } from "react";

import { FAB_PROFILES } from "../../shared/drc/index.ts";
import type { DrcReport, DrcViolation } from "../../types.ts";
import { ExportPanel, QuickZips } from "../panels/ExportPanel.tsx";
import { Choice } from "../panels/InspectorPanel.tsx";
import { rpc } from "../rpc.ts";
import { attempt, checkDrc, studio, useStudioStore } from "../store.ts";
import { Sheet } from "./Sheet.tsx";

const FAB_PROFILE_IDS = Object.values(FAB_PROFILES).map((p) => p.profileId);

interface ViolationsProps {
  drc: DrcReport;
}
function focus(v: DrcViolation) {
  studio.update({ selection: v.itemIds, focus: { x: v.x, y: v.y } });
}
function Violations({ drc }: ViolationsProps) {
  const selection = useStudioStore((s) => s.selection);
  const point = useStudioStore((s) => s.focus);
  return (
    <div className="violations">
      {drc.violations.map((v, i) => (
        <button
          type="button"
          key={`${v.id}-${i}`}
          className="violation"
          aria-current={
            point?.x === v.x &&
            point.y === v.y &&
            selection.length === v.itemIds.length &&
            selection.every((id, j) => id === v.itemIds[j])
          }
          onClick={() => focus(v)}
        >
          <strong className={v.severity}>{v.code}</strong>
          <small>
            {v.x.toFixed(2)}, {v.y.toFixed(2)} mm
          </small>
          <span>{v.message}</span>
        </button>
      ))}
    </div>
  );
}
function Preflight() {
  const drc = useStudioStore((s) => s.drc);
  const fail = drc && (drc.errors > 0 || drc.unroutedCount > 0);
  const status = fail ? "Fail" : "Pass";
  return (
    <div className="preflight" role="status">
      <h3>Preflight</h3>
      <strong data-state={drc && status}>DRC {drc ? status : "Pending"}</strong>
    </div>
  );
}
function Drc() {
  const drc = useStudioStore((s) => s.drc);
  const profileId = useStudioStore((s) => s.project.document.rules.profileId);
  return (
    <>
      <div className="row drc-profile">
        <Choice
          label="Profile"
          value={profileId}
          options={FAB_PROFILE_IDS}
          change={studio.profile}
        />
        <button type="button" className="key" onClick={checkDrc}>
          Run DRC
        </button>
      </div>
      {drc && (
        <div className="stats">
          <span>
            <b className={drc.errors ? "error" : "ok"}>{drc.errors}</b>Errors
          </span>
          <span>
            <b className="warning">{drc.warnings}</b>Warnings
          </span>
          <span>
            <b>{drc.unroutedCount}</b>Unrouted
          </span>
        </div>
      )}
      {drc && <Violations drc={drc} />}
    </>
  );
}
async function writeStep() {
  if (!rpc) {
    throw new Error("STEP export requires the desktop kernel");
  }
  await studio.flush();
  studio.update({ showCutoutTools: true });
  const report = await rpc.request.exportStep({ mode: "enclosure-fit", includeCutoutTools: true });
  return report.path;
}
function Exports() {
  const [result, setResult] = useState("");
  const exportStep = async () => {
    setResult(await writeStep());
  };
  return (
    <div className="fab-actions">
      <button type="button" className="key primary" onClick={() => void attempt(exportStep)}>
        Export STEP (Shapr3D)<small>Enclosure Fit + Cutout Tools</small>
      </button>
      <QuickZips setReport={setResult} />
      <output>{result}</output>
      <button type="button" className="key" onClick={() => studio.setView("gerber")}>
        Gerber Self-Inspector
      </button>
    </div>
  );
}
export function FabDock() {
  const isExport = useStudioStore((s) => s.activePanel === "export");
  return (
    <Sheet title="Manufacturing">
      <Preflight />
      <Drc />
      <h3>Export</h3>
      <Exports />
      <details open={isExport}>
        <summary>All export options</summary>
        <ExportPanel />
      </details>
    </Sheet>
  );
}
