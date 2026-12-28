import { STEP_JOB, STEP_RESULT_PREFIX, type StepJob } from "./step-protocol.ts";

function redirectConsoleToStderr() {
  const host: unknown = Reflect.get(globalThis, "console");
  if (typeof host !== "object" || host === null) {
    return;
  }
  const error: unknown = Reflect.get(host, "error");
  if (typeof error === "function") {
    Reflect.set(host, "log", error.bind(host));
  }
}

async function exportStepJob() {
  redirectConsoleToStderr();
  const { exportBoardStep } = await import("../kernel/step.ts");
  const { modelReader } = await import("./project.ts");
  const { document, options }: StepJob = JSON.parse(await Bun.stdin.text());
  const { projectDir } = options;
  const readModel = projectDir ? modelReader(projectDir) : undefined;
  const report = await exportBoardStep(document, options, readModel, projectDir ? "w" : "wx");
  await Bun.write(Bun.stdout, `\n${STEP_RESULT_PREFIX}${JSON.stringify(report)}\n`);
}

if (process.argv[2] === STEP_JOB) {
  try {
    await exportStepJob();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
} else {
  const { startDesktop } = await import("./desktop.ts");
  startDesktop(import.meta.path);
}
