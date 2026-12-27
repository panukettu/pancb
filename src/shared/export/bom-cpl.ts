import type {
  BoardDocument,
  ComponentInstance,
  EmbeddedFootprint,
  FabTarget,
} from "../../types.ts";
import { deviceSourcingIssue, getDevice } from "../footprints/devices.ts";

const jlcRefsPerRow = 200;

function quote(value: string | number) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function row(...fields: (string | number)[]) {
  return fields.map(quote).join(",");
}

function csv(header: string, lines: string[]) {
  return [header, ...lines, ""].join("\r\n");
}

function centroids(c: ComponentInstance, fp: EmbeddedFootprint, jlc: boolean) {
  const offset = c.jlcpcbRotationOverrideDeg ?? fp.jlcpcbRotationOffsetDeg;
  // JLCPCB reads bottom-side angles looking at the bottom, which reverses them.
  const seen = c.side === "bottom" ? -c.rotDeg : c.rotDeg;
  const angle = jlc ? seen + offset : c.rotDeg;
  const rotation = Number((((angle % 360) + 360) % 360).toFixed(6)) % 360;
  return row(
    c.ref,
    `${c.x.toFixed(3)}mm`,
    `${c.y.toFixed(3)}mm`,
    c.side === "top" ? "Top" : "Bottom",
    rotation,
  );
}

interface Group {
  part: ComponentInstance;
  fp: EmbeddedFootprint;
  refs: string[];
}

function datasheetSource(c: ComponentInstance) {
  const device = c.deviceId ? getDevice(c.deviceId) : undefined;
  return device?.source.kind === "datasheet" ? device.source : undefined;
}

function assemblyPart(c: ComponentInstance): ComponentInstance {
  const conflict = deviceSourcingIssue(c);
  if (conflict) {
    throw new Error(`${c.ref} ${conflict.message}`);
  }
  const source = datasheetSource(c);
  const sourcing = { ...c.sourcing, lcsc: c.sourcing?.lcsc?.trim() ?? "" };
  if (source) {
    sourcing.manufacturer = source.manufacturer;
    sourcing.mpn = source.mpn;
  }
  return { ...c, sourcing };
}

function jlcComment(c: ComponentInstance) {
  const source = datasheetSource(c);
  return source ? `${source.manufacturer} ${source.mpn}` : c.value;
}

function jlcRows({ part, fp, refs }: Group) {
  const rows = [];
  const comment = jlcComment(part);
  for (let i = 0; i < refs.length; i += jlcRefsPerRow) {
    const designators = refs.slice(i, i + jlcRefsPerRow).join(",");
    rows.push(row(comment, designators, fp.name, part.sourcing?.lcsc ?? ""));
  }
  return rows;
}

function pcbwayRow({ part: c, fp, refs }: Group, i: number) {
  const ref = refs.join(",");
  const src = c.sourcing ?? {};
  return row(
    i + 1,
    refs.length,
    ref,
    src.manufacturer ?? "",
    src.mpn ?? "",
    fp.name,
    c.mount === "hybrid" ? "Hybrid" : c.mount.toUpperCase(),
    c.value,
    src.description ?? "",
    src.lcsc ?? "",
  );
}

function groupKey(c: ComponentInstance, jlc: boolean) {
  const s = c.sourcing ?? {};
  const source = jlc ? datasheetSource(c) : undefined;
  if (source) {
    return JSON.stringify([
      jlcComment(c),
      c.footprintId,
      c.mount,
      s.lcsc,
      source.manufacturer,
      source.mpn,
    ]);
  }
  return JSON.stringify([
    c.value,
    c.footprintId,
    c.mount,
    s.lcsc,
    s.manufacturer,
    s.mpn,
    s.description,
  ]);
}

function groupParts(doc: BoardDocument, jlc: boolean) {
  const seen = new Set<string>();
  const groups = new Map<string, Group>();
  for (const c of doc.components) {
    const ref = c.ref.toUpperCase();
    if (seen.has(ref)) {
      throw new Error(`Reference collision: ${c.ref}`);
    }
    seen.add(ref);
    if (!c.dnp && c.mount !== "mechanical") {
      addGroup(groups, assemblyPart(c), jlc, doc.footprints[c.footprintId]);
    }
  }
  return [...groups.values()];
}

function addGroup(
  groups: Map<string, Group>,
  c: ComponentInstance,
  jlc: boolean,
  fp?: EmbeddedFootprint,
) {
  if (!fp) {
    throw new Error(`Missing footprint for ${c.ref}`);
  }
  if (/[,\r\n]/.test(c.ref) || !c.ref.trim()) {
    throw new Error(`Invalid assembly reference: ${c.ref}`);
  }
  const key = groupKey(c, jlc);
  const group = groups.get(key) ?? { part: c, fp, refs: [] };
  group.refs.push(c.ref);
  groups.set(key, group);
}

export function emitBomCpl(doc: BoardDocument, target: FabTarget) {
  const jlc = target === "jlcpcb";
  const groups = groupParts(doc, jlc);
  const bom = jlc ? groups.flatMap(jlcRows) : groups.map(pcbwayRow);
  const cpl: string[] = [];
  const notes: string[] = [];
  for (const c of doc.components.filter((part) => !part.dnp)) {
    const fp = doc.footprints[c.footprintId];
    if (fp && c.mount !== "mechanical") {
      const line = centroids(c, fp, jlc);
      const list = jlc || c.mount === "smd" ? cpl : notes;
      list.push(line);
    }
  }
  return assemblyFiles(
    jlc,
    bom,
    cpl,
    notes,
    doc.components.filter((c) => c.dnp).map((c) => c.ref),
  );
}

function assemblyFiles(
  jlc: boolean,
  bom: string[],
  cpl: string[],
  notes: string[],
  excludedDnp: string[],
) {
  const header = jlc
    ? "Comment,Designator,Footprint,LCSC Part #"
    : "Item #,Qty,Designator,Manufacturer,Mfg Part #,Package,Type,Value,Description,LCSC Part #";
  const positions = "Designator,Mid X,Mid Y,Layer,Rotation";
  return {
    bom: csv(header, bom),
    cpl: csv(positions, cpl),
    notes: csv(positions, notes),
    bomRows: bom.length,
    cplRows: cpl.length,
    excludedDnp,
  };
}
