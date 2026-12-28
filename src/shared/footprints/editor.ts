import type {
  BBox2D,
  BoardDocument,
  BoardLayer,
  CopperLayer,
  EmbeddedFootprint,
  FootprintGraphic,
  MountType,
  Pad,
  PadMount,
  Transform3D,
} from "../../types.ts";
import { polygonArea } from "../model/geometry.ts";
import {
  COURTYARD_WIDTH,
  NPTH_LAYERS,
  SMD_LAYERS,
  THT_LAYERS,
  boxContains,
  courtyardOf,
  padBox,
  primitiveBounds,
  rectGraphic,
  slug,
} from "./ipc7351.ts";

export interface CustomFootprintInit {
  name: string;
  id?: string;
  family?: string;
}

export function createCustomFootprint(init: CustomFootprintInit): EmbeddedFootprint {
  return {
    id: init.id ?? `custom-${slug(init.name)}`,
    name: init.name,
    family: init.family ?? "custom",
    mount: "mechanical",
    verified: false,
    jlcpcbRotationOffsetDeg: 0,
    courtyard: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    pads: [],
    graphics: [],
    model3d: { bodyHeightMm: 0, envelopes: [], detailed: [], cutoutTools: [] },
    provenance: { source: "editor" },
  };
}

/** Pads typed in the editor; layers default from the mount and rotation defaults to 0°. */
export type EditorPadInput = Omit<Pad, "layers" | "rotDeg"> &
  Partial<Pick<Pad, "layers" | "rotDeg">>;

const DEFAULT_LAYERS: Record<PadMount, BoardLayer[]> = {
  smd: SMD_LAYERS,
  tht: THT_LAYERS,
  npth: NPTH_LAYERS,
};

export function deriveMount(pads: Pad[]): MountType {
  const smd = pads.some((pad) => pad.mount === "smd");
  const tht = pads.some((pad) => pad.mount === "tht");
  if (smd && tht) {
    return "hybrid";
  }
  if (tht) {
    return "tht";
  }
  return smd ? "smd" : "mechanical";
}

export type IssueSeverity = "error" | "warning";

export interface FootprintIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
  padIndex?: number;
}

interface PadRule {
  code: string;
  severity: IssueSeverity;
  message: string;
  broken: (pad: Pad) => boolean;
}

const isCopper = (layer: BoardLayer): layer is CopperLayer => layer.endsWith(".Cu");
const drillOf = (pad: Pad): number => pad.drillMm ?? 0;

