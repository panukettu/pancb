import { expect, test } from "bun:test";

import { boardVoids } from "../src/mainview/canvas2d/webgl-renderer.ts";
import { contextActions, hangerOps, holeOps, slotOps } from "../src/mainview/studio/actions.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import {
  emitExcellonFiles,
  emitGerberLayers,
  emitIpc356,
  emitKicadPcb,
  emitSvg,
  parseExcellon,
  parseGerber,
} from "../src/shared/export/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createComponent,
  createEmptyBoard,
  rectContour,
} from "../src/shared/model/index.ts";
import { exportSpecctraDsn } from "../src/shared/routing/index.ts";
import type { BoardDocument, BoardOp } from "../src/types.ts";

function apply(doc: BoardDocument, ops: BoardOp[]) {
  const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.document;
}

function toggle(doc: BoardDocument, id: string, label: string) {
  const actions = contextActions(doc, { kind: "hole", id, padNumber: "" });
  const action = actions.find((a) => a.label === label);
  if (!action) {
    throw new Error(label);
  }
  return apply(doc, action.ops());
}

function errors(doc: BoardDocument) {
  return runDrc(doc)
    .violations.filter((v) => v.severity === "error")
    .map((v) => v.code);
}

const center = { x: 20, y: 20 };

test("toggling plating adds the displayed ring on every copper and mask film, then removes it", () => {
  const board = createEmptyBoard("Plate");
  board.stackup.layers = 4;
  const draft = apply(board, holeOps(board, center, 2));
  const id = draft.board.mountingHoles[0]!.id;
  const plated = toggle(draft, id, "NPTH");
  expect(errors(plated)).toEqual([]);
  const layers = emitGerberLayers(plated);
  for (const ext of ["GTL", "G1", "G2", "GBL", "GTS", "GBS"]) {
    const layer = parseGerber(layers[`Plate.${ext}`]!);
    expect(layer.flashes, ext).toMatchObject([center]);
    expect(layer.apertures[layer.flashes[0]!.aperture]?.parameters).toEqual([3]);
  }
  expect(parseExcellon(emitExcellonFiles(plated).pth).holes).toEqual([
    { ...center, diameterMm: 2 },
  ]);
  expect(emitKicadPcb(plated)).toContain("thru_hole circle (at 0 0) (size 3 3) (drill 2)");
  expect(emitIpc356(plated)).toContain("MD0787PA00X+007874Y+007874X1181Y0000R000 S0");
  expect(exportSpecctraDsn(plated).match(/\(circle \S+ 3000 20000 20000\)/g)).toHaveLength(4);
  const unplated = toggle(plated, id, "Plated");
  expect(emitIpc356(unplated)).not.toContain("317N/C");
  const dsn = exportSpecctraDsn(unplated);
  expect(dsn.match(/\(keepout "[^"]+" \(circle \S+ 2000 20000 20000\)/g)).toHaveLength(4);
  expect(emitKicadPcb(unplated)).toContain(
    'np_thru_hole circle (at 0 0) (size 2 2) (drill 2) (layers "*.Cu")',
  );
  expect(unplated.board.mountingHoles).toEqual(draft.board.mountingHoles);
  expect(parseGerber(emitGerberLayers(unplated)["Plate.GTS"]!).flashes).toEqual([]);
  expect(parseExcellon(emitExcellonFiles(unplated).npth).holes).toHaveLength(1);
});

test("placing a plated hole uses the board ring minimum and missing imported lands fail DRC", () => {
  const board = createEmptyBoard();
  board.rules.minAnnularRingMm = 0.6;
  const doc = apply(board, holeOps(board, center, 2, true));
  const hole = doc.board.mountingHoles[0]!;
  expect(hole.padMm).toBe(3.2);
  expect(errors(doc)).toEqual([]);
  delete hole.padMm;
  expect(errors(doc)).toContain("annular-ring");
});

test("mechanical drills must stay in board material, including the perimeter of the drill", () => {
  const doc = createEmptyBoard();
  doc.board.cutouts.push(rectContour(18, 18, 4, 4));
  for (const x of [-2, 0.9, 17.1, 20]) {
    const outside = apply(doc, holeOps(doc, { x, y: 20 }, 2));
    expect(errors(outside), String(x)).toContain("hole-to-edge");
  }
  expect(errors(apply(doc, holeOps(doc, { x: 1.1, y: 20 }, 2, true)))).toContain("copper-to-edge");
  const fp = generateFootprint("mounting-hole");
  doc.footprints[fp.id] = fp;
  doc.components.push(createComponent(doc, fp, { prefix: "H", at: center }));
  expect(errors(doc)).toContain("hole-to-edge");
});

test("slot width, outline, crossing slots and nearby holes are checked over the entire tool path", () => {
  const doc = createEmptyBoard();
  expect(errors(apply(doc, slotOps(doc, center, 0, 6, 0.1)))).toContain("drill-size");
  expect(errors(apply(doc, slotOps(doc, { x: 3.1, y: 20 })))).toContain("hole-to-edge");
  const first = apply(doc, slotOps(doc, center));
  expect(errors(first)).toEqual([]);
  expect(errors(apply(first, slotOps(first, center, 90)))).toContain("hole-to-hole");
  expect(errors(apply(first, holeOps(first, { x: 20, y: 21.24 }, 1)))).toContain("hole-to-hole");
  expect(errors(apply(first, holeOps(first, { x: 20, y: 21.25 }, 1)))).toEqual([]);
});

test("the hanger's breakaway slots reach the outline without overcutting it", () => {
  const doc = createEmptyBoard();
  const hanger = apply(doc, hangerOps(doc));
  expect(errors(hanger)).toEqual([]);
  const { holes, slots } = parseExcellon(emitExcellonFiles(hanger).npth);
  expect(boardVoids(hanger, [])).toHaveLength(holes.length + slots.length);
  expect(emitSvg(hanger).match(/<circle /gu)).toHaveLength(holes.length);
  expect(exportSpecctraDsn(hanger)).toContain("(circle F.Cu 800 32000 40000)");
});

test("DSN reserves each rotated perforation separately, including edge clearance on every layer", () => {
  const doc = createEmptyBoard();
  doc.stackup.layers = 4;
  doc.rules.minCopperToEdgeMm = 0.55;
  doc.board.panelFeatures.push({
    id: "bridge",
    kind: "mouse-bite",
    x: 8,
    y: 10,
    widthMm: 4,
    heightMm: 1,
    rotDeg: 90,
    holeCount: 3,
    holePitchMm: 1,
    holeDiameterMm: 0.4,
  });
  const dsn = exportSpecctraDsn(doc);
  for (const layer of ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]) {
    const circles = [
      ...dsn.matchAll(/\(keepout "([^"]+)" \(circle (\S+) (\d+) (\d+) (\d+)\)\)/gu),
    ].filter((m) => m[2] === layer);
    expect(new Set(circles.map((m) => m[1])).size).toBe(3);
    expect(circles.map((m) => m.slice(3).map(Number))).toEqual([
      [1200, 8000, 9000],
      [1200, 8000, 10000],
      [1200, 8000, 11000],
    ]);
  }
  doc.rules.minClearanceMm = 0.6;
  expect(exportSpecctraDsn(doc)).toContain("(circle F.Cu 400 8000 9000)");
});

test("DSN ignores a stale land diameter on an unplated mounting hole", () => {
  const doc = createEmptyBoard();
  doc.board.mountingHoles.push({ id: "H1", ...center, drillMm: 2, padMm: 4, plated: false });
  expect(exportSpecctraDsn(doc)).toContain('(keepout "H1" (circle F.Cu 2000 20000 20000))');
});

test("plated slots keep a ring on copper and mask and a single oval plated drill", () => {
  const doc = createEmptyBoard("Plate");
  const plated = apply(doc, slotOps(doc, center, 90, 6, 1, true));
  expect(errors(plated)).toEqual([]);
  const layers = emitGerberLayers(plated);
  for (const ext of ["GTL", "GBL", "GTS", "GBS"]) {
    const film = parseGerber(layers[`Plate.${ext}`]!);
    expect(film.draws).toMatchObject([{ start: { x: 20, y: 17 }, end: { x: 20, y: 23 } }]);
    expect(film.apertures[film.draws[0]!.aperture]).toMatchObject({
      shape: "C",
      parameters: [1.6],
    });
  }
  expect(parseExcellon(emitExcellonFiles(plated).pth).slots).toMatchObject([
    { center, widthMm: 1, lengthMm: 7 },
  ]);
  const kicad = emitKicadPcb(plated);
  expect(kicad).toContain("thru_hole oval (at 0 0 90) (size 7.6 1.6) (drill oval 7 1)");
  expect(kicad.match(/gr_line/g)).toHaveLength(4);
  plated.rules.minAnnularRingMm = 0.31;
  expect(errors(plated)).toContain("annular-ring");
});

test("copper-clearing artwork cannot remove a mounting land", () => {
  const doc = createEmptyBoard();
  const points = [
    { x: 18, y: 19 },
    { x: 22, y: 19 },
    { x: 22, y: 21 },
    { x: 18, y: 21 },
  ];
  doc.art = [
    {
      id: "window",
      side: "top",
      finishRecipe: "light-window",
      geometry: { kind: "polygon", points },
    },
  ];
  expect(errors(apply(doc, holeOps(doc, center, 2, true)))).toContain("art-cuts-copper");
  expect(errors(apply(doc, holeOps(doc, center, 2)))).toEqual([]);
});

test("plated slot copper must clear the edge of a second slot", () => {
  const blank = createEmptyBoard();
  const plated = apply(blank, slotOps(blank, center, 0, 6, 1, true));
  const close = apply(plated, slotOps(plated, { x: 20, y: 21.53 }));
  expect(errors(close)).toEqual(["copper-to-edge"]);
  expect(errors(apply(plated, slotOps(plated, { x: 20, y: 21.61 })))).toEqual([]);
});

test("each panel perforation is a non-plated drill for DRC and export", () => {
  const doc = createEmptyBoard();
  const bites = {
    id: "tab",
    kind: "mouse-bite" as const,
    ...center,
    widthMm: 4,
    heightMm: 1,
    rotDeg: 90,
    holeCount: 3,
    holePitchMm: 1,
    holeDiameterMm: 0.5,
  };
  doc.board.panelFeatures = [bites];
  expect(errors(doc)).toEqual([]);
  expect(errors(apply(doc, holeOps(doc, { x: 20, y: 21.74 }, 0.5)))).toContain("hole-to-hole");
  expect(parseExcellon(emitExcellonFiles(doc).npth).holes.map((h) => h.y)).toEqual([19, 20, 21]);
  expect(emitKicadPcb(doc).match(/np_thru_hole circle/g)).toHaveLength(3);
  bites.y = 1.1;
  expect(errors(doc)).toContain("hole-to-edge");
  bites.holeDiameterMm = 0.1;
  expect(errors(doc)).toContain("drill-size");
});

test("IPC describes the plated slot tool and rotated land as a mechanical test feature", () => {
  const doc = createEmptyBoard();
  const plated = apply(doc, slotOps(doc, center, 90, 6, 1, true));
  const records = emitIpc356(plated)
    .split("\r\n")
    .filter((l) => l.startsWith("317N/C"));
  expect(records).toHaveLength(1);
  expect(records[0]!.slice(31, 74)).toBe("MD0394PA00X+007874Y+007874X2992Y0630R090 S0");
});

test("DSN reserves the whole plated slot land on every copper layer", () => {
  const doc = createEmptyBoard();
  doc.stackup.layers = 4;
  const plated = apply(doc, slotOps(doc, center, 0, 6, 1, true));
  const dsn = exportSpecctraDsn(plated);
  for (const layer of ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]) {
    const paths = dsn.split(`(polygon ${layer} 0 `)[1]!.split(")")[0]!.split(" ").map(Number);
    const ys = paths.filter((_, i) => i % 2 === 1);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([19200, 20800]);
  }
});
