import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import type { PanDaemonStatus } from "../src/types.ts";

const status: PanDaemonStatus = {
  connected: true,
  profiles: ["claude", "codex", "agy", "fresh"],
  catalog: {
    claude: [
      { name: "pro", label: "Board Pro", efforts: ["max", "medium"] },
      { name: "fast", label: "Quick", efforts: ["medium"] },
      { name: "fixed", label: "Fixed", efforts: [] },
    ],
    agy: [{ name: "flash", label: "Flash", efforts: ["low", "high"] }],
    codex: [{ name: "pro", label: "Codex Pro", efforts: ["medium"] }],
  },
};
let view: Bun.WebView;
let script: string;

beforeAll(async () => {
  const main = `${process.cwd()}/src/mainview`;
  const bundle = await Bun.build({
    entrypoints: [`${main}/drawer.tsx`],
    files: {
      [`${main}/drawer.tsx`]: `
        import { createRoot } from "react-dom/client";
        import { PanDrawer } from "./panels/PanDrawer.tsx";
        import { activeDocument, save, studio } from "./store.ts";
        import { buildCircuit } from "./schematic/circuit.ts";
        import { computeProposalDiff, applyBoardPatch } from "../shared/model/index.ts";
        import { runDrc } from "../shared/drc/index.ts";
        window.studio = studio;
        window.saveProject = save;
        window.activeDoc = () => activeDocument(studio.getState());
        window.schematicNetNames = () => buildCircuit(activeDocument(studio.getState()), studio.doc).nets.map(n => n.name);
        window.switchProject = () => studio.replace({...studio.getState().project, projectDir:"/another", conversationId:"B"});
        window.openPan = () => studio.update({panDrawerOpen: true});
        window.design = () => computeProposalDiff(studio.doc, {
          baseRevision: studio.doc.revision, ops: [{ op: "set-meta", meta: { name: "Mix" } }],
        });
        window.makeDraftDoc = (ops) => {
          const res = applyBoardPatch(studio.doc, { baseRevision: studio.doc.revision, ops });
          if (!res.ok) throw new Error(res.error);
          return res.document;
        };
        window.runDrcFor = (doc) => runDrc(doc);
        window.markDirty = () => studio.update({project: {...studio.getState().project, dirty: true}});
        window.selectPart = () => studio.update({selection: ["U1"]});
        createRoot(document.body).render(<PanDrawer />);
      `,
      [`${main}/rpc.ts`]: `
        export const onPanChunk = (receive) => { window.chunk = receive; return () => {}; };
        export const onPanDraftEvent = (receive) => { window.draftEvent = receive; return () => {}; };
        window.pan = ${JSON.stringify(status)};
        window.getStatus = async () => structuredClone(window.pan);
        export const rpc = {request: {
          panStatus: () => window.getStatus(),
          panHistory: async () => [],
          clearPanHistory: async () => { return window.clearResult ?? {ok: true}; },
          panDiscardDraft: async (req) => {
            window.discarded = req;
            return {ok: true};
          },
          saveProject: async () => {
            if (window.onSaveProject) {
              return window.onSaveProject();
            }
            return { ok: true, projectDir: "/saved", name: "Saved" };
          },
          panCancel: async ({sessionId, conversationId}) => {
            window.cancelled = sessionId ?? conversationId;
            window.finish?.({sessionId: sessionId ?? ""});
            return {ok:true};
          },
          confirmClose: async () => { window.confirmed = true; return "cancel"; },
          newProject: async ({templateId}) => { window.created = templateId; },
          panSendPrompt: async (req) => {
            window.sent = req;
            if (window.hold) {
              if (!window.holdBeforeStart) {
                window.chunk({sessionId: "pending", text: "", done: false});
              }
              return new Promise(resolve => { window.finish = resolve; });
            }
            if (window.preview && req.mode === "proposal") {
              return { sessionId: "test", proposal: window.design() };
            }
            return { sessionId: "test", answer: "Two vias" };
          },
        }};
      `,
    },
    target: "browser",
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const [output] = bundle.outputs;
  if (!output) {
    throw new Error("Missing drawer bundle");
  }
  script = await output.text();
  view = new Bun.WebView();
});
beforeEach(async () => {
  await view.navigate("data:text/html,<body></body>");
  await view.evaluate(`(() => { ${script}\n })()`);
  await view.click('[aria-label="Pan prompt"]', { timeout: 1500 });
  await view.type("Check");
});
afterAll(() => view?.close());

async function settings() {
  await view.evaluate("window.openPan()");
  await view.click('[aria-label="Pan settings"][aria-expanded="false"]', { timeout: 1500 });
}

async function send() {
  await view.evaluate(`document.querySelector('[aria-label="Send"]').click()`);
  await view.evaluate("new Promise(requestAnimationFrame)");
}

async function select(label: string, value: string) {
  await view.evaluate(`(() => {
    const field = [...document.querySelectorAll("select")].find(s => s.labels[0].firstChild.textContent === "${label}");
    field.value = "${value}";
    field.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}

async function click(label: string) {
  await view.evaluate(
    `[...document.querySelectorAll("button")].find(b => b.textContent === "${label}").click()`,
  );
  await view.evaluate("new Promise(requestAnimationFrame)");
}

async function selection() {
  return view.evaluate('Array.from(document.querySelectorAll(".pan select"), s => s.value)');
}

async function chooseProvider(profile = "claude") {
  await settings();
  await select("Profile", profile);
}

async function prepareBar() {
  await chooseProvider();
  await view.click('[aria-label="Pan settings"]');
  await view.click('[aria-label="Close Pan"]');
}

async function delayRefresh() {
  await view.evaluate(`(() => {
    const current = window.getStatus;
    window.getStatus = () => {
      window.getStatus = current;
      const snapshot = current();
      return new Promise(resolve => { window.finishRefresh = () => resolve(snapshot); });
    };
  })()`);
}

async function finishRefresh() {
  await view.evaluate("window.finishRefresh()");
  await view.evaluate("new Promise(requestAnimationFrame)");
}

async function options(label: string) {
  return view.evaluate(`(() => {
    const field = [...document.querySelectorAll("select")].find(s => s.labels[0].firstChild.textContent === "${label}");
    return Array.from(field.options, o => o.text);
  })()`);
}

test("first Send opens provider selection and waits for a deliberate choice and another Send", async () => {
  await send();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-settings").checkVisibility()')).toBe(
    true,
  );
  expect(await selection()).toEqual(["", "", ""]);
  expect(await view.evaluate('document.querySelector(".pan-send").disabled')).toBe(true);
  await select("Profile", "claude");
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ profile: "claude", prompt: "Check" });
});

test("Pan sends the chosen model name and only offers efforts for that model", async () => {
  await chooseProvider();
  await select("Model", "pro");
  expect(await view.evaluate('document.querySelector("option[value=pro]").text')).toBe("Board Pro");
  expect(await options("Effort")).toEqual(["Model default", "max", "medium"]);
  await select("Effort", "medium");
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({
    profile: "claude",
    model: "pro",
    effort: "medium",
  });
  await settings();
  await select("Model", "fast");
  expect(await selection()).toEqual(["claude", "fast", ""]);
  await select("Model", "fixed");
  expect(await view.evaluate('document.querySelectorAll(".pan .pair select")[1].disabled')).toBe(
    true,
  );
});

test("profile changes immediately replace models and efforts and reset shared choices", async () => {
  await savedProject();
  await chooseProvider();
  expect(await options("Model")).toEqual(["Profile default", "Board Pro", "Quick", "Fixed"]);
  await select("Model", "pro");
  await select("Effort", "medium");
  await select("Profile", "codex");
  expect(await selection()).toEqual(["codex", "", ""]);
  expect(await options("Model")).toEqual(["Profile default", "Codex Pro"]);
  expect(await options("Effort")).toEqual(["Model default"]);
  await select("Model", "pro");
  expect(await options("Effort")).toEqual(["Model default", "medium"]);
  await select("Effort", "medium");
  await select("Profile", "agy");
  expect(await options("Model")).toEqual(["Profile default", "Flash"]);
  await select("Model", "flash");
  expect(await options("Effort")).toEqual(["Model default", "low", "high"]);
  await select("Profile", "fresh");
  expect(await selection()).toEqual(["fresh", "", ""]);
  await send();
  expect(await view.evaluate("window.sent.profile")).toBe("fresh");
  expect(await view.evaluate("window.sent.model || window.sent.effort || null")).toBeNull();
});

test("offline auto refresh keeps the chosen model visible and blocks sending until reconnect", async () => {
  await chooseProvider("codex");
  await select("Model", "pro");
  await select("Effort", "medium");
  await view.click('[aria-label="Pan settings"]');
  await view.click('[aria-label="Close Pan"]');
  await view.evaluate('window.pan = {connected: false, profiles: [], error: "Pan offline"}');
  await view.evaluate("window.openPan()");
  await view.evaluate("new Promise(requestAnimationFrame)");
  await send();
  expect(await view.evaluate('document.querySelector(".pan").innerText')).toContain("Connect");
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await selection()).toEqual(["codex", "pro", "medium"]);
  await view.evaluate(`window.pan = ${JSON.stringify(status)}`);
  await click("Refresh");
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({
    profile: "codex",
    prompt: "Check",
    model: "pro",
    effort: "medium",
  });
});

test("a failed catalog refresh preserves overrides until a successful empty catalog", async () => {
  await chooseProvider();
  await select("Model", "pro");
  await select("Effort", "max");
  await view.evaluate("delete window.pan.catalog");
  await view.evaluate('window.pan.error = "Pan model catalog unavailable"');
  await click("Refresh");
  expect(await selection()).toEqual(["claude", "pro", "max"]);
  expect(await view.evaluate('document.querySelector("[role=alert]").textContent')).toMatch(
    /catalog/,
  );
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ model: "pro", effort: "max" });
  await settings();
  await view.evaluate("delete window.pan.error");
  await view.evaluate("window.pan.catalog = {}");
  await click("Refresh");
  expect(await selection()).toEqual(["claude", "", ""]);
  expect(await view.evaluate('document.querySelector("[role=alert]") === null')).toBe(true);
});

test("a rejected status request disables sending and reports a safe failure", async () => {
  await chooseProvider();
  await select("Model", "pro");
  await view.evaluate('window.getStatus = async () => { throw new Error("Bearer private-value") }');
  await click("Refresh");
  expect(await view.evaluate('document.querySelector(".pan [role=alert]")?.textContent')).toMatch(
    /status/i,
  );
  expect(await view.evaluate("document.body.innerText")).not.toContain("private-value");
  expect(await selection()).toEqual(["claude", "pro", ""]);
  await send();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
});

test("refresh drops expired efforts, models and profiles while preserving valid choices", async () => {
  await chooseProvider();
  await select("Model", "pro");
  await select("Effort", "max");
  await click("Refresh");
  expect(await selection()).toEqual(["claude", "pro", "max"]);
  await view.evaluate('window.pan.catalog.claude[0].efforts = ["medium"]');
  await click("Refresh");
  expect(await selection()).toEqual(["claude", "pro", ""]);
  await select("Effort", "medium");
  await view.evaluate("window.pan.catalog.claude.shift()");
  await click("Refresh");
  expect(await selection()).toEqual(["claude", "", ""]);
  await select("Model", "fast");
  await view.evaluate("window.pan.profiles.shift()");
  await click("Refresh");
  expect(await selection()).toEqual(["", "", ""]);
});

test("an older refresh cannot restore a retired model", async () => {
  await chooseProvider();
  await delayRefresh();
  await click("Refresh");
  await view.evaluate("window.pan.catalog.claude.shift()");
  await click("Refresh");
  await finishRefresh();
  expect(await view.evaluate('document.querySelector("option[value=pro]") === null')).toBe(true);
});

test("Enter sends a multiline Ask with the selected part and opens its answer", async () => {
  await prepareBar();
  await view.evaluate("window.selectPart()");
  await click("Ask");
  expect(await view.evaluate('document.querySelector(".pan-bar").innerText')).toContain("U1");
  await view.click('[aria-label="Pan prompt"]');
  await view.press("Enter", { modifiers: ["Shift"] });
  await view.type("vias");
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  await view.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  }))`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate('document.querySelector(".pan [role=log]").innerText')).toContain(
    "Two vias",
  );
  expect(await view.evaluate("window.sent")).toMatchObject({
    mode: "ask",
    profile: "claude",
    prompt: "Check\nvias",
    selectedIds: ["U1"],
  });
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe("");
});

test("a storage error leaves messages visible until clearing succeeds", async () => {
  await chooseProvider();
  await send();
  await view.evaluate('window.clearResult = {ok: false, error: "Cannot delete history"}');
  await view.click('[aria-label="Clear conversation"]', { timeout: 1500 });
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate('document.querySelector(".turn-log").innerText')).toContain(
    "Two vias",
  );
  expect(await view.evaluate('document.querySelector(".pan [role=alert]")?.innerText')).toContain(
    "Cannot delete history",
  );
  await view.evaluate("delete window.clearResult");
  await view.click('[aria-label="Clear conversation"]');
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(
    await view.evaluate('document.querySelector(".pan article, .pan [role=alert]") === null'),
  ).toBe(true);
});

