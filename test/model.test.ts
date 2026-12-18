import { expect, test } from "bun:test";

import {
  applyBoardPatch,
  computeProposalDiff,
  boardDocumentSchema,
  boardPatchSchema,
  appSettingsSchema,
  keybindingsSchema,
  parseBoardDocument,
  serializeBoardDocument,
  createDialReferenceBoard,
  createEmptyBoard,
  createEsp32ReferenceBoard,
  localToBoard,
  boardToLocal,
  flipComponentSide,
  transformPadToBoard,
  mmToNm,
  milToNm,
  degToUdeg,
  udegToDeg,
  normalizeDeg,
  rectContour,
  roundedRectContour,
  contourBBox,
  pointsBBox,
  pointInPolygon,
  segmentDistanceMm,
  sampleContour,
  sampleContourNm,
  signedArea,
  polygonArea,
  unionPolygonsNm,
  diffPolygonsNm,
  offsetPolygonsNm,
} from "../src/shared/model/index.ts";
import { DEFAULT_SETTINGS, DEFAULT_KEYBINDINGS } from "../src/shared/settings.ts";
import type { BoardDocument, BoardOp, BoardSide, Pad, Point2D, CopperZone } from "../src/types.ts";

function first<T>(items: T[]): T {
  const [item] = items;
  if (!item) {
    throw new Error("Missing fixture item");
  }
  return item;
}

for (const create of [createEmptyBoard, createDialReferenceBoard, createEsp32ReferenceBoard]) {
  test(`deterministic round trip for ${create.name}`, () => {
    const doc = create();
    const json = serializeBoardDocument(doc);
    expect(json.endsWith("\n")).toBe(true);
    expect(json).toContain('\n  "');
    expect(parseBoardDocument(JSON.parse(json))).toMatchObject({
      ok: true,
      readOnly: false,
      document: doc,
    });
    expect(serializeBoardDocument(boardDocumentSchema.parse(JSON.parse(json)))).toBe(json);
  });
}

test("schema migrations, future data preservation and validation", () => {
  const doc = createDialReferenceBoard();
  const future = {
    ...doc,
    schemaVersion: 9,
    extra: { unknown: true },
    meta: { ...doc.meta, extension: 12 },
    stackup: { ...doc.stackup, dielectric: "future" },
  };
  const saved = structuredClone(future);
  const result = parseBoardDocument(future);
  expect(result).toMatchObject({ ok: true, readOnly: true, document: saved });
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.readOnlyReason).toBeTruthy();
  if ("unsupportedLayout" in result) {
    throw new Error("Expected a compatible preview");
  }
  expect(applyBoardPatch(result.document, { baseRevision: 0, ops: [] })).toMatchObject({
    code: "read-only",
  });
  expect(future).toEqual(saved);
  expect(parseBoardDocument({ ...doc, schemaVersion: 0 })).toMatchObject({
    ok: true,
    document: doc,
  });
  expect(parseBoardDocument({ ...doc, revision: -1 })).toMatchObject({ ok: false });
  expect(parseBoardDocument(null)).toMatchObject({ ok: false });
});

test("a future format with a different layout still opens read-only", () => {
  const future = { schemaVersion: 2, design: { panels: [] } };
  expect(parseBoardDocument(future)).toMatchObject({ ok: true, readOnly: true, document: future });
});

