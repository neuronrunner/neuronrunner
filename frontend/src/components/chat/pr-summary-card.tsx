"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInRouterContext, useNavigate } from "react-router-dom";
import {
  LuArrowUpRight,
  LuChevronDown,
  LuCircleCheck,
  LuCircleMinus,
  LuCircleX,
  LuFileCode,
  LuGitCommitHorizontal,
  LuGitPullRequest,
  LuLoaderCircle,
  LuRefreshCw,
  LuTriangleAlert,
} from "react-icons/lu";
import { Skeleton } from "@/components/ui/skeleton";
import { BranchComparison, PullStatus } from "@/components/git/repository-ui";
import {
  repositoryRequest,
  type PullRequestCheck,
  type PullRequestChecksResponse,
  type PullRequestDetailData,
  type PullRequestDetailResponse,
} from "@/lib/repository-api";
import {
  extractPrSummarySnippet,
  summarizePullRequestChecks,
  type ParsedPullRequestLink,
} from "@/lib/pr-links";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { cn } from "@/lib/utils";

interface CachedPrSummary {
  pull: PullRequestDetailData | null;
  checks: PullRequestCheck[];
  repository: string | null;
}

interface CacheEntry {
  data: CachedPrSummary;
  fetchedAt: number;
  failed?: boolean;
}

const SETTLED_TTL_MS = 30_000;
const PENDING_TTL_MS = 10_000;
const NEGATIVE_TTL_MS = 15_000;
const POLL_INTERVAL_MS = 15_000;
const INITIAL_DEBOUNCE_MS = 250;
const MAX_INLINE_PILLS = 6;
const MAX_CACHE_ENTRIES = 100;

const summaryCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, Promise<CachedPrSummary>>();

function writeSummaryCache(key: string, entry: CacheEntry): void {
  if (summaryCache.has(key)) {
    summaryCache.delete(key);
  } else if (summaryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = summaryCache.keys().next().value;
    if (oldestKey !== undefined) summaryCache.delete(oldestKey);
  }
  summaryCache.set(key, entry);
}

function getCacheTtl(entry: CacheEntry): number {
  if (entry.failed) return NEGATIVE_TTL_MS;
  return summarizePullRequestChecks(entry.data.checks).overall === "pending"
    ? PENDING_TTL_MS
    : SETTLED_TTL_MS;
}

const FAILED_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
  "stale",
]);

function checkVisualState(check: PullRequestCheck): "pending" | "success" | "failure" | "neutral" {
  const status = String(check.status || "").toLowerCase();
  const conclusion = String(check.conclusion || "").toLowerCase();
  if (status && status !== "completed") return "pending";
  if (conclusion === "success") return "success";
  if (FAILED_CONCLUSIONS.has(conclusion)) return "failure";
  return "neutral";
}

function CheckStateIcon({ state, className }: { state: "pending" | "success" | "failure" | "neutral"; className?: string }) {
  if (state === "pending") {
    return <LuLoaderCircle aria-hidden className={cn("h-3.5 w-3.5 shrink-0 animate-spin text-amber-600 dark:text-amber-400", className)} />;
  }
  if (state === "success") {
    return <LuCircleCheck aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400", className)} />;
  }
  if (state === "failure") {
    return <LuCircleX aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400", className)} />;
  }
  return <LuCircleMinus aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", className)} />;
}

async function fetchPrSummary(
  cacheKey: string,
  sandboxUuid: string,
  prNumber: number,
  params: Record<string, string>,
  force = false,
): Promise<CachedPrSummary> {
  if (!force) {
    const cached = summaryCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < getCacheTtl(cached)) {
      if (cached.failed) {
        throw new Error("Cached PR lookup failure");
      }
      return cached.data;
    }
  }

  // Always coalesce with any already-running request so polling cannot overlap on slow networks
  const existing = inflightRequests.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<CachedPrSummary> => {
    try {
      const detailRes = await repositoryRequest<PullRequestDetailResponse>(
        sandboxUuid,
        `github/pull-requests/${prNumber}`,
        params,
      );
      const pull = detailRes?.pull_request ?? null;
      let checks: PullRequestCheck[] = [];
      if (pull) {
        try {
          const checksParams: Record<string, string> = { ...params };
          if (pull.head_sha) checksParams.ref = pull.head_sha;
          const checksRes = await repositoryRequest<PullRequestChecksResponse>(
            sandboxUuid,
            `github/pull-requests/${prNumber}/checks`,
            checksParams,
          );
          checks = Array.isArray(checksRes?.checks) ? checksRes.checks : [];
        } catch {
          checks = [];
        }
      }
      const data: CachedPrSummary = {
        pull,
        checks,
        repository: detailRes?.repository ?? null,
      };
      writeSummaryCache(cacheKey, { data, fetchedAt: Date.now(), failed: !pull });
      return data;
    } catch (err) {
      writeSummaryCache(cacheKey, {
        data: { pull: null, checks: [], repository: null },
        fetchedAt: Date.now(),
        failed: true,
      });
      throw err;
    }
  })().finally(() => {
    inflightRequests.delete(cacheKey);
  });

  inflightRequests.set(cacheKey, task);
  return task;
}

function RouterPrNavigationLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <a
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
          return;
        }
        event.preventDefault();
        navigate(href);
      }}
      className={className}
    >
      {children}
    </a>
  );
}

function PrNavigationLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <RouterPrNavigationLink href={href} className={className}>
        {children}
      </RouterPrNavigationLink>
    );
  }
  return (
    <a href={href} className={className}>
      {children}
    </a>
  );
}

export interface PullRequestSummaryCardProps {
  prNumber: number;
  repo?: string;
  internalPath: string;
  className?: string;
}

export const PullRequestSummaryCard = memo(function PullRequestSummaryCard({
  prNumber,
  repo,
  internalPath,
  className,
}: PullRequestSummaryCardProps) {
  const { t } = useTranslation("git");
  const workspaceSandboxUuid = useSandboxProjectsStore((state) => state.workspaceSandbox?.uuid);
  const currentSandbox = useSandboxProjectsStore((state) => state.currentSandbox);
  const firstSandboxUuid = useSandboxProjectsStore((state) => state.sandboxes[0]?.uuid);

  const sandboxUuid = workspaceSandboxUuid || currentSandbox?.uuid || firstSandboxUuid || "";
  const repoParam = (repo || "").trim();
  const pathParam = !repoParam ? (currentSandbox?.filesystem_path || "").trim() : "";
  const cacheKey = `${sandboxUuid}:${repoParam || pathParam}:${prNumber}`;

  const [data, setData] = useState<CachedPrSummary | null>(() => {
    const cached = summaryCache.get(cacheKey);
    return cached && !cached.failed ? cached.data : null;
  });
  const [loading, setLoading] = useState<boolean>(() => {
    const cached = summaryCache.get(cacheKey);
    return !cached || Date.now() - cached.fetchedAt >= getCacheTtl(cached);
  });
  const [refreshing, setRefreshing] = useState(false);
  const [unavailable, setUnavailable] = useState(() => Boolean(summaryCache.get(cacheKey)?.failed));
  const [checksExpanded, setChecksExpanded] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (force = false) => {
      if (!sandboxUuid || (!repoParam && !pathParam)) {
        if (mountedRef.current) {
          setLoading(false);
          setUnavailable(true);
        }
        return;
      }
      const params: Record<string, string> = repoParam ? { repo: repoParam } : { path: pathParam };
      if (force) setRefreshing(true);
      try {
        const result = await fetchPrSummary(cacheKey, sandboxUuid, prNumber, params, force);
        if (!mountedRef.current) return;
        setData(result);
        setUnavailable(!result.pull);
      } catch {
        if (!mountedRef.current) return;
        const existing = summaryCache.get(cacheKey);
        if (!existing || existing.failed) setUnavailable(true);
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [sandboxUuid, repoParam, pathParam, cacheKey, prNumber],
  );

  // Debounce initial load so streaming markdown never triggers premature requests
  useEffect(() => {
    const cached = summaryCache.get(cacheKey);
    if (cached) {
      setData(cached.failed ? null : cached.data);
      setLoading(false);
      setUnavailable(Boolean(cached.failed || !cached.data.pull));
      if (Date.now() - cached.fetchedAt < getCacheTtl(cached)) return;
    } else {
      setData(null);
      setUnavailable(false);
      setLoading(true);
    }
    const timer = window.setTimeout(() => {
      void load(false);
    }, INITIAL_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [cacheKey, load]);

  const checksSummary = useMemo(
    () => summarizePullRequestChecks(data?.checks || []),
    [data?.checks],
  );

  // Auto-poll every 15s while CI/CD checks are actively running
  useEffect(() => {
    if (checksSummary.overall !== "pending") return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void load(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [checksSummary.overall, load]);

  const pull = data?.pull ?? null;
  const checks = data?.checks ?? [];
  const displayRepo = pull ? (data?.repository || repoParam) : repoParam;
  const repoShort = displayRepo ? displayRepo.split("/")[1] || displayRepo : "";
  const summaryText = useMemo(() => extractPrSummarySnippet(pull?.body), [pull?.body]);

  const checksStatusLabel = useMemo(() => {
    if (checksSummary.overall === "failure") {
      return t("pullRequests.summaryCard.checksFailed", {
        failed: checksSummary.failed,
        total: checksSummary.total,
      });
    }
    if (checksSummary.overall === "pending") {
      return checksSummary.passed > 0
        ? t("pullRequests.summaryCard.checksPassedAndRunning", {
            passed: checksSummary.passed,
            pending: checksSummary.pending,
          })
        : t("pullRequests.summaryCard.checksRunning", {
            pending: checksSummary.pending,
            total: checksSummary.total,
          });
    }
    if (checksSummary.overall === "success") {
      return t("pullRequests.summaryCard.checksPassed", {
        passed: checksSummary.passed,
        total: checksSummary.total,
      });
    }
    return t("pullRequests.summaryCard.checksNeutral", { total: checksSummary.total });
  }, [checksSummary, t]);

  const shellClass = cn(
    "block w-full rounded-xl border border-border/80 bg-card/90 text-left shadow-xs transition-colors hover:border-border",
    className,
  );

  // Compact fallback card when GitHub or sandbox is unavailable
  if (!loading && (unavailable || !pull)) {
    return (
      <article className={cn(shellClass, "px-3.5 py-2.5")}>
        <div className="flex items-center gap-2.5">
          <LuGitPullRequest aria-hidden className="h-4 w-4 shrink-0 text-primary" />
          <PrNavigationLink
            href={internalPath}
            className="min-w-0 flex-1 truncate text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
          >
            {repoShort ? `${repoShort} #${prNumber}` : `PR #${prNumber}`}
          </PrNavigationLink>
          {displayRepo && (
            <span className="hidden shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline">
              {displayRepo}
            </span>
          )}
          <PrNavigationLink
            href={internalPath}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{t("pullRequests.summaryCard.openPr")}</span>
            <LuArrowUpRight aria-hidden className="h-3.5 w-3.5" />
          </PrNavigationLink>
        </div>
      </article>
    );
  }

  return (
    <article className={cn(shellClass, "overflow-hidden")}>
      {/* Header */}
      <div className="flex items-start gap-2.5 px-3.5 pt-3 pb-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {pull ? (
              <PullStatus state={pull.state} />
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                <LuGitPullRequest aria-hidden className="h-3.5 w-3.5" />
                #{prNumber}
              </span>
            )}
            {displayRepo && (
              <span className="rounded-md bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {displayRepo}
              </span>
            )}
            {pull && (
              <span className="font-mono text-xs text-muted-foreground">#{pull.number}</span>
            )}
            {pull?.mergeable === false && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">
                <LuTriangleAlert aria-hidden className="h-3 w-3" />
                {t("pullRequests.summaryCard.conflicts")}
              </span>
            )}
          </div>

          {pull ? (
            <h4 className="truncate text-sm font-semibold text-foreground">
              <PrNavigationLink
                href={internalPath}
                className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {pull.title}
              </PrNavigationLink>
            </h4>
          ) : (
            <Skeleton className="h-4 w-3/5" />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={t("pullRequests.summaryCard.refresh")}
            title={t("pullRequests.summaryCard.refresh")}
            onClick={() => void load(true)}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <LuRefreshCw aria-hidden className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
          </button>
          <PrNavigationLink
            href={internalPath}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{t("pullRequests.summaryCard.openPr")}</span>
            <LuArrowUpRight aria-hidden className="h-3.5 w-3.5" />
          </PrNavigationLink>
        </div>
      </div>

      {/* Meta / diff stats / body summary */}
      <div className="space-y-2 px-3.5 pb-3">
        {pull ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
              <BranchComparison head={pull.head} base={pull.base} />
              {(pull.changed_files !== undefined || pull.additions !== undefined || pull.deletions !== undefined) && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                  {pull.changed_files !== undefined && (
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <LuFileCode aria-hidden className="h-3 w-3 opacity-70" />
                      {t("pullRequests.summaryCard.filesChanged", { count: pull.changed_files })}
                    </span>
                  )}
                  {pull.additions !== undefined && (
                    <span className="text-emerald-600 dark:text-emerald-400">+{pull.additions}</span>
                  )}
                  {pull.deletions !== undefined && (
                    <span className="text-rose-600 dark:text-rose-400">-{pull.deletions}</span>
                  )}
                </span>
              )}
              {pull.commits_count !== undefined && pull.commits_count > 0 && (
                <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                  <LuGitCommitHorizontal aria-hidden className="h-3 w-3 opacity-70" />
                  {t("pullRequests.summaryCard.commits", { count: pull.commits_count })}
                </span>
              )}
            </div>
            {summaryText && (
              <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                {summaryText}
              </p>
            )}
          </>
        ) : (
          <div className="space-y-1.5">
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        )}
      </div>

      {/* CI/CD Checks panel — only shown when the repo actually has checks/statuses */}
      {checks.length > 0 && (
        <div
          className={cn(
            "border-t px-3.5 py-2.5",
            checksSummary.overall === "failure"
              ? "border-rose-500/20 bg-rose-500/5"
              : checksSummary.overall === "pending"
                ? "border-amber-500/20 bg-amber-500/5"
                : checksSummary.overall === "success"
                  ? "border-emerald-500/20 bg-emerald-500/5"
                  : "border-border/70 bg-muted/30",
          )}
        >
          <button
            type="button"
            aria-expanded={checksExpanded}
            onClick={() => setChecksExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="inline-flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
              <CheckStateIcon state={checksSummary.overall === "none" ? "neutral" : checksSummary.overall} />
              <span className="truncate">{checksStatusLabel}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
              <span>
                {checksExpanded
                  ? t("pullRequests.summaryCard.hideChecks")
                  : t("pullRequests.summaryCard.showAllChecks")}
              </span>
              <LuChevronDown
                aria-hidden
                className={cn("h-3.5 w-3.5 transition-transform", checksExpanded && "rotate-180")}
              />
            </span>
          </button>

          {!checksExpanded ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {checks.slice(0, MAX_INLINE_PILLS).map((check, idx) => {
                const state = checkVisualState(check);
                return (
                  <span
                    key={check.id ?? `${check.name}-${idx}`}
                    title={check.summary || check.name}
                    className={cn(
                      "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                      state === "failure"
                        ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                        : state === "pending"
                          ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                          : state === "success"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : "border-border bg-background text-muted-foreground",
                    )}
                  >
                    <CheckStateIcon state={state} className="h-3 w-3" />
                    <span className="truncate">{check.name}</span>
                  </span>
                );
              })}
              {checks.length > MAX_INLINE_PILLS && (
                <span className="inline-flex items-center rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  +{checks.length - MAX_INLINE_PILLS}
                </span>
              )}
            </div>
          ) : (
            <div className="mt-2 divide-y divide-border/60 rounded-lg border border-border/70 bg-background/80">
              {checks.map((check, idx) => {
                const state = checkVisualState(check);
                return (
                  <div
                    key={check.id ?? `${check.name}-${idx}`}
                    className="flex items-start justify-between gap-2 px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <CheckStateIcon state={state} className="mt-0.5" />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-foreground">{check.name}</p>
                        {check.summary && (
                          <p className="line-clamp-1 text-[11px] text-muted-foreground">
                            {check.summary}
                          </p>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] uppercase text-muted-foreground">
                      {state === "pending"
                        ? check.status || "running"
                        : check.conclusion || check.status || "done"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </article>
  );
});

export const PullRequestSummaryList = memo(function PullRequestSummaryList({
  links,
  className,
}: {
  links: ParsedPullRequestLink[];
  className?: string;
}) {
  if (!links.length) return null;
  return (
    <div className={cn("my-3 space-y-2.5", className)}>
      {links.map((link) => (
        <PullRequestSummaryCard
          key={`${link.repo || ""}:${link.prNumber}`}
          prNumber={link.prNumber}
          repo={link.repo}
          internalPath={link.internalPath}
        />
      ))}
    </div>
  );
});
