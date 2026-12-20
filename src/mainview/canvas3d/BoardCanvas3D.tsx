import { useEffect, useRef, useState } from "react";
import {
  Box3,
  Color,
  DirectionalLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  Vector3,
  WebGLRenderer,
  type Group,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

import type { BoardDocument } from "../../types.ts";
import { CanvasToolbar } from "../canvas2d/BoardCanvas2D.tsx";
import { uiFont } from "../canvas2d/spatial.ts";
import { disposeSceneGroup } from "../viewport/board-scene.ts";
import { buildBoard3DGroup, type Board3DOptions } from "./mesh-builder.ts";

export interface BoardCanvas3DProps extends Board3DOptions {
  doc: BoardDocument;
  className?: string;
}
type Preset = "top" | "bottom" | "iso";
const directions = {
  top: new Vector3(0, 0, 1),
  bottom: new Vector3(0, 0, -1),
  iso: new Vector3(0.7, -1, 1.3).normalize(),
};
function illuminate(renderer: WebGLRenderer, scene: Scene) {
  const generator = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = generator.fromScene(room);
  room.dispose();
  generator.dispose();
  scene.environment = environment.texture;
  scene.background = new Color("#15171a");
  const key = new DirectionalLight("#fff5d8", 2.3);
  key.position.set(-2, 3, 5);
  scene.add(key);
  return environment;
}
function fitDistance(bounds: Box3, camera: PerspectiveCamera, direction: Vector3) {
  const half = bounds.getSize(new Vector3()).multiplyScalar(0.5);
  const x = new Vector3().crossVectors(camera.up, direction).normalize();
  const y = new Vector3().crossVectors(direction, x);
  const width = half.dot(new Vector3(Math.abs(x.x), Math.abs(x.y), Math.abs(x.z)));
  const height = half.dot(new Vector3(Math.abs(y.x), Math.abs(y.y), Math.abs(y.z)));
  const depth = half.dot(
    new Vector3(Math.abs(direction.x), Math.abs(direction.y), Math.abs(direction.z)),
  );
  return (
    depth +
    (1.12 * Math.max(height, width / camera.aspect)) / Math.tan((camera.fov * Math.PI) / 360)
  );
}
function aim(camera: PerspectiveCamera, controls: OrbitControls, board: Group, preset: Preset) {
  const bounds = new Box3().setFromObject(board);
  const distance = fitDistance(bounds, camera, directions[preset]);
  bounds.getCenter(controls.target);
  camera.position.copy(controls.target).addScaledVector(directions[preset], distance);
  camera.far = Math.max(1000, distance * 20);
  camera.updateProjectionMatrix();
  controls.maxDistance = camera.far / 2;
  controls.update();
}
function orbit(renderer: WebGLRenderer, scene: Scene, board: Group) {
  const canvas = renderer.domElement;
  const camera = new PerspectiveCamera(38, 1, 0.05, 1000);
  const controls = new OrbitControls(camera, canvas);
  const render = () => renderer.render(scene, camera);
  const resize = new ResizeObserver(() => {
    const w = Math.max(canvas.clientWidth, 1);
    const h = Math.max(canvas.clientHeight, 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  });
  resize.observe(canvas);
  controls.addEventListener("change", render);
  camera.aspect = Math.max(canvas.clientWidth, 1) / Math.max(canvas.clientHeight, 1);
  aim(camera, controls, board, "iso");
  return {
    render,
    preset: (view: Preset) => aim(camera, controls, board, view),
    dispose: () => {
      resize.disconnect();
      controls.removeEventListener("change", render);
      controls.dispose();
    },
  };
}
function viewer(canvas: HTMLCanvasElement, doc: BoardDocument, detail: Board3DOptions["detail"]) {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(globalThis.devicePixelRatio);
  const scene = new Scene();
  const env = illuminate(renderer, scene);
  const board = buildBoard3DGroup(doc, { includeCutoutTools: true, detail });
  scene.add(board);
  const controls = orbit(renderer, scene, board);
  return {
    preset: controls.preset,
    update: (light: boolean, tools: boolean) => {
      const group = board.getObjectByName("Cutout_Tools");
      if (group) {
        group.visible = tools;
      }
      const window = board.getObjectByName("light-window");
      if (window instanceof Mesh && window.material instanceof MeshStandardMaterial) {
        window.material.emissiveIntensity = light ? 1.8 : 0;
        window.material.opacity = light ? 0.93 : 0.63;
      }
      controls.render();
    },
    dispose: () => {
      controls.dispose();
      disposeSceneGroup(board);
      env.dispose();
      renderer.dispose();
    },
  };
}
function release(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}
function unavailable(el: HTMLCanvasElement) {
  const ctx = el.getContext("2d");
  if (ctx) {
    el.width = el.clientWidth;
    el.height = el.clientHeight;
    ctx.font = uiFont("13px");
    ctx.fillStyle = "#a5a6aa";
    ctx.textAlign = "center";
    ctx.fillText("3D requires WebGL2", el.width / 2, el.height / 2);
  }
}
function useViewer(
  doc: BoardDocument,
  detail: Board3DOptions["detail"],
  light: boolean,
  tools: boolean,
) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const active = useRef<ReturnType<typeof viewer> | null>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) {
      return undefined;
    }
    if (!el.getContext("webgl2", { antialias: true })) {
      unavailable(el);
      return () => release(el);
    }
    const instance = viewer(el, doc, detail);
    active.current = instance;
    return () => {
      instance.dispose();
      release(el);
      active.current = null;
    };
  }, [doc, detail]);
  useEffect(() => {
    active.current?.update(light, tools);
  }, [doc, detail, light, tools]);
  return { canvas, active };
}
export function BoardCanvas3D({
  doc,
  className,
  detail = "detailed",
  backlight = false,
  includeCutoutTools = false,
}: BoardCanvas3DProps) {
  const [light, setLight] = useState(backlight);
  const [tools, setTools] = useState(includeCutoutTools);
  const { canvas, active } = useViewer(doc, detail, light, tools);
  return (
    <div
      className={className}
      style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}
    >
      <CanvasToolbar label="3D view">
        {(["top", "bottom", "iso"] as const).map((view) => (
          <button type="button" key={view} onClick={() => active.current?.preset(view)}>
            {view}
          </button>
        ))}
        <button type="button" aria-pressed={light} onClick={() => setLight(!light)}>
          Backlight
        </button>
        <button type="button" aria-pressed={tools} onClick={() => setTools(!tools)}>
          Cutout_Tools
        </button>
      </CanvasToolbar>
      <canvas
        aria-label="3D board assembly"
        ref={canvas}
        style={{ background: "#15171a", width: "100%", flex: 1, minHeight: 0, touchAction: "none" }}
      />
    </div>
  );
}
