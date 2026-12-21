import { afterAll, beforeAll, expect, test } from "bun:test";

const fixture = `
  import {createRoot} from "react-dom/client";
  import {flushSync} from "react-dom";
  import {App} from "./src/mainview/App.tsx";
  import {studio} from "./src/mainview/store.ts";
  import {runCommand} from "./src/mainview/studio/shell-store.ts";
  import {createDialReferenceBoard, createEmptyBoard} from "./src/shared/model/index.ts";
  import {boardToScreenPoint, fitStudioCamera} from "./src/mainview/viewport/camera.ts";
  import {useShortcut} from "./src/mainview/studio/shortcuts.ts";
  function Hints() {
    const hints = [useShortcut("dock.items"),useShortcut("dock.parts"),useShortcut("tool.place"),
      useShortcut("tool.zone"),useShortcut("unknown")];
    return <output id="keys" hidden>{hints.join("|")}</output>;
  }
  const root = createRoot(document.querySelector("#root"));
  studio.replace({...studio.getState().project, document: createDialReferenceBoard()});
  studio.update({selection: ["SW1"]});
  flushSync(() => root.render(<><App /><Hints /></>));
  window.pointer = (type,x,y) => {
    const canvas = document.querySelector("canvas");
    canvas.setPointerCapture = () => {};
    const camera = fitStudioCamera(studio.doc, innerWidth, innerHeight, "top", false);
    const pos = boardToScreenPoint(camera, {x,y,z: studio.doc.stackup.thicknessMm});
    flushSync(() => canvas.dispatchEvent(new PointerEvent(type,{pointerId:1,clientX:pos.x,clientY:pos.y})));
  };
  window.state = studio.getState;
  window.menu = id => flushSync(() => runCommand(id));
  window.update = patch => flushSync(() => studio.update(patch));
  window.blank = () => flushSync(() => studio.replace({...state().project, document: createEmptyBoard()}));
  window.key = (key, options) => flushSync(() => document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true, ...options})));
  window.receive = state => flushSync(() => studio.receiveUpdate(state));
  window.find = selector => document.querySelector(selector);
  window.dialog = () => find('dialog[open][aria-label="Settings"]');
`;
let server: Bun.Server<undefined>;

beforeAll(async () => {
  const bundle = await Bun.build({
    entrypoints: ["fixture.tsx"],
    files: { "fixture.tsx": fixture },
    target: "browser",
    format: "iife",
    minify: true,
  });
  const css = await Bun.file("src/mainview/index.css").text();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(
        `<!doctype html><meta charset="utf-8"><style>${css}</style>
        <div id="root"></div><script src="/fixture.js"></script>`,
        { headers: { "content-type": "text/html" } },
      ),
      "/fixture.js": new Response(bundle.outputs[0], {
        headers: { "content-type": "text/javascript" },
      }),
    },
  });
});
afterAll(async () => server.stop(true));

async function mount(view: Bun.WebView) {
  await view.navigate(server.url.href);
  await view.evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
}

const button = 'button[aria-label="Settings"]';
const close = 'button[aria-label="Close settings"]';
const desktop = { width: 1280, height: 900 };

test("Settings opens via desktop commands, toolbar and palette without disturbing selection or focus", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('menu("settings.open")');
  expect(await view.evaluate("dialog()?.contains(document.activeElement)")).toBe(true);
  await view.evaluate(
    'key("r"), key("f"), key("p"), key("1",{metaKey:true}), menu("pan.toggle"), menu("component.flip")',
  );
  expect(
    await view.evaluate(
      "state().project.dirty || state().panDrawerOpen || state().photoMode || !!find('.sheet')",
    ),
  ).toBe(false);
  await view.evaluate('key("Escape")');
  expect(await view.evaluate("dialog()")).toBeNull();
  expect(await view.evaluate("state().selection")).toEqual(["SW1"]);
  await view.evaluate('menu("palette.open")');
  await view.type("settings");
  expect(await view.evaluate("find('[role=option] kbd')?.textContent")).toBe("⌘,");
  await view.evaluate('key("Enter")');
  expect(await view.evaluate("!!dialog() && !find('.command-palette')")).toBe(true);
  await view.click(close);
  await view.evaluate("blank()");
  await view.click('[aria-label="Schematic"]');
  await view.click(button);
  await view.evaluate('key("Escape")');
  expect(await view.evaluate("document.activeElement.getAttribute('aria-label')")).toBe("Settings");
  await view.evaluate('key(",",{metaKey:true})');
  expect(await view.evaluate("!!dialog()")).toBe(true);
  await view.click(close);
  await view.evaluate('menu("settings.open")');
  expect(await view.evaluate("!!dialog() && state().viewMode === 'schematic'")).toBe(true);
});

