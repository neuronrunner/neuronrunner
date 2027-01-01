"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuArchive,
  LuArrowDown,
  LuArrowUp,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleAlert,
  LuCloudDownload,
  LuCloudUpload,
  LuCopy,
  LuExternalLink,
  LuFileCode2,
  LuFileImage,
  LuFileJson2,
  LuFileText,
  LuFolderOpen,
  LuGitBranch,
  LuGitMerge,
  LuGitPullRequest,
  LuLoaderCircle,
  LuMinus,
  LuPlus,
  LuRefreshCw,
  LuRotateCcw,
  LuSearch,
  LuSparkles,
  LuTrash2,
  LuUndo2,
  LuX,
} from "react-icons/lu";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RepositoryPicker } from "@/components/git/repository-picker";
import { FileDiff } from "@/components/git/file-diff";
import { CommitGraphView } from "@/components/git/commit-graph-view";
import { StashPanel } from "@/components/git/stash-panel";
import { WorktreesPanel } from "@/components/git/worktrees-panel";
import { CreatePrPopover } from "@/components/git/create-pr-popover";
import { RepositoryLoading } from "@/components/git/repository-ui";
import { useWorkspaceRepositories } from "@/hooks/use-workspace-repositories";
import {
  LOCAL_REPOSITORY_UUID,
  generateCommitMessage,
  repositoryError,
  repositoryMutation,
  repositoryRequest,
  repositoryUnavailable,
  type RepositoryChange,
  type RepositoryHistory,
  type RepositoryStatus,
} from "@/lib/repository-api";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import { useRepositoryChanges } from "@/hooks/use-repository-status";
import { cn } from "@/lib/utils";

const statusLetter: Record<RepositoryChange["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflict: "!",
};

const statusLetterColor: Record<RepositoryChange["status"], string> = {
  modified: "text-amber-400",
  added: "text-emerald-400",
  deleted: "text-rose-400",
  renamed: "text-sky-400",
  untracked: "text-emerald-400",
  conflict: "text-rose-500",
};

const iconBtn =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40";

type Operation =
  | "commit"
  | "undo-commit"
  | "switch"
  | "branch/delete"
  | "branch/merge"
  | "stage"
  | "unstage"
  | "discard"
  | "fetch"
  | "pull"
  | "push";
type StatusResult = { context: string; status: RepositoryStatus };

function FileTypeBadge({ filePath }: { filePath: string }) {
  const base = filePath.split("/").pop() || filePath;
  const lower = base.toLowerCase();
  const ext = lower.includes(".") ? lower.split(".").pop() || "" : "";

  if (lower.startsWith("dockerfile") || lower.endsWith(".dockerfile")) {
    return <span className="w-4 shrink-0 text-center font-mono text-[9px] font-bold text-sky-400">DK</span>;
  }
  if (ext === "ts" || ext === "tsx") {
    return <span className="w-4 shrink-0 text-center font-mono text-[9px] font-bold text-blue-400">TS</span>;
  }
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") {
    return <span className="w-4 shrink-0 text-center font-mono text-[9px] font-bold text-amber-400">JS</span>;
  }
  if (ext === "py") {
    return <span className="w-4 shrink-0 text-center font-mono text-[9px] font-bold text-sky-400">PY</span>;
  }
  if (ext === "json" || ext === "jsonc") {
    return <LuFileJson2 className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />;
  }
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "ico"].includes(ext)) {
    return <LuFileImage className="h-3.5 w-3.5 shrink-0 text-purple-400" />;
  }
  if (["md", "mdx", "txt"].includes(ext)) {
    return <LuFileText className="h-3.5 w-3.5 shrink-0 text-sky-300" />;
  }
  if (["css", "scss", "less"].includes(ext)) {
    return <span className="w-4 shrink-0 text-center font-mono text-[10px] font-bold text-purple-400">#</span>;
  }
  if (["yml", "yaml", "toml"].includes(ext)) {
    return <span className="w-4 shrink-0 text-center font-mono text-[9px] font-bold text-rose-400">YM</span>;
  }
  if (ext === "sh" || ext === "bash") {
    return <span className="w-4 shrink-0 text-center font-mono text-[9px] font-bold text-emerald-400">$</span>;
  }
  return <LuFileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />;
}

function updatedStatus(previous: StatusResult | null, context: string, status: RepositoryStatus): StatusResult {
  if (
    previous?.context === context &&
    previous.status.head_commit === status.head_commit &&
    previous.status.history.length > status.history.length
  ) {
    return {
      context,
      status: {
        ...status,
        history: previous.status.history,
        history_has_next: previous.status.history_has_next,
        history_next_offset: previous.status.history_next_offset,
        total_commits: status.total_commits ?? previous.status.total_commits,
      },
    };
  }
  return { context, status };
}

function GitWelcome({ hasProject }: { hasProject: boolean }) {
  const { t } = useTranslation("workspace");
  return (
    <div className="workspace-tool-empty">
      <div aria-hidden className="workspace-tool-empty-icon">
        <LuGitBranch className="h-5 w-5" />
      </div>
      <h2 className="workspace-tool-empty-title">{t("gitView.welcome.title")}</h2>
      <p className="workspace-tool-empty-description">
        {hasProject ? t("gitView.welcome.withProject") : t("gitView.welcome.withoutProject")}
      </p>
      <Button
        variant="outline"
        size="sm"
        className="mt-5 h-8 gap-2 rounded-md text-xs shadow-none"
        onClick={() => useWorkspaceTabsStore.getState().openFilesTab()}
      >
        <LuFolderOpen className="h-3.5 w-3.5" />
        {t("common.openFiles")}
      </Button>
    </div>
  );
}

