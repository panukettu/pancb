import { expect, test } from "bun:test";

import { createDrcRunner, runDrc } from "../src/shared/drc/index.ts";
import {
  addEditorPad,
  createCustomFootprint,
  generateFootprint,
  recomputeCourtyard,
  type EditorPadInput,
} from "../src/shared/footprints/index.ts";
import { createComponent, createEmptyBoard } from "../src/shared/model/index.ts";
import {
  exportSpecctraDsn,
  insertLayerSwitchVia,
  walkaroundRoute,
} from "../src/shared/routing/index.ts";
import type { BoardDocument, CopperLayer, EmbeddedFootprint, TrackSegment } from "../src/types.ts";

const center = { x: 20, y: 20 };

function place(doc: BoardDocument, fp: EmbeddedFootprint) {
  doc.footprints[fp.id] = fp;
  doc.components.push(
    createComponent(doc, fp, { at: center, prefix: "J", side: "bottom", rotDeg: 90 }),
  );
}

function placeDrills(doc: BoardDocument, pads: EditorPadInput[]) {
  const fp = pads.reduce(addEditorPad, createCustomFootprint({ name: "Drill coupon" }));
  place(doc, fp);
  return fp.pads;
}

function terminal(ring: number): EditorPadInput {
  const size = 0.6 + 2 * ring;
  return {
    number: "1",
    mount: "tht",
    shape: "circle",
    x: 0,
    y: 0,
    drillMm: 0.6,
    widthMm: size,
    heightMm: size,
  };
}

function errors(doc: BoardDocument) {
  return runDrc(doc)
    .violations.filter((v) => v.severity === "error")
    .map((v) => v.code);
}

const mount = { id: "H", x: 15, y: 15, drillMm: 3, plated: false };
const slot: EditorPadInput = {
  number: "",
  mount: "npth",
  shape: "oval",
  x: 5,
  y: 5,
  drillMm: 1,
  slotLengthMm: 3,
  widthMm: 3,
  heightMm: 1,
};

function trace(gap: number, layer: CopperLayer = "F.Cu"): TrackSegment {
  const y = 15 + 1.5 + 0.125 + gap;
  return {
    id: "T",
    kind: "line",
    layer,
    widthMm: 0.25,
    netId: "N",
    start: { x: 10, y },
    end: { x: 20, y },
  };
}

for (const gap of [0.16, 0.199, 0.2]) {
  test(`JLCPCB checks a ${gap} mm mounting hole to track gap when routing and in DRC`, () => {
    const doc = createEmptyBoard();
    doc.board.mountingHoles.push(mount);
    const track = trace(gap);
    doc.routes.tracks = [track];
    expect(errors(doc)).toEqual(gap < 0.2 ? ["clearance"] : []);
    doc.routes.tracks = walkaroundRoute(doc, { ...track, mode: "45deg" });
    expect(doc.routes.tracks.length).toBeGreaterThan(0);
    expect(doc.routes.tracks.length === 1).toBe(gap === 0.2);
    expect(errors(doc)).toEqual([]);
  });
}

test("a diagonal track must clear the circular drill between polygon vertices", () => {
  const doc = createEmptyBoard();
  doc.board.mountingHoles.push(mount);
  const y = 15 + Math.SQRT2 * (1.5 + 0.125 + 0.19999);
  const track = { ...trace(0.19999), start: { x: 10, y: y - 5 }, end: { x: 20, y: y + 5 } };
  doc.routes.tracks = [track];
  expect(errors(doc)).toEqual(["clearance"]);
  doc.routes.tracks = walkaroundRoute(doc, { ...track, mode: "45deg" });
  expect(doc.routes.tracks.length).toBeGreaterThan(1);
  expect(errors(doc)).toEqual([]);
});

