import { expect, test } from "bun:test";

import { createStudioStore } from "../src/mainview/store.ts";
import { PART_GROUPS, partCards, partCatalog, partSpec } from "../src/mainview/studio/actions.ts";
import {
  footprintThumbnail,
  starterTemplateCards,
  starterTemplatePreview,
} from "../src/mainview/studio/view-model.ts";
import { generateFootprint } from "../src/shared/footprints/index.ts";
import { STARTER_TEMPLATES } from "../src/shared/model/index.ts";

test("no-op studio.update skips notifications and preserves state identity", () => {
  const store = createStudioStore();
  let calls = 0;
  store.subscribe(() => {
    calls += 1;
  });
  const initial = store.getState();

  store.update({});
  store.update({
    selection: initial.selection,
    collapsed: initial.collapsed,
    error: initial.error,
  });
  store.update({ activeLayer: "In1.Cu" });

  expect(calls).toBe(0);
  expect(store.getState()).toBe(initial);

  store.update({ selection: ["U1"] });
  expect(calls).toBe(1);
  expect(store.getState()).not.toBe(initial);
});

test("partCards, partCatalog, partSpec and footprintThumbnail return cached instances", () => {
  for (const category of PART_GROUPS) {
    const first = partCards(category);
    const second = partCards(category);
    expect(second).toBe(first);
    expect(second[0]?.footprint).toBe(first[0]?.footprint);
  }

  const catalogFirst = partCatalog();
  for (let i = 0; i < 20; i += 1) {
    expect(partCatalog()).toBe(catalogFirst);
  }

  const fp = generateFootprint("ec11");
  const firstThumb = footprintThumbnail(fp);
  const secondThumb = footprintThumbnail(fp);
  expect(secondThumb).toBe(firstThumb);
  expect(footprintThumbnail(generateFootprint("ec11"))).not.toBe(firstThumb);
  expect(partSpec(fp)).toBe(partSpec(fp));

  for (const card of catalogFirst) {
    const thumb = footprintThumbnail(card.footprint);
    expect(footprintThumbnail(card.footprint)).toBe(thumb);
  }
});

test("TemplatePicker starter previews cache lazily by template id", () => {
  const cards = starterTemplateCards();

  expect(cards).toHaveLength(STARTER_TEMPLATES.length + 1);
  for (const entry of STARTER_TEMPLATES) {
    expect(cards.find((c) => c.id === entry.id)).toBe(starterTemplatePreview(entry.id));
  }
  expect(cards.find((c) => c.id === "empty")).toBe(starterTemplatePreview("empty"));
  expect(starterTemplateCards()).toBe(cards);
});

interface RenderCounts {
  viewport: number;
  identity: number;
  actions: number;
  rail: number;
  items: number;
  parts: number;
  context: number;
  pan: number;
}

interface IsolationReport {
  mount: RenderCounts;
  afterSelection: RenderCounts;
  afterDrc: RenderCounts;
  afterDock: RenderCounts;
  afterNoop: RenderCounts;
  startupDrcTimers: number;
}

