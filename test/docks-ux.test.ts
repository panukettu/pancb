import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import { createStarterTemplate, rectContour } from "../src/shared/model/index.ts";
import { panBridge, picoDraft, type FrozenEvent, type PicoEdit } from "./fixtures/docks-pan.ts";

let server: Bun.Server<undefined>;
let view: Bun.WebView;

beforeAll(async () => {
  const rpc = `${process.cwd()}/src/mainview/rpc.ts`;
  const bundle = await Bun.build({
    files: { [rpc]: (await Bun.file(rpc).text()) + panBridge },
    entrypoints: ["src/mainview/index.tsx"],
    target: "browser",
    minify: true,
    define: { "process.env.PANCB_CHECK_HOOK": '""', "process.env.NODE_ENV": '"production"' },
  });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(Bun.file("src/mainview/index.html")),
      "/index.css": new Response(Bun.file("src/mainview/index.css")),
      "/index.js": new Response(bundle.outputs[0], {
        headers: { "content-type": "text/javascript" },
      }),
    },
  });
  view = new Bun.WebView({ width: 1280, height: 900 });
});

afterAll(async () => {
  view.close();
  await server.stop(true);
});

beforeEach(async () => {
  await view.navigate(server.url.href);
});

async function open(label: string) {
  await view.click(`button[aria-label="${label}"]`, { timeout: 2000 });
}

async function choose(label: string) {
  await view.evaluate(
    `[...document.querySelectorAll('button')].find(b => b.innerText === ${JSON.stringify(label)} && b.offsetWidth).click()`,
  );
}

async function text(selector: string) {
  return view.evaluate<string>(
    `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ""`,
  );
}

async function press(key: string) {
  await view.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
    key: ${JSON.stringify(key)}, bubbles: true, cancelable: true
  }))`);
}
async function dismissDialog() {
  await view.press("Escape");
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await text("dialog")).toBe("");
}
async function search(label: string, value: string) {
  await view.click(`input[aria-label="${label}"]`, { timeout: 1000 });
  await view.type(value);
}

test("connector filters narrow the catalog and All restores it", async () => {
  await open("Parts");
  await choose("Connectors");
  for (const [chip, family] of Object.entries({
    JST: "JST GH",
    Molex: "PicoBlade",
    USB: "Micro-USB",
    Headers: "Pin / socket",
    Terminals: "Screw terminal",
  })) {
    await choose(chip);
    const results = await text(".sheet");
    expect(results).toContain(family);
    expect(results).not.toContain("MicroSD");
  }
  await choose("All");
  expect(await text(".sheet")).toContain("MicroSD");
});

test.each([
  ["1.25 pixhawk", "JST GH"],
  ["2.54 dupont", "Pin / socket"],
  ["xt30", "Amass"],
  ["usb 24p", "24P · 0.50mm"],
  ["header 2mm", "4P · 2.00mm"],
  ["header 2.0mm", "4P · 2.00mm"],
  ["header 2.00mm", "4P · 2.00mm"],
  ["jst-gh 4pin", "4P · 1.25mm"],
])("part search finds %s", async (query, label) => {
  await open("Parts");
  await search("Search parts", query);
  expect(await text(".part-card")).toContain(label);
});

test("reopening Parts shows the armed footprint and clicking again cancels", async () => {
  await open("Parts");
  await search("Search parts", "usb-c 20p");
  expect(await text(".part-card")).toContain("20P · 0.50mm · HYBRID");
  await view.click(".part-card");
  await open("Parts");
  const armed = '.part-card[aria-pressed="true"]';
  expect(await text(armed)).toContain("20P · 0.50mm · HYBRID");
  expect(await text(armed)).toContain("Placing…");
  const pins = ".part:has([aria-pressed=true]) .part-options select";
  expect(await view.evaluate(`document.querySelector('${pins}')?.value`)).toBe("20");
  expect(
    await view.evaluate(`getComputedStyle(document.querySelector('${pins}')).paddingRight`),
  ).toBe("18px");
  await view.evaluate(`(() => {
    const select = document.querySelector('${pins}');
    select.value = "24";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  expect(await text(armed)).toContain("24P");
  expect(await text(".hint.placement")).toContain("24P");
  await view.click(armed);
  expect(await text(".hint.placement")).toBe("");
  expect(await text(armed)).toBe("");
});

test("the placement hint cancels a preview", async () => {
  await open("Parts");
  await view.click(".part-card");
  await view.click(".hint.placement button");
  expect(await text(".hint.placement")).toBe("");
  expect(await text(".context")).toContain("+ Part");
});

