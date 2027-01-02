import path from "node:path";
import { version as desktopVersion } from "../../package.json";
import { app, Menu, safeStorage, shell } from "electron";
import { LoopbackStaticServer } from "./static-server";
import { ProfileStore } from "./profiles/profile-store";
import { AuthKeychain } from "./auth/keychain";
import { OAuthFlowManager } from "./auth/oauth-flow";
import { SSHManager } from "./ssh/ssh-manager";
import { PortForwardManager } from "./tunnel/port-forwarder";
import { LocalDockerRuntime } from "./local-runtime/docker-runtime";
import { LocalAgentManager } from "./local-agent/local-agent-manager";
import { LocalWorkspaceFs } from "./local-workspace/local-fs";
import { LocalWorkspaceGit } from "./local-workspace/local-git";
import { LocalTerminalManager } from "./local-workspace/local-terminal";
import { LocalBrowserManager } from "./local-browser/local-browser-manager";
import { CloudSyncManager } from "./sync/sync-outbox";
import { NotificationManager } from "./integrations/notifications";
import { AppUpdaterManager } from "./integrations/updater";
import { TrayManager } from "./integrations/tray";
import { WindowManager } from "./window-manager";
import { registerIpcHandlers } from "./ipc/handlers";

// Set custom userData directory when explicitly requested (useful for isolated tests)
if (process.env.NR_DESKTOP_USER_DATA) {
  app.setPath("userData", path.resolve(process.env.NR_DESKTOP_USER_DATA));
}

