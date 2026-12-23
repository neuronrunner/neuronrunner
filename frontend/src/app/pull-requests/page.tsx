"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import {
  LuArrowLeft,
  LuArrowRight,
  LuCheck,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleDot,
  LuCircleX,
  LuCopy,
  LuExternalLink,
  LuFileCode,
  LuFolderOpen,
  LuGitBranch,
  LuGitCommitHorizontal,
  LuGitMerge,
  LuGitPullRequest,
  LuLoaderCircle,
  LuMessageSquare,
  LuPencil,
  LuEye,
  LuPlus,
  LuRefreshCw,
  LuSearch,
  LuSend,
  LuSparkles,
  LuTrash2,
  LuUser,
  LuX,
} from "react-icons/lu";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import { WorkspaceSidebarToggle } from "@/components/workspace-page-header";
import { RepositoryPicker } from "@/components/git/repository-picker";
import {
  BranchComparison,
  UserAvatar,
  PullStatus,
  PullSignals,
  labelChipStyle,
  mergeReadiness,
  type MergeReadiness,
  RepositoryEmptyState,
  RepositoryLoading,
  RepositoryTimestamp,
} from "@/components/git/repository-ui";
import { AIAgentLaunchDialog, type AIAgentLaunchChoice } from "@/components/git/ai-agent-launch-dialog";
import { AIAgentStatusBar } from "@/components/git/ai-agent-status-bar";
import { GitAISessionBadge } from "@/components/git/ai-session-badge";
import { CreatePullRequestDialog } from "@/components/git/create-pull-request-dialog";
import { PullRequestFilesViewer } from "@/components/git/pr-diff-viewer";
import {
  PullRequestMergeSection,
  PullRequestReviewComposer,
} from "@/components/git/pr-merge-and-review-controls";
import {
  PullRequestChecksPanel,
  PullRequestSidebar,
} from "@/components/git/pr-sidebar-and-checks";
import { useWorkspaceRepositories } from "@/hooks/use-workspace-repositories";
import useGitAISessionsStore, {
  buildGitAISessionKey,
  isGitAISessionActiveStatus,
  launchGitAISession,
  useSyncGitAISessions,
  type AIStudioMode,
} from "@/stores/git-ai-sessions";
import {
  addPullRequestComment,
  deletePullRequestComment,
  isNoActiveVM,
  listPullRequestReviews,
  repositoryError,
  repositoryMutation,
  repositoryRequest,
  repositoryUnavailable,
  updatePullRequest,
  updatePullRequestComment,
  type PullRequest,
  type PullRequestCheck,
  type PullRequestChecksResponse,
  type PullRequestComment,
  type PullRequestCommentsResponse,
  type PullRequestCommit,
  type PullRequestCommitsResponse,
  type PullRequestDetailData,
  type PullRequestDetailResponse,
  type PullRequestFile,
  type PullRequestFilesResponse,
  type PullRequestReview,
  type PullRequestsResponse,
  type RepositoryStatus,
} from "@/lib/repository-api";
import { useCloseRightPanelOnMount } from "@/hooks/use-close-right-panel";
import { useLoadMoreOnScroll } from "@/hooks/use-load-more-on-scroll";
import { usePullRequestStatuses } from "@/hooks/use-pull-request-statuses";
import { readListCache, writeListCache } from "@/lib/list-cache";
import { repoMatchesSlug } from "@/lib/pr-links";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import { cn } from "@/lib/utils";

interface PullsCache {
  pulls: PullRequest[];
  hasNext: boolean;
}
interface PullCounts {
  open: number;
  closed: number;
}
const pullsCacheKey = (uuid?: string, path?: string, filter?: string) =>
  uuid && path ? `pr:${uuid}:${path}:${filter}` : null;
const countsCacheKey = (uuid?: string, path?: string) =>
  uuid && path ? `pr-counts:${uuid}:${path}` : null;

const MERGE_STATE_LABELS = {
  clean: "pullRequests.mergeState.clean",
  conflicts: "pullRequests.mergeState.conflicts",
  blocked: "pullRequests.mergeState.blocked",
  unstable: "pullRequests.mergeState.unstable",
  behind: "pullRequests.mergeState.behind",
  draft: "pullRequests.mergeState.draft",
  unknown: "pullRequests.mergeState.unknown",
} as const satisfies Record<MergeReadiness, string>;