test("Items combines category and value filters, focuses and locks a matching part", async () => {
  await open("Items");
  await view.evaluate(
    `[...document.querySelectorAll(".sheet button")].find(b => b.innerText === "Parts").click()`,
  );
  expect(await text(".sheet")).not.toContain("Airwires");
  await search("Filter items", "5.1k");
  expect(await text(".sheet")).toContain("R2");
  expect(await text(".sheet")).not.toContain("J1");
  await view.click(".item-row button");
  expect(await text('.item[aria-pressed="true"]')).toContain("R1");
  await open("Lock R1");
  expect(await view.evaluate(`!!document.querySelector('[aria-label="Unlock R1"]')`)).toBe(true);
});

test("command arrows move the active option and Enter runs it", async () => {
  await open("Find commands");
  await search("Search commands", "panel ·");
  const active = "[role=option][aria-selected=true]";
  const first = await text(active);
  await press("ArrowDown");
  const second = await text(active);
  expect(second).not.toBe(first);
  await press("ArrowUp");
  expect(await text(active)).toBe(first);
  await dismissDialog();
  await open("Find commands");
  expect(await text("dialog kbd")).toBe("⌘,");
  await search("Search commands", "panel ·");
  await press("ArrowDown");
  await press("Enter");
  expect(await text(".sheet h2")).toBe("Items");
});

test("starter specs describe the active board and Escape closes the picker", async () => {
  await open("Find commands");
  await search("Search commands", "Browse templates");
  await press("Enter");
  const card = await text('.template-card[aria-current="true"]');
  expect(card).toContain("USB-C Breadboard");
  expect(card).toContain("86 × 56 mm");
  expect(card).toContain("2 layers");
  expect(card).toContain("12 parts");
  await dismissDialog();
});

async function openFailedPreflight() {
  await open("Parts");
  await view.click(".part-card");
  await view.click(700, 400);
  await open("Export");
  await choose("Run DRC");
}

test("preflight blocks both quick ZIPs on a clearance failure and marks the focused violation", async () => {
  await openFailedPreflight();
  expect(await text(".preflight")).toContain("DRC FAIL");
  expect(
    await view.evaluate('document.querySelectorAll(".fab-actions button:disabled").length'),
  ).toBe(2);
  await view.click(".violation", { timeout: 1000 });
  const active = '.violation[aria-current="true"]';
  const focused = await text(active);
  expect(focused).toContain("mm");
  await choose("Run DRC");
  expect(await text(active)).toBe(focused);
  await view.click('button[aria-label="Design rules"]');
  await view.click('button[aria-label="Design rules"]');
  expect(await text(active)).toContain("mm");
});

test("part search crosses categories with the USB filter active", async () => {
  await open("Parts");
  await choose("Connectors");
  await choose("USB");
  await search("Search parts", "ec11");
  expect(await text(".part-card")).toContain("EC11");
});

test("Escape blurs search before dismissing Parts", async () => {
  await open("Parts");
  await search("Search parts", "ec11");
  await view.press("Escape");
  expect(await text(".part-card")).toContain("EC11");
  expect(await view.evaluate('document.activeElement.matches("input")')).toBe(false);
  await view.press("Escape");
  expect(await text(".sheet")).toBe("");
});

test("Escape dismisses a focused DRC tooltip and keeps Manufacturing open", async () => {
  await openFailedPreflight();
  await view.evaluate('document.querySelector(".drc-pin button").focus()');
  expect(await text(".drc-pin:focus-within [role=tooltip]")).toContain("mm");
  await view.press("Escape");
  expect(await text(".drc-pin:focus-within [role=tooltip]")).toBe("");
  expect(await text(".sheet")).toContain("Manufacturing");
});

test("Specs uses footprint rotation, reverts drafts on Escape and respects locks", async () => {
  await open("Items");
  await view.evaluate(`document.querySelector('[title^="Focus U1 ·"]').click()`);
  await view.click(".specs summary");
  expect(
    await view.evaluate(`[...document.querySelectorAll(".specs label")]
    .find(label => label.textContent === "JLCPCB offset °").querySelector("input").value`),
  ).toBe("180");
  const x = await view.evaluate('document.querySelector(".specs input").value');
  await view.evaluate('document.querySelector(".specs input").focus()');
  await view.type("7");
  await view.press("Escape");
  expect(await view.evaluate('document.querySelector(".specs input").value')).toBe(x);
  expect(await view.evaluate('document.querySelector(".specs").open')).toBe(false);
  await open("Lock U1");
  await view.click(".specs summary");
  expect(await view.evaluate('document.querySelector(".specs input:enabled")')).toBeNull();
  expect(
    await view.evaluate(
      '[...document.querySelectorAll(".context button:disabled")].map(b => b.innerText)',
    ),
  ).toEqual(["↻ 90°", "⇄ Flip"]);
});