test("a mirrored, rotated NPTH slot protects its end on inner and back copper", () => {
  const doc = createEmptyBoard("Slot", "jlcpcb-4l-adv");
  placeDrills(doc, [slot]);
  const track = trace(0.199, "In2.Cu");
  doc.routes.tracks = [track];
  expect(runDrc(doc).violations).toContainEqual(
    expect.objectContaining({
      code: "clearance",
      severity: "error",
      layer: "In2.Cu",
      itemIds: [doc.components[0]!.id, track.id],
    }),
  );
  doc.routes.tracks = walkaroundRoute(doc, { ...trace(0.199, "B.Cu"), mode: "any" });
  expect(doc.routes.tracks.length).toBeGreaterThan(1);
  expect(errors(doc)).toEqual([]);
  doc.routes.tracks = [trace(0.2, "In1.Cu")];
  expect(errors(doc)).toEqual([]);
});

test("automatic placement clears a trace at the transformed NPTH slot end", () => {
  const doc = createEmptyBoard("Placement", "jlcpcb-4l-std");
  const fp = recomputeCourtyard(addEditorPad(createCustomFootprint({ name: "Slot" }), slot), 0);
  doc.footprints[fp.id] = fp;
  const track = trace(0.199, "In1.Cu");
  track.start.x += 12;
  track.end.x += 12;
  doc.routes.tracks.push(track);
  doc.components.push(createComponent(doc, fp, { prefix: "H", side: "bottom", rotDeg: 90 }));
  expect(doc.components[0]).not.toMatchObject({ x: 32, y: 20 });
  expect(errors(doc)).toEqual([]);
});

test("NPTH to track keeps stricter board and net clearances", () => {
  const doc = createEmptyBoard("Custom", "jlcpcb-2l-adv");
  doc.board.mountingHoles.push(mount);
  doc.rules.minClearanceMm = 0.23;
  doc.routes.tracks = [trace(0.22)];
  expect(errors(doc)).toEqual(["clearance"]);
  doc.routes.tracks = [trace(0.23)];
  expect(errors(doc)).toEqual([]);
  doc.nets.push({ id: "N", name: "N", netClass: "signal", clearanceMm: 0.3 });
  expect(errors(doc)).toEqual(["clearance"]);
  doc.routes.tracks = walkaroundRoute(doc, { ...trace(0.25), mode: "any" });
  expect(doc.routes.tracks.length).toBeGreaterThan(1);
  expect(errors(doc)).toEqual([]);
});

test("the NPTH track minimum leaves plated lands, vias and other profiles alone", () => {
  const doc = createEmptyBoard();
  doc.board.mountingHoles.push({ ...mount, drillMm: 2, padMm: 3, plated: true });
  doc.routes.tracks.push(trace(0.16));
  doc.routes.vias.push(insertLayerSwitchVia(doc, "V", { x: 11, y: 16.2 }, "F.Cu", "B.Cu"));
  expect(errors(doc)).toEqual([]);
  doc.board.mountingHoles = [mount];
  doc.stackup.substrate = "aluminum";
  expect(errors(doc)).toEqual([]);
  const other = createEmptyBoard("Other", "pcbway-2l-std");
  other.board.mountingHoles.push(mount);
  other.routes.tracks = walkaroundRoute(other, { ...trace(0.16), mode: "any" });
  expect(other.routes.tracks).toHaveLength(1);
  expect(errors(other)).toEqual([]);
});

test("DSN scopes the extra wire clearance to NPTH drills on each layer", () => {
  const doc = createEmptyBoard("Drills", "jlcpcb-4l-adv");
  doc.board.mountingHoles.push(mount);
  placeDrills(doc, [{ ...slot, x: 2 }, terminal(0.18)]);
  const dsn = exportSpecctraDsn(doc);
  for (const layer of ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]) {
    expect(dsn).toContain(
      `(circle ${layer} 3000 15000 15000) (rule (clearance 200 (type area_wire)))`,
    );
    expect(dsn).toContain(
      `(path ${layer} 1000 15000 17000 15000 19000) (rule (clearance 200 (type area_wire)))`,
    );
  }
  expect(dsn.match(/area_wire/g)).toHaveLength(8);
  expect(dsn).toContain("(rule (width 90) (clearance 90))");
  doc.rules.minClearanceMm = 0.25;
  expect(exportSpecctraDsn(doc)).not.toContain("area_wire");
});

