import { expect, test } from "bun:test";

import { runDrc } from "../src/shared/drc/index.ts";
import { buildFabPackage, parseGerber } from "../src/shared/export/index.ts";
import { importKicadMod, parseSExpr, type SExpr } from "../src/shared/footprints/index.ts";
import {
  createComponent,
  createEmptyBoard,
  createStarterTemplate,
  localToBoard,
  pointInPolygon,
  polygonArea,
} from "../src/shared/model/index.ts";
import type { BoardDocument, ComponentInstance } from "../src/types.ts";

function children(node: SExpr[], tag: string) {
  return node.filter((part): part is SExpr[] => Array.isArray(part) && part[0] === tag);
}

function child(node: SExpr[], tag: string) {
  return children(node, tag)[0]!;
}

function importedStencil(primitive: string, margin: number, copper = false) {
  const layers = copper ? '"F.Cu" "F.Paste"' : '"F.Paste"';
  const result = importKicadMod(`(footprint Window
    (pad "" smd custom (at 0 0) (size 0.1 0.1) (layers ${layers})
      (solder_paste_margin ${margin}) (options (anchor circle))
      (primitives (gr_poly ${primitive}))))`);
  if (!result.ok) throw new Error(result.unsupportedPrimitives.join());
  const doc = createEmptyBoard("Window");
  const { footprint } = result;
  doc.footprints[footprint.id] = footprint;
  doc.components.push(createComponent(doc, footprint, { prefix: "W", at: { x: 10, y: 10 } }));
  const { files } = buildFabPackage(doc, {
    target: "generic",
    drcErrors: 0,
    includeKicadPcb: true,
  });
  const film = parseGerber(new TextDecoder().decode(files["Window.GTP"]));
  const pcb = parseSExpr(new TextDecoder().decode(files["Window.kicad_pcb"]));
  const fp = child(pcb, "footprint");
  const gerber = film.regions.flatMap((r) => r.contours);
  if (copper) {
    expect(Number(child(child(fp, "pad"), "solder_paste_margin")[1])).toBe(margin);
    return [gerber];
  }
  expect(children(fp, "pad")).toHaveLength(0);
  const polygons = children(fp, "fp_poly").map((poly) =>
    children(child(poly, "pts"), "xy").map((point) => boardPoint(fp, point)),
  );
  return [polygons, gerber];
}

test("an unfilled 2 mm KiCad paste square retains its 0.2 mm stroke and open center", () => {
  const ring = "(pts (xy 0 -1) (xy 2 -1) (xy 2 1) (xy 0 1)) (width 0.2) (fill no)";
  for (const film of importedStencil(ring, 0)) {
    for (const x of [9.89, 9.91, 10.09, 10.11, 11, 11.91, 12.11]) {
      const covered = film.some((poly) => pointInPolygon({ x, y: 10 }, poly));
      expect(covered).toBe(Math.abs(x - 10) < 0.1 || Math.abs(x - 12) < 0.1);
    }
    expect(film.map(polygonArea).reduce((a, b) => a + b, 0)).toBeCloseTo(1.59, 2);
  }
});

test("KiCad paste margin closes a narrow gap only on a copper pad and keeps its void", () => {
  const window = `(pts (xy -0.5 -2) (xy 3 -2) (xy 3 -0.1) (xy 2 -0.1)
    (xy 2 -1) (xy 0.5 -1) (xy 0.5 1) (xy 2 1) (xy 2 0.1) (xy 3 0.1)
    (xy 3 2) (xy -0.5 2)) (width 0) (fill yes)`;
  for (const copper of [false, true]) {
    for (const film of importedStencil(window, 0.15, copper)) {
      expect(film.some((poly) => pointInPolygon({ x: 11, y: 10 }, poly))).toBe(false);
      expect(film.some((poly) => pointInPolygon({ x: 12.5, y: 10 }, poly))).toBe(copper);
      expect(film.some((poly) => pointInPolygon({ x: 12.5, y: 11 }, poly))).toBe(true);
    }
  }
});

function micBoard(side: ComponentInstance["side"], rotDeg: number) {
  const template = createStarterTemplate("voice-mic-amp");
  const mic = template.components.find((c) => c.ref === "MK1")!;
  const doc = createEmptyBoard("Mic");
  doc.footprints[mic.footprintId] = template.footprints[mic.footprintId]!;
  doc.components.push({ ...mic, side, rotDeg, pinNets: {} });
  return doc;
}

function exportMic(side: ComponentInstance["side"], rotDeg: number) {
  const doc = micBoard(side, rotDeg);
  const { files } = buildFabPackage(doc, {
    target: "generic",
    drcErrors: runDrc(doc).errors,
    includeKicadPcb: true,
  });
  const decoder = new TextDecoder();
  const board = parseSExpr(decoder.decode(files["Mic.kicad_pcb"]));
  const paste = side === "top" ? "Mic.GTP" : "Mic.GBP";
  return { fp: child(board, "footprint"), gerber: parseGerber(decoder.decode(files[paste])) };
}