async function savedProject() {
  await view.evaluate("window.switchProject()");
  await view.click('[aria-label="Pan prompt"]');
  await view.type("Check");
}

test("saved writable boards offer only context options and send Design for review", async () => {
  await savedProject();
  await chooseProvider();
  expect(
    await view.evaluate(
      'Array.from(document.querySelectorAll(".pan-settings input[type=checkbox]"), el => el.labels[0].innerText)',
    ),
  ).toEqual(["Selection", "DRC", "Viewport PNG"]);
  await view.evaluate("window.preview = true");
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ mode: "proposal", prompt: "Check" });
  await click("Discard");
  expect(await view.evaluate('document.querySelector(".pan-review").innerText')).toBe("");
  await view.click('[aria-label="Pan prompt"]');
  await view.type("Rename");
  await send();
  await click("Accept");
  expect(await view.evaluate('document.querySelector(".pan-review").innerText')).toBe(
    "Undo Pan edit",
  );
});

test("New board honors cancel when the current project has unsaved edits", async () => {
  await prepareBar();
  await send();
  await view.evaluate("window.markDirty(), window.openPan()");
  await view.click('[aria-label="New board"]');
  expect(await view.evaluate("window.confirmed")).toBe(true);
  expect(await view.evaluate("window.created === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector("[role=log]").innerText')).toContain(
    "Two vias",
  );
});

test("a running Design can be cancelled from the floating bar", async () => {
  await prepareBar();
  await view.evaluate("window.hold = true");
  await send();
  expect(await view.evaluate('document.querySelector(".pan-progress").innerText')).toBe(
    "Reading board",
  );
  await view.click('[aria-label="Close Pan"]');
  await view.click('.pan-bar [aria-label="Cancel"]', { timeout: 1500 });
  expect(await view.evaluate("window.cancelled")).toBe("pending");
  expect(await view.evaluate('document.querySelector(".pan-progress")')).toBeNull();
});

test("switching projects keeps the selected model but drops the draft", async () => {
  await chooseProvider();
  await select("Model", "pro");
  await select("Effort", "medium");
  await view.evaluate("window.switchProject()");
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await selection()).toEqual(["claude", "pro", "medium"]);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe("");
});