export function GitTabView() {
  const { t } = useTranslation("workspace");
  const browser = useWorkspaceRepositories();
  const project = useSandboxProjectsStore((state) => state.currentSandbox);
  const cloudWorkspaceUuid = useSandboxProjectsStore((state) => state.workspaceSandbox?.uuid);
  const files = useSandboxProjectsStore((state) => state.files);
  const removeRepository = browser.removeRepository;

  const [result, setResult] = useState<StatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [amendMode, setAmendMode] = useState(false);
  const [commitMenuOpen, setCommitMenuOpen] = useState(false);
  const [generatingMessage, setGeneratingMessage] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
  const [confirmDeleteBranch, setConfirmDeleteBranch] = useState<string | null>(null);
  const [busy, setBusy] = useState<Operation | null>(null);
  const [notice, setNotice] = useState("");
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [branchQuery, setBranchQuery] = useState("");
  const [fileQuery, setFileQuery] = useState("");
  const [showFileFilter, setShowFileFilter] = useState(false);
  const [graphQuery, setGraphQuery] = useState("");
  const [showGraphSearch, setShowGraphSearch] = useState(false);
  const [copied, setCopied] = useState("");
  const [wakingVm, setWakingVm] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // VS Code-style collapsible sections & panel tabs
  const [activeTab, setActiveTab] = useState<"changes" | "stashes" | "worktrees">("changes");
  const [changesExpanded, setChangesExpanded] = useState(true);
  const [stagedGroupOpen, setStagedGroupOpen] = useState(true);
  const [unstagedGroupOpen, setUnstagedGroupOpen] = useState(true);
  const [graphExpanded, setGraphExpanded] = useState(true);

  // Resizable split ratio between Changes (top) and Graph (bottom)
  const [graphHeightPx, setGraphHeightPx] = useState(250);
  const dragStartRef = useRef<{ y: number; startH: number } | null>(null);

  const graphScrollRef = useRef<HTMLDivElement>(null);
  const historyEnd = useRef<HTMLDivElement>(null);
  const path = browser.repository?.path;
  const contextKey = `${browser.uuid}:${path}`;
  const repositoryRevision = useRepositoryChanges((state) => state.revisions[contextKey] || 0);
  const currentContext = useRef(contextKey);
  const mutationPending = useRef(false);
  const id = useId();
  currentContext.current = contextKey;

  useEffect(() => {
    mutationPending.current = false;
    setMessage("");
    setAmendMode(false);
    setConfirmDiscard(null);
    setConfirmDeleteBranch(null);
    setNotice("");
    setError(null);
    setBusy(null);
    setBranchesOpen(false);
    setBranchQuery("");
    setFileQuery("");
    setGraphQuery("");
    setOpenFile(null);
    setCopied("");
  }, [contextKey]);

  useEffect(() => {
    if (!browser.uuid || !path) return;
    const controller = new AbortController();
    setLoading(true);
    repositoryRequest<RepositoryStatus>(browser.uuid, "git/repository", { path }, controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) setResult((previous) => updatedStatus(previous, contextKey, status));
      })
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (repositoryUnavailable(cause)) removeRepository(path);
        else setError(repositoryError(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [browser.uuid, path, contextKey, revision, repositoryRevision, files, removeRepository]);

  const ready = result?.context === contextKey && result.status.path === path ? result.status : null;
  const historyHead = ready?.head_commit;
  const historyHasNext = ready?.history_has_next;
  const historyOffset = ready?.history_next_offset;

  useEffect(() => {
    setHistoryError(null);
  }, [contextKey, historyHead]);

  useEffect(() => {
    if (
      activeTab !== "changes" ||
      !graphExpanded ||
      !browser.uuid ||
      !path ||
      !historyHead ||
      !historyHasNext ||
      historyOffset == null ||
      loading ||
      busy ||
      historyError ||
      !historyEnd.current
    ) {
      return;
    }
    const controller = new AbortController();
    let pending = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || pending) return;
        pending = true;
        setHistoryLoading(true);
        repositoryRequest<RepositoryHistory>(
          browser.uuid!,
          "git/history",
          { path, head: historyHead, offset: historyOffset },
          controller.signal,
        )
          .then((page) => {
            if (controller.signal.aborted) return;
            setResult((previous) => {
              if (previous?.context !== contextKey || previous.status.head_commit !== page.head_commit) return previous;
              const hashes = new Set(previous.status.history.map((commit) => commit.hash));
              return {
                ...previous,
                status: {
                  ...previous.status,
                  history: [...previous.status.history, ...page.history.filter((commit) => !hashes.has(commit.hash))],
                  history_has_next: page.has_next,
                  history_next_offset: page.next_offset,
                  total_commits: page.total_commits ?? previous.status.total_commits,
                },
              };
            });
          })
          .catch((cause) => {
            if (controller.signal.aborted) return;
            if (repositoryUnavailable(cause)) removeRepository(path);
            else setHistoryError(repositoryError(cause));
          })
          .finally(() => {
            if (!controller.signal.aborted) setHistoryLoading(false);
          });
      },
      { root: graphScrollRef.current, rootMargin: "120px" },
    );
    observer.observe(historyEnd.current);
    return () => {
      observer.disconnect();
      controller.abort();
      setHistoryLoading(false);
    };
  }, [
    activeTab,
    browser.uuid,
    path,
    contextKey,
    historyHead,
    historyHasNext,
    historyOffset,
    graphExpanded,
    loading,
    busy,
    historyError,
    removeRepository,
  ]);

  // Drag resize for Graph bottom split
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      if (!dragStartRef.current) return;
      const delta = dragStartRef.current.y - ev.clientY;
      const next = Math.max(110, Math.min(540, dragStartRef.current.startH + delta));
      setGraphHeightPx(next);
    };
    const onUp = () => {
      dragStartRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const stagedFiles = (ready?.files || []).filter((file) => file.staged);
  const unstagedFiles = (ready?.files || []).filter(
    (file) => file.worktree_status !== " " || file.status === "conflict",
  );
  const conflictCount = ready?.files.filter((file) => file.status === "conflict").length || 0;

  const notifyWorkspaceFilesChanged = () => {
    if (browser.uuid === LOCAL_REPOSITORY_UUID) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("nr-desktop:local-files-refresh"));
      }
    } else if (browser.uuid) {
      void useSandboxProjectsStore.getState().fetchFiles(browser.uuid);
    }
  };

  const applyExternalStatus = (status: RepositoryStatus) => {
    useRepositoryChanges.getState().changed(contextKey);
    setResult((previous) => updatedStatus(previous, contextKey, status));
  };

  const mutate = async (operation: Operation, values: Record<string, unknown> = {}) => {
    if (!browser.uuid || !path || !ready || mutationPending.current) return;
    if (
      operation === "commit" &&
      ((!message.trim() && !values.amend) || (!ready.files.length && !values.amend) || conflictCount)
    ) {
      return;
    }
    const key = contextKey;
    mutationPending.current = true;
    setBusy(operation);
    setError(null);
    setNotice("");
    try {
      const status = await repositoryMutation<RepositoryStatus & { merged?: boolean; conflict?: boolean }>(
        browser.uuid,
        `git/${operation}`,
        { path, ...values },
      );
      useRepositoryChanges.getState().changed(key);
      if (currentContext.current !== key) return;
      setResult((previous) => updatedStatus(previous, key, status));

      if (operation === "commit") {
        setMessage("");
        setAmendMode(false);
        setOpenFile(null);
        setNotice(
          values.amend
            ? `Amended ${status.head_commit.slice(0, 7)}`
            : t("gitView.notices.committed", { hash: status.head_commit.slice(0, 7) }),
        );
      } else if (operation === "undo-commit") {
        setNotice("Undid last commit (changes kept staged).");
      } else if (operation === "discard") {
        setConfirmDiscard(null);
        setOpenFile(null);
        setNotice("Discarded changes.");
        notifyWorkspaceFilesChanged();
      } else if (operation === "fetch") {
        setNotice("Fetched from remote.");
      } else if (operation === "pull") {
        setOpenFile(null);
        setNotice("Pulled from remote.");
        notifyWorkspaceFilesChanged();
      } else if (operation === "push") {
        setNotice(values.publish ? `Published ${status.branch}.` : "Pushed to remote.");
      } else if (operation === "switch") {
        setOpenFile(null);
        setBranchesOpen(false);
        setBranchQuery("");
        setNotice(t("gitView.notices.switchedTo", { branch: status.branch }));
        notifyWorkspaceFilesChanged();
      } else if (operation === "branch/delete") {
        setConfirmDeleteBranch(null);
        setNotice(`Deleted ${String(values.branch || "")}.`);
      } else if (operation === "branch/merge") {
        setBranchesOpen(false);
        setOpenFile(null);
        setNotice(
          status.conflict || status.has_conflicts
            ? `Merge conflicts from ${String(values.branch || "")}.`
            : `Merged ${String(values.branch || "")}.`,
        );
        notifyWorkspaceFilesChanged();
      }
    } catch (cause) {
      if (currentContext.current !== key) return;
      if (repositoryUnavailable(cause)) {
        setResult(null);
        setOpenFile(null);
        removeRepository(path);
      } else {
        setError(repositoryError(cause));
      }
    } finally {
      mutationPending.current = false;
      if (currentContext.current === key) setBusy(null);
    }
  };

  const handleGenerateMessage = async () => {
    if (!browser.uuid || !path || generatingMessage || busy) return;
    setGeneratingMessage(true);
    setError(null);
    try {
      const res = await generateCommitMessage(browser.uuid, path, {
        stagedOnly: stagedFiles.length > 0,
        cloudWorkspaceUuid,
      });
      if (res.message) {
        setMessage(res.message);
      }
    } catch (cause) {
      setError(repositoryError(cause));
    } finally {
      setGeneratingMessage(false);
    }
  };

  const refreshing = browser.isLoading || loading || wakingVm;
  const refresh = () => {
    setError(null);
    browser.refresh();
    setRevision((value) => value + 1);
  };
  const wakeCloudVm = async () => {
    if (!browser.uuid || browser.uuid === LOCAL_REPOSITORY_UUID || !path || wakingVm) return;
    const key = contextKey;
    setWakingVm(true);
    setError(null);
    try {
      const status = await repositoryRequest<RepositoryStatus>(browser.uuid, "git/repository", {
        path,
        wake: 1,
      });
      if (currentContext.current !== key) return;
      setResult((previous) => updatedStatus(previous, key, status));
      browser.refresh();
    } catch (cause) {
      if (currentContext.current !== key) return;
      setError(repositoryError(cause));
    } finally {
      if (currentContext.current === key) setWakingVm(false);
    }
  };

  const copy = async (value: string) => {
    const context = contextKey;
    try {
      await navigator.clipboard.writeText(value);
      if (currentContext.current === context) setCopied(value);
    } catch {
      if (currentContext.current === context) setError(t("gitView.errors.copyFailed"));
    }
  };

  const branches = ready?.branches || [];
  const filteredBranches = branches.filter((branch) =>
    branch.name.toLowerCase().includes(branchQuery.trim().toLowerCase()),
  );
  const fileTerm = fileQuery.trim().toLowerCase();
  const graphTerm = graphQuery.trim().toLowerCase();
  const history = (ready?.history || []).filter((commit) =>
    `${commit.subject} ${commit.author} ${commit.hash} ${(commit.refs || []).join(" ")}`.toLowerCase().includes(graphTerm),
  );

  const isCloudSleeping = Boolean(
    ready &&
      browser.uuid !== LOCAL_REPOSITORY_UUID &&
      (ready.offline === true ||
        (!ready.head_commit &&
          ready.history.length === 0 &&
          ready.files.length === 0 &&
          Boolean(ready.github_repository) &&
          !ready.upstream)),
  );
  const needsPublish = Boolean(ready && !isCloudSleeping && ready.head_commit && !ready.upstream && ready.remote_url);

  const renderFileGroup = (groupFiles: RepositoryChange[], staged: boolean) => {
    if (!groupFiles.length) return null;
    const isOpen = staged ? stagedGroupOpen : unstagedGroupOpen;
    const toggleOpen = () => (staged ? setStagedGroupOpen((v) => !v) : setUnstagedGroupOpen((v) => !v));
    const filtered = groupFiles.filter((file) =>
      `${file.path} ${file.previous_path || ""}`.toLowerCase().includes(fileTerm),
    );
    const mode = staged ? "staged" : "unstaged";

    return (
      <div className="select-none">
        {/* VS Code group header row */}
        <div className="group flex h-[24px] items-center gap-1 px-2 hover:bg-muted/40">
          <button
            type="button"
            onClick={toggleOpen}
            className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11.5px] font-medium text-foreground/90"
          >
            {isOpen ? (
              <LuChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <LuChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{staged ? t("gitView.stagedChanges") : t("gitView.changes")}</span>
          </button>

          <div
            className={cn(
              "flex shrink-0 items-center gap-0.5 transition-opacity",
              !staged && confirmDiscard === "__all__"
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
            )}
          >
            {!staged && (
              confirmDiscard === "__all__" ? (
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={!!busy || refreshing}
                    onClick={() => void mutate("discard", { all: true })}
                    className="rounded bg-destructive px-1.5 py-0.5 text-[9.5px] font-medium text-destructive-foreground"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDiscard(null)}
                    aria-label="Cancel discard all"
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                  >
                    <LuX className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!!busy || refreshing}
                  onClick={() => setConfirmDiscard("__all__")}
                  title="Discard All Changes"
                  className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-rose-400"
                >
                  <LuUndo2 className="h-3 w-3" />
                </button>
              )
            )}
            <button
              type="button"
              disabled={!!busy || refreshing}
              onClick={() => void mutate(staged ? "unstage" : "stage", { all: true })}
              title={staged ? "Unstage All Changes" : "Stage All Changes"}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {staged ? <LuMinus className="h-3 w-3" /> : <LuPlus className="h-3 w-3" />}
            </button>
          </div>

          <span className="ml-1 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-sky-500/20 px-1.5 font-mono text-[10px] font-semibold text-sky-400">
            {groupFiles.length}
          </span>
        </div>

        {isOpen && (
          <ul>
            {filtered.map((file, index) => {
              const key = `${mode}:${file.path}`;
              const codes: Record<string, RepositoryChange["status"]> = {
                M: "modified",
                T: "modified",
                A: "added",
                C: "added",
                D: "deleted",
                R: "renamed",
                "?": "untracked",
              };
              const status =
                file.status === "conflict"
                  ? "conflict"
                  : codes[staged ? file.index_status : file.worktree_status] || file.status;
              const baseName = file.path.split("/").pop() || file.path;
              const parentDir = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
              const isConfirmingDiscard = confirmDiscard === key;

              return (
                <li key={file.path}>
                  <div
                    className={cn(
                      "group flex h-[24px] min-w-0 items-center gap-1.5 pl-5 pr-2 transition-colors hover:bg-muted/45",
                      openFile === key && "bg-muted/55",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setOpenFile(openFile === key ? null : key)}
                      aria-expanded={openFile === key}
                      aria-controls={`${id}-${mode}-diff-${index}`}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      title={file.previous_path ? `${file.previous_path} → ${file.path}` : file.path}
                    >
                      <FileTypeBadge filePath={file.path} />
                      <span
                        className={cn(
                          "shrink-0 max-w-[60%] truncate text-[12px] leading-none",
                          status === "deleted" && "line-through opacity-70",
                          status === "conflict" && "text-rose-400 font-medium",
                        )}
                      >
                        {baseName}
                      </span>
                      {parentDir && (
                        <span className="min-w-0 flex-1 truncate text-[11px] leading-none text-muted-foreground/70">
                          {parentDir}
                        </span>
                      )}
                    </button>

                    {/* Hover action buttons (VS Code style) */}
                    <div
                      className={cn(
                        "flex shrink-0 items-center gap-0.5 transition-opacity",
                        isConfirmingDiscard ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                      )}
                    >
                      {status !== "deleted" && file.worktree_status !== "D" && (
                        <button
                          type="button"
                          title="Open File"
                          onClick={() => {
                            const full = `${path}/${file.path}`;
                            useWorkspaceTabsStore.getState().openFileTab({
                              uuid: browser.uuid === LOCAL_REPOSITORY_UUID ? `local:${full}` : full,
                              path: full,
                            });
                          }}
                          className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
                        >
                          <LuExternalLink className="h-3 w-3" />
                        </button>
                      )}
                      {!staged && (
                        isConfirmingDiscard ? (
                          <>
                            <button
                              type="button"
                              disabled={!!busy || refreshing}
                              onClick={() => void mutate("discard", { files: [file.path] })}
                              className="rounded bg-destructive px-1.5 py-0.5 text-[9.5px] font-medium text-destructive-foreground"
                            >
                              Discard
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDiscard(null)}
                              className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                            >
                              <LuX className="h-3 w-3" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={!!busy || refreshing}
                            title="Discard Changes"
                            onClick={() => setConfirmDiscard(key)}
                            className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-rose-400"
                          >
                            <LuUndo2 className="h-3 w-3" />
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        disabled={!!busy || refreshing}
                        title={staged ? "Unstage Changes" : "Stage Changes"}
                        onClick={() => void mutate(staged ? "unstage" : "stage", { files: [file.path] })}
                        className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
                      >
                        {staged ? <LuMinus className="h-3 w-3" /> : <LuPlus className="h-3 w-3" />}
                      </button>
                    </div>

                    {/* Right-aligned single-letter VS Code status code */}
                    <span
                      className={cn(
                        "w-4 shrink-0 text-center font-mono text-[11px] font-semibold",
                        statusLetterColor[status],
                      )}
                      title={t(`gitView.status.${status}`)}
                    >
                      {statusLetter[status]}
                    </span>
                  </div>

                  {openFile === key && browser.uuid && (
                    <div id={`${id}-${mode}-diff-${index}`} className="border-y border-border/40">
                      <FileDiff
                        uuid={browser.uuid}
                        repoPath={path!}
                        file={file.path}
                        mode={mode}
                        revision={revision + repositoryRevision}
                        isConflict={status === "conflict"}
                        enableHunkActions={status !== "untracked" && status !== "conflict"}
                        onStatusChange={applyExternalStatus}
                        onRepositoryUnavailable={removeRepository}
                      />
                    </div>
                  )}
                </li>
              );
            })}
            {!filtered.length && (
              <li className="px-5 py-2 text-[11px] text-muted-foreground">{t("gitView.noMatchingFiles")}</li>
            )}
          </ul>
        )}
      </div>
    );
  };

  return (
    <section aria-label={t("gitView.ariaLabel")} className="flex h-full min-h-0 min-w-0 flex-col bg-background">
      {/* Top VS Code "Source Control" Header */}
      <header className="flex h-[32px] shrink-0 items-center justify-between gap-1.5 border-b border-border/50 px-2.5 select-none">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Source Control
        </span>
        <div className="flex items-center gap-0.5">
          {ready && (
            <>
              <button
                type="button"
                title="Filter files"
                onClick={() => {
                  if (activeTab !== "changes") {
                    setActiveTab("changes");
                    setChangesExpanded(true);
                    setShowFileFilter(true);
                  } else {
                    setShowFileFilter((v) => !v);
                  }
                }}
                className={cn(iconBtn, activeTab === "changes" && showFileFilter && "bg-muted text-foreground")}
              >
                <LuSearch className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="Fetch"
                disabled={!!busy || refreshing || !ready.remote_url || isCloudSleeping}
                onClick={() => void mutate("fetch")}
                className={iconBtn}
              >
                <LuCloudDownload className={cn("h-3.5 w-3.5", busy === "fetch" && "animate-pulse")} />
              </button>
              <button
                type="button"
                title={ready.behind ? `Pull (${ready.behind} behind)` : "Pull"}
                disabled={!!busy || refreshing || !ready.remote_url || !ready.upstream || isCloudSleeping}
                onClick={() => void mutate("pull")}
                className={cn(
                  "inline-flex h-6 items-center gap-0.5 rounded px-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40",
                  (ready.behind || 0) > 0 && "text-sky-400 font-medium",
                )}
              >
                <LuArrowDown className={cn("h-3 w-3", busy === "pull" && "animate-bounce")} />
                {(ready.behind || 0) > 0 && <span className="font-mono">{ready.behind}</span>}
              </button>
              <button
                type="button"
                title={
                  needsPublish
                    ? `Publish branch ${ready.branch}`
                    : ready.ahead
                      ? `Push (${ready.ahead} ahead)`
                      : "Push"
                }
                disabled={!!busy || refreshing || !ready.remote_url || isCloudSleeping}
                onClick={() => void mutate("push", { publish: needsPublish })}
                className={cn(
                  "inline-flex h-6 items-center gap-0.5 rounded px-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40",
                  (needsPublish || (ready.ahead || 0) > 0) && "text-emerald-400 font-medium",
                )}
              >
                {needsPublish ? (
                  <LuCloudUpload className="h-3.5 w-3.5" />
                ) : (
                  <>
                    <LuArrowUp className={cn("h-3 w-3", busy === "push" && "animate-bounce")} />
                    {(ready.ahead || 0) > 0 && <span className="font-mono">{ready.ahead}</span>}
                  </>
                )}
              </button>
            </>
          )}
          {ready && browser.uuid && path && browser.repository?.github_repository && ready.branch && (
            <CreatePrPopover
              uuid={browser.uuid}
              repoPath={path}
              branch={ready.branch}
              branches={branches}
              githubRepository={browser.repository.github_repository}
              defaultTitle={ready.history[0]?.subject}
              disabled={isCloudSleeping}
            />
          )}
          <Link to="/pull-requests" title={t("tabContainer.pullRequests")} className={iconBtn}>
            <LuGitPullRequest className="h-3.5 w-3.5" />
          </Link>
          <button
            type="button"
            title={t("gitView.refreshGit")}
            onClick={refresh}
            disabled={refreshing || !!busy}
            className={iconBtn}
          >
            <LuRefreshCw className={cn("h-3.5 w-3.5", refreshing && "motion-safe:animate-spin")} />
          </button>
        </div>
      </header>

      {/* Alerts / notices */}
      {(browser.error || error) && (
        <div
          role="alert"
          className="mx-2 mt-2 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-[11px]"
        >
          <LuCircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1 break-words">{browser.error || error}</span>
          <button
            type="button"
            onClick={() => {
              setError(null);
              if (browser.error) browser.refresh();
            }}
            className="text-muted-foreground hover:text-foreground"
          >
            <LuX className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="mx-2 mt-1.5 flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2.5 py-1 text-[10.5px] text-emerald-400"
        >
          <LuCheck className="h-3 w-3 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <button type="button" onClick={() => setNotice("")} className="opacity-70 hover:opacity-100">
            <LuX className="h-3 w-3" />
          </button>
        </div>
      )}

      {!ready && refreshing ? (
        <div className="p-3">
          <RepositoryLoading label={t("gitView.loadingRepo")} />
        </div>
      ) : !browser.repositories.length && !browser.error ? (
        <GitWelcome hasProject={!!project} />
      ) : ready ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Pinned Repository + Branch Context Bar */}
          <div className="flex h-[28px] shrink-0 items-center gap-1.5 border-b border-border/50 bg-muted/20 px-2.5 select-none">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {browser.repositories.length > 1 ? (
                <RepositoryPicker
                  repositories={browser.repositories}
                  value={path}
                  onChange={browser.selectRepository}
                  className="h-5 w-auto max-w-[68%] shrink-0 border-none bg-transparent px-1 py-0 text-[11.5px] font-semibold shadow-none [&>span]:flex-none"
                />
              ) : (
                <span className="truncate text-[11.5px] font-semibold" title={path}>
                  {browser.repository?.github_repository || browser.repository?.name || ready.name}
                </span>
              )}

              {/* Branch selector pill */}
              <Popover open={branchesOpen} onOpenChange={setBranchesOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    disabled={!!busy || refreshing || isCloudSleeping}
                    className="inline-flex h-5 min-w-0 shrink items-center gap-1 rounded px-1 font-mono text-[10.5px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                    title={isCloudSleeping ? "Wake VM to switch branches" : `Switch branch (${ready.branch})`}
                  >
                    <LuGitBranch className="h-3 w-3 shrink-0" />
                    <span className="truncate">{ready.branch}</span>
                  </button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] rounded-lg p-2">
                  <div className="relative mb-2">
                    <LuSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <input
                      placeholder={t("gitView.findOrCreateBranchPlaceholder")}
                      value={branchQuery}
                      onChange={(e) => setBranchQuery(e.target.value)}
                      className="h-7 w-full rounded border border-border bg-background pl-8 pr-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    />
                  </div>
                  <div className="max-h-60 overflow-y-auto space-y-0.5">
                    {filteredBranches.map((branch) => {
                      const isCurrent = !branch.remote && branch.name === ready.branch;
                      const isDeleting = confirmDeleteBranch === branch.name;
                      return (
                        <div
                          key={`${branch.remote}:${branch.name}`}
                          className="group flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted"
                        >
                          <button
                            type="button"
                            disabled={!!busy || isCurrent}
                            onClick={() => void mutate("switch", { branch: branch.name })}
                            className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-xs disabled:opacity-70"
                          >
                            <LuGitBranch className="h-3 w-3 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate font-mono">{branch.name}</span>
                            {branch.remote && <span className="text-[10px] text-muted-foreground">remote</span>}
                            {isCurrent && <LuCheck className="h-3.5 w-3.5 text-emerald-500" />}
                          </button>
                          {!isCurrent && (
                            <div
                              className={cn(
                                "flex shrink-0 items-center gap-0.5 transition-opacity",
                                isDeleting ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                              )}
                            >
                              <button
                                type="button"
                                disabled={!!busy}
                                title={`Merge ${branch.name} into ${ready.branch}`}
                                onClick={() => void mutate("branch/merge", { branch: branch.name })}
                                className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                              >
                                <LuGitMerge className="h-3 w-3" />
                              </button>
                              {!branch.remote &&
                                (isDeleting ? (
                                  <div className="flex items-center gap-0.5">
                                    <button
                                      type="button"
                                      disabled={!!busy}
                                      onClick={() => void mutate("branch/delete", { branch: branch.name, force: false })}
                                      className="rounded bg-destructive px-1.5 py-0.5 text-[9.5px] font-medium text-destructive-foreground"
                                    >
                                      Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteBranch(null)}
                                      aria-label="Cancel delete branch"
                                      className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-background"
                                    >
                                      <LuX className="h-3 w-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!!busy}
                                    title={`Delete ${branch.name}`}
                                    onClick={() => setConfirmDeleteBranch(branch.name)}
                                    className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                  >
                                    <LuTrash2 className="h-3 w-3" />
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {branchQuery.trim() && !branches.some((b) => b.name === branchQuery.trim()) && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => void mutate("switch", { branch: branchQuery.trim(), create: true })}
                      className="mt-1 flex w-full items-center gap-2 border-t border-border px-2 py-1.5 text-left text-xs hover:bg-muted"
                    >
                      <LuPlus className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">Create branch &ldquo;{branchQuery.trim()}&rdquo;</span>
                    </button>
                  )}
                </PopoverContent>
              </Popover>
            </div>
          </div>

          {/* Segmented View Switcher: Changes (+ Graph) | Stashes | Worktrees */}
          <div
            role="tablist"
            aria-label="Source control views"
            className="flex h-[30px] shrink-0 items-center gap-0.5 border-b border-border/50 bg-background px-2 select-none"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "changes" || isCloudSleeping}
              onClick={() => setActiveTab("changes")}
              className={cn(
                "relative flex h-full items-center gap-1.5 px-2 text-[11px] font-medium transition-colors",
                activeTab === "changes" || isCloudSleeping
                  ? "text-foreground after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span>Changes</span>
              {ready.files.length > 0 && (
                <span className="inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-sky-500/20 px-1 font-mono text-[9.5px] font-semibold text-sky-400">
                  {ready.files.length}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={!isCloudSleeping && activeTab === "stashes"}
              disabled={isCloudSleeping}
              onClick={() => setActiveTab("stashes")}
              className={cn(
                "relative flex h-full items-center gap-1.5 px-2 text-[11px] font-medium transition-colors disabled:opacity-40",
                !isCloudSleeping && activeTab === "stashes"
                  ? "text-foreground after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LuArchive className="h-3 w-3 shrink-0" />
              <span>Stashes</span>
              {(ready.stash_count ?? 0) > 0 && (
                <span className="inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-muted px-1 font-mono text-[9.5px] text-muted-foreground">
                  {ready.stash_count}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={!isCloudSleeping && activeTab === "worktrees"}
              disabled={isCloudSleeping}
              onClick={() => setActiveTab("worktrees")}
              className={cn(
                "relative flex h-full items-center gap-1.5 px-2 text-[11px] font-medium transition-colors disabled:opacity-40",
                !isCloudSleeping && activeTab === "worktrees"
                  ? "text-foreground after:absolute after:inset-x-1 after:bottom-0 after:h-[2px] after:rounded-full after:bg-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LuGitBranch className="h-3 w-3 shrink-0" />
              <span>Worktrees</span>
            </button>
          </div>

          {!isCloudSleeping && activeTab === "stashes" && browser.uuid && path ? (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2.5">
              <StashPanel
                uuid={browser.uuid}
                repoPath={path}
                hasChanges={ready.files.length > 0}
                onStatusChange={applyExternalStatus}
              />
            </div>
          ) : !isCloudSleeping && activeTab === "worktrees" && browser.uuid && path ? (
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2.5">
              <WorktreesPanel uuid={browser.uuid} repoPath={path} onWorktreeChanged={refresh} />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* ═══ SECTION 1: CHANGES (Top flexible pane) ═══ */}
              <div className={cn("flex min-h-0 flex-col overflow-hidden", changesExpanded ? "flex-1" : "shrink-0")}>
                <button
                  type="button"
                  onClick={() => setChangesExpanded((v) => !v)}
                  className="flex h-[26px] shrink-0 items-center gap-1 border-b border-border/40 bg-muted/15 px-1.5 text-left select-none hover:bg-muted/30"
                >
                  {changesExpanded ? (
                    <LuChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <LuChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-foreground/90">Changes</span>
                  {ready.files.length > 0 && (
                    <span className="ml-auto inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-sky-500/20 px-1.5 font-mono text-[10px] font-semibold text-sky-400">
                      {ready.files.length}
                    </span>
                  )}
                </button>

                {changesExpanded && (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {isCloudSleeping && (
                  <div className="m-2 flex items-center justify-between gap-2 rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px]">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-amber-400">Cloud VM is sleeping</p>
                      <p className="text-[10px] text-muted-foreground">Wake VM to load live changes &amp; commit graph.</p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={wakingVm}
                      onClick={() => void wakeCloudVm()}
                      className="h-6 shrink-0 gap-1 border-amber-500/40 px-2 text-[10.5px]"
                    >
                      {wakingVm ? <LuLoaderCircle className="h-3 w-3 animate-spin" /> : <LuRefreshCw className="h-3 w-3" />}
                      {wakingVm ? "Waking…" : "Wake VM"}
                    </Button>
                  </div>
                )}

                {conflictCount > 0 && (
                  <div className="mx-2 mt-2 flex items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-400">
                    <LuCircleAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>{conflictCount} merge conflict(s) — click file to resolve.</span>
                  </div>
                )}

                {/* VS Code Commit Input Box + Split Commit Button */}
                {!isCloudSleeping && (
                  <form
                    className="space-y-1.5 px-2.5 py-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void mutate("commit", {
                        message: message.trim(),
                        staged_only: stagedFiles.length > 0,
                        amend: amendMode,
                      });
                    }}
                  >
                    <div className="relative">
                      <textarea
                        id={`${id}-message`}
                        aria-label="Commit message"
                        placeholder={
                          amendMode
                            ? `Amend message (Ctrl+Enter on "${ready.branch}")`
                            : `Message (Ctrl+Enter to commit on "${ready.branch}")`
                        }
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                            e.preventDefault();
                            e.currentTarget.form?.requestSubmit();
                          }
                        }}
                        maxLength={2000}
                        disabled={!!busy}
                        rows={1}
                        className="block min-h-[30px] max-h-28 w-full resize-y rounded border border-border/70 bg-muted/25 py-1.5 pl-2.5 pr-7 text-[12px] leading-snug outline-none placeholder:text-muted-foreground/70 focus-visible:border-sky-500/70 focus-visible:ring-1 focus-visible:ring-sky-500/30 disabled:opacity-50"
                      />
                      {/* Inline VS Code Copilot-style Sparkle AI Commit Message button */}
                      <button
                        type="button"
                        disabled={generatingMessage || !!busy || !ready.files.length}
                        onClick={() => void handleGenerateMessage()}
                        title="Generate Commit Message (AI)"
                        className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-indigo-400 disabled:opacity-30"
                      >
                        {generatingMessage ? (
                          <LuLoaderCircle className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                        ) : (
                          <LuSparkles className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>

                    {/* Split Commit button (exact VS Code style) */}
                    <div className="flex h-[28px] w-full overflow-hidden rounded bg-sky-600/85 text-white hover:bg-sky-600 transition-colors">
                      <button
                        type="submit"
                        disabled={
                          !!busy ||
                          refreshing ||
                          !!conflictCount ||
                          (amendMode ? !ready.head_commit : !message.trim() || !ready.files.length)
                        }
                        className="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-2.5 text-[12px] font-medium disabled:opacity-50"
                      >
                        {busy === "commit" ? (
                          <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <LuCheck className="h-3.5 w-3.5" />
                        )}
                        <span className="truncate">
                          {busy === "commit"
                            ? "Committing…"
                            : amendMode
                              ? "Commit (Amend)"
                              : stagedFiles.length
                                ? `Commit (${stagedFiles.length} Staged)`
                                : "Commit"}
                        </span>
                      </button>
                      <Popover open={commitMenuOpen} onOpenChange={setCommitMenuOpen}>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            disabled={!!busy}
                            aria-label="More Commit Actions"
                            className="flex w-7 shrink-0 items-center justify-center border-l border-white/20 hover:bg-black/15 disabled:opacity-40"
                          >
                            <LuChevronDown className="h-3.5 w-3.5" />
                          </button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-52 rounded-md p-1 text-xs">
                          <button
                            type="button"
                            disabled={!ready.head_commit}
                            onClick={() => {
                              const next = !amendMode;
                              setAmendMode(next);
                              if (next && !message.trim() && ready.history[0]?.subject) {
                                setMessage(ready.history[0].subject);
                              }
                              setCommitMenuOpen(false);
                            }}
                            className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-40"
                          >
                            <span>Commit (Amend)</span>
                            {amendMode && <LuCheck className="h-3.5 w-3.5 text-emerald-500" />}
                          </button>
                          <button
                            type="button"
                            disabled={!ready.head_commit}
                            onClick={() => {
                              setCommitMenuOpen(false);
                              void mutate("undo-commit");
                            }}
                            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted disabled:opacity-40"
                          >
                            <LuRotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
                            <span>Undo Last Commit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCommitMenuOpen(false);
                              setActiveTab("stashes");
                            }}
                            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
                          >
                            <LuArchive className="h-3.5 w-3.5 text-muted-foreground" />
                            <span>Open Stashes…</span>
                          </button>
                        </PopoverContent>
                      </Popover>
                    </div>
                  </form>
                )}

                {showFileFilter && (
                  <div className="px-2.5 pb-1.5">
                    <div className="relative">
                      <LuSearch className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                      <input
                        value={fileQuery}
                        onChange={(e) => setFileQuery(e.target.value)}
                        placeholder="Filter changed files…"
                        className="h-6 w-full rounded border border-border/60 bg-background pl-6 pr-6 text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      />
                      {fileQuery && (
                        <button
                          type="button"
                          onClick={() => setFileQuery("")}
                          className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                          <LuX className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Dense VS Code File Lists */}
                <div className="pb-2">
                  {renderFileGroup(stagedFiles, true)}
                  {renderFileGroup(unstagedFiles, false)}
                  {!ready.files.length && !isCloudSleeping && (
                    <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
                      No pending changes in working tree.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ═══ RESIZABLE DIVIDER BETWEEN CHANGES AND GRAPH ═══ */}
          {changesExpanded && graphExpanded && (
            <div
              role="separator"
              aria-orientation="horizontal"
              onMouseDown={(ev) => {
                dragStartRef.current = { y: ev.clientY, startH: graphHeightPx };
              }}
              className="h-[3px] shrink-0 cursor-row-resize bg-border/50 transition-colors hover:bg-sky-500/60"
            />
          )}

          {/* ═══ SECTION 2: GRAPH (Pinned Bottom Pane just like VS Code!) ═══ */}
          <div
            className={cn(
              "flex min-h-0 flex-col overflow-hidden border-t border-border/50",
              !changesExpanded && graphExpanded && "flex-1",
              changesExpanded && graphExpanded && "max-h-[70%] shrink-0",
              !graphExpanded && "shrink-0",
            )}
            style={changesExpanded && graphExpanded ? { height: graphHeightPx } : undefined}
          >
            <div className="flex h-[26px] shrink-0 items-center gap-1 bg-muted/20 px-1.5 select-none border-b border-border/40">
              <button
                type="button"
                onClick={() => setGraphExpanded((v) => !v)}
                className="flex min-w-0 flex-1 items-center gap-1 text-left"
              >
                {graphExpanded ? (
                  <LuChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <LuChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="text-[11px] font-semibold uppercase tracking-wider text-foreground/90">Graph</span>
                <span className="truncate font-mono text-[10.5px] text-muted-foreground ml-1">{ready.name}</span>
                <span className="ml-1 font-mono text-[10px] text-muted-foreground/70">
                  ({ready.total_commits ?? ready.history.length})
                </span>
              </button>

              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  title="Search commits"
                  onClick={() => {
                    setGraphExpanded(true);
                    setShowGraphSearch((v) => !v);
                  }}
                  className={cn(iconBtn, "h-5 w-5", showGraphSearch && "bg-muted text-foreground")}
                >
                  <LuSearch className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title="Fetch"
                  disabled={!!busy || refreshing || !ready.remote_url || isCloudSleeping}
                  onClick={() => void mutate("fetch")}
                  className={cn(iconBtn, "h-5 w-5")}
                >
                  <LuCloudDownload className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title="Pull"
                  disabled={!!busy || refreshing || !ready.remote_url || !ready.upstream || isCloudSleeping}
                  onClick={() => void mutate("pull")}
                  className={cn(iconBtn, "h-5 w-5")}
                >
                  <LuArrowDown className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  title={needsPublish ? "Publish Branch" : "Push"}
                  disabled={!!busy || refreshing || !ready.remote_url || isCloudSleeping}
                  onClick={() => void mutate("push", { publish: needsPublish })}
                  className={cn(iconBtn, "h-5 w-5")}
                >
                  <LuArrowUp className="h-3 w-3" />
                </button>
              </div>
            </div>

            {graphExpanded && (
              <div ref={graphScrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {showGraphSearch && (
                  <div className="sticky top-0 z-10 border-b border-border/40 bg-background px-2 py-1">
                    <div className="relative">
                      <LuSearch className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                      <input
                        value={graphQuery}
                        onChange={(e) => setGraphQuery(e.target.value)}
                        placeholder="Search commit message, author, hash…"
                        className="h-6 w-full rounded border border-border/60 bg-muted/20 pl-6 pr-6 text-[11px] outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      />
                      {graphQuery && (
                        <button
                          type="button"
                          onClick={() => setGraphQuery("")}
                          className="absolute right-1 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                          <LuX className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {browser.uuid && path && (
                  <CommitGraphView
                    key={contextKey}
                    uuid={browser.uuid}
                    repoPath={path}
                    commits={history}
                    headCommit={ready.head_commit}
                    githubRepository={browser.repository?.github_repository}
                    copied={copied}
                    onCopy={(val) => void copy(val)}
                  />
                )}

                {ready.history_has_next && (
                  <div
                    ref={historyEnd}
                    className="flex min-h-8 items-center justify-center gap-2 border-t border-border/30 px-2 py-1.5 text-[10.5px] text-muted-foreground"
                  >
                    {historyError ? (
                      <button type="button" onClick={() => setHistoryError(null)} className="underline">
                        Retry loading more
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        {historyLoading && <LuLoaderCircle className="h-3 w-3 animate-spin" />}
                        {historyLoading ? "Loading commits…" : "Scroll for older commits"}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
            </div>
          )}
        </div>
      ) : null}

      {/* VS Code-style Bottom Status Bar */}
      <footer className="flex h-[24px] shrink-0 items-center gap-2 border-t border-border/50 bg-muted/20 px-2.5 text-[10.5px] text-muted-foreground select-none">
        <span className="inline-flex min-w-0 items-center gap-1 font-mono">
          <LuGitBranch className="h-3 w-3 shrink-0" />
          <span className="truncate max-w-[140px]">{ready?.branch || "—"}</span>
        </span>
        {ready?.upstream && (
          <span className="inline-flex shrink-0 items-center gap-1 font-mono" title={ready.upstream}>
            <LuArrowDown className="h-2.5 w-2.5" />
            {ready.behind || 0}
            <LuArrowUp className="h-2.5 w-2.5" />
            {ready.ahead || 0}
          </span>
        )}
        {path && (
          <button
            type="button"
            title={path}
            onClick={() => void copy(path)}
            className="ml-auto inline-flex min-w-0 max-w-[45%] items-center gap-1 rounded px-1 hover:bg-muted hover:text-foreground"
          >
            {copied === path ? <LuCheck className="h-2.5 w-2.5 shrink-0 text-emerald-500" /> : <LuCopy className="h-2.5 w-2.5 shrink-0" />}
            <span className="truncate font-mono">{copied === path ? "Copied" : path}</span>
          </button>
        )}
      </footer>
    </section>
  );
}
