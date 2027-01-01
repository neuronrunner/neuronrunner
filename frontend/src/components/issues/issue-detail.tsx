"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuArrowLeft,
  LuBot,
  LuCheck,
  LuExternalLink,
  LuGitBranch,
  LuGitPullRequest,
  LuLoaderCircle,
  LuMessageSquare,
  LuPencil,
  LuRefreshCw,
  LuSend,
  LuSparkles,
  LuTrash2,
  LuUpload,
  LuUser,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import { AIAgentLaunchDialog, type AIAgentLaunchChoice } from "@/components/git/ai-agent-launch-dialog";
import { PrAiThread } from "@/components/git/pr-ai-thread";
import { RepositoryLoading, RepositoryTimestamp } from "@/components/git/repository-ui";
import {
  EnvironmentChip,
  IssueLabelChip,
  IssueMarkdown,
  toggleTaskInMarkdown,
  countTaskItems,
  IssuePriorityMark,
  IssueStatusChip,
  parseLabelInput,
} from "@/components/issues/issue-ui";
import {
  addIssueComment,
  assignIssueAgent,
  deleteIssue,
  deleteIssueComment,
  getIssue,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  issuesError,
  listEnvironmentIssueMembers,
  listIssueComments,
  syncSingleIssue,
  unassignIssueAgent,
  updateIssue,
  updateIssueComment,
  type Issue,
  type IssueComment,
  type IssueMember,
  type IssuePriority,
  type IssueStatus,
  type UpdateIssueInput,
} from "@/lib/issues-api";
import { useRouter } from "@/lib/navigation";
import { buildIssueAgentPrompt, issueBranchName } from "@/lib/issue-prompt";
import { buildPullRequestPath, parsePullRequestUrl } from "@/lib/pr-links";
import useChatStore from "@/stores/chat";
import useGitAISessionsStore, {
  buildGitAISessionKey,
  isGitAISessionActiveStatus,
  launchGitAISession,
  type AIStudioMode,
} from "@/stores/git-ai-sessions";
import type { IProject } from "@/stores/sandbox-projects";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import { cn } from "@/lib/utils";

const POLL_MS = 5000;

export function countChecklistItems(markdown: string): { done: number; total: number } {
  return countTaskItems(markdown);
}

interface IssueDetailProps {
  environment: IProject;
  number: number;
  initialIssue?: Issue | null;
  onBack: () => void;
  /** Called after any change so the list can refresh. */
  onChanged: () => void;
  onDeleted: () => void;
}

