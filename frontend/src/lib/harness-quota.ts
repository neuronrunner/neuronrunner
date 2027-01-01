import { authedAxios, workspaceHeaders } from "@/lib/axios";
import { env } from "@/lib/env";
import type {
  HarnessQuotaBucket,
  HarnessQuotaGroup,
  HarnessQuotaSnapshot,
  LocalAgentTarget,
} from "@/lib/desktop-bridge-types";

export type { HarnessQuotaBucket, HarnessQuotaGroup, HarnessQuotaSnapshot };

export type QuotaTone = "healthy" | "warning" | "critical";

const CLIENT_CACHE_TTL_MS = 45_000;
const CLIENT_NEGATIVE_CACHE_TTL_MS = 10_000;

const clientQuotaCache = new Map<string, { snapshot: HarnessQuotaSnapshot; expiresAt: number }>();

export function isQuotaSupportedProvider(provider: string | null | undefined): boolean {
  return (
    provider === "antigravity_sub" ||
    provider === "openai_sub" ||
    provider === "anthropic_sub"
  );
}

export function getQuotaTone(remainingPercent: number): QuotaTone {
  if (remainingPercent <= 15) return "critical";
  if (remainingPercent <= 35) return "warning";
  return "healthy";
}

export function formatQuotaResetCountdown(
  resetAt: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!resetAt) return "";
  const targetMs = Date.parse(resetAt);
  if (!Number.isFinite(targetMs)) return "";
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return "";
  const totalMinutes = Math.floor(diffMs / 60_000);
  if (totalMinutes < 1) return "<1m";
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

/**
 * Pick the most relevant quota group for the currently selected model.
 * For Antigravity, matches `Gemini Models` vs `Claude and GPT models` using modelsHint / name keywords.
 */
export function pickQuotaGroupForModel(
  groups: readonly HarnessQuotaGroup[],
  currentModel: string,
  currentModelDisplayName?: string
): HarnessQuotaGroup | null {
  if (!groups || groups.length === 0) return null;
  if (groups.length === 1) return groups[0];

  const candidates = [currentModelDisplayName, currentModel]
    .map((s) =>
      String(s || "")
        .replace(/\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i, "")
        .trim()
        .toLowerCase()
    )
    .filter(Boolean);

  for (const group of groups) {
    const hint = String(group.modelsHint || "").toLowerCase();
    if (!hint) continue;
    for (const candidate of candidates) {
      if (hint.includes(candidate)) return group;
    }
  }

  const combined = candidates.join(" ");
  const isClaudeOrGpt = /\b(claude|opus|sonnet|haiku|gpt|o1|o3|o4|codex)\b/i.test(combined);
  if (isClaudeOrGpt) {
    const thirdParty = groups.find((g) => /claude|gpt|3p|openai/i.test(g.name));
    if (thirdParty) return thirdParty;
  }

  const isGeminiOrOrchestrator = /\b(gemini|orchestrator|neon|carbon|helium|hydrogen)\b/i.test(combined);
  if (isGeminiOrOrchestrator) {
    const gemini = groups.find((g) => /gemini/i.test(g.name));
    if (gemini) return gemini;
  }

  return groups[0];
}

export function clearHarnessQuotaCache(): void {
  clientQuotaCache.clear();
}

export function getCloudRuntimeScope(): string {
  try {
    const headers = workspaceHeaders();
    return headers["X-VM-ID"] || headers["X-Neuron-Runtime"] || "default";
  } catch {
    return "default";
  }
}

export async function fetchHarnessQuota(params: {
  provider: string;
  workspaceUuid?: string | null;
  localTarget?: LocalAgentTarget | null;
  runtimeScope?: string | null;
  forceRefresh?: boolean;
}): Promise<HarnessQuotaSnapshot | null> {
  const { provider, workspaceUuid, localTarget, runtimeScope, forceRefresh = false } = params;
  if (!isQuotaSupportedProvider(provider)) return null;

  const cloudScope = runtimeScope || getCloudRuntimeScope();
  const targetScope = localTarget
    ? localTarget.kind === "docker"
      ? `docker:${localTarget.containerName || ""}`
      : `local:${localTarget.folderPath || ""}`
    : `cloud:${workspaceUuid || ""}:${cloudScope}`;
  const cacheKey = `${provider}::${targetScope}`;

  if (!forceRefresh) {
    const cached = clientQuotaCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.snapshot;
    }
  }

  let snapshot: HarnessQuotaSnapshot | null = null;
  const desktopBridge = typeof window !== "undefined" ? window.nrDesktop : undefined;

  try {
    if (localTarget && desktopBridge?.localAgent?.getQuota) {
      snapshot = await desktopBridge.localAgent.getQuota(provider, localTarget, { forceRefresh });
    } else if (workspaceUuid) {
      const res = await authedAxios.get<HarnessQuotaSnapshot>(
        `${env.API_URL}/sandbox/workspaces/${encodeURIComponent(workspaceUuid)}/provider-keys/usage/`,
        {
          params: {
            provider,
            ...(forceRefresh ? { refresh: "1" } : {}),
          },
          timeout: 12_000,
        }
      );
      snapshot = res.data || null;
    }
  } catch {
    snapshot = null;
  }

  if (snapshot) {
    clientQuotaCache.set(cacheKey, {
      snapshot,
      expiresAt: Date.now() + (snapshot.ok ? CLIENT_CACHE_TTL_MS : CLIENT_NEGATIVE_CACHE_TTL_MS),
    });
  }
  return snapshot;
}
