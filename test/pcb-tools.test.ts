import { expect, test } from "bun:test";

import { createDesignDraftManager } from "../src/bun/design-draft.ts";
import { createPcbTools } from "../src/bun/pcb-tools.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  rectContour,
  sameBoardContent,
} from "../src/shared/model/index.ts";
import { computeConnectivity } from "../src/shared/routing/index.ts";

const initial = [
  "inspect_board",
  "search_parts",
  "place_components",
  "connect_pins",
  "route_net",
  "validate_board",
  "submit_proposal",
];
const extensions = [
  "inspect_pins",
  "inspect_selection",
  "inspect_part",
  "move_components",
  "set_outline",
  "add_labels",
  "upsert_zone",
  "refill_zones",
  "route_connection",
  "route_all",
  "rip_up",
  "render_board",
];

function setup() {
  const project = { projectDir: null, document: createEmptyBoard(), dirty: false, readOnly: false };
  const drafts = createDesignDraftManager();
  const started = drafts.beginDraft({ project, sessionId: "session", turnId: "turn" });
  if (!started.ok) {
    throw new Error(started.error);
  }
  return { project, drafts, tools: createPcbTools(drafts) };
}

type Tools = ReturnType<typeof createPcbTools>;

async function call(tools: Tools, name: string, args: unknown, fails = false) {
  const reply = await tools.call(name, args);
  const [first] = reply.content;
  if (first?.type !== "text") {
    throw new Error("Missing JSON result");
  }
  expect(reply.isError ?? false, first.text).toBe(fails);
  return JSON.parse(first.text);
}

interface Version {
  draftId: string;
  version: number;
}
function token({ draftId, version }: Version) {
  return { draftId, version };
}

const components = [
  { partId: "header", params: { pinsPerRow: 2 }, at: { x: 10, y: 15 }, value: "Supply" },
  { partId: "chip", at: { x: 20, y: 16.27 }, value: "330 ohm" },
  { partId: "smd-led", at: { x: 28, y: 16.27 }, rotDeg: 180, value: "Red" },
];

function pin(componentId: string, number: string) {
  return { componentId, number };
}

function circuit(header: string, resistor: string, led: string) {
  return [
    { name: "VCC", pins: [pin(header, "1"), pin(resistor, "1")] },
    { name: "LED+", pins: [pin(resistor, "2"), pin(led, "2")] },
    { name: "GND", pins: [pin(led, "1"), pin(header, "2")] },
  ];
}

async function placed(tools: Tools) {
  const board = await call(tools, "inspect_board", {});
  expect(board.version).toBe(0);
  expect(board.components).toEqual([]);
  const search = await call(tools, "search_parts", { query: "LED 0603" });
  expect(search.parts).toContainEqual(expect.objectContaining({ partId: "smd-led" }));
  const result = await call(tools, "place_components", { ...token(board), components });
  expect(result.version).toBe(1);
  expect(result.components[2].pads).toContainEqual(
    expect.objectContaining({ number: "2", x: 27.2, y: 16.27 }),
  );
  return result;
}

async function wired(tools: Tools) {
  const parts = await placed(tools);
  const [header, resistor, led] = parts.components;
  const nets = circuit(header.id, resistor.id, led.id);
  const bad = structuredClone(nets);
  bad[1]!.pins[0]!.number = "3";
  const error = await call(tools, "connect_pins", { ...token(parts), nets: bad }, true);
  expect(error).toMatchObject({
    applied: 0,
    version: 1,
    errors: [{ op: 1, path: "pins[0].number", value: "3", code: "unknown_pin" }],
  });
  expect((await call(tools, "inspect_board", {})).nets).toEqual([]);
  const assigned = await call(tools, "connect_pins", { ...token(parts), nets });
  expect(assigned.version).toBe(2);
  return assigned;
}

