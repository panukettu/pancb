import { expect, test } from "bun:test";
import { join } from "node:path";

import { contourBBox, createEmptyBoard } from "pancb";
import { createBoardBuilder, runBoardScript } from "pancb/sdk";

const examples = join(import.meta.dir, "../scripts/examples");
const dial = join(examples, "radial-dial.ts");

test("switch-matrix builds a wired 4×4 keypad in one revision", async () => {
  const sdk = await runBoardScript(join(examples, "switch-matrix.ts"), createEmptyBoard());
  const doc = sdk.build();
  expect(doc.revision).toBe(1);
  expect(doc.meta.name).toBe("Macro Pad 4x4");
  expect(contourBBox(doc.board.outline)).toMatchObject({ maxX: 92, maxY: 92 });
  expect(doc.board.mountingHoles).toHaveLength(4);
  expect(doc.components).toHaveLength(49);
  const last = doc.components.find(({ ref }) => ref === "SW16");
  expect(last?.x).toBeCloseTo(14 + 3 * 19.05, 6);
  expect(last?.y).toBeCloseTo(78 - 3 * 19.05, 6);
  expect(doc.components.find(({ ref }) => ref === "LED1")?.side).toBe("bottom");
  const column = doc.components.flatMap(({ ref, pinNets }) =>
    Object.entries(pinNets)
      .filter(([, id]) => id === "COL0")
      .map(([pin]) => `${ref}.${pin}`),
  );
  expect(column).toEqual(["SW1.1", "SW5.1", "SW9.1", "SW13.1", "J1.5"]);
  expect(sdk.drc().unroutedCount).toBeGreaterThan(0);
});

test("radial-dial places an LED arc and a 41-tick scale that follows its encoder", async () => {
  const sdk = await runBoardScript(dial, createEmptyBoard());
  const doc = sdk.build();
  expect(doc.art[0]).toMatchObject({
    anchorComponentId: "ENC1",
    geometry: { kind: "radial-ticks", count: 41, cx: 30, cy: 32 },
  });
  const leds = doc.components.filter(({ ref }) => ref.startsWith("LED"));
  expect(leds).toHaveLength(11);
  for (const led of leds) {
    expect(Math.hypot(led.x - 30, led.y - 32)).toBeCloseTo(17.5, 6);
  }
  const moved = createBoardBuilder(doc)
    .apply({ op: "update-component", id: "ENC1", patch: { x: 28, y: 30 } })
    .build();
  expect(moved.art[0]?.geometry).toMatchObject({ cx: 28, cy: 30 });
});

test("a failed script leaves the input board untouched", async () => {
  const doc = createBoardBuilder()
    .place("ENC1", "EC11", { familyId: "ec11" }, { x: 10, y: 10 })
    .build();
  const before = structuredClone(doc);
  await expect(runBoardScript(dial, doc)).rejects.toThrow("Duplicate ID ENC1");
  expect(doc).toEqual(before);
});

test("SDK profile changes keep layer count and rules together", () => {
  const sdk = createBoardBuilder().fabProfile("jlcpcb-4l-adv");
  expect(sdk.build()).toMatchObject({
    stackup: { layers: 4 },
    rules: { profileId: "jlcpcb-4l-adv" },
    meta: { fabProfileId: "jlcpcb-4l-adv" },
  });
  expect(sdk.fabProfile("generic-2l").build().stackup.layers).toBe(2);
});

test.each(["track", "via", "zone", "keepout"])(
  "a two-layer change cannot strand an inner %s",
  (kind) => {
    const sdk = createBoardBuilder().stackup({ layers: 4 });
    const layer = "In2.Cu";
    const points = [
      { x: 1, y: 1 },
      { x: 1, y: 5 },
      { x: 5, y: 5 },
    ];
    if (kind === "track") sdk.route("N", points, { layer });
    if (kind === "via") sdk.via("N", 1, 1, { layers: ["F.Cu", layer] });
    if (kind === "zone") sdk.zone({ net: "N", layer });
    if (kind === "keepout")
      sdk.apply({ op: "add-keepout", keepout: { id: "k", layer, shape: points } });
    const before = sdk.build();
    expect(() => sdk.stackup({ layers: 2 })).toThrow(/inner|In2.Cu/i);
    expect(() => sdk.fabProfile("pcbway-2l-std")).toThrow(/inner|In2.Cu/i);
    expect(sdk.build()).toEqual(before);
  },
);

test("inner surface lands stay on a four-layer stackup until their owner is removed", () => {
  const sdk = createBoardBuilder()
    .stackup({ layers: 4 })
    .place("R1", "10k", { familyId: "chip" }, { x: 10, y: 10 });
  const fp = structuredClone(Object.values(sdk.current.footprints)[0]!);
  fp.pads[0]!.layers = ["In1.Cu"];
  sdk.apply({ op: "upsert-footprint", footprint: fp });
  expect(() => sdk.stackup({ layers: 2 })).toThrow(/inner/i);
  sdk.apply({ op: "set-stackup", stackup: { layers: 2 } }, { op: "remove-component", id: "R1" });
  expect(sdk.build().stackup.layers).toBe(2);
});
