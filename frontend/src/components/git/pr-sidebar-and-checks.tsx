"use client";

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import {
  LuArrowDown,
  LuCheck,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleDot,
  LuCircleX,
  LuExternalLink,
  LuGitMerge,
  LuLoaderCircle,
  LuMilestone,
  LuPlus,
  LuRotateCw,
  LuSparkles,
  LuTerminal,
  LuUser,
  LuX,
} from "react-icons/lu";
import { PrMarkdown } from "@/components/git/pr-markdown";
import { Button } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import { labelChipStyle, RepositoryLoading, RepositoryTimestamp } from "@/components/git/repository-ui";
import { extractLinkedIssueNumbers } from "@/lib/pr-diff-utils";
import {
  getGithubRepositoryMetadata,
  getPullRequestCheckDetail,
  repositoryError,
  rerunPullRequestCheck,
  updatePullRequestMetadata,
  type IssueAssignee,
  type IssueLabel,
  type PullRequestCheck,
  type PullRequestCheckDetailResponse,
  type PullRequestDetailData,
  type PullRequestReview,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";

interface PullRequestSidebarProps {
  vmUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  repoName?: string;
  pull: PullRequestDetailData;
  reviews: PullRequestReview[];
  checks?: PullRequestCheck[];
  onJumpToMerge?: () => void;
  onResolveConflictsWithAI?: () => void;
  onPullUpdated: (updated: PullRequestDetailData) => void;
}

export function PullRequestSidebar({
  vmUuid,
  repoPath,
  repoSlug,
  repoName,
  pull,
  reviews,
  checks = [],
  onJumpToMerge,
  onResolveConflictsWithAI,
  onPullUpdated,
}: PullRequestSidebarProps) {
  const { t, i18n } = useTranslation("git");
  const navigate = useNavigate();
  const linkedIssueNumbers = useMemo(
    () => extractLinkedIssueNumbers(pull.body || "", pull.head, pull.title),
    [pull.body, pull.head, pull.title],
  );
  const [repoLabels, setRepoLabels] = useState<IssueLabel[]>([]);
  const [collaborators, setCollaborators] = useState<IssueAssignee[]>([]);
  const [editingSection, setEditingSection] = useState<"reviewers" | "assignees" | "labels" | null>(null);
  const [draftInput, setDraftInput] = useState("");
  const [busySection, setBusySection] = useState<"reviewers" | "assignees" | "labels" | null>(null);
  const canMutateGithub = Boolean(vmUuid && (repoPath || repoSlug));

  useEffect(() => {
    setRepoLabels([]);
    setCollaborators([]);
    setEditingSection(null);
    setDraftInput("");
    if (!canMutateGithub || !vmUuid) return;
    const controller = new AbortController();
    getGithubRepositoryMetadata(vmUuid, repoPath || "", controller.signal, repoSlug)
      .then((res) => {
        if (controller.signal.aborted) return;
        setRepoLabels(res.labels || []);
        setCollaborators(res.collaborators || []);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [canMutateGithub, vmUuid, repoPath, repoSlug]);

  const labels = pull.labels || [];
  const assignees = pull.assignees || [];
  const requestedReviewers = pull.requested_reviewers || [];
  const milestone = pull.milestone;

  // Latest review decision per reviewer (do not let a follow-up COMMENTED review erase APPROVED / CHANGES_REQUESTED)
  const latestReviewByAuthor: Record<string, PullRequestReview> = {};
  for (const r of reviews) {
    if (!r.author) continue;
    const isDecision =
      r.state === "APPROVED" || r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED";
    if (isDecision || !latestReviewByAuthor[r.author]) {
      latestReviewByAuthor[r.author] = r;
    }
  }

  const allReviewerLogins = Array.from(
    new Set([...requestedReviewers.map((r) => r.login), ...Object.keys(latestReviewByAuthor)])
  );

  const applyMeta = async (
    section: "reviewers" | "assignees" | "labels",
    payload: {
      labels?: string[];
      assignees?: string[];
      add_reviewers?: string[];
      remove_reviewers?: string[];
    }
  ) => {
    if (!canMutateGithub || !vmUuid) return;
    setBusySection(section);
    try {
      const res = await updatePullRequestMetadata(vmUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        ...payload,
      });
      if (res.pull_request) onPullUpdated(res.pull_request);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setBusySection(null);
    }
  };

  const toggleLabel = (name: string) => {
    const current = labels.map((l) => l.name);
    const exists = current.some((l) => l.toLowerCase() === name.toLowerCase());
    const next = exists
      ? current.filter((l) => l.toLowerCase() !== name.toLowerCase())
      : [...current, name];
    void applyMeta("labels", { labels: next });
  };

  const toggleAssignee = (login: string) => {
    const clean = login.trim().replace(/^@/, "");
    if (!clean) return;
    const current = assignees.map((a) => a.login);
    const exists = current.some((a) => a.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? current.filter((a) => a.toLowerCase() !== clean.toLowerCase())
      : [...current, clean];
    void applyMeta("assignees", { assignees: next });
  };

  const toggleReviewer = (login: string) => {
    const clean = login.trim().replace(/^@/, "");
    if (!clean) return;
    const isRequested = requestedReviewers.some((r) => r.login.toLowerCase() === clean.toLowerCase());
    if (isRequested) {
      void applyMeta("reviewers", { remove_reviewers: [clean] });
    } else {
      void applyMeta("reviewers", { add_reviewers: [clean] });
    }
  };

  const failingChecks = checks.filter(
    (c) => c.conclusion === "failure" || c.conclusion === "timed_out",
  ).length;
  const pendingChecks = checks.filter(
    (c) => c.status === "in_progress" || c.status === "queued",
  ).length;
  const approvedCount = Object.values(latestReviewByAuthor).filter(
    (r) => r.state === "APPROVED",
  ).length;
  const changesRequestedCount = Object.values(latestReviewByAuthor).filter(
    (r) => r.state === "CHANGES_REQUESTED",
  ).length;
  const isMerged = pull.state === "merged" || Boolean(pull.merged_at);
  const isClosed = pull.state === "closed" && !isMerged;
  const isDraft = pull.state === "draft" || Boolean(pull.draft && !isClosed && !isMerged);
  const hasConflicts = pull.mergeable === false;
  const isReadyToMerge =
    !isMerged && !isClosed && !isDraft && !hasConflicts && failingChecks === 0 && changesRequestedCount === 0;

  return (
    <div className="space-y-5 lg:border-l lg:border-border lg:pl-6">
      {/* MERGE READINESS CARD */}
      {!isMerged && !isClosed && (
        <div
          className={cn(
            "space-y-2.5 rounded-xl border p-3 text-xs",
            hasConflicts || failingChecks > 0 || changesRequestedCount > 0
              ? "border-amber-500/30 bg-amber-500/5"
              : isDraft
                ? "border-border bg-muted/20"
                : "border-emerald-500/30 bg-emerald-500/5",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-foreground">
              <LuGitMerge
                className={cn(
                  "h-3.5 w-3.5",
                  isReadyToMerge
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-amber-600 dark:text-amber-400",
                )}
              />
              <span>
                {isDraft
                  ? "Draft PR"
                  : hasConflicts
                    ? "Merge conflicts"
                    : failingChecks > 0
                      ? `${failingChecks} check${failingChecks === 1 ? "" : "s"} failing`
                      : changesRequestedCount > 0
                        ? "Changes requested"
                        : pendingChecks > 0
                          ? "Checks running"
                          : "Ready to merge"}
              </span>
            </span>
          </div>

          <ul className="space-y-1 text-[11px] text-muted-foreground">
            <li className="flex items-center justify-between">
              <span>Checks</span>
              <span
                className={cn(
                  "font-medium",
                  failingChecks > 0
                    ? "text-rose-600 dark:text-rose-400"
                    : pendingChecks > 0
                      ? "text-blue-600 dark:text-blue-400"
                      : checks.length > 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-muted-foreground",
                )}
              >
                {checks.length === 0
                  ? "None"
                  : failingChecks > 0
                    ? `${failingChecks} failed`
                    : pendingChecks > 0
                      ? `${pendingChecks} running`
                      : `${checks.length}/${checks.length} passed`}
              </span>
            </li>
            <li className="flex items-center justify-between">
              <span>Reviews</span>
              <span
                className={cn(
                  "font-medium",
                  changesRequestedCount > 0
                    ? "text-rose-600 dark:text-rose-400"
                    : approvedCount > 0
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground",
                )}
              >
                {changesRequestedCount > 0
                  ? `${changesRequestedCount} requested`
                  : approvedCount > 0
                    ? `${approvedCount} approved`
                    : "None yet"}
              </span>
            </li>
            <li className="flex items-center justify-between">
              <span>Conflicts</span>
              <span
                className={cn(
                  "font-medium",
                  hasConflicts
                    ? "text-amber-600 dark:text-amber-400"
                    : pull.mergeable == null
                      ? "text-muted-foreground"
                      : "text-emerald-600 dark:text-emerald-400",
                )}
              >
                {hasConflicts ? "Has conflicts" : pull.mergeable == null ? "Checking…" : "Clean"}
              </span>
            </li>
          </ul>

          {hasConflicts && onResolveConflictsWithAI && (
            <Button
              type="button"
              size="sm"
              onClick={onResolveConflictsWithAI}
              className="h-7 w-full gap-1.5 bg-indigo-600 text-[11px] text-white hover:bg-indigo-700"
            >
              <LuSparkles className="h-3 w-3" />
              <span>Resolve conflicts with AI</span>
            </Button>
          )}

          {onJumpToMerge && (
            <Button
              type="button"
              size="sm"
              variant={isReadyToMerge ? "default" : "outline"}
              onClick={onJumpToMerge}
              className={cn(
                "h-7 w-full gap-1.5 text-[11px]",
                isReadyToMerge && "bg-emerald-600 text-white hover:bg-emerald-700",
              )}
            >
              <LuArrowDown className="h-3 w-3" />
              <span>{isDraft ? "Go to draft controls" : "Jump to merge"}</span>
            </Button>
          )}
        </div>
      )}

      {/* LINKED ISSUES */}
      {linkedIssueNumbers.length > 0 && (
        <div>
          <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            Linked Issues
          </h4>
          <div className="space-y-1.5">
            {linkedIssueNumbers.map((num) => (
              <div
                key={num}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5 text-xs"
              >
                <button
                  type="button"
                  onClick={() => navigate(`/issues?issue=${num}`)}
                  className="flex min-w-0 items-center gap-1.5 font-medium text-foreground hover:text-primary"
                >
                  <LuCircleDot className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span className="truncate font-mono">Issue #{num}</span>
                </button>
                {(repoSlug || repoName) && (repoSlug || repoName || "").includes("/") && (
                  <a
                    href={`https://github.com/${repoSlug || repoName}/issues/${num}`}
                    target="_blank"
                    rel="noreferrer"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    title="Open issue on GitHub"
                  >
                    <LuExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* REVIEWERS */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("pullRequests.reviewers")}
          </h4>
          {canMutateGithub && (
            <button
              type="button"
              onClick={() => {
                setEditingSection(editingSection === "reviewers" ? null : "reviewers");
                setDraftInput("");
              }}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t("pullRequests.manageReviewers")}
            >
              {busySection === "reviewers" ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuPlus className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>

        {editingSection === "reviewers" && (
          <div className="mb-2.5 space-y-2 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (draftInput.trim()) {
                  toggleReviewer(draftInput);
                  setDraftInput("");
                }
              }}
              className="flex gap-1.5"
            >
              <input
                value={draftInput}
                onChange={(e) => setDraftInput(e.target.value)}
                placeholder="@username"
                className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs outline-none"
              />
              <Button type="submit" size="sm" disabled={!draftInput.trim()} className="h-7 px-2 text-xs">
                {t("pullRequests.addBtn")}
              </Button>
            </form>
            {collaborators.length > 0 && (
              <div className="max-h-32 space-y-1 overflow-y-auto">
                {collaborators
                  .filter((c) => c.login !== pull.author)
                  .map((c) => {
                    const active = requestedReviewers.some((r) => r.login === c.login);
                    return (
                      <button
                        key={c.login}
                        type="button"
                        onClick={() => toggleReviewer(c.login)}
                        className="flex w-full items-center justify-between rounded px-1.5 py-1 text-left hover:bg-muted"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          {c.avatar_url && <img src={c.avatar_url} alt={c.login} className="h-4 w-4 rounded-full" />}
                          <span>@{c.login}</span>
                        </span>
                        {active && <LuCheck className="h-3.5 w-3.5 text-primary" />}
                      </button>
                    );
                  })}
              </div>
            )}
          </div>
        )}

        {allReviewerLogins.length > 0 ? (
          <ul className="space-y-1.5">
            {allReviewerLogins.map((login) => {
              const reqObj = requestedReviewers.find((r) => r.login === login);
              const revObj = latestReviewByAuthor[login];
              const avatar = reqObj?.avatar_url || revObj?.author_avatar;
              return (
                <li key={login} className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2">
                    {avatar ? (
                      <img src={avatar} alt={login} className="h-4 w-4 shrink-0 rounded-full object-cover" />
                    ) : (
                      <LuUser className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate font-medium text-foreground">@{login}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {revObj?.state === "APPROVED" ? (
                      <LuCircleCheck className="h-3.5 w-3.5 text-emerald-500" title="Approved" />
                    ) : revObj?.state === "CHANGES_REQUESTED" ? (
                      <LuCircleX className="h-3.5 w-3.5 text-rose-500" title="Changes requested" />
                    ) : null}
                    {reqObj && canMutateGithub && (
                      <button
                        type="button"
                        onClick={() => toggleReviewer(login)}
                        className="rounded p-0.5 text-muted-foreground hover:text-destructive"
                        title={t("explorer.delete")}
                      >
                        <LuX className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground/70">{t("pullRequests.noReviewsRequested")}</p>
        )}
      </div>

      {/* ASSIGNEES */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("common.assignees")}
          </h4>
          {canMutateGithub && (
            <button
              type="button"
              onClick={() => {
                setEditingSection(editingSection === "assignees" ? null : "assignees");
                setDraftInput("");
              }}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t("pullRequests.manageAssignees")}
            >
              {busySection === "assignees" ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuPlus className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>

        {editingSection === "assignees" && (
          <div className="mb-2.5 space-y-2 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (draftInput.trim()) {
                  toggleAssignee(draftInput);
                  setDraftInput("");
                }
              }}
              className="flex gap-1.5"
            >
              <input
                value={draftInput}
                onChange={(e) => setDraftInput(e.target.value)}
                placeholder="@username"
                className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs outline-none"
              />
              <Button type="submit" size="sm" disabled={!draftInput.trim()} className="h-7 px-2 text-xs">
                {t("pullRequests.addBtn")}
              </Button>
            </form>
            {collaborators.length > 0 && (
              <div className="max-h-32 space-y-1 overflow-y-auto">
                {collaborators.map((c) => {
                  const active = assignees.some((a) => a.login === c.login);
                  return (
                    <button
                      key={c.login}
                      type="button"
                      onClick={() => toggleAssignee(c.login)}
                      className="flex w-full items-center justify-between rounded px-1.5 py-1 text-left hover:bg-muted"
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        {c.avatar_url && <img src={c.avatar_url} alt={c.login} className="h-4 w-4 rounded-full" />}
                        <span>@{c.login}</span>
                      </span>
                      {active && <LuCheck className="h-3.5 w-3.5 text-primary" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {assignees.length > 0 ? (
          <ul className="space-y-1.5">
            {assignees.map((assignee) => (
              <li key={assignee.login} className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  {assignee.avatar_url ? (
                    <img
                      src={assignee.avatar_url}
                      alt={assignee.login}
                      className="h-4 w-4 shrink-0 rounded-full object-cover"
                    />
                  ) : (
                    <LuUser className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-medium text-foreground">@{assignee.login}</span>
                </span>
                {canMutateGithub && (
                  <button
                    type="button"
                    onClick={() => toggleAssignee(assignee.login)}
                    className="rounded p-0.5 text-muted-foreground hover:text-destructive"
                  >
                    <LuX className="h-3 w-3" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground/70">{t("common.noOneAssigned")}</p>
        )}
      </div>

      {/* LABELS */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("common.labels")}
          </h4>
          {canMutateGithub && (
            <button
              type="button"
              onClick={() => {
                setEditingSection(editingSection === "labels" ? null : "labels");
                setDraftInput("");
              }}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={t("issues.addLabel")}
            >
              {busySection === "labels" ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuPlus className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>

        {editingSection === "labels" && (
          <div className="mb-2.5 space-y-2 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (draftInput.trim()) {
                  toggleLabel(draftInput.trim());
                  setDraftInput("");
                }
              }}
              className="flex gap-1.5"
            >
              <input
                value={draftInput}
                onChange={(e) => setDraftInput(e.target.value)}
                placeholder={t("issues.addLabel")}
                className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs outline-none"
              />
              <Button type="submit" size="sm" disabled={!draftInput.trim()} className="h-7 px-2 text-xs">
                {t("pullRequests.addBtn")}
              </Button>
            </form>
            {repoLabels.length > 0 && (
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {repoLabels.map((rl) => {
                  const active = labels.some((l) => l.name.toLowerCase() === rl.name.toLowerCase());
                  return (
                    <button
                      key={rl.name}
                      type="button"
                      onClick={() => toggleLabel(rl.name)}
                      className="flex w-full items-center justify-between rounded px-1.5 py-1 text-left hover:bg-muted"
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: `#${rl.color || "666666"}` }}
                        />
                        <span className="truncate">{rl.name}</span>
                      </span>
                      {active && <LuCheck className="h-3.5 w-3.5 text-primary" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {labels.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {labels.map((label) => (
              <span
                key={label.name}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium"
                style={labelChipStyle(label.color || "666666")}
                title={label.description || label.name}
              >
                <span>{label.name}</span>
                {canMutateGithub && (
                  <button
                    type="button"
                    onClick={() => toggleLabel(label.name)}
                    className="opacity-70 hover:opacity-100"
                  >
                    <LuX className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground/70">{t("common.noneYet")}</p>
        )}
      </div>

      {/* MILESTONE */}
      <div>
        <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("common.milestone")}
        </h4>
        {milestone ? (
          <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <LuMilestone className="h-3.5 w-3.5 text-primary" />
              <span>{milestone.title}</span>
            </div>
            {milestone.due_on && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t("common.dueDate", {
                  date: new Date(milestone.due_on).toLocaleDateString(i18n.resolvedLanguage || "en"),
                })}
              </p>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground/70">{t("common.noMilestone")}</p>
        )}
      </div>

      {/* BRANCHES */}
      <div>
        <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("pullRequests.branches")}
        </h4>
        <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-medium uppercase">{t("pullRequests.headBranch")}</span>
            <span className="max-w-[140px] truncate font-mono font-semibold text-foreground" title={pull.head}>
              {pull.head}
            </span>
          </div>
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-[10px] font-medium uppercase">{t("pullRequests.baseBranch")}</span>
            <span className="max-w-[140px] truncate font-mono font-semibold text-foreground" title={pull.base}>
              {pull.base}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

interface PullRequestChecksPanelProps {
  vmUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  pullNumber: number;
  headRef: string;
  headSha?: string;
  checks: PullRequestCheck[];
  loading: boolean;
  error: string | null;
  onFixWithAI: (check: PullRequestCheck, logsContext?: string) => void;
  onRefreshChecks: () => void;
}

export function PullRequestChecksPanel({
  vmUuid,
  repoPath,
  repoSlug,
  pullNumber,
  headRef,
  headSha,
  checks,
  loading,
  error,
  onFixWithAI,
  onRefreshChecks,
}: PullRequestChecksPanelProps) {
  const { t } = useTranslation("git");
  const [expandedCheckId, setExpandedCheckId] = useState<number | null>(null);
  const [checkDetails, setCheckDetails] = useState<Record<number, PullRequestCheckDetailResponse>>({});
  const [loadingCheckId, setLoadingCheckId] = useState<number | null>(null);
  const [rerunningId, setRerunningId] = useState<number | null>(null);
  const [preparingAiId, setPreparingAiId] = useState<number | null>(null);
  const canMutateGithub = Boolean(vmUuid && (repoPath || repoSlug));

  useEffect(() => {
    setCheckDetails({});
    setExpandedCheckId(null);
  }, [pullNumber, headSha, repoPath, repoSlug]);

  const fetchCheckLogs = async (checkId: number): Promise<PullRequestCheckDetailResponse | null> => {
    if (!canMutateGithub || !vmUuid) return null;
    if (checkDetails[checkId]) return checkDetails[checkId];
    setLoadingCheckId(checkId);
    try {
      const detail = await getPullRequestCheckDetail(vmUuid, pullNumber, checkId, repoPath || "", undefined, repoSlug);
      setCheckDetails((prev) => ({ ...prev, [checkId]: detail }));
      return detail;
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
      return null;
    } finally {
      setLoadingCheckId(null);
    }
  };

  const toggleLogs = async (checkId: number) => {
    if (expandedCheckId === checkId) {
      setExpandedCheckId(null);
      return;
    }
    setExpandedCheckId(checkId);
    await fetchCheckLogs(checkId);
  };

  const handleRerun = async (checkId: number) => {
    if (!canMutateGithub || !vmUuid || rerunningId) return;
    setRerunningId(checkId);
    try {
      await rerunPullRequestCheck(vmUuid, pullNumber, checkId, repoPath || "", repoSlug);
      setCheckDetails((prev) => {
        const next = { ...prev };
        delete next[checkId];
        return next;
      });
      toaster.create({ title: t("pullRequests.rerunTriggeredToast"), type: "success" });
      onRefreshChecks();
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setRerunningId(null);
    }
  };

  const handleFixCheck = async (check: PullRequestCheck) => {
    setPreparingAiId(check.id);
    let logsContext = "";
    try {
      const detail = await fetchCheckLogs(check.id);
      if (detail) {
        const parts: string[] = [];
        if (detail.output?.title || detail.output?.summary) {
          parts.push(`**Check Summary:** ${detail.output.title}\n${detail.output.summary}`.trim());
        }
        if (detail.annotations && detail.annotations.length > 0) {
          parts.push(
            "**Annotations:**\n" +
              detail.annotations
                .slice(0, 15)
                .map((a) => `- \`${a.path}:${a.start_line || 1}\` [${a.level}]: ${a.message}`)
                .join("\n")
          );
        }
        const rawText = detail.logs || detail.output?.text || "";
        if (rawText) {
          parts.push(`**CI Failure Logs (tail):**\n\`\`\`\n${rawText.slice(-6000)}\n\`\`\``);
        }
        logsContext = parts.join("\n\n");
      }
    } finally {
      setPreparingAiId(null);
    }
    onFixWithAI(check, logsContext);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b border-border pb-3 text-xs text-muted-foreground">
        <div>
          <Trans
            i18nKey="pullRequests.checksSummary"
            ns="git"
            values={{
              count: checks.length,
              sha: headSha ? headSha.slice(0, 7) : headRef,
            }}
            components={{
              countSpan: <span className="font-semibold text-foreground" />,
              shaSpan: <span className="font-mono font-semibold text-foreground" />,
            }}
          />
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setCheckDetails({});
            onRefreshChecks();
          }}
          className="h-7 gap-1 text-xs"
        >
          <LuRotateCw className={cn("h-3 w-3", loading && "animate-spin")} />
          {t("common.refresh")}
        </Button>
      </div>

      {loading ? (
        <div className="rounded-xl border border-border bg-card/50 p-6 text-center">
          <RepositoryLoading label={t("pullRequests.loadingChecks")} />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="flex items-center justify-between rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
        >
          <span>{error}</span>
        </div>
      ) : checks.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
          <LuCircleCheck className="mb-2 h-5 w-5 text-muted-foreground/40" />
          <p>{t("pullRequests.noChecks")}</p>
        </div>
      ) : (
        <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
          {checks.map((check) => {
            const isSuccess = check.conclusion === "success";
            const isFailure = check.conclusion === "failure" || check.conclusion === "timed_out";
            const isRunning = check.status === "in_progress" || check.status === "queued";
            const rawCheckStatus = check.conclusion || check.status;
            const isExpanded = expandedCheckId === check.id;
            const detail = checkDetails[check.id];

            return (
              <li key={check.id} className="transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-muted/30">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={cn(
                        "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
                        isSuccess
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : isFailure
                            ? "bg-rose-500/10 text-rose-600 dark:text-rose-400"
                            : "bg-blue-500/10 text-blue-600 dark:text-blue-400"
                      )}
                    >
                      {isRunning ? (
                        <LuLoaderCircle className="h-4 w-4 animate-spin" />
                      ) : isSuccess ? (
                        <LuCircleCheck className="h-4 w-4" />
                      ) : (
                        <LuCircleAlert className="h-4 w-4" />
                      )}
                    </span>

                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{check.name}</p>
                      <p className="text-xs capitalize text-muted-foreground">
                        {t(`pullRequests.checkStatus.${rawCheckStatus}`, { defaultValue: rawCheckStatus })}
                        {check.completed_at && (
                          <>
                            {" "}
                            · <RepositoryTimestamp value={check.completed_at} prefix={t("timestamps.finishedPrefix")} />
                          </>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {isFailure && (
                      <Button
                        size="sm"
                        variant="outline"
                        loading={preparingAiId === check.id}
                        onClick={() => void handleFixCheck(check)}
                        className="h-7 gap-1 border-rose-500/30 bg-rose-500/10 px-2.5 text-xs text-rose-600 hover:bg-rose-500/20 dark:text-rose-400"
                      >
                        <LuSparkles className="h-3 w-3" />
                        <span>{t("pullRequests.fixCheckWithAi")}</span>
                      </Button>
                    )}

                    {canMutateGithub && !isRunning && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={rerunningId === check.id}
                        onClick={() => void handleRerun(check.id)}
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                      >
                        <LuRotateCw className="h-3 w-3" />
                        <span>{t("pullRequests.rerunCheckBtn")}</span>
                      </Button>
                    )}

                    {canMutateGithub && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void toggleLogs(check.id)}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        <LuTerminal className="h-3 w-3" />
                        <span>{isExpanded ? t("pullRequests.hideLogsBtn") : t("pullRequests.viewLogsBtn")}</span>
                      </Button>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="space-y-3 border-t border-border/60 bg-muted/15 p-4 text-xs">
                    {loadingCheckId === check.id ? (
                      <RepositoryLoading label={t("pullRequests.loadingCheckLogs")} />
                    ) : detail ? (
                      <>
                        {(detail.output.title || detail.output.summary) && (
                          <div className="rounded-lg border border-border bg-card p-3">
                            {detail.output.title && (
                              <p className="mb-1 font-semibold text-foreground">{detail.output.title}</p>
                            )}
                            {detail.output.summary && (
                              <PrMarkdown compact>{detail.output.summary}</PrMarkdown>
                            )}
                          </div>
                        )}

                        {detail.annotations.length > 0 && (
                          <div className="space-y-1.5">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                              {t("pullRequests.annotationsTitle")}
                            </p>
                            {detail.annotations.map((ann, i) => (
                              <div
                                key={i}
                                className="rounded-lg border border-rose-500/25 bg-rose-500/5 p-2.5 text-xs"
                              >
                                <p className="font-mono text-[11px] font-semibold text-foreground">
                                  {ann.path}
                                  {ann.start_line ? `:L${ann.start_line}` : ""}
                                </p>
                                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{ann.message}</p>
                              </div>
                            ))}
                          </div>
                        )}

                        {(detail.logs || detail.output.text) ? (
                          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                            {detail.logs_truncated && (
                              <div className="border-b border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11px] text-zinc-400">
                                {t("pullRequests.logsTruncatedNotice")}
                              </div>
                            )}
                            <pre className="max-h-96 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
                              {detail.logs || detail.output.text}
                            </pre>
                          </div>
                        ) : (
                          !detail.output.summary &&
                          detail.annotations.length === 0 && (
                            <p className="text-muted-foreground">{t("pullRequests.noLogsAvailable")}</p>
                          )
                        )}
                      </>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
