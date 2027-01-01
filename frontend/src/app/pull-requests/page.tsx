"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  LuArrowRight,
  LuCircleAlert,
  LuFolderOpen,
  LuGitBranch,
  LuGitMerge,
  LuGitPullRequest,
  LuLoaderCircle,
  LuMessageSquare,
  LuPlus,
  LuRefreshCw,
  LuSearch,
  LuX,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WorkspaceSidebarToggle } from "@/components/workspace-page-header";
import { RepositoryPicker } from "@/components/git/repository-picker";
import {
  BranchComparison,
  PullSignals,
  PullStatus,
  RepositoryEmptyState,
  RepositoryLoading,
  RepositoryTimestamp,
  UserAvatar,
  labelChipStyle,
} from "@/components/git/repository-ui";
import { GitAISessionBadge } from "@/components/git/ai-session-badge";
import { CreatePullRequestDialog } from "@/components/git/create-pull-request-dialog";
import { PrAutoReviewPopover } from "@/components/git/pr-auto-review-popover";
import { PullRequestDetailView } from "@/components/git/pr-detail-view";
import { useWorkspaceRepositories } from "@/hooks/use-workspace-repositories";
import { useCloseRightPanelOnMount } from "@/hooks/use-close-right-panel";
import { useLoadMoreOnScroll } from "@/hooks/use-load-more-on-scroll";
import { usePullRequestStatuses } from "@/hooks/use-pull-request-statuses";
import { readListCache, writeListCache } from "@/lib/list-cache";
import { repoMatchesSlug } from "@/lib/pr-links";
import {
  LOCAL_REPOSITORY_UUID,
  isNoActiveVM,
  repositoryError,
  repositoryRequest,
  repositoryUnavailable,
  type PullRequest,
  type PullRequestDetailResponse,
  type PullRequestsResponse,
} from "@/lib/repository-api";
import useGitAISessionsStore, {
  buildGitAISessionKey,
  useSyncGitAISessions,
} from "@/stores/git-ai-sessions";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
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
type SignalFilter = "all" | "failing" | "approved" | "changes_requested" | "conflicts";
type SortOrder = "updated" | "newest" | "most_commented";

const pullsCacheKey = (uuid?: string, key?: string, filter?: string) =>
  uuid && key ? `pr:${uuid}:${key}:${filter}` : null;
const countsCacheKey = (uuid?: string, key?: string) =>
  uuid && key ? `pr-counts:${uuid}:${key}` : null;

