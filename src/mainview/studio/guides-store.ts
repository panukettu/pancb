import { useSyncExternalStore } from "react";

import { studio } from "../store.ts";

type Visibility = "closed" | "open" | "minimized";

let visibility: Visibility = "closed";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setVisibility(next: Visibility) {
  visibility = next;
  for (const listener of listeners) {
    listener();
  }
}

export function openGuides() {
  studio.update({ collapsed: true, panDrawerOpen: false, paletteOpen: false });
  setVisibility("open");
}

export function useGuideVisibility() {
  return useSyncExternalStore(
    subscribe,
    () => visibility,
    () => visibility,
  );
}
