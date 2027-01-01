"use client";

import { useState } from "react";
import { LuExternalLink, LuGitPullRequest, LuLoaderCircle } from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  LOCAL_REPOSITORY_UUID,
  createPullRequest,
  repositoryError,
  type RepositoryBranch,
} from "@/lib/repository-api";
import { toaster } from "@/components/ui/toaster";

interface CreatePrPopoverProps {
  uuid: string;
  repoPath: string;
  branch: string;
  branches: RepositoryBranch[];
  githubRepository: string;
  defaultTitle?: string;
}

export function CreatePrPopover({
  uuid,
  repoPath,
  branch,
  branches,
  githubRepository,
  defaultTitle = "",
  disabled = false,
}: CreatePrPopoverProps & { disabled?: boolean }) {
  const candidateBases = Array.from(
    new Set(
      branches
        .map((b) => b.name.replace(/^origin\//, ""))
        .filter((b) => b && b !== branch),
    ),
  );
  const defaultBase =
    (candidateBases.includes("main") && "main") ||
    (candidateBases.includes("master") && "master") ||
    candidateBases[0] ||
    "";

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(defaultTitle || branch.replace(/[-_/]+/g, " "));
  const [base, setBase] = useState(defaultBase);
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const openGithubCompare = () => {
    if (!base || base === branch) return;
    const url = `https://github.com/${githubRepository}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1&title=${encodeURIComponent(title.trim())}&body=${encodeURIComponent(body.trim())}`;
    window.open(url, "_blank", "noopener,noreferrer");
    setOpen(false);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !base || base === branch) return;
    if (uuid === LOCAL_REPOSITORY_UUID) {
      openGithubCompare();
      return;
    }
    setSubmitting(true);
    try {
      const res = await createPullRequest(uuid, {
        path: repoPath,
        title: title.trim(),
        head: branch,
        base: base.trim(),
        body: body.trim(),
        draft,
      });
      toaster.create({
        title: `Created PR #${res.pull_request.number}`,
        type: "success",
      });
      setOpen(false);
      if (res.pull_request.url) {
        window.open(res.pull_request.url, "_blank", "noopener,noreferrer");
      }
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setTitle(defaultTitle || branch.replace(/[-_/]+/g, " "));
          setBase(defaultBase);
          setBody("");
          setDraft(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || candidateBases.length === 0}
          title={
            candidateBases.length === 0
              ? "Switch to a feature branch to create a Pull Request"
              : "Create Pull Request from current branch"
          }
          className="inline-flex h-5 items-center gap-1 rounded border border-border/60 bg-background/80 px-1.5 text-[10px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-40"
        >
          <LuGitPullRequest className="h-3 w-3 text-emerald-500" />
          PR
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 rounded-xl p-3">
        <form onSubmit={handleSubmit} className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold">
              <LuGitPullRequest className="h-3.5 w-3.5 text-emerald-500" />
              Create Pull Request
            </span>
            <span className="truncate font-mono text-[10px] text-muted-foreground">
              {branch} → {base}
            </span>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-medium text-muted-foreground">Base branch</label>
            <select
              value={base}
              onChange={(e) => setBase(e.target.value)}
              className="h-7 w-full rounded-md border border-border bg-background px-2 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {candidateBases.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-medium text-muted-foreground">Title</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Pull request title"
              className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-medium text-muted-foreground">Description</label>
            <textarea
              rows={3}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Describe your changes…"
              className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>

          {uuid !== LOCAL_REPOSITORY_UUID && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={draft}
                onChange={(e) => setDraft(e.target.checked)}
                className="rounded border-border"
              />
              Create as draft PR
            </label>
          )}

          <div className="flex items-center gap-1.5 pt-1">
            <Button
              type="submit"
              size="sm"
              disabled={submitting || !title.trim() || !base || base === branch}
              className="h-7 flex-1 gap-1.5 text-xs"
            >
              {submitting ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : uuid === LOCAL_REPOSITORY_UUID ? (
                <LuExternalLink className="h-3 w-3" />
              ) : (
                <LuGitPullRequest className="h-3 w-3" />
              )}
              {uuid === LOCAL_REPOSITORY_UUID ? "Open PR on GitHub" : "Create PR"}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