test("useStudioStore selectors isolate component renders and skip redundant startup DRC", async () => {
  const entry = "./perf-isolation.tsx";
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"development"' },
    files: {
      [entry]: `
        import { Profiler } from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { studio } from "./src/mainview/store.ts";
        import { StudioShell, Identity, Actions, Rail } from "./src/mainview/studio/StudioShell.tsx";
        import { ItemsDock } from "./src/mainview/studio/ItemsDock.tsx";
        import { VisualPartsDock } from "./src/mainview/studio/VisualPartsDock.tsx";
        import { FloatingContextBar } from "./src/mainview/studio/FloatingContextBar.tsx";
        import { PanDrawer } from "./src/mainview/panels/PanDrawer.tsx";
        import { emptyDrc } from "./src/mainview/studio/view-model.ts";

        const counts = {
          viewport: 0,
          identity: 0,
          actions: 0,
          rail: 0,
          items: 0,
          parts: 0,
          context: 0,
          pan: 0,
        };
        const onRender = (id) => { counts[id] += 1; };
        function Viewport() {
          counts.viewport += 1;
          return <canvas aria-label="PCB viewport" />;
        }

        // Pre-populate DRC matching current doc revision to verify startup skips redundant timer
        studio.receiveDrc(emptyDrc(studio.doc));
        let startupDrcTimers = 0;
        const origSetTimeout = window.setTimeout;
        window.setTimeout = (fn, delay, ...rest) => {
          if (delay === 150) {
            startupDrcTimers += 1;
          }
          return origSetTimeout(fn, delay, ...rest);
        };

        const root = createRoot(document.body);
        flushSync(() =>
          root.render(
            <>
              <StudioShell Viewport={Viewport} />
              <Profiler id="identity" onRender={onRender}><Identity /></Profiler>
              <Profiler id="actions" onRender={onRender}><Actions /></Profiler>
              <Profiler id="rail" onRender={onRender}><Rail /></Profiler>
              <Profiler id="items" onRender={onRender}><ItemsDock /></Profiler>
              <Profiler id="parts" onRender={onRender}><VisualPartsDock /></Profiler>
              <Profiler id="context" onRender={onRender}><FloatingContextBar /></Profiler>
              <Profiler id="pan" onRender={onRender}><PanDrawer /></Profiler>
            </>,
          ),
        );
        window.setTimeout = origSetTimeout;

        const mount = { ...counts };
        flushSync(() => studio.update({ selection: ["U1"] }));
        const afterSelection = { ...counts };
        flushSync(() => studio.receiveDrc({ ...emptyDrc(studio.doc), errors: 2 }));
        const afterDrc = { ...counts };
        flushSync(() => studio.update({ activePanel: "footprints", collapsed: false }));
        const afterDock = { ...counts };
        flushSync(() => studio.update({ selection: studio.getState().selection, collapsed: false }));
        const afterNoop = { ...counts };

        window.report = { mount, afterSelection, afterDrc, afterDock, afterNoop, startupDrcTimers };
      `,
    },
  });

  const view = new Bun.WebView();
  try {
    await view.navigate("about:blank");
    const report = await view.evaluate<IsolationReport>(
      `(() => { ${await bundle.outputs[0]?.text()}\nreturn window.report; })()`,
    );

    expect(report.startupDrcTimers).toBe(0);

    // Mutating selection does NOT re-render Identity, Actions, Rail, VisualPartsDock, or PanDrawer
    expect(report.afterSelection.identity).toBe(report.mount.identity);
    expect(report.afterSelection.actions).toBe(report.mount.actions);
    expect(report.afterSelection.rail).toBe(report.mount.rail);
    expect(report.afterSelection.parts).toBe(report.mount.parts);
    expect(report.afterSelection.pan).toBe(report.mount.pan);
    expect(report.afterSelection.viewport).toBe(report.mount.viewport + 1);
    expect(report.afterSelection.items).toBe(report.mount.items + 1);
    expect(report.afterSelection.context).toBe(report.mount.context + 1);

    // Mutating DRC re-renders Actions and Viewport, not Identity, Rail, ItemsDock, VisualPartsDock, ContextBar, or PanDrawer
    expect(report.afterDrc.actions).toBe(report.afterSelection.actions + 1);
    expect(report.afterDrc.identity).toBe(report.afterSelection.identity);
    expect(report.afterDrc.rail).toBe(report.afterSelection.rail);
    expect(report.afterDrc.items).toBe(report.afterSelection.items);
    expect(report.afterDrc.parts).toBe(report.afterSelection.parts);
    expect(report.afterDrc.context).toBe(report.afterSelection.context);
    expect(report.afterDrc.pan).toBe(report.afterSelection.pan);
    expect(report.afterDrc.viewport).toBe(report.afterSelection.viewport + 1);

    // Toggling dock does NOT re-render Viewport, Identity, ItemsDock, ContextBar, or PanDrawer
    expect(report.afterDock.viewport).toBe(report.afterDrc.viewport);
    expect(report.afterDock.identity).toBe(report.afterDrc.identity);
    expect(report.afterDock.items).toBe(report.afterDrc.items);
    expect(report.afterDock.context).toBe(report.afterDrc.context);
    expect(report.afterDock.pan).toBe(report.afterDrc.pan);
    expect(report.afterDock.rail).toBe(report.afterDrc.rail + 1);

    // No-op update causes ZERO renders anywhere
    expect(report.afterNoop).toEqual(report.afterDock);
  } finally {
    view.close();
  }
});

interface ViewportSnapshot {
  renders: number;
  readOnly: boolean;
  hasDraftNet: boolean;
  drcErrors: number;
}

