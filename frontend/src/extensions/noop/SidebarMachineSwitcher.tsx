"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  LuBox,
  LuCheck,
  LuChevronDown,
  LuDownload,
  LuLaptop,
  LuLoaderCircle,
  LuPencil,
  LuPlay,
  LuPlus,
  LuRefreshCw,
  LuServer,
  LuSettings2,
  LuSquare,
  LuTerminal,
  LuTrash2,
  LuTriangleAlert,
} from "react-icons/lu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toaster } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import useWorkspacesStore from "@/stores/workspaces";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import type { SidebarMachineSwitcherProps } from "@/extensions/types";
import {
  LOCAL_CONTAINERS_CHANGED_EVENT,
  getDesktopBridge,
  notifyLocalContainersChanged,
  type LocalAgentTarget,
  type LocalDockerContainer,
  type LocalRuntimeStatus,
} from "@/lib/desktop-bridge";
import {
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  LOCAL_PROJECTS_CHANGED_EVENT,
  getActiveLocalAgentTarget,
  getLocalComputerProjects,
  setActiveLocalAgentTarget,
} from "@/lib/request-stream";
import { useDesktopDockerSetup } from "@/hooks/use-desktop-docker-setup";
import { resetChatForMachineSwitch } from "@/lib/machine-switch";
import { usePathname, useRouter } from "@/lib/navigation";
import {
  DEFAULT_RUNTIME,
  normalizeRuntimeName,
  useLocalRuntimesStore,
  type LocalRuntime,
} from "./index";

const isUp = (runtime: LocalRuntime) =>
  runtime.status === "running" || runtime.status === "starting";

/**
 * OSS / Self-hosted sidebar Machine Switcher (replaces the old top-bar DesktopMachineSelector
 * and RuntimePicker). On regular OSS web with no named runtimes supported, renders the classic
 * Environments header.
 */
