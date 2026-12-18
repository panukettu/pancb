import { useState } from "react";

import { runDrc } from "../../shared/drc/index.ts";
import { boardPatchSchema, computeProposalDiff } from "../../shared/model/index.ts";
import type { PanDaemonStatus } from "../../types.ts";
import { rpc } from "../rpc.ts";
import { attempt, studio, useStudioStore } from "../store.ts";
import { Choice, Toggle } from "./InspectorPanel.tsx";
import { type FormProps, modelsFor, request, type Request } from "./pan-request.ts";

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
async function copy(form: Request, setText: (s: string) => void) {
  const params = request(form);
  const { prompt, selectedIds, includeDrc, viewportPngBase64 } = params;
  const { doc } = studio;
  const data = rpc
    ? await rpc.request.buildClipboardPrompt({ prompt, selectedIds, includeDrc })
    : {
        prompt,
        selectedIds,
        board: doc,
        drc: includeDrc ? runDrc(doc) : undefined,
        response: { baseRevision: doc.revision, ops: [] },
      };
  const text = JSON.stringify({ ...data, viewportPngBase64 }, null, 2);
  setText(text);
  await navigator.clipboard.writeText(text);
}
async function paste(input: string) {
  const text = input.trim() || (await navigator.clipboard.readText());
  if (rpc) {
    const result = await rpc.request.parseProposalJson({ text });
    if (!result.proposal) {
      throw new Error(result.error ?? "Invalid proposal");
    }
    studio.propose(result.proposal);
    return;
  }
  const patch = boardPatchSchema.parse(JSON.parse(text));
  const proposal = computeProposalDiff(studio.doc, patch);
  proposal.drcBefore = runDrc(studio.doc).violations.length;
  proposal.drcAfter = runDrc(proposal.previewDoc).violations.length;
  studio.propose(proposal);
}
interface ClipboardProps {
  form: Request;
  close: () => void;
}
function Clipboard({ form, close }: ClipboardProps) {
  const [text, setText] = useState("");
  const [copied, setCopied] = useState("");
  return (
    <>
      <button type="button" onClick={() => void attempt(async () => copy(form, setCopied))}>
        Copy Request JSON
      </button>
      {copied && (
        <label>
          Request JSON
          <textarea readOnly value={copied} />
        </label>
      )}
      <label>
        Proposal JSON
        <textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button
        type="button"
        onClick={() =>
          void attempt(async () => {
            await paste(text);
            if (studio.getState().pendingProposal) {
              close();
            }
          })
        }
      >
        Paste Proposal JSON
      </button>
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
interface SettingsProps extends FormProps, ConnectionProps {
  writable: boolean;
  close: () => void;
}
export function PanSettings({ form, change, status, refresh, close, writable }: SettingsProps) {
  return (
    <div className="pan-settings">
      <Connection status={status} refresh={refresh} />
      <Models form={form} change={change} status={status} />
      {form.mode !== "ask" && writable && (
        <div className="pan-access">
          <Toggle
            label="Workspace write access · this turn"
            value={form.mode === "cli-loop"}
            change={(write) => change({ mode: write ? "cli-loop" : "proposal" })}
          />
        </div>
      )}
      <h3>Context</h3>
      <Context form={form} change={change} />
      <details>
        <summary>Clipboard</summary>
        <Clipboard form={form} close={close} />
      </details>
    </div>
  );
}
