import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import { createDesignDraftManager } from "../src/bun/design-draft.ts";
import { createStudioStore } from "../src/mainview/store.ts";
import { sameBoardContent } from "../src/shared/model/index.ts";
import { fillAllZones, routeAll, routeNet } from "../src/shared/routing/index.ts";
import {
  TP4057_CHARGER_SPEC,
  assertTp4057ChargerBoard,
  buildTp4057PlacementOps,
  buildTp4057ZoneOps,
  nonPourNetIds,
} from "./fixtures/tp4057-charger.ts";

const root = mkdtempSync(join(tmpdir(), "pancb-tp4057-e2e-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

async function createDesktop(name: string) {
  let store: ReturnType<typeof createStudioStore> | undefined;
  const controller = createAppController({
    configDir: join(root, `config-${crypto.randomUUID()}`),
    send: {
      projectChanged: (project) => {
        const copy = wire(project);
        queueMicrotask(() => store?.receiveProject(copy));
      },
    },
  });
  controller.newProject({ name, templateId: "empty" });
  await Bun.sleep(1);
  store = createStudioStore(wire(controller.getProject()), async ({ patch }) =>
    wire(controller.applyPatch(wire(patch))),
  );
  const settle = async () => {
    await store?.flush();
    await Bun.sleep(1);
  };
  return { store, controller, settle };
}

test("TP4057 15-component 11-net USB-C charger routes automatically through draft lifecycle, accept, undo, save, and reopen", async () => {
  const { store, controller, settle } = await createDesktop("TP4057-E2E");
  try {
    const initialDoc = structuredClone(controller.getProject().document);
    const drafts = createDesignDraftManager();

    const started = drafts.beginDraft({
      sessionId: "sess-tp4057",
      turnId: "turn-1",
      project: controller.getProject(),
    });
    expect(started.ok).toBe(true);
    if (!started.ok) {
      throw new Error(started.error);
    }

    // Batch 1: outline, 11 nets, 15 components (verified GCT USB4125 & TP4057), and 6 silkscreen labels
    const placed = await drafts.applyBatch({
      draftId: started.draftId,
      expectedVersion: 0,
      label: "Place TP4057 charger components and labels",
      ops: buildTp4057PlacementOps(initialDoc, TP4057_CHARGER_SPEC),
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) {
      throw new Error(placed.error);
    }

    // Unrouted board fails the complete charger verifier before autosolving
    expect(() => assertTp4057ChargerBoard(placed.document)).toThrow();

    // Batch 2: run real two-layer autosolver across all non-pour nets (zero manual tracks)
    const routed = await drafts.runMutation({
      draftId: started.draftId,
      expectedVersion: placed.previewVersion,
      label: "Autoroute charger signal and power nets",
      prepare: ({ workingDocument }) => {
        const solved = routeAll(workingDocument, { netIds: nonPourNetIds(TP4057_CHARGER_SPEC) });
        expect(solved.blockers).toEqual([]);
        expect(solved.nets.every((net) => net.airwires.length === 0)).toBe(true);
        return solved.ops;
      },
    });
    expect(routed.ok).toBe(true);
    if (!routed.ok) {
      throw new Error(routed.error);
    }

    // Batch 3: add F.Cu and B.Cu GND copper pours
    const zoned = await drafts.applyBatch({
      draftId: started.draftId,
      expectedVersion: routed.previewVersion,
      label: "Add top and bottom GND copper pours",
      ops: buildTp4057ZoneOps(TP4057_CHARGER_SPEC),
    });
    expect(zoned.ok).toBe(true);
    if (!zoned.ok) {
      throw new Error(zoned.error);
    }

    // Batch 4: refill both pours and autoroute any remaining GND islands via routeNet
    const poured = await drafts.runMutation({
      draftId: started.draftId,
      expectedVersion: zoned.previewVersion,
      label: "Fill both GND pours and stitch ground",
      prepare: ({ workingDocument }) => {
        const filled = fillAllZones(workingDocument);
        const zoneOps = filled.routes.zones.map((zone) => ({ op: "upsert-zone" as const, zone }));
        const gnd = routeNet(filled, "GND");
        expect(gnd.blockers).toEqual([]);
        expect(gnd.connectivity.unroutedCount).toBe(0);
        return [...zoneOps, ...gnd.ops];
      },
    });
    expect(poured.ok).toBe(true);
    if (!poured.ok) {
      throw new Error(poured.error);
    }

    // Freeze & verify replay equality before user acceptance
    const submitted = await drafts.submit({
      draftId: started.draftId,
      expectedVersion: poured.previewVersion,
      label: "USB-C TP4057 1S Li-Ion Charger",
      refillZones: true,
    });
    expect(submitted.ok).toBe(true);
    if (!submitted.ok) {
      throw new Error(submitted.error);
    }
    const { review } = submitted;
    expect(review.drcAfter.errors).toBe(0);
    expect(review.drcAfter.unroutedCount).toBe(0);
    expect(sameBoardContent(review.proposal.previewDoc, poured.document)).toBe(true);
    assertTp4057ChargerBoard(review.proposal.previewDoc);

    // Live project stays blank until user accepts
    expect(controller.getProject().document).toEqual(initialDoc);

    // Accept in one undoable edit, verify single Undo/Redo roundtrip
    store.propose(wire(review.proposal));
    store.acceptProposal();
    await settle();
    const accepted = controller.getProject().document;
    expect(sameBoardContent(accepted, review.proposal.previewDoc)).toBe(true);
    assertTp4057ChargerBoard(accepted);

    store.undo();
    await settle();
    expect(sameBoardContent(controller.getProject().document, initialDoc)).toBe(true);
    store.redo();
    await settle();
    expect(sameBoardContent(controller.getProject().document, review.proposal.previewDoc)).toBe(
      true,
    );

    // Save project to disk and reopen in a fresh controller; verify reopened board matches review
    const projectDir = join(root, TP4057_CHARGER_SPEC.name);
    const saved = controller.saveProject(projectDir);
    expect(saved.ok).toBe(true);
    if (!saved.ok) {
      throw new Error("error" in saved ? saved.error : "Save cancelled");
    }

    const reopenedController = createAppController({
      configDir: join(root, `config-reopen-${crypto.randomUUID()}`),
      send: {},
    });
    try {
      const opened = reopenedController.openProject(projectDir);
      expect(opened.readOnly).toBe(false);
      expect(sameBoardContent(opened.document, review.proposal.previewDoc)).toBe(true);
      assertTp4057ChargerBoard(opened.document);
    } finally {
      reopenedController.close();
    }
  } finally {
    controller.close();
  }
});