for (const [profile, copperOz, ring] of [
  ["jlcpcb-2l-std", 1, 0.18],
  ["jlcpcb-4l-adv", 1, 0.15],
  ["jlcpcb-2l-adv", 2, 0.254],
  ["jlcpcb-4l-std", 2, 0.254],
] as const) {
  test(`${profile} ${copperOz} oz accepts the absolute PTH limit and checks smaller lands`, () => {
    const doc = createEmptyBoard("Rings", profile);
    doc.stackup.copperOz = copperOz;
    const [pad] = placeDrills(doc, [{ ...terminal(ring), layers: ["F.Cu", "B.Cu"] }]);
    doc.board.mountingHoles.push({
      id: "H",
      x: 10,
      y: 10,
      drillMm: 2,
      padMm: 2 + 2 * ring,
      plated: true,
    });
    doc.routes.vias.push(insertLayerSwitchVia(doc, "GND", { x: 30, y: 10 }, "F.Cu", "B.Cu"));
    expect(errors(doc)).toEqual([]);
    pad!.widthMm -= 0.002;
    doc.board.mountingHoles[0]!.padMm = 2 + 2 * ring - 0.002;
    expect(errors(doc)).toEqual(["annular-ring", "annular-ring"]);
  });
}

test("live ring checks follow a stackup change, retaining stricter board rules", async () => {
  const doc = createEmptyBoard();
  const [pad] = placeDrills(doc, [terminal(0.18)]);
  const runner = createDrcRunner();
  expect((await runner.run(doc))?.errors).toBe(0);
  doc.stackup.copperOz = 2;
  doc.revision++;
  expect((await runner.run(doc))?.violations).toMatchObject([{ code: "annular-ring" }]);
  doc.stackup.copperOz = 1;
  doc.stackup.layers = 4;
  pad!.widthMm = 0.9;
  doc.revision++;
  expect((await runner.run(doc))?.errors).toBe(0);
  doc.revision++;
  doc.rules.minAnnularRingMm = 0.19;
  expect((await runner.run(doc))?.errors).toBe(1);
});

test("same-terminal holes use pad spacing even across a shared land and at a rotated slot end", () => {
  const doc = createEmptyBoard("PTH", "jlcpcb-2l-adv");
  const [slot, round] = placeDrills(doc, [
    {
      ...terminal(0.18),
      shape: "oval",
      slotLengthMm: 1.2,
      widthMm: 1.56,
      layers: ["F.Cu", "B.Cu"],
    },
    { ...terminal(0.18), x: 1.35 },
  ]);
  expect(errors(doc)).toEqual([]);
  round!.x = 1.349;
  expect(errors(doc)).toEqual(["hole-to-hole"]);
  slot!.widthMm = 1.558;
  expect(errors(doc)).toEqual(["annular-ring", "hole-to-hole"]);
});

test("the full hole search reaches the pad spacing limit even for undersized lands", () => {
  const doc = createEmptyBoard("PTH", "jlcpcb-4l-adv");
  const [, right] = placeDrills(doc, [terminal(0.1), { ...terminal(0.1), x: 1.05 }]);
  expect(errors(doc)).toEqual(["annular-ring", "annular-ring"]);
  right!.x = 1.049;
  expect(errors(doc)).toEqual(["annular-ring", "hole-to-hole", "annular-ring"]);
});

test("a via near a plated pad keeps the board gap even on the same net", () => {
  const doc = createEmptyBoard();
  placeDrills(doc, [terminal(0.18)]);
  doc.components[0]!.pinNets = { "1": "GND" };
  doc.nets.push({ id: "GND", name: "GND", netClass: "power" });
  const via = insertLayerSwitchVia(doc, "GND", { x: 20.7, y: 20 }, "F.Cu", "B.Cu");
  doc.routes.vias.push(via);
  expect(errors(doc)).toEqual([]);
  doc.rules.minHoleToHoleMm = 0.251;
  expect(errors(doc)).toEqual(["hole-to-hole"]);
});

