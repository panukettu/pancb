import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { createAppController } from "../src/bun/app-controller.ts";
import { NetlistPanel } from "../src/mainview/panels/NetlistPanel.tsx";
import { studio } from "../src/mainview/store.ts";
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

async function place() {
  await view.click('[aria-label="PCB viewport"]');
  await view.evaluate("window.flush()");
  const part = app.getProject().document.components.at(-1);
  if (!part) {
    throw new Error(await text(".studio"));
  }
  return part;
}

test.each([
  ["TO-92", "TO-92_Vertical"],
  ["DIP-8", "DIP-8_"],
  ["SOIC-14", "SOIC-14_"],
  ["DIP16", "DIP-16_"],
  ["transistor TO 92", "TO-92_Vertical"],
  ["sot23-6", "SOT-23-6_"],
  ["1206 reverse", "LED_1206_Reverse"],
  ["0603", "CHIP_0603"],
  ["1206", "CHIP_1206"],
  ["SOT-23-6", "SOT-23-6_"],
])("Parts places the generic %s preset", async (query, name) => {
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
  await view.click(x, 450);
  await view.evaluate("window.flush()");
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
  expect(await text("[role=alert]")).toContain("embedded lands");
  await view.evaluate("window.flush()");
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