interface LiveDraftViewportReport {
  mount: ViewportSnapshot;
  afterPreview: ViewportSnapshot;
  afterDockSwitch: ViewportSnapshot;
  afterDraftDrc: ViewportSnapshot;
  afterFreeze: ViewportSnapshot & { hasProposal: boolean };
}

test("viewport receives live draft and review updates while ignoring unrelated panel switches", async () => {
  const entry = "./perf-live-draft.tsx";
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"development"' },
    files: {
      [entry]: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { studio } from "./src/mainview/store.ts";
        import { StudioShell } from "./src/mainview/studio/StudioShell.tsx";
        import { emptyDrc } from "./src/mainview/studio/view-model.ts";
        import { applyBoardPatch, computeProposalDiff } from "./src/shared/model/index.ts";

        let renders = 0;
        let latest = null;
        function Viewport(props) {
          renders += 1;
          latest = props;
          return <canvas aria-label="PCB viewport" />;
        }

        studio.receiveDrc(emptyDrc(studio.doc));
        const root = createRoot(document.body);
        flushSync(() => root.render(<StudioShell Viewport={Viewport} />));

        const snapshot = () => ({
          renders,
          readOnly: Boolean(latest.readOnly),
          hasDraftNet: latest.doc.nets.some((n) => n.id === "NET_LIVE"),
          drcErrors: latest.drc.errors,
        });
        const mount = snapshot();

        const ops = [{ op: "upsert-net", net: { id: "NET_LIVE", name: "LIVE", netClass: "signal" } }];
        const patched = applyBoardPatch(studio.doc, { baseRevision: studio.doc.revision, ops });
        if (!patched.ok) throw new Error(patched.error);
        const draftDoc = patched.document;
        const project = {
          conversationId: studio.getState().project.conversationId,
          projectDir: studio.getState().project.projectDir,
        };
        const counts = {
          components: draftDoc.components.length,
          nets: draftDoc.nets.length,
          routedNets: 0,
          airwires: 0,
          tracks: 0,
          vias: 0,
          zones: 0,
          art: 0,
          addedIds: 1,
          movedIds: 0,
          removedIds: 0,
        };
        const preview = {
          draftId: "draft-1",
          sessionId: "sess-1",
          turnId: "turn-1",
          phase: "working",
          previewVersion: 1,
          baseRevision: studio.doc.revision,
          project,
          document: draftDoc,
          drc: { status: "pending", previewVersion: 1 },
          counts,
        };

        flushSync(() => studio.receiveDraftEvent({ kind: "preview", preview }));
        const afterPreview = snapshot();

        flushSync(() => studio.update({ activePanel: "footprints", collapsed: false }));
        const afterDockSwitch = snapshot();

        const draftReport = { ...emptyDrc(draftDoc), errors: 3 };
        flushSync(() =>
          studio.receiveDraftEvent({
            kind: "drc",
            draftId: "draft-1",
            previewVersion: 1,
            report: draftReport,
          }),
        );
        const afterDraftDrc = snapshot();

        const proposal = computeProposalDiff(studio.doc, {
          baseRevision: studio.doc.revision,
          ops,
        });
        const reviewDrc = { ...emptyDrc(proposal.previewDoc), errors: 1 };
        const review = {
          reviewId: "rev-1",
          draftId: "draft-1",
          sessionId: "sess-1",
          turnId: "turn-1",
          previewVersion: 1,
          baseRevision: studio.doc.revision,
          project,
          completion: "complete",
          blockers: [],
          proposal,
          drcBefore: emptyDrc(studio.doc),
          drcAfter: reviewDrc,
        };
        flushSync(() =>
          studio.receiveDraftEvent({
            kind: "frozen",
            preview: { ...preview, phase: "review" },
            review,
          }),
        );
        const afterFreeze = {
          ...snapshot(),
          hasProposal: latest.proposal === proposal,
        };
        flushSync(() => root.unmount());

        window.report = { mount, afterPreview, afterDockSwitch, afterDraftDrc, afterFreeze };
      `,
    },
  });

  using view = new Bun.WebView();
  await view.navigate("about:blank");
  const report = await view.evaluate<LiveDraftViewportReport>(
    `(() => { ${await bundle.outputs[0]?.text()}\nreturn window.report; })()`,
  );

  expect(report.mount).toEqual({
    renders: 1,
    readOnly: false,
    hasDraftNet: false,
    drcErrors: 0,
  });
  expect(report.afterPreview).toEqual({
    renders: 2,
    readOnly: true,
    hasDraftNet: true,
    drcErrors: 0,
  });
  expect(report.afterDockSwitch).toEqual(report.afterPreview);
  expect(report.afterDraftDrc).toEqual({
    renders: 3,
    readOnly: true,
    hasDraftNet: true,
    drcErrors: 3,
  });
  expect(report.afterFreeze).toEqual({
    renders: 4,
    readOnly: false,
    hasProposal: true,
    hasDraftNet: false,
    drcErrors: 1,
  });
});

interface ReplaceDrcReport {
  startupDrcTimers: number;
  replaceDrcTimers: number;
}

test("replacing with a new board at revision 0 and same profileId schedules DRC", async () => {
  const entry = "./perf-replace-drc.tsx";
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    files: {
      [entry]: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { studio } from "./src/mainview/store.ts";
        import { StudioShell } from "./src/mainview/studio/StudioShell.tsx";
        import { emptyDrc } from "./src/mainview/studio/view-model.ts";
        import { createEmptyBoard } from "./src/shared/model/index.ts";

        function Viewport() {
          return <canvas aria-label="PCB viewport" />;
        }

        studio.receiveDrc(emptyDrc(studio.doc));
        let timers = 0;
        const origSetTimeout = window.setTimeout;
        window.setTimeout = (fn, delay, ...rest) => {
          if (delay === 150) {
            timers += 1;
            return 0;
          }
          return origSetTimeout(fn, delay, ...rest);
        };

        const root = createRoot(document.body);
        flushSync(() => root.render(<StudioShell Viewport={Viewport} />));
        const startupDrcTimers = timers;

        const nextDoc = {
          ...createEmptyBoard(),
          revision: studio.doc.revision,
          rules: { ...studio.doc.rules },
        };
        flushSync(() =>
          studio.replace({
            document: nextDoc,
            projectDir: null,
            dirty: false,
            readOnly: false,
          }),
        );
        const replaceDrcTimers = timers - startupDrcTimers;
        flushSync(() => root.unmount());
        window.setTimeout = origSetTimeout;

        window.report = { startupDrcTimers, replaceDrcTimers };
      `,
    },
  });

  const view = new Bun.WebView();
  try {
    await view.navigate("about:blank");
    const report = await view.evaluate<ReplaceDrcReport>(
      `(() => { ${await bundle.outputs[0]?.text()}\nreturn window.report; })()`,
    );
    expect(report.startupDrcTimers).toBe(0);
    expect(report.replaceDrcTimers).toBe(1);
  } finally {
    view.close();
  }
});

