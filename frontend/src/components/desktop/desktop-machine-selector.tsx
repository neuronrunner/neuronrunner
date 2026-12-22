"use client";

import { useCallback, useEffect, useState } from "react";
import {
  LuBox,
  LuCheck,
  LuChevronDown,
  LuFolderOpen,
  LuLoader,
  LuPlay,
  LuPlus,
  LuRefreshCw,
  LuServer,
  LuSquare,
  LuTrash2,
} from "react-icons/lu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import {
  getDesktopBridge,
  LOCAL_CONTAINERS_CHANGED_EVENT,
  notifyLocalContainersChanged,
  type LocalAgentTarget,
  type LocalDockerContainer,
  type LocalRuntimeStatus,
} from "@/lib/desktop-bridge";
import {
  getActiveLocalAgentTarget,
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  setActiveLocalAgentTarget,
} from "@/lib/request-stream";
import { cn } from "@/lib/utils";

/**
 * Top-bar Machine selector for Desktop builds when no Cloud VM toolbar extension
 * is installed. Lets users pick a Local Docker container, pick a Dockerless local
 * folder (bwrap sandbox), start/fix Docker, or jump straight to creating containers.
 */
export function DesktopMachineSelector() {
  const bridge = getDesktopBridge();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<LocalRuntimeStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [activeTarget, setActiveTarget] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget()
  );

  const refresh = useCallback(async () => {
    if (!bridge) return;
    setLoading(true);
    try {
      const st = await bridge.localRuntime.getStatus();
      setStatus(st);
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    void refresh();
    const onContainersChanged = () => void refresh();
    const onTargetChanged = () => setActiveTarget(getActiveLocalAgentTarget());
    window.addEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onContainersChanged);
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    return () => {
      window.removeEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onContainersChanged);
      window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    };
  }, [bridge, refresh]);

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  if (!bridge) return null;

  const containers: LocalDockerContainer[] = status?.managedContainers ?? [];
  const runningCount = containers.filter((c) => c.state === "running").length;

  const openLocalControlCenter = () => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent("nr-desktop:open-control-center", { detail: "local" }));
  };

  const handlePickFolder = async () => {
    const picked = await bridge.localRuntime.pickFolder();
    if (picked.ok && picked.path) {
      const label = picked.path.split(/[\\/]/).filter(Boolean).pop() || picked.path;
      setActiveLocalAgentTarget({
        kind: "folder",
        folderPath: picked.path,
        label,
        useBwrap: true,
      });
      setOpen(false);
      toaster.create({
        title: `Local folder active: ${label}`,
        description: "Runs directly on your machine with zero cloud cost and syncs to your account.",
        type: "success",
      });
    }
  };

  const handleDockerSetupAction = async () => {
    setActionBusy("docker-setup");
    try {
      const res =
        status?.dockerInstallState === "not_installed"
          ? await bridge.localRuntime.installDocker()
          : await bridge.localRuntime.startDockerDaemon();
      if (res.status) setStatus(res.status);
      else await refresh();
      notifyLocalContainersChanged();
      if (!res.ok) {
        toaster.create({
          title: "Docker setup failed",
          description: res.error || res.message || "Could not start Docker Engine.",
          type: "error",
        });
      } else {
        toaster.create({
          title: res.requiresRelogin ? "Re-login required" : "Docker Engine ready",
          description: res.message,
          type: res.requiresRelogin ? "warning" : "success",
        });
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleContainerAction = async (
    action: "start" | "stop" | "remove",
    container: LocalDockerContainer
  ) => {
    setActionBusy(`${action}:${container.containerName}`);
    try {
      const res =
        action === "start"
          ? await bridge.localRuntime.startContainer(container.containerName)
          : action === "stop"
            ? await bridge.localRuntime.stopContainer(container.containerName)
            : await bridge.localRuntime.removeContainer(container.containerName);

      if (!res.ok) {
        toaster.create({
          title: `Failed to ${action} container`,
          description: res.error || "Docker operation failed.",
          type: "error",
        });
      } else {
        if (
          (action === "stop" || action === "remove") &&
          activeTarget?.kind === "docker" &&
          activeTarget.containerName === container.containerName
        ) {
          setActiveLocalAgentTarget(null);
        }
        notifyLocalContainersChanged();
        await refresh();
      }
    } finally {
      setActionBusy(null);
    }
  };

  const triggerLabel = activeTarget
    ? activeTarget.kind === "folder"
      ? `Folder: ${activeTarget.label}`
      : `Local: ${activeTarget.label}`
    : runningCount > 0
      ? `Local (${runningCount})`
      : "Machines";

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="desktop-machine-selector-trigger"
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-all",
            activeTarget
              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20"
              : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
          )}
          title="Select Local Docker container, Local Folder, or Server sandbox"
        >
          <span
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              activeTarget
                ? "bg-emerald-500"
                : status?.dockerAvailable
                  ? "bg-sky-500"
                  : "bg-amber-500"
            )}
          />
          {activeTarget?.kind === "folder" ? (
            <LuFolderOpen className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <LuBox className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="max-w-[140px] truncate">{triggerLabel}</span>
          <LuChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        sideOffset={8}
        className="w-80 rounded-xl border border-border/70 bg-popover p-2.5 shadow-xl backdrop-blur-xl space-y-2.5"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Machines &amp; Local Runtime
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            title="Refresh Docker status"
          >
            <LuRefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>

        {/* Default Server Sandbox option */}
        <button
          type="button"
          onClick={() => {
            setActiveLocalAgentTarget(null);
            setOpen(false);
          }}
          className={cn(
            "flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
            !activeTarget
              ? "border-primary/40 bg-primary/10 text-foreground"
              : "border-border/60 hover:bg-muted/60 text-muted-foreground"
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            <LuServer className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
            <span className="truncate font-medium text-foreground">Connected Server Sandbox</span>
          </span>
          {!activeTarget && <LuCheck className="h-3.5 w-3.5 shrink-0 text-primary" />}
        </button>

        {/* Local Folder (No Docker) */}
        <div className="rounded-lg border border-border/60 bg-muted/20 p-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-foreground flex items-center gap-1.5">
              <LuFolderOpen className="h-3.5 w-3.5 text-emerald-500" />
              Local Folder (No Docker)
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handlePickFolder()}
              className="h-6 px-2 text-[11px]"
            >
              Choose Folder
            </Button>
          </div>
          {activeTarget?.kind === "folder" && (
            <div className="truncate rounded bg-emerald-500/10 px-2 py-1 font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
              Active: {activeTarget.folderPath}
            </div>
          )}
        </div>

        {/* Local Docker Containers */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-[11px] font-medium text-foreground flex items-center gap-1.5">
              <LuBox className="h-3.5 w-3.5 text-sky-500" />
              Local Docker Containers
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openLocalControlCenter}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <LuPlus className="h-3 w-3" />
              <span>New</span>
            </Button>
          </div>

          {status && !status.dockerAvailable ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-2">
              <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                {status.error || "Docker Engine is not running."}
              </p>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  disabled={actionBusy === "docker-setup"}
                  onClick={() => void handleDockerSetupAction()}
                  className="h-7 gap-1.5 px-2.5 text-[11px]"
                >
                  {actionBusy === "docker-setup" && <LuLoader className="h-3 w-3 animate-spin" />}
                  <span>
                    {status.dockerInstallState === "not_installed"
                      ? "Install Docker"
                      : status.dockerInstallState === "permission_denied"
                        ? "Fix Permissions"
                        : "Start Docker"}
                  </span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={openLocalControlCenter}
                  className="h-7 px-2 text-[11px]"
                >
                  Open Control Center
                </Button>
              </div>
            </div>
          ) : containers.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 px-3 py-3 text-center space-y-1.5">
              <p className="text-[11px] text-muted-foreground">No local Docker containers yet.</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={openLocalControlCenter}
                className="h-7 gap-1 px-2.5 text-[11px]"
              >
                <LuPlus className="h-3 w-3" />
                <span>Create Local Container</span>
              </Button>
            </div>
          ) : (
            <div className="max-h-52 space-y-1 overflow-y-auto pr-0.5">
              {containers.map((c) => {
                const isRunning = c.state === "running";
                const isSelected =
                  activeTarget?.kind === "docker" && activeTarget.containerName === c.containerName;
                return (
                  <div
                    key={c.containerName}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-xs transition-colors",
                      isSelected
                        ? "border-emerald-500/40 bg-emerald-500/10"
                        : "border-border/60 hover:bg-muted/50"
                    )}
                  >
                    <button
                      type="button"
                      disabled={!isRunning}
                      onClick={() => {
                        setActiveLocalAgentTarget({
                          kind: "docker",
                          containerName: c.containerName,
                          label: c.name,
                        });
                        setOpen(false);
                        toaster.create({
                          title: `Local container active: ${c.name}`,
                          description: "Chat runs locally inside this container.",
                          type: "success",
                        });
                      }}
                      className="min-w-0 flex-1 text-left disabled:opacity-60"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            "h-1.5 w-1.5 shrink-0 rounded-full",
                            isRunning ? "bg-emerald-500" : "bg-muted-foreground/50"
                          )}
                        />
                        <span className="truncate font-medium text-foreground">{c.name}</span>
                        {isSelected && <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />}
                      </div>
                      <div className="truncate pl-3 text-[10px] text-muted-foreground">{c.image}</div>
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
                      {isRunning ? (
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => void handleContainerAction("stop", c)}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-amber-500"
                          title="Stop container"
                        >
                          <LuSquare className="h-3 w-3" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => void handleContainerAction("start", c)}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-emerald-500"
                          title="Start container"
                        >
                          <LuPlay className="h-3 w-3" />
                        </button>
                      )}
                      {c.managed && (
                        <button
                          type="button"
                          disabled={actionBusy !== null}
                          onClick={() => void handleContainerAction("remove", c)}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                          title="Remove container"
                        >
                          <LuTrash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default DesktopMachineSelector;
