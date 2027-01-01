"use client";

import useSandboxProjectsStore from "@/stores/sandbox-projects";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Download,
  ExternalLink,
  Eye,
  HardDrive,
  KeyRound,
  Laptop,
  Loader2,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Server,
  Shield,
  Square,
  Terminal,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import {
  LOCAL_CONTAINERS_CHANGED_EVENT,
  clearLocalAuthStorageForProfileSwitch,
  getDesktopBridge,
  notifyLocalContainersChanged,
  type CloudSyncStatus,
  type DesktopUpdateStatus,
  type DetectedIDE,
  type LocalAgentCapabilities,
  type LocalAgentTarget,
  type LocalDockerContainer,
  type LocalRuntimeStatus,
  type PortForwardRule,
  type SSHConfigHostCandidate,
  type SSHConnectionTestResult,
  type SSHServerProfile,
  type ServerConnectionTestResult,
  type ServerProfile,
} from "@/lib/desktop-bridge";
import { getActiveLocalAgentTarget, setActiveLocalAgentTarget } from "@/lib/request-stream";
import { useDesktopDockerSetup } from "@/hooks/use-desktop-docker-setup";
import { toaster } from "@/components/ui/toaster";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import DesktopUpdates from "./desktop-updates";
import { Input } from "@/components/ui/input";

export type DesktopControlTab = "servers" | "local" | "ssh" | "ports";

interface DesktopControlCenterProps {
  open: boolean;
  initialTab?: DesktopControlTab;
  updateStatus: DesktopUpdateStatus | null;
  onUpdateStatus: (status: DesktopUpdateStatus) => void;
  onClose: () => void;
  onStateUpdated?: () => void;
}

