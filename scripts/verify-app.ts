import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const stamp = String(Date.now());
const output = resolve(`reports/app-check-${stamp}`);
const app = join(output, "pancb-check.app");
const env = {
  ...process.env,
  PANCB_APP_CHECK: "1",
  PANCB_CHECK_ID: stamp,
  PANCB_CHECK_OUTPUT: output,
};

async function build(cwd: string) {
  const child = Bun.spawn(["hutch", "electrobun", "build", "--env=dev"], {
    cwd,
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  assert.equal(await child.exited, 0, "Electrobun dev build failed");
  const source = join(cwd, `build/dev-macos-${process.arch}/pancb-check-dev.app`);
  await cp(source, app, { recursive: true });
}

async function writeProbe(view: string) {
  await mkdir(view);
  await Bun.write(
    join(view, "index.html"),
    '<!doctype html><script type="module" src="index.js"></script>',
  );
  await Bun.write(join(view, "index.css"), "");
  await Bun.write(
    join(view, "index.tsx"),
    `
      import { Electroview } from "electrobun/view";
      const rpc = Electroview.defineRPC({ handlers: { requests: { prepareClose: async () => {
        const { document } = await rpc.request.getProject();
        return document.meta.name === "Dial Board";
      } } } });
      new Electroview({ rpc });
    `,
  );
}

async function buildNativeOnly() {
  process.stderr.write("No src/mainview directory. Checking the native shell only.\n");
  const root = await mkdtemp(join(tmpdir(), "pancb-check-"));
  try {
    for (const file of [
      "assets",
      "node_modules",
      "package.json",
      "tsconfig.json",
      "electrobun.config.ts",
      "hutch.config.ts",
      "hutch.lock",
    ]) {
      await symlink(resolve(file), join(root, file));
    }
    await cp(".hutch/devkit", join(root, ".hutch/devkit"), { recursive: true });
    await cp("src", join(root, "src"), { recursive: true });
    await writeProbe(join(root, "src/mainview"));
    await build(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function launch() {
  const launcher = Bun.spawn([join(app, "Contents/MacOS/launcher")], {
    env,
    stdout: Bun.file(join(output, "app.log")),
    stderr: Bun.file(join(output, "errors.log")),
  });
  const timeout = setTimeout(() => {
    process.stderr.write(`App check timed out. Inspect ${output}\n`);
    launcher.kill("SIGKILL");
  }, 60_000);
  try {
    assert.equal(await launcher.exited, 0, `Launcher failed. Inspect ${output}`);
  } finally {
    clearTimeout(timeout);
  }
  const result = await Bun.file(join(output, "result.json")).json();
  assert.equal(result.error, undefined);
  assert.equal(result.ok, true);
  process.stdout.write(`${JSON.stringify({ output, ...result }, null, 2)}\n`);
}

await mkdir(output, { recursive: true });
if (existsSync("src/mainview")) {
  await build(process.cwd());
} else {
  await buildNativeOnly();
}
await launch();