export default function OssSidebarMachineSwitcher({
  totalProjectsCount,
  onCreateProject,
}: SidebarMachineSwitcherProps) {
  const { t } = useTranslation("workspace");
  const { t: tChat } = useTranslation("chat");
  const pathname = usePathname();
  const router = useRouter();
  const workspaceUuid = useWorkspacesStore((state) => state.currentWorkspaceUuid);
  const { items, maxConcurrent, running, supported, pending, error, loading } =
    useLocalRuntimesStore();
  const selectedName = useLocalRuntimesStore((state) =>
    workspaceUuid ? state.selected[workspaceUuid] || DEFAULT_RUNTIME : DEFAULT_RUNTIME,
  );
  const { fetch, select, launch, stop } = useLocalRuntimesStore.getState();

  const desktopBridge = getDesktopBridge();
  const isDesktop = desktopBridge !== null;

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [localStatus, setLocalStatus] = useState<LocalRuntimeStatus | null>(null);
  const [sshCount, setSshCount] = useState(0);
  const [localLoading, setLocalLoading] = useState(false);
  const [localBusyName, setLocalBusyName] = useState<string | null>(null);
  const [containerToDelete, setContainerToDelete] = useState<LocalDockerContainer | null>(null);
  const [containerDeleteConfirmText, setContainerDeleteConfirmText] = useState("");
  const [isDeletingContainer, setIsDeletingContainer] = useState(false);
  const [renamingContainer, setRenamingContainer] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const refreshSeqRef = useRef(0);
  const [activeLocalTarget, setLocalTargetState] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget(),
  );
  const [fallbackLocalPaths, setFallbackLocalPaths] = useState<string[]>(() =>
    getLocalComputerProjects().map((p) => p.path),
  );
  const projects = useSandboxProjectsStore((state) => state.sandboxes);
  const { dockerInstalling, dockerSetupAction, runDockerSetup } = useDesktopDockerSetup(isDesktop);

  const localEnvProjects = useMemo(
    () =>
      projects.filter(
        (p) =>
          p.runtime_kind === "local" && !p.filesystem_path.startsWith("docker://") &&
          (!workspaceUuid || p.workspace_uuid === workspaceUuid),
      ),
    [projects, workspaceUuid],
  );

  const localProjectCount = useMemo(() => {
    const paths = new Set(localEnvProjects.map((p) => p.filesystem_path));
    for (const p of fallbackLocalPaths) paths.add(p);
    return paths.size;
  }, [localEnvProjects, fallbackLocalPaths]);

  useEffect(() => {
    if (workspaceUuid) void fetch(workspaceUuid);
  }, [workspaceUuid, fetch]);

  const isContainerDeleteConfirmed = useMemo(() => {
    if (!containerToDelete) return false;
    const trimmed = containerDeleteConfirmText.trim();
    return (
      trimmed.toLowerCase() === "delete" ||
      trimmed === containerToDelete.name ||
      trimmed === containerToDelete.containerName
    );
  }, [containerDeleteConfirmText, containerToDelete]);

  const applyManagedContainers = useCallback((containers?: LocalDockerContainer[]) => {
    if (!Array.isArray(containers)) return;
    refreshSeqRef.current += 1;
    setLocalStatus((prev) => (prev ? { ...prev, managedContainers: containers } : prev));
  }, []);

  const refreshDesktopState = useCallback(async () => {
    if (!desktopBridge) return;
    const seq = ++refreshSeqRef.current;
    setLocalLoading(true);
    try {
      const [st, sshList] = await Promise.all([
        desktopBridge.localRuntime.getStatus(),
        desktopBridge.ssh.list().catch(() => []),
      ]);
      if (seq !== refreshSeqRef.current) return;
      setLocalStatus(st);
      const active = getActiveLocalAgentTarget();
      if (st.dockerAvailable && st.managedContainers && active?.kind === "docker" &&
          !st.managedContainers.some(c => c.containerName === active.containerName)) {
        setActiveLocalAgentTarget(null);
        useSandboxProjectsStore.setState({ currentSandbox: null });
      }
      setSshCount(sshList.length);
    } catch {
      // Ignore transient IPC errors
    } finally {
      if (seq === refreshSeqRef.current) {
        setLocalLoading(false);
      }
    }
  }, [desktopBridge]);

  useEffect(() => {
    if (!isDesktop) return;
    void refreshDesktopState();
    const onContainersChanged = () => void refreshDesktopState();
    const onTargetChanged = () => setLocalTargetState(getActiveLocalAgentTarget());
    const onProjectsChanged = () =>
      setFallbackLocalPaths(getLocalComputerProjects().map((p) => p.path));
    window.addEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onContainersChanged);
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    window.addEventListener(LOCAL_PROJECTS_CHANGED_EVENT, onProjectsChanged);
    return () => {
      window.removeEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onContainersChanged);
      window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
      window.removeEventListener(LOCAL_PROJECTS_CHANGED_EVENT, onProjectsChanged);
    };
  }, [isDesktop, refreshDesktopState]);

  useEffect(() => {
    if (!open) return;
    if (workspaceUuid && supported) void fetch(workspaceUuid);
    if (isDesktop) void refreshDesktopState();
  }, [open, workspaceUuid, supported, isDesktop, fetch, refreshDesktopState]);

  // On web OSS without named runtimes, fall back to the clean Environments header
  if (!isDesktop && (!workspaceUuid || !supported)) {
    return (
      <div className="flex justify-between items-center px-2 py-1.5">
        <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
          {tChat("sidebar.projects")} {totalProjectsCount > 0 ? `(${totalProjectsCount})` : ""}
        </span>
        <button
          type="button"
          aria-label={tChat("sidebar.newProject")}
          title={tChat("sidebar.createProject")}
          onClick={onCreateProject}
          className="h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <LuPlus className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  const selected = items.find((item) => item.name === selectedName);
  const atLimit = maxConcurrent !== null && running >= maxConcurrent;
  const draftName = normalizeRuntimeName(draft);
  const draftExists = Boolean(draftName && items.some((item) => item.name === draftName));
  const localContainers: LocalDockerContainer[] = localStatus?.managedContainers ?? [];

  const handleSelectThisComputer = () => {
    const wasAlreadyLocal =
      activeLocalTarget?.kind === "local" || activeLocalTarget?.kind === "folder";
    const existingLocalEnv = localEnvProjects[0] || null;
    const existingFallback = getLocalComputerProjects()[0] || null;
    const currentPath =
      activeLocalTarget && (activeLocalTarget.kind === "local" || activeLocalTarget.kind === "folder")
        ? activeLocalTarget.folderPath
        : existingLocalEnv?.filesystem_path || existingFallback?.path;
    const matchedEnv =
      localEnvProjects.find((p) => p.filesystem_path === currentPath) || existingLocalEnv;
    useSandboxProjectsStore.setState({ currentSandbox: matchedEnv || null });
    setActiveLocalAgentTarget({
      kind: "local",
      label: "This Computer",
      folderPath: currentPath,
    });
    if (!wasAlreadyLocal) {
      resetChatForMachineSwitch({
        pathname,
        push: router.push,
        chatMode: matchedEnv || currentPath ? "code" : "chat",
      });
    }
    setOpen(false);
  };

  const handleSelectLocalContainer = async (container: LocalDockerContainer) => {
    if (!desktopBridge || localBusyName || renamingContainer === container.containerName) return;
    if (container.state !== "running") {
      setLocalBusyName(container.containerName);
      try {
        const res = await desktopBridge.localRuntime.startContainer(container.containerName);
        if (!res.ok) {
          toaster.create({
            title: "Failed to start container",
            description: res.error || "Docker operation failed.",
            type: "error",
          });
          return;
        }
        notifyLocalContainersChanged();
        await refreshDesktopState();
      } finally {
        setLocalBusyName(null);
      }
    }
    const wasSameDocker =
      activeLocalTarget?.kind === "docker" &&
      activeLocalTarget.containerName === container.containerName;
    useSandboxProjectsStore.setState({ currentSandbox: null });
    setActiveLocalAgentTarget({
      kind: "docker",
      containerName: container.containerName,
      label: container.name,
      workdir: "/workspace",
    });
    if (!wasSameDocker) {
      resetChatForMachineSwitch({
        pathname,
        push: router.push,
        chatMode: "code",
      });
    }
    setOpen(false);
  };

  const handleLocalContainerAction = async (
    container: LocalDockerContainer,
    action: "start" | "stop",
    e?: React.MouseEvent,
  ) => {
    if (e) e.stopPropagation();
    if (!desktopBridge || localBusyName) return;
    setLocalBusyName(container.containerName);
    try {
      const res =
        action === "start"
          ? await desktopBridge.localRuntime.startContainer(container.containerName)
          : await desktopBridge.localRuntime.stopContainer(container.containerName);
      if (!res.ok) {
        toaster.create({
          title: `Failed to ${action} container`,
          description: res.error || "Docker operation failed.",
          type: "error",
        });
        return;
      }
      applyManagedContainers(res.containers);
      if (
        action === "stop" &&
        activeLocalTarget?.kind === "docker" &&
        activeLocalTarget.containerName === container.containerName
      ) {
        setActiveLocalAgentTarget(null);
        useSandboxProjectsStore.setState({ currentSandbox: null });
        resetChatForMachineSwitch({ pathname, push: router.push, chatMode: "chat" });
      }
      notifyLocalContainersChanged();
    } finally {
      setLocalBusyName(null);
    }
  };

  const handleConfirmDeleteLocalContainer = async () => {
    if (!desktopBridge || !containerToDelete || !isContainerDeleteConfirmed || isDeletingContainer) {
      return;
    }
    const container = containerToDelete;
    setIsDeletingContainer(true);
    setLocalBusyName(container.containerName);
    try {
      const res = await desktopBridge.localRuntime.removeContainer(container.containerName);
      if (!res.ok) {
        toaster.create({
          title: t("vm.localDocker.actionErrorTitle", { defaultValue: "Local Docker action failed" }),
          description: res.error || "Docker operation failed.",
          type: "error",
        });
        return;
      }
      applyManagedContainers(res.containers);
      if (
        activeLocalTarget?.kind === "docker" &&
        activeLocalTarget.containerName === container.containerName
      ) {
        setActiveLocalAgentTarget(null);
        useSandboxProjectsStore.setState({ currentSandbox: null });
        resetChatForMachineSwitch({ pathname, push: router.push, chatMode: "chat" });
      }
      toaster.create({
        title: t("vm.localDocker.removedTitle", { defaultValue: "Local container removed" }),
        description: t("vm.localDocker.removedDesc", {
          name: container.name,
          defaultValue: `${container.name} has been permanently deleted.`,
        }),
        type: "info",
      });
      setContainerToDelete(null);
      setContainerDeleteConfirmText("");
      notifyLocalContainersChanged();
    } finally {
      setIsDeletingContainer(false);
      setLocalBusyName(null);
    }
  };

  const handleRenameLocalContainer = async (container: LocalDockerContainer) => {
    const trimmed = renameDraft.trim();
    if (!desktopBridge || !trimmed || localBusyName) return;
    setLocalBusyName(container.containerName);
    try {
      const res = await desktopBridge.localRuntime.renameContainer(container.containerName, trimmed);
      if (!res.ok) {
        toaster.create({
          title: "Failed to rename container",
          description: res.error || "Docker rename failed.",
          type: "error",
        });
        return;
      }
      applyManagedContainers(res.containers);
      if (
        activeLocalTarget?.kind === "docker" &&
        activeLocalTarget.containerName === container.containerName &&
        res.container
      ) {
        setActiveLocalAgentTarget({
          ...activeLocalTarget,
          containerName: res.container.containerName,
          label: res.container.name,
        });
      }
      setRenamingContainer(null);
      setRenameDraft("");
      notifyLocalContainersChanged();
      await refreshDesktopState();
    } finally {
      setLocalBusyName(null);
    }
  };

  const handleQuickDockerSetup = async () => {
    if (dockerInstalling) return;
    const res = await runDockerSetup({
      localStatus,
      onStatus: (status) => setLocalStatus(status),
    });
    if (!res) return;
    toaster.create({
      title: res.ok ? res.message : res.error || res.message || "Docker setup failed",
      type: res.ok ? "success" : "error",
    });
    await refreshDesktopState();
  };

  const openDesktopControlCenter = (tab: "servers" | "local" | "ssh" | "ports") => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent("nr-desktop:open-control-center", { detail: tab }));
  };

  const pickRuntime = async (runtime: LocalRuntime) => {
    if (!workspaceUuid) return;
    const wasDifferentMachine = Boolean(activeLocalTarget) || selectedName !== runtime.name;
    setActiveLocalAgentTarget(null);
    if (wasDifferentMachine) {
      const currentSandbox = useSandboxProjectsStore.getState().currentSandbox;
      if (currentSandbox?.runtime_kind === "local") {
        useSandboxProjectsStore.setState({ currentSandbox: null });
      }
      resetChatForMachineSwitch({ pathname, push: router.push, chatMode: "chat" });
    }
    if (isUp(runtime)) {
      select(workspaceUuid, runtime.name);
      setOpen(false);
      return;
    }
    await launch(workspaceUuid, runtime.name);
  };

  const submitRuntime = async (event: FormEvent) => {
    event.preventDefault();
    if (!workspaceUuid || !draftName) return;
    if (await launch(workspaceUuid, draftName)) setDraft("");
  };

  const isLocalDocker = activeLocalTarget?.kind === "docker";
  const isLocalComputer =
    activeLocalTarget?.kind === "local" || activeLocalTarget?.kind === "folder";

  const triggerLabel = isLocalComputer
    ? "This Computer"
    : activeLocalTarget
      ? activeLocalTarget.label || activeLocalTarget.containerName || "Local Docker"
      : supported && items.length > 0
        ? selectedName
        : "Server Sandbox";

  const triggerDot = activeLocalTarget
    ? "bg-emerald-500"
    : selected && isUp(selected)
      ? "bg-emerald-500"
      : "bg-indigo-400";

  return (
    <div className="flex items-center justify-between gap-1 px-1.5 py-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="sidebar-machine-switcher"
            className="group inline-flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <span aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", triggerDot)} />
            {isLocalComputer ? (
              <LuLaptop className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            ) : activeLocalTarget?.kind === "docker" ? (
              <LuBox className="h-3.5 w-3.5 shrink-0 text-sky-500" />
            ) : (
              <LuServer className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate text-xs font-semibold tracking-tight text-foreground/90 group-hover:text-foreground">
              {triggerLabel}
            </span>
            {isLocalComputer && localProjectCount > 0 ? (
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {localProjectCount}
              </span>
            ) : !activeLocalTarget && totalProjectsCount > 0 ? (
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {totalProjectsCount}
              </span>
            ) : null}
            <LuChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform group-data-[state=open]:rotate-180" />
          </button>
        </PopoverTrigger>

        <PopoverContent
          align="start"
          sideOffset={6}
          onFocusOutside={(e) => e.preventDefault()}
          className="w-[292px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-3 py-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Machines
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => {
                  if (workspaceUuid && supported) void fetch(workspaceUuid);
                  if (isDesktop) void refreshDesktopState();
                }}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                title="Refresh"
              >
                <LuRefreshCw className={cn("h-3 w-3", (loading || localLoading) && "animate-spin")} />
              </button>
              {isDesktop && (
                <button
                  type="button"
                  onClick={() => openDesktopControlCenter("servers")}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  title="Desktop Control Center (Ctrl+Shift+D)"
                >
                  <LuSettings2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-[400px] overflow-y-auto divide-y divide-border/50">
            {/* Server / Named Runtimes */}
            <div className="p-1.5 space-y-1">
              {supported && items.length > 0 && workspaceUuid ? (
                <>
                  {items.map((runtime) => {
                    const active = !activeLocalTarget && runtime.name === selectedName;
                    const busy = pending === runtime.name;
                    return (
                      <div
                        key={runtime.name}
                        className={cn(
                          "group flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs",
                          active ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
                        )}
                      >
                        <button
                          type="button"
                          disabled={busy || (!isUp(runtime) && atLimit)}
                          onClick={() => void pickRuntime(runtime)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:opacity-60"
                        >
                          <span
                            className={cn(
                              "h-2 w-2 shrink-0 rounded-full",
                              isUp(runtime) ? "bg-emerald-500" : "bg-muted-foreground/40",
                            )}
                          />
                          <span className="truncate font-medium">{runtime.name}</span>
                          {active && <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />}
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">
                            {busy ? t("runtimes.working") : t(`runtimes.status.${runtime.status}`)}
                          </span>
                        </button>
                        {isUp(runtime) ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void stop(workspaceUuid, runtime.name)}
                            className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                            title={t("runtimes.stop", { name: runtime.name })}
                          >
                            <LuSquare className="h-3 w-3" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || atLimit}
                            onClick={() => void launch(workspaceUuid, runtime.name)}
                            className="rounded p-1 text-muted-foreground hover:bg-background hover:text-emerald-500"
                            title={t("runtimes.start", { name: runtime.name })}
                          >
                            <LuPlay className="h-3 w-3" />
                          </button>
                        )}
                        {!runtime.is_default && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void stop(workspaceUuid, runtime.name, { remove: true })}
                            className="rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                            title={t("runtimes.remove", { name: runtime.name })}
                          >
                            <LuTrash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  <form onSubmit={submitRuntime} className="mt-1.5 flex items-center gap-1.5 px-1 pt-1.5 border-t border-border/50">
                    <input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      placeholder={t("runtimes.namePlaceholder")}
                      maxLength={24}
                      className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs outline-none focus:border-ring"
                    />
                    <button
                      type="submit"
                      disabled={!draftName || draftExists || atLimit || pending !== null}
                      className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
                    >
                      <LuPlus className="h-3.5 w-3.5" />
                      {t("runtimes.launch")}
                    </button>
                  </form>
                  {error && <p className="px-2 text-[11px] text-destructive">{error}</p>}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const wasLocal = Boolean(activeLocalTarget);
                    setActiveLocalAgentTarget(null);
                    if (wasLocal) {
                      const currentSandbox = useSandboxProjectsStore.getState().currentSandbox;
                      if (currentSandbox?.runtime_kind === "local") {
                        useSandboxProjectsStore.setState({ currentSandbox: null });
                      }
                      resetChatForMachineSwitch({ pathname, push: router.push, chatMode: "chat" });
                    }
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                    !activeLocalTarget
                      ? "bg-accent text-accent-foreground font-medium"
                      : "hover:bg-muted/60 text-foreground",
                  )}
                >
                  <LuServer className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                  <span className="flex-1 truncate">Connected Server Sandbox</span>
                  {!activeLocalTarget && <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />}
                </button>
              )}
            </div>

            {/* Desktop Local Folder + Docker + SSH */}
            {isDesktop && (
              <div className="p-1.5 space-y-1 bg-muted/10">
                <div className="flex items-center justify-between px-2 pt-1 pb-0.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    This Computer
                  </span>
                  <button
                    type="button"
                    onClick={() => openDesktopControlCenter("local")}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <LuPlus className="h-2.5 w-2.5" />
                    <span>Docker</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleSelectThisComputer}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                    isLocalComputer
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-muted/60 text-foreground",
                  )}
                >
                  <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                  <LuLaptop className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">This Computer</span>
                      {isLocalComputer && <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />}
                    </div>
                    <div className="text-[10px] text-muted-foreground">Run directly on this machine</div>
                  </div>
                  {localProjectCount > 0 && (
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {localProjectCount}
                    </span>
                  )}
                </button>

                {localStatus && !localStatus.dockerAvailable ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2 py-1.5 text-[11px]">
                    <span className="truncate text-muted-foreground">
                      {localStatus.dockerInstallState === "permission_denied" || localStatus.dockerPermissionDenied
                        ? "Docker permissions needed"
                        : localStatus.dockerInstallState === "daemon_stopped" || localStatus.dockerCliInstalled
                          ? "Docker stopped"
                          : "Docker not installed"}
                    </span>
                    <button
                      type="button"
                      disabled={dockerInstalling}
                      onClick={() => void handleQuickDockerSetup()}
                      className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400"
                    >
                      {dockerInstalling ? (
                        <LuLoaderCircle className="h-2.5 w-2.5 animate-spin" />
                      ) : localStatus.dockerInstallState === "daemon_stopped" ||
                        localStatus.dockerInstallState === "permission_denied" ||
                        localStatus.dockerCliInstalled ? (
                        <LuPlay className="h-2.5 w-2.5" />
                      ) : (
                        <LuDownload className="h-2.5 w-2.5" />
                      )}
                      <span>
                        {dockerInstalling
                          ? dockerSetupAction === "start"
                            ? "Starting…"
                            : dockerSetupAction === "permissions"
                              ? "Configuring…"
                              : "Installing…"
                          : localStatus.dockerInstallState === "permission_denied" || localStatus.dockerPermissionDenied
                            ? "Fix"
                            : localStatus.dockerInstallState === "daemon_stopped" || localStatus.dockerCliInstalled
                              ? "Start"
                              : "Install"}
                      </span>
                    </button>
                  </div>
                ) : (
                  localContainers.map((c) => {
                    const isRunning = c.state === "running";
                    const isBusy = localBusyName === c.containerName;
                    const isSelected =
                      activeLocalTarget?.kind === "docker" &&
                      activeLocalTarget.containerName === c.containerName;
                    const isRenaming = renamingContainer === c.containerName;
                    return (
                      <div
                        key={c.containerName}
                        role={!isRenaming ? "button" : undefined}
                        tabIndex={!isRenaming ? 0 : undefined}
                        onClick={() => {
                          if (isRenaming || isBusy) return;
                          void handleSelectLocalContainer(c);
                        }}
                        onKeyDown={(e) => {
                          if (isRenaming || isBusy) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            void handleSelectLocalContainer(c);
                          }
                        }}
                        className={cn(
                          "flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs",
                          !isRenaming && !isBusy && "cursor-pointer",
                          isBusy && "opacity-75 cursor-wait",
                          isSelected ? "bg-emerald-500/10" : "hover:bg-muted/60",
                        )}
                      >
                        <span
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            isBusy
                              ? "bg-amber-500 animate-pulse"
                              : isRunning
                                ? "bg-emerald-500"
                                : "bg-muted-foreground/40",
                          )}
                        />
                        <LuBox className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                        {isRenaming ? (
                          <input
                            type="text"
                            value={renameDraft}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleRenameLocalContainer(c);
                              } else if (e.key === "Escape") {
                                setRenamingContainer(null);
                                setRenameDraft("");
                              }
                            }}
                            autoFocus
                            className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                          />
                        ) : (
                          <span className="truncate flex-1 font-medium">{c.name}</span>
                        )}
                        <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                          {isRenaming ? (
                            <button
                              type="button"
                              onClick={() => void handleRenameLocalContainer(c)}
                              className="rounded p-1 text-emerald-500 hover:bg-background"
                            >
                              <LuCheck className="h-3 w-3" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              title="Rename container"
                              onClick={() => {
                                setRenamingContainer(c.containerName);
                                setRenameDraft(c.name);
                              }}
                              className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                            >
                              <LuPencil className="h-3 w-3" />
                            </button>
                          )}
                          {isRunning ? (
                            <button
                              type="button"
                              onClick={(e) => void handleLocalContainerAction(c, "stop", e)}
                              className="rounded p-1 text-muted-foreground hover:bg-background"
                            >
                              <LuSquare className="h-3 w-3" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => void handleLocalContainerAction(c, "start", e)}
                              className="rounded p-1 text-muted-foreground hover:bg-background hover:text-emerald-500"
                            >
                              <LuPlay className="h-3 w-3" />
                            </button>
                          )}
                          {c.managed && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpen(false);
                                setContainerDeleteConfirmText("");
                                setContainerToDelete(c);
                              }}
                              title={t("vm.localDocker.removeButton", { defaultValue: "Remove" })}
                              className="rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-50"
                            >
                              <LuTrash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}

                <button
                  type="button"
                  onClick={() => openDesktopControlCenter("ssh")}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                >
                  <LuTerminal className="h-3.5 w-3.5 shrink-0" />
                  <span className="flex-1 truncate">SSH Servers &amp; Ports</span>
                  {sshCount > 0 && <span className="font-mono text-[10px]">{sshCount}</span>}
                </button>
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {!isLocalDocker && (
        <button
          type="button"
          aria-label={tChat("sidebar.newProject")}
          title={tChat("sidebar.createProject")}
          onClick={onCreateProject}
          className="h-6 w-6 inline-flex shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <LuPlus className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Delete Local Docker Container Confirmation Dialog */}
      <Dialog
        open={Boolean(containerToDelete)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isDeletingContainer) {
            setContainerToDelete(null);
            setContainerDeleteConfirmText("");
          }
        }}
      >
        <DialogContent className="max-w-md rounded-2xl border border-border bg-card p-6 shadow-2xl">
          <DialogHeader className="flex flex-col gap-1 text-left">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
                <LuTriangleAlert className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-sm font-semibold text-foreground">
                  {t("vm.localDocker.deleteDialogTitle", {
                    name: containerToDelete?.name,
                    defaultValue: `Delete ${containerToDelete?.name || ""}?`,
                  })}
                </DialogTitle>
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  {t("vm.localDocker.deleteDialogSubtitle", {
                    containerName: containerToDelete?.containerName,
                    defaultValue: `${containerToDelete?.containerName || ""} · Local Docker Container`,
                  })}
                </p>
              </div>
            </div>
          </DialogHeader>

          <div className="space-y-3.5 py-1 text-xs">
            <p className="leading-relaxed text-muted-foreground">
              {t("vm.localDocker.deleteDialogWarning", {
                defaultValue:
                  "This action cannot be undone. Deleting this container will stop its running processes and permanently remove its container filesystem and any unpushed files inside /workspace (host-mounted folders remain untouched).",
              })}
            </p>

            <div className="space-y-2 pt-0.5">
              <label
                htmlFor="oss-sidebar-docker-delete-confirmation"
                className="block text-[11px] leading-relaxed text-muted-foreground"
              >
                <Trans
                  i18nKey="vm.localDocker.confirmLabel"
                  ns="workspace"
                  values={{ name: containerToDelete?.name || "" }}
                  defaults="To confirm, type <name>{{name}}</name> below:"
                  components={{
                    name: (
                      <span className="font-mono font-semibold text-foreground select-all bg-muted px-1.5 py-0.5 rounded border border-border/70" />
                    ),
                  }}
                />
              </label>
              <Input
                id="oss-sidebar-docker-delete-confirmation"
                value={containerDeleteConfirmText}
                onChange={(e) => setContainerDeleteConfirmText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && isContainerDeleteConfirmed && !isDeletingContainer) {
                    e.preventDefault();
                    void handleConfirmDeleteLocalContainer();
                  }
                }}
                placeholder={containerToDelete?.name}
                className="h-9 font-mono text-xs border-border bg-background focus-visible:ring-destructive/30 focus-visible:border-destructive"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                disabled={isDeletingContainer}
              />
            </div>
          </div>

          <DialogFooter className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setContainerToDelete(null);
                setContainerDeleteConfirmText("");
              }}
              disabled={isDeletingContainer}
              className="w-full sm:w-auto text-xs"
            >
              {t("common.cancel", { defaultValue: "Cancel" })}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void handleConfirmDeleteLocalContainer()}
              disabled={!isContainerDeleteConfirmed || isDeletingContainer}
              loading={isDeletingContainer}
              className="w-full sm:w-auto text-xs gap-1.5 font-medium"
            >
              <LuTrash2 className="h-3.5 w-3.5" />
              {isDeletingContainer
                ? t("vm.localDocker.deletingContainer", { defaultValue: "Deleting…" })
                : t("vm.localDocker.deleteContainerButton", { defaultValue: "Delete Container" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
