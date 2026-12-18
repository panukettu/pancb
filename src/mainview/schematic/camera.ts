import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type MouseEvent,
} from "react";

import type { Point2D } from "../../types.ts";
import type { Diagram } from "./layout.ts";

interface Focus extends Point2D {
  width: number;
}

interface Camera extends Point2D {
  zoom: number;
}

interface Size {
  width: number;
  height: number;
}

interface Drag extends Point2D {
  start: Camera;
  moved: boolean;
}

function fit({ width, height }: Size, diagram: Diagram): Camera {
  const scale = Math.min((width - 36) / diagram.width, (height - 36) / diagram.height);
  return {
    x: diagram.left + diagram.width / 2,
    y: diagram.height / 2,
    zoom: Math.min(1.6, Math.max(0.01, scale)),
  };
}

function zoomAt(camera: Camera, amount: number, x = 0, y = 0) {
  const zoom = Math.max(0.01, Math.min(5, camera.zoom * amount));
  const delta = 1 / camera.zoom - 1 / zoom;
  return { x: camera.x + x * delta, y: camera.y + y * delta, zoom };
}

function useSheetSize(active: boolean) {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<Size>({ width: 800, height: 600 });
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!active || !svg) {
      return undefined;
    }
    setSize({ width: svg.clientWidth, height: svg.clientHeight });
    const observer = new ResizeObserver(() => {
      if (svg.clientWidth && svg.clientHeight) {
        setSize({ width: svg.clientWidth, height: svg.clientHeight });
      }
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, [active]);
  return { ref, size };
}

function useDrag(camera: Camera, move: (next: Camera) => void) {
  const drag = useRef<Drag | null>(null);
  return {
    onPointerDown: (event: PointerEvent<SVGSVGElement>) => {
      drag.current = { x: event.clientX, y: event.clientY, start: camera, moved: false };
    },
    onPointerMove: (event: PointerEvent<SVGSVGElement>) => {
      const { current } = drag;
      if (!current || !event.buttons) {
        return;
      }
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (current.moved || Math.hypot(dx, dy) > 3) {
        current.moved = true;
        if (event.isTrusted) {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        const { start } = current;
        move({ ...start, x: start.x - dx / start.zoom, y: start.y - dy / start.zoom });
      }
    },
    onClickCapture: (event: MouseEvent) => {
      if (drag.current?.moved) {
        event.stopPropagation();
      }
      drag.current = null;
    },
  };
}

export function useCamera(diagram: Diagram, active: boolean) {
  const { ref, size } = useSheetSize(active);
  const [manual, setManual] = useState<Camera | null>(null);
  const auto = useMemo(() => fit(size, diagram), [size, diagram]);
  const camera = manual ?? auto;
  const { x, y, zoom } = camera;
  const drag = useDrag(camera, setManual);
  useEffect(() => {
    const svg = ref.current;
    if (!svg || !active) {
      return undefined;
    }
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = svg.getBoundingClientRect();
      const dx = event.clientX - bounds.left - bounds.width / 2;
      const dy = event.clientY - bounds.top - bounds.height / 2;
      setManual((current) => zoomAt(current ?? auto, Math.exp(-event.deltaY * 0.003), dx, dy));
    };
    svg.addEventListener("wheel", wheel, { passive: false });
    return () => svg.removeEventListener("wheel", wheel);
  }, [ref, active, auto]);
  return {
    svg: { ref, ...drag },
    transform: `translate(${size.width / 2} ${size.height / 2}) scale(${zoom}) translate(${-x} ${-y})`,
    zoom,
    reset: useCallback(() => setManual(null), []),
    scale: (amount: number) => setManual(zoomAt(camera, amount)),
    focus: ({ x: cx, y: cy, width }: Focus) =>
      setManual({ x: cx, y: cy, zoom: Math.min(1.6, (size.width - 16) / width) }),
  };
}
