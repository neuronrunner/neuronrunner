import { contextBridge, ipcRenderer } from "electron";
import type {
  CloudSyncStatus,
  CreateLocalContainerInput,
  CreatePortForwardInput,
  DesktopAuthTokens,
  DesktopBridgeAPI,
  DesktopNotificationPayload,
  DesktopUpdateStatus,
  DockerInstallProgress,
  LocalAgentStreamEvent,
  LocalAgentTarget,
  LocalBrowserBounds,
  LocalBrowserState,
  LocalTerminalEvent,
  SSHServerProfile,
  ServerProfile,
  StartLocalAgentRunInput,
} from "../shared/bridge-types";

const desktopBridge: DesktopBridgeAPI = {
  isDesktop: true,
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke("nr:app:info"),
  openExternal: (url: string) => ipcRenderer.invoke("nr:app:openExternal", url),
  openDetachedWindow: (route: string, title?: string) =>
    ipcRenderer.invoke("nr:app:openDetachedWindow", route, title),

  window: {
    minimize: () => ipcRenderer.invoke("nr:window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("nr:window:toggleMaximize"),
    close: () => ipcRenderer.invoke("nr:window:close"),
    isMaximized: () => ipcRenderer.invoke("nr:window:isMaximized"),
  },

  profiles: {
    list: () => ipcRenderer.invoke("nr:profiles:list"),
    setActive: (profileId: string) => ipcRenderer.invoke("nr:profiles:setActive", profileId),
    upsert: (profile: Omit<ServerProfile, "id" | "createdAt"> & { id?: string }) =>
      ipcRenderer.invoke("nr:profiles:upsert", profile),
    remove: (profileId: string) => ipcRenderer.invoke("nr:profiles:remove", profileId),
    testConnection: (apiUrl: string) => ipcRenderer.invoke("nr:profiles:testConnection", apiUrl),
  },

  auth: {
    getTokens: (profileId?: string) => ipcRenderer.invoke("nr:auth:getTokens", profileId),
    saveTokens: (tokens: DesktopAuthTokens, profileId?: string) =>
      ipcRenderer.invoke("nr:auth:saveTokens", tokens, profileId),
    clearTokens: (profileId?: string) => ipcRenderer.invoke("nr:auth:clearTokens", profileId),
  },

  oauth: {
    start: (provider, options) => ipcRenderer.invoke("nr:oauth:start", provider, options),
    startMcp: (input) => ipcRenderer.invoke("nr:oauth:startMcp", input),
  },

  notifications: {
    send: (payload: DesktopNotificationPayload) => ipcRenderer.invoke("nr:notifications:send", payload),
    setBadgeCount: (count: number) => ipcRenderer.invoke("nr:notifications:setBadgeCount", count),
  },

  portForwards: {
    list: () => ipcRenderer.invoke("nr:ports:list"),
    create: (input: CreatePortForwardInput) => ipcRenderer.invoke("nr:ports:create", input),
    stop: (id: string) => ipcRenderer.invoke("nr:ports:stop", id),
    start: (id: string) => ipcRenderer.invoke("nr:ports:start", id),
    remove: (id: string) => ipcRenderer.invoke("nr:ports:remove", id),
  },

  ssh: {
    list: () => ipcRenderer.invoke("nr:ssh:list"),
    upsert: (server: Omit<SSHServerProfile, "id" | "createdAt"> & { id?: string }) =>
      ipcRenderer.invoke("nr:ssh:upsert", server),
    remove: (id: string) => ipcRenderer.invoke("nr:ssh:remove", id),
    getPublicKey: () => ipcRenderer.invoke("nr:ssh:getPublicKey"),
    regenerateKey: () => ipcRenderer.invoke("nr:ssh:regenerateKey"),
    importConfigHosts: () => ipcRenderer.invoke("nr:ssh:importConfigHosts"),
    testConnection: (id: string) => ipcRenderer.invoke("nr:ssh:testConnection", id),
    listIdes: () => ipcRenderer.invoke("nr:ssh:listIdes"),
    openInIde: (ideId: string, target: { sshServerId?: string; localPath?: string }) =>
      ipcRenderer.invoke("nr:ssh:openInIde", ideId, target),
  },

  localRuntime: {
    getStatus: () => ipcRenderer.invoke("nr:local:getStatus"),
    start: () => ipcRenderer.invoke("nr:local:start"),
    stop: () => ipcRenderer.invoke("nr:local:stop"),
    installDocker: () => ipcRenderer.invoke("nr:local:installDocker"),
    startDockerDaemon: () => ipcRenderer.invoke("nr:local:startDockerDaemon"),
    listContainers: () => ipcRenderer.invoke("nr:local:listContainers"),
    createContainer: (input: CreateLocalContainerInput) =>
      ipcRenderer.invoke("nr:local:createContainer", input),
    startContainer: (containerName: string) =>
      ipcRenderer.invoke("nr:local:startContainer", containerName),
    stopContainer: (containerName: string) =>
      ipcRenderer.invoke("nr:local:stopContainer", containerName),
    removeContainer: (containerName: string) =>
      ipcRenderer.invoke("nr:local:removeContainer", containerName),
    renameContainer: (containerName: string, newName: string) =>
      ipcRenderer.invoke("nr:local:renameContainer", containerName, newName),
    getDesktopUrl: (containerName: string) =>
      ipcRenderer.invoke("nr:local:getDesktopUrl", containerName),
    resizeDesktop: (containerName: string, width: number, height: number) =>
      ipcRenderer.invoke("nr:local:resizeDesktop", containerName, width, height),
    getMetrics: (target?: LocalAgentTarget | null) =>
      ipcRenderer.invoke("nr:local:getMetrics", target),
    pickFolder: () => ipcRenderer.invoke("nr:local:pickFolder"),
  },

  localAgent: {
    getCapabilities: (target?: LocalAgentTarget | null) =>
      ipcRenderer.invoke("nr:localAgent:getCapabilities", target),
    getQuota: (
      provider: string,
      target?: LocalAgentTarget | null,
      options?: { forceRefresh?: boolean }
    ) => ipcRenderer.invoke("nr:localAgent:getQuota", provider, target, options),
    startRun: (input: StartLocalAgentRunInput) => ipcRenderer.invoke("nr:localAgent:startRun", input),
    cancelRun: (requestId: string) => ipcRenderer.invoke("nr:localAgent:cancelRun", requestId),
    listActiveRuns: () => ipcRenderer.invoke("nr:localAgent:listActiveRuns"),
    getSyncStatus: () => ipcRenderer.invoke("nr:localAgent:getSyncStatus"),
    setSyncEnabled: (enabled: boolean) => ipcRenderer.invoke("nr:localAgent:setSyncEnabled", enabled),
    flushSync: () => ipcRenderer.invoke("nr:localAgent:flushSync"),
  },

  localFs: {
    exportProject: (source: string) => ipcRenderer.invoke("nr:localFs:exportProject", source),
    importProject: (container: string | null, name: string, archive: Uint8Array) =>
      ipcRenderer.invoke("nr:localFs:importProject", container, name, archive),
    getFileHost: () => ipcRenderer.invoke("nr:localFs:getFileHost"),
    list: (rootPath?: string | null) => ipcRenderer.invoke("nr:localFs:list", rootPath),
    read: (filePath: string) => ipcRenderer.invoke("nr:localFs:read", filePath),
    readBase64: (filePath: string) => ipcRenderer.invoke("nr:localFs:readBase64", filePath),
    write: (filePath: string, content: string) => ipcRenderer.invoke("nr:localFs:write", filePath, content),
    writeBase64: (filePath: string, base64: string) => ipcRenderer.invoke("nr:localFs:writeBase64", filePath, base64),
    create: (targetPath: string, isDirectory: boolean) =>
      ipcRenderer.invoke("nr:localFs:create", targetPath, isDirectory),
    rename: (oldPath: string, newPath: string) => ipcRenderer.invoke("nr:localFs:rename", oldPath, newPath),
    remove: (targetPath: string) => ipcRenderer.invoke("nr:localFs:remove", targetPath),
    reveal: (targetPath: string) => ipcRenderer.invoke("nr:localFs:reveal", targetPath),
    lintFile: (filePath: string) => ipcRenderer.invoke("nr:localFs:lintFile", filePath),
  },

  localGit: {
    call: (endpoint: string, params?: Record<string, unknown>) =>
      ipcRenderer.invoke("nr:localGit:call", endpoint, params || {}),
  },

  localTerminal: {
    create: (input: {
      sessionId: string;
      cwd?: string | null;
      containerName?: string | null;
      workdir?: string | null;
      cols?: number;
      rows?: number;
    }) => ipcRenderer.invoke("nr:localTerm:create", input),
    write: (sessionId: string, data: string) => ipcRenderer.invoke("nr:localTerm:write", sessionId, data),
    resize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.invoke("nr:localTerm:resize", sessionId, cols, rows),
    close: (sessionId: string) => ipcRenderer.invoke("nr:localTerm:close", sessionId),
  },

  localBrowser: {
    getState: () => ipcRenderer.invoke("nr:localBrowser:getState"),
    setBounds: (bounds: LocalBrowserBounds) => ipcRenderer.invoke("nr:localBrowser:setBounds", bounds),
    setVisible: (visible: boolean) => ipcRenderer.invoke("nr:localBrowser:setVisible", visible),
    setInteractive: (interactive: boolean) => ipcRenderer.invoke("nr:localBrowser:setInteractive", interactive),
    navigate: (url: string) => ipcRenderer.invoke("nr:localBrowser:navigate", url),
    goBack: () => ipcRenderer.invoke("nr:localBrowser:goBack"),
    goForward: () => ipcRenderer.invoke("nr:localBrowser:goForward"),
    reload: () => ipcRenderer.invoke("nr:localBrowser:reload"),
  },

  updater: {
    getStatus: () => ipcRenderer.invoke("nr:updater:getStatus"),
    checkForUpdates: () => ipcRenderer.invoke("nr:updater:checkForUpdates"),
    downloadUpdate: () => ipcRenderer.invoke("nr:updater:downloadUpdate"),
    quitAndInstall: () => ipcRenderer.invoke("nr:updater:quitAndInstall"),
  },

  events: {
    onOpenControlCenter: (cb: (tab?: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, tab?: string) => cb(tab);
      ipcRenderer.on("nr:event:openControlCenter", listener);
      return () => ipcRenderer.removeListener("nr:event:openControlCenter", listener);
    },
    onNavigate: (cb: (route: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, route: string) => cb(route);
      ipcRenderer.on("nr:event:navigate", listener);
      return () => ipcRenderer.removeListener("nr:event:navigate", listener);
    },
    onProfileChanged: (cb: (profile: ServerProfile) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, profile: ServerProfile) => cb(profile);
      ipcRenderer.on("nr:event:profileChanged", listener);
      return () => ipcRenderer.removeListener("nr:event:profileChanged", listener);
    },
    onWindowMaximizedChange: (cb: (isMaximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, isMaximized: boolean) => cb(Boolean(isMaximized));
      ipcRenderer.on("nr:event:windowMaximizedChange", listener);
      return () => ipcRenderer.removeListener("nr:event:windowMaximizedChange", listener);
    },
    onDockerInstallProgress: (cb: (progress: DockerInstallProgress) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: DockerInstallProgress) => cb(progress);
      ipcRenderer.on("nr:event:dockerInstallProgress", listener);
      return () => ipcRenderer.removeListener("nr:event:dockerInstallProgress", listener);
    },
    onPortForwardsChanged: (cb) => {
      const listener = (_event: Electron.IpcRendererEvent, rules: any) => cb(rules);
      ipcRenderer.on("nr:event:portForwardsChanged", listener);
      return () => ipcRenderer.removeListener("nr:event:portForwardsChanged", listener);
    },
    onLocalAgentStream: (cb: (event: LocalAgentStreamEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, ev: LocalAgentStreamEvent) => cb(ev);
      ipcRenderer.on("nr:event:localAgentStream", listener);
      return () => ipcRenderer.removeListener("nr:event:localAgentStream", listener);
    },
    onLocalTerminalEvent: (cb: (event: LocalTerminalEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, ev: LocalTerminalEvent) => cb(ev);
      ipcRenderer.on("nr:event:localTerminalEvent", listener);
      return () => ipcRenderer.removeListener("nr:event:localTerminalEvent", listener);
    },
    onLocalBrowserStateChanged: (cb: (state: LocalBrowserState) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: LocalBrowserState) => cb(state);
      ipcRenderer.on("nr:event:localBrowserStateChanged", listener);
      return () => ipcRenderer.removeListener("nr:event:localBrowserStateChanged", listener);
    },
    onCloudSyncStatusChanged: (cb: (status: CloudSyncStatus) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: CloudSyncStatus) => cb(status);
      ipcRenderer.on("nr:event:cloudSyncStatusChanged", listener);
      return () => ipcRenderer.removeListener("nr:event:cloudSyncStatusChanged", listener);
    },
    onUpdateStatusChanged: (cb: (status: DesktopUpdateStatus) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: DesktopUpdateStatus) => cb(status);
      ipcRenderer.on("nr:event:updateStatusChanged", listener);
      return () => ipcRenderer.removeListener("nr:event:updateStatusChanged", listener);
    },
  },
};

contextBridge.exposeInMainWorld("nrDesktop", desktopBridge);
