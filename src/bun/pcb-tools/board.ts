import { z } from "zod";

import { renderBoardPng } from "../../kernel/render-png.ts";
import { resolveAnchoredArt } from "../../shared/art/motifs.ts";
import { boardItems } from "../../shared/model/schema.ts";
import {
  boxesOverlap,
  copperBounds,
  getBoardCopper,
  nm,
  copperLayers,
} from "../../shared/routing/connectivity.ts";
import type { ArtItem, BoardDocument, Point2D } from "../../types.ts";
import { edit, fail, id, location, native, stamp, tool } from "./contract.ts";
import { describe, findComponent } from "./parts.ts";

const region = native.footprints.valueType.shape.courtyard.refine(
  (box) => box.minX < box.maxX && box.minY < box.maxY,
  "Region needs positive width and height",
);
const silk = native.art.element.shape;
const label = z.strictObject({
  text: id,
  at: location,
  side: silk.side,
  fontSizeMm: z.number().positive(),
  rotDeg: z.number().default(0),
});
const zone = native.routes.shape.zones.element.omit({ filledPolygons: true }).partial({ id: true });

function labelArt(doc: BoardDocument, input: z.infer<typeof label>, op: number): ArtItem {
  const { at, side, fontSizeMm, rotDeg } = input;
  const anchor =
    "relativeTo" in at ? findComponent(doc, at.relativeTo, op, "at.relativeTo") : undefined;
  const offset = "relativeTo" in at ? { x: at.dx, y: at.dy } : undefined;
  const point = "relativeTo" in at ? { x: 0, y: 0 } : at;
  return {
    id: crypto.randomUUID(),
    side,
    finishRecipe: "silkscreen",
    anchorComponentId: anchor?.id,
    anchorOffset: offset,
    geometry: { kind: "text", text: input.text, ...point, fontSizeMm, rotDeg },
  };
}

function inside(at: Point2D, box?: z.infer<typeof region>) {
  return !box || (at.x >= box.minX && at.x <= box.maxX && at.y >= box.minY && at.y <= box.maxY);
}

function areaItems(doc: BoardDocument, box?: z.infer<typeof region>) {
  if (!box) {
    return undefined;
  }
  const bounds = {
    left: nm(box.minX),
    top: nm(box.minY),
    right: nm(box.maxX),
    bottom: nm(box.maxY),
  };
  const route = getBoardCopper(doc).route.filter((i) => boxesOverlap(copperBounds(i), bounds));
  return new Set(route.map((i) => i.id));
}

function baseCopper(doc: BoardDocument | null) {
  return new Set(
    [...(doc?.routes.tracks ?? []), ...(doc?.routes.vias ?? [])].map((item) => item.id),
  );
}

function inspect(doc: BoardDocument, base: BoardDocument | null, box?: z.infer<typeof region>) {
  const { stackup, board, rules, nets, keepouts, routes } = doc;
  const selected = areaItems(doc, box);
  const fixed = baseCopper(base);
  const tracks = routes.tracks
    .filter((t) => !selected || selected.has(t.id))
    .map((t) => ({ ...t, draft: !fixed.has(t.id) }));
  const vias = routes.vias
    .filter((v) => !selected || selected.has(v.id))
    .map((v) => ({ ...v, draft: !fixed.has(v.id) }));
  const components = doc.components
    .map((c) => describe(doc, c))
    .filter((c) => inside(c, box) || selected?.has(c.id));
  const zones = routes.zones.map(({ filledPolygons, ...z }) => ({
    ...z,
    filled: filledPolygons !== undefined,
  }));
  const labels = doc.art
    .filter((a) => a.geometry.kind === "text")
    .map((a) => resolveAnchoredArt(doc, a))
    .filter((a) => a.geometry.kind === "text" && inside(a.geometry, box));
  return {
    stackup,
    outline: board.outline,
    board,
    rules,
    nets,
    components,
    keepouts,
    zones,
    labels,
    tracks,
    vias,
  };
}

function upsert(doc: BoardDocument, request: z.infer<typeof zone>) {
  if (!doc.nets.some((net) => net.id === request.netId)) {
    fail("unknown_net", "Select a net ID from inspect_board.", "zone.netId", request.netId);
  }
  if (!copperLayers(doc).includes(request.layer)) {
    fail("invalid_layer", "Select a copper layer from this stackup.", "zone.layer", request.layer);
  }
  if (request.id && !doc.routes.zones.some((item) => item.id === request.id)) {
    fail("unknown_zone", "Omit id to create a zone.", "zone.id", request.id);
  }
  return { ...request, id: request.id ?? crypto.randomUUID() };
}

export const boardTools = {
  inspect_board: tool(
    "Discover the active draft ID and version, layout, nets, rules, selection and checks. Region filters components, labels and routed copper in mm.",
    z.strictObject({ region: region.optional() }),
    ({ snapshot, selection, drafts }, args) => ({
      data: {
        ...inspect(snapshot.document, drafts.getBaseDocument(), args.region),
        phase: snapshot.phase,
        counts: snapshot.counts,
        drc: snapshot.drc,
        selection,
      },
    }),
  ),
  inspect_selection: tool(
    "Inspect selected board items. Null selection means no selection source is attached.",
    z.strictObject({}),
    ({ selection, snapshot }) => {
      const selected = new Set(selection);
      const items = boardItems(snapshot.document).filter((i) => selected.has(i.id));
      return { data: { selection, items } };
    },
  ),
  set_outline: edit(
    "Replace the closed board outline in mm. The final edge must return to start.",
    stamp.extend({ outline: native.board.shape.outline }),
    (_, args) => ({
      ops: [{ op: "set-outline", outline: args.outline }],
      data: { outline: args.outline },
    }),
  ),
  add_labels: edit(
    "Add silkscreen text in mm at board coordinates or relative to a component's local origin.",
    stamp.extend({ labels: z.array(label).min(1) }),
    ({ workingDocument }, args) => {
      const labels = args.labels.map((l, i) => labelArt(workingDocument, l, i));
      return {
        ops: labels.map((art) => ({ op: "add-art", art })),
        data: { labels: labels.map((a) => resolveAnchoredArt(workingDocument, a)) },
      };
    },
  ),
  upsert_zone: edit(
    "Create or replace a copper zone. Omit id to create. Geometry in mm.",
    stamp.extend({ zone }),
    ({ workingDocument }, args) => {
      const resolved = upsert(workingDocument, args.zone);
      return { ops: [{ op: "upsert-zone", zone: resolved }], data: { zone: resolved } };
    },
  ),
  render_board: tool(
    "Render a top or bottom PNG of the draft or a region in mm.",
    z.strictObject({
      side: silk.side,
      region: region.optional(),
      width: z.int().min(64).max(2048).default(1024),
      height: z.int().min(64).max(2048).default(768),
    }),
    ({ snapshot }, args) => ({
      data: args,
      png: renderBoardPng(snapshot.document, { ...args, view: args.side }),
    }),
  ),
};
