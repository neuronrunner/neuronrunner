"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { env } from "@/lib/env";
import { authedAxios } from "@/lib/axios";
import useChatStore from "@/stores/chat";
import useModelStore from "@/stores/search-models";
import useRecentModelsStore from "@/stores/recent-models";
import { DEFAULT_PLATFORM_MODELS } from "@/lib/default-models";
import { extractModelKey } from "@/lib/reasoning";
import {
  type ContextBreakdownKey,
  type ConversationContextResponse,
  applyLocalUsage,
  estimateLocalContextUsage,
  formatCompactTokens,
  formatContextPercent,
  mergeDraftIntoContext,
} from "@/lib/context-usage";

interface ContextUsageIndicatorProps {
  currentModel: string;
  draftMessage?: string;
  stagedFiles?: File[];
  loading?: boolean;
  className?: string;
}

const CATEGORY_COLORS: Record<ContextBreakdownKey, { dot: string; bar: string }> = {
  system: { dot: "bg-violet-500", bar: "bg-violet-500" },
  tools: { dot: "bg-cyan-500", bar: "bg-cyan-500" },
  user_messages: { dot: "bg-sky-500", bar: "bg-sky-500" },
  assistant_messages: { dot: "bg-emerald-500", bar: "bg-emerald-500" },
  tool_activity: { dot: "bg-amber-500", bar: "bg-amber-500" },
  attachments: { dot: "bg-pink-500", bar: "bg-pink-500" },
  session_overhead: { dot: "bg-slate-400 dark:bg-slate-500", bar: "bg-slate-400 dark:bg-slate-500" },
  draft: { dot: "bg-indigo-500", bar: "bg-indigo-500" },
};

const ALWAYS_SHOWN_KEYS = new Set<ContextBreakdownKey>([
  "system",
  "user_messages",
  "assistant_messages",
  "tool_activity",
]);

