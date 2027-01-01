"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuChevronDown,
  LuChevronUp,
  LuKeyRound,
  LuLoader,
  LuRefreshCw,
  LuSearch,
  LuX,
} from "react-icons/lu";
import { AntigravityBrandLogo, ClaudeBrandLogo, OpenAICodexBrandLogo, OpencodeBrandLogo } from "@/components/brand-logos";
import VmConnectTerminalDialog, { type ByosProvider } from "@/components/chat/vm-connect-terminal-dialog";
import NeuronLogo from "@/components/neuron-logo";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toaster } from "@/components/ui/toaster";
import { authedAxios } from "@/lib/axios";
import { getDesktopBridge, type LocalAgentCapabilities, type LocalAgentProvider, type LocalAgentTarget } from "@/lib/desktop-bridge";
import { env } from "@/lib/env";
import {
  LOCAL_AGENT_PROVIDER_CHANGED_EVENT,
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  getActiveLocalAgentProvider,
  getActiveLocalAgentTarget,
  setActiveLocalAgentProvider,
} from "@/lib/request-stream";
import useChatStore from "@/stores/chat";
import useModelStore from "@/stores/search-models";
import useWorkspacesStore from "@/stores/workspaces";

const BYOS_TO_LOCAL_PROVIDER: Record<ByosProvider, Exclude<LocalAgentProvider, "auto">> = {
  anthropic_sub: "claude",
  openai_sub: "codex",
  opencode_sub: "opencode",
  antigravity_sub: "antigravity",
};

const LOCAL_TO_BYOS_PROVIDER: Record<Exclude<LocalAgentProvider, "auto">, ByosProvider> = {
  claude: "anthropic_sub",
  codex: "openai_sub",
  opencode: "opencode_sub",
  antigravity: "antigravity_sub",
};

const API_BASE = env.API_URL || "";
export const BYOS_PROVIDER_IDS = new Set<string>(["anthropic_sub", "openai_sub", "antigravity_sub", "opencode_sub"]);

export type AgentId = "neuron" | ByosProvider;
export type { ByosProvider };

interface ProviderKeySummary {
  uuid: string;
  provider: string;
  auth_type?: "api_key" | "subscription";
  masked_key?: string;
}

export interface AgentDefinition {
  id: AgentId;
  labelKey: string;
  fallbackLabel: string;
  descKey: string;
  fallbackDesc: string;
  badgeText?: string;
  accentClasses: string;
  preferredModelSuffix?: string;
}

export const AGENT_DEFINITIONS: AgentDefinition[] = [
  {
    id: "neuron",
    labelKey: "home.agentSelector.agents.neuron.name",
    fallbackLabel: "Neuron Agent",
    descKey: "home.agentSelector.agents.neuron.desc",
    fallbackDesc: "Bring your own API keys (BYOK)",
    accentClasses:
      "border-foreground/15 bg-gradient-to-br from-foreground/[0.09] to-foreground/[0.03] text-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)]",
  },
  {
    id: "opencode_sub",
    labelKey: "home.agentSelector.agents.opencode.name",
    fallbackLabel: "OpenCode",
    descKey: "home.agentSelector.agents.opencode.desc",
    fallbackDesc: "Free models, no sign-in needed",
    accentClasses:
      "border-foreground/15 bg-gradient-to-br from-foreground/[0.09] to-foreground/[0.03] text-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)]",
    // The free default (model/opencode_catalog.py): every workspace has it, no key or sign-in.
    preferredModelSuffix: "opencode-deepseek-v4-1-flash-free",
  },
  {
    id: "anthropic_sub",
    labelKey: "home.agentSelector.agents.claude.name",
    fallbackLabel: "Claude Code",
    descKey: "home.agentSelector.agents.claude.desc",
    fallbackDesc: "Claude Pro / Max subscription",
    accentClasses:
      "border-[#D97757]/30 bg-gradient-to-br from-[#D97757]/[0.16] to-[#D97757]/[0.05] text-[#D97757] shadow-[inset_0_1px_0_0_rgba(217,119,87,0.18)]",
    preferredModelSuffix: "byos-claude-sonnet",
  },
  {
    id: "openai_sub",
    labelKey: "home.agentSelector.agents.codex.name",
    fallbackLabel: "OpenAI Codex",
    descKey: "home.agentSelector.agents.codex.desc",
    fallbackDesc: "ChatGPT Plus / Pro subscription",
    accentClasses:
      "border-foreground/15 bg-gradient-to-br from-foreground/[0.09] to-foreground/[0.03] text-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)]",
    preferredModelSuffix: "gpt-5.4-codex",
  },
  {
    id: "antigravity_sub",
    labelKey: "home.agentSelector.agents.antigravity.name",
    fallbackLabel: "Antigravity",
    descKey: "home.agentSelector.agents.antigravity.desc",
    fallbackDesc: "Google Antigravity / Gemini OAuth",
    accentClasses:
      "border-blue-500/25 bg-gradient-to-br from-blue-500/[0.14] via-indigo-500/[0.08] to-amber-500/[0.08] shadow-[inset_0_1px_0_0_rgba(96,165,250,0.18)]",
    preferredModelSuffix: "antigravity-gemini-4-argon-medium",
  },
];