test("live draft previews advance Board and Schematic before submission, drop stale frames, and show blockers without double proposals", async () => {
  await savedProject();
  await chooseProvider();
  // Clipboard section is retired from settings
  expect(await view.evaluate('document.querySelector(".pan details") === null')).toBe(true);

  await view.evaluate(`(() => {
    const project = { conversationId: "B", projectDir: "/another" };
    const docV1 = window.makeDraftDoc([{ op: "upsert-net", net: { id: "N_V1", name: "LIVE_V1", netClass: "signal" } }]);
    const docV2 = window.makeDraftDoc([{ op: "upsert-net", net: { id: "N_V2", name: "LIVE_V2", netClass: "signal" } }]);
    const baseCounts = { components: docV2.components.length, nets: docV2.nets.length, routedNets: 1, airwires: 2, tracks: 0, vias: 0, zones: 0, art: 0, addedIds: 1, movedIds: 0, removedIds: 0 };
    const preview1 = { draftId: "d1", sessionId: "s1", turnId: "t1", phase: "working", previewVersion: 1, baseRevision: 0, project, document: docV1, drc: { status: "pending", previewVersion: 1 }, counts: baseCounts };
    const preview2 = { draftId: "d1", sessionId: "s1", turnId: "t1", phase: "working", previewVersion: 2, baseRevision: 0, project, document: docV2, drc: { status: "pending", previewVersion: 2 }, counts: baseCounts };
    window.studio.receiveDraftEvent({ kind: "started", preview: { ...preview1, previewVersion: 0, document: window.studio.doc } });
    window.studio.receiveDraftEvent({ kind: "preview", preview: preview2 });
    // Stale v1 preview and stale v1 DRC must be dropped
    window.studio.receiveDraftEvent({ kind: "preview", preview: preview1 });
    window.studio.receiveDraftEvent({ kind: "drc", draftId: "d1", previewVersion: 1, report: window.runDrcFor(docV1) });
    window.__docV2 = docV2;
    window.__preview2 = preview2;
    window.__project = project;
  })()`);
  await view.evaluate("new Promise(requestAnimationFrame)");

  expect(await view.evaluate("window.activeDoc().nets.some(n => n.id === 'N_V2')")).toBe(true);
  expect(await view.evaluate("window.schematicNetNames()")).toContain("LIVE_V2");
  expect(await view.evaluate("window.studio.doc.nets.some(n => n.id === 'N_V2')")).toBe(false);
  expect(await view.evaluate('document.querySelector(".pan-draft-status").innerText')).toContain(
    "Draft v2",
  );
  expect(await view.evaluate('document.querySelector(".pan-draft-status").innerText')).toContain(
    "DRC pending",
  );
  // Conflicting manual edit is blocked during live draft
  expect(
    await view.evaluate('window.studio.edit([{ op: "set-meta", meta: { name: "Manual" } }])'),
  ).toBe(false);

  // Matching v2 DRC attaches
  await view.evaluate(
    'window.studio.receiveDraftEvent({ kind: "drc", draftId: "d1", previewVersion: 2, report: window.runDrcFor(window.__docV2) })',
  );
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate('document.querySelector(".pan-draft-status").innerText')).toContain(
    "DRC 0 errors",
  );

  // Freeze incomplete review with blockers; delivering review again must not double-propose
  await view.evaluate(`(() => {
    const proposal = window.design();
    const drc = window.runDrcFor(proposal.previewDoc);
    const review = {
      reviewId: "rev-1",
      draftId: "d1",
      sessionId: "s1",
      turnId: "t1",
      previewVersion: 2,
      baseRevision: 0,
      project: window.__project,
      completion: "incomplete",
      blockers: [{ code: "unrouted", message: "NET_BUS has 2 airwires" }],
      proposal,
      drcBefore: drc,
      drcAfter: drc,
    };
    window.studio.receiveDraftEvent({ kind: "frozen", preview: { ...window.__preview2, phase: "review" }, review });
    window.studio.receiveDraftReview(review);
  })()`);
  await view.evaluate("new Promise(requestAnimationFrame)");

  expect(await view.evaluate('document.querySelectorAll(".proposal").length')).toBe(1);
  expect(await view.evaluate('document.querySelector(".proposal").innerText')).toContain(
    "Incomplete",
  );
  expect(
    await view.evaluate('document.querySelector("[aria-label=Blockers]").innerText'),
  ).toContain("NET_BUS has 2 airwires");

  // Discard closes Bun draft via RPC and keeps original board untouched
  await click("Discard");
  expect(await view.evaluate("window.discarded")).toMatchObject({
    draftId: "d1",
    conversationId: "B",
  });
  expect(await view.evaluate("window.studio.doc.revision")).toBe(0);
  expect(await view.evaluate('document.querySelector(".proposal") === null')).toBe(true);
});

