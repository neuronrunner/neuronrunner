"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { lazyView } from "@/lib/lazy-view";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useRouter } from "@/lib/navigation";
import {
  LuChevronDown, LuChevronRight, LuChevronsDownUp, LuDownload, LuEllipsis, LuExternalLink, LuFileCode2,
  LuFilePlus, LuFileText, LuFolder, LuFolderOpen, LuFolderPlus, LuGithub,
  LuCircleAlert, LuImage, LuLoaderCircle, LuPencil, LuPower, LuRefreshCw, LuSearch, LuSettings, LuTable2, LuTerminal,
  LuTrash2, LuUpload,
} from "react-icons/lu";
import frontendExtension from "@cloud";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import GithubRepositoryAccess from "@/components/git/github-repository-access";
import { toaster } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { COMPUTE_TIERS, coresToVcpu, vcpuToCores } from "@/lib/compute";
import { droppedUploadFiles, selectedUploadFiles, uploadDestination, UploadSelection } from "@/lib/file-upload";
import { repositoryRequest, type RepositoryChange, type RepositoryStatus } from "@/lib/repository-api";
import { useRepositoryChanges } from "@/hooks/use-repository-status";
import FileOperationProgress, { FileOperation } from "./file-operation-progress";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { getWorktreeProjectKey, useChatBranchStore } from "@/stores/chat-branch";
import useChatStore from "@/stores/chat";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import useWorkspacesStore from "@/stores/workspaces";
import { IProjectFile } from "@/stores/sandbox-projects";
import { LOCAL_REPOSITORY_UUID } from "@/lib/repository-api";
import {
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  getActiveLocalAgentTarget,
} from "@/lib/request-stream";
import { getDesktopBridge, type LocalAgentTarget } from "@/lib/desktop-bridge";

const GitCloneProgress = lazyView(() => import("@/components/git/git-clone-progress").then(module => module.default));

const ROOT = "/workspace";
const parentPath = (path: string) => {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return path.startsWith("/") ? "/" : path;
  return path.slice(0, idx);
};
const entryName = (path: string) => path.split("/").pop() || path;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

type GitFileStatus = RepositoryChange["status"];

const GIT_STATUS_PRIORITY: Record<GitFileStatus, number> = {
  untracked: 1,
  added: 1,
  renamed: 2,
  modified: 3,
  deleted: 4,
  conflict: 5,
};

const GIT_STATUS_BADGE: Record<GitFileStatus, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflict: "!",
};

const GIT_STATUS_TEXT: Record<GitFileStatus, string> = {
  modified: "text-amber-600 dark:text-amber-400",
  added: "text-emerald-600 dark:text-emerald-400",
  untracked: "text-emerald-600 dark:text-emerald-400",
  renamed: "text-sky-600 dark:text-sky-400",
  deleted: "text-rose-600 dark:text-rose-400 line-through",
  conflict: "text-rose-600 dark:text-rose-400",
};

const GIT_STATUS_FOLDER_TEXT: Record<GitFileStatus, string> = {
  modified: "text-amber-600 dark:text-amber-400",
  added: "text-emerald-600 dark:text-emerald-400",
  untracked: "text-emerald-600 dark:text-emerald-400",
  renamed: "text-sky-600 dark:text-sky-400",
  deleted: "text-rose-600 dark:text-rose-400",
  conflict: "text-rose-600 dark:text-rose-400",
};

const GIT_STATUS_DOT: Record<GitFileStatus, string> = {
  modified: "bg-amber-500",
  added: "bg-emerald-500",
  untracked: "bg-emerald-500",
  renamed: "bg-sky-500",
  deleted: "bg-rose-500",
  conflict: "bg-rose-500",
};

function fileIcon(file: IProjectFile, expanded = false) {
  const className = "h-4 w-4 shrink-0";
  if (file.is_directory) {
    const Icon = expanded ? LuFolderOpen : LuFolder;
    return <Icon className={cn(className, "text-amber-500")} />;
  }
  const ext = entryName(file.path).split(".").pop()?.toLowerCase() || "";
  if (["xlsx", "xls", "csv"].includes(ext)) return <LuTable2 className={cn(className, "text-emerald-500")} />;
  if (["png", "jpg", "jpeg", "svg", "webp", "gif"].includes(ext)) return <LuImage className={cn(className, "text-violet-400")} />;
  if (["py", "js", "jsx", "ts", "tsx", "json", "css", "html", "sh", "go", "rs"].includes(ext)) return <LuFileCode2 className={cn(className, "text-sky-500")} />;
  return <LuFileText className={cn(className, "text-muted-foreground")} />;
}

type EntryDialog = "file" | "folder" | "rename" | null;

