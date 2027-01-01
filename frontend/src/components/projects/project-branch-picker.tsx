"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuChevronDown,
  LuFolderGit2,
  LuGitBranch,
  LuGitFork,
  LuLoaderCircle,
  LuPlus,
  LuRefreshCw,
  LuTrash2,
  LuTriangleAlert,
} from "react-icons/lu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import { useRepositoryChanges } from "@/hooks/use-repository-status";
import {
  LOCAL_REPOSITORY_UUID,
  chatCheckoutRequest,
  chatCheckoutSwitch,
  createProjectWorktree,
  listProjectWorktrees,
  removeProjectWorktree,
  repositoryError,
  repositoryRequest,
  selectChatWorktree,
  type ProjectWorktree,
  type RepositoryBranch,
  type RepositoryStatus,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";
import useChatStore from "@/stores/chat";
import { useChatBranchStore } from "@/stores/chat-branch";
import type { IProject } from "@/stores/sandbox-projects";
import useSandboxProjectsStore from "@/stores/sandbox-projects";

type Props = {
  uuid?: string;
  path?: string;
  project?: IProject;
  projectKey?: string;
  onSelected?: () => void;
  inline?: boolean;
};

/**
 * First-class Worktree Picker for a project.
 *
 * Lets the user switch between the main project checkout and isolated Git worktrees,
 * create new worktrees from any base branch, or clean up finished worktrees.
 * The active worktree propagates across Chat, Files, Git, and Terminal.
 */
export default function ProjectBranchPicker({
  uuid,
  path,
  project,
  projectKey,
  onSelected,
  inline,
}: Props) {
  const { t } = useTranslation("workspace");
  const currentSandbox = useSandboxProjectsStore((state) => state.currentSandbox);
  const activeProject =
    project || (currentSandbox?.filesystem_path === path ? currentSandbox : undefined);
  const isLocalMode = uuid === LOCAL_REPOSITORY_UUID;
  const projectUuid = projectKey || activeProject?.uuid;
  const repoPath = (path || activeProject?.filesystem_path || "").replace(/\/+$/, "");

  const conversationId = useChatStore((state) => state.conversationId);
  const generating = useChatStore((state) => state.isStreaming || state.isActivelyGenerating);

  const activeWorktree = useChatBranchStore((state) =>
    projectUuid ? state.activeByProject[projectUuid] || null : null,
  );
  const pendingBranch = useChatBranchStore((state) => state.pending);
  const setActiveWorktree = useChatBranchStore((state) => state.setActiveWorktree);
  const setPendingBranch = useChatBranchStore((state) => state.setPending);

  const [open, setOpen] = useState(false);
  const [worktrees, setWorktrees] = useState<ProjectWorktree[]>([]);
  const [branches, setBranches] = useState<RepositoryBranch[]>([]);
  const [offline, setOffline] = useState(false);
  const [legacyMode, setLegacyMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  // Create form state
  const [creating, setCreating] = useState(false);
  const [newBranch, setNewBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState("");

  // Force-delete confirmation target when a worktree has uncommitted changes
  const [forceRemovePath, setForceRemovePath] = useState<string | null>(null);

  const refreshWorktrees = useCallback(
    async (signal?: AbortSignal) => {
      if (!uuid || !repoPath) return;
      setLoading(true);
      setError(null);
      try {
        const res = await listProjectWorktrees(uuid, repoPath, signal);
        if (signal?.aborted) return;
        setLegacyMode(false);
        setWorktrees(res.worktrees || []);
        setBranches(res.branches || []);
        setOffline(Boolean(res.offline));
        const mainWt = (res.worktrees || []).find((w) => w.is_main);
        if (mainWt && !baseBranch) {
          setBaseBranch(mainWt.branch !== "Detached HEAD" ? mainWt.branch : "");
        }
        // Clear stale active worktree if it was deleted externally
        if (
          projectUuid &&
          activeWorktree &&
          !activeWorktree.isMain &&
          !(res.worktrees || []).some((w) => w.path === activeWorktree.path)
        ) {
          setActiveWorktree(projectUuid, null);
        }
      } catch (cause: any) {
        if (signal?.aborted) return;
        // Graceful fallback when connected to a backend that hasn't deployed /git/worktrees/ yet
        if (cause?.response?.status === 404) {
          try {
            const status = await repositoryRequest<RepositoryStatus>(uuid, "git/repository", { path: repoPath }, signal);
            if (signal?.aborted) return;
            setLegacyMode(true);
            setOffline(false);
            const mainEntry: ProjectWorktree = {
              path: repoPath,
              name: repoPath.split("/").pop() || activeProject?.slug || "main",
              branch: status.branch || activeProject?.default_branch || "main",
              head: (status.head_commit || "").slice(0, 7),
              is_main: true,
              dirty_count: Array.isArray(status.files) ? status.files.length : 0,
            };
            setWorktrees([mainEntry]);
            setBranches(status.branches || []);
            if (!baseBranch && mainEntry.branch !== "Detached HEAD") {
              setBaseBranch(mainEntry.branch);
            }
            return;
          } catch (fallbackErr) {
            if (!signal?.aborted) {
              setError(repositoryError(fallbackErr));
            }
            return;
          }
        }
        setError(repositoryError(cause));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [uuid, repoPath, baseBranch, projectUuid, activeWorktree, setActiveWorktree],
  );

  // Initial load + refresh when opened
  useEffect(() => {
    if (!uuid || !repoPath) return;
    const controller = new AbortController();
    void refreshWorktrees(controller.signal);
    return () => controller.abort();
  }, [uuid, repoPath]);

  useEffect(() => {
    if (!open || !uuid || !repoPath) return;
    const controller = new AbortController();
    void refreshWorktrees(controller.signal);
    return () => controller.abort();
  }, [open, uuid, repoPath]);

  // Sync with existing conversation's bound worktree when opening a chat (Cloud VMs only)
  useEffect(() => {
    if (isLocalMode || inline || !conversationId || !uuid || !repoPath || !projectUuid) return;
    const controller = new AbortController();
    chatCheckoutRequest(uuid, conversationId, repoPath, controller.signal)
      .then((checkout) => {
        if (controller.signal.aborted) return;
        if (checkout.worktree_path) {
          const name = checkout.worktree_path.split("/").pop() || checkout.branch || "worktree";
          setActiveWorktree(projectUuid, {
            path: checkout.worktree_path,
            name,
            branch: checkout.branch || name,
            isMain: false,
          });
        } else {
          setActiveWorktree(projectUuid, null);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [inline, conversationId, uuid, repoPath, projectUuid, setActiveWorktree]);

  const mainWorktree = useMemo(
    () => worktrees.find((w) => w.is_main) || null,
    [worktrees],
  );
  const linkedWorktrees = useMemo(
    () => worktrees.filter((w) => !w.is_main),
    [worktrees],
  );

  const selectedWorktree = useMemo(() => {
    if (activeWorktree && !activeWorktree.isMain) {
      return (
        worktrees.find((w) => w.path === activeWorktree.path) || {
          path: activeWorktree.path,
          name: activeWorktree.name,
          branch: activeWorktree.branch,
          head: "",
          is_main: false,
          dirty_count: 0,
        }
      );
    }
    return mainWorktree;
  }, [activeWorktree, worktrees, mainWorktree]);

  const pendingHere =
    pendingBranch && projectUuid && pendingBranch.project === projectUuid ? pendingBranch : null;

  const locked = generating && Boolean(conversationId);
  const isLinkedActive = Boolean((selectedWorktree && !selectedWorktree.is_main) || pendingHere);

  const notifyRepoChanged = () => {
    if (uuid && repoPath) {
      useRepositoryChanges.getState().changed(`${uuid}:${repoPath}`);
    }
    if (uuid && selectedWorktree?.path) {
      useRepositoryChanges.getState().changed(`${uuid}:${selectedWorktree.path}`);
    }
  };

  const handleSelectWorktree = async (wt: ProjectWorktree) => {
    if (busy || locked || !projectUuid) return;
    setError(null);
    setForceRemovePath(null);

    if (!isLocalMode && !inline && conversationId && uuid && repoPath) {
      setBusy(true);
      try {
        await selectChatWorktree(
          uuid,
          conversationId,
          repoPath,
          wt.is_main ? "" : wt.path,
        );
      } catch (cause) {
        setError(repositoryError(cause));
        setBusy(false);
        return;
      } finally {
        setBusy(false);
      }
    }

    setPendingBranch(null);
    setActiveWorktree(
      projectUuid,
      wt.is_main
        ? null
        : {
            path: wt.path,
            name: wt.name,
            branch: wt.branch,
            isMain: false,
          },
    );
    notifyRepoChanged();
    setOpen(false);
    setQuery("");
    onSelected?.();
  };

  const handleCreateWorktree = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newBranch.trim();
    if (!trimmed || !uuid || !repoPath || !projectUuid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const localNames = new Set(branches.filter((b) => !b.remote).map((b) => b.name));
      if (legacyMode) {
        if (!inline && conversationId) {
          const checkout = await chatCheckoutSwitch(uuid, conversationId, repoPath, trimmed, !localNames.has(trimmed));
          if (checkout.worktree_path) {
            setActiveWorktree(projectUuid, {
              path: checkout.worktree_path,
              name: trimmed,
              branch: checkout.branch || trimmed,
              isMain: false,
            });
          }
        } else {
          setPendingBranch({ project: projectUuid, branch: trimmed, create: !localNames.has(trimmed) });
        }
        toaster.create({
          title: t("projects.worktrees.createdTitle", { defaultValue: "Worktree created" }),
          description: trimmed,
          type: "success",
        });
        notifyRepoChanged();
        setCreating(false);
        setNewBranch("");
        setOpen(false);
        onSelected?.();
        return;
      }
      const res = await createProjectWorktree(uuid, {
        path: repoPath,
        branch: trimmed,
        base_branch: localNames.has(trimmed) ? undefined : baseBranch || undefined,
        create_branch: !localNames.has(trimmed),
        conversation_id: !inline ? conversationId : null,
      });
      setWorktrees(res.worktrees || []);
      setBranches(res.branches || []);
      const created = res.created;
      if (created) {
        setPendingBranch(null);
        setActiveWorktree(projectUuid, {
          path: created.path,
          name: created.name,
          branch: created.branch,
          isMain: false,
        });
        toaster.create({
          title: t("projects.worktrees.createdTitle", { defaultValue: "Worktree created" }),
          description: created.branch,
          type: "success",
        });
      }
      notifyRepoChanged();
      setCreating(false);
      setNewBranch("");
      setOpen(false);
      onSelected?.();
    } catch (cause) {
      setError(repositoryError(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveWorktree = async (
    wt: ProjectWorktree,
    force = false,
    e?: React.MouseEvent,
  ) => {
    if (e) e.stopPropagation();
    if (!uuid || !repoPath || busy || wt.is_main) return;
    if (wt.dirty_count > 0 && !force) {
      setForceRemovePath(wt.path);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await removeProjectWorktree(uuid, repoPath, wt.path, force);
      setWorktrees(res.worktrees || []);
      setBranches(res.branches || []);
      setForceRemovePath(null);
      if (projectUuid && activeWorktree?.path === wt.path) {
        setActiveWorktree(projectUuid, null);
      }
      notifyRepoChanged();
      toaster.create({
        title: t("projects.worktrees.removedTitle", { defaultValue: "Worktree removed" }),
        description: wt.branch || wt.name,
        type: "info",
      });
    } catch (cause) {
      const msg = repositoryError(cause);
      if (!force && /uncommitted|dirty/i.test(msg)) {
        setForceRemovePath(wt.path);
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const filteredLinked = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return linkedWorktrees;
    return linkedWorktrees.filter(
      (wt) =>
        wt.branch.toLowerCase().includes(q) ||
        wt.name.toLowerCase().includes(q),
    );
  }, [linkedWorktrees, query]);

  const localBranchOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: string[] = [];
    for (const b of branches) {
      if (!seen.has(b.name)) {
        seen.add(b.name);
        opts.push(b.name);
      }
    }
    return opts;
  }, [branches]);

  const triggerLabel =
    pendingHere?.branch ||
    selectedWorktree?.branch ||
    activeProject?.default_branch ||
    t("projects.worktrees.mainLabel", { defaultValue: "Main" });

  const contents = (
    <div className="space-y-1.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("projects.worktrees.title", { defaultValue: "Worktrees" })}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={loading || busy}
            onClick={() => void refreshWorktrees()}
            title={t("projects.branchPicker.refreshBranches")}
            aria-label={t("projects.branchPicker.refreshBranches")}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <LuRefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
          </button>
          <button
            type="button"
            disabled={busy || locked || offline}
            onClick={() => {
              setCreating((prev) => !prev);
              setError(null);
              setForceRemovePath(null);
            }}
            data-testid="worktree-new-toggle"
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors disabled:opacity-50",
              creating
                ? "bg-muted text-foreground"
                : "bg-foreground text-background hover:bg-foreground/90",
            )}
          >
            <LuPlus className="h-3 w-3" />
            <span>{t("projects.worktrees.newButton", { defaultValue: "New" })}</span>
          </button>
        </div>
      </div>

      {locked && (
        <p role="status" className="px-2 py-1 text-[11px] text-muted-foreground">
          {t("projects.branchPicker.branchLockedWhileRunning")}
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg bg-destructive/10 px-2.5 py-2 text-[11px] text-destructive"
        >
          <span className="min-w-0 flex-1 leading-relaxed">{error}</span>
          <button
            type="button"
            onClick={() => void refreshWorktrees()}
            className="shrink-0 font-medium underline underline-offset-2"
          >
            {t("common.retry")}
          </button>
        </div>
      )}

      {/* Inline Create Worktree Form */}
      {creating && (
        <form
          onSubmit={(e) => void handleCreateWorktree(e)}
          data-testid="worktree-create-form"
          className="rounded-lg border border-border/70 bg-muted/25 p-2.5 space-y-2"
        >
          <div className="space-y-1">
            <label className="block text-[10.5px] font-medium text-muted-foreground">
              {t("projects.worktrees.branchNameLabel", { defaultValue: "Branch name" })}
            </label>
            <input
              type="text"
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
              placeholder="feat/new-feature"
              autoFocus
              disabled={busy}
              className="h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-xs outline-none focus:border-ring"
            />
          </div>
          {localBranchOptions.length > 0 && (
            <div className="space-y-1">
              <label className="block text-[10.5px] font-medium text-muted-foreground">
                {t("projects.worktrees.baseBranchLabel", { defaultValue: "Base branch" })}
              </label>
              <select
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                disabled={busy}
                className="h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-xs outline-none focus:border-ring"
              >
                {localBranchOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex items-center justify-end gap-1.5 pt-0.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setNewBranch("");
                setError(null);
              }}
              className="h-7 px-2 text-[11px]"
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={busy || !newBranch.trim()}
              className="h-7 gap-1 px-2.5 text-[11px] bg-foreground text-background hover:bg-foreground/90"
            >
              {busy && <LuLoaderCircle className="h-3 w-3 animate-spin" />}
              <span>{t("projects.worktrees.createSubmit", { defaultValue: "Create worktree" })}</span>
            </Button>
          </div>
        </form>
      )}

      {/* Search (shown when multiple linked worktrees exist) */}
      {linkedWorktrees.length > 3 && (
        <div className="px-1">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("projects.worktrees.filterPlaceholder", { defaultValue: "Filter worktrees..." })}
            className="h-7 w-full rounded-md border border-border/60 bg-background/60 px-2 text-xs outline-none focus:border-ring"
          />
        </div>
      )}

      {loading && worktrees.length === 0 ? (
        <p role="status" className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
          <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
          {t("projects.worktrees.loading", { defaultValue: "Loading worktrees..." })}
        </p>
      ) : (
        <div className="max-h-60 overflow-y-auto space-y-0.5">
          {/* Main checkout */}
          {mainWorktree && (
            <button
              type="button"
              disabled={busy || locked}
              onClick={() => void handleSelectWorktree(mainWorktree)}
              data-testid="worktree-item-main"
              className={cn(
                "flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs transition-colors disabled:opacity-50",
                !isLinkedActive
                  ? "bg-accent text-accent-foreground"
                  : "hover:bg-muted/60 text-foreground",
              )}
            >
              <LuFolderGit2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-mono font-medium">{mainWorktree.branch}</span>
                  <span className="shrink-0 rounded bg-muted px-1 py-px text-[9.5px] font-medium text-muted-foreground">
                    {t("projects.worktrees.mainBadge", { defaultValue: "Main" })}
                  </span>
                </div>
              </div>
              {mainWorktree.dirty_count > 0 && (
                <span
                  title={`${mainWorktree.dirty_count} uncommitted changes`}
                  className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-px font-mono text-[10px] text-amber-600 dark:text-amber-400"
                >
                  {mainWorktree.dirty_count}
                </span>
              )}
              {!isLinkedActive && <LuCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />}
            </button>
          )}

          {/* Pending branch (pre-chat legacy fallback) */}
          {pendingHere && !linkedWorktrees.some((wt) => wt.branch === pendingHere.branch) && (
            <div className="pt-1 space-y-0.5">
              <div className="flex items-center gap-2 rounded-lg bg-accent px-2 py-1.5 text-xs text-accent-foreground">
                <LuGitFork className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono font-medium">{pendingHere.branch}</div>
                  <div className="text-[10px] text-muted-foreground">New checkout on first message</div>
                </div>
                <LuCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              </div>
            </div>
          )}

          {/* Linked worktrees */}
          {filteredLinked.length > 0 && (
            <div className="pt-1 space-y-0.5">
              <div className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
                {t("projects.worktrees.isolatedSection", { defaultValue: "Isolated Worktrees" })}
              </div>
              {filteredLinked.map((wt) => {
                const isSelected = selectedWorktree?.path === wt.path;
                const confirmingForce = forceRemovePath === wt.path;
                return (
                  <div
                    key={wt.path}
                    data-testid={`worktree-item-${wt.name}`}
                    className={cn(
                      "group rounded-lg transition-colors",
                      isSelected ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
                    )}
                  >
                    <div className="flex items-center gap-1.5 px-2 py-1.5">
                      <button
                        type="button"
                        disabled={busy || locked}
                        onClick={() => void handleSelectWorktree(wt)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs disabled:opacity-50"
                      >
                        <LuGitFork
                          className={cn(
                            "h-3.5 w-3.5 shrink-0",
                            isSelected ? "text-emerald-500" : "text-muted-foreground",
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono font-medium text-foreground">
                            {wt.branch}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                            <span className="truncate">{wt.name}</span>
                            {wt.conversation_count ? (
                              <span>· {wt.conversation_count} chat</span>
                            ) : null}
                          </div>
                        </div>
                      </button>

                      {wt.dirty_count > 0 && (
                        <span
                          title={`${wt.dirty_count} uncommitted changes`}
                          className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-px font-mono text-[10px] text-amber-600 dark:text-amber-400"
                        >
                          {wt.dirty_count}
                        </span>
                      )}

                      {isSelected && (
                        <LuCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                      )}

                      <button
                        type="button"
                        disabled={busy}
                        onClick={(e) => void handleRemoveWorktree(wt, false, e)}
                        title={t("projects.worktrees.removeTooltip", { defaultValue: "Remove worktree" })}
                        aria-label={`Remove worktree ${wt.name}`}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 disabled:opacity-30"
                      >
                        <LuTrash2 className="h-3 w-3" />
                      </button>
                    </div>

                    {confirmingForce && (
                      <div className="mx-2 mb-2 flex items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10.5px]">
                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                          <LuTriangleAlert className="h-3 w-3 shrink-0" />
                          Uncommitted changes
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setForceRemovePath(null)}
                            className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={(e) => void handleRemoveWorktree(wt, true, e)}
                            className="rounded bg-destructive px-1.5 py-0.5 font-medium text-destructive-foreground hover:bg-destructive/90"
                          >
                            Force remove
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {linkedWorktrees.length === 0 && !creating && !loading && (
            <p className="px-2 py-2 text-[11px] text-muted-foreground">
              {offline
                ? t("projects.worktrees.offlineHint", {
                    defaultValue: "Machine is sleeping — start it or send a message to manage worktrees.",
                  })
                : t("projects.worktrees.emptyHint", {
                    defaultValue: "Create a worktree to work on another branch in parallel without touching Main.",
                  })}
            </p>
          )}
        </div>
      )}
    </div>
  );

  if (inline) return contents;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQuery("");
          setCreating(false);
          setForceRemovePath(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="worktree-picker-trigger"
          aria-label={t("projects.worktrees.triggerAria", {
            name: triggerLabel,
            defaultValue: "Worktree: {{name}}",
          })}
          title={selectedWorktree?.path || repoPath}
          className={cn(
            "inline-flex h-8 max-w-52 items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors",
            isLinkedActive
              ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          {isLinkedActive ? (
            <LuGitFork className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <LuGitBranch className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="truncate font-mono">{triggerLabel}</span>
          {selectedWorktree && selectedWorktree.dirty_count > 0 && (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
          )}
          <LuChevronDown className="h-3 w-3 shrink-0 opacity-70" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        onFocusOutside={(e) => e.preventDefault()}
        className="w-[320px] max-w-[calc(100vw-2rem)] rounded-xl border border-border/70 bg-popover/95 p-2.5 shadow-2xl backdrop-blur-xl"
      >
        {contents}
      </PopoverContent>
    </Popover>
  );
}
