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
    pickFolder: () => ipcRenderer.invoke("nr:local:pickFolder"),
  },

  localAgent: {
    getCapabilities: () => ipcRenderer.invoke("nr:localAgent:getCapabilities"),
    startRun: (input: StartLocalAgentRunInput) => ipcRenderer.invoke("nr:localAgent:startRun", input),
    cancelRun: (requestId: string) => ipcRenderer.invoke("nr:localAgent:cancelRun", requestId),
    listActiveRuns: () => ipcRenderer.invoke("nr:localAgent:listActiveRuns"),
    getSyncStatus: () => ipcRenderer.invoke("nr:localAgent:getSyncStatus"),
    setSyncEnabled: (enabled: boolean) => ipcRenderer.invoke("nr:localAgent:setSyncEnabled", enabled),
    flushSync: () => ipcRenderer.invoke("nr:localAgent:flushSync"),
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
