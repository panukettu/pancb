import { useMemo, useState } from "react";

import { footprintPinNumbers, resolveLogicalPinNetId } from "../../shared/footprints/index.ts";
import {
  computeConnectivity,
  exportSpecctraDsn,
  fillAllZones,
  importSpecctraSes,
} from "../../shared/routing/index.ts";
import type { ComponentInstance, EmbeddedFootprint, Net } from "../../types.ts";
import { pinNames } from "../schematic/symbols.ts";
import { attempt, download, studio, useStudioStore } from "../store.ts";
import { Choice, Field, TextField } from "./InspectorPanel.tsx";
import { importNetlistOps, sharedPinNetPatch } from "./netlist-ops.ts";

function importWires(text: string) {
  studio.edit(importNetlistOps(studio.doc, text));
}
function pour() {
  studio.edit(fillAllZones(studio.doc).routes.zones.map((zone) => ({ op: "upsert-zone", zone })));
}
function assign(
  part: ComponentInstance,
  fp: EmbeddedFootprint | undefined,
  pin: string,
  net: string,
) {
  const pinNets = sharedPinNetPatch(part, fp, pin, net);
  studio.edit([{ op: "update-component", id: part.id, patch: { pinNets } }]);
}
function Pins() {
  const { selection } = useStudioStore();
  const { components, nets, footprints } = studio.doc;
  const part = components.find((c) => selection.includes(c.id)) ?? components[0];
  if (!part) {
    return null;
  }
  const fp = footprints[part.footprintId];
  const names = fp && pinNames(fp, part);
  const pins = fp ? footprintPinNumbers(fp) : [];
  return (
    <>
      <h3>Pin assignments</h3>
      <Choice
        label="Component"
        value={part.id}
        options={components.map((p) => p.id)}
        names={components.map((p) => p.ref)}
        change={(id) => studio.update({ selection: [id] })}
      />
      <div className="pair">
        {pins.map((pin) => (
          <Choice
            key={pin}
            label={[`Pin ${pin}`, names?.get(pin)].filter(Boolean).join(" · ")}
            value={(fp && resolveLogicalPinNetId(fp, part.pinNets, pin)) ?? ""}
            options={["", ...nets.map((n) => n.id)]}
            names={["NC", ...nets.map((n) => n.name)]}
            change={(net) => assign(part, fp, pin, net)}
          />
        ))}
      </div>
    </>
  );
}
interface RuleProps {
  net: Net;
}
function Rules({ net }: RuleProps) {
  const change = (patch: Partial<Net>) =>
    studio.edit([{ op: "upsert-net", net: { ...net, ...patch } }]);
  return (
    <>
      <h3>{net.name}</h3>
      <TextField
        label="Net class"
        value={net.netClass}
        change={(netClass) => change({ netClass })}
      />
      <div className="pair">
        <Field
          label="Min width mm"
          value={net.minWidthMm ?? studio.doc.rules.minTrackWidthMm}
          change={(minWidthMm) => change({ minWidthMm })}
        />
        <Field
          label="Clearance mm"
          value={net.clearanceMm ?? studio.doc.rules.minClearanceMm}
          change={(clearanceMm) => change({ clearanceMm })}
        />
      </div>
      <button
        type="button"
        onClick={() => change({ minWidthMm: undefined, clearanceMm: undefined })}
      >
        Use profile defaults
      </button>
    </>
  );
}
function NetTable() {
  const {
    project: { document: doc },
    selection: [netId],
  } = useStudioStore();
  const report = useMemo(() => computeConnectivity(doc), [doc]);
  const current = doc.nets.find((n) => n.id === netId) ?? doc.nets[0];
  return (
    <>
      <h3>MST · {report.unroutedCount} airwires</h3>
      <table>
        <Columns />
        <tbody>
          {doc.nets.map((n) => (
            <tr key={n.id}>
              <td>
                <button
                  type="button"
                  aria-pressed={current === n}
                  onClick={() => studio.update({ selection: [n.id] })}
                >
                  {n.name}
                </button>
              </td>
              <td>{n.netClass}</td>
              <td>{report.connectedPadsByNet[n.id]}</td>
              <td>{report.airwires.filter((w) => w.netId === n.id).length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {current && <Rules net={current} />}
    </>
  );
}
export function NetlistPanel() {
  const [text, setText] = useState("");

  return (
    <>
      <NetTable />
      <Pins />
      <h3>Import nets</h3>
      <label>
        CSV (ref,pin,net) / KiCad
        <textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="button" onClick={() => void attempt(() => importWires(text.trim()))}>
        Import netlist
      </button>
      <h3>Copper</h3>
      <button
        type="button"
        disabled={!studio.doc.routes.zones.length}
        onClick={() => void attempt(pour)}
      >
        Fill all zones
      </button>
      <Specctra />
    </>
  );
}
function Specctra() {
  const [ses, setSes] = useState("");
  return (
    <>
      <h3>Specctra</h3>
      <button
        type="button"
        onClick={() => void attempt(() => download("board.dsn", exportSpecctraDsn(studio.doc)))}
      >
        Export .dsn
      </button>
      <label>
        Session .ses
        <textarea value={ses} onChange={(e) => setSes(e.target.value)} />
      </label>
      <SessionFile setSes={setSes} />
      <button
        type="button"
        onClick={() =>
          void attempt(() => {
            studio.edit(importSpecctraSes(studio.doc, ses));
          })
        }
      >
        Import .ses
      </button>
    </>
  );
}
interface SessionProps {
  setSes: (v: string) => void;
}
function SessionFile({ setSes }: SessionProps) {
  return (
    <label>
      Load session
      <input
        type="file"
        accept=".ses"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void attempt(async () => setSes(await file.text()));
          }
        }}
      />
    </label>
  );
}
function Columns() {
  return (
    <thead>
      <tr>
        <th>Net</th>
        <th>Class</th>
        <th>Connected</th>
        <th>Air</th>
      </tr>
    </thead>
  );
}
