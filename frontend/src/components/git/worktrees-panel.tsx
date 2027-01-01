"use client";

import { useCallback, useEffect, useState } from "react";
import {
  LuCheck,
  LuGitBranch,
  LuLoaderCircle,
  LuPlus,
  LuRefreshCw,
  LuTrash2,
  LuX,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import {
  LOCAL_REPOSITORY_UUID,
  createProjectWorktree,
  listProjectWorktrees,
  removeProjectWorktree,
  repositoryError,
  selectChatWorktree,
  type ProjectWorktree,
} from "@/lib/repository-api";
import { getWorktreeProjectKey, useChatBranchStore } from "@/stores/chat-branch";
import useChatStore from "@/stores/chat";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { LOCAL_AGENT_TARGET_CHANGED_EVENT, getActiveLocalAgentTarget } from "@/lib/request-stream";
import type { LocalAgentTarget } from "@/lib/desktop-bridge-types";
import { toaster } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";

interface WorktreesPanelProps {
  uuid: string;
  repoPath: string;
  onWorktreeChanged?: () => void;
}

export function WorktreesPanel({ uuid, repoPath, onWorktreeChanged }: WorktreesPanelProps) {
  const [worktrees, setWorktrees] = useState<ProjectWorktree[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [branch, setBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const currentProject = useSandboxProjectsStore((s) => s.currentSandbox);
  const currentConversationId = useChatStore((s) => s.conversationId);
  const [localTarget, setLocalTarget] = useState<LocalAgentTarget | null>(() => getActiveLocalAgentTarget());
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onChanged = () => setLocalTarget(getActiveLocalAgentTarget());
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onChanged);
  }, []);

  const isLocal = uuid === LOCAL_REPOSITORY_UUID;
  const effectiveProjectUuid =
    isLocal && localTarget?.kind !== "docker"
      ? currentProject?.runtime_kind === "local"
        ? currentProject.uuid
        : null
      : isLocal
        ? null
        : currentProject?.uuid;
  const projectKey =
    getWorktreeProjectKey({
      localTarget: isLocal ? localTarget : null,
      projectUuid: effectiveProjectUuid,
    }) ||
    (isLocal && localTarget?.kind === "docker" && localTarget.containerName
      ? `docker:${localTarget.containerName}:${repoPath.replace(/^docker:\/\/[^/]+/, "") || "/workspace"}`
      : `cloud:${uuid}:${repoPath}`);
  const activeWorktree = useChatBranchStore((s) => (projectKey ? s.activeByProject[projectKey] || null : null));

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await listProjectWorktrees(uuid, repoPath, signal);
        if (!signal?.aborted) {
          setWorktrees(res.worktrees || []);
        }
      } catch (err) {
        if (!signal?.aborted) {
          toaster.create({ title: repositoryError(err), type: "error" });
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [uuid, repoPath],
  );

  useEffect(() => {
    setConfirmRemove(null);
    setWorktrees([]);
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const handleSelect = async (wt: ProjectWorktree, silent = false) => {
    if (!isLocal && currentConversationId) {
      try {
        await selectChatWorktree(uuid, currentConversationId, repoPath, wt.is_main ? "" : wt.path);
      } catch (err) {
        toaster.create({ title: repositoryError(err), type: "error" });
        return;
      }
    }
    useChatBranchStore.getState().setActiveWorktree(projectKey, {
      path: wt.path,
      name: wt.name,
      branch: wt.branch,
      isMain: wt.is_main,
    });
    onWorktreeChanged?.();
    if (!silent) {
      toaster.create({ title: `Switched workspace to ${wt.branch} (${wt.name})`, type: "success" });
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanBranch = branch.trim();
    if (!cleanBranch) return;
    setBusy("create");
    try {
      const res = await createProjectWorktree(uuid, {
        path: repoPath,
        branch: cleanBranch,
        base_branch: baseBranch.trim() || undefined,
        create_branch: true,
        conversation_id: !isLocal ? currentConversationId : undefined,
      });
      setBranch("");
      setBaseBranch("");
      setWorktrees(res.worktrees || []);
      if (res.created) {
        await handleSelect(res.created, true);
      } else {
        onWorktreeChanged?.();
      }
      toaster.create({ title: `Created & switched to worktree ${cleanBranch}`, type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async (wt: ProjectWorktree, force = false) => {
    setBusy(`remove:${wt.path}`);
    try {
      const res = await removeProjectWorktree(uuid, repoPath, wt.path, force);
      setConfirmRemove(null);
      setWorktrees(res.worktrees || []);
      if (activeWorktree && activeWorktree.path === wt.path && projectKey) {
        const mainWt = (res.worktrees || []).find((w) => w.is_main);
        if (mainWt) {
          useChatBranchStore.getState().setActiveWorktree(projectKey, {
            path: mainWt.path,
            name: mainWt.name,
            branch: mainWt.branch,
            isMain: true,
          });
        } else {
          useChatBranchStore.getState().clearActiveWorktree(projectKey);
        }
      }
      onWorktreeChanged?.();
      toaster.create({ title: `Removed worktree ${wt.name}`, type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <form
        onSubmit={handleCreate}
        className="space-y-2.5 rounded-xl border border-border/60 bg-card p-3 shadow-sm shadow-black/[0.02]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold">
            <LuGitBranch className="h-3.5 w-3.5 text-muted-foreground" />
            New Linked Worktree
          </span>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || busy !== null}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            title="Refresh worktrees"
          >
            <LuRefreshCw className={loading ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
          </button>
        </div>
        <div className="space-y-2">
          <input
            type="text"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="Branch name (e.g. feat/git-graph)"
            disabled={busy !== null}
            className="h-8 w-full rounded-lg border border-border/60 bg-background px-2.5 font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          />
          <input
            type="text"
            value={baseBranch}
            onChange={(e) => setBaseBranch(e.target.value)}
            placeholder="Base branch (optional, default HEAD)"
            disabled={busy !== null}
            className="h-8 w-full rounded-lg border border-border/60 bg-background px-2.5 font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          />
        </div>
        <Button
          type="submit"
          size="sm"
          disabled={!branch.trim() || busy !== null}
          className="h-7 w-full gap-1.5 rounded-md text-[11px]"
        >
          {busy === "create" ? (
            <LuLoaderCircle className="h-3 w-3 animate-spin" />
          ) : (
            <LuPlus className="h-3 w-3" />
          )}
          Create & Switch Worktree
        </Button>
      </form>

      <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
        <div className="flex items-center justify-between border-b border-border/50 bg-muted/20 px-3 py-2">
          <h3 className="text-[11px] font-semibold">
            Worktrees
            <span className="ml-2 font-mono text-[10px] font-normal text-muted-foreground">
              {worktrees.length}
            </span>
          </h3>
        </div>
        {loading && !worktrees.length ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">Loading worktrees…</p>
        ) : !worktrees.length ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">No worktrees detected.</p>
        ) : (
          <ul className="divide-y divide-border/40">
            {worktrees.map((wt) => {
              const isActive = activeWorktree ? activeWorktree.path === wt.path : wt.is_main;
              return (
                <li
                  key={wt.path}
                  className={cn("flex items-center gap-2 px-3 py-2.5", isActive && "bg-emerald-500/5")}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-mono text-[11px] font-medium">{wt.branch}</span>
                      {wt.is_main && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground">
                          main
                        </span>
                      )}
                      {wt.dirty_count > 0 && (
                        <span className="rounded bg-amber-500/10 px-1.5 py-0.5 font-mono text-[9px] text-amber-500">
                          {wt.dirty_count} modified
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[9.5px] text-muted-foreground" title={wt.path}>
                      {wt.path} {wt.head ? `· ${wt.head}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {isActive ? (
                      <span className="inline-flex h-6 items-center gap-1 rounded bg-emerald-500/15 px-2 text-[10px] font-medium text-emerald-500">
                        <LuCheck className="h-3 w-3" />
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleSelect(wt)}
                        className="inline-flex h-6 items-center rounded border border-border/60 bg-background px-2 text-[10px] hover:bg-muted disabled:opacity-40"
                      >
                        Switch
                      </button>
                    )}
                    {!wt.is_main && (
                      confirmRemove === wt.path ? (
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleRemove(wt, wt.dirty_count > 0)}
                            className="inline-flex h-6 items-center rounded bg-destructive px-2 text-[10px] font-medium text-destructive-foreground"
                          >
                            {wt.dirty_count > 0 ? "Force Remove" : "Confirm"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemove(null)}
                            aria-label="Cancel remove"
                            className="inline-flex h-6 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                          >
                            <LuX className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => setConfirmRemove(wt.path)}
                          title="Remove worktree"
                          className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                        >
                          <LuTrash2 className="h-3 w-3" />
                        </button>
                      )
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
