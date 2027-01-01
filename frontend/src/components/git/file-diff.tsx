"use client";

import { useEffect, useMemo, useState } from "react";
import { LuColumns2, LuMinus, LuPlus, LuRows2, LuUndo2 } from "react-icons/lu";
import {
  repositoryError,
  repositoryMutation,
  repositoryRequest,
  repositoryUnavailable,
  type RepositoryStatus,
} from "@/lib/repository-api";
import {
  buildSplitDiffRows,
  parseUnifiedDiff,
  type ParsedDiffHunk,
} from "@/lib/git-diff-parser";
import { cn } from "@/lib/utils";
import { toaster } from "@/components/ui/toaster";

export type DiffViewMode = "unified" | "split";

interface FileDiffProps {
  uuid?: string;
  repoPath?: string;
  path?: string;
  file: string;
  mode?: "all" | "staged" | "unstaged";
  revision?: string | number;
  /** Optional pre-fetched diff (e.g. from commit history inspector) */
  staticDiff?: string;
  /** Show inline merge conflict resolution buttons when true or markers detected */
  isConflict?: boolean;
  /** Allow per-hunk stage / unstage / revert when viewing staged or unstaged changes */
  enableHunkActions?: boolean;
  /** Default view layout */
  defaultViewMode?: DiffViewMode;
  onStatusChange?: (status: RepositoryStatus) => void;
  onRepositoryUnavailable?: (path: string) => void;
}

