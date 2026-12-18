import { serialize } from "bun:jsc";
import { expect, test } from "bun:test";

import { createStudioStore } from "../src/mainview/store.ts";
import { boardPreview } from "../src/mainview/studio/view-model.ts";
import { boardIndex } from "../src/mainview/viewport/hit-test.ts";
import { createDrcRunner, runDrc } from "../src/shared/drc/index.ts";
import {
  applyBoardPatch,
  createDialReferenceBoard,
  createStarterTemplate,
} from "../src/shared/model/index.ts";
import { getBoardCopper, padShape } from "../src/shared/routing/connectivity.ts";
import type { BoardDocument } from "../src/types.ts";

async function collect() {
  await Bun.sleep(1);
  Bun.gc(true);
  await Bun.sleep(1);
  Bun.gc(true);
}

function geometryRefs(doc: BoardDocument) {
  return [doc, getBoardCopper(doc), boardIndex(doc), boardPreview(doc)].map(
    (entry) => new WeakRef(entry),
  );
}

function rotate(store: ReturnType<typeof createStudioStore>) {
  const refs = [];
  for (let i = 1; i <= 200; i++) {
    expect(store.edit([{ op: "update-component", id: "SW1", patch: { rotDeg: i } }])).toBe(true);
    if (i % 10 === 0 && i < 200) {
      refs.push(...geometryRefs(store.doc));
    }
  }
  return refs;
}

async function replay(
  store: ReturnType<typeof createStudioStore>,
  initial: BoardDocument,
  refs: ReturnType<typeof geometryRefs>,
) {
  for (let i = 199; i >= 0; i--) {
    store.undo();
    if (i === 100) {
      refs.push(...geometryRefs(store.doc));
    }
    if (i) {
      expect(store.doc.components.find((c) => c.id === "SW1")?.rotDeg).toBe(i);
    }
  }
  expect(store.doc).toStrictEqual({ ...initial, revision: initial.revision + 400 });
  await collect();
  for (let i = 1; i <= 200; i++) {
    store.redo();
    if (i === 100) {
      refs.push(...geometryRefs(store.doc));
    }
    expect(store.doc.components.find((c) => c.id === "SW1")?.rotDeg).toBe(i);
  }
}

test("queued edits release old boards and derived geometry while preserving 200 undo and redo steps", async () => {
  const initial = createDialReferenceBoard();
  let remote = initial;
  let resume: () => void = () => {};
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const store = createStudioStore();
  store.replace({ ...store.getState().project, document: initial });
  store.attach(async ({ patch }) => {
    await paused;
    const result = applyBoardPatch(remote, patch);
    if (result.ok) {
      remote = result.document;
      store.receiveProject({ ...store.getState().project, document: remote });
    }
    return result;
  });
  const refs = rotate(store);
  await collect();
  expect(refs.filter((ref) => ref.deref())).toHaveLength(0);
  resume();
  await store.flush();
  const final = store.doc;
  await replay(store, initial, refs);
  await store.flush();
  expect(store.doc).toStrictEqual({ ...final, revision: initial.revision + 600 });
  expect(remote).toStrictEqual(store.doc);
  await collect();
  expect(refs.filter((ref) => ref.deref())).toHaveLength(0);
});

test("pad shape cache evicts cold geometry without flushing frequently used pads", async () => {
  const doc = createDialReferenceBoard();
  const pad = Object.values(doc.footprints)[0]?.pads[0];
  if (!pad) {
    throw new Error("Missing pad");
  }
  const hot = padShape(pad);
  const cold = new WeakRef(padShape({ ...pad, widthMm: 30 }));
  for (let i = 0; i < 600; i++) {
    padShape({ ...pad, widthMm: 1 + i / 100 });
    padShape(pad);
  }
  await collect();
  expect(cold.deref()).toBeUndefined();
  expect(padShape(pad)).toBe(hot);
});

test("incremental DRC on the breadboard keeps compact checks and agrees with a fresh run", async () => {
  const doc = createStarterTemplate("half-breadboard-usbc");
  const runner = createDrcRunner();
  await runner.run(doc);
  const changed = applyBoardPatch(doc, {
    baseRevision: doc.revision,
    ops: [{ op: "update-component", id: "J1", patch: { rotDeg: 90 } }],
  });
  if (!changed.ok) {
    throw new Error(changed.error);
  }
  expect((await runner.run(changed.document))?.violations).toEqual(
    runDrc(changed.document).violations,
  );
  expect(serialize(runner).byteLength).toBeLessThan(256 * 1024);
});

test("a refusal partway through a queue restores the last accepted edit and its history", async () => {
  const store = createStudioStore();
  store.replace({ ...store.getState().project, projectDir: "/tmp/saved-project", dirty: false });
  let remote = store.doc;
  let attempts = 0;
  store.attach(async ({ patch }) => {
    attempts++;
    if (attempts === 2) {
      return { ok: false, code: "stale-revision", error: "Rejected" };
    }
    const result = applyBoardPatch(remote, patch);
    if (result.ok) {
      remote = result.document;
    }
    return result;
  });
  const original = remote.meta.name;
  for (const name of ["First", "Second", "Third"]) {
    store.edit([{ op: "set-meta", meta: { name } }]);
  }
  await store.flush();
  expect(store.getState().error).toBe("Rejected");
  expect(store.getState().project.dirty).toBe(false);
  expect(store.doc.meta.name).toBe("First");
  expect(store.doc).toEqual(remote);
  store.undo();
  await store.flush();
  expect(remote.meta.name).toBe(original);
});
