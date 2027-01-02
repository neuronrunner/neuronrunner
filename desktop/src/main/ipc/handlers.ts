import { exportProject, importProject } from "../local-workspace/project-transfer";
import { parseDockerFsUri } from "../local-workspace/local-fs";
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import type {
  CreateLocalContainerInput,
  CreatePortForwardInput,
  DesktopAppInfo,
  DesktopAuthTokens,
  DesktopNotificationPayload,
  SSHServerProfile,
  ServerProfile,
  LocalAgentTarget,
  LocalBrowserBounds,
  StartLocalAgentRunInput,
} from "../../shared/bridge-types";
import type { ProfileStore } from "../profiles/profile-store";
import type { AuthKeychain } from "../auth/keychain";
import type { OAuthFlowManager } from "../auth/oauth-flow";
import type { PortForwardManager } from "../tunnel/port-forwarder";
import type { SSHManager } from "../ssh/ssh-manager";
import type { LocalDockerRuntime } from "../local-runtime/docker-runtime";
import type { LocalAgentManager } from "../local-agent/local-agent-manager";
import { getFileHost, type LocalWorkspaceFs } from "../local-workspace/local-fs";
import type { LocalWorkspaceGit } from "../local-workspace/local-git";
import { lintLocalFile } from "../local-workspace/local-linter";
import type { LocalTerminalManager } from "../local-workspace/local-terminal";
import type { LocalBrowserManager } from "../local-browser/local-browser-manager";
import type { CloudSyncManager } from "../sync/sync-outbox";
import type { NotificationManager } from "../integrations/notifications";
import type { AppUpdaterManager } from "../integrations/updater";
import type { TrayManager } from "../integrations/tray";
import { isAllowedExternalUrl, type WindowManager } from "../window-manager";

export interface IPCServices {
  profileStore: ProfileStore;
  keychain: AuthKeychain;
  oauth: OAuthFlowManager;
  portForwards: PortForwardManager;
  ssh: SSHManager;
  localRuntime: LocalDockerRuntime;
  localAgent: LocalAgentManager;
  localFs: LocalWorkspaceFs;
  localGit: LocalWorkspaceGit;
  localTerminal: LocalTerminalManager;
  localBrowser?: LocalBrowserManager;
  cloudSync: CloudSyncManager;
  notifications: NotificationManager;
  updater: AppUpdaterManager;
  tray: TrayManager;
  windows: WindowManager;
  getLoopbackOrigin: () => string;
}

