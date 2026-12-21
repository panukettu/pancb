import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAppController } from "../src/bun/app-controller.ts";
import { createStudioStore } from "../src/mainview/store.ts";
import { createPanBridge } from "../src/pan/index.ts";
import { sameBoardContent } from "../src/shared/model/index.ts";
import type { BoardDocument } from "../src/types.ts";
import { TP4057_CHARGER_SPEC, assertTp4057ChargerBoard } from "./fixtures/tp4057-charger.ts";
import { driveTp4057Charger } from "./fixtures/tp4057-tools.ts";

const root = mkdtempSync(join(tmpdir(), "pancb-tp4057-e2e-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function fixtureBridge() {
  const pan = createPanBridge();
  pan.sendPrompt = async (_doc, request, callbacks) => {
    const sessionId = "charger-session";
    callbacks?.onStart?.(sessionId);
    await driveTp4057Charger(request.tools);
    return { sessionId };
  };
  return pan;
}

async function createDesktop() {
  let store: ReturnType<typeof createStudioStore> | undefined;
  const controller = createAppController({
    configDir: join(root, "config"),
    pan: fixtureBridge(),
    send: {
      panDraftEvent: (event) => store?.receiveDraftEvent(wire(event)),
      projectChanged: (project) => {
        const copy = wire(project);
        queueMicrotask(() => store?.receiveProject(copy));
      },
    },
  });
  controller.newProject({ name: TP4057_CHARGER_SPEC.name, templateId: "empty" });
  await Bun.sleep(1);
  store = createStudioStore(wire(controller.getProject()), async ({ patch, draftId }) =>
    wire(controller.applyPatch(wire(patch), draftId)),
  );
  return { store, controller };
}

async function settle(store: ReturnType<typeof createStudioStore>) {
  await store.flush();
  await Bun.sleep(1);
}

function saveAndReopen(
  controller: ReturnType<typeof createAppController>,
  reviewed: BoardDocument,
) {
  const projectDir = join(root, TP4057_CHARGER_SPEC.name);
  const saved = controller.saveProject(projectDir);
  expect(saved.ok).toBeTrue();
  const reopened = createAppController({ configDir: join(root, "reopen"), send: {} });
  try {
    const opened = reopened.openProject(projectDir);
    expect(opened.readOnly).toBeFalse();
    expect(sameBoardContent(opened.document, reviewed)).toBeTrue();
    assertTp4057ChargerBoard(opened.document);
  } finally {
    reopened.close();
  }
}

test("PCB tools build and route the 15-part TP4057 charger through review, acceptance, undo, redo and reopen", async () => {
  const { store, controller } = await createDesktop();
  try {
    const { document, conversationId } = controller.getProject();
    const initial = structuredClone(document);
    const result = await controller.panSendPrompt({
      prompt: TP4057_CHARGER_SPEC.name,
      selectedIds: [],
      includeDrc: true,
      profile: "codex",
      mode: "proposal",
      conversationId: conversationId!,
    });
    if (!result.review) {
      throw new Error(result.error ?? "Missing review");
    }
    const { review } = result;
    expect(review.completion).toBe("ready");
    expect(review.blockers).toEqual([]);
    const reviewed = review.proposal.previewDoc;
    expect(sameBoardContent(store.getState().liveDraft!.document, reviewed)).toBeTrue();
    assertTp4057ChargerBoard(reviewed);
    expect(controller.getProject().document).toEqual(initial);
    store.acceptProposal();
    await settle(store);
    const accepted = controller.getProject().document;
    expect(sameBoardContent(accepted, reviewed)).toBeTrue();
    assertTp4057ChargerBoard(accepted);
    store.undo();
    await settle(store);
    expect(sameBoardContent(controller.getProject().document, initial)).toBeTrue();
    store.redo();
    await settle(store);
    expect(sameBoardContent(controller.getProject().document, reviewed)).toBeTrue();
    saveAndReopen(controller, reviewed);
  } finally {
    controller.close();
  }
});