test("cancelling before session start sends conversationId cancel and clears turn", async () => {
  await savedProject();
  await prepareBar();
  await view.evaluate("window.hold = true, window.holdBeforeStart = true");
  await send();
  await view.evaluate(`(() => {
    const project = { conversationId: "B", projectDir: "/another" };
    const counts = { components: 0, nets: 0, routedNets: 0, airwires: 0, tracks: 0, vias: 0, zones: 0, art: 0, addedIds: 0, movedIds: 0, removedIds: 0 };
    window.studio.receiveDraftEvent({
      kind: "started",
      preview: { draftId: "d-connect", sessionId: "", turnId: "t-connect", phase: "working", previewVersion: 0, baseRevision: 0, project, document: window.studio.doc, drc: { status: "pending", previewVersion: 0 }, counts },
    });
  })()`);
  await view.click('[aria-label="Cancel"]', { timeout: 1500 });
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate("window.cancelled")).toBe("B");
  expect(await view.evaluate('document.querySelector(".pan-progress")')).toBeNull();
});

test("reconnecting from the bar uses the visible overrides if catalog discovery fails", async () => {
  await chooseProvider();
  await select("Model", "pro");
  await select("Effort", "max");
  await offline();
  await view.click('[aria-label="Close Pan"]');
  await view.evaluate("delete window.pan.catalog");
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({
    profile: "claude",
    model: "pro",
    effort: "max",
    prompt: "Check",
  });
});

