import type { ElectrobunConfig } from "electrobun";

import { version } from "./package.json" with { type: "json" };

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
    version,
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
      "assets/icon.iconset/icon_128x128.png": `${view}/icons/primary.png`,
      "assets/secondary.png": `${view}/icons/secondary.png`,
      "assets/tertiary.png": `${view}/icons/tertiary.png`,
    },
    mac: {
      bundleCEF: false,
      icons: "assets/icon.iconset",
      // A self-extracting first launch holds the updater lock until the app restarts.
      bundleMode: "expanded",
    },
    linux: {
      bundleCEF: false,
    },
    win: {
      bundleCEF: false,
    },
  },
  ...(!appCheck && {
    release: {
      updateAuthority: "direct",
      baseUrl: "https://github.com/panukettu/pancb/releases/latest/download",
    },
  }),
} satisfies ElectrobunConfig;
