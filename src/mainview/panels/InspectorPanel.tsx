import { useState } from "react";

import { deviceSourcingIssue } from "../../shared/footprints/devices.ts";
import { getDevice } from "../../shared/footprints/index.ts";
import { contourBBox, roundedRectContour } from "../../shared/model/index.ts";
import type {
  ArtItem,
  BoardOp,
  BoardSlot,
  ComponentInstance,
  DeviceDefinition,
  MountingHole,
  Point2D,
  Stackup,
} from "../../types.ts";
import { attempt, recipes, studio, useStudioStore } from "../store.ts";

interface Control<T> {
  label: string;
  value: T;
  change: (value: T) => void;
}
interface Choices<T> extends Control<T> {
  options: readonly T[];
  names?: string[];
}
export function Choice<T extends string>({ label, value, options, change, names }: Choices<T>) {
  return (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => {
          const option = options[event.target.selectedIndex];
          if (option !== undefined) {
            change(option);
          }
        }}
      >
        {options.map((item, i) => (
          <option key={item} value={item}>
            {names?.[i] ?? item}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Toggle({ label, value, change }: Control<boolean>) {
  return (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => change(e.target.checked)} />
      {label}
    </label>
  );
}
type Input = Control<number> | Control<string>;
function numeric(props: Input): props is Control<number> {
  return typeof props.value === "number";
}
function submit(input: HTMLInputElement, props: Input) {
  const { value } = input;
  input.value = String(props.value);
  if (value === input.value) {
    return;
  }
  if (numeric(props)) {
    if (value.trim() && Number.isFinite(Number(value))) {
      props.change(Number(value));
    }
  } else {
    props.change(value);
  }
}
export function Field(props: Control<number>) {
  return <Editor {...props} />;
}
export function TextField(props: Control<string>) {
  return <Editor {...props} />;
}
function Editor(props: Input) {
  return (
    <label>
      {props.label}
      <input
        key={props.value}
        defaultValue={props.value}
        type={typeof props.value === "number" ? "number" : "text"}
        step="any"
        onBlur={(e) => {
          if (!document.querySelector("dialog[open]")) {
            submit(e.currentTarget, props);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.currentTarget.value = String(props.value);
          }
          if (["Enter", "Escape"].includes(e.key)) {
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}
interface PositionProps {
  point: Point2D;
  change: (point: Point2D) => void;
  prefix?: string;
}
export function Position({ point, change, prefix = "" }: PositionProps) {
  return (
    <div className="pair">
      <Field label={`${prefix}X mm`} value={point.x} change={(x) => change({ x, y: point.y })} />
      <Field label={`${prefix}Y mm`} value={point.y} change={(y) => change({ x: point.x, y })} />
    </div>
  );
}
function outline(width: number, height: number, radius: number, origin: Point2D) {
  void attempt(() => {
    const shape = roundedRectContour(width, height, radius, origin);
    studio.edit([{ op: "set-outline", outline: shape }]);
  });
}
function Outline() {
  const shape = studio.doc.board.outline;
  const b = contourBBox(shape);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const r = shape.edges.some((e) => e.kind === "arc") ? shape.start.x - b.minX : 0;
  const origin = { x: b.minX, y: b.minY };
  return (
    <>
      <h3>Rounded outline</h3>
      <div className="pair">
        <Field label="Width mm" value={w} change={(v) => outline(v, h, r, origin)} />
        <Field label="Height mm" value={h} change={(v) => outline(w, v, r, origin)} />
      </div>
      <Field label="Radius mm" value={r} change={(v) => outline(w, h, v, origin)} />
    </>
  );
}
function stack(stackup: Partial<Stackup>) {
  studio.edit([{ op: "set-stackup", stackup }]);
}
const masks: Stackup["maskColor"][] = [
  "matte-black",
  "black",
  "green",
  "white",
  "matte-white",
  "red",
  "blue",
  "yellow",
  "purple",
];
function Board() {
  const { meta } = studio.doc;
  return (
    <>
      <h3>Board</h3>
      <TextField
        label="Name"
        value={meta.name}
        change={(name) => studio.edit([{ op: "set-meta", meta: { name } }])}
      />
      <div className="pair">
        <TextField
          label="Revision"
          value={meta.revisionLabel}
          change={(revisionLabel) => studio.edit([{ op: "set-meta", meta: { revisionLabel } }])}
        />
        <TextField
          label="Author"
          value={meta.author ?? ""}
          change={(author) => studio.edit([{ op: "set-meta", meta: { author } }])}
        />
      </div>
      <Position
        prefix="Datum "
        point={meta.datum}
        change={(datum) => studio.edit([{ op: "set-meta", meta: { datum } }])}
      />
      <Outline />
      <Stack />
    </>
  );
}
function Stack() {
  const { stackup: s } = studio.doc;
  return (
    <>
      <h3>Stackup</h3>
      <div className="pair">
        <Choice
          label="Layers"
          value={String(s.layers)}
          options={["2", "4"]}
          change={(v) => stack({ layers: v === "2" ? 2 : 4 })}
        />
        <Field
          label="Thickness mm"
          value={s.thicknessMm}
          change={(thicknessMm) => stack({ thicknessMm })}
        />
        <Choice
          label="Copper oz"
          value={String(s.copperOz)}
          options={["1", "2"]}
          change={(v) => stack({ copperOz: v === "1" ? 1 : 2 })}
        />
        <Choice
          label="Substrate"
          value={s.substrate}
          options={["fr4", "aluminum"] as const}
          change={(substrate) => stack({ substrate })}
        />
      </div>
      <StackColors />
    </>
  );
}
function StackColors() {
  const { stackup: s } = studio.doc;
  return (
    <>
      <Choice
        label="Finish"
        value={s.finish}
        options={["enig", "hasl", "hasl-leadfree", "osp"] as const}
        change={(finish) => stack({ finish })}
      />
      <Choice
        label="Mask"
        value={s.maskColor}
        options={masks}
        change={(maskColor) => stack({ maskColor })}
      />
      <Choice
        label="Silk"
        value={s.silkColor}
        options={["white", "black", "yellow"] as const}
        change={(silkColor) => stack({ silkColor })}
      />
    </>
  );
}
interface PartProps {
  part: ComponentInstance;
}
function partEdit(id: string, patch: Partial<ComponentInstance>) {
  studio.edit([{ op: "update-component", id, patch }]);
}
function renamePart(id: string, input: string) {
  const ref = input.trim();
  if (!ref || /[,\r\n]/u.test(ref)) {
    studio.fail("Invalid assembly reference");
  } else if (
    studio.doc.components.some((p) => p.id !== id && p.ref.toUpperCase() === ref.toUpperCase())
  ) {
    studio.fail(`Reference collision: ${ref}`);
  } else {
    partEdit(id, { ref });
  }
}
export function PartIdentity({ part: p }: PartProps) {
  return (
    <>
      <TextField label="Ref" value={p.ref} change={(ref) => renamePart(p.id, ref)} />
      <TextField label="Value" value={p.value} change={(value) => partEdit(p.id, { value })} />
    </>
  );
}
function Part({ part: p }: PartProps) {
  const { id } = p;
  return (
    <>
      <h3>
        {p.ref} · {studio.doc.footprints[p.footprintId]?.name}
      </h3>
      <Toggle label="Locked" value={p.locked} change={(locked) => partEdit(id, { locked })} />
      <fieldset disabled={p.locked}>
        <div className="pair">
          <PartIdentity part={p} />
        </div>
        <Position point={p} change={(point) => partEdit(id, point)} />
        <div className="pair">
          <Field
            label="Rotation °"
            value={p.rotDeg}
            change={(rotDeg) => partEdit(id, { rotDeg })}
          />
          <Choice
            label="Side"
            value={p.side}
            options={["top", "bottom"] as const}
            change={(side) => partEdit(id, { side })}
          />
        </div>
        <Toggle label="DNP" value={p.dnp} change={(dnp) => partEdit(id, { dnp })} />
        <Sourcing part={p} />
      </fieldset>
      <Arrange part={p} />
    </>
  );
}
interface RestoreProps extends PartProps {
  device: DeviceDefinition;
}
function RestoreMpn({ part, device }: RestoreProps) {
  const sourcing = {
    ...part.sourcing,
    mpn: device.source.mpn,
    manufacturer: device.source.manufacturer,
  };
  const value = deviceSourcingIssue({ ...part, sourcing }) ? device.defaultValue : part.value;
  return (
    <button type="button" className="key" onClick={() => partEdit(part.id, { sourcing, value })}>
      Restore {device.source.mpn}
    </button>
  );
}
export function MpnField({ part }: PartProps) {
  const device = part.deviceId ? getDevice(part.deviceId) : undefined;
  if (device?.source.kind === "datasheet") {
    if (deviceSourcingIssue(part)?.field === "sourcing.mpn") {
      return <RestoreMpn part={part} device={device} />;
    }
    return (
      <label>
        MPN
        <input readOnly value={device.source.mpn} />
      </label>
    );
  }
  return (
    <TextField
      label="MPN"
      value={part.sourcing?.mpn ?? ""}
      change={(mpn) => partEdit(part.id, { sourcing: { ...part.sourcing, mpn } })}
    />
  );
}
function Sourcing({ part: p }: PartProps) {
  const { sourcing, id } = p;
  const offset = studio.doc.footprints[p.footprintId]?.jlcpcbRotationOffsetDeg ?? 0;
  return (
    <>
      <h3>Sourcing</h3>
      <TextField
        label="LCSC"
        value={sourcing?.lcsc ?? ""}
        change={(lcsc) => partEdit(id, { sourcing: { ...sourcing, lcsc } })}
      />
      <MpnField part={p} />
      <Field
        label="JLCPCB rotation °"
        value={p.jlcpcbRotationOverrideDeg ?? offset}
        change={(jlcpcbRotationOverrideDeg) => partEdit(id, { jlcpcbRotationOverrideDeg })}
      />
    </>
  );
}
function align(parts: ComponentInstance[], axis: "x" | "y", spread: boolean) {
  const values = parts.map((p) => p[axis]);
  const start = Math.min(...values);
  const step = spread ? (Math.max(...values) - start) / (parts.length - 1) : 0;
  const sorted = parts.toSorted((a, b) => a[axis] - b[axis]);
  studio.edit(
    sorted.map(({ id }, i) => ({
      op: "update-component",
      id,
      patch: { [axis]: start + i * step },
    })),
  );
}
function polar(part: ComponentInstance, count: number, radius: number) {
  const ops: BoardOp[] = [];
  const refs = new Set(studio.doc.components.map((p) => p.ref.toUpperCase()));
  for (let i = 0; i < count; i += 1) {
    const angle = (2 * Math.PI * i) / count;
    const x = part.x + radius * Math.cos(angle);
    const y = part.y + radius * Math.sin(angle);

    let ref = `${part.ref}_${i + 1}`;
    while (refs.has(ref.toUpperCase())) {
      ref += "A";
    }
    refs.add(ref.toUpperCase());
    ops.push({
      op: "add-component",
      component: {
        ...part,
        id: crypto.randomUUID(),
        ref,
        x,
        y,
        rotDeg: part.rotDeg + (360 * i) / count,
      },
    });
  }
  studio.edit(ops);
}
function Arrange({ part }: PartProps) {
  const { selection } = useStudioStore();
  const parts = studio.doc.components.filter((p) => selection.includes(p.id));

  return (
    <>
      <h3>Arrange · {parts.length} selected</h3>
      {(["x", "y"] as const).map((axis) => (
        <div key={axis} className="row">
          <button
            type="button"
            disabled={parts.length < 2}
            onClick={() => align(parts, axis, false)}
          >
            Align {axis}
          </button>
          <button
            type="button"
            disabled={parts.length < 3}
            onClick={() => align(parts, axis, true)}
          >
            Distribute {axis}
          </button>
        </div>
      ))}
      <Polar part={part} />
    </>
  );
}
function Polar({ part }: PartProps) {
  const [count, setCount] = useState(6);
  const [radius, setRadius] = useState(10);
  return (
    <>
      <div className="pair">
        <Field label="Copies" value={count} change={setCount} />
        <Field label="Radius mm" value={radius} change={setRadius} />
      </div>
      <button
        type="button"
        disabled={!(Number.isInteger(count) && count > 0 && count <= 1000 && radius > 0)}
        onClick={() => polar(part, count, radius)}
      >
        Polar array
      </button>
    </>
  );
}
interface HoleProps {
  hole: MountingHole;
}
function Hole({ hole }: HoleProps) {
  const change = (patch: Partial<MountingHole>) =>
    studio.edit([{ op: "update-mounting-hole", id: hole.id, patch }]);
  return (
    <>
      <h3>Mounting hole</h3>
      <Position point={hole} change={change} />
      <Field label="Drill mm" value={hole.drillMm} change={(drillMm) => change({ drillMm })} />
      <Toggle label="Plated" value={hole.plated} change={(plated) => change({ plated })} />
      {hole.plated && (
        <Field
          label="Pad mm"
          value={hole.padMm ?? hole.drillMm + 1}
          change={(padMm) => change({ padMm })}
        />
      )}
    </>
  );
}
interface SlotProps {
  slot: BoardSlot;
}
function Slot({ slot }: SlotProps) {
  const change = (patch: Partial<BoardSlot>) =>
    studio.edit([
      { op: "remove-slot", id: slot.id },
      { op: "add-slot", slot: { ...slot, ...patch } },
    ]);
  return (
    <>
      <h3>Slot</h3>
      <Position prefix="Start " point={slot.start} change={(start) => change({ start })} />
      <Position prefix="End " point={slot.end} change={(end) => change({ end })} />
      <Field label="Width mm" value={slot.widthMm} change={(widthMm) => change({ widthMm })} />
      <Toggle label="Plated" value={slot.plated} change={(plated) => change({ plated })} />
    </>
  );
}
interface ArtProps {
  art: ArtItem;
}
function Artwork({ art }: ArtProps) {
  const { components } = studio.doc;
  const change = (patch: Partial<ArtItem>) =>
    studio.edit([
      { op: "remove-art", id: art.id },
      { op: "add-art", art: { ...art, ...patch } },
    ]);
  return (
    <>
      <h3>{art.name ?? art.geometry.kind}</h3>
      <Choice
        label="Finish recipe"
        value={art.finishRecipe}
        options={recipes}
        change={(finishRecipe) => change({ finishRecipe })}
      />
      <Choice
        label="Side"
        value={art.side}
        options={["top", "bottom"] as const}
        change={(side) => change({ side })}
      />
      <Choice
        label="Anchor"
        value={art.anchorComponentId ?? ""}
        options={["", ...components.map((p) => p.id)]}
        names={["None", ...components.map((p) => p.ref)]}
        change={(v) => change({ anchorComponentId: v || undefined })}
      />
      <Copper art={art} change={change} />
    </>
  );
}
interface CopperProps extends ArtProps {
  change: (patch: Partial<ArtItem>) => void;
}
function Copper({ art, change }: CopperProps) {
  const { nets } = studio.doc;
  return (
    <>
      <Toggle
        label="Isolated copper"
        value={Boolean(art.isolatedCopper)}
        change={(isolatedCopper) => change({ isolatedCopper, netId: undefined })}
      />
      <Choice
        label="Net"
        value={art.netId ?? ""}
        options={["", ...nets.map((n) => n.id)]}
        names={["None", ...nets.map((n) => n.name)]}
        change={(v) => change({ netId: v || undefined, isolatedCopper: false })}
      />
    </>
  );
}
export function InspectorPanel() {
  const { selection } = useStudioStore();
  const { components, board, art } = studio.doc;
  const part = components.find((c) => selection.includes(c.id));
  const hole = board.mountingHoles.find((h) => selection.includes(h.id));
  const slot = board.slots.find((s) => selection.includes(s.id));
  const item = art.find((a) => selection.includes(a.id));
  if (part) {
    return <Part part={part} />;
  }
  return <Other hole={hole} slot={slot} item={item} />;
}
interface OtherProps {
  hole?: MountingHole;
  slot?: BoardSlot;
  item?: ArtItem;
}
function Other({ hole, slot, item }: OtherProps) {
  if (hole) {
    return <Hole hole={hole} />;
  }
  if (slot) {
    return <Slot slot={slot} />;
  }
  if (item) {
    return <Artwork art={item} />;
  }
  return <Board />;
}
