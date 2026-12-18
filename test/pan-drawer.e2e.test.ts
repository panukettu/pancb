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
        import { studio } from "./store.ts";
        import { computeProposalDiff } from "../shared/model/index.ts";
        window.parse = ({ text }) => ({proposal: computeProposalDiff(studio.doc, JSON.parse(text))});
        window.switchProject = () => studio.replace({...studio.getState().project, projectDir:"/another", conversationId:"B"});
        window.openPan = () => studio.update({panDrawerOpen: true});
        window.makeReadOnly = () => studio.update({project: {...studio.getState().project, readOnly: true}});
        window.markDirty = () => studio.update({project: {...studio.getState().project, dirty: true}});
        window.selectPart = () => studio.update({selection: ["U1"]});
        createRoot(document.body).render(<PanDrawer />);
      `,
      [`${main}/rpc.ts`]: `
        export const onPanChunk = (receive) => { window.chunk = receive; return () => {}; };
        export const onPanPermission = receive => {window.permission = receive; return ()=>{};};
        export const onPanPermissionResolved = receive => {window.resolved = receive; return ()=>{};};
        window.pan = ${JSON.stringify(status)};
        window.getStatus = async () => structuredClone(window.pan);
        export const rpc = {request: {
          panStatus: () => window.getStatus(),
          panHistory: async () => [],
          parseProposalJson: async req => window.parse(req),
          clearPanHistory: async () => { return window.clearResult ?? {ok: true}; },
          panCancel: async ({sessionId}) => {
            window.cancelled = sessionId;
            window.finish({sessionId});
            return {ok:true};
          },
          confirmClose: async () => { window.confirmed = true; return "cancel"; },
          newProject: async ({templateId}) => { window.created = templateId; },
          panSendPrompt: async (req) => {
            window.sent = req;
            if (window.hold) {
              window.chunk({sessionId: "pending", text: "", done: false});
              return new Promise(resolve => { window.finish = resolve; });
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
  await view.click(".pan-access input");
  expect(await options("Model")).toEqual(["Profile default", "Board Pro", "Quick", "Fixed"]);
  await select("Model", "pro");
  await select("Effort", "medium");
  await select("Profile", "codex");
  expect(await view.evaluate('document.querySelector(".pan-access input").checked')).toBe(false);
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

test("workspace access applies to one Design turn and cannot carry into Ask", async () => {
  await savedProject();
  await chooseProvider();
  await view.click(".pan-access input");
  await send();
  expect(await view.evaluate("window.sent.mode")).toBe("cli-loop");
  await view.click('[aria-label="Pan prompt"]');
  await view.type("Again");
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ mode: "proposal", prompt: "Again" });
  await settings();
  await view.click(".pan-access input");
  await click("Ask");
  expect(await view.evaluate('document.querySelector(".pan-access")')).toBeNull();
  await click("Design");
  expect(await view.evaluate('document.querySelector(".pan-access input").checked')).toBe(false);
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

test("switching projects keeps the selected model but drops draft and workspace access", async () => {
  await chooseProvider();
  await select("Model", "pro");
  await select("Effort", "medium");
  expect(await view.evaluate('document.querySelector(".pan-access input") === null')).toBe(true);
  await view.evaluate("window.switchProject()");
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await selection()).toEqual(["claude", "pro", "medium"]);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe("");
});

test("permissions disappear on resolution and cancellation", async () => {
  await prepareBar();
  await view.evaluate("window.hold=true");
  await send();
  await view.evaluate(`(() => {
    const prompt = {sessionId:"pending",options:["Allow","Deny"]};
    window.permission({...prompt,promptId:"1",title:"First"});
    window.permission({...prompt,promptId:"2",title:"Second"});
  })()`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate('document.querySelector(".report h3").innerText')).toBe("First");
  await view.evaluate('window.resolved({sessionId:"pending",promptId:"1"})');
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate('document.querySelector(".report h3").innerText')).toBe("Second");
  await view.click('[aria-label="Cancel"]');
  expect(await view.evaluate('document.querySelector(".report") === null')).toBe(true);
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

test("reconnecting without the chosen provider keeps the draft and revokes write access", async () => {
  await savedProject();
  await chooseProvider("codex");
  await select("Model", "pro");
  await select("Effort", "medium");
  await offline();
  await view.click(".pan-access input");
  await view.click('[aria-label="Close Pan"]');
  await view.evaluate('window.pan.profiles = ["agy"]');
  await send();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await selection()).toEqual(["", "", ""]);
  expect(await view.evaluate('document.querySelector(".pan-access input").checked')).toBe(false);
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

test("revoking write access while reconnecting prevents dispatch", async () => {
  await savedProject();
  await chooseProvider();
  await view.click(".pan-access input");
  await pendingReconnect();
  await settings();
  await view.click(".pan-access input");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ mode: "proposal", prompt: "Check" });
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

test("a workspace becoming read-only during reconnect cancels the writable turn", async () => {
  await savedProject();
  await chooseProvider();
  await view.click(".pan-access input");
  await pendingReconnect();
  await view.evaluate("window.makeReadOnly()");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-write")')).toBeNull();
  await send();
  expect(await view.evaluate("window.sent")).toMatchObject({ mode: "proposal", prompt: "Check" });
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

test("a clipboard review interrupts a delayed reconnect", async () => {
  await chooseProvider();
  await pendingReconnect();
  await settings();
  await view.click(".pan summary");
  await view.click(".pan details textarea");
  await view.type(
    JSON.stringify({ baseRevision: 0, ops: [{ op: "set-meta", meta: { name: "Pasted" } }] }),
  );
  await click("Paste Proposal JSON");
  expect(await view.evaluate('document.querySelector(".proposal").innerText')).toContain("Accept");
  await finishRefresh();
  expect(await view.evaluate("window.sent === undefined")).toBe(true);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check",
  );
});