async function openPico() {
  await view.click('button[aria-label="Templates"]');
  await view.evaluate(`[...document.querySelectorAll(".template-card")]
    .find(card => card.innerText.includes("Pico / Pico 2W")).click()`);
}

async function connectPan() {
  await view.evaluate("window.connectPan()");
  await open("Pan AI");
  await open("Pan settings");
  await view.evaluate(`(() => {
    const profile = document.querySelector(".pan-settings select");
    profile.value = "test";
    profile.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}

async function sendPan(prompt: string) {
  await view.click(".pan-composer textarea", { timeout: 1500 });
  await view.type(prompt);
  await open("Send");
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await view.evaluate("window.sent?.prompt")).toBe(prompt);
}

async function startPico(edit: PicoEdit) {
  await connectPan();
  await sendPan("Edit Pico");
  const { events, frozen } = await picoDraft(edit);
  await view.evaluate(`${JSON.stringify(events)}.forEach(window.deliver)`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  return frozen;
}

async function freezePico(event: FrozenEvent) {
  await view.evaluate(`window.deliver(${JSON.stringify(event)})`);
  await view.evaluate("new Promise(requestAnimationFrame)");
  return { hint: await text(".hints"), drawer: await text(".pan .proposal") };
}

async function previewPico(edit: PicoEdit) {
  await openPico();
  return freezePico(await startPico(edit));
}

const twoConnectors = { connectors: 2 };

async function inspectConnectorMarker() {
  await view.evaluate(`[...document.querySelectorAll(".drc-pin button")]
    .sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left)[0].click()`);
  expect(await text(".drc-pin:focus-within [role=tooltip]")).toContain("Unconnected net 3V3");
}

test("discard after inspecting a proposed connector restores J1 in the editor and next Pan request", async () => {
  await openPico();
  await open("Items");
  await view.evaluate(`document.querySelector('[title^="Focus J1 ·"]').click()`);
  await open("Close Items");
  expect(await text(".context")).toContain("J1");
  const frozen = await startPico(twoConnectors);
  await freezePico(frozen);
  await inspectConnectorMarker();
  const live = await text(".pan-selection");
  await choose("Discard");
  const editor = await text(".context");
  expect(await view.evaluate("window.discarded.draftId")).toBe(frozen.review.draftId);
  await choose("Ask");
  await sendPan("Check selection");
  const next = await view.evaluate("window.sent.selectedIds");
  expect({ live, editor, next }).toEqual({
    live: "J1",
    editor: expect.stringContaining("J1"),
    next: ["J1"],
  });
});

test("accept keeps the connector selected by its DRC marker and undo clears it", async () => {
  await previewPico(twoConnectors);
  await inspectConnectorMarker();
  expect(await text(".canvas")).toContain("ΔY 35.20 mm");
  await choose("Accept");
  expect(await text(".context")).toContain("J3");
  expect(await text(".pan-selection")).toBe("2 selected");
  await choose("Undo Pan edit");
  expect(await text(".pan-selection")).toBe("");
});

test("Pan previews two Pico connectors separately from their shared footprint", async () => {
  const { hint, drawer } = await previewPico(twoConnectors);
  for (const preview of [hint, drawer]) {
    expect(preview).toContain("Incomplete");
    expect(preview).toContain("+2 parts");
    expect(preview).toContain("+1 footprint");
    expect(preview).toContain("DRC 0 → 4");
  }
  expect(drawer).toContain("4 unrouted");
  const changes = await text(".pan .proposal-changes");
  expect(changes).toContain("J2 · JST SH 4P");
  expect(changes).toContain("J3 · JST SH 4P");
  expect(changes).not.toContain("J1");
  expect(await text(".proposal-blockers")).toContain("Unconnected net 3V3");
  const dimensions = await view.evaluate(`(() => {
    const pan = document.querySelector(".pan");
    return [pan.offsetWidth, pan.scrollWidth - pan.clientWidth];
  })()`);
  expect(dimensions).toEqual([340, 0]);
  const visible = await view.evaluate(`(() => {
    const edge = document.querySelector(".pan").getBoundingClientRect().left;
    const pins = [...document.querySelectorAll(".drc-pin button")];
    return pins.length > 0 && pins.every(pin => pin.getBoundingClientRect().right <= edge);
  })()`);
  expect(visible).toBe(true);
  await checkConnectorReview();
});

async function checkConnectorReview() {
  for (const ref of ["J2", "J3"]) {
    const pins = await text(`.proposal [aria-label="${ref} pins"]`);
    expect(pins.trim().split(/\s+/u)).toEqual([
      "1",
      "GND",
      "Unrouted",
      "2",
      "3V3",
      "Unrouted",
      "3",
      "Unassigned",
      "4",
      "Unassigned",
    ]);
  }
  try {
    for (const theme of ["dark", "light"]) {
      await view.evaluate(`document.querySelector(".studio").dataset.theme = "${theme}"`);
      await view.resize(1280, 900);
      await checkReviewLayout();
      await view.resize(680, 520);
      await checkReviewLayout();
    }
  } finally {
    await view.resize(1280, 900);
  }
}

async function checkReviewLayout() {
  const lastBlockerVisible = await view.evaluate(`(() => {
    const blockers = document.querySelector(".proposal [aria-label=Blockers]");
    blockers.scrollTop = blockers.scrollHeight;
    return (${centerHit})(blockers.lastElementChild);
  })()`);
  expect(lastBlockerVisible).toBe(true);
  const layout = await view.evaluate(`(() => {
    const list = document.querySelector(".proposal [aria-label='Board changes']");
    const actions = document.querySelectorAll(".proposal button");
    const start = list.getBoundingClientRect();
    list.scrollTop = list.scrollHeight;
    const status = list.querySelector("header small");
    const singleLine = status.clientHeight <= parseFloat(getComputedStyle(status).lineHeight) + 1;
    const visible = [...actions].filter(button => {
      const box = button.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width/2, box.y + box.height/2) === button;
    });
    return [singleLine, start.height >= 48, list.scrollTop > 0, list.scrollWidth <= list.clientWidth,
      visible.map(button => button.innerText)];
  })()`);
  expect(layout).toEqual([true, true, true, true, ["Accept", "Discard"]]);
}

test("a modified Pico pin shows its previous assignment separately from copper status", async () => {
  const pins = [{ componentId: "J1", number: "1" }];
  const { drawer } = await previewPico({
    name: "connect_pins",
    args: { nets: [{ netId: "3V3", pins }] },
  });
  expect(drawer).toContain("J1 · Pico-2W");
  expect(drawer).toContain("Modified");
  expect(drawer).toMatch(/1\s+Unassigned → 3V3\s+Unrouted/u);
  expect(drawer).toMatch(/3\s+GND\s+Connected/u);
});

test("renaming a net and reordering assignments reports only the net change", async () => {
  const grid = createStarterTemplate("pico-proto").components.find((part) => part.ref === "P1")!;
  const pinNets = Object.fromEntries(Object.entries(grid.pinNets).toReversed());
  const net = { id: "GND", name: "GROUND", netClass: "power" };
  const { drawer } = await previewPico([
    { op: "update-component", id: grid.id, patch: { pinNets } },
    { op: "upsert-net", net: { id: "3V3", name: "3V3", netClass: "power" } },
    { op: "upsert-net", net },
  ]);
  expect(drawer).not.toContain("Modified");
  expect(drawer).toContain("GND → GROUND");
  expect(drawer).toContain("1 changed");
  await open("Schematic");
  expect(await view.evaluate('document.querySelector("[data-change=modified]")')).toBeNull();
  expect(await view.evaluate('document.querySelector("[data-net-id=GND]").ariaLabel')).toBe(
    "GROUND",
  );
});

test("Pan identifies a net-only addition in both previews", async () => {
  const net = { id: "n1", name: "SYNC", netClass: "signal" };
  const { hint, drawer } = await previewPico([{ op: "upsert-net", net }]);
  for (const preview of [hint, drawer]) {
    expect(preview).toContain("+1 net");
    expect(preview).not.toContain("+1 part");
  }
  await view.click(".pan-composer textarea");
  await view.type("Another edit");
  expect(await view.evaluate('document.querySelector(".pan-send").disabled')).toBe(true);
  await view.click(".pan .proposal .primary");
  expect(await text(".pan-review")).toContain("Undo Pan edit");
  expect(await view.evaluate('document.querySelector(".pan-send").disabled')).toBe(false);
  await choose("Undo Pan edit");
  expect(await text(".pan-review")).toBe("");
});

test("the floating Pan prompt shares mode and draft with the keyboard drawer", async () => {
  const prompt = 'textarea[aria-label="Pan prompt"]';
  await view.click(prompt, { timeout: 1500 });
  await view.type("Check");
  await choose("Ask");
  await view.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
    key: "l", metaKey: true, bubbles: true, cancelable: true
  }))`);
  await view.click(`.pan ${prompt}`, { timeout: 1500 });
  expect(await text(".pan h2")).toBe("Pan AI");
  expect(await view.evaluate(`document.querySelector('${prompt}').value`)).toBe("Check");
  expect(await text('.pan button[aria-pressed="true"]')).toBe("Ask");
  await view.type(" DRC");
  await view.press("Escape");
  expect(await view.evaluate("document.activeElement.tagName")).not.toBe("TEXTAREA");
  await view.press("Escape");
  await view.click(`.pan-bar ${prompt}`, { timeout: 1500 });
  expect(await view.evaluate(`document.querySelector('${prompt}').value`)).toBe("Check DRC");
  expect(await text('.pan-bar button[aria-pressed="true"]')).toBe("Ask");
});