// Register neuronrunner:// deep-link protocol
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient("neuronrunner", process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient("neuronrunner");
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

const appRootDir = path.resolve(__dirname, "..", "..");
const rendererDir = path.join(appRootDir, "out", "renderer");
const preloadPath = path.join(appRootDir, "out", "preload", "index.cjs");
const iconPath = path.join(appRootDir, "assets", "icon.png");
const trayIconPath = path.join(appRootDir, "assets", "tray-icon.png");

let staticServer: LoopbackStaticServer | null = null;
let portForwards: PortForwardManager | null = null;
let trayManager: TrayManager | null = null;
let windowManager: WindowManager | null = null;
let oauthManager: OAuthFlowManager | null = null;
let cloudSyncManager: CloudSyncManager | null = null;
let localAgentManager: LocalAgentManager | null = null;
let localTerminalManager: LocalTerminalManager | null = null;
let localBrowserManager: LocalBrowserManager | null = null;
let localRuntimeManager: LocalDockerRuntime | null = null;
let appUpdaterManager: AppUpdaterManager | null = null;

function buildAppMenu(windows: WindowManager): void {
  const isMac = process.platform === "darwin";
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              {
                label: "Desktop Control Center...",
                accelerator: "CmdOrCtrl+Shift+D",
                click: () => windows.sendToMain("nr:event:openControlCenter", "servers"),
              },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "Desktop Control Center",
          accelerator: "CmdOrCtrl+Shift+D",
          click: () => windows.sendToMain("nr:event:openControlCenter", "servers"),
        },
        {
          label: "SSH Servers",
          click: () => windows.sendToMain("nr:event:openControlCenter", "ssh"),
        },
        {
          label: "Port Forwarding",
          click: () => windows.sendToMain("nr:event:openControlCenter", "ports"),
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function handleProtocolArgs(argv: string[]): void {
  const deepLink = argv.find((arg) => arg.startsWith("neuronrunner://"));
  if (deepLink && oauthManager) {
    oauthManager.handleDeepLink(deepLink);
    windowManager?.focusMainWindow();
  }
}

app.on("second-instance", (_event, argv) => {
  handleProtocolArgs(argv);
  windowManager?.focusMainWindow();
});

app.on("open-url", (event, url) => {
  event.preventDefault();
  oauthManager?.handleDeepLink(url);
  windowManager?.focusMainWindow();
});

app.whenReady().then(async () => {
  const userDataDir = app.getPath("userData");
  const profileStore = new ProfileStore(userDataDir);
  const keychain = new AuthKeychain(userDataDir, safeStorage);
  oauthManager = new OAuthFlowManager(async (url) => {
    await shell.openExternal(url);
  });
  const ssh = new SSHManager(userDataDir);
  portForwards = new PortForwardManager(ssh, (rules) => {
    trayManager?.refreshMenu();
    windowManager?.sendToAll("nr:event:portForwardsChanged", rules);
  });
  const localRuntime = new LocalDockerRuntime({
    coreRootDir: path.resolve(appRootDir, ".."),
  });
  localRuntimeManager = localRuntime;

  staticServer = new LoopbackStaticServer({
    rendererDir,
    preferredPort: Number(process.env.NR_DESKTOP_PORT || 41937),
    getActiveProfile: () => profileStore.getActive(),
  });
  const origin = await staticServer.start();
  console.log(`[neuronrunner-desktop] Renderer server listening on ${origin}`);

  windowManager = new WindowManager(userDataDir, preloadPath, iconPath, () => staticServer?.origin || "");

  const notifications = new NotificationManager(iconPath, (route) => {
    windowManager?.focusMainWindow();
    if (route) {
      windowManager?.sendToMain("nr:event:navigate", route);
    }
  });

  const getSyncCredentials = () => {
    const active = profileStore.getActive();
    const tokens = keychain.getTokens(active.id);
    if (!active.apiUrl || !tokens?.token) return null;
    return { apiUrl: active.apiUrl, token: tokens.token };
  };

  cloudSyncManager = new CloudSyncManager({
    userDataDir,
    getCredentials: getSyncCredentials,
    onStatusChanged: (status) => {
      windowManager?.sendToAll("nr:event:cloudSyncStatusChanged", status);
    },
    onViewerCountChange: (requestId, viewers) => {
      localAgentManager?.handleViewerCountChange(requestId, viewers);
    },
    onRemoteCancel: (requestId) => {
      localAgentManager?.handleRemoteCancel(requestId);
    },
  });

  localBrowserManager = new LocalBrowserManager({
    getMainWindow: () => windowManager?.getMainWindow() ?? null,
    onStateChange: (state) => {
      windowManager?.sendToAll("nr:event:localBrowserStateChanged", state);
    },
  });

  localAgentManager = new LocalAgentManager({
    userDataDir,
    cloudSync: cloudSyncManager,
    getSyncCredentials,
    getLocalBrowserEndpoint: () => localBrowserManager!.ensureControlServer(),
    onStreamEvent: (ev) => {
      windowManager?.sendToAll("nr:event:localAgentStream", ev);
    },
    onRunFinished: ({ conversationId, status, title }) => {
      const mainWin = windowManager?.getMainWindow();
      if (!mainWin || !mainWin.isFocused()) {
        notifications.send({
          title: status === "completed" ? "Local agent finished" : status === "canceled" ? "Local agent canceled" : "Local agent failed",
          body: title || "Local agent run finished",
          route: `/chat/${conversationId}`,
        });
      }
    },
  });

  cloudSyncManager.ensureControlLink();
  void cloudSyncManager.flush();

  appUpdaterManager = new AppUpdaterManager({
    // Launching the main script directly makes app.getVersion() report Electron in development.
    currentVersion: app.isPackaged ? app.getVersion() : `${desktopVersion}-dev`,
    isPackaged: app.isPackaged,
    onStatusChanged: (status) => {
      windowManager?.sendToAll("nr:event:updateStatusChanged", status);
    },
  });
  appUpdaterManager.init();

  trayManager = new TrayManager(trayIconPath, {
    getActiveProfile: () => profileStore.getActive(),
    getActiveForwardCount: () => portForwards?.activeCount() || 0,
    onShowMainWindow: () => windowManager?.focusMainWindow(),
    onToggleMainWindow: () => windowManager?.toggleMainWindow(),
    onOpenControlCenter: (tab) => {
      windowManager?.focusMainWindow();
      windowManager?.sendToMain("nr:event:openControlCenter", tab || "servers");
    },
    onQuit: () => {
      app.quit();
    },
  });

  const localFs = new LocalWorkspaceFs();
  const localGit = new LocalWorkspaceGit({ getSyncCredentials });
  localTerminalManager = new LocalTerminalManager((ev) => {
    windowManager?.sendToAll("nr:event:localTerminalEvent", ev);
  });

  registerIpcHandlers({
    profileStore,
    keychain,
    oauth: oauthManager,
    portForwards,
    ssh,
    localRuntime,
    localAgent: localAgentManager,
    localFs,
    localGit,
    localTerminal: localTerminalManager,
    localBrowser: localBrowserManager,
    cloudSync: cloudSyncManager,
    notifications,
    updater: appUpdaterManager,
    tray: trayManager,
    windows: windowManager,
    getLoopbackOrigin: () => staticServer?.origin || "",
  });

  buildAppMenu(windowManager);
  trayManager.init();
  windowManager.createMainWindow();

  handleProtocolArgs(process.argv);

  app.on("activate", () => {
    windowManager?.focusMainWindow();
  });
});

let isCleaningUpQuit = false;

app.on("before-quit", (event) => {
  if (isCleaningUpQuit) return;
  event.preventDefault();
  isCleaningUpQuit = true;
  trayManager?.dispose();
  oauthManager?.cancelPending();
  cloudSyncManager?.dispose();
  appUpdaterManager?.dispose();
  localTerminalManager?.closeAll();
  localBrowserManager?.dispose();
  localRuntimeManager?.dispose();
  void Promise.allSettled([
    localAgentManager ? localAgentManager.stopAll() : Promise.resolve(),
    portForwards ? portForwards.stopAll() : Promise.resolve(),
    staticServer ? staticServer.stop() : Promise.resolve(),
  ]).finally(() => {
    app.exit(0);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