test("via pairs keep the board gap and respect the JLCPCB via limits", () => {
  const doc = createEmptyBoard();
  const a = insertLayerSwitchVia(doc, "GND", center, "F.Cu", "B.Cu");
  const b = { ...a, id: "other", x: 20.549 };
  doc.routes.vias.push(a, b);
  expect(errors(doc)).toEqual(["hole-to-hole"]);
  doc.rules.minHoleToHoleMm = 0.1;
  doc.rules.minAnnularRingMm = 0.04;
  b.x = 20.5;
  expect(errors(doc)).toEqual([]);
  b.x = 20.499;
  expect(errors(doc)).toEqual(["hole-to-hole"]);
  b.x = 22;
  b.drillMm = 0.502;
  expect(errors(doc)).toEqual(["annular-ring"]);
});

test("thermal and stitch drills keep via rings even on 2 oz boards", () => {
  const doc = createEmptyBoard();
  doc.stackup.copperOz = 2;
  const fp = generateFootprint("qfn");
  place(doc, fp);
  expect(errors(doc)).toEqual([]);
  const via = fp.pads.find((p) => p.drillMm)!;
  via.widthMm -= 0.002;
  expect(errors(doc)).toEqual(["annular-ring"]);
  const mount = createEmptyBoard();
  mount.stackup.copperOz = 2;
  place(mount, generateFootprint("mounting-hole", { style: "pth-via" }));
  expect(errors(mount)).toEqual([]);
});

for (const [profile, plated, drillMm] of [
  ["jlcpcb-2l-adv", true, 0.5],
  ["jlcpcb-4l-std", true, 0.35],
  ["jlcpcb-2l-std", false, 1],
  ["jlcpcb-4l-adv", false, 1],
] as const) {
  test(`${profile} checks board and footprint slot widths at ${drillMm} mm`, () => {
    const doc = createEmptyBoard("Slots", profile);
    const [pad] = placeDrills(doc, [
      {
        ...terminal(0.3),
        mount: plated ? "tht" : "npth",
        shape: "oval",
        drillMm,
        widthMm: drillMm + 0.6,
        heightMm: 3,
        slotLengthMm: 2,
      },
    ]);
    const slot = { id: "S", start: { x: 5, y: 5 }, end: { x: 8, y: 5 }, widthMm: drillMm, plated };
    doc.board.slots.push(slot);
    expect(errors(doc)).toEqual([]);
    slot.widthMm -= 0.001;
    pad!.drillMm = slot.widthMm;
    expect(errors(doc)).toEqual(["drill-size", "drill-size"]);
  });
}

test("round NPTH and plated drills differ from slots and from recommended PTH sizes", () => {
  const doc = createEmptyBoard();
  const hole = { ...center, id: "H", drillMm: 0.5, plated: false };
  doc.board.mountingHoles.push(hole);
  expect(errors(doc)).toEqual([]);
  hole.drillMm = 0.4;
  expect(errors(doc)).toEqual(["drill-size"]);
  doc.board.mountingHoles = [{ ...hole, plated: true, padMm: 1 }];
  expect(errors(doc)).toEqual([]);
});

for (const id of ["generic-2l", "pcbway-2l-std", "pcbway-4l-std"] as const) {
  test(`${id} retains its own ring, drill and spacing thresholds`, () => {
    const doc = createEmptyBoard("Other", id);
    doc.stackup.copperOz = 2;
    placeDrills(doc, [terminal(0.15), { ...terminal(0.15), x: 1.03 }]);
    doc.board.slots.push({
      id: "S",
      start: { x: 5, y: 5 },
      end: { x: 8, y: 5 },
      widthMm: 0.4,
      plated: false,
    });
    expect(errors(doc)).toEqual([]);
    doc.rules.minHoleToHoleMm = 0.44;
    doc.rules.minAnnularRingMm = 0.151;
    doc.rules.minHoleDiameterMm = 0.41;
    expect(errors(doc)).toEqual(["annular-ring", "hole-to-hole", "annular-ring", "drill-size"]);
  });
}