test("General changes the same settings as telemetry and preserves board history", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('menu("component.rotate"), void (window.before = state())');
  await view.click('[aria-label="Units"]');
  expect(await view.evaluate(`!!find('${button}')`)).toBe(true);
  await view.click(button);
  expect(await view.evaluate("dialog().querySelector('select').value")).toBe("mil");
  await view.evaluate(`(() => {
    for (const [i,value] of ["mm","0.25","generic-2l"].entries()) {
      const field = dialog().querySelectorAll('select')[i];
      field.value = value;
      field.dispatchEvent(new Event('change', {bubbles:true}));
    }
    for (const toggle of dialog().querySelectorAll("input[type=checkbox]")) toggle.click();
  })()`);
  expect(await view.evaluate("state().settings")).toMatchObject({
    units: "mm",
    gridMm: 0.25,
    defaultFabProfile: "generic-2l",
    snapEnabled: false,
    fullFrameRate: false,
    panAutoConnect: false,
    autoUpdate: false,
    showToolLabels: false,
    showTips: false,
    showShortcuts: false,
  });
  await view.click(close);
  expect(await view.evaluate("find('.telemetry select').value")).toBe("0.25");
  expect(
    await view.evaluate(
      "before.project === state().project && before.undoStack === state().undoStack",
    ),
  ).toBe(true);
});

test("Keybindings reflects overrides, dock conflicts and unavailable tools in both themes", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate(
    'update({keybindings:[{command:"tool.place", key:"Meta+Shift+j"},{command:"view.photoMode", key:"Meta+2"},{command:"tool.zone",key:"z"}]})',
  );
  await view.evaluate("update({settings:{...state().settings,showShortcuts:false}})");
  expect(await view.evaluate("find('#keys').textContent")).toBe("⌘1||⌘⇧J||");
  for (const [width, height] of [
    [1280, 900],
    [680, 520],
  ] as const) {
    await view.resize(width, height);
    if (width === 680) await view.click('[aria-label="Light studio"]');
    await view.evaluate('key(",",{metaKey:true})');
    expect(await view.evaluate("!!dialog()")).toBe(true);
    expect(
      await view.evaluate(`(() => {
    const panel = dialog().querySelector('[role=tabpanel]');
    const select = panel.querySelector('select');
    return panel.scrollHeight <= panel.clientHeight && select.clientHeight >= 26;
  })()`),
    ).toBe(true);
    const header = "dialog().querySelector('h2').getBoundingClientRect().top";
    const top = await view.evaluate(header);
    await view.evaluate('key("ArrowRight")');
    expect(await view.evaluate(header)).toBe(top);
    expect(await view.evaluate("document.activeElement.textContent")).toBe("Keybindings");
    const text = await view.evaluate<string>("dialog().innerText");
    for (const key of ["⌘⇧J", "⌘1", "⌘3", "⌘4", "⌘Q", "⌘O", "⌘N", "⇧Enter", "Esc"])
      expect(text).toContain(key);
    expect(text.match(/⌘2/gu)).toHaveLength(1);
    expect(text).toMatch(/unavailable[\s\S]*zone/iu);
    expect(
      await view.evaluate(`(() => {
      const box = dialog().getBoundingClientRect();
      const panel = find('[role=tabpanel]:not([hidden])');
      return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth &&
        panel.scrollWidth <= panel.clientWidth && panel.scrollHeight > panel.clientHeight;
    })()`),
    ).toBe(true);
    await view.click(close);
  }
});

test("opening Settings during a route cancels the gesture before pointer release", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('pointer("pointerdown",19,12.5), pointer("pointermove",19,17)');
  expect(await view.evaluate("find('.hints').innerText")).toContain("F.Cu");
  await view.evaluate('key("e")');
  expect(await view.evaluate("find('.hints').innerText")).toContain("B.Cu");
  await view.evaluate('menu("settings.open"), pointer("pointerup",24.6,20)');
  expect(await view.evaluate("state().project.dirty")).toBe(false);
  expect(await view.evaluate("!!dialog()")).toBe(true);
});

