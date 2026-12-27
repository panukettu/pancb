import { expect, test } from "bun:test";

import { runDrc } from "../src/shared/drc/index.ts";
import { buildFabPackage, parseGerber } from "../src/shared/export/index.ts";
import { parseSExpr, type SExpr } from "../src/shared/footprints/index.ts";
import {
  createEmptyBoard,
  createStarterTemplate,
  localToBoard,
  pointInPolygon,
  polygonArea,
} from "../src/shared/model/index.ts";
import type { ComponentInstance } from "../src/types.ts";

function children(node: SExpr[], tag: string) {
  return node.filter((part): part is SExpr[] => Array.isArray(part) && part[0] === tag);
}

function child(node: SExpr[], tag: string) {
  return children(node, tag)[0]!;
}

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
