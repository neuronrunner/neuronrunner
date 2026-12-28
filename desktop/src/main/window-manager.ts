import fs from "node:fs";
import path from "node:path";
import { BrowserWindow, Menu, shell, type Rectangle } from "electron";

interface WindowState {
  bounds: Rectangle;
  isMaximized: boolean;
}

const DEFAULT_BOUNDS: Rectangle = {
  x: 80,
  y: 40,
  width: 1380,
  height: 840,
};

const ALLOWED_OAUTH_POPUP_FRAMES = new Set([
  "neuronrunner_mcp_oauth",
  "neuronrunner_github_connection",
  "neuronrunner_gitlab_connection",
]);

export function isAllowedExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

export function isAllowedOAuthPopupNavigation(rawUrl: string, loopbackOrigin: string): boolean {
  if (!rawUrl || rawUrl === "about:blank") return true;
  if (isSameLoopbackOrigin(rawUrl, loopbackOrigin)) return true;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isOAuthPopupRequest(rawUrl: string, frameName: string): boolean {
  if (!ALLOWED_OAUTH_POPUP_FRAMES.has(frameName)) return false;
  return !rawUrl || rawUrl === "about:blank" || /^https:\/\//i.test(rawUrl);
}

export function isSameLoopbackOrigin(rawUrl: string, loopbackOrigin: string): boolean {
  if (!rawUrl || !loopbackOrigin) return false;
  try {
    return new URL(rawUrl).origin === new URL(loopbackOrigin).origin;
  } catch {
    return false;
  }
}

export class WindowManager {
  private mainWindow: BrowserWindow | null = null;
  private readonly detachedWindows = new Set<BrowserWindow>();
  private readonly statePath: string;
  private saveStateTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    userDataDir: string,
    private readonly preloadPath: string,
    private readonly iconPath: string,
    private readonly getLoopbackOrigin: () => string
  ) {
    this.statePath = path.join(userDataDir, "window-state.json");
  }

  getMainWindow(): BrowserWindow | null {
    return this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : null;
  }

  private loadState(): WindowState {
    if (!fs.existsSync(this.statePath)) {
      return { bounds: DEFAULT_BOUNDS, isMaximized: false };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<WindowState>;
      if (
        parsed.bounds &&
        typeof parsed.bounds.width === "number" &&
        typeof parsed.bounds.height === "number" &&
        parsed.bounds.width >= 600 &&
        parsed.bounds.height >= 450
      ) {
        return {
          bounds: parsed.bounds,
          isMaximized: Boolean(parsed.isMaximized),
        };
      }
    } catch {
      // Fallback to defaults
    }
    return { bounds: DEFAULT_BOUNDS, isMaximized: false };
  }

  private saveState(win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    try {
      const state: WindowState = {
        bounds: win.isMaximized() ? win.getNormalBounds() : win.getBounds(),
        isMaximized: win.isMaximized(),
      };
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(state, null, 2));
    } catch {
      // Ignore persistence errors
    }
  }

  private scheduleSaveState(win: BrowserWindow): void {
    if (this.saveStateTimer) {
      clearTimeout(this.saveStateTimer);
    }
    this.saveStateTimer = setTimeout(() => {
      this.saveStateTimer = null;
      this.saveState(win);
    }, 300);
  }

  private flushSaveState(win: BrowserWindow): void {
    if (this.saveStateTimer) {
      clearTimeout(this.saveStateTimer);
      this.saveStateTimer = null;
    }
    this.saveState(win);
  }

  private attachOAuthPopupSecurity(childWin: BrowserWindow): void {
    childWin.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    childWin.webContents.on("will-navigate", (event, url) => {
      const origin = this.getLoopbackOrigin();
      if (isAllowedOAuthPopupNavigation(url, origin)) return;
      event.preventDefault();
    });
  }

  private attachSecurityAndContextMenu(win: BrowserWindow): void {
    win.webContents.setWindowOpenHandler(({ url, frameName }) => {
      const origin = this.getLoopbackOrigin();
      if (isSameLoopbackOrigin(url, origin)) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            backgroundColor: "#050508",
            autoHideMenuBar: true,
            webPreferences: {
              preload: this.preloadPath,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      if (isOAuthPopupRequest(url, frameName)) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 580,
            height: 760,
            backgroundColor: "#050508",
            autoHideMenuBar: true,
            webPreferences: {
              // Never attach preload IPC to third-party OAuth provider pages
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    win.webContents.on("did-create-window", (childWin, details) => {
      if (isOAuthPopupRequest(details.url, details.frameName)) {
        this.attachOAuthPopupSecurity(childWin);
      } else {
        this.attachSecurityAndContextMenu(childWin);
      }
    });

    win.webContents.on("will-navigate", (event, url) => {
      const origin = this.getLoopbackOrigin();
      if (isSameLoopbackOrigin(url, origin)) return;
      event.preventDefault();
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
    });

    win.webContents.on("context-menu", (_event, params) => {
      const menuItems: Electron.MenuItemConstructorOptions[] = [];
      if (params.isEditable) {
        menuItems.push(
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" }
        );
      } else if (params.selectionText) {
        menuItems.push({ role: "copy" });
      }
      if (params.linkURL && isAllowedExternalUrl(params.linkURL)) {
        if (menuItems.length > 0) menuItems.push({ type: "separator" });
        menuItems.push({
          label: "Open Link in System Browser",
          click: () => void shell.openExternal(params.linkURL),
        });
      }
      if (menuItems.length > 0) menuItems.push({ type: "separator" });
      menuItems.push(
        { role: "reload" },
        {
          label: "Inspect Element",
          click: () => win.webContents.inspectElement(params.x, params.y),
        }
      );
      Menu.buildFromTemplate(menuItems).popup({ window: win });
    });
  }

  private attachWindowStateEvents(win: BrowserWindow): void {
    const emitMaximized = () => {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send("nr:event:windowMaximizedChange", win.isMaximized());
      }
    };
    win.on("maximize", emitMaximized);
    win.on("unmaximize", emitMaximized);
    win.on("enter-full-screen", emitMaximized);
    win.on("leave-full-screen", emitMaximized);
  }

  private getChromeWindowOptions(): Partial<Electron.BrowserWindowConstructorOptions> {
    if (process.platform === "darwin") {
      return {
        titleBarStyle: "hiddenInset",
        trafficLightPosition: { x: 14, y: 10 },
      };
    }
    return {
      frame: false,
    };
  }

  createMainWindow(): BrowserWindow {
    const existing = this.getMainWindow();
    if (existing) {
      this.focusMainWindow();
      return existing;
    }

    const saved = this.loadState();
    const win = new BrowserWindow({
      ...saved.bounds,
      minWidth: 900,
      minHeight: 600,
      title: "Neuron Runner",
      icon: this.iconPath,
      backgroundColor: "#050508",
      autoHideMenuBar: true,
      ...this.getChromeWindowOptions(),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
      },
    });

    this.mainWindow = win;
    this.attachSecurityAndContextMenu(win);
    this.attachWindowStateEvents(win);

    if (saved.isMaximized) {
      win.maximize();
    }

    const persistBounds = () => this.scheduleSaveState(win);
    win.on("resize", persistBounds);
    win.on("move", persistBounds);
    win.on("close", () => {
      this.flushSaveState(win);
    });
    win.on("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
    });

    const origin = this.getLoopbackOrigin();
    void win.loadURL(origin);
    return win;
  }

  createDetachedWindow(route: string, title?: string): BrowserWindow {
    const cleanRoute = route.startsWith("/") ? route : `/${route}`;
    const win = new BrowserWindow({
      width: 1120,
      height: 740,
      minWidth: 640,
      minHeight: 420,
      title: title || "Neuron Runner",
      icon: this.iconPath,
      backgroundColor: "#050508",
      autoHideMenuBar: true,
      ...this.getChromeWindowOptions(),
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    this.detachedWindows.add(win);
    this.attachSecurityAndContextMenu(win);
    this.attachWindowStateEvents(win);
    win.on("closed", () => {
      this.detachedWindows.delete(win);
    });

    void win.loadURL(`${this.getLoopbackOrigin()}${cleanRoute}`);
    return win;
  }

  focusMainWindow(): void {
    const win = this.getMainWindow();
    if (!win) {
      this.createMainWindow();
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  toggleMainWindow(): void {
    const win = this.getMainWindow();
    if (!win) {
      this.createMainWindow();
      return;
    }
    if (win.isVisible() && win.isFocused()) {
      win.hide();
    } else {
      this.focusMainWindow();
    }
  }

  reloadAllWindows(): void {
    const origin = this.getLoopbackOrigin();
    const main = this.getMainWindow();
    if (main && origin) {
      void main.loadURL(origin);
    }
    for (const win of this.detachedWindows) {
      if (!win.isDestroyed()) {
        win.webContents.reload();
      }
    }
  }

  sendToMain(channel: string, ...args: unknown[]): void {
    const win = this.getMainWindow();
    if (win && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, ...args);
    }
  }

  sendToAll(channel: string, ...args: unknown[]): void {
    this.sendToMain(channel, ...args);
    for (const win of this.detachedWindows) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send(channel, ...args);
      }
    }
  }
}