async function ledReview(tools: Tools) {
  const assigned = await wired(tools);
  let current = token(assigned);
  for (const net of assigned.nets) {
    const route = await call(tools, "route_net", { ...current, netId: net.id });
    expect(route.nets[0].groups).toHaveLength(1);
    expect(route.nets[0].trackIds.length).toBeGreaterThan(0);
    current = token(route);
  }
  const labeled = await correctedLabels(tools, current);
  const checks = await call(tools, "validate_board", token(labeled));
  expect(checks.unassigned).toEqual([]);
  expect(checks.connectivity.unroutedCount).toBe(0);
  expect(checks.drc.errors).toBe(0);
  expect(checks.unknownFunctions.length).toBeGreaterThan(0);
  return call(tools, "submit_proposal", token(checks));
}

test("single PCB registry builds and freezes an LED series circuit, accepts once and undoes once", async () => {
  const { tools, drafts, project } = setup();
  const list = tools.list();
  expect(list.map((t) => t.name).toSorted()).toEqual([...initial, ...extensions].toSorted());
  for (const entry of list) {
    expect(entry.inputSchema).toMatchObject({ type: "object" });
  }
  const review = await ledReview(tools);
  expect(review.completion).toBe("incomplete");
  expect(review.unknownFunctions).toHaveLength(6);
  expect(review.connectivity.airwires).toEqual([]);
  expect(review.reviewId).toBe(drafts.getReview()?.reviewId);
  expect(drafts.getReview()?.blockers).toContainEqual(
    expect.objectContaining({ code: "unknown_function" }),
  );
  expect(project.document.components).toEqual([]);
  await call(tools, "place_components", { ...token(review), components }, true);
  const accepted = await drafts.accept(review.draftId, project, (patch) =>
    applyBoardPatch(project.document, patch),
  );
  if (!accepted.ok) {
    throw new Error(accepted.error);
  }
  const { document, inverseOps } = accepted.patchResult;
  expect(document.art).toEqual(accepted.review.proposal.previewDoc.art);
  expect(document.art.map((a) => a.geometry.kind === "text" && a.geometry.text)).toEqual([
    "J1",
    "+",
    "-",
    "R1",
    "D1",
    "K",
  ]);
  const [vcc, anode, gnd] = [document.nets[0]!.id, document.nets[1]!.id, document.nets[2]!.id];
  expect(document.components.map((c) => c.pinNets)).toEqual([
    { 1: vcc, 2: gnd },
    { 1: vcc, 2: anode },
    { 1: gnd, 2: anode },
  ]);
  expect(computeConnectivity(document).airwires).toEqual([]);
  expect(runDrc(document).errors).toBe(0);
  const undo = applyBoardPatch(document, { baseRevision: document.revision, ops: inverseOps });
  expect(undo.ok && sameBoardContent(undo.document, project.document)).toBeTrue();
});

async function correctedLabels(tools: Tools, version: Version) {
  const board = await call(tools, "inspect_board", {});
  const led = board.components[2];
  const labels = ["J1", "+", "-", "R1", "D1", "K"].map((text, i) => ({
    text,
    at: { x: 5 + i * 6, y: 24 },
    side: "top",
    fontSizeMm: 1,
    rotDeg: 0,
  }));
  const bad = structuredClone(labels);
  bad[1]!.fontSizeMm = -1;
  bad[4]!.text = " ";
  const rejected = await call(tools, "add_labels", { ...version, labels: bad }, true);
  expect(rejected.errors.map((e: { op: number; path: string }) => [e.op, e.path])).toEqual([
    [1, "fontSizeMm"],
    [4, "text"],
  ]);
  expect((await call(tools, "inspect_board", {})).labels).toHaveLength(0);
  const last = { ...labels.pop(), at: { relativeTo: led.id, dx: 0, dy: -4 } };
  const result = await call(tools, "add_labels", { ...version, labels: [...labels, last] });
  expect(result.labels).toHaveLength(6);
  expect(result.labels.at(-1)).toMatchObject({
    finishRecipe: "silkscreen",
    anchorComponentId: led.id,
    geometry: { kind: "text", text: "K", x: 28, y: 20.27 },
  });
  return result;
}