test("the reference separates captured tools from working viewport gestures and input keys", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('key(",",{metaKey:true}), key("ArrowRight")');
  const sections = await view.evaluate<Record<string, string>>(`Object.fromEntries(
    Array.from(dialog().querySelectorAll('section'), section =>
      [section.querySelector('h3').textContent, section.innerText]))`);
  expect(sections["Routing"]).toContain("⇧E");
  expect(sections["Routing"]).toMatch(/Add via while dragging\s*E/u);
  expect(sections["Selection & camera"]).toContain("⌥Drag");
  expect(sections["Placement"]).toContain("Right click");
  expect(sections["Fields & overlays"]).toContain("Esc");
  expect(sections["Schematic"]).toContain("Space");
  expect(sections["Pan AI"]).toContain("⇧Enter");
  for (const key of ["⌘X", "⌘C", "⌘V", "⌘A"]) {
    expect(sections["macOS menu"]).toContain(key);
  }
  expect(sections["Studio shortcuts"]).toContain("⌃");
  await view.evaluate("update({keybindings:[]})");
  expect(await view.evaluate("dialog().innerText")).toMatch(/Fit current view\s+0/u);
});

test("Settings returns focus to text input and Escape leaves the drawer alone", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('menu("pan.toggle")');
  await view.click('[aria-label="Pan prompt"]');
  await view.type("draft");
  await view.evaluate('key(",",{metaKey:true})');
  expect(await view.evaluate("!!dialog()")).toBe(true);
  await view.evaluate(
    `dialog().querySelector("select").focus(), key("r"), key("p"), key("Escape")`,
  );
  expect(await view.evaluate("document.activeElement.value")).toBe("draft");
  expect(
    await view.evaluate("state().panDrawerOpen && !state().project.dirty && !state().photoMode"),
  ).toBe(true);
});

test("non-dispatchable overrides stay out of workspace hints", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('update({keybindings:[{command:"tool.place", key:"Cmd+j"}]})');
  expect(await view.evaluate("find('#keys').textContent")).toBe("⌘1|⌘2|||");
});

test.each(["mil", "mm"])("the 10 mil grid has the same physical pitch in %s", async (units) => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate(`
    blank(),
    update({settings:{...state().settings,units:"${units}",gridMm:0.254}}),
    menu("tool.place")
  `);
  await view.click(".part-card");
  await view.evaluate('pointer("pointerdown",15.32,15.32),pointer("pointerup",15.32,15.32)');
  const x = await view.evaluate<number>("state().project.document.components[0].x");
  expect(x / 0.254).toBeCloseTo(Math.round(x / 0.254), 4);
});

test("desktop View commands control the board camera and backlight", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  const angle = 'find(".cube-face").parentElement.style.transform';
  const initial = await view.evaluate(angle);
  await view.evaluate('menu("view.3d")');
  await Bun.sleep(450);
  expect(await view.evaluate(angle)).not.toBe(initial);
  await view.evaluate('menu("view.2d")');
  await Bun.sleep(450);
  expect(await view.evaluate(angle)).toBe(initial);
  const lit = await view.evaluate("state().backlight");
  await view.evaluate('menu("view.backlight")');
  expect(await view.evaluate("state().backlight")).toBe(!lit);
});

test.each(["shortcut", "toolbar", "palette", "Find"])(
  "Settings via %s preserves a pending Specs field until Enter",
  async (via) => {
    using view = new Bun.WebView(desktop);
    await mount(view);
    await view.click(".specs summary");
    await view.evaluate('find(".specs input").focus(),find(".specs input").select()');
    await view.type("21");
    if (via === "shortcut") {
      await view.evaluate('key(",",{metaKey:true})');
    } else if (via === "toolbar") {
      await view.click(button);
    } else {
      if (via === "palette") {
        await view.evaluate('key("k",{metaKey:true})');
      } else {
        await view.click('[aria-label="Find commands"]');
      }
      await view.type("Settings");
      await view.evaluate('key("Enter")');
    }
    expect(await view.evaluate("!!dialog() && !state().project.dirty && !state().undoStack")).toBe(
      true,
    );
    await view.evaluate('key("Escape")');
    expect(
      await view.evaluate(
        'document.activeElement === find(".specs input") && document.activeElement.value',
      ),
    ).toBe("21");
    await view.evaluate('key("Enter")');
    expect(await view.evaluate('state().project.document.components.find(c=>c.id==="SW1").x')).toBe(
      21,
    );
  },
);

test("studio labels stay readable and the rail sits on whole pixels after resizing", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  for (const height of [900, 763]) {
    await view.resize(desktop.width, height);
    expect(
      await view.evaluate(`(() => {
        const label = find(".rail .tool-label");
        return {
          aligned: Number.isInteger(label.getBoundingClientRect().top),
          rail: getComputedStyle(label).fontSize,
          shortcut: getComputedStyle(find(".rail kbd")).fontSize,
          controls: getComputedStyle(find('[aria-label="CUTOUTS"]')).fontSize,
        };
      })()`),
    ).toEqual({ aligned: true, rail: "12px", shortcut: "11px", controls: "12px" });
  }
});

