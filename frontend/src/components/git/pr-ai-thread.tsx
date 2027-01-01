"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  LuArrowUp,
  LuBot,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleX,
  LuClock,
  LuCopy,
  LuCpu,
  LuEyeOff,
  LuFileCode,
  LuLoaderCircle,
  LuLock,
  LuMessageSquare,
  LuPlay,
  LuSend,
  LuSquare,
  LuUser,
  LuWrench,
  LuX,
} from "react-icons/lu";
import { AgentBrandLogo, type AgentId } from "@/components/chat/cloud-agent-selector";
import { PrMarkdown } from "@/components/git/pr-markdown";
import { toaster } from "@/components/ui/toaster";
import { formatCompactTokens } from "@/lib/context-usage";
import {
  buildValidDiffRightLines,
  formatBugbotReportForGithub,
  parseBugbotReport,
  type AiFindingSeverity,
  type PrAiFinding,
  type PrBugbotReport,
} from "@/lib/pr-diff-utils";
import {
  addPullRequestComment,
  getAutoReviewConfig,
  repositoryError,
  submitPullRequestReview,
  type PullRequestComment,
  type PullRequestFile,
  type PullRequestReview,
} from "@/lib/repository-api";
import useGitAISessionsStore, {
  cancelGitAISession,
  hydrateGitAISessionHistory,
  isGitAIReviewMode,
  isGitAISessionActiveStatus,
  refreshGitAISessionUsage,
  sendGitAISessionFollowUp,
  useSyncGitAISessions,
  type GitAIThreadMessage,
} from "@/stores/git-ai-sessions";
import { cn } from "@/lib/utils";

