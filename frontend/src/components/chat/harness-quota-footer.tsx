"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuChevronDown,
  LuChevronRight,
  LuChevronUp,
  LuGauge,
  LuLoader as LuLoader2,
  LuRefreshCw,
} from "react-icons/lu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import useWorkspacesStore from "@/stores/workspaces";
import type { LocalAgentTarget } from "@/lib/desktop-bridge-types";
import {
  fetchHarnessQuota,
  formatQuotaResetCountdown,
  getCloudRuntimeScope,
  getQuotaTone,
  isQuotaSupportedProvider,
  pickQuotaGroupForModel,
  type HarnessQuotaGroup,
  type HarnessQuotaSnapshot,
  type QuotaTone,
} from "@/lib/harness-quota";

interface HarnessQuotaFooterProps {
  provider: string;
  currentModel: string;
  currentModelDisplayName?: string;
  localTarget?: LocalAgentTarget | null;
  open: boolean;
  onOpenViewUsage: () => void;
}

const TONE_BAR: Record<QuotaTone, string> = {
  healthy: "bg-emerald-500",
  warning: "bg-amber-500",
  critical: "bg-rose-500",
};

const TONE_TEXT: Record<QuotaTone, string> = {
  healthy: "text-emerald-600 dark:text-emerald-400",
  warning: "text-amber-600 dark:text-amber-400",
  critical: "text-rose-600 dark:text-rose-400",
};

