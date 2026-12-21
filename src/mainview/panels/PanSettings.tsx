import type { PanDaemonStatus } from "../../types.ts";
import { rpc } from "../rpc.ts";
import { useStudioStore } from "../store.ts";
import { Choice, Toggle } from "./InspectorPanel.tsx";
import { type FormProps, modelsFor } from "./pan-request.ts";

interface ModelProps extends FormProps {
  status: PanDaemonStatus;
}
function Models({ form, change, status }: ModelProps) {
  const models = modelsFor(status, form.profile);
  const efforts = models.find((item) => item.name === form.model)?.efforts ?? [];
  return (
    <>
      <Choice
        label="Profile"
        value={form.profile}
        options={["", ...status.profiles]}
        names={["Choose provider", ...status.profiles]}
        change={(profile) => change({ profile })}
      />
      <div className="pair">
        <label>
          Model
          <select
            disabled={!models.length}
            value={form.model ?? ""}
            onChange={(e) => change({ model: e.target.value || undefined, effort: undefined })}
          >
            <option value="">Profile default</option>
            {models.map(({ name, label }) => (
              <option key={name} value={name}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Effort form={form} change={change} efforts={efforts} />
      </div>
    </>
  );
}
interface EffortProps extends FormProps {
  efforts: string[];
}
function Effort({ form, change, efforts }: EffortProps) {
  return (
    <label>
      Effort
      <select
        disabled={!efforts.length}
        value={form.effort ?? ""}
        onChange={(e) => change({ effort: e.target.value || undefined })}
      >
        <option value="">Model default</option>
        {efforts.map((level) => (
          <option key={level} value={level}>
            {level}
          </option>
        ))}
      </select>
    </label>
  );
}
function Context({ form, change }: FormProps) {
  const board = useStudioStore((s) => s.viewMode !== "schematic");
  return (
    <>
      <div className="row">
        <Toggle
          label="Selection"
          value={form.selection}
          change={(selection) => change({ selection })}
        />
        <Toggle
          label="DRC"
          value={form.includeDrc}
          change={(includeDrc) => change({ includeDrc })}
        />
        {board && (
          <Toggle
            label="Viewport PNG"
            value={form.viewport}
            change={(viewport) => change({ viewport })}
          />
        )}
      </div>
      <div className="row">
        {["Check DFM", "Add 41-tick dial", "Fix DRC"].map((prompt) => (
          <button type="button" key={prompt} onClick={() => change({ prompt })}>
            {prompt}
          </button>
        ))}
      </div>
    </>
  );
}
interface ConnectionProps {
  status: PanDaemonStatus;
  refresh: (start: boolean) => void;
}
function Connection({ status, refresh }: ConnectionProps) {
  return (
    <>
      <div className="row">
        <strong>{status.connected ? "Connected" : "Offline"}</strong>
        {!status.connected && (
          <button
            disabled={!rpc}
            type="button"
            title="Start pan serve"
            onClick={() => refresh(true)}
          >
            Connect
          </button>
        )}
        <button type="button" disabled={!rpc} onClick={() => refresh(false)}>
          Refresh
        </button>
      </div>
      {status.error && <p role="alert">{status.error}</p>}
    </>
  );
}
type SettingsProps = FormProps & ConnectionProps;
export function PanSettings({ form, change, status, refresh }: SettingsProps) {
  return (
    <div className="pan-settings">
      <Connection status={status} refresh={refresh} />
      <Models form={form} change={change} status={status} />
      <h3>Context</h3>
      <Context form={form} change={change} />
    </div>
  );
}
