import path from "node:path";

import { Utils } from "electrobun/main";

import type { CloseChoice } from "../types.ts";
import { pickProjectSavePath } from "./save-panel.ts";

export async function confirmClose(paths: string[]): Promise<CloseChoice> {
  const choices: CloseChoice[] = ["save", "discard", "cancel"];
  const { response } = await Utils.showMessageBox({
    type: "warning",
    title: "Unsaved changes",
    message: "Save changes before closing?",
    detail: paths.map((file) => (path.isAbsolute(file) ? path.basename(file) : file)).join("\n"),
    buttons: ["Save", "Don't Save", "Cancel"],
    defaultId: 0,
    cancelId: 2,
  });
  return choices[response] ?? "cancel";
}

export async function confirmDelete(label: string, detail?: string) {
  const { response } = await Utils.showMessageBox({
    type: "warning",
    title: "Delete",
    message: `Delete ${label}?`,
    detail,
    buttons: ["Delete", "Cancel"],
    defaultId: 1,
    cancelId: 1,
  });
  return response === 0;
}

export async function pickProjectDirectory(startingFolder = "~/") {
  const [folder] = await Utils.openFileDialog({
    startingFolder,
    canChooseFiles: false,
    canChooseDirectory: true,
    allowsMultipleSelection: false,
  });
  return folder || null;
}

export async function pickSavePath(filename: string, startingFolder?: string) {
  const folder = await pickProjectDirectory(startingFolder);
  return folder ? path.join(folder, path.basename(filename)) : null;
}

export const dialogs = {
  confirmClose,
  confirmDelete,
  pickProjectDirectory,
  pickProjectSavePath,
  pickSavePath,
};