test("the hidden schematic drops its drawing and skips board edits until reopened", async () => {
  const entry = "./perf-sheet.tsx";
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"development"' },
    files: {
      [entry]: `
      import { Profiler } from "react";
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { studio } from "./src/mainview/store.ts";
      import { SchematicHost } from "./src/mainview/studio/SchematicHost.tsx";
      let renders = 0;
      const root = createRoot(document.body);
      studio.setView("schematic");
      flushSync(() => root.render(<Profiler id="sheet" onRender={() => renders++}><SchematicHost/></Profiler>));
      const sheet = document.querySelector(".schematic");
      const symbols = sheet.querySelectorAll("svg g g").length;
      flushSync(() => studio.setView("2d"));
      const hidden = sheet.querySelectorAll("svg g g").length;
      renders = 0;
      const { id } = studio.doc.components[0];
      for (let i = 0; i < 5; i++) {
        flushSync(() => studio.edit([{ op: "update-component", id, patch: { value: "changed" + i } }]));
      }
      const edits = renders;
      flushSync(() => studio.setView("schematic"));
      window.report = [symbols, hidden, edits, sheet.isConnected, sheet.textContent.includes("changed4")];
    `,
    },
  });
  using view = new Bun.WebView();
  await view.navigate("about:blank");
  const [symbols, hidden, edits, connected, updated] = await view.evaluate<
    [number, number, number, boolean, boolean]
  >(`(() => { ${await bundle.outputs[0]?.text()}\nreturn window.report; })()`);
  expect(symbols).toBeGreaterThan(1);
  expect([hidden, edits, connected, updated]).toEqual([0, 0, true, true]);
});