test("settings, keybindings and malformed changes", () => {
  expect(appSettingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
  expect(keybindingsSchema.parse(DEFAULT_KEYBINDINGS)).toEqual(DEFAULT_KEYBINDINGS);
  expect(appSettingsSchema.safeParse({ ...DEFAULT_SETTINGS, gridMm: 0 }).success).toBe(false);
  expect(keybindingsSchema.safeParse([{ key: "a" }]).success).toBe(false);
  expect(
    boardPatchSchema.safeParse({
      baseRevision: 0,
      ops: [{ op: "update-art", id: "a", patch: { id: "b" } }],
    }).success,
  ).toBe(false);
});

test("dial mechanics and embedded parts", () => {
  const doc = createDialReferenceBoard();
  expect(doc.stackup).toMatchObject({
    thicknessMm: 1.6,
    substrate: "fr4",
    maskColor: "matte-black",
    finish: "enig",
  });
  expect(contourBBox(doc.board.outline)).toEqual({ minX: 0, maxX: 64, minY: 0, maxY: 40 });
  expect(doc.board.outline.edges.filter((edge) => edge.kind === "arc")).toHaveLength(4);
  expect(polygonArea(sampleContour(doc.board.outline, 0.0001))).toBeCloseTo(
    64 * 40 - 4 * (16 - 4 * Math.PI),
    2,
  );
  const [a, b] = doc.board.mountingHoles;
  expect(doc.board.mountingHoles).toMatchObject([
    { x: 5, y: 35, plated: false, drillMm: 3 },
    { x: 59, y: 5, plated: false, drillMm: 3 },
  ]);
  if (!a || !b) {
    throw new Error("Missing holes");
  }
  expect([b.x - a.x, a.y - b.y]).toEqual([54, 30]);
  const slot = first(doc.board.slots);
  expect(slot).toMatchObject({ widthMm: 1.6, plated: false, start: { y: 35 }, end: { y: 35 } });
  expect(slot.end.x - slot.start.x + slot.widthMm).toBeCloseTo(8);
  expect((slot.start.x + slot.end.x) / 2).toBeCloseTo(46.8);
});

test("dial anchors, header, switches, polarization, hatch and window", () => {
  const doc = createDialReferenceBoard();
  const byRef = Object.fromEntries(doc.components.map((item) => [item.ref, item]));
  const encoder = byRef["SW_ENC1"];
  expect(doc.art.find((a) => a.geometry.kind === "radial-ticks")).toMatchObject({
    anchorComponentId: encoder?.id,
    geometry: { count: 41, cx: encoder?.x, cy: encoder?.y },
  });
  const header = first(doc.components.filter((c) => c.ref === "J1"));
  const body = first(
    (doc.footprints[header.footprintId]?.model3d.envelopes ?? []).filter((b) => b.kind === "box"),
  );
  expect(header.x + body.x + body.dx / 2).toBeGreaterThan(64);
  expect(
    doc.art.filter((a) => a.finishRecipe === "enig-gold" && a.geometry.kind === "polyline").length,
  ).toBeGreaterThan(1);
  expect(doc.art.map((a) => a.finishRecipe)).toEqual(
    expect.arrayContaining(["enig-gold", "light-window"]),
  );
  expect(byRef["D1"]).toMatchObject({ side: "bottom", rotDeg: 90 });
  expect(byRef["R_DNP"]?.dnp).toBe(true);
  expect(Object.keys(byRef)).toEqual(
    expect.arrayContaining(["SW1", "SW2", "SW3", "J1", "SW_ENC1"]),
  );
  for (const part of doc.components)
    expect(doc.footprints[part.footprintId]?.pads.length).toBeGreaterThan(0);
});

test("ESP32 board has a four layer stack and connected power and signal pins", () => {
  const doc = createEsp32ReferenceBoard();
  expect(doc.stackup.layers).toBe(4);
  const chip = first(doc.components.filter((c) => c.value.includes("ESP32-C3")));
  const names = doc.nets
    .filter((n) => Object.values(chip.pinNets).includes(n.id))
    .map((n) => n.name);
  expect(names).toEqual(expect.arrayContaining(["GND", "3V3"]));
  expect(names.length).toBeGreaterThan(2);
});

function apply(doc: BoardDocument, ops: BoardOp[]) {
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result;
}

function checkHistory(doc: BoardDocument, ops: BoardOp[]) {
  const before = structuredClone(doc);
  const change = apply(doc, ops);
  expect(change.summary.appliedOps).toBe(ops.length);
  expect(doc).toEqual(before);
  expect(change.document.revision).toBe(doc.revision + 1);
  const undo = apply(change.document, structuredClone(change.inverseOps));
  expect(undo.document).toStrictEqual({ ...before, revision: doc.revision + 2 });
  const redo = apply(undo.document, undo.inverseOps);
  expect(redo.document).toStrictEqual({ ...change.document, revision: doc.revision + 3 });
  return change.document;
}

const start = { x: 1, y: 2 };
const end = { x: 3, y: 4 };
const triangle = [start, end, { x: 6, y: 1 }];
const zone: CopperZone = {
  id: "zone",
  netId: "n",
  layer: "F.Cu",
  priority: 1,
  clearanceMm: 0.2,
  thermalStyle: "solid",
  thermalGapMm: 0.2,
  thermalSpokeMm: 0.3,
  fillStyle: "solid",
  removeIslands: true,
  outline: triangle,
};

test("undo and redo across consecutive revisions preserve intervening edits", () => {
  const doc = createDialReferenceBoard();
  const rename = apply(doc, [{ op: "set-meta", meta: { name: "Edit" } }]);
  const remove = apply(rename.document, [{ op: "remove-art", id: "scale" }]);
  const undoRemove = apply(remove.document, remove.inverseOps);
  const undoRename = apply(undoRemove.document, rename.inverseOps);
  expect(undoRename.document).toStrictEqual({ ...doc, revision: 4 });
  const redoRename = apply(undoRename.document, undoRename.inverseOps);
  const redoRemove = apply(redoRename.document, undoRemove.inverseOps);
  expect(redoRemove.document).toStrictEqual({ ...remove.document, revision: 6 });
  const fork = apply(rename.document, [{ op: "set-stackup", stackup: { copperOz: 2 } }]);
  expect(apply(fork.document, rename.inverseOps).document.stackup.copperOz).toBe(2);
});

test("board geometry and settings undo and redo with ordering and optional fields", () => {
  const doc = createDialReferenceBoard();
  const id = first(doc.board.mountingHoles).id;
  const next = checkHistory(doc, [
    { op: "set-meta", meta: { name: "Other", author: "A" } },
    { op: "set-stackup", stackup: { copperOz: 2 } },
    { op: "set-rules", rules: { autoClipSilk: !doc.rules.autoClipSilk } },
    { op: "set-outline", outline: rectContour(0, 0, 66, 42) },
    { op: "add-cutout", contour: rectContour(6, 7, 3, 4) },
    { op: "add-cutout", index: 0, contour: rectContour(11, 7, 3, 4) },
    { op: "add-slot", slot: { id: "s", start, end, widthMm: 1, plated: false } },
    { op: "add-mounting-hole", hole: { id: "h", ...start, drillMm: 1, plated: true } },
    { op: "update-mounting-hole", id, patch: { viaStitchCount: 4 } },
    {
      op: "add-panel-feature",
      feature: { id: "p", kind: "v-score", ...start, widthMm: 1, heightMm: 2, rotDeg: 0 },
    },
  ]);
  expect(next.meta.datum).toEqual(doc.meta.datum);
  checkHistory(next, [
    { op: "remove-cutout", index: 0 },
    { op: "remove-slot", id: first(next.board.slots).id },
    { op: "remove-mounting-hole", id },
    { op: "remove-panel-feature", id: "p" },
  ]);
});

function addRoutedPart(doc: BoardDocument) {
  const fp = { ...first(Object.values(doc.footprints)), id: "fp" };
  const component = { ...first(doc.components), id: "c", ref: "X1", footprintId: fp.id };
  const art = { ...first(doc.art), id: "a", anchorComponentId: "c" };
  return checkHistory(doc, [
    { op: "upsert-net", net: { id: "n", name: "N", netClass: "signal" } },
    { op: "upsert-footprint", footprint: fp },
    { op: "add-component", component },
    { op: "add-art", art },
    {
      op: "add-track",
      track: { id: "t", netId: "n", kind: "line", layer: "F.Cu", widthMm: 0.2, start, end },
    },
    {
      op: "add-via",
      via: { id: "v", netId: "n", ...end, diameterMm: 0.6, drillMm: 0.3, layers: ["F.Cu", "B.Cu"] },
    },
    { op: "upsert-zone", zone },
    { op: "add-keepout", keepout: { id: "k", layer: "all-copper", shape: triangle } },
  ]);
}

test("routing, library, placement and artwork ops replay exactly", () => {
  const next = addRoutedPart(createDialReferenceBoard());
  const fp = first(Object.values(next.footprints).filter((f) => f.id === "fp"));
  const edited = checkHistory(next, [
    { op: "update-component", id: "c", patch: { x: 24, sourcing: { mpn: "X" } } },
    { op: "update-art", id: "a", patch: { name: "Artwork" } },
    { op: "upsert-zone", zone: { ...zone, priority: 3 } },
    { op: "upsert-footprint", footprint: { ...fp, name: "New" } },
    { op: "upsert-net", net: { id: "n", name: "New", netClass: "power" } },
  ]);
  checkHistory(edited, [
    { op: "remove-track", id: "t" },
    { op: "remove-via", id: "v" },
    { op: "remove-zone", id: "zone" },
    { op: "remove-keepout", id: "k" },
    { op: "remove-art", id: "a" },
    { op: "remove-component", id: "c" },
    { op: "remove-footprint", id: "fp" },
    { op: "remove-net", id: "n" },
  ]);
});

function invalidChanges(doc: BoardDocument): BoardOp[] {
  return [
    {
      op: "set-outline",
      outline: {
        start,
        edges: [
          { kind: "line", to: end },
          { kind: "line", to: { x: 1, y: 5 } },
        ],
      },
    },
    { op: "add-component", component: first(doc.components) },
    { op: "add-slot", slot: { ...first(doc.board.slots), id: "H1" } },
    { op: "set-stackup", stackup: { thicknessMm: 0 } },
    { op: "set-outline", outline: { start, edges: [] } },
    { op: "update-component", id: first(doc.components).id, patch: { x: Infinity } },
  ];
}

test("rejections are atomic", () => {
  const doc = createDialReferenceBoard();
  const saved = structuredClone(doc);
  const patch = { baseRevision: 0, ops: [] };
  expect(applyBoardPatch(doc, { ...patch, baseRevision: 1 })).toMatchObject({
    code: "stale-revision",
  });
  expect(applyBoardPatch(doc, patch, { readOnly: true })).toMatchObject({ code: "read-only" });
  for (const op of invalidChanges(doc)) {
    expect(applyBoardPatch(doc, { ...patch, ops: [op] })).toMatchObject({ code: "validation" });
  }
  for (const op of [
    { op: "remove-component", id: "missing" },
    { op: "remove-net", id: "GND" },
    { op: "remove-cutout", index: 0 },
  ] satisfies BoardOp[]) {
    expect(
      applyBoardPatch(doc, { ...patch, ops: [{ op: "set-meta", meta: { name: "changed" } }, op] }),
    ).toMatchObject({ code: "not-found" });
  }
  expect(doc).toEqual(saved);
});

test("component and art locks require explicit unlock", () => {
  const doc = createDialReferenceBoard();
  const id = first(doc.components).id;
  const artId = first(doc.art).id;
  const locked = checkHistory(doc, [
    { op: "update-component", id, patch: { locked: true } },
    { op: "update-art", id: artId, patch: { locked: true } },
  ]);
  const edits: BoardOp[] = [
    { op: "update-component", id, patch: { y: 5 } },
    { op: "update-component", id, patch: { locked: false, x: 27 } },
    { op: "remove-component", id },
    { op: "update-art", id: artId, patch: { name: "New" } },
    { op: "remove-art", id: artId },
  ];
  for (const op of edits) {
    expect(applyBoardPatch(locked, { baseRevision: 1, ops: [op] })).toMatchObject({
      code: "locked",
    });
  }
  checkHistory(locked, [
    { op: "update-art", id: artId, patch: { locked: false } },
    { op: "update-component", id, patch: { locked: false, x: 27 } },
  ]);
});

test("proposal preview moves linked scale without touching live board", () => {
  const doc = createDialReferenceBoard();
  const dial = first(doc.components.filter((c) => c.ref === "SW_ENC1"));
  const scale = first(doc.art.filter((a) => a.anchorComponentId === dial.id));
  const removed = first(doc.board.slots).id;
  const diff = computeProposalDiff(doc, {
    baseRevision: 0,
    ops: [
      { op: "update-component", id: dial.id, patch: { x: 28, y: 22 } },
      { op: "remove-slot", id: removed },
      { op: "add-keepout", keepout: { id: "new", layer: "F.Cu", shape: triangle } },
    ],
  });
  expect(diff.addedIds).toEqual(["new"]);
  expect(diff.removedIds).toEqual([removed]);
  expect(diff.movedIds).toEqual(expect.arrayContaining([dial.id, scale.id]));
  expect(diff.previewDoc.art.find((a) => a.id === scale.id)?.geometry).toMatchObject({
    cx: 28,
    cy: 22,
  });
  expect(doc).toEqual(createDialReferenceBoard());
});

test("metric, imperial and angular grids", () => {
  expect(mmToNm(0.0254)).toBe(25_400);
  expect(milToNm(100)).toBe(2_540_000);
  expect(udegToDeg(degToUdeg(-37.1234564))).toBe(-37.123456);
  expect(normalizeDeg(-721)).toBe(359);
});

const marker: Pad = {
  number: "1",
  x: 2,
  y: -3,
  rotDeg: 13,
  widthMm: 2,
  heightMm: 1,
  shape: "rect",
  mount: "smd",
  layers: ["F.Cu", "F.Paste", "F.Mask"],
};

function checkTransform(rotDeg: number, side: BoardSide) {
  const component = { ...first(createDialReferenceBoard().components), x: 13, y: 16, rotDeg, side };
  const angle = (rotDeg * Math.PI) / 180;
  const sign = side === "bottom" ? -1 : 1;
  const expected = {
    x: 13 + 2 * sign * Math.cos(angle) + 3 * Math.sin(angle),
    y: 16 + 2 * sign * Math.sin(angle) - 3 * Math.cos(angle),
  };
  const pad = transformPadToBoard(marker, component);
  expect(pad.x).toBeCloseTo(expected.x, 6);
  expect(pad.y).toBeCloseTo(expected.y, 6);
  expect(pad.rotDeg).toBe((rotDeg + sign * 13 + 360) % 360);
  expect(pad.layers).toEqual(side === "top" ? marker.layers : ["B.Cu", "B.Paste", "B.Mask"]);
  expect(localToBoard(marker, component)).toEqual({ x: pad.x, y: pad.y });
  const local = boardToLocal(expected, component);
  expect(local.x).toBeCloseTo(2, 6);
  expect(local.y).toBeCloseTo(-3, 6);
  const flipped = flipComponentSide(component);
  expect(flipped.side).toBe(side === "top" ? "bottom" : "top");
  const twice = flipComponentSide(flipped);
  expect(twice).toStrictEqual(component);
  expect(transformPadToBoard(marker, twice)).toStrictEqual(pad);
}

for (const angle of [0, 90, 180, 270, 37]) {
  test(`asymmetric marker at ${angle} degrees`, () => {
    checkTransform(angle, "top");
    checkTransform(angle, "bottom");
  });
}

test("major arc through midpoint and cubic flattening respect tolerance", () => {
  const origin = { x: 0, y: 0 };
  const arc = sampleContour(
    {
      start: { x: 1, y: 0 },
      edges: [
        { kind: "arc", mid: { x: -1, y: 0 }, to: { x: 0, y: 1 } },
        { kind: "line", to: { x: 1, y: 0 } },
      ],
    },
    0.0001,
  );
  expect(signedArea(arc)).toBeCloseTo(-((3 * Math.PI) / 4 + 0.5), 3);
  const curve = sampleContour(
    {
      start: origin,
      edges: [
        { kind: "bezier", cp1: { x: 0, y: 4 }, cp2: { x: 4, y: 4 }, to: { x: 4, y: 0 } },
        { kind: "line", to: origin },
      ],
    },
    0.001,
  );
  expect(pointsBBox(curve).maxY).toBe(3);
  expect(pointInPolygon({ x: 2, y: 2 }, curve)).toBe(true);
  expect(pointInPolygon({ x: 0, y: 3 }, curve)).toBe(false);
  expect(segmentDistanceMm(origin, start, start)).toBeCloseTo(Math.sqrt(5));
  expect(contourBBox(roundedRectContour(4, 4, 2, start))).toEqual({
    minX: 1,
    minY: 2,
    maxX: 5,
    maxY: 6,
  });
});

function clipSpike(): Point2D[][] {
  const a = sampleContourNm(rectContour(0, 0, 2, 2));
  const b = sampleContourNm(rectContour(1, 0, 2, 2));
  const merged = unionPolygonsNm([a, b]);
  const difference = diffPolygonsNm(merged, [b]);
  expect(polygonArea(first(merged))).toBe(6_000_000_000_000);
  expect(polygonArea(first(difference))).toBe(2_000_000_000_000);
  return offsetPolygonsNm(difference, 25_401);
}

test("Clipper2 integer boolean and offset spike", () => {
  const begin = performance.now();
  const result = clipSpike();
  const elapsed = performance.now() - begin;
  expect(elapsed).toBeLessThan(1_000);
  expect(result.flat().every((p) => Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y))).toBe(
    true,
  );
  expect(result.flat()).toContainEqual({ x: -25_401, y: -25_401 });
  expect(pointsBBox(first(result))).toEqual({
    minX: -25_401,
    minY: -25_401,
    maxX: 1_025_401,
    maxY: 2_025_401,
  });
});
