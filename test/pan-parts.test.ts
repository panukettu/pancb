import { expect, test } from "bun:test";

import { createStudioStore } from "../src/mainview/store.ts";
import {
  buildBoardSummary,
  buildPanPrompt,
  extractProposalPatch,
  verifyProposal,
} from "../src/pan/index.ts";
import { generateFootprint } from "../src/shared/footprints/catalog.ts";
import {
  boardPatchSchema,
  createDialReferenceBoard,
  createEmptyBoard,
  createStarterTemplate,
  rectContour,
} from "../src/shared/model/index.ts";

const connector = {
  op: "place-part",
  familyId: "jst-sh",
  params: { pins: "4" },
  pinNets: { 1: "GND", 2: "3V3" },
};

test("Pan can preview two Pico connectors with spare pins and accept or undo both together", () => {
  const document = createStarterTemplate("pico-proto");
  const original = structuredClone(document);
  const store = createStudioStore({
    document,
    projectDir: null,
    dirty: false,
    readOnly: false,
  });
  const reply = { baseRevision: document.revision, ops: [connector, connector] };
  expect(boardPatchSchema.safeParse(reply).success).toBe(false);
  const result = verifyProposal(document, extractProposalPatch(JSON.stringify(reply)));
  if (!result.ok) {
    throw new Error(result.error);
  }
  const { patch, previewDoc, addedIds } = result.proposal;
  expect(patch.ops.map(({ op }) => op)).toEqual([
    "upsert-footprint",
    "add-component",
    "add-component",
  ]);
  const fp = generateFootprint("jst-sh", { pins: "4" });
  expect(previewDoc.footprints[fp.id]).toEqual(fp);
  const parts = previewDoc.components.filter(({ id }) => addedIds.includes(id));
  expect(parts.map(({ ref }) => ref)).toEqual(["J2", "J3"]);
  expect(new Set(parts.map(({ x, y }) => `${x},${y}`)).size).toBe(2);
  for (const part of parts) {
    expect(part.footprintId).toBe(fp.id);
    expect(part.pinNets).toEqual({ 1: "GND", 2: "3V3" });
  }
  expect(previewDoc.nets).toEqual(original.nets);
  store.propose(result.proposal);
  expect(store.doc).toEqual(original);
  store.acceptProposal();
  expect(store.doc).toEqual(previewDoc);
  store.undo();
  expect(store.doc).toEqual({ ...original, revision: original.revision + 2 });
});

test("Pan previews the four-pin JST-SH when pins and pitch are JSON numbers", () => {
  const doc = createStarterTemplate("pico-proto");
  const ops = [{ ...connector, params: { pins: 4, pitch: 1 } }];
  const json = JSON.stringify({ baseRevision: doc.revision, ops });
  const result = verifyProposal(doc, extractProposalPatch(json));
  if (!result.ok) {
    throw new Error(result.error);
  }
  const fp = generateFootprint("jst-sh", { pins: "4", pitch: "1.00" });
  const { previewDoc } = result.proposal;
  expect(previewDoc.components.at(-1)?.footprintId).toBe(fp.id);
  expect(previewDoc.footprints[fp.id]).toEqual(fp);
});

test("the read-only brief shows real catalog variants and how to leave pins available", () => {
  const prompt = buildPanPrompt(createStarterTemplate("pico-proto"), {
    mode: "proposal",
    prompt: "can you add a two 4 pin jst-sh connectors with gnd, 3v3 and two pins?",
  });
  expect(prompt).toContain('"op":"place-part"');
  expect(prompt).toContain("pinNets");
  expect(prompt).toMatch(/jst-sh.*pins.*4.*right-angle.*vertical/u);
  expect(prompt).toMatch(/header.*pinsPerRow/u);
  expect(prompt).toMatch(/omit unspecified pins/iu);
  expect(prompt).toMatch(/ambiguous.*GPIO.*clarif/iu);
  expect(prompt).toMatch(/free pins.*unassigned/iu);
  expect(prompt).not.toContain("model3d");
});

test("a header can use an explicitly added net and reuse an embedded footprint", () => {
  const doc = createStarterTemplate("pico-proto");
  const fp = generateFootprint("header", { pinsPerRow: 3 });
  doc.footprints[fp.id] = fp;
  const net = { id: "n1", name: "SYNC", netClass: "signal" };
  const ops = [
    { op: "upsert-net", net },
    { op: "place-part", familyId: "header", params: { pinsPerRow: 3 }, pinNets: { 3: net.id } },
  ];
  const json = JSON.stringify({ baseRevision: doc.revision, ops });
  const result = verifyProposal(doc, extractProposalPatch(`\`\`\`json\n${json}\n\`\`\``));
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.proposal.patch.ops.map(({ op }) => op)).toEqual(["upsert-net", "add-component"]);
  expect(result.proposal.patch.label).toMatch(/J2.*pin 3 SYNC/iu);
  expect(result.proposal.previewDoc.components.at(-1)).toMatchObject({
    footprintId: fp.id,
    pinNets: { 3: net.id },
  });
});

