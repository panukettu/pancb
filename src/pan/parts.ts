import { z } from "zod";

import { generateFootprint, listFootprintFamilies } from "../shared/footprints/catalog.ts";
import type { FamilyGroup, ParamSpec } from "../shared/footprints/ipc7351.ts";
import {
  applyBoardPatch,
  boardOpSchema,
  boardPatchSchema,
  nmToPoint,
  pointToNm,
} from "../shared/model/index.ts";
import { createComponent } from "../shared/model/placement.ts";
import type {
  BoardDocument,
  BoardOp,
  BoardPatch,
  ComponentInstance,
  EmbeddedFootprint,
} from "../types.ts";

const id = z.string().min(1);
const param = z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]);
const placement = z.strictObject({
  op: z.literal("place-part"),
  familyId: id,
  at: z
    .union([
      z.strictObject({ x: z.number(), y: z.number() }),
      z.strictObject({ relativeTo: id, dx: z.number(), dy: z.number() }),
    ])
    .optional(),
  params: z.record(id, param).optional(),
  pinNets: z.record(id, id).optional(),
  value: id.optional(),
  side: z.enum(["top", "bottom"]).optional(),
  rotDeg: z.number().optional(),
});

export const proposalSchema = boardPatchSchema.extend({
  ops: z.array(z.discriminatedUnion("op", [boardOpSchema, placement])),
});

type Placement = z.infer<typeof placement>;
export type Proposal = z.infer<typeof proposalSchema>;

const families = listFootprintFamilies();
const prefixes: Record<FamilyGroup, string> = {
  connectors: "J",
  "smd-passives": "R",
  "tht-passives": "R",
  "leaded-ics": "U",
  arrays: "U",
  discretes: "U",
  mechanical: "H",
  hmi: "SW",
};

function variant(spec: ParamSpec) {
  if (spec.kind === "enum") {
    const other = spec.options.filter((option) => option !== spec.default);
    return `${spec.key}=${JSON.stringify([spec.default, ...other])}`;
  }
  if (spec.kind === "number") {
    const step = spec.multipleOf ? ` step ${spec.multipleOf}` : "";
    return `${spec.key}=${spec.default}(${spec.min}..${spec.max}${step})`;
  }
  return `${spec.key}=${JSON.stringify(spec.default)}`;
}

export const catalog = families
  .map(({ id: familyId, label, params }) => {
    const variants = params.filter(
      (p) => p.key !== "density" && (p.kind !== "number" || p.multipleOf || p.key === "pitch"),
    );
    return [familyId, label, ...variants.map(variant)].join(" ");
  })
  .join("\n");

function numericOption(options: string[], value: number) {
  const [match, other] = options.filter(
    (option) => /^-?\d+(?:\.\d+)?$/u.test(option) && Number(option) === value,
  );
  return match !== undefined && other === undefined ? match : value;
}

function placementParams(specs: ParamSpec[], input: Placement["params"]) {
  const params = { ...input };
  for (const spec of specs) {
    const value = params[spec.key];
    if (spec.kind === "enum" && typeof value === "number") {
      params[spec.key] = numericOption(spec.options, value);
    }
  }
  return params;
}

function catalogPart({ familyId, params }: Placement) {
  const family = families.find((f) => f.id === familyId);
  if (!family) {
    throw new Error(`Unknown footprint family ${familyId}`);
  }
  const generated = generateFootprint(familyId, placementParams(family.params, params));
  return { prefix: prefixes[family.group], generated };
}

export function validatePinNets(
  doc: BoardDocument,
  fp: EmbeddedFootprint,
  pinNets: ComponentInstance["pinNets"],
) {
  for (const [pin, netId] of Object.entries(pinNets)) {
    if (!fp.pads.some((pad) => pad.number === pin && pad.mount !== "npth")) {
      throw new Error(`Unknown pin ${pin} on ${fp.name}`);
    }
    if (!doc.nets.some((net) => net.id === netId)) {
      throw new Error(`Unknown net ${netId} for pin ${pin} on ${fp.name}.`);
    }
  }
}

function placementOrigin(board: BoardDocument, at: Placement["at"]) {
  if (!at || !("relativeTo" in at)) {
    return at;
  }
  const anchor = [...board.components, ...board.board.mountingHoles].find(
    (part) => part.id === at.relativeTo,
  );
  if (!anchor) {
    throw new Error(`Unknown placement anchor ${at.relativeTo}`);
  }
  return nmToPoint(pointToNm({ x: anchor.x + at.dx, y: anchor.y + at.dy }));
}

function placePart(board: BoardDocument, request: Placement, ops: BoardOp[]): BoardDocument {
  const { prefix, generated } = catalogPart(request);
  const embedded = board.footprints[generated.id];
  const footprint = embedded ?? generated;
  const { side, rotDeg, value, pinNets } = request;
  if (pinNets) {
    validatePinNets(board, footprint, pinNets);
  }
  const at = placementOrigin(board, request.at);
  const component = createComponent(board, footprint, { prefix, at, side, rotDeg, value, pinNets });
  if (!embedded) {
    ops.push({ op: "upsert-footprint", footprint: generated });
  }
  ops.push({ op: "add-component", component });
  return {
    ...board,
    footprints: embedded ? board.footprints : { ...board.footprints, [generated.id]: generated },
    components: [...board.components, component],
  };
}

function boardAfterEdits(doc: BoardDocument, patch: BoardPatch) {
  const result = applyBoardPatch(doc, patch);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.document;
}

export function resolveProposal(doc: BoardDocument, proposal: Proposal): BoardPatch {
  const ops = proposal.ops.filter((op) => op.op !== "place-part");
  const placements = proposal.ops.filter((op) => op.op === "place-part");
  const patch = { ...proposal, ops };
  let board = placements.length && ops.length ? boardAfterEdits(doc, patch) : doc;
  for (const request of placements) {
    board = placePart(board, request, ops);
  }
  return patch;
}
