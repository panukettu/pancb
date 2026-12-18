import { useState } from "react";

import { bboxCenter } from "../../shared/art/geometry.ts";
import { generateHangerTabFeature, importSanitizedSvg } from "../../shared/art/index.ts";
import { contourBBox } from "../../shared/model/index.ts";
import type {
  ArtGeometry,
  ArtItem,
  BoardOp,
  BoardSide,
  ClosedContour,
  FinishRecipe,
  Point2D,
} from "../../types.ts";
import { attempt, recipes, studio, useStudioStore } from "../store.ts";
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
function tabOutline(shape: ClosedContour, tab: Point2D[], y: number) {
  const { edges, start } = shape;
  const index = edges.findIndex(
    (e, i) => e.kind === "line" && e.to.y === y && (edges[i - 1]?.to ?? start).y === y,
  );
  const from = edges[index - 1]?.to ?? start;
  const to = edges[index]?.to;
  const { x } = bboxCenter(contourBBox(shape));
  if (!to || Math.min(from.x, to.x) > x - 7 || Math.max(from.x, to.x) < x + 7) {
    throw new Error("Hanger requires a 14 mm straight top edge");
  }
  const path = [...tab.slice(1), ...tab.slice(0, 1)];
  const points = from.x > to.x ? path : path.toReversed();
  const insert = points.map((p) => ({ kind: "line" as const, to: p }));
  return { start, edges: edges.toSpliced(index, 0, ...insert) };
}
function hanger() {
  const { outline } = studio.doc.board;
  const bounds = contourBBox(outline);
  const { x } = bboxCenter(bounds);
  const y = bounds.maxY;
  const tab = generateHangerTabFeature({
    id: crypto.randomUUID(),
    x,
    y,
    rotDeg: 0,
    widthMm: 14,
    heightMm: 9,
    bitePitchMm: Math.max(0.8, studio.doc.rules.minHoleToHoleMm + 0.55),
  });
  const ops: BoardOp[] = [
    { op: "set-outline", outline: tabOutline(outline, tab.outline, y) },
    { op: "add-panel-feature", feature: tab.tab },
  ];
  for (const hole of tab.drills) {
    ops.push({ op: "add-mounting-hole", hole });
  }
  for (const slot of tab.slots) {
    ops.push({ op: "add-slot", slot });
  }
  studio.edit(ops);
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
