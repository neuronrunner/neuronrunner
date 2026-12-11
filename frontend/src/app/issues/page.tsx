"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  LuArrowRight,
  LuBot,
  LuCheck,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleDot,
  LuColumns3,
  LuDownload,
  LuGitPullRequest,
  LuList,
  LuLoaderCircle,
  LuMessageSquare,
  LuPlus,
  LuRefreshCw,
  LuSearch,
  LuX,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import { WorkspaceSidebarToggle } from "@/components/workspace-page-header";
import { PullSignals, RepositoryEmptyState, RepositoryLoading, RepositoryTimestamp } from "@/components/git/repository-ui";
import { RepositoryPicker } from "@/components/git/repository-picker";
import { CreateIssueDialog } from "@/components/issues/create-issue-dialog";
import { ImportIssuesDialog } from "@/components/issues/import-issues-dialog";
import { countChecklistItems, IssueDetail } from "@/components/issues/issue-detail";
import {
  IssueLabelChip,
  IssuePriorityMark,
  repositoryWebUrl,
  STATUS_STYLE,
} from "@/components/issues/issue-ui";
import { useLoadMoreOnScroll } from "@/hooks/use-load-more-on-scroll";
import {
  issuesError,
  listIssues,
  syncEnvironmentIssues,
  updateIssue,
  type Issue,
  type IssueCounts,
  type IssueStateFilter,
  type IssueStatus,
} from "@/lib/issues-api";
import { readListCache, writeListCache } from "@/lib/list-cache";
import { useCloseRightPanelOnMount } from "@/hooks/use-close-right-panel";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { useEnsureSandboxes } from "@/hooks/use-ensure-sandboxes";
import { usePullRequestStatuses } from "@/hooks/use-pull-request-statuses";
import { cn } from "@/lib/utils";

interface IssuesCache {
  issues: Issue[];
  hasNext: boolean;
}
const issuesCacheKey = (environmentId: string | null, filter: string, query: string, viewMode: string) =>
  environmentId ? `issues:${environmentId}:${viewMode}:${filter}:${query}` : null;
const countsCacheKey = (environmentId: string | null) =>
  environmentId ? `issues-counts:${environmentId}` : null;

const PAGE_SIZE = 50;
const BOARD_PAGE_SIZE = 100;
const SEARCH_DEBOUNCE_MS = 250;
const BOARD_COLUMNS: IssueStatus[] = ["todo", "in_progress", "in_review", "done", "cancelled"];
/** Closed columns grow forever; show the most recent few until expanded. */
const BOARD_CLOSED_PREVIEW = 8;

