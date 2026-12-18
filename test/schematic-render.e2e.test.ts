import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import type { Circuit, SheetPart, SheetPin } from "../src/mainview/schematic/types.ts";

const gnd = { id: "n0", name: "GND", netClass: "power" };
const power = { id: "n1", name: "3V3", netClass: "power" };
const signal = { id: "n2", name: "SDA", netClass: "default" };
const nets = [gnd, power, signal];

function picoPin(i: number): SheetPin {
  const net = [3, 8, 13, 18, 23, 28, 38].includes(i) ? gnd : undefined;
  if (i === 36) {
    return { number: "36", name: "3V3_OUT", net: power, routing: "Connected" };
  }
  return { number: String(i), name: net?.name ?? `GP${i}`, net };
}

function grid(ref: string, rows: number, rowNets: typeof nets = []): SheetPart {
  const pins = Array.from({ length: rows * 17 }, (_, i) => {
    const row = Math.floor(i / 17);
    return { number: String.fromCharCode(65 + row) + ((i % 17) + 1), net: rowNets[row] };
  });
  return { id: ref, ref, value: `Proto-${ref}-17x${rows}`, pins, symbol: "grid" };
}

function connector(ref: string): SheetPart {
  return {
    id: `part-${ref}`,
    ref,
    value: "JST-SH 4P",
    symbol: "connector",
    change: "added",
    pins: [
      { number: "1", net: gnd, routing: "Unrouted" },
      { number: "2", net: power, routing: "Unrouted" },
      { number: "3" },
      { number: "4" },
    ],
  };
}

const socket: SheetPart = {
  ref: "J1",
  id: "socket",
  symbol: "block",
  value: "Pico-2W",
  pins: Array.from({ length: 40 }, (_, i) => picoPin(i + 1)),
};
const base: Circuit = {
  parts: [socket, grid("P1", 4, [power, signal]), grid("P2", 2), grid("P3", 1, [gnd])],
  nets,
  unroutedCount: 0,
};
const review: Circuit = {
  ...base,
  parts: [...base.parts, connector("J2"), connector("J3")],
  unroutedCount: 4,
};

const harness = `
  import {createRoot} from "react-dom/client";
  import {flushSync} from "react-dom";
  import {Schematic} from "./src/mainview/schematic/Schematic.tsx";
  const root = createRoot(document.querySelector("#root"));
  window.props = {active: true, selection: {componentIds: []}, onSelect: selection => render({selection})};
  window.render = patch => {
    Object.assign(props, patch);
    flushSync(() => root.render(<Schematic {...props}/>));
  };
  render({circuit: ${JSON.stringify(review)}});
`;

let server: Bun.Server<undefined>;
let view: Bun.WebView;

beforeAll(async () => {
  const bundle = await Bun.build({
    entrypoints: ["fixture.tsx"],
    files: { "fixture.tsx": harness },
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(
        `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/index.css">
        <div id="root"></div><script src="/fixture.js"></script>`,
        { headers: { "content-type": "text/html" } },
      ),
      "/index.css": new Response(Bun.file("src/mainview/index.css")),
      "/fixture.js": new Response(bundle.outputs[0], {
        headers: { "content-type": "text/javascript" },
      }),
    },
  });
  view = new Bun.WebView({ width: 1024, height: 720 });
});

afterAll(async () => {
  view?.close();
  await server?.stop(true);
});

async function frame() {
  await view.evaluate(
    "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
  );
}

beforeEach(async () => {
  await view.navigate(server.url.href);
  await frame();
});

async function read(selector: string, property = "textContent") {
  return view.evaluate(`document.querySelector('${selector}')?.${property}`);
}

async function show(circuit: Circuit) {
  await view.evaluate(`render({circuit: ${JSON.stringify(circuit)}})`);
  await frame();
}

async function select(selector: string) {
  await view.click(selector, { timeout: 1000 });
  await frame();
  return view.evaluate("props.selection");
}

async function search(term: string) {
  await view.click('input[aria-label="Search schematic"]');
  await view.type(term);
  await view.evaluate(
    'document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))',
  );
  await frame();
}

const j2 = '[data-ref="J2"]';
const j1 = '[data-ref="J1"]';

