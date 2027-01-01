"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuArrowLeft,
  LuBox,
  LuCheck,
  LuChevronDown,
  LuFolderCode,
  LuFolderPlus,
  LuGithub,
  LuMessageSquare,
  LuSearch,
  LuSettings2,
  LuTrash2,
} from "react-icons/lu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { setupStatusDotClass } from "@/lib/environment-presets";
import CreateProjectDialog from "./create-project-dialog";
import EditProjectDialog from "./edit-project-dialog";
import ProjectBranchPicker from "./project-branch-picker";
import RemoveProjectDialog from "./remove-project-dialog";
import useSandboxProjectsStore, { type IProject } from "@/stores/sandbox-projects";
import useWorkspacesStore from "@/stores/workspaces";
import useChatStore from "@/stores/chat";
import { getWorktreeProjectKey, useChatBranchStore } from "@/stores/chat-branch";
import { LOCAL_REPOSITORY_UUID } from "@/lib/repository-api";
import {
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  LOCAL_PROJECTS_CHANGED_EVENT,
  getActiveLocalAgentTarget,
  getLocalComputerProjects,
  removeLocalComputerProject,
  setActiveLocalAgentTarget,
} from "@/lib/request-stream";
import { getDesktopBridge } from "@/lib/desktop-bridge";
import type { LocalAgentTarget, LocalComputerProject } from "@/lib/desktop-bridge-types";