function QuotaGroupRows({
  group,
  showGroupTitle,
  resetsPrefix,
}: {
  group: HarnessQuotaGroup;
  showGroupTitle: boolean;
  resetsPrefix: string;
}) {
  return (
    <div className="space-y-1.5">
      {showGroupTitle && (
        <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
          {group.name}
        </div>
      )}
      <div className="space-y-1.5">
        {group.buckets.map((bucket) => {
          const tone = getQuotaTone(bucket.remainingPercent);
          const countdown = formatQuotaResetCountdown(bucket.resetAt);
          return (
            <div key={bucket.id} className="space-y-1" title={bucket.description || undefined}>
              <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <span className="font-medium text-foreground/90">{bucket.label}</span>
                  {countdown && (
                    <span className="font-mono text-[10px] text-muted-foreground/75">
                      {resetsPrefix} {countdown}
                    </span>
                  )}
                </span>
                <span className={cn("font-mono text-[11px] font-semibold tabular-nums", TONE_TEXT[tone])}>
                  {bucket.remainingPercent}%
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted/80">
                <div
                  className={cn("h-full rounded-full transition-all duration-300", TONE_BAR[tone])}
                  style={{ width: `${Math.max(2, bucket.remainingPercent)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const HarnessQuotaFooter: React.FC<HarnessQuotaFooterProps> = ({
  provider,
  currentModel,
  currentModelDisplayName,
  localTarget,
  open,
  onOpenViewUsage,
}) => {
  const { t } = useTranslation("chat");
  const currentWorkspaceUuid = useWorkspacesStore((s) => s.currentWorkspaceUuid);
  const supported = isQuotaSupportedProvider(provider);

  const [snapshot, setSnapshot] = useState<HarnessQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const runtimeScope = !localTarget ? getCloudRuntimeScope() : "";
  const localScopeKey = localTarget
    ? `${localTarget.kind}:${localTarget.containerName || localTarget.folderPath || ""}`
    : `cloud:${currentWorkspaceUuid || ""}:${runtimeScope}`;

  const loadQuota = useCallback(
    async (forceRefresh = false) => {
      if (!supported) {
        setSnapshot(null);
        return;
      }
      setLoading(true);
      try {
        const result = await fetchHarnessQuota({
          provider,
          workspaceUuid: currentWorkspaceUuid,
          localTarget,
          runtimeScope,
          forceRefresh,
        });
        setSnapshot(result);
      } finally {
        setLoading(false);
      }
    },
    [supported, provider, currentWorkspaceUuid, localTarget, runtimeScope]
  );

  // Clear stale quota immediately when switching harness, workspace, or target machine.
  useEffect(() => {
    setSnapshot(null);
    setExpanded(false);
  }, [provider, localScopeKey]);

  useEffect(() => {
    setExpanded(false);
    if (!supported) {
      setSnapshot(null);
      return;
    }
    if (!open) return;
    let active = true;
    setLoading(true);
    void fetchHarnessQuota({
      provider,
      workspaceUuid: currentWorkspaceUuid,
      localTarget,
      runtimeScope,
      forceRefresh: false,
    })
      .then((res) => {
        if (active) setSnapshot(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, supported, provider, currentWorkspaceUuid, localTarget, runtimeScope]);

  const primaryGroup = useMemo(
    () =>
      snapshot?.ok
        ? pickQuotaGroupForModel(snapshot.groups, currentModel, currentModelDisplayName)
        : null,
    [snapshot, currentModel, currentModelDisplayName]
  );

  const hasQuota = Boolean(snapshot?.ok && primaryGroup && snapshot.groups.length > 0);
  const hasMultipleGroups = Boolean(snapshot?.ok && snapshot.groups.length > 1);

  if (!supported || (!loading && !hasQuota)) {
    return (
      <DropdownMenuItem
        onClick={onOpenViewUsage}
        className="flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm text-muted-foreground hover:text-foreground hover:bg-accent/60 cursor-pointer transition-colors outline-none"
      >
        <LuGauge className="h-4 w-4 text-muted-foreground shrink-0" />
        <span className="font-medium text-sm flex-1 text-foreground">{t("composer.viewUsage")}</span>
        <LuChevronRight className="h-4 w-4 text-muted-foreground/70 shrink-0 ml-auto" />
      </DropdownMenuItem>
    );
  }

  if (loading && !hasQuota) {
    return (
      <div
        className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground select-none"
        onClick={(e) => e.stopPropagation()}
      >
        <LuLoader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-muted-foreground/80" />
        <span>{t("composer.quota.loading", { defaultValue: "Checking subscription quota..." })}</span>
      </div>
    );
  }

  const visibleGroups =
    expanded && snapshot?.groups
      ? snapshot.groups
      : primaryGroup
        ? [primaryGroup]
        : [];
  const resetsPrefix = t("composer.quota.resetsIn", { defaultValue: "resets" });

  return (
    <div
      className="px-3 py-2 space-y-2 rounded-xl select-none"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={hasMultipleGroups ? expanded : undefined}
          onClick={() => {
            if (hasMultipleGroups) setExpanded((v) => !v);
          }}
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-left text-xs font-medium text-foreground/90",
            hasMultipleGroups && "hover:text-foreground cursor-pointer"
          )}
        >
          <LuGauge className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">
            {expanded
              ? t("composer.quota.allLimits", { defaultValue: "Subscription Quota" })
              : primaryGroup?.name || t("composer.quota.title", { defaultValue: "Remaining Quota" })}
          </span>
          {hasMultipleGroups && (
            <span className="text-muted-foreground/70 shrink-0">
              {expanded ? <LuChevronUp className="h-3 w-3" /> : <LuChevronDown className="h-3 w-3" />}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => void loadQuota(true)}
          disabled={loading}
          aria-label={t("composer.quota.refresh", { defaultValue: "Refresh quota" })}
          title={t("composer.quota.refresh", { defaultValue: "Refresh quota" })}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-50"
        >
          <LuRefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
        </button>
      </div>

      <div className="space-y-2.5">
        {visibleGroups.map((group) => (
          <QuotaGroupRows
            key={group.name}
            group={group}
            showGroupTitle={expanded && visibleGroups.length > 1}
            resetsPrefix={resetsPrefix}
          />
        ))}
      </div>
    </div>
  );
};

export default HarnessQuotaFooter;
