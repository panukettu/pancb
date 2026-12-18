import { useStudioStore } from "../store.ts";
import { useShortcut } from "./shortcuts.ts";

interface HintProps {
  command: string;
}

export function KeyHint({ command }: HintProps) {
  const key = useShortcut(command);
  const show = useStudioStore((s) => s.settings.showShortcuts);
  return show && key ? <kbd>{key}</kbd> : null;
}
