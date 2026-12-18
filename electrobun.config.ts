import type { ElectrobunConfig } from "electrobun";

const appCheck = process.env["PANCB_APP_CHECK"] === "1";
const checkId = process.env["PANCB_CHECK_ID"] ?? "local";
const release =
  process.env["PANCB_RELEASE_VIEW"] === "1" ||
  (process.env["ELECTROBUN_BUILD_ENV"] ?? "dev") !== "dev";

const view = "views/mainview";

export default {
  app: {
    name: appCheck ? "pancb-check" : "pancb",
    identifier: appCheck ? `dev.pk.pancb.check.${checkId}` : "dev.pk.pancb",
    version: "0.1.0",
  },
  build: {
    mainProcess: "bun",
    // Keep flat-file packaging so the STEP subprocess can spawn import.meta.path beside occt-wasm.wasm.
    bun: {
      entrypoint: "src/bun/index.ts",
    },
    views: {
      mainview: {
        entrypoint: "src/mainview/index.tsx",
        ...(release && { minify: true }),
        define: {
          ...(release && { "process.env.NODE_ENV": JSON.stringify("production") }),
          "process.env.PANCB_CHECK_HOOK": JSON.stringify(appCheck ? "1" : ""),
        },
      },
    },
    copy: {
      "src/mainview/index.html": `${view}/index.html`,
      "src/mainview/index.css": `${view}/index.css`,
    },
    mac: {
      bundleCEF: false,
    },
    linux: {
      bundleCEF: false,
    },
    win: {
      bundleCEF: false,
    },
  },
} satisfies ElectrobunConfig;
