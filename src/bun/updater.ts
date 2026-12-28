import type { Updater } from "electrobun/main";

import type { UpdateState } from "../types.ts";

export type UpdaterDriver = Pick<
  typeof Updater,
  | "getLocalInfo"
  | "checkForUpdate"
  | "downloadUpdate"
  | "applyUpdate"
  | "updateInfo"
  | "getStatusHistory"
>;
type LocalUpdate = Awaited<ReturnType<UpdaterDriver["getLocalInfo"]>>;
type RemoteUpdate = ReturnType<UpdaterDriver["updateInfo"]>;

export interface AppUpdaterHooks {
  onState: (state: UpdateState) => void;
  prepareApply: () => Promise<boolean>;
  approveQuit: (approved: boolean) => void;
  startupDelayMs?: number;
  intervalMs?: number;
  logError?: (message: string) => void;
}

interface CheckOptions {
  manual?: boolean;
}

interface InstallResult {
  applied: boolean;
  error?: string;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

class AppUpdater {
  private readonly driver: UpdaterDriver;
  private readonly hooks: AppUpdaterHooks;
  private current: UpdateState = { phase: "idle", currentVersion: "" };
  private pending?: Promise<UpdateState>;
  private manual = false;
  private installing = false;
  private startup?: ReturnType<typeof setTimeout>;
  private periodic?: ReturnType<typeof setInterval>;

  constructor(driver: UpdaterDriver, hooks: AppUpdaterHooks) {
    this.driver = driver;
    this.hooks = hooks;
  }

  state = () => this.current;

  private emit(state: UpdateState) {
    this.current = state;
    this.hooks.onState(state);
    return state;
  }

  private async download(info: RemoteUpdate, currentVersion: string) {
    let { version } = info;
    if (!info.updateReady) {
      this.emit({ phase: "downloading", currentVersion, version, manual: this.manual });
      await this.driver.downloadUpdate();
      const after = this.driver.updateInfo();
      if (after.error || !after.updateReady) {
        throw new Error(after.error || "Update download did not complete.");
      }
      version = after.version || version;
    }
    return this.emit({ phase: "ready", currentVersion, version, manual: this.manual });
  }

  private unavailable(local: LocalUpdate) {
    if (!this.manual) {
      return this.current;
    }
    const message =
      local.channel === "dev"
        ? "Auto-update is disabled in dev builds."
        : "Auto-update is not configured for this build.";
    return this.emit({ phase: "up-to-date", currentVersion: local.version, manual: true, message });
  }

  private async checkRemote(currentVersion: string) {
    if (this.manual) {
      this.emit({ phase: "checking", currentVersion, manual: true });
    }
    const info = await this.driver.checkForUpdate();
    if (info.error) {
      throw new Error(info.error);
    }
    return info;
  }

  private async checkSource() {
    const local = await this.driver.getLocalInfo();
    return { local, configured: local.channel !== "dev" && Boolean(local.baseUrl) };
  }

  private async runCheck() {
    let { currentVersion } = this.current;
    try {
      const { local, configured } = await this.checkSource();
      currentVersion = local.version;
      if (!configured) {
        return this.unavailable(local);
      }
      const info = await this.checkRemote(currentVersion);
      if (info.updateAvailable) {
        return await this.download(info, currentVersion);
      }
      return this.manual
        ? this.emit({ phase: "up-to-date", currentVersion, manual: true })
        : this.emit({ phase: "idle", currentVersion });
    } catch (error) {
      return this.failedCheck(currentVersion, errorMessage(error));
    } finally {
      this.pending = undefined;
    }
  }

  private failedCheck(currentVersion: string, error: string) {
    this.hooks.logError?.(error);
    return this.manual
      ? this.emit({ phase: "error", currentVersion, error, manual: true })
      : this.emit({ phase: "idle", currentVersion });
  }

  check = async ({ manual = false }: CheckOptions = {}): Promise<UpdateState> => {
    if (this.pending) {
      this.manual ||= manual;
      return this.pending;
    }
    if (this.current.phase === "ready" || this.current.phase === "applying") {
      return manual ? this.emit({ ...this.current, manual }) : this.current;
    }
    this.manual = manual;
    this.pending = this.runCheck();
    return this.pending;
  };

  private async apply(): Promise<InstallResult> {
    if (!(await this.hooks.prepareApply())) {
      return { applied: false };
    }
    this.hooks.approveQuit(true);
    const { currentVersion, version } = this.current;
    this.emit({ phase: "applying", currentVersion, version });
    await this.relaunch();
    return { applied: true };
  }

  /** The native applyUpdate also resolves when it was vetoed or did nothing. */
  private async relaunch() {
    const seen = this.driver.getStatusHistory().length;
    await this.driver.applyUpdate();
    const { error } = this.driver.updateInfo();
    if (error) {
      throw new Error(error);
    }
    const events = this.driver.getStatusHistory().slice(seen);
    if (!events.some(({ status }) => status === "launching-new-version")) {
      throw new Error("The update did not start. Check for updates to try again.");
    }
  }

  private failedInstall(error: string) {
    this.hooks.approveQuit(false);
    this.hooks.logError?.(error);
    const { currentVersion, version } = this.current;
    this.emit({ phase: "error", currentVersion, version, error, manual: true });
    return { applied: false, error };
  }

  install = async (): Promise<InstallResult> => {
    if (this.installing) {
      return { applied: false };
    }
    if (this.current.phase !== "ready") {
      return { applied: false, error: "No downloaded update is ready to install." };
    }
    this.installing = true;
    try {
      return await this.apply();
    } catch (error) {
      return this.failedInstall(errorMessage(error));
    } finally {
      this.installing = false;
    }
  };

  private readonly backgroundCheck = () => {
    void this.check();
  };

  setAutoUpdate = (enabled: boolean) => {
    if (!enabled) {
      this.stop();
    } else if (!this.periodic) {
      this.startup = setTimeout(this.backgroundCheck, this.hooks.startupDelayMs ?? 5000);
      this.periodic = setInterval(this.backgroundCheck, this.hooks.intervalMs ?? 21_600_000);
      this.startup.unref();
      this.periodic.unref();
    }
  };

  stop = () => {
    clearTimeout(this.startup);
    clearInterval(this.periodic);
    this.startup = undefined;
    this.periodic = undefined;
  };
}

export function createAppUpdater(driver: UpdaterDriver, hooks: AppUpdaterHooks) {
  return new AppUpdater(driver, hooks);
}
