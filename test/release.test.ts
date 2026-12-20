import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { cutAndPush, preflight } from "../scripts/release.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]) {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  const run = Bun.spawnSync(["git", "-C", cwd, ...identity, ...args], { stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

async function releaseRepo(version: string) {
  const root = mkdtempSync(path.join(tmpdir(), "pancb-release-"));
  roots.push(root);
  const origin = path.join(root, "origin.git");
  const repo = path.join(root, "repo");
  git(root, "init", "--bare", "-q", "-b", "main", origin);
  git(root, "init", "-q", "-b", "main", repo);
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@t");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "remote", "add", "origin", origin);
  await Bun.write(
    path.join(repo, "package.json"),
    `${JSON.stringify({ name: "pancb", version }, null, 2)}\n`,
  );
  git(repo, "add", "package.json");
  git(repo, "commit", "-qm", "init");
  git(repo, "push", "-q", "-u", "origin", "main");
  return { root, origin, repo };
}

test("a release bumps past the newest tag and pushes main and its tag together", async () => {
  const { origin, repo } = await releaseRepo("0.1.0");
  expect(await preflight(repo, "minor")).toMatchObject({ errors: [], next: "0.2.0" });
  git(repo, "tag", "v0.1.9");
  git(repo, "tag", "v0.1.10");
  git(repo, "branch", "pan/main/claude/side");
  git(repo, "checkout", "-q", "pan/main/claude/side");
  git(repo, "commit", "-q", "--allow-empty", "-m", "side work");
  git(repo, "checkout", "-q", "main");

  const check = await preflight(repo, "patch");
  expect(check).toMatchObject({ errors: [], current: "0.1.10", next: "0.1.11", tag: "v0.1.11" });
  expect(check.warnings.join(" ")).toContain("pan/main/claude/side");

  await cutAndPush(repo, check);
  const published = JSON.parse(git(origin, "show", "v0.1.11:package.json")) as unknown;
  expect(published).toEqual({ name: "pancb", version: "0.1.11" });
  expect(git(origin, "rev-parse", "main")).toBe(git(origin, "rev-parse", "v0.1.11"));
  expect(git(repo, "status", "--porcelain")).toBe("");
});

test("preflight reports every state that would publish the wrong commit", async () => {
  const { root, origin, repo } = await releaseRepo("0.1.0");
  git(repo, "checkout", "-q", "-b", "side");
  git(repo, "commit", "-q", "--allow-empty", "-m", "unmerged release");
  git(repo, "tag", "v0.1.1");
  expect((await preflight(repo, "patch")).errors.join("\n")).toContain("must be on main");

  git(repo, "checkout", "-q", "main");
  const other = path.join(root, "other");
  git(root, "clone", "-q", origin, other);
  git(other, "commit", "-q", "--allow-empty", "-m", "remote ahead");
  git(other, "push", "-q", "origin", "main");
  await Bun.write(path.join(repo, "dirty.txt"), "x");

  const errors = (await preflight(repo, "patch")).errors.join("\n");
  expect(errors).toContain("v0.1.1");
  expect(errors).toContain("clean");
  expect(errors).toContain("behind origin/main");
});

test("a rejected push leaves no local tag behind", async () => {
  const { origin, repo } = await releaseRepo("0.1.0");
  const check = await preflight(repo, "patch");
  await Bun.write(path.join(origin, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n");
  Bun.spawnSync(["chmod", "+x", path.join(origin, "hooks/pre-receive")]);
  await expect(cutAndPush(repo, check)).rejects.toThrow("push failed");
  expect(git(repo, "tag", "-l")).toBe("");
});
