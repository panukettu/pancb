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

interface SwatchOption<T extends string> {
  value: T;
  label: string;
  color: string;
}
const MASK_OPTIONS: readonly SwatchOption<MaskColor>[] = [
  { value: "matte-black", label: "Matte Black", color: MASK["matte-black"] },
  { value: "black", label: "Black", color: MASK.black },
  { value: "green", label: "Green", color: MASK.green },
  { value: "white", label: "White", color: MASK.white },
  { value: "matte-white", label: "Matte White", color: MASK["matte-white"] },
  { value: "red", label: "Red", color: MASK.red },
  { value: "blue", label: "Blue", color: MASK.blue },
  { value: "yellow", label: "Yellow", color: MASK.yellow },
  { value: "purple", label: "Purple", color: MASK.purple },
];
const FINISH_OPTIONS: readonly SwatchOption<SurfaceFinish>[] = [
  { value: "enig", label: "ENIG Gold", color: FINISH.enig },
  { value: "hasl", label: "HASL", color: FINISH.hasl },
  { value: "hasl-leadfree", label: "Lead-free HASL", color: FINISH["hasl-leadfree"] },
  { value: "osp", label: "OSP Copper", color: FINISH.osp },
];
const SILK_OPTIONS: readonly SwatchOption<SilkColor>[] = [
  { value: "white", label: "White", color: SILK.white },
  { value: "black", label: "Black", color: SILK.black },
  { value: "yellow", label: "Yellow", color: SILK.yellow },
];

function run(build: () => BoardOp[]) {
  void attempt(() => commit(build()));
}
function matchesPreset(stackup: Stackup, preset: FinishPreset) {
  return (
    stackup.maskColor === preset.maskColor &&
    stackup.finish === preset.finish &&
    stackup.silkColor === preset.silkColor
  );
}
interface SampleProps {
  maskColor: MaskColor;
  finish: SurfaceFinish;
  silkColor: SilkColor;
}
function FinishSample({ maskColor, finish, silkColor }: SampleProps) {
  return (
    <i className="finish-sample" style={{ backgroundColor: MASK[maskColor] }} aria-hidden="true">
      <i className="finish-metal" style={{ backgroundColor: FINISH[finish] }} />
      <i className="finish-silk" style={{ backgroundColor: SILK[silkColor] }} />
    </i>
  );
}
interface PresetProps {
  preset: FinishPreset;
  stackup: Stackup;
  onSelect: () => void;
}
function PresetSwatch({ preset, stackup, onSelect }: PresetProps) {
  return (
    <button
      type="button"
      className="card preset"
      aria-pressed={matchesPreset(stackup, preset)}
      onClick={() => {
        onSelect();
        run(() => presetOps(preset));
      }}
    >
      <FinishSample
        maskColor={preset.maskColor}
        finish={preset.finish}
        silkColor={preset.silkColor}
      />
      <span>{preset.label}</span>
    </button>
  );
}
interface PickerRowProps<T extends string> {
  label: string;
  value: T;
  options: readonly SwatchOption<T>[];
  onPick: (value: T) => void;
}
function SwatchRow<T extends string>({ label, value, options, onPick }: PickerRowProps<T>) {
  return (
    <div className="custom-row">
      <span className="custom-label">{label}</span>
      <div className="chips">
        {options.map((opt) => (
          <button
            type="button"
            key={opt.value}
            className="key"
            aria-pressed={opt.value === value}
            onClick={() => onPick(opt.value)}
          >
            <i className="swatch" style={{ background: opt.color }} />
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
function setStackup(patch: Partial<Stackup>) {
  run(() => [{ op: "set-stackup", stackup: patch }]);
}
interface CustomFinishProps {
  stackup: Stackup;
}
function CustomFinish({ stackup }: CustomFinishProps) {
  return (
    <div className="custom-finish">
      <SwatchRow
        label="Solder mask"
        value={stackup.maskColor}
        options={MASK_OPTIONS}
        onPick={(maskColor) => setStackup({ maskColor })}
      />
      <SwatchRow
        label="Copper finish"
        value={stackup.finish}
        options={FINISH_OPTIONS}
        onPick={(finish) => setStackup({ finish })}
      />
      <SwatchRow
        label="Silkscreen"
        value={stackup.silkColor}
        options={SILK_OPTIONS}
        onPick={(silkColor) => setStackup({ silkColor })}
      />
    </div>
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
function BoardFinish({ stackup }: CustomFinishProps) {
  const isCustomStackup = !FINISH_PRESETS.some((p) => matchesPreset(stackup, p));
  const [customOpen, setCustomOpen] = useState(false);
  const showCustom = customOpen || isCustomStackup;
  return (
    <>
      <h3>Board finish</h3>
      <div className="cards">
        {FINISH_PRESETS.map((p) => (
          <PresetSwatch
            key={p.label}
            preset={p}
            stackup={stackup}
            onSelect={() => setCustomOpen(false)}
          />
        ))}
        <button
          type="button"
          className="card preset"
          aria-pressed={showCustom}
          onClick={() => setCustomOpen((open) => !open)}
        >
          <FinishSample
            maskColor={stackup.maskColor}
            finish={stackup.finish}
            silkColor={stackup.silkColor}
          />
          <span>Custom</span>
        </button>
      </div>
      {showCustom && <CustomFinish stackup={stackup} />}
    </>
  );
}
export function VisualFinishDock() {
  const { project } = useStudioStore();
  const [recipe, setRecipe] = useState<FinishRecipe>("enig-gold");
  return (
    <Sheet title="Finish & Art">
      <BoardFinish stackup={project.document.stackup} />
      <h3>Finish recipe</h3>
      <Recipes recipe={recipe} setRecipe={setRecipe} />
      <Motifs recipe={recipe} />
      <Dropzone recipe={recipe} />
    </Sheet>
  );
}
