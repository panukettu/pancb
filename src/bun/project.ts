import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import paths from "node:path";

import { z } from "zod";

import {
  appSettingsSchema,
  boardDocumentSchema,
  keybindingsSchema,
  parseBoardDocument,
  serializeBoardDocument,
  type BoardParseResult,
} from "../shared/model/index.ts";
import type { PanExchange } from "../shared/rpc.ts";
import { DEFAULT_KEYBINDINGS, mergeSettings } from "../shared/settings.ts";
import type { AppSettings, BoardDocument } from "../types.ts";

const BOARD = "board.pancb.json";
const JOURNAL = ".pancb-journal.json";
const LOCK = ".pancb.lock";
const LOCK_TIMEOUT_MS = 3000;
const FOLDERS = ["footprints", "assets", "models", "scripts", "exports"];

export function safeProjectPath(projectDir: string, relativePath: string): string {
  const parts = relativePath.split(/[\\/]/u);
  if (
    !relativePath ||
    paths.win32.isAbsolute(relativePath) ||
    relativePath.includes("\0") ||
    parts.includes("..")
  ) {
    throw new Error("Invalid project-relative path");
  }
  const root = realpathSync(projectDir);
  let path = root;
  for (const part of parts) {
    path = paths.join(path, part);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      path = resolveLink(root, path);
    }
  }
  return path;
}

function resolveLink(root: string, path: string) {
  const target = realpathSync(path);
  const local = paths.relative(root, target);
  if (local === ".." || local.startsWith(`..${paths.sep}`)) {
    throw new Error("Symlink escapes project directory");
  }
  return target;
}

export function readAssetSafe(projectDir: string, relativePath: string, maxBytes = 10_485_760) {
  const path = safeProjectPath(projectDir, relativePath);
  const fd = openSync(path, constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || !Number.isSafeInteger(maxBytes) || stat.size > maxBytes) {
      throw new Error("Expected a regular asset within the size limit");
    }
    return readBytes(fd, stat.size);
  } finally {
    closeSync(fd);
  }
}

const MAX_MODEL_BYTES = 200_000_000;

export function modelReader(projectDir: string) {
  return (file: string) => readAssetSafe(projectDir, file, MAX_MODEL_BYTES);
}

function readBytes(fd: number, size: number) {
  const data = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(fd, data, offset, size - offset, null);
    if (!count) {
      throw new Error("Asset truncated while reading");
    }
    offset += count;
  }
  return data;
}

function generateProjectAgentsMd(doc: BoardDocument): string {
  return `# pancb project

board.pancb.json is the source of truth (schemaVersion ${doc.schemaVersion}).
Use mm for distances and degrees (deg) for rotations. Coordinates are Y-up,
+X right, positive rotation counterclockwise from above. Preserve meta.datum.

- meta, stackup and rules define the project, materials and fabrication limits.
- board holds the outline, cutouts, slots, mountingHoles and panelFeatures.
- components reference embedded footprints by footprintId. pinNets maps pins to net IDs.
- nets describe intent. routes holds tracks, vias and zones. Preserve art and keepouts.
- Keep assets/, models/ and footprints/ project-relative. Generated files go in exports/.

Keep newer schema versions read-only. Never edit the recovery journal.
`;
}

