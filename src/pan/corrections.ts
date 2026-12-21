import type { CallToolResult } from "./mcp.ts";

interface Issue {
  code: string;
  itemIds?: string[];
  op?: number;
  path?: string;
}

interface Report {
  errors?: Issue[];
  blockers?: Issue[];
  unassigned?: unknown[];
}

interface Retry {
  state: string;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
}

function identity({ code, itemIds, op, path }: Issue) {
  return JSON.stringify([code, itemIds?.toSorted(), op, path]);
}

function report(text: string): Report | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const correction = {
  stop: true,
  reason: "no_progress",
  hint: "Stop correcting. Submit valid partial work for review and report blockers and attempted fixes.",
};

export class CorrectionLoop {
  private readonly retries = new Map<string, Retry>();
  private readonly timeoutMs: number;
  private readonly stop: (reason: string) => void;

  constructor(timeoutMs: number, stop: (reason: string) => void) {
    this.timeoutMs = timeoutMs;
    this.stop = stop;
  }

  clear() {
    for (const retry of this.retries.values()) {
      clearTimeout(retry.timer);
    }
    this.retries.clear();
  }

  private reset(key: string) {
    clearTimeout(this.retries.get(key)?.timer);
    this.retries.delete(key);
  }

  private retry(key: string, state: string) {
    const previous = this.retries.get(key);
    if (previous?.state !== state) {
      this.reset(key);
      this.retries.set(key, { state, attempts: 0 });
      return false;
    }
    previous.attempts += 1;
    previous.timer ??= setTimeout(
      () => this.stop("Pan correction time limit reached"),
      this.timeoutMs,
    );
    if (previous.attempts >= 3) {
      this.stop("Pan stopped after three correction attempts with no progress");
    }
    return previous.attempts >= 2;
  }

  private stalled(name: string, data: Report) {
    const key = data.errors ? name : "blockers";
    const issues = data.errors ?? data.blockers;
    if (!issues?.length) {
      this.clear();
      return false;
    }
    const state = JSON.stringify([issues.map(identity).toSorted(), data.unassigned?.length]);
    return this.retry(key, state);
  }

  observe(name: string, result: CallToolResult) {
    if (!result.isError) {
      this.reset(name);
      if (name === "submit_proposal") {
        this.clear();
      }
      if (name !== "validate_board") {
        return;
      }
    }
    const [first] = result.content;
    if (first?.type !== "text") {
      return;
    }
    const data = report(first.text);
    if (data && this.stalled(name, data)) {
      first.text = JSON.stringify({ ...data, correction });
    }
  }
}
