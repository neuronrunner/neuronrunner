"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Eye, Loader2, Network } from "lucide-react";
import {
  LOCAL_CONTAINERS_CHANGED_EVENT,
  getDesktopBridge,
  type DesktopUpdateStatus,
  type ServerProfile,
} from "@/lib/desktop-bridge";
import { useDesktopDockerSetup } from "@/hooks/use-desktop-docker-setup";
import DesktopControlCenter, { type DesktopControlTab } from "./desktop-control-center";
import DesktopTitlebar from "./desktop-titlebar";

/**
 * Renders the native Desktop titlebar, Desktop Control Center modal, and
 * unobtrusive contextual status pills (only when an update, Docker install,
 * active port forward, or live viewer is active). Returns null in web browsers.
 */
export default function DesktopChrome() {
  const bridge = getDesktopBridge();
  const navigate = useNavigate();

  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [controlTab, setControlTab] = useState<DesktopControlTab>("servers");
  const [activeProfile, setActiveProfile] = useState<ServerProfile | null>(null);
  const [activePortCount, setActivePortCount] = useState(0);
  const [liveViewerCount, setLiveViewerCount] = useState(0);
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus | null>(null);
  const { dockerInstalling, dockerSetupAction, dockerInstallProgress } = useDesktopDockerSetup(Boolean(bridge));

  const refreshSummary = useCallback(async () => {
    if (!bridge) return;
    try {
      const [profilesRes, portsRes, activeRuns, updateRes] = await Promise.all([
        bridge.profiles.list(),
        bridge.portForwards.list(),
        bridge.localAgent?.listActiveRuns ? bridge.localAgent.listActiveRuns() : Promise.resolve([]),
        bridge.updater?.getStatus ? bridge.updater.getStatus() : Promise.resolve(null),
      ]);
      const found =
        profilesRes.profiles.find((p) => p.id === profilesRes.activeProfileId) ||
        profilesRes.profiles[0] ||
        null;
      setActiveProfile(found);
      setActivePortCount(portsRes.filter((r) => r.status === "active").length);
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
    const offUpdate = bridge.events.onUpdateStatusChanged
      ? bridge.events.onUpdateStatusChanged((st) => setUpdateStatus(st))
      : () => {};
    const offLocalStream = bridge.events.onLocalAgentStream
      ? bridge.events.onLocalAgentStream((ev) => {
          if (ev.type === "viewers" || ev.type === "terminal") {
            void bridge.localAgent
              ?.listActiveRuns()
              .then((runs) => {
                setLiveViewerCount(runs.reduce((sum, r) => sum + (r.viewers || 0), 0));
              })
              .catch(() => {});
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

  const hasFloatingActivity =
    updateStatus?.state === "downloaded" ||
    updateStatus?.state === "downloading" ||
    dockerInstalling ||
    activePortCount > 0 ||
    liveViewerCount > 0;

  return (
    <>
      <DesktopTitlebar
        activeProfile={activeProfile}
        onOpenControlCenter={openTab}
      />

      {hasFloatingActivity && (
        <div
          data-testid="desktop-activity-pill"
          className="fixed bottom-3 right-3 z-[1140] flex items-center gap-1.5 rounded-full border border-border/70 bg-background/95 dark:bg-[#0e0f17]/95 px-2.5 py-1 text-[11px] text-muted-foreground shadow-lg backdrop-blur-md select-none"
        >
          {dockerInstalling && (
            <button
              type="button"
              onClick={() => openTab("local")}
              className="inline-flex items-center gap-1.5 text-amber-500 hover:text-amber-400"
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>
                {dockerSetupAction === "start"
                  ? "Starting Docker"
                  : dockerSetupAction === "permissions"
                    ? "Configuring Docker"
                    : "Installing Docker"}
                {dockerInstallProgress ? ` ${dockerInstallProgress.percent}%` : "…"}
              </span>
            </button>
          )}

          {activePortCount > 0 && (
            <button
              type="button"
              onClick={() => openTab("ports")}
              className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 hover:bg-muted hover:text-foreground transition-colors"
              title="Active Port Forwards"
            >
              <Network className="h-3 w-3 text-emerald-500" />
              <span>Ports ({activePortCount})</span>
            </button>
          )}

          {liveViewerCount > 0 && (
            <button
              type="button"
              onClick={() => openTab("local")}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-emerald-500"
              title="Live multi-device viewers"
            >
              <Eye className="h-3 w-3" />
              <span>{liveViewerCount}</span>
            </button>
          )}

          {updateStatus?.state === "downloading" && (
            <span className="inline-flex items-center gap-1 text-sky-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Updating {updateStatus.progressPercent ?? 0}%</span>
            </span>
          )}

          {updateStatus?.state === "downloaded" && (
            <button
              type="button"
              data-testid="desktop-bar-install-update"
              onClick={() => void bridge.updater?.quitAndInstall()}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-500 hover:bg-emerald-500/25 transition-colors"
              title="Restart to install the downloaded update"
            >
              <Download className="h-3 w-3" />
              <span>
                Restart to update
                {updateStatus.availableVersion ? ` (v${updateStatus.availableVersion})` : ""}
              </span>
            </button>
          )}
        </div>
      )}

      <DesktopControlCenter
        open={controlCenterOpen}
        initialTab={controlTab}
        onClose={() => setControlCenterOpen(false)}
        onStateUpdated={refreshSummary}
      />
    </>
  );
}