async function offline() {
  await view.evaluate("window.pan.connected = false");
  await click("Refresh");
  await view.evaluate("window.pan.connected = true");
}

test("reconnecting without the chosen provider keeps the draft", async () => {
  await savedProject();
  await chooseProvider("codex");
  await select("Model", "pro");
  await select("Effort", "medium");
  await offline();
  await view.click('[aria-label="Close Pan"]');
  await view.evaluate('window.pan.profiles = ["agy"]');
  await send();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await selection()).toEqual(["", "", ""]);
  await view.click('[aria-label="Pan prompt"]');
  await view.type(" again");
  await select("Profile", "agy");
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({
    profile: "agy",
    prompt: "Check again",
    mode: "proposal",
  });
});

async function pendingReconnect() {
  await offline();
  await view.click('[aria-label="Pan settings"]');
  await delayRefresh();
  await send();
}

test("editing and restoring the draft during reconnect still cancels the pending send", async () => {
  await chooseProvider();
  await pendingReconnect();
  await view.click('[aria-label="Pan prompt"]');
  await view.type("!");
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check!",
  );
  await view.press("Backspace");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check",
  );
  await send();
  expect(await view.evaluate("window.sent.prompt")).toBe("Check");
});

test("a provider change during reconnect keeps the new choice without sending", async () => {
  await chooseProvider();
  await pendingReconnect();
  await settings();
  await select("Profile", "agy");
  await select("Model", "flash");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await selection()).toEqual(["agy", "flash", ""]);
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ profile: "agy", model: "flash" });
});