test("the brief locates selected pads, artwork and mechanical features in board coordinates", () => {
  const doc = createDialReferenceBoard();
  const selectedIds = ["D1", "scale", "H1", "slot"];
  const summary = JSON.parse(buildBoardSummary(doc, { selectedIds }));
  expect(summary).toMatchObject({
    selectedIds,
    outline: doc.board.outline,
    mountingHoles: doc.board.mountingHoles,
    slots: doc.board.slots,
    components: expect.arrayContaining([
      expect.objectContaining({
        id: "D1",
        courtyard: { minX: 51.125, maxX: 52.875, minY: 13.25, maxY: 16.75 },
        pads: expect.arrayContaining([expect.objectContaining({ number: "1", x: 52, y: 16 })]),
      }),
    ]),
    art: expect.arrayContaining([
      expect.objectContaining({ id: "scale", geometry: doc.art[0]?.geometry }),
    ]),
  });
});

test("a relative placement follows the edited component origin in the same preview", () => {
  const doc = createDialReferenceBoard();
  const label = "Move SW1 up 2 mm and place a connector 10 mm to its left.";
  const ops = [
    { op: "update-component", id: "SW1", patch: { y: 27 } },
    { ...connector, at: { relativeTo: "SW1", dx: -10, dy: 0 } },
  ];
  const reply = JSON.stringify({ baseRevision: doc.revision, label, ops });
  const result = verifyProposal(doc, extractProposalPatch(reply));
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.proposal.patch.label).toMatch(/Move SW1.*43, 27.*Add J2.*33, 27/u);
  expect(result.proposal.previewDoc.components.at(-1)).toMatchObject({ x: 33, y: 27 });
  expect(doc.components.find((part) => part.id === "SW1")?.y).toBe(25);
  expect(buildPanPrompt(doc, { mode: "proposal", prompt: label })).toContain("relativeTo");
});

test("a stationary pin edit shows the final assignment and the disconnected pin", () => {
  const doc = createDialReferenceBoard();
  const ops = [
    { op: "upsert-net", net: { id: "n1", name: "SYNC", netClass: "signal" } },
    { op: "update-component", id: "D1", patch: { pinNets: { 1: "3V3" } } },
    { op: "update-component", id: "D1", patch: { pinNets: { 1: "n1" } } },
  ];
  const reply = JSON.stringify({ baseRevision: doc.revision, label: "Move D1 to GP5", ops });
  const result = verifyProposal(doc, extractProposalPatch(reply));
  if (!result.ok) {
    throw new Error(result.error);
  }
  const { label } = result.proposal.patch;
  expect(label).toMatch(/D1.*pin 1 GND → SYNC.*pin 2 KEY3 → unassigned/iu);
  expect(label).not.toMatch(/Move|GP5|3V3/u);
});

test("the summary reports a net rename once and identifies assembly and lock changes", () => {
  const doc = createStarterTemplate("pico-proto");
  const ops = [
    { op: "upsert-net", net: { id: "GND", name: "GROUND", netClass: "power" } },
    { op: "update-component", id: "J1", patch: { dnp: true, locked: true } },
  ];
  const reply = JSON.stringify({ baseRevision: doc.revision, ops });
  const result = verifyProposal(doc, extractProposalPatch(reply));
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.proposal.patch.label).toBe(
    "Preview · Update J1 · DNP · locked. Rename net GND → GROUND",
  );
});

test("reordered pin assignments leave an unchanged grid out of the preview summary", () => {
  const doc = createStarterTemplate("pico-proto");
  const grid = doc.components.find(({ ref }) => ref === "P1")!;
  const pinNets = Object.fromEntries(Object.entries(grid.pinNets).toReversed());
  const ops = [
    { op: "update-component", id: grid.id, patch: { pinNets } },
    { op: "set-meta", meta: { name: "Experiment" } },
  ];
  const reply = JSON.stringify({ baseRevision: doc.revision, ops });
  const result = verifyProposal(doc, extractProposalPatch(reply));
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.proposal.movedIds).toEqual([]);
  expect(result.proposal.patch.label).toBe("Preview · Rename to Experiment");
});

test("the brief groups repeated pads and excludes mounting holes from free pins", () => {
  const doc = createDialReferenceBoard();
  const led = doc.components.find(({ ref }) => ref === "D1")!;
  const { pads } = doc.footprints[led.footprintId]!;
  const pad = pads[0]!;
  pads.push({ ...pad, number: "1" }, { ...pad, number: "H", mount: "npth", drillMm: 1 });
  led.pinNets = { 2: "GND" };
  const brief = JSON.parse(buildBoardSummary(doc));
  expect(brief.components).toContainEqual(
    expect.objectContaining({ ref: "D1", unassignedPins: ["1"] }),
  );
});

test("an edit cannot assign a net to a nonexistent pin on an existing component", () => {
  const doc = createDialReferenceBoard();
  const ops = [{ op: "update-component", id: "D1", patch: { pinNets: { 9: "GND" } } }];
  const patch = extractProposalPatch(JSON.stringify({ baseRevision: doc.revision, ops }));
  expect(verifyProposal(doc, patch)).toEqual({
    ok: false,
    error: expect.stringMatching(/pin 9/iu),
  });
});