function formatDurationCompact(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function inferAgentId(agentLabel?: string, modelName?: string): AgentId {
  const combined = `${agentLabel || ""} ${modelName || ""}`.toLowerCase();
  if (combined.includes("claude") || combined.includes("anthropic")) return "anthropic_sub";
  if (combined.includes("codex") || combined.includes("openai") || combined.includes("gpt")) return "openai_sub";
  if (combined.includes("antigravity") || combined.includes("gemini")) return "antigravity_sub";
  if (combined.includes("opencode")) return "opencode_sub";
  return "neuron";
}

interface PrAiThreadProps {
  kind?: "pr" | "issue";
  sessionKey: string;
  repoKey?: string;
  apiUuid?: string;
  projectUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  pullNumber: number;
  pullTitle: string;
  headSha?: string;
  files?: PullRequestFile[];
  onJumpToFile?: (filename: string) => void;
  onFixFinding?: (finding: PrAiFinding) => void;
  onFixAllFindings?: (findings: PrAiFinding[]) => void;
  onCommentPosted?: (comment: PullRequestComment) => void;
  onReviewPosted?: (review: PullRequestReview) => void;
  onPostIssueComment?: (body: string) => Promise<void>;
  onImplementPlan?: (planMarkdown: string) => void;
  onRunCompleted?: () => void;
}

export function PrAiThread({
  kind = "pr",
  sessionKey,
  repoKey,
  apiUuid,
  projectUuid,
  repoPath,
  repoSlug,
  pullNumber,
  headSha,
  files = [],
  onJumpToFile,
  onFixFinding,
  onFixAllFindings,
  onCommentPosted,
  onReviewPosted,
  onPostIssueComment,
  onImplementPlan,
  onRunCompleted,
}: PrAiThreadProps) {
  const session = useGitAISessionsStore((s) => s.sessions[sessionKey]);
  useSyncGitAISessions(repoKey);

  const [now, setNow] = useState(() => Date.now());
  const [replyDraft, setReplyDraft] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [expandedToolsByMsg, setExpandedToolsByMsg] = useState<Record<string, boolean>>({});
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [postingCommentMsgId, setPostingCommentMsgId] = useState<string | null>(null);
  const [postedCommentMsgIds, setPostedCommentMsgIds] = useState<Record<string, boolean>>({});
  const [reviewMenuMsgId, setReviewMenuMsgId] = useState<string | null>(null);
  const [publishingReviewMsgId, setPublishingReviewMsgId] = useState<string | null>(null);
  const [botStatus, setBotStatus] = useState<{ installed: boolean; login: string }>({
    installed: false,
    login: "neuronrunner[bot]",
  });
  const [postIdentity, setPostIdentity] = useState<"bot" | "user">("bot");

  useEffect(() => {
    if (kind !== "pr" || !apiUuid || (!repoPath && !repoSlug)) return;
    const controller = new AbortController();
    getAutoReviewConfig(apiUuid, repoPath || "", controller.signal, repoSlug)
      .then((cfg) => {
        if (controller.signal.aborted) return;
        const installed = Boolean(cfg.bot_installed);
        setBotStatus({
          installed,
          login: cfg.bot_login || "neuronrunner[bot]",
        });
        setPostIdentity(installed ? "bot" : "user");
      })
      .catch(() => {
        // Ignore — falls back to user identity.
      });
    return () => controller.abort();
  }, [kind, apiUuid, repoPath, repoSlug]);

  const effectivePostAs: "bot" | "user" = botStatus.installed ? postIdentity : "user";
  const [confirmClear, setConfirmClear] = useState(false);
  const [dismissedFindingIds, setDismissedFindingIds] = useState<Record<string, boolean>>({});
  const [severityFilterByMsg, setSeverityFilterByMsg] = useState<
    Record<string, "all" | AiFindingSeverity>
  >({});
  const [postingFindingId, setPostingFindingId] = useState<string | null>(null);
  const [postedFindingIds, setPostedFindingIds] = useState<Record<string, boolean>>({});
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const reviewMenuRef = useRef<HTMLDivElement>(null);

  const active = isGitAISessionActiveStatus(session?.status);
  const review = isGitAIReviewMode(session?.mode);
  const validRightLines = useMemo(() => buildValidDiffRightLines(files), [files]);
  const isLineValidInDiff = (filePath: string, line: number): boolean =>
    Boolean(filePath && line > 0 && validRightLines.get(filePath)?.has(line));
  const findingKey = (msgId: string, findingId: string): string => `${msgId}:${findingId}`;

  useEffect(() => {
    setDismissedFindingIds({});
    setPostedFindingIds({});
    setPostedCommentMsgIds({});
    setReplyDraft("");
    setConfirmClear(false);
    setReviewMenuMsgId(null);
    setExpandedToolsByMsg({});
    setSeverityFilterByMsg({});
  }, [sessionKey, session?.conversationId, session?.startedAt]);

  useEffect(() => {
    if (!session?.conversationId) return;
    if ((session.messages?.length ?? 0) === 0) {
      void hydrateGitAISessionHistory(sessionKey);
    } else if (!active && session.totalTokens == null) {
      void refreshGitAISessionUsage(sessionKey);
    }
  }, [sessionKey, session?.conversationId, session?.messages?.length, active, session?.totalTokens]);

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);

  useEffect(() => {
    if (!reviewMenuMsgId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (reviewMenuRef.current && !reviewMenuRef.current.contains(e.target as Node)) {
        setReviewMenuMsgId(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [reviewMenuMsgId]);

  const prevStatusRef = useRef({ key: sessionKey, status: session?.status });
  const onRunCompletedRef = useRef(onRunCompleted);
  onRunCompletedRef.current = onRunCompleted;
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = { key: sessionKey, status: session?.status };
    if (
      prev.key === sessionKey &&
      isGitAISessionActiveStatus(prev.status) &&
      session?.status === "completed"
    ) {
      onRunCompletedRef.current?.();
    }
  }, [sessionKey, session?.status]);

  if (!session) return null;

  const agentId = inferAgentId(session.agentLabel, session.modelName);

  const rawMessages: GitAIThreadMessage[] =
    session.messages && session.messages.length > 0
      ? session.messages
      : session.summary
        ? [
            {
              id: `assistant-fallback-${session.startedAt}`,
              role: "assistant" as const,
              content: session.summary,
              createdAt: session.updatedAt || session.startedAt,
              error: session.status === "error" ? session.errorMessage || "Error" : null,
            },
          ]
        : active
          ? [
              {
                id: `assistant-live-${session.startedAt}`,
                role: "assistant" as const,
                content: "",
                createdAt: session.startedAt,
                streaming: true,
              },
            ]
          : [];

  // Hide legacy/synthetic initial prompt bubble (only show real user follow-up replies)
  const messages = rawMessages.filter(
    (msg, idx) =>
      !(
        idx === 0 &&
        msg.role === "user" &&
        session.userPromptLabel &&
        msg.content.trim() === session.userPromptLabel.trim()
      ),
  );

  const displayDurationMs = active
    ? Math.max(0, now - session.startedAt)
    : session.durationMs ??
      (session.updatedAt > session.startedAt ? session.updatedAt - session.startedAt : null);

  const tokenTooltipParts: string[] = [];
  if (typeof session.inputTokens === "number") {
    tokenTooltipParts.push(`Input: ${session.inputTokens.toLocaleString()}`);
  }
  if (typeof session.outputTokens === "number") {
    tokenTooltipParts.push(`Output: ${session.outputTokens.toLocaleString()}`);
  }
  if (typeof session.cachedInputTokens === "number" && session.cachedInputTokens > 0) {
    tokenTooltipParts.push(`Cached: ${session.cachedInputTokens.toLocaleString()}`);
  }
  const tokenTooltip =
    tokenTooltipParts.length > 0
      ? tokenTooltipParts.join(" · ")
      : session.totalTokens
        ? `${session.totalTokens.toLocaleString()} tokens`
        : undefined;

  const handleSendFollowUp = async (customText?: string) => {
    const text = (customText ?? replyDraft).trim();
    if (!text || active || sendingReply) return;
    if (!session.conversationId) {
      toaster.create({
        title: "AI session has not initialized a conversation yet.",
        type: "error",
      });
      return;
    }
    setSendingReply(true);
    if (!customText) setReplyDraft("");
    try {
      const ok = await sendGitAISessionFollowUp(sessionKey, text, {
        projectUuid: projectUuid || session.projectUuid,
      });
      if (!ok) {
        if (!customText) setReplyDraft(text);
        const latestErr = useGitAISessionsStore.getState().sessions[sessionKey]?.errorMessage;
        toaster.create({
          title: latestErr || "Could not send follow-up message.",
          type: "error",
        });
        return;
      }
      window.setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 60);
    } catch (err) {
      toaster.create({
        title: err instanceof Error ? err.message : "Could not send follow-up message.",
        type: "error",
      });
      if (!customText) setReplyDraft(text);
    } finally {
      setSendingReply(false);
    }
  };

  const handleCopyMessage = (msg: GitAIThreadMessage) => {
    navigator.clipboard
      ?.writeText(msg.content)
      .then(() => {
        setCopiedMsgId(msg.id);
        toaster.create({ title: "Copied response", type: "success" });
        window.setTimeout(() => setCopiedMsgId(null), 1800);
      })
      .catch(() => {
        toaster.create({ title: "Could not copy to clipboard", type: "error" });
      });
  };

  const handlePostAsComment = async (msg: GitAIThreadMessage) => {
    if (!msg.content.trim() || postingCommentMsgId) return;
    if (kind === "issue") {
      if (!onPostIssueComment) return;
      setPostingCommentMsgId(msg.id);
      try {
        await onPostIssueComment(msg.content.trim());
        setPostedCommentMsgIds((prev) => ({ ...prev, [msg.id]: true }));
        toaster.create({ title: `Posted to Issue #${pullNumber}`, type: "success" });
      } catch (err) {
        toaster.create({ title: repositoryError(err), type: "error" });
      } finally {
        setPostingCommentMsgId(null);
      }
      return;
    }
    if (!apiUuid || (!repoPath && !repoSlug)) return;
    setPostingCommentMsgId(msg.id);
    try {
      const res = await addPullRequestComment(apiUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        body: msg.content.trim(),
        post_as: effectivePostAs,
      });
      onCommentPosted?.(res.comment);
      setPostedCommentMsgIds((prev) => ({ ...prev, [msg.id]: true }));
      toaster.create({
        title:
          res.posted_as === "bot"
            ? `Posted to PR #${pullNumber} as ${botStatus.login}`
            : `Posted to PR #${pullNumber}`,
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingCommentMsgId(null);
    }
  };

  const handlePostSingleFinding = async (msgId: string, finding: PrAiFinding) => {
    if (!apiUuid || (!repoPath && !repoSlug) || postingFindingId) return;
    const fKey = findingKey(msgId, finding.id);
    const canInline = isLineValidInDiff(finding.path, finding.line);
    setPostingFindingId(fKey);
    try {
      const severityPrefix =
        finding.severity === "critical"
          ? "**[Bug]**"
          : finding.severity === "warning"
            ? "**[Warning]**"
            : "**[Suggestion]**";
      const locationPrefix =
        !canInline && finding.path
          ? `\`${finding.path}${finding.line > 0 ? `:L${finding.line}` : ""}\`\n\n`
          : "";
      const body = finding.suggestionCode
        ? `${locationPrefix}${severityPrefix} **${finding.title}**\n\n${finding.body}\n\n\`\`\`suggestion\n${finding.suggestionCode}\n\`\`\``
        : `${locationPrefix}${severityPrefix} **${finding.title}**\n\n${finding.body}`;

      const res = await addPullRequestComment(apiUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        body,
        post_as: effectivePostAs,
        ...(canInline
          ? { file_path: finding.path, line: finding.line, side: "RIGHT" as const, commit_id: headSha }
          : {}),
      });
      onCommentPosted?.(res.comment);
      setPostedFindingIds((prev) => ({ ...prev, [fKey]: true }));
      const asBotSuffix = res.posted_as === "bot" ? ` as ${botStatus.login}` : "";
      toaster.create({
        title: canInline
          ? `Posted inline comment on ${finding.path}:L${finding.line}${asBotSuffix}`
          : `Posted comment to PR #${pullNumber}${asBotSuffix}`,
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingFindingId(null);
    }
  };

  const handlePublishReview = async (
    msg: GitAIThreadMessage,
    event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES",
    report?: PrBugbotReport | null,
  ) => {
    if (!apiUuid || (!repoPath && !repoSlug) || !msg.content.trim() || publishingReviewMsgId) return;
    setPublishingReviewMsgId(msg.id);
    try {
      const activeFindings = report
        ? report.findings.filter((f) => !dismissedFindingIds[findingKey(msg.id, f.id)])
        : [];
      const inlineComments = activeFindings
        .filter((f) => isLineValidInDiff(f.path, f.line))
        .map((f) => ({
          path: f.path,
          line: f.line,
          side: "RIGHT" as const,
          body: f.suggestionCode
            ? `**${f.title}**\n\n${f.body}\n\n\`\`\`suggestion\n${f.suggestionCode}\n\`\`\``
            : `**${f.title}**\n\n${f.body}`,
        }));
      const reviewBody = report
        ? formatBugbotReportForGithub(report, activeFindings)
        : msg.content.trim();

      const reviewPostAs: "bot" | "user" = event === "APPROVE" ? "user" : effectivePostAs;
      const res = await submitPullRequestReview(apiUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        event,
        body: reviewBody,
        commit_id: headSha,
        post_as: reviewPostAs,
        ...(inlineComments.length > 0 ? { comments: inlineComments } : {}),
      });
      onReviewPosted?.(res.review);
      setReviewMenuMsgId(null);
      const asBotSuffix = res.posted_as === "bot" ? ` as ${botStatus.login}` : "";
      toaster.create({
        title:
          event === "APPROVE"
            ? `Approved PR #${pullNumber}`
            : event === "REQUEST_CHANGES"
              ? `Requested changes on PR #${pullNumber}${asBotSuffix}`
              : inlineComments.length > 0
                ? `Published review with ${inlineComments.length} inline comments${asBotSuffix}`
                : `Published review on PR #${pullNumber}${asBotSuffix}`,
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPublishingReviewMsgId(null);
    }
  };

  const quickSuggestions =
    kind === "issue"
      ? review
        ? [
            "Break this into file-by-file steps",
            "List edge cases & tests to cover",
            "Check related modules for regressions",
          ]
        : [
            "Run the test suite and verify",
            "Check your changes for edge cases",
            "Draft a concise PR description",
          ]
      : review
        ? [
            "Fix the issues you found on this branch",
            "Add unit tests for these changes",
            "Summarize merge risks",
          ]
        : [
            "Run the test suite and verify",
            "Review your changes for edge cases",
            "Draft a PR comment explaining the fix",
          ];

  const hasCompletedAssistant = messages.some(
    (m) => m.role === "assistant" && !m.streaming && m.content.trim().length > 0,
  );
  const canPublish =
    kind === "issue" ? Boolean(onPostIssueComment) : Boolean(apiUuid && (repoPath || repoSlug));

  return (
    <section
      id="pr-ai-thread"
      aria-label="AI Thread"
      className={cn(
        "scroll-mt-20 overflow-hidden rounded-2xl border bg-card/95 transition-colors",
        session.status === "error" ? "border-rose-500/35" : "border-border/80",
      )}
    >
      {/* Subtle animated hairline only while actively streaming */}
      {active && (
        <div className="h-[1.5px] w-full overflow-hidden bg-muted">
          <div className="h-full w-1/3 animate-[ai-bar-slide_1.6s_ease-in-out_infinite] rounded-full bg-gradient-to-r from-transparent via-foreground/60 to-transparent" />
        </div>
      )}

      {/* Minimal Native Header */}
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/40">
            <AgentBrandLogo id={agentId} size={15} />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs">
              <span className="truncate font-semibold text-foreground">
                {session.agentLabel || "AI Agent"}
              </span>
              {session.modelLabel && (
                <>
                  <span className="text-muted-foreground/40">·</span>
                  <span className="truncate text-muted-foreground">{session.modelLabel}</span>
                </>
              )}
              <span
                className="ml-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground/75"
                title="Only visible in your NeuronRunner workspace until you post it."
              >
                <LuLock className="h-2.5 w-2.5" />
                <span className="hidden sm:inline">Private</span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Run telemetry: elapsed/final duration + token usage */}
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            {active && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                <span className="hidden max-w-[150px] truncate sm:inline">
                  {session.phaseLabel || (review ? "Reviewing…" : "Working…")}
                </span>
              </span>
            )}

            {displayDurationMs !== null && (
              <span
                className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground"
                title={`Duration: ${formatDurationCompact(displayDurationMs)}`}
              >
                <LuClock className="h-3 w-3 opacity-70" />
                <span>{formatDurationCompact(displayDurationMs)}</span>
              </span>
            )}

            {!active && typeof session.totalTokens === "number" && session.totalTokens > 0 && (
              <>
                <span className="text-border">·</span>
                <span
                  className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground"
                  title={tokenTooltip}
                >
                  <LuCpu className="h-3 w-3 opacity-70" />
                  <span>{formatCompactTokens(session.totalTokens)} tok</span>
                </span>
              </>
            )}
          </div>

          {active ? (
            <button
              type="button"
              onClick={() => void cancelGitAISession(sessionKey)}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[11px] font-medium text-foreground transition-colors hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400"
            >
              <LuSquare className="h-2.5 w-2.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : confirmClear ? (
            <div className="flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 px-2 py-1 text-[11px]">
              <span className="text-destructive">Clear thread?</span>
              <button
                type="button"
                onClick={() => {
                  useGitAISessionsStore.getState().removeSession(sessionKey);
                  setConfirmClear(false);
                }}
                className="font-semibold text-destructive hover:underline"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (messages.length > 1) setConfirmClear(true);
                else useGitAISessionsStore.getState().removeSession(sessionKey);
              }}
              aria-label="Clear AI thread"
              title="Clear AI thread"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <LuX className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Conversation Flow */}
      <div className="space-y-5 px-5 py-4">
        {messages.map((msg) => {
          const isUser = msg.role === "user";
          const isMsgStreaming = Boolean(msg.streaming);
          const toolSteps = msg.toolSteps || [];
          const hasTools = toolSteps.length > 0;
          const toolsExpanded = expandedToolsByMsg[msg.id] ?? isMsgStreaming;
          const canPublishMsg =
            !isUser && !isMsgStreaming && canPublish && msg.content.trim().length > 0;

          if (isUser) {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm border border-border/70 bg-muted/55 px-3.5 py-2 text-[13px] leading-relaxed text-foreground">
                  <p className="whitespace-pre-wrap">{msg.content}</p>
                </div>
              </div>
            );
          }

          const parsedReport =
            !isUser && !isMsgStreaming && kind === "pr" && msg.content.trim()
              ? parseBugbotReport(msg.content, files)
              : null;
          const activeReportFindings = parsedReport
            ? parsedReport.findings.filter((f) => !dismissedFindingIds[findingKey(msg.id, f.id)])
            : [];
          const validInlineFindingsCount = activeReportFindings.filter((f) =>
            isLineValidInDiff(f.path, f.line),
          ).length;
          const activeBugFindings = activeReportFindings.filter(
            (f) => f.severity === "critical" || f.severity === "warning",
          );
          const activeSeverityFilter = severityFilterByMsg[msg.id] || "all";
          const visibleReportFindings = parsedReport
            ? parsedReport.findings.filter(
                (f) => activeSeverityFilter === "all" || f.severity === activeSeverityFilter,
              )
            : [];
          const hasStructuredCard = Boolean(
            parsedReport && (parsedReport.summary || parsedReport.findings.length > 0),
          );
          const showRemainingProse = Boolean(
            parsedReport &&
              parsedReport.remainingMarkdown &&
              parsedReport.remainingMarkdown.trim() !== msg.content.trim(),
          );

          return (
            <div key={msg.id} className="space-y-3">
              {/* Quiet Inline Tool-Steps Disclosure */}
              {hasTools && (
                <div>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedToolsByMsg((prev) => ({ ...prev, [msg.id]: !toolsExpanded }))
                    }
                    className="inline-flex items-center gap-1.5 rounded-md py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {isMsgStreaming ? (
                      <LuLoaderCircle className="h-3 w-3 animate-spin text-foreground/70" />
                    ) : toolsExpanded ? (
                      <LuChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <LuChevronRight className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {isMsgStreaming
                        ? session.phaseLabel || `Running (${toolSteps.length} steps)`
                        : `Used ${toolSteps.length} ${toolSteps.length === 1 ? "tool" : "tools"}`}
                    </span>
                  </button>
                  {toolsExpanded && (
                    <ul className="ml-1.5 mt-1.5 space-y-1 border-l border-border/70 pl-3 font-mono text-[11px]">
                      {toolSteps.map((step) => (
                        <li key={step.id} className="flex items-center gap-2 text-muted-foreground">
                          {step.status === "calling" ? (
                            <LuLoaderCircle className="h-3 w-3 shrink-0 animate-spin text-foreground/70" />
                          ) : step.status === "error" ? (
                            <LuCircleX className="h-3 w-3 shrink-0 text-rose-500" />
                          ) : (
                            <LuCheck className="h-3 w-3 shrink-0 text-emerald-500" />
                          )}
                          <span className="truncate">{step.label}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Structured Bugbot Findings Card (when PR review emits findings/report) */}
              {hasStructuredCard && parsedReport ? (
                <div className="space-y-3">
                  {/* Verdict & Risk Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                          parsedReport.verdict === "approve"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : parsedReport.verdict === "request_changes"
                              ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                              : "border-border bg-muted/40 text-foreground",
                        )}
                      >
                        {parsedReport.verdict === "approve" ? (
                          <LuCircleCheck className="h-3.5 w-3.5" />
                        ) : parsedReport.verdict === "request_changes" ? (
                          <LuCircleAlert className="h-3.5 w-3.5" />
                        ) : (
                          <LuMessageSquare className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {parsedReport.verdict === "approve"
                            ? "Looks good to merge"
                            : parsedReport.verdict === "request_changes"
                              ? "Changes recommended"
                              : "Review summary"}
                        </span>
                      </span>

                      <span className="text-[11px] text-muted-foreground">
                        {parsedReport.riskLevel === "high"
                          ? "High risk"
                          : parsedReport.riskLevel === "low"
                            ? "Low risk"
                            : "Medium risk"}
                      </span>
                    </div>

                    {activeBugFindings.length >= 2 && onFixAllFindings && (
                      <button
                        type="button"
                        onClick={() => onFixAllFindings(activeBugFindings)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-foreground px-2.5 text-[11px] font-medium text-background transition-opacity hover:opacity-90"
                      >
                        <LuWrench className="h-3 w-3" />
                        <span>Fix all ({activeBugFindings.length})</span>
                      </button>
                    )}
                  </div>

                  {parsedReport.summary && (
                    <PrMarkdown>{parsedReport.summary}</PrMarkdown>
                  )}

                  {/* Severity Filter Pills */}
                  {parsedReport.findings.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { id: "all" as const, label: "All", count: parsedReport.findings.length },
                            {
                              id: "critical" as const,
                              label: "Bugs",
                              count: parsedReport.findings.filter((f) => f.severity === "critical").length,
                              dot: "bg-rose-500",
                            },
                            {
                              id: "warning" as const,
                              label: "Warnings",
                              count: parsedReport.findings.filter((f) => f.severity === "warning").length,
                              dot: "bg-amber-500",
                            },
                            {
                              id: "suggestion" as const,
                              label: "Suggestions",
                              count: parsedReport.findings.filter((f) => f.severity === "suggestion").length,
                              dot: "bg-sky-500",
                            },
                          ] as const
                        )
                          .filter((tab) => tab.id === "all" || tab.count > 0)
                          .map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() =>
                                setSeverityFilterByMsg((prev) => ({ ...prev, [msg.id]: tab.id }))
                              }
                              className={cn(
                                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                                activeSeverityFilter === tab.id
                                  ? "border-foreground/30 bg-muted text-foreground"
                                  : "border-border/60 bg-transparent text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {"dot" in tab && tab.dot && (
                                <span className={cn("h-1.5 w-1.5 rounded-full", tab.dot)} />
                              )}
                              <span>{tab.label}</span>
                              <span className="tabular-nums opacity-70">{tab.count}</span>
                            </button>
                          ))}
                      </div>

                      {/* Bullet Findings List */}
                      <ul className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/75 bg-background/60">
                        {visibleReportFindings.map((finding) => {
                          const fKey = findingKey(msg.id, finding.id);
                          const isDismissed = Boolean(dismissedFindingIds[fKey]);
                          const isPosted = Boolean(postedFindingIds[fKey]);
                          const dotCls =
                            finding.severity === "critical"
                              ? "bg-rose-500"
                              : finding.severity === "warning"
                                ? "bg-amber-500"
                                : "bg-sky-500";
                          const shortFile = finding.path.split("/").pop() || finding.path;

                          if (isDismissed) {
                            return (
                              <li
                                key={finding.id}
                                className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-muted-foreground/70"
                              >
                                <span className="truncate line-through">{finding.title}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDismissedFindingIds((prev) => {
                                      const next = { ...prev };
                                      delete next[fKey];
                                      return next;
                                    })
                                  }
                                  className="shrink-0 text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline"
                                >
                                  Undo
                                </button>
                              </li>
                            );
                          }

                          return (
                            <li key={finding.id} className="space-y-2 px-3.5 py-3">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="flex min-w-0 flex-1 items-start gap-2">
                                  <span
                                    className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dotCls)}
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-[13px] font-semibold leading-snug text-foreground">
                                      {finding.title}
                                    </p>
                                    <button
                                      type="button"
                                      onClick={() => onJumpToFile?.(finding.path)}
                                      className="mt-1 inline-flex items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:border-border hover:text-foreground"
                                      title={finding.path}
                                    >
                                      <LuFileCode className="h-3 w-3 shrink-0" />
                                      <span>
                                        {shortFile}
                                        {finding.line > 0 ? `:L${finding.line}` : ""}
                                      </span>
                                    </button>
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  {onFixFinding && (
                                    <button
                                      type="button"
                                      onClick={() => onFixFinding(finding)}
                                      className="inline-flex h-6 items-center gap-1 rounded-md border border-border bg-card px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
                                    >
                                      <LuWrench className="h-3 w-3" />
                                      <span>Fix</span>
                                    </button>
                                  )}
                                  {canPublish && (
                                    <button
                                      type="button"
                                      disabled={isPosted || Boolean(postingFindingId)}
                                      onClick={() => void handlePostSingleFinding(msg.id, finding)}
                                      className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                      title="Post this finding directly to GitHub"
                                    >
                                      {postingFindingId === fKey ? (
                                        <LuLoaderCircle className="h-3 w-3 animate-spin" />
                                      ) : isPosted ? (
                                        <LuCheck className="h-3 w-3 text-emerald-500" />
                                      ) : (
                                        <LuSend className="h-3 w-3" />
                                      )}
                                      <span>{isPosted ? "Posted" : "Post"}</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDismissedFindingIds((prev) => ({
                                        ...prev,
                                        [fKey]: true,
                                      }))
                                    }
                                    title="Dismiss finding"
                                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                  >
                                    <LuEyeOff className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>

                              {finding.body && finding.body !== finding.title && (
                                <div className="pl-4">
                                  <PrMarkdown compact>{finding.body}</PrMarkdown>
                                </div>
                              )}

                              {finding.suggestionCode && (
                                <pre className="ml-4 overflow-x-auto rounded-lg border border-emerald-500/25 bg-emerald-500/[0.05] px-3 py-2 font-mono text-[11px] leading-5 text-emerald-900 dark:text-emerald-200">
                                  {finding.suggestionCode}
                                </pre>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {showRemainingProse && <PrMarkdown>{parsedReport.remainingMarkdown}</PrMarkdown>}
                </div>
              ) : msg.content.trim() ? (
                <PrMarkdown>{msg.content}</PrMarkdown>
              ) : isMsgStreaming ? (
                <div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                  <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  <span>{session.phaseLabel || "Thinking…"}</span>
                </div>
              ) : msg.error ? (
                <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
                  <LuCircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{msg.error || session.errorMessage || "The AI run encountered an error."}</span>
                </div>
              ) : null}

              {/* Quiet Per-Message Action Row */}
              {!isMsgStreaming && msg.content.trim() && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <button
                    type="button"
                    onClick={() => handleCopyMessage(msg)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {copiedMsgId === msg.id ? (
                      <LuCheck className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <LuCopy className="h-3 w-3" />
                    )}
                    <span>{copiedMsgId === msg.id ? "Copied" : "Copy"}</span>
                  </button>

                  {canPublishMsg && (
                    <>
                      <button
                        type="button"
                        disabled={Boolean(postingCommentMsgId) || Boolean(publishingReviewMsgId)}
                        onClick={() => void handlePostAsComment(msg)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        {postingCommentMsgId === msg.id ? (
                          <LuLoaderCircle className="h-3 w-3 animate-spin" />
                        ) : postedCommentMsgIds[msg.id] ? (
                          <LuCheck className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <LuMessageSquare className="h-3 w-3" />
                        )}
                        <span>
                          {postedCommentMsgIds[msg.id]
                            ? kind === "issue"
                              ? "Posted"
                              : "Posted to GitHub"
                            : kind === "issue"
                              ? "Post to Issue"
                              : "Post to GitHub"}
                        </span>
                      </button>

                      {kind === "issue" && review && onImplementPlan && (
                        <button
                          type="button"
                          onClick={() => onImplementPlan(msg.content)}
                          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-2.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
                        >
                          <LuPlay className="h-3 w-3" />
                          <span>Implement plan</span>
                        </button>
                      )}

                      {kind === "pr" && (
                        <div ref={reviewMenuMsgId === msg.id ? reviewMenuRef : undefined} className="relative">
                          <button
                            type="button"
                            disabled={Boolean(postingCommentMsgId) || Boolean(publishingReviewMsgId)}
                            onClick={() =>
                              setReviewMenuMsgId((cur) => (cur === msg.id ? null : msg.id))
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                          >
                            <span>
                              {validInlineFindingsCount > 0
                                ? `Publish review (${validInlineFindingsCount} inline)`
                                : "Publish as review"}
                            </span>
                            <LuChevronDown className="h-3 w-3" />
                          </button>

                          {reviewMenuMsgId === msg.id && (
                            <div className="absolute left-0 top-full z-20 mt-1 w-56 overflow-hidden rounded-xl border border-border bg-popover p-1 shadow-lg">
                              {(
                                [
                                  {
                                    event: "COMMENT" as const,
                                    label: "Comment only",
                                    icon: LuMessageSquare,
                                    cls: "text-foreground",
                                  },
                                  {
                                    event: "APPROVE" as const,
                                    label: "Approve PR",
                                    icon: LuCircleCheck,
                                    cls: "text-emerald-600 dark:text-emerald-400",
                                  },
                                  {
                                    event: "REQUEST_CHANGES" as const,
                                    label: "Request changes",
                                    icon: LuCircleX,
                                    cls: "text-rose-600 dark:text-rose-400",
                                  },
                                ] as const
                              ).map((opt) => {
                                const Icon = opt.icon;
                                const usesBot = opt.event !== "APPROVE" && effectivePostAs === "bot";
                                return (
                                  <button
                                    key={opt.event}
                                    type="button"
                                    disabled={publishingReviewMsgId === msg.id}
                                    onClick={() => void handlePublishReview(msg, opt.event, parsedReport)}
                                    className={cn(
                                      "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors hover:bg-muted",
                                      opt.cls,
                                    )}
                                  >
                                    <Icon className="h-3.5 w-3.5 shrink-0" />
                                    <span className="flex-1">{opt.label}</span>
                                    {botStatus.installed && (
                                      <span className="font-mono text-[10px] font-normal text-muted-foreground">
                                        {usesBot ? "bot" : "you"}
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      {kind === "pr" && botStatus.installed && (
                        <button
                          type="button"
                          onClick={() => setPostIdentity((cur) => (cur === "bot" ? "user" : "bot"))}
                          title="Switch whether AI comments & reviews post as NeuronRunner Bot or your GitHub account (approvals always use your account)"
                          className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg border border-border/70 bg-muted/40 px-2 text-[10.5px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          {effectivePostAs === "bot" ? (
                            <>
                              <LuBot className="h-3 w-3 text-emerald-500" />
                              <span>{botStatus.login}</span>
                            </>
                          ) : (
                            <>
                              <LuUser className="h-3 w-3" />
                              <span>My account</span>
                            </>
                          )}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {session.status === "error" && session.errorMessage && !messages.some((m) => m.error) && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs text-rose-600 dark:text-rose-400">
            <LuCircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{session.errorMessage}</span>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Unified Native Composer Footer */}
      {session.conversationId && (
        <div className="space-y-2 px-4 pb-4 pt-0">
          {!active && hasCompletedAssistant && (
            <div className="flex flex-wrap items-center gap-1.5">
              {quickSuggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={sendingReply}
                  onClick={() => void handleSendFollowUp(suggestion)}
                  className="rounded-full border border-border/60 bg-muted/25 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}

          <div
            className={cn(
              "flex items-end gap-2 rounded-2xl border border-border/80 bg-background/85 px-3.5 py-2 transition-all focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-foreground/[0.06]",
              active && "opacity-70",
            )}
          >
            <textarea
              rows={1}
              value={replyDraft}
              disabled={active || sendingReply}
              onChange={(e) => {
                setReplyDraft(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
              }}
              placeholder={
                active
                  ? "Agent is working…"
                  : "Follow up in this thread…"
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendFollowUp();
                }
              }}
              className="max-h-[140px] min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[13px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70"
            />
            <button
              type="button"
              aria-label="Send reply"
              disabled={active || sendingReply || !replyDraft.trim()}
              onClick={() => void handleSendFollowUp()}
              className="mb-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-90 disabled:opacity-25"
            >
              {sendingReply ? (
                <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LuArrowUp className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