const RING_RADIUS = 8.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const ContextUsageIndicator: React.FC<ContextUsageIndicatorProps> = ({
  currentModel,
  draftMessage = "",
  stagedFiles = [],
  loading = false,
  className,
}) => {
  const { t } = useTranslation("chat");
  const conversationId = useChatStore((s) => s.conversationId);
  const messages = useChatStore((s) => s.messages);
  const systemPrompt = useChatStore((s) => s.systemPrompt);
  const searchModels = useModelStore((s) => s.models);
  const recentModels = useRecentModelsStore((s) => s.recentModels);

  const [open, setOpen] = useState(false);
  const [serverData, setServerData] = useState<ConversationContextResponse | null>(null);
  const [isFetching, setIsFetching] = useState(false);

  const resolvedModel = useMemo(() => {
    const key = extractModelKey(currentModel).toLowerCase();
    const match =
      searchModels.find((m) => m.name === currentModel || extractModelKey(m.name).toLowerCase() === key) ||
      (recentModels as any[]).find(
        (m) => m?.name === currentModel || extractModelKey(m?.name).toLowerCase() === key
      ) ||
      DEFAULT_PLATFORM_MODELS.find(
        (m) => m.name === currentModel || extractModelKey(m.name).toLowerCase() === key
      );
    return {
      name: currentModel,
      displayName: match?.display_name || currentModel,
      provider: match?.provider_name || "",
      isByos: Boolean(match?.is_byos),
      contextLength: match?.context_length ?? null,
    };
  }, [currentModel, searchModels, recentModels]);

  const fetchContextUsage = useCallback(
    async (signal?: AbortSignal) => {
      if (!conversationId) {
        setServerData(null);
        return;
      }
      const hasToken =
        typeof window !== "undefined" &&
        Boolean(localStorage.getItem("token") || sessionStorage.getItem("token"));
      if (!hasToken) return;

      setIsFetching(true);
      try {
        const params: Record<string, string | number> = {};
        if (currentModel) params.model = currentModel;
        if (systemPrompt) params.system_prompt_chars = systemPrompt.length;
        const url = `${env.API_URL}/conversations/${conversationId}/context/`;
        const res = await authedAxios.get<ConversationContextResponse>(url, {
          params,
          signal,
        });
        const data = res.data;
        if (!signal?.aborted && data && typeof data.context_limit === "number") {
          setServerData(data);
        }
      } catch {
        // Keep local fallback estimate silently on abort or transient network error.
      } finally {
        if (!signal?.aborted) {
          setIsFetching(false);
        }
      }
    },
    [conversationId, currentModel, systemPrompt]
  );

  // Refresh when conversation, model, message count, or loading state settles (skip mid-stream churn)
  useEffect(() => {
    if (!conversationId) {
      setServerData(null);
      return;
    }
    if (loading) return;
    const controller = new AbortController();
    void fetchContextUsage(controller.signal);
    return () => controller.abort();
  }, [conversationId, currentModel, messages.length, loading, fetchContextUsage]);

  // Refresh on popover open to ensure fresh breakdown
  useEffect(() => {
    if (!open || !conversationId) return;
    const controller = new AbortController();
    void fetchContextUsage(controller.signal);
    return () => controller.abort();
  }, [open, conversationId, fetchContextUsage]);

  const localFallback = useMemo(
    () =>
      estimateLocalContextUsage({
        conversationId,
        modelName: resolvedModel.name,
        modelDisplayName: resolvedModel.displayName,
        provider: resolvedModel.provider,
        isByos: resolvedModel.isByos,
        contextLength: resolvedModel.contextLength,
        systemPrompt,
        messages,
      }),
    [conversationId, resolvedModel, systemPrompt, messages]
  );

  const activeBase = useMemo(() => {
    const serverModelKey = extractModelKey(serverData?.model?.name).toLowerCase();
    const currentModelKey = extractModelKey(currentModel).toLowerCase();
    const last = messages[messages.length - 1];
    if (last?.localContext) {
      return extractModelKey(last.model).toLowerCase() === currentModelKey
        ? applyLocalUsage(localFallback, last.localContext) : localFallback;
    }
    const modelMatches =
      !currentModelKey || !serverModelKey || serverModelKey === currentModelKey;
    if (
      serverData &&
      serverData.conversation_id === conversationId &&
      modelMatches
    ) {
      return serverData;
    }
    return localFallback;
  }, [serverData, conversationId, currentModel, localFallback, messages]);

  const snapshot = useMemo(
    () => mergeDraftIntoContext(activeBase, draftMessage, stagedFiles),
    [activeBase, draftMessage, stagedFiles]
  );

  const remainingRatio = Math.max(0, Math.min(1, snapshot.remaining_percent / 100));
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - remainingRatio);

  const toneClasses = {
    healthy: {
      stroke: "text-emerald-500",
      badge: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/20",
      dot: "bg-emerald-500",
    },
    warning: {
      stroke: "text-amber-500",
      badge: "bg-amber-500/12 text-amber-600 dark:text-amber-400 border-amber-500/20",
      dot: "bg-amber-500",
    },
    critical: {
      stroke: "text-rose-500",
      badge: "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/20",
      dot: "bg-rose-500",
    },
  }[snapshot.ring_tone];

  const visibleBreakdown = useMemo(
    () =>
      snapshot.breakdown.filter(
        (item) => item.tokens > 0 || ALWAYS_SHOWN_KEYS.has(item.key)
      ),
    [snapshot.breakdown]
  );

  const remainingPctDisplay = formatContextPercent(snapshot.remaining_percent);
  const usedPctDisplay = formatContextPercent(snapshot.used_percent);

  const buttonTooltip = t("composer.context.tooltip", {
    remainingPercent: remainingPctDisplay,
    remainingTokens: formatCompactTokens(snapshot.remaining_tokens),
    limitTokens: formatCompactTokens(snapshot.context_limit),
  });

  const syncLabel = useMemo(() => {
    if (snapshot.compacted) return t("composer.context.compacted");
    if (!snapshot.model.is_byos) return null;
    if (snapshot.sync.mode === "resume") {
      return t("composer.context.syncResume");
    }
    if (snapshot.sync.mode === "delta") {
      return t("composer.context.syncDelta", { count: snapshot.sync.delta_turns });
    }
    return t("composer.context.syncFresh");
  }, [snapshot.compacted, snapshot.model.is_byos, snapshot.sync.mode, snapshot.sync.delta_turns, t]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={buttonTooltip}
          title={buttonTooltip}
          data-testid="context-usage-trigger"
          className={cn(
            "relative h-8 w-8 sm:h-8.5 sm:w-8.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors shrink-0",
            open && "bg-muted/70 text-foreground",
            className
          )}
        >
          <svg
            viewBox="0 0 24 24"
            className="h-[19px] w-[19px] -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              className="text-muted-foreground/25"
            />
            <circle
              cx="12"
              cy="12"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeDashoffset}
              className={cn("transition-[stroke-dashoffset,color] duration-300 ease-out", toneClasses.stroke)}
            />
          </svg>
        </Button>
      </PopoverTrigger>

      <PopoverContent
        side="top"
        align="end"
        sideOffset={10}
        className="w-80 p-3.5 rounded-2xl border border-border/80 bg-popover/95 backdrop-blur-md shadow-xl"
      >
        <div className="space-y-3">
          {/* Header */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-foreground tracking-tight">
                  {t("composer.context.title")}
                </span>
                {isFetching && (
                  <span className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50 animate-pulse" />
                )}
              </div>
              <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                {snapshot.model.display_name || currentModel}
              </p>
            </div>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums shrink-0",
                toneClasses.badge
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", toneClasses.dot)} />
              {t("composer.context.remainingBadge", { percent: remainingPctDisplay })}
            </span>
          </div>

          {/* Stacked visual bar */}
          <div className="space-y-1.5">
            <div className="h-2 w-full rounded-full bg-muted/80 overflow-hidden flex">
              {snapshot.breakdown
                .filter((item) => item.tokens > 0)
                .map((item) => {
                  const widthPct = Math.min(
                    100,
                    (item.tokens / snapshot.context_limit) * 100
                  );
                  if (widthPct <= 0) return null;
                  return (
                    <div
                      key={item.key}
                      style={{ width: `${Math.max(widthPct, 0.75)}%` }}
                      className={cn("h-full transition-all duration-300", CATEGORY_COLORS[item.key].bar)}
                      title={`${t(`composer.context.categories.${item.key}`)}: ${item.tokens.toLocaleString()} ${t("composer.context.tokensUnit")}`}
                    />
                  );
                })}
            </div>
            <div className="flex items-center justify-between text-[11px] tabular-nums text-muted-foreground">
              <span>
                {t("composer.context.usedSummary", {
                  used: formatCompactTokens(snapshot.used_tokens),
                  limit: formatCompactTokens(snapshot.context_limit),
                  percent: usedPctDisplay,
                })}
              </span>
              <span className="font-medium text-foreground">
                {t("composer.context.leftSummary", {
                  remaining: formatCompactTokens(snapshot.remaining_tokens),
                })}
              </span>
            </div>
          </div>

          {/* Token breakdown rows */}
          <div className="border-t border-border/60 pt-2.5 space-y-1.5">
            {visibleBreakdown.map((item) => {
              const pct =
                snapshot.context_limit > 0
                  ? (item.tokens / snapshot.context_limit) * 100
                  : 0;
              const pctText =
                item.tokens === 0
                  ? "0%"
                  : pct < 0.1
                    ? "<0.1%"
                    : `${pct.toFixed(1)}%`;
              const showCount =
                item.count > 0 &&
                (item.key === "user_messages" ||
                  item.key === "assistant_messages" ||
                  item.key === "tool_activity" ||
                  item.key === "tools" ||
                  item.key === "attachments");

              return (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full shrink-0",
                        CATEGORY_COLORS[item.key].dot
                      )}
                    />
                    <span className="text-foreground/90 truncate">
                      {t(`composer.context.categories.${item.key}`)}
                    </span>
                    {showCount && (
                      <span className="text-[10px] text-muted-foreground tabular-nums shrink-0">
                        ({item.count})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 tabular-nums shrink-0 font-mono">
                    <span className="text-[11px] text-foreground font-medium">
                      {item.tokens.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-muted-foreground w-10 text-right">
                      {pctText}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Footer metadata: cache + cross-agent sync status */}
          {(syncLabel || activeBase.breakdown.some(item => item.key === "session_overhead" && item.tokens > 0) || (snapshot.last_request_usage?.cached_input_tokens || 0) > 0 || snapshot.source === "estimated") && (
            <div className="border-t border-border/60 pt-2 flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-muted-foreground">
              <div className="flex items-center gap-1.5 flex-wrap">
                {syncLabel && (
                  <span className="inline-flex items-center rounded-md bg-muted/70 px-1.5 py-0.5 text-foreground/80 font-medium">
                    {syncLabel}
                  </span>
                )}
                {(snapshot.last_request_usage?.cached_input_tokens || 0) > 0 && (
                  <span className="inline-flex items-center rounded-md bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 tabular-nums font-medium">
                    {t("composer.context.cachedBadge", {
                      tokens: formatCompactTokens(snapshot.last_request_usage!.cached_input_tokens),
                    })}
                  </span>
                )}
              </div>
              <span className="ml-auto">
                {snapshot.source === "provider_usage"
                  ? t("composer.context.sourceActual")
                  : t("composer.context.sourceEstimated")}
              </span>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default ContextUsageIndicator;
