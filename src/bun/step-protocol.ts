import type { BoardDocument, StepExportOptions, StepExportReport } from "../types.ts";

export interface StepJob {
  document: BoardDocument;
  options: StepExportOptions;
}

export const STEP_JOB = "--pancb-step";
export const STEP_RESULT_PREFIX = "__PANCB_STEP_RESULT__:";

export function parseStepOutput(output: string): StepExportReport {
  const lines = output.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line?.startsWith(STEP_RESULT_PREFIX)) {
      return JSON.parse(line.slice(STEP_RESULT_PREFIX.length));
    }
  }
  throw new Error("Missing STEP export response");
}