export const FileSystemExplorer: React.FC = () => {
  const { t } = useTranslation("git");
  const router = useRouter();
  const {
    currentSandbox, workspaceSandbox: filesystem, files, isLoading, errorMessage, fetchSandboxes, ensureSandboxes, fetchFiles,
    createFileOrFolder, renameFile, deleteFile, uploadFile, downloadFileOrFolder, cloneRepository, updateSandbox,
  } = useSandboxProjectsStore();
  const workspaceUuid = useWorkspacesStore((state) => state.currentWorkspace?.uuid || state.currentWorkspaceUuid);
  const fetchWorkspaces = useWorkspacesStore((state) => state.fetchWorkspaces);
  const { openFileTab, openTerminalTab } = useWorkspaceTabsStore();
  const desktopBridge = getDesktopBridge();
  const [activeLocalTarget, setLocalTargetState] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget(),
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onTargetChanged = () => setLocalTargetState(getActiveLocalAgentTarget());
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    return () => window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
  }, []);

  const isLocalDocker = Boolean(
    desktopBridge?.localFs &&
      activeLocalTarget?.kind === "docker" &&
      Boolean(activeLocalTarget.containerName),
  );
  const isLocalComputer = Boolean(
    desktopBridge?.localFs &&
      (activeLocalTarget?.kind === "local" || activeLocalTarget?.kind === "folder" || isLocalDocker),
  );
  const [localFiles, setLocalFiles] = useState<IProjectFile[]>([]);
  const [localRoot, setLocalRoot] = useState<string>("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [localLoading, setLocalLoading] = useState(false);

  // Follow the selected sandbox/project and its active worktree when present, falling back to the workspace root.
  const activeSandbox = currentSandbox?.workspace_uuid === workspaceUuid ? currentSandbox : filesystem;
  const cloudSandboxId = activeSandbox?.workspace_uuid === workspaceUuid ? activeSandbox?.uuid : undefined;
  const sandboxId = isLocalComputer ? LOCAL_REPOSITORY_UUID : cloudSandboxId;
  const effectiveProjectUuid = isLocalDocker
    ? null
    : isLocalComputer
      ? activeSandbox?.runtime_kind === "local"
        ? activeSandbox.uuid
        : null
      : activeSandbox?.uuid;
  const worktreeProjectKey = getWorktreeProjectKey({
    localTarget: isLocalComputer ? activeLocalTarget : null,
    projectUuid: effectiveProjectUuid,
  });
  const activeWorktree = useChatBranchStore((state) =>
    worktreeProjectKey ? state.activeByProject[worktreeProjectKey] || null : null,
  );
  const localFolderTarget = isLocalDocker
    ? `docker://${activeLocalTarget!.containerName}${(activeWorktree && !activeWorktree.isMain ? activeWorktree.path : activeLocalTarget!.workdir || "/workspace").replace(/\/+$/, "") || "/workspace"}`
    : isLocalComputer
      ? (activeWorktree && !activeWorktree.isMain ? activeWorktree.path : activeLocalTarget?.folderPath || "").replace(/\\/g, "/").replace(/\/+$/, "")
      : "";
  const activeRoot = useMemo(() => {
    if (isLocalComputer) {
      return (localRoot || localFolderTarget || "/").replace(/\/+$/, "") || "/";
    }
    const raw = (activeWorktree && !activeWorktree.isMain ? activeWorktree.path : activeSandbox?.filesystem_path)?.replace(/\/+$/, "");
    return raw && (raw === ROOT || raw.startsWith(`${ROOT}/`)) ? raw : ROOT;
  }, [isLocalComputer, localRoot, localFolderTarget, activeWorktree, activeSandbox?.filesystem_path]);
  const activeFiles = isLocalComputer ? localFiles : files;
  const activeErrorMessage = isLocalComputer ? localError : errorMessage;
  const activeIsLoading = isLocalComputer ? localLoading : isLoading;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [entryDialog, setEntryDialog] = useState<EntryDialog>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const [cloneLog, setCloneLog] = useState("");
  const [cloneError, setCloneError] = useState("");
  const [cloning, setCloning] = useState(false);
  const [connectingGithub, setConnectingGithub] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cpu, setCpu] = useState(4); // vCPU (shared); 1 physical core = 2 vCPU
  const [memory, setMemory] = useState(8192);
  const [operation, setOperation] = useState<FileOperation | null>(null);
  const [uploadEntries, setUploadEntries] = useState<IProjectFile[]>([]);
  const [gitChangesByRepo, setGitChangesByRepo] = useState<Record<string, RepositoryChange[]>>({});
  const repoRevisions = useRepositoryChanges((state) => state.revisions);
  const isChatStreaming = useChatStore((state) => state.isStreaming);
  const reducedMotion = useReducedMotion();
  const operationLock = useRef(false);
  const operationVersion = useRef(0);
  const uploadInput = useRef<HTMLInputElement>(null);
  const folderUploadInput = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const activeId = useRef(sandboxId);
  activeId.current = sandboxId;
  const { items: runtimes, selectedUuid: selectedRuntimeUuid } = frontendExtension.runtimeBridge.useRuntimeList();
  const activeRuntime = useMemo(() => {
    if (frontendExtension.edition !== "cloud") return null;
    return (
      runtimes.find((r) => r.uuid === selectedRuntimeUuid && r.status !== "terminated") ||
      runtimes.find((r) => r.status === "running") ||
      runtimes.find((r) => r.status !== "terminated") ||
      null
    );
  }, [runtimes, selectedRuntimeUuid]);
  const runtimeStatus = activeRuntime?.status;
  const isRuntimeStopped = !isLocalComputer && frontendExtension.edition === "cloud" && Boolean(activeRuntime) && runtimeStatus === "stopped";
  const [wakingRuntime, setWakingRuntime] = useState(false);
  const isRuntimeStarting =
    !isLocalComputer &&
    frontendExtension.edition === "cloud" &&
    (wakingRuntime || runtimeStatus === "pending" || runtimeStatus === "provisioning" || runtimeStatus === "starting");
  const autoWokeSandboxesRef = useRef<Set<string>>(new Set());
  const prevRuntimeStatusRef = useRef<string | undefined>(runtimeStatus);

  const wakeRuntime = useCallback(async () => {
    const ensureRunning = frontendExtension.runtimeBridge.ensureRuntimeRunning;
    if (!ensureRunning) return;
    setWakingRuntime(true);
    try {
      await ensureRunning(workspaceUuid || undefined);
    } finally {
      setWakingRuntime(false);
    }
  }, [workspaceUuid]);

  // Auto-wake a stopped Cloud VM when opening Files so users immediately see their project files
  useEffect(() => {
    if (!isRuntimeStopped || !sandboxId || wakingRuntime) return;
    const key = `${sandboxId}:${activeRuntime?.uuid || ""}`;
    if (autoWokeSandboxesRef.current.has(key)) return;
    autoWokeSandboxesRef.current.add(key);
    void wakeRuntime();
  }, [isRuntimeStopped, sandboxId, activeRuntime?.uuid, wakingRuntime, wakeRuntime]);

  // Refresh the file tree as soon as a Cloud VM transitions to running
  useEffect(() => {
    const prev = prevRuntimeStatusRef.current;
    prevRuntimeStatusRef.current = runtimeStatus;
    if (!isLocalComputer && runtimeStatus === "running" && prev && prev !== "running" && cloudSandboxId) {
      setRefreshing(true);
      void fetchFiles(cloudSandboxId).finally(() => setRefreshing(false));
    }
  }, [isLocalComputer, runtimeStatus, cloudSandboxId, fetchFiles]);

  const loadLocalFiles = useCallback(async () => {
    if (!desktopBridge?.localFs || !isLocalComputer) return;
    setLocalLoading(true);
    setLocalError(null);
    try {
      const res = await desktopBridge.localFs.list(localFolderTarget || undefined);
      if (res.ok) {
        setLocalRoot(res.root);
        setLocalFiles(res.files);
      } else {
        setLocalRoot(res.root || localFolderTarget);
        setLocalFiles([]);
        setLocalError(res.error || "Could not read local directory.");
      }
    } catch (err: any) {
      setLocalFiles([]);
      setLocalError(err?.message || "Could not read local directory.");
    } finally {
      setLocalLoading(false);
    }
  }, [desktopBridge, isLocalComputer, localFolderTarget]);

  useEffect(() => {
    setOperation(null);
    setUploadEntries([]);
    setBusy(false);
    operationLock.current = false;
    operationVersion.current++;
    setDragging(false);
    setSelectedPath(null);
    setExpanded(new Set());
    setQuery("");
    setEntryDialog(null);
    setCloneOpen(false);
    setSettingsOpen(false);
    setGitChangesByRepo({});
    setLocalRoot("");
    setLocalFiles([]);
  }, [sandboxId, localFolderTarget]);

  useEffect(() => {
    if (isLocalComputer) return;
    if (workspaceUuid) void ensureSandboxes(workspaceUuid);
    else void fetchWorkspaces();
  }, [isLocalComputer, workspaceUuid, ensureSandboxes, fetchWorkspaces]);

  useEffect(() => {
    if (!isLocalComputer) return;
    const onLocalRefresh = () => {
      void loadLocalFiles();
    };
    window.addEventListener("nr-desktop:local-files-refresh", onLocalRefresh);
    return () => window.removeEventListener("nr-desktop:local-files-refresh", onLocalRefresh);
  }, [isLocalComputer, loadLocalFiles]);

  useEffect(() => {
    if (isLocalComputer) {
      let active = true;
      setRefreshing(true);
      void loadLocalFiles().finally(() => {
        if (active) setRefreshing(false);
      });
      return () => { active = false; };
    }
    if (!cloudSandboxId) return;
    let active = true;
    setRefreshing(true);
    void fetchFiles(cloudSandboxId).finally(() => {
      if (active) setRefreshing(false);
    });
    return () => { active = false; };
  }, [isLocalComputer, loadLocalFiles, cloudSandboxId, activeRoot, fetchFiles]);

  useEffect(() => {
    if (operation?.status !== "success") return;
    const timeout = setTimeout(() => setOperation(null), 4000);
    return () => clearTimeout(timeout);
  }, [operation]);

  const entries = useMemo(() => {
    const map = new Map<string, IProjectFile>();
    if (!sandboxId) return map;
    const prefix = activeRoot === "/" ? "/" : `${activeRoot}/`;
    for (const file of [...uploadEntries, ...activeFiles]) {
      const path = file.path.replace(/\/+$/, "");
      if (!path.startsWith(prefix) || path === activeRoot) continue;
      map.set(path, { ...file, path });
      let parent = parentPath(path);
      while (parent !== activeRoot && parent.startsWith(prefix)) {
        if (!map.has(parent)) map.set(parent, { uuid: isLocalComputer ? `local:${parent}` : parent, path: parent, is_directory: true, file_size_bytes: 0, sha256: "", mime_type: "inode/directory", modified_at: null, created_at: "" });
        parent = parentPath(parent);
      }
    }
    return map;
  }, [activeFiles, uploadEntries, sandboxId, activeRoot, isLocalComputer]);

  const gitRepoPaths = useMemo(() => {
    if (!sandboxId || isLocalDocker) return [] as string[];
    if (isLocalComputer) {
      const detected = new Set<string>();
      for (const path of entries.keys()) {
        if (path.endsWith("/.git")) {
          const repoRoot = parentPath(path);
          if (repoRoot === activeRoot || parentPath(repoRoot) === activeRoot) {
            detected.add(repoRoot);
          }
        }
      }
      if (detected.size === 0 && activeRoot && activeRoot !== "/") {
        detected.add(activeRoot);
      }
      return Array.from(detected);
    }
    if (activeRoot !== ROOT) return [activeRoot];
    const detected = new Set<string>();
    for (const path of entries.keys()) {
      if (path.endsWith("/.git")) {
        const repoRoot = parentPath(path);
        if (repoRoot === ROOT || parentPath(repoRoot) === ROOT) {
          detected.add(repoRoot);
        }
      }
    }
    return Array.from(detected);
  }, [sandboxId, isLocalComputer, activeRoot, entries]);

  const gitRepoRevisionKey = useMemo(
    () => gitRepoPaths.map((p) => `${p}:${repoRevisions[`${sandboxId}:${p}`] || 0}`).join("|"),
    [gitRepoPaths, repoRevisions, sandboxId]
  );

  useEffect(() => {
    if (!sandboxId || gitRepoPaths.length === 0) {
      setGitChangesByRepo({});
      return;
    }
    const controller = new AbortController();
    Promise.all(
      gitRepoPaths.map(async (repoPath) => {
        try {
          const status = await repositoryRequest<RepositoryStatus>(sandboxId, "git/repository", { path: repoPath }, controller.signal);
          return [repoPath, status.files || []] as const;
        } catch {
          return [repoPath, [] as RepositoryChange[]] as const;
        }
      })
    ).then((results) => {
      if (controller.signal.aborted) return;
      const next: Record<string, RepositoryChange[]> = {};
      for (const [repoPath, changes] of results) {
        if (changes.length > 0) next[repoPath] = changes;
      }
      setGitChangesByRepo(next);
    });
    return () => controller.abort();
  }, [sandboxId, gitRepoPaths, gitRepoRevisionKey, activeFiles, isChatStreaming]);

  const { fileGitStatus, folderGitStatus, totalGitChanges } = useMemo(() => {
    const fileMap = new Map<string, GitFileStatus>();
    const folderMap = new Map<string, GitFileStatus>();
    for (const [repoPath, changes] of Object.entries(gitChangesByRepo)) {
      const base = repoPath.replace(/\/+$/, "");
      for (const change of changes) {
        const rel = (change.path || "").replace(/^\/+/, "");
        if (!rel) continue;
        const fullPath = `${base}/${rel}`;
        const prevFile = fileMap.get(fullPath);
        if (!prevFile || GIT_STATUS_PRIORITY[change.status] >= GIT_STATUS_PRIORITY[prevFile]) {
          fileMap.set(fullPath, change.status);
        }
        let ancestor = parentPath(fullPath);
        while (ancestor && ancestor !== activeRoot && ancestor.startsWith(`${activeRoot}/`)) {
          const prevFolder = folderMap.get(ancestor);
          if (!prevFolder || GIT_STATUS_PRIORITY[change.status] > GIT_STATUS_PRIORITY[prevFolder]) {
            folderMap.set(ancestor, change.status);
          }
          ancestor = parentPath(ancestor);
        }
      }
    }
    return { fileGitStatus: fileMap, folderGitStatus: folderMap, totalGitChanges: fileMap.size };
  }, [gitChangesByRepo, activeRoot]);

  const pendingPaths = useMemo(() => {
    const existing = new Set(activeFiles.map(file => file.path));
    return new Set(uploadEntries.filter(entry => !existing.has(entry.path)).map(entry => entry.path));
  }, [activeFiles, uploadEntries]);
  const operationPaths = operation?.paths;
  const operationKind = operation?.kind;
  const operationStatus = operation?.status;
  const affectedPaths = useMemo(() => {
    const paths = new Set<string>();
    if (operationStatus !== "running" || !operationPaths) return paths;
    if (operationKind === "delete") {
      for (const path of entries.keys()) {
        if (operationPaths.some(deleted => path === deleted || path.startsWith(`${deleted}/`))) paths.add(path);
      }
    } else {
      for (const path of operationPaths) {
        paths.add(path);
        let parent = parentPath(path);
        while (parent !== activeRoot && parent.startsWith(`${activeRoot}/`)) { paths.add(parent); parent = parentPath(parent); }
      }
    }
    return paths;
  }, [operationPaths, operationKind, operationStatus, entries, activeRoot]);

  const selected = selectedPath ? entries.get(selectedPath) : undefined;
  const targetFolder = selected?.is_directory ? selected.path : selected ? parentPath(selected.path) : activeRoot;
  const rows = useMemo(() => {
    const children = new Map<string, IProjectFile[]>();
    for (const file of entries.values()) {
      const parent = parentPath(file.path);
      const siblings = children.get(parent) || [];
      siblings.push(file);
      children.set(parent, siblings);
    }
    for (const siblings of children.values()) {
      siblings.sort((a, b) => Number(b.is_directory) - Number(a.is_directory) || entryName(a.path).localeCompare(entryName(b.path), undefined, { numeric: true }));
    }
    const result: { file: IProjectFile; depth: number }[] = [];
    const matching = new Set<string>();
    if (query.trim()) {
      for (const file of entries.values()) {
        if (!file.path.toLowerCase().includes(query.trim().toLowerCase())) continue;
        matching.add(file.path);
        let parent = parentPath(file.path);
        while (parent !== activeRoot && parent.startsWith(`${activeRoot}/`)) {
          matching.add(parent);
          parent = parentPath(parent);
        }
      }
    }
    const visit = (parent: string, depth: number) => {
      for (const file of children.get(parent) || []) {
        if (query.trim() && !matching.has(file.path)) continue;
        result.push({ file, depth });
        if (file.is_directory && (query.trim() || expanded.has(file.path))) visit(file.path, depth + 1);
      }
    };
    visit(activeRoot, 0);
    return result;
  }, [entries, expanded, query, activeRoot]);

  const toggleFolder = (path: string) => setExpanded((previous) => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });
  const openEntryDialog = (kind: EntryDialog) => {
    setName(kind === "rename" && selectedPath ? entryName(selectedPath) : "");
    setEntryDialog(kind);
  };
  const reportError = (fallback: string) => toaster.create({ title: useSandboxProjectsStore.getState().errorMessage || fallback, type: "error" });

  const refresh = async () => {
    if (!sandboxId || refreshing) return;
    setRefreshing(true);
    if (isLocalComputer) {
      try { await loadLocalFiles(); } finally { setRefreshing(false); }
      return;
    }
    useSandboxProjectsStore.getState().resetError();
    try { await fetchFiles(sandboxId); } finally { setRefreshing(false); }
  };
  const saveEntry = async () => {
    const trimmed = name.trim();
    if (!sandboxId || busy || !trimmed) return;
    if (trimmed.includes("/") || trimmed === "." || trimmed === "..") {
      toaster.create({ title: t("explorer.invalidName"), type: "error" });
      return;
    }
    const id = sandboxId;
    const baseDir = entryDialog === "rename" && selected ? parentPath(selected.path) : targetFolder;
    const path = `${baseDir === "/" ? "" : baseDir}/${trimmed}`;
    setBusy(true);
    try {
      if (isLocalComputer && desktopBridge?.localFs) {
        const res = entryDialog === "rename" && selected
          ? await desktopBridge.localFs.rename(selected.path, path)
          : await desktopBridge.localFs.create(path, entryDialog === "folder");
        if (!res.ok) {
          toaster.create({ title: res.error || t("explorer.unableToSave"), type: "error" });
          return;
        }
        await loadLocalFiles();
        setExpanded((previous) => new Set([...previous, parentPath(path)]));
        setSelectedPath(path);
        setEntryDialog(null);
        if (entryDialog === "file") openFileTab({ uuid: `local:${path}`, path });
        return;
      }
      const ok = entryDialog === "rename" && selected
        ? await renameFile(id, selected.path, path)
        : await createFileOrFolder(id, path, entryDialog === "folder");
      if (!ok) { reportError(t("explorer.unableToSave")); return; }
      if (activeId.current !== id) return;
      setExpanded((previous) => new Set([...previous, parentPath(path)]));
      setSelectedPath(path);
      setEntryDialog(null);
      if (entryDialog === "file") openFileTab({ uuid: path, path });
    } finally { setBusy(false); }
  };
  const removeEntry = async (file: IProjectFile) => {
    if (!sandboxId || busy || operationLock.current || !confirm(file.is_directory ? t("explorer.confirmDeleteFolder", { name: entryName(file.path) }) : t("explorer.confirmDeleteFile", { name: entryName(file.path) }))) return;
    const id = sandboxId;
    const version = ++operationVersion.current;
    const isCurrent = () => activeId.current === id && operationVersion.current === version;
    operationLock.current = true;
    setBusy(true);
    setOperation({ kind: "delete", status: "running", label: file.is_directory ? t("explorer.deletingFolder") : t("explorer.deletingFile"), detail: file.path, paths: [file.path] });
    try {
      if (isLocalComputer && desktopBridge?.localFs) {
        const res = await desktopBridge.localFs.remove(file.path);
        if (!isCurrent()) return;
        if (res.ok) {
          await loadLocalFiles();
          setOperation(previous => previous && { ...previous, status: "success", label: file.is_directory ? t("explorer.folderDeleted") : t("explorer.fileDeleted") });
          setSelectedPath(null);
          if (useWorkspaceTabsStore.getState().closeDeletedFileTabs(file.path)) {
            useChatStore.getState().reset();
            router.push("/new");
          }
        } else {
          setOperation(previous => previous && { ...previous, status: "error", label: t("explorer.deletionFailed"), detail: res.error || t("explorer.pleaseTryAgain") });
          toaster.create({ title: res.error || t("explorer.unableToDelete"), type: "error" });
        }
        return;
      }
      const ok = await deleteFile(id, file.path);
      if (!isCurrent()) return;
      if (ok) {
        setOperation(previous => previous && { ...previous, status: "success", label: file.is_directory ? t("explorer.folderDeleted") : t("explorer.fileDeleted") });
        setSelectedPath(null);
        if (useWorkspaceTabsStore.getState().closeDeletedFileTabs(file.path)) {
          useChatStore.getState().reset();
          router.push("/new");
        }
      } else {
        setOperation(previous => previous && { ...previous, status: "error", label: t("explorer.deletionFailed"), detail: useSandboxProjectsStore.getState().errorMessage || t("explorer.pleaseTryAgain") });
        reportError(t("explorer.unableToDelete"));
      }
    } finally {
      if (isCurrent()) { setBusy(false); operationLock.current = false; }
    }
  };
  const handleDownload = useCallback(async (targetPath: string, isDirectory: boolean) => {
    if (isLocalComputer || !sandboxId || busy) return;
    const label = entryName(targetPath) || "workspace";
    toaster.create({
      title: isDirectory
        ? t("explorer.downloadingFolder", { name: label, defaultValue: `Preparing ${label}.zip…` })
        : t("explorer.downloadingFile", { name: label, defaultValue: `Downloading ${label}…` }),
      type: "info",
    });
    const ok = await downloadFileOrFolder(sandboxId, targetPath);
    if (!ok) {
      reportError(t("explorer.unableToDownload", { defaultValue: "Unable to download" }));
    }
  }, [isLocalComputer, sandboxId, busy, downloadFileOrFolder, t]);

  const handleReveal = useCallback(async (targetPath: string) => {
    if (isLocalDocker || !desktopBridge?.localFs?.reveal) return;
    const res = await desktopBridge.localFs.reveal(targetPath);
    if (!res.ok) {
      toaster.create({
        title: res.error || t("explorer.unableToReveal", { defaultValue: "Could not reveal in file manager" }),
        type: "error",
      });
    }
  }, [isLocalDocker, desktopBridge, t]);

  const upload = useCallback(async (selection: UploadSelection | Promise<UploadSelection>) => {
    if (!sandboxId || busy || operationLock.current) return;
    if (isLocalComputer && !desktopBridge?.localFs) return;
    const id = sandboxId;
    const version = ++operationVersion.current;
    const isCurrent = () => activeId.current === id && operationVersion.current === version;
    const destination = targetFolder;
    operationLock.current = true;
    setBusy(true);
    setOperation({ kind: "upload", status: "running", label: t("explorer.preparingUpload"), detail: destination, paths: [] });
    let uploaded = 0;
    let failed = 0;
    let createdFolders = 0;
    let total = 0;
    let refreshNeeded = false;
    try {
      const incoming = await selection;
      if (!isCurrent()) return;
      total = incoming.files.length;
      if (!total && !incoming.directories.length) { setOperation(null); return; }
      // Validate every path before writing, and retain the hierarchy of folder uploads.
      const items = incoming.files.map(item => ({ ...item, path: uploadDestination(destination, item.relativePath) }));
      const directories = incoming.directories.map(path => uploadDestination(destination, path));
      const pending = [...directories.map(path => ({ path, is_directory: true })), ...items.map(item => ({ path: item.path, is_directory: false }))]
        .map(item => ({ ...item, uuid: isLocalComputer ? `local:${item.path}` : item.path, file_size_bytes: 0, sha256: "", mime_type: item.is_directory ? "inode/directory" : "", modified_at: null, created_at: "" }));
      setUploadEntries(pending);
      const parents = new Set<string>();
      for (const entry of pending) {
        let parent = parentPath(entry.path);
        while (parent !== activeRoot && parent.startsWith(`${activeRoot}/`)) { parents.add(parent); parent = parentPath(parent); }
      }
      setExpanded(previous => new Set([...previous, ...parents]));
      setQuery("");
      const paths = pending.map(entry => entry.path);
      const totalBytes = items.reduce((sum, item) => sum + item.file.size, 0);
      let completedBytes = 0;
      const update = (label: string, detail: string, progress?: number) => {
        if (isCurrent()) setOperation({ kind: "upload", status: "running", label, detail, paths, progress });
      };
      // Explicit directory creation also preserves empty folders from drag and drop.
      for (const path of directories) {
        if (!isCurrent()) return;
        update(t("explorer.creatingFolders"), path);
        refreshNeeded = true;
        const ok = isLocalComputer && desktopBridge?.localFs
          ? (await desktopBridge.localFs.create(path, true)).ok
          : await createFileOrFolder(id, path, true, { refresh: false });
        if (!isCurrent()) return;
        if (ok) createdFolders++;
        else { failed++; reportError(t("explorer.unableToCreate", { name: entryName(path) })); }
      }
      for (let index = 0; index < items.length; index++) {
        if (!isCurrent()) return;
        const item = items[index];
        const label = t("explorer.uploadingFile", { current: index + 1, total });
        const progress = (fraction: number) => totalBytes ? (completedBytes + item.file.size * fraction) / totalBytes : index / total;
        update(label, item.relativePath, progress(0));
        refreshNeeded = true;
        let ok = false;
        if (isLocalComputer && desktopBridge?.localFs) {
          const base64 = await fileToBase64(item.file);
          if (!isCurrent()) return;
          update(t("explorer.savingFile", { current: index + 1, total }), item.relativePath, progress(0.75));
          const res = await desktopBridge.localFs.writeBase64(item.path, base64);
          ok = res.ok;
          if (!ok && res.error) {
            toaster.create({ title: res.error, type: "error" });
          }
        } else {
          ok = Boolean(await uploadFile(id, item.file, item.path, { refresh: false, onProgress: fraction => {
            update(fraction === 1 ? t("explorer.savingFile", { current: index + 1, total }) : label, item.relativePath, progress(fraction));
          } }));
        }
        if (!isCurrent()) return;
        completedBytes += item.file.size;
        if (ok) uploaded++;
        else { failed++; if (!isLocalComputer) reportError(t("explorer.unableToUpload", { name: item.relativePath })); }
      }
      if (!isCurrent()) return;
      update(t("explorer.updatingFiles"), destination, 1);
      // Keep the current tree visible; reconcile once at the end of the batch.
      if (isLocalComputer) await loadLocalFiles();
      else await fetchFiles(id);
      refreshNeeded = false;
      if (!isCurrent()) return;
      const summaryParts = [
        t("explorer.uploadSummaryCount", { uploaded, total }),
        createdFolders ? t("explorer.uploadSummaryFolders", { count: createdFolders }) : "",
        failed ? t("explorer.uploadSummaryFailed", { count: failed }) : "",
      ].filter(Boolean);
      setOperation({ kind: "upload", status: failed ? "error" : "success", label: failed ? t("explorer.uploadIncomplete") : t("explorer.uploadComplete"), detail: summaryParts.join(" · "), paths: [], progress: 1 });
    } catch (error) {
      if (isCurrent()) {
        setOperation({ kind: "upload", status: "error", label: t("explorer.uploadFailed"), detail: error instanceof Error ? error.message : t("explorer.pleaseTryAgain"), paths: [] });
      }
    } finally {
      if (isCurrent()) {
        if (refreshNeeded) {
          if (isLocalComputer) await loadLocalFiles();
          else await fetchFiles(id);
        }
        if (isCurrent()) { setUploadEntries([]); setBusy(false); operationLock.current = false; }
      }
    }
  }, [isLocalComputer, desktopBridge, sandboxId, busy, targetFolder, activeRoot, uploadFile, createFileOrFolder, fetchFiles, loadLocalFiles, t]);
  const clone = async () => {
    if (isLocalComputer || !sandboxId || !repoUrl.trim() || cloning || connectingGithub) return;
    const id = sandboxId;
    setCloning(true);
    setCloneError("");
    setCloneLog("");
    try {
      await cloneRepository(id, repoUrl.trim(), (text) => setCloneLog((previous) => previous + text));
      if (activeId.current === id) toaster.create({ title: t("explorer.repoCloned"), type: "success" });
    } catch (error) {
      const message = error instanceof Error ? error.message : t("explorer.cloneFailed");
      setCloneError(message);
      toaster.create({ title: message, type: "error" });
    } finally { setCloning(false); }
  };
  const onTreeKeyDown = (event: React.KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("button, input, [role=menu]")) return;
    if (busy && ["Enter", "F2", "Delete"].includes(event.key)) { event.preventDefault(); return; }
    const index = rows.findIndex(({ file }) => file.path === selectedPath);
    const file = rows[index]?.file;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = index < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
      if (rows[next]) setSelectedPath(rows[next].file.path);
    } else if (event.key === "ArrowRight" && file?.is_directory) {
      event.preventDefault();
      if (!expanded.has(file.path)) toggleFolder(file.path);
      else if (rows[index + 1]) setSelectedPath(rows[index + 1].file.path);
    } else if (event.key === "ArrowLeft" && file) {
      event.preventDefault();
      if (file.is_directory && expanded.has(file.path)) toggleFolder(file.path);
      else setSelectedPath(parentPath(file.path) === activeRoot ? null : parentPath(file.path));
    } else if (event.key === "Enter" && file) {
      event.preventDefault();
      if (file.is_directory) toggleFolder(file.path); else openFileTab(file, undefined, undefined, { preview: true });
    } else if (event.key === "F2" && file) {
      event.preventDefault(); openEntryDialog("rename");
    } else if (event.key === "Delete" && file) {
      event.preventDefault(); void removeEntry(file);
    }
  };

  useEffect(() => {
    const row = treeRef.current?.querySelector('[aria-selected="true"]');
    row?.scrollIntoView({ block: "nearest" });
  }, [selectedPath]);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background text-foreground"
      onDragOver={(event) => { event.preventDefault(); if (event.dataTransfer.types.includes("Files")) setDragging(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(event) => { event.preventDefault(); setDragging(false); if (sandboxId && !busy && !operationLock.current) void upload(droppedUploadFiles(event.dataTransfer)); }}>
      <div className="workspace-tool-header workspace-tool-toolbar justify-between">
        <div className="flex min-w-0 items-center gap-1.5 px-2">
          <span className="min-w-0 truncate text-xs font-medium text-muted-foreground" title={activeRoot}>
            {isLocalComputer
              ? entryName(activeRoot) || "This Computer"
              : currentSandbox?.workspace_uuid === workspaceUuid
                ? currentSandbox.display_name
                : t("explorer.title")}
          </span>
          {totalGitChanges > 0 && (
            <span
              title={`${totalGitChanges} git ${totalGitChanges === 1 ? "change" : "changes"}`}
              className="inline-flex h-4 shrink-0 items-center rounded-full bg-amber-500/15 px-1.5 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-400"
            >
              {totalGitChanges}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" title={t("explorer.fileActions")} aria-label={t("explorer.fileActions")} disabled={!sandboxId || busy} className="workspace-tool-icon-button"><LuFilePlus className="h-4 w-4" /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => openEntryDialog("file")}><LuFilePlus className="mr-2 h-4 w-4" />{t("explorer.newFile")}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => uploadInput.current?.click()}>
                <LuUpload className="mr-2 h-4 w-4" />
                {isLocalComputer ? t("explorer.copyFilesHere", { defaultValue: "Copy Files Here" }) : t("explorer.uploadFiles")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" title={t("explorer.folderActions")} aria-label={t("explorer.folderActions")} disabled={!sandboxId || busy} className="workspace-tool-icon-button"><LuFolderPlus className="h-4 w-4" /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => openEntryDialog("folder")}><LuFolderPlus className="mr-2 h-4 w-4" />{t("explorer.newFolder")}</DropdownMenuItem>
              {!isLocalComputer && (
                <DropdownMenuItem onClick={() => { setCloneLog(""); setCloneError(""); setRepoUrl(""); setCloneOpen(true); }}><LuGithub className="mr-2 h-4 w-4" />{t("explorer.githubClone")}</DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => folderUploadInput.current?.click()}>
                <LuFolderOpen className="mr-2 h-4 w-4" />
                {isLocalComputer ? t("explorer.copyFolderHere", { defaultValue: "Copy Folder Here" }) : t("explorer.uploadFolder")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" title={t("explorer.refreshFiles")} aria-label={t("explorer.refreshFiles")} disabled={!sandboxId || refreshing || busy} onClick={() => void refresh()} className="workspace-tool-icon-button"><LuRefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} /></button>
          <button type="button" title={t("explorer.collapseFolders")} aria-label={t("explorer.collapseFolders")} onClick={() => setExpanded(new Set())} className="workspace-tool-icon-button"><LuChevronsDownUp className="h-4 w-4" /></button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><button type="button" title={t("explorer.moreActions")} aria-label={t("explorer.moreActions")} className="workspace-tool-icon-button"><LuEllipsis className="h-4 w-4" /></button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!sandboxId} onClick={() => openTerminalTab()}><LuTerminal className="mr-2 h-4 w-4" />{t("explorer.openTerminal")}</DropdownMenuItem>
              {isLocalComputer ? (
                !isLocalDocker && (
                  <DropdownMenuItem disabled={!activeRoot} onClick={() => void handleReveal(activeRoot)}>
                    <LuExternalLink className="mr-2 h-4 w-4" />
                    {t("explorer.revealInFileManager", { defaultValue: "Reveal in File Manager" })}
                  </DropdownMenuItem>
                )
              ) : (
                <>
                  <DropdownMenuItem disabled={!sandboxId || busy} onClick={() => void handleDownload(activeRoot, true)}>
                    <LuDownload className="mr-2 h-4 w-4" />
                    {t("explorer.downloadFolderZip", { defaultValue: "Download Folder (.zip)" })}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled={!sandboxId} onClick={() => { setCpu(coresToVcpu(filesystem?.sandbox_cpu) || 4); setMemory(filesystem?.sandbox_memory || 8192); setSettingsOpen(true); }}><LuSettings className="mr-2 h-4 w-4" />{t("explorer.runtimeSettings")}</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="relative mx-2 my-1.5 shrink-0">
        <LuSearch className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
        <Input aria-label={t("explorer.filterFiles")} placeholder={t("explorer.filterFiles")} value={query} onChange={(event) => setQuery(event.target.value)} className="workspace-tool-field w-full !pl-7" />
      </div>

      <div ref={treeRef} role="tree" aria-label={t("explorer.filesAriaLabel")} tabIndex={0} onKeyDown={onTreeKeyDown} className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-500">
        <AnimatePresence initial={false}>
        {rows.map(({ file, depth }) => {
          const affected = affectedPaths.has(file.path);
          const pending = pendingPaths.has(file.path);
          const gitStatus = file.is_directory ? folderGitStatus.get(file.path) : fileGitStatus.get(file.path);
          return (
          <motion.div key={file.path} initial={{ opacity: 0, height: 0 }} animate={{ opacity: affected && operation?.kind === "delete" ? 0.45 : 1, height: 28 }} exit={{ opacity: 0, height: 0 }} transition={{ duration: reducedMotion ? 0 : 0.2 }}
            aria-busy={affected || undefined} role="treeitem" aria-level={depth + 1} aria-selected={selectedPath === file.path} aria-expanded={file.is_directory ? expanded.has(file.path) || !!query.trim() : undefined}
            onClick={() => { if (affected && (pending || operation?.kind === "delete")) return; setSelectedPath(file.path); treeRef.current?.focus(); if (file.is_directory) toggleFolder(file.path); else openFileTab(file, undefined, undefined, { preview: true }); }}
            onDoubleClick={() => { if (!file.is_directory) openFileTab(file, undefined, undefined, { preview: false }); }}
            className={cn("group flex h-7 overflow-hidden cursor-pointer items-center gap-1.5 pr-1 text-[13px]", selectedPath === file.path ? "bg-sky-500/15 text-foreground ring-1 ring-inset ring-sky-500/35" : "hover:bg-muted/60")}
            style={{ paddingLeft: 8 + depth * 16 }} title={gitStatus ? `${file.path} (${gitStatus})` : file.path}>
            <span className="flex w-3.5 shrink-0 justify-center">{file.is_directory && (expanded.has(file.path) || query.trim() ? <LuChevronDown className="h-3.5 w-3.5" /> : <LuChevronRight className="h-3.5 w-3.5" />)}</span>
            {fileIcon(file, expanded.has(file.path))}
            <span className={cn("min-w-0 flex-1 truncate", gitStatus && (file.is_directory ? GIT_STATUS_FOLDER_TEXT[gitStatus] : GIT_STATUS_TEXT[gitStatus]))}>{entryName(file.path)}</span>
            {affected && <LuLoaderCircle aria-label={operation?.kind === "delete" ? t("explorer.deletingAriaLabel") : t("explorer.uploadingAriaLabel")} className="mr-1 h-3.5 w-3.5 shrink-0 animate-spin text-sky-500 motion-reduce:animate-none" />}
            {!affected && gitStatus && (
              file.is_directory ? (
                <span
                  aria-label={gitStatus}
                  className={cn("mr-0.5 h-1.5 w-1.5 shrink-0 rounded-full", GIT_STATUS_DOT[gitStatus])}
                />
              ) : (
                <span
                  aria-label={gitStatus}
                  className={cn("mr-0.5 shrink-0 font-mono text-[11px] font-semibold", GIT_STATUS_FOLDER_TEXT[gitStatus])}
                >
                  {GIT_STATUS_BADGE[gitStatus]}
                </span>
              )
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={t("explorer.actionsFor", { name: entryName(file.path) })} disabled={busy} onClick={(event) => { event.stopPropagation(); setSelectedPath(file.path); }} className="rounded p-1 opacity-0 hover:bg-muted focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"><LuEllipsis className="h-3.5 w-3.5" /></button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
                {file.is_directory && <DropdownMenuItem onClick={() => openEntryDialog("file")}><LuFilePlus className="mr-2 h-4 w-4" />{t("explorer.newFile")}</DropdownMenuItem>}
                {isLocalComputer ? (
                  !isLocalDocker && (
                    <DropdownMenuItem onClick={() => void handleReveal(file.path)}>
                      <LuExternalLink className="mr-2 h-4 w-4" />
                      {t("explorer.revealInFileManager", { defaultValue: "Reveal in File Manager" })}
                    </DropdownMenuItem>
                  )
                ) : (
                  <DropdownMenuItem onClick={() => void handleDownload(file.path, file.is_directory)} disabled={busy}>
                    <LuDownload className="mr-2 h-4 w-4" />
                    {file.is_directory
                      ? t("explorer.downloadZip", { defaultValue: "Download (.zip)" })
                      : t("explorer.download", { defaultValue: "Download" })}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => openEntryDialog("rename")} disabled={busy}><LuPencil className="mr-2 h-4 w-4" />{t("explorer.rename")}<span className="ml-auto text-xs text-muted-foreground">F2</span></DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void removeEntry(file)} disabled={busy} className="text-red-500 focus:text-red-500"><LuTrash2 className="mr-2 h-4 w-4" />{t("explorer.delete")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </motion.div>
          );
        })}
        </AnimatePresence>
        {!rows.length && (
          <div className="workspace-tool-empty" data-files-empty-state>
            <div className="flex w-full max-w-xs flex-col items-center">
              <div className="workspace-tool-empty-icon">
                {activeIsLoading || refreshing || isRuntimeStarting ? (
                  <LuLoaderCircle className="h-5 w-5 animate-spin" />
                ) : isRuntimeStopped ? (
                  <LuPower className="h-5 w-5" />
                ) : activeErrorMessage ? (
                  <LuCircleAlert className="h-5 w-5" />
                ) : query ? (
                  <LuSearch className="h-5 w-5" />
                ) : (
                  <LuFolderOpen className="h-5 w-5" />
                )}
              </div>
              {isRuntimeStarting ? (
                <p role="status" className="text-[13px] font-medium text-foreground">
                  {t("explorer.startingMachine", { defaultValue: "Starting machine..." })}
                </p>
              ) : isRuntimeStopped ? (
                <>
                  <h3 className="workspace-tool-empty-title">
                    {t("explorer.machineStopped", { defaultValue: "Machine is stopped" })}
                  </h3>
                  <p className="workspace-tool-empty-description">
                    {t("explorer.machineStoppedDesc", {
                      defaultValue: "Your Cloud sandbox is asleep to save compute. Start it to browse your files.",
                    })}
                  </p>
                  <Button size="sm" className="mt-5 h-8 shadow-none" onClick={() => void wakeRuntime()}>
                    <LuPower />
                    {t("explorer.startMachine", { defaultValue: "Start Machine" })}
                  </Button>
                </>
              ) : activeIsLoading || refreshing || (!sandboxId && !activeErrorMessage) ? (
                <p role="status" className="text-[13px] font-medium text-foreground">{t("explorer.loadingFiles")}</p>
              ) : activeErrorMessage ? (
                <>
                  <h3 className="workspace-tool-empty-title">{t("explorer.filesUnavailable")}</h3>
                  <p className="workspace-tool-empty-description break-words">{activeErrorMessage}</p>
                  <Button size="sm" variant="outline" className="mt-5" onClick={() => sandboxId ? void refresh() : workspaceUuid && void fetchSandboxes(workspaceUuid)}>
                    <LuRefreshCw />{t("explorer.tryAgain")}
                  </Button>
                </>
              ) : query ? (
                <>
                  <h3 className="workspace-tool-empty-title">{t("explorer.noMatchingFiles")}</h3>
                  <p className="workspace-tool-empty-description">{t("explorer.noMatchingFilesDesc")}</p>
                  <Button size="sm" variant="ghost" className="mt-4" onClick={() => setQuery("")}>{t("explorer.clearSearch")}</Button>
                </>
              ) : (
                <>
                  <h3 className="workspace-tool-empty-title">{t("explorer.noFilesYet")}</h3>
                  <p className="workspace-tool-empty-description">{t("explorer.noFilesYetDesc")}</p>
                  <div className="mt-5 flex w-full max-w-[248px] flex-col gap-2">
                    <Button size="sm" disabled={busy} onClick={() => openEntryDialog("file")} className="h-8 w-full shadow-none">
                      <LuFilePlus />{t("explorer.newFile")}
                    </Button>
                    {!isLocalComputer && (
                      <Button size="sm" variant="outline" disabled={busy || cloning} className="h-8 w-full shadow-none" onClick={() => { setCloneLog(""); setCloneError(""); setRepoUrl(""); setCloneOpen(true); }}>
                        <LuGithub />{t("explorer.githubClone")}
                      </Button>
                    )}
                  </div>
                  <button type="button" disabled={busy} onClick={() => uploadInput.current?.click()} className="mt-5 inline-flex items-center gap-1.5 rounded text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50">
                    <LuUpload className="h-3 w-3" />
                    {isLocalComputer
                      ? t("explorer.copyFilesHereLower", { defaultValue: "Copy files here" })
                      : t("explorer.uploadFilesLower")}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <AnimatePresence initial={false}>{operation && <FileOperationProgress key={operation.kind} operation={operation} onDismiss={() => setOperation(null)} />}</AnimatePresence>
      <div className="workspace-tool-footer flex items-center justify-between gap-3"><span className="truncate" title={selectedPath || targetFolder}>{selectedPath || targetFolder}</span><span className="shrink-0">{entries.size === 1 ? t("explorer.itemCountOne", { count: entries.size }) : t("explorer.itemCountOther", { count: entries.size })}</span></div>
      <input ref={uploadInput} type="file" multiple aria-label={t("explorer.uploadFilesLower")} className="hidden" onChange={(event) => { void upload(selectedUploadFiles(Array.from(event.target.files || []))); event.target.value = ""; }} />
      <input ref={folderUploadInput} type="file" multiple {...{ webkitdirectory: "", directory: "" }} aria-label={t("explorer.uploadFolder")} className="hidden" onChange={(event) => { void upload(selectedUploadFiles(Array.from(event.target.files || []))); event.target.value = ""; }} />
      {dragging && <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-2 border-dashed border-sky-500 bg-background/90 text-sm">{t("explorer.dropInto", { folder: targetFolder })}</div>}

      <Dialog open={entryDialog !== null} onOpenChange={(open) => { if (!open && !busy) setEntryDialog(null); }}>
        <DialogContent><DialogHeader><DialogTitle>{entryDialog === "rename" ? t("explorer.rename") : entryDialog === "folder" ? t("explorer.newFolder") : t("explorer.newFile")}</DialogTitle></DialogHeader>
          <p className="truncate text-xs text-muted-foreground">{entryDialog === "rename" && selected ? parentPath(selected.path) : targetFolder}</p>
          <Input aria-label={t("explorer.nameAriaLabel")} autoFocus value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void saveEntry(); }} placeholder={entryDialog === "folder" ? t("explorer.folderNamePlaceholder") : t("explorer.fileNamePlaceholder")} disabled={busy} />
          <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setEntryDialog(null)}>{t("explorer.cancel")}</Button><Button disabled={busy || !name.trim()} onClick={() => void saveEntry()}>{busy ? t("explorer.saving") : entryDialog === "rename" ? t("explorer.rename") : t("explorer.create")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={cloneOpen} onOpenChange={open => { if (!cloning && !connectingGithub) setCloneOpen(open); }}>
        <DialogContent hideClose={cloning || connectingGithub} className="flex max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl flex-col gap-0 overflow-hidden rounded-xl p-0">
          <DialogHeader className="shrink-0 border-b px-5 py-4"><DialogTitle className="flex items-center gap-2 text-base"><LuGithub className="h-5 w-5 text-violet-500" />{t("explorer.githubClone")}</DialogTitle></DialogHeader>
          <div className="space-y-4 overflow-y-auto p-5">
            {cloning || cloneLog ? <>
              <GitCloneProgress log={cloneLog} status={cloning ? "cloning" : cloneError ? "error" : "success"} repository={repoUrl} />
              {!cloning && <Button type="button" size="sm" variant="outline" onClick={() => { setCloneLog(""); setCloneError(""); }}>{t("explorer.backToRepos")}</Button>}
            </> : <>
              <GithubRepositoryAccess key={sandboxId} uuid={cloneOpen ? sandboxId : undefined} disabled={cloning} value={repoUrl} onSelect={setRepoUrl} onConnectingChange={setConnectingGithub} />
              <div className="space-y-2"><label htmlFor="files-github-repository" className="text-xs font-medium">{t("explorer.selectedRepoUrl")}</label><Input id="files-github-repository" aria-label={t("explorer.repoUrlAriaLabel")} autoFocus placeholder="https://github.com/owner/repository" value={repoUrl} onChange={event => { setRepoUrl(event.target.value); setCloneError(""); }} disabled={cloning || connectingGithub} onKeyDown={event => { if (event.key === "Enter") void clone(); }} /><p className="text-xs text-muted-foreground">{t("explorer.chooseOrPasteUrl")}</p></div>
            </>}
            {cloneError && <p role="alert" className="break-words text-xs text-destructive">{cloneError}</p>}
          </div>
          <DialogFooter className="shrink-0 gap-2 border-t bg-muted/20 px-5 py-3 sm:space-x-0"><Button variant="outline" disabled={cloning || connectingGithub} onClick={() => setCloneOpen(false)}>{t("explorer.close")}</Button>{(!cloneLog || cloneError || cloning) && <Button disabled={cloning || connectingGithub || !repoUrl.trim() || !sandboxId} onClick={() => void clone()}>{cloning ? t("explorer.cloning") : t("explorer.cloneRepo")}</Button>}</DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent><DialogHeader><DialogTitle>{t("explorer.runtimeSettings")}</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">{t("explorer.runtimeSettingsDesc")}</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {COMPUTE_TIERS.map((tier) => {
              const selected = cpu === tier.cpu && memory === tier.memory_mb;
              return (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => { setCpu(tier.cpu); setMemory(tier.memory_mb); }}
                  className={cn("rounded-xl border px-3 py-2.5 text-left text-xs transition-colors", selected ? "border-primary bg-primary/10 text-primary" : "border-border/60 hover:bg-muted/40")}
                >
                  <span className="block font-semibold">{tier.label}</span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">{t("explorer.tierSpecs", { memory: tier.memory_gb, disk: tier.disk_gb })}</span>
                </button>
              );
            })}
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setSettingsOpen(false)}>{t("explorer.cancel")}</Button><Button disabled={busy || !sandboxId || !COMPUTE_TIERS.some((t) => t.cpu === cpu && t.memory_mb === memory)} onClick={async () => {
            if (!sandboxId) return; setBusy(true);
            try { if (await updateSandbox(sandboxId, { sandbox_cpu: vcpuToCores(cpu), sandbox_memory: memory })) setSettingsOpen(false); else reportError(t("explorer.unableToUpdateResources")); } finally { setBusy(false); }
          }}>{t("explorer.save")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default FileSystemExplorer;