test("a delayed reconnect cannot send the previous project's draft", async () => {
  await chooseProvider();
  await pendingReconnect();
  await savedProject();
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check",
  );
});

test("Send during a refresh cannot use a provider that is disappearing", async () => {
  await chooseProvider();
  await view.evaluate("window.pan.profiles.shift()");
  await delayRefresh();
  await click("Refresh");
  await send();
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await selection()).toEqual(["", "", ""]);
});

test("opening the drawer during a superseded reconnect keeps the draft and shows settings", async () => {
  await chooseProvider();
  await offline();
  await view.click('[aria-label="Pan settings"]');
  await view.click('[aria-label="Close Pan"]');
  await delayRefresh();
  await send();
  await view.evaluate("window.openPan()");
  await view.evaluate("new Promise(requestAnimationFrame)");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-settings").checkVisibility()')).toBe(
    true,
  );
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check",
  );
});

test.each(["model", "effort"])(
  "a retired %s during reconnect requires another send",
  async (retired) => {
    await chooseProvider();
    await select("Model", "pro");
    await select("Effort", "max");
    await offline();
    await view.click('[aria-label="Close Pan"]');
    await view.evaluate(
      retired === "model"
        ? "window.pan.catalog.claude.shift()"
        : "window.pan.catalog.claude[0].efforts = []",
    );
    await send();
    expect(await view.evaluate("window.sent === undefined")).toBe(true);
    expect(await view.evaluate('document.querySelector(".pan-settings").checkVisibility()')).toBe(
      true,
    );
    await send();
    expect(await view.evaluate("window.sent")).toMatchObject({
      profile: "claude",
      prompt: "Check",
    });
  },
);

