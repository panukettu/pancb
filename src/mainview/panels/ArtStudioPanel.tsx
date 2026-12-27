import { useState } from "react";

import { bboxCenter } from "../../shared/art/geometry.ts";
import { importSanitizedSvg } from "../../shared/art/index.ts";
import { contourBBox } from "../../shared/model/index.ts";
import type { ArtGeometry, ArtItem, BoardSide, FinishRecipe, Point2D } from "../../types.ts";
import { attempt, recipes, studio, useStudioStore } from "../store.ts";
import { hangerOps } from "../studio/actions.ts";
import { Choice, Field, Position, Toggle } from "./InspectorPanel.tsx";

interface Style {
  finishRecipe: FinishRecipe;
  side: BoardSide;
  point: Point2D;
}
function addArt(style: Style, geometry: ArtGeometry, anchorComponentId?: string) {
  const { side, finishRecipe } = style;
  const art: ArtItem = {
    id: crypto.randomUUID(),
    side,
    finishRecipe,
    geometry,
    anchorComponentId,
    isolatedCopper: true,
  };
  if (studio.edit([{ op: "add-art", art }])) {
    studio.update({ selection: [art.id] });
  }
}
function dial(style: Style) {
  const { selection } = studio.getState();
  const part = studio.doc.components.find((p) => selection.includes(p.id));
  if (!part) {
    return;
  }
  addArt(
    style,
    {
      kind: "radial-ticks",
      count: 41,
      cx: part.x,
      cy: part.y,
      innerRadiusMm: 9,
      outerRadiusMm: 10,
      startAngleDeg: -60,
      endAngleDeg: 240,
      majorEvery: 5,
      majorLengthMm: 2,
      strokeWidthMm: 0.2,
    },
    part.id,
  );
}
function ruler(style: Style) {
  addArt(style, {
    ...style.point,
    kind: "linear-ruler",
    lengthMm: 20,
    count: 21,
    rotDeg: 0,
    tickHeightMm: 2,
    majorEvery: 5,
    strokeWidthMm: 0.2,
  });
}
function Typography(style: Style) {
  const [text, setText] = useState("DIAL");
  const [fontSizeMm, setFontSizeMm] = useState(2);
  const [pill, setPill] = useState(true);
  const [knockout, setKnockout] = useState(false);
  const geometry: ArtGeometry = {
    ...style.point,
    kind: "text",
    text,
    fontSizeMm,
    pill,
    knockout,
    rotDeg: 0,
  };
  return (
    <>
      <h3>Vector type</h3>
      <div className="pair">
        <label>
          Legend
          <input value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Field label="Size mm" value={fontSizeMm} change={setFontSizeMm} />
      </div>
      <div className="row">
        <Toggle label="Inverted pill" value={pill} change={setPill} />
        <Toggle label="Knockout" value={knockout} change={setKnockout} />
      </div>
      <button type="button" disabled={!text.trim()} onClick={() => addArt(style, geometry)}>
        Add lettering
      </button>
    </>
  );
}
function importItems(items: ArtItem[]) {
  studio.edit(
    items.map((item) => ({
      op: "add-art",
      art: { ...item, id: crypto.randomUUID(), isolatedCopper: true },
    })),
  );
}
function Svg(style: Style) {
  const [text, setText] = useState("");
  const [group, setGroup] = useState("");
  const recipeMap = group ? { [group]: style.finishRecipe } : {};
  const parsed = text
    ? importSanitizedSvg(text, {
        ...style.point,
        side: style.side,
        defaultRecipe: style.finishRecipe,
        recipeMap,
      })
    : null;
  return (
    <>
      <h3>Sanitized SVG</h3>
      <label>
        Group or fill → {style.finishRecipe}
        <input value={group} onChange={(e) => setGroup(e.target.value)} />
      </label>
      <SvgInput text={text} setText={setText} />
      {parsed && !parsed.ok && <p role="alert">{parsed.errors.join(" · ")}</p>}
      {parsed?.ok && (
        <>
          <output>
            {parsed.sizeMm.widthMm.toFixed(2)} × {parsed.sizeMm.heightMm.toFixed(2)} mm ·{" "}
            {[...new Set(parsed.items.map((a) => a.finishRecipe))].join(", ")}
          </output>
          <button type="button" onClick={() => importItems(parsed.items)}>
            Import SVG
          </button>
        </>
      )}
    </>
  );
}
function hanger() {
  studio.edit(hangerOps(studio.doc));
}
export function ArtStudioPanel() {
  const { selection } = useStudioStore();
  const [finishRecipe, setFinishRecipe] = useState<FinishRecipe>("silkscreen");
  const [side, setSide] = useState<BoardSide>("top");
  const [point, setPoint] = useState(() => bboxCenter(contourBBox(studio.doc.board.outline)));
  const style = { side, finishRecipe, point };
  const part = studio.doc.components.find((p) => selection.includes(p.id));
  return (
    <>
      <h3>Art Studio</h3>
      <Choice
        label="Finish recipe"
        value={finishRecipe}
        options={recipes}
        change={setFinishRecipe}
      />
      <Choice label="Side" value={side} options={["top", "bottom"] as const} change={setSide} />
      <Position point={point} change={setPoint} />
      <Lighting /> <Typography {...style} />
      <h3>Motifs</h3>
      <button type="button" disabled={!part} onClick={() => dial(style)}>
        41-tick dial · {part?.ref ?? "Select component"}
      </button>
      <button type="button" onClick={() => ruler(style)}>
        Linear ruler
      </button>
      <button type="button" onClick={() => void attempt(hanger)}>
        Hanger tab + mouse bites
      </button>
      <Svg {...style} />
    </>
  );
}

interface SvgProps {
  text: string;
  setText: (text: string) => void;
}
function SvgInput({ text, setText }: SvgProps) {
  return (
    <>
      <label>
        SVG source
        <textarea value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <label>
        Load SVG
        <input
          type="file"
          accept=".svg"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void attempt(async () => setText(await file.text()));
            }
          }}
        />
      </label>
    </>
  );
}
function Lighting() {
  const { photoMode, backlight } = useStudioStore();
  return (
    <div className="row">
      <Toggle label="Photo" value={photoMode} change={(v) => studio.update({ photoMode: v })} />
      <Toggle
        label="Backlight LED"
        value={backlight}
        change={(v) => studio.update({ backlight: v })}
      />
    </div>
  );
}