function projectFile(dir: string, name: string) {
  const path = paths.join(dir, name);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Project file cannot be a symbolic link: ${name}`);
  }
  return path;
}

function writeSynced(path: string, data: string) {
  const fd = openSync(path, "wx");
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(dir: string) {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function replaceFile(path: string, data: string) {
  const staged = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    writeSynced(staged, data);
    renameSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
}

export class BoardConflictError extends Error {
  override name = "BoardConflictError";
}

function lockHolderAlive(path: string) {
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    const pid = Number(readFileSync(path, "utf8"));
    if (!pid) {
      return stat !== undefined && Date.now() - stat.mtimeMs < LOCK_TIMEOUT_MS;
    }
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function tryLock(path: string) {
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

function withBoardLock<T>(dir: string, action: () => T): T {
  const path = projectFile(dir, LOCK);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (!tryLock(path)) {
    if (!lockHolderAlive(path)) {
      rmSync(path, { force: true });
    } else if (Date.now() > deadline) {
      throw new Error("Another process is saving this board. Try again.");
    } else {
      Bun.sleepSync(5);
    }
  }
  try {
    return action();
  } finally {
    rmSync(path, { force: true });
  }
}

function readBoard(path: string): BoardParseResult | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  const raw = readFileSync(path, "utf8");
  try {
    return parseBoardDocument(JSON.parse(raw));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

function assertWritable(parsed: BoardParseResult | undefined) {
  if (parsed?.ok && parsed.readOnly) {
    throw new Error(`Read-only project: ${parsed.readOnlyReason}`);
  }
}

function commitBoard(dir: string, data: string) {
  const board = projectFile(dir, BOARD);
  replaceFile(board, data);
  syncDirectory(dir);
  const watched = watchers.get(dir);
  if (watched) {
    watched.last = fileVersion(board);
  }
  rmSync(projectFile(dir, JOURNAL));
}

/** `baseRevision` is the revision the edit started from. A newer board on disk wins. */
export function saveBoardAtomic(projectDir: string, doc: BoardDocument, baseRevision?: number) {
  const dir = realpathSync(projectDir);
  const data = serializeBoardDocument(boardDocumentSchema.parse(doc));
  withBoardLock(dir, () => {
    const journal = projectFile(dir, JOURNAL);
    const current = readBoard(projectFile(dir, BOARD));
    assertWritable(current);
    assertWritable(readBoard(journal));
    if (baseRevision !== undefined && current?.ok && current.document.revision !== baseRevision) {
      throw new BoardConflictError("Board changed on disk");
    }
    replaceFile(journal, data);
    syncDirectory(dir);
    commitBoard(dir, data);
  });
}

export function saveNewProject(dir: string, doc: BoardDocument) {
  const data = serializeBoardDocument(boardDocumentSchema.parse(doc));
  try {
    mkdirSync(dir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error(`“${paths.basename(dir)}” already exists. Choose a new project name.`, {
        cause: error,
      });
    }
    throw error;
  }
  for (const folder of FOLDERS) {
    mkdirSync(paths.join(dir, folder));
  }
  writeSynced(paths.join(dir, "AGENTS.md"), generateProjectAgentsMd(doc));
  writeSynced(paths.join(dir, ".gitignore"), "exports/\n");
  writeSynced(paths.join(dir, BOARD), data);
  syncDirectory(dir);
}

export function createProject(dir: string, doc: BoardDocument) {
  mkdirSync(dir, { recursive: true });
  if (existsSync(projectFile(dir, BOARD)) || existsSync(projectFile(dir, JOURNAL))) {
    throw new Error("Project already exists");
  }
  for (const folder of FOLDERS) {
    mkdirSync(projectFile(dir, folder), { recursive: true });
  }
  const guide = projectFile(dir, "AGENTS.md");
  const ignore = projectFile(dir, ".gitignore");
  saveBoardAtomic(dir, doc);
  replaceFile(guide, generateProjectAgentsMd(doc));
  ignoreExports(ignore);
}

function ignoreExports(file: string) {
  const previous = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!previous.split(/\r?\n/u).includes("exports/")) {
    const separator = previous && !previous.endsWith("\n") ? "\n" : "";
    replaceFile(file, `${previous}${separator}exports/\n`);
  }
}

export function loadProject(projectDir: string) {
  const dir = realpathSync(projectDir);
  const interrupted = existsSync(projectFile(dir, JOURNAL));
  return interrupted ? withBoardLock(dir, () => openBoard(dir)) : openBoard(dir);
}

function openBoard(dir: string) {
  const journal = projectFile(dir, JOURNAL);
  const pending = readBoard(journal);
  const board = readBoard(projectFile(dir, BOARD));
  if (board?.ok && board.readOnly) {
    return loadedBoard(board, false);
  }
  if (pending?.ok && pending.readOnly) {
    return loadedBoard(pending, false);
  }
  return recoverBoard(dir, board, pending);
}

type KnownBoard = Exclude<BoardParseResult, { unsupportedLayout: true }> | undefined;

function loadedBoard(
  parsed: Extract<BoardParseResult, { ok: true }>,
  recoveredFromJournal: boolean,
) {
  const { readOnlyReason } = parsed;
  if ("unsupportedLayout" in parsed) {
    return {
      document: parsed.document,
      readOnly: true,
      readOnlyReason,
      unsupportedLayout: true,
      recoveredFromJournal,
    } as const;
  }
  return {
    document: parsed.document,
    readOnly: parsed.readOnly,
    readOnlyReason,
    recoveredFromJournal,
  };
}

function needsRecovery(board: KnownBoard, doc: BoardDocument) {
  return !board?.ok || doc.revision > board.document.revision;
}

function recoverBoard(dir: string, board: KnownBoard, pending: KnownBoard) {
  if (pending?.ok && needsRecovery(board, pending.document)) {
    commitBoard(dir, serializeBoardDocument(pending.document));
    return loadedBoard(pending, true);
  }
  if (!board?.ok) {
    throw new Error(board ? board.error : "Missing board.pancb.json");
  }
  if (pending) {
    rmSync(projectFile(dir, JOURNAL));
  }
  return loadedBoard(board, false);
}

const WATCH_DEBOUNCE_MS = 75;
const WATCH_POLL_MS = 250;

interface BoardWatch {
  dir: string;
  board: string;
  last: string;
  closed: boolean;
  callbacks: Set<() => void>;
  debounce?: ReturnType<typeof setTimeout>;
  startup?: ReturnType<typeof setTimeout>;
  poll?: ReturnType<typeof setInterval>;
  watcher: ReturnType<typeof watch>;
}

const watchers = new Map<string, BoardWatch>();

function fileVersion(path: string) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : "";
}

function notifyChange(watched: BoardWatch) {
  if (watched.closed || watchers.get(watched.dir) !== watched) {
    return;
  }
  const version = fileVersion(watched.board);
  if (version === watched.last) {
    return;
  }
  watched.last = version;
  const callbacks = [...watched.callbacks];
  for (const notify of callbacks) {
    if (watched.callbacks.has(notify)) {
      notify();
    }
  }
}

function scheduleWatchNotify(watched: BoardWatch) {
  if (watched.closed) {
    return;
  }
  clearTimeout(watched.debounce);
  watched.debounce = setTimeout(() => {
    watched.debounce = undefined;
    notifyChange(watched);
  }, WATCH_DEBOUNCE_MS);
}

function pollWatch(watched: BoardWatch) {
  if (watched.closed || watched.debounce) {
    return;
  }
  if (fileVersion(watched.board) !== watched.last) {
    scheduleWatchNotify(watched);
  }
}

function closeWatch(watched: BoardWatch) {
  if (watched.closed) {
    return;
  }
  watched.closed = true;
  clearTimeout(watched.debounce);
  clearTimeout(watched.startup);
  clearInterval(watched.poll);
  watched.watcher.close();
}

function openWatch(dir: string): BoardWatch {
  const board = paths.join(dir, BOARD);
  const last = fileVersion(board);
  const watched: BoardWatch = {
    dir,
    board,
    last,
    closed: false,
    callbacks: new Set(),
    watcher: watch(dir, (_event, file) => {
      if (!file || file === BOARD) {
        scheduleWatchNotify(watched);
      }
    }),
  };
  watched.watcher.on("error", () => undefined);
  watched.startup = setTimeout(() => {
    watched.startup = undefined;
    pollWatch(watched);
  }, WATCH_DEBOUNCE_MS);
  watched.startup.unref?.();
  watched.poll = setInterval(() => pollWatch(watched), WATCH_POLL_MS);
  watched.poll.unref?.();
  return watched;
}

export function watchProjectBoard(projectDir: string, onExternalChange: () => void) {
  const dir = realpathSync(projectDir);
  const watched = watchers.get(dir) ?? openWatch(dir);
  watchers.set(dir, watched);
  watched.callbacks.add(onExternalChange);
  let active = true;
  return () => {
    if (!active) {
      return;
    }
    active = false;
    watched.callbacks.delete(onExternalChange);
    if (watched.callbacks.size === 0) {
      closeWatch(watched);
      if (watchers.get(dir) === watched) {
        watchers.delete(dir);
      }
    }
  };
}

function readConfig(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

const savedSettings = z.record(z.string(), z.unknown());

export function loadUserSettings(configDir: string): AppSettings {
  const saved = savedSettings.safeParse(readConfig(paths.join(configDir, "settings.json"))).data;
  const valid = Object.entries(appSettingsSchema.shape).flatMap(([key, schema]) => {
    const parsed = schema.safeParse(saved?.[key]);
    return parsed.success ? [[key, parsed.data] as const] : [];
  });
  return mergeSettings(Object.fromEntries(valid));
}

export function saveUserSettings(configDir: string, partial: Partial<AppSettings>): AppSettings {
  const settings = appSettingsSchema.parse({ ...loadUserSettings(configDir), ...partial });
  mkdirSync(configDir, { recursive: true });
  replaceFile(paths.join(configDir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  return settings;
}

export function loadUserKeybindings(configDir: string) {
  const parsed = keybindingsSchema.safeParse(readConfig(paths.join(configDir, "keybindings.json")));
  return parsed.data ?? structuredClone(DEFAULT_KEYBINDINGS);
}

const transcript = z.array(z.object({ prompt: z.string(), response: z.string() }));

function conversationFile(configDir: string, dir: string) {
  const name = new Bun.CryptoHasher("sha256").update(realpathSync(dir)).digest("hex");
  return paths.join(configDir, "conversations", `${name}.json`);
}

export function readConversation(configDir: string, dir: string): PanExchange[] {
  const parsed = transcript.safeParse(readConfig(conversationFile(configDir, dir)));
  return parsed.data ?? [];
}

export function writeConversation(configDir: string, dir: string, messages: PanExchange[]) {
  const file = conversationFile(configDir, dir);
  if (!messages.length) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(paths.dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, JSON.stringify(messages));
}
