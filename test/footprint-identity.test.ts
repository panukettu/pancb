import { describe, expect, test } from "bun:test";

import { createDesignDraftManager } from "../src/bun/design-draft.ts";
import { createPcbTools } from "../src/bun/pcb-tools.ts";
import { embedFootprintOps } from "../src/mainview/device-placement.ts";
import { createStudioStore } from "../src/mainview/store.ts";
import { placePartOps } from "../src/mainview/studio/actions.ts";
import { proposalSchema, resolveProposal } from "../src/pan/parts.ts";
import {
  generateDeviceFootprint,
  generateFootprint,
  padBox,
} from "../src/shared/footprints/index.ts";
import {
  assembleFootprint,
  footprintId,
  lineGraphic,
  twoTerminalPads,
} from "../src/shared/footprints/ipc7351.ts";
import {
  applyBoardPatch,
  createEmptyBoard,
  createStarterTemplate,
  parseBoardDocument,
  rectContour,
  serializeBoardDocument,
} from "../src/shared/model/index.ts";
import { moduleSocket } from "../src/shared/model/templates-socket.ts";
import type { BoardDocument, EmbeddedFootprint } from "../src/types.ts";

function padSpanX(fp: EmbeddedFootprint): number {
  const xs = fp.pads.map((pad) => pad.x);
  return Math.max(...xs) - Math.min(...xs);
}

function signalPadWidth(fp: EmbeddedFootprint): number {
  const pad = fp.pads.find((candidate) => candidate.number === "1");
  if (!pad) {
    throw new Error(`missing pin 1 on ${fp.id}`);
  }
  return Math.min(pad.widthMm, pad.heightMm);
}

function draftSetup(document: BoardDocument = createEmptyBoard()) {
  const drafts = createDesignDraftManager();
  const project = {
    document,
    projectDir: "/tmp/footprint-identity-test",
    dirty: false,
    readOnly: false,
  };
  drafts.beginDraft({ project, sessionId: "session", turnId: "turn-1" });
  return { drafts, project, tools: createPcbTools(drafts) };
}

async function callTool(
  tools: ReturnType<typeof createPcbTools>,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await tools.call(name, args);
  const block = result.content[0];
  if (result.isError || !block || block.type !== "text") {
    throw new Error(`${name} failed: ${JSON.stringify(result)}`);
  }
  return JSON.parse(block.text);
}

function makeBoard(): BoardDocument {
  const empty = createEmptyBoard();
  const resized = applyBoardPatch(empty, {
    baseRevision: empty.revision,
    ops: [{ op: "set-outline", outline: rectContour(0, 0, 120, 80) }],
  });
  if (!resized.ok) {
    throw new Error(resized.error);
  }
  return resized.document;
}

