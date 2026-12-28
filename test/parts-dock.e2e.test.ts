import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { createAppController } from "../src/bun/app-controller.ts";
import { saveNewProject } from "../src/bun/project.ts";
import { NetlistPanel } from "../src/mainview/panels/NetlistPanel.tsx";
import { studio } from "../src/mainview/store.ts";
import { createBoardBuilder } from "../src/sdk/index.ts";
import { emitGerberLayers } from "../src/shared/export/index.ts";
import { generateDeviceFootprint, generateFootprint } from "../src/shared/footprints/index.ts";
import type { BoardPatch } from "../src/types.ts";

const root = mkdtempSync(join(tmpdir(), "pancb-parts-"));
const app = createAppController({ configDir: join(root, "config"), send: {} });
let server: Bun.Server<undefined>;
let view: Bun.WebView;

const connect = `
studio.receiveProject(await (await fetch("/project")).json());
studio.attach(async ({patch}) => {
  const reply = await fetch("/patch", {method:"POST", body:JSON.stringify(patch)});
  return await reply.json();
});
window.flush = () => studio.flush();
`;

beforeAll(async () => {
  const entry = `${process.cwd()}/src/mainview/index.tsx`;
  const bundle = await Bun.build({
    files: {
      [entry]: (await Bun.file(entry).text()).replace("void mount();", connect + "await mount();"),
    },
    entrypoints: [entry],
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
      "/project": () => Response.json(app.getProject()),
      "/patch": async (req) => Response.json(app.applyPatch((await req.json()) as BoardPatch)),
    },
  });
  view = new Bun.WebView({ width: 1280, height: 900 });
});

afterAll(async () => {
  view.close();
  await server.stop(true);
  app.close();
  rmSync(root, { recursive: true, force: true });
});

async function open(label: string) {
  await view.click(`button[aria-label="${label}"]`, { timeout: 2000 });
}

beforeEach(async () => {
  app.newProject({ name: "Catalog", templateId: "empty" });
  await view.navigate(server.url.href);
  await open("Parts");
});

async function text(selector: string) {
  return view.evaluate<string>(`document.querySelector('${selector}')?.textContent ?? ""`);
}

async function search(query: string) {
  await view.click('input[aria-label="Search parts"]');
  await view.type(query);
}

async function waitForLayout() {
  await view.evaluate(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
  );
}

async function flushDrop() {
  await waitForLayout();
  await view.evaluate("window.flush()");
}

async function place() {
  await view.click('[aria-label="PCB viewport"]');
  await flushDrop();
  const part = app.getProject().document.components.at(-1);
  if (!part) {
    throw new Error(await text(".studio"));
  }
  return part;
}

test.each([
  ["TO-92", "TO-92_Vertical", "Q1"],
  ["DIP-8", "DIP-8_", "U1"],
  ["SOIC-14", "SOIC-14_", "U1"],
  ["DIP16", "DIP-16_", "U1"],
  ["transistor TO 92", "TO-92_Vertical", "Q1"],
  ["sot23-6", "SOT-23-6_", "U1"],
  ["1206 reverse", "LED_1206_Reverse", "D1"],
  ["0603", "CHIP_0603", "R1"],
  ["1206", "CHIP_1206", "R1"],
  ["SOT-23-6", "SOT-23-6_", "U1"],
  ["radial-cap", "C_Radial_", "C1"],
  ["molded-inductor", "L_Molded_", "L1"],
  ["EC11", "RotaryEncoder_EC11", "ENC1"],
  ["test-point", "TestPoint_", "TP1"],
])("Parts places the generic %s preset with a family reference", async (query, name, ref) => {
  await search(query);
  if (query === "1206" || query === "0603") {
    expect(await text(".part-card")).toContain(query);
  }
  await view.click(
    query === "transistor TO 92" ? '.part[aria-label^="TO-92"] .part-card' : ".part-card",
    { timeout: 1000 },
  );
  expect(await text(".hint.placement")).toContain(name);
  const component = await place();
  expect(component.value).toContain(name);
  expect(component.ref).toBe(ref);
  expect(component.deviceId).toBeUndefined();
});