test("discard a routed LED review without changing the blank project", async () => {
  const { tools, drafts, project } = setup();
  const routed = await call(tools, "route_all", token(await wired(tools)));
  const review = await call(tools, "submit_proposal", token(routed));
  expect(drafts.getReview()?.proposal.previewDoc.routes.tracks.length).toBeGreaterThan(0);
  expect(drafts.discard(review.draftId)).toBeTrue();
  expect(project.document).toEqual(createEmptyBoard());
  expect(drafts.getSnapshot()).toBeNull();
});

test("writes require the current draft and version and honor cancellation and queued races", async () => {
  const { tools, drafts } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const args = { ...current, components };
  await call(tools, "place_components", { components }, true);
  await call(tools, "place_components", { ...args, draftId: "another" }, true);
  const controller = new AbortController();
  const pending = tools.call("place_components", args, controller.signal);
  controller.abort();
  expect((await pending).isError).toBeTrue();
  expect(drafts.getSnapshot()?.previewVersion).toBe(0);
  const results = await Promise.all([
    tools.call("place_components", args),
    tools.call("place_components", args),
  ]);
  expect(results.filter((r) => r.isError)).toHaveLength(1);
  expect(drafts.getSnapshot()?.document.components).toHaveLength(3);
  const stale = await call(tools, "submit_proposal", current, true);
  expect(stale.errors[0].code).toBe("stale-version");
  expect(drafts.getReview()).toBeNull();
});

test("connection, all-net routing and rip-up protect input copper across drafts", async () => {
  const { tools, drafts, project } = setup();
  const assigned = await wired(tools);
  const [header, resistor] = drafts.getSnapshot()!.document.components;
  const from = pin(header!.id, "1");
  const to = pin(resistor!.id, "1");
  const bad = await call(
    tools,
    "route_connection",
    { ...token(assigned), from, to, constraints: { widthMm: 0.01 } },
    true,
  );
  expect(bad.errors[0].path).toBe("constraints.widthMm");
  const route = await call(tools, "route_connection", { ...token(assigned), from, to });
  expect(route.connectivity.unroutedCount).toBe(2);
  const base = drafts.getSnapshot()!.document;
  drafts.discard();
  drafts.beginDraft({
    project: { ...project, document: base },
    sessionId: "session",
    turnId: "next",
  });
  const current = token(await call(tools, "inspect_board", {}));
  const netId = assigned.nets[0].id;
  await call(tools, "rip_up", { ...current, netId, draftRouteIds: route.nets[0].trackIds }, true);
  const kept = await call(tools, "rip_up", { ...current, netId });
  expect(kept.applied).toBe(0);
  expect(kept.blockers[0].code).toBe("locked");
  const all = await call(tools, "route_all", current);
  expect(all.drc.errors).toBe(0);
  const removed = await call(tools, "rip_up", { ...token(all), netId: assigned.nets[1].id });
  expect(removed.connectivity.unroutedCount).toBe(1);
  const review = await call(tools, "submit_proposal", token(removed));
  expect(review.blockers).toContainEqual(expect.objectContaining({ code: "unconnected" }));
  expect(drafts.getReview()?.proposal.previewDoc.routes.tracks).toEqual(
    expect.arrayContaining(base.routes.tracks),
  );
});