test("a frozen review interrupts a delayed reconnect", async () => {
  await chooseProvider();
  await pendingReconnect();
  await view.evaluate("window.studio.propose(window.design())");
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate('document.querySelector(".proposal").innerText')).toContain("Accept");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check",
  );
});

test("Undo Pan edit is disabled while a live draft is working and applySave preserves draft invalidation errors", async () => {
  await view.evaluate("window.openPan()");
  await view.evaluate(`(() => {
    window.studio.propose(window.design());
    window.studio.acceptProposal();
  })()`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  const undoButton =
    '[...document.querySelectorAll("button")].find(b => b.textContent === "Undo Pan edit")';
  expect(await view.evaluate(`${undoButton}?.disabled`)).toBe(false);

  // Starting a live draft disables Undo Pan edit
  await view.evaluate(`(() => {
    const project = { conversationId: window.studio.getState().project.conversationId, projectDir: window.studio.getState().project.projectDir };
    const counts = { components: 0, nets: 0, routedNets: 0, airwires: 0, tracks: 0, vias: 0, zones: 0, art: 0, addedIds: 0, movedIds: 0, removedIds: 0 };
    window.studio.receiveDraftEvent({
      kind: "started",
      preview: { draftId: "d-busy", sessionId: "s", turnId: "t", phase: "working", previewVersion: 0, baseRevision: window.studio.doc.revision, project, document: window.studio.doc, drc: { status: "pending", previewVersion: 0 }, counts },
    });
  })()`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate(`${undoButton}?.disabled`)).toBe(true);

  // Invalidation arriving during saveProject is NOT swallowed by applySave
  await view.evaluate(`(async () => {
    window.onSaveProject = async () => {
      window.studio.receiveDraftEvent({
        kind: "closed",
        draftId: "d-busy",
        reason: "invalidated",
        error: "Draft invalidated during save",
      });
      return { ok: true, projectDir: "/tmp/Saved", name: "Saved" };
    };
    await window.saveProject();
  })()`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate("window.studio.getState().error")).toBe(
    "Draft invalidated during save",
  );
  expect(await view.evaluate(`${undoButton}?.disabled`)).toBe(false);
});