function extractErrorMessage(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: string; error?: string } } })?.response?.data;
  if (detail?.error) return detail.error;
  if (detail?.detail) return detail.detail;
  return err instanceof Error ? err.message : fallback;
}

export function AgentBrandLogo({ id, size = 20 }: { id: AgentId; size?: number }) {
  if (id === "neuron") {
    return <NeuronLogo size={size} variant="symbol" className="text-foreground" />;
  }
  const iconClass = size <= 15 ? "h-3.5 w-3.5" : size <= 18 ? "h-[17px] w-[17px]" : "h-[19px] w-[19px]";
  if (id === "anthropic_sub") {
    return <ClaudeBrandLogo className={iconClass} />;
  }
  if (id === "openai_sub") {
    return <OpenAICodexBrandLogo className={iconClass} />;
  }
  if (id === "opencode_sub") {
    return <OpencodeBrandLogo className={iconClass} />;
  }
  return <AntigravityBrandLogo className={iconClass} />;
}

interface CloudAgentSelectorProps {
  vmAttached?: boolean;
  variant?: "pill" | "composer";
}

export default function CloudAgentSelector({ vmAttached = false, variant = "pill" }: CloudAgentSelectorProps) {
  const { t } = useTranslation("landing");
  const selectedModel = useChatStore((s) => s.selectedModel);
  const setSelectedModel = useChatStore((s) => s.setSelectedModel);
  const fetchModelDetails = useChatStore((s) => s.fetchModelDetails);
  const models = useModelStore((s) => s.models);
  const currentWorkspace = useWorkspacesStore((s) => s.currentWorkspace);
  const workspaceUuid = currentWorkspace?.uuid;
  const canManageKeys = currentWorkspace?.user_role === "owner" || currentWorkspace?.user_role === "admin";

  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [providerKeys, setProviderKeys] = useState<ProviderKeySummary[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [refreshingAgent, setRefreshingAgent] = useState<ByosProvider | null>(null);
  const [vmDialogProvider, setVmDialogProvider] = useState<ByosProvider | null>(null);
  const [localDialogInstallOnly, setLocalDialogInstallOnly] = useState(false);

  const desktopBridge = getDesktopBridge();
  const [activeLocalTarget, setActiveLocalTargetState] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget()
  );
  const [activeLocalProvider, setActiveLocalProviderState] = useState<
    Exclude<LocalAgentProvider, "auto"> | "neuron" | null
  >(() => getActiveLocalAgentProvider());
  const [localCaps, setLocalCaps] = useState<LocalAgentCapabilities | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onTargetChanged = () => setActiveLocalTargetState(getActiveLocalAgentTarget());
    const onProviderChanged = () => setActiveLocalProviderState(getActiveLocalAgentProvider());
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    window.addEventListener(LOCAL_AGENT_PROVIDER_CHANGED_EVENT, onProviderChanged);
    return () => {
      window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
      window.removeEventListener(LOCAL_AGENT_PROVIDER_CHANGED_EVENT, onProviderChanged);
    };
  }, []);

  const isLocalComputer = Boolean(
    desktopBridge?.localAgent &&
      (activeLocalTarget?.kind === "local" ||
        activeLocalTarget?.kind === "folder" ||
        activeLocalTarget?.kind === "docker")
  );
  const isLocalDocker = isLocalComputer && activeLocalTarget?.kind === "docker";

  const fetchLocalCapabilities = useCallback(async () => {
    if (!isLocalComputer || !desktopBridge?.localAgent) return null;
    setLoadingKeys(true);
    try {
      const caps = await desktopBridge.localAgent.getCapabilities(activeLocalTarget);
      setLocalCaps(caps);
      return caps;
    } catch {
      return null;
    } finally {
      setLoadingKeys(false);
    }
  }, [activeLocalTarget, desktopBridge, isLocalComputer]);

  useEffect(() => {
    if (isLocalComputer) {
      void fetchLocalCapabilities();
    } else {
      setLocalCaps(null);
    }
  }, [isLocalComputer, activeLocalTarget?.kind, activeLocalTarget?.containerName, open, fetchLocalCapabilities]);

  const localStatusByByos = useMemo(() => {
    const map = new Map<ByosProvider, LocalAgentCapabilities["providers"][number]>();
    for (const p of localCaps?.providers || []) {
      const byos = p.providerKey || LOCAL_TO_BYOS_PROVIDER[p.id];
      if (byos) map.set(byos, p);
    }
    return map;
  }, [localCaps]);

  const lastNeuronModelRef = useRef<string>("");

  const neuronModels = useMemo(
    () => models.filter((m) => !m.is_byos && !BYOS_PROVIDER_IDS.has(m.provider_name || "")),
    [models]
  );

  const activeModelObj = useMemo(
    () => models.find((m) => m.name === selectedModel),
    [models, selectedModel]
  );

  const inferAgentIdFromModel = useCallback(
    (modelObj: (typeof models)[number] | undefined, modelName: string): AgentId | null => {
      const providerName = modelObj?.provider_name;
      if (providerName === "anthropic_sub" || modelName.includes("-byos-claude-")) {
        return "anthropic_sub";
      }
      if (
        providerName === "openai_sub" ||
        modelName.includes("-byos-gpt-") ||
        modelName.includes("-byos-codex-")
      ) {
        return "openai_sub";
      }
      if (providerName === "antigravity_sub" || modelName.includes("-byos-antigravity-")) {
        return "antigravity_sub";
      }
      if (providerName === "opencode_sub" || modelName.includes("-byos-opencode-")) {
        return "opencode_sub";
      }
      if (modelObj && !modelObj.is_byos && !BYOS_PROVIDER_IDS.has(providerName || "")) {
        return "neuron";
      }
      return null;
    },
    []
  );

  const activeAgentId: AgentId | null = useMemo(() => {
    if (isLocalComputer) {
      if (activeLocalProvider === "neuron") {
        return "neuron";
      }
      if (activeLocalProvider) {
        const byosId = LOCAL_TO_BYOS_PROVIDER[activeLocalProvider];
        const st = localStatusByByos.get(byosId);
        // Only keep a stored local provider active if capabilities haven't loaded yet or it's actually ready.
        if (!localCaps || (st?.available && st?.authenticated)) {
          return byosId;
        }
      }
      // Prefer OpenCode first when choosing a default/fallback local agent (works with no sign-in).
      const opencodeReady = localCaps?.providers.find(
        (p) => p.id === "opencode" && p.available && p.authenticated
      );
      const firstReady =
        opencodeReady || localCaps?.providers.find((p) => p.available && p.authenticated);
      if (firstReady) {
        return firstReady.providerKey || LOCAL_TO_BYOS_PROVIDER[firstReady.id];
      }
      if (
        !activeLocalProvider &&
        activeModelObj &&
        !activeModelObj.is_byos &&
        !BYOS_PROVIDER_IDS.has(activeModelObj.provider_name || "")
      ) {
        return "neuron";
      }
      return null;
    }
    return inferAgentIdFromModel(activeModelObj, selectedModel);
  }, [activeLocalProvider, activeModelObj, inferAgentIdFromModel, isLocalComputer, localCaps, localStatusByByos, selectedModel]);

  useEffect(() => {
    if (activeAgentId === "neuron" && selectedModel) {
      lastNeuronModelRef.current = selectedModel;
    }
  }, [activeAgentId, selectedModel]);

  const fetchProviderKeys = useCallback(async () => {
    if (!workspaceUuid) return;
    setLoadingKeys(true);
    try {
      const res = await authedAxios.get<{ keys?: ProviderKeySummary[] }>(
        `${API_BASE}/sandbox/workspaces/${workspaceUuid}/provider-keys/`
      );
      setProviderKeys(res.data?.keys || []);
    } catch {
      // Non-admins or offline workspaces may not return keys.
    } finally {
      setLoadingKeys(false);
    }
  }, [workspaceUuid]);

  useEffect(() => {
    if (open && workspaceUuid) {
      void fetchProviderKeys();
    }
  }, [open, workspaceUuid, fetchProviderKeys]);

  const isAgentConnected = useCallback(
    (id: AgentId): boolean => {
      if (id === "neuron") {
        if (neuronModels.length > 0) return true;
        return providerKeys.some((k) => k.auth_type !== "subscription" && !BYOS_PROVIDER_IDS.has(k.provider));
      }
      if (isLocalComputer) {
        const st = localStatusByByos.get(id);
        return Boolean(st?.available && st?.authenticated);
      }
      if (providerKeys.some((k) => k.provider === id)) return true;
      return models.some((m) => m.provider_name === id);
    },
    [isLocalComputer, localStatusByByos, neuronModels.length, providerKeys, models]
  );

  const agentModelCount = useCallback(
    (id: AgentId): number => {
      if (id === "neuron") {
        return neuronModels.length;
      }
      const uniqueBaseNames = new Set(
        models
          .filter((m) => m.provider_name === id)
          .map((m) =>
            (m.display_name || m.name)
              .replace(/\s*\(BYOS\)\s*$/i, "")
              .replace(/\s+\((minimal|low|medium|high|xhigh|max)\)$/i, "")
              .trim()
              .toLowerCase()
          )
      );
      return uniqueBaseNames.size;
    },
    [models, neuronModels.length]
  );

  const findModelForByosProvider = useCallback(
    (provider: ByosProvider): string | null => {
      const def = AGENT_DEFINITIONS.find((a) => a.id === provider);
      const currentModels = useModelStore.getState().models;
      const matches = currentModels.filter((m) => m.provider_name === provider);
      if (matches.length > 0) {
        const preferred = def?.preferredModelSuffix
          ? matches.find((m) => m.name.endsWith(def.preferredModelSuffix!))
          : undefined;
        return (preferred || matches[0]).name;
      }
      return null;
    },
    []
  );

  // Keep persisted local provider and composer selectedModel synchronized with activeAgentId
  // so switching from a Cloud VM to Local Docker never leaves stale Antigravity models or an
  // unauthenticated provider behind.
  useEffect(() => {
    if (!isLocalComputer || !activeAgentId) return;
    if (localCaps && activeAgentId !== "neuron") {
      const expectedLocal = BYOS_TO_LOCAL_PROVIDER[activeAgentId];
      if (activeLocalProvider !== expectedLocal) {
        setActiveLocalAgentProvider(expectedLocal);
      }
    }
    if (activeAgentId !== "neuron") {
      const currentModelAgent = inferAgentIdFromModel(activeModelObj, selectedModel);
      if (currentModelAgent !== activeAgentId) {
        const matchingModel = findModelForByosProvider(activeAgentId);
        if (matchingModel && matchingModel !== selectedModel) {
          setSelectedModel(matchingModel);
          void fetchModelDetails(matchingModel);
        }
      }
    }
  }, [
    activeAgentId,
    activeLocalProvider,
    activeModelObj,
    fetchModelDetails,
    findModelForByosProvider,
    inferAgentIdFromModel,
    isLocalComputer,
    localCaps,
    models.length,
    selectedModel,
    setSelectedModel,
  ]);

  const refreshLiveModelsForAgent = useCallback(
    async (provider: ByosProvider, showToast = false) => {
      if (!workspaceUuid || !canManageKeys) return;
      setRefreshingAgent(provider);
      try {
        const res = await authedAxios.post<{
          count?: number;
          live_sync?: boolean;
          warning?: string | null;
        }>(
          `${API_BASE}/sandbox/workspaces/${workspaceUuid}/provider-keys/refresh-models/`,
          { provider }
        );
        await useModelStore.getState().fetchFirstPage();
        const latestModels = useModelStore.getState().models.filter((m) => m.provider_name === provider);
        const currentSelected = useChatStore.getState().selectedModel;
        if (latestModels.length > 0 && !latestModels.some((m) => m.name === currentSelected)) {
          const nextModel = latestModels[0].name;
          setSelectedModel(nextModel);
          void fetchModelDetails(nextModel);
        }
        if (showToast) {
          if (res.data?.live_sync) {
            toaster.create({
              title: `${latestModels.length} live models synced`,
              type: "success",
            });
          } else if (res.data?.warning) {
            toaster.create({
              title: "Live model sync unavailable",
              description: res.data.warning,
              type: "warning",
            });
          }
        }
      } catch (err) {
        if (showToast) {
          toaster.create({
            title: extractErrorMessage(err, "Failed to sync models"),
            type: "error",
          });
        }
      } finally {
        setRefreshingAgent(null);
      }
    },
    [canManageKeys, fetchModelDetails, setSelectedModel, workspaceUuid]
  );

  const openProviderKeysSettings = useCallback(() => {
    setOpen(false);
    useWorkspacesStore.getState().setWorkspaceSettingsDialogOpen(true, "provider-keys");
  }, []);

  const activateAgentModel = useCallback(
    (agentId: AgentId) => {
      if (agentId === "neuron") {
        if (isLocalComputer) {
          setActiveLocalAgentProvider("neuron");
        }
        const currentNeuronModels = useModelStore
          .getState()
          .models.filter((m) => !m.is_byos && !BYOS_PROVIDER_IDS.has(m.provider_name || ""));
        const preferred = lastNeuronModelRef.current;
        const target =
          (preferred && currentNeuronModels.some((m) => m.name === preferred) ? preferred : null) ||
          currentNeuronModels[0]?.name;
        if (target) {
          setSelectedModel(target);
          void fetchModelDetails(target);
          setOpen(false);
        } else {
          openProviderKeysSettings();
        }
        return;
      }
      if (isLocalComputer) {
        setActiveLocalAgentProvider(BYOS_TO_LOCAL_PROVIDER[agentId]);
        const localModel = findModelForByosProvider(agentId);
        if (localModel) {
          setSelectedModel(localModel);
          void fetchModelDetails(localModel);
        }
        setOpen(false);
        return;
      }
      const modelName = findModelForByosProvider(agentId);
      if (modelName) {
        setSelectedModel(modelName);
        void fetchModelDetails(modelName);
      }
      setOpen(false);
      // OpenCode's free models are always there; syncing more of them needs the sandbox, so only its
      // refresh button does that (selecting OpenCode must not start a VM).
      if (agentId !== "opencode_sub") void refreshLiveModelsForAgent(agentId);
    },
    [fetchModelDetails, findModelForByosProvider, isLocalComputer, openProviderKeysSettings, refreshLiveModelsForAgent, setSelectedModel]
  );

  const finishVmConnect = useCallback(
    async (provider: ByosProvider) => {
      const def = AGENT_DEFINITIONS.find((a) => a.id === provider);
      const agentLabel = def ? t(def.labelKey, { defaultValue: def.fallbackLabel }) : provider;
      if (isLocalComputer) {
        await fetchLocalCapabilities();
        setActiveLocalAgentProvider(BYOS_TO_LOCAL_PROVIDER[provider]);
        const matchedModel = findModelForByosProvider(provider);
        if (matchedModel) {
          setSelectedModel(matchedModel);
          void fetchModelDetails(matchedModel);
        }
        toaster.create({
          title: t("home.agentSelector.oauth.connectedLocalToast", {
            agent: agentLabel,
            defaultValue: "{{agent}} connected on this computer",
          }),
          type: "success",
          duration: 3500,
        });
        return;
      }
      await Promise.all([fetchProviderKeys(), useModelStore.getState().fetchFirstPage()]);
      activateAgentModel(provider);
      toaster.create({
        title: t("home.agentSelector.oauth.connectedToast", {
          agent: agentLabel,
          defaultValue: "{{agent}} connected and selected",
        }),
        type: "success",
        duration: 3500,
      });
    },
    [activateAgentModel, fetchLocalCapabilities, fetchProviderKeys, isLocalComputer, t]
  );

  const openVmConnect = (provider: ByosProvider, options?: { installOnly?: boolean }) => {
    if (isLocalComputer) {
      setOpen(false);
      setLocalDialogInstallOnly(Boolean(options?.installOnly));
      setVmDialogProvider(provider);
      return;
    }
    if (!workspaceUuid) {
      toaster.create({
        title: t("home.agentSelector.oauth.noWorkspace", {
          defaultValue: "Select or sign in to a workspace first to connect a subscription.",
        }),
        type: "error",
      });
      return;
    }
    if (!canManageKeys) {
      toaster.create({
        title: t("home.agentSelector.oauth.adminOnly", {
          defaultValue: "Only workspace owners or admins can connect CLI subscriptions.",
        }),
        type: "error",
      });
      return;
    }
    setOpen(false);
    setLocalDialogInstallOnly(false);
    setVmDialogProvider(provider);
  };

  // OpenCode's free models need no sign-in, so choosing it sets it up in the sandbox without a login dialog:
  // the first call starts the install, later calls wait for it and sync the models. Signing in to more
  // providers is the separate key button (the login terminal).
  const setupOpencode = async () => {
    if (!workspaceUuid || !canManageKeys) {
      openVmConnect("opencode_sub");  // reports why it cannot connect
      return;
    }
    setRefreshingAgent("opencode_sub");
    const deadline = Date.now() + 5 * 60 * 1000;
    try {
      while (Date.now() < deadline) {
        try {
          await authedAxios.post(`${API_BASE}/sandbox/workspaces/${workspaceUuid}/provider-keys/sync-from-vm/`, {
            provider: "opencode_sub",
            install: true,
          });
          setRefreshingAgent(null);
          await finishVmConnect("opencode_sub");
          return;
        } catch (err) {
          const code = (err as { response?: { data?: { code?: string } } })?.response?.data?.code;
          if (!code || !["installing", "not_installed", "no_models"].includes(code)) throw err;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 3000));
      }
      throw new Error(
        t("home.agentSelector.opencode.setupTimeout", { defaultValue: "OpenCode setup is taking too long. Try again." })
      );
    } catch (err) {
      toaster.create({
        title: extractErrorMessage(err, t("home.agentSelector.opencode.setupFailed", { defaultValue: "Could not set up OpenCode" })),
        type: "error",
      });
    } finally {
      setRefreshingAgent((current) => (current === "opencode_sub" ? null : current));
    }
  };

  const handleAgentClick = (agent: AgentDefinition) => {
    if (agent.id === "neuron") {
      if (isAgentConnected("neuron")) {
        activateAgentModel("neuron");
      } else {
        openProviderKeysSettings();
      }
      return;
    }
    if (isLocalComputer) {
      if (isAgentConnected(agent.id)) {
        activateAgentModel(agent.id);
        return;
      }
      if (agent.id === "opencode_sub") {
        openVmConnect("opencode_sub", { installOnly: true });
        return;
      }
      openVmConnect(agent.id);
      return;
    }
    if (isAgentConnected(agent.id)) {
      activateAgentModel(agent.id);
      return;
    }
    if (agent.id === "opencode_sub") {
      if (refreshingAgent !== "opencode_sub") void setupOpencode();
      return;
    }
    openVmConnect(agent.id);
  };

  const visibleAgents = AGENT_DEFINITIONS;
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const filteredAgents = useMemo(() => {
    if (!normalizedSearch) return visibleAgents;
    return visibleAgents.filter((agent) => {
      const label = t(agent.labelKey, { defaultValue: agent.fallbackLabel });
      const desc = t(agent.descKey, { defaultValue: agent.fallbackDesc });
      return `${label} ${agent.fallbackLabel} ${desc} ${agent.fallbackDesc} ${agent.id}`
        .toLocaleLowerCase()
        .includes(normalizedSearch);
    });
  }, [normalizedSearch, t, visibleAgents]);
  const showSearch = visibleAgents.length > 6 || Boolean(searchQuery);

  const activeDef = activeAgentId ? AGENT_DEFINITIONS.find((a) => a.id === activeAgentId) || null : null;
  const activeDialogLocalStatus = vmDialogProvider ? localStatusByByos.get(vmDialogProvider) : undefined;
  const activeDialogLocalCommand = activeDialogLocalStatus
    ? (localDialogInstallOnly && activeDialogLocalStatus.installCommand) || activeDialogLocalStatus.loginCommand
    : undefined;

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSearchQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t("home.agentSelector.ariaLabel", { defaultValue: "Select cloud agent" })}
            className={
              variant === "composer"
                ? "group inline-flex h-8 sm:h-8.5 items-center gap-1.5 rounded-lg px-2 sm:px-2.5 text-xs sm:text-sm text-foreground/90 transition-colors hover:bg-muted/60 dark:hover:bg-zinc-800/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40 cursor-pointer select-none shrink-0"
                : "group inline-flex items-center gap-2 rounded-full border border-border/75 bg-card/65 py-1 pl-2.5 pr-2.5 font-mono text-[11px] text-muted-foreground shadow-sm backdrop-blur-md transition-all hover:border-foreground/25 hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            }
          >
            <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
              <AgentBrandLogo id={activeDef?.id ?? "neuron"} size={14} />
              {(variant !== "composer" || !activeDef) && (
                <span
                  className={`absolute -bottom-0.5 -right-0.5 flex h-1.5 w-1.5 rounded-full ring-2 ring-background ${
                    activeDef ? "bg-emerald-500" : "bg-amber-500"
                  }`}
                />
              )}
            </span>
            <span
              className={
                variant === "composer"
                  ? "max-w-[120px] sm:max-w-[140px] truncate font-medium text-foreground/90 group-hover:text-foreground transition-colors"
                  : "max-w-[120px] sm:max-w-[140px] truncate font-medium tracking-tight text-foreground/95"
              }
            >
              {activeDef
                ? t(activeDef.labelKey, { defaultValue: activeDef.fallbackLabel })
                : t("home.agentSelector.connectAgent", { defaultValue: "Connect Agent" })}
            </span>
            {variant === "composer" ? (
              <LuChevronUp className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70 group-hover:text-foreground transition-transform duration-200 group-data-[state=open]:rotate-180" />
            ) : (
              <LuChevronDown className="h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-200 group-data-[state=open]:rotate-180" />
            )}
          </button>
        </PopoverTrigger>

        <PopoverContent
          side={variant === "composer" ? "top" : "bottom"}
          align={variant === "composer" ? "start" : "end"}
          sideOffset={8}
          collisionPadding={12}
          className="flex w-[368px] max-w-[calc(100vw-1.5rem)] max-h-[min(420px,var(--radix-popover-content-available-height,calc(100dvh_-_2rem)))] flex-col overflow-hidden rounded-2xl border-border/80 bg-popover/95 p-0 text-popover-foreground shadow-[0_24px_64px_-12px_rgba(0,0,0,0.55)] backdrop-blur-2xl outline-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-gradient-to-b from-muted/30 to-transparent px-3.5 py-2">
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold leading-tight tracking-tight text-foreground">
                {isLocalComputer
                  ? t("home.agentSelector.localTitle", { defaultValue: "Local Agent" })
                  : t("home.agentSelector.title", { defaultValue: "Cloud Agent" })}
              </p>
              <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] leading-tight text-muted-foreground">
                <span className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]" />
                <span className="truncate">
                  {isLocalDocker
                    ? `Docker · ${activeLocalTarget?.label || activeLocalTarget?.containerName}`
                    : isLocalComputer
                      ? t("home.agentSelector.localSubtitle", { defaultValue: "Runs directly on this computer" })
                      : vmAttached
                        ? t("home.status.vmAttached")
                        : t("home.status.ready")}
                </span>
              </p>
            </div>
            {loadingKeys && <LuLoader className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />}
          </div>

          {showSearch && (
            <div className="shrink-0 px-2 pt-2 pb-1">
              <div className="relative">
                <LuSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && searchQuery) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSearchQuery("");
                    }
                  }}
                  placeholder={t("home.agentSelector.searchPlaceholder", { defaultValue: "Search agents..." })}
                  aria-label={t("home.agentSelector.searchPlaceholder", { defaultValue: "Search agents..." })}
                  className="w-full rounded-lg border border-transparent bg-muted/60 py-1.5 pl-8 pr-7 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-border dark:bg-muted/40"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label={t("home.agentSelector.clearSearch", { defaultValue: "Clear search" })}
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground/60 transition-colors hover:text-foreground"
                  >
                    <LuX className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-1.5 scroll-py-1.5">
            {filteredAgents.map((agent) => {
              const isSelected = activeAgentId === agent.id;
              const connected = isAgentConnected(agent.id);
              const count = isLocalComputer && agent.id !== "neuron" ? 0 : agentModelCount(agent.id);
              const isRefreshing = refreshingAgent === agent.id;
              const localStatus = isLocalComputer && agent.id !== "neuron" ? localStatusByByos.get(agent.id) : undefined;

              return (
                <div
                  key={agent.id}
                  className={`group relative flex items-center gap-1 rounded-xl border p-0.5 transition-all duration-150 ${
                    isSelected
                      ? "border-emerald-500/40 bg-gradient-to-r from-emerald-500/[0.09] via-emerald-500/[0.04] to-transparent shadow-[inset_0_1px_0_0_rgba(16,185,129,0.12)]"
                      : "border-transparent hover:border-border/70 hover:bg-muted/45"
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleAgentClick(agent)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left outline-none"
                  >
                    <span
                      className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-transform duration-150 group-hover:scale-[1.03] ${agent.accentClasses}`}
                    >
                      <AgentBrandLogo id={agent.id} size={17} />
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-semibold leading-none tracking-tight text-foreground">
                          {t(agent.labelKey, { defaultValue: agent.fallbackLabel })}
                        </span>
                        {connected && count > 0 && (
                          <span className="shrink-0 whitespace-nowrap rounded-md border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none text-muted-foreground">
                            {count} models
                          </span>
                        )}
                        {agent.badgeText && (
                          <span className="shrink-0 whitespace-nowrap rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-medium leading-none text-amber-400">
                            {agent.badgeText}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block truncate text-[10.5px] leading-snug text-muted-foreground/90">
                        {t(agent.descKey, { defaultValue: agent.fallbackDesc })}
                      </span>
                    </span>

                    {connected ? (
                      isSelected ? (
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.2)]">
                          <LuCheck className="h-3 w-3" />
                        </span>
                      ) : (
                        <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[9.5px] font-medium text-emerald-400">
                          {agent.id === "neuron"
                            ? t("home.agentSelector.readyBadge", { defaultValue: "Ready" })
                            : t("home.agentSelector.connectedBadge", { defaultValue: "Connected" })}
                        </span>
                      )
                    ) : agent.id === "opencode_sub" && isRefreshing ? (
                      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border/80 bg-background/85 px-2 py-0.5 font-mono text-[9.5px] font-medium text-muted-foreground shadow-sm">
                        <LuLoader className="h-2.5 w-2.5 animate-spin" />
                        {t("home.agentSelector.opencode.settingUp", { defaultValue: "Setting up..." })}
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap rounded-full border border-border/80 bg-background/85 px-2 py-0.5 font-mono text-[9.5px] font-medium text-foreground/85 shadow-sm transition-all group-hover:border-foreground/30 group-hover:bg-background group-hover:text-foreground">
                        {agent.id === "neuron"
                          ? t("home.agentSelector.addApiKeyBadge", { defaultValue: "Add API Key" })
                          : isLocalComputer
                            ? agent.id === "opencode_sub"
                              ? t("home.agentSelector.opencode.installLocal", { defaultValue: "Install locally" })
                              : localStatus?.available
                                ? t("home.agentSelector.signInLocalBadge", { defaultValue: "Sign in locally" })
                                : t("home.agentSelector.installSignInLocalBadge", { defaultValue: "Install & Sign in" })
                            : agent.id === "opencode_sub"
                              ? t("home.agentSelector.opencode.useFree", { defaultValue: "Use for free" })
                              : t("home.agentSelector.oauthConnectBadge", { defaultValue: "Connect in sandbox" })}
                      </span>
                    )}
                  </button>

                  {agent.id === "neuron" && connected && (
                    <div className="mr-1 flex shrink-0 items-center gap-0.5 rounded-lg border border-border/50 bg-background/45 p-0.5 backdrop-blur-sm">
                      <button
                        type="button"
                        title={t("home.agentSelector.manageApiKeys", { defaultValue: "Manage API keys" })}
                        aria-label={t("home.agentSelector.manageApiKeys", { defaultValue: "Manage API keys" })}
                        onClick={openProviderKeysSettings}
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <LuKeyRound className="h-3 w-3" />
                      </button>
                    </div>
                  )}

                  {agent.id !== "neuron" && connected && (
                    <div className="mr-1 flex shrink-0 items-center gap-0.5 rounded-lg border border-border/50 bg-background/45 p-0.5 backdrop-blur-sm">
                      <button
                        type="button"
                        title={isLocalComputer ? "Refresh local status" : "Sync live models"}
                        aria-label={isLocalComputer ? "Refresh local status" : "Sync live models"}
                        disabled={isRefreshing}
                        onClick={() => {
                          if (isLocalComputer) {
                            void fetchLocalCapabilities();
                            return;
                          }
                          if (agent.id === "opencode_sub" && !providerKeys.some((k) => k.provider === "opencode_sub")) {
                            void setupOpencode();
                          } else {
                            void refreshLiveModelsForAgent(agent.id as ByosProvider, true);
                          }
                        }}
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        <LuRefreshCw className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`} />
                      </button>
                      <button
                        type="button"
                        title={
                          agent.id === "opencode_sub"
                            ? t("home.agentSelector.opencode.signIn", { defaultValue: "Sign in or add an API key" })
                            : isLocalComputer
                              ? t("home.agentSelector.reconnectLocal", { defaultValue: "Sign in / switch account locally" })
                              : t("home.agentSelector.reconnect", { defaultValue: "Reconnect in sandbox" })
                        }
                        aria-label={
                          agent.id === "opencode_sub"
                            ? t("home.agentSelector.opencode.signIn", { defaultValue: "Sign in or add an API key" })
                            : isLocalComputer
                              ? t("home.agentSelector.reconnectLocal", { defaultValue: "Sign in / switch account locally" })
                              : t("home.agentSelector.reconnect", { defaultValue: "Reconnect in sandbox" })
                        }
                        onClick={() => openVmConnect(agent.id as ByosProvider)}
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <LuKeyRound className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {filteredAgents.length === 0 && (
              <p role="status" className="px-3 py-6 text-center text-xs text-muted-foreground">
                {t("home.agentSelector.noMatchingAgents", { defaultValue: "No matching agents" })}
              </p>
            )}
          </div>
        </PopoverContent>
      </Popover>

      <VmConnectTerminalDialog
        open={Boolean(vmDialogProvider)}
        provider={vmDialogProvider}
        workspaceUuid={workspaceUuid}
        mode={isLocalComputer ? "local" : "cloud"}
        localTarget={isLocalComputer ? activeLocalTarget : null}
        localCommand={activeDialogLocalCommand}
        localCwd={activeLocalTarget?.folderPath}
        localInstallOnly={localDialogInstallOnly}
        onOpenChange={(next) => {
          if (!next) {
            setVmDialogProvider(null);
            setLocalDialogInstallOnly(false);
          }
        }}
        onConnected={finishVmConnect}
      />
    </>
  );
}