test("a named charger retains its package, pose, sourcing and pin names through history and reopen", async () => {
  await search("TP4057");
  expect(await text(".part-card")).toContain("TP4057-42-SOT236");
  expect(await text(".part-card")).toContain("SOT-23-6");
  expect(await text(".part-options")).not.toContain("package");
  expect(await view.evaluate('document.querySelectorAll(".part-card .thumb polygon").length')).toBe(
    6,
  );
  await view.click(".part-card");
  expect(await text(".hint.placement")).toContain("TP4057");
  await view.press("r");
  await view.press("f");
  await open("Parts");
  expect(await text(".part-card[aria-pressed=true]")).toContain("TP4057");
  await view.evaluate(`(() => {
    const density = document.querySelector(".part-options select");
    density.value = "M";
    density.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await open("Close Parts");
  const part = await place();
  expect(part).toMatchObject({
    ref: "U1",
    value: "TP4057",
    deviceId: "toppwr-tp4057-42-sot236",
    footprintId: generateDeviceFootprint("toppwr-tp4057-42-sot236", { density: "M" }).id,
    sourcing: { mpn: "TP4057-42-SOT236" },
    rotDeg: 90,
    side: "bottom",
  });
  expect(
    await view.evaluate('document.querySelector(".specs input[value=TP4057-42-SOT236]")?.readOnly'),
  ).toBe(true);
  await open("Undo");
  await view.evaluate("window.flush()");
  expect(app.getProject().document.components).toHaveLength(0);
  await open("Redo");
  await view.evaluate("window.flush()");
  expect(app.getProject().document.components).toEqual([part]);
  await checkChargerPins();
});

async function checkChargerPins() {
  const project = await reopen("Catalog");
  expect(await text('[data-ref="U1"]')).toContain("CHRG");
  await view.click('[data-ref="U1"] [data-pin="3"]');
  await open("Board");
  expect(await text(".context")).toContain("U1.3 · BAT");
  const previous = studio.getState();
  studio.receiveProject(project);
  const html = renderToStaticMarkup(createElement(NetlistPanel));
  studio.update(previous);
  expect(html).toContain("Pin 3 · BAT");
}

async function reopen(name: string) {
  const dir = join(root, name);
  expect(app.saveProject(dir).ok).toBe(true);
  const saved = app.getProject().document;
  app.newProject({ name: "Blank" });
  const project = app.openProject(dir);
  expect(project.document).toEqual(saved);
  await view.navigate(server.url.href);
  await open("Schematic");
  return project;
}

async function placeVariant(query: string, mpn: string, x: number) {
  await search(query);
  expect(await text(".part-card strong")).toBe(mpn);
  await view.click(".part-card");
  await waitForLayout();
  await view.click(x, 450);
  await flushDrop();
}

test("package-qualified searches retain the TI shift register and leadformed onsemi transistor on reopen", async () => {
  await placeVariant("74hc595 soic16", "SN74HC595DR", 470);
  await open("Parts");
  await placeVariant("sn74hc595d soic16", "SN74HC595D", 650);
  await open("Parts");
  await placeVariant("2n3904 to-92 wide", "2N3904TA", 830);
  const { document } = await reopen("Register");
  const register = generateDeviceFootprint("ti-sn74hc595dr");
  const transistor = generateDeviceFootprint("onsemi-2n3904ta");
  expect(document.components).toMatchObject([
    {
      ref: "U1",
      value: "SN74HC595DR",
      deviceId: "ti-sn74hc595dr",
      sourcing: { manufacturer: "Texas Instruments", mpn: "SN74HC595DR" },
      footprintId: register.id,
    },
    {
      ref: "U2",
      value: "SN74HC595D",
      deviceId: "ti-sn74hc595d",
      sourcing: { manufacturer: "Texas Instruments", mpn: "SN74HC595D" },
      footprintId: register.id,
    },
    {
      ref: "Q1",
      value: "2N3904",
      deviceId: "onsemi-2n3904ta",
      sourcing: { manufacturer: "onsemi", mpn: "2N3904TA" },
      footprintId: transistor.id,
    },
  ]);
  expect(document.footprints[register.id]?.pads).toEqual(register.pads);
  expect(document.footprints[transistor.id]?.pads).toEqual(transistor.pads);
  expect(await text('[data-ref="U1"] [data-pin="11"]')).toContain("SRCLK");
  expect(await text('[data-ref="Q1"] [data-pin="1"]')).toContain("E");
  expect(await text('[data-ref="Q1"] [data-pin="3"]')).toContain("C");
});

test("USB ordering codes share lands and keep distinct armed identities", async () => {
  await search("USB4125-GF-A");
  expect(await text(".part-card strong")).toBe("USB4125-GF-A");
  expect(await text(".part-card")).toContain("1.00 mm");
  expect(await text(".part-card .dock-spec")).toContain("6P");
  await view.click(".part-card");
  const short = await place();
  expect(short).toMatchObject({ ref: "J1", sourcing: { mpn: "USB4125-GF-A" } });
  await open("Parts");
  await search("USB4125-GF-A-0190");
  await view.click(".part-card");
  await open("Parts");
  expect(await text(".part-card[aria-pressed=true]")).toContain("USB4125-GF-A-0190");
  expect(
    await view.evaluate('document.querySelectorAll(".part-card[aria-pressed=true]").length'),
  ).toBe(1);
  await open("Close Parts");
  expect(await place()).toMatchObject({
    ref: "J2",
    deviceId: "gct-usb4125-gf-a-0190",
    sourcing: { mpn: "USB4125-GF-A-0190" },
    footprintId: short.footprintId,
  });
});

test("Devices includes board maps and applies an unlocked size from search", async () => {
  expect(await text(".dock-filters")).toContain("Devices");
  await view.evaluate(
    '[...document.querySelectorAll(".chip")].find(b=>b.innerText==="Devices").click()',
  );
  expect(await text(".sheet")).toContain("Board map");
  expect(await text(".sheet")).toContain("TP4057");
  expect(await text(".dock-filters")).toContain("Board maps");
  await view.evaluate(
    '[...document.querySelectorAll(".chip")].find(b=>b.innerText==="Board maps").click()',
  );
  expect(await text(".sheet")).not.toContain("TP4057");
  await search("capacitor 1206");
  expect(await text(".part-card")).toContain("Nonpolar chip capacitor");
  await view.click(".part-card");
  expect(await place()).toMatchObject({
    ref: "C1",
    deviceId: "chip-capacitor",
    value: "capacitor",
    footprintId: generateDeviceFootprint("chip-capacitor", { size: "1206" }).id,
  });
});

test.each([
  ["DO-35", "1N4148-TAP", 0.75],
  ["DO-41", "1N4007G", 1.1],
] as const)(
  "Parts offers only sized %s results and places the polarized board map",
  async (pkg, mpn, drillMm) => {
    await search(pkg);
    expect(await text(".sheet")).toContain(mpn);
    const specs = await view.evaluate<string[]>(
      '[...document.querySelectorAll(".part-card .dock-spec")].map(s=>s.textContent)',
    );
    for (const spec of specs) {
      expect(spec).toContain(pkg);
    }
    const card = `.part[aria-label^="${pkg} axial diode"] .part-card`;
    expect(await text(card)).toContain("Board map");
    await view.evaluate(`document.querySelector('${card}').scrollIntoView({block:"center"})`);
    await view.click(card, { timeout: 2000 });
    const diode = await place();
    expect(diode).toMatchObject({ deviceId: `diode-${pkg.toLowerCase()}-k1`, ref: "D1" });
    expect(diode.sourcing).toBeUndefined();
    const fp = app.getProject().document.footprints[diode.footprintId]!;
    expect(fp.pads).toMatchObject([
      { number: "1", shape: "rect", x: -5.08, drillMm },
      { number: "2", shape: "circle", x: 5.08, drillMm },
    ]);
  },
);

async function previewMod(graphic: string) {
  await view.evaluate(`(() => {
    const field = document.querySelector(".sheet textarea");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(field, ${JSON.stringify(`(footprint Logo ${graphic})`)});
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await waitForLayout();
  return view.evaluate<boolean>('!!document.querySelector(".sheet button.primary:enabled")');
}

test("Parts embeds a silk-only logo and plots its stroke without admitting empty geometry", async () => {
  await view.evaluate(
    '[...document.querySelectorAll(".sheet button")].find(b=>b.innerText.includes("Wizard")).click()',
  );
  await view.evaluate(
    '[...document.querySelectorAll(".sheet button")].find(b=>b.innerText.includes("Import .kicad_mod")).click()',
  );
  expect(await previewMod("")).toBeFalse();
  expect(
    await previewMod("(fp_rect (start 0 0) (end 4 2) (width 0.1) (layer F.CrtYd))"),
  ).toBeFalse();
  const line = "(fp_line (start 0 0) (end 5 0) (width 0.2) (layer F.SilkS))";
  expect(await previewMod(line.replace("5 0", "0 0"))).toBeFalse();
  expect(await previewMod(line.replace("F.SilkS", "F.Cu"))).toBeFalse();
  expect(await previewMod(line)).toBeTrue();
  await view.evaluate(
    'document.querySelector(".sheet button.primary").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet button.primary", { timeout: 1500 });
  await flushDrop();
  const { document } = await reopen("Logo");
  const part = document.components[0]!;
  expect(document.footprints[part.footprintId]?.pads).toEqual([]);
  const silk = Object.entries(emitGerberLayers(document)).find(([file]) =>
    file.endsWith(".GTO"),
  )?.[1];
  expect(silk).toContain(`X${Math.round((part.x + 5) * 1e6)}Y${Math.round(part.y * 1e6)}D01*`);
});

test("the wizard previews and embeds a device with fixed lands", async () => {
  await view.evaluate(
    '[...document.querySelectorAll(".sheet button")].find(b=>b.innerText.includes("Wizard")).click()',
  );
  await view.evaluate(
    'document.querySelector(".sheet label input[type=search]").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet label input[type=search]", { timeout: 1000 });
  await view.type("TP4057");
  expect(await text(".results button")).toContain("TP4057-42-SOT236");
  await view.click(".results button");
  expect(await text(".sheet .pair")).not.toContain("package");
  expect(await view.evaluate('document.querySelectorAll(".preview polygon").length')).toBe(6);
  await view.evaluate(
    'document.querySelector(".sheet button.primary").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet button.primary", { timeout: 1500 });
  await view.evaluate("window.flush()");
  expect(app.getProject().document.components[0]).toMatchObject({
    ref: "U1",
    value: "TP4057",
    deviceId: "toppwr-tp4057-42-sot236",
    sourcing: { mpn: "TP4057-42-SOT236" },
  });
});

test("searching another size while armed offers the new package", async () => {
  await search("01005 resistor");
  await view.click(".part-card");
  expect(await text(".hint.placement")).toContain("01005");
  await open("Parts");
  await search("resistor 1206");
  await view.click(".part-card");
  expect(await text(".hint.placement")).toContain("1206");
  const expected = generateDeviceFootprint("chip-resistor", { size: "1206" });
  const resistor = await place();
  expect(resistor).toMatchObject({ deviceId: "chip-resistor", footprintId: expected.id });
  expect(app.getProject().document.footprints[resistor.footprintId]?.pads).toEqual(expected.pads);
});

test("a compact dock can arm a named part", async () => {
  await view.resize(680, 520);
  try {
    await search("TP4057");
    await view.click(".part-card", { timeout: 1200 });
    expect(await text(".hint.placement")).toContain("TP4057");
  } finally {
    await view.resize(1280, 900);
  }
});

test("placing a device rejects incompatible embedded lands without overwriting them", async () => {
  const footprint = generateDeviceFootprint("toppwr-tp4057-42-sot236");
  footprint.pads.pop();
  const result = app.applyPatch({
    baseRevision: app.getProject().document.revision,
    ops: [{ op: "upsert-footprint", footprint }],
  });
  expect(result.ok).toBe(true);
  await view.navigate(server.url.href);
  await open("Parts");
  await search("TP4057");
  await view.click(".part-card");
  await view.click('[aria-label="PCB viewport"]');
  await flushDrop();
  expect(await text("[role=alert]")).toContain("embedded lands");
  const { document } = app.getProject();
  expect(document.components).toHaveLength(0);
  expect(document.footprints[footprint.id]?.pads).toEqual(footprint.pads);
});

test("the wizard reuses an identical generic parametric footprint without minting a UUID", async () => {
  await view.evaluate(
    '[...document.querySelectorAll(".sheet button")].find(b=>b.innerText.includes("Wizard")).click()',
  );
  await view.evaluate(
    'document.querySelector(".sheet label input[type=search]").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet label input[type=search]", { timeout: 1000 });
  await view.type("SOIC");
  await view.evaluate(
    '[...document.querySelectorAll(".results button")].find(b=>b.innerText==="SOIC").click()',
  );
  await view.evaluate(
    'document.querySelector(".sheet button.primary").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet button.primary", { timeout: 1500 });
  await view.evaluate("window.flush()");
  await open("Parts");
  await view.evaluate(
    '[...document.querySelectorAll(".sheet button")].find(b=>b.innerText.includes("Wizard")).click()',
  );
  await view.evaluate(
    'document.querySelector(".sheet label input[type=search]").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet label input[type=search]", { timeout: 1000 });
  await view.type("SOIC");
  await view.evaluate(
    '[...document.querySelectorAll(".results button")].find(b=>b.innerText==="SOIC").click()',
  );
  await view.evaluate(
    'document.querySelector(".sheet button.primary").scrollIntoView({block:"center"})',
  );
  await view.click(".sheet button.primary", { timeout: 1500 });
  await view.evaluate("window.flush()");

  const { document } = app.getProject();
  const expectedId = generateFootprint("soic").id;
  expect(document.components).toHaveLength(2);
  expect(document.components.map((c) => c.footprintId)).toEqual([expectedId, expectedId]);
  expect(Object.keys(document.footprints)).toEqual([expectedId]);
});

async function selectVariant(label: string, value: string) {
  await view.evaluate(`(() => {
    const field = [...document.querySelectorAll(".part-options label")].find(l => l.firstChild.textContent==="${label}").querySelector("select");
    field.value = "${value}";
    field.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
}

test("Cancel keeps the edited JST XH pin count and orientation for the next placement", async () => {
  await search("JST XH");
  const card = '.part[aria-label="JST XH 2.50 mm"] .part-card';
  await view.evaluate(`document.querySelector('${card}').scrollIntoView({block:"center"})`);
  await view.click(card, { timeout: 1500 });
  await open("Parts");
  await selectVariant("pins", "4");
  await selectVariant("style", "right-angle");
  expect(await text(".part-card[aria-pressed=true]")).toContain("4P");
  await view.click(".part-card[aria-pressed=true]");
  expect(await text(".hint.placement")).toBe("");
  expect(await text(card)).toContain("4P");
  await view.click(card);
  const expected = generateFootprint("jst-xh", { pins: "4", style: "right-angle" });
  expect(await place()).toMatchObject({ footprintId: expected.id });
});

test("editing an armed 0805 resistor to 0603 keeps the card, ghost and placed package together", async () => {
  await search("0805 resistor");
  await view.click(".part-card");
  await open("Parts");
  await search("0805 resistor");
  expect(await text(".part-card[aria-pressed=true]")).toContain("0805");
  await selectVariant("size", "0603");
  expect(await text(".hint.placement")).toContain("0603");
  expect(await text(".part-card[aria-pressed=true]")).toContain("0603");
  await open("Close Parts");
  expect(await place()).toMatchObject({
    ref: "R1",
    footprintId: generateDeviceFootprint("chip-resistor", { size: "0603" }).id,
  });
});

test("clearing a pin count leaves the armed header available while typing a new count", async () => {
  await search("header");
  await view.click(".part-card");
  await open("Parts");
  const count = '.part[aria-label="Pin / socket header"] input[max="40"]';
  await view.evaluate(`document.querySelector('${count}').select()`);
  await view.press("Backspace");
  expect(await text(".part-card[aria-pressed=true]")).toContain("4P");
  await view.evaluate("document.activeElement.blur()");
  expect(await view.evaluate(`document.querySelector('${count}').value`)).toBe("4");
  await view.evaluate(`document.querySelector('${count}').select()`);
  await view.type("12");
  expect(await text(".part-card[aria-pressed=true]")).toContain("12P");
  await open("Close Parts");
  expect(await place()).toMatchObject({
    ref: "J1",
    footprintId: generateFootprint("header", { pinsPerRow: 12 }).id,
  });
});

async function editSpec(label: string, value: string) {
  const found = await view.evaluate(`(() => {
    const field = [...document.querySelectorAll(".specs label")].find(l=>l.textContent === "${label}")?.querySelector("input");
    field?.focus();
    field?.select();
    return !!field;
  })()`);
  expect(found, label).toBe(true);
  await typeSpec(value);
}

async function typeSpec(value: string) {
  await view.type(value);
  expect(await view.evaluate("document.activeElement.value")).toBe(value);
  await view.evaluate("document.activeElement.blur()");
  await view.evaluate("window.flush()");
  await waitForLayout();
}

test("Specs keeps the Value selection made while opening from Marks", async () => {
  await search("0805 resistor");
  await view.click(".part-card");
  const part = await place();
  await view.evaluate(`new Promise(resolve => {
    const marks = document.querySelector(".marks");
    marks.addEventListener("toggle", () => resolve(), { once: true });
    marks.querySelector("summary").click();
  })`);
  const initialFocus = await view.evaluate(`new Promise(resolve => {
    const specs = document.querySelector(".specs");
    specs.querySelector("summary").click();
    const field = [...specs.querySelectorAll("label")].find(l => l.textContent === "Value").control;
    field.focus();
    field.select();
    const label = document.activeElement.closest("label")?.textContent;
    specs.addEventListener("toggle", () => resolve(label), { once: true });
  })`);
  expect(initialFocus).toBe("Value");
  expect(await view.evaluate('document.querySelector(".marks").open')).toBe(false);
  expect(await view.evaluate('document.activeElement.closest("label")?.textContent')).toBe("Value");
  await typeSpec("4.7k");
  expect(app.getProject().document.components[0]).toMatchObject({ x: part.x, value: "4.7k" });
});

test("Specs edits reference and value on the selected part through undo, redo and reopen", async () => {
  await search("0805 resistor");
  await view.click(".part-card");
  await place();
  await view.click(".specs summary");
  await editSpec("Ref", "R47");
  await editSpec("Value", "10k 1%");
  expect(await text(".context .badge")).toBe("R47 · 10k 1%");
  await open("Undo");
  expect(await text(".context .badge")).toBe("R47 · resistor");
  await open("Redo");
  await view.evaluate("window.flush()");
  const { document } = await reopen("Editable");
  expect(document.components[0]).toMatchObject({
    ref: "R47",
    value: "10k 1%",
    deviceId: "chip-resistor",
  });
});

test("Specs rejects a different order code but accepts a description on a fixed device", async () => {
  await search("SN74HC595DR");
  await view.click(".part-card");
  await place();
  await view.click(".specs summary");
  await editSpec("Value", "SN74HC164DR");
  expect(await text("[role=alert]")).toContain("SN74HC164DR");
  expect(app.getProject().document.components[0]?.value).toBe("SN74HC595DR");
  await editSpec("Value", "LED driver");
  expect(app.getProject().document.components[0]).toMatchObject({
    value: "LED driver",
    sourcing: { mpn: "SN74HC595DR" },
  });
});

async function openStalePins(readOnly = false) {
  const fp = generateFootprint("chip", { size: "0603" });
  fp.pads[0]!.pinNumbers = ["1", "alias"];
  const doc = createBoardBuilder()
    .roundedOutline(40, 30, 0)
    .net("GND")
    .net("SIG")
    .net("OTHER")
    .apply({ op: "upsert-footprint", footprint: fp })
    .place("R1", "1k", fp.id, {
      x: 10,
      y: 10,
      locked: !readOnly,
      pinNets: { 1: "GND", alias: "GND", 2: "SIG", A: "OTHER", K: "GND" },
    })
    .place("R2", "2k", fp.id, { x: 20, y: 10, pinNets: { 2: "OTHER" } })
    .build();
  const dir = join(root, readOnly ? "ReadOnly" : "Stale");
  saveNewProject(dir, doc);
  if (readOnly) {
    writeFileSync(join(dir, "board.pancb.json"), JSON.stringify({ ...doc, schemaVersion: 99 }));
  }
  app.openProject(dir);
  await view.navigate(server.url.href);
  await open("Items");
  await view.evaluate(`document.querySelector('[title^="Focus R1 ·"]').click()`);
  await open("Close Items");
  await view.click(".specs summary");
  return doc.components.map((part) => part.pinNets);
}

test("Specs disables stale pin repair on read-only boards", async () => {
  await openStalePins(true);
  expect(app.getProject().readOnly).toBeTrue();
  expect(await text(".specs")).toContain("Clear stale pins");
  expect(
    await view.evaluate('document.querySelector(".specs button").matches(":disabled")'),
  ).toBeTrue();
});

test("Specs clears only stale pins after unlock and undo restores the fabrication block", async () => {
  const original = await openStalePins();
  expect(app.getProject().document.components.map((part) => part.pinNets)).toEqual(original);
  await expect(app.exportFab({ target: "generic" })).rejects.toThrow("DRC blocked");
  expect(await text(".specs")).toContain("Clear stale pins");
  expect(
    await view.evaluate('document.querySelector(".specs button").matches(":disabled")'),
  ).toBeTrue();
  await view.evaluate(
    '[...document.querySelectorAll(".context button")].find(b=>b.textContent.includes("Lock")).click()',
  );
  await flushDrop();
  await view.click(".specs button", { timeout: 1500 });
  await flushDrop();
  expect(await text(".specs")).not.toContain("Clear stale pins");
  expect(app.getProject().document.components.map((part) => part.pinNets)).toEqual([
    { 1: "GND", alias: "GND", 2: "SIG" },
    { 2: "OTHER" },
  ]);
  expect((await app.exportFab({ target: "generic" })).drcErrors).toBe(0);
  await open("Undo");
  await flushDrop();
  expect(app.getProject().document.components.map((part) => part.pinNets)).toEqual(original);
  await expect(app.exportFab({ target: "generic" })).rejects.toThrow("DRC blocked");
});

test("Specs repairs conflicting saved sourcing without losing the LCSC selection", async () => {
  await search("SN74HC595DR");
  await view.click(".part-card");
  await place();
  const doc = structuredClone(app.getProject().document);
  const part = doc.components[0]!;
  part.sourcing = { ...part.sourcing, mpn: "SN74HC164DR", lcsc: "C123" };
  part.value = "LED driver";
  const dir = join(root, "Repair");
  saveNewProject(dir, doc);
  app.openProject(dir);
  await view.navigate(server.url.href);
  await open("Items");
  await view.evaluate(`document.querySelector('[title^="Focus U1 ·"]').click()`);
  await open("Close Items");
  await view.click(".specs summary");
  expect(await text(".specs")).toContain("Restore SN74HC595DR");
  await view.click(".specs button");
  await view.evaluate("window.flush()");
  expect(app.getProject().document.components[0]).toMatchObject({
    value: "LED driver",
    sourcing: { mpn: "SN74HC595DR", lcsc: "C123" },
  });
});

test("Specs keeps the previous reference when the new one collides", async () => {
  await placeVariant("74hc595 soic16", "SN74HC595DR", 470);
  await open("Parts");
  await placeVariant("sn74hc595d soic16", "SN74HC595D", 650);
  await view.click(".specs summary");
  await editSpec("Ref", "u1");
  expect(await text("[role=alert]")).toContain("Reference collision");
  expect(app.getProject().document.components.map((c) => c.ref)).toEqual(["U1", "U2"]);
});
