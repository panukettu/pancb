import { expect, test } from "bun:test";

import { createDesignDraftManager, type DraftBlocker } from "../src/bun/design-draft.ts";
import { createPcbTools } from "../src/bun/pcb-tools.ts";
import type { FieldError } from "../src/bun/pcb-tools/contract.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { generateDeviceFootprint } from "../src/shared/footprints/index.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  rectContour,
  sameBoardContent,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { getBoardCopper } from "../src/shared/routing/connectivity.ts";
import { computeConnectivity, resolvePadPosition } from "../src/shared/routing/index.ts";
import type {
  ArtItem,
  ComponentInstance,
  DrcViolation,
  Pad,
  PinCoverageEntry,
} from "../src/types.ts";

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
  "remove_items",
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
  { partId: "header-1x2-2.54", at: { x: 10, y: 15 }, value: "Supply" },
  { partId: "chip-resistor", at: { x: 20, y: 16.27 }, value: "330 ohm" },
  { partId: "led-0603-k1", at: { x: 28, y: 16.27 }, rotDeg: 180, value: "Red" },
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
  expect(search.parts[0]).toMatchObject({
    partId: "led-0603-k1",
    source: { kind: "board-convention" },
    pins: [
      { number: "1", name: "K" },
      { number: "2", name: "A" },
    ],
  });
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
  expect(checks.unknownFunctions).toEqual([]);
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
  expect(review.completion).toBe("ready");
  expect(review.coverage.assigned).toHaveLength(6);
  expect(review.connectivity.airwires).toEqual([]);
  expect(review.reviewId).toBe(drafts.getReview()?.reviewId);
  expect(drafts.getReview()?.blockers).toEqual([]);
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
  const led = document.components[2]!;
  const ledFp = document.footprints[led.footprintId]!;
  expect(
    resolvePadPosition(
      led,
      ledFp.pads.find((p) => p.number === "1")!,
    ),
  ).toEqual({
    x: 28.8,
    y: 16.27,
  });
  expect(
    resolvePadPosition(
      led,
      ledFp.pads.find((p) => p.number === "2")!,
    ),
  ).toEqual({
    x: 27.2,
    y: 16.27,
  });
  const { copper, groups } = getBoardCopper(document);
  const padCopper = (ref: string) => copper.find((c) => c.kind === "pad" && c.ref === ref)!;
  expect(groups.root(padCopper("D1.1"))).toBe(groups.root(padCopper("J1.2")));
  expect(groups.root(padCopper("D1.2"))).toBe(groups.root(padCopper("R1.2")));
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
  expect(rejected.errors.map((e: FieldError) => [e.op, e.path])).toEqual([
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
  expect(board.components.map((c: ComponentInstance) => c.id)).toEqual([resistor.id]);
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

function backZone(netId: string) {
  return {
    netId,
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
}

test("outline and zone geometry round trip through refill, validation and frozen review", async () => {
  const { tools, drafts } = setup();
  const assigned = await wired(tools);
  const outline = rectContour(0, 0, 45, 32);
  const invalid = { ...outline, edges: outline.edges.slice(0, -1) };
  await call(tools, "set_outline", { ...token(assigned), outline: invalid }, true);
  const resize = await call(tools, "set_outline", { ...token(assigned), outline });
  const zone = backZone(assigned.nets[0].id);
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

interface InspectedTrack {
  draft: boolean;
}

interface NetIslands {
  groups: unknown[];
}

test("inspection reports physical obstacles and draft ownership, with no board-wide clutter in a region", async () => {
  const { tools } = setup();
  const result = await call(tools, "route_all", token(await wired(tools)));
  const board = await call(tools, "inspect_board", {});
  expect(board.tracks).toHaveLength(result.tracks.length);
  expect(board.tracks.every((t: InspectedTrack) => t.draft)).toBeTrue();
  const empty = await call(tools, "inspect_board", {
    region: { minX: 56, minY: 31, maxX: 58, maxY: 37 },
  });
  expect(empty.tracks).toEqual([]);
  const checks = await call(tools, "validate_board", token(result));
  expect(checks.groups.map((n: NetIslands) => n.groups.length)).toEqual([1, 1, 1]);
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
  drafts.recordDrcResult(result.draftId, result.version, runDrc(createEmptyBoard()));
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

const tp = "toppwr-tp4057-42-sot236";
const usb = "gct-usb4125-gf-a";

async function placeCharger(tools: Tools) {
  const board = await call(tools, "inspect_board", {});
  return call(tools, "place_components", {
    ...token(board),
    components: [{ partId: tp, at: { x: 20, y: 20 } }],
  });
}

test("device search, inspection and placement retain the source, selected package and verified pin functions", async () => {
  const { tools } = setup();
  const search = await call(tools, "search_parts", { query: "TP4057" });
  expect(search.parts[0]).toMatchObject({
    partId: tp,
    mapping: "verified",
    source: { mpn: "TP4057-42-SOT236" },
  });
  const receptacle = await call(tools, "inspect_part", { partId: usb });
  expect(receptacle.device).toMatchObject({
    id: usb,
    packageName: "USB4125",
    source: { revision: "A6" },
  });
  expect(receptacle.device.pins).toContainEqual(
    expect.objectContaining({ number: "A5", name: "CC1", requirement: "required" }),
  );
  const bad = await call(
    tools,
    "place_components",
    { ...token(search), components: [{ partId: tp, params: { package: "SOT-23-5" } }] },
    true,
  );
  expect(bad.errors[0].path).toBe("params");
  const parts = await placeCharger(tools);
  expect(parts.components[0]).toMatchObject({
    partId: tp,
    deviceId: tp,
    ref: "U1",
    value: "TP4057",
  });
  const pins = await call(tools, "inspect_pins", { componentId: parts.components[0].id });
  expect(pins.pins[3]).toMatchObject({
    name: "VCC",
    requirement: "required",
    number: "4",
    landNumber: "4",
  });
  expect(pins.pins[3].function).toContain("supply");
});

test("submission preserves required and optional coverage on a physically clean draft", async () => {
  const { tools, drafts } = setup();
  const parts = await placeCharger(tools);
  const checks = await call(tools, "validate_board", token(parts));
  expect(checks.coverage.missingRequired.map((p: PinCoverageEntry) => p.pinNumber)).toEqual([
    "2",
    "3",
    "4",
    "6",
  ]);
  expect(checks.coverage.unassignedOptional.map((p: PinCoverageEntry) => p.pinNumber)).toEqual([
    "1",
    "5",
  ]);
  expect(checks.unknownFunctions).toEqual([]);
  expect(checks.drc.errors).toBe(0);
  expect(checks.connectivity.unroutedCount).toBe(0);
  const review = await call(tools, "submit_proposal", token(checks));
  expect(review.coverage).toEqual(checks.coverage);
  expect(review.completion).toBe("incomplete");
  expect(review.blockers).toHaveLength(4);
  expect(review.blockers.every((b: DraftBlocker) => b.code === "missing_required")).toBeTrue();
  expect(drafts.getReview()?.blockers).toEqual(review.blockers);
  expect(drafts.getReview()?.proposal.previewDoc.components[0]?.deviceId).toBe(tp);
});

test("singleton net names cannot turn isolated required pins into a ready circuit", async () => {
  const { tools, drafts } = setup();
  const placed = await placeCharger(tools);
  const nets = ["2", "3", "4", "6"].map((n) => ({
    name: "N" + n,
    pins: [pin(placed.components[0].id, n)],
  }));
  const connected = await call(tools, "connect_pins", { ...token(placed), nets });
  const review = await call(tools, "submit_proposal", token(connected));
  expect(review.coverage.missingRequired).toEqual([]);
  expect(review.coverage.unassignedOptional).toHaveLength(2);
  expect(review.drcAfter.errors).toBe(0);
  expect(review.completion).toBe("incomplete");
  expect(review.blockers).toHaveLength(4);
  expect(drafts.getReview()?.blockers.every((b) => b.code === "isolated_required")).toBeTrue();
});

test("a package with a matching value stays unknown beside a verified part", async () => {
  const { tools } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const placements = [
    { partId: "sot", params: { package: "SOT-23-6" }, value: "TP4057", at: { x: 20, y: 20 } },
    { partId: usb, at: { x: 40, y: 20 } },
  ];
  const parts = await call(tools, "place_components", { ...current, components: placements });
  const checks = await call(tools, "validate_board", token(parts));
  expect(checks.coverage.unassignedUnknown).toHaveLength(6);
  expect(checks.coverage.unknownFunctions).toHaveLength(6);
  expect(checks.coverage.missingRequired).toHaveLength(6);
  expect(checks.coverage.unassignedOptional).toMatchObject([{ pinNumber: "S1", deviceId: usb }]);
  expect(parts.components[1].pads.filter((p: Pad) => p.number === "A12")).toHaveLength(1);
  const review = await call(tools, "submit_proposal", token(checks));
  expect(review.completion).toBe("incomplete");
  expect(review.blockers).toContainEqual(
    expect.objectContaining({
      code: "unknown_function",
      itemIds: [parts.components[0].id],
    }),
  );
});

test("generic shared lands reject conflicting aliases atomically and route using the secondary alias", async () => {
  const { tools, drafts } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const placements = [
    { partId: "usb-c", params: { pins: "6" }, at: { x: 20, y: 12 } },
    { partId: "chip", at: { x: 18.3, y: 25 } },
  ];
  const parts = await call(tools, "place_components", { ...current, components: placements });
  const [jack, resistor] = parts.components;
  expect(jack.pads[0].pinNumbers).toEqual(["A12", "B1"]);
  const from = pin(jack.id, "B1");
  const to = pin(resistor.id, "1");
  const gnd = { name: "GND", pins: [from, to] };
  const bad = { name: "Other", pins: [pin(jack.id, "A12")] };
  const err = await call(tools, "connect_pins", { ...token(parts), nets: [gnd, bad] }, true);
  expect(err.errors[0]).toMatchObject({
    code: "shared-pad-net-conflict",
    op: 1,
    path: "pins[0].number",
    value: "A12",
  });
  expect(drafts.getSnapshot()?.document.nets).toEqual([]);
  const assigned = await call(tools, "connect_pins", { ...token(parts), nets: [gnd] });
  await call(tools, "connect_pins", { ...token(assigned), nets: [bad] }, true);
  const routed = await call(tools, "route_connection", { ...token(assigned), from, to });
  expect(routed.tracks.length).toBeGreaterThan(0);
  expect(routed.drc.errors).toBe(0);
  const pins = await call(tools, "inspect_pins", { componentId: jack.id });
  for (const number of ["A12", "B1"]) {
    expect(pins.pins).toContainEqual(
      expect.objectContaining({
        number,
        landNumber: "A12",
        netId: assigned.nets[0].id,
        routing: "Connected",
      }),
    );
  }
});

test("submission rechecks repaired wiring and drops the resolved airwire after validation", async () => {
  const { tools, drafts } = setup();
  const first = await placeCharger(tools);
  const second = await call(tools, "place_components", {
    ...token(first),
    components: [{ partId: tp, at: { x: 20, y: 30 } }],
  });
  const initial = await call(tools, "validate_board", token(second));
  expect(initial.coverage.missingRequired).toHaveLength(8);
  const pins = initial.coverage.missingRequired
    .filter((entry: PinCoverageEntry) => entry.pinNumber === "2")
    .map((entry: PinCoverageEntry) => pin(entry.componentId, entry.pinNumber));
  const assigned = await call(tools, "connect_pins", {
    ...token(initial),
    nets: [{ name: "GND", pins }],
  });
  const airwire = await call(tools, "validate_board", token(assigned));
  expect(airwire.connectivity.unroutedCount).toBe(1);
  const routed = await call(tools, "route_net", { ...token(airwire), netId: assigned.nets[0].id });
  const review = await call(tools, "submit_proposal", token(routed));
  expect(review.coverage.missingRequired).toHaveLength(6);
  expect(review.blockers).toHaveLength(6);
  expect(review.drcAfter.errors).toBe(0);
  expect(review.connectivity.airwires).toEqual([]);
  expect(drafts.getReview()?.blockers).toEqual(review.blockers);
  expect(drafts.getReview()?.drcAfter).toEqual(review.drcAfter);
});

test("verified parts reuse the same embedded footprint after file serialization", async () => {
  const { tools, drafts, project } = setup();
  const first = await placeCharger(tools);
  const document = JSON.parse(serializeBoardDocument(drafts.getSnapshot()!.document));
  drafts.discard(first.draftId);
  drafts.beginDraft({ project: { ...project, document }, sessionId: "session", turnId: "second" });
  const board = await call(tools, "inspect_board", {});
  const second = await call(tools, "place_components", {
    ...token(board),
    components: [{ partId: tp, at: { x: 30, y: 20 } }],
  });
  expect(second.components[0].footprintId).toBe(first.components[0].footprintId);
  expect(second.components[0].ref).toBe("U2");
});

test("preexisting assignments to nonexistent pins stay visible as blockers", async () => {
  const { tools, drafts } = setup();
  const placed = await placeCharger(tools);
  const component = placed.components[0];
  const result = await drafts.applyBatch({
    draftId: placed.draftId,
    ops: [
      { op: "upsert-net", net: { id: "net", name: "GND", netClass: "Default" } },
      { op: "update-component", id: component.id, patch: { pinNets: { "7": "net" } } },
    ],
  });
  expect(result.ok).toBeTrue();
  const current = await call(tools, "inspect_board", {});
  const checks = await call(tools, "validate_board", token(current));
  expect(checks.drc.violations.filter((v: DrcViolation) => v.code === "unknown-pin")).toHaveLength(
    1,
  );
  expect(checks.blockers.filter((v: DraftBlocker) => v.code === "unknown-pin")).toHaveLength(1);
  expect(checks.blockers).toContainEqual(
    expect.objectContaining({
      code: "unknown-pin",
      itemIds: [component.id],
      message: expect.stringContaining("7"),
    }),
  );
  const rejected = await call(tools, "submit_proposal", token(checks), true);
  expect(rejected.errors[0]).toMatchObject({
    code: "unknown-pin",
    hint: expect.stringContaining("7"),
  });
  expect(drafts.getReview()).toBeNull();
});

test("a routed connector fixture with only optional shell pins open passes review checks", async () => {
  const { tools, drafts } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const parts = await call(tools, "place_components", {
    ...current,
    components: [
      { partId: usb, at: { x: 20, y: 10 } },
      { partId: usb, at: { x: 20, y: 30 }, rotDeg: 180 },
    ],
  });
  const [a, b] = parts.components;
  const numbers = ["B12", "B9", "A5", "B5", "A9", "A12"];
  const nets = numbers.map((number, i) => ({
    name: "Contact " + number,
    pins: [pin(a.id, number), pin(b.id, numbers.at(-1 - i)!)],
  }));
  const wired = await call(tools, "connect_pins", { ...token(parts), nets });
  const checks = await call(tools, "validate_board", token(wired));
  expect(checks.connectivity.unroutedCount).toBe(6);
  expect(checks.coverage.missingRequired).toEqual([]);
  const routed = await call(tools, "route_all", token(checks));
  const review = await call(tools, "submit_proposal", token(routed));
  expect(review.coverage.unassignedOptional).toHaveLength(2);
  expect(review.coverage.assigned).toHaveLength(12);
  expect(review.drcAfter.errors).toBe(0);
  expect(review.connectivity.airwires).toEqual([]);
  expect(review.blockers).toEqual([]);
  expect(review.completion).toBe("ready");
  expect(drafts.getReview()?.completion).toBe("ready");
});

test("net width constraints survive assignment and reject incompatible reuse", async () => {
  const { tools } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const parts = await call(tools, "place_components", {
    ...current,
    components: [
      { partId: "chip", value: "1k", at: { x: 15, y: 10 } },
      { partId: "chip", value: "10uF", at: { x: 15, y: 20 } },
    ],
  });
  const pins = [pin(parts.components[0].id, "1"), pin(parts.components[1].id, "1")];
  const power = { name: "VCC", minWidthMm: 0.4, pins };
  const ground = { name: "GND", pins: pins.map((p) => pin(p.componentId, "2")) };
  const assigned = await call(tools, "connect_pins", { ...token(parts), nets: [power, ground] });
  expect(assigned.nets[0].minWidthMm).toBe(0.4);
  const conflict = await call(
    tools,
    "connect_pins",
    {
      ...token(assigned),
      nets: [{ ...power, minWidthMm: 0.25 }],
    },
    true,
  );
  expect(conflict.errors[0]).toMatchObject({ path: "minWidthMm", value: 0.25 });
  const routed = await call(tools, "route_all", token(assigned));
  const review = await call(tools, "submit_proposal", token(routed));
  expect(review.drcAfter.errors).toBe(0);
  expect(review.connectivity.airwires).toEqual([]);
  expect(review.unassigned).toEqual([]);
  expect(review.unknownFunctions).toHaveLength(4);
  expect(review.completion).toBe("incomplete");
});

test("connect_pins unassigns pins, clears shared aliases and reports real unresolved pins", async () => {
  const { tools, drafts } = setup();
  const parts = await placed(tools);
  const [header, resistor, led] = parts.components;
  const partial = await call(tools, "connect_pins", {
    ...token(parts),
    nets: [{ name: "VCC", pins: [pin(header.id, "1"), pin(resistor.id, "1")] }],
  });
  expect(partial.unresolved.map((p: PinCoverageEntry) => `${p.ref}.${p.pinNumber}`)).toEqual([
    "J1.2",
    "R1.2",
    "D1.1",
    "D1.2",
  ]);
  const badNull = await call(
    tools,
    "connect_pins",
    { ...token(partial), nets: [{ netId: null, name: "VCC", pins: [pin(header.id, "1")] }] },
    true,
  );
  expect(badNull.applied).toBe(0);
  const conflict = await call(
    tools,
    "connect_pins",
    {
      ...token(partial),
      nets: [
        { netId: null, pins: [pin(header.id, "1")] },
        { name: "GND", pins: [pin(header.id, "1")] },
      ],
    },
    true,
  );
  expect(conflict.errors[0].code).toBe("conflicting_pin");
  const cleared = await call(tools, "connect_pins", {
    ...token(partial),
    nets: [{ netId: null, pins: [pin(header.id, "1")] }],
  });
  expect(cleared.assignments).toEqual([{ componentId: header.id, number: "1", netId: null }]);
  expect(cleared.nets).toEqual([]);
  expect(cleared.unresolved.map((p: PinCoverageEntry) => `${p.ref}.${p.pinNumber}`)).toContain(
    "J1.1",
  );
  const noop = await call(tools, "connect_pins", {
    ...token(cleared),
    nets: [{ netId: null, pins: [pin(header.id, "1")] }],
  });
  expect(noop.applied).toBe(0);
  expect(noop.version).toBe(cleared.version);
  await drafts.applyBatch({
    draftId: cleared.draftId,
    ops: [{ op: "update-component", id: resistor.id, patch: { locked: true } }],
  });
  const afterLock = token(await call(tools, "inspect_board", {}));
  const lockedErr = await call(
    tools,
    "connect_pins",
    { ...afterLock, nets: [{ netId: null, pins: [pin(resistor.id, "1")] }] },
    true,
  );
  expect(lockedErr.errors[0].code).toBe("locked");
  expect(drafts.getSnapshot()?.document.components[1]?.pinNets["1"]).toBe(partial.nets[0].id);
  expect(led.id).toBeTruthy();
});

test("connect_pins unassignment clears every alias on a shared physical land", async () => {
  const { tools, drafts } = setup();
  const current = token(await call(tools, "inspect_board", {}));
  const parts = await call(tools, "place_components", {
    ...current,
    components: [{ partId: "usb-c", params: { pins: "6" }, at: { x: 20, y: 12 } }],
  });
  const [jack] = parts.components;
  const assigned = await call(tools, "connect_pins", {
    ...token(parts),
    nets: [{ name: "GND", pins: [pin(jack.id, "A12")] }],
  });
  const sameBatchConflict = await call(
    tools,
    "connect_pins",
    {
      ...token(assigned),
      nets: [
        { netId: null, pins: [pin(jack.id, "B1")] },
        { name: "VBUS", pins: [pin(jack.id, "A12")] },
      ],
    },
    true,
  );
  expect(sameBatchConflict.errors[0].code).toBe("conflicting_pin");
  const unassigned = await call(tools, "connect_pins", {
    ...token(assigned),
    nets: [{ netId: null, pins: [pin(jack.id, "B1")] }],
  });
  expect(unassigned.assignments).toEqual([{ componentId: jack.id, number: "A12", netId: null }]);
  expect(drafts.getSnapshot()?.document.components[0]?.pinNets).toEqual({});
  expect(unassigned.unresolved.map((p: PinCoverageEntry) => p.pinNumber)).toEqual(
    expect.arrayContaining(["A12", "B1"]),
  );
  const reassigned = await call(tools, "connect_pins", {
    ...token(unassigned),
    nets: [{ name: "VBUS", pins: [pin(jack.id, "B1")] }],
  });
  expect(reassigned.assignments).toEqual([
    { componentId: jack.id, number: "B1", netId: reassigned.nets[0].id },
  ]);
  const pins = await call(tools, "inspect_pins", { componentId: jack.id });
  for (const number of ["A12", "B1"]) {
    expect(pins.pins).toContainEqual(
      expect.objectContaining({ number, netId: reassigned.nets[0].id }),
    );
  }
});

test("remove_items enforces narrow scope, locks, anchored art safety and stale/frozen guards", async () => {
  const { tools, drafts } = setup();
  const parts = await placed(tools);
  const [header, resistor, led] = parts.components;
  const labeled = await call(tools, "add_labels", {
    ...token(parts),
    labels: [
      { text: "FREE", at: { x: 8, y: 8 }, side: "top", fontSizeMm: 1, rotDeg: 0 },
      {
        text: "ANCHORED",
        at: { relativeTo: led.id, dx: 0, dy: -3 },
        side: "top",
        fontSizeMm: 1,
        rotDeg: 0,
      },
    ],
  });
  const [freeLabel, anchoredLabel] = labeled.labels;
  await call(tools, "remove_items", { ...token(labeled), items: [] }, true);
  await call(
    tools,
    "remove_items",
    { ...token(labeled), items: [{ kind: "net", id: header.id }] },
    true,
  );
  const missing = await call(
    tools,
    "remove_items",
    { ...token(labeled), items: [{ kind: "component", id: freeLabel.id }] },
    true,
  );
  expect(missing.errors[0]).toMatchObject({ op: 0, path: "id", code: "unknown_component" });
  const dup = await call(
    tools,
    "remove_items",
    {
      ...token(labeled),
      items: [
        { kind: "art", id: freeLabel.id },
        { kind: "art", id: freeLabel.id },
      ],
    },
    true,
  );
  expect(dup.errors[0]).toMatchObject({ op: 1, path: "id", code: "duplicate_id" });
  const anchoredErr = await call(
    tools,
    "remove_items",
    { ...token(labeled), items: [{ kind: "component", id: led.id }] },
    true,
  );
  expect(anchoredErr.errors[0]).toMatchObject({ op: 0, path: "id", code: "anchored_art" });
  expect(drafts.getSnapshot()?.document.components).toHaveLength(3);
  expect(drafts.getSnapshot()?.document.art).toHaveLength(2);
  await drafts.applyBatch({
    draftId: labeled.draftId,
    ops: [
      { op: "update-component", id: resistor.id, patch: { locked: true } },
      { op: "update-art", id: freeLabel.id, patch: { locked: true } },
    ],
  });
  const current = token(await call(tools, "inspect_board", {}));
  const lockedComp = await call(
    tools,
    "remove_items",
    {
      ...current,
      items: [
        { kind: "art", id: anchoredLabel.id },
        { kind: "component", id: resistor.id },
      ],
    },
    true,
  );
  expect(lockedComp.errors[0]).toMatchObject({ op: 1, path: "id", code: "locked" });
  expect(drafts.getSnapshot()?.document.art).toHaveLength(2);
  const lockedArt = await call(
    tools,
    "remove_items",
    { ...current, items: [{ kind: "art", id: freeLabel.id }] },
    true,
  );
  expect(lockedArt.errors[0]).toMatchObject({ op: 0, path: "id", code: "locked" });
  const stale = await call(
    tools,
    "remove_items",
    { ...token(labeled), items: [{ kind: "art", id: anchoredLabel.id }] },
    true,
  );
  expect(stale.errors[0].code).toBe("stale-version");
  const removed = await call(tools, "remove_items", {
    ...current,
    items: [
      { kind: "component", id: led.id },
      { kind: "art", id: anchoredLabel.id },
    ],
  });
  expect(removed.removed).toEqual([
    { kind: "component", id: led.id, ref: "D1" },
    { kind: "art", id: anchoredLabel.id, name: undefined },
  ]);
  expect(drafts.getSnapshot()?.document.components.map((c) => c.id)).toEqual([
    header.id,
    resistor.id,
  ]);
  expect(drafts.getSnapshot()?.document.art.map((a) => a.id)).toEqual([freeLabel.id]);
  const review = await call(tools, "submit_proposal", token(removed));
  const frozen = await call(
    tools,
    "remove_items",
    { ...token(review), items: [{ kind: "component", id: header.id }] },
    true,
  );
  expect(frozen.errors[0].code).toBe("frozen");
});

test("agent recovers from wrong part, wrong label and wrong pin assignment without discarding the draft", async () => {
  const { tools, drafts } = setup();
  const initialBoard = await call(tools, "inspect_board", {});
  const wrongPlaced = await call(tools, "place_components", {
    ...token(initialBoard),
    components: [
      components[0],
      components[1],
      { partId: "sot", params: { package: "SOT-23-6" }, at: { x: 28, y: 16.27 }, value: "Mistake" },
    ],
  });
  const [header, resistor, wrongPart] = wrongPlaced.components;
  const wrongWired = await call(tools, "connect_pins", {
    ...token(wrongPlaced),
    nets: [
      { name: "VCC", pins: [pin(header.id, "1"), pin(resistor.id, "2")] },
      { name: "GND", pins: [pin(header.id, "2"), pin(wrongPart.id, "1")] },
    ],
  });
  const wrongLabels = await call(tools, "add_labels", {
    ...token(wrongWired),
    labels: [
      { text: "TYPO", at: { x: 10, y: 24 }, side: "top", fontSizeMm: 1, rotDeg: 0 },
      {
        text: "WRONG",
        at: { relativeTo: wrongPart.id, dx: 0, dy: -3 },
        side: "top",
        fontSizeMm: 1,
        rotDeg: 0,
      },
    ],
  });
  const unassigned = await call(tools, "connect_pins", {
    ...token(wrongLabels),
    nets: [{ netId: null, pins: [pin(resistor.id, "2")] }],
  });
  const cleaned = await call(tools, "remove_items", {
    ...token(unassigned),
    items: [
      { kind: "component", id: wrongPart.id },
      { kind: "art", id: wrongLabels.labels[0].id },
      { kind: "art", id: wrongLabels.labels[1].id },
    ],
  });
  const replaced = await call(tools, "place_components", {
    ...token(cleaned),
    components: [components[2]],
  });
  const [led] = replaced.components;
  const rewired = await call(tools, "connect_pins", {
    ...token(replaced),
    nets: circuit(header.id, resistor.id, led.id),
  });
  expect(rewired.unresolved).toEqual([]);
  const routed = await call(tools, "route_all", token(rewired));
  const goodLabel = await call(tools, "add_labels", {
    ...token(routed),
    labels: [{ text: "LED", at: { x: 28, y: 22 }, side: "top", fontSizeMm: 1, rotDeg: 0 }],
  });
  const review = await call(tools, "submit_proposal", token(goodLabel));
  expect(review.draftId).toBe(initialBoard.draftId);
  expect(review.completion).toBe("ready");
  expect(review.blockers).toEqual([]);
  expect(review.drcAfter.errors).toBe(0);
  expect(review.connectivity.airwires).toEqual([]);
  expect(drafts.getReview()?.proposal.previewDoc.components.map((c) => c.deviceId)).toEqual([
    "header-1x2-2.54",
    "chip-resistor",
    "led-0603-k1",
  ]);
  expect(drafts.getReview()?.proposal.previewDoc.art).toHaveLength(1);
});

test("package searches keep generic presets alongside matching pin maps", async () => {
  const { tools } = setup();
  const dip = await call(tools, "search_parts", { query: "DIP-16" });
  expect(dip.parts[0]).toMatchObject({ partId: "dip", suggestedParams: { pins: 16 } });
  const parts = await call(tools, "search_parts", { query: "0805", limit: 2 });
  expect(parts.parts).toContainEqual(
    expect.objectContaining({ partId: "chip", suggestedParams: { size: "0805" } }),
  );
  expect(parts.parts).toContainEqual(
    expect.objectContaining({ partId: "chip-resistor", suggestedParams: { size: "0805" } }),
  );
});

test("a header pitch keeps the adjustable family ahead of fixed connector maps", async () => {
  const { tools } = setup();
  const { parts } = await call(tools, "search_parts", { query: "2.00mm header", limit: 2 });
  expect(parts[0].partId).toBe("header");
  expect(parts[0].suggestedParams).toEqual({ pitch: "2.0" });
  expect(parts[1].source.kind).toBe("board-convention");
});

test("package pin counts exclude unrelated digits in manufacturer codes", async () => {
  const { tools } = setup();
  const { parts } = await call(tools, "search_parts", { query: "SOIC 16" });
  expect(parts[0]).toMatchObject({ partId: "soic", suggestedParams: { pins: 16 } });
  expect(parts).toContainEqual(expect.objectContaining({ fixedMpn: "SN74HC595D" }));
  for (const part of parts.slice(1)) {
    expect(part.packageName, part.partId).toBe("SOIC-16");
  }
});

test("a package qualifier preserves an exact MPN when a reel code shares its prefix", async () => {
  const { tools } = setup();
  const { parts } = await call(tools, "search_parts", { query: "SOIC-14 sn74hc14d", limit: 1 });
  expect(parts[0]).toMatchObject({ partId: "ti-sn74hc14d", fixedMpn: "SN74HC14D" });
});

test("chip searches carry the selected size into placement and reject conflicting sizes", async () => {
  const { tools, drafts } = setup();
  const board = await call(tools, "inspect_board", {});
  const { parts } = await call(tools, "search_parts", { query: "01005 capacitor" });
  const [{ partId, suggestedParams }] = parts;
  const placed = await call(tools, "place_components", {
    ...token(board),
    components: [{ partId, params: suggestedParams, at: { x: 12, y: 14 } }],
  });
  const expected = generateDeviceFootprint("chip-capacitor", { size: "01005" });
  const [capacitor] = placed.components;
  expect(capacitor).toMatchObject({ deviceId: "chip-capacitor", footprintId: expected.id });
  const embedded = drafts.getSnapshot()?.document.footprints[capacitor.footprintId];
  expect(embedded?.pads).toEqual(expected.pads);
  const conflicting = await call(tools, "search_parts", { query: "resistor 0805 0603" });
  expect(conflicting.parts).toEqual([]);
});

test.each([
  ["DO-35", "1N4148-TAP"],
  ["DO-41", "1N4007G"],
])("%s searches exclude other diodes and the unsized axial family", async (pkg, fixedMpn) => {
  const { tools } = setup();
  const { parts } = await call(tools, "search_parts", { query: pkg.replace("-", " ") });
  expect(parts).toContainEqual(expect.objectContaining({ fixedMpn }));
  expect(parts).toContainEqual(
    expect.objectContaining({ partId: `diode-${pkg.toLowerCase()}-k1` }),
  );
  for (const part of parts) {
    expect(part.packageName, part.partId).toStartWith(pkg);
  }
});

test("move_components flips relative labels once and leaves free labels on their face", async () => {
  const { tools } = setup();
  const parts = await placed(tools);
  const componentId = parts.components[2].id;
  const labels = await correctedLabels(tools, token(parts));
  await call(tools, "move_components", {
    ...token(labels),
    components: [
      { componentId, side: "bottom" },
      { componentId, side: "bottom", rotDeg: 0 },
    ],
  });
  const result = await call(tools, "inspect_board", {});
  expect(result.labels.map((a: ArtItem) => a.side)).toEqual([
    "top",
    "top",
    "top",
    "top",
    "top",
    "bottom",
  ]);
  expect(result.labels.at(-1).geometry).toMatchObject({ text: "K", x: 28, y: 12.27 });
});

test("route_all routes an LED circuit after both ground pours are already filled", async () => {
  const { tools, drafts } = setup();
  const circuit = await wired(tools);
  const zone = backZone(circuit.nets[2].id);
  const back = await call(tools, "upsert_zone", { ...token(circuit), zone });
  const front = await call(tools, "upsert_zone", {
    ...token(back),
    zone: { ...zone, layer: "F.Cu" },
  });
  const filled = await call(tools, "refill_zones", token(front));
  expect(filled.zones[0].polygons).toBeGreaterThan(0);
  expect(filled.zones[1].polygons).toBeGreaterThan(0);
  const result = await call(tools, "route_all", token(filled));
  expect(result.connectivity.unroutedCount).toBe(0);
  await call(tools, "submit_proposal", token(result));
  const preview = drafts.getReview()!.proposal.previewDoc;
  expect(preview.routes.tracks.length).toBeGreaterThan(0);
  expect(runDrc(preview).violations).toEqual([]);
});
