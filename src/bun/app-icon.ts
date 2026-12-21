import path from "node:path";

import { PATHS } from "electrobun/main";

import type { AppIcon } from "../types.ts";
import { cls, onMainThread, sel, send, withPool } from "./objc.ts";

let current: AppIcon = "primary";

function iconImage(icon: AppIcon) {
  if (icon === "primary") {
    return null;
  }
  const file = path.join(PATHS.VIEWS_FOLDER, "mainview", "icons", `${icon}.png`);
  const image = send.id(cls("NSImage"), sel("alloc"));
  const loaded = image && onMainThread(image, "initWithContentsOfFile:", [{ string: file }], true);
  if (!loaded) {
    throw new Error(`Cannot load app icon: ${file}`);
  }
  return send.id(loaded, sel("autorelease"));
}

export function setAppIcon(icon: AppIcon) {
  if (current === icon) {
    return;
  }
  withPool(() => {
    const app = send.id(cls("NSApplication"), sel("sharedApplication"));
    if (!app) {
      throw new Error("Cannot access NSApplication");
    }
    onMainThread(app, "setApplicationIconImage:", [{ id: iconImage(icon) }]);
    current = icon;
  });
}
