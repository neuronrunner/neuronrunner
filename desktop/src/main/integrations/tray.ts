import { Menu, Tray, globalShortcut, nativeImage } from "electron";
import type { ServerProfile } from "../../shared/bridge-types";

export interface TrayCallbacks {
  getActiveProfile: () => ServerProfile;
  getActiveForwardCount: () => number;
  onShowMainWindow: () => void;
  onToggleMainWindow: () => void;
  onOpenControlCenter: (tab?: string) => void;
  onQuit: () => void;
}

export class TrayManager {
  private tray: Tray | null = null;
  private shortcutRegistered = false;

  constructor(
    private readonly iconPath: string,
    private readonly callbacks: TrayCallbacks
  ) {}

  init(): void {
    try {
      const img = nativeImage.createFromPath(this.iconPath);
      const resized = img.isEmpty() ? img : img.resize({ width: 20, height: 20 });
      this.tray = new Tray(resized);
      this.tray.setToolTip("Neuron Runner Desktop");
      this.tray.on("click", () => this.callbacks.onToggleMainWindow());
      this.refreshMenu();
    } catch {
      // Some minimal Linux WMs do not expose a system tray; degrade gracefully
      this.tray = null;
    }

    try {
      this.shortcutRegistered = globalShortcut.register("CommandOrControl+Shift+N", () => {
        this.callbacks.onToggleMainWindow();
      });
    } catch {
      this.shortcutRegistered = false;
    }
  }

  refreshMenu(): void {
    if (!this.tray) return;
    const profile = this.callbacks.getActiveProfile();
    const activeForwards = this.callbacks.getActiveForwardCount();

    const menu = Menu.buildFromTemplate([
      {
        label: `Neuron Runner (${profile.name})`,
        enabled: false,
      },
      {
        label: `Port Forwards: ${activeForwards} active`,
        click: () => this.callbacks.onOpenControlCenter("ports"),
      },
      { type: "separator" },
      {
        label: "Show Window",
        click: () => this.callbacks.onShowMainWindow(),
      },
      {
        label: "Desktop Control Center",
        click: () => this.callbacks.onOpenControlCenter("servers"),
      },
      {
        label: "SSH Servers",
        click: () => this.callbacks.onOpenControlCenter("ssh"),
      },
      {
        label: "Local Runtime",
        click: () => this.callbacks.onOpenControlCenter("local"),
      },
      { type: "separator" },
      {
        label: "Quit Neuron Runner",
        click: () => this.callbacks.onQuit(),
      },
    ]);

    this.tray.setContextMenu(menu);
  }

  dispose(): void {
    if (this.shortcutRegistered) {
      globalShortcut.unregister("CommandOrControl+Shift+N");
      this.shortcutRegistered = false;
    }
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
