"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleX,
  LuEye,
  LuGitMerge,
  LuGitPullRequest,
  LuGitPullRequestClosed,
  LuGitPullRequestDraft,
  LuMessageSquare,
  LuRotateCcw,
  LuSend,
  LuSparkles,
  LuZap,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import {
  mergePullRequest,
  repositoryError,
  setPullRequestAutoMerge,
  submitPullRequestReview,
  updatePullRequest,
  type PullRequestDetailData,
  type PullRequestReview,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";

interface PullRequestMergeSectionProps {
  vmUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  pull: PullRequestDetailData;
  failingChecksCount: number;
  pendingChecksCount?: number;
  onPullUpdated: (updated: PullRequestDetailData) => void;
  onMerged: () => void;
  onResolveConflictsWithAI?: () => void;
}

export function PullRequestMergeSection({
  vmUuid,
  repoPath,
  repoSlug,
  pull,
  failingChecksCount,
  pendingChecksCount = 0,
  onPullUpdated,
  onMerged,
  onResolveConflictsWithAI,
}: PullRequestMergeSectionProps) {
  const { t } = useTranslation("git");
  const [mergeMethod, setMergeMethod] = useState<"merge" | "squash" | "rebase">("squash");
  const [showMergeForm, setShowMergeForm] = useState(false);
  const [commitTitle, setCommitTitle] = useState(`${pull.title} (#${pull.number})`);
  const [commitMessage, setCommitMessage] = useState("");
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [merging, setMerging] = useState(false);
  const [togglingAutoMerge, setTogglingAutoMerge] = useState(false);
  const [togglingState, setTogglingState] = useState(false);
  const [togglingDraft, setTogglingDraft] = useState(false);

  useEffect(() => {
    setCommitTitle(`${pull.title} (#${pull.number})`);
    setCommitMessage("");
    setShowMergeForm(false);
  }, [pull.number, pull.title]);

  if (!vmUuid || (!repoPath && !repoSlug)) return null;

  const isMerged = pull.state === "merged" || Boolean(pull.merged_at);
  const isClosed = pull.state === "closed" && !isMerged;
  const isDraft = pull.state === "draft" || Boolean(pull.draft && !isClosed && !isMerged);
  const hasConflicts = pull.mergeable === false;

  const handleToggleDraft = async (nextDraft: boolean) => {
    setTogglingDraft(true);
    try {
      const res = await updatePullRequest(vmUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        draft: nextDraft,
      });
      if (res.pull_request) onPullUpdated(res.pull_request);
      toaster.create({
        title: nextDraft ? t("pullRequests.convertedToDraftToast") : t("pullRequests.markedReadyToast"),
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setTogglingDraft(false);
    }
  };

  const handleToggleOpenClosed = async (nextState: "open" | "closed") => {
    setTogglingState(true);
    try {
      const res = await updatePullRequest(vmUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        state: nextState,
      });
      if (res.pull_request) onPullUpdated(res.pull_request);
      toaster.create({
        title:
          nextState === "closed"
            ? t("pullRequests.closedToast", { number: pull.number })
            : t("pullRequests.reopenedToast", { number: pull.number }),
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setTogglingState(false);
    }
  };

  const handleToggleAutoMerge = async (enabled: boolean) => {
    setTogglingAutoMerge(true);
    try {
      const res = await setPullRequestAutoMerge(vmUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        enabled,
        merge_method: mergeMethod,
        commit_title: commitTitle.trim() || undefined,
        sha: pull.head_sha || undefined,
      });
      if (res.pull_request) onPullUpdated(res.pull_request);
      toaster.create({
        title: enabled
          ? `Auto-merge enabled (${mergeMethod}) for PR #${pull.number}`
          : `Auto-merge disabled for PR #${pull.number}`,
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setTogglingAutoMerge(false);
    }
  };

  const handleConfirmMerge = async () => {
    setMerging(true);
    try {
      const res = await mergePullRequest(vmUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        merge_method: mergeMethod,
        commit_title: commitTitle.trim() || undefined,
        commit_message: commitMessage,
        sha: pull.head_sha || undefined,
        delete_branch: deleteBranch,
        head: pull.head,
        base: pull.base,
      });
      toaster.create({
        title: t("pullRequests.mergedToast", { number: pull.number }),
        description: res.branch_deleted
          ? t("pullRequests.mergedAndDeletedBranch", { branch: pull.head })
          : res.message,
        type: "success",
      });
      setShowMergeForm(false);
      onMerged();
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setMerging(false);
    }
  };

  if (isMerged) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-violet-500/25 bg-violet-500/10 p-4 text-xs">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/20 text-violet-600 dark:text-violet-400">
          <LuGitMerge className="h-4 w-4" />
        </span>
        <div>
          <p className="font-semibold text-foreground">{t("pullRequests.mergedBannerTitle")}</p>
          <p className="text-muted-foreground">
            {t("pullRequests.mergedBannerDesc", { head: pull.head, base: pull.base })}
          </p>
        </div>
      </div>
    );
  }

  if (isClosed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 p-4 text-xs">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <LuGitPullRequestClosed className="h-4 w-4" />
          </span>
          <div>
            <p className="font-semibold text-foreground">{t("pullRequests.closedBannerTitle")}</p>
            <p className="text-muted-foreground">{t("pullRequests.closedBannerDesc")}</p>
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          loading={togglingState}
          onClick={() => void handleToggleOpenClosed("open")}
          className="gap-1.5 text-xs"
        >
          <LuRotateCcw className="h-3.5 w-3.5" />
          {t("pullRequests.reopenPrBtn")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/15 p-4">
      {isDraft ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <LuGitPullRequestDraft className="h-4 w-4" />
            </span>
            <div>
              <p className="font-semibold text-foreground">{t("pullRequests.draftBannerTitle")}</p>
              <p className="text-muted-foreground">{t("pullRequests.draftBannerDesc")}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              loading={togglingDraft}
              onClick={() => void handleToggleDraft(false)}
              className="gap-1.5 text-xs"
            >
              <LuCheck className="h-3.5 w-3.5" />
              {t("pullRequests.markReadyForReview")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={togglingState}
              onClick={() => void handleToggleOpenClosed("closed")}
              className="gap-1.5 text-xs text-muted-foreground hover:text-destructive"
            >
              <LuGitPullRequestClosed className="h-3.5 w-3.5" />
              {t("pullRequests.closePrBtn")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs">
              <span
                className={cn(
                  "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                  hasConflicts
                    ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    : failingChecksCount > 0
                      ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                      : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                )}
              >
                {hasConflicts || failingChecksCount > 0 ? (
                  <LuCircleAlert className="h-4 w-4" />
                ) : (
                  <LuCircleCheck className="h-4 w-4" />
                )}
              </span>
              <div>
                <p className="font-semibold text-foreground">
                  {hasConflicts
                    ? t("pullRequests.mergeState.conflicts")
                    : failingChecksCount > 0
                      ? t("pullRequests.checksFailingBanner", { count: failingChecksCount })
                      : t("pullRequests.readyToMergeTitle")}
                </p>
                <p className="text-muted-foreground">
                  {hasConflicts
                    ? t("pullRequests.resolveConflictsHint")
                    : t("pullRequests.mergeIntoBaseDesc", { head: pull.head, base: pull.base })}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={mergeMethod}
                onValueChange={(v) => setMergeMethod(v as "merge" | "squash" | "rebase")}
              >
                <SelectTrigger className="h-8 w-44 rounded-lg text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="squash" className="text-xs">
                    {t("pullRequests.mergeMethods.squash")}
                  </SelectItem>
                  <SelectItem value="merge" className="text-xs">
                    {t("pullRequests.mergeMethods.merge")}
                  </SelectItem>
                  <SelectItem value="rebase" className="text-xs">
                    {t("pullRequests.mergeMethods.rebase")}
                  </SelectItem>
                </SelectContent>
              </Select>

              {!showMergeForm && (
                <Button
                  size="sm"
                  disabled={hasConflicts}
                  onClick={() => {
                    setCommitTitle(`${pull.title} (#${pull.number})`);
                    setShowMergeForm(true);
                  }}
                  className="h-8 gap-1.5 bg-emerald-600 text-xs text-white hover:bg-emerald-700"
                >
                  <LuGitMerge className="h-3.5 w-3.5" />
                  {t("pullRequests.mergePrBtn")}
                </Button>
              )}

              {hasConflicts && onResolveConflictsWithAI && (
                <Button
                  size="sm"
                  onClick={onResolveConflictsWithAI}
                  className="h-8 gap-1.5 bg-indigo-600 text-xs text-white hover:bg-indigo-700"
                >
                  <LuSparkles className="h-3.5 w-3.5" />
                  <span>Resolve Conflicts with AI</span>
                </Button>
              )}

              {!hasConflicts && (pull.auto_merge || pendingChecksCount > 0 || failingChecksCount > 0) && (
                <Button
                  type="button"
                  variant={pull.auto_merge ? "secondary" : "outline"}
                  size="sm"
                  loading={togglingAutoMerge}
                  onClick={() => void handleToggleAutoMerge(!pull.auto_merge)}
                  className={cn(
                    "h-8 gap-1.5 text-xs",
                    pull.auto_merge &&
                      "border-indigo-500/35 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
                  )}
                  title="Automatically merge once all required checks and reviews pass"
                >
                  <LuZap className="h-3.5 w-3.5" />
                  <span>{pull.auto_merge ? "Auto-merge ON" : "Auto-merge"}</span>
                </Button>
              )}

              <Button
                variant="ghost"
                size="sm"
                loading={togglingDraft}
                onClick={() => void handleToggleDraft(true)}
                className="h-8 text-xs text-muted-foreground"
              >
                {t("pullRequests.convertToDraft")}
              </Button>

              <Button
                variant="outline"
                size="sm"
                loading={togglingState}
                onClick={() => void handleToggleOpenClosed("closed")}
                className="h-8 gap-1.5 text-xs text-muted-foreground hover:text-destructive"
              >
                <LuGitPullRequestClosed className="h-3.5 w-3.5" />
                {t("pullRequests.closePrBtn")}
              </Button>
            </div>
          </div>

          {showMergeForm && (
            <div className="space-y-3 border-t border-border/70 pt-3">
              {mergeMethod !== "rebase" && (
                <div className="space-y-2">
                  <input
                    value={commitTitle}
                    onChange={(e) => setCommitTitle(e.target.value)}
                    placeholder={t("aiStudio.commitMessagePlaceholder")}
                    className="h-8 w-full rounded-lg border border-input bg-background px-3 text-xs font-medium outline-none"
                  />
                  <Textarea
                    rows={2}
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder={t("pullRequests.mergeCommitDescPlaceholder")}
                    className="text-xs"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={deleteBranch}
                    onChange={(e) => setDeleteBranch(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-emerald-600"
                  />
                  <span>{t("pullRequests.deleteBranchAfterMerge", { branch: pull.head })}</span>
                </label>

                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={merging}
                    onClick={() => setShowMergeForm(false)}
                    className="h-8 text-xs"
                  >
                    {t("issues.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    loading={merging}
                    onClick={() => void handleConfirmMerge()}
                    className="h-8 gap-1.5 bg-emerald-600 text-xs text-white hover:bg-emerald-700"
                  >
                    <LuGitMerge className="h-3.5 w-3.5" />
                    {t("pullRequests.confirmMergeBtn")}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface PullRequestReviewComposerProps {
  vmUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  pullNumber: number;
  headSha?: string;
  onReviewSubmitted: (review: PullRequestReview) => void;
  /** Control visibility from outside (the trigger button is then not rendered). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function PullRequestReviewComposer({
  vmUuid,
  repoPath,
  repoSlug,
  pullNumber,
  headSha,
  onReviewSubmitted,
  open: controlledOpen,
  onOpenChange,
}: PullRequestReviewComposerProps) {
  const { t } = useTranslation("git");
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const setOpen = (next: boolean | ((value: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next;
    if (!isControlled) setUncontrolledOpen(value);
    onOpenChange?.(value);
  };
  const [event, setEvent] = useState<"COMMENT" | "APPROVE" | "REQUEST_CHANGES">("APPROVE");
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setBody("");
    setEvent("APPROVE");
  }, [pullNumber]);

  if (!vmUuid || (!repoPath && !repoSlug)) return null;
  if (isControlled && !open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if ((event === "COMMENT" || event === "REQUEST_CHANGES") && !body.trim()) {
      toaster.create({ title: t("pullRequests.reviewBodyRequired"), type: "error" });
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitPullRequestReview(vmUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        event,
        body: body.trim(),
        commit_id: headSha,
      });
      onReviewSubmitted(res.review);
      setBody("");
      setOpen(false);
      toaster.create({ title: t("pullRequests.reviewSubmittedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative">
      {!isControlled && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setOpen((v) => !v)}
          className="gap-1.5 text-xs font-medium"
        >
          <LuEye className="h-3.5 w-3.5" />
          <span>{t("pullRequests.submitReviewBtn")}</span>
        </Button>
      )}

      {open && (
        <form
          onSubmit={submit}
          className={cn("space-y-3 rounded-xl border border-border bg-card p-4 shadow-md", !isControlled && "mt-3")}
        >
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-foreground">{t("pullRequests.submitReviewTitle")}</h4>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "COMMENT", icon: LuMessageSquare, label: t("pullRequests.reviewEvents.comment") },
                  { id: "APPROVE", icon: LuCircleCheck, label: t("pullRequests.reviewEvents.approve") },
                  { id: "REQUEST_CHANGES", icon: LuCircleX, label: t("pullRequests.reviewEvents.requestChanges") },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = event === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setEvent(opt.id)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors",
                      active
                        ? opt.id === "APPROVE"
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : opt.id === "REQUEST_CHANGES"
                            ? "border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300"
                            : "border-primary/40 bg-primary/10 text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <Textarea
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t("pullRequests.reviewBodyPlaceholder")}
            className="text-xs"
          />

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} className="h-7 text-xs">
              {t("issues.cancel")}
            </Button>
            <Button type="submit" size="sm" loading={submitting} className="h-7 gap-1.5 text-xs">
              <LuSend className="h-3 w-3" />
              {t("pullRequests.submitReviewAction")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