test("Pan keeps the draft on Escape", async () => {
  await view.click('button[aria-label="Pan AI"]');
  await view.click(".pan-composer textarea");
  await view.type("Check");
  await view.press("Escape");
  expect(await view.evaluate('document.querySelector(".pan").hidden')).toBe(false);
  expect(await view.evaluate('document.querySelector(".pan-composer textarea").value')).toBe(
    "Check",
  );
});

test("Pan sends a populated viewport PNG", async () => {
  await connectPan();
  await view.evaluate(
    `[...document.querySelectorAll(".pan label")].find(l => l.innerText === "Viewport PNG").click()`,
  );
  await choose("Ask");
  await sendPan("Inspect board");
  expect(await view.evaluate("window.sent.viewportPngBase64.slice(0, 11)")).toBe("iVBORw0KGgo");
  const [width, height, colors] = await view.evaluate<number[]>(`(async () => {
    const { viewportPngBase64 } = window.sent;
    const image = new Image();
    image.src = "data:image/png;base64," + viewportPngBase64;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.drawImage(image, 0, 0, 32, 24);
    const pixels = ctx.getImageData(0, 0, 32, 24).data;
    return [image.width, image.height, new Set(new Uint32Array(pixels.buffer)).size];
  })()`);
  expect([width, height]).toEqual([1280, 900]);
  expect(colors).toBeGreaterThan(16);
});

