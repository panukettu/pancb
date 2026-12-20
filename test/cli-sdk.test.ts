import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { startCliServer } from "../src/bun/cli-server.ts";
import { inspectBoard, patchBoard, runCli } from "../src/cli/pancb.ts";
import { runDrc } from "../src/shared/drc/index.ts";
import { inspectFabZip } from "../src/shared/export/index.ts";
import { createDialReferenceBoard } from "../src/shared/model/index.ts";
import type { BoardOp } from "../src/types.ts";

const repo = resolve(import.meta.dir, "..");
const root = mkdtempSync(join(tmpdir(), "pancb-cli-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function cli(argv: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    cwd: options.cwd ?? root,
    env: options.env ?? {},
  });
  return { code, out, err, json: () => JSON.parse(out) };
}

function writeOps(name: string, baseRevision: number, ops: unknown[]) {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify({ baseRevision, ops }));
  return path;
}

function pngSize(path: string) {
  const bytes = readFileSync(path);
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function dialCenter(selected: { id: string; geometry?: { cx: number; cy: number } }[]) {
  const scale = selected.find((item) => item.id === "scale");
  return { x: scale?.geometry?.cx, y: scale?.geometry?.cy };
}

const moveEncoder: BoardOp[] = [
  { op: "update-component", id: "SW_ENC1", patch: { x: 21 } },
  { op: "add-mounting-hole", hole: { id: "H3", x: 32, y: 4, drillMm: 2.2, plated: false } },
];

describe("headless dial project", () => {
  const project = join(root, "dial");

  test("init scaffolds a project and inspect/check/drc describe it", async () => {
    expect((await cli(["init", "dial", "--template", "dial", "--name", "CLI Dial"])).code).toBe(0);
    for (const entry of [
      "board.pancb.json",
      "AGENTS.md",
      "footprints",
      "assets",
      "models",
      "scripts",
      "exports",
    ]) {
      expect(existsSync(join(project, entry))).toBe(true);
    }
    const inspect = await cli(["inspect", "dial", "--json"]);
    const summary = inspect.json();
    expect(summary).toMatchObject({
      revision: 0,
      meta: { name: "CLI Dial" },
      board: { widthMm: 64, heightMm: 40 },
    });
    expect(summary.components).toHaveLength(7);
    expect(summary.airwires).toHaveLength(summary.unroutedCount);
    expect(summary.unroutedCount).toBeGreaterThan(0);
    expect(summary.art).toContainEqual(
      expect.objectContaining({ id: "scale", kind: "radial-ticks", anchorComponentId: "SW_ENC1" }),
    );
    expect((await cli(["inspect", "dial"])).out).toStartWith("CLI Dial rev 0");

    const check = await cli(["check", "dial"]);
    expect(check.code).toBe(1);
    expect(check.json()).toMatchObject({
      ok: false,
      schemaVersion: 1,
      readOnly: false,
      drcErrors: summary.drc.errors,
    });
    const drc = await cli(["drc", "dial"]);
    expect(drc.code).toBe(1);
    expect(drc.json()).toMatchObject({ profileId: "jlcpcb-2l-std", errors: summary.drc.errors });
  });

  test("patch commits atomically and rejects stale, invalid and read-only patches", async () => {
    const ops = writeOps("move.json", 0, moveEncoder);
    const applied = await cli(["patch", ops, "dial"]);
    expect(applied.code).toBe(0);
    expect(applied.json()).toMatchObject({ ok: true, revision: 1, appliedOps: 2 });
    expect(applied.json().drcErrors).toBeGreaterThan(0);
    const selected = (
      await cli(["inspect", "dial", "--json", "--selection", "SW_ENC1,scale,H3"])
    ).json().selected;
    expect(selected).toHaveLength(3);
    expect(dialCenter(selected)).toEqual({ x: 21, y: 20 });

    const stale = await cli(["patch", ops, "dial"]);
    expect(stale.code).toBe(1);
    expect(stale.json()).toMatchObject({ ok: false, code: "stale-revision" });
    const invalid = await cli(["patch", writeOps("bad.json", 1, [{ op: "explode" }]), "dial"]);
    expect(invalid.code).toBe(1);
    expect(invalid.json()).toMatchObject({ ok: false, code: "validation" });
    expect((await cli(["inspect", "dial", "--json"])).json().revision).toBe(1);

    expect((await cli(["init", "future"])).code).toBe(0);
    const board = join(root, "future", "board.pancb.json");
    writeFileSync(
      board,
      JSON.stringify({ ...JSON.parse(readFileSync(board, "utf8")), schemaVersion: 99 }),
    );
    const readOnly = await cli(["patch", writeOps("noop.json", 0, []), "future"]);
    expect(readOnly.code).toBe(1);
    expect(readOnly.json()).toMatchObject({ ok: false, code: "read-only" });
  });

  test("render writes one PNG per requested view", async () => {
    const result = await cli([
      "render",
      "dial",
      "--top",
      "--3d",
      "--width",
      "320",
      "--height",
      "200",
      "--png",
      "shots/board.png",
    ]);
    expect(result.code).toBe(0);
    const files = [join(root, "shots", "board-top.png"), join(root, "shots", "board-3d.png")];
    expect(result.json().files.map((f: { path: string }) => f.path)).toEqual(files);
    for (const file of files) {
      expect(pngSize(file)).toEqual({ width: 320, height: 200 });
    }
    expect((await cli(["render", "dial", "--bottom", "--png", "shots/bottom.png"])).code).toBe(0);
    expect(pngSize(join(root, "shots", "bottom.png")).width).toBeGreaterThan(0);
  });

  test("export step writes an enclosure-fit AP214 assembly that round-trips", async () => {
    const result = await cli([
      "export",
      "step",
      "dial",
      "--mode",
      "enclosure-fit",
      "--cutout-tools",
    ]);
    expect(result.code).toBe(0);
    const report = result.json();
    expect(report).toMatchObject({
      mode: "enclosure-fit",
      roundtripOk: true,
      path: join(realpathSync(project), "exports", "cli-dial.step"),
    });
    const text = readFileSync(report.path, "utf8");
    expect(text).toContain("AUTOMOTIVE_DESIGN");
    expect(text).toContain("Cutout_Tools");
  }, 120_000);

  test("export jlc is DRC-gated and writes a self-inspectable fab zip", async () => {
    const blocked = await cli(["export", "jlc", "dial"]);
    expect(blocked.code).toBe(1);
    expect(blocked.err).toContain("DRC blocked export");

    const result = await cli([
      "export",
      "jlc",
      "dial",
      "--allow-drc-override",
      "--out",
      "fab/dial.zip",
    ]);
    expect(result.code).toBe(0);
    expect(result.json()).toMatchObject({
      target: "jlcpcb",
      zipPath: join(root, "fab", "dial.zip"),
    });
    expect(result.json().warnings[0]).toContain("DRC override");
    const inspection = inspectFabZip(new Uint8Array(readFileSync(join(root, "fab", "dial.zip"))));
    const names = Object.keys(inspection.layers);
    expect(names.some((name) => name.endsWith(".GKO"))).toBe(true);
    expect(names.some((name) => name.endsWith(".GTL"))).toBe(true);
    expect(inspection.padCount).toBeGreaterThan(0);
    expect(Object.keys(inspection.drills)).toHaveLength(2);

    const dsn = await cli(["export", "dsn", "dial"]);
    expect(dsn.code).toBe(0);
    expect(readFileSync(dsn.json().path, "utf8")).toStartWith("(pcb");
  });
});

describe("board scripts", () => {
  test("switch-matrix example generates a wired key, diode and LED matrix", async () => {
    expect((await cli(["init", "keys"])).code).toBe(0);
    const result = await cli(["script", "scripts/examples/switch-matrix.ts", join(root, "keys")], {
      cwd: repo,
    });
    expect(result.code).toBe(0);
    expect(result.json()).toMatchObject({ ok: true, revision: 1, components: 49 });
    const summary = (await cli(["inspect", "keys", "--json"])).json();
    expect(summary.meta.name).toBe("Macro Pad 4x4");
    expect(summary.board).toMatchObject({ widthMm: 92, heightMm: 92, mountingHoles: 4 });
    const sw16 = summary.components.find((c: { ref: string }) => c.ref === "SW16");
    expect(sw16.x).toBeCloseTo(14 + 3 * 19.05, 6);
    expect(sw16.y).toBeCloseTo(78 - 3 * 19.05, 6);
    const led = summary.components.find((c: { ref: string }) => c.ref === "LED1");
    expect(led.side).toBe("bottom");
    const col0 = summary.nets.find((n: { name: string }) => n.name === "COL0");
    expect(col0.pins).toEqual(["SW1.1", "SW5.1", "SW9.1", "SW13.1", "J1.5"]);
    expect(summary.unroutedCount).toBeGreaterThan(0);
  });

  test("radial-dial example links a 41-tick scale that follows its encoder", async () => {
    expect((await cli(["init", "knob"])).code).toBe(0);
    const result = await cli(["script", "scripts/examples/radial-dial.ts", join(root, "knob")], {
      cwd: repo,
    });
    expect(result.code).toBe(0);
    const selected = (await cli(["inspect", "knob", "--json", "--selection", "ENC1-dial"])).json()
      .selected;
    expect(selected[0]).toMatchObject({
      anchorComponentId: "ENC1",
      geometry: { kind: "radial-ticks", count: 41, cx: 30, cy: 32 },
    });
    const summary = (await cli(["inspect", "knob", "--json"])).json();
    const leds = summary.components.filter((c: { ref: string }) => c.ref.startsWith("LED"));
    expect(leds).toHaveLength(11);
    for (const led of leds) {
      expect(Math.hypot(led.x - 30, led.y - 32)).toBeCloseTo(17.5, 6);
    }
    const move = writeOps("knob.json", 1, [
      { op: "update-component", id: "ENC1", patch: { x: 28, y: 30 } },
    ]);
    expect((await cli(["patch", move, "knob"])).code).toBe(0);
    const moved = (await cli(["inspect", "knob", "--json", "--selection", "ENC1-dial"])).json()
      .selected;
    expect(moved[0].geometry).toMatchObject({ cx: 28, cy: 30 });
  });

  test("a failing script leaves the board untouched", async () => {
    expect((await cli(["init", "broken"])).code).toBe(0);
    const file = join(root, "duplicate.ts");
    writeFileSync(
      file,
      `export function build(sdk) {
        const fp = { familyId: "chip", params: { size: "0603" } };
        sdk.place("R1", "10k", fp, { x: 10, y: 10 }).place("R1", "10k", fp, { x: 20, y: 10 });
      }`,
    );
    const result = await cli(["script", file, "broken"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Duplicate ID R1");
    expect((await cli(["inspect", "broken", "--json"])).json()).toMatchObject({
      revision: 0,
      components: [],
    });
  });
});

test("live app socket serves inspect and patch without touching disk", async () => {
  const socket = join(root, "app.sock");
  let doc = createDialReferenceBoard();
  const server = await startCliServer(socket, (request) => {
    if (request.command === "patch") {
      const { report, document } = patchBoard(doc, request.patch);
      doc = document;
      return report;
    }
    return request.command === "drc" ? runDrc(doc) : inspectBoard(doc);
  });
  try {
    const inspect = await cli(["inspect", "--socket", socket]);
    expect(inspect.json()).toMatchObject({ revision: 0, meta: { name: "Dial Board" } });
    const ops = writeOps("live.json", 0, moveEncoder);
    const applied = await cli(["patch", ops, "--socket", socket]);
    expect(applied.code).toBe(0);
    expect(applied.json()).toMatchObject({ ok: true, revision: 1, appliedOps: 2 });
    const stale = await cli(["patch", ops, "--socket", socket]);
    expect(stale.code).toBe(1);
    expect(stale.json()).toMatchObject({ ok: false, code: "stale-revision" });
    const viaEnv = await cli(["inspect"], { env: { PANCB_SOCKET: socket } });
    expect(viaEnv.json().revision).toBe(1);
    expect(doc.components.find((c) => c.id === "SW_ENC1")?.x).toBe(21);
  } finally {
    await server.close();
  }
});