const PAD_RULES: PadRule[] = [
  {
    code: "pad-size",
    severity: "error",
    message: "pad width and height must be positive",
    broken: (pad) => !(pad.widthMm > 0 && pad.heightMm > 0),
  },
  {
    code: "missing-drill",
    severity: "error",
    message: "through-hole and NPTH pads need a drill",
    broken: (pad) => pad.mount !== "smd" && !(drillOf(pad) > 0),
  },
  {
    code: "smd-drill",
    severity: "error",
    message: "SMD pads cannot have a drill",
    broken: (pad) => pad.mount === "smd" && pad.drillMm !== undefined,
  },
  {
    code: "annular-ring",
    severity: "error",
    message: "drill leaves no annular ring",
    broken: (pad) => pad.mount === "tht" && drillOf(pad) >= Math.min(pad.widthMm, pad.heightMm),
  },
  {
    code: "slot-length",
    severity: "error",
    message: "slot length must be at least the drill width",
    broken: (pad) => pad.slotLengthMm !== undefined && pad.slotLengthMm < drillOf(pad),
  },
  {
    code: "slot-ring",
    severity: "error",
    message: "plated slot leaves no copper at its ends",
    broken: (pad) =>
      pad.mount === "tht" && (pad.slotLengthMm ?? 0) >= Math.max(pad.widthMm, pad.heightMm),
  },
  {
    code: "polygon-points",
    severity: "error",
    message: "polygon pads need at least three points",
    broken: (pad) => pad.shape === "polygon" && (pad.polygon?.length ?? 0) < 3,
  },
  {
    code: "roundrect-ratio",
    severity: "error",
    message: "roundrect ratio must be within 0–0.5",
    broken: (pad) =>
      pad.shape === "roundrect" &&
      !((pad.roundRectRatio ?? 0.25) >= 0 && (pad.roundRectRatio ?? 0.25) <= 0.5),
  },
  {
    code: "trapezoid-delta",
    severity: "error",
    message: "trapezoid delta must be smaller than the pad",
    broken: (pad) =>
      pad.shape === "trapezoid" &&
      Math.abs(pad.trapezoidDeltaMm ?? 0) >= Math.min(pad.widthMm, pad.heightMm),
  },
  {
    code: "paste-grid",
    severity: "error",
    message: "paste grid needs at least one row and column",
    broken: (pad) =>
      pad.pasteSegmented !== undefined &&
      (pad.pasteSegmented.rows < 1 || pad.pasteSegmented.cols < 1),
  },
  {
    code: "no-copper",
    severity: "error",
    message: "SMD and plated pads need a copper layer",
    broken: (pad) => pad.mount !== "npth" && !pad.layers.some(isCopper),
  },
  {
    code: "npth-copper",
    severity: "warning",
    message: "NPTH pad carries copper layers",
    broken: (pad) => pad.mount === "npth" && pad.layers.some(isCopper),
  },
  {
    code: "shared-pins",
    severity: "error",
    message:
      "shared pad pinNumbers must list at least two distinct non-empty pins including pad.number on a plated/SMD pad",
    broken: (pad) => {
      if (pad.pinNumbers === undefined) {
        return false;
      }
      const unique = new Set(pad.pinNumbers);
      return (
        pad.mount === "npth" ||
        pad.pinNumbers.length < 2 ||
        unique.size !== pad.pinNumbers.length ||
        pad.pinNumbers.some((pin) => pin.length === 0) ||
        !unique.has(pad.number)
      );
    },
  },
];

function padIssues(pad: Pad, padIndex: number): FootprintIssue[] {
  return PAD_RULES.filter((rule) => rule.broken(pad)).map((rule) => ({
    code: rule.code,
    severity: rule.severity,
    message: `pad ${padIndex} "${pad.number}": ${rule.message}`,
    padIndex,
  }));
}

function courtyardIssues(footprint: EmbeddedFootprint): FootprintIssue[] {
  return footprint.pads.flatMap((pad, padIndex) =>
    boxContains(footprint.courtyard, padBox(pad))
      ? []
      : [
          {
            code: "courtyard",
            severity: "error" as const,
            message: `pad ${padIndex} "${pad.number}" lies outside the courtyard`,
            padIndex,
          },
        ],
  );
}

export function copperGraphicIssue(fp: EmbeddedFootprint) {
  for (const { layer } of fp.graphics) {
    if (isCopper(layer)) {
      return {
        layer,
        code: "unsupported-copper-graphic",
        severity: "error" as const,
        message: `Unsupported copper graphic on ${layer} in ${fp.name}. Replace it with a pad or remove it.`,
      };
    }
  }
  return undefined;
}

export function checkFootprintCopper(doc: BoardDocument) {
  for (const part of doc.components) {
    const fp = doc.footprints[part.footprintId];
    const problem = fp && copperGraphicIssue(fp);
    if (problem) {
      throw new Error(`${part.ref} ${problem.message}`);
    }
  }
}

function visibleGraphic(g: FootprintGraphic) {
  if (!/\.(?:SilkS|Paste|Mask)$/u.test(g.layer)) {
    return false;
  }
  return g.kind === "text" ? Boolean(g.text?.trim()) && (g.fontSizeMm ?? 1) > 0 : visibleShape(g);
}

function visibleShape(g: FootprintGraphic) {
  if (!g.fill && g.widthMm <= 0) {
    return false;
  }
  if (g.kind === "circle") {
    return (g.radiusMm ?? 0) > 0;
  }
  return visiblePath(g);
}

function visiblePath(g: FootprintGraphic) {
  const points = g.points ?? [];
  const [a, b] = points;
  if (!a || !b) {
    return false;
  }
  if (g.kind === "line") {
    return a.x !== b.x || a.y !== b.y;
  }
  if (g.kind === "rect") {
    return a.x !== b.x && a.y !== b.y;
  }
  return polygonArea(points) > 0;
}

