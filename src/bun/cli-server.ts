import { once } from "node:events";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";

import { z } from "zod";

import { boardPatchSchema } from "../shared/model/index.ts";

const requestSchema = z.discriminatedUnion("command", [
  z.object({ command: z.enum(["inspect", "drc", "save", "status"]) }),
  z.object({ command: z.literal("patch"), patch: boardPatchSchema }),
]);

export type CliRequest = z.infer<typeof requestSchema>;
type Handler = (request: CliRequest) => unknown;

async function reply(line: string, handler: Handler) {
  try {
    const request = requestSchema.parse(JSON.parse(line));
    const result = await handler(request);
    return JSON.stringify(result ?? null);
  } catch (error) {
    return JSON.stringify({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function* frames(socket: Socket) {
  socket.setEncoding("utf8");
  let pending = "";
  for await (const chunk of socket) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop() ?? "";
    yield* lines;
  }
}

async function writeReply(socket: Socket, response: string) {
  if (!socket.write(`${response}\n`)) {
    await once(socket, "drain");
  }
}

async function serve(socket: Socket, handler: Handler) {
  try {
    for await (const line of frames(socket)) {
      const response = await reply(line, handler);
      await writeReply(socket, response);
    }
    socket.end();
  } catch {
    socket.destroy();
  }
}

async function probeSocket(path: string) {
  const probe = createConnection(path);
  try {
    await once(probe, "connect");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ECONNREFUSED") {
      return;
    }
    throw error;
  } finally {
    probe.destroy();
  }
  throw new Error(`CLI server already listening on ${path}`);
}

async function removeStaleSocket(path: string) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) {
    return;
  }
  if (!entry.isSocket()) {
    throw new Error(`Refusing to replace non-socket file: ${path}`);
  }
  await probeSocket(path);
  if (lstatSync(path, { throwIfNoEntry: false })?.ino === entry.ino) {
    unlinkSync(path);
  }
}

export async function startCliServer(socketPath: string, handler: Handler) {
  await removeStaleSocket(socketPath);
  const clients = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    void serve(socket, handler);
  });
  server.listen(socketPath);
  await once(server, "listening");
  chmodSync(socketPath, 0o600);
  return {
    close: async () => {
      for (const client of clients) {
        client.destroy();
      }
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}

export async function sendCliSocketRequest(socketPath: string, req: CliRequest): Promise<unknown> {
  const socket = createConnection(socketPath);
  try {
    await once(socket, "connect");
    socket.write(`${JSON.stringify(req)}\n`);
    for await (const line of frames(socket)) {
      return JSON.parse(line);
    }
    throw new Error("CLI server closed without a response");
  } finally {
    socket.destroy();
  }
}
