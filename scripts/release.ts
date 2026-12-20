import path from "node:path";

const BUMPS = ["major", "minor", "patch"] as const;
type Bump = (typeof BUMPS)[number];
type Version = [number, number, number];

interface Release {
  current: string;
  next: string;
  tag: string;
}

interface ReleaseCheck extends Release {
  errors: string[];
  warnings: string[];
}

function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/u.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareVersions(a: Version, b: Version) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function bumpVersion([major, minor, patch]: Version, bump: Bump): Version {
  if (bump === "major") {
    return [major + 1, 0, 0];
  }
  return bump === "minor" ? [major, minor + 1, 0] : [major, minor, patch + 1];
}

async function git(repo: string, ...args: string[]) {
  const child = Bun.spawn(["git", ...args], {
    cwd: repo,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${err.trim()}`);
  }
  return out.trim();
}

async function lines(repo: string, ...args: string[]) {
  return (await git(repo, ...args)).split("\n").filter(Boolean);
}

async function nextRelease(repo: string, tags: string[], bump: Bump): Promise<Release> {
  const { version } = await Bun.file(path.join(repo, "package.json")).json();
  const versions = [version, ...tags].flatMap((text) => {
    const parsed = parseVersion(text);
    return parsed ? [parsed] : [];
  });
  const current = versions.toSorted(compareVersions).at(-1);
  if (!current) {
    throw new Error(`package.json has an invalid version: ${version}`);
  }
  const next = bumpVersion(current, bump).join(".");
  return { current: current.join("."), next, tag: `v${next}` };
}

async function siblingWarnings(repo: string) {
  const warnings: string[] = [];
  const branches = await lines(
    repo,
    "for-each-ref",
    "--format=%(refname:short)",
    "refs/heads/pan/main/",
  );
  for (const branch of branches) {
    const range = `HEAD...${branch}`;
    const ahead = await git(repo, "rev-list", "--cherry-pick", "--right-only", "--count", range);
    if (ahead !== "0") {
      warnings.push(`${branch} is ${ahead} commit(s) ahead of main`);
    }
  }
  return warnings;
}

export async function preflight(repo: string, bump: Bump): Promise<ReleaseCheck> {
  await git(repo, "fetch", "--quiet", "origin", "--tags");
  const errors: string[] = [];
  const branch = await git(repo, "rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== "main") {
    errors.push(`must be on main (currently on ${branch})`);
  }
  if (await git(repo, "status", "--porcelain")) {
    errors.push("working tree must be clean");
  }
  const behind = await git(repo, "rev-list", "--count", "HEAD..origin/main");
  if (behind !== "0") {
    errors.push(`main is ${behind} commit(s) behind origin/main`);
  }
  const unmerged = await lines(repo, "tag", "-l", "v*", "--no-merged", "HEAD");
  if (unmerged.length > 0) {
    errors.push(`release tag(s) not on main: ${unmerged.join(", ")}`);
  }
  const release = await nextRelease(repo, await lines(repo, "tag", "-l", "v*"), bump);
  return { ...release, errors, warnings: await siblingWarnings(repo) };
}

async function verify(repo: string) {
  const commands = [
    ["bun", "run", "typecheck"],
    ["hutch", "run", "lint"],
    ["hutch", "run", "fmt:check"],
    ["bun", "test"],
  ];
  for (const command of commands) {
    const child = Bun.spawn(command, { cwd: repo, stdout: "inherit", stderr: "inherit" });
    if ((await child.exited) !== 0) {
      throw new Error(`${command.join(" ")} failed`);
    }
  }
}

export async function cutAndPush(repo: string, { next, tag }: Release) {
  const file = path.join(repo, "package.json");
  const source = await Bun.file(file).text();
  await Bun.write(file, source.replace(/"version": "[^"]+"/u, `"version": "${next}"`));
  await git(repo, "commit", "-m", `chore: release ${tag}`, "--", "package.json");
  await git(repo, "tag", tag);
  try {
    await git(repo, "push", "--atomic", "origin", "main", tag);
  } catch (error) {
    await git(repo, "tag", "-d", tag);
    throw new Error(
      `push failed. Deleted local tag ${tag}. Undo the release commit with: git reset --hard HEAD~1`,
      { cause: error },
    );
  }
}

function parseCli(args: string[]) {
  const [name, ...rest] = args.filter((arg) => arg !== "--dry-run");
  const bump = BUMPS.find((value) => value === name);
  if (!bump || rest.length > 0) {
    throw new Error("usage: bun run release <patch|minor|major> [--dry-run]");
  }
  return { bump, dryRun: args.includes("--dry-run") };
}

async function main() {
  const { bump, dryRun } = parseCli(process.argv.slice(2));
  const repo = path.resolve(import.meta.dir, "..");
  const { errors, warnings, ...release } = await preflight(repo, bump);
  for (const warning of warnings) {
    process.stderr.write(`warning: ${warning}\n`);
  }
  if (errors.length > 0) {
    throw new Error(errors.join("\nerror: "));
  }
  process.stdout.write(`release ${release.current} -> ${release.next}\n`);
  if (dryRun) {
    return;
  }
  await verify(repo);
  await cutAndPush(repo, release);
  process.stdout.write(`pushed main and ${release.tag}\n`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof Error && error.cause instanceof Error) {
      process.stderr.write(`${error.cause.message}\n`);
    }
    process.exit(1);
  }
}