export default function IssuesPage() {
  const { t } = useTranslation("git");
  useCloseRightPanelOnMount();
  const sandboxes = useSandboxProjectsStore((state) => state.sandboxes);
  const currentSandbox = useSandboxProjectsStore((state) => state.currentSandbox);
  const sandboxesReady = useEnsureSandboxes();
  const workspaceSandboxUuid = useSandboxProjectsStore((state) => state.workspaceSandbox?.uuid);

  const [searchParams, setSearchParams] = useSearchParams();
  const filter: IssueStateFilter = searchParams.get("state") === "closed" ? "closed" : "open";
  const viewMode: "list" | "board" = searchParams.get("view") === "board" ? "board" : "list";
  const parsedIssue = Number.parseInt(searchParams.get("issue") || "", 10);
  const selectedNumber = Number.isFinite(parsedIssue) && parsedIssue > 0 ? parsedIssue : null;
  const urlEnvironment = searchParams.get("env");

  const environments = useMemo(
    () => sandboxes.filter((sandbox) => sandbox.filesystem_path !== "/workspace"),
    [sandboxes]
  );
  const environment = useMemo(
    () =>
      environments.find((item) => item.uuid === urlEnvironment) ||
      environments.find((item) => item.uuid === currentSandbox?.uuid) ||
      environments[0] ||
      null,
    [environments, urlEnvironment, currentSandbox?.uuid]
  );
  const environmentId = environment?.uuid ?? null;

  const initialKey = issuesCacheKey(environmentId, filter, "", viewMode);
  const initialCache = readListCache<IssuesCache>(initialKey);
  const [issues, setIssues] = useState<Issue[]>(initialCache?.issues ?? []);
  const [hasNext, setHasNext] = useState(initialCache?.hasNext ?? false);
  const [counts, setCounts] = useState<IssueCounts | null>(
    readListCache<IssueCounts>(countsCacheKey(environmentId)) ?? null
  );
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [quickFilter, setQuickFilter] = useState<"all" | "agent" | "urgent">("all");
  const [dataLoaded, setDataLoaded] = useState(Boolean(initialCache));
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [syncingRepo, setSyncingRepo] = useState(false);
  const [draggingNumber, setDraggingNumber] = useState<number | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<IssueStatus | null>(null);
  const [expandedColumns, setExpandedColumns] = useState<Partial<Record<IssueStatus, boolean>>>({});

  const loadMoreRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const viewKeyRef = useRef<string | null>(initialKey);
  const generationRef = useRef(0);
  const loadMoreInFlight = useRef(false);

  const updateParams = useCallback(
    (mutate: (params: URLSearchParams) => void, replace = false) => {
      const next = new URLSearchParams(searchParams);
      mutate(next);
      setSearchParams(next, { replace });
    },
    [searchParams, setSearchParams]
  );

  const selectIssue = (number: number | null) =>
    updateParams((params) => {
      if (number) params.set("issue", String(number));
      else params.delete("issue");
    });

  const changeFilter = (next: IssueStateFilter) => {
    setQuery("");
    updateParams((params) => {
      params.set("state", next);
      params.delete("issue");
    });
  };

  const changeViewMode = (next: "list" | "board") => {
    updateParams((params) => {
      if (next === "board") params.set("view", "board");
      else params.delete("view");
    });
  };

  const changeEnvironment = (uuid: string) => {
    setQuery("");
    updateParams((params) => {
      params.set("env", uuid);
      params.delete("issue");
    });
  };

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!environmentId) {
      viewKeyRef.current = null;
      setIssues([]);
      setDataLoaded(false);
      return;
    }
    const effectiveState = viewMode === "board" ? "all" : filter;
    const perPage = viewMode === "board" ? BOARD_PAGE_SIZE : PAGE_SIZE;
    const cacheKey = issuesCacheKey(environmentId, effectiveState, debouncedQuery, viewMode);
    if (viewKeyRef.current !== cacheKey) {
      viewKeyRef.current = cacheKey;
      const cached = readListCache<IssuesCache>(cacheKey);
      setIssues(cached?.issues ?? []);
      setHasNext(cached?.hasNext ?? false);
      setDataLoaded(Boolean(cached));
      setCounts((current) => readListCache<IssueCounts>(countsCacheKey(environmentId)) ?? (cached ? current : null));
    }
    generationRef.current += 1;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setLoadMoreError(null);
    listIssues(
      environmentId,
      { state: effectiveState, q: debouncedQuery, page: 1, per_page: perPage },
      controller.signal
    )
      .then((response) => {
        if (controller.signal.aborted) return;
        setIssues(response.issues);
        setHasNext(response.has_next);
        setPage(1);
        setDataLoaded(true);
        writeListCache<IssuesCache>(cacheKey, { issues: response.issues, hasNext: response.has_next });
        if (response.counts) {
          setCounts(response.counts);
          writeListCache<IssueCounts>(countsCacheKey(environmentId), response.counts);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(issuesError(err, t("issues.loadErrorTitle")));
        setDataLoaded(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [environmentId, filter, viewMode, debouncedQuery, revision, t]);

  const loadMore = useCallback(async () => {
    if (!environmentId || loadMoreInFlight.current || !hasNext || viewMode === "board") return;
    const generation = generationRef.current;
    loadMoreInFlight.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const response = await listIssues(environmentId, {
        state: filter,
        q: debouncedQuery,
        page: page + 1,
        per_page: PAGE_SIZE,
      });
      if (generationRef.current !== generation) return;
      setIssues((prev) => {
        const seen = new Set(prev.map((issue) => issue.number));
        return [...prev, ...response.issues.filter((issue) => !seen.has(issue.number))];
      });
      setHasNext(response.has_next);
      setPage((value) => value + 1);
    } catch (err) {
      if (generationRef.current !== generation) return;
      setLoadMoreError(issuesError(err, t("issues.loadErrorTitle")));
    } finally {
      loadMoreInFlight.current = false;
      setLoadingMore(false);
    }
  }, [environmentId, hasNext, viewMode, filter, debouncedQuery, page, t]);

  useLoadMoreOnScroll({
    enabled: viewMode === "list" && hasNext && !loading && !loadingMore && !loadMoreError,
    onLoadMore: loadMore,
    rootRef: scrollRef,
    sentinelRef: loadMoreRef,
    itemCount: issues.length,
  });

  const pickerRepositories = useMemo(
    () =>
      environments.map((item) => ({
        path: item.filesystem_path,
        name: item.display_name || item.slug,
        github_repository: item.repo_full_name || null,
        remote_url: item.repo_url || null,
      })),
    [environments]
  );
  const changeEnvironmentByPath = (path: string) => {
    const next = environments.find((item) => item.filesystem_path === path);
    if (next) changeEnvironment(next.uuid);
  };
  const repoWebUrl = repositoryWebUrl(environment?.repo_url);
  const isGitlabRepo = Boolean(repoWebUrl && !/^https:\/\/github\.com\//i.test(repoWebUrl));
  const hasExternalRepo = Boolean(environment?.repo_url || environment?.repo_full_name);
  const providerLabel = isGitlabRepo ? "GitLab" : "GitHub";

  const refresh = () => setRevision((value) => value + 1);
  const environmentName = environment ? environment.display_name || environment.slug : "";
  const hasQuery = Boolean(debouncedQuery.trim()) || quickFilter !== "all";

  // Live CI / review state of the PR an issue is linked to.
  const linkedPullNumbers = useMemo(
    () => issues.filter((issue) => issue.state === "open" && issue.pr_number).map((issue) => issue.pr_number as number),
    [issues]
  );
  const linkedPullStatuses = usePullRequestStatuses(
    workspaceSandboxUuid,
    environment?.filesystem_path,
    linkedPullNumbers,
    Boolean(environment)
  );

  const visibleIssues = useMemo(() => {
    if (quickFilter === "agent") return issues.filter((i) => i.assigned_to_agent);
    if (quickFilter === "urgent") return issues.filter((i) => i.priority === "high" || i.priority === "urgent");
    return issues;
  }, [issues, quickFilter]);

  const handleSyncRepository = async () => {
    if (!environmentId || syncingRepo) return;
    setSyncingRepo(true);
    try {
      const res = await syncEnvironmentIssues(environmentId, { state: "all" });
      toaster.create({
        title: t("issues.syncCompletedToast", {
          provider: res.provider === "gitlab" ? "GitLab" : "GitHub",
          imported: res.imported,
          updated: res.updated ?? 0,
        }),
        type: "success",
      });
      refresh();
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.importFailed")), type: "error" });
    } finally {
      setSyncingRepo(false);
    }
  };

  const handleMoveBoardCard = async (issueNumber: number, targetStatus: IssueStatus) => {
    if (!environmentId) return;
    const current = issues.find((i) => i.number === issueNumber);
    if (!current || current.status === targetStatus) return;
    setIssues((prev) =>
      prev.map((item) =>
        item.number === issueNumber
          ? {
              ...item,
              status: targetStatus,
              state: targetStatus === "done" || targetStatus === "cancelled" ? "closed" : "open",
            }
          : item
      )
    );
    try {
      await updateIssue(environmentId, issueNumber, { status: targetStatus });
      refresh();
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.updateFailed")), type: "error" });
      refresh();
    }
  };

  return (
    <main className="workspace-page relative flex h-full min-h-0 min-w-0 flex-col bg-background">
      <WorkspaceSidebarToggle label={t("common.openSidebar")} />

      <div ref={scrollRef} className="workspace-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div
          className={cn(
            "mx-auto w-full space-y-6 px-4 pb-6 pt-14 sm:px-8 sm:pb-9",
            viewMode === "board" && selectedNumber === null ? "max-w-[100rem]" : "max-w-5xl"
          )}
        >
          <div className="workspace-page-enter flex items-start justify-between gap-4">
            <div>
              <p className="mb-2 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground">
                {t("issues.eyebrow")}
              </p>
              <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("issues.title")}</h1>
              <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">{t("issues.subtitle")}</p>
            </div>
            <div className="mt-1 flex shrink-0 items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={loading || !environmentId}
                onClick={refresh}
                aria-label={t("issues.refreshAriaLabel")}
                className="rounded-lg"
              >
                <LuRefreshCw className={cn(loading && "animate-spin")} />
                <span className="hidden sm:inline">{t("common.refresh")}</span>
              </Button>
              <Button size="sm" disabled={!environmentId} onClick={() => setCreateOpen(true)} className="rounded-lg">
                <LuPlus />
                <span className="hidden sm:inline">{t("issues.new")}</span>
              </Button>
            </div>
          </div>

          {!environment && !sandboxesReady ? (
            <RepositoryLoading label={t("issues.loading")} />
          ) : !environment ? (
            <RepositoryEmptyState
              title={t("issues.noEnvironmentsTitle")}
              description={t("issues.noEnvironmentsDesc")}
            />
          ) : (
            <>
              <div
                className="workspace-page-enter flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 sm:p-4"
                style={{ animationDelay: "90ms" }}
              >
                <div className="min-w-0 flex-1 sm:max-w-sm">
                  <RepositoryPicker
                    repositories={pickerRepositories}
                    value={environment.filesystem_path}
                    onChange={changeEnvironmentByPath}
                  />
                </div>

                <div className="ml-auto flex items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="sm"
                    loading={syncingRepo}
                    disabled={!hasExternalRepo}
                    onClick={() => void handleSyncRepository()}
                    title={!hasExternalRepo ? t("issues.importNoRepo") : undefined}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <LuRefreshCw className="h-3.5 w-3.5" />
                    <span>{t("issues.syncRepoBtn", { provider: providerLabel })}</span>
                  </Button>

                  <button
                    type="button"
                    disabled={!hasExternalRepo}
                    onClick={() => setImportOpen(true)}
                    title={!hasExternalRepo ? t("issues.importNoRepo") : undefined}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  >
                    <LuDownload className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">{t("issues.import")}</span>
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4"
                >
                  <LuCircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{t("issues.loadErrorTitle")}</p>
                    <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">{error}</p>
                    <Button variant="outline" size="sm" disabled={loading} className="mt-3" onClick={refresh}>
                      {t("common.tryAgain")}
                    </Button>
                  </div>
                </div>
              )}

              {selectedNumber !== null ? (
                <IssueDetail
                  key={`${environment.uuid}:${selectedNumber}`}
                  environment={environment}
                  number={selectedNumber}
                  initialIssue={issues.find((issue) => issue.number === selectedNumber) ?? null}
                  onBack={() => selectIssue(null)}
                  onChanged={refresh}
                  onDeleted={() => {
                    selectIssue(null);
                    refresh();
                  }}
                />
              ) : (
                <>
                  <div className="workspace-page-enter space-y-3" style={{ animationDelay: "130ms" }}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {viewMode === "list" && (
                          <div
                            className="inline-flex gap-1 rounded-lg border border-border bg-muted/40 p-1"
                            role="group"
                            aria-label={t("issues.statusFilterAriaLabel")}
                          >
                            {(["open", "closed"] as const).map((state) => (
                              <button
                                key={state}
                                type="button"
                                aria-pressed={filter === state}
                                onClick={() => changeFilter(state)}
                                className={cn(
                                  "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                                  filter === state
                                    ? "bg-card text-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {state === "open" ? (
                                  <LuCircleDot
                                    aria-hidden
                                    className={cn(
                                      "h-3.5 w-3.5",
                                      filter === state && "text-emerald-600 dark:text-emerald-400"
                                    )}
                                  />
                                ) : (
                                  <LuCircleCheck
                                    aria-hidden
                                    className={cn(
                                      "h-3.5 w-3.5",
                                      filter === state && "text-violet-600 dark:text-violet-400"
                                    )}
                                  />
                                )}
                                {state === "open" ? t("status.open") : t("status.closed")}
                                {counts && (
                                  <span className="rounded-full bg-muted-foreground/15 px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted-foreground">
                                    {counts[state]}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* List / Kanban Board View Toggle */}
                        <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-1">
                          <button
                            type="button"
                            aria-pressed={viewMode === "list"}
                            onClick={() => changeViewMode("list")}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                              viewMode === "list"
                                ? "bg-card text-foreground shadow-sm"
                                : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <LuList className="h-3.5 w-3.5" />
                            <span>{t("issues.viewModes.list")}</span>
                          </button>
                          <button
                            type="button"
                            aria-pressed={viewMode === "board"}
                            onClick={() => changeViewMode("board")}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                              viewMode === "board"
                                ? "bg-card text-foreground shadow-sm"
                                : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            <LuColumns3 className="h-3.5 w-3.5" />
                            <span>{t("issues.viewModes.board")}</span>
                          </button>
                        </div>

                        {/* Quick filter pills */}
                        <div className="hidden items-center gap-1 sm:inline-flex">
                          {(["all", "agent", "urgent"] as const).map((qf) => (
                            <button
                              key={qf}
                              type="button"
                              onClick={() => setQuickFilter(qf)}
                              className={cn(
                                "rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors",
                                quickFilter === qf
                                  ? "border-primary/40 bg-primary/10 text-primary"
                                  : "border-border bg-card text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {t(`issues.quickFilter.${qf}`)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="relative w-full sm:w-64">
                        <LuSearch
                          aria-hidden
                          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                        />
                        <input
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          aria-label={t("issues.searchPlaceholder")}
                          placeholder={t("issues.searchPlaceholder")}
                          className="h-9 w-full rounded-lg border border-border bg-card pl-9 pr-9 text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                        />
                        {query && (
                          <button
                            type="button"
                            aria-label={t("common.clearSearch")}
                            onClick={() => setQuery("")}
                            className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground hover:bg-muted"
                          >
                            <LuX className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {viewMode === "list" && dataLoaded && !loading && !error && (
                      <p aria-live="polite" className="text-[11px] text-muted-foreground">
                        {hasQuery
                          ? t("common.matchingCount", { count: visibleIssues.length })
                          : `${
                              filter === "open"
                                ? visibleIssues.length === 1
                                  ? t("issues.countOpenOne", { count: visibleIssues.length })
                                  : t("issues.countOpenOther", { count: visibleIssues.length })
                                : visibleIssues.length === 1
                                  ? t("issues.countClosedOne", { count: visibleIssues.length })
                                  : t("issues.countClosedOther", { count: visibleIssues.length })
                            }${hasNext ? t("common.scrollForMoreSuffix") : ""}`}
                      </p>
                    )}
                  </div>

                  {loading && issues.length === 0 ? (
                    <RepositoryLoading label={t("issues.loading")} />
                  ) : !error && dataLoaded ? (
                    viewMode === "board" ? (
                      /* KANBAN BOARD VIEW */
                      <div className="workspace-page-enter grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-5">
                        {BOARD_COLUMNS.map((colStatus) => {
                          const { icon: ColIcon } = STATUS_STYLE[colStatus];
                          const colIssues = visibleIssues.filter((i) => i.status === colStatus);
                          const isClosedColumn = colStatus === "done" || colStatus === "cancelled";
                          const collapsed = isClosedColumn && !expandedColumns[colStatus] && colIssues.length > BOARD_CLOSED_PREVIEW;
                          const shownIssues = collapsed ? colIssues.slice(0, BOARD_CLOSED_PREVIEW) : colIssues;
                          const isOver = dragOverColumn === colStatus;
                          return (
                            <div
                              key={colStatus}
                              onDragOver={(e) => {
                                e.preventDefault();
                                setDragOverColumn(colStatus);
                              }}
                              onDragLeave={() => setDragOverColumn((cur) => (cur === colStatus ? null : cur))}
                              onDrop={(e) => {
                                e.preventDefault();
                                setDragOverColumn(null);
                                const rawNum = Number.parseInt(e.dataTransfer.getData("text/plain"), 10);
                                const targetNum = Number.isFinite(rawNum) ? rawNum : draggingNumber;
                                if (targetNum) void handleMoveBoardCard(targetNum, colStatus);
                                setDraggingNumber(null);
                              }}
                              className={cn(
                                "flex flex-col rounded-2xl border bg-muted/20 p-3 transition-colors",
                                isClosedColumn ? "min-h-[10rem]" : "min-h-[26rem]",
                                isOver ? "border-indigo-500/60 bg-indigo-500/5" : "border-border"
                              )}
                            >
                              <div className="mb-3 flex items-center justify-between px-1">
                                <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                                  <ColIcon className="h-3.5 w-3.5 text-muted-foreground" />
                                  <span>{t(`issues.statusNames.${colStatus}`)}</span>
                                </div>
                                <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                                  {colIssues.length}
                                </span>
                              </div>

                              <div className="flex-1 space-y-2.5">
                                {shownIssues.map((issue) => {
                                  const cl = countChecklistItems(issue.body || "");
                                  return (
                                    <div
                                      key={issue.id}
                                      draggable
                                      onDragStart={(e) => {
                                        e.dataTransfer.setData("text/plain", String(issue.number));
                                        setDraggingNumber(issue.number);
                                      }}
                                      onDragEnd={() => {
                                        setDraggingNumber(null);
                                        setDragOverColumn(null);
                                      }}
                                      onClick={() => selectIssue(issue.number)}
                                      className="cursor-pointer space-y-2 rounded-xl border border-border bg-card p-3.5 shadow-2xs transition-all hover:border-indigo-500/40 hover:shadow-sm"
                                    >
                                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                        <span className="font-mono font-medium">#{issue.number}</span>
                                        <div className="flex items-center gap-1.5">
                                          {issue.priority !== "none" && (
                                            <IssuePriorityMark priority={issue.priority} />
                                          )}
                                          {issue.external && (
                                            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                                              {issue.external.source === "github" ? "GH" : "GL"} #{issue.external.id}
                                            </span>
                                          )}
                                        </div>
                                      </div>

                                      <p className="line-clamp-2 text-xs font-semibold leading-snug text-foreground">
                                        {issue.title}
                                      </p>

                                      {issue.labels.length > 0 && (
                                        <div className="flex flex-wrap gap-1">
                                          {issue.labels.slice(0, 3).map((label) => (
                                            <IssueLabelChip key={label.name} label={label} size="xs" />
                                          ))}
                                        </div>
                                      )}

                                      <div className="flex items-center justify-between pt-1 text-[11px] text-muted-foreground">
                                        <div className="flex items-center gap-2">
                                          {cl.total > 0 && (
                                            <span className="inline-flex items-center gap-1 font-mono">
                                              <LuCheck className="h-3 w-3 text-emerald-500" />
                                              {cl.done}/{cl.total}
                                            </span>
                                          )}
                                          {issue.pr_number && (
                                            <span className="inline-flex items-center gap-1 text-primary">
                                              <LuGitPullRequest className="h-3 w-3" />#{issue.pr_number}
                                            </span>
                                          )}
                                          {issue.comments > 0 && (
                                            <span className="inline-flex items-center gap-1">
                                              <LuMessageSquare className="h-3 w-3" />
                                              {issue.comments}
                                            </span>
                                          )}
                                        </div>
                                        {issue.assigned_to_agent ? (
                                          <LuBot className="h-3.5 w-3.5 text-indigo-500" />
                                        ) : issue.assignee ? (
                                          <span className="max-w-[80px] truncate text-[10px] font-medium">
                                            {issue.assignee.name}
                                          </span>
                                        ) : null}
                                      </div>
                                    </div>
                                  );
                                })}
                                {collapsed && (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedColumns((prev) => ({ ...prev, [colStatus]: true }))}
                                    className="w-full rounded-lg border border-dashed border-border py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                                  >
                                    {t("issues.boardShowMore", { count: colIssues.length - BOARD_CLOSED_PREVIEW })}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      /* LIST VIEW */
                      <div className="workspace-page-enter" style={{ animationDelay: "170ms" }}>
                        {visibleIssues.length === 0 ? (
                          <RepositoryEmptyState
                            title={
                              hasQuery
                                ? t("issues.noMatchingTitle")
                                : filter === "open"
                                  ? t("issues.noOpenTitle")
                                  : t("issues.noClosedTitle")
                            }
                            description={
                              hasQuery
                                ? t("issues.noMatchingDesc")
                                : filter === "open"
                                  ? t("issues.noOpenDesc")
                                  : t("issues.noClosedDesc")
                            }
                          >
                            {hasQuery ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setQuery("");
                                  setQuickFilter("all");
                                }}
                              >
                                {t("common.clearSearch")}
                              </Button>
                            ) : (
                              filter === "open" && (
                                <Button variant="outline" size="sm" onClick={() => setCreateOpen(true)}>
                                  <LuPlus />
                                  {t("issues.new")}
                                </Button>
                              )
                            )}
                          </RepositoryEmptyState>
                        ) : (
                          <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
                            {visibleIssues.map((issue) => {
                              const { icon: StatusIcon, tile } = STATUS_STYLE[issue.status];
                              const cl = countChecklistItems(issue.body || "");
                              return (
                                <li key={issue.id}>
                                  <button
                                    type="button"
                                    onClick={() => selectIssue(issue.number)}
                                    className="group relative flex w-full min-w-0 items-start gap-3 px-4 py-4 text-left transition-colors before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-full before:bg-indigo-500 before:opacity-0 before:transition-opacity hover:bg-muted/40 hover:before:opacity-100 focus-visible:bg-muted/40 focus-visible:before:opacity-100 focus-visible:outline-offset-[-2px] sm:gap-4 sm:px-5"
                                  >
                                    <span
                                      className={cn(
                                        "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl",
                                        tile
                                      )}
                                    >
                                      <StatusIcon aria-hidden className="h-4 w-4" />
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="line-clamp-2 break-words text-sm font-semibold leading-6 transition-colors group-hover:text-primary">
                                        {issue.title}
                                      </span>
                                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                                        <span className="font-mono font-medium">#{issue.number}</span>
                                        <span className="break-all">
                                          {t("common.byAuthor", {
                                            author: issue.creator.name || t("common.unknownAuthor"),
                                          })}
                                        </span>
                                        <span className="text-muted-foreground/50" aria-hidden>
                                          ·
                                        </span>
                                        <RepositoryTimestamp
                                          value={issue.updated_at}
                                          prefix={t("timestamps.updatedPrefix")}
                                        />
                                        {issue.priority !== "none" && <IssuePriorityMark priority={issue.priority} />}
                                        {cl.total > 0 && (
                                          <span className="inline-flex items-center gap-1 font-mono">
                                            <LuCheck className="h-3 w-3 text-emerald-500" />
                                            {cl.done}/{cl.total}
                                          </span>
                                        )}
                                        {issue.pr_number && (
                                          <span className="inline-flex items-center gap-1 font-medium text-primary">
                                            <LuGitPullRequest className="h-3 w-3" />
                                            PR #{issue.pr_number}
                                          </span>
                                        )}
                                        {issue.pr_number && issue.state === "open" && (
                                          <PullSignals status={linkedPullStatuses[String(issue.pr_number)]} />
                                        )}
                                      </span>
                                      {issue.labels.length > 0 && (
                                        <span className="mt-2.5 flex flex-wrap gap-1.5">
                                          {issue.labels.map((label) => (
                                            <IssueLabelChip key={label.name} label={label} size="xs" />
                                          ))}
                                        </span>
                                      )}
                                    </span>
                                    <div className="flex shrink-0 items-center gap-3 pt-1">
                                      {issue.assigned_to_agent && (
                                        <span
                                          className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-400"
                                          title={t("issues.agentAssigned")}
                                        >
                                          {issue.agent_running ? (
                                            <LuLoaderCircle aria-hidden className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <LuBot aria-hidden className="h-3 w-3" />
                                          )}
                                          <span className="hidden sm:inline">{t("issues.agent")}</span>
                                        </span>
                                      )}
                                      {issue.comments > 0 && (
                                        <span
                                          className="hidden shrink-0 items-center gap-1 text-[11px] text-muted-foreground sm:inline-flex"
                                          title={t("common.commentsCount", { count: issue.comments })}
                                        >
                                          <LuMessageSquare className="h-3.5 w-3.5" />
                                          <span>{issue.comments}</span>
                                        </span>
                                      )}
                                      <LuArrowRight
                                        aria-hidden
                                        className="h-4 w-4 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                                      />
                                    </div>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}

                        {hasNext && (
                          <div
                            ref={loadMoreRef}
                            className="flex min-h-12 items-center justify-center gap-2 border-t border-border/40 py-4 text-xs text-muted-foreground"
                          >
                            {loadMoreError ? (
                              <div role="alert" className="text-center">
                                <p className="text-xs text-destructive">{loadMoreError}</p>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => void loadMore()}
                                  className="mt-2 text-xs"
                                >
                                  {t("common.retryLoadingMore")}
                                </Button>
                              </div>
                            ) : (
                              <span role="status" className="inline-flex items-center gap-2">
                                {loadingMore && (
                                  <LuLoaderCircle aria-hidden className="h-4 w-4 animate-spin text-muted-foreground" />
                                )}
                                {loadingMore ? t("issues.loadingMore") : t("issues.scrollForMore")}
                              </span>
                            )}
                          </div>
                        )}
                        {!hasNext && visibleIssues.length > 5 && (
                          <p className="py-4 text-center text-xs text-muted-foreground/60">
                            {filter === "open" ? t("issues.allOpenLoaded") : t("issues.allClosedLoaded")}
                          </p>
                        )}
                      </div>
                    )
                  ) : null}
                </>
              )}
            </>
          )}
        </div>
      </div>

      {environment && (
        <>
          <CreateIssueDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            environmentId={environment.uuid}
            environmentName={environmentName}
            hasExternalRepo={hasExternalRepo}
            externalProviderLabel={providerLabel}
            onCreated={(issue) => {
              refresh();
              selectIssue(issue.number);
            }}
          />
          <ImportIssuesDialog
            open={importOpen}
            onOpenChange={setImportOpen}
            environmentId={environment.uuid}
            environmentName={environmentName}
            repoUrl={environment.repo_url}
            repoName={environment.repo_full_name}
            onImported={refresh}
          />
        </>
      )}
    </main>
  );
}