test("inspect and render both sides, a selected component and a region after a relative move", async () => {
  const { tools, drafts } = setup();
  const part = await call(tools, "inspect_part", { partId: "header", params: { pinsPerRow: 2 } });
  expect(part.pads).toHaveLength(2);
  const parts = await placed(tools);
  const [header, resistor] = parts.components;
  const focused = createPcbTools(drafts, { getSelection: () => [resistor.id] });
  const move = {
    componentId: resistor.id,
    side: "bottom",
    at: { relativeTo: header.id, dx: 5, dy: 5 },
  };
  const moved = await call(focused, "move_components", { ...token(parts), components: [move] });
  expect(moved.components[0].pads[0].layers).toEqual(["B.Cu"]);
  const region = { minX: 12, minY: 17, maxX: 18, maxY: 23 };
  const board = await call(focused, "inspect_board", { region });
  expect(board.components.map((c: { id: string }) => c.id)).toEqual([resistor.id]);
  expect((await call(focused, "inspect_selection", {})).items[0]).toMatchObject({ x: 15, y: 20 });
  const pins = await call(focused, "inspect_pins", { componentId: resistor.id });
  expect(pins.pins[0].positions[0]).toEqual({ x: 15.8, y: 20 });
  const pngs = [];
  for (const side of ["top", "bottom"]) {
    const rendered = await focused.call("render_board", { side, width: 128, height: 128, region });
    const image = rendered.content[1];
    expect(image?.mimeType).toBe("image/png");
    expect(Buffer.from(image!.data, "base64").subarray(1, 4).toString()).toBe("PNG");
    pngs.push(image!.data);
  }
  expect(pngs[0]).not.toBe(pngs[1]);
});

test("outline and zone geometry round trip through refill, validation and frozen review", async () => {
  const { tools, drafts } = setup();
  const assigned = await wired(tools);
  const outline = rectContour(0, 0, 45, 32);
  const invalid = { ...outline, edges: outline.edges.slice(0, -1) };
  await call(tools, "set_outline", { ...token(assigned), outline: invalid }, true);
  const resize = await call(tools, "set_outline", { ...token(assigned), outline });
  const zone = {
    netId: assigned.nets[0].id,
    layer: "B.Cu",
    outline: [
      { x: 2, y: 2 },
      { x: 35, y: 2 },
      { x: 35, y: 30 },
      { x: 2, y: 30 },
    ],
    priority: 1,
    thermalStyle: "solid",
    thermalGapMm: 0.3,
    thermalSpokeMm: 0.3,
    clearanceMm: 0.3,
    removeIslands: true,
    fillStyle: "solid",
  };
  const created = await call(tools, "upsert_zone", { ...token(resize), zone });
  const filled = await call(tools, "refill_zones", token(created));
  expect(filled.zones[0].polygons).toBeGreaterThan(0);
  const changed = await call(tools, "upsert_zone", {
    ...token(filled),
    zone: { ...created.zone, clearanceMm: 0.4 },
  });
  const checks = await call(tools, "validate_board", token(changed));
  expect(checks.version).toBe(changed.version + 1);
  expect(drafts.getSnapshot()?.drc).toMatchObject({
    status: "ready",
    previewVersion: checks.version,
  });
  expect(checks.drc.unroutedCount).toBe(3);
  const review = await call(tools, "submit_proposal", token(checks));
  expect(review.drcAfter.violations).toEqual(checks.drc.violations);
  expect(drafts.getReview()?.proposal.previewDoc.board.outline).toEqual(outline);
  expect(
    drafts.getReview()?.proposal.previewDoc.routes.zones[0]?.filledPolygons?.length,
  ).toBeGreaterThan(0);
});

test("aborting a submission queued behind another draft task leaves the version editable", async () => {
  const { tools, drafts } = setup();
  const current = token(await placed(tools));
  const barrier = drafts.runMutation({
    draftId: current.draftId,
    prepare: async () => {
      await Bun.sleep(20);
      return [];
    },
  });
  const controller = new AbortController();
  const submit = tools.call("submit_proposal", current, controller.signal);
  await Bun.sleep(1);
  controller.abort();
  await barrier;
  const response = await submit;
  expect(response.isError).toBeTrue();
  expect(drafts.getReview()).toBeNull();
  expect(drafts.getSnapshot()?.phase).toBe("working");
});

