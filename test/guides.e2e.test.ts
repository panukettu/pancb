import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import { inspectFabZip } from "../src/shared/export/index.ts";

const harness = `
import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {App} from "./App.tsx";
import {studio} from "./store.ts";
import {canvasArt} from "./canvas2d/spatial.ts";
import {updateShell} from "./studio/shell-store.ts";
import {computeProposalDiff,createEmptyBoard} from "../shared/model/index.ts";
import {getFabProfile,runDrc} from "../shared/drc/index.ts";
window.studio = studio;
window.silk=()=>canvasArt(studio.doc).filter(l=>l.layer==="F.SilkS");
window.createTestBoard = () => {
  const doc = createEmptyBoard("Blinker");
  doc.rules=getFabProfile("pcbway-2l-std");
  doc.meta.fabProfileId=doc.rules.profileId;
  return doc;
};
window.openGuides = () => document.querySelector('button[aria-label="Guides"]').click();
window.dark = () => updateShell({dark: true});
window.change = [{op:"set-meta", meta:{name:"Other work"}}];
window.edit = () => studio.edit(change);
window.review = () => studio.propose(computeProposalDiff(studio.doc,{baseRevision:studio.doc.revision,ops:change}));
window.project = props => studio.update({project:{...studio.getState().project,...props}});
window.other = () => studio.replace({...studio.getState().project,conversationId:"other",document:createEmptyBoard()});
window.request = {
  confirmClose: async () => "cancel",
  newProject: async ({name, templateId}) => {
    window.created = templateId;
    return {...studio.getState().project,conversationId:"test",document:createEmptyBoard(name),dirty:false};
  },
  panHistory: async () => [],
  runDrc: async () => runDrc(studio.doc),
  exportFab: async () => {throw Error("Export cancelled")}
};
HTMLAnchorElement.prototype.click = function() {
  window.file = this.download;
  window.data = fetch(this.href);
};
studio.setSettings({panAutoConnect:false});
flushSync(()=>createRoot(document.querySelector("#root")).render(<App/>));
`;

let view: Bun.WebView;
let code: string;

