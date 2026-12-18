import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("desktop New, Save, dirty close and Open use the right panel and preserve edits", () => {
  const root = mkdtempSync(join(tmpdir(), "pancb-save-"));
  try {
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "save-desktop.ts")], {
      env: { ...process.env, PANCB_APP_CHECK: "1", PANCB_CHECK_OUTPUT: root },
      timeout: 8000,
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
