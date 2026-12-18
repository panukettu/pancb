import assert from "node:assert/strict";
import { resolve } from "node:path";

async function run(command: string[]) {
  const child = Bun.spawn(command, {
    env: { ...process.env, PANCB_APP_CHECK: "0", PANCB_RELEASE_VIEW: "1" },
    stdout: "inherit",
    stderr: "inherit",
  });
  assert.equal(await child.exited, 0, `${command.join(" ")} failed`);
}

await run(["hutch", "run", "fmt:check"]);
await run(["hutch", "run", "lint"]);
await run(["bun", "test"]);
await run(["hutch", "run", "release"]);

const bundle = resolve(`build/stable-macos-${process.arch}/pancb.app`);
assert.ok(await Bun.file(`${bundle}/Contents/MacOS/launcher`).exists(), "Missing macOS launcher");
process.stdout.write(`${bundle}\n`);
const artifacts = new Bun.Glob(`artifacts/{stable-,}macos-${process.arch}-*`);
for await (const artifact of artifacts.scan()) {
  process.stdout.write(`${resolve(artifact)}\n`);
}