test("Pico review shows power, numbered free pins and physical routing separately", async () => {
  expect(await read('[aria-label="Schematic sheet"]')).toContain("Pico-2W");
  expect(await read(j1)).toContain("3V3_OUT");
  expect(await read(j2)).toContain("Added");
  expect(await read(j2 + ' [data-pin="3"]', 'getAttribute("aria-label")')).toContain("Unassigned");
  expect(await read('[data-net-id="n0"]')).toContain("GND");
  expect(await read('[data-net-id="n1"]')).toContain("3V3");
  expect(await read('[aria-label="PCB routing"]')).toContain("4 unrouted");
  expect(await select(j2)).toEqual({ componentIds: ["part-J2"] });
  expect(await select(j2 + ' [data-pin="2"]')).toEqual({
    componentIds: ["part-J2"],
    padNumber: "2",
    netId: "n1",
  });
  expect(await read('[aria-label="PCB routing"]')).toContain("Unrouted");
  expect(await select(j2 + ' [data-pin="3"]')).toEqual({
    componentIds: ["part-J2"],
    padNumber: "3",
  });
  expect(await select('[data-net-id="n0"]')).toEqual({ componentIds: [], netId: "n0" });
  expect(await read('[data-ref="J3"] [data-pin="1"]', 'getAttribute("aria-pressed")')).toBe("true");
});

test("board selection reveals a hidden grid pin and the group can be collapsed", async () => {
  const gridPin = '[data-ref="P1"] [data-pin="D17"]';
  expect(await read(gridPin)).toBeUndefined();
  await view.evaluate('render({selection: {componentIds:["P1"], padNumber:"D17"}})');
  await frame();
  expect(await read(gridPin, 'getAttribute("aria-pressed")')).toBe("true");
  await select('[aria-label="Collapse P1"]');
  expect(await read(gridPin)).toBeUndefined();
  await select('[aria-label="Expand P1"]');
  expect(await read(gridPin)).toContain("D17");
});

test("review keeps unchanged symbols in place and identifies removed and reassigned connections", async () => {
  await show(base);
  const position = await read('[data-ref="P1"]', 'getAttribute("transform")');
  const pins = socket.pins.slice(3);
  const changed: SheetPart = {
    ...socket,
    change: "modified",
    pins: [
      { number: "1", net: signal, previousNet: null },
      { number: "2", net: gnd, previousNet: power },
      { number: "3", net: gnd, previousNet: { ...gnd, id: "g1" } },
      ...pins,
    ],
  };
  await show({
    ...review,
    parts: [
      changed,
      ...base.parts.slice(1, 3),
      { ...grid("P3", 1, [gnd]), change: "removed" },
      connector("J2"),
    ],
  });
  expect(position).toBeTruthy();
  expect(await read('[data-ref="P1"]', 'getAttribute("transform")')).toBe(position);
  expect(await read('[data-ref="P3"]')).toContain("Removed");
  expect(await read(j1 + ' [data-pin="3"]', 'getAttribute("aria-label")')).toContain(
    "GND (g1 → n0)",
  );
  expect(await read('[data-net-id="n0"][aria-label*="g1"]')).toContain("g1 → n0");
  expect(await read(j1 + ' [data-pin="2"]', 'getAttribute("aria-label")')).toContain("3V3 → GND");
  expect(await read(j1 + ' [data-pin="1"]', 'getAttribute("aria-label")')).toContain(
    "Unassigned → SDA",
  );
});

test("compact search locates parts and nets, zoom persists through view switches and fit restores the sheet", async () => {
  await view.evaluate('document.querySelector("#root").style.width = "250px"');
  await frame();
  expect(Number(await read("#root", "scrollWidth"))).toBe(250);
  const width = "getBoundingClientRect().width";
  const fit = Number(await read(j2, width));
  await search("j2");
  expect(await view.evaluate("props.selection")).toEqual({ componentIds: ["part-J2"] });
  expect(Number(await read(j2, width))).toBeGreaterThan(fit);
  expect(
    await view.evaluate(`[...document.querySelectorAll('[data-net-id="n0"]')].some((el)=>{
    const rect = el.getBoundingClientRect();
    const pin = document.querySelector('[data-ref="J2"] [data-pin="1"]').getBoundingClientRect();
    return rect.left >= pin.right && rect.right<=250 && Math.abs(rect.y-pin.y)<3;
  })`),
  ).toBe(true);
  await search("gnd");
  expect(await view.evaluate("props.selection")).toEqual({ componentIds: [], netId: "n0" });
  const before = Number(await read(j2, width));
  await select('[aria-label="Zoom in"]');
  await view.evaluate("render({active:false})");
  await frame();
  await view.evaluate("render({active:true})");
  await frame();
  expect(Number(await read(j2, width))).toBeGreaterThan(before);
  await select('[aria-label="Fit schematic"]');
  expect(Number(await read(j2, width))).toBeCloseTo(fit);
});