test("selection actions clear the Pan drawer on a narrow board", async () => {
  await open("Items");
  await view.evaluate('document.querySelector(".studio").style.width = "800px"');
  await view.evaluate(`document.querySelector('[title^="Focus U1 ·"]').click()`);
  await open("Close Items");
  await view.click('button[aria-label="Pan AI"]');
  await view.evaluate('document.querySelector(".pan").getAnimations().forEach(a => a.finish())');
  expect(await text(".context")).toContain("U1");
  expect(
    await view.evaluate(`document.querySelector(".pan").getBoundingClientRect().left -
    document.querySelector(".context").getBoundingClientRect().right`),
  ).toBeGreaterThanOrEqual(12);
});

test("the floating Pan bar clears the toolbar, telemetry and Items dock", async () => {
  await view.click(".pan-bar .pan-composer textarea", { timeout: 1500 });
  await checkBar();
  await open("Items");
  await view.evaluate('document.querySelector(".studio").style.width = "800px"');
  await checkBar();
});

async function checkBar() {
  const overlaps = await view.evaluate(`(() => {
    const bar = document.querySelector(".pan-bar").getBoundingClientRect();
    const controls = document.querySelectorAll(".context, .telemetry, .rail, .sheet, .view-cube");
    return [...controls].filter(control => {
      const r = control.getBoundingClientRect();
      return bar.left < r.right && bar.right > r.left && bar.top < r.bottom && bar.bottom > r.top;
    }).map(control => control.className);
  })()`);
  expect(overlaps).toEqual([]);
}

async function waitForPicoCamera() {
  await view.evaluate(`(async () => {
    const deadline = performance.now() + 1500;
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      const width = document.querySelector('[aria-label^="Board width 60.00"]')?.getBoundingClientRect();
      if (width && Math.abs(width.left + width.width / 2 - innerWidth / 2) < 1) return;
    }
    throw new Error("Pico camera did not center");
  })()`);
}

