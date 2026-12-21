import { expect } from "bun:test";

import type { PanTools } from "../../src/pan/index.ts";
import { rectContour } from "../../src/shared/model/index.ts";
import type { NetRoute } from "../../src/shared/routing/autoroute.ts";
import type { FrozenDraftReview } from "../../src/shared/rpc.ts";
import type {
  ComponentInstance,
  Net,
  PinCoverageEntry,
  PinCoverageReport,
  ConnectivityReport,
} from "../../src/types.ts";
import { chargerZone, nonPourNetIds, TP4057_CHARGER_SPEC as spec } from "./tp4057-charger.ts";

export type ChargerTools = Pick<PanTools, "call">;

interface Version {
  draftId: string;
  version: number;
}

export interface ChargerSubmission
  extends
    Version,
    Pick<FrozenDraftReview, "reviewId" | "completion" | "blockers" | "drcAfter" | "drcBefore"> {
  coverage: PinCoverageReport;
  connectivity: ConnectivityReport;
}

interface Pin {
  ref: string;
  number: string;
  name: string;
}

interface FilledZone {
  polygons: number;
}

async function invoke(
  tools: ChargerTools,
  name: string,
  args: Record<string, unknown>,
  fails = false,
) {
  const reply = await tools.call(name, args);
  const [first] = reply.content;
  if (first?.type !== "text" || !first.text) {
    throw new Error(`Missing JSON result from ${name}`);
  }
  expect(reply.isError ?? false, first.text).toBe(fails);
  return JSON.parse(first.text);
}

function token({ draftId, version }: Version) {
  return { draftId, version };
}

async function inspectParts(tools: ChargerTools) {
  const search = await invoke(tools, "search_parts", { query: "TP4057" });
  expect(search.parts[0]).toMatchObject({
    partId: spec.components.find((c) => c.ref === "U1")!.deviceId,
    source: { url: spec.sources.tp4057 },
  });
  const jack = await invoke(tools, "inspect_part", {
    partId: spec.components.find((c) => c.ref === "J1")!.deviceId,
  });
  expect(jack.device.source.url).toBe(spec.sources.usbC);
}

async function place(tools: ChargerTools) {
  const board = await invoke(tools, "inspect_board", {});
  expect(board.components).toEqual([]);
  await inspectParts(tools);
  const outline = rectContour(0, 0, spec.boardWidthMm, spec.boardHeightMm);
  const resized = await invoke(tools, "set_outline", { ...token(board), outline });
  const components = spec.components.map(
    ({ deviceId, footprintParams, ref, value, x, y, side, rotDeg }) => ({
      partId: deviceId,
      params: footprintParams,
      ref,
      value,
      at: { x, y },
      side,
      rotDeg,
    }),
  );
  const placed = await invoke(tools, "place_components", { ...token(resized), components });
  const layout = await invoke(tools, "inspect_board", {});
  expect(layout.outline).toEqual(outline);
  expect(layout.components).toHaveLength(15);
  expect(layout.components).toEqual(placed.components);
  const { pins } = await invoke(tools, "inspect_pins", {});
  expect(pins).toHaveLength(37);
  for (const ref of ["D1", "D2"]) {
    expect(pins.filter((pin: Pin) => pin.ref === ref)).toMatchObject([
      { number: "1", name: "K", function: "Cathode" },
      { number: "2", name: "A", function: "Anode" },
    ]);
  }
  return layout;
}

function assignments(components: ComponentInstance[]) {
  const ids = new Map(components.map((c) => [c.ref, c.id]));
  return spec.nets.map(({ id, name, netClass, minWidthMm }) => {
    const pins = spec.components.flatMap(({ ref, pinNets }) =>
      Object.entries(pinNets)
        .filter(([, net]) => net === id)
        .map(([number]) => ({ componentId: ids.get(ref)!, number })),
    );
    return { name, netClass, minWidthMm, pins };
  });
}