beforeAll(async () => {
  const main = `${process.cwd()}/src/mainview`;
  const rpc = await Bun.file(`${main}/rpc.ts`).text();
  const bundle = await Bun.build({
    entrypoints: [`${main}/fixture.tsx`],
    files: {
      [`${main}/fixture.tsx`]: harness,
      [`${main}/rpc.ts`]: rpc + "\nwindow.desktop = () => {rpc = {request: window.request}};",
    },
    target: "browser",
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = await Bun.file(`${main}/index.css`).text();
  code = `document.body.innerHTML='<div id="root"></div>';const style=document.createElement("style");
    style.textContent=${JSON.stringify(css)};document.head.append(style);
    ${await bundle.outputs[0]!.text()}`;
  view = new Bun.WebView({ width: 1280, height: 900 });
});

async function act(js: string) {
  await view.evaluate(`(()=>{${js}\n})()`);
  await view.evaluate(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
}

beforeEach(async () => {
  await view.resize(1280, 900);
  await view.navigate("about:blank");
  await act(code);
});

afterAll(() => view?.close());

async function click(label: string) {
  await view.click(`button[aria-label="${label}"]`, { timeout: 1500 });
  await act("");
}

async function next() {
  await view.click(".guide-panel button.primary:enabled", { timeout: 1500 });
  await act("");
}

async function start(setup = "") {
  await act(setup + ";openGuides()");
  await next();
  expect(await view.evaluate("studio.doc.components.length")).toBe(0);
}

async function panel() {
  return view.evaluate<string>('document.querySelector(".guide-panel")?.innerText ?? ""');
}

async function finishBoard() {
  for (let i = 0; i < 9; i += 1) {
    await next();
  }
  expect(await panel()).toContain("Run DRC");
  await next();
  expect(await panel()).toContain("Gerber ZIP");
}

test("start protects unsaved work, read-only projects and pending reviews", async () => {
  await act("edit();desktop();openGuides()");
  await next();
  expect(await view.evaluate("studio.doc.meta.name")).toBe("Other work");
  expect(await view.evaluate("window.created === undefined")).toBe(true);
  await act("project({readOnly:true})");
  expect(
    await view.evaluate("!!document.querySelector('.guide-panel button.primary:enabled')"),
  ).toBe(false);
  await act("project({readOnly:false});review()");
  expect(
    await view.evaluate("!!document.querySelector('.guide-panel button.primary:enabled')"),
  ).toBe(false);
});

test("standalone requires explicit discard and keeps the original on cancel", async () => {
  await act("edit();openGuides()");
  await next();
  expect(await panel()).toContain("Discard");
  expect(await view.evaluate("document.activeElement.textContent")).toBe("Cancel");
  await click("Cancel");
  expect(await view.evaluate("document.activeElement.textContent")).toContain("Start on");
  await click("Exit guide");
  expect(await view.evaluate("document.activeElement.ariaLabel")).toBe("Guides");
  expect(await view.evaluate("studio.getState().project.dirty && studio.doc.meta.name")).toBe(
    "Other work",
  );
});

test("real edits follow undo and redo and stop on unrelated edits or a different project", async () => {
  await start();
  await next();
  await next();
  expect(await view.evaluate("studio.doc.components[0].ref")).toBe("BT1");
  await click("Back");
  expect(await view.evaluate("studio.doc.components.length")).toBe(0);
  await click("Redo");
  expect(await panel()).toContain("pushbutton");
  await click("Minimize guide");
  await click("Undo");
  await click("Resume guide");
  expect(await panel()).toContain("CR2032 holder");
  await click("Items");
  expect(await panel()).toBe("");
  await act("openGuides()");
  expect(await panel()).toContain("CR2032 holder");
  await act("edit()");
  expect(await panel()).toContain("Board changed");
  expect(
    await view.evaluate("!!document.querySelector('.guide-panel button.primary:enabled')"),
  ).toBe(false);
  await click("Undo");
  expect(await panel()).toContain("CR2032 holder");
  await act("other()");
  expect(
    await view.evaluate("!!document.querySelector('.guide-panel button.primary:enabled')"),
  ).toBe(false);
});

test("a rejected edit and a cancelled native export can be retried", async () => {
  await start("desktop()");
  expect(await view.evaluate("window.created")).toBe("empty");
  await act("studio.attach(async()=>({ok:false,error:'Edit rejected'}))");
  await next();
  expect(await panel()).toContain("Edit rejected");
  await act("studio.attach(async()=>({ok:true,document:studio.doc}))");
  await finishBoard();
  await click("Minimize guide");
  await click("Resume guide");
  expect(await panel()).toContain("Export Gerber ZIP");
  await next();
  expect(await panel()).toContain("Export cancelled");
  await act(
    "request.exportFab=async()=>({zipPath:'/test/Blinker.zip',warnings:[],drcBlocked:false})",
  );
  await next();
  expect(await panel()).toContain("/test/Blinker.zip");
  await click("Minimize guide");
  await click("Resume guide");
  expect(await panel()).toContain("/test/Blinker.zip");
  await act(`request.saveProject=async()=>({ok:true,projectDir:"/test/Lamp",name:"Lamp"})`);
  await click("Save");
  expect(await panel()).toContain("/test/Blinker.zip");
  expect(
    await view.evaluate(
      `getComputedStyle(document.querySelector(".guide-panel output")).webkitUserSelect`,
    ),
  ).toBe("text");
  await next();
  expect(await panel()).toBe("");
  expect(await view.evaluate("studio.doc.components.length")).toBe(4);
  expect(await view.evaluate("studio.doc.meta.name")).toBe("Lamp");
});

test("the standalone guide connects all pads and downloads a real Gerber ZIP", async () => {
  await start();
  for (let i = 0; i < 6; i += 1) {
    await next();
  }
  expect(await panel()).toContain("7 unrouted");
  expect(await panel()).toContain("airwires");
  await next();
  expect(await panel()).toContain("4 unrouted");
  await next();
  expect(await panel()).toContain("0 unrouted");
  await next();
  await next();
  await next();
  expect(await view.evaluate("window.file")).toMatch(/jlcpcb\.zip$/);
  const bytes = await view.evaluate<number[]>(
    "(async()=>Array.from(new Uint8Array(await (await data).arrayBuffer())))()",
  );
  const { layers } = inspectFabZip(Uint8Array.from(bytes));
  expect(Object.values(layers).find((l) => l.fileFunction === "Copper,L1,Top")?.padCount).toBe(11);
  expect(await panel()).toContain("Download requested");
  const ink = layers["Blinker.GTO"]?.regions.flatMap((r) => r.contours.flat()) ?? [];
  expect(ink.some((p) => Math.abs(p.x - 15) < 1.5 && Math.abs(p.y - 29) < 0.8)).toBe(true);
  expect(ink.every((p) => p.x > 0 && p.x < 50 && p.y > 0 && p.y < 32)).toBe(true);
  expect(
    await view.evaluate(
      `silk().filter(l=>l.polygons.flat().every(p=>p.x>0&&p.x<50&&p.y>0&&p.y<32)).length`,
    ),
  ).toBe(6);
});

const noOverlap = `(() => {
  const panel = document.querySelector(".guide-panel,.guide-resume");
  const box = panel.getBoundingClientRect();
  const controls = document.querySelectorAll(".studio-header, .context, .pan-bar, .telemetry, .rail, .view-cube,.sc-tools,.sc-readout");
  return box.right <= innerWidth && box.bottom <= innerHeight && panel.scrollWidth <= panel.clientWidth &&
    [...controls].every(el => {
      const r=el.getBoundingClientRect();
      return el.closest("[inert]") || r.bottom<=box.top || r.top>=box.bottom || r.left>=box.right || r.right<=box.left;
    });
})()`;

for (const [width, height] of [
  [680, 520],
  [1280, 900],
] as const) {
  test(`Guides at ${width} × ${height} stays clear of the editor in both themes`, async () => {
    await view.resize(width, height);
    await act("openGuides()");
    await Bun.sleep(200);
    expect(
      await view.evaluate(`(() => {
      const rail = document.querySelector(".rail").getBoundingClientRect();
      const quick = document.querySelector(".context").getBoundingClientRect();
      return rail.right <= quick.left || rail.bottom <= quick.top;
    })()`),
    ).toBe(true);
    expect(await view.evaluate(noOverlap)).toBe(true);
    await act("dark()");
    expect(await view.evaluate(noOverlap)).toBe(true);
    await next();
    await next();
    expect(
      await view.evaluate(
        `!!document.querySelector('.identity [aria-label="Unsaved edits"]')?.offsetWidth`,
      ),
    ).toBe(true);
    expect(await view.evaluate(noOverlap)).toBe(true);
    await Bun.sleep(400);
    expect(
      await view.evaluate(`[...document.querySelectorAll("[data-dimension]")].every(el=>{
      const b=el.getBoundingClientRect();
      return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===el;
    })`),
    ).toBe(true);
    expect(
      await view.evaluate(`(()=>{
      const w=document.querySelector('[aria-label^="Board width"]').getBoundingClientRect();
      const h=document.querySelector('[aria-label^="Board height"]').getBoundingClientRect();
      const boardLeft = w.x+w.width/2 - (h.y+h.height/2-w.y-w.height/2-26)*50/32;
      const canvas=document.querySelector(".canvas").getBoundingClientRect();
      return h.left>=canvas.left && h.right < boardLeft;
    })()`),
    ).toBe(true);
    await view.press("Escape");
    await act("");
    expect(await panel()).toBe("");
    expect(await view.evaluate("document.activeElement?.ariaLabel")).toBe("Resume guide");
    expect(await view.evaluate(noOverlap)).toBe(true);
    await act('studio.setView("schematic")');
    expect(await view.evaluate(noOverlap)).toBe(true);
  });
}

test("a review arriving during project creation cannot be dismissed by the guide", async () => {
  await act(`
    desktop();
    const create=request.newProject;
    request.newProject=async params=>{const p=await create(params);review();return p};
    openGuides();
  `);
  await next();
  expect(await view.evaluate("!!studio.getState().pendingProposal")).toBe(true);
  expect(await view.evaluate("studio.doc.components.length")).toBeGreaterThan(0);
});

test("a native project change while confirming discard cancels start", async () => {
  await act(`
    desktop();edit();openGuides();
    request.confirmClose=async()=>{other();return "discard"};
  `);
  await next();
  expect(await view.evaluate("window.created === undefined")).toBe(true);
  expect(await view.evaluate("studio.getState().project.conversationId")).toBe("other");
});

test("a pending edit shows progress only after the native acknowledgement", async () => {
  await start();
  await act(
    "studio.attach(async()=>new Promise(resolve=>{window.done=()=>resolve({ok:true,document:studio.doc})}))",
  );
  await next();
  expect(await panel()).toContain("Shape the board");
  await act("done()");
  expect(await panel()).toContain("CR2032 holder");
});

test("keyboard users can start from Schematic and continue without returning to the header", async () => {
  await view.resize(680, 520);
  await act('studio.setView("schematic");openGuides()');
  expect(await view.evaluate(noOverlap)).toBe(true);
  await act("document.activeElement.click()");
  expect(await view.evaluate("studio.getState().viewMode")).toBe("2d");
  expect(
    await view.evaluate(
      'document.activeElement?.closest(".guide-panel") && document.activeElement?.textContent',
    ),
  ).toBe("Draw outline");
  await act("document.activeElement.click()");
  expect(
    await view.evaluate(
      'document.activeElement?.closest(".guide-panel") && document.activeElement?.textContent',
    ),
  ).toBe("Place BT1");
});

test("export uses the new project's profile and never reuses a previous output folder", async () => {
  await start(`desktop();
    studio.update({fab:{target:'jlcpcb',outputDir:'/old/project'}});
    request.newProject=async()=>{const doc=createTestBoard();return {...studio.getState().project,conversationId:'fresh',document:doc}};
    request.exportFab=async options=>{window.sent=options;return {zipPath:"",warnings:[]}};
  `);
  await finishBoard();
  await next();
  expect(await panel()).toContain("Export cancelled");
  expect(await view.evaluate("sent.target")).toBe("pcbway");
  expect(await view.evaluate("sent.outputDir===undefined")).toBe(true);
  await click("Back");
  expect(await panel()).toContain("Run DRC");
  expect(await panel()).not.toContain("Export cancelled");
  await next();
  await click("Undo");
  expect(await panel()).toContain("Add labels");
  await click("Redo");
  expect(await panel()).toContain("Run DRC");
});

test("native start refuses a returned copy of the current empty Blinker", async () => {
  await act(`
    desktop();
    const p={...studio.getState().project,conversationId:"same",document:createTestBoard()};
    studio.replace(p);
    request.newProject=async()=>p;
    openGuides();
  `);
  await next();
  expect(await panel()).toContain("Start cancelled");
});

test("Manufacturing can export during a pause without completing the guide", async () => {
  await start('studio.setSettings({defaultFabProfile:"pcbway-2l-std"});dark()');
  await finishBoard();
  expect(await panel()).toContain("PCBWay");
  await view.click('button[aria-label="Export"]');
  await view.click(".fab-actions fieldset button:last-child");
  await act("");
  expect(await panel()).toBe("");
  expect(await view.evaluate("window.file")).toBe("Blinker-pcbway.zip");
  await act("openGuides()");
  expect(await panel()).toContain("Export Gerber ZIP");
  await next();
  expect(await panel()).toContain("Download requested · Blinker-pcbway.zip");
});

test("a late native ZIP result cannot complete a different project", async () => {
  await start("desktop()");
  await finishBoard();
  await act(`request.exportFab=async()=>new Promise(resolve=>{
    window.finish=()=>resolve({zipPath:"/test/stale.zip",warnings:[]});
  })`);
  await next();
  await act("other();finish()");
  expect(await panel()).toContain("Project changed");
  expect(await panel()).not.toContain("stale.zip");
  expect(await view.evaluate("studio.doc.components.length")).toBe(0);
});

test("Save with a new name can precede the guide and preserve progress during it", async () => {
  await start(`
    desktop();edit();
    request.confirmClose=async()=>"save";
    request.saveProject=async()=>({ok:true,projectDir:"/test/Previous",name:"Previous"});
  `);
  await next();
  await act(`request.saveProject=async()=>({ok:true,projectDir:"/test/My Light",name:"My Light"})`);
  await click("Save");
  expect(await view.evaluate("studio.doc.meta.name")).toBe("My Light");
  expect(await panel()).toContain("CR2032 holder");
  await next();
  expect(await panel()).toContain("pushbutton");
});

test("standalone download and cancelled template change preserve edits and Undo", async () => {
  await start();
  await next();
  await click("Minimize guide");
  await click("Save");
  expect(await view.evaluate("window.file")).toBe("board.pancb.json");
  expect(await view.evaluate("studio.getState().project.dirty")).toBe(true);
  await click("Templates");
  await view.click(".template-card");
  expect(await view.evaluate("studio.doc.meta.name")).toBe("Blinker");
  await view.click("dialog [aria-label=Cancel]");
  expect(await view.evaluate("!!studio.getState().undoStack")).toBe(true);
  expect(await view.evaluate("document.activeElement.ariaLabel")).toBe("Templates");
  await click("Templates");
  await view.click(".template-card");
  await view.click("dialog button.primary");
  expect(await view.evaluate("studio.doc.meta.name")).not.toBe("Blinker");
});

test("discard via Find starts on Cancel and returns focus to Find", async () => {
  await start();
  await next();
  await click("Minimize guide");
  await click("Find commands");
  await act(
    `[...document.querySelectorAll('[role=option]')].find(e=>e.textContent==="Template: Blank Board").click();`,
  );
  expect(await view.evaluate("document.activeElement.ariaLabel")).toBe("Cancel");
  await view.press("Escape");
  await act("");
  expect(await view.evaluate("document.activeElement.ariaLabel")).toBe("Find commands");
});