test.each([
  ["top", "GTS", 0.05],
  ["bottom", "GBP", -0.05],
] as const)("the %s %s film offsets both rims of an INMP441 annulus", (side, ext, margin) => {
  const doc = micBoard(side, 37);
  const mic = doc.components[0]!;
  const fp = doc.footprints[mic.footprintId]!;
  const ring = fp.pads.find((pad) => pad.number === "5")!;
  doc.footprints[fp.id] = {
    ...fp,
    pads: [
      {
        ...ring,
        layers: ["F.Cu", "F.Mask", "F.Paste"],
        maskExpandMm: margin,
        pasteMarginMm: margin,
      },
    ],
    graphics: [],
  };
  const { files } = buildFabPackage(doc, { target: "generic", drcErrors: 0 });
  const film = parseGerber(new TextDecoder().decode(files[`Mic.${ext}`]));
  const center = localToBoard({ x: -1.29, y: 0 }, mic);
  const contours = film.regions.flatMap((r) => r.contours);
  const inner = 0.48 - margin;
  const outer = 0.78 + margin;
  for (const r of [0, inner - 0.01, inner + 0.01, outer - 0.01, outer + 0.01]) {
    const probe = { x: center.x + r, y: center.y };
    expect(contours.some((path) => pointInPolygon(probe, path))).toBe(r > inner && r < outer);
  }
  expect(contours).toHaveLength(1);
  expect(polygonArea(contours[0]!)).toBeCloseTo(Math.PI * (outer ** 2 - inner ** 2), 2);
});

function boardPoint(fp: SExpr[], point: SExpr[]) {
  const [, x, y, angle] = child(fp, "at");
  // KiCad stores back-side points already mirrored in the footprint.
  return localToBoard(
    { x: Number(point[1]), y: -Number(point[2]) },
    { x: Number(x), y: -Number(y), rotDeg: Number(angle), side: "top" },
  );
}

test.each([
  ["top", 90, "F.Paste"],
  ["bottom", 37, "B.Paste"],
] as const)(
  "KiCad %s INMP441 at %i degrees preserves both Gerber ring apertures",
  (side, angle, layer) => {
    const { fp, gerber } = exportMic(side, angle);
    const polygons = children(fp, "fp_poly");
    expect(polygons).toHaveLength(2);
    const paths = gerber.regions.flatMap((r) => r.contours);
    expect(paths).toHaveLength(2);
    for (const [i, poly] of polygons.entries()) {
      expect(child(poly, "layer")[1]).toBe(layer);
      expect(child(poly, "fill")[1]).toBe("solid");
      expect(Number(child(child(poly, "stroke"), "width")[1])).toBe(0);
      const points = children(child(poly, "pts"), "xy");
      const path = paths[i]!.slice(0, -1);
      expect(points).toHaveLength(path.length);
      for (const [j, point] of points.entries()) {
        const { x, y } = boardPoint(fp, point);
        const errorMm = Math.hypot(x - path[j]!.x, y - path[j]!.y);
        expect(errorMm).toBeLessThan(0.000002);
      }
    }
  },
);

test("KiCad INMP441 pad margins match the eight Gerber flashes and leave pad 5 paste-free", () => {
  const { fp, gerber } = exportMic("bottom", 0);
  const pads = children(fp, "pad").filter((p) => child(p, "layers").includes("B.Paste"));
  expect(pads.map((p) => p[1])).toEqual(["1", "2", "3", "4", "6", "7", "8", "9"]);
  expect(gerber.flashes).toHaveLength(8);
  for (const [i, pad] of pads.entries()) {
    const margin = Number(child(pad, "solder_paste_margin")?.[1]);
    expect(margin).toBe(-0.025);
    const flash = gerber.flashes[i]!;
    expect(boardPoint(fp, child(pad, "at"))).toEqual({ x: flash.x, y: flash.y });
    const [w, h] = gerber.apertures[flash.aperture]!.parameters;
    const size = child(pad, "size");
    expect(Number(size[1]) + 2 * margin).toBeCloseTo(w!, 6);
    expect(Number(size[2]) + 2 * margin).toBeCloseTo(h!, 6);
  }
});

function exportLegend(doc: BoardDocument, side: "F" | "B") {
  const { files } = buildFabPackage(doc, {
    target: "generic",
    drcErrors: runDrc(doc, { autoClipSilk: false }).errors,
    includeKicadPcb: true,
  });
  const decoder = new TextDecoder();
  const pcb = Object.keys(files).find((name) => name.endsWith(".kicad_pcb"))!;
  const silk = pcb.replace(/\.kicad_pcb$/, side === "F" ? ".GTO" : ".GBO");
  return {
    board: parseSExpr(decoder.decode(files[pcb])),
    film: parseGerber(decoder.decode(files[silk])),
  };
}