describe("footprint identity", () => {
  test("distinct physical variants with identical names produce distinct deterministic IDs", () => {
    const soicNarrow = generateFootprint("soic", { spanMin: 5.8, spanMax: 6.2 });
    const soicWide = generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 });
    expect(soicNarrow.name).toBe(soicWide.name);
    expect(soicNarrow.id).not.toBe(soicWide.id);
    expect(padSpanX(soicWide)).toBeGreaterThan(padSpanX(soicNarrow));

    const axialPlain = generateFootprint("axial", { polarized: false, leadDiameter: 0.6 });
    const axialPolar = generateFootprint("axial", { polarized: true, leadDiameter: 0.6 });
    const axialThick = generateFootprint("axial", { polarized: false, leadDiameter: 1.0 });
    expect(axialPlain.name).toBe(axialPolar.name);
    expect(axialPlain.name).toBe(axialThick.name);
    expect(new Set([axialPlain.id, axialPolar.id, axialThick.id]).size).toBe(3);
    expect(axialPlain.pads[0]?.shape).toBe("circle");
    expect(axialPolar.pads[0]?.shape).toBe("rect");
    expect(axialThick.pads[0]?.drillMm).toBeGreaterThan(axialPlain.pads[0]!.drillMm!);

    const qfnNarrow = generateFootprint("qfn", {
      terminalWidthMin: 0.18,
      terminalWidthMax: 0.24,
    });
    const qfnWide = generateFootprint("qfn", {
      terminalWidthMin: 0.28,
      terminalWidthMax: 0.36,
    });
    expect(qfnNarrow.name).toBe(qfnWide.name);
    expect(qfnNarrow.id).not.toBe(qfnWide.id);
    expect(signalPadWidth(qfnWide)).toBeGreaterThan(signalPadWidth(qfnNarrow));
  });

  test("assembleFootprint differentiates graphics, polarity marks, and orientation on shared names", () => {
    const base = {
      name: "CUSTOM_DIODE_2P_N",
      family: "diode",
      packageKey: "sod-123",
      mount: "smd" as const,
      density: "N" as const,
      pads: twoTerminalPads({ length: 1, width: 0.8, rowSpan: 3.4 }),
      body: { size: { w: 2.7, h: 1.6 }, height: 1.2, color: "#1d1d1b" },
      courtyardExcess: 0.25,
    };
    const plain = assembleFootprint({ ...base, pin1Mark: false });
    const marked = assembleFootprint({ ...base, pin1Mark: true });
    const cathodeBar = assembleFootprint({
      ...base,
      pin1Mark: false,
      graphics: [lineGraphic("F.SilkS", { x: -1, y: -0.9 }, { x: -1, y: 0.9 })],
    });
    const rotated = assembleFootprint({ ...base, pin1Mark: false, packageKey: "custom-zero" });

    expect(plain.jlcpcbRotationOffsetDeg).toBe(180);
    expect(rotated.jlcpcbRotationOffsetDeg).toBe(0);
    expect(new Set([plain.id, marked.id, cathodeBar.id, rotated.id]).size).toBe(4);
    expect(assembleFootprint({ ...base, pin1Mark: true }).id).toBe(marked.id);
  });

  test("identical footprints reuse stable deterministic IDs across aliases and devices", () => {
    expect(generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 }).id).toBe(
      generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 }).id,
    );
    expect(generateFootprint("jst", { series: "SH", pins: 4 }).id).toBe(
      generateFootprint("jst-sh", { pins: "4" }).id,
    );
    expect(generateDeviceFootprint("chip-resistor", { size: "0603" }).id).toBe(
      generateDeviceFootprint("chip-capacitor", { size: "0603" }).id,
    );
    expect(generateDeviceFootprint("chip-resistor", { size: "0603" }).id).toBe(
      generateFootprint("chip", { size: "0603" }).id,
    );
    expect(generateDeviceFootprint("gct-usb4125-gf-a").id).toBe(
      generateDeviceFootprint("gct-usb4125-gf-a-0190").id,
    );
  });

  test("UI store placement, undo/redo, and serialization keep colliding variants distinct and deduplicate repeats", () => {
    const store = createStudioStore({
      document: makeBoard(),
      projectDir: null,
      dirty: false,
      readOnly: false,
    });
    const soicNarrow = generateFootprint("soic", { spanMin: 5.8, spanMax: 6.2 });
    const soicWide = generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 });
    const axialPlain = generateFootprint("axial", { polarized: false, leadDiameter: 0.6 });
    const axialPolar = generateFootprint("axial", { polarized: true, leadDiameter: 0.6 });
    const axialThick = generateFootprint("axial", { polarized: false, leadDiameter: 1.0 });
    const qfnNarrow = generateFootprint("qfn", {
      terminalWidthMin: 0.18,
      terminalWidthMax: 0.24,
    });
    const qfnWide = generateFootprint("qfn", {
      terminalWidthMin: 0.28,
      terminalWidthMax: 0.36,
    });

    const placements: [EmbeddedFootprint, "ICs" | "Passives", { x: number; y: number }][] = [
      [soicNarrow, "ICs", { x: 15, y: 20 }],
      [soicWide, "ICs", { x: 35, y: 20 }],
      [axialPlain, "Passives", { x: 60, y: 20 }],
      [axialPolar, "Passives", { x: 85, y: 20 }],
      [axialThick, "Passives", { x: 105, y: 20 }],
      [qfnNarrow, "ICs", { x: 25, y: 55 }],
      [qfnWide, "ICs", { x: 55, y: 55 }],
    ];
    for (const [fp, category, at] of placements) {
      expect(store.edit(placePartOps(store.doc, fp, category, "top", at))).toBe(true);
    }

    const repeatOps = placePartOps(
      store.doc,
      generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 }),
      "ICs",
      "top",
      { x: 85, y: 55 },
    );
    expect(repeatOps.map((op) => op.op)).toEqual(["add-component"]);
    expect(store.edit(repeatOps)).toBe(true);

    expect(Object.keys(store.doc.footprints)).toHaveLength(7);
    expect(store.doc.components).toHaveLength(8);
    expect(store.doc.components[1]!.footprintId).toBe(store.doc.components[7]!.footprintId);

    store.undo();
    expect(store.doc.components).toHaveLength(7);
    store.redo();
    expect(store.doc.components).toHaveLength(8);

    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(store.doc)));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.readOnly) {
      throw new Error("expected writable reopened board");
    }
    const reopened = parsed.document;
    expect(Object.keys(reopened.footprints)).toHaveLength(7);
    const [uNarrow, uWide, rPlain, rPolar, rThick, qNarrow, qWide] = reopened.components;
    expect(padSpanX(reopened.footprints[uWide!.footprintId]!)).toBeGreaterThan(
      padSpanX(reopened.footprints[uNarrow!.footprintId]!),
    );
    expect(reopened.footprints[rPolar!.footprintId]!.pads[0]?.shape).toBe("rect");
    expect(reopened.footprints[rPlain!.footprintId]!.pads[0]?.shape).toBe("circle");
    expect(reopened.footprints[rThick!.footprintId]!.pads[0]!.drillMm!).toBeGreaterThan(
      reopened.footprints[rPlain!.footprintId]!.pads[0]!.drillMm!,
    );
    expect(signalPadWidth(reopened.footprints[qWide!.footprintId]!)).toBeGreaterThan(
      signalPadWidth(reopened.footprints[qNarrow!.footprintId]!),
    );
  });

  test("MCP inspect_part, place_components, and reopen preserve distinct variants and reuse identical IDs", async () => {
    const { tools, drafts, project } = draftSetup(makeBoard());
    const narrowInfo = await callTool(tools, "inspect_part", {
      partId: "soic",
      params: { spanMin: 5.8, spanMax: 6.2 },
    });
    const wideInfo = await callTool(tools, "inspect_part", {
      partId: "soic",
      params: { spanMin: 7.0, spanMax: 7.4 },
    });
    expect(narrowInfo.name).toBe(wideInfo.name);
    expect(narrowInfo.footprintId).not.toBe(wideInfo.footprintId);

    const board = await callTool(tools, "inspect_board", {});
    const placed = await callTool(tools, "place_components", {
      draftId: board.draftId,
      version: board.version,
      components: [
        { partId: "soic", params: { spanMin: 5.8, spanMax: 6.2 }, at: { x: 15, y: 20 } },
        { partId: "soic", params: { spanMin: 7.0, spanMax: 7.4 }, at: { x: 35, y: 20 } },
        { partId: "axial", params: { polarized: false, leadDiameter: 0.6 }, at: { x: 60, y: 20 } },
        { partId: "axial", params: { polarized: true, leadDiameter: 0.6 }, at: { x: 85, y: 20 } },
        { partId: "axial", params: { polarized: false, leadDiameter: 1.0 }, at: { x: 105, y: 20 } },
        {
          partId: "qfn",
          params: { terminalWidthMin: 0.18, terminalWidthMax: 0.24 },
          at: { x: 25, y: 55 },
        },
        {
          partId: "qfn",
          params: { terminalWidthMin: 0.28, terminalWidthMax: 0.36 },
          at: { x: 55, y: 55 },
        },
      ],
    });
    const placedIds = placed.components.map((c: { footprintId: string }) => c.footprintId);
    expect(new Set(placedIds).size).toBe(7);

    const serialized = serializeBoardDocument(drafts.getSnapshot()!.document);
    const reopened = parseBoardDocument(JSON.parse(serialized));
    expect(reopened).toMatchObject({ ok: true, readOnly: false });
    if (!reopened.ok || reopened.readOnly) {
      throw new Error("expected writable reopened board");
    }

    drafts.discard(placed.draftId);
    drafts.beginDraft({
      project: { ...project, document: reopened.document },
      sessionId: "session",
      turnId: "turn-2",
    });
    const afterReopen = await callTool(tools, "inspect_board", {});
    const repeat = await callTool(tools, "place_components", {
      draftId: afterReopen.draftId,
      version: afterReopen.version,
      components: [
        { partId: "soic", params: { spanMin: 7.0, spanMax: 7.4 }, at: { x: 85, y: 55 } },
      ],
    });
    expect(repeat.components[0].footprintId).toBe(wideInfo.footprintId);
    expect(Object.keys(drafts.getSnapshot()!.document.footprints)).toHaveLength(7);
  });

  test("Pan proposals emit separate upserts for colliding variants and one upsert for identical repeats", () => {
    const doc = makeBoard();
    const request = proposalSchema.parse({
      baseRevision: doc.revision,
      ops: [
        {
          op: "place-part",
          familyId: "soic",
          params: { spanMin: 5.8, spanMax: 6.2 },
          at: { x: 20, y: 20 },
        },
        {
          op: "place-part",
          familyId: "soic",
          params: { spanMin: 7.0, spanMax: 7.4 },
          at: { x: 45, y: 20 },
        },
        {
          op: "place-part",
          familyId: "soic",
          params: { spanMin: 7.0, spanMax: 7.4 },
          at: { x: 70, y: 20 },
        },
      ],
    });
    const patch = resolveProposal(doc, request);
    expect(patch.ops.filter((op) => op.op === "upsert-footprint")).toHaveLength(2);
    const applied = applyBoardPatch(doc, patch);
    expect(applied.ok).toBe(true);
    if (!applied.ok) {
      throw new Error(applied.error);
    }
    const [u1, u2, u3] = applied.document.components;
    expect(u1!.footprintId).not.toBe(u2!.footprintId);
    expect(u2!.footprintId).toBe(u3!.footprintId);
  });

  test("legacy saved boards with unhashed footprint IDs remain valid and coexist with new placements", () => {
    const legacyFp = {
      ...generateFootprint("soic", { spanMin: 5.8, spanMax: 6.2 }),
      id: "soic-8-3.9x4.91mm-p1.27mm-n",
    };
    const board = makeBoard();
    const seeded = applyBoardPatch(board, {
      baseRevision: board.revision,
      ops: [
        { op: "upsert-footprint", footprint: legacyFp },
        {
          op: "add-component",
          component: {
            id: "legacy-u1",
            ref: "U1",
            value: "LEGACY",
            footprintId: legacyFp.id,
            x: 20,
            y: 20,
            rotDeg: 0,
            side: "top",
            mount: "smd",
            locked: false,
            dnp: false,
            pinNets: {},
          },
        },
      ],
    });
    if (!seeded.ok) {
      throw new Error(seeded.error);
    }
    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(seeded.document)));
    expect(parsed).toMatchObject({ ok: true, readOnly: false });
    if (!parsed.ok || parsed.readOnly) {
      throw new Error("expected writable reopened legacy board");
    }
    const wide = generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 });
    const updated = applyBoardPatch(parsed.document, {
      baseRevision: parsed.document.revision,
      ops: placePartOps(parsed.document, wide, "ICs", "top", { x: 45, y: 20 }),
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) {
      throw new Error(updated.error);
    }
    expect(updated.document.footprints[legacyFp.id]).toEqual(legacyFp);
    expect(updated.document.footprints[wide.id]).toEqual(wide);
    const legacySpan = padBox(updated.document.footprints[legacyFp.id]!.pads[4]!).maxX;
    const wideSpan = padBox(updated.document.footprints[wide.id]!.pads[4]!).maxX;
    expect(wideSpan).toBeGreaterThan(legacySpan);
  });

  test("post-assembly model and graphic changes determine final footprint IDs", () => {
    const postAssembly = [
      generateFootprint("usb-c", { pins: "16", mount: "hybrid", profile: "standard" }),
      generateFootprint("usb-c", { pins: "16", mount: "hybrid", profile: "vertical-90deg" }),
      generateFootprint("gct-usb4125"),
      generateFootprint("micro-usb", { mount: "smd", profile: "standard" }),
      moduleSocket({
        name: "Pico-2W",
        pins: 20,
        spacing: 17.78,
        width: 21,
        length: 51,
        style: "pico",
      }),
    ];
    for (const fp of postAssembly) {
      expect(fp.id, fp.name).toBe(footprintId(fp));
    }

    for (const templateId of ["pico-proto", "half-breadboard-usbc", "rpi-nano-proto"] as const) {
      const doc = createStarterTemplate(templateId);
      for (const fp of Object.values(doc.footprints)) {
        if (fp.family !== "protoboard" && fp.provenance?.source === "parametric") {
          expect(fp.id, `${templateId} ${fp.name}`).toBe(footprintId(fp));
        }
      }
    }
  });

  test("Parts wizard reuses identical parametric footprints and protects edited or custom copies", () => {
    const store = createStudioStore({
      document: makeBoard(),
      projectDir: null,
      dirty: false,
      readOnly: false,
    });
    const narrow = generateFootprint("soic", { spanMin: 5.8, spanMax: 6.2 });
    const wide = generateFootprint("soic", { spanMin: 7.0, spanMax: 7.4 });

    const first = embedFootprintOps(store.doc, narrow, "top", true);
    expect(first.map((op) => op.op)).toEqual(["upsert-footprint", "add-component"]);
    expect(store.edit(first)).toBe(true);

    const parsed = parseBoardDocument(JSON.parse(serializeBoardDocument(store.doc)));
    if (!parsed.ok || parsed.readOnly) {
      throw new Error("expected reopened board");
    }
    const repeat = embedFootprintOps(parsed.document, narrow, "top", true);
    expect(repeat.map((op) => op.op)).toEqual(["add-component"]);
    expect(repeat[0]?.op === "add-component" && repeat[0].component.footprintId).toBe(narrow.id);

    const variant = embedFootprintOps(store.doc, wide, "top", true);
    expect(variant.map((op) => op.op)).toEqual(["upsert-footprint", "add-component"]);
    expect(store.edit(variant)).toBe(true);
    expect(Object.keys(store.doc.footprints).toSorted()).toEqual([narrow.id, wide.id].toSorted());

    const editedCopy = {
      ...narrow,
      pads: narrow.pads.map((pad, i) => (i === 0 ? { ...pad, widthMm: pad.widthMm + 0.5 } : pad)),
    };
    const inlineOps = embedFootprintOps(store.doc, editedCopy, "top", false);
    expect(inlineOps.map((op) => op.op)).toEqual(["upsert-footprint", "add-component"]);
    const insertedId =
      inlineOps[0]?.op === "upsert-footprint" ? inlineOps[0].footprint.id : undefined;
    expect(insertedId).not.toBe(narrow.id);
    expect(store.edit(inlineOps)).toBe(true);
    expect(store.doc.footprints[narrow.id]).toEqual(narrow);

    const tamperedBoard = structuredClone(store.doc);
    tamperedBoard.footprints[narrow.id] = editedCopy;
    const protectedOps = embedFootprintOps(tamperedBoard, narrow, "top", true);
    expect(protectedOps.map((op) => op.op)).toEqual(["upsert-footprint", "add-component"]);
    const protectedId =
      protectedOps[0]?.op === "upsert-footprint" ? protectedOps[0].footprint.id : undefined;
    expect(protectedId).not.toBe(narrow.id);
    const applied = applyBoardPatch(tamperedBoard, {
      baseRevision: tamperedBoard.revision,
      ops: protectedOps,
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) {
      throw new Error(applied.error);
    }
    expect(applied.document.footprints[narrow.id]).toEqual(editedCopy);
  });
});