export function IssueDetail({
  environment,
  number,
  initialIssue,
  onBack,
  onChanged,
  onDeleted,
}: IssueDetailProps) {
  const { t } = useTranslation("git");
  const router = useRouter();
  const environmentId = environment.uuid;
  const repoPath = environment.filesystem_path;
  const repoKey = environment.repo_full_name || repoPath || environmentId;
  const repoName = environment.repo_full_name || environment.display_name || environment.slug;
  const hasExternalRepo = Boolean(environment.repo_url || environment.repo_full_name);
  const defaultProviderLabel = /gitlab/i.test(environment.repo_url || "") ? "GitLab" : "GitHub";

  const [issue, setIssue] = useState<Issue | null>(initialIssue ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [comments, setComments] = useState<IssueComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentBody, setCommentBody] = useState("");
  const [commentPreview, setCommentPreview] = useState(false);
  const [posting, setPosting] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentDraft, setEditingCommentDraft] = useState("");
  const [savingComment, setSavingComment] = useState(false);

  const [editing, setEditing] = useState(false);
  const [editPreview, setEditPreview] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [labelDraft, setLabelDraft] = useState("");
  const [launchMode, setLaunchMode] = useState<AIStudioMode | null>(null);
  const [pendingPlanMarkdown, setPendingPlanMarkdown] = useState<string | null>(null);
  const [syncingExternal, setSyncingExternal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [members, setMembers] = useState<IssueMember[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    setEditing(false);
    setEditPreview(false);
    setDraftTitle("");
    setDraftBody("");
    setCommentBody("");
    setCommentPreview(false);
    setEditingCommentId(null);
    setEditingCommentDraft("");
    setConfirmDelete(false);
    setLaunchMode(null);
    setLabelDraft("");
    setPendingPlanMarkdown(null);
  }, [environmentId, number]);

  const sessionKey = buildGitAISessionKey("issue", repoKey, number);
  const aiSession = useGitAISessionsStore((state) => state.sessions[sessionKey]);
  const activeMode = aiSession?.mode || null;
  const isGeneratingAi = isGitAISessionActiveStatus(aiSession?.status);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadIssue = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await getIssue(environmentId, number, signal);
        if (!signal?.aborted && mounted.current) {
          setIssue(next);
          setLoadError(null);
        }
      } catch (err) {
        if (signal?.aborted || !mounted.current) return;
        setLoadError(issuesError(err, t("issues.loadErrorTitle")));
      }
    },
    [environmentId, number, t]
  );

  const loadComments = useCallback(
    async (signal?: AbortSignal, silent = false) => {
      if (!silent) setCommentsLoading(true);
      try {
        const next = await listIssueComments(environmentId, number, signal);
        if (!signal?.aborted && mounted.current) setComments(next);
      } catch {
        // Comments are secondary
      } finally {
        if (!signal?.aborted && mounted.current) setCommentsLoading(false);
      }
    },
    [environmentId, number]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadIssue(controller.signal);
    void loadComments(controller.signal);
    listEnvironmentIssueMembers(environmentId, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted && mounted.current) setMembers(list);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [loadIssue, loadComments, environmentId]);

  const agentActive = Boolean(issue?.assigned_to_agent && issue.agent_running);
  const agentAssigned = Boolean(issue?.assigned_to_agent);
  useEffect(() => {
    if (!agentAssigned) return;
    const timer = window.setInterval(() => {
      void loadIssue();
      void loadComments(undefined, true);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [agentAssigned, loadIssue, loadComments]);

  const applyUpdate = async (input: UpdateIssueInput) => {
    if (!issue) return false;
    try {
      const next = await updateIssue(environmentId, issue.number, input);
      setIssue(next);
      onChanged();
      return true;
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.updateFailed")), type: "error" });
      return false;
    }
  };

  const startEditing = () => {
    if (!issue) return;
    setDraftTitle(issue.title);
    setDraftBody(issue.body);
    setEditPreview(false);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!draftTitle.trim() || saving) return;
    setSaving(true);
    const ok = await applyUpdate({ title: draftTitle.trim(), body: draftBody });
    if (mounted.current) {
      setSaving(false);
      if (ok) setEditing(false);
    }
  };

  const addLabels = async () => {
    if (!issue || !labelDraft.trim()) return;
    const merged = [...issue.labels, ...parseLabelInput(labelDraft)];
    setLabelDraft("");
    await applyUpdate({ labels: merged });
  };

  const submitComment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!issue || posting || !commentBody.trim()) return;
    setPosting(true);
    try {
      const created = await addIssueComment(environmentId, issue.number, commentBody.trim());
      setComments((prev) => [...prev, created]);
      setIssue((prev) => (prev ? { ...prev, comments: prev.comments + 1 } : prev));
      setCommentBody("");
      setCommentPreview(false);
      onChanged();
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.commentFailed")), type: "error" });
    } finally {
      if (mounted.current) setPosting(false);
    }
  };

  const saveCommentEdit = async (commentId: string) => {
    if (!issue || !editingCommentDraft.trim() || savingComment) return;
    setSavingComment(true);
    try {
      const updated = await updateIssueComment(environmentId, issue.number, commentId, editingCommentDraft.trim());
      setComments((prev) => prev.map((c) => (c.id === commentId ? updated : c)));
      setEditingCommentId(null);
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.updateFailed")), type: "error" });
    } finally {
      if (mounted.current) setSavingComment(false);
    }
  };

  const removeComment = async (commentId: string) => {
    if (!issue) return;
    try {
      await deleteIssueComment(environmentId, issue.number, commentId);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      setIssue((prev) => (prev ? { ...prev, comments: Math.max(0, prev.comments - 1) } : prev));
      onChanged();
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.deleteFailed")), type: "error" });
    }
  };

  const handleSyncExternal = async (action?: "publish" | "sync") => {
    if (!issue || syncingExternal) return;
    setSyncingExternal(true);
    try {
      const res = await syncSingleIssue(environmentId, issue.number, action);
      if (!mounted.current) return;
      setIssue(res.issue);
      onChanged();
      void loadComments(undefined, true);
      toaster.create({
        title:
          res.action === "published"
            ? t("issues.publishedToProviderToast", {
                provider: res.issue.external?.source === "gitlab" ? "GitLab" : "GitHub",
                id: res.issue.external?.id || "",
              })
            : t("issues.syncedWithProviderToast", {
                provider: res.issue.external?.source === "gitlab" ? "GitLab" : "GitHub",
              }),
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: issuesError(err), type: "error" });
    } finally {
      if (mounted.current) setSyncingExternal(false);
    }
  };

  const repoBacked = Boolean(environment.repo_full_name || environment.repo_url);
  const workBranch = issue ? issue.branch || issueBranchName(issue) : "";

  const buildIssuePrompt = (mode: AIStudioMode, extra: string) => {
    if (!issue) return "";
    const closesRef = issue.external?.id ? `#${issue.external.id}` : `#${issue.number}`;
    const extraBlock = extra ? `\n\n## Additional instructions from the user\n${extra}` : "";
    if (mode === "issue-review") {
      const commentsContext =
        comments.length > 0
          ? "\n\n## Discussion\n" +
            comments
              .filter((c) => c.author_type !== "system")
              .slice(-12)
              .map((c) => `> **${c.author}**: ${c.body.replace(/\n/g, "\n> ")}`)
              .join("\n\n")
          : "";
      return (
        `Review issue #${issue.number} (${issue.title}) in \`${repoPath}\` (${repoName}).\n\n` +
        `## Description\n${issue.body || "No description provided."}` +
        commentsContext +
        `\n\n## Instructions\n` +
        `- Inspect the relevant code. Do not modify any files, commit or push.\n` +
        `- Write a clear, actionable analysis with: 1) root cause / architectural analysis, 2) files and functions involved, ` +
        `3) a recommended step-by-step implementation plan.\n` +
        `- Present your full analysis directly in your final Markdown response (do not auto-post comments) so the user can iterate with you in this private thread and choose when to post or implement it.` +
        extraBlock
      );
    }
    const planBlock = pendingPlanMarkdown?.trim()
      ? `\n\n## Approved Implementation Plan\nFollow this reviewed implementation plan closely:\n${pendingPlanMarkdown.trim()}`
      : "";
    return (
      buildIssueAgentPrompt(issue, comments, {
        branch: repoBacked ? workBranch : null,
        environmentName: environment.display_name || environment.slug,
      }) +
      planBlock +
      (repoBacked
        ? `\n- After pushing, open a pull request from \`${workBranch}\` into \`${environment.default_branch || "main"}\` ` +
          `(e.g. with \`gh pr create\`) whose description contains "Closes ${closesRef}", unless one already exists.`
        : "") +
      "\n- Finish with a short summary of what you changed as your final answer." +
      extraBlock
    );
  };

  const startIssueAgent = async (mode: AIStudioMode, choice: AIAgentLaunchChoice) => {
    if (!issue) return;
    const solving = mode === "issue-solve";
    const prompt = buildIssuePrompt(mode, choice.instructions);
    setPendingPlanMarkdown(null);
    if (solving && issue.status === "todo") {
      void applyUpdate({ status: "in_progress", ...(repoBacked ? { branch: workBranch } : {}) });
    }
    const displayPrompt = solving
      ? `Solve Issue #${issue.number}${choice.instructions ? `\n${choice.instructions}` : ""}`
      : `Analyze Issue #${issue.number} and propose an implementation plan${choice.instructions ? `\n${choice.instructions}` : ""}`;
    void launchGitAISession({
      kind: "issue",
      repoKey,
      number: issue.number,
      title: issue.title,
      mode,
      projectUuid: environmentId,
      prompt,
      displayPrompt,
      model: choice.model,
      agentLabel: choice.agentLabel,
      modelLabel: choice.modelLabel,
      ...(solving && repoBacked ? { branch: workBranch, branchCreate: !issue.branch } : {}),
      onConversation: solving
        ? (conversationId) => {
            // Link the run to the issue so the tracker shows the agent and its comments.
            assignIssueAgent(environmentId, issue.number, {
              conversation_id: conversationId,
              ...(repoBacked ? { branch: workBranch } : {}),
            })
              .then((updated) => {
                if (!mounted.current) return;
                setIssue(updated);
                onChanged();
              })
              .catch(() => {});
          }
        : undefined,
    });
    window.setTimeout(() => {
      document.getElementById("pr-ai-thread")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  };

  const openAgentChat = (conversationId: string) => {
    const store = useChatStore.getState();
    store.setChatMode("chat");
    useWorkspaceTabsStore.getState().openChatTab(conversationId, issue?.title, "left");
    void store.switchConversation(conversationId);
    router.push(`/chat/${conversationId}`);
  };

  const unassignAgent = async () => {
    if (!issue) return;
    try {
      const next = await unassignIssueAgent(environmentId, issue.number);
      setIssue(next);
      onChanged();
      void loadComments(undefined, true);
    } catch (err) {
      toaster.create({ title: issuesError(err, t("issues.updateFailed")), type: "error" });
    }
  };

  const removeIssue = async () => {
    if (!issue) return;
    try {
      await deleteIssue(environmentId, issue.number);
      toaster.create({ title: t("issues.deleted", { number: issue.number }), type: "success" });
      onDeleted();
    } catch (err) {
      setConfirmDelete(false);
      toaster.create({ title: issuesError(err, t("issues.deleteFailed")), type: "error" });
    }
  };

  const backButton = (
    <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 gap-1.5 text-xs text-muted-foreground">
      <LuArrowLeft className="h-3.5 w-3.5" />
      {t("issues.backToList")}
    </Button>
  );

  if (!issue) {
    return (
      <div className="space-y-4">
        {backButton}
        {loadError ? (
          <div role="alert" className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive">
            {loadError}
          </div>
        ) : (
          <RepositoryLoading label={t("issues.loading")} />
        )}
      </div>
    );
  }

  const externalLabel = issue.external
    ? issue.external.source === "github"
      ? "GitHub"
      : "GitLab"
    : defaultProviderLabel;
  const checklist = countChecklistItems(issue.body || "");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {backButton}
        <div className="flex flex-wrap items-center gap-2">
          {!editing && (
            <Button variant="outline" size="sm" onClick={startEditing} className="gap-1.5 text-xs">
              <LuPencil className="h-3.5 w-3.5" />
              {t("issues.edit")}
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => setLaunchMode("issue-review")}
            disabled={isGeneratingAi}
            className="gap-1.5 border-indigo-500/30 bg-indigo-500/5 text-xs font-medium text-indigo-600 hover:bg-indigo-500/15 dark:text-indigo-400"
          >
            {isGeneratingAi && activeMode === "issue-review" ? (
              <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LuSparkles className="h-3.5 w-3.5" />
            )}
            <span>
              {isGeneratingAi && activeMode === "issue-review"
                ? t("issues.generatingReview")
                : t("issues.aiReview")}
            </span>
          </Button>

          <Button
            size="sm"
            onClick={() => setLaunchMode("issue-solve")}
            disabled={isGeneratingAi}
            className="gap-1.5 bg-gradient-to-r from-indigo-500 to-purple-600 text-xs text-white shadow-xs hover:from-indigo-600 hover:to-purple-700"
          >
            {isGeneratingAi && activeMode === "issue-solve" ? (
              <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LuSparkles className="h-3.5 w-3.5" />
            )}
            <span>
              {isGeneratingAi && activeMode === "issue-solve"
                ? t("issues.solvingWithAi")
                : t("issues.solveWithAi")}
            </span>
          </Button>

          {confirmDelete ? (
            <>
              <Button variant="destructive" size="sm" onClick={() => void removeIssue()} className="text-xs">
                {t("issues.confirmDelete")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)} className="text-xs">
                {t("issues.cancel")}
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirmDelete(true)}
              aria-label={t("issues.deleteIssue")}
              className="gap-1.5 text-xs text-muted-foreground hover:text-destructive"
            >
              <LuTrash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      </div>

      <AIAgentLaunchDialog
        open={launchMode !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLaunchMode(null);
            setPendingPlanMarkdown(null);
          }
        }}
        mode={launchMode || "issue-solve"}
        targetLabel={t("aiLaunch.issueTarget", { number: issue.number })}
        targetTitle={issue.title}
        branch={launchMode === "issue-solve" && repoBacked ? workBranch : undefined}
        onStart={(choice) => startIssueAgent(launchMode || "issue-solve", choice)}
      />

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="space-y-4 border-b border-border bg-muted/20 p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2">
            <IssueStatusChip status={issue.status} />
            <span className="text-xs text-muted-foreground/60">·</span>
            <span className="font-mono text-xs text-muted-foreground">
              {t("issues.issueNumber", { number: issue.number })}
            </span>
            {issue.priority !== "none" && <IssuePriorityMark priority={issue.priority} withLabel />}
            {checklist.total > 0 && (
              <span className="inline-flex items-center gap-1 rounded-md border border-border bg-background/70 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                <LuCheck className="h-3 w-3 text-emerald-500" />
                {checklist.done}/{checklist.total}
              </span>
            )}
            <EnvironmentChip
              name={environment.repo_full_name ? undefined : environment.display_name || environment.slug}
              repository={environment.repo_full_name}
              repoUrl={environment.repo_url}
              className="sm:ml-auto"
            />
          </div>

          {editing ? (
            <Input
              value={draftTitle}
              maxLength={300}
              autoFocus
              aria-label={t("issues.titleLabel")}
              onChange={(event) => setDraftTitle(event.target.value)}
              className="h-10 text-base font-semibold"
            />
          ) : (
            <h2 className="break-words text-xl font-semibold leading-snug tracking-tight sm:text-2xl">
              {issue.title}
            </h2>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 break-all font-medium text-foreground">
              {issue.creator.type === "agent" ? <LuBot className="h-3.5 w-3.5" /> : <LuUser className="h-3.5 w-3.5" />}
              {issue.creator.name || t("common.unknownAuthor")}
            </span>
            <RepositoryTimestamp value={issue.created_at} prefix={t("timestamps.openedPrefix")} />
            <span className="text-muted-foreground/40" aria-hidden>
              ·
            </span>
            <RepositoryTimestamp value={issue.updated_at} prefix={t("timestamps.updatedPrefix")} />
            {issue.closed_at && issue.state === "closed" && (
              <>
                <span className="text-muted-foreground/40" aria-hidden>
                  ·
                </span>
                <RepositoryTimestamp value={issue.closed_at} prefix={t("timestamps.closedPrefix")} />
              </>
            )}
            {issue.external && (
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <LuCheck className="h-3 w-3" />
                {t("issues.syncedBadge", { source: externalLabel, id: issue.external.id })}
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 p-5 sm:p-6 lg:grid-cols-4">
          <div className="space-y-6 lg:col-span-3">
            <div>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("common.description")}
                </h3>
                {editing && (
                  <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                    {([false, true] as const).map((isPrev) => (
                      <button
                        key={String(isPrev)}
                        type="button"
                        onClick={() => setEditPreview(isPrev)}
                        className={cn(
                          "rounded-md px-2.5 py-0.5 text-[11px] font-medium",
                          editPreview === isPrev ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
                        )}
                      >
                        {isPrev ? t("issues.preview") : t("issues.write")}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {editing ? (
                <div className="space-y-2">
                  {editPreview ? (
                    <div className="min-h-[12rem] rounded-xl border border-border bg-card p-4">
                      <IssueMarkdown>{draftBody || t("issues.nothingToPreview")}</IssueMarkdown>
                    </div>
                  ) : (
                    <Textarea
                      rows={10}
                      value={draftBody}
                      aria-label={t("issues.descriptionLabel")}
                      onChange={(event) => setDraftBody(event.target.value)}
                      className="resize-y"
                    />
                  )}
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" disabled={saving} onClick={() => setEditing(false)} className="text-xs">
                      {t("issues.cancel")}
                    </Button>
                    <Button size="sm" loading={saving} disabled={!draftTitle.trim()} onClick={() => void saveEdit()} className="text-xs">
                      {t("issues.save")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-border/70 bg-card p-4 sm:p-5">
                  <IssueMarkdown
                    onToggleTask={
                      issue.body
                        ? (index, checked) => void applyUpdate({ body: toggleTaskInMarkdown(issue.body, index, checked) })
                        : undefined
                    }
                  >
                    {issue.body || t("common.noDescription")}
                  </IssueMarkdown>
                </div>
              )}
            </div>

            <div className="space-y-4 pt-2">
              <div className="flex items-center justify-between">
                <h3 className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <LuMessageSquare className="h-3.5 w-3.5" />
                  <span>{t("issues.commentsTitle")}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[10px] text-foreground">
                    {commentsLoading ? "…" : comments.length}
                  </span>
                </h3>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={commentsLoading}
                  onClick={() => void loadComments()}
                  className="h-7 text-xs text-muted-foreground hover:text-foreground"
                >
                  <LuRefreshCw className={cn("mr-1 h-3 w-3", commentsLoading && "animate-spin")} />
                  {t("common.refresh")}
                </Button>
              </div>

              {commentsLoading && comments.length === 0 ? (
                <RepositoryLoading label={t("common.loadingComments")} />
              ) : comments.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
                  <LuMessageSquare className="mb-2 h-5 w-5 text-muted-foreground/40" />
                  <p>{t("issues.noComments")}</p>
                </div>
              ) : (
                <div className="space-y-3.5">
                  {comments.map((comment) => (
                    <div
                      key={comment.id}
                      className={cn(
                        "overflow-hidden rounded-xl border bg-card",
                        comment.author_type === "system" ? "border-dashed border-border/70 bg-muted/10" : "border-border"
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          {comment.author_type === "agent" ? (
                            <LuBot className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                          ) : comment.author_type === "system" ? (
                            <LuSparkles className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <LuUser className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate font-semibold text-foreground">{comment.author}</span>
                          <span className="text-muted-foreground/50" aria-hidden>
                            ·
                          </span>
                          <RepositoryTimestamp value={comment.created_at} prefix="" />
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {comment.conversation_id && comment.author_type !== "user" && (
                            <button
                              type="button"
                              onClick={() => openAgentChat(comment.conversation_id as string)}
                              className="text-[11px] text-muted-foreground hover:text-foreground"
                            >
                              {t("issues.openChat")}
                            </button>
                          )}
                          {comment.author_type === "user" && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCommentId(comment.id);
                                  setEditingCommentDraft(comment.body);
                                }}
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                title={t("issues.edit")}
                              >
                                <LuPencil className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void removeComment(comment.id)}
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                                title={t("explorer.delete")}
                              >
                                <LuTrash2 className="h-3 w-3" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      {editingCommentId === comment.id ? (
                        <div className="space-y-2 p-4">
                          <Textarea
                            rows={3}
                            value={editingCommentDraft}
                            onChange={(e) => setEditingCommentDraft(e.target.value)}
                          />
                          <div className="flex justify-end gap-2">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={savingComment}
                              onClick={() => setEditingCommentId(null)}
                              className="text-xs"
                            >
                              {t("issues.cancel")}
                            </Button>
                            <Button
                              size="sm"
                              loading={savingComment}
                              onClick={() => void saveCommentEdit(comment.id)}
                              className="text-xs"
                            >
                              {t("issues.save")}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="p-4">
                          <IssueMarkdown>{comment.body || t("common.emptyComment")}</IssueMarkdown>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Live Continuable Inline Issue AI Thread */}
              <PrAiThread
                key={sessionKey}
                kind="issue"
                sessionKey={sessionKey}
                repoKey={repoKey}
                projectUuid={environmentId}
                pullNumber={issue.number}
                pullTitle={issue.title}
                onPostIssueComment={async (body) => {
                  const created = await addIssueComment(environmentId, issue.number, body);
                  setComments((prev) => [...prev, created]);
                  setIssue((prev) => (prev ? { ...prev, comments: prev.comments + 1 } : prev));
                  onChanged();
                }}
                onImplementPlan={(planMarkdown) => {
                  setPendingPlanMarkdown(planMarkdown);
                  setLaunchMode("issue-solve");
                }}
                onRunCompleted={() => {
                  void loadIssue();
                  void loadComments(undefined, true);
                  onChanged();
                }}
              />

              <form onSubmit={submitComment} className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">{t("issues.commentLabel")}</span>
                  <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                    {([false, true] as const).map((isPrev) => (
                      <button
                        key={String(isPrev)}
                        type="button"
                        onClick={() => setCommentPreview(isPrev)}
                        className={cn(
                          "rounded-md px-2 py-0.5 text-[11px] font-medium",
                          commentPreview === isPrev ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
                        )}
                      >
                        {isPrev ? t("issues.preview") : t("issues.write")}
                      </button>
                    ))}
                  </div>
                </div>
                {commentPreview ? (
                  <div className="min-h-[5.5rem] rounded-xl border border-input bg-card p-3.5">
                    <IssueMarkdown>{commentBody.trim() || t("issues.nothingToPreview")}</IssueMarkdown>
                  </div>
                ) : (
                  <Textarea
                    rows={3}
                    value={commentBody}
                    aria-label={t("issues.commentLabel")}
                    placeholder={t("issues.commentPlaceholder")}
                    onChange={(event) => setCommentBody(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        void submitComment(event as unknown as React.FormEvent);
                      }
                    }}
                    className="resize-y"
                  />
                )}
                <div className="flex justify-end">
                  <Button type="submit" size="sm" loading={posting} disabled={!commentBody.trim()} className="gap-1.5 text-xs">
                    <LuSend className="h-3.5 w-3.5" />
                    {t("issues.comment")}
                  </Button>
                </div>
              </form>
            </div>
          </div>

          <div className="space-y-5 lg:border-l lg:border-border lg:pl-6">
            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("issues.statusLabel")}
              </h4>
              <Select value={issue.status} onValueChange={(value) => void applyUpdate({ status: value as IssueStatus })}>
                <SelectTrigger aria-label={t("issues.statusLabel")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ISSUE_STATUSES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`issues.statusNames.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("issues.priorityLabel")}
              </h4>
              <Select
                value={issue.priority}
                onValueChange={(value) => void applyUpdate({ priority: value as IssuePriority })}
              >
                <SelectTrigger aria-label={t("issues.priorityLabel")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ISSUE_PRIORITIES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {t(`issues.priorityNames.${value}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Human Assignee Selector */}
            {members.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("common.assignees")}
                </h4>
                <Select
                  value={issue.assignee?.id || "__unassigned__"}
                  onValueChange={(value) =>
                    void applyUpdate({ assignee_user_id: value === "__unassigned__" ? null : value })
                  }
                >
                  <SelectTrigger aria-label={t("common.assignees")} className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__unassigned__" className="text-xs">
                      {t("common.noOneAssigned")}
                    </SelectItem>
                    {members.map((m) => (
                      <SelectItem key={m.id} value={m.id} className="text-xs">
                        {m.name || m.username}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("common.labels")}
              </h4>
              {issue.labels.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {issue.labels.map((label) => (
                    <IssueLabelChip
                      key={label.name}
                      label={label}
                      onRemove={() =>
                        void applyUpdate({ labels: issue.labels.filter((item) => item.name !== label.name) })
                      }
                    />
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground/70">{t("common.noneYet")}</p>
              )}
              <Input
                value={labelDraft}
                aria-label={t("issues.addLabel")}
                placeholder={t("issues.addLabel")}
                onChange={(event) => setLabelDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void addLabels();
                  }
                }}
                className="h-8 text-xs"
              />
            </div>

            {/* GitHub / GitLab Two-Way Sync Card */}
            {hasExternalRepo && (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("issues.externalSyncTitle", { provider: externalLabel })}
                </h4>
                {issue.external ? (
                  <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground">
                        {externalLabel} #{issue.external.id}
                      </span>
                      <a
                        href={issue.external.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        <LuExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={syncingExternal}
                      onClick={() => void handleSyncExternal("sync")}
                      className="h-7 w-full gap-1.5 text-xs"
                    >
                      <LuRefreshCw className="h-3 w-3" />
                      {t("issues.syncNowBtn")}
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={syncingExternal}
                    onClick={() => void handleSyncExternal("publish")}
                    className="w-full gap-1.5 text-xs"
                  >
                    <LuUpload className="h-3.5 w-3.5" />
                    {t("issues.publishToProviderBtn", { provider: externalLabel })}
                  </Button>
                )}
              </div>
            )}

            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("issues.agent")}
              </h4>
              {issue.assigned_to_agent ? (
                <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-xs">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    {agentActive ? (
                      <LuLoaderCircle className="h-3.5 w-3.5 animate-spin text-amber-500" />
                    ) : (
                      <LuBot className="h-3.5 w-3.5 text-indigo-500" />
                    )}
                    {agentActive ? t("issues.agentWorking") : t("issues.agentAssigned")}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {issue.agent_conversation_id && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => openAgentChat(issue.agent_conversation_id as string)}
                      >
                        {t("issues.openChat")}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => void unassignAgent()}>
                      {t("issues.unassignAgent")}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  size="sm"
                  disabled={isGeneratingAi || issue.state === "closed"}
                  onClick={() => setLaunchMode("issue-solve")}
                  className="w-full gap-1.5 text-xs"
                >
                  <LuSparkles className="h-3.5 w-3.5" />
                  {t("issues.assignAgent")}
                </Button>
              )}
              {!issue.assigned_to_agent && issue.state === "closed" && (
                <p className="text-[11px] text-muted-foreground/70">{t("issues.reopenToAssign")}</p>
              )}
            </div>

            {/* In-App Branch & Pull Request Bridge */}
            {(issue.branch || issue.pr_url || issue.pr_number) && (
              <div className="space-y-2">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("issues.work")}
                </h4>
                {issue.branch && (
                  <p className="flex items-center gap-1.5 break-all font-mono text-xs text-foreground">
                    <LuGitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    {issue.branch}
                  </p>
                )}
                {issue.pr_number ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      router.push(
                        buildPullRequestPath(
                          issue.pr_number!,
                          parsePullRequestUrl(issue.pr_url || "")?.repo
                        )
                      )
                    }
                    className="h-8 w-full justify-start gap-1.5 text-xs text-primary"
                  >
                    <LuGitPullRequest className="h-3.5 w-3.5" />
                    <span>{t("issues.pullRequestNumber", { number: issue.pr_number })}</span>
                  </Button>
                ) : issue.branch && hasExternalRepo ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      router.push(
                        `/pull-requests?newPr=1&head=${encodeURIComponent(issue.branch)}&title=${encodeURIComponent(issue.title)}&body=${encodeURIComponent(`Closes #${issue.external?.id || issue.number}`)}`
                      )
                    }
                    className="h-8 w-full gap-1.5 text-xs"
                  >
                    <LuGitPullRequest className="h-3.5 w-3.5" />
                    <span>{t("issues.openPrFromBranchBtn")}</span>
                  </Button>
                ) : issue.pr_url ? (() => {
                  const parsedPr = parsePullRequestUrl(issue.pr_url);
                  if (parsedPr) {
                    return (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => router.push(parsedPr.internalPath)}
                        className="h-8 w-full justify-start gap-1.5 text-xs text-primary"
                      >
                        <LuGitPullRequest className="h-3.5 w-3.5" />
                        <span>{t("issues.pullRequestNumber", { number: parsedPr.prNumber })}</span>
                      </Button>
                    );
                  }
                  return (
                    <a
                      href={issue.pr_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
                    >
                      <LuGitPullRequest className="h-3.5 w-3.5" />
                      {t("issues.pullRequest")}
                      <LuExternalLink className="h-3 w-3" />
                    </a>
                  );
                })() : null}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
