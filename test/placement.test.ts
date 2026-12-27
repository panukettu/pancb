import { expect, test } from "bun:test";

import { devicePlacementOps } from "../src/mainview/device-placement.ts";
import { placePartOps } from "../src/mainview/studio/actions.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  createStarterTemplate,
  rectContour,
  sampleContour,
} from "../src/shared/model/index.ts";
import { openSpot } from "../src/shared/model/placement.ts";

test.each([0, 180])(
  "automatic placement keeps adjacent SOIC pin-1 marks clear of pads at %i°",
  (rotDeg) => {
    let doc = createEmptyBoard();
    for (const id of ["ti-sn74hc595dr", "ti-sn74hc595d"]) {
      const ops = devicePlacementOps(doc, id, { rotDeg });
      const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
      if (!result.ok) {
        throw new Error(result.error);
      }
      doc = result.document;
    }
    expect(doc.components).toHaveLength(2);
    expect(runDrc(doc).violations).toEqual([]);
  },
);

test("adding two JST SH connectors to Pico Proto clears the antenna without new DRC violations", () => {
  let doc = createStarterTemplate("pico-proto");
  const before = runDrc(doc).violations;
  const connector = generateFootprint("jst-sh", { pins: "4" });
  for (let i = 0; i < 2; i += 1) {
    const ops = placePartOps(doc, connector, "Connectors", "top");
    const result = applyBoardPatch(doc, { baseRevision: doc.revision, ops });
    if (!result.ok) {
      throw new Error(result.error);
    }
    doc = result.document;
  }
  expect(doc.components.filter((c) => c.footprintId === connector.id)).toHaveLength(2);
  expect(runDrc(doc).violations).toEqual(before);
});

test("a rotated surface-mount connector can fit opposite a front copper keepout", () => {
  const doc = createEmptyBoard();
  doc.board.outline = rectContour(0, 0, 7, 8.2);
  doc.keepouts.push({ id: "front", layer: "F.Cu", shape: sampleContour(doc.board.outline) });
  const connector = generateFootprint("jst-sh", { pins: "4" });
  expect(() => openSpot(doc, connector, "top", 90)).toThrow(/space/i);
  expect(openSpot(doc, connector, "bottom", 90)).toEqual({ x: 3.5, y: 4.1 });
  expect(() => openSpot(doc, connector, "bottom")).toThrow(/space/i);
});
