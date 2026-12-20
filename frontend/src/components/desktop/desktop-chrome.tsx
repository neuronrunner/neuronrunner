"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, Cloud, CloudOff, Download, Eye, HardDrive, Loader2, Network, Settings2, Terminal, X } from "lucide-react";
import {
  LOCAL_CONTAINERS_CHANGED_EVENT,
  getDesktopBridge,
  type CloudSyncStatus,
  type DesktopAppInfo,
  type DesktopUpdateStatus,
  type LocalRuntimeStatus,
  type ServerProfile,
} from "@/lib/desktop-bridge";
import { useDesktopDockerSetup } from "@/hooks/use-desktop-docker-setup";
import { toaster } from "@/components/ui/toaster";
import DesktopControlCenter, { type DesktopControlTab } from "./desktop-control-center";
import DesktopTitlebar from "./desktop-titlebar";

/**
 * Renders the VS Code-style bottom desktop status bar + Desktop Control Center
 * ONLY when running inside Neuron Runner Desktop (Electron). Returns null in
 * regular web browsers with zero runtime overhead.
 */
export default function DesktopChrome() {
  const bridge = getDesktopBridge();
  const navigate = useNavigate();

  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [controlTab, setControlTab] = useState<DesktopControlTab>("servers");
  const [activeProfile, setActiveProfile] = useState<ServerProfile | null>(null);
  const [localStatus, setLocalStatus] = useState<LocalRuntimeStatus | null>(null);
  const [sshCount, setSshCount] = useState(0);
  const [activePortCount, setActivePortCount] = useState(0);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus | null>(null);
  const [liveViewerCount, setLiveViewerCount] = useState(0);
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus | null>(null);
  const [appInfo, setAppInfo] = useState<DesktopAppInfo | null>(null);
  const [dockerPromptDismissed, setDockerPromptDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem("nr_desktop_docker_prompt_dismissed") === "1";
    } catch {
      return false;
    }
  });
  const { dockerInstalling, dockerInstallProgress, runDockerSetup } = useDesktopDockerSetup(Boolean(bridge));

  const refreshSummary = useCallback(async () => {
    if (!bridge) return;
    try {
      const [profilesRes, localRes, sshRes, portsRes, infoRes, syncRes, activeRuns, updateRes] = await Promise.all([
        bridge.profiles.list(),
        bridge.localRuntime.getStatus(),
        bridge.ssh.list(),
        bridge.portForwards.list(),
        bridge.getAppInfo(),
        bridge.localAgent?.getSyncStatus ? bridge.localAgent.getSyncStatus() : Promise.resolve(null),
        bridge.localAgent?.listActiveRuns ? bridge.localAgent.listActiveRuns() : Promise.resolve([]),
        bridge.updater?.getStatus ? bridge.updater.getStatus() : Promise.resolve(null),
      ]);
      const found =
        profilesRes.profiles.find((p) => p.id === profilesRes.activeProfileId) ||
        profilesRes.profiles[0] ||
        null;
      setActiveProfile(found);
      setLocalStatus(localRes);
      setSshCount(sshRes.length);
      setActivePortCount(portsRes.filter((r) => r.status === "active").length);
      setAppInfo(infoRes);
      if (syncRes) setSyncStatus(syncRes);
      if (updateRes) setUpdateStatus(updateRes);
      setLiveViewerCount(activeRuns.reduce((sum, r) => sum + (r.viewers || 0), 0));
    } catch {
      // Ignore transient IPC errors
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    document.documentElement.classList.add("nr-desktop-app");
    void refreshSummary();

    const offControl = bridge.events.onOpenControlCenter((tab) => {
      const valid: DesktopControlTab[] = ["servers", "local", "ssh", "ports"];
      if (tab && valid.includes(tab as DesktopControlTab)) {
        setControlTab(tab as DesktopControlTab);
      }
      setControlCenterOpen(true);
    });
    const offNavigate = bridge.events.onNavigate((route) => {
      if (route) navigate(route);
    });
    const offProfile = bridge.events.onProfileChanged((profile) => {
      setActiveProfile(profile);
    });
    const offPorts = bridge.events.onPortForwardsChanged((rules) => {
      setActivePortCount(rules.filter((r) => r.status === "active").length);
    });
    const offSync = bridge.events.onCloudSyncStatusChanged
      ? bridge.events.onCloudSyncStatusChanged((status) => {
          setSyncStatus(status);
        })
      : () => {};
    const offUpdate = bridge.events.onUpdateStatusChanged
      ? bridge.events.onUpdateStatusChanged((st) => setUpdateStatus(st))
      : () => {};
    const offLocalStream = bridge.events.onLocalAgentStream
      ? bridge.events.onLocalAgentStream((ev) => {
          if (ev.type === "viewers" || ev.type === "terminal") {
            void bridge.localAgent?.listActiveRuns().then((runs) => {
              setLiveViewerCount(runs.reduce((sum, r) => sum + (r.viewers || 0), 0));
            }).catch(() => {});
          }
        })
      : () => {};

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setControlCenterOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const onWindowOpenControlCenter = (event: Event) => {
      const tab = (event as CustomEvent<string | undefined>).detail;
      const valid: DesktopControlTab[] = ["servers", "local", "ssh", "ports"];
      if (tab && valid.includes(tab as DesktopControlTab)) {
        setControlTab(tab as DesktopControlTab);
      }
      setControlCenterOpen(true);
    };
    window.addEventListener("nr-desktop:open-control-center", onWindowOpenControlCenter);

    const onLocalContainersChanged = () => {
      void refreshSummary();
    };
    window.addEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onLocalContainersChanged);

    return () => {
      document.documentElement.classList.remove("nr-desktop-app");
      offControl();
      offNavigate();
      offProfile();
      offPorts();
      offSync();
      offUpdate();
      offLocalStream();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("nr-desktop:open-control-center", onWindowOpenControlCenter);
      window.removeEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onLocalContainersChanged);
    };
  }, [bridge, navigate, refreshSummary]);

  if (!bridge) return null;

  const openTab = (tab: DesktopControlTab) => {
    setControlTab(tab);
    setControlCenterOpen(true);
  };

  const handleDismissDockerPrompt = () => {
    setDockerPromptDismissed(true);
    try {
      sessionStorage.setItem("nr_desktop_docker_prompt_dismissed", "1");
    } catch {
      // ignore storage errors
    }
  };

  const handleQuickInstallDocker = async () => {
    if (dockerInstalling) return;
    try {
      const res = await runDockerSetup({
        localStatus,
        onStatus: (status) => setLocalStatus(status),
      });
      if (!res) return;
      if (res.ok) {
        toaster.create({ title: res.message, type: "success" });
      } else {
        toaster.create({ title: res.error || res.message || "Docker setup failed", type: "error" });
      }
      await refreshSummary();
    } catch (err) {
      toaster.create({
        title: err instanceof Error ? err.message : "Docker setup failed",
        type: "error",
      });
    }
  };

  const showDockerSetupBanner =
    Boolean(localStatus && !localStatus.dockerAvailable) && !dockerPromptDismissed && !controlCenterOpen;

  return (
    <>
      <DesktopTitlebar
        activeProfile={activeProfile}
        onOpenControlCenter={openTab}
      />

      {showDockerSetupBanner && (
        <div
          data-testid="desktop-docker-setup-toast"
          className="fixed bottom-9 right-3 z-[1140] w-[320px] rounded-xl border border-amber-500/30 bg-background/95 dark:bg-[#0e0f17]/95 p-3 shadow-lg backdrop-blur-md text-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
                <span>
                  {localStatus?.dockerInstallState === "daemon_stopped"
                    ? "Docker is stopped"
                    : localStatus?.dockerInstallState === "permission_denied"
                      ? "Docker permissions needed"
                      : "Docker not installed"}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug">
                {localStatus?.dockerInstallState === "daemon_stopped"
                  ? "Start Docker Engine to run local containers."
                  : "Install Docker so Local Containers work directly on your machine."}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDismissDockerPrompt}
              aria-label="Dismiss Docker setup prompt"
              className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {dockerInstallProgress && (
            <div className="mt-2 space-y-1">
              <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                <span className="truncate">{dockerInstallProgress.message}</span>
                <span className="font-mono shrink-0">{dockerInstallProgress.percent}%</span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full transition-all duration-300 ${
                    dockerInstallProgress.stage === "error"
                      ? "bg-destructive"
                      : dockerInstallProgress.stage === "done"
                        ? "bg-emerald-500"
                        : "bg-amber-500"
                  }`}
                  style={{ width: `${Math.max(5, Math.min(100, dockerInstallProgress.percent))}%` }}
                />
              </div>
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => openTab("local")}
              className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              Details
            </button>
            <button
              type="button"
              data-testid="desktop-toast-install-docker-btn"
              disabled={dockerInstalling}
              onClick={() => void handleQuickInstallDocker()}
              className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50 transition-colors"
            >
              {dockerInstalling ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Download className="h-3 w-3" />
              )}
              <span>
                {dockerInstalling
                  ? "Installing…"
                  : localStatus?.dockerInstallState === "daemon_stopped"
                    ? "Start Docker"
                    : localStatus?.dockerInstallState === "permission_denied"
                      ? "Fix Permissions"
                      : "Install Docker"}
              </span>
            </button>
          </div>
        </div>
      )}

      <div
        className="fixed bottom-0 inset-x-0 z-[1150] flex h-7 items-center justify-between border-t border-border/70 dark:border-white/[0.06] bg-background/95 dark:bg-[#07070c]/95 px-2.5 text-[11px] text-muted-foreground backdrop-blur-md select-none"
        data-testid="desktop-status-bar"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => openTab("servers")}
            data-testid="desktop-bar-profile"
            className="flex items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors truncate"
            title="Switch Server Profile (Cloud / Local / Self-Hosted)"
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
            <Cloud className="h-3 w-3 shrink-0" />
            <span className="font-medium text-foreground truncate">
              {activeProfile?.name || "Neuron Runner Cloud"}
            </span>
          </button>

          <span className="text-border">|</span>

          <button
            type="button"
            onClick={() => openTab("local")}
            data-testid="desktop-bar-local"
            className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors ${
              localStatus && !localStatus.dockerAvailable ? "text-amber-500" : ""
            }`}
            title="Local Docker Runtime Status"
          >
            <HardDrive className="h-3 w-3" />
            <span>
              Local:{" "}
              {dockerInstalling
                ? "Installing Docker…"
                : localStatus?.stackStatus === "running"
                  ? "Running"
                  : localStatus?.dockerAvailable
                    ? "Ready"
                    : localStatus?.dockerInstallState === "daemon_stopped"
                      ? "Start Docker"
                      : "Install Docker"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openTab("ssh")}
            data-testid="desktop-bar-ssh"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors"
            title="SSH Servers (BYO-Server)"
          >
            <Terminal className="h-3 w-3" />
            <span>SSH ({sshCount})</span>
          </button>

          <button
            type="button"
            onClick={() => openTab("ports")}
            data-testid="desktop-bar-ports"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors"
            title="Localhost Port Forwarding"
          >
            <Network className="h-3 w-3" />
            <span>Ports ({activePortCount})</span>
          </button>

          {syncStatus && (
            <button
              type="button"
              onClick={() => openTab("local")}
              data-testid="desktop-bar-sync"
              className={`flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors ${
                !syncStatus.enabled
                  ? "text-muted-foreground"
                  : syncStatus.pendingCount > 0
                    ? "text-amber-500"
                    : syncStatus.controlLinkConnected
                      ? "text-emerald-500"
                      : ""
              }`}
              title="Local Agent Cloud Sync & Live Multi-Device Relay"
            >
              {syncStatus.enabled ? (
                <Cloud className="h-3 w-3" />
              ) : (
                <CloudOff className="h-3 w-3" />
              )}
              <span>
                {!syncStatus.enabled
                  ? "Sync: Off"
                  : syncStatus.pendingCount > 0
                    ? `Sync: ${syncStatus.pendingCount} pending`
                    : syncStatus.controlLinkConnected
                      ? "Sync: Live"
                      : "Sync: On"}
              </span>
              {liveViewerCount > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1 text-[10px] text-emerald-500">
                  <Eye className="h-2.5 w-2.5" />
                  {liveViewerCount}
                </span>
              )}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {updateStatus?.state === "downloaded" && (
            <button
              type="button"
              data-testid="desktop-bar-install-update"
              onClick={() => void bridge.updater?.quitAndInstall()}
              className="flex items-center gap-1 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-emerald-500 hover:bg-emerald-500/25 transition-colors font-medium"
              title="Restart to install the downloaded update"
            >
              <Download className="h-3 w-3" />
              <span>Restart to update{updateStatus.availableVersion ? ` (v${updateStatus.availableVersion})` : ""}</span>
            </button>
          )}
          {updateStatus?.state === "downloading" && (
            <span className="flex items-center gap-1 rounded px-1.5 py-0.5 text-sky-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Updating {updateStatus.progressPercent ?? 0}%</span>
            </span>
          )}
          <button
            type="button"
            onClick={() =>
              void bridge.notifications.send({
                title: "Neuron Runner Desktop",
                body: `Connected to ${activeProfile?.name || "Neuron Runner"} (${activePortCount} active port forwards)`,
              })
            }
            data-testid="desktop-bar-notify"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors"
            title="Send Test Desktop Notification"
          >
            <Bell className="h-3 w-3" />
          </button>

          <button
            type="button"
            onClick={() => openTab("servers")}
            data-testid="desktop-bar-control-center"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors"
            title="Open Desktop Control Center (Ctrl+Shift+D)"
          >
            <Settings2 className="h-3 w-3" />
            <span>Desktop v{appInfo?.version || "0.1.0"}</span>
          </button>
        </div>
      </div>

      <DesktopControlCenter
        open={controlCenterOpen}
        initialTab={controlTab}
        onClose={() => setControlCenterOpen(false)}
        onStateUpdated={refreshSummary}
      />
    </>
  );
}