test("pin edits retain other assignments, reject conflicts and respect locked parts", async () => {
  const { tools, drafts } = setup();
  const assigned = await wired(tools);
  const [header, resistor] = drafts.getSnapshot()!.document.components;
  const pins = [pin(header!.id, "1")];
  const change = { netId: assigned.nets[2].id, pins };
  const conflict = await call(
    tools,
    "connect_pins",
    { ...token(assigned), nets: [change, { name: "other", pins }] },
    true,
  );
  expect(conflict.errors[0].code).toBe("conflicting_pin");
  const changed = await call(tools, "connect_pins", { ...token(assigned), nets: [change] });
  expect(changed.assignments).toHaveLength(1);
  expect(drafts.getSnapshot()?.document.components[0]?.pinNets).toEqual({
    1: assigned.nets[2].id,
    2: assigned.nets[2].id,
  });
  await drafts.applyBatch({
    draftId: changed.draftId,
    ops: [{ op: "update-component", id: header!.id, patch: { locked: true } }],
  });
  const current = token(await call(tools, "inspect_board", {}));
  const moves = [resistor, header].map((c) => ({ componentId: c!.id, rotDeg: 90 }));
  const locked = await call(tools, "move_components", { ...current, components: moves }, true);
  expect(locked.errors[0]).toMatchObject({ op: 1, code: "locked" });
  expect(drafts.getSnapshot()?.document.components[1]?.rotDeg).toBe(0);
});

test("inspection reports physical obstacles and draft ownership, with no board-wide clutter in a region", async () => {
  const { tools } = setup();
  const result = await call(tools, "route_all", token(await wired(tools)));
  const board = await call(tools, "inspect_board", {});
  expect(board.tracks).toHaveLength(result.tracks.length);
  expect(board.tracks.every((t: { draft: boolean }) => t.draft)).toBeTrue();
  const empty = await call(tools, "inspect_board", {
    region: { minX: 56, minY: 31, maxX: 58, maxY: 37 },
  });
  expect(empty.tracks).toEqual([]);
  const checks = await call(tools, "validate_board", token(result));
  expect(checks.groups.map((n: { groups: unknown[] }) => n.groups.length)).toEqual([1, 1, 1]);
});

test("submission checks fresh pin coverage and DRC without trusting caller status", async () => {
  const { tools, drafts } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const result = await call(tools, "place_components", {
    ...current,
    components: [components[0], { ...components[1], at: components[0]!.at }],
  });
  await call(
    tools,
    "submit_proposal",
    { ...token(result), completion: "ready", blockers: [] },
    true,
  );
  const review = await call(tools, "submit_proposal", token(result));
  expect(review.unassigned).toHaveLength(4);
  expect(review.connectivity.unroutedCount).toBe(0);
  expect(review.drcAfter.errors).toBeGreaterThan(0);
  expect(review.blockers).toContainEqual(expect.objectContaining({ code: "courtyard-overlap" }));
  expect(drafts.getReview()?.completion).toBe("incomplete");
});

test("late reads cannot return a discarded board or disclose the replacement draft", async () => {
  const { tools, drafts, project } = setup();
  const original = await placed(tools);
  const read = tools.call("inspect_board", {});
  drafts.discard(original.draftId);
  drafts.beginDraft({ project, sessionId: "next", turnId: "replacement" });
  const result = await read;
  expect(result.isError).toBeTrue();
  expect(result.content[0].text).not.toContain(drafts.getSnapshot()!.draftId);
  expect(result.content[0].text).not.toContain(original.components[0].id);
});

test("repeated moves cannot return a position that disagrees with the committed batch", async () => {
  const { tools, drafts } = setup();
  const parts = await placed(tools);
  const componentId = parts.components[1].id;
  const moves = [
    { componentId, at: { x: 12, y: 12 } },
    { componentId, rotDeg: 90 },
  ];
  const result = await call(tools, "move_components", { ...token(parts), components: moves });
  expect(result.components).toMatchObject([{ id: componentId, x: 12, y: 12, rotDeg: 90 }]);
  expect(drafts.getSnapshot()?.document.components[1]).toMatchObject({ x: 12, y: 12, rotDeg: 90 });
});
