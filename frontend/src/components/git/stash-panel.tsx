"use client";

import { useCallback, useEffect, useState } from "react";
import {
  LuArchive,
  LuArchiveRestore,
  LuLoaderCircle,
  LuPlay,
  LuRefreshCw,
  LuTrash2,
  LuX,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { RepositoryTimestamp } from "@/components/git/repository-ui";
import {
  repositoryError,
  repositoryMutation,
  repositoryRequest,
  type RepositoryStashEntry,
  type RepositoryStatus,
} from "@/lib/repository-api";
import { toaster } from "@/components/ui/toaster";

interface StashPanelProps {
  uuid: string;
  repoPath: string;
  hasChanges: boolean;
  onStatusChange: (status: RepositoryStatus) => void;
}

export function StashPanel({ uuid, repoPath, hasChanges, onStatusChange }: StashPanelProps) {
  const [stashes, setStashes] = useState<RepositoryStashEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [confirmDrop, setConfirmDrop] = useState<string | null>(null);

  const loadStashes = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await repositoryRequest<{ stashes: RepositoryStashEntry[] }>(
          uuid,
          "git/stash/list",
          { path: repoPath },
          signal,
        );
        if (!signal?.aborted) {
          setStashes(res.stashes || []);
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
    setConfirmDrop(null);
    setStashes([]);
    const controller = new AbortController();
    void loadStashes(controller.signal);
    return () => controller.abort();
  }, [loadStashes]);

  const handlePush = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("push");
    try {
      const res = await repositoryMutation<{ status: RepositoryStatus; stashes: RepositoryStashEntry[] }>(
        uuid,
        "git/stash/push",
        {
          path: repoPath,
          message: message.trim() || undefined,
          include_untracked: includeUntracked,
        },
      );
      setMessage("");
      setStashes(res.stashes || []);
      if (res.status) onStatusChange(res.status);
      toaster.create({ title: "Changes stashed", type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setBusy(null);
    }
  };

  const handleApply = async (ref: string, pop: boolean) => {
    setBusy(`${pop ? "pop" : "apply"}:${ref}`);
    try {
      const res = await repositoryMutation<{ status: RepositoryStatus; stashes: RepositoryStashEntry[] }>(
        uuid,
        "git/stash/apply",
        { path: repoPath, ref, pop },
      );
      setStashes(res.stashes || []);
      if (res.status) onStatusChange(res.status);
      toaster.create({ title: pop ? `Popped ${ref}` : `Applied ${ref}`, type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setBusy(null);
    }
  };

  const handleDrop = async (ref: string) => {
    setBusy(`drop:${ref}`);
    try {
      const res = await repositoryMutation<{ status: RepositoryStatus; stashes: RepositoryStashEntry[] }>(
        uuid,
        "git/stash/drop",
        { path: repoPath, ref },
      );
      setConfirmDrop(null);
      setStashes(res.stashes || []);
      if (res.status) onStatusChange(res.status);
      toaster.create({ title: `Dropped ${ref}`, type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <form
        onSubmit={handlePush}
        className="space-y-2.5 rounded-xl border border-border/60 bg-card p-3 shadow-sm shadow-black/[0.02]"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold">
            <LuArchive className="h-3.5 w-3.5 text-muted-foreground" />
            Stash Current Changes
          </span>
          <button
            type="button"
            onClick={() => void loadStashes()}
            disabled={loading || busy !== null}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            title="Refresh stashes"
          >
            <LuRefreshCw className={loading ? "h-3 w-3 animate-spin" : "h-3 w-3"} />
          </button>
        </div>
        <input
          type="text"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Optional stash message (e.g. WIP auth refactor)…"
          disabled={busy !== null}
          className="h-8 w-full rounded-lg border border-border/60 bg-background px-2.5 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
        />
        <div className="flex items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
            <input
              type="checkbox"
              checked={includeUntracked}
              onChange={(e) => setIncludeUntracked(e.target.checked)}
              className="rounded border-border"
            />
            Include untracked files
          </label>
          <Button
            type="submit"
            size="sm"
            disabled={!hasChanges || busy !== null}
            className="h-7 gap-1.5 rounded-md text-[11px]"
          >
            {busy === "push" ? (
              <LuLoaderCircle className="h-3 w-3 animate-spin" />
            ) : (
              <LuArchive className="h-3 w-3" />
            )}
            Stash
          </Button>
        </div>
      </form>

      <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
        <div className="flex items-center justify-between border-b border-border/50 bg-muted/20 px-3 py-2">
          <h3 className="text-[11px] font-semibold">
            Saved Stashes
            <span className="ml-2 font-mono text-[10px] font-normal text-muted-foreground">
              {stashes.length}
            </span>
          </h3>
        </div>
        {loading && !stashes.length ? (
          <p className="px-4 py-6 text-center text-xs text-muted-foreground">Loading stashes…</p>
        ) : !stashes.length ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">
            No stashes yet. Save work-in-progress changes above without committing.
          </p>
        ) : (
          <ul className="divide-y divide-border/40">
            {stashes.map((item) => (
              <li key={item.ref} className="flex items-center gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[11px] font-medium" title={item.message}>
                    {item.message || item.ref}
                  </p>
                  <p className="mt-0.5 flex items-center gap-2 text-[10px] text-muted-foreground">
                    <span className="font-mono">{item.ref}</span>
                    {item.date && (
                      <>
                        <span aria-hidden>·</span>
                        <RepositoryTimestamp value={item.date} />
                      </>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleApply(item.ref, false)}
                    title="Apply stash (keep in list)"
                    className="inline-flex h-6 items-center gap-1 rounded border border-border/60 bg-background px-2 text-[10px] hover:bg-muted disabled:opacity-40"
                  >
                    <LuPlay className="h-2.5 w-2.5" />
                    Apply
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void handleApply(item.ref, true)}
                    title="Pop stash (apply and remove)"
                    className="inline-flex h-6 items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 text-[10px] text-emerald-500 hover:bg-emerald-500/20 disabled:opacity-40"
                  >
                    <LuArchiveRestore className="h-2.5 w-2.5" />
                    Pop
                  </button>
                  {confirmDrop === item.ref ? (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void handleDrop(item.ref)}
                        className="inline-flex h-6 items-center gap-1 rounded bg-destructive px-2 text-[10px] font-medium text-destructive-foreground"
                      >
                        Confirm Drop
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDrop(null)}
                        aria-label="Cancel drop"
                        className="inline-flex h-6 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                      >
                        <LuX className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => setConfirmDrop(item.ref)}
                      title="Drop stash"
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
                    >
                      <LuTrash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