test("empty sheet remains navigable", async () => {
  await show({ parts: [], nets: [], unroutedCount: 0 });
  expect(await read('[aria-label="Schematic sheet"]')).toContain("No components");
  await select('[aria-label="Fit schematic"]');
  await show(base);
  expect(await read(j1)).toContain("Pico-2W");
});

test("search reveals a net hidden inside a collapsed bank", async () => {
  const net = { id: "hidden", name: "ROW4", netClass: "default" };
  const bank = grid("P5", 4, [power, gnd, signal, net]);
  await show({ parts: [bank], nets: [...nets, net], unroutedCount: 0 });
  await view.click("input");
  await view.type("row4");
  await frame();
  await select("button:has(b)");
  expect(await read('[data-pin="D1"]', 'getAttribute("aria-pressed")')).toBe("true");
  expect(await read('[data-net-id="hidden"]')).toContain("ROW4");
});

test("discrete symbols and a numbered block share selectable logical nets", async () => {
  const examples: Pick<SheetPart, "symbol" | "ref" | "value">[] = [
    { symbol: "resistor", ref: "R1", value: "10k" },
    { symbol: "inductor", ref: "L1", value: "4µ7" },
    { symbol: "capacitor", ref: "C1", value: "100n" },
    { symbol: "switch", ref: "SW1", value: "Key" },
    { symbol: "diode", ref: "D1", value: "Schottky" },
    { symbol: "led", ref: "D2", value: "Green" },
    { symbol: "block", ref: "X1", value: "Unknown" },
  ];
  const parts: SheetPart[] = examples.map(({ ref, value, symbol }) => ({
    id: ref,
    ref,
    value,
    symbol,
    pins: [
      { number: "1", net: gnd },
      { number: "2", net: signal },
    ],
  }));
  await show({ parts, nets, unroutedCount: 0 });
  expect(await select('[data-ref="C1"]')).toEqual({ componentIds: ["C1"] });
  await select('[data-net-id="n2"]');
  expect(await read('[data-ref="X1"] [data-pin="2"]', 'getAttribute("aria-pressed")')).toBe("true");
  expect(
    await view.evaluate("document.querySelectorAll('[data-pin=\"2\"][aria-pressed=true]').length"),
  ).toBe(parts.length);
});

test("drag on the paper pans without changing selection, wheel zoom is anchored", async () => {
  await select(j2);
  const x = "getBoundingClientRect().x";
  const start = Number(await read(j1, x));
  const width = Number(await read(j1, "getBoundingClientRect().width"));
  await view.evaluate(`(() => {
    const paper = document.querySelector("svg");
    for (const [type,clientX] of [["pointerdown",60],["pointermove",104],["pointerup",104]]) {
      paper.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX,clientY:100,buttons:1}));
    }
  })()`);
  await frame();
  expect(Number(await read(j1, x))).toBeCloseTo(start + 44);
  await view.evaluate(`(() => {
    const {x,y} = document.querySelector('[data-ref="J1"]').getBoundingClientRect();
    document.querySelector("svg").dispatchEvent(new WheelEvent("wheel",{deltaY:-90,clientX:x,clientY:y}));
  })()`);
  await frame();
  expect(Number(await read(j1, x))).toBeCloseTo(start + 44, 0);
  expect(Number(await read(j1, "getBoundingClientRect().width"))).toBeGreaterThan(width);
  expect(await view.evaluate("props.selection")).toEqual({ componentIds: ["part-J2"] });
});

test("opposing verified connector names leave a clear center for selecting the symbol", async () => {
  const pins = socket.pins.map((pin) => ({ ...pin, name: "GPIO_BANK_SELECT" }));
  await show({
    ...review,
    parts: [{ ...socket, symbol: "connector", pins }, ...review.parts.slice(1)],
  });
  await view.evaluate('document.querySelector("#root").className = "studio"');
  await view.evaluate('document.querySelector("#root").dataset.theme = "dark"');
  await frame();
  const right = Number(
    await read(j1 + ' [data-pin="1"] text:last-child', "getBoundingClientRect().right"),
  );
  const left = Number(
    await read(j1 + ' [data-pin="40"] text:last-child', "getBoundingClientRect().left"),
  );
  expect(left - right).toBeGreaterThan(6);
  expect(await select(j1)).toEqual({ componentIds: ["socket"] });
});