export function registerIpcHandlers(services: IPCServices): void {
  ipcMain.handle("nr:app:info", (): DesktopAppInfo => ({
    version: services.updater.getStatus().currentVersion,
    electronVersion: process.versions.electron || "",
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    loopbackOrigin: services.getLoopbackOrigin(),
    activeProfileId: services.profileStore.getActive().id,
  }));

  ipcMain.handle("nr:app:openExternal", async (_event, rawUrl: string) => {
    if (typeof rawUrl !== "string" || !isAllowedExternalUrl(rawUrl)) {
      return { ok: false, error: "Blocked external URL protocol." };
    }
    await shell.openExternal(rawUrl);
    return { ok: true };
  });

  ipcMain.handle("nr:app:openDetachedWindow", (_event, route: string, title?: string) => {
    if (typeof route !== "string") return { ok: false };
    services.windows.createDetachedWindow(route, title);
    return { ok: true };
  });

  // ─── Window Controls ───────────────────────────────────────────────────
  ipcMain.handle("nr:window:minimize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? services.windows.getMainWindow();
    win?.minimize();
  });

  ipcMain.handle("nr:window:toggleMaximize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? services.windows.getMainWindow();
    if (!win) return false;
    if (win.isMaximized()) {
      win.unmaximize();
      return false;
    }
    win.maximize();
    return true;
  });

  ipcMain.handle("nr:window:close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? services.windows.getMainWindow();
    win?.close();
  });

  ipcMain.handle("nr:window:isMaximized", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? services.windows.getMainWindow();
    return win?.isMaximized() ?? false;
  });

  // ─── Profiles ──────────────────────────────────────────────────────────
  ipcMain.handle("nr:profiles:list", () => services.profileStore.list());

  ipcMain.handle("nr:profiles:setActive", (_event, profileId: string) => {
    try {
      const profile = services.profileStore.setActive(profileId);
      services.tray.refreshMenu();
      services.windows.sendToMain("nr:event:profileChanged", profile);
      // Reload window so /config.js injects the newly selected API_URL cleanly
      setTimeout(() => services.windows.reloadAllWindows(), 150);
      return { ok: true, profile, reloadRequired: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to switch profile." };
    }
  });

  ipcMain.handle(
    "nr:profiles:upsert",
    (_event, input: Omit<ServerProfile, "id" | "createdAt"> & { id?: string }) => {
      try {
        const profile = services.profileStore.upsert(input);
        services.tray.refreshMenu();
        return { ok: true, profile };
      } catch (err: any) {
        return { ok: false, error: err?.message || "Failed to save profile." };
      }
    }
  );

  ipcMain.handle("nr:profiles:remove", (_event, profileId: string) => {
    try {
      services.profileStore.remove(profileId);
      services.keychain.clearTokens(profileId);
      services.tray.refreshMenu();
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to remove profile." };
    }
  });

  ipcMain.handle("nr:profiles:testConnection", (_event, apiUrl: string) => {
    return services.profileStore.testConnection(apiUrl);
  });

  // ─── Auth Keychain ─────────────────────────────────────────────────────
  ipcMain.handle("nr:auth:getTokens", (_event, profileId?: string) => {
    const id = profileId || services.profileStore.getActive().id;
    return services.keychain.getTokens(id);
  });

  ipcMain.handle("nr:auth:saveTokens", (_event, tokens: DesktopAuthTokens, profileId?: string) => {
    const id = profileId || services.profileStore.getActive().id;
    const { encrypted } = services.keychain.saveTokens(id, tokens);
    services.cloudSync.ensureControlLink();
    void services.cloudSync.flush();
    return { ok: true, encrypted };
  });

  ipcMain.handle("nr:auth:clearTokens", (_event, profileId?: string) => {
    const id = profileId || services.profileStore.getActive().id;
    services.keychain.clearTokens(id);
    services.cloudSync.disconnectControlLink();
    return { ok: true };
  });

  // ─── System Browser OAuth ──────────────────────────────────────────────
  ipcMain.handle(
    "nr:oauth:start",
    async (
      _event,
      provider: "google" | "github",
      options?: { apiUrl?: string; googleClientId?: string }
    ) => {
      const active = services.profileStore.getActive();
      return services.oauth.start(provider, {
        apiUrl: options?.apiUrl || active.apiUrl,
        googleClientId: options?.googleClientId || active.googleClientId,
      });
    }
  );

  ipcMain.handle(
    "nr:oauth:startMcp",
    async (
      _event,
      input: {
        serverUuid: string;
        clientId?: string;
        clientSecret?: string;
        apiUrl?: string;
        authToken?: string;
      }
    ) => {
      const serverUuid = String(input?.serverUuid || "").trim();
      if (!/^[0-9a-fA-F-]{8,64}$/.test(serverUuid)) {
        return { ok: false, error: "Invalid MCP server identifier." };
      }
      const active = services.profileStore.getActive();
      const apiBase = String(active.apiUrl || "").replace(/\/+$/, "");
      let parsedApiBase: URL;
      try {
        parsedApiBase = new URL(apiBase);
      } catch {
        return { ok: false, error: "Active server profile has an invalid API URL." };
      }
      const isAllowedApiOrigin =
        parsedApiBase.protocol === "https:" ||
        (parsedApiBase.protocol === "http:" &&
          (parsedApiBase.hostname === "127.0.0.1" ||
            parsedApiBase.hostname === "localhost" ||
            parsedApiBase.hostname === "::1"));
      if (!isAllowedApiOrigin) {
        return { ok: false, error: "Active server profile API URL must use HTTPS or localhost." };
      }
      const keychainToken = services.keychain.getTokens(active.id)?.token;
      const bearer = String(keychainToken || input?.authToken || "").trim();
      if (!bearer) {
        return { ok: false, error: "Sign in to connect this MCP server." };
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch(`${apiBase}/mcp/${encodeURIComponent(serverUuid)}/oauth/start/`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bearer}`,
          },
          body: JSON.stringify({
            flow: "mobile",
            client_id: input?.clientId || "",
            client_secret: input?.clientSecret || "",
          }),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, any>;
        if (!res.ok) {
          return {
            ok: false,
            error: data?.error || data?.detail || `OAuth start failed (HTTP ${res.status}).`,
            error_code: data?.error_code,
          };
        }
        const authUrl = String(data?.authorization_url || "");
        const state = String(data?.state || "");
        const attemptId = String(data?.attempt_id || "");
        let parsed: URL;
        try {
          parsed = new URL(authUrl);
        } catch {
          return { ok: false, error: "The provider returned an invalid authorization URL." };
        }
        if (parsed.protocol !== "https:" || !state || parsed.searchParams.get("state") !== state) {
          return { ok: false, error: "The provider returned an invalid authorization URL." };
        }
        await shell.openExternal(parsed.href);
        return {
          ok: true,
          authorization_url: parsed.href,
          state,
          attempt_id: attemptId,
        };
      } catch (err: any) {
        const msg =
          err?.name === "AbortError"
            ? "Timed out contacting the server to start MCP OAuth."
            : err?.message || "Could not start MCP OAuth flow.";
        return { ok: false, error: msg };
      } finally {
        clearTimeout(timeout);
      }
    }
  );

  // ─── Notifications ─────────────────────────────────────────────────────
  ipcMain.handle("nr:notifications:send", (_event, payload: DesktopNotificationPayload) => {
    return services.notifications.send(payload);
  });

  ipcMain.handle("nr:notifications:setBadgeCount", (_event, count: number) => {
    return services.notifications.setBadgeCount(count);
  });

  // ─── Port Forwarding ───────────────────────────────────────────────────
  ipcMain.handle("nr:ports:list", () => services.portForwards.list());

  ipcMain.handle("nr:ports:create", async (_event, input: CreatePortForwardInput) => {
    const result = await services.portForwards.create(input);
    services.tray.refreshMenu();
    return result;
  });

  ipcMain.handle("nr:ports:stop", async (_event, id: string) => {
    const result = await services.portForwards.stop(id);
    services.tray.refreshMenu();
    return result;
  });

  ipcMain.handle("nr:ports:start", async (_event, id: string) => {
    const result = await services.portForwards.start(id);
    services.tray.refreshMenu();
    return result;
  });

  ipcMain.handle("nr:ports:remove", async (_event, id: string) => {
    const result = await services.portForwards.remove(id);
    services.tray.refreshMenu();
    return result;
  });

  // ─── SSH Servers ───────────────────────────────────────────────────────
  ipcMain.handle("nr:ssh:list", () => services.ssh.list());

  ipcMain.handle(
    "nr:ssh:upsert",
    (_event, server: Omit<SSHServerProfile, "id" | "createdAt"> & { id?: string }) => {
      try {
        return { ok: true, server: services.ssh.upsert(server) };
      } catch (err: any) {
        return { ok: false, error: err?.message || "Failed to save SSH server." };
      }
    }
  );

  ipcMain.handle("nr:ssh:remove", (_event, id: string) => {
    try {
      services.ssh.remove(id);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to remove SSH server." };
    }
  });

  ipcMain.handle("nr:ssh:getPublicKey", () => {
    try {
      return { ok: true, ...services.ssh.ensureGeneratedKey(false) };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to load SSH public key." };
    }
  });

  ipcMain.handle("nr:ssh:regenerateKey", () => {
    try {
      return { ok: true, ...services.ssh.ensureGeneratedKey(true) };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to regenerate SSH key." };
    }
  });

  ipcMain.handle("nr:ssh:importConfigHosts", () => services.ssh.importConfigHosts());

  ipcMain.handle("nr:ssh:testConnection", (_event, id: string) => services.ssh.testConnection(id));

  ipcMain.handle("nr:ssh:listIdes", () => services.ssh.detectInstalledIDEs());

  ipcMain.handle(
    "nr:ssh:openInIde",
    (_event, ideId: string, target: { sshServerId?: string; localPath?: string }) => {
      return services.ssh.openInIde(ideId, target);
    }
  );

  // ─── Local Docker Runtime ──────────────────────────────────────────────
  ipcMain.handle("nr:local:getStatus", () => services.localRuntime.getStatus());
  ipcMain.handle("nr:local:start", () => services.localRuntime.start());
  ipcMain.handle("nr:local:stop", () => services.localRuntime.stop());
  ipcMain.handle("nr:local:installDocker", () => {
    return services.localRuntime.installDocker((progress) => {
      services.windows.sendToAll("nr:event:dockerInstallProgress", progress);
    });
  });
  ipcMain.handle("nr:local:startDockerDaemon", () => {
    return services.localRuntime.startDockerDaemon((progress) => {
      services.windows.sendToAll("nr:event:dockerInstallProgress", progress);
    });
  });
  ipcMain.handle("nr:local:listContainers", () => services.localRuntime.listContainers());
  ipcMain.handle("nr:local:createContainer", (_event, input: CreateLocalContainerInput) => {
    return services.localRuntime.createContainer(input);
  });
  ipcMain.handle("nr:local:startContainer", (_event, containerName: string) => {
    return services.localRuntime.startContainer(containerName);
  });
  ipcMain.handle("nr:local:stopContainer", (_event, containerName: string) => {
    return services.localRuntime.stopContainer(containerName);
  });
  ipcMain.handle("nr:local:removeContainer", (_event, containerName: string) => {
    return services.localRuntime.removeContainer(containerName);
  });
  ipcMain.handle("nr:local:renameContainer", (_event, containerName: string, newName: string) => {
    return services.localRuntime.renameContainer(containerName, newName);
  });
  ipcMain.handle("nr:local:getDesktopUrl", (_event, containerName: string) => {
    return services.localRuntime.getDesktopUrl(containerName);
  });

  ipcMain.handle("nr:local:resizeDesktop", (_event, containerName: string, width: number, height: number) => {
    return services.localRuntime.resizeDesktop(containerName, width, height);
  });
  ipcMain.handle("nr:local:getMetrics", (_event, target?: LocalAgentTarget | null) => {
    return services.localRuntime.getMetrics(target);
  });
  ipcMain.handle("nr:local:pickFolder", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? services.windows.getMainWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: "Select Workspace Folder to Mount (/workspace)",
          properties: ["openDirectory", "createDirectory"],
        })
      : await dialog.showOpenDialog({
          title: "Select Workspace Folder to Mount (/workspace)",
          properties: ["openDirectory", "createDirectory"],
        });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    return { ok: true, path: res.filePaths[0] };
  });

  // ─── Local Agent & On-Demand Cloud Sync ────────────────────────────────
  ipcMain.handle("nr:localAgent:getCapabilities", (_event, target?: LocalAgentTarget | null) =>
    services.localAgent.getCapabilities(target),
  );
  ipcMain.handle(
    "nr:localAgent:getQuota",
    (_event, provider: string, target?: LocalAgentTarget | null, options?: { forceRefresh?: boolean }) =>
      services.localAgent.getQuota(provider, target, options),
  );
  ipcMain.handle("nr:localAgent:startRun", (_event, input: StartLocalAgentRunInput) => {
    return services.localAgent.startRun(input);
  });
  ipcMain.handle("nr:localAgent:cancelRun", (_event, requestId: string) => {
    return services.localAgent.cancelRun(requestId);
  });
  ipcMain.handle("nr:localAgent:listActiveRuns", () => services.localAgent.listActiveRuns());
  ipcMain.handle("nr:localAgent:getSyncStatus", () => services.cloudSync.getStatus());
  ipcMain.handle("nr:localAgent:setSyncEnabled", (_event, enabled: boolean) => {
    return services.cloudSync.setEnabled(Boolean(enabled));
  });
  ipcMain.handle("nr:localAgent:flushSync", () => services.cloudSync.flush());

  // ─── Local Computer Filesystem, Git & Terminal ─────────────────────────
  async function requireRunningContainer(name: string) {
    const result = await services.localRuntime.listContainers();
    if (!result.ok || !result.containers?.some(c => c.containerName === name && c.state === "running")) {
      throw new Error("Start the Desktop container first.");
    }
  }
  ipcMain.handle("nr:localFs:exportProject", async (_event, source: string) => {
    const docker = parseDockerFsUri(source);
    if (docker) await requireRunningContainer(docker.containerName);
    const choice = await dialog.showMessageBox({
      message: "Allow project transfer?",
      detail: source + "\nThis includes hidden files, Git history and any secrets in this directory.",
      buttons: ["Cancel", "Allow transfer"], cancelId: 0, defaultId: 0,
    });
    return choice.response === 1 ? exportProject(source) : null;
  });
  ipcMain.handle("nr:localFs:importProject", async (_event, container: string | null, name: string, archive: Uint8Array) => {
    if (container) {
      await requireRunningContainer(container);
      return importProject(`docker://${container}/workspace`, name, archive);
    }
    const result = await dialog.showOpenDialog({
      title: "Select parent folder for " + name, properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return importProject(result.filePaths[0], name, archive);
  });
  ipcMain.handle("nr:localFs:getFileHost", () => getFileHost());
  ipcMain.handle("nr:localFs:list", (_event, rootPath?: string | null) =>
    services.localFs.list(rootPath),
  );
  ipcMain.handle("nr:localFs:read", (_event, filePath: string) =>
    services.localFs.read(filePath),
  );
  ipcMain.handle("nr:localFs:readBase64", (_event, filePath: string) =>
    services.localFs.readBase64(filePath),
  );
  ipcMain.handle("nr:localFs:write", (_event, filePath: string, content: string) =>
    services.localFs.write(filePath, content),
  );
  ipcMain.handle("nr:localFs:writeBase64", (_event, filePath: string, base64: string) =>
    services.localFs.writeBase64(filePath, base64),
  );
  ipcMain.handle("nr:localFs:create", (_event, targetPath: string, isDirectory: boolean) =>
    services.localFs.create(targetPath, Boolean(isDirectory)),
  );
  ipcMain.handle("nr:localFs:rename", (_event, oldPath: string, newPath: string) =>
    services.localFs.rename(oldPath, newPath),
  );
  ipcMain.handle("nr:localFs:remove", (_event, targetPath: string) =>
    services.localFs.remove(targetPath),
  );
  ipcMain.handle("nr:localFs:reveal", (_event, targetPath: string) => {
    try {
      const resolved = path.resolve(String(targetPath || ""));
      if (!resolved || !fs.existsSync(resolved)) {
        return { ok: false, error: "File or folder does not exist." };
      }
      shell.showItemInFolder(resolved);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Could not reveal item in file manager." };
    }
  });

  ipcMain.handle("nr:localFs:lintFile", (_event, filePath: string) =>
    lintLocalFile(String(filePath || "")),
  );

  ipcMain.handle("nr:localGit:call", async (_event, endpoint: string, params: Record<string, unknown> = {}) => {
    try {
      const repoPath = String(params.path || "");
      let data: unknown;
      switch (endpoint) {
        case "git/repositories":
          data = await services.localGit.discoverRepositories(repoPath || undefined);
          break;
        case "git/repository":
          data = await services.localGit.getStatus(repoPath);
          break;
        case "git/history":
          data = await services.localGit.getHistory(
            repoPath,
            String(params.head || "HEAD"),
            Number(params.offset || 0),
          );
          break;
        case "git/file-diff":
          data = await services.localGit.getFileDiff(
            repoPath,
            String(params.file || ""),
            (params.mode as "all" | "staged" | "unstaged") || "all",
          );
          break;
        case "git/file-head":
          data = await services.localGit.getFileHeadAndDiff(String(params.filePath || repoPath || ""));
          break;
        case "git/stage":
          data = await services.localGit.stage(repoPath, {
            files: Array.isArray(params.files) ? (params.files as string[]) : undefined,
            all: Boolean(params.all),
          });
          break;
        case "git/unstage":
          data = await services.localGit.unstage(repoPath, {
            files: Array.isArray(params.files) ? (params.files as string[]) : undefined,
            all: Boolean(params.all),
          });
          break;
        case "git/commit":
          data = await services.localGit.commit(repoPath, {
            message: String(params.message || ""),
            staged_only: Boolean(params.staged_only),
            amend: Boolean(params.amend),
          });
          break;
        case "git/undo-commit":
          data = await services.localGit.undoLastCommit(repoPath);
          break;
        case "git/discard":
          data = await services.localGit.discard(repoPath, {
            files: Array.isArray(params.files) ? (params.files as string[]) : undefined,
            all: Boolean(params.all),
          });
          break;
        case "git/commit-details":
          data = await services.localGit.getCommitDetails(
            repoPath,
            String(params.hash || ""),
            typeof params.file === "string" ? params.file : undefined,
          );
          break;
        case "git/hunk":
          data = await services.localGit.applyHunk(repoPath, {
            file: String(params.file || ""),
            patch: String(params.patch || ""),
            mode: (params.mode as "stage" | "unstage" | "revert") || "stage",
          });
          break;
        case "git/stash/list":
          data = await services.localGit.listStashes(repoPath);
          break;
        case "git/stash/push":
          data = await services.localGit.pushStash(repoPath, {
            message: typeof params.message === "string" ? params.message : undefined,
            include_untracked: Boolean(params.include_untracked),
          });
          break;
        case "git/stash/apply":
          data = await services.localGit.applyStash(repoPath, {
            ref: String(params.ref || "stash@{0}"),
            pop: Boolean(params.pop),
          });
          break;
        case "git/stash/drop":
          data = await services.localGit.dropStash(repoPath, {
            ref: String(params.ref || "stash@{0}"),
          });
          break;
        case "git/conflict-resolve":
          data = await services.localGit.resolveConflict(repoPath, {
            file: String(params.file || ""),
            strategy: (params.strategy as "ours" | "theirs" | "both" | "mark_resolved") || "mark_resolved",
          });
          break;
        case "git/switch":
          data = await services.localGit.switchBranch(repoPath, {
            branch: String(params.branch || ""),
            create: Boolean(params.create),
          });
          break;
        case "git/branch/delete":
          data = await services.localGit.deleteBranch(repoPath, {
            branch: String(params.branch || ""),
            force: Boolean(params.force),
          });
          break;
        case "git/branch/merge":
          data = await services.localGit.mergeBranch(repoPath, {
            branch: String(params.branch || ""),
          });
          break;
        case "git/fetch":
          data = await services.localGit.fetch(repoPath);
          break;
        case "git/push":
          data = await services.localGit.push(repoPath, {
            publish: Boolean(params.publish),
          });
          break;
        case "git/pull":
          data = await services.localGit.pull(repoPath);
          break;
        case "git/blame":
          data = await services.localGit.getBlame(repoPath, String(params.file || ""));
          break;
        case "git/generate-commit-message":
          data = await services.localGit.generateCommitMessage(repoPath, {
            staged_only: Boolean(params.staged_only),
          });
          break;
        case "git/init":
          data = await services.localGit.initRepository(repoPath, {
            defaultBranch: typeof params.default_branch === "string" ? params.default_branch : undefined,
          });
          break;
        case "git/clone":
          data = await services.localGit.cloneRepository({
            url: String(params.url || ""),
            path: repoPath,
            branch: typeof params.branch === "string" ? params.branch : undefined,
            provider: typeof params.provider === "string" ? params.provider : undefined,
          });
          break;
        case "git/worktrees/list":
          data = await services.localGit.listWorktrees(repoPath);
          break;
        case "git/worktrees/create":
          data = await services.localGit.createWorktree(repoPath, {
            branch: String(params.branch || ""),
            base_branch: typeof params.base_branch === "string" ? params.base_branch : undefined,
            name: typeof params.name === "string" ? params.name : undefined,
            create_branch: params.create_branch !== false,
          });
          break;
        case "git/worktrees/remove":
          data = await services.localGit.removeWorktree(
            repoPath,
            String(params.worktree_path || ""),
            Boolean(params.force),
          );
          break;
        default:
          return { ok: false, error: `Unsupported local Git action: ${endpoint}` };
      }
      return { ok: true, data };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || "Local Git operation failed.",
        code: typeof err?.code === "string" ? err.code : undefined,
      };
    }
  });

  ipcMain.handle(
    "nr:localTerm:create",
    (_event, input: { sessionId: string; cwd?: string | null; cols?: number; rows?: number }) =>
      services.localTerminal.create(input),
  );
  ipcMain.handle("nr:localTerm:write", (_event, sessionId: string, data: string) =>
    services.localTerminal.write(sessionId, data),
  );
  ipcMain.handle("nr:localTerm:resize", (_event, sessionId: string, cols: number, rows: number) =>
    services.localTerminal.resize(sessionId, cols, rows),
  );
  ipcMain.handle("nr:localTerm:close", (_event, sessionId: string) =>
    services.localTerminal.close(sessionId),
  );

  // ─── Local Embedded Browser (WebContentsView + CDP) ────────────────────
  ipcMain.handle("nr:localBrowser:getState", () =>
    services.localBrowser?.getState() ?? {
      url: "", title: "", loading: false, canGoBack: false, canGoForward: false,
      attached: false, visible: false, interactive: false, agentActive: false, agentAction: "", agentLabel: "",
    },
  );
  ipcMain.handle("nr:localBrowser:setBounds", (_event, bounds: LocalBrowserBounds) =>
    services.localBrowser?.setBounds(bounds) ?? { ok: false },
  );
  ipcMain.handle("nr:localBrowser:setVisible", (_event, visible: boolean) =>
    services.localBrowser?.setVisible(visible) ?? { ok: false },
  );
  ipcMain.handle("nr:localBrowser:setInteractive", (_event, interactive: boolean) =>
    services.localBrowser?.setInteractive(interactive) ?? { ok: false },
  );
  ipcMain.handle("nr:localBrowser:navigate", (_event, url: string) =>
    services.localBrowser ? services.localBrowser.navigateUser(url) : { ok: false, error: "Local browser unavailable." },
  );
  ipcMain.handle("nr:localBrowser:goBack", () => services.localBrowser?.goBack() ?? { ok: false });
  ipcMain.handle("nr:localBrowser:goForward", () => services.localBrowser?.goForward() ?? { ok: false });
  ipcMain.handle("nr:localBrowser:reload", () => services.localBrowser?.reload() ?? { ok: false });

  // ─── Auto-Updater (electron-updater) ───────────────────────────────────
  ipcMain.handle("nr:updater:getStatus", () => services.updater.getStatus());
  ipcMain.handle("nr:updater:checkForUpdates", () => services.updater.checkForUpdates());
  ipcMain.handle("nr:updater:downloadUpdate", () => services.updater.downloadUpdate());
  ipcMain.handle("nr:updater:quitAndInstall", () => services.updater.quitAndInstall());
}
