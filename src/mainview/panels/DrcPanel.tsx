import { FAB_PROFILES } from "../../shared/drc/index.ts";
import type { DrcViolation } from "../../types.ts";
import { checkDrc, studio, useStudioStore } from "../store.ts";
import { Choice } from "./InspectorPanel.tsx";

function focus(v: DrcViolation) {
  studio.update({
    viewMode: "2d",
    activeTool: "select",
    selection: v.itemIds,
    focus: { x: v.x, y: v.y },
    singleLayerFocus: false,
  });
}
interface ViolationProps {
  violation: DrcViolation;
}
function Violation({ violation: v }: ViolationProps) {
  return (
    <button type="button" className="violation" onClick={() => focus(v)}>
      <strong className={v.severity}>{v.code}</strong>
      <small>
        {v.x.toFixed(2)}, {v.y.toFixed(2)} mm
      </small>
      <span>{v.message}</span>
    </button>
  );
}
export function DrcPanel() {
  const {
    drc,
    project: {
      document: { rules },
    },
  } = useStudioStore();
  return (
    <>
      <Choice
        label="Profile"
        value={rules.profileId}
        options={Object.values(FAB_PROFILES).map((p) => p.profileId)}
        change={studio.profile}
      />
      <div className="row">
        <strong className="warning">{rules.qualified}</strong>
        {rules.effectiveDate}
      </div>
      <button className="primary" type="button" onClick={checkDrc}>
        Run DRC
      </button>
      <Counters />
      {drc?.violations.map((v, i) => (
        <Violation key={`${v.id}-${i}`} violation={v} />
      ))}
    </>
  );
}

function Counters() {
  const { drc } = useStudioStore();
  return (
    <>
      {drc && (
        <div className="stats">
          <span>
            <b className="error">{drc.errors}</b>Errors
          </span>
          <span>
            <b className="warning">{drc.warnings}</b>Warnings
          </span>
          <span>
            <b>{drc.unroutedCount}</b>Unrouted
          </span>
        </div>
      )}
    </>
  );
}