export default function ChatProjectSelector() {
  const { t } = useTranslation("workspace");
  const current = useSandboxProjectsStore(state => state.currentSandbox);
  const projects = useSandboxProjectsStore(state => state.sandboxes);
  const filesystem = useSandboxProjectsStore(state => state.workspaceSandbox);
  const loading = useSandboxProjectsStore(state => state.isLoading);
  const workspaceUuid = useWorkspacesStore(state => state.currentWorkspace?.uuid || state.currentWorkspaceUuid);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState<IProject | null>(null);
  const [editTarget, setEditTarget] = useState<IProject | null>(null);
  const [removeTarget, setRemoveTarget] = useState<IProject | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<"new" | "folder" | "repo">("repo");
  const [activeLocalTarget, setLocalTargetState] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget(),
  );
  const [localFallbackFolders, setLocalFallbackFolders] = useState<LocalComputerProject[]>(() =>
    getLocalComputerProjects(),
  );
  const [dockerFolders, setDockerFolders] = useState<Array<{ name: string; path: string }>>([]);
  const [dockerFoldersLoading, setDockerFoldersLoading] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const isLocalDocker = activeLocalTarget?.kind === "docker";
  const dockerContainerName = isLocalDocker ? activeLocalTarget?.containerName || "" : "";

  useEffect(() => {
    if (!isLocalDocker || !dockerContainerName || !open) return;
    const bridge = getDesktopBridge();
    if (!bridge?.localFs?.list) return;
    let cancelled = false;
    setDockerFoldersLoading(true);
    void bridge.localFs
      .list(`docker://${dockerContainerName}/workspace`)
      .then(res => {
        if (cancelled) return;
        const prefix = `docker://${dockerContainerName}/workspace/`;
        const seen = new Set<string>();
        const dirs: Array<{ name: string; path: string }> = [];
        for (const entry of res?.files || []) {
          if (!entry.is_directory) continue;
          const raw = (entry.path || "").replace(/\\/g, "/");
          const rel = raw.startsWith(prefix)
            ? raw.slice(prefix.length)
            : raw.startsWith("/workspace/")
              ? raw.slice("/workspace/".length)
              : raw.replace(/^\/+/, "");
          const top = rel.split("/")[0]?.trim() || "";
          if (!top || top.startsWith(".") || seen.has(top)) continue;
          seen.add(top);
          dirs.push({ name: top, path: `/workspace/${top}` });
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name));
        setDockerFolders(dirs);
      })
      .catch(() => {
        if (!cancelled) setDockerFolders([]);
      })
      .finally(() => {
        if (!cancelled) setDockerFoldersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isLocalDocker, dockerContainerName, open, createOpen]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onTargetChanged = () => setLocalTargetState(getActiveLocalAgentTarget());
    const onProjectsChanged = () => setLocalFallbackFolders(getLocalComputerProjects());
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    window.addEventListener(LOCAL_PROJECTS_CHANGED_EVENT, onProjectsChanged);
    return () => {
      window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
      window.removeEventListener(LOCAL_PROJECTS_CHANGED_EVENT, onProjectsChanged);
    };
  }, []);

  const isLocalComputer =
    activeLocalTarget?.kind === "local" || activeLocalTarget?.kind === "folder";

  if (isLocalDocker && activeLocalTarget?.kind === "docker") {
    const containerLabel = activeLocalTarget.label || activeLocalTarget.containerName;
    const workdir = activeLocalTarget.workdir || "/workspace";
    const activeProjectLeaf =
      workdir !== "/workspace" && workdir.startsWith("/workspace/")
        ? workdir.slice("/workspace/".length)
        : null;
    const dockerTriggerName = activeProjectLeaf || t("projects.selector.noProject");
    const dockerQuery = search.trim().toLocaleLowerCase();
    const visibleDockerFolders = dockerFolders.filter(folder =>
      `${folder.name} ${folder.path}`.toLocaleLowerCase().includes(dockerQuery),
    );
    const selectDockerWorkdir = (nextWorkdir: string) => {
      const uri = `docker://${activeLocalTarget.containerName}${nextWorkdir}`;
      const registered = projects.find(p =>
        p.workspace_uuid === workspaceUuid && p.runtime_kind === "local" && p.filesystem_path === uri);
      useSandboxProjectsStore.setState({ currentSandbox: registered || null });
      setActiveLocalAgentTarget({
        ...activeLocalTarget,
        workdir: nextWorkdir,
      });
      useChatStore.getState().setChatMode(nextWorkdir === "/workspace" ? "chat" : "code");
      setOpen(false);
    };
    const openDockerCreate = (mode: "new" | "repo") => {
      setCreateMode(mode);
      setOpen(false);
      setCreateOpen(true);
    };

    return (
      <>
        <div className="flex min-w-0 flex-wrap items-center gap-1 px-1 py-1 text-left">
          <Popover
            open={open}
            onOpenChange={next => {
              setOpen(next);
              if (!next) setSearch("");
            }}
          >
            <PopoverTrigger asChild>
              <button
                type="button"
                aria-label={t("projects.selector.chooseProjectAria", {
                  name: dockerTriggerName,
                })}
                title={activeProjectLeaf ? `${containerLabel} (${workdir})` : undefined}
                className="flex h-9 max-w-64 items-center gap-2 rounded-lg bg-transparent px-2.5 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                {activeProjectLeaf ? (
                  <LuFolderCode className="h-4 w-4 shrink-0 text-sky-500" />
                ) : (
                  <LuMessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{dockerTriggerName}</span>
                <LuChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={8}
              className="w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0 shadow-xl"
              onOpenAutoFocus={event => {
                event.preventDefault();
                searchRef.current?.focus();
              }}
            >
              <div className="flex items-center gap-2 border-b px-3 py-2.5">
                <LuSearch className="h-4 w-4 shrink-0 text-muted-foreground" />
                <input
                  ref={searchRef}
                  aria-label={t("projects.selector.searchAria")}
                  placeholder={t("projects.selector.searchPlaceholder")}
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none"
                />
              </div>
              <div className="p-1">
                <button
                  type="button"
                  aria-pressed={!activeProjectLeaf}
                  onClick={() => selectDockerWorkdir("/workspace")}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
                >
                  <LuMessageSquare className="h-4 w-4 text-muted-foreground" />
                  <span className="flex-1">{t("projects.selector.noProject")}</span>
                  {!activeProjectLeaf && <LuCheck className="h-4 w-4" />}
                </button>
              </div>
              <div className="max-h-60 overflow-y-auto overscroll-contain px-1 pb-1">
                {visibleDockerFolders.map(folder => {
                  const isSelected = workdir === folder.path;
                  return (
                    <button
                      key={folder.path}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => selectDockerWorkdir(folder.path)}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left hover:bg-muted"
                    >
                      <LuFolderCode
                        className={cn(
                          "h-4 w-4 shrink-0",
                          isSelected ? "text-sky-500" : "text-muted-foreground",
                        )}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{folder.name}</span>
                        <span className="block truncate font-mono text-xs text-muted-foreground">
                          {folder.path}
                        </span>
                      </span>
                      {isSelected && <LuCheck className="h-4 w-4 shrink-0 text-sky-500" />}
                    </button>
                  );
                })}
                {!visibleDockerFolders.length && (
                  <p role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">
                    {dockerFoldersLoading
                      ? t("projects.selector.loadingProjects")
                      : dockerQuery
                        ? t("projects.selector.noMatchingProjects")
                        : t("projects.selector.noProjectsYet")}
                  </p>
                )}
              </div>
              <div className="border-t bg-muted/15 p-1">
                <button
                  type="button"
                  onClick={() => openDockerCreate("repo")}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
                >
                  <LuGithub className="h-4 w-4 text-muted-foreground" />
                  {t("projects.selector.cloneFromGithub")}
                </button>
                <button
                  type="button"
                  onClick={() => openDockerCreate("new")}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
                >
                  <LuFolderPlus className="h-4 w-4 text-muted-foreground" />
                  {t("projects.selector.newProject")}
                </button>
              </div>
            </PopoverContent>
          </Popover>
          {activeProjectLeaf && activeLocalTarget.containerName && (
            <>
              <span className="h-4 w-px bg-border/60" />
              <ProjectBranchPicker
                key={`docker:${activeLocalTarget.containerName}:${workdir}`}
                uuid={LOCAL_REPOSITORY_UUID}
                path={`docker://${activeLocalTarget.containerName}${workdir}`}
                projectKey={getWorktreeProjectKey({ localTarget: activeLocalTarget }) || undefined}
              />
            </>
          )}
        </div>
        <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} initialMode={createMode} />
      </>
    );
  }

  const selected =
    current?.workspace_uuid === workspaceUuid &&
    (isLocalComputer ? current.runtime_kind === "local" : current.runtime_kind !== "local")
      ? current
      : null;
  const target = pending?.workspace_uuid === workspaceUuid ? pending : null;
  const filesystemUuid = filesystem?.workspace_uuid === workspaceUuid ? filesystem.uuid : undefined;
  const query = search.trim().toLocaleLowerCase();
  const visibleProjects = projects
    .filter(project => project.workspace_uuid === workspaceUuid)
    .filter(project =>
      isLocalComputer ? project.runtime_kind === "local" && !project.filesystem_path.startsWith("docker://") : project.runtime_kind !== "local",
    )
    .filter(project =>
      `${project.display_name} ${project.repo_full_name || ""} ${project.filesystem_path}`
        .toLocaleLowerCase()
        .includes(query),
    )
    .sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite) || a.display_name.localeCompare(b.display_name));

  const backendLocalPaths = new Set(
    projects
      .filter(p => p.workspace_uuid === workspaceUuid && p.runtime_kind === "local")
      .map(p => p.filesystem_path),
  );
  const visibleFallbackFolders = isLocalComputer
    ? localFallbackFolders
        .filter(lp => !backendLocalPaths.has(lp.path))
        .filter(lp => `${lp.name} ${lp.path}`.toLocaleLowerCase().includes(query))
    : [];

  const activeFallbackFolder: LocalComputerProject | null =
    isLocalComputer && !selected && activeLocalTarget?.folderPath
      ? localFallbackFolders.find(lp => lp.path === activeLocalTarget.folderPath) || {
          id: activeLocalTarget.folderPath,
          name:
            activeLocalTarget.folderPath.replace(/\\/g, "/").split("/").filter(Boolean).pop() ||
            activeLocalTarget.folderPath,
          path: activeLocalTarget.folderPath,
        }
      : null;

  const hasSelection = Boolean(selected || activeFallbackFolder);
  const triggerDisplayName =
    selected?.display_name || activeFallbackFolder?.name || t("projects.selector.noProject");

  const select = (project: IProject | null) => {
    const active = useWorkspacesStore.getState();
    if (workspaceUuid !== (active.currentWorkspace?.uuid || active.currentWorkspaceUuid)) return;
    const chosen = useChatBranchStore.getState().pending;
    if (chosen && chosen.project !== project?.uuid) useChatBranchStore.getState().setPending(null);
    useSandboxProjectsStore.setState({ currentSandbox: project });
    if (project) {
      if (project.runtime_kind === "local") {
        setActiveLocalAgentTarget({
          kind: "local",
          label: "This Computer",
          folderPath: project.filesystem_path,
        });
      } else {
        void useSandboxProjectsStore.getState().pickSandbox(project.uuid);
      }
    } else if (isLocalComputer) {
      setActiveLocalAgentTarget({
        kind: "local",
        label: "This Computer",
        folderPath: undefined,
      });
    }
    useChatStore.getState().setChatMode(project ? "code" : "chat");
    setOpen(false);
    setPending(null);
  };

  const selectFallbackFolder = (folder: LocalComputerProject) => {
    useSandboxProjectsStore.setState({ currentSandbox: null });
    setActiveLocalAgentTarget({
      kind: "local",
      label: "This Computer",
      folderPath: folder.path,
    });
    useChatStore.getState().setChatMode("code");
    setOpen(false);
    setPending(null);
  };

  const create = (mode: "new" | "folder" | "repo") => {
    setCreateMode(mode);
    setOpen(false);
    setPending(null);
    setCreateOpen(true);
  };
  const openSettings = (project: IProject) => {
    setOpen(false);
    setPending(null);
    setEditTarget(project);
  };
  const remove = (project: IProject) => {
    setOpen(false);
    setPending(null);
    setRemoveTarget(project);
  };

  const selectedDot = setupStatusDotClass(selected?.setup_status);

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-1 px-1 py-1 text-left">
        <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) { setSearch(""); setPending(null); } }}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t("projects.selector.chooseProjectAria", { name: triggerDisplayName })}
              title={selected?.repo_full_name || selected?.filesystem_path || activeFallbackFolder?.path}
              className="flex h-9 max-w-64 items-center gap-2 rounded-lg bg-transparent px-2.5 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              {hasSelection ? (
                <LuFolderCode
                  className={cn(
                    "h-4 w-4 shrink-0",
                    isLocalComputer ? "text-emerald-500" : "text-muted-foreground",
                  )}
                />
              ) : (
                <LuMessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{triggerDisplayName}</span>
              {selectedDot && <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", selectedDot)} />}
              <LuChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={8}
            className="w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl p-0 shadow-xl"
            onOpenAutoFocus={event => { event.preventDefault(); searchRef.current?.focus(); }}
          >
            {target ? (
              <>
                <div className="flex items-center gap-2 border-b px-3 py-3">
                  <button
                    type="button"
                    aria-label={t("projects.selector.backToProjects")}
                    onClick={() => setPending(null)}
                    className="rounded-md p-1 hover:bg-muted"
                  >
                    <LuArrowLeft className="h-4 w-4" />
                  </button>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{target.display_name}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">
                      {target.repo_full_name || target.filesystem_path}
                    </span>
                  </span>
                </div>
                <div className="p-2">
                  <ProjectBranchPicker
                    key={target.uuid}
                    uuid={filesystemUuid || target.uuid}
                    path={target.filesystem_path}
                    inline
                    onSelected={() => select(target)}
                    project={target}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 border-b px-3 py-2.5">
                  <LuSearch className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <input
                    ref={searchRef}
                    aria-label={t("projects.selector.searchAria")}
                    placeholder={t("projects.selector.searchPlaceholder")}
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none"
                  />
                </div>
                <div className="p-1">
                  <button
                    type="button"
                    aria-pressed={!hasSelection}
                    onClick={() => select(null)}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
                  >
                    <LuMessageSquare className="h-4 w-4 text-muted-foreground" />
                    <span className="flex-1">{t("projects.selector.noProject")}</span>
                    {!hasSelection && <LuCheck className="h-4 w-4" />}
                  </button>
                </div>
                <div className="max-h-60 overflow-y-auto overscroll-contain px-1 pb-1">
                  {visibleProjects.map(project => {
                    const dot = setupStatusDotClass(project.setup_status);
                    return (
                      <div key={project.uuid} className="flex items-center rounded-md hover:bg-muted">
                        <button
                          type="button"
                          aria-pressed={selected?.uuid === project.uuid}
                          onClick={() => select(project)}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left"
                        >
                          <LuFolderCode className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-medium">{project.display_name}</span>
                              {dot && <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot)} />}
                            </span>
                            <span className="block truncate font-mono text-xs text-muted-foreground">
                              {project.repo_full_name || project.filesystem_path}
                            </span>
                          </span>
                          {selected?.uuid === project.uuid && <LuCheck className="h-4 w-4 shrink-0" />}
                        </button>
                        <button
                          type="button"
                          aria-label={t("projects.edit.title")}
                          title={t("projects.edit.title")}
                          onClick={() => openSettings(project)}
                          className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-background hover:text-foreground"
                        >
                          <LuSettings2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={t("projects.selector.removeProjectAria", { name: project.display_name })}
                          title={t("projectDetail.removeProject")}
                          onClick={() => remove(project)}
                          className="mr-1 shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <LuTrash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                  {visibleFallbackFolders.map(folder => {
                    const isSelected = activeFallbackFolder?.path === folder.path;
                    return (
                      <div key={folder.id} className="flex items-center rounded-md hover:bg-muted">
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => selectFallbackFolder(folder)}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left"
                        >
                          <LuFolderCode
                            className={cn(
                              "h-4 w-4 shrink-0",
                              isSelected ? "text-emerald-500" : "text-muted-foreground",
                            )}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{folder.name}</span>
                            <span className="block truncate font-mono text-xs text-muted-foreground">
                              {folder.path}
                            </span>
                          </span>
                          {isSelected && <LuCheck className="h-4 w-4 shrink-0 text-emerald-500" />}
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${folder.name}`}
                          title="Remove folder from list"
                          onClick={() => removeLocalComputerProject(folder.path)}
                          className="mr-1 shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <LuTrash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                  {!visibleProjects.length && !visibleFallbackFolders.length && (
                    <p role="status" className="px-3 py-5 text-center text-sm text-muted-foreground">
                      {loading
                        ? t("projects.selector.loadingProjects")
                        : query
                          ? t("projects.selector.noMatchingProjects")
                          : t("projects.selector.noProjectsYet")}
                    </p>
                  )}
                </div>
                <div className="border-t bg-muted/15 p-1">
                  <button
                    type="button"
                    onClick={() => create("repo")}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
                  >
                    <LuGithub className="h-4 w-4 text-muted-foreground" />
                    {t("projects.selector.cloneFromGithub")}
                  </button>
                  <button
                    type="button"
                    onClick={() => create("new")}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-muted"
                  >
                    <LuFolderPlus className="h-4 w-4 text-muted-foreground" />
                    {t("projects.selector.newProject")}
                  </button>
                </div>
              </>
            )}
          </PopoverContent>
        </Popover>
        {selected && (
          <>
            <span className="h-4 w-px bg-border/60" />
            <ProjectBranchPicker
              key={selected.uuid}
              uuid={selected.runtime_kind === "local" ? LOCAL_REPOSITORY_UUID : (filesystemUuid || selected.uuid)}
              path={selected.filesystem_path}
              project={selected}
              projectKey={selected.uuid}
            />
            <button
              type="button"
              aria-label={t("projects.edit.title")}
              title={t("projects.edit.title")}
              onClick={() => setEditTarget(selected)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <LuSettings2 className="h-4 w-4" />
            </button>
          </>
        )}
        {!selected && activeFallbackFolder && (
          <>
            <span className="h-4 w-px bg-border/60" />
            <ProjectBranchPicker
              key={`local:${activeFallbackFolder.path}`}
              uuid={LOCAL_REPOSITORY_UUID}
              path={activeFallbackFolder.path}
              projectKey={getWorktreeProjectKey({ localTarget: activeLocalTarget }) || undefined}
            />
          </>
        )}
      </div>
      <CreateProjectDialog open={createOpen} onOpenChange={setCreateOpen} initialMode={createMode} />
      <EditProjectDialog project={editTarget} onOpenChange={open => { if (!open) setEditTarget(null); }} />
      <RemoveProjectDialog project={removeTarget} onOpenChange={open => { if (!open) setRemoveTarget(null); }} />
    </>
  );
}
