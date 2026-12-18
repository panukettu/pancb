import { useRef, type CSSProperties, type PointerEvent, type RefObject } from "react";

import { KeyHint } from "../studio/KeyHint.tsx";
import { cubeOrbit, matchesPreset, type StudioCameraState } from "./camera.ts";
import type { CameraPreset, UnifiedViewportProps } from "./types.ts";

interface CubeProps extends Pick<
  UnifiedViewportProps,
  | "darkStudio"
  | "photoMode"
  | "backlight"
  | "showAirwires"
  | "showCutoutTools"
  | "showParts"
  | "onTogglePhoto"
  | "onToggleBacklight"
  | "onToggleCutouts"
  | "onToggleParts"
> {
  camera: StudioCameraState;
  onOrbit: (camera: StudioCameraState) => void;
  onPreset: (preset: CameraPreset) => void;
  onToggleNets: () => void;
}
const font = "650 10px/1.1 -apple-system, system-ui, sans-serif";
const orientations = [
  ["top", "TOP", "rotateX(0deg)"],
  ["bottom", "BOT", "rotateX(180deg)"],
  ["front", "FRONT", "rotateX(-90deg)"],
  ["iso", "ISO", "rotateY(90deg)"],
  ["iso", "ISO", "rotateY(-90deg)"],
  ["iso", "ISO", "rotateX(90deg)"],
] as const;
function faceStyle(dark: boolean, rotation: string, i: number): CSSProperties {
  const light = ["#fdfcf8", "#dfdfda", "#dadbd8", "#c9cac7", "#babbb9", "#ebebe6"];
  const graphite = ["#444442", "#393937", "#2f2f2c", "#242422", "#333330", "#41413e"];
  return {
    position: "absolute",
    inset: 0,
    backfaceVisibility: "hidden",
    transform: `${rotation} translateZ(26px)`,
    border: "1px solid #83837d80",
    borderRadius: 6,
    touchAction: "none",
    transition: "outline-color 100ms",
    background: `linear-gradient(145deg,#ffffff18,transparent 58%,#0001), ${dark ? graphite[i] : light[i]}`,
    color: dark ? "#fafaf5" : "#363633",
    font,
    letterSpacing: "0.04em",
    padding: 0,
    boxShadow: "inset 0 1px 1px #ffffff60, inset 0 -2px 2px #0002",
  };
}
interface CubeDrag {
  camera: StudioCameraState;
  x: number;
  y: number;
  pointerId: number;
}
type FaceEvent = PointerEvent<HTMLButtonElement>;
function endCubeDrag(gesture: RefObject<CubeDrag | null>, { currentTarget, pointerId }: FaceEvent) {
  if (gesture.current?.pointerId !== pointerId) {
    return;
  }
  gesture.current = null;
  if (currentTarget.hasPointerCapture(pointerId)) {
    currentTarget.releasePointerCapture(pointerId);
  }
}
function useCubeDrag(p: CubeProps) {
  const gesture = useRef<CubeDrag | null>(null);
  const suppressClick = useRef(false);
  return {
    onPointerDown: (e: FaceEvent) => {
      if (!e.isPrimary || e.button !== 0) {
        return;
      }
      const { clientX: x, clientY: y, pointerId } = e;
      e.currentTarget.setPointerCapture(pointerId);
      suppressClick.current = false;
      gesture.current = { camera: p.camera, x, y, pointerId };
    },
    onPointerMove: (e: FaceEvent) => {
      const g = gesture.current;
      if (!g || g.pointerId !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) {
        return;
      }
      const next = cubeOrbit(g.camera, e.clientX - g.x, e.clientY - g.y, suppressClick.current);
      if (next) {
        suppressClick.current = true;
        p.onOrbit(next);
      }
    },
    end: (e: FaceEvent) => endCubeDrag(gesture, e),
    onClick: (preset: CameraPreset, detail: number) => {
      const suppress = suppressClick.current;
      suppressClick.current = false;
      if (!detail || !suppress) {
        p.onPreset(preset);
      }
    },
  };
}
const cubeStyle: CSSProperties = {
  perspective: 320,
  margin: "12px auto 18px",
  width: 52,
  height: 52,
  filter: "drop-shadow(0 5px 5px #1113)",
};
function Cube(p: CubeProps) {
  const { pitchDeg, yawDeg } = p.camera;
  const { onPointerDown, onPointerMove, end, onClick } = useCubeDrag(p);
  return (
    <div style={cubeStyle}>
      <div
        style={{
          height: "100%",
          transformStyle: "preserve-3d",
          transform: `rotateX(${pitchDeg}deg) rotateZ(${yawDeg}deg)`,
        }}
      >
        {orientations.map(([preset, label, rotation], i) => (
          <button
            type="button"
            className="cube-face"
            key={rotation}
            tabIndex={-1}
            style={faceStyle(p.darkStudio, rotation, i)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            onClick={(e) => onClick(preset, e.detail)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
function controlStyle(dark: boolean, active: boolean): CSSProperties {
  const base = dark ? "#282826ea" : "#fffffff2";
  const ink = dark ? "#eaeae5" : "#42423f";
  return {
    font,
    fontSize: 9.5,
    height: 22,
    transition: "box-shadow 120ms",
    color: active ? "white" : ink,
    background: active ? "#c84200" : base,
    border: "1px solid #8080803d",
    boxShadow: "inset 0 1px 0 #ffffff20, 0 1px 3px #0002",
    borderRadius: 7,
    letterSpacing: "0.035em",
    minHeight: 0,
    padding: "4px 2px",
  };
}
function switches(p: CubeProps) {
  const toggles = [
    ["PARTS", p.showParts !== false, p.onToggleParts],
    ["PHOTO", p.photoMode, p.onTogglePhoto],
    ["LED", p.backlight, p.onToggleBacklight],
    ["CUTOUTS", p.showCutoutTools, p.onToggleCutouts],
    ["NETS", p.showAirwires, p.onToggleNets],
  ] as const;
  return (
    <div style={{ display: "grid", gap: 3 }}>
      {toggles.map(([label, active, action]) => (
        <button
          key={label}
          aria-label={label}
          type="button"
          aria-pressed={active}
          style={controlStyle(p.darkStudio, active)}
          onClick={action}
        >
          {label} {label === "PHOTO" && <KeyHint command="view.photoMode" />}
        </button>
      ))}
    </div>
  );
}
export function ViewCube(p: CubeProps) {
  return (
    <div
      className="view-cube"
      style={{ position: "absolute", top: 68, right: 14, width: 92, userSelect: "none" }}
    >
      <style>{cubeCss}</style>
      <Cube {...p} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 3, marginBottom: 6 }}>
        {orientations.slice(0, 4).map(([preset, label]) => {
          const active = matchesPreset(p.camera, preset);
          return (
            <button
              key={preset}
              type="button"
              aria-label={`View ${preset}`}
              aria-pressed={active}
              style={controlStyle(p.darkStudio, active)}
              onClick={() => p.onPreset(preset)}
            >
              {label}
            </button>
          );
        })}
      </div>
      {switches(p)}
    </div>
  );
}

const cubeCss = `
.view-cube button:hover {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.view-cube button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -3px;
}
.view-cube .cube-face { cursor: grab; }
.view-cube .cube-face:active { cursor: grabbing; }
`;
