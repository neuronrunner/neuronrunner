import type { DesktopUpdateStatus } from "../../shared/bridge-types";

export interface ElectronAutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  on: (event: string, listener: (...args: any[]) => void) => any;
  checkForUpdates: () => Promise<any>;
  downloadUpdate: () => Promise<any>;
  quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
}

export interface AppUpdaterManagerOptions {
  currentVersion: string;
  isPackaged: boolean;
  onStatusChanged?: (status: DesktopUpdateStatus) => void;
  autoUpdaterImpl?: ElectronAutoUpdaterLike | null;
}

const INITIAL_CHECK_DELAY_MS = 15_000;
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

function loadDefaultAutoUpdater(): ElectronAutoUpdaterLike | null {
  try {
    // Lazy require so unit tests running in plain Node do not require Electron runtime
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("electron-updater") as { autoUpdater?: ElectronAutoUpdaterLike };
    return mod.autoUpdater ?? null;
  } catch {
    return null;
  }
}

export class AppUpdaterManager {
  private readonly isPackaged: boolean;
  private readonly onStatusChanged?: (status: DesktopUpdateStatus) => void;
  private readonly updater: ElectronAutoUpdaterLike | null;
  private status: DesktopUpdateStatus;
  private startupTimer: NodeJS.Timeout | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private initialized = false;

  constructor(options: AppUpdaterManagerOptions) {
    this.isPackaged = options.isPackaged;
    this.onStatusChanged = options.onStatusChanged;
    this.updater =
      options.autoUpdaterImpl !== undefined
        ? options.autoUpdaterImpl
        : options.isPackaged
          ? loadDefaultAutoUpdater()
          : null;
    this.status = {
      state: "idle",
      currentVersion: options.currentVersion,
      autoUpdateSupported: Boolean(this.isPackaged && this.updater),
    };
  }

  getStatus(): DesktopUpdateStatus {
    return { ...this.status };
  }

  private updateStatus(patch: Partial<DesktopUpdateStatus>): DesktopUpdateStatus {
    this.status = { ...this.status, ...patch };
    this.onStatusChanged?.(this.getStatus());
    return this.getStatus();
  }

  init(): void {
    if (this.initialized || !this.isPackaged || !this.updater) return;
    this.initialized = true;

    this.updater.autoDownload = true;
    this.updater.autoInstallOnAppQuit = true;

    this.updater.on("checking-for-update", () => {
      this.updateStatus({
        state: "checking",
        error: undefined,
        lastCheckedAt: new Date().toISOString(),
      });
    });

    this.updater.on("update-available", (info: { version?: string; releaseNotes?: unknown }) => {
      this.updateStatus({
        state: "available",
        availableVersion: info?.version ? String(info.version) : undefined,
        releaseNotes: typeof info?.releaseNotes === "string" ? info.releaseNotes : undefined,
        error: undefined,
      });
    });

    this.updater.on("update-not-available", () => {
      this.updateStatus({
        state: "up_to_date",
        progressPercent: undefined,
        error: undefined,
        lastCheckedAt: new Date().toISOString(),
      });
    });

    this.updater.on("download-progress", (progress: { percent?: number }) => {
      this.updateStatus({
        state: "downloading",
        progressPercent: Math.round(Number(progress?.percent ?? 0)),
        error: undefined,
      });
    });

    this.updater.on("update-downloaded", (info: { version?: string }) => {
      this.updateStatus({
        state: "downloaded",
        availableVersion: info?.version ? String(info.version) : this.status.availableVersion,
        progressPercent: 100,
        error: undefined,
      });
    });

    this.updater.on("error", (err: Error | string) => {
      const message = typeof err === "string" ? err : err?.message || "Update check failed.";
      this.updateStatus({
        state: "error",
        error: message,
      });
    });

    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkForUpdates();
    }, INITIAL_CHECK_DELAY_MS);

    this.periodicTimer = setInterval(() => {
      void this.checkForUpdates();
    }, PERIODIC_CHECK_INTERVAL_MS);
  }

  async checkForUpdates(): Promise<DesktopUpdateStatus> {
    // A scheduled check must not replace a manual download or a pending restart.
    if (["checking", "available", "downloading", "downloaded"].includes(this.status.state)) {
      return this.getStatus();
    }
    if (!this.isPackaged || !this.updater) {
      return this.updateStatus({
        state: "up_to_date",
        autoUpdateSupported: false,
        lastCheckedAt: new Date().toISOString(),
        error: undefined,
      });
    }
    this.updateStatus({
      state: "checking",
      error: undefined,
      lastCheckedAt: new Date().toISOString(),
    });
    try {
      const result = await this.updater.checkForUpdates();
      if (result === null) {
        return this.updateStatus({ state: "idle", autoUpdateSupported: false });
      }
      return this.getStatus();
    } catch (err: any) {
      return this.updateStatus({
        state: "error",
        error: err?.message || "Failed to check for updates.",
      });
    }
  }

  async downloadUpdate(): Promise<DesktopUpdateStatus> {
    if (!this.isPackaged || !this.updater) {
      return this.getStatus();
    }
    try {
      await this.updater.downloadUpdate();
      return this.getStatus();
    } catch (err: any) {
      return this.updateStatus({
        state: "error",
        error: err?.message || "Failed to download update.",
      });
    }
  }

  quitAndInstall(): { ok: boolean; error?: string } {
    if (!this.isPackaged || !this.updater) {
      return { ok: false, error: "Auto-update is only available in packaged builds." };
    }
    if (this.status.state !== "downloaded") {
      return { ok: false, error: "No downloaded update is ready to install." };
    }
    this.updater.quitAndInstall(false, true);
    return { ok: true };
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }
}