export function validateFootprint(footprint: EmbeddedFootprint): FootprintIssue[] {
  const copper = copperGraphicIssue(footprint);
  const empty: FootprintIssue[] =
    footprint.pads.length === 0 && !footprint.graphics.some(visibleGraphic)
      ? [
          {
            code: "no-pads",
            severity: "error",
            message: "footprint has no pads or visible graphics",
          },
        ]
      : [];
  return [
    ...empty,
    ...(copper ? [copper] : []),
    ...footprint.pads.flatMap((pad, index) => padIssues(pad, index)),
    ...courtyardIssues(footprint),
  ];
}

function checkedPad(pad: Pad, index: number): Pad {
  const errors = padIssues(pad, index).filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(errors.map((issue) => issue.message).join("; "));
  }
  return pad;
}

function withPads(footprint: EmbeddedFootprint, pads: Pad[]): EmbeddedFootprint {
  return { ...footprint, pads, mount: deriveMount(pads), verified: false };
}

function padAt(footprint: EmbeddedFootprint, index: number): Pad {
  const pad = footprint.pads[index];
  if (!pad) {
    throw new RangeError(`pad index ${index} is out of range`);
  }
  return pad;
}

export function addEditorPad(
  footprint: EmbeddedFootprint,
  input: EditorPadInput,
): EmbeddedFootprint {
  const pad: Pad = {
    ...input,
    rotDeg: input.rotDeg ?? 0,
    layers: input.layers ?? DEFAULT_LAYERS[input.mount],
  };
  return withPads(footprint, [...footprint.pads, checkedPad(pad, footprint.pads.length)]);
}

/** Patches a pad by index; switching mount without explicit layers resets layers to that mount's defaults. */
export function updateEditorPad(
  footprint: EmbeddedFootprint,
  index: number,
  patch: Partial<Pad>,
): EmbeddedFootprint {
  const current = padAt(footprint, index);
  const remount = patch.mount !== undefined && patch.mount !== current.mount;
  const layers =
    patch.layers ?? (remount ? DEFAULT_LAYERS[patch.mount ?? current.mount] : current.layers);
  const next = checkedPad({ ...current, ...patch, layers }, index);
  return withPads(footprint, footprint.pads.with(index, next));
}

export function removeEditorPad(footprint: EmbeddedFootprint, index: number): EmbeddedFootprint {
  padAt(footprint, index);
  return withPads(
    footprint,
    footprint.pads.filter((_, i) => i !== index),
  );
}

export function setEditorGraphics(
  footprint: EmbeddedFootprint,
  graphics: FootprintGraphic[],
): EmbeddedFootprint {
  return { ...footprint, graphics, verified: false };
}

const isCourtyard = (graphic: FootprintGraphic): boolean =>
  graphic.layer === "F.CrtYd" || graphic.layer === "B.CrtYd";

/** Courtyard = pads ∪ 3D envelopes footprint, grown by the IPC excess and snapped outward. */
export function recomputeCourtyard(
  footprint: EmbeddedFootprint,
  excessMm = 0.25,
): EmbeddedFootprint {
  const boxes: BBox2D[] = [
    ...footprint.pads.map(padBox),
    ...footprint.model3d.envelopes.map(primitiveBounds),
  ];
  if (boxes.length === 0) {
    throw new Error("courtyard needs at least one pad or 3D envelope");
  }
  const courtyard = courtyardOf(boxes, excessMm);
  return {
    ...footprint,
    courtyard,
    graphics: [
      ...footprint.graphics.filter((graphic) => !isCourtyard(graphic)),
      rectGraphic("F.CrtYd", courtyard, COURTYARD_WIDTH),
    ],
    verified: false,
  };
}

export function setFootprint3DOffset(
  footprint: EmbeddedFootprint,
  offset: Transform3D,
): EmbeddedFootprint {
  return { ...footprint, model3d: { ...footprint.model3d, stepOffset: offset }, verified: false };
}

export function markFootprintVerified(footprint: EmbeddedFootprint): EmbeddedFootprint {
  const errors = validateFootprint(footprint).filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(`cannot verify footprint: ${errors.map((issue) => issue.message).join("; ")}`);
  }
  return { ...footprint, verified: true };
}