export default function PullRequestsPage() {
  const { t } = useTranslation("git");
  useCloseRightPanelOnMount();
  const browser = useWorkspaceRepositories({ scope: "workspace" });
  const removeRepository = browser.removeRepository;

  const [searchParams, setSearchParams] = useSearchParams();
  const urlState = searchParams.get("state");
  const urlRepoParam = searchParams.get("repo")?.trim() || null;
  const urlFilter: "open" | "closed" = urlState === "closed" ? "closed" : "open";
  const urlPrParam = searchParams.get("pr");
  const parsedUrlPr = urlPrParam ? Number.parseInt(urlPrParam, 10) : NaN;
  const targetPrNumber = Number.isFinite(parsedUrlPr) && parsedUrlPr > 0 ? parsedUrlPr : null;

  const requestedRepo = useMemo(
    () => (urlRepoParam ? browser.repositories.find((r) => repoMatchesSlug(r, urlRepoParam)) ?? null : null),
    [urlRepoParam, browser.repositories]
  );
  const repoMismatch = Boolean(
    urlRepoParam && (!browser.repository || !repoMatchesSlug(browser.repository, urlRepoParam))
  );
  const repoSyncPending = Boolean(requestedRepo && browser.repository?.path !== requestedRepo.path);

  useEffect(() => {
    if (requestedRepo && browser.repository?.path !== requestedRepo.path) {
      browser.selectRepository(requestedRepo.path);
    }
  }, [requestedRepo, browser.repository?.path, browser.selectRepository]);

  const [filter, setFilter] = useState<"open" | "closed">(urlFilter);
  const [draftFilter, setDraftFilter] = useState<"all" | "ready" | "draft">("all");
  const initialKey = pullsCacheKey(browser.uuid, browser.repository?.path, urlFilter);
  const initialCache = readListCache<PullsCache>(initialKey);
  const [pulls, setPulls] = useState<PullRequest[]>(initialCache?.pulls ?? []);
  const [hasNext, setHasNext] = useState(initialCache?.hasNext ?? false);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<PullRequest | null>(null);
  const [dataLoaded, setDataLoaded] = useState(Boolean(initialCache));
  const [createPrOpen, setCreatePrOpen] = useState(false);
  const [createPrSeed, setCreatePrSeed] = useState<{
    head?: string;
    title?: string;
    body?: string;
  }>({});
  const [counts, setCounts] = useState<PullCounts | null>(
    readListCache<PullCounts>(countsCacheKey(browser.uuid, browser.repository?.path)) ?? null
  );

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const prevRepoRef = useRef<string | null>(null);
  const viewKeyRef = useRef<string | null>(initialKey);
  const generationRef = useRef(0);
  const loadMoreInFlight = useRef(false);

  const path = browser.repository?.path;
  const repoKey = browser.repository?.github_repository || path || "";
  const aiSessions = useGitAISessionsStore((state) => state.sessions);

  useSyncGitAISessions(repoKey || undefined);

  // CI / review / conflict badges for open rows; the list endpoint doesn't carry them.
  const openPullNumbers = useMemo(
    () => pulls.filter((pull) => pull.state === "open" || pull.state === "draft").map((pull) => pull.number),
    [pulls]
  );
  const pullStatuses = usePullRequestStatuses(
    browser.uuid,
    path,
    openPullNumbers,
    Boolean(browser.repository?.github_repository)
  );

  // Support deep-link ?newPr=1&head=branch&title=...&body=... (e.g. from IssueDetail)
  useEffect(() => {
    if (searchParams.get("newPr") === "1" && browser.uuid && path && browser.repository?.github_repository) {
      setCreatePrSeed({
        head: searchParams.get("head") || undefined,
        title: searchParams.get("title") || undefined,
        body: searchParams.get("body") || undefined,
      });
      setCreatePrOpen(true);
      const cleaned = new URLSearchParams(searchParams);
      cleaned.delete("newPr");
      cleaned.delete("head");
      cleaned.delete("title");
      cleaned.delete("body");
      setSearchParams(cleaned, { replace: true });
    }
  }, [searchParams, setSearchParams, browser.uuid, path, browser.repository?.github_repository]);

  const selectPull = useCallback(
    (pull: PullRequest | null, nextState?: "open" | "closed") => {
      setSelected(pull);
      const next = new URLSearchParams(searchParams);
      if (nextState) {
        next.set("state", nextState);
      } else if (!next.get("state")) {
        next.set("state", filter);
      }
      if (pull) {
        if (browser.repository?.github_repository) {
          next.set("repo", browser.repository.github_repository);
        }
        next.set("pr", String(pull.number));
      } else {
        next.delete("pr");
      }
      setSearchParams(next, { replace: false });
    },
    [filter, searchParams, setSearchParams, browser.repository?.github_repository]
  );

  useEffect(() => {
    if (urlState === "open" || urlState === "closed") {
      setFilter(urlState);
    }
    if (targetPrNumber === null) {
      setSelected((prev) => (prev ? null : prev));
    }
  }, [urlState, targetPrNumber]);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    setLoadMoreError(null);
    setLoading(false);

    // Only compare fully resolved repos: while the repository list is still
    // loading the id is partial, and treating partial -> resolved as a repo
    // switch would wipe a deep-linked ?pr= before it could open.
    const repoResolved = Boolean(browser.uuid && path && browser.repository?.github_repository);
    const currentRepoId = repoResolved
      ? `${browser.uuid}:${path}:${browser.repository?.github_repository}`
      : null;
    if (currentRepoId !== null) {
      if (prevRepoRef.current !== null && prevRepoRef.current !== currentRepoId) {
        const matchesDeepLinkRepo = Boolean(
          urlRepoParam && browser.repository && repoMatchesSlug(browser.repository, urlRepoParam)
        );
        // Always clear previously selected PR on repo switch so a same-numbered PR
        // from the previous repository can never stay stuck on screen.
        setSelected(null);
        if (!matchesDeepLinkRepo && searchParams.get("pr")) {
          const next = new URLSearchParams(searchParams);
          next.delete("pr");
          setSearchParams(next, { replace: true });
        }
      }
      prevRepoRef.current = currentRepoId;
    }

    if (!browser.uuid || !path || !browser.repository?.github_repository) {
      viewKeyRef.current = null;
      setPulls([]);
      setHasNext(false);
      setDataLoaded(false);
      return;
    }

    const cacheKey = pullsCacheKey(browser.uuid, path, filter);
    if (viewKeyRef.current !== cacheKey) {
      viewKeyRef.current = cacheKey;
      const cached = readListCache<PullsCache>(cacheKey);
      setPulls(cached?.pulls ?? []);
      setHasNext(cached?.hasNext ?? false);
      setDataLoaded(Boolean(cached));
    }
    generationRef.current += 1;
    setLoading(true);
    setPage(1);
    repositoryRequest<PullRequestsResponse>(
      browser.uuid,
      "github/pull-requests",
      { path, state: filter, page: 1, per_page: 30 },
      controller.signal
    )
      .then((response) => {
        if (!controller.signal.aborted) {
          const list = response.pull_requests || [];
          setPulls(list);
          setHasNext(Boolean(response.has_next));
          setDataLoaded(true);
          writeListCache<PullsCache>(cacheKey, { pulls: list, hasNext: Boolean(response.has_next) });
          setSelected((prev) => {
            if (!prev) return prev;
            const updated = list.find((item) => item.number === prev.number);
            return updated || prev;
          });
        }
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (repositoryUnavailable(cause)) removeRepository(path);
        else if (!isNoActiveVM(cause)) setError(repositoryError(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    browser.uuid,
    path,
    browser.repository?.github_repository,
    filter,
    revision,
    removeRepository,
  ]);

  useEffect(() => {
    if (!targetPrNumber) return;

    if (repoMismatch) {
      // Wait for repository list / selection to resolve — never fetch from the wrong repo.
      if (browser.isLoading || repoSyncPending) return;
      // Fallback: repository isn't in browser.repositories (e.g. sibling/submodule repo);
      // load PR detail directly via backend's ?repo=<owner>/<repo> read support.
      if (!requestedRepo && urlRepoParam && browser.uuid) {
        const controller = new AbortController();
        repositoryRequest<PullRequestDetailResponse>(
          browser.uuid,
          `github/pull-requests/${targetPrNumber}`,
          { repo: urlRepoParam },
          controller.signal
        )
          .then((res) => {
            if (!controller.signal.aborted && res.pull_request) {
              setSelected(res.pull_request);
            }
          })
          .catch(() => {});
        return () => controller.abort();
      }
      return;
    }

    if (selected?.number === targetPrNumber) return;

    const fromList = pulls.find((item) => item.number === targetPrNumber);
    if (fromList) {
      setSelected(fromList);
      return;
    }

    if (!browser.uuid || !path || !browser.repository?.github_repository) return;
    const controller = new AbortController();
    repositoryRequest<PullRequestDetailResponse>(
      browser.uuid,
      `github/pull-requests/${targetPrNumber}`,
      { path },
      controller.signal
    )
      .then((res) => {
        if (!controller.signal.aborted && res.pull_request) {
          setSelected(res.pull_request);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [
    targetPrNumber,
    repoMismatch,
    repoSyncPending,
    browser.isLoading,
    requestedRepo,
    urlRepoParam,
    selected?.number,
    pulls,
    browser.uuid,
    path,
    browser.repository?.github_repository,
  ]);

  useEffect(() => {
    const key = countsCacheKey(browser.uuid, path);
    if (!key || !browser.uuid || !browser.repository?.github_repository) {
      setCounts(null);
      return;
    }
    setCounts(readListCache<PullCounts>(key) ?? null);
    const controller = new AbortController();
    repositoryRequest<{ counts?: PullCounts }>(
      browser.uuid,
      "github/pull-requests/counts",
      { path },
      controller.signal
    )
      .then((response) => {
        if (controller.signal.aborted || !response.counts) return;
        setCounts(response.counts);
        writeListCache<PullCounts>(key, response.counts);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [browser.uuid, path, browser.repository?.github_repository, revision]);

  const loadMore = useCallback(async () => {
    const uuid = browser.uuid;
    if (
      loadMoreInFlight.current ||
      !hasNext ||
      !uuid ||
      !path ||
      !browser.repository?.github_repository
    )
      return;
    const generation = generationRef.current;
    const nextPage = page + 1;
    loadMoreInFlight.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const response = await repositoryRequest<PullRequestsResponse>(uuid, "github/pull-requests", {
        path,
        state: filter,
        page: nextPage,
        per_page: 30,
      });
      if (generationRef.current !== generation) return;
      setPulls((prev) => {
        const existing = new Set(prev.map((p) => p.number));
        return [...prev, ...(response.pull_requests || []).filter((p) => !existing.has(p.number))];
      });
      setPage(nextPage);
      setHasNext(Boolean(response.has_next));
    } catch (cause) {
      if (generationRef.current !== generation) return;
      if (repositoryUnavailable(cause)) removeRepository(path);
      else if (!isNoActiveVM(cause)) setLoadMoreError(repositoryError(cause));
    } finally {
      loadMoreInFlight.current = false;
      setLoadingMore(false);
    }
  }, [
    browser.uuid,
    path,
    browser.repository?.github_repository,
    hasNext,
    page,
    filter,
    removeRepository,
  ]);

  useLoadMoreOnScroll({
    enabled: hasNext && !loading && !loadingMore && !loadMoreError && !selected,
    onLoadMore: loadMore,
    rootRef: scrollContainerRef,
    sentinelRef: loadMoreRef,
    itemCount: pulls.length,
  });

  const filteredPulls = pulls.filter((pull) => {
    if (filter === "open") {
      const isDraft = pull.state === "draft" || Boolean(pull.draft);
      if (draftFilter === "draft" && !isDraft) return false;
      if (draftFilter === "ready" && isDraft) return false;
    }
    const labelNames = (pull.labels || []).map((l) => l.name).join(" ");
    const searchTarget =
      `${pull.title} #${pull.number} ${pull.author} ${pull.head} ${pull.base} ${labelNames}`.toLocaleLowerCase();
    return searchTarget.includes(query.trim().toLocaleLowerCase());
  });

  const refreshing = browser.isLoading || loading;
  const refresh = () => {
    browser.refresh();
    setRevision((value) => value + 1);
  };

  const changeRepository = (nextPath: string) => {
    browser.selectRepository(nextPath);
    setQuery("");
    setSelected(null);
    if (searchParams.get("pr") || searchParams.get("repo")) {
      const next = new URLSearchParams(searchParams);
      next.delete("pr");
      next.delete("repo");
      setSearchParams(next, { replace: false });
    }
  };

  const openTool = (tool: "files" | "git") => {
    const store = useWorkspaceTabsStore.getState();
    if (tool === "files") store.openFilesTab();
    else store.openGitTab();
  };

  const canCreatePr = Boolean(browser.uuid && path && browser.repository?.github_repository);

  return (
    <main className="workspace-page relative flex h-full min-h-0 min-w-0 flex-col bg-background">
      <WorkspaceSidebarToggle label={t("common.openSidebar")} />

      <div ref={scrollContainerRef} className="workspace-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-5xl space-y-6 px-4 pb-6 pt-14 sm:px-8 sm:pb-9">
          <div className="workspace-page-enter flex flex-wrap items-center gap-x-4 gap-y-3">
            <h1 className="text-2xl font-semibold tracking-tight" title={t("pullRequests.subtitle")}>
              {t("pullRequests.title")}
            </h1>
            {browser.repositories.length > 0 && (
              <div className="order-last w-full sm:order-none sm:w-64">
                <RepositoryPicker
                  repositories={browser.repositories}
                  value={path}
                  onChange={changeRepository}
                  className="h-9"
                />
              </div>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={refreshing}
                onClick={refresh}
                aria-label={t("pullRequests.refreshAriaLabel")}
                className="rounded-lg"
              >
                <LuRefreshCw className={cn(refreshing && "animate-spin")} />
                <span className="hidden sm:inline">{t("common.refresh")}</span>
              </Button>
              <Button
                size="sm"
                disabled={!canCreatePr}
                onClick={() => {
                  setCreatePrSeed({});
                  setCreatePrOpen(true);
                }}
                className="rounded-lg"
              >
                <LuPlus />
                <span className="hidden sm:inline">{t("pullRequests.newPrBtn")}</span>
              </Button>
            </div>
          </div>

            <>
              {(browser.error || error) && !isNoActiveVM(browser.error) && !isNoActiveVM(error) && (
                <div
                  role="alert"
                  className="flex items-start gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-4"
                >
                  <LuCircleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{t("pullRequests.loadErrorTitle")}</p>
                    <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
                      {browser.error || error}
                    </p>
                    <Button variant="outline" size="sm" disabled={refreshing} className="mt-3" onClick={refresh}>
                      {t("common.tryAgain")}
                    </Button>
                  </div>
                </div>
              )}

              {browser.isLoading && browser.repositories.length === 0 ? (
                <RepositoryLoading label={t("common.loadingRepositories")} />
              ) : !browser.repositories.length && !browser.error ? (
                <RepositoryEmptyState
                  title={t("pullRequests.emptyNoReposTitle")}
                  description={t("pullRequests.emptyNoReposDesc")}
                >
                  <Button variant="outline" size="sm" onClick={() => openTool("files")}>
                    <LuFolderOpen />
                    {t("common.openFiles")}
                  </Button>
                </RepositoryEmptyState>
              ) : browser.repository && !browser.repository.github_repository ? (
                <RepositoryEmptyState
                  title={t("common.connectGithubTitle")}
                  description={t("pullRequests.emptyNoGithubDesc")}
                >
                  <Button variant="outline" size="sm" onClick={() => openTool("git")}>
                    <LuGitBranch />
                    {t("common.openGit")}
                  </Button>
                </RepositoryEmptyState>
              ) : (
                browser.repository && (
                  <>
                    {!selected && (
                      <div className="workspace-page-enter space-y-3" style={{ animationDelay: "130ms" }}>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <div
                              className="inline-flex gap-1 rounded-lg border border-border bg-muted/40 p-1"
                              role="group"
                              aria-label={t("pullRequests.statusFilterAriaLabel")}
                            >
                              {(["open", "closed"] as const).map((state) => (
                                <button
                                  key={state}
                                  type="button"
                                  aria-pressed={filter === state}
                                  onClick={() => {
                                    setFilter(state);
                                    setQuery("");
                                    selectPull(null, state);
                                  }}
                                  className={cn(
                                    "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                                    filter === state
                                      ? "bg-card text-foreground shadow-sm"
                                      : "text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  <LuGitPullRequest
                                    aria-hidden
                                    className={cn(
                                      "h-3.5 w-3.5",
                                      filter === state &&
                                        (state === "open"
                                          ? "text-emerald-600 dark:text-emerald-400"
                                          : "text-violet-600 dark:text-violet-400")
                                    )}
                                  />
                                  {state === "open" ? t("status.open") : t("status.closed")}
                                  {counts && (
                                    <span className="rounded-full bg-muted-foreground/15 px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted-foreground">
                                      {counts[state]}
                                    </span>
                                  )}
                                </button>
                              ))}
                            </div>

                            {filter === "open" && (
                              <div className="inline-flex gap-1 rounded-lg border border-border bg-muted/40 p-1">
                                {(["all", "ready", "draft"] as const).map((df) => (
                                  <button
                                    key={df}
                                    type="button"
                                    onClick={() => setDraftFilter(df)}
                                    className={cn(
                                      "inline-flex items-center rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                                      draftFilter === df
                                        ? "bg-card text-foreground shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                    )}
                                  >
                                    {t(`pullRequests.draftFilter.${df}`)}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className="relative w-full sm:w-64">
                            <LuSearch
                              aria-hidden
                              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                            />
                            <input
                              value={query}
                              onChange={(event) => setQuery(event.target.value)}
                              aria-label={t("pullRequests.searchPlaceholder")}
                              placeholder={t("pullRequests.searchPlaceholder")}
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

                        {dataLoaded && !loading && !error && (
                          <p aria-live="polite" className="text-[11px] text-muted-foreground">
                            {query.trim() || draftFilter !== "all"
                              ? t("common.matchingCount", { count: filteredPulls.length })
                              : `${filter === "open" ? (pulls.length === 1 ? t("pullRequests.countOpenOne", { count: pulls.length }) : t("pullRequests.countOpenOther", { count: pulls.length })) : pulls.length === 1 ? t("pullRequests.countClosedOne", { count: pulls.length }) : t("pullRequests.countClosedOther", { count: pulls.length })}${hasNext ? t("common.scrollForMoreSuffix") : ""}`}
                            {filter === "closed" && <span>{t("pullRequests.includesMerged")}</span>}
                          </p>
                        )}
                      </div>
                    )}

                    {loading && !selected && !dataLoaded ? (
                      <RepositoryLoading label={t("pullRequests.loading")} />
                    ) : (
                      !error &&
                      (dataLoaded || Boolean(selected)) && (
                        <div className="workspace-page-enter" style={{ animationDelay: "170ms" }}>
                          {selected ? (
                            <PullRequestDetail
                              pull={selected}
                              vmUuid={browser.uuid}
                              repoPath={path}
                              repoKey={repoKey}
                              repoName={
                                browser.repository?.github_repository ||
                                browser.repository?.name ||
                                t("common.repositoryFallback")
                              }
                              onBack={() => selectPull(null)}
                              onListRefresh={refresh}
                            />
                          ) : !filteredPulls.length ? (
                            <RepositoryEmptyState
                              title={
                                query.trim()
                                  ? t("pullRequests.noMatchingTitle")
                                  : filter === "open"
                                    ? t("pullRequests.noOpenTitle")
                                    : t("pullRequests.noClosedTitle")
                              }
                              description={
                                query.trim()
                                  ? t("pullRequests.noMatchingDesc")
                                  : filter === "open"
                                    ? t("pullRequests.noOpenDesc")
                                    : t("pullRequests.noClosedDesc")
                              }
                            >
                              {query.trim() ? (
                                <Button variant="outline" size="sm" onClick={() => setQuery("")}>
                                  {t("common.clearSearch")}
                                </Button>
                              ) : (
                                filter === "open" &&
                                canCreatePr && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setCreatePrSeed({});
                                      setCreatePrOpen(true);
                                    }}
                                  >
                                    <LuPlus />
                                    {t("pullRequests.newPrBtn")}
                                  </Button>
                                )
                              )}
                            </RepositoryEmptyState>
                          ) : (
                            <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
                              {filteredPulls.map((pull) => {
                                const aiSession = repoKey
                                  ? aiSessions[buildGitAISessionKey("pr", repoKey, pull.number)]
                                  : undefined;
                                return (
                                  <li key={pull.number}>
                                    <button
                                      type="button"
                                      onClick={() => selectPull(pull)}
                                      className="group relative flex w-full min-w-0 items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-offset-[-2px] sm:gap-4 sm:px-5"
                                    >
                                      <span
                                        className={cn(
                                          "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                                          pull.state === "open"
                                            ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                                            : pull.state === "merged"
                                              ? "bg-violet-500/10 text-violet-600 dark:text-violet-400"
                                              : "bg-muted text-muted-foreground"
                                        )}
                                      >
                                        {pull.state === "merged" ? (
                                          <LuGitMerge aria-hidden className="h-4 w-4" />
                                        ) : (
                                          <LuGitPullRequest aria-hidden className="h-4 w-4" />
                                        )}
                                      </span>
                                      <span className="min-w-0 flex-1">
                                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                          <span className="min-w-0 break-words text-sm font-semibold leading-6 transition-colors group-hover:text-primary">
                                            {pull.title}
                                          </span>
                                          {pull.labels?.map((label) => (
                                            <span
                                              key={label.name}
                                              className="inline-flex items-center rounded-full border px-2 py-px text-[10px] font-medium"
                                              style={labelChipStyle(label.color)}
                                            >
                                              {label.name}
                                            </span>
                                          ))}
                                        </span>
                                        <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-muted-foreground">
                                          <span className="font-mono">#{pull.number}</span>
                                          <span className="inline-flex items-center gap-1.5 break-all">
                                            <UserAvatar
                                              name={pull.author || "?"}
                                              src={pull.author_avatar}
                                              className="h-4 w-4"
                                            />
                                            <span className="font-medium text-foreground/80">
                                              {pull.author || t("common.unknownAuthor")}
                                            </span>
                                          </span>
                                          <RepositoryTimestamp value={pull.updated_at} />
                                          <BranchComparison head={pull.head} base={pull.base} />
                                          <PullSignals
                                            status={pullStatuses[String(pull.number)]}
                                            draft={pull.state === "draft" || Boolean(pull.draft && pull.state === "open")}
                                          />
                                        </span>

                                        <span className="mt-2 flex flex-wrap items-center gap-2 empty:hidden sm:hidden">
                                          {filter === "closed" && <PullStatus state={pull.state} />}
                                          <GitAISessionBadge session={aiSession} />
                                        </span>
                                      </span>

                                      <div className="hidden shrink-0 items-center gap-3 pt-1 sm:flex">
                                        {pull.assignees && pull.assignees.length > 0 && (
                                          <div className="flex -space-x-1.5 overflow-hidden">
                                            {pull.assignees.slice(0, 3).map((assignee) => (
                                              <UserAvatar
                                                key={assignee.login}
                                                name={assignee.login}
                                                src={assignee.avatar_url}
                                                title={t("common.assignedTo", { login: assignee.login })}
                                                className="h-5 w-5 ring-2 ring-card"
                                              />
                                            ))}
                                          </div>
                                        )}

                                        {typeof pull.comments === "number" && pull.comments > 0 && (
                                          <span
                                            className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
                                            title={t("common.commentsCount", { count: pull.comments })}
                                          >
                                            <LuMessageSquare className="h-3.5 w-3.5" />
                                            <span>{pull.comments}</span>
                                          </span>
                                        )}

                                        <GitAISessionBadge session={aiSession} />
                                        {filter === "closed" && <PullStatus state={pull.state} />}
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

                          {!selected && hasNext && (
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
                                    onClick={() => setLoadMoreError(null)}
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
                                  {loadingMore ? t("pullRequests.loadingMore") : t("pullRequests.scrollForMore")}
                                </span>
                              )}
                            </div>
                          )}
                          {!selected && !hasNext && pulls.length > 5 && (
                            <p className="py-4 text-center text-xs text-muted-foreground/60">
                              {filter === "open"
                                ? t("pullRequests.allOpenLoaded")
                                : t("pullRequests.allClosedLoaded")}
                            </p>
                          )}
                        </div>
                      )
                    )}
                  </>
                )
              )}
            </>
        </div>
      </div>

      {canCreatePr && browser.uuid && path && (
        <CreatePullRequestDialog
          open={createPrOpen}
          onOpenChange={setCreatePrOpen}
          vmUuid={browser.uuid}
          repoPath={path}
          repoName={browser.repository?.github_repository || browser.repository?.name || ""}
          initialHead={createPrSeed.head}
          initialTitle={createPrSeed.title}
          initialBody={createPrSeed.body}
          onCreated={(pr) => {
            refresh();
            selectPull(pr, "open");
          }}
        />
      )}
    </main>
  );
}

function PullRequestDetail({
  pull,
  vmUuid,
  repoPath,
  repoKey,
  repoName,
  onBack,
  onListRefresh,
}: {
  pull: PullRequest;
  vmUuid?: string;
  repoPath?: string;
  repoKey: string;
  repoName: string;
  onBack: () => void;
  onListRefresh: () => void;
}) {
  const { t } = useTranslation("git");
  const [activeTab, setActiveTab] = useState<"overview" | "files" | "commits" | "checks">("overview");
  const [checkingOut, setCheckingOut] = useState(false);
  const [reviewComposerOpen, setReviewComposerOpen] = useState(false);
  const [detailRefreshTick, setDetailRefreshTick] = useState(0);

  const sessionKey = buildGitAISessionKey("pr", repoKey || repoPath || "", pull.number);
  const aiSession = useGitAISessionsStore((state) => state.sessions[sessionKey]);
  const activeMode = aiSession?.mode || null;
  const [launch, setLaunch] = useState<{ mode: AIStudioMode; prompt: string } | null>(null);
  const isGeneratingAi = isGitAISessionActiveStatus(aiSession?.status);

  // Detailed info & inline edit
  const [detail, setDetail] = useState<PullRequestDetailData | null>(null);
  const [editingPr, setEditingPr] = useState(false);
  const [draftPrTitle, setDraftPrTitle] = useState("");
  const [draftPrBody, setDraftPrBody] = useState("");
  const [previewPrBody, setPreviewPrBody] = useState(false);
  const [savingPr, setSavingPr] = useState(false);

  // Files
  const [files, setFiles] = useState<PullRequestFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});

  // Commits
  const [commits, setCommits] = useState<PullRequestCommit[]>([]);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [commitsError, setCommitsError] = useState<string | null>(null);

  // Comments & Reviews
  const [comments, setComments] = useState<PullRequestComment[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [reviews, setReviews] = useState<PullRequestReview[]>([]);
  const [newCommentBody, setNewCommentBody] = useState("");
  const [newCommentPreview, setNewCommentPreview] = useState(false);
  const [postingComment, setPostingComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState("");
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);

  // Checks
  const [checks, setChecks] = useState<PullRequestCheck[]>([]);
  const [loadingChecks, setLoadingChecks] = useState(false);
  const [checksError, setChecksError] = useState<string | null>(null);
  const [checksHeadSha, setChecksHeadSha] = useState<string | null>(null);

  // Copy states
  const [copiedBranch, setCopiedBranch] = useState(false);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  const refreshAllDetail = useCallback(() => {
    setDetailRefreshTick((v) => v + 1);
    onListRefresh();
  }, [onListRefresh]);

  useEffect(() => {
    if (!vmUuid || !repoPath || !pull.number) return;
    const controller = new AbortController();
    repositoryRequest<PullRequestDetailResponse>(
      vmUuid,
      `github/pull-requests/${pull.number}`,
      { path: repoPath },
      controller.signal
    )
      .then((res) => {
        if (!controller.signal.aborted && res.pull_request) {
          setDetail(res.pull_request);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [vmUuid, repoPath, pull.number, detailRefreshTick]);

  useEffect(() => {
    if (!vmUuid || !repoPath || !pull.number) return;
    const controller = new AbortController();
    setLoadingFiles(true);
    setFilesError(null);
    repositoryRequest<PullRequestFilesResponse>(
      vmUuid,
      `github/pull-requests/${pull.number}/files`,
      { path: repoPath },
      controller.signal
    )
      .then((res) => {
        if (!controller.signal.aborted) {
          const list = res.files || [];
          setFiles(list);
          const initialExpanded: Record<string, boolean> = {};
          list.slice(0, 5).forEach((f) => {
            initialExpanded[f.filename] = true;
          });
          setExpandedFiles(initialExpanded);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setFilesError(repositoryError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFiles(false);
      });
    return () => controller.abort();
  }, [vmUuid, repoPath, pull.number, detailRefreshTick]);

  useEffect(() => {
    if (!vmUuid || !repoPath || !pull.number) return;
    const controller = new AbortController();
    setLoadingCommits(true);
    setCommitsError(null);
    repositoryRequest<PullRequestCommitsResponse>(
      vmUuid,
      `github/pull-requests/${pull.number}/commits`,
      { path: repoPath },
      controller.signal
    )
      .then((res) => {
        if (!controller.signal.aborted) setCommits(res.commits || []);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setCommitsError(repositoryError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCommits(false);
      });
    return () => controller.abort();
  }, [vmUuid, repoPath, pull.number, detailRefreshTick]);

  const fetchCommentsAndReviews = useCallback(() => {
    if (!vmUuid || !repoPath || !pull.number) return;
    setLoadingComments(true);
    setCommentsError(null);
    Promise.allSettled([
      repositoryRequest<PullRequestCommentsResponse>(vmUuid, `github/pull-requests/${pull.number}/comments`, {
        path: repoPath,
      }),
      listPullRequestReviews(vmUuid, pull.number, repoPath),
    ])
      .then(([commentsRes, reviewsRes]) => {
        if (commentsRes.status === "fulfilled") {
          setComments(commentsRes.value.comments || []);
        } else {
          setCommentsError(repositoryError(commentsRes.reason));
        }
        if (reviewsRes.status === "fulfilled") {
          setReviews(reviewsRes.value.reviews || []);
        }
      })
      .finally(() => {
        setLoadingComments(false);
      });
  }, [vmUuid, repoPath, pull.number]);

  useEffect(() => {
    fetchCommentsAndReviews();
  }, [fetchCommentsAndReviews, detailRefreshTick]);

  const fetchChecks = useCallback(() => {
    if (!vmUuid || !repoPath || !pull.number) return;
    setLoadingChecks(true);
    setChecksError(null);
    const headSha = detail?.head_sha || pull.head_sha;
    repositoryRequest<PullRequestChecksResponse>(
      vmUuid,
      `github/pull-requests/${pull.number}/checks`,
      headSha ? { path: repoPath, ref: headSha } : { path: repoPath }
    )
      .then((res) => {
        setChecks(res.checks || []);
        setChecksHeadSha(res.head_sha || null);
      })
      .catch((err) => {
        setChecksError(repositoryError(err));
      })
      .finally(() => {
        setLoadingChecks(false);
      });
  }, [vmUuid, repoPath, pull.number, detail?.head_sha, pull.head_sha]);

  useEffect(() => {
    fetchChecks();
  }, [fetchChecks, detailRefreshTick]);

  const currentPull: PullRequestDetailData = detail || pull;

  const startEditingPr = () => {
    setDraftPrTitle(currentPull.title);
    setDraftPrBody(currentPull.body || "");
    setPreviewPrBody(false);
    setEditingPr(true);
  };

  const savePrEdit = async () => {
    if (!vmUuid || !repoPath || !draftPrTitle.trim() || savingPr) return;
    setSavingPr(true);
    try {
      const res = await updatePullRequest(vmUuid, currentPull.number, {
        path: repoPath,
        title: draftPrTitle.trim(),
        body: draftPrBody,
      });
      if (res.pull_request) setDetail(res.pull_request);
      setEditingPr(false);
      onListRefresh();
      toaster.create({ title: t("pullRequests.updatedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSavingPr(false);
    }
  };

  const submitGeneralComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vmUuid || !repoPath || !newCommentBody.trim() || postingComment) return;
    setPostingComment(true);
    try {
      const res = await addPullRequestComment(vmUuid, currentPull.number, {
        path: repoPath,
        body: newCommentBody.trim(),
      });
      setComments((prev) => [...prev, res.comment]);
      setNewCommentBody("");
      setNewCommentPreview(false);
      toaster.create({ title: t("pullRequests.commentAddedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingComment(false);
    }
  };

  const saveCommentUpdate = async (comment: PullRequestComment) => {
    if (!vmUuid || !repoPath || !editingCommentBody.trim() || savingCommentEdit) return;
    setSavingCommentEdit(true);
    try {
      const res = await updatePullRequestComment(vmUuid, currentPull.number, comment.id, {
        path: repoPath,
        body: editingCommentBody.trim(),
        type: comment.type || "issue_comment",
      });
      setComments((prev) => prev.map((c) => (c.id === comment.id ? { ...c, ...res.comment } : c)));
      setEditingCommentId(null);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSavingCommentEdit(false);
    }
  };

  const removeComment = async (comment: PullRequestComment) => {
    if (!vmUuid || !repoPath) return;
    try {
      await deletePullRequestComment(vmUuid, currentPull.number, comment.id, {
        path: repoPath,
        type: comment.type || "issue_comment",
      });
      setComments((prev) => prev.filter((c) => c.id !== comment.id));
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    }
  };

  const handleCopyBranch = () => {
    navigator.clipboard.writeText(currentPull.head);
    setCopiedBranch(true);
    toaster.create({ title: t("pullRequests.copiedBranch", { branch: currentPull.head }), type: "success" });
    setTimeout(() => setCopiedBranch(false), 2000);
  };

  const handleCheckoutBranch = async () => {
    if (!vmUuid || !repoPath) return;
    setCheckingOut(true);
    try {
      const status = await repositoryMutation<RepositoryStatus>(vmUuid, "git/switch", {
        path: repoPath,
        branch: currentPull.head,
        fetch: true,
      });
      toaster.create({
        title: t("pullRequests.checkedOutBranch", { branch: status.branch }),
        description: t("pullRequests.workspaceOnBranch", { branch: status.branch }),
        type: "success",
      });
    } catch (err) {
      const cmd = `git fetch origin pull/${currentPull.number}/head:${currentPull.head} && git checkout ${currentPull.head}`;
      navigator.clipboard.writeText(cmd);
      toaster.create({
        title: t("pullRequests.checkoutFailedCopied"),
        description: repositoryError(err),
        type: "info",
      });
    } finally {
      setCheckingOut(false);
    }
  };

  const failingChecks = checks.filter((c) => c.conclusion === "failure" || c.conclusion === "timed_out");

  const buildPRContextText = () => {
    let commentsText = "";
    if (comments && comments.length > 0) {
      commentsText =
        "\n\n**Pull Request Discussion & Review Comments:**\n" +
        comments
          .slice(0, 15)
          .map(
            (c) =>
              `> **@${c.author}** ${c.type === "review_comment" ? `(on \`${c.path || ""}:${c.line || ""}\`)` : ""} commented:\n> ${c.body.replace(/\n/g, "\n> ")}`
          )
          .join("\n\n");
    }
    let filesText = "";
    if (files && files.length > 0) {
      filesText =
        "\n\n**Changed Files:**\n" +
        files
          .slice(0, 25)
          .map((f) => `- \`${f.filename}\` (${f.status}, +${f.additions} -${f.deletions})`)
          .join("\n");
    }
    let checksText = "";
    if (failingChecks.length > 0) {
      checksText =
        "\n\n**Failing CI Checks:**\n" +
        failingChecks.map((c) => `- **${c.name}**: ${c.conclusion}`).join("\n");
    }
    return { commentsText, filesText, checksText };
  };

  const buildPRPrompt = (
    mode: AIStudioMode,
    failedCheck?: PullRequestCheck,
    failedCheckLogs?: string
  ) => {
    const { commentsText, filesText, checksText } = buildPRContextText();
    if (mode === "pr-review") {
      const patchesPreview = files
        .slice(0, 10)
        .filter((f) => f.patch)
        .map((f) => `### \`${f.filename}\`\n\`\`\`diff\n${(f.patch || "").slice(0, 1500)}\n\`\`\``)
        .join("\n\n");
      return (
        `Please perform a thorough code review of GitHub Pull Request #${currentPull.number} (${currentPull.title}) in \`${repoPath || "/workspace"}\` (${repoName}):\n\n` +
        `**Branches:** \`${currentPull.head}\` → \`${currentPull.base}\`\n` +
        (currentPull.body ? `**Description:**\n${currentPull.body}\n\n` : "") +
        filesText +
        checksText +
        commentsText +
        (patchesPreview ? `\n\n**Key File Patches:**\n${patchesPreview}` : "") +
        `\n\nProvide a concise, actionable code review covering:\n1. Summary of changes\n2. Potential bugs, edge cases, or security issues\n3. Concrete suggestions for improvement (without modifying files unless asked).`
      );
    }
    if (mode === "pr-fix-ci" && failedCheck) {
      return (
        `CI check **"${failedCheck.name}"** failed (${failedCheck.conclusion}) on Pull Request #${currentPull.number} (${currentPull.title}, branch \`${currentPull.head}\`) in \`${repoPath || "/workspace"}\` (${repoName}).\n\n` +
        (failedCheckLogs ? `${failedCheckLogs}\n\n` : "") +
        filesText +
        `\n\nPlease investigate the codebase in \`${repoPath || "/workspace"}\`, diagnose why "${failedCheck.name}" is failing from the logs above, apply the fix directly to the files, and verify the fix passes.`
      );
    }
    return (
      `Please help resolve feedback and issues on GitHub Pull Request #${currentPull.number} (${currentPull.title}) in \`${repoPath || "/workspace"}\` (${repoName}):\n\n` +
      `**Branches:** \`${currentPull.head}\` into \`${currentPull.base}\`\n` +
      (currentPull.body ? `**Description:**\n${currentPull.body}\n\n` : "") +
      filesText +
      checksText +
      commentsText +
      `\n\nPlease inspect the changed files in \`${repoPath || "/workspace"}\`, address any requested review feedback, failing checks, or bugs directly in the code, run relevant tests to verify, and summarize your fixes.`
    );
  };

  const startPRAgent = (mode: AIStudioMode, basePrompt: string, choice: AIAgentLaunchChoice) => {
    if (!vmUuid || !repoPath) return;
    const review = mode === "pr-review";
    const finish = review
      ? `\n\n## Instructions\n` +
        `- Read the full diff with \`gh pr diff ${currentPull.number}\` and inspect the code. Do not modify files, commit or push.\n` +
        `- When done, publish your review on the pull request with \`gh pr review ${currentPull.number} --comment --body-file <file>\`, ` +
        `and give the same review as your final answer.`
      : `\n\n## Instructions\n` +
        `- You are working on the pull request branch \`${currentPull.head}\`. Keep all changes on it.\n` +
        `- Commit your work with clear messages and push the branch so the pull request updates. Do not open a new pull request.\n` +
        `- Finish with a short summary of what you changed as your final answer.`;
    const extra = choice.instructions ? `\n\n## Additional instructions from the user\n${choice.instructions}` : "";
    void launchGitAISession({
      kind: "pr",
      repoKey: repoKey || repoPath,
      number: currentPull.number,
      title: currentPull.title,
      mode,
      projectUuid: vmUuid,
      prompt: basePrompt + finish + extra,
      model: choice.model,
      agentLabel: choice.agentLabel,
      modelLabel: choice.modelLabel,
      ...(review ? {} : { branch: currentPull.head, branchFetch: true }),
    });
  };

  const handleCopySha = (sha: string) => {
    navigator.clipboard.writeText(sha);
    setCopiedSha(sha);
    toaster.create({ title: t("pullRequests.shaCopied"), type: "success" });
    setTimeout(() => setCopiedSha(null), 2000);
  };

  const toggleFile = (filename: string) => {
    setExpandedFiles((prev) => ({ ...prev, [filename]: !prev[filename] }));
  };

  const toggleAllFiles = (expand: boolean) => {
    const next: Record<string, boolean> = {};
    files.forEach((f) => {
      next[f.filename] = expand;
    });
    setExpandedFiles(next);
  };

  const totalAdditions = detail?.additions ?? files.reduce((acc, f) => acc + (f.additions || 0), 0);
  const totalDeletions = detail?.deletions ?? files.reduce((acc, f) => acc + (f.deletions || 0), 0);
  const totalChangedFiles = detail?.changed_files ?? files.length;
  const totalCommitsCount = detail?.commits_count ?? commits.length;

  const checkCounts = checks.reduce(
    (acc, check) => {
      if (check.status !== "completed") acc.pending += 1;
      else if (["failure", "timed_out", "cancelled", "action_required"].includes(check.conclusion || "")) acc.failed += 1;
      else acc.passed += 1;
      return acc;
    },
    { failed: 0, pending: 0, passed: 0 }
  );
  const mergeState = currentPull.state === "open" || currentPull.state === "draft"
    ? mergeReadiness(detail?.mergeable, detail?.mergeable_state)
    : null;

  const tabs = [
    {
      id: "overview" as const,
      label: t("pullRequests.tabs.overview"),
      icon: LuMessageSquare,
      count: comments.length + reviews.filter((r) => r.body || r.state !== "COMMENTED").length,
    },
    {
      id: "files" as const,
      label: t("pullRequests.tabs.filesChanged"),
      icon: LuFileCode,
      count: totalChangedFiles,
    },
    {
      id: "commits" as const,
      label: t("pullRequests.tabs.commits"),
      icon: LuGitCommitHorizontal,
      count: totalCommitsCount,
    },
    {
      id: "checks" as const,
      label: t("pullRequests.tabs.checks"),
      icon: LuCircleCheck,
      count: checks.length,
    },
  ];

  return (
    <div className="workspace-page-enter space-y-6">
      {/* Top action bar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={onBack}
            className="-ml-2 text-muted-foreground hover:text-foreground"
          >
            <LuArrowLeft className="mr-1.5 h-4 w-4" />
            {t("pullRequests.backToList")}
          </Button>

          <div className="flex flex-wrap items-center gap-2">
            {!editingPr && (
              <Button
                variant="ghost"
                size="sm"
                onClick={startEditingPr}
                title={t("issues.edit")}
                aria-label={t("issues.edit")}
                className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <LuPencil className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">{t("issues.edit")}</span>
              </Button>
            )}

            <Button
              variant="ghost"
              size="sm"
              disabled={checkingOut}
              onClick={() => void handleCheckoutBranch()}
              title={t("pullRequests.checkoutBranchTitle", { branch: currentPull.head })}
              aria-label={t("pullRequests.checkoutBranch")}
              className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              {checkingOut ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuGitBranch className="h-3.5 w-3.5" />
              )}
              <span className="hidden xl:inline">{t("pullRequests.checkoutBranch")}</span>
            </Button>

            {vmUuid && repoPath && (
              <Button
                variant="outline"
                size="sm"
                aria-expanded={reviewComposerOpen}
                onClick={() => setReviewComposerOpen((value) => !value)}
                className="gap-1.5 text-xs font-medium"
              >
                <LuEye className="h-3.5 w-3.5" />
                <span>{t("pullRequests.submitReviewBtn")}</span>
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={() => setLaunch({ mode: "pr-review", prompt: buildPRPrompt("pr-review") })}
              disabled={isGeneratingAi || !vmUuid || !repoPath}
              className="gap-1.5 border-indigo-500/30 bg-indigo-500/5 text-xs font-medium text-indigo-600 hover:bg-indigo-500/15 dark:text-indigo-400"
            >
              {isGeneratingAi && activeMode === "pr-review" ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuSparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {isGeneratingAi && activeMode === "pr-review"
                  ? t("pullRequests.generatingReview")
                  : t("pullRequests.aiReview")}
              </span>
            </Button>

            <Button
              size="sm"
              onClick={() => setLaunch({ mode: "pr-fix", prompt: buildPRPrompt("pr-fix") })}
              disabled={isGeneratingAi || !vmUuid || !repoPath}
              className="gap-1.5 bg-gradient-to-r from-indigo-500 to-purple-600 text-white shadow-xs hover:from-indigo-600 hover:to-purple-700"
            >
              {isGeneratingAi && (activeMode === "pr-fix" || activeMode === "pr-fix-ci") ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuSparkles className="h-3.5 w-3.5" />
              )}
              <span>
                {isGeneratingAi && (activeMode === "pr-fix" || activeMode === "pr-fix-ci")
                  ? t("pullRequests.fixingWithAi")
                  : t("pullRequests.fixWithAi")}
              </span>
            </Button>
          </div>
        </div>

        {/* In-app Submit Code Review Composer */}
        <PullRequestReviewComposer
          vmUuid={vmUuid}
          repoPath={repoPath}
          pullNumber={currentPull.number}
          headSha={currentPull.head_sha}
          open={reviewComposerOpen}
          onOpenChange={setReviewComposerOpen}
          onReviewSubmitted={(rev) => {
            setReviews((prev) => [...prev, rev]);
            refreshAllDetail();
          }}
        />
      </div>

      <AIAgentLaunchDialog
        open={launch !== null}
        onOpenChange={(open) => !open && setLaunch(null)}
        mode={launch?.mode || "pr-review"}
        targetLabel={t("aiLaunch.prTarget", { number: currentPull.number })}
        targetTitle={currentPull.title}
        branch={currentPull.head}
        onStart={(choice) => {
          if (launch) startPRAgent(launch.mode, launch.prompt, choice);
        }}
      />

      {/* Hero Header Card */}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="space-y-4 border-b border-border bg-muted/20 p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <PullStatus state={currentPull.state} />
            <span className="text-xs text-muted-foreground/60">·</span>
            <span className="font-mono text-xs text-muted-foreground">
              {t("pullRequests.prNumber", { number: currentPull.number })}
            </span>
            {mergeState && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium",
                  mergeState === "clean"
                    ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                    : mergeState === "conflicts" || mergeState === "blocked"
                      ? "border-rose-500/20 bg-rose-500/10 text-rose-600 dark:text-rose-400"
                      : mergeState === "unknown" || mergeState === "draft"
                        ? "border-border bg-muted/50 text-muted-foreground"
                        : "border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                )}
              >
                {t(MERGE_STATE_LABELS[mergeState])}
              </span>
            )}
            <a
              href={currentPull.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t("common.openOnGithub")}
            >
              <span>GitHub</span>
              <LuExternalLink className="h-3 w-3" />
            </a>
          </div>

          {editingPr ? (
            <Input
              value={draftPrTitle}
              maxLength={256}
              autoFocus
              onChange={(e) => setDraftPrTitle(e.target.value)}
              className="h-10 text-base font-semibold"
            />
          ) : (
            <h2 className="break-words text-xl font-semibold leading-snug tracking-tight sm:text-2xl">
              {currentPull.title}
            </h2>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 break-all font-medium text-foreground">
              <UserAvatar name={currentPull.author || "?"} src={currentPull.author_avatar} className="h-5 w-5" />
              {currentPull.author || t("common.unknownAuthor")}
            </span>
            <span className="text-muted-foreground">
              {t("pullRequests.wantsToMergeInto")}
            </span>
            <span className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-foreground">
              {currentPull.base}
            </span>
            <span className="text-muted-foreground">
              {t("pullRequests.fromBranch")}
            </span>
            <button
              type="button"
              onClick={handleCopyBranch}
              className="inline-flex items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-foreground hover:bg-muted"
              title={t("pullRequests.copyBranchTitle")}
            >
              <span>{currentPull.head}</span>
              {copiedBranch ? (
                <LuCheck className="h-3 w-3 text-emerald-500" />
              ) : (
                <LuCopy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>
            <span className="text-muted-foreground/40" aria-hidden>
              ·
            </span>
            <RepositoryTimestamp
              value={currentPull.created_at || currentPull.updated_at}
              prefix={t("timestamps.openedPrefix")}
            />
            <span className="text-muted-foreground/40" aria-hidden>
              ·
            </span>
            <RepositoryTimestamp value={currentPull.updated_at} prefix={t("timestamps.updatedPrefix")} />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-muted/60 px-2.5 py-1 font-mono">
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">+{totalAdditions}</span>
              <span className="font-semibold text-rose-600 dark:text-rose-400">−{totalDeletions}</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-muted/40 px-2.5 py-1 text-muted-foreground">
              <LuFileCode className="h-3.5 w-3.5" />
              <span>
                {totalChangedFiles === 1
                  ? t("pullRequests.filesChangedOne", { count: totalChangedFiles })
                  : t("pullRequests.filesChangedOther", { count: totalChangedFiles })}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 rounded-md bg-muted/40 px-2.5 py-1 text-muted-foreground">
              <LuGitCommitHorizontal className="h-3.5 w-3.5" />
              <span>
                {totalCommitsCount === 1
                  ? t("pullRequests.commitsCountOne", { count: totalCommitsCount })
                  : t("pullRequests.commitsCountOther", { count: totalCommitsCount })}
              </span>
            </span>
            {checks.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab("checks")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors hover:brightness-95",
                  checkCounts.failed > 0
                    ? "bg-rose-500/10 text-rose-700 dark:text-rose-400"
                    : checkCounts.pending > 0
                      ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                      : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                )}
              >
                {checkCounts.failed > 0 ? (
                  <LuCircleX aria-hidden className="h-3.5 w-3.5" />
                ) : checkCounts.pending > 0 ? (
                  <LuCircleDot aria-hidden className="h-3.5 w-3.5 motion-safe:animate-pulse" />
                ) : (
                  <LuCircleCheck aria-hidden className="h-3.5 w-3.5" />
                )}
                <span>
                  {checkCounts.failed > 0
                    ? t("pullRequests.checksBreakdown.failed", { failed: checkCounts.failed, total: checks.length })
                    : checkCounts.pending > 0
                      ? t("pullRequests.checksBreakdown.pending", { pending: checkCounts.pending, total: checks.length })
                      : t("pullRequests.checksBreakdown.passed", { total: checks.length })}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Tab navigation bar */}
        <div className="flex overflow-x-auto border-b border-border bg-card px-4 sm:px-6">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "relative inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-xs font-medium transition-colors",
                  isActive
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className={cn("h-4 w-4", isActive ? "text-primary" : "text-muted-foreground")} />
                <span>{tab.label}</span>
                {tab.id === "checks" && checkCounts.failed > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/10 px-1.5 font-mono text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                    <LuCircleX aria-hidden className="h-3 w-3" />
                    {checkCounts.failed}/{tab.count}
                  </span>
                ) : typeof tab.count === "number" && tab.count > 0 && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0.2 font-mono text-[10px]",
                      isActive ? "bg-primary/10 font-semibold text-primary" : "bg-muted text-muted-foreground"
                    )}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Tab Content and Sidebar */}
        <div className="grid grid-cols-1 gap-6 p-5 sm:p-6 lg:grid-cols-4">
          <div className="min-w-0 space-y-6 lg:col-span-3">
            {/* OVERVIEW TAB */}
            {activeTab === "overview" && (
              <div className="space-y-6">
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {t("common.description")}
                    </h3>
                    {editingPr && (
                      <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                        {([false, true] as const).map((isPrev) => (
                          <button
                            key={String(isPrev)}
                            type="button"
                            onClick={() => setPreviewPrBody(isPrev)}
                            className={cn(
                              "rounded-md px-2.5 py-0.5 text-[11px] font-medium",
                              previewPrBody === isPrev
                                ? "bg-card text-foreground shadow-sm"
                                : "text-muted-foreground"
                            )}
                          >
                            {isPrev ? t("issues.preview") : t("issues.write")}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {editingPr ? (
                    <div className="space-y-2">
                      {previewPrBody ? (
                        <div className="min-h-[10rem] rounded-xl border border-border bg-card p-4 text-sm leading-relaxed">
                          <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>
                            {draftPrBody || t("issues.nothingToPreview")}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <Textarea
                          rows={9}
                          value={draftPrBody}
                          onChange={(e) => setDraftPrBody(e.target.value)}
                          className="resize-y"
                        />
                      )}
                      <div className="flex justify-end gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={savingPr}
                          onClick={() => setEditingPr(false)}
                          className="text-xs"
                        >
                          {t("issues.cancel")}
                        </Button>
                        <Button
                          size="sm"
                          loading={savingPr}
                          disabled={!draftPrTitle.trim()}
                          onClick={() => void savePrEdit()}
                          className="text-xs"
                        >
                          {t("issues.save")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="min-w-0 break-words rounded-xl border border-border/70 bg-card p-4 text-sm leading-7 sm:p-5 [&_a]:text-primary [&_a]:underline [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-primary/30 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:mb-3 [&_h2]:mt-5 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mb-2 [&_h3]:mt-4 [&_h3]:font-semibold [&_hr]:my-5 [&_hr]:border-border [&_li]:my-1 [&_ol]:mb-4 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-4 [&_pre]:my-4 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/50 [&_pre]:p-4 [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_th]:border [&_th]:border-border [&_th]:bg-muted/50 [&_th]:px-3 [&_th]:py-2 [&_ul]:mb-4 [&_ul]:list-disc [&_ul]:pl-5 [&_ul.contains-task-list]:list-none [&_ul.contains-task-list]:pl-1 [&_li.task-list-item]:list-none [&_li.task-list-item_input]:mr-2">
                      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>
                        {currentPull.body || t("common.noDescription")}
                      </ReactMarkdown>
                    </div>
                  )}
                </div>

                {/* Reviews Summary Cards */}
                {reviews.filter((r) => r.body || r.state !== "COMMENTED").length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {t("pullRequests.reviewsTitle")}
                    </h3>
                    {reviews
                      .filter((r) => r.body || r.state !== "COMMENTED")
                      .map((rev) => {
                        const isApproved = rev.state === "APPROVED";
                        const isChanges = rev.state === "CHANGES_REQUESTED";
                        return (
                          <div
                            key={rev.id}
                            className={cn(
                              "overflow-hidden rounded-xl border bg-card",
                              isApproved
                                ? "border-emerald-500/30"
                                : isChanges
                                  ? "border-rose-500/30"
                                  : "border-border"
                            )}
                          >
                            <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5 text-xs">
                              <div className="flex items-center gap-2">
                                {rev.author_avatar ? (
                                  <img src={rev.author_avatar} alt={rev.author} className="h-4 w-4 rounded-full" />
                                ) : (
                                  <LuUser className="h-3.5 w-3.5 text-muted-foreground" />
                                )}
                                <span className="font-semibold text-foreground">@{rev.author}</span>
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold",
                                    isApproved
                                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                      : isChanges
                                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                        : "bg-muted text-muted-foreground"
                                  )}
                                >
                                  {isApproved ? (
                                    <LuCircleCheck className="h-3 w-3" />
                                  ) : isChanges ? (
                                    <LuCircleX className="h-3 w-3" />
                                  ) : null}
                                  {isApproved
                                    ? t("pullRequests.reviewStates.approved")
                                    : isChanges
                                      ? t("pullRequests.reviewStates.changesRequested")
                                      : t("pullRequests.reviewStates.commented")}
                                </span>
                              </div>
                              {rev.submitted_at && <RepositoryTimestamp value={rev.submitted_at} prefix="" />}
                            </div>
                            {rev.body && (
                              <div className="prose prose-sm dark:prose-invert max-w-none p-4 text-sm leading-relaxed">
                                <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>
                                  {rev.body}
                                </ReactMarkdown>
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}

                {/* Comments & Discussion */}
                <div className="space-y-4 pt-2">
                  <div className="flex items-center justify-between">
                    <h3 className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <LuMessageSquare className="h-3.5 w-3.5" />
                      <span>{t("pullRequests.discussionTitle")}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-foreground">
                        {loadingComments ? "…" : comments.length}
                      </span>
                    </h3>

                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={loadingComments}
                      onClick={fetchCommentsAndReviews}
                      className="h-7 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <LuRefreshCw className={cn("mr-1 h-3 w-3", loadingComments && "animate-spin")} />
                      {t("common.refresh")}
                    </Button>
                  </div>

                  {loadingComments && comments.length === 0 ? (
                    <div className="rounded-xl border border-border bg-card/50 p-6 text-center">
                      <RepositoryLoading label={t("common.loadingComments")} />
                    </div>
                  ) : commentsError ? (
                    <div
                      role="alert"
                      className="flex items-center justify-between rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
                    >
                      <span>{commentsError}</span>
                      <Button variant="outline" size="sm" onClick={fetchCommentsAndReviews} className="text-xs">
                        {t("common.retry")}
                      </Button>
                    </div>
                  ) : comments.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
                      <LuMessageSquare className="mb-2 h-5 w-5 text-muted-foreground/40" />
                      <p>{t("pullRequests.noComments")}</p>
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {comments.map((comment) => (
                        <div
                          key={`${comment.type}-${comment.id}`}
                          className="overflow-hidden rounded-xl border border-border bg-card transition-shadow hover:shadow-xs"
                        >
                          <div className="flex items-center justify-between border-b border-border bg-muted/20 px-4 py-2.5 text-xs">
                            <div className="flex min-w-0 items-center gap-2">
                              {comment.author_avatar ? (
                                <img
                                  src={comment.author_avatar}
                                  alt={comment.author}
                                  className="h-4 w-4 shrink-0 rounded-full object-cover"
                                />
                              ) : (
                                <LuUser className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              )}
                              <span className="truncate font-semibold text-foreground">@{comment.author}</span>
                              {comment.type === "review_comment" && (
                                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                  {t("pullRequests.reviewCommentBadge")}
                                </span>
                              )}
                              <span className="text-muted-foreground/50" aria-hidden>
                                ·
                              </span>
                              <RepositoryTimestamp value={comment.created_at} prefix="" />
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCommentId(comment.id);
                                  setEditingCommentBody(comment.body);
                                }}
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                title={t("issues.edit")}
                              >
                                <LuPencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void removeComment(comment)}
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                                title={t("explorer.delete")}
                              >
                                <LuTrash2 className="h-3 w-3" />
                              </button>
                            </div>
                          </div>

                          {comment.path && (
                            <div className="border-b border-border/60 bg-muted/10 px-4 py-1.5 font-mono text-[11px] text-muted-foreground">
                              <span>{comment.path}</span>
                              {comment.line && <span className="text-muted-foreground/60">:L{comment.line}</span>}
                            </div>
                          )}

                          {comment.diff_hunk && (
                            <div className="overflow-x-auto border-b border-border/60 bg-zinc-950 p-2 font-mono text-[11px] leading-4 text-zinc-400">
                              <pre className="whitespace-pre">{comment.diff_hunk}</pre>
                            </div>
                          )}

                          {editingCommentId === comment.id ? (
                            <div className="space-y-2 p-4">
                              <Textarea
                                rows={3}
                                value={editingCommentBody}
                                onChange={(e) => setEditingCommentBody(e.target.value)}
                              />
                              <div className="flex justify-end gap-2">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={savingCommentEdit}
                                  onClick={() => setEditingCommentId(null)}
                                  className="text-xs"
                                >
                                  {t("issues.cancel")}
                                </Button>
                                <Button
                                  size="sm"
                                  loading={savingCommentEdit}
                                  onClick={() => void saveCommentUpdate(comment)}
                                  className="text-xs"
                                >
                                  {t("issues.save")}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="min-w-0 break-words p-4 text-sm leading-relaxed [&_a]:text-primary [&_a]:underline [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-primary/30 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/50 [&_pre]:p-3 [&_ul]:list-disc [&_ul]:pl-5">
                              <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>
                                {comment.body || t("common.emptyComment")}
                              </ReactMarkdown>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* In-app New Comment Composer */}
                  {vmUuid && repoPath && (
                    <form onSubmit={submitGeneralComment} className="space-y-2 pt-2">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium text-muted-foreground">
                          {t("issues.commentLabel")}
                        </label>
                        <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                          {([false, true] as const).map((isPrev) => (
                            <button
                              key={String(isPrev)}
                              type="button"
                              onClick={() => setNewCommentPreview(isPrev)}
                              className={cn(
                                "rounded-md px-2 py-0.5 text-[11px] font-medium",
                                newCommentPreview === isPrev
                                  ? "bg-card text-foreground shadow-sm"
                                  : "text-muted-foreground"
                              )}
                            >
                              {isPrev ? t("issues.preview") : t("issues.write")}
                            </button>
                          ))}
                        </div>
                      </div>
                      {newCommentPreview ? (
                        <div className="min-h-[5.5rem] rounded-xl border border-input bg-card p-3.5 text-sm">
                          <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>
                            {newCommentBody.trim() || t("issues.nothingToPreview")}
                          </ReactMarkdown>
                        </div>
                      ) : (
                        <Textarea
                          rows={3}
                          value={newCommentBody}
                          placeholder={t("issues.commentPlaceholder")}
                          onChange={(e) => setNewCommentBody(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                              e.preventDefault();
                              void submitGeneralComment(e as unknown as React.FormEvent);
                            }
                          }}
                        />
                      )}
                      <div className="flex justify-end">
                        <Button
                          type="submit"
                          size="sm"
                          loading={postingComment}
                          disabled={!newCommentBody.trim()}
                          className="gap-1.5 text-xs"
                        >
                          <LuSend className="h-3.5 w-3.5" />
                          {t("issues.comment")}
                        </Button>
                      </div>
                    </form>
                  )}
                </div>

                {/* In-app Merge, Draft Toggle & Close/Reopen Section */}
                <PullRequestMergeSection
                  vmUuid={vmUuid}
                  repoPath={repoPath}
                  pull={currentPull}
                  failingChecksCount={failingChecks.length}
                  onPullUpdated={(updated) => {
                    setDetail(updated);
                    onListRefresh();
                  }}
                  onMerged={refreshAllDetail}
                />
              </div>
            )}

            {/* FILES CHANGED TAB */}
            {activeTab === "files" && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                  <div className="text-xs text-muted-foreground">
                    <Trans
                      i18nKey="pullRequests.filesSummary"
                      ns="git"
                      values={{
                        filesCount: files.length,
                        additions: totalAdditions,
                        deletions: totalDeletions,
                      }}
                      components={{
                        filesSpan: <span className="font-semibold text-foreground" />,
                        addSpan: <span className="font-semibold text-emerald-600 dark:text-emerald-400" />,
                        delSpan: <span className="font-semibold text-rose-600 dark:text-rose-400" />,
                      }}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => toggleAllFiles(true)} className="h-7 text-xs">
                      {t("pullRequests.expandAll")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => toggleAllFiles(false)} className="h-7 text-xs">
                      {t("pullRequests.collapseAll")}
                    </Button>
                  </div>
                </div>

                {loadingFiles ? (
                  <div className="rounded-xl border border-border bg-card/50 p-6 text-center">
                    <RepositoryLoading label={t("pullRequests.loadingFilesDiff")} />
                  </div>
                ) : filesError ? (
                  <div
                    role="alert"
                    className="flex items-center justify-between rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
                  >
                    <span>{filesError}</span>
                  </div>
                ) : files.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
                    <LuFileCode className="mb-2 h-5 w-5 text-muted-foreground/40" />
                    <p>{t("pullRequests.noFiles")}</p>
                  </div>
                ) : (
                  <PullRequestFilesViewer
                    vmUuid={vmUuid}
                    repoPath={repoPath}
                    pullNumber={currentPull.number}
                    headSha={currentPull.head_sha || checksHeadSha || undefined}
                    files={files}
                    expandedFiles={expandedFiles}
                    onToggleFile={toggleFile}
                    comments={comments}
                    onCommentAdded={(c) => setComments((prev) => [...prev, c])}
                    onCommentUpdated={(c) =>
                      setComments((prev) => prev.map((item) => (item.id === c.id ? { ...item, ...c } : item)))
                    }
                    onCommentDeleted={(id) => setComments((prev) => prev.filter((item) => item.id !== id))}
                  />
                )}
              </div>
            )}

            {/* COMMITS TAB */}
            {activeTab === "commits" && (
              <div className="space-y-4">
                <div className="border-b border-border pb-3 text-xs text-muted-foreground">
                  <Trans
                    i18nKey="pullRequests.commitsSummary"
                    ns="git"
                    values={{ count: commits.length }}
                    components={{ countSpan: <span className="font-semibold text-foreground" /> }}
                  />
                </div>

                {loadingCommits ? (
                  <div className="rounded-xl border border-border bg-card/50 p-6 text-center">
                    <RepositoryLoading label={t("pullRequests.loadingCommits")} />
                  </div>
                ) : commitsError ? (
                  <div
                    role="alert"
                    className="flex items-center justify-between rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
                  >
                    <span>{commitsError}</span>
                  </div>
                ) : commits.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
                    <LuGitCommitHorizontal className="mb-2 h-5 w-5 text-muted-foreground/40" />
                    <p>{t("pullRequests.noCommits")}</p>
                  </div>
                ) : (
                  <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
                    {commits.map((commit) => (
                      <li
                        key={commit.sha}
                        className="flex items-start justify-between gap-3 p-4 transition-colors hover:bg-muted/30"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-medium text-foreground">{commit.message}</p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            {commit.author_avatar ? (
                              <img
                                src={commit.author_avatar}
                                alt={commit.author_login || commit.author_name}
                                className="h-3.5 w-3.5 rounded-full object-cover"
                              />
                            ) : (
                              <LuUser className="h-3.5 w-3.5" />
                            )}
                            <span className="font-medium text-foreground">
                              {commit.author_login || commit.author_name || t("common.unknown")}
                            </span>
                            <span className="text-muted-foreground/50">·</span>
                            <RepositoryTimestamp value={commit.date} prefix={t("timestamps.committedPrefix")} />
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => handleCopySha(commit.sha)}
                            className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
                            title={t("pullRequests.copyShaTitle")}
                          >
                            <span>{commit.short_sha}</span>
                            {copiedSha === commit.sha ? (
                              <LuCheck className="h-3 w-3 text-emerald-500" />
                            ) : (
                              <LuCopy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* CHECKS & CI TAB */}
            {activeTab === "checks" && (
              <PullRequestChecksPanel
                vmUuid={vmUuid}
                repoPath={repoPath}
                pullNumber={currentPull.number}
                headRef={currentPull.head}
                headSha={currentPull.head_sha || checksHeadSha || undefined}
                checks={checks}
                loading={loadingChecks}
                error={checksError}
                onFixWithAI={(check, logsContext) => {
                  if (isGeneratingAi) return;
                  setLaunch({ mode: "pr-fix-ci", prompt: buildPRPrompt("pr-fix-ci", check, logsContext) });
                }}
                onRefreshChecks={fetchChecks}
              />
            )}
          </div>

          {/* INTERACTIVE SIDEBAR METADATA */}
          <PullRequestSidebar
            vmUuid={vmUuid}
            repoPath={repoPath}
            pull={currentPull}
            reviews={reviews}
            onPullUpdated={(updated) => {
              setDetail(updated);
              onListRefresh();
            }}
          />
        </div>
      </div>

      <AIAgentStatusBar
        sessionKey={sessionKey}
        repoKey={repoKey || undefined}
        onFinished={() => {
          refreshAllDetail();
          onListRefresh();
        }}
      />
    </div>
  );
}
