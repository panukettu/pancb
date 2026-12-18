import { useMemo, useState } from "react";

import { parseSExpr, type SExpr } from "../../shared/footprints/index.ts";
import {
  computeConnectivity,
  exportSpecctraDsn,
  fillAllZones,
  importSpecctraSes,
} from "../../shared/routing/index.ts";
import type { BoardOp, ComponentInstance, Net } from "../../types.ts";
import { attempt, download, studio, useStudioStore } from "../store.ts";
import { Choice, Field, TextField } from "./InspectorPanel.tsx";

interface Wire {
  ref: string;
  pin: string;
  net: string;
}
function children(list: SExpr[], name: string) {
  return list.filter((item): item is SExpr[] => Array.isArray(item) && item[0] === name);
}
function atom(list: SExpr[], key: string) {
  const value = children(list, key)[0]?.[1];
  if (typeof value !== "string" || !value) {
    throw new Error(`Missing ${key}`);
  }
  return value;
}
function kicad(text: string) {
  const root = parseSExpr(text);
  const nets = children(root, "nets")[0] ?? root;
  return children(nets, "net").flatMap((n) =>
    children(n, "node").map((node) => ({
      ref: atom(node, "ref"),
      pin: atom(node, "pin"),
      net: atom(n, "name"),
    })),
  );
}
function csv(text: string): Wire[] {
  const rows = text
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line) =>
      line
        .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/u)
        .map((cell) => cell.trim().replace(/^"|"$/gu, "").replaceAll('""', '"')),
    );
  const header = rows[0]?.map((v) => v.toLowerCase()) ?? [];
  const columns = ["ref", "pin", "net"];
  const named = columns.every((key) => header.includes(key));
  const indices = named ? columns.map((k) => header.indexOf(k)) : [0, 1, 2];
  return rows.slice(Number(named)).map((row) => {
    const [ref, pin, net] = indices.map((i) => row[i]);
    if (!ref || !pin || !net) {
      throw new Error("CSV requires ref, pin, net");
    }
    return { ref, pin, net };
  });
}
function resolvePart({ ref, pin }: Wire) {
  const part = studio.doc.components.find((p) => p.ref === ref);
  const fp = part && studio.doc.footprints[part.footprintId];
  if (!part || !fp?.pads.some((p) => p.number === pin)) {
    throw new Error(`Unknown pin ${ref}.${pin}`);
  }
  return part;
}
function readWires(text: string) {
  const wires = text.startsWith("(") ? kicad(text) : csv(text);
  if (!wires.length) {
    throw new Error("No pin assignments");
  }
  return wires;
}
function importWires(text: string) {
  const wires = readWires(text);
  const nets = new Map(studio.doc.nets.map((n) => [n.name, n]));
  const assignments = new Map<string, ComponentInstance["pinNets"]>();
  const ops: BoardOp[] = [];
  for (const wire of wires) {
    const part = resolvePart(wire);
    const net = resolveNet(nets, ops, wire.net);
    assignments.set(part.id, { ...(assignments.get(part.id) ?? part.pinNets), [wire.pin]: net.id });
  }
  for (const [id, pinNets] of assignments) {
    ops.push({ op: "update-component", id, patch: { pinNets } });
  }
  studio.edit(ops);
}
function resolveNet(nets: Map<string, Net>, ops: BoardOp[], name: string) {
  const existing = nets.get(name);
  if (existing) {
    return existing;
  }
  const net = { id: crypto.randomUUID(), name, netClass: "signal" };
  ops.push({ op: "upsert-net", net });
  nets.set(name, net);
  return net;
}
function pour() {
  studio.edit(fillAllZones(studio.doc).routes.zones.map((zone) => ({ op: "upsert-zone", zone })));
}
function assign(part: ComponentInstance, pin: string, net: string) {
  const pinNets = { ...part.pinNets };
  if (net) {
    pinNets[pin] = net;
  } else {
    Reflect.deleteProperty(pinNets, pin);
  }
  studio.edit([{ op: "update-component", id: part.id, patch: { pinNets } }]);
}
function Pins() {
  const { selection } = useStudioStore();
  const { components, nets, footprints } = studio.doc;
  const part = components.find((c) => selection.includes(c.id)) ?? components[0];
  if (!part) {
    return null;
  }
  const pins = footprints[part.footprintId]?.pads.map((p) => p.number).filter(Boolean);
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
        {[...new Set(pins)].map((pin) => (
          <Choice
            key={pin}
            label={`Pin ${pin}`}
            value={part.pinNets[pin] ?? ""}
            options={["", ...nets.map((n) => n.id)]}
            names={["NC", ...nets.map((n) => n.name)]}
            change={(net) => assign(part, pin, net)}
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