test("Pan previews the proposed board size and restores it on discard", async () => {
  await openPico();
  await waitForPicoCamera();
  const frozen = await startPico({
    name: "set_outline",
    args: { outline: rectContour(0, 0, 85, 52) },
  });
  expect(await text(".identity .badge")).toBe("85 × 52 mm");
  await freezePico(frozen);
  expect(await text(".identity .badge")).toBe("85 × 52 mm");
  await view.click(".pan .proposal button:last-child");
  expect(await text(".identity .badge")).toBe("60 × 45 mm");
  const center = await view.evaluate<number>(`(() => {
    const width = document.querySelector('[aria-label^="Board width"]').getBoundingClientRect();
    const pan = document.querySelector(".pan").getBoundingClientRect();
    return width.left + width.width/2 - pan.left/2;
  })()`);
  expect(Math.abs(center)).toBeLessThan(12);
});

test("board dimensions stay accessible beside the Pan drawer in the initial window", async () => {
  await view.click('button[aria-label="Pan AI"]');
  const clear = await view.evaluate(`(async()=>{
    const studio=document.querySelector(".studio");
    studio.style.width="680px";
    studio.style.height="520px";
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const rail = document.querySelector(".rail").getBoundingClientRect();
    const dimensions = [...document.querySelectorAll("button[data-dimension]")];
    return dimensions.length===2 && dimensions.every(dim=>dim.getBoundingClientRect().left>rail.right);
  })()`);
  expect(clear).toBe(true);
});

test("Schematic follows the Pico proposal through discard, accept and one undo", async () => {
  await previewPico(twoConnectors);
  await open("Schematic");
  const parts = '[aria-label="Schematic sheet"] [data-ref]';
  const connectors = `${parts}:is([data-ref="J2"], [data-ref="J3"])`;
  expect(await view.evaluate(`document.querySelectorAll('${connectors}').length`)).toBe(2);
  await view.click('[data-ref="J2"] .sc-ref');
  expect(await text(".sc-readout")).toContain("J2");
  await open("Board");
  await open("Items");
  expect(await view.evaluate('document.querySelector("[data-selection=component]") !== null')).toBe(
    true,
  );
  expect(await view.evaluate(`document.querySelector('[title^="Focus J2 ·"]').ariaPressed`)).toBe(
    "true",
  );
  await open("Close Items");
  await inspectConnectorMarker();
  await open("Schematic");
  await choose("Discard");
  expect(await view.evaluate(`document.querySelectorAll('${connectors}').length`)).toBe(0);
  await open("Board");
  await open("Close Pan");
  await freezePico(await startPico(twoConnectors));
  await open("Schematic");
  await choose("Accept");
  expect(await view.evaluate(`document.querySelectorAll('${connectors}').length`)).toBe(2);
  await choose("Undo Pan edit");
  expect(await view.evaluate(`document.querySelectorAll('${connectors}').length`)).toBe(0);
});

test.each([620, 680, 900, 1100, 1280, 1480])(
  "the view switch stays under the pointer at %d px",
  async (width) => {
    await view.resize(width, 520);
    try {
      await open("Board");
      expect(
        await view.evaluate(`(() => {
        const rect = s => document.querySelector(s).getBoundingClientRect();
        const identity=rect(".identity"), views=rect(".view-switch"), tools=rect(".top-right");
        return identity.right <= views.left && views.right <= tools.left && tools.right <= innerWidth;
      })()`),
      ).toBe(true);
      const position = 'document.querySelector("[aria-label=Schematic]").getBoundingClientRect().x';
      const before = await view.evaluate<number>(position);
      await open("Schematic");
      expect(await view.evaluate(position)).toBeCloseTo(before, 0);
    } finally {
      await view.resize(1280, 900);
    }
  },
);

test("using Pan to start an empty board leaves both views clean", async () => {
  await view.click('button[aria-label="Pan AI"]');
  await open("New board");
  await open("Schematic");
  expect(await text(".sc-readout")).toContain("0 parts");
  await open("Board");
  await open("Items");
  expect(await text(".sheet")).toMatch(/components\s*0/iu);
  expect(await view.evaluate('document.querySelector("[aria-label=Undo]").disabled')).toBe(true);
});