export function FileDiff({
  uuid,
  repoPath: repoPathProp,
  path: legacyPath,
  file,
  mode = "all",
  revision = "",
  staticDiff,
  isConflict = false,
  enableHunkActions = false,
  defaultViewMode = "unified",
  onStatusChange,
  onRepositoryUnavailable,
}: FileDiffProps) {
  const repoPath = repoPathProp || legacyPath;
  const [state, setState] = useState<{ diff: string; message?: string; loading: boolean; error: string | null }>({
    diff: staticDiff ?? "",
    loading: staticDiff === undefined,
    error: null,
  });
  const [viewMode, setViewMode] = useState<DiffViewMode>(defaultViewMode);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmRevertHunk, setConfirmRevertHunk] = useState<number | null>(null);

  useEffect(() => {
    if (staticDiff !== undefined) {
      setState({ diff: staticDiff, loading: false, error: null });
      return;
    }
    if (!uuid || !repoPath) {
      setState({ diff: "", loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    setState({ diff: "", loading: true, error: null });
    repositoryRequest<{ diff: string; message?: string }>(
      uuid,
      "git/file-diff",
      { path: repoPath, file, mode },
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setState({ diff: data.diff, message: data.message, loading: false, error: null });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          if (repositoryUnavailable(error) && repoPath) {
            onRepositoryUnavailable?.(repoPath);
          }
          setState({ diff: "", loading: false, error: repositoryError(error) });
        }
      });
    return () => controller.abort();
  }, [uuid, repoPath, file, mode, revision, staticDiff, onRepositoryUnavailable]);

  const parsed = useMemo(() => parseUnifiedDiff(state.diff), [state.diff]);
  const showConflictBar = Boolean(uuid && repoPath && (isConflict || parsed.hasConflictMarkers));
  const canStageHunk = Boolean(enableHunkActions && uuid && repoPath && mode === "unstaged" && !isConflict);
  const canUnstageHunk = Boolean(enableHunkActions && uuid && repoPath && mode === "staged" && !isConflict);

  const runHunkAction = async (hunk: ParsedDiffHunk, hunkMode: "stage" | "unstage" | "revert") => {
    if (!uuid || !repoPath) return;
    const key = `hunk:${hunk.index}:${hunkMode}`;
    setBusyKey(key);
    try {
      const updated = await repositoryMutation<RepositoryStatus>(uuid, "git/hunk", {
        path: repoPath,
        file,
        patch: hunk.patch,
        mode: hunkMode,
      });
      setConfirmRevertHunk(null);
      onStatusChange?.(updated);
    } catch (error) {
      toaster.create({ title: repositoryError(error), type: "error" });
    } finally {
      setBusyKey(null);
    }
  };

  const runConflictAction = async (strategy: "ours" | "theirs" | "both" | "mark_resolved") => {
    if (!uuid || !repoPath) return;
    const key = `conflict:${strategy}`;
    setBusyKey(key);
    try {
      const updated = await repositoryMutation<RepositoryStatus>(uuid, "git/conflict-resolve", {
        path: repoPath,
        file,
        strategy,
      });
      onStatusChange?.(updated);
      toaster.create({
        title:
          strategy === "ours"
            ? "Accepted current changes"
            : strategy === "theirs"
              ? "Accepted incoming changes"
              : strategy === "both"
                ? "Accepted both changes"
                : "Marked conflict as resolved",
        type: "success",
      });
    } catch (error) {
      toaster.create({ title: repositoryError(error), type: "error" });
    } finally {
      setBusyKey(null);
    }
  };

  if (state.loading) {
    return <p className="px-3 py-2 text-xs text-muted-foreground">Loading diff…</p>;
  }
  if (state.error) {
    return <p className="px-3 py-2 text-xs text-destructive">{state.error}</p>;
  }

  return (
    <div className="border-t border-border/50 bg-background/60">
      {showConflictBar && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px]">
          <span className="font-medium text-amber-500 mr-1">Merge Conflict:</span>
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => runConflictAction("ours")}
            className="rounded border border-amber-500/40 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-amber-500/20 disabled:opacity-50"
          >
            Accept Current
          </button>
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => runConflictAction("theirs")}
            className="rounded border border-amber-500/40 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-amber-500/20 disabled:opacity-50"
          >
            Accept Incoming
          </button>
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => runConflictAction("both")}
            className="rounded border border-amber-500/40 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-amber-500/20 disabled:opacity-50"
          >
            Accept Both
          </button>
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => runConflictAction("mark_resolved")}
            className="ml-auto rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20 disabled:opacity-50"
          >
            Mark Resolved
          </button>
        </div>
      )}

      {!state.diff ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{state.message || "No line diff available."}</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-border/40 bg-muted/20 px-2.5 py-1 text-[10px] text-muted-foreground">
            <span className="truncate font-mono">
              {parsed.hunks.length} {parsed.hunks.length === 1 ? "hunk" : "hunks"}
            </span>
            <div className="inline-flex items-center rounded border border-border/60 bg-background/60 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("unified")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors",
                  viewMode === "unified"
                    ? "bg-muted text-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
                title="Unified diff"
              >
                <LuRows2 className="h-3 w-3" />
                Unified
              </button>
              <button
                type="button"
                onClick={() => setViewMode("split")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors",
                  viewMode === "split"
                    ? "bg-muted text-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground",
                )}
                title="Side-by-side split diff"
              >
                <LuColumns2 className="h-3 w-3" />
                Split
              </button>
            </div>
          </div>

          <div className="max-h-96 overflow-auto font-mono text-[11px] leading-5">
            {parsed.hunks.length === 0 ? (
              <pre className="p-2 text-muted-foreground whitespace-pre-wrap">{state.diff}</pre>
            ) : (
              parsed.hunks.map((hunk) => (
                <div key={hunk.index} className="border-b border-border/30 last:border-b-0">
                  <div className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-blue-500/10 px-2 py-0.5 text-[10px] text-blue-400 border-y border-blue-500/15">
                    <span className="truncate">{hunk.header}</span>
                    {(canStageHunk || canUnstageHunk) && (
                      <div className="flex shrink-0 items-center gap-1">
                        {canStageHunk && (
                          <>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => runHunkAction(hunk, "stage")}
                              className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-sans font-medium text-emerald-400 hover:bg-emerald-500/25 disabled:opacity-50"
                              title="Stage this hunk"
                            >
                              <LuPlus className="h-2.5 w-2.5" />
                              Stage Hunk
                            </button>
                            {confirmRevertHunk === hunk.index ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busyKey !== null}
                                  onClick={() => runHunkAction(hunk, "revert")}
                                  className="inline-flex items-center gap-0.5 rounded bg-destructive px-1.5 py-0.5 text-[10px] font-sans font-medium text-destructive-foreground disabled:opacity-50"
                                >
                                  Confirm Revert
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRevertHunk(null)}
                                  className="rounded px-1 py-0.5 text-[10px] font-sans text-muted-foreground hover:bg-muted"
                                >
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busyKey !== null}
                                onClick={() => setConfirmRevertHunk(hunk.index)}
                                className="inline-flex items-center gap-0.5 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-sans font-medium text-red-400 hover:bg-red-500/25 disabled:opacity-50"
                                title="Revert this hunk"
                              >
                                <LuUndo2 className="h-2.5 w-2.5" />
                                Revert
                              </button>
                            )}
                          </>
                        )}
                        {canUnstageHunk && (
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => runHunkAction(hunk, "unstage")}
                            className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-sans font-medium text-amber-400 hover:bg-amber-500/25 disabled:opacity-50"
                            title="Unstage this hunk"
                          >
                            <LuMinus className="h-2.5 w-2.5" />
                            Unstage Hunk
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {viewMode === "unified" ? (
                    <div className="min-w-fit">
                      {hunk.lines.map((line, idx) => (
                        <div
                          key={idx}
                          className={cn(
                            "flex whitespace-pre",
                            line.type === "add" && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
                            line.type === "del" && "bg-red-500/12 text-red-600 dark:text-red-400",
                            line.type === "meta" && "text-muted-foreground italic",
                          )}
                        >
                          <span className="w-9 shrink-0 select-none border-r border-border/30 px-1.5 text-right text-[10px] text-muted-foreground/60">
                            {line.oldLine ?? ""}
                          </span>
                          <span className="w-9 shrink-0 select-none border-r border-border/30 px-1.5 text-right text-[10px] text-muted-foreground/60">
                            {line.newLine ?? ""}
                          </span>
                          <span className="px-2">{line.text || " "}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="min-w-[540px]">
                      {buildSplitDiffRows(hunk).map((row, idx) => (
                        <div key={idx} className="grid grid-cols-2 divide-x divide-border/40">
                          <div
                            className={cn(
                              "flex min-w-0 whitespace-pre overflow-hidden",
                              row.left?.type === "del" && "bg-red-500/12 text-red-600 dark:text-red-400",
                              !row.left && "bg-muted/15",
                            )}
                          >
                            <span className="w-9 shrink-0 select-none border-r border-border/30 px-1 text-right text-[10px] text-muted-foreground/60">
                              {row.left?.oldLine ?? ""}
                            </span>
                            <span className="px-1.5 truncate">
                              {row.left ? row.left.text.slice(1) || " " : " "}
                            </span>
                          </div>
                          <div
                            className={cn(
                              "flex min-w-0 whitespace-pre overflow-hidden",
                              row.right?.type === "add" && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
                              !row.right && "bg-muted/15",
                            )}
                          >
                            <span className="w-9 shrink-0 select-none border-r border-border/30 px-1 text-right text-[10px] text-muted-foreground/60">
                              {row.right?.newLine ?? ""}
                            </span>
                            <span className="px-1.5 truncate">
                              {row.right ? row.right.text.slice(1) || " " : " "}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