async function wire(tools: ChargerTools) {
  const placed = await place(tools);
  const nets = assignments(placed.components);
  const omitted = nets.find((net) => net.name === "PROG")!.pins.pop()!;
  const wired = await invoke(tools, "connect_pins", { ...token(placed), nets });
  expect(wired.unresolved).toMatchObject([{ ref: "R4", pinNumber: "1" }]);
  const checks = await invoke(tools, "validate_board", token(wired));
  expect(checks.coverage.missingRequired).toMatchObject([{ ref: "R4", pinNumber: "1" }]);
  const [missing]: PinCoverageEntry[] = checks.coverage.missingRequired;
  const repair = { componentId: missing!.componentId, number: missing!.pinNumber };
  expect(repair).toEqual(omitted);
  const ids = new Map<string, string>(wired.nets.map((n: Net) => [n.name, n.id]));
  const fixed = await invoke(tools, "connect_pins", {
    ...token(checks),
    nets: [{ netId: ids.get("PROG"), pins: [repair] }],
  });
  expect(fixed.unresolved).toEqual([]);
  const result = await invoke(tools, "validate_board", token(fixed));
  expect(result.unassigned).toEqual([]);
  expect(result.connectivity.unroutedCount).toBeGreaterThan(0);
  return { ids, current: token(result) };
}

async function route(tools: ChargerTools) {
  const { ids, current } = await wire(tools);
  const netIds = nonPourNetIds().map((id) => ids.get(id));
  const result = await invoke(tools, "route_all", { ...current, netIds });
  expect(result.blockers).toEqual([]);
  expect(result.nets).toHaveLength(10);
  expect(
    result.nets.every((n: NetRoute) => n.airwires.length === 0 && n.trackIds.length > 0),
  ).toBeTrue();
  const gnd = ids.get("GND")!;
  expect(result.connectivity.brokenNets).toEqual([gnd]);
  let next = token(result);
  for (const pour of spec.zones) {
    const zone = chargerZone({ ...pour, netId: gnd }, spec.boardWidthMm, spec.boardHeightMm);
    next = token(await invoke(tools, "upsert_zone", { ...next, zone }));
  }
  const filled = await invoke(tools, "refill_zones", next);
  expect(filled.zones).toHaveLength(2);
  expect(filled.zones.every((zone: FilledZone) => zone.polygons > 0)).toBeTrue();
  const grounded = await invoke(tools, "route_net", { ...token(filled), netId: gnd });
  expect(grounded.blockers).toEqual([]);
  expect(grounded.connectivity.airwires).toEqual([]);
  return token(grounded);
}

async function label(tools: ChargerTools, current: Version) {
  const labels = spec.labels.map(({ x, y, ...rest }) => ({ ...rest, at: { x, y } }));
  const malformed = structuredClone(labels);
  malformed[2]!.text = "";
  malformed[4]!.fontSizeMm = -1;
  const rejected = await invoke(tools, "add_labels", { ...current, labels: malformed }, true);
  expect(rejected.errors).toMatchObject([
    { op: 2, path: "text" },
    { op: 4, path: "fontSizeMm" },
  ]);
  expect(rejected.applied).toBe(0);
  expect(token(rejected)).toEqual(current);
  expect((await invoke(tools, "inspect_board", {})).labels).toEqual([]);
  const fixed = await invoke(tools, "add_labels", { ...current, labels });
  expect(fixed.labels).toHaveLength(spec.labels.length);
  for (const { side, ...geometry } of spec.labels) {
    expect(fixed.labels).toContainEqual(
      expect.objectContaining({ side, geometry: { kind: "text", ...geometry } }),
    );
  }
  return token(fixed);
}

export async function driveTp4057Charger(tools: ChargerTools): Promise<ChargerSubmission> {
  const routed = await route(tools);
  const labeled = await label(tools, routed);
  const checks = await invoke(tools, "validate_board", labeled);
  expect(checks.drc.violations).toEqual([]);
  expect(checks.blockers).toEqual([]);
  expect(checks.coverage.assigned).toHaveLength(37);
  expect(checks.unknownFunctions).toEqual([]);
  expect(checks.connectivity.airwires).toEqual([]);
  const review: ChargerSubmission = await invoke(tools, "submit_proposal", {
    ...token(checks),
    label: spec.name,
  });
  expect(review.completion).toBe("ready");
  expect(review.blockers).toEqual([]);
  expect(review.coverage).toEqual(checks.coverage);
  expect(review.connectivity).toEqual(checks.connectivity);
  expect(review.drcAfter.violations).toEqual(checks.drc.violations);
  expect(review.drcAfter.errors).toBe(0);
  return review;
}