test("preview reports final references, values and board metadata with credentials removed", () => {
  const doc = createDialReferenceBoard();
  const ops = [
    { op: "set-meta", meta: { name: "Temporary" } },
    { op: "set-meta", meta: { name: "Mix", revisionLabel: "B" } },
    { op: "update-component", id: "R_DNP", patch: { ref: "R7", value: "2k API_KEY=private" } },
    { op: "remove-component", id: "SW2" },
  ];
  const reply = JSON.stringify({ baseRevision: doc.revision, label: "Connect J8", ops });
  const result = verifyProposal(doc, extractProposalPatch(reply));
  if (!result.ok) {
    throw new Error(result.error);
  }
  const { label } = result.proposal.patch;
  expect(label).toContain("Rename to Mix");
  expect(label).toMatch(/revision B/iu);
  expect(label).toMatch(/R_DNP → R7.*1k → 2k \[redacted\]/u);
  expect(label).toContain("Remove SW2");
  expect(label).not.toMatch(/Temporary|private|J8/u);
});

test("a new board uses the requested outline before placing parts", () => {
  const doc = createEmptyBoard();
  const prompt = buildPanPrompt(doc, { mode: "proposal", prompt: "Design a 90 by 60 mm board" });
  expect(prompt).toContain('"op":"set-outline"');
  const outline = rectContour(0, 0, 90, 60);
  const at = { x: 78, y: 50 };
  const ops = [
    { op: "set-outline", outline },
    { op: "place-part", familyId: "header", at },
  ];
  const reply = JSON.stringify({ baseRevision: doc.revision, ops });
  const result = verifyProposal(doc, extractProposalPatch(reply));
  if (!result.ok) {
    throw new Error(result.error);
  }
  expect(result.proposal.patch.label).toMatch(/90.*60.*mm/u);
  expect(result.proposal.previewDoc.board.outline).toEqual(outline);
  expect(result.proposal.previewDoc.components[0]).toMatchObject(at);
  expect(doc.board.outline).toEqual(rectContour(0, 0, 64, 40));
});

test("Check DFM can report findings without proposing an edit", () => {
  const doc = createStarterTemplate("pico-proto");
  const label = "No DFM issues found.";
  const patch = extractProposalPatch(
    JSON.stringify({ baseRevision: doc.revision, ops: [], label }),
  );
  expect(verifyProposal(doc, patch)).toEqual({ ok: false, error: label });
  const prompt = buildPanPrompt(doc, { mode: "proposal", prompt: "Check DFM" });
  expect(prompt).toMatch(/analysis.*"ops":\[\].*"label"/iu);
});

test("an empty reply without a reason yields a plain no-change message", () => {
  const doc = createStarterTemplate("pico-proto");
  const patch = extractProposalPatch(JSON.stringify({ baseRevision: doc.revision, ops: [] }));
  expect(verifyProposal(doc, patch)).toEqual({
    ok: false,
    error: "Pan proposed no changes.",
  });
});

test("stale or invalid placements reject the whole proposal including its net edits", () => {
  const doc = createStarterTemplate("pico-proto");
  const original = structuredClone(doc);
  const stale = JSON.stringify({ baseRevision: doc.revision + 1, ops: [connector] });
  expect(verifyProposal(doc, extractProposalPatch(stale))).toMatchObject({
    ok: false,
    error: expect.stringMatching(/revision/iu),
  });
  const addNet = { op: "upsert-net", net: { id: "n1", name: "SYNC", netClass: "signal" } };
  for (const [invalid, reason] of [
    [{ familyId: "missing" }, /family/iu],
    [{ at: { relativeTo: "missing", dx: 2, dy: 0 } }, /missing/iu],
    [{ params: { pins: "20" } }, /pins/iu],
    [{ params: { pins: 7 } }, /pins/iu],
    [{ params: { pitch: "1" } }, /pitch/iu],
    [{ familyId: "header", params: { pinsPerRow: "3" } }, /pinsPerRow/iu],
    [{ pinNets: { 5: "GND" } }, /pin.*5/iu],
    [{ pinNets: { 3: "UNKNOWN" } }, /net.*UNKNOWN/iu],
    [{ familyId: "header", params: { pinsPerRow: 40 } }, /space/iu],
  ] as const) {
    const ops = [addNet, connector, { ...connector, ...invalid }];
    const patch = extractProposalPatch(JSON.stringify({ baseRevision: doc.revision, ops }));
    expect(verifyProposal(doc, patch)).toEqual({ ok: false, error: expect.stringMatching(reason) });
  }
  expect(doc).toEqual(original);
});

test("misspelled placement fields cannot silently drop connections", () => {
  const ops = [connector, { op: "place-part", familyId: "header", pinNet: { 1: "GND" } }];
  expect(() => extractProposalPatch(JSON.stringify({ baseRevision: 0, ops }))).toThrow();
});