test("the compact PHOTO control fits a modified shortcut alongside Guides", async () => {
  using view = new Bun.WebView({ width: 680, height: 520 });
  await mount(view);
  await view.evaluate('update({keybindings:[{command:"view.photoMode", key:"Meta+Alt+Shift+p"}]})');
  await view.click('[aria-label="Guides"]');
  expect(
    await view.evaluate(`(() => {
      const photo=find('[aria-label="PHOTO"]'), key=photo.querySelector("kbd").getBoundingClientRect();
      const button=photo.getBoundingClientRect();
      return key.bottom <= button.bottom && key.right <= button.right;
    })()`),
  ).toBe(true);
});

test("view shortcuts in an external keymap are listed as active", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate(
    `update({keybindings:[{command:"view.2d",key:"t"},{command:"view.3d",key:"i"},{command:"view.backlight",key:"b"}]}),key(",",{metaKey:true}), key("ArrowRight")`,
  );
  const keys = await view.evaluate<string>(
    `[...dialog().querySelectorAll('section')].find(el=>el.querySelector('h3').textContent==="Studio shortcuts").innerText`,
  );
  expect(keys).toMatch(/Top view\s*T/u);
  expect(keys).toMatch(/Isometric view\s*I/u);
  expect(keys).toMatch(/Backlight\s*B/u);
});

test("Templates and Gerber modals block board shortcuts and Keybindings reflects current pan gestures", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  await view.evaluate('key(",",{metaKey:true}), key("ArrowRight")');
  const ref = await view.evaluate<string>("dialog().innerText");
  expect(ref).toContain("Quit pancb");
  expect(ref).toContain("⇧Right drag");
  expect(ref).not.toContain("Two-finger scroll");
  await view.click(close);

  await view.evaluate('menu("templates.open")');
  await view.evaluate('key("r"), key("f")');
  expect(await view.evaluate("state().project.dirty")).toBe(false);
  await view.click('[aria-label="Close templates"]');

  await view.click('[aria-label="Gerber"]');
  await view.evaluate('key("r"), key("f")');
  expect(await view.evaluate("state().project.dirty")).toBe(false);
  await view.click('[aria-label="Close Gerber"]');

  await view.evaluate('update({keybindings:[{command:"dock.parts",key:"o"}]})');
  await view.evaluate('key(",",{metaKey:true}), key("ArrowRight")');
  const docks = await view.evaluate<string>(
    `[...dialog().querySelectorAll('section')].find(el=>el.querySelector('h3').textContent==="Board docks").innerText`,
  );
  const unavailable = await view.evaluate<string>(
    `[...dialog().querySelectorAll('section')].find(el=>el.querySelector('h3').textContent==="Unavailable in this studio")?.innerText ?? ""`,
  );
  expect(docks).toMatch(/Parts[\s\S]*O[\s\S]*⌘2/u);
  expect(unavailable).not.toContain("Parts");
});

test("a ready update stays until dismissed and returns on a manual check", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  const hints = "find('.hints').innerText";
  const ready = '{phase:"ready",currentVersion:"0.1.0",version:"0.2.0",manual:true}';
  await view.evaluate('receive({phase:"downloading",currentVersion:"0.1.0",version:"0.2.0"})');
  expect(await view.evaluate(hints)).toBe("");
  await view.evaluate(`receive(${ready})`);
  expect(await view.evaluate(hints)).toContain("0.2.0");
  expect(await view.evaluate("find('.update-hint .primary').textContent")).toBe("Restart");
  await view.click('[aria-label="Dismiss update"]');
  expect(await view.evaluate(hints)).toBe("");
  await view.evaluate(`receive(${ready})`);
  expect(await view.evaluate(hints)).toContain("0.2.0");
});

test("a manual check reports progress, the current version and failures", async () => {
  using view = new Bun.WebView(desktop);
  await mount(view);
  const hints = "find('.hints').innerText";
  await view.evaluate('receive({phase:"checking",currentVersion:"0.1.0",manual:true})');
  expect(await view.evaluate(hints)).toContain("Checking");
  await view.evaluate('receive({phase:"up-to-date",currentVersion:"0.1.0",manual:true})');
  expect(await view.evaluate(hints)).toMatch(/0\.1\.0/u);
  expect(await view.evaluate(hints)).not.toContain("Checking");
  await view.evaluate(
    'receive({phase:"error",currentVersion:"0.1.0",error:"HTTP 503",manual:true})',
  );
  expect(await view.evaluate("find('.hints [role=alert]').innerText")).toContain("HTTP 503");
});
