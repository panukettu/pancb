import type { AppRPC } from "../shared/rpc.ts";

type Events = AppRPC["webview"]["messages"];
function channel<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    on: (listener: (value: T) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit: (value: T) => {
      for (const listener of listeners) {
        listener(value);
      }
    },
  };
}

const project = channel<Events["projectChanged"]>();
const drc = channel<Events["drcResult"]>();
const settings = channel<Events["settingsChanged"]>();
const menu = channel<string>();
const update = channel<Events["updateState"]>();
const chunk = channel<Events["panChunk"]>();
const permission = channel<Events["panPermission"]>();
const permissionResolved = channel<Events["panPermissionResolved"]>();

export const onProjectChanged = project.on;
export const onDrcResult = drc.on;
export const onSettingsChanged = settings.on;
export const onMenuAction = menu.on;
export const onUpdateState = update.on;
export const onPanChunk = chunk.on;
export const onPanPermission = permission.on;
export const onPanPermissionResolved = permissionResolved.on;

let prepareClose: (() => Promise<boolean>) | undefined;
export function onPrepareClose(handler: () => Promise<boolean>) {
  prepareClose = handler;
  return () => {
    if (prepareClose === handler) {
      prepareClose = undefined;
    }
  };
}

async function connect() {
  const { Electroview } = await import("electrobun/view");
  const client = Electroview.defineRPC<AppRPC>({
    maxRequestTime: 300_000,
    handlers: {
      requests: { prepareClose: async () => (await prepareClose?.()) ?? false },
      messages: {
        projectChanged: project.emit,
        drcResult: drc.emit,
        settingsChanged: settings.emit,
        menuAction: ({ action }) => menu.emit(action),
        updateState: update.emit,
        panChunk: chunk.emit,
        panPermission: permission.emit,
        panPermissionResolved: permissionResolved.emit,
      },
    },
  });
  const view = new Electroview({ rpc: client });
  return view.rpc;
}
export let rpc: Awaited<ReturnType<typeof connect>> | undefined;
export async function connectStudio() {
  if (globalThis.window?.__electrobun && !rpc) {
    rpc = await connect();
  }
}