test("a manual pin edit appears on the sheet, and selecting a net in Items highlights it", async () => {
  await openPico();
  await open("Schematic");
  await view.click('[data-ref="J1"] [data-pin="1"]');
  await open("Board");
  expect(await text(".context")).toContain("J1.1");
  await view.evaluate(`(() => {
    const field = document.querySelector("select[aria-label=Net]");
    field.value = "3V3";
    field.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await open("Schematic");
  expect(
    await view.evaluate(`document.querySelector('[data-ref="J1"] [data-pin="1"]').ariaLabel`),
  ).toContain("3V3");
  await open("Board");
  await open("Items");
  await choose("Nets");
  await view.click('[title^="Focus 3V3 ·"]');
  await open("Close Items");
  await open("Schematic");
  expect(
    await view.evaluate(
      `document.querySelectorAll('[data-net-id="3V3"][aria-pressed=true]').length`,
    ),
  ).toBeGreaterThan(1);
  await open("Undo");
  expect(
    await view.evaluate(`document.querySelector('[data-ref="J1"] [data-pin="1"]').ariaLabel`),
  ).toContain("Unassigned");
});

test("quick ZIP shows the rules used and its own vendor placements in Gerber", async () => {
  await openPico();
  await open("Export");
  await view.evaluate("HTMLAnchorElement.prototype.click = () => {}");
  await view.click(".fab-actions fieldset button:last-child:enabled", { timeout: 2000 });
  await view.evaluate("new Promise(requestAnimationFrame)");
  expect(await text(".fab-actions output")).toContain("DRC used jlcpcb-2l-std");
  await choose("Gerber Self-Inspector");
  expect(await text(".gerber")).toContain("PCBWay · 0 placements");
  await open("Close Gerber");
  await view.click(".fab-actions fieldset button:first-child");
  await choose("Gerber Self-Inspector");
  expect(await text(".gerber")).toContain("JLCPCB · 1 placement");
});

test("a Pan proposal cannot silently export the unchanged project underneath", async () => {
  await openPico();
  const frozen = await startPico({ connectors: 1 });
  expect(await text(".pan-draft-status")).toContain("2 airwires");
  await open("Export");
  await checkExportBlocked("Pan draft in progress");
  await freezePico(frozen);
  await checkExportBlocked("Awaiting Pan review");
});

async function checkExportBlocked(reason: string) {
  expect(await view.evaluate('document.querySelector(".fab-actions fieldset").title')).toBe(reason);
  expect(
    await view.evaluate(
      'document.querySelectorAll(".fab-actions fieldset button:disabled").length',
    ),
  ).toBe(2);
}

test("select all leaves the board unhighlighted and still selects a Pan draft", async () => {
  await view.click(".identity .name");
  const selected = await view.evaluate(`(() => {
    document.execCommand("selectAll");
    return getSelection().containsNode(document.querySelector(".canvas canvas"), true);
  })()`);
  expect(selected).toBe(false);
  await view.click('[aria-label="Pan prompt"]');
  await view.type("Check power");
  await view.evaluate('document.execCommand("selectAll")');
  await view.type("Check ground");
  expect(await view.evaluate("document.activeElement.value")).toBe("Check ground");
});

/** A late resize or blur event dismisses a pending tip, so hover again as a pointer would. */
async function hoverTool(selector: string) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await view.evaluate(
      `document.querySelector('${selector}').dispatchEvent(new PointerEvent('pointerover', {bubbles:true}))`,
    );
    await Bun.sleep(550);
    const shown = await view.evaluate(
      `!!document.querySelector('${selector}').closest('[aria-describedby~="studio-help"]')`,
    );
    if (shown) {
      return;
    }
  }
}

test("floating tools explain their actions, follow focus and respect each visibility switch", async () => {
  await view.click(".identity .name");
  const part = '.rail [aria-label="Parts"]';
  expect(await text(part)).toContain("Parts");
  expect(await text(part)).toContain("⌘2");
  expect(await text(".identity")).toContain("⌘S");
  await hoverTool('button[aria-label="Save"]');
  expect(await text('[role="tooltip"]')).toContain("Download");
  await hoverTool(part + " svg");
  expect(await text('[role="tooltip"]')).toContain("footprint");
  await view.evaluate(
    `document.querySelector('${part}').dispatchEvent(new PointerEvent("pointerout",{bubbles:true}))`,
  );
  await Bun.sleep(50);
  expect(await text('[role="tooltip"]')).toBe("");
  await view.evaluate("document.querySelector('button[aria-label=\"Settings\"]').focus()");
  await Bun.sleep(550);
  expect(await text('[role="tooltip"]')).toContain("keybindings");
  await press("Escape");
  expect(await text('[role="tooltip"]')).toBe("");
  await open("Settings");
  await view.click(".settings section:first-of-type input");
  await open("Close settings");
  expect(await text(part)).not.toContain("Parts");
  expect(await text(part)).toContain("⌘2");
  await open("Settings");
  await view.evaluate(
    'Array.from(document.querySelectorAll(".settings section:first-of-type input")).forEach(b=>b.click())',
  );
  await open("Close settings");
  expect(await text(part)).toContain("Parts");
  expect(await text(part)).not.toContain("⌘2");
  expect(await text(".identity")).not.toContain("⌘S");
  await hoverTool(part);
  expect(await text('[role="tooltip"]')).toBe("");
});

test("command palette opens the same independent Guides panel", async () => {
  await open("Find commands");
  await view.type("guides");
  await press("Enter");
  expect(await text(".guide-panel")).toContain("Hold to blink");
  expect(await text("dialog")).toBe("");
});

test("finish recipes explain what the board shop will make", async () => {
  await open("Finish & Art");
  await hoverTool(".recipes .card:first-child .swatch");
  expect(await text('[role="tooltip"]')).toContain("exposed copper");
});

test("Escape dismisses the tip without closing Parts or clearing selection", async () => {
  await open("Items");
  await view.evaluate(`document.querySelector('[title^="Focus U1 ·"]').click()`);
  await open("Parts");
  await hoverTool('.rail [aria-label="Parts"]');
  expect(await text('[role="tooltip"]')).toContain("footprint");
  expect(
    await view.evaluate(
      `document.querySelector('#studio-help').getBoundingClientRect().left >= document.querySelector('.sheet').getBoundingClientRect().right`,
    ),
  ).toBe(true);
  await press("Escape");
  expect(await text('[role="tooltip"]')).toBe("");
  expect(await text(".sheet h2")).toBe("Parts");
  expect(await text(".context")).toContain("U1");
});

test.each([680, 1280])("the placement strip clears Pan at %d px", async (width) => {
  await view.resize(width, width === 680 ? 520 : 900);
  try {
    await open("Parts");
    await view.click(".part-card");
    expect(
      await view.evaluate(
        `document.querySelector('.placement-keys').getBoundingClientRect().bottom < document.querySelector('.pan-bar').getBoundingClientRect().top`,
      ),
    ).toBe(true);
  } finally {
    await view.resize(1280, 900);
  }
});

const centerHit = `el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))}`;

test("the compact Parts tip fits between the dock and the view cube", async () => {
  await view.resize(680, 520);
  try {
    await open("Parts");
    await hoverTool('.rail [aria-label="Parts"]');
    expect(
      await view.evaluate(`(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const tip = bounds("#studio-help");
      return tip.left >= bounds(".sheet").right && tip.right <= bounds(".view-cube").left;
    })()`),
    ).toBe(true);
  } finally {
    await view.resize(1280, 900);
  }
});

test.each([680, 1280])(
  "U1 dimensions clear Guides and Specs leaves the cube usable at %d px",
  async (width) => {
    await view.resize(width, width === 680 ? 520 : 900);
    try {
      await open("Items");
      await view.evaluate(`document.querySelector('[title^="Focus U1 ·"]').click()`);
      await open("Close Items");
      await open("Guides");
      await Bun.sleep(450);
      expect(
        await view.evaluate(
          `[...document.querySelectorAll("button[data-dimension]")].filter(${centerHit}).length`,
        ),
      ).toBe(3);
      expect(
        await view.evaluate(`[...document.querySelectorAll("button[data-dimension]")].every(el =>
        el.getBoundingClientRect().bottom < document.querySelector(".context").getBoundingClientRect().top)`),
      ).toBe(true);
      await open("Exit guide");
      await view.click(".specs summary");
      await Bun.sleep(240);
      expect(
        await view.evaluate(
          `[...document.querySelectorAll(".view-cube button:not(.cube-face)")].filter(${centerHit}).length`,
        ),
      ).toBe(9);
    } finally {
      await view.resize(1280, 900);
    }
  },
);

test("compact panels keep Specs and view controls reachable", async () => {
  await view.resize(680, 520);
  try {
    await open("Items");
    await view.evaluate(`document.querySelector('[title^="Focus U1 ·"]').click()`);
    await view.click(".specs summary");
    await Bun.sleep(240);
    expect(await view.evaluate(`(${centerHit})(document.querySelector(".specs input"))`)).toBe(
      true,
    );
    await view.press("Escape");
    await open("Pan AI");
    await Bun.sleep(260);
    expect(
      await view.evaluate(`document.querySelector(".rail").getBoundingClientRect().top >=
        document.querySelector(".view-cube").getBoundingClientRect().bottom`),
    ).toBe(true);
    expect(
      await view.evaluate(
        `[...document.querySelectorAll(".view-cube button:not(.cube-face)")].filter(${centerHit}).length`,
      ),
    ).toBe(9);
    await open("Items");
    expect(await text(".sheet h2")).toBe("Items");
  } finally {
    await view.resize(1280, 900);
  }
});
