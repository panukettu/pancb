import { useState } from "react";

import {
  addEditorPad,
  createCustomFootprint,
  importKicadMod,
  markFootprintVerified,
  recomputeCourtyard,
  removeEditorPad,
  updateEditorPad,
  validateFootprint,
  type EditorPadInput,
  type ParamSpec,
  type ParamValue,
} from "../../shared/footprints/index.ts";
import { availableParams, searchCatalog, type CatalogMatch } from "../../shared/parts.ts";
import type { EmbeddedFootprint, PadShape, Point2D } from "../../types.ts";
import { padPolygon } from "../canvas2d/spatial.ts";
import { devicePlacementOps, embedFootprintOps, partPreview } from "../device-placement.ts";
import { attempt, message, studio, useStudioStore } from "../store.ts";
import { Choice, Field, Position, TextField, Toggle } from "./InspectorPanel.tsx";

function embed({ fp, draft }: PreviewProps) {
  const side = studio.getState().activeLayer === "B.Cu" ? "bottom" : "top";
  const ops = draft?.device
    ? devicePlacementOps(studio.doc, draft.device.id, { side, footprintParams: draft.params })
    : embedFootprintOps(studio.doc, fp, side, Boolean(draft));
  const added = ops.find((op) => op.op === "add-component");
  if (added && studio.edit(ops)) {
    studio.setTool("select");
    studio.update({ selection: [added.component.id], activePanel: "inspector" });
  }
}
interface PreviewProps {
  draft?: CatalogMatch;
  fp: EmbeddedFootprint;
}
function Preview({ fp, draft }: PreviewProps) {
  const { minX, minY, maxX, maxY } = fp.courtyard;
  const w = maxX - minX;
  const h = maxY - minY;

  return (
    <>
      <h3>
        {fp.name} · {fp.verified ? "Verified" : "Draft"}
      </h3>
      <svg
        className="preview"
        aria-label="Pad layout"
        viewBox={`${minX - 0.3} ${-maxY - 0.3} ${w + 0.6} ${h + 0.6}`}
      >
        <rect x={minX} y={-maxY} width={w} height={h} />
        {fp.pads.map((pad, i) => (
          <polygon
            key={`${pad.number}-${i}`}
            points={padPolygon(pad)
              .map((p) => `${p.x},${-p.y}`)
              .join(" ")}
          />
        ))}
      </svg>
      <output>
        {fp.pads.length} pads · Courtyard {w.toFixed(2)} × {h.toFixed(2)} mm
      </output>
      <Embed fp={fp} draft={draft} />
    </>
  );
}
function Embed(props: PreviewProps) {
  const { fp } = props;
  const issues = validateFootprint(fp);
  return (
    <>
      {issues.map((issue) => (
        <p key={issue.message} className={issue.severity}>
          {issue.message}
        </p>
      ))}
      <button
        type="button"
        className="primary"
        disabled={issues.some((i) => i.severity === "error")}
        onClick={() => void attempt(() => embed(props))}
      >
        Embed &amp; Place
      </button>
    </>
  );
}
export interface ParameterProps {
  spec: ParamSpec;
  value: ParamValue;
  change: (v: ParamValue) => void;
}
export function Parameter({ spec, value, change }: ParameterProps) {
  const { key } = spec;
  if (spec.kind === "enum") {
    const label = key === "density" ? "IPC density" : key;
    return <Choice label={label} value={String(value)} options={spec.options} change={change} />;
  }
  if (spec.kind === "boolean") {
    return <Toggle label={key} value={Boolean(value)} change={change} />;
  }
  if (spec.kind === "number") {
    return <NumberParameter spec={spec} value={value} change={change} />;
  }
  return (
    <TextField
      label={key}
      value={String(value)}
      change={(v) => change(v.split(/[ ,]+/u).filter(Boolean))}
    />
  );
}
interface NumberProps extends ParameterProps {
  spec: Extract<ParamSpec, { kind: "number" }>;
}
function NumberParameter({ spec, value, change }: NumberProps) {
  return (
    <label>
      {spec.key}
      <input
        type="number"
        step={spec.multipleOf ?? "any"}
        min={spec.min}
        max={spec.max}
        defaultValue={Number(value)}
        onChange={({ currentTarget: input }) => {
          if (input.value && input.validity.valid) {
            change(input.valueAsNumber);
          }
        }}
        onBlur={({ currentTarget: input }) => {
          input.value = String(value);
        }}
      />
    </label>
  );
}
interface DraftProps {
  draft: CatalogMatch;
  setDraft: (d: CatalogMatch) => void;
}
function Parameters({ draft, setDraft }: DraftProps) {
  const { family, device, params } = draft;
  const fp = partPreview(draft, params);
  return (
    <>
      <h3>{device?.name ?? family.label}</h3>
      {device && (
        <output>
          {device.source.manufacturer ?? "Board map"} · {device.packageName}
        </output>
      )}
      <div className="pair">
        {availableParams(family, device).map((spec) => (
          <Parameter
            key={spec.key}
            spec={spec}
            value={params[spec.key] ?? spec.default}
            change={(v) => setDraft({ ...draft, params: { ...params, [spec.key]: v } })}
          />
        ))}
      </div>
      {typeof fp === "string" ? <p className="error">{fp}</p> : <Preview fp={fp} draft={draft} />}
    </>
  );
}
function Wizard() {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<CatalogMatch>();
  const hits = searchCatalog(query);
  const draft = selected ?? hits[0];
  return (
    <>
      <label>
        Package search
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(undefined);
          }}
        />
      </label>
      <div className="results">
        {hits.map((hit) => (
          <button
            type="button"
            key={hit.device?.id ?? hit.family.id}
            aria-pressed={draft?.label === hit.label}
            onClick={() => setSelected(hit)}
          >
            {hit.label}
          </button>
        ))}
        {!hits.length && <p>No matches</p>}
      </div>
      {draft && <Parameters key={draft.label} draft={draft} setDraft={setSelected} />}
    </>
  );
}
const shapes: PadShape[] = ["rect", "roundrect", "circle", "oval", "trapezoid", "polygon"];
function blank(number: string): EditorPadInput {
  return { number, x: 0, y: 0, widthMm: 2, heightMm: 2, mount: "smd", shape: "rect" };
}
interface PadProps {
  pad: EditorPadInput;
  change: (p: Partial<EditorPadInput>) => void;
}
function points(text: string): Point2D[] {
  return text
    .trim()
    .split(/\s+/u)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      if (x === undefined || y === undefined || !Number.isFinite(x + y)) {
        throw new Error("Invalid polygon coordinate");
      }
      return { x, y };
    });
}
function Shape({ pad, change }: PadProps) {
  return (
    <>
      <Choice
        label="Pad shape"
        value={pad.shape}
        options={shapes}
        change={(shape) => change({ shape })}
      />
      {pad.shape === "roundrect" && (
        <Field
          label="Corner ratio"
          value={pad.roundRectRatio ?? 0.25}
          change={(roundRectRatio) => change({ roundRectRatio })}
        />
      )}
      {pad.shape === "trapezoid" && (
        <Field
          label="Delta mm"
          value={pad.trapezoidDeltaMm ?? 0}
          change={(trapezoidDeltaMm) => change({ trapezoidDeltaMm })}
        />
      )}
      {pad.shape === "polygon" && (
        <TextField
          label="Vertices · x,y x,y x,y"
          value={pad.polygon?.map((p) => `${p.x},${p.y}`).join(" ") ?? ""}
          change={(v) => void attempt(() => change({ polygon: points(v) }))}
        />
      )}
    </>
  );
}
function Drill({ pad, change }: PadProps) {
  return (
    <>
      <Choice
        label="Mount"
        options={["smd", "tht", "npth"] as const}
        value={pad.mount}
        change={(mount) =>
          change({
            mount,
            layers: undefined,
            drillMm: mount === "smd" ? undefined : 1,
            slotLengthMm: undefined,
          })
        }
      />
      {pad.mount !== "smd" && (
        <div className="pair">
          <Field
            label="Drill mm"
            value={pad.drillMm ?? 1}
            change={(drillMm) => change({ drillMm })}
          />
          <Field
            label="Slot mm"
            value={pad.slotLengthMm ?? 0}
            change={(v) => change({ slotLengthMm: v || undefined })}
          />
        </div>
      )}
    </>
  );
}
function PadEditor({ pad, change }: PadProps) {
  return (
    <>
      <TextField label="Pad number" value={pad.number} change={(number) => change({ number })} />
      <Shape pad={pad} change={change} />
      <Position point={pad} change={change} />
      <div className="pair">
        <Field label="Width mm" value={pad.widthMm} change={(widthMm) => change({ widthMm })} />
        <Field label="Height mm" value={pad.heightMm} change={(heightMm) => change({ heightMm })} />
        <Field
          label="Mask mm"
          value={pad.maskExpandMm ?? 0}
          change={(maskExpandMm) => change({ maskExpandMm })}
        />
        <Field
          label="Paste mm"
          value={pad.pasteMarginMm ?? 0}
          change={(pasteMarginMm) => change({ pasteMarginMm })}
        />
      </div>
      <Field label="Rotation °" value={pad.rotDeg ?? 0} change={(rotDeg) => change({ rotDeg })} />
      <Drill pad={pad} change={change} />
    </>
  );
}
interface EditProps extends PreviewProps {
  save: (next: EmbeddedFootprint) => void;
}
function Pads({ fp, save }: EditProps) {
  const [index, setIndex] = useState(-1);
  const [pad, setPad] = useState(blank("1"));
  const select = (i: number) => {
    setIndex(i);
    setPad(fp.pads[i] ?? blank(String(fp.pads.length + 1)));
  };
  const commit = (next: EmbeddedFootprint) => {
    save(next.pads.length ? recomputeCourtyard(next) : next);
    setIndex(-1);
    setPad(blank(String(next.pads.length + 1)));
  };
  return (
    <>
      <PadList fp={fp} index={index} select={select} />
      <PadEditor pad={pad} change={(p) => setPad({ ...pad, ...p })} />
      <div className="row">
        <button
          type="button"
          onClick={() =>
            void attempt(() =>
              commit(index < 0 ? addEditorPad(fp, pad) : updateEditorPad(fp, index, pad)),
            )
          }
        >
          {index < 0 ? "Add pad" : "Update pad"}
        </button>
        {index >= 0 && (
          <button type="button" onClick={() => commit(removeEditorPad(fp, index))}>
            Remove pad
          </button>
        )}
      </div>
    </>
  );
}
function InlineEditor() {
  const {
    project: {
      document: { footprints },
    },
  } = useStudioStore();
  const [fp, setFp] = useState(() => createCustomFootprint({ name: "Custom" }));
  return (
    <>
      <Choice
        label="Edit copy"
        options={["", ...Object.keys(footprints)]}
        names={["New footprint", ...Object.values(footprints).map((f) => f.name)]}
        value={footprints[fp.id] ? fp.id : ""}
        change={(id) => setFp(footprints[id] ?? createCustomFootprint({ name: "Custom" }))}
      />
      <TextField
        label="Footprint name"
        value={fp.name}
        change={(name) => setFp({ ...fp, name, verified: false })}
      />
      <Pads key={fp.id} fp={fp} save={setFp} />
      <button type="button" onClick={() => void attempt(() => setFp(markFootprintVerified(fp)))}>
        Mark verified
      </button>
      <Preview fp={fp} />
    </>
  );
}
interface ImportSource {
  text: string;
  originPath: string;
  license: string;
}
function parseMod({ text, originPath, license }: ImportSource) {
  try {
    return importKicadMod(text, { originPath, license });
  } catch (error) {
    return message(error);
  }
}
function ModPreview(source: ImportSource) {
  const result = parseMod(source);
  if (typeof result === "string") {
    return <p className="error">{result}</p>;
  }
  return (
    <>
      <output>
        KiCad · {source.originPath} · {source.license || "License unknown"}
      </output>
      <p className="warning">{result.warnings.join(" · ")}</p>
      {result.ok ? (
        <Preview fp={result.footprint} />
      ) : (
        <p className="error">Unsupported · {result.unsupportedPrimitives.join(", ")}</p>
      )}
    </>
  );
}
function readModFile(
  file: File,
  setSource: (update: (prev: ImportSource) => ImportSource) => void,
) {
  void attempt(async () => {
    const text = await file.text();
    setSource((prev) => ({ ...prev, originPath: file.name, text }));
  });
}
function ImportMod() {
  const [source, setSource] = useState({ text: "", originPath: "Clipboard", license: "" });
  return (
    <>
      <label>
        Local .kicad_mod
        <input
          type="file"
          accept=".kicad_mod"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.currentTarget.value = "";
            if (file) {
              readModFile(file, setSource);
            }
          }}
        />
      </label>
      <label>
        Footprint text
        <textarea
          value={source.text}
          onChange={(e) => setSource({ ...source, text: e.target.value, originPath: "Clipboard" })}
        />
      </label>
      <TextField
        label="License"
        value={source.license}
        change={(license) => setSource({ ...source, license })}
      />
      {source.text && <ModPreview {...source} />}
    </>
  );
}
const tabs = {
  "Parametric Wizard": Wizard,
  "Inline Editor": InlineEditor,
  "Import .kicad_mod": ImportMod,
};
export function FootprintPanel() {
  const [tab, setTab] = useState("Parametric Wizard");
  return (
    <>
      <div className="row">
        {Object.keys(tabs).map((t) => (
          <button type="button" key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {Object.entries(tabs).map(([name, Tab]) => (name === tab ? <Tab key={name} /> : null))}
    </>
  );
}

interface ListProps extends PreviewProps {
  index: number;
  select: (index: number) => void;
}
function PadList({ fp, index, select }: ListProps) {
  return (
    <div className="row">
      {fp.pads.map((p, i) => (
        <button
          type="button"
          key={`${i}-${p.number}`}
          aria-pressed={i === index}
          onClick={() => select(i)}
        >
          {p.number || "NPTH"}
        </button>
      ))}
      <button type="button" onClick={() => select(-1)}>
        New pad
      </button>
    </div>
  );
}