export default function DesktopControlCenter({
  open,
  initialTab = "servers",
  updateStatus,
  onUpdateStatus,
  onClose,
  onStateUpdated,
}: DesktopControlCenterProps) {
  const { t } = useTranslation("workspace");
  const bridge = getDesktopBridge();
  const [tab, setTab] = useState<DesktopControlTab>(initialTab);

  // Profiles state
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>("cloud");
  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileUrl, setNewProfileUrl] = useState("");
  const [testingProfileUrl, setTestingProfileUrl] = useState<string | null>(null);
  const [profileTestResults, setProfileTestResults] = useState<Record<string, ServerConnectionTestResult>>({});

  // Local runtime state
  const [localStatus, setLocalStatus] = useState<LocalRuntimeStatus | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const { dockerInstalling, dockerSetupAction, dockerInstallProgress, runDockerSetup } = useDesktopDockerSetup(open && Boolean(bridge));
  const [newContainerName, setNewContainerName] = useState("");
  const [newContainerImage, setNewContainerImage] = useState("");
  const [newContainerFolder, setNewContainerFolder] = useState("");
  const [newContainerGpu, setNewContainerGpu] = useState(true);
  const [localContainerBusy, setLocalContainerBusy] = useState<string | null>(null);
  const [containerToDelete, setContainerToDelete] = useState<LocalDockerContainer | null>(null);
  const [containerDeleteConfirmText, setContainerDeleteConfirmText] = useState("");
  const [isDeletingContainer, setIsDeletingContainer] = useState(false);
  const [renamingContainer, setRenamingContainer] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const localRefreshSeqRef = useRef(0);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus | null>(null);
  const [localAgentCaps, setLocalAgentCaps] = useState<LocalAgentCapabilities | null>(null);
  const [activeLocalRuns, setActiveLocalRuns] = useState<
    Array<{ requestId: string; conversationId: string; viewers: number; provider: string; target: LocalAgentTarget }>
  >([]);
  const [syncBusy, setSyncBusy] = useState(false);

  // SSH state
  const [sshServers, setSshServers] = useState<SSHServerProfile[]>([]);
  const [sshPublicKey, setSshPublicKey] = useState<string>("");
  const [sshConfigCandidates, setSshConfigCandidates] = useState<SSHConfigHostCandidate[]>([]);
  const [ides, setIdes] = useState<DetectedIDE[]>([]);
  const [sshName, setSshName] = useState("");
  const [sshHost, setSshHost] = useState("");
  const [sshPort, setSshPort] = useState("22");
  const [sshUser, setSshUser] = useState("root");
  const [sshWorkdir, setSshWorkdir] = useState("/workspace");
  const [sshUseDocker, setSshUseDocker] = useState(true);
  const [testingSshId, setTestingSshId] = useState<string | null>(null);
  const [sshTestResults, setSshTestResults] = useState<Record<string, SSHConnectionTestResult>>({});
  const [copiedKey, setCopiedKey] = useState(false);

  // Port forwards state
  const [portRules, setPortRules] = useState<PortForwardRule[]>([]);
  const [pfSource, setPfSource] = useState<"http-proxy" | "ssh-tunnel">("http-proxy");
  const [pfLabel, setPfLabel] = useState("");
  const [pfLocalPort, setPfLocalPort] = useState("3000");
  const [pfTargetUrl, setPfTargetUrl] = useState("");
  const [pfSshId, setPfSshId] = useState("");
  const [pfRemoteHost, setPfRemoteHost] = useState("127.0.0.1");
  const [pfRemotePort, setPfRemotePort] = useState("3000");
  const [pfBusy, setPfBusy] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, open]);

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
    localRefreshSeqRef.current += 1;
    setLocalStatus((prev) => (prev ? { ...prev, managedContainers: containers } : prev));
  }, []);

  const refreshAll = useCallback(async () => {
    if (!bridge) return;
    const seq = ++localRefreshSeqRef.current;
    const [profileRes, localRes, sshRes, pubKeyRes, ideRes, pfRes, syncRes, capsRes, runsRes] = await Promise.all([
      bridge.profiles.list(),
      bridge.localRuntime.getStatus(),
      bridge.ssh.list(),
      bridge.ssh.getPublicKey(),
      bridge.ssh.listIdes(),
      bridge.portForwards.list(),
      bridge.localAgent?.getSyncStatus ? bridge.localAgent.getSyncStatus() : Promise.resolve(null),
      bridge.localAgent?.getCapabilities ? bridge.localAgent.getCapabilities() : Promise.resolve(null),
      bridge.localAgent?.listActiveRuns ? bridge.localAgent.listActiveRuns() : Promise.resolve([]),
    ]);
    setProfiles(profileRes.profiles);
    setActiveProfileId(profileRes.activeProfileId);
    if (seq === localRefreshSeqRef.current) {
      setLocalStatus(localRes);
    }
    setSshServers(sshRes);
    if (pubKeyRes.ok && pubKeyRes.publicKey) {
      setSshPublicKey(pubKeyRes.publicKey);
    }
    setIdes(ideRes);
    setPortRules(pfRes);
    if (syncRes) setSyncStatus(syncRes);
    if (capsRes) setLocalAgentCaps(capsRes);
    setActiveLocalRuns(runsRes);
    if (!pfSshId && sshRes.length > 0) {
      setPfSshId(sshRes[0].id);
    }
    onStateUpdated?.();
  }, [bridge, onStateUpdated, pfSshId]);

  useEffect(() => {
    if (!open || !bridge) return;
    void refreshAll();
    const onChanged = () => {
      void refreshAll();
    };
    const offPorts = bridge.events.onPortForwardsChanged((rules) => {
      setPortRules(rules);
      onStateUpdated?.();
    });
    const offSync = bridge.events.onCloudSyncStatusChanged
      ? bridge.events.onCloudSyncStatusChanged((st) => {
          setSyncStatus(st);
          onStateUpdated?.();
        })
      : () => {};
    window.addEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onChanged);
    return () => {
      offPorts();
      offSync();
      window.removeEventListener(LOCAL_CONTAINERS_CHANGED_EVENT, onChanged);
    };
  }, [open, bridge, refreshAll, onStateUpdated]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !containerToDelete) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, containerToDelete]);

  if (!open || !bridge) return null;

  const handleSwitchProfile = async (profileId: string) => {
    if (profileId === activeProfileId) return;
    const res = await bridge.profiles.setActive(profileId);
    if (!res.ok) {
      toaster.create({ title: res.error || "Failed to switch server profile", type: "error" });
      return;
    }
    // Clear browser localStorage/sessionStorage auth before reload so tokens from
    // the previous profile are never sent to the newly activated server.
    clearLocalAuthStorageForProfileSwitch();
    toaster.create({ title: `Switched to ${res.profile?.name}`, type: "success" });
    await refreshAll();
  };

  const handleAddProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await bridge.profiles.upsert({
      name: newProfileName,
      kind: "self-hosted",
      apiUrl: newProfileUrl,
    });
    if (!res.ok) {
      toaster.create({ title: res.error || "Failed to add server profile", type: "error" });
      return;
    }
    setNewProfileName("");
    setNewProfileUrl("");
    toaster.create({ title: `Saved profile "${res.profile?.name}"`, type: "success" });
    await refreshAll();
  };

  const handleRemoveProfile = async (profileId: string) => {
    const res = await bridge.profiles.remove(profileId);
    if (!res.ok) {
      toaster.create({ title: res.error || "Failed to remove profile", type: "error" });
      return;
    }
    toaster.create({ title: "Server profile removed", type: "success" });
    await refreshAll();
  };

  const handleTestProfile = async (profile: ServerProfile) => {
    setTestingProfileUrl(profile.id);
    try {
      const result = await bridge.profiles.testConnection(profile.apiUrl);
      setProfileTestResults((prev) => ({ ...prev, [profile.id]: result }));
    } finally {
      setTestingProfileUrl(null);
    }
  };

  const handleLocalAction = async (action: "start" | "stop" | "refresh") => {
    const seq = ++localRefreshSeqRef.current;
    setLocalBusy(true);
    try {
      const status =
        action === "start"
          ? await bridge.localRuntime.start()
          : action === "stop"
            ? await bridge.localRuntime.stop()
            : await bridge.localRuntime.getStatus();
      if (seq === localRefreshSeqRef.current) {
        setLocalStatus(status);
      }
      onStateUpdated?.();
    } finally {
      setLocalBusy(false);
    }
  };

  const handleInstallOrStartDocker = async () => {
    try {
      const res = await runDockerSetup({
        localStatus,
        onStatus: (status) => setLocalStatus(status),
      });
      if (!res) return;
      if (res.ok) {
        toaster.create({
          title: res.message,
          type: "success",
        });
      } else {
        toaster.create({
          title: res.error || res.message || "Docker setup failed",
          type: "error",
        });
      }
      onStateUpdated?.();
    } catch (err) {
      toaster.create({
        title: err instanceof Error ? err.message : "Docker setup failed",
        type: "error",
      });
    }
  };

  const handleCreateLocalContainer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newContainerName.trim()) return;
    setLocalBusy(true);
    try {
      const res = await bridge.localRuntime.createContainer({
        name: newContainerName.trim(),
        image: newContainerImage.trim() || "auto",
        workspacePath: newContainerFolder.trim() || undefined,
        gpuMode: newContainerGpu ? "auto" : "off",
      });
      if (!res.ok) {
        toaster.create({
          title: res.error || "Failed to create local Docker container",
          type: "error",
        });
        return;
      }
      setNewContainerName("");
      setNewContainerFolder("");
      toaster.create({
        title: `Created container ${res.container?.containerName || ""}`,
        description: res.gpuWarning,
        type: "success",
      });
      notifyLocalContainersChanged();
      await handleLocalAction("refresh");
    } finally {
      setLocalBusy(false);
    }
  };

  const handleLocalContainerControl = async (
    containerName: string,
    action: "start" | "stop"
  ) => {
    setLocalContainerBusy(containerName);
    try {
      const res =
        action === "start"
          ? await bridge.localRuntime.startContainer(containerName)
          : await bridge.localRuntime.stopContainer(containerName);
      if (!res.ok) {
        toaster.create({ title: res.error || "Docker container action failed", type: "error" });
        return;
      }
      applyManagedContainers(res.containers);
      const currentTarget = getActiveLocalAgentTarget();
      if (
        action === "stop" &&
        currentTarget?.kind === "docker" &&
        currentTarget.containerName === containerName
      ) {
        setActiveLocalAgentTarget(null);
      }
      notifyLocalContainersChanged();
      onStateUpdated?.();
    } finally {
      setLocalContainerBusy(null);
    }
  };

  const handleConfirmDeleteLocalContainer = async () => {
    if (!containerToDelete || !isContainerDeleteConfirmed || isDeletingContainer) return;
    const container = containerToDelete;
    setIsDeletingContainer(true);
    setLocalContainerBusy(container.containerName);
    try {
      const res = await bridge.localRuntime.removeContainer(container.containerName);
      if (!res.ok) {
        toaster.create({ title: res.error || "Docker container action failed", type: "error" });
        return;
      }
      applyManagedContainers(res.containers);
      const currentTarget = getActiveLocalAgentTarget();
      if (
        currentTarget?.kind === "docker" &&
        currentTarget.containerName === container.containerName
      ) {
        useSandboxProjectsStore.setState({ currentSandbox: null });
        setActiveLocalAgentTarget(null);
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
      onStateUpdated?.();
    } finally {
      setIsDeletingContainer(false);
      setLocalContainerBusy(null);
    }
  };

  const handleRenameLocalContainer = async (containerName: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    setLocalContainerBusy(containerName);
    try {
      const res = await bridge.localRuntime.renameContainer(containerName, trimmed);
      if (!res.ok) {
        toaster.create({ title: res.error || "Failed to rename container", type: "error" });
        return;
      }
      const currentTarget = getActiveLocalAgentTarget();
      if (
        currentTarget?.kind === "docker" &&
        currentTarget.containerName === containerName &&
        res.container
      ) {
        setActiveLocalAgentTarget({
          ...currentTarget,
          containerName: res.container.containerName,
          label: res.container.name,
        });
      }
      setRenamingContainer(null);
      setRenameDraft("");
      toaster.create({
        title: `Renamed container to ${res.container?.name || trimmed}`,
        type: "success",
      });
      notifyLocalContainersChanged();
      await handleLocalAction("refresh");
    } finally {
      setLocalContainerBusy(null);
    }
  };

  const handleAddSshServer = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await bridge.ssh.upsert({
      name: sshName || sshHost,
      host: sshHost,
      port: Number(sshPort) || 22,
      username: sshUser || "root",
      authMethod: "generated-key",
      remoteWorkdir: sshWorkdir || "/workspace",
      useDocker: sshUseDocker,
      dockerImage: "ghcr.io/neuronrunner/sandbox:latest",
    });
    if (!res.ok) {
      toaster.create({ title: res.error || "Failed to save SSH server", type: "error" });
      return;
    }
    setSshName("");
    setSshHost("");
    setSshPort("22");
    setSshUser("root");
    setSshWorkdir("/workspace");
    toaster.create({ title: `Added SSH server "${res.server?.name}"`, type: "success" });
    await refreshAll();
  };

  const handleImportSSHConfig = async () => {
    const candidates = await bridge.ssh.importConfigHosts();
    setSshConfigCandidates(candidates);
    if (candidates.length === 0) {
      toaster.create({ title: "No hosts found in ~/.ssh/config", type: "info" });
    }
  };

  const handleApplyCandidate = (candidate: SSHConfigHostCandidate) => {
    setSshName(candidate.alias);
    setSshHost(candidate.host);
    setSshPort(String(candidate.port));
    setSshUser(candidate.username);
    setSshConfigCandidates([]);
  };

  const handleTestSsh = async (id: string) => {
    setTestingSshId(id);
    try {
      const res = await bridge.ssh.testConnection(id);
      setSshTestResults((prev) => ({ ...prev, [id]: res }));
      await refreshAll();
    } finally {
      setTestingSshId(null);
    }
  };

  const handleCopyPublicKey = async () => {
    if (!sshPublicKey) return;
    await navigator.clipboard.writeText(sshPublicKey);
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 1800);
    toaster.create({ title: "SSH public key copied to clipboard", type: "success" });
  };

  const handleCreatePortForward = async (e: React.FormEvent) => {
    e.preventDefault();
    setPfBusy(true);
    try {
      const res = await bridge.portForwards.create({
        label: pfLabel || `localhost:${pfLocalPort}`,
        source: pfSource,
        localPort: Number(pfLocalPort),
        targetUrl: pfSource === "http-proxy" ? pfTargetUrl : undefined,
        sshServerId: pfSource === "ssh-tunnel" ? pfSshId : undefined,
        remoteHost: pfSource === "ssh-tunnel" ? pfRemoteHost : undefined,
        remotePort: pfSource === "ssh-tunnel" ? Number(pfRemotePort) : undefined,
      });
      if (!res.ok) {
        if (res.suggestedPort) {
          setPfLocalPort(String(res.suggestedPort));
        }
        toaster.create({ title: res.error || "Failed to start port forward", type: "error" });
        return;
      }
      setPfLabel("");
      setPfTargetUrl("");
      toaster.create({ title: `Forwarding 127.0.0.1:${res.rule?.localPort}`, type: "success" });
      await refreshAll();
    } finally {
      setPfBusy(false);
    }
  };

  const navItems: Array<{ id: DesktopControlTab; label: string; icon: React.ReactNode }> = [
    { id: "servers", label: "Servers & Profiles", icon: <Cloud className="h-4 w-4" /> },
    { id: "local", label: "Local Runtime", icon: <HardDrive className="h-4 w-4" /> },
    { id: "ssh", label: "SSH Servers", icon: <Terminal className="h-4 w-4" /> },
    { id: "ports", label: "Port Forwarding", icon: <Network className="h-4 w-4" /> },
  ];

  return (
    <div
      className="fixed inset-x-0 top-[var(--desktop-titlebar-height,0px)] bottom-[var(--desktop-statusbar-height,0px)] z-[1100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Neuron Runner Desktop Control Center"
      data-testid="desktop-control-center"
    >
      <div className="flex h-[min(620px,100%)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Laptop className="h-5 w-5 text-primary" />
            <div>
              <h2 className="text-sm font-semibold leading-tight">Desktop Control Center</h2>
              <p className="text-xs text-muted-foreground">
                Manage cloud/self-hosted servers, local Docker runtime, SSH hosts &amp; localhost port forwarding
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close Desktop Control Center"
            data-testid="desktop-cc-close"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* Sidebar tabs */}
          <aside className="flex w-52 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border bg-muted/20 p-2.5">
            <div className="flex flex-col gap-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`desktop-cc-tab-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                    tab === item.id
                      ? "bg-primary/15 text-primary"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
            {bridge.updater && (
              <DesktopUpdates updater={bridge.updater} status={updateStatus} onStatus={onUpdateStatus} />
            )}
          </aside>

          {/* Content */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {tab === "servers" && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-sm font-semibold">Server Profiles</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Connect Neuron Runner Desktop to Cloud, your Local Runtime, or any Self-Hosted server. Auth tokens are stored separately per profile in your OS keychain.
                  </p>
                </div>

                <div className="space-y-2.5">
                  {profiles.map((profile) => {
                    const isActive = profile.id === activeProfileId;
                    const testRes = profileTestResults[profile.id];
                    return (
                      <div
                        key={profile.id}
                        className={`rounded-lg border p-3.5 transition-colors ${
                          isActive ? "border-primary/60 bg-primary/5" : "border-border bg-card"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{profile.name}</span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                {profile.kind}
                              </span>
                              {isActive && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-500">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="mt-1 font-mono text-xs text-muted-foreground truncate">
                              {profile.apiUrl}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={testingProfileUrl === profile.id}
                              onClick={() => handleTestProfile(profile)}
                            >
                              {testingProfileUrl === profile.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                              ) : (
                                <Wifi className="h-3.5 w-3.5 mr-1" />
                              )}
                              Test
                            </Button>
                            {!isActive && (
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => handleSwitchProfile(profile.id)}
                              >
                                Switch
                              </Button>
                            )}
                            {!profile.isBuiltIn && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => handleRemoveProfile(profile.id)}
                                aria-label={`Remove ${profile.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            )}
                          </div>
                        </div>

                        {testRes && (
                          <div
                            className={`mt-2 text-xs ${
                              testRes.ok ? "text-emerald-500" : "text-destructive"
                            }`}
                          >
                            {testRes.message}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <form
                  onSubmit={handleAddProfile}
                  className="rounded-lg border border-border bg-muted/20 p-4 space-y-3"
                >
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Add Self-Hosted Server
                  </h4>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Input
                      placeholder="Profile name (e.g. Company VPS)"
                      value={newProfileName}
                      onChange={(e) => setNewProfileName(e.target.value)}
                      required
                    />
                    <Input
                      placeholder="API URL (e.g. https://nr.example.com)"
                      value={newProfileUrl}
                      onChange={(e) => setNewProfileUrl(e.target.value)}
                      required
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm">
                      <Plus className="h-3.5 w-3.5 mr-1" /> Add Profile
                    </Button>
                  </div>
                </form>
              </div>
            )}

            {tab === "local" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold">Local Runtime</h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Manage local AI CLIs, Cloud Sync, and Docker containers on this computer.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={localBusy}
                    onClick={() => handleLocalAction("refresh")}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 mr-1 ${localBusy ? "animate-spin" : ""}`} />
                    Refresh
                  </Button>
                </div>

                {localStatus && (
                  <div className="space-y-3">
                    {/* 1. This Computer: Local AI CLIs & Cloud Sync */}
                    {syncStatus && (
                      <div
                        data-testid="control-center-cloud-sync-card"
                        className="rounded-lg border border-border bg-card p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                              {syncStatus.enabled ? (
                                <Cloud className="h-3.5 w-3.5 text-emerald-500" />
                              ) : (
                                <CloudOff className="h-3.5 w-3.5 text-muted-foreground" />
                              )}
                              <span>This Computer · Local Agents</span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              Runs installed AI CLIs directly on your machine with optional Cloud Sync.
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant={syncStatus.enabled ? "default" : "outline"}
                              data-testid="control-center-toggle-sync-btn"
                              disabled={syncBusy}
                              onClick={async () => {
                                if (!bridge.localAgent) return;
                                setSyncBusy(true);
                                try {
                                  const next = await bridge.localAgent.setSyncEnabled(!syncStatus.enabled);
                                  setSyncStatus(next);
                                  onStateUpdated?.();
                                } finally {
                                  setSyncBusy(false);
                                }
                              }}
                            >
                              {syncStatus.enabled ? "Sync: On" : "Sync: Off"}
                            </Button>
                            {syncStatus.enabled && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                data-testid="control-center-flush-sync-btn"
                                disabled={syncBusy}
                                onClick={async () => {
                                  if (!bridge.localAgent) return;
                                  setSyncBusy(true);
                                  try {
                                    const next = await bridge.localAgent.flushSync();
                                    setSyncStatus(next);
                                    toaster.create({
                                      title:
                                        next.pendingCount === 0
                                          ? "All local chats synced"
                                          : `${next.pendingCount} item(s) still queued`,
                                      type: next.pendingCount === 0 ? "success" : "info",
                                    });
                                  } finally {
                                    setSyncBusy(false);
                                  }
                                }}
                              >
                                <RefreshCw className={`h-3 w-3 mr-1 ${syncBusy ? "animate-spin" : ""}`} />
                                Sync Now{syncStatus.pendingCount > 0 ? ` (${syncStatus.pendingCount})` : ""}
                              </Button>
                            )}
                          </div>
                        </div>

                        {localAgentCaps && localAgentCaps.providers.length > 0 && (
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            {localAgentCaps.providers.map((p) => {
                              const connected = p.available && p.authenticated !== false;
                              return (
                                <div
                                  key={p.id}
                                  className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-[11px]"
                                >
                                  <span className="font-medium text-foreground truncate">{p.name}</span>
                                  <span
                                    className={`shrink-0 text-[10px] font-medium ${
                                      connected
                                        ? "text-emerald-500"
                                        : p.available
                                          ? "text-amber-500"
                                          : "text-muted-foreground"
                                    }`}
                                  >
                                    {connected ? "Ready" : p.available ? "Sign in" : "Missing"}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {activeLocalRuns.length > 0 && (
                          <div className="space-y-1.5 pt-1">
                            <div className="text-[11px] font-medium text-muted-foreground">
                              Active Runs ({activeLocalRuns.length})
                            </div>
                            {activeLocalRuns.map((run) => (
                              <div
                                key={run.requestId}
                                className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background/70 px-2.5 py-1.5 text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  <span className="font-mono text-[11px] truncate">{run.provider}</span>
                                  <span className="text-muted-foreground truncate">
                                    {run.target.kind === "docker"
                                      ? run.target.containerName
                                      : run.target.folderPath}
                                  </span>
                                  {run.viewers > 0 && (
                                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-500">
                                      <Eye className="h-2.5 w-2.5" /> {run.viewers} live
                                    </span>
                                  )}
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-[11px]"
                                  onClick={async () => {
                                    await bridge.localAgent?.cancelRun(run.requestId);
                                    void refreshAll();
                                  }}
                                >
                                  <Square className="h-2.5 w-2.5 mr-1" /> Stop
                                </Button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 2. Local Docker Engine & Containers */}
                    <div className="rounded-lg border border-border bg-card p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                            <span>Docker Engine</span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                localStatus.dockerAvailable
                                  ? "bg-emerald-500/10 text-emerald-500"
                                  : "bg-amber-500/10 text-amber-500"
                              }`}
                            >
                              {localStatus.dockerAvailable
                                ? `${localStatus.dockerRuntime}${localStatus.dockerVersion ? ` ${localStatus.dockerVersion}` : ""}`
                                : localStatus.dockerInstallState === "permission_denied" || localStatus.dockerPermissionDenied
                                  ? "Permissions needed"
                                  : localStatus.dockerInstallState === "daemon_stopped" || localStatus.dockerCliInstalled
                                    ? "Stopped"
                                    : "Not installed"}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            {localStatus.dockerAvailable
                              ? "Ready to run isolated local Docker containers."
                              : localStatus.dockerInstallState === "permission_denied" || localStatus.dockerPermissionDenied
                                ? "Your user needs access to the Docker socket."
                                : localStatus.dockerInstallState === "daemon_stopped" || localStatus.dockerCliInstalled
                                  ? "Docker is installed, but the daemon is not running."
                                  : "Optional — install Docker to run isolated local containers."}
                          </p>
                        </div>

                        {!localStatus.dockerAvailable && (
                          <div className="flex items-center gap-1.5" data-testid="control-center-docker-setup">
                            <Button
                              type="button"
                              size="sm"
                              data-testid="control-center-install-docker-btn"
                              disabled={dockerInstalling}
                              onClick={() => void handleInstallOrStartDocker()}
                            >
                              {dockerInstalling ? (
                                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                              ) : localStatus.dockerInstallState === "daemon_stopped" ||
                                localStatus.dockerInstallState === "permission_denied" ||
                                localStatus.dockerCliInstalled ? (
                                <Play className="h-3.5 w-3.5 mr-1.5" />
                              ) : (
                                <Download className="h-3.5 w-3.5 mr-1.5" />
                              )}
                              {dockerInstalling
                                ? dockerSetupAction === "start"
                                  ? "Starting…"
                                  : dockerSetupAction === "permissions"
                                    ? "Configuring…"
                                    : "Installing…"
                                : localStatus.dockerInstallState === "permission_denied" || localStatus.dockerPermissionDenied
                                  ? "Fix Permissions"
                                  : localStatus.dockerInstallState === "daemon_stopped" || localStatus.dockerCliInstalled
                                    ? "Start Docker"
                                    : "Install Docker"}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                void bridge.openExternal("https://docs.docker.com/get-docker/")
                              }
                            >
                              <ExternalLink className="h-3 w-3 mr-1" /> Docs
                            </Button>
                          </div>
                        )}
                      </div>

                      {dockerInstallProgress && (
                        <div
                          data-testid="control-center-docker-progress"
                          className="space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span
                              className={`font-medium ${
                                dockerInstallProgress.stage === "error"
                                  ? "text-destructive"
                                  : "text-foreground"
                              }`}
                            >
                              {dockerInstallProgress.message.split("\n")[0]}
                            </span>
                            <span className="font-mono text-muted-foreground shrink-0">
                              {dockerInstallProgress.percent}%
                            </span>
                          </div>
                          {dockerInstallProgress.stage !== "error" && (
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={`h-full transition-all duration-300 ${
                                  dockerInstallProgress.stage === "done"
                                    ? "bg-emerald-500"
                                    : "bg-sky-500"
                                }`}
                                style={{ width: `${Math.max(4, Math.min(100, dockerInstallProgress.percent))}%` }}
                              />
                            </div>
                          )}
                          {dockerInstallProgress.message.includes("\n") && (
                            <div className="flex items-center justify-between gap-2 rounded bg-background/80 border border-border/60 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
                              <span className="truncate select-all">
                                {dockerInstallProgress.message.split("\n").slice(1).join(" ").trim()}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 px-2 text-[10px] shrink-0"
                                onClick={() => {
                                  const cmd = dockerInstallProgress.message.split("\n").slice(1).join(" ").trim();
                                  void navigator.clipboard?.writeText(cmd);
                                  toaster.create({ title: "Command copied", type: "success" });
                                }}
                              >
                                <Copy className="h-3 w-3 mr-1" /> Copy
                              </Button>
                            </div>
                          )}
                          {!dockerInstallProgress.message.includes("\n") && dockerInstallProgress.logs && dockerInstallProgress.logs !== dockerInstallProgress.message && (
                            <pre className="max-h-24 overflow-auto rounded bg-muted/60 p-1.5 font-mono text-[10px] text-muted-foreground whitespace-pre-wrap break-all">
                              {dockerInstallProgress.logs}
                            </pre>
                          )}
                        </div>
                      )}

                    {localStatus.managedContainers && localStatus.managedContainers.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="text-xs font-medium text-muted-foreground">
                          Local Docker Containers ({localStatus.managedContainers.length})
                        </div>
                        {localStatus.managedContainers.map((c) => {
                          const isRunning = c.state === "running";
                          const busy = localContainerBusy === c.containerName;
                          const isRenaming = renamingContainer === c.containerName;
                          return (
                            <div
                              key={c.containerName}
                              className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                {isRenaming ? (
                                  <div className="flex items-center gap-1.5">
                                    <Input
                                      value={renameDraft}
                                      onChange={(e) => setRenameDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          void handleRenameLocalContainer(c.containerName);
                                        } else if (e.key === "Escape") {
                                          setRenamingContainer(null);
                                          setRenameDraft("");
                                        }
                                      }}
                                      autoFocus
                                      placeholder="New container name"
                                      className="h-7 text-xs"
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={busy || !renameDraft.trim()}
                                      onClick={() => void handleRenameLocalContainer(c.containerName)}
                                      className="h-7 px-2"
                                    >
                                      <Check className="h-3 w-3" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => {
                                        setRenamingContainer(null);
                                        setRenameDraft("");
                                      }}
                                      className="h-7 px-2"
                                    >
                                      <X className="h-3 w-3" />
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-1.5 font-medium">
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${
                                        isRunning ? "bg-emerald-500" : "bg-muted-foreground/50"
                                      }`}
                                    />
                                    <span className="truncate">{c.name}</span>
                                    <span className="font-mono text-[10px] text-muted-foreground">
                                      ({c.containerName})
                                    </span>
                                    {c.gpuEnabled && (
                                      <span
                                        className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] font-medium text-emerald-500"
                                        title={`GPU passthrough (${c.gpuProvider || "enabled"})`}
                                      >
                                        GPU
                                      </span>
                                    )}
                                  </div>
                                )}
                                <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                                  {c.image} · {c.status}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {!isRenaming && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    title="Rename container"
                                    onClick={() => {
                                      setRenamingContainer(c.containerName);
                                      setRenameDraft(c.name);
                                    }}
                                    className="h-7 px-2"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </Button>
                                )}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleLocalContainerControl(
                                      c.containerName,
                                      isRunning ? "stop" : "start"
                                    )
                                  }
                                  className="h-7 px-2 text-[11px]"
                                >
                                  {isRunning ? (
                                    <Square className="h-3 w-3" />
                                  ) : (
                                    <Play className="h-3 w-3" />
                                  )}
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => {
                                    setContainerDeleteConfirmText("");
                                    setContainerToDelete(c);
                                  }}
                                  className="h-7 px-2 text-destructive"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {localStatus.dockerAvailable && (
                      <form
                        onSubmit={handleCreateLocalContainer}
                        className="rounded-md border border-border/70 bg-muted/20 p-3 space-y-2"
                      >
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          New Container
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <Input
                            placeholder="Container name (e.g. dev-box)"
                            value={newContainerName}
                            onChange={(e) => setNewContainerName(e.target.value)}
                            required
                          />
                          <Input
                            placeholder="Custom container image (optional)"
                            value={newContainerImage}
                            onChange={(e) => setNewContainerImage(e.target.value)}
                          />
                        </div>
                        {bridge.platform !== "darwin" && (
                          <label className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background/40 px-2.5 py-1.5 text-xs cursor-pointer">
                            <span className="flex items-center gap-2 min-w-0">
                              <span className="font-medium text-foreground">GPU passthrough (Auto)</span>
                              {localStatus.gpuCapability && (
                                <span
                                  className={`truncate rounded-full px-1.5 py-0.5 text-[10px] ${
                                    localStatus.gpuCapability.supported
                                      ? "bg-emerald-500/15 text-emerald-500"
                                      : "bg-muted text-muted-foreground"
                                  }`}
                                >
                                  {localStatus.gpuCapability.label}
                                </span>
                              )}
                            </span>
                            <input
                              type="checkbox"
                              checked={newContainerGpu}
                              onChange={(e) => setNewContainerGpu(e.target.checked)}
                              className="h-3.5 w-3.5 shrink-0 accent-primary"
                            />
                          </label>
                        )}
                        <div className="flex items-center gap-2">
                          <Input
                            placeholder="Optional host folder to mount as /workspace"
                            value={newContainerFolder}
                            onChange={(e) => setNewContainerFolder(e.target.value)}
                            className="font-mono text-xs"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={async () => {
                              const picked = await bridge.localRuntime.pickFolder();
                              if (picked.ok && picked.path) setNewContainerFolder(picked.path);
                            }}
                          >
                            Browse
                          </Button>
                          <Button
                            type="submit"
                            size="sm"
                            disabled={localBusy || !localStatus.dockerAvailable}
                          >
                            <Plus className="h-3.5 w-3.5 mr-1" /> Create
                          </Button>
                        </div>
                      </form>
                    )}
                    </div>

                    {/* 3. Self-Hosted Local Backend Stack (Advanced — collapsed by default) */}
                    <details className="rounded-lg border border-border/70 bg-card/60 px-4 py-3 text-xs">
                      <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                        Self-Hosted Local Backend (Advanced) ·{" "}
                        <span className={localStatus.backendHealthy ? "text-emerald-500" : "text-muted-foreground"}>
                          {localStatus.backendHealthy ? "Healthy" : localStatus.stackStatus}
                        </span>
                      </summary>
                      <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span>Backend URL: <code className="font-mono text-foreground">{localStatus.backendUrl}</code></span>
                          <span>Status: <span className="capitalize text-foreground">{localStatus.stackStatus}</span></span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={localBusy || !localStatus.dockerAvailable}
                            onClick={() => handleLocalAction("start")}
                          >
                            <Play className="h-3.5 w-3.5 mr-1" /> Start Local Stack
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={localBusy || !localStatus.dockerAvailable}
                            onClick={() => handleLocalAction("stop")}
                          >
                            <Square className="h-3.5 w-3.5 mr-1" /> Stop Stack
                          </Button>
                          {activeProfileId !== "local" && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => handleSwitchProfile("local")}
                            >
                              Switch UI to Local Profile
                            </Button>
                          )}
                        </div>
                        {localStatus.containers.length > 0 && (
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-medium text-muted-foreground">Stack Containers</div>
                            {localStatus.containers.map((c) => (
                              <div
                                key={c.name}
                                className="flex items-center justify-between rounded bg-muted/30 px-2.5 py-1.5 text-[11px] font-mono"
                              >
                                <span>{c.name}</span>
                                <span className="text-muted-foreground">{c.status}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </details>
                  </div>
                )}
              </div>
            )}

            {tab === "ssh" && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">SSH Servers (Bring Your Own Server)</h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Connect your Hetzner, AWS, GPU workstation, or private VPN server with dedicated Ed25519 keys.
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={handleImportSSHConfig}>
                    <Server className="h-3.5 w-3.5 mr-1" /> Import ~/.ssh/config
                  </Button>
                </div>

                {/* Generated Public Key card */}
                <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <KeyRound className="h-3.5 w-3.5 text-primary" />
                      <span>Neuron Runner Desktop Ed25519 Public Key</span>
                    </div>
                    <Button type="button" variant="outline" size="sm" onClick={handleCopyPublicKey}>
                      {copiedKey ? <Check className="h-3.5 w-3.5 mr-1 text-emerald-500" /> : <Copy className="h-3.5 w-3.5 mr-1" />}
                      {copiedKey ? "Copied" : "Copy Key"}
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Add this line to <code className="font-mono">~/.ssh/authorized_keys</code> on your server so you never need to upload your private key:
                  </p>
                  <pre className="overflow-x-auto rounded bg-background border border-border p-2 font-mono text-[11px] select-all">
                    {sshPublicKey || "Generating key..."}
                  </pre>
                </div>

                {sshConfigCandidates.length > 0 && (
                  <div className="rounded-lg border border-primary/40 bg-primary/5 p-3 space-y-2">
                    <div className="text-xs font-semibold">Found in ~/.ssh/config — click to prefill:</div>
                    <div className="flex flex-wrap gap-1.5">
                      {sshConfigCandidates.map((cand) => (
                        <Button
                          key={cand.alias}
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleApplyCandidate(cand)}
                        >
                          {cand.alias} ({cand.username}@{cand.host}:{cand.port})
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Existing SSH servers */}
                <div className="space-y-2">
                  {sshServers.map((srv) => {
                    const testRes = sshTestResults[srv.id];
                    return (
                      <div key={srv.id} className="rounded-lg border border-border bg-card p-3.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{srv.name}</span>
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {srv.useDocker ? "Docker Sandbox" : "Direct Host"}
                              </span>
                              {srv.lastStatus === "connected" && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500">
                                  Verified
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                              {srv.username}@{srv.host}:{srv.port} · {srv.remoteWorkdir}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={testingSshId === srv.id}
                              onClick={() => handleTestSsh(srv.id)}
                            >
                              {testingSshId === srv.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                              ) : (
                                <Wifi className="h-3.5 w-3.5 mr-1" />
                              )}
                              Test SSH
                            </Button>
                            {ides.length > 0 && (
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => void bridge.ssh.openInIde(ides[0].id, { sshServerId: srv.id })}
                              >
                                Open in {ides[0].name}
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={async () => {
                                await bridge.ssh.remove(srv.id);
                                await refreshAll();
                              }}
                              aria-label={`Remove ${srv.name}`}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-destructive" />
                            </Button>
                          </div>
                        </div>

                        {testRes && (
                          <div
                            className={`text-xs ${testRes.ok ? "text-emerald-500" : "text-destructive"}`}
                          >
                            {testRes.ok
                              ? `Connected in ${testRes.latencyMs}ms · ${testRes.hostname || ""} (${testRes.osInfo || "Linux"}) · ${
                                  testRes.dockerAvailable ? testRes.dockerVersion : "Docker not installed"
                                }`
                              : testRes.error}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Add SSH Server form */}
                <form
                  onSubmit={handleAddSshServer}
                  className="rounded-lg border border-border bg-muted/20 p-4 space-y-3"
                >
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Add SSH Server
                  </h4>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <Input
                      placeholder="Label (e.g. Hetzner GPU)"
                      value={sshName}
                      onChange={(e) => setSshName(e.target.value)}
                      required
                    />
                    <Input
                      placeholder="Host or IP (e.g. 203.0.113.10)"
                      value={sshHost}
                      onChange={(e) => setSshHost(e.target.value)}
                      required
                    />
                    <Input
                      placeholder="Port"
                      type="number"
                      value={sshPort}
                      onChange={(e) => setSshPort(e.target.value)}
                      required
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Input
                      placeholder="Username (e.g. ubuntu)"
                      value={sshUser}
                      onChange={(e) => setSshUser(e.target.value)}
                      required
                    />
                    <Input
                      placeholder="Remote workspace dir (e.g. /workspace)"
                      value={sshWorkdir}
                      onChange={(e) => setSshWorkdir(e.target.value)}
                    />
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sshUseDocker}
                        onChange={(e) => setSshUseDocker(e.target.checked)}
                        className="rounded border-border"
                      />
                      Isolate agent inside Docker sandbox on remote server (recommended)
                    </label>
                    <Button type="submit" size="sm">
                      <Plus className="h-3.5 w-3.5 mr-1" /> Save Server
                    </Button>
                  </div>
                </form>
              </div>
            )}

            {tab === "ports" && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-sm font-semibold">Localhost Port Forwarding</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Expose remote Cloud preview URLs or SSH server ports directly on <code className="font-mono">http://127.0.0.1:&lt;port&gt;</code> for your local browser, DevTools, or API clients.
                  </p>
                </div>

                {/* Active & stopped rules */}
                <div className="space-y-2">
                  {portRules.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                      No port forwarding rules yet. Add one below to map a remote service to localhost.
                    </div>
                  ) : (
                    portRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2 w-2 rounded-full ${
                                rule.status === "active"
                                  ? "bg-emerald-500"
                                  : rule.status === "error"
                                    ? "bg-destructive"
                                    : "bg-muted-foreground"
                              }`}
                            />
                            <span className="text-sm font-medium">{rule.label}</span>
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {rule.source === "http-proxy" ? "HTTP Proxy" : "SSH Tunnel"}
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                            http://127.0.0.1:{rule.localPort} →{" "}
                            {rule.source === "http-proxy"
                              ? rule.targetUrl
                              : `${rule.remoteHost || "127.0.0.1"}:${rule.remotePort}`}
                            {rule.connections > 0 ? ` (${rule.connections} reqs)` : ""}
                          </div>
                          {rule.error && (
                            <div className="mt-1 text-xs text-destructive">{rule.error}</div>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {rule.status === "active" && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                void bridge.openExternal(`http://127.0.0.1:${rule.localPort}`)
                              }
                            >
                              <ExternalLink className="h-3.5 w-3.5 mr-1" /> Open
                            </Button>
                          )}
                          {rule.status === "active" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={async () => {
                                await bridge.portForwards.stop(rule.id);
                                await refreshAll();
                              }}
                            >
                              <Square className="h-3 w-3 mr-1" /> Stop
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={async () => {
                                await bridge.portForwards.start(rule.id);
                                await refreshAll();
                              }}
                            >
                              <Play className="h-3 w-3 mr-1" /> Start
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              await bridge.portForwards.remove(rule.id);
                              await refreshAll();
                            }}
                            aria-label={`Remove forward ${rule.label}`}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* New port forward form */}
                <form
                  onSubmit={handleCreatePortForward}
                  className="rounded-lg border border-border bg-muted/20 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      New Port Forward
                    </h4>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant={pfSource === "http-proxy" ? "default" : "outline"}
                        onClick={() => setPfSource("http-proxy")}
                      >
                        Cloud / HTTP Proxy
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={pfSource === "ssh-tunnel" ? "default" : "outline"}
                        onClick={() => setPfSource("ssh-tunnel")}
                      >
                        SSH Tunnel
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <Input
                      placeholder="Label (e.g. Frontend Dev)"
                      value={pfLabel}
                      onChange={(e) => setPfLabel(e.target.value)}
                    />
                    <Input
                      placeholder="Local port (e.g. 3000)"
                      type="number"
                      value={pfLocalPort}
                      onChange={(e) => setPfLocalPort(e.target.value)}
                      required
                    />
                    {pfSource === "http-proxy" ? (
                      <Input
                        placeholder="Target URL (https://...)"
                        value={pfTargetUrl}
                        onChange={(e) => setPfTargetUrl(e.target.value)}
                        required
                      />
                    ) : (
                      <select
                        className="h-9 rounded-md border border-input bg-background px-2.5 text-xs"
                        value={pfSshId}
                        onChange={(e) => setPfSshId(e.target.value)}
                        required
                      >
                        <option value="">Select SSH server...</option>
                        {sshServers.map((srv) => (
                          <option key={srv.id} value={srv.id}>
                            {srv.name} ({srv.host})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {pfSource === "ssh-tunnel" && (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <Input
                        placeholder="Remote host (default 127.0.0.1)"
                        value={pfRemoteHost}
                        onChange={(e) => setPfRemoteHost(e.target.value)}
                      />
                      <Input
                        placeholder="Remote port (e.g. 3000)"
                        type="number"
                        value={pfRemotePort}
                        onChange={(e) => setPfRemotePort(e.target.value)}
                        required
                      />
                    </div>
                  )}

                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={pfBusy}>
                      {pfBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                      ) : (
                        <Plus className="h-3.5 w-3.5 mr-1" />
                      )}
                      Start Forwarding
                    </Button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>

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
                <AlertTriangle className="h-4 w-4" />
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
                htmlFor="control-center-docker-delete-confirmation"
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
                id="control-center-docker-delete-confirmation"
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
              <Trash2 className="h-3.5 w-3.5" />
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
