import { useState } from "react";

import type {
  BoardOp,
  FinishRecipe,
  MaskColor,
  SilkColor,
  Stackup,
  SurfaceFinish,
} from "../../types.ts";
import { attempt, studio, useStudioStore } from "../store.ts";
import {
  FINISH_PRESETS,
  RECIPE_SWATCHES,
  hangerOps,
  presetOps,
  staggerPoint,
  svgImportOps,
} from "./actions.ts";
import { Sheet } from "./Sheet.tsx";
import { commit, shellState } from "./shell-store.ts";
import {
  SILKSCREEN_MARKS,
  type SilkscreenMarkKind,
  silkscreenMarkOps,
} from "./silkscreen-marks.ts";
import type { FinishPreset } from "./types.ts";

const MASK: Record<MaskColor, string> = {
  "matte-black": "#1d1d1b",
  black: "#0f0f0e",
  green: "#1f5c3a",
  white: "#f6f5f0",
  "matte-white": "#e9e7e0",
  red: "#b8291f",
  blue: "#1d2f5c",
  yellow: "#e3c12f",
  purple: "#4d2a73",
};
const FINISH: Record<SurfaceFinish, string> = {
  enig: "#d9a938",
  hasl: "#c9c9c4",
  "hasl-leadfree": "#d4d4cf",
  osp: "#c87533",
};
const SILK: Record<SilkColor, string> = { white: "#f4f3ee", black: "#111110", yellow: "#f2d33c" };

function run(build: () => BoardOp[]) {
  void attempt(() => commit(build()));
}
interface PresetProps {
  preset: FinishPreset;
  stackup: Stackup;
}
function PresetSwatch({ preset, stackup }: PresetProps) {
  const active =
    stackup.maskColor === preset.maskColor &&
    stackup.finish === preset.finish &&
    stackup.silkColor === preset.silkColor;
  return (
    <button
      type="button"
      className="card preset"
      aria-pressed={active}
      onClick={() => run(() => presetOps(preset))}
    >
      <i
        className="finish-sample"
        style={{ backgroundColor: MASK[preset.maskColor] }}
        aria-hidden="true"
      >
        <i className="finish-metal" style={{ backgroundColor: FINISH[preset.finish] }} />
        <i className="finish-silk" style={{ backgroundColor: SILK[preset.silkColor] }} />
      </i>
      <span>{preset.label}</span>
    </button>
  );
}
interface RecipeProps {
  recipe: FinishRecipe;
  setRecipe: (r: FinishRecipe) => void;
}
function Recipes({ recipe, setRecipe }: RecipeProps) {
  return (
    <div className="cards recipes">
      {RECIPE_SWATCHES.map((s) => (
        <button
          type="button"
          key={s.recipe}
          className="card"
          aria-pressed={s.recipe === recipe}
          onClick={() => setRecipe(s.recipe)}
        >
          <i className="swatch large" style={{ background: s.color }} />
          <span>{s.label}</span>
        </button>
      ))}
    </div>
  );
}
function addMark(kind: SilkscreenMarkKind, recipe: FinishRecipe) {
  const { selection } = studio.getState();
  const selectedArt = studio.doc.art.find((a) => selection.includes(a.id));
  const part =
    studio.doc.components.find((c) => selection.includes(c.id)) ??
    studio.doc.components.find((c) => c.id === selectedArt?.anchorComponentId);
  const side = part?.side ?? shellState().activeSide;
  const point = part ? undefined : staggerPoint(studio.doc);
  run(() => silkscreenMarkOps(kind, { doc: studio.doc, recipe, side, part, point }));
}
async function importSvg(file: File, recipe: FinishRecipe) {
  const text = await file.text();
  commit(svgImportOps(text, staggerPoint(studio.doc), shellState().activeSide, recipe));
}
function Motifs({ recipe }: Pick<RecipeProps, "recipe">) {
  return (
    <>
      <h3>Silkscreen &amp; art marks</h3>
      <div className="chips">
        {SILKSCREEN_MARKS.map((mark) => (
          <button
            type="button"
            key={mark.kind}
            className="key"
            onClick={() => addMark(mark.kind, recipe)}
          >
            {mark.buttonLabel}
          </button>
        ))}
        <button type="button" className="key" onClick={() => run(() => hangerOps(studio.doc))}>
          + Hanger Tab
        </button>
      </div>
    </>
  );
}
function Dropzone({ recipe }: Pick<RecipeProps, "recipe">) {
  return (
    <label className="dropzone">
      Drop sanitized SVG
      <input
        type="file"
        accept=".svg"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.currentTarget.value = "";
          if (file) {
            void attempt(async () => importSvg(file, recipe));
          }
        }}
      />
    </label>
  );
}
export function VisualFinishDock() {
  const { project } = useStudioStore();
  const [recipe, setRecipe] = useState<FinishRecipe>("enig-gold");
  return (
    <Sheet title="Finish & Art">
      <h3>Board finish</h3>
      <div className="cards">
        {FINISH_PRESETS.map((p) => (
          <PresetSwatch key={p.label} preset={p} stackup={project.document.stackup} />
        ))}
      </div>
      <h3>Finish recipe</h3>
      <Recipes recipe={recipe} setRecipe={setRecipe} />
      <Motifs recipe={recipe} />
      <Dropzone recipe={recipe} />
    </Sheet>
  );
}