export default function PullRequestsPage() {
  const { t } = useTranslation("git");
  useCloseRightPanelOnMount();
  const browser = useWorkspaceRepositories({ scope: "workspace" });
  const removeRepository = browser.removeRepository;

  // For Local Computer & Local Docker repositories, route GitHub API calls through the user's
  // Cloud workspace sandbox UUID with explicit `repo: owner/repo`, while local git actions
  // (checkout, push, worktree) continue targeting `browser.uuid` ("__local__").
  const cloudWorkspaceUuid = useSandboxProjectsStore(
    (s) =>
      s.workspaceSandbox?.uuid ||
      s.sandboxes.find((p) => p.runtime_kind !== "local" && p.uuid && p.uuid !== LOCAL_REPOSITORY_UUID)
        ?.uuid ||
      undefined,
  );
  const isLocalRepo = browser.uuid === LOCAL_REPOSITORY_UUID;
  const apiUuid = isLocalRepo ? cloudWorkspaceUuid : browser.uuid;
  const githubRepoSlug = isLocalRepo
    ? browser.repository?.github_repository || undefined
    : undefined;

  const [searchParams, setSearchParams] = useSearchParams();
  const urlState = searchParams.get("state");
  const urlRepoParam = searchParams.get("repo")?.trim() || null;
  const urlFilter: "open" | "closed" = urlState === "closed" ? "closed" : "open";
  const urlPrParam = searchParams.get("pr");
  const parsedUrlPr = urlPrParam ? Number.parseInt(urlPrParam, 10) : NaN;
  const targetPrNumber = Number.isFinite(parsedUrlPr) && parsedUrlPr > 0 ? parsedUrlPr : null;

  const requestedRepo = useMemo(
    () =>
      urlRepoParam
        ? browser.repositories.find((r) => repoMatchesSlug(r, urlRepoParam)) ?? null
        : null,
    [urlRepoParam, browser.repositories],
  );
  const repoMismatch = Boolean(
    urlRepoParam && (!browser.repository || !repoMatchesSlug(browser.repository, urlRepoParam)),
  );
  const repoSyncPending = Boolean(
    requestedRepo && browser.repository?.path !== requestedRepo.path,
  );

  useEffect(() => {
    if (requestedRepo && browser.repository?.path !== requestedRepo.path) {
      browser.selectRepository(requestedRepo.path);
    }
  }, [requestedRepo, browser.repository?.path, browser.selectRepository]);

  const path = browser.repository?.path;
  const repoKey = browser.repository?.github_repository || path || "";

  const [filter, setFilter] = useState<"open" | "closed">(urlFilter);
  const [draftFilter, setDraftFilter] = useState<"all" | "ready" | "draft">("all");
  const [signalFilter, setSignalFilter] = useState<SignalFilter>("all");
  const [sortOrder, setSortOrder] = useState<SortOrder>("updated");
  const [detailTab, setDetailTab] = useState<"overview" | "files" | "commits" | "checks">("overview");

  const initialKey = pullsCacheKey(apiUuid, repoKey || path, urlFilter);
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
    readListCache<PullCounts>(countsCacheKey(apiUuid, repoKey || path)) ?? null,
  );

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const prevRepoRef = useRef<string | null>(null);
  const viewKeyRef = useRef<string | null>(initialKey);
  const generationRef = useRef(0);
  const loadMoreInFlight = useRef(false);

  const aiSessions = useGitAISessionsStore((state) => state.sessions);
  useSyncGitAISessions(repoKey || undefined);

  // `/` keyboard shortcut focuses PR search input in list view
  useEffect(() => {
    if (selected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  // CI / review / conflict badges for open rows; the list endpoint doesn't carry them.
  const openPullNumbers = useMemo(
    () =>
      pulls
        .filter((pull) => pull.state === "open" || pull.state === "draft")
        .map((pull) => pull.number),
    [pulls],
  );
  const pullStatuses = usePullRequestStatuses(
    apiUuid,
    path,
    openPullNumbers,
    Boolean(apiUuid && browser.repository?.github_repository),
    githubRepoSlug,
  );

  // Support deep-link ?newPr=1&head=branch&title=...&body=... (e.g. from IssueDetail)
  useEffect(() => {
    if (
      searchParams.get("newPr") === "1" &&
      apiUuid &&
      path &&
      browser.repository?.github_repository
    ) {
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
  }, [searchParams, setSearchParams, apiUuid, path, browser.repository?.github_repository]);

  const selectPull = useCallback(
    (pull: PullRequest | null, nextState?: "open" | "closed") => {
      setSelected(pull);
      if (!pull) setDetailTab("overview");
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
    [filter, searchParams, setSearchParams, browser.repository?.github_repository],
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

    const repoResolved = Boolean(apiUuid && path && browser.repository?.github_repository);
    const currentRepoId = repoResolved
      ? `${apiUuid}:${path}:${browser.repository?.github_repository}`
      : null;
    if (currentRepoId !== null) {
      if (prevRepoRef.current !== null && prevRepoRef.current !== currentRepoId) {
        const matchesDeepLinkRepo = Boolean(
          urlRepoParam && browser.repository && repoMatchesSlug(browser.repository, urlRepoParam),
        );
        setSelected(null);
        setSignalFilter("all");
        if (!matchesDeepLinkRepo && searchParams.get("pr")) {
          const next = new URLSearchParams(searchParams);
          next.delete("pr");
          setSearchParams(next, { replace: true });
        }
      }
      prevRepoRef.current = currentRepoId;
    }

    if (!apiUuid || !path || !browser.repository?.github_repository) {
      viewKeyRef.current = null;
      setPulls([]);
      setHasNext(false);
      setDataLoaded(false);
      return;
    }

    const cacheKey = pullsCacheKey(apiUuid, repoKey || path, filter);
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
    const reqParams: Record<string, string | number> = {
      path,
      state: filter,
      page: 1,
      per_page: 30,
    };
    if (githubRepoSlug) reqParams.repo = githubRepoSlug;

    repositoryRequest<PullRequestsResponse>(
      apiUuid,
      "github/pull-requests",
      reqParams,
      controller.signal,
    )
      .then((response) => {
        if (!controller.signal.aborted) {
          const list = response.pull_requests || [];
          setPulls(list);
          setHasNext(Boolean(response.has_next));
          setDataLoaded(true);
          writeListCache<PullsCache>(cacheKey, {
            pulls: list,
            hasNext: Boolean(response.has_next),
          });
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
    apiUuid,
    path,
    repoKey,
    githubRepoSlug,
    browser.repository?.github_repository,
    filter,
    revision,
    removeRepository,
  ]);

  // Deep-link ?pr= resolution
  useEffect(() => {
    if (!targetPrNumber) return;

    if (repoMismatch) {
      if (browser.isLoading || repoSyncPending) return;
      if (!requestedRepo && urlRepoParam && apiUuid) {
        const controller = new AbortController();
        repositoryRequest<PullRequestDetailResponse>(
          apiUuid,
          `github/pull-requests/${targetPrNumber}`,
          { repo: urlRepoParam },
          controller.signal,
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

    if (!apiUuid || !path || !browser.repository?.github_repository) return;
    const controller = new AbortController();
    const params: Record<string, string | number> = { path };
    if (githubRepoSlug) params.repo = githubRepoSlug;
    repositoryRequest<PullRequestDetailResponse>(
      apiUuid,
      `github/pull-requests/${targetPrNumber}`,
      params,
      controller.signal,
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
    apiUuid,
    path,
    githubRepoSlug,
    browser.repository?.github_repository,
  ]);

  // Fetch open/closed PR counts
  useEffect(() => {
    const key = countsCacheKey(apiUuid, repoKey || path);
    if (!key || !apiUuid || !path || !browser.repository?.github_repository) {
      setCounts(null);
      return;
    }
    setCounts(readListCache<PullCounts>(key) ?? null);
    const controller = new AbortController();
    const params: Record<string, string | number> = { path };
    if (githubRepoSlug) params.repo = githubRepoSlug;
    repositoryRequest<{ counts?: PullCounts }>(
      apiUuid,
      "github/pull-requests/counts",
      params,
      controller.signal,
    )
      .then((response) => {
        if (controller.signal.aborted || !response.counts) return;
        setCounts(response.counts);
        writeListCache<PullCounts>(key, response.counts);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [apiUuid, path, repoKey, githubRepoSlug, browser.repository?.github_repository, revision]);

  const loadMore = useCallback(async () => {
    if (
      loadMoreInFlight.current ||
      !hasNext ||
      !apiUuid ||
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
      const params: Record<string, string | number> = {
        path,
        state: filter,
        page: nextPage,
        per_page: 30,
      };
      if (githubRepoSlug) params.repo = githubRepoSlug;
      const response = await repositoryRequest<PullRequestsResponse>(
        apiUuid,
        "github/pull-requests",
        params,
      );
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
    apiUuid,
    path,
    githubRepoSlug,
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

  // Compute signal counts for quick-filter chips on open PRs
  const signalCounts = useMemo(() => {
    const out = { failing: 0, approved: 0, changes_requested: 0, conflicts: 0 };
    if (filter !== "open") return out;
    for (const p of pulls) {
      const st = pullStatuses[String(p.number)];
      if (!st) continue;
      if (st.checks === "failure") out.failing += 1;
      if (st.review === "approved") out.approved += 1;
      if (st.review === "changes_requested") out.changes_requested += 1;
      if (st.conflicts === true) out.conflicts += 1;
    }
    return out;
  }, [pulls, pullStatuses, filter]);

  const filteredPulls = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const matched = pulls.filter((pull) => {
      if (filter === "open") {
        const isDraft = pull.state === "draft" || Boolean(pull.draft);
        if (draftFilter === "draft" && !isDraft) return false;
        if (draftFilter === "ready" && isDraft) return false;

        if (signalFilter !== "all") {
          const st = pullStatuses[String(pull.number)];
          if (!st) return false;
          if (signalFilter === "failing" && st.checks !== "failure") return false;
          if (signalFilter === "approved" && st.review !== "approved") return false;
          if (signalFilter === "changes_requested" && st.review !== "changes_requested")
            return false;
          if (signalFilter === "conflicts" && st.conflicts !== true) return false;
        }
      }
      if (!q) return true;
      const labelNames = (pull.labels || []).map((l) => l.name).join(" ");
      const searchTarget =
        `${pull.title} #${pull.number} ${pull.author} ${pull.head} ${pull.base} ${labelNames}`.toLocaleLowerCase();
      return searchTarget.includes(q);
    });

    if (sortOrder === "newest") {
      return [...matched].sort((a, b) => b.number - a.number);
    }
    if (sortOrder === "most_commented") {
      return [...matched].sort((a, b) => (b.comments || 0) - (a.comments || 0));
    }
    return matched;
  }, [pulls, filter, draftFilter, signalFilter, pullStatuses, query, sortOrder]);

  const refreshing = browser.isLoading || loading;
  const refresh = () => {
    browser.refresh();
    setRevision((value) => value + 1);
  };

  const changeRepository = (nextPath: string) => {
    browser.selectRepository(nextPath);
    setQuery("");
    setSelected(null);
    setSignalFilter("all");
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

  const canCreatePr = Boolean(apiUuid && path && browser.repository?.github_repository);
  const localMissingCloudWorkspace = Boolean(
    isLocalRepo && !cloudWorkspaceUuid && browser.repository?.github_repository,
  );

  // Adaptive container width: wider on PR Detail, full studio width on Files Changed!
  const containerMaxWidth = selected
    ? detailTab === "files"
      ? "max-w-[1600px]"
      : "max-w-6xl"
    : "max-w-5xl";

  const effectiveRepoSlug =
    repoMismatch && !requestedRepo && urlRepoParam ? urlRepoParam : githubRepoSlug;
  const isCrossRepoDeepLink = Boolean(repoMismatch && !requestedRepo && urlRepoParam);
  const canRenderCrossRepoDetail = Boolean(selected && effectiveRepoSlug && apiUuid);
  const hasActiveOpenFilter = filter === "open" && (draftFilter !== "all" || signalFilter !== "all");

  return (
    <main className="workspace-page relative flex h-full min-h-0 min-w-0 flex-col bg-background">
      <WorkspaceSidebarToggle label={t("common.openSidebar")} />

      <div
        ref={scrollContainerRef}
        className="workspace-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div
          className={cn(
            "mx-auto w-full space-y-6 px-4 pb-8 sm:px-8 sm:pb-10",
            selected ? "pt-3" : "pt-14",
            containerMaxWidth,
          )}
        >
          {/* List Header (hidden in PR Detail so there is only ONE clean sticky header bar) */}
          {!selected && (
            <div className="workspace-page-enter flex flex-wrap items-center gap-x-4 gap-y-3">
              <h1
                className="text-2xl font-semibold tracking-tight"
                title={t("pullRequests.subtitle")}
              >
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
                {canCreatePr && (
                  <PrAutoReviewPopover
                    apiUuid={apiUuid}
                    repoPath={path}
                    repoSlug={githubRepoSlug}
                    repoName={browser.repository?.github_repository || browser.repository?.name}
                  />
                )}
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
          )}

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
                <Button
                  variant="outline"
                  size="sm"
                  disabled={refreshing}
                  className="mt-3"
                  onClick={refresh}
                >
                  {t("common.tryAgain")}
                </Button>
              </div>
            </div>
          )}

          {canRenderCrossRepoDetail && selected ? (
            <PullRequestDetailView
              pull={selected}
              apiUuid={apiUuid}
              gitUuid={isCrossRepoDeepLink ? undefined : browser.uuid}
              repoPath={isCrossRepoDeepLink ? undefined : path}
              repoSlug={effectiveRepoSlug}
              repoKey={effectiveRepoSlug || repoKey}
              repoName={
                effectiveRepoSlug ||
                browser.repository?.github_repository ||
                browser.repository?.name ||
                t("common.repositoryFallback")
              }
              onBack={() => selectPull(null)}
              onListRefresh={refresh}
              onActiveTabChange={setDetailTab}
            />
          ) : browser.isLoading && browser.repositories.length === 0 ? (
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
          ) : localMissingCloudWorkspace ? (
            <RepositoryEmptyState
              title="Sign in to view GitHub Pull Requests"
              description={`Repository ${browser.repository?.github_repository} is detected locally, but viewing and reviewing GitHub Pull Requests requires an active NeuronRunner cloud workspace connection.`}
            >
              <Button variant="outline" size="sm" onClick={refresh}>
                <LuRefreshCw />
                {t("common.refresh")}
              </Button>
            </RepositoryEmptyState>
          ) : (
            browser.repository && (
              <>
                {!selected && (
                  <div
                    className="workspace-page-enter space-y-3"
                    style={{ animationDelay: "90ms" }}
                  >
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
                                setSignalFilter("all");
                                setQuery("");
                                selectPull(null, state);
                              }}
                              className={cn(
                                "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors",
                                filter === state
                                  ? "bg-card text-foreground shadow-sm"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              <LuGitPullRequest
                                aria-hidden
                                className={cn(
                                  "h-3.5 w-3.5",
                                  filter === state &&
                                    (state === "open"
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : "text-violet-600 dark:text-violet-400"),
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
                                  "inline-flex items-center rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                                  draftFilter === df
                                    ? "bg-card text-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {t(`pullRequests.draftFilter.${df}`)}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex w-full items-center gap-2 sm:w-auto">
                        <Select
                          value={sortOrder}
                          onValueChange={(v) => setSortOrder(v as SortOrder)}
                        >
                          <SelectTrigger className="h-9 w-36 rounded-lg text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="updated" className="text-xs">
                              Recently updated
                            </SelectItem>
                            <SelectItem value="newest" className="text-xs">
                              Newest first
                            </SelectItem>
                            <SelectItem value="most_commented" className="text-xs">
                              Most commented
                            </SelectItem>
                          </SelectContent>
                        </Select>

                        <div className="relative flex-1 sm:w-64">
                          <LuSearch
                            aria-hidden
                            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                          />
                          <input
                            ref={searchInputRef}
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            aria-label={t("pullRequests.searchPlaceholder")}
                            placeholder={`${t("pullRequests.searchPlaceholder")} (/)`}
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
                    </div>

                    {/* Signal Quick-Filter Chips (shown when open PRs have CI / review / conflict signals) */}
                    {filter === "open" &&
                      (signalCounts.failing > 0 ||
                        signalCounts.approved > 0 ||
                        signalCounts.changes_requested > 0 ||
                        signalCounts.conflicts > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { id: "all" as const, label: "All signals", count: null },
                              {
                                id: "failing" as const,
                                label: "Failing CI",
                                count: signalCounts.failing,
                                activeCls:
                                  "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300",
                              },
                              {
                                id: "approved" as const,
                                label: "Approved",
                                count: signalCounts.approved,
                                activeCls:
                                  "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
                              },
                              {
                                id: "changes_requested" as const,
                                label: "Changes requested",
                                count: signalCounts.changes_requested,
                                activeCls:
                                  "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
                              },
                              {
                                id: "conflicts" as const,
                                label: "Conflicts",
                                count: signalCounts.conflicts,
                                activeCls:
                                  "border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300",
                              },
                            ] as const
                          )
                            .filter((chip) => chip.id === "all" || (chip.count ?? 0) > 0)
                            .map((chip) => {
                              const active = signalFilter === chip.id;
                              return (
                                <button
                                  key={chip.id}
                                  type="button"
                                  onClick={() => setSignalFilter(chip.id)}
                                  className={cn(
                                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                                    active
                                      ? "activeCls" in chip && chip.activeCls
                                        ? chip.activeCls
                                        : "border-primary/40 bg-primary/10 text-primary"
                                      : "border-border bg-card text-muted-foreground hover:text-foreground",
                                  )}
                                >
                                  <span>{chip.label}</span>
                                  {chip.count !== null && (
                                    <span className="tabular-nums opacity-75">{chip.count}</span>
                                  )}
                                </button>
                              );
                            })}
                        </div>
                      )}

                    {dataLoaded && !loading && !error && (
                      <p aria-live="polite" className="text-[11px] text-muted-foreground">
                        {query.trim() || hasActiveOpenFilter
                          ? t("common.matchingCount", { count: filteredPulls.length })
                          : `${
                              filter === "open"
                                ? pulls.length === 1
                                  ? t("pullRequests.countOpenOne", { count: pulls.length })
                                  : t("pullRequests.countOpenOther", { count: pulls.length })
                                : pulls.length === 1
                                  ? t("pullRequests.countClosedOne", { count: pulls.length })
                                  : t("pullRequests.countClosedOther", { count: pulls.length })
                            }${hasNext ? t("common.scrollForMoreSuffix") : ""}`}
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
                    <div className="workspace-page-enter" style={{ animationDelay: "120ms" }}>
                      {selected ? (
                        <PullRequestDetailView
                          pull={selected}
                          apiUuid={apiUuid}
                          gitUuid={isCrossRepoDeepLink ? undefined : browser.uuid}
                          repoPath={isCrossRepoDeepLink ? undefined : path}
                          repoSlug={effectiveRepoSlug}
                          repoKey={effectiveRepoSlug || repoKey}
                          repoName={
                            effectiveRepoSlug ||
                            browser.repository?.github_repository ||
                            browser.repository?.name ||
                            t("common.repositoryFallback")
                          }
                          onBack={() => selectPull(null)}
                          onListRefresh={refresh}
                          onActiveTabChange={setDetailTab}
                        />
                      ) : !filteredPulls.length ? (
                        <RepositoryEmptyState
                          title={
                            query.trim() || hasActiveOpenFilter
                              ? t("pullRequests.noMatchingTitle")
                              : filter === "open"
                                ? t("pullRequests.noOpenTitle")
                                : t("pullRequests.noClosedTitle")
                          }
                          description={
                            query.trim() || hasActiveOpenFilter
                              ? t("pullRequests.noMatchingDesc")
                              : filter === "open"
                                ? t("pullRequests.noOpenDesc")
                                : t("pullRequests.noClosedDesc")
                          }
                        >
                          {query.trim() || hasActiveOpenFilter ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setQuery("");
                                setSignalFilter("all");
                                setDraftFilter("all");
                              }}
                            >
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
                                          : "bg-muted text-muted-foreground",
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
                                        draft={
                                          pull.state === "draft" ||
                                          Boolean(pull.draft && pull.state === "open")
                                        }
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
                                            title={t("common.assignedTo", {
                                              login: assignee.login,
                                            })}
                                            className="h-5 w-5 ring-2 ring-card"
                                          />
                                        ))}
                                      </div>
                                    )}

                                    {typeof pull.comments === "number" && pull.comments > 0 && (
                                      <span
                                        className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
                                        title={t("common.commentsCount", {
                                          count: pull.comments,
                                        })}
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
                                <LuLoaderCircle
                                  aria-hidden
                                  className="h-4 w-4 animate-spin text-muted-foreground"
                                />
                              )}
                              {loadingMore
                                ? t("pullRequests.loadingMore")
                                : t("pullRequests.scrollForMore")}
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
        </div>
      </div>

      {canCreatePr && apiUuid && path && (
        <CreatePullRequestDialog
          open={createPrOpen}
          onOpenChange={setCreatePrOpen}
          vmUuid={apiUuid}
          gitUuid={browser.uuid}
          repoPath={path}
          repoSlug={githubRepoSlug}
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
