import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import {
  connectStudio,
  onDrcResult,
  onMenuAction,
  onPanDraftEvent,
  onPrepareClose,
  onProjectChanged,
  onSettingsChanged,
  onUpdateState,
  rpc,
} from "./rpc.ts";
import { prepareClose, studio } from "./store.ts";
import { runMenuCommand } from "./studio/shell-store.ts";

async function initialize() {
  listen();
  await connectStudio();
  if (!rpc) {
    return;
  }
  const { request } = rpc;
  const [project, preferences] = await Promise.all([request.getProject(), request.getSettings()]);
  studio.attach(async (params) => request.applyPatch(params));
  studio.receiveProject(project);
  studio.update(preferences);
}
function listen() {
  onProjectChanged(studio.receiveProject);
  onDrcResult(studio.receiveDrc);
  onPanDraftEvent(studio.receiveDraftEvent);
  onSettingsChanged(studio.update);
  onPrepareClose(prepareClose);
  onMenuAction(runMenuCommand);
  onUpdateState(studio.receiveUpdate);
}
async function mount() {
  const root = document.querySelector("#root");
  if (!root) {
    return;
  }
  try {
    await initialize();
  } catch (error) {
    studio.fail(error);
    studio.update({
      project: {
        ...studio.getState().project,
        readOnly: true,
        readOnlyReason: "Desktop connection failed",
      },
    });
  }
  createRoot(root).render(<App />);
}
void mount();
