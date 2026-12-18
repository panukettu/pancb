import type { Pointer } from "bun:ffi";

import { cls, createInvocation, sel, send, text, withPool, type Arg } from "./objc.ts";

type Target = Pointer | bigint;

function schedule(target: Target, selector: string) {
  send.voidWithSelIdBool(
    target,
    sel("performSelectorOnMainThread:withObject:waitUntilDone:"),
    sel(selector),
    null,
    false,
  );
}

function enqueue(target: Target, selector: string, args: Arg[]) {
  const invocation = createInvocation(target, selector, args);
  const operation = send.idWithId(
    send.id(cls("NSInvocationOperation"), sel("alloc")),
    sel("initWithInvocation:"),
    invocation,
  );
  if (!operation) {
    throw new Error("Cannot schedule the Save panel");
  }
  schedule(operation, "start");
  return operation;
}

function returnValue(operation: Target) {
  const invocation = send.id(operation, sel("invocation"));
  const signature = send.id(invocation, sel("methodSignature"));
  const size = send.index(signature, sel("methodReturnLength"));
  if (!size) {
    return 0n;
  }
  const result = new BigUint64Array(1);
  if (size !== result.byteLength) {
    throw new Error("Unexpected Save panel response");
  }
  send.voidWithId(invocation, sel("getReturnValue:"), result);
  return result[0];
}

// Keep AppKit objects alive through the last call, then release them on the main thread.
class SavePanel {
  private readonly operations: Target[] = [];

  async invoke(target: Target, selector: string, ...args: Arg[]) {
    const operation = withPool(() => enqueue(target, selector, args));
    this.operations.push(operation);
    while (!send.bool(operation, sel("isFinished"))) {
      await Bun.sleep(16);
    }
    return withPool(() => returnValue(operation));
  }

  async configure(name: string) {
    const panelClass = cls("NSSavePanel");
    const panel = panelClass && (await this.invoke(panelClass, "savePanel"));
    if (!panel) {
      throw new Error("Cannot create the macOS Save panel");
    }
    await this.invoke(panel, "setShowsTagField:", { bool: false });
    await this.invoke(panel, "setExtensionHidden:", { bool: false });
    await this.invoke(panel, "setNameFieldLabel:", { string: "Project folder:" });
    await this.invoke(panel, "setNameFieldStringValue:", { string: suggestedName(name) });
    return panel;
  }

  dispose() {
    for (const operation of this.operations) {
      schedule(operation, "release");
    }
  }
}

function suggestedName(name: string) {
  const safe = name
    .replaceAll("\0", "")
    .replace(/\s*[/:]+\s*/gu, " - ")
    .trim();
  return safe && safe !== "." && safe !== ".." ? safe : "Untitled";
}

export async function pickProjectSavePath(name: string) {
  const calls = new SavePanel();
  try {
    const panel = await calls.configure(name);
    const response = await calls.invoke(panel, "runModal");
    if (response === 0n) {
      return null;
    }
    const url = response === 1n && (await calls.invoke(panel, "URL"));
    if (!url) {
      throw new Error("Could not choose a project destination");
    }
    return withPool(() => text(send.id(url, sel("path"))));
  } finally {
    calls.dispose();
  }
}
