"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuCheckCheck,
  LuChevronDown,
  LuChevronRight,
  LuCircleAlert,
  LuCode,
  LuColumns2,
  LuCopy,
  LuEyeOff,
  LuFileCode,
  LuFolder,
  LuFolderOpen,
  LuGitCommitHorizontal,
  LuLayers,
  LuLoaderCircle,
  LuMessageSquare,
  LuMessageSquarePlus,
  LuPanelLeftClose,
  LuPanelLeftOpen,
  LuPencil,
  LuReply,
  LuRows2,
  LuSearch,
  LuSend,
  LuShieldAlert,
  LuSparkles,
  LuTrash2,
  LuUser,
  LuWrench,
} from "react-icons/lu";
import { PrMarkdown } from "@/components/git/pr-markdown";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import { RepositoryTimestamp } from "@/components/git/repository-ui";
import {
  buildPrFileTree,
  buildPrSplitRows,
  buildPrUnifiedRows,
  categorizePrFileRisk,
  filterWhitespaceOnlyHunks,
  groupReviewCommentThreads,
  parsePrPatchToHunks,
  parseSuggestionBlocks,
  type InlineDiffSegment,
  type PrAiFinding,
  type PrDiffHunk,
  type PrDiffLine,
  type PrFileRiskGroup,
  type PrFileTreeNode,
  type PrReviewThread,
} from "@/lib/pr-diff-utils";
import { mergeSyntaxWithInlineDiff, syntaxTokenClass } from "@/lib/pr-syntax-highlight";
import {
  addPullRequestComment,
  applyPullRequestSuggestion,
  deletePullRequestComment,
  repositoryError,
  setPullRequestReviewThreadResolved,
  updatePullRequestComment,
  type PullRequestComment,
  type PullRequestCommit,
  type PullRequestFile,
  type PullRequestReviewThreadState,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";

const DIFF_MODE_STORAGE_KEY = "nr-pr-diff-mode";

const RISK_GROUP_META: Record<PrFileRiskGroup, { label: string; dotCls: string }> = {
  high: { label: "High Risk / Review First", dotCls: "bg-rose-500" },
  core: { label: "Core Logic", dotCls: "bg-blue-500" },
  ui: { label: "UI & Components", dotCls: "bg-violet-500" },
  tests: { label: "Tests", dotCls: "bg-emerald-500" },
  config: { label: "Config & Docs", dotCls: "bg-zinc-400" },
};
const RISK_GROUP_ORDER: PrFileRiskGroup[] = ["high", "core", "ui", "tests", "config"];

function viewedStorageKey(repoKey: string | undefined, repoPath: string | undefined, pullNumber: number): string {
  return `nr-pr-viewed:${repoKey || repoPath || "repo"}:${pullNumber}`;
}

function loadViewedFiles(key: string): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveViewedFiles(key: string, value: Record<string, boolean>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

function renderSyntaxDiffContent(
  text: string,
  filename: string,
  segments: InlineDiffSegment[] | undefined,
  variant: "add" | "del" | "context",
) {
  if (!text) return " ";
  const spans = mergeSyntaxWithInlineDiff(text, filename, segments);
  const highlightCls =
    variant === "add"
      ? "rounded-[2px] bg-emerald-500/30 dark:bg-emerald-500/35"
      : variant === "del"
        ? "rounded-[2px] bg-rose-500/30 dark:bg-rose-500/35"
        : "";
  return spans.map((span, idx) => {
    const tokCls = syntaxTokenClass(span.kind);
    if (span.changed) {
      return (
        <mark key={idx} className={cn("bg-transparent text-inherit", tokCls, highlightCls)}>
          {span.text}
        </mark>
      );
    }
    return (
      <span key={idx} className={tokCls}>
        {span.text}
      </span>
    );
  });
}

function fileStatusLetter(status: string): { letter: string; cls: string } {
  switch (status) {
    case "added":
      return { letter: "A", cls: "text-emerald-600 dark:text-emerald-400" };
    case "removed":
      return { letter: "D", cls: "text-rose-600 dark:text-rose-400" };
    case "renamed":
      return { letter: "R", cls: "text-amber-600 dark:text-amber-400" };
    default:
      return { letter: "M", cls: "text-blue-600 dark:text-blue-400" };
  }
}

function collectRangeCode(
  hunks: PrDiffHunk[],
  side: "LEFT" | "RIGHT",
  startLine: number,
  endLine: number,
): string {
  const collected: string[] = [];
  for (const h of hunks) {
    for (const line of h.lines) {
      const n = side === "LEFT" ? line.oldLine : line.newLine;
      if (n !== null && n >= startLine && n <= endLine) {
        if ((side === "LEFT" && line.type !== "add") || (side === "RIGHT" && line.type !== "del")) {
          collected.push(line.content);
        }
      }
    }
  }
  return collected.join("\n");
}

interface PullRequestFilesViewerProps {
  vmUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  repoKey?: string;
  pullNumber: number;
  headSha?: string;
  files: PullRequestFile[];
  commits?: PullRequestCommit[];
  selectedCommitSha?: string | null;
  loadingCommitFiles?: boolean;
  onSelectCommitSha?: (sha: string | null) => void;
  expandedFiles: Record<string, boolean>;
  onToggleFile: (filename: string) => void;
  onExpandAll?: () => void;
  onCollapseAll?: () => void;
  comments: PullRequestComment[];
  reviewThreadStates?: PullRequestReviewThreadState[];
  onReviewThreadResolvedChange?: (threadId: string, resolved: boolean) => void;
  onCommentAdded: (comment: PullRequestComment) => void;
  onCommentUpdated: (comment: PullRequestComment) => void;
  onCommentDeleted: (commentId: number) => void;
  onSuggestionApplied?: () => void;
  aiFindings?: PrAiFinding[];
  onFixAiFinding?: (finding: PrAiFinding) => void;
  onAskAiAboutFile?: (file: PullRequestFile) => void;
  onOpenFile?: (filename: string) => void;
}

export function PullRequestFilesViewer({
  vmUuid,
  repoPath,
  repoSlug,
  repoKey,
  pullNumber,
  headSha,
  files,
  commits = [],
  selectedCommitSha = null,
  loadingCommitFiles = false,
  onSelectCommitSha,
  expandedFiles,
  onToggleFile,
  onExpandAll,
  onCollapseAll,
  comments,
  reviewThreadStates = [],
  onReviewThreadResolvedChange,
  onCommentAdded,
  onCommentUpdated,
  onCommentDeleted,
  onSuggestionApplied,
  aiFindings = [],
  onFixAiFinding,
  onAskAiAboutFile,
  onOpenFile,
}: PullRequestFilesViewerProps) {
  const { t } = useTranslation("git");
  const [fileFilter, setFileFilter] = useState("");
  const [diffMode, setDiffMode] = useState<"unified" | "split">(() => {
    if (typeof window === "undefined") return "unified";
    return window.localStorage.getItem(DIFF_MODE_STORAGE_KEY) === "split" ? "split" : "unified";
  });
  const [showTree, setShowTree] = useState(true);
  const [treeMode, setTreeMode] = useState<"folders" | "risk">("folders");
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [hideResolved, setHideResolved] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [activeFilename, setActiveFilename] = useState<string | null>(files[0]?.filename ?? null);

  const canMutateGithub = Boolean(vmUuid && (repoPath || repoSlug));
  const storageKey = viewedStorageKey(repoKey, repoPath, pullNumber);
  const [viewedFiles, setViewedFiles] = useState<Record<string, boolean>>(() =>
    loadViewedFiles(storageKey),
  );

  useEffect(() => {
    setViewedFiles(loadViewedFiles(storageKey));
    setActiveInlineTarget(null);
    setReplyThreadKey(null);
    setEditingId(null);
    setConfirmDeleteId(null);
    setAppliedSuggestions({});
    setPostedFindingIds({});
    setFileFilter("");
    setCollapsedFolders({});
  }, [storageKey]);

  useEffect(() => {
    if (files.length > 0 && (!activeFilename || !files.some((f) => f.filename === activeFilename))) {
      setActiveFilename(files[0].filename);
    }
  }, [files, activeFilename]);

  const handleSetDiffMode = (mode: "unified" | "split") => {
    setDiffMode(mode);
    try {
      window.localStorage.setItem(DIFF_MODE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  };

  const [copiedFileDiff, setCopiedFileDiff] = useState<string | null>(null);
  const [activeInlineTarget, setActiveInlineTarget] = useState<{
    filename: string;
    anchorLine: number;
    hunkIndex: number;
    startLine: number;
    line: number;
    side: "LEFT" | "RIGHT";
    codeSnippet: string;
  } | null>(null);
  const [inlineDraft, setInlineDraft] = useState("");
  const [postingInline, setPostingInline] = useState(false);

  const [replyThreadKey, setReplyThreadKey] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState("");
  const [postingReply, setPostingReply] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const [resolvingThreadId, setResolvingThreadId] = useState<string | null>(null);
  const [applyingSuggestionKey, setApplyingSuggestionKey] = useState<string | null>(null);
  const [appliedSuggestions, setAppliedSuggestions] = useState<Record<string, boolean>>({});
  const [postingFindingId, setPostingFindingId] = useState<string | null>(null);
  const [postedFindingIds, setPostedFindingIds] = useState<Record<string, boolean>>({});

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) =>
        f.filename.toLowerCase().includes(q) ||
        (f.previous_filename && f.previous_filename.toLowerCase().includes(q)),
    );
  }, [files, fileFilter]);

  // Map GraphQL review thread resolved metadata by root_comment_id and fallback loc key
  const threadMetaByRootId = useMemo(() => {
    const map = new Map<number, PullRequestReviewThreadState>();
    for (const th of reviewThreadStates) {
      if (th.root_comment_id) map.set(th.root_comment_id, th);
    }
    return map;
  }, [reviewThreadStates]);

  const threadMetaByLocKey = useMemo(() => {
    const map = new Map<string, PullRequestReviewThreadState>();
    for (const th of reviewThreadStates) {
      if (th.path && th.line) {
        map.set(`${th.path}:${th.side}:${th.line}`, th);
      }
    }
    return map;
  }, [reviewThreadStates]);

  const getThreadMeta = useCallback(
    (thread: PrReviewThread): PullRequestReviewThreadState | undefined =>
      threadMetaByRootId.get(thread.root.id) ||
      threadMetaByLocKey.get(`${thread.path}:${thread.side}:${thread.line}`),
    [threadMetaByRootId, threadMetaByLocKey],
  );

  const reviewThreads = useMemo(() => groupReviewCommentThreads(comments), [comments]);

  const resolvedThreadCount = useMemo(
    () => reviewThreads.filter((th) => getThreadMeta(th)?.is_resolved).length,
    [reviewThreads, getThreadMeta],
  );

  const threadsByLineKey = useMemo(() => {
    const map: Record<string, PrReviewThread[]> = {};
    for (const thread of reviewThreads) {
      if (!thread.line) continue;
      if (hideResolved && getThreadMeta(thread)?.is_resolved) continue;
      const key = `${thread.path}:${thread.side}:${thread.line}`;
      if (!map[key]) map[key] = [];
      map[key].push(thread);
    }
    return map;
  }, [reviewThreads, hideResolved, getThreadMeta]);

  const aiFindingsByLineKey = useMemo(() => {
    const map: Record<string, PrAiFinding[]> = {};
    for (const f of aiFindings) {
      const key = `${f.path}:${f.line}`;
      if (!map[key]) map[key] = [];
      map[key].push(f);
    }
    return map;
  }, [aiFindings]);

  const aiFindingsCountByFile = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of aiFindings) {
      counts[f.path] = (counts[f.path] || 0) + 1;
    }
    return counts;
  }, [aiFindings]);

  const commentCountsByFile = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of comments) {
      if (c.type === "review_comment" && c.path) {
        counts[c.path] = (counts[c.path] || 0) + 1;
      }
    }
    return counts;
  }, [comments]);

  const fileTree = useMemo(
    () =>
      buildPrFileTree(filteredFiles, {
        viewedFiles,
        commentCounts: commentCountsByFile,
      }),
    [filteredFiles, viewedFiles, commentCountsByFile],
  );

  const riskGroupedFiles = useMemo(() => {
    const groups: Record<PrFileRiskGroup, PullRequestFile[]> = {
      high: [],
      core: [],
      ui: [],
      tests: [],
      config: [],
    };
    for (const f of filteredFiles) {
      const group = categorizePrFileRisk(f, aiFindingsCountByFile[f.filename] || 0);
      groups[group].push(f);
    }
    return groups;
  }, [filteredFiles, aiFindingsCountByFile]);

  const hunksByFile = useMemo(() => {
    const map = new Map<string, PrDiffHunk[]>();
    for (const file of files) {
      if (!file.patch) continue;
      const raw = parsePrPatchToHunks(file.patch);
      map.set(file.filename, hideWhitespace ? filterWhitespaceOnlyHunks(raw) : raw);
    }
    return map;
  }, [files, hideWhitespace]);

  const handleCopyFileDiff = (filename: string, patch: string) => {
    navigator.clipboard
      ?.writeText(patch)
      .then(() => {
        setCopiedFileDiff(filename);
        toaster.create({ title: t("pullRequests.diffCopied", { file: filename }), type: "success" });
        setTimeout(() => setCopiedFileDiff(null), 2000);
      })
      .catch(() => {
        toaster.create({ title: "Could not copy diff to clipboard", type: "error" });
      });
  };

  const toggleViewed = useCallback(
    (filename: string) => {
      const nextViewed = !viewedFiles[filename];
      const next = { ...viewedFiles, [filename]: nextViewed };
      setViewedFiles(next);
      saveViewedFiles(storageKey, next);
      if (nextViewed && expandedFiles[filename]) {
        onToggleFile(filename);
      }
    },
    [viewedFiles, storageKey, expandedFiles, onToggleFile],
  );

  const jumpToFile = useCallback(
    (filename: string) => {
      setActiveFilename(filename);
      if (!expandedFiles[filename]) {
        onToggleFile(filename);
      }
      window.requestAnimationFrame(() => {
        document
          .getElementById(`pr-file-${encodeURIComponent(filename)}`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    },
    [expandedFiles, onToggleFile],
  );

  // Keyboard shortcuts: j / k to move across files, v to toggle viewed on active file
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (filteredFiles.length === 0) return;
      const curIndex = activeFilename
        ? filteredFiles.findIndex((f) => f.filename === activeFilename)
        : -1;

      if (e.key === "j") {
        e.preventDefault();
        const nextIdx = curIndex < 0 ? 0 : Math.min(filteredFiles.length - 1, curIndex + 1);
        jumpToFile(filteredFiles[nextIdx].filename);
      } else if (e.key === "k") {
        e.preventDefault();
        const prevIdx = curIndex <= 0 ? 0 : curIndex - 1;
        jumpToFile(filteredFiles[prevIdx].filename);
      } else if (e.key === "v" && activeFilename) {
        e.preventDefault();
        toggleViewed(activeFilename);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredFiles, activeFilename, jumpToFile, toggleViewed]);

  const handleSelectLineForComment = (
    e: React.MouseEvent,
    filename: string,
    lineNum: number,
    side: "LEFT" | "RIGHT",
    codeLine: string,
    hunk: PrDiffHunk,
    hunkIndex: number,
  ) => {
    if (
      e.shiftKey &&
      activeInlineTarget &&
      activeInlineTarget.filename === filename &&
      activeInlineTarget.side === side &&
      activeInlineTarget.hunkIndex === hunkIndex
    ) {
      const sLine = Math.min(activeInlineTarget.anchorLine, lineNum);
      const eLine = Math.max(activeInlineTarget.anchorLine, lineNum);
      const snippet = collectRangeCode([hunk], side, sLine, eLine) || codeLine;
      setActiveInlineTarget({
        filename,
        anchorLine: activeInlineTarget.anchorLine,
        hunkIndex,
        startLine: sLine,
        line: eLine,
        side,
        codeSnippet: snippet,
      });
      return;
    }
    setActiveInlineTarget({
      filename,
      anchorLine: lineNum,
      hunkIndex,
      startLine: lineNum,
      line: lineNum,
      side,
      codeSnippet: codeLine,
    });
    setInlineDraft("");
  };

  const submitInlineComment = async () => {
    if (!canMutateGithub || !vmUuid || !activeInlineTarget || !inlineDraft.trim() || postingInline) return;
    setPostingInline(true);
    try {
      const isMulti = activeInlineTarget.startLine < activeInlineTarget.line;
      const res = await addPullRequestComment(vmUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        body: inlineDraft.trim(),
        file_path: activeInlineTarget.filename,
        line: activeInlineTarget.line,
        side: activeInlineTarget.side,
        ...(isMulti
          ? { start_line: activeInlineTarget.startLine, start_side: activeInlineTarget.side }
          : {}),
        commit_id: selectedCommitSha || headSha,
      });
      onCommentAdded(res.comment);
      setInlineDraft("");
      setActiveInlineTarget(null);
      toaster.create({ title: t("pullRequests.commentAddedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingInline(false);
    }
  };

  const submitThreadReply = async (thread: PrReviewThread) => {
    if (!canMutateGithub || !vmUuid || !replyDraft.trim() || postingReply) return;
    setPostingReply(true);
    try {
      const res = await addPullRequestComment(vmUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        body: replyDraft.trim(),
        in_reply_to: thread.root.id,
      });
      onCommentAdded(res.comment);
      setReplyDraft("");
      setReplyThreadKey(null);
      toaster.create({ title: t("pullRequests.commentAddedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingReply(false);
    }
  };

  const handleToggleResolve = async (threadMeta: PullRequestReviewThreadState) => {
    if (!canMutateGithub || !vmUuid || resolvingThreadId) return;
    setResolvingThreadId(threadMeta.id);
    const nextResolved = !threadMeta.is_resolved;
    try {
      const res = await setPullRequestReviewThreadResolved(vmUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        thread_id: threadMeta.id,
        resolved: nextResolved,
      });
      onReviewThreadResolvedChange?.(res.thread_id, res.is_resolved);
      toaster.create({
        title: res.is_resolved ? "Conversation resolved" : "Conversation unresolved",
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setResolvingThreadId(null);
    }
  };

  const handleApplySuggestion = async (
    commentId: number,
    sugIndex: number,
    filePath: string,
    line: number,
    suggestionCode: string,
    startLine?: number,
  ) => {
    if (!canMutateGithub || !vmUuid || applyingSuggestionKey) return;
    const key = `${commentId}:${sugIndex}`;
    setApplyingSuggestionKey(key);
    try {
      const res = await applyPullRequestSuggestion(vmUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        file_path: filePath,
        line,
        ...(typeof startLine === "number" && startLine > 0 ? { start_line: startLine } : {}),
        suggestion: suggestionCode,
        ...(headSha ? { expected_head_sha: headSha } : {}),
      });
      setAppliedSuggestions((prev) => ({ ...prev, [key]: true }));
      toaster.create({
        title: `Suggestion committed to ${res.branch}`,
        description: res.commit_sha ? `Commit ${res.commit_sha.slice(0, 7)}` : undefined,
        type: "success",
      });
      onSuggestionApplied?.();
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setApplyingSuggestionKey(null);
    }
  };

  const handlePostAiFindingToGithub = async (finding: PrAiFinding) => {
    if (!canMutateGithub || !vmUuid || postingFindingId) return;
    const fKey = `${pullNumber}:${finding.id}`;
    setPostingFindingId(fKey);
    try {
      const body = finding.suggestionCode
        ? `${finding.body}\n\n\`\`\`suggestion\n${finding.suggestionCode}\n\`\`\``
        : finding.body;
      const res = await addPullRequestComment(vmUuid, pullNumber, {
        path: repoPath || "",
        repo: repoSlug,
        body,
        file_path: finding.path,
        line: finding.line,
        side: "RIGHT",
        commit_id: selectedCommitSha || headSha,
      });
      onCommentAdded(res.comment);
      setPostedFindingIds((prev) => ({ ...prev, [fKey]: true }));
      toaster.create({
        title: `Posted AI finding to ${finding.path}:L${finding.line}`,
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingFindingId(null);
    }
  };

  const saveCommentEdit = async (c: PullRequestComment) => {
    if (!canMutateGithub || !vmUuid || !editDraft.trim() || savingEdit) return;
    setSavingEdit(true);
    try {
      const res = await updatePullRequestComment(vmUuid, pullNumber, c.id, {
        path: repoPath || "",
        repo: repoSlug,
        body: editDraft.trim(),
        type: c.type || "review_comment",
      });
      onCommentUpdated(res.comment);
      setEditingId(null);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSavingEdit(false);
    }
  };

  const removeComment = async (c: PullRequestComment) => {
    if (!canMutateGithub || !vmUuid || deletingId) return;
    setDeletingId(c.id);
    try {
      await deletePullRequestComment(vmUuid, pullNumber, c.id, {
        path: repoPath || "",
        repo: repoSlug,
        type: c.type || "review_comment",
      });
      onCommentDeleted(c.id);
      setConfirmDeleteId(null);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setDeletingId(null);
    }
  };

  const viewedCount = useMemo(
    () => files.filter((f) => Boolean(viewedFiles[f.filename])).length,
    [files, viewedFiles],
  );
  const viewedPct = files.length > 0 ? Math.round((viewedCount / files.length) * 100) : 0;

  const renderCommentBodyWithSuggestions = (
    c: PullRequestComment,
    thread: PrReviewThread,
    isOutdated: boolean,
  ) => {
    const parts = parseSuggestionBlocks(c.body);
    const canApply =
      canMutateGithub &&
      thread.side === "RIGHT" &&
      c.start_side !== "LEFT" &&
      !isOutdated &&
      !selectedCommitSha &&
      thread.line > 0;
    return (
      <div className="space-y-2.5">
        {parts.map((part, idx) => {
          if (part.kind === "markdown") {
            return <PrMarkdown key={idx} compact>{part.content}</PrMarkdown>;
          }
          const sugKey = `${c.id}:${part.index}`;
          const isApplied = Boolean(appliedSuggestions[sugKey]);
          const isApplying = applyingSuggestionKey === sugKey;
          return (
            <div key={idx} className="overflow-hidden rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04]">
              <div className="flex items-center justify-between gap-2 border-b border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1 text-[11px]">
                <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                  Suggested change
                </span>
                {canApply && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={isApplying}
                    disabled={isApplied || Boolean(applyingSuggestionKey)}
                    onClick={() =>
                      void handleApplySuggestion(
                        c.id,
                        part.index,
                        thread.path,
                        thread.line,
                        part.code,
                        c.start_line,
                      )
                    }
                    className="h-6 gap-1 border-emerald-500/40 bg-background px-2 text-[10px] font-medium text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
                  >
                    {isApplied ? <LuCheck className="h-3 w-3" /> : <LuCode className="h-3 w-3" />}
                    <span>{isApplied ? "Committed" : "Apply suggestion"}</span>
                  </Button>
                )}
              </div>
              <pre className="overflow-x-auto bg-background/70 px-3 py-2 font-mono text-[11px] leading-5 text-emerald-900 dark:bg-[#0d1117] dark:text-emerald-200">
                {part.code || "(remove line)"}
              </pre>
            </div>
          );
        })}
      </div>
    );
  };

  const renderCommentCard = (
    c: PullRequestComment,
    thread: PrReviewThread,
    isOutdated: boolean,
    isReply = false,
  ) => (
    <div
      key={c.id}
      className={cn(
        "rounded-xl border border-border bg-background p-3 text-xs",
        isReply && "ml-5 border-border/70 bg-muted/15",
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {c.author_avatar ? (
            <img src={c.author_avatar} alt={c.author} className="h-4 w-4 rounded-full" />
          ) : (
            <LuUser className="h-3.5 w-3.5 text-muted-foreground" />
          )}
          <span className="font-semibold text-foreground">@{c.author}</span>
          <span className="text-muted-foreground">·</span>
          <RepositoryTimestamp value={c.created_at} prefix="" />
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setEditingId(c.id);
              setEditDraft(c.body);
              setConfirmDeleteId(null);
            }}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t("issues.edit")}
          >
            <LuPencil className="h-3 w-3" />
          </button>
          {confirmDeleteId === c.id ? (
            <div className="flex items-center gap-1 rounded border border-destructive/30 bg-destructive/5 px-1.5 py-0.5 text-[10px]">
              <button
                type="button"
                disabled={deletingId === c.id}
                onClick={() => void removeComment(c)}
                className="font-semibold text-destructive hover:underline"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDeleteId(c.id)}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
              title={t("explorer.delete")}
            >
              <LuTrash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {editingId === c.id ? (
        <div className="space-y-2">
          <Textarea
            rows={3}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            className="text-xs"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditingId(null)} className="h-7 text-xs">
              {t("issues.cancel")}
            </Button>
            <Button
              size="sm"
              loading={savingEdit}
              onClick={() => void saveCommentEdit(c)}
              className="h-7 text-xs"
            >
              {t("issues.save")}
            </Button>
          </div>
        </div>
      ) : (
        renderCommentBodyWithSuggestions(c, thread, isOutdated)
      )}
    </div>
  );

  const renderAiFindingsForLine = (findings: PrAiFinding[]) => {
    if (findings.length === 0) return null;
    return (
      <div className="space-y-2 border-y border-indigo-500/25 bg-indigo-500/[0.04] px-4 py-3 font-sans text-foreground">
        {findings.map((finding) => {
          const sevCls =
            finding.severity === "critical"
              ? "border-rose-500/35 bg-rose-500/15 text-rose-700 dark:text-rose-300"
              : finding.severity === "warning"
                ? "border-amber-500/35 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                : "border-indigo-500/35 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300";
          const fKey = `${pullNumber}:${finding.id}`;
          const isPosted = Boolean(postedFindingIds[fKey]);
          return (
            <div
              key={finding.id}
              className="rounded-xl border border-indigo-500/30 bg-card p-3 text-xs shadow-xs"
            >
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="flex h-5 w-5 items-center justify-center rounded-md bg-gradient-to-br from-indigo-500 to-violet-600 text-white">
                    <LuSparkles className="h-3 w-3" />
                  </span>
                  <span className="font-semibold text-foreground">AI Review Finding</span>
                  <span className={cn("rounded-full border px-2 py-px text-[10px] font-semibold capitalize", sevCls)}>
                    {finding.severity}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  {onFixAiFinding && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => onFixAiFinding(finding)}
                      className="h-6 gap-1 border-indigo-500/35 bg-indigo-500/10 px-2 text-[11px] font-medium text-indigo-600 hover:bg-indigo-500/20 dark:text-indigo-300"
                    >
                      <LuWrench className="h-3 w-3" />
                      <span>Fix in branch</span>
                    </Button>
                  )}
                  {canMutateGithub && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      loading={postingFindingId === fKey}
                      disabled={isPosted || Boolean(postingFindingId)}
                      onClick={() => void handlePostAiFindingToGithub(finding)}
                      className="h-6 gap-1 px-2 text-[11px]"
                    >
                      {isPosted ? <LuCheck className="h-3 w-3 text-emerald-500" /> : <LuSend className="h-3 w-3" />}
                      <span>{isPosted ? "Posted" : "Post to GitHub"}</span>
                    </Button>
                  )}
                </div>
              </div>

              <PrMarkdown compact>{finding.body}</PrMarkdown>

              {finding.suggestionCode && (
                <pre className="mt-2 overflow-x-auto rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 font-mono text-[11px] leading-5 text-emerald-900 dark:text-emerald-200">
                  {finding.suggestionCode}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderThreadsForLine = (threads: PrReviewThread[], codeLine: string) => {
    if (threads.length === 0) return null;
    return (
      <div className="space-y-2.5 border-y border-border bg-card px-4 py-3 font-sans text-foreground">
        {threads.map((thread) => {
          const isReplying = replyThreadKey === thread.key;
          const meta = getThreadMeta(thread);
          const isResolved = Boolean(meta?.is_resolved);
          const isOutdated = Boolean(meta?.is_outdated);

          return (
            <div
              key={thread.key}
              className={cn(
                "space-y-2 rounded-xl transition-opacity",
                isResolved && "opacity-75",
              )}
            >
              {meta && (
                <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 font-medium",
                      isResolved
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-muted-foreground",
                    )}
                  >
                    <LuCheckCheck className="h-3.5 w-3.5" />
                    <span>{isResolved ? "Resolved conversation" : "Open conversation"}</span>
                  </span>
                  {canMutateGithub && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      loading={resolvingThreadId === meta.id}
                      onClick={() => void handleToggleResolve(meta)}
                      className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    >
                      <span>{isResolved ? "Unresolve" : "Resolve conversation"}</span>
                    </Button>
                  )}
                </div>
              )}

              {renderCommentCard(thread.root, thread, isOutdated, false)}
              {thread.replies.map((reply) => renderCommentCard(reply, thread, isOutdated, true))}

              {canMutateGithub && (
                <div className="ml-5">
                  {isReplying ? (
                    <div className="space-y-2 rounded-xl border border-indigo-500/30 bg-background p-2.5">
                      <Textarea
                        rows={2}
                        autoFocus
                        value={replyDraft}
                        onChange={(e) => setReplyDraft(e.target.value)}
                        placeholder="Reply to thread… (Ctrl/⌘+Enter)"
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            void submitThreadReply(thread);
                          }
                        }}
                        className="text-xs"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setReplyDraft((prev) =>
                              `${prev ? `${prev}\n` : ""}\`\`\`suggestion\n${codeLine}\n\`\`\``,
                            )
                          }
                          className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          <LuCode className="h-3 w-3" />
                          <span>± Suggest</span>
                        </Button>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={postingReply}
                            onClick={() => setReplyThreadKey(null)}
                            className="h-7 text-xs"
                          >
                            {t("issues.cancel")}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            loading={postingReply}
                            disabled={!replyDraft.trim()}
                            onClick={() => void submitThreadReply(thread)}
                            className="h-7 gap-1 text-xs"
                          >
                            <LuSend className="h-3 w-3" />
                            <span>Reply</span>
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setReplyThreadKey(thread.key);
                        setReplyDraft("");
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <LuReply className="h-3 w-3" />
                      <span>Reply</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const renderInlineComposer = () => {
    if (!activeInlineTarget) return null;
    const isMulti = activeInlineTarget.startLine < activeInlineTarget.line;
    return (
      <div className="border-y border-indigo-500/30 bg-card p-3 font-sans text-foreground">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground">
            <span>
              {isMulti
                ? `Commenting on ${activeInlineTarget.filename} · lines L${activeInlineTarget.startLine}–L${activeInlineTarget.line}`
                : t("pullRequests.inlineCommentOnLine", {
                    file: activeInlineTarget.filename,
                    line: activeInlineTarget.line,
                  })}
            </span>
            {!isMulti && (
              <span className="hidden text-[10px] opacity-70 sm:inline">
                (Shift+Click another line for multi-line)
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              setInlineDraft((prev) =>
                `${prev ? `${prev}\n` : ""}\`\`\`suggestion\n${activeInlineTarget.codeSnippet}\n\`\`\``,
              )
            }
            className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <LuCode className="h-3 w-3" />
            <span>± Suggest change</span>
          </Button>
        </div>
        <Textarea
          rows={3}
          autoFocus
          value={inlineDraft}
          onChange={(e) => setInlineDraft(e.target.value)}
          placeholder={t("pullRequests.inlineCommentPlaceholder")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submitInlineComment();
            }
          }}
          className="text-xs"
        />
        <div className="mt-2 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={postingInline}
            onClick={() => setActiveInlineTarget(null)}
            className="h-7 text-xs"
          >
            {t("issues.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            loading={postingInline}
            disabled={!inlineDraft.trim()}
            onClick={() => void submitInlineComment()}
            className="h-7 gap-1.5 text-xs"
          >
            <LuSend className="h-3 w-3" />
            {t("pullRequests.addInlineCommentBtn")}
          </Button>
        </div>
      </div>
    );
  };

  const renderFileSidebarRow = (file: PullRequestFile, displayName: string, paddingLeft: number) => {
    const isViewed = Boolean(viewedFiles[file.filename]);
    const isActive = activeFilename === file.filename;
    const badge = fileStatusLetter(file.status);
    const cCount = commentCountsByFile[file.filename] || 0;
    const fCount = aiFindingsCountByFile[file.filename] || 0;

    return (
      <button
        key={file.filename}
        type="button"
        onClick={() => jumpToFile(file.filename)}
        style={{ paddingLeft: `${paddingLeft}px` }}
        className={cn(
          "group flex w-full items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-[11px] transition-colors",
          isActive
            ? "bg-primary/10 font-semibold text-foreground"
            : "text-foreground/85 hover:bg-muted/60",
          isViewed && "opacity-65",
        )}
        title={file.filename}
      >
        <span className={cn("w-3 shrink-0 font-mono text-[10px] font-bold", badge.cls)}>
          {badge.letter}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono">{displayName}</span>
        {fCount > 0 && (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-500/15 px-1 text-[9px] font-semibold text-rose-600 dark:text-rose-300"
            title={`${fCount} AI review finding(s)`}
          >
            <LuSparkles className="h-2.5 w-2.5" />
            {fCount}
          </span>
        )}
        {cCount > 0 && (
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-indigo-500/15 px-1 text-[9px] font-semibold text-indigo-600 dark:text-indigo-300">
            <LuMessageSquare className="h-2.5 w-2.5" />
            {cCount}
          </span>
        )}
        {isViewed ? (
          <LuCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
        ) : (
          <span className="shrink-0 font-mono text-[10px]">
            {file.additions > 0 && (
              <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
            )}
            {file.deletions > 0 && (
              <span className="ml-0.5 text-rose-600 dark:text-rose-400">-{file.deletions}</span>
            )}
          </span>
        )}
      </button>
    );
  };

  const renderTreeNodes = (nodes: PrFileTreeNode[], depth = 0) =>
    nodes.map((node) => {
      if (node.type === "folder") {
        const isCollapsed = Boolean(collapsedFolders[node.path]);
        return (
          <div key={node.id}>
            <button
              type="button"
              onClick={() =>
                setCollapsedFolders((prev) => ({ ...prev, [node.path]: !prev[node.path] }))
              }
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              title={node.path}
            >
              {isCollapsed ? (
                <LuChevronRight className="h-3 w-3 shrink-0 opacity-70" />
              ) : (
                <LuChevronDown className="h-3 w-3 shrink-0 opacity-70" />
              )}
              {isCollapsed ? (
                <LuFolder className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
              ) : (
                <LuFolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500/80" />
              )}
              <span className="min-w-0 flex-1 truncate font-mono">{node.name}</span>
              <span className="shrink-0 text-[10px] opacity-60">{node.fileCount}</span>
            </button>
            {!isCollapsed && <div>{renderTreeNodes(node.children, depth + 1)}</div>}
          </div>
        );
      }

      return renderFileSidebarRow(node.file!, node.name, depth * 12 + 12);
    });

  const isLineInSelectedRange = (filename: string, side: "LEFT" | "RIGHT", lineNum: number | null) =>
    Boolean(
      lineNum &&
        activeInlineTarget &&
        activeInlineTarget.filename === filename &&
        activeInlineTarget.side === side &&
        lineNum >= activeInlineTarget.startLine &&
        lineNum <= activeInlineTarget.line,
    );

  const renderSplitCell = (
    file: PullRequestFile,
    cell: PrDiffLine | null,
    side: "LEFT" | "RIGHT",
    hunk: PrDiffHunk,
    hunkIdx: number,
    inlineSegments?: InlineDiffSegment[],
  ) => {
    if (!cell) {
      return (
        <div className="flex min-w-0 flex-1 items-stretch bg-muted/20 dark:bg-zinc-900/40">
          <span className="w-10 shrink-0 select-none border-r border-border/50 px-1.5 text-right text-[11px] text-muted-foreground/40" />
          <span className="w-5 shrink-0" />
          <span className="min-w-0 flex-1" />
        </div>
      );
    }

    const lineNum = side === "LEFT" ? cell.oldLine : cell.newLine;
    const isDel = cell.type === "del";
    const isAdd = cell.type === "add";
    const canComment = Boolean(canMutateGithub && lineNum);
    const inRange = isLineInSelectedRange(file.filename, side, lineNum);

    return (
      <div
        className={cn(
          "group/cell flex min-w-0 flex-1 items-stretch",
          isAdd && "bg-emerald-500/12 text-emerald-950 dark:bg-emerald-950/55 dark:text-emerald-200",
          isDel && "bg-rose-500/12 text-rose-950 dark:bg-rose-950/55 dark:text-rose-200",
          !isAdd && !isDel && "text-foreground/85 dark:text-zinc-300",
          inRange && "ring-1 ring-inset ring-indigo-500/50 bg-indigo-500/10",
        )}
      >
        <span className="w-10 shrink-0 select-none border-r border-border/40 px-1.5 text-right text-[11px] text-muted-foreground/60">
          {lineNum ?? ""}
        </span>
        <span className="flex w-5 shrink-0 items-center justify-center">
          {canComment && (
            <button
              type="button"
              onClick={(e) =>
                handleSelectLineForComment(e, file.filename, lineNum!, side, cell.content, hunk, hunkIdx)
              }
              title={`${t("pullRequests.addInlineCommentTitle", { line: lineNum })} (Shift+Click for range)`}
              className="hidden h-4 w-4 items-center justify-center rounded bg-indigo-600 text-white group-hover/cell:inline-flex"
            >
              <LuMessageSquarePlus className="h-2.5 w-2.5" />
            </button>
          )}
        </span>
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all px-1.5">
          {renderSyntaxDiffContent(
            cell.content,
            file.filename,
            inlineSegments,
            isAdd ? "add" : isDel ? "del" : "context",
          )}
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-3">
      {/* Studio Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/90 px-3 py-2 backdrop-blur-md">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {files.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowTree((v) => !v)}
              className="hidden h-8 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground lg:inline-flex"
              title={showTree ? "Hide file tree" : "Show file tree"}
            >
              {showTree ? (
                <LuPanelLeftClose className="h-3.5 w-3.5" />
              ) : (
                <LuPanelLeftOpen className="h-3.5 w-3.5" />
              )}
              <span>Files ({files.length})</span>
            </Button>
          )}

          {/* Commit-by-commit filter */}
          {commits.length > 1 && onSelectCommitSha && (
            <Select
              value={selectedCommitSha || "__all__"}
              onValueChange={(v) => onSelectCommitSha(v === "__all__" ? null : v)}
            >
              <SelectTrigger className="h-8 w-44 rounded-lg text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  {loadingCommitFiles ? (
                    <LuLoaderCircle className="h-3 w-3 shrink-0 animate-spin" />
                  ) : (
                    <LuGitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate">
                    <SelectValue />
                  </span>
                </div>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__" className="text-xs">
                  All {commits.length} commits
                </SelectItem>
                {commits.map((c) => (
                  <SelectItem key={c.sha} value={c.sha} className="text-xs">
                    <span className="font-mono text-[10px] text-muted-foreground">{c.short_sha}</span>{" "}
                    <span>{c.message.split("\n")[0].slice(0, 42)}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <div className="relative min-w-[160px] flex-1 sm:max-w-xs">
            <LuSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={fileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
              placeholder={t("pullRequests.filterFilesPlaceholder")}
              className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Hide whitespace */}
          <button
            type="button"
            onClick={() => setHideWhitespace((v) => !v)}
            className={cn(
              "inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors",
              hideWhitespace
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            )}
            title="Ignore whitespace-only line changes"
          >
            <LuEyeOff className="h-3 w-3" />
            <span className="hidden sm:inline">Whitespace</span>
          </button>

          {/* Hide resolved threads */}
          {resolvedThreadCount > 0 && (
            <button
              type="button"
              onClick={() => setHideResolved((v) => !v)}
              className={cn(
                "inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors",
                hideResolved
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
              title="Hide resolved inline review conversations"
            >
              <LuCheckCheck className="h-3 w-3" />
              <span className="hidden sm:inline">
                {hideResolved ? `Resolved hidden (${resolvedThreadCount})` : `Hide resolved (${resolvedThreadCount})`}
              </span>
            </button>
          )}

          {/* Unified / Split Toggle */}
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
            <button
              type="button"
              onClick={() => handleSetDiffMode("unified")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                diffMode === "unified"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LuRows2 className="h-3 w-3" />
              <span>Unified</span>
            </button>
            <button
              type="button"
              onClick={() => handleSetDiffMode("split")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                diffMode === "split"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <LuColumns2 className="h-3 w-3" />
              <span>Split</span>
            </button>
          </div>

          {onExpandAll && onCollapseAll && (
            <div className="hidden items-center gap-1 md:flex">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onExpandAll}
                className="h-7 px-2 text-[11px] text-muted-foreground"
              >
                {t("pullRequests.expandAll")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCollapseAll}
                className="h-7 px-2 text-[11px] text-muted-foreground"
              >
                {t("pullRequests.collapseAll")}
              </Button>
            </div>
          )}

          {/* Viewed progress */}
          <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            <span>{t("pullRequests.viewedProgress", { viewed: viewedCount, total: files.length })}</span>
            <div className="h-1.5 w-12 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{ width: `${viewedPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* AI Findings Banner if AI Review produced inline diff annotations */}
      {aiFindings.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/[0.06] px-3.5 py-2 text-xs">
          <div className="flex items-center gap-2">
            <LuShieldAlert className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
            <span className="font-medium text-foreground">
              {aiFindings.length} AI review {aiFindings.length === 1 ? "finding" : "findings"} mapped inline to changed lines
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {aiFindings.slice(0, 4).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => jumpToFile(f.path)}
                className="rounded-md border border-indigo-500/30 bg-background/80 px-2 py-0.5 font-mono text-[10px] text-indigo-700 hover:bg-indigo-500/10 dark:text-indigo-300"
              >
                {f.path.split("/").pop()}:L{f.line}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Split Studio Layout: Sticky Left Tree + Diff Cards */}
      <div
        className={cn(
          "grid grid-cols-1 gap-4",
          showTree && files.length > 1 && "lg:grid-cols-[264px_minmax(0,1fr)]",
        )}
      >
        {showTree && files.length > 1 && (
          <aside className="hidden lg:block">
            <div className="sticky top-16 max-h-[calc(100vh-7rem)] overflow-y-auto rounded-xl border border-border bg-card p-2">
              <div className="mb-2 flex items-center justify-between gap-1 px-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Files ({filteredFiles.length})
                </span>
                <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                  <button
                    type="button"
                    onClick={() => setTreeMode("folders")}
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
                      treeMode === "folders"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Folders
                  </button>
                  <button
                    type="button"
                    onClick={() => setTreeMode("risk")}
                    className={cn(
                      "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
                      treeMode === "risk"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    title="Group files by review priority & risk"
                  >
                    <LuLayers className="h-2.5 w-2.5" />
                    Risk
                  </button>
                </div>
              </div>

              {treeMode === "folders" ? (
                <div className="space-y-0.5">{renderTreeNodes(fileTree)}</div>
              ) : (
                <div className="space-y-2.5">
                  {RISK_GROUP_ORDER.map((group) => {
                    const groupFiles = riskGroupedFiles[group];
                    if (groupFiles.length === 0) return null;
                    const meta = RISK_GROUP_META[group];
                    return (
                      <div key={group} className="space-y-0.5">
                        <div className="flex items-center gap-1.5 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                          <span className={cn("h-1.5 w-1.5 rounded-full", meta.dotCls)} />
                          <span className="truncate">{meta.label}</span>
                          <span className="ml-auto opacity-70">{groupFiles.length}</span>
                        </div>
                        {groupFiles.map((f) =>
                          renderFileSidebarRow(f, f.filename.split("/").pop() || f.filename, 10),
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>
        )}

        <div className="min-w-0 space-y-4">
          {filteredFiles.map((file) => {
            const isExpanded = expandedFiles[file.filename] ?? false;
            const isViewed = Boolean(viewedFiles[file.filename]);
            const isActive = activeFilename === file.filename;
            const fileAiFindingsCount = aiFindingsCountByFile[file.filename] || 0;
            const statusColor =
              file.status === "added"
                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                : file.status === "removed"
                  ? "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20"
                  : file.status === "renamed"
                    ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
                    : "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20";
            const fileStatusLabel =
              file.status === "added"
                ? t("pullRequests.fileStatus.added")
                : file.status === "modified"
                  ? t("pullRequests.fileStatus.modified")
                  : file.status === "removed"
                    ? t("pullRequests.fileStatus.removed")
                    : file.status === "renamed"
                      ? t("pullRequests.fileStatus.renamed")
                      : file.status === "copied"
                        ? t("pullRequests.fileStatus.copied")
                        : file.status === "changed"
                          ? t("pullRequests.fileStatus.changed")
                          : file.status;

            const hunks = isExpanded ? hunksByFile.get(file.filename) || [] : [];

            return (
              <div
                key={file.filename}
                id={`pr-file-${encodeURIComponent(file.filename)}`}
                onClick={() => setActiveFilename(file.filename)}
                className={cn(
                  "scroll-mt-16 overflow-hidden rounded-xl border bg-card transition-colors",
                  isActive ? "border-primary/40 shadow-xs" : "border-border",
                )}
              >
                {/* Sticky File Header */}
                <div className="sticky top-14 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3.5 py-2 backdrop-blur-md">
                  <button
                    type="button"
                    onClick={() => onToggleFile(file.filename)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left transition-colors hover:text-primary"
                  >
                    {isExpanded ? (
                      <LuChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <LuChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <span
                      className={cn(
                        "rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase",
                        statusColor,
                      )}
                    >
                      {fileStatusLabel}
                    </span>
                    <span className="truncate font-mono text-xs font-semibold text-foreground" title={file.filename}>
                      {file.filename}
                    </span>
                    {fileAiFindingsCount > 0 && (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-500/15 px-1.5 py-px text-[10px] font-semibold text-rose-600 dark:text-rose-300">
                        <LuCircleAlert className="h-3 w-3" />
                        {fileAiFindingsCount} AI
                      </span>
                    )}
                    {file.previous_filename && (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {t("pullRequests.renamedFrom", { name: file.previous_filename })}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-xs">
                      <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>{" "}
                      <span className="text-rose-600 dark:text-rose-400">−{file.deletions}</span>
                    </span>

                    {onAskAiAboutFile && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAskAiAboutFile(file);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-600 transition-colors hover:bg-indigo-500/20 dark:text-indigo-300"
                        title={`Ask AI about ${file.filename}`}
                      >
                        <LuSparkles className="h-3 w-3" />
                        <span className="hidden sm:inline">Ask AI</span>
                      </button>
                    )}

                    {onOpenFile && file.status !== "removed" && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenFile(file.filename);
                        }}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title="Open file in workspace editor"
                      >
                        <LuFileCode className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <label
                      onClick={(e) => e.stopPropagation()}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                        isViewed
                          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : "border-border bg-background/80 text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={isViewed}
                        onChange={() => toggleViewed(file.filename)}
                        className="h-3 w-3 rounded accent-emerald-600"
                      />
                      <span>{t("pullRequests.viewedLabel")}</span>
                    </label>

                    {file.patch && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCopyFileDiff(file.filename, file.patch!);
                        }}
                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                        title={t("pullRequests.copyFileDiffTitle")}
                      >
                        {copiedFileDiff === file.filename ? (
                          <LuCheck className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <LuCopy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Diff Content */}
                {isExpanded && (
                  <div className="overflow-x-auto bg-background font-mono text-[12px] leading-5 dark:bg-[#0d1117]">
                    {file.patch ? (
                      diffMode === "unified" ? (
                        <div className="min-w-full py-1">
                          {hunks.flatMap((hunk, hunkIdx) =>
                            buildPrUnifiedRows(hunk).map((uRow, rowIdx) => {
                              const row = uRow.line;
                              let lineCls = "text-foreground/85 dark:text-zinc-300";
                              if (row.type === "add") {
                                lineCls =
                                  "bg-emerald-500/12 text-emerald-950 dark:bg-emerald-950/55 dark:text-emerald-200";
                              } else if (row.type === "del") {
                                lineCls =
                                  "bg-rose-500/12 text-rose-950 dark:bg-rose-950/55 dark:text-rose-200";
                              } else if (row.type === "hunk") {
                                lineCls =
                                  "bg-sky-500/10 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300 font-semibold";
                              } else if (row.type === "meta") {
                                lineCls = "text-muted-foreground/60";
                              }

                              const commentSide: "LEFT" | "RIGHT" =
                                row.type === "del" ? "LEFT" : "RIGHT";
                              const targetLine =
                                commentSide === "LEFT" ? row.oldLine : row.newLine;
                              const canComment = Boolean(
                                canMutateGithub &&
                                  targetLine &&
                                  (row.type === "add" ||
                                    row.type === "del" ||
                                    row.type === "context"),
                              );
                              const lineThreads =
                                row.type === "context"
                                  ? [
                                      ...(row.oldLine
                                        ? threadsByLineKey[`${file.filename}:LEFT:${row.oldLine}`] || []
                                        : []),
                                      ...(row.newLine
                                        ? threadsByLineKey[`${file.filename}:RIGHT:${row.newLine}`] || []
                                        : []),
                                    ]
                                  : targetLine
                                    ? threadsByLineKey[`${file.filename}:${commentSide}:${targetLine}`] || []
                                    : [];
                              const lineAiFindings =
                                row.newLine && row.type !== "del"
                                  ? aiFindingsByLineKey[`${file.filename}:${row.newLine}`] || []
                                  : [];
                              const isComposerOpen =
                                activeInlineTarget &&
                                activeInlineTarget.filename === file.filename &&
                                activeInlineTarget.line === targetLine &&
                                activeInlineTarget.side === commentSide;
                              const inRange = isLineInSelectedRange(
                                file.filename,
                                commentSide,
                                targetLine,
                              );

                              const prefixChar =
                                row.type === "add"
                                  ? "+"
                                  : row.type === "del"
                                    ? "-"
                                    : row.type === "context"
                                      ? " "
                                      : "";

                              return (
                                <div key={`${hunkIdx}-${rowIdx}`}>
                                  <div
                                    className={cn(
                                      "group flex items-stretch px-2 hover:brightness-95 dark:hover:brightness-110",
                                      lineCls,
                                      inRange && "bg-indigo-500/15 ring-1 ring-inset ring-indigo-500/40",
                                    )}
                                  >
                                    <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] text-muted-foreground/55">
                                      {row.oldLine ?? ""}
                                    </span>
                                    <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] text-muted-foreground/55">
                                      {row.newLine ?? ""}
                                    </span>
                                    <span className="flex w-6 shrink-0 items-center justify-center">
                                      {canComment && (
                                        <button
                                          type="button"
                                          onClick={(e) =>
                                            handleSelectLineForComment(
                                              e,
                                              file.filename,
                                              targetLine!,
                                              commentSide,
                                              row.content,
                                              hunk,
                                              hunkIdx,
                                            )
                                          }
                                          title={`${t("pullRequests.addInlineCommentTitle", { line: targetLine })} (Shift+Click for range)`}
                                          className="hidden h-4 w-4 items-center justify-center rounded bg-indigo-600 text-white group-hover:inline-flex"
                                        >
                                          <LuMessageSquarePlus className="h-3 w-3" />
                                        </button>
                                      )}
                                    </span>
                                    <span className="w-3 shrink-0 select-none opacity-65">
                                      {prefixChar}
                                    </span>
                                    <span className="whitespace-pre pl-0.5">
                                      {row.type === "hunk" || row.type === "meta"
                                        ? row.raw || " "
                                        : renderSyntaxDiffContent(
                                            row.content,
                                            file.filename,
                                            uRow.inlineSegments,
                                            row.type === "add"
                                              ? "add"
                                              : row.type === "del"
                                                ? "del"
                                                : "context",
                                          )}
                                    </span>
                                  </div>

                                  {renderAiFindingsForLine(lineAiFindings)}
                                  {renderThreadsForLine(lineThreads, row.content)}
                                  {isComposerOpen && renderInlineComposer()}
                                </div>
                              );
                            }),
                          )}
                        </div>
                      ) : (
                        /* Split (Side-by-Side) View */
                        <div className="min-w-[720px] py-1">
                          {hunks.flatMap((hunk, hunkIdx) =>
                            buildPrSplitRows(hunk).map((sRow, rowIdx) => {
                              if (sRow.kind === "hunk") {
                                return (
                                  <div
                                    key={`s-${hunkIdx}-${rowIdx}`}
                                    className="bg-sky-500/10 px-3 py-0.5 font-semibold text-sky-700 dark:bg-sky-950/40 dark:text-sky-300"
                                  >
                                    {sRow.header}
                                  </div>
                                );
                              }
                              if (sRow.kind === "meta") {
                                return (
                                  <div
                                    key={`s-${hunkIdx}-${rowIdx}`}
                                    className="px-3 text-muted-foreground/60"
                                  >
                                    {sRow.meta}
                                  </div>
                                );
                              }

                              const leftKey = sRow.left?.oldLine
                                ? `${file.filename}:LEFT:${sRow.left.oldLine}`
                                : "";
                              const rightKey = sRow.right?.newLine
                                ? `${file.filename}:RIGHT:${sRow.right.newLine}`
                                : "";
                              const combinedThreads = [
                                ...(leftKey ? threadsByLineKey[leftKey] || [] : []),
                                ...(rightKey ? threadsByLineKey[rightKey] || [] : []),
                              ];
                              const lineAiFindings = sRow.right?.newLine
                                ? aiFindingsByLineKey[`${file.filename}:${sRow.right.newLine}`] || []
                                : [];

                              const isComposerOpen =
                                activeInlineTarget &&
                                activeInlineTarget.filename === file.filename &&
                                ((activeInlineTarget.side === "LEFT" &&
                                  sRow.left?.oldLine === activeInlineTarget.line) ||
                                  (activeInlineTarget.side === "RIGHT" &&
                                    sRow.right?.newLine === activeInlineTarget.line));

                              return (
                                <div key={`s-${hunkIdx}-${rowIdx}`}>
                                  <div className="flex divide-x divide-border/50">
                                    {renderSplitCell(file, sRow.left, "LEFT", hunk, hunkIdx, sRow.leftInline)}
                                    {renderSplitCell(file, sRow.right, "RIGHT", hunk, hunkIdx, sRow.rightInline)}
                                  </div>

                                  {renderAiFindingsForLine(lineAiFindings)}
                                  {renderThreadsForLine(
                                    combinedThreads,
                                    sRow.right?.content ?? sRow.left?.content ?? "",
                                  )}
                                  {isComposerOpen && renderInlineComposer()}
                                </div>
                              );
                            }),
                          )}
                        </div>
                      )
                    ) : (
                      <p className="p-3 text-xs italic text-muted-foreground">
                        {t("pullRequests.binaryOrNoChanges")}
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
