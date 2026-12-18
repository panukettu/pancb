import { useMemo } from "react";

import { SETTINGS_KEY } from "../../shared/settings.ts";
import type { KeybindingEntry } from "../../types.ts";
import { useStudioStore } from "../store.ts";
import { dockKeys, hasCommand } from "./shell-store.ts";

export const menuKeys: Record<string, string> = {
  "settings.open": SETTINGS_KEY,
  "file.new": "Meta+n",
  "file.open": "Meta+o",
  "file.save": "Meta+s",
  "edit.undo": "Meta+z",
  "edit.redo": "Meta+Shift+z",
  "text.cut": "Meta+x",
  "text.copy": "Meta+c",
  "text.paste": "Meta+v",
  "text.selectAll": "Meta+a",
  "palette.open": "Meta+k",
  "pan.toggle": "Meta+l",
  "app.quit": "Meta+q",
};

const names: Record<string, string> = {
  meta: "⌘",
  alt: "⌥",
  shift: "⇧",
  control: "⌃",
  escape: "Esc",
  enter: "Enter",
  " ": "Space",
  tab: "Tab",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  backspace: "⌫",
  delete: "⌦",
  home: "Home",
  end: "End",
};

function keyPart(part: string) {
  const name = names[part.toLowerCase()];
  if (typeof name === "string") {
    return name;
  }
  return part.length === 1 ? part.toUpperCase() : part;
}

export function shortcutLabel(key: string) {
  return key
    .split(/\+(?=.)/u)
    .map(keyPart)
    .join("");
}

const unavailable = new Set(["tool.route", "tool.measure", "tool.zone"]);

function available({ command, key }: KeybindingEntry) {
  return (
    /^(?:meta\+)?(?:alt\+)?(?:shift\+)?(?:[^+]+|\+)$/iu.test(key) &&
    !unavailable.has(command) &&
    hasCommand(command)
  );
}

function addKey(keys: Map<string, string[]>, command: string, key: string) {
  keys.set(command, [...(keys.get(command) ?? []), key]);
}

function activeKeys(bindings: KeybindingEntry[]) {
  const keys = new Map<string, string[]>();
  const taken = new Set([SETTINGS_KEY.toLowerCase()]);
  for (const binding of bindings) {
    const chord = binding.key.toLowerCase();
    if (!taken.has(chord) && available(binding)) {
      addKey(keys, binding.command, binding.key);
    }
    taken.add(chord);
  }
  addKey(keys, "settings.open", SETTINGS_KEY);
  for (const [key, dock] of Object.entries(dockKeys)) {
    if (!taken.has(key)) {
      addKey(keys, `dock.${dock}`, key);
    }
  }
  return keys;
}

export function useActiveKeys() {
  const bindings = useStudioStore((s) => s.keybindings);
  return useMemo(() => activeKeys(bindings), [bindings]);
}

export function useShortcut(command: string) {
  const keys = useActiveKeys();
  const key = keys.get(command)?.[0] ?? menuKeys[command];
  return typeof key === "string" ? shortcutLabel(key) : "";
}