test("KiCad hub has one visible legend with the supply warning and signs beside each rail", () => {
  const { board } = exportLegend(createStarterTemplate("power-hub-xt30"), "F");
  const labels = children(board, "gr_text").map((item) => {
    expect(child(item, "layer")[1]).toBe("F.SilkS");
    const [, x, y, angle] = child(item, "at");
    return [item[1], Number(x), -Number(y), Number(angle)];
  });
  expect(labels).toContainEqual(["5V DC ONLY", 11, 30, 0]);
  expect(labels).toContainEqual(["XT30 DUAL-RAIL POWER HUB", 32, 39.2, 0]);
  expect(labels).toContainEqual(["J1", 11, 14.5, 0]);
  expect(labels).toContainEqual(["J2  5V SW", 54, 33.5, 0]);
  expect(labels).toContainEqual(["J3  3V3", 54, 19.5, 0]);
  expect(labels).toContainEqual(["J4", 34, 1.7, 0]);
  for (const [rail, y] of [
    ["VIN", 19.5],
    ["GND", 24.5],
    ["VSW", 27.73],
    ["GND", 30.27],
    ["3V3", 13.73],
    ["GND", 16.27],
  ] as const) {
    const input = y === 19.5 || y === 24.5;
    expect(labels).toContainEqual([rail, input ? 4.4 : 46.5, y, 0]);
    expect(labels).toContainEqual([rail === "GND" ? "-" : "+", input ? 6.9 : 49.5, y, 0]);
  }
  for (const [i, rail] of ["VSW", "3V3", "GND", "GND"].entries()) {
    const x = 30.25 + 2.5 * i;
    expect(labels).toContainEqual([rail, x, 13.2, 90]);
    expect(labels).toContainEqual([rail === "GND" ? "-" : "+", x, 10.5, 0]);
  }
  expect(labels).toHaveLength(26);
  const refs = children(board, "footprint")
    .flatMap((fp) => children(fp, "property"))
    .filter((p) => p[1] === "Reference");
  expect(refs.map((ref) => ref[2])).toContain("J1");
  for (const ref of refs) {
    expect(child(ref, "hide")).toEqual(["hide", "yes"]);
  }
});

function checkKey(doc: BoardDocument, side: "F" | "B") {
  const { board, film } = exportLegend(doc, side);
  const fp = children(board, "footprint").find((item) => item[1] === "Amass_XT30UPB-M_Vertical")!;
  const polygons = children(fp, "fp_poly");
  expect(polygons).toHaveLength(1);
  const key = polygons[0]!;
  expect(child(key, "layer")[1]).toBe(`${side}.SilkS`);
  expect(child(key, "fill")[1]).toBe("none");
  const vertices = children(child(key, "pts"), "xy").map((p) => boardPoint(fp, p));
  expect(vertices).toHaveLength(6);
  expect(vertices).toEqual(film.draws.map((line) => line.start));
  const width = Number(child(child(key, "stroke"), "width")[1]);
  expect(film.apertures[film.draws[0]!.aperture]!.parameters).toEqual([width]);
  const dot = child(fp, "fp_circle");
  expect(child(dot, "layer")[1]).toBe(`${side}.SilkS`);
  expect(child(dot, "fill")[1]).toBe("solid");
  const center = boardPoint(fp, child(dot, "center"));
  const end = boardPoint(fp, child(dot, "end"));
  const flash = film.flashes.find((p) => p.x === center.x && p.y === center.y)!;
  const diameter = 2 * Math.hypot(center.x - end.x, center.y - end.y);
  expect(diameter).toBeCloseTo(film.apertures[flash.aperture]!.parameters[0]!, 6);
  return board;
}

test("KiCad hub J1 key and dot coincide with the native top Gerber", () => {
  checkKey(createStarterTemplate("power-hub-xt30"), "F");
});

test("KiCad flips the key and mirrors offset, rotated legend text on the back", () => {
  const hub = createStarterTemplate("power-hub-xt30");
  const j1 = hub.components.find((c) => c.ref === "J1")!;
  const doc = createEmptyBoard("Reverse");
  doc.footprints[j1.footprintId] = hub.footprints[j1.footprintId]!;
  doc.components.push({ ...j1, side: "bottom", x: 20, y: 20, pinNets: {} });
  doc.art.push({
    id: "label",
    side: "bottom",
    finishRecipe: "silkscreen",
    anchorComponentId: j1.id,
    anchorOffset: { x: 1, y: 2 },
    geometry: { kind: "text", text: "VIN", x: -2, y: 5, fontSizeMm: 1, rotDeg: 30 },
  });
  const board = checkKey(doc, "B");
  const label = child(board, "gr_text");
  expect(label[1]).toBe("VIN");
  expect(child(label, "layer")[1]).toBe("B.SilkS");
  expect(child(label, "at").slice(1).map(Number)).toEqual([13, -21, 60]);
  expect(child(child(label, "effects"), "justify")).toEqual(["justify", "mirror"]);
  const fields = children(child(board, "footprint"), "property");
  for (const field of fields) {
    expect(child(field, "effects")).toContainEqual(["justify", "mirror"]);
  }
});
