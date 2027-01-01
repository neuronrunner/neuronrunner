"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  LuArrowLeft,
  LuCheck,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleDot,
  LuCircleX,
  LuCopy,
  LuEllipsis,
  LuExternalLink,
  LuEye,
  LuFileCode,
  LuGitBranch,
  LuGitCommitHorizontal,
  LuGitFork,
  LuLoaderCircle,
  LuMessageSquare,
  LuPencil,
  LuRefreshCw,
  LuSend,
  LuSparkles,
  LuTrash2,
  LuUser,
} from "react-icons/lu";
import { PrMarkdown } from "@/components/git/pr-markdown";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import {
  BranchComparison,
  PullStatus,
  RepositoryLoading,
  RepositoryTimestamp,
  UserAvatar,
  mergeReadiness,
  type MergeReadiness,
} from "@/components/git/repository-ui";
import { AIAgentLaunchDialog, type AIAgentLaunchChoice } from "@/components/git/ai-agent-launch-dialog";
import { AIAgentStatusBar } from "@/components/git/ai-agent-status-bar";
import { PrAiThread } from "@/components/git/pr-ai-thread";
import { PullRequestFilesViewer } from "@/components/git/pr-diff-viewer";
import {
  PullRequestMergeSection,
  PullRequestReviewComposer,
} from "@/components/git/pr-merge-and-review-controls";
import {
  PullRequestChecksPanel,
  PullRequestSidebar,
} from "@/components/git/pr-sidebar-and-checks";
import {
  extractAiReviewFindings,
  groupReviewCommentThreads,
  type PrAiFinding,
  type PrReviewThread,
} from "@/lib/pr-diff-utils";
import {
  LOCAL_REPOSITORY_UUID,
  addPullRequestComment,
  createProjectWorktree,
  deletePullRequestComment,
  getPullRequestCommitFiles,
  listPullRequestReviewThreads,
  listPullRequestReviews,
  repositoryError,
  repositoryMutation,
  repositoryRequest,
  updatePullRequest,
  updatePullRequestComment,
  type PullRequest,
  type PullRequestCheck,
  type PullRequestChecksResponse,
  type PullRequestComment,
  type PullRequestCommentsResponse,
  type PullRequestCommit,
  type PullRequestCommitsResponse,
  type PullRequestDetailData,
  type PullRequestDetailResponse,
  type PullRequestFile,
  type PullRequestFilesResponse,
  type PullRequestReview,
  type PullRequestReviewThreadState,
  type RepositoryStatus,
} from "@/lib/repository-api";
import { getActiveLocalAgentTarget } from "@/lib/request-stream";
import { getWorktreeProjectKey, useChatBranchStore } from "@/stores/chat-branch";
import useGitAISessionsStore, {
  buildGitAISessionKey,
  isGitAISessionActiveStatus,
  launchGitAISession,
  sendGitAISessionFollowUp,
  type AIStudioMode,
} from "@/stores/git-ai-sessions";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import { cn } from "@/lib/utils";

const MERGE_STATE_LABELS = {
  clean: "pullRequests.mergeState.clean",
  conflicts: "pullRequests.mergeState.conflicts",
  blocked: "pullRequests.mergeState.blocked",
  unstable: "pullRequests.mergeState.unstable",
  behind: "pullRequests.mergeState.behind",
  draft: "pullRequests.mergeState.draft",
  unknown: "pullRequests.mergeState.unknown",
} as const satisfies Record<MergeReadiness, string>;

type TimelineItem =
  | { kind: "review"; sortAt: string; review: PullRequestReview }
  | { kind: "comment"; sortAt: string; comment: PullRequestComment }
  | { kind: "thread"; sortAt: string; thread: PrReviewThread };

export interface PullRequestDetailViewProps {
  pull: PullRequest;
  /** Cloud workspace/sandbox UUID for GitHub API & AI chat endpoints (never "__local__"). */
  apiUuid?: string;
  /** Local/Docker ("__local__") or Cloud VM UUID for git checkout, worktree, and file open. */
  gitUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  repoKey: string;
  repoName: string;
  onBack: () => void;
  onListRefresh: () => void;
  onActiveTabChange?: (tab: "overview" | "files" | "commits" | "checks") => void;
}

export function PullRequestDetailView({
  pull,
  apiUuid,
  gitUuid,
  repoPath,
  repoSlug,
  repoKey,
  repoName,
  onBack,
  onListRefresh,
  onActiveTabChange,
}: PullRequestDetailViewProps) {
  const { t } = useTranslation("git");
  const effectiveGitUuid = gitUuid || apiUuid;
  const isLocalRepo = effectiveGitUuid === LOCAL_REPOSITORY_UUID;
  const canMutateGithub = Boolean(apiUuid && (repoPath || repoSlug));
  const promptRepoRef =
    !isLocalRepo && repoPath ? `in \`${repoPath}\` (${repoName})` : `for repository \`${repoName}\``;
  const [activeTab, setActiveTabState] = useState<"overview" | "files" | "commits" | "checks">("overview");
  const setActiveTab = useCallback(
    (tab: "overview" | "files" | "commits" | "checks") => {
      setActiveTabState(tab);
      onActiveTabChange?.(tab);
    },
    [onActiveTabChange],
  );

  const [checkingOut, setCheckingOut] = useState(false);
  const [openingWorktree, setOpeningWorktree] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const mergeSectionRef = useRef<HTMLDivElement>(null);

  const [reviewComposerOpen, setReviewComposerOpen] = useState(false);
  const [detailRefreshTick, setDetailRefreshTick] = useState(0);

  const sessionKey = buildGitAISessionKey("pr", repoKey || repoPath || "", pull.number);
  const aiSession = useGitAISessionsStore((state) => state.sessions[sessionKey]);
  const [launch, setLaunch] = useState<{
    mode: AIStudioMode;
    prompt: string;
    displayPrompt: string;
  } | null>(null);
  const isGeneratingAi = isGitAISessionActiveStatus(aiSession?.status);

  // Detailed info & inline edit
  const [detail, setDetail] = useState<PullRequestDetailData | null>(null);
  const [editingPr, setEditingPr] = useState(false);
  const [draftPrTitle, setDraftPrTitle] = useState("");
  const [draftPrBody, setDraftPrBody] = useState("");
  const [previewPrBody, setPreviewPrBody] = useState(false);
  const [savingPr, setSavingPr] = useState(false);

  // Files & Commit-by-commit diff filter
  const [files, setFiles] = useState<PullRequestFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const [selectedCommitSha, setSelectedCommitSha] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<PullRequestFile[] | null>(null);
  const [loadingCommitFiles, setLoadingCommitFiles] = useState(false);

  // Commits
  const [commits, setCommits] = useState<PullRequestCommit[]>([]);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [commitsError, setCommitsError] = useState<string | null>(null);

  // Comments, Reviews & GraphQL Review Thread resolved state
  const [comments, setComments] = useState<PullRequestComment[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [reviews, setReviews] = useState<PullRequestReview[]>([]);
  const [reviewThreadStates, setReviewThreadStates] = useState<PullRequestReviewThreadState[]>([]);
  const [newCommentBody, setNewCommentBody] = useState("");
  const [newCommentPreview, setNewCommentPreview] = useState(false);
  const [postingComment, setPostingComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState("");
  const [savingCommentEdit, setSavingCommentEdit] = useState(false);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<number | null>(null);
  const [deletingCommentId, setDeletingCommentId] = useState<number | null>(null);

  // Checks
  const [checks, setChecks] = useState<PullRequestCheck[]>([]);
  const [loadingChecks, setLoadingChecks] = useState(false);
  const [checksError, setChecksError] = useState<string | null>(null);
  const [checksHeadSha, setChecksHeadSha] = useState<string | null>(null);

  // Copy states
  const [copiedBranch, setCopiedBranch] = useState(false);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);

  // Close overflow menu on outside click
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [moreMenuOpen]);

  // Reset all PR-scoped detail state cleanly when switching PRs or repositories
  useEffect(() => {
    setDetail(null);
    setFiles([]);
    setExpandedFiles({});
    setSelectedCommitSha(null);
    setCommitFiles(null);
    setCommits([]);
    setComments([]);
    setReviews([]);
    setReviewThreadStates([]);
    setChecks([]);
    setChecksHeadSha(null);
    setFilesError(null);
    setCommitsError(null);
    setCommentsError(null);
    setChecksError(null);
    setEditingPr(false);
    setReviewComposerOpen(false);
    setEditingCommentId(null);
    setConfirmDeleteCommentId(null);
    setNewCommentBody("");
    setActiveTab("overview");
  }, [pull.number, repoPath, repoSlug, setActiveTab]);

  const refreshAllDetail = useCallback(() => {
    setDetailRefreshTick((v) => v + 1);
    onListRefresh();
  }, [onListRefresh]);

  const githubParams = useMemo(() => {
    const params: Record<string, string | number> = {};
    if (repoPath) params.path = repoPath;
    if (repoSlug) params.repo = repoSlug;
    return params;
  }, [repoPath, repoSlug]);

  // Fetch PR detail
  useEffect(() => {
    if (!apiUuid || (!repoPath && !repoSlug) || !pull.number) return;
    const controller = new AbortController();
    repositoryRequest<PullRequestDetailResponse>(
      apiUuid,
      `github/pull-requests/${pull.number}`,
      githubParams,
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted && res.pull_request) {
          setDetail(res.pull_request);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [apiUuid, repoPath, repoSlug, githubParams, pull.number, detailRefreshTick]);

  // Fetch files
  useEffect(() => {
    if (!apiUuid || (!repoPath && !repoSlug) || !pull.number) return;
    const controller = new AbortController();
    setLoadingFiles(true);
    setFilesError(null);
    repositoryRequest<PullRequestFilesResponse>(
      apiUuid,
      `github/pull-requests/${pull.number}/files`,
      githubParams,
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) {
          const loaded = res.files || [];
          setFiles(loaded);
          const initialExpanded: Record<string, boolean> = {};
          loaded.forEach((f, idx) => {
            initialExpanded[f.filename] = idx < 15;
          });
          setExpandedFiles(initialExpanded);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setFilesError(repositoryError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingFiles(false);
      });
    return () => controller.abort();
  }, [apiUuid, repoPath, repoSlug, githubParams, pull.number, detailRefreshTick]);

  // Fetch commits
  useEffect(() => {
    if (!apiUuid || (!repoPath && !repoSlug) || !pull.number) return;
    const controller = new AbortController();
    setLoadingCommits(true);
    setCommitsError(null);
    repositoryRequest<PullRequestCommitsResponse>(
      apiUuid,
      `github/pull-requests/${pull.number}/commits`,
      githubParams,
      controller.signal,
    )
      .then((res) => {
        if (!controller.signal.aborted) setCommits(res.commits || []);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setCommitsError(repositoryError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCommits(false);
      });
    return () => controller.abort();
  }, [apiUuid, repoPath, repoSlug, githubParams, pull.number, detailRefreshTick]);

  // Fetch comments, reviews & GraphQL review thread resolved states
  useEffect(() => {
    if (!apiUuid || (!repoPath && !repoSlug) || !pull.number) return;
    const controller = new AbortController();
    setLoadingComments(true);
    setCommentsError(null);
    Promise.all([
      repositoryRequest<PullRequestCommentsResponse>(
        apiUuid,
        `github/pull-requests/${pull.number}/comments`,
        githubParams,
        controller.signal,
      ),
      listPullRequestReviews(apiUuid, pull.number, repoPath || "", controller.signal, repoSlug).catch(
        () => ({ reviews: [] as PullRequestReview[] }),
      ),
      listPullRequestReviewThreads(apiUuid, pull.number, repoPath || "", controller.signal, repoSlug).catch(
        () => ({ threads: [] as PullRequestReviewThreadState[] }),
      ),
    ])
      .then(([commentsRes, reviewsRes, threadsRes]) => {
        if (!controller.signal.aborted) {
          setComments(commentsRes.comments || []);
          setReviews(reviewsRes.reviews || []);
          setReviewThreadStates(threadsRes.threads || []);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setCommentsError(repositoryError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingComments(false);
      });
    return () => controller.abort();
  }, [apiUuid, repoPath, repoSlug, githubParams, pull.number, detailRefreshTick]);

  // Fetch single-commit diff when user filters Files Changed by a specific commit
  useEffect(() => {
    if (!selectedCommitSha) {
      setCommitFiles(null);
      setLoadingCommitFiles(false);
      return;
    }
    if (!apiUuid || (!repoPath && !repoSlug)) return;
    const controller = new AbortController();
    setLoadingCommitFiles(true);
    getPullRequestCommitFiles(apiUuid, pull.number, selectedCommitSha, repoPath || "", controller.signal, repoSlug)
      .then((res) => {
        if (!controller.signal.aborted) {
          const loaded = res.files || [];
          setCommitFiles(loaded);
          const nextExp: Record<string, boolean> = {};
          loaded.forEach((f, idx) => {
            nextExp[f.filename] = idx < 15;
          });
          setExpandedFiles(nextExp);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          toaster.create({ title: repositoryError(err), type: "error" });
          setSelectedCommitSha(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCommitFiles(false);
      });
    return () => controller.abort();
  }, [selectedCommitSha, apiUuid, pull.number, repoPath, repoSlug]);

  // Fetch checks
  const reloadChecks = useCallback(
    (signal?: AbortSignal) => {
      if (!apiUuid || (!repoPath && !repoSlug) || !pull.number) return;
      setLoadingChecks(true);
      setChecksError(null);
      repositoryRequest<PullRequestChecksResponse>(
        apiUuid,
        `github/pull-requests/${pull.number}/checks`,
        githubParams,
        signal,
      )
        .then((res) => {
          if (!signal?.aborted) {
            setChecks(res.checks || []);
            setChecksHeadSha(res.head_sha || null);
          }
        })
        .catch((err) => {
          if (!signal?.aborted) setChecksError(repositoryError(err));
        })
        .finally(() => {
          if (!signal?.aborted) setLoadingChecks(false);
        });
    },
    [apiUuid, repoPath, repoSlug, githubParams, pull.number],
  );

  useEffect(() => {
    const controller = new AbortController();
    reloadChecks(controller.signal);
    return () => controller.abort();
  }, [reloadChecks, detailRefreshTick]);

  const currentPull: PullRequestDetailData = detail || pull;
  const effectiveHeadSha = checksHeadSha || detail?.head_sha || undefined;

  const jumpToAiThread = useCallback(() => {
    setActiveTab("overview");
    window.setTimeout(() => {
      document.getElementById("pr-ai-thread")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  }, [setActiveTab]);

  const jumpToMerge = useCallback(() => {
    setActiveTab("overview");
    window.setTimeout(() => {
      mergeSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
  }, [setActiveTab]);

  const startEditPr = () => {
    setDraftPrTitle(currentPull.title || "");
    setDraftPrBody(currentPull.body || "");
    setPreviewPrBody(false);
    setEditingPr(true);
    setMoreMenuOpen(false);
  };

  const savePrEdit = async () => {
    if (!canMutateGithub || !apiUuid || !draftPrTitle.trim() || savingPr) return;
    setSavingPr(true);
    try {
      const res = await updatePullRequest(apiUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        title: draftPrTitle.trim(),
        body: draftPrBody,
      });
      if (res.pull_request) setDetail(res.pull_request);
      setEditingPr(false);
      onListRefresh();
      toaster.create({ title: t("pullRequests.updatedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSavingPr(false);
    }
  };

  const handlePostComment = async () => {
    if (!canMutateGithub || !apiUuid || !newCommentBody.trim() || postingComment) return;
    setPostingComment(true);
    try {
      const res = await addPullRequestComment(apiUuid, pull.number, {
        path: repoPath || "",
        repo: repoSlug,
        body: newCommentBody.trim(),
      });
      setComments((prev) => [...prev, res.comment]);
      setNewCommentBody("");
      setNewCommentPreview(false);
      toaster.create({ title: t("pullRequests.commentAddedToast"), type: "success" });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setPostingComment(false);
    }
  };

  const handleSaveCommentEdit = async (c: PullRequestComment) => {
    if (!canMutateGithub || !apiUuid || !editingCommentBody.trim() || savingCommentEdit) return;
    setSavingCommentEdit(true);
    try {
      const res = await updatePullRequestComment(apiUuid, pull.number, c.id, {
        path: repoPath || "",
        repo: repoSlug,
        body: editingCommentBody.trim(),
        type: c.type || "issue_comment",
      });
      setComments((prev) => prev.map((item) => (item.id === c.id ? { ...item, ...res.comment } : item)));
      setEditingCommentId(null);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSavingCommentEdit(false);
    }
  };

  const handleDeleteComment = async (c: PullRequestComment) => {
    if (!canMutateGithub || !apiUuid || deletingCommentId) return;
    setDeletingCommentId(c.id);
    try {
      await deletePullRequestComment(apiUuid, pull.number, c.id, {
        path: repoPath || "",
        repo: repoSlug,
        type: c.type || "issue_comment",
      });
      setComments((prev) => prev.filter((item) => item.id !== c.id));
      setConfirmDeleteCommentId(null);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setDeletingCommentId(null);
    }
  };

  const handleCopyBranch = () => {
    navigator.clipboard
      ?.writeText(currentPull.head)
      .then(() => {
        setCopiedBranch(true);
        toaster.create({ title: t("pullRequests.copiedBranch", { branch: currentPull.head }), type: "success" });
        setTimeout(() => setCopiedBranch(false), 2000);
      })
      .catch(() => {
        toaster.create({ title: "Could not copy branch name", type: "error" });
      });
  };

  const handleCheckoutBranch = async () => {
    setMoreMenuOpen(false);
    if (!effectiveGitUuid || !repoPath) {
      const cmd = `git fetch origin pull/${currentPull.number}/head:${currentPull.head} && git checkout ${currentPull.head}`;
      navigator.clipboard?.writeText(cmd).catch(() => {});
      toaster.create({ title: t("pullRequests.checkoutFailedCopied"), description: cmd, type: "info" });
      return;
    }
    setCheckingOut(true);
    try {
      const status = await repositoryMutation<RepositoryStatus>(effectiveGitUuid, "git/switch", {
        path: repoPath,
        branch: currentPull.head,
        create: false,
      });
      toaster.create({
        title: t("pullRequests.checkedOutBranch", { branch: status.branch }),
        description: t("pullRequests.workspaceOnBranch", { branch: status.branch }),
        type: "success",
      });
    } catch (err) {
      const cmd = `git fetch origin pull/${currentPull.number}/head:${currentPull.head} && git checkout ${currentPull.head}`;
      navigator.clipboard?.writeText(cmd).catch(() => {});
      toaster.create({
        title: t("pullRequests.checkoutFailedCopied"),
        description: repositoryError(err),
        type: "info",
      });
    } finally {
      setCheckingOut(false);
    }
  };

  const handleOpenInWorktree = async () => {
    setMoreMenuOpen(false);
    if (!effectiveGitUuid || !repoPath || openingWorktree) return;
    setOpeningWorktree(true);
    try {
      const res = await createProjectWorktree(effectiveGitUuid, {
        path: repoPath,
        branch: currentPull.head,
        create_branch: false,
      });
      const created =
        res.created || res.worktrees.find((wt) => wt.branch === currentPull.head && !wt.is_main);
      if (created) {
        const localTarget = isLocalRepo ? getActiveLocalAgentTarget() : null;
        const projectKey =
          getWorktreeProjectKey({
            localTarget,
            projectUuid: isLocalRepo ? undefined : effectiveGitUuid,
          }) ||
          (isLocalRepo
            ? `local:${repoPath.replace(/\\/g, "/").replace(/\/+$/, "")}`
            : effectiveGitUuid);
        useChatBranchStore.getState().setActiveWorktree(projectKey, {
          path: created.path,
          name: created.name,
          branch: created.branch,
          isMain: created.is_main,
        });
      }
      toaster.create({
        title: `Opened worktree for ${currentPull.head}`,
        description: created?.path || "Worktree ready without modifying your main checkout.",
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setOpeningWorktree(false);
    }
  };

  const handleOpenFileInEditor = useCallback(
    (filename: string) => {
      if (!repoPath) return;
      const full = `${repoPath.replace(/\/+$/, "")}/${filename}`;
      useWorkspaceTabsStore.getState().openFileTab({
        uuid: effectiveGitUuid === LOCAL_REPOSITORY_UUID ? `local:${full}` : full,
        path: full,
      });
    },
    [repoPath, effectiveGitUuid],
  );

  const failingChecks = checks.filter(
    (c) => c.conclusion === "failure" || c.conclusion === "timed_out",
  );

  const buildPRContextText = () => {
    let commentsText = "";
    if (comments.length > 0) {
      commentsText =
        "\n\n**Pull Request Discussion & Review Comments:**\n" +
        comments
          .slice(0, 15)
          .map(
            (c) =>
              `> **@${c.author}** ${c.type === "review_comment" ? `(on \`${c.path || ""}:${c.line || ""}\`)` : ""} commented:\n> ${c.body.replace(/\n/g, "\n> ")}`,
          )
          .join("\n\n");
    }
    let filesText = "";
    if (files.length > 0) {
      filesText =
        "\n\n**Changed Files:**\n" +
        files
          .slice(0, 25)
          .map((f) => `- \`${f.filename}\` (${f.status}, +${f.additions} -${f.deletions})`)
          .join("\n");
    }
    let checksText = "";
    if (failingChecks.length > 0) {
      checksText =
        "\n\n**Failing CI Checks:**\n" +
        failingChecks.map((c) => `- **${c.name}**: ${c.conclusion}`).join("\n");
    }
    return { commentsText, filesText, checksText };
  };

  const guardCloudMutatingAi = (): boolean => {
    if (!apiUuid) {
      toaster.create({
        title: "Connect a Cloud workspace to run AI fixes.",
        type: "info",
      });
      return false;
    }
    if (isLocalRepo) {
      toaster.create({
        title: "AI branch fixes require a Cloud workspace clone",
        description:
          "Read-only AI Review works on local repositories, while automated code edits & commits run on your Cloud VM repository.",
        type: "info",
      });
      return false;
    }
    return true;
  };

  const buildPRPrompt = (
    mode: AIStudioMode,
    failedCheck?: PullRequestCheck,
    failedCheckLogs?: string,
    focusFile?: PullRequestFile,
  ) => {
    const { commentsText, filesText, checksText } = buildPRContextText();
    if (focusFile) {
      const patchText = focusFile.patch
        ? `\n\n\`\`\`diff\n${focusFile.patch.slice(0, 6000)}\n\`\`\``
        : "";
      return (
        `Please review the changes in \`${focusFile.filename}\` (+${focusFile.additions} -${focusFile.deletions}) ` +
        `for Pull Request #${currentPull.number} (${currentPull.title}) ${promptRepoRef}:` +
        patchText +
        `\n\nExplain what changed, flag any bugs, edge cases, or security/performance issues, and suggest concrete improvements.`
      );
    }
    if (mode === "pr-review") {
      const patchesPreview = files
        .slice(0, 12)
        .filter((f) => f.patch)
        .map((f) => `### \`${f.filename}\`\n\`\`\`diff\n${(f.patch || "").slice(0, 1500)}\n\`\`\``)
        .join("\n\n");
      return (
        `Please perform a thorough code review of GitHub Pull Request #${currentPull.number} (${currentPull.title}) ${promptRepoRef}:\n\n` +
        `**Branches:** \`${currentPull.head}\` → \`${currentPull.base}\`\n` +
        (currentPull.body ? `**Description:**\n${currentPull.body}\n\n` : "") +
        filesText +
        checksText +
        commentsText +
        (patchesPreview ? `\n\n**Key File Patches:**\n${patchesPreview}` : "") +
        `\n\nProvide a concise, well-structured, actionable code review covering:\n1. Summary of changes\n2. Potential bugs, edge cases, or security/performance risks (cite file paths & line numbers)\n3. Concrete suggestions and merge readiness verdict (without modifying files unless asked).`
      );
    }
    if (mode === "pr-fix-ci" && failedCheck) {
      return (
        `CI check **"${failedCheck.name}"** failed (${failedCheck.conclusion}) on Pull Request #${currentPull.number} (${currentPull.title}, branch \`${currentPull.head}\`) ${promptRepoRef}.\n\n` +
        (failedCheckLogs ? `${failedCheckLogs}\n\n` : "") +
        filesText +
        `\n\nPlease investigate the codebase ${promptRepoRef}, diagnose why "${failedCheck.name}" is failing from the logs above, apply the fix directly to the files, and verify the fix passes.`
      );
    }
    return (
      `Please help resolve feedback and issues on GitHub Pull Request #${currentPull.number} (${currentPull.title}) ${promptRepoRef}:\n\n` +
      `**Branches:** \`${currentPull.head}\` into \`${currentPull.base}\`\n` +
      (currentPull.body ? `**Description:**\n${currentPull.body}\n\n` : "") +
      filesText +
      checksText +
      commentsText +
      `\n\nPlease inspect the changed files ${promptRepoRef}, address any requested review feedback, failing checks, or bugs directly in the code, run relevant tests to verify, and summarize your fixes.`
    );
  };

  const startPRAgent = (
    mode: AIStudioMode,
    basePrompt: string,
    displayPrompt: string,
    choice: AIAgentLaunchChoice,
  ) => {
    if (!canMutateGithub || !apiUuid) return;
    const review = mode === "pr-review";
    if (!review && isLocalRepo) {
      guardCloudMutatingAi();
      return;
    }
    // Private-by-default AI Thread: never auto-post comments/reviews to GitHub behind the user's back.
    const finish = review
      ? `\n\n## Instructions\n` +
        `- Inspect the diff and relevant repository files thoroughly. Do NOT modify files, commit, push, or post comments to GitHub directly.\n` +
        `- Focus ONLY on high-signal findings (real bugs, security vulnerabilities, race conditions, data loss, edge cases, or meaningful architectural/performance issues). Skip minor formatting/style nitpicks.\n` +
        `- Format your final response starting with a strict JSON block fenced as \`\`\`pr-review using this exact schema:\n` +
        `\`\`\`pr-review\n` +
        `{\n` +
        `  "verdict": "approve" | "request_changes" | "comment",\n` +
        `  "risk": "low" | "medium" | "high",\n` +
        `  "summary": "2-3 concise sentences explaining what this PR does and its merge readiness.",\n` +
        `  "findings": [\n` +
        `    {\n` +
        `      "severity": "critical" | "warning" | "suggestion",\n` +
        `      "path": "exact/changed/file/path.ext",\n` +
        `      "line": 42,\n` +
        `      "title": "Short specific title of the bug or issue",\n` +
        `      "body": "Clear explanation of why this is an issue and how to fix it.",\n` +
        `      "suggestion": "optional exact replacement line(s) for that location"\n` +
        `    }\n` +
        `  ]\n` +
        `}\n` +
        `\`\`\`\n` +
        `- Use \`[]\` for \`findings\` if the PR is clean. Ensure valid JSON with exact file paths from the PR diff and new-file line numbers.`
      : `\n\n## Instructions\n` +
        `- You are working on the pull request branch \`${currentPull.head}\`. Keep all changes on it.\n` +
        `- Run relevant tests/checks to verify, commit with clear messages, and push the branch so the pull request updates. Do not open a new pull request.\n` +
        `- Finish with a clear Markdown summary of what you changed and verified.`;
    const extra = choice.instructions
      ? `\n\n## Additional instructions from the user\n${choice.instructions}`
      : "";
    const fullDisplayPrompt = choice.instructions
      ? `${displayPrompt}\n${choice.instructions}`
      : displayPrompt;

    void launchGitAISession({
      kind: "pr",
      repoKey: repoKey || repoPath || repoSlug || "",
      number: currentPull.number,
      title: currentPull.title,
      mode,
      projectUuid: apiUuid,
      prompt: basePrompt + finish + extra,
      displayPrompt: fullDisplayPrompt,
      model: choice.model,
      agentLabel: choice.agentLabel,
      modelLabel: choice.modelLabel,
      ...(review ? {} : { branch: currentPull.head, branchFetch: true }),
    });
    jumpToAiThread();
  };

  const handleAskAiAboutFile = (file: PullRequestFile) => {
    if (!apiUuid) {
      toaster.create({
        title: "Connect a Cloud workspace to run AI threads on Pull Requests.",
        type: "info",
      });
      return;
    }
    const displayLabel = `Review changes in \`${file.filename}\` (+${file.additions} -${file.deletions})`;
    const filePrompt = buildPRPrompt("pr-review", undefined, undefined, file);

    // If an idle AI thread already exists for this PR, continue directly in it!
    if (aiSession?.conversationId && !isGeneratingAi) {
      jumpToAiThread();
      void sendGitAISessionFollowUp(sessionKey, filePrompt, {
        projectUuid: apiUuid,
        displayMessage: displayLabel,
      }).catch((err) => {
        toaster.create({
          title: err instanceof Error ? err.message : "Could not send message to AI thread.",
          type: "error",
        });
      });
      return;
    }

    setLaunch({
      mode: "pr-review",
      prompt: filePrompt,
      displayPrompt: displayLabel,
    });
  };

  const handleFixAiFinding = (finding: PrAiFinding) => {
    if (!guardCloudMutatingAi() || !apiUuid) return;
    const displayLabel = `Fix AI finding in \`${finding.path}:L${finding.line}\``;
    const fixPrompt =
      `Please fix the following code review finding on Pull Request #${currentPull.number} (branch \`${currentPull.head}\`) ${promptRepoRef}:\n\n` +
      `- **Location:** \`${finding.path}:${finding.line}\` (${finding.severity})\n` +
      `- **Details:** ${finding.body}\n` +
      (finding.suggestionCode
        ? `- **Suggested code:**\n\`\`\`\n${finding.suggestionCode}\n\`\`\`\n`
        : "") +
      `\nApply the fix cleanly on branch \`${currentPull.head}\`, run relevant tests, commit, and push so the PR updates.`;

    if (aiSession?.conversationId && !isGeneratingAi && aiSession.mode !== "pr-review") {
      jumpToAiThread();
      void sendGitAISessionFollowUp(sessionKey, fixPrompt, {
        projectUuid: apiUuid,
        displayMessage: displayLabel,
      }).catch((err) => {
        toaster.create({
          title: err instanceof Error ? err.message : "Could not send fix request.",
          type: "error",
        });
      });
      return;
    }

    setLaunch({
      mode: "pr-fix",
      prompt: fixPrompt,
      displayPrompt: displayLabel,
    });
  };

  const handleFixAllAiFindings = (findingsList: PrAiFinding[]) => {
    if (!guardCloudMutatingAi() || !apiUuid || findingsList.length === 0) return;
    const bullets = findingsList
      .map(
        (f, i) =>
          `${i + 1}. **[${f.severity.toUpperCase()}]** \`${f.path}${f.line > 0 ? `:${f.line}` : ""}\` — ${f.title}\n   ${f.body}`,
      )
      .join("\n\n");
    const fixAllPrompt =
      `Please fix ALL of the following ${findingsList.length} review findings on Pull Request #${currentPull.number} (branch \`${currentPull.head}\`) ${promptRepoRef}:\n\n` +
      `${bullets}\n\n` +
      `Apply each fix cleanly on branch \`${currentPull.head}\`, run tests/typechecks to verify, commit with a clear message, and push so the PR updates.`;
    setLaunch({
      mode: "pr-fix",
      prompt: fixAllPrompt,
      displayPrompt: `Fix ${findingsList.length} review findings on PR #${currentPull.number}`,
    });
  };

  const handleResolveConflictsWithAI = () => {
    if (!guardCloudMutatingAi() || !apiUuid) return;
    const prompt =
      `Pull Request #${currentPull.number} (${currentPull.title}) has merge conflicts between \`${currentPull.head}\` and base branch \`${currentPull.base}\` ${promptRepoRef}.\n\n` +
      `Please:\n` +
      `1. Fetch \`origin\` and merge \`origin/${currentPull.base}\` into \`${currentPull.head}\`\n` +
      `2. Carefully inspect and resolve every merge conflict while preserving the intent of both branches\n` +
      `3. Run build/typecheck/tests to verify nothing is broken\n` +
      `4. Commit the merge resolution and push \`${currentPull.head}\` so the pull request becomes mergeable.`;
    setLaunch({
      mode: "pr-fix",
      prompt,
      displayPrompt: `Resolve merge conflicts between \`${currentPull.head}\` and \`${currentPull.base}\``,
    });
  };

  const handleCopySha = (sha: string) => {
    navigator.clipboard
      ?.writeText(sha)
      .then(() => {
        setCopiedSha(sha);
        toaster.create({ title: t("pullRequests.shaCopied"), type: "success" });
        setTimeout(() => setCopiedSha(null), 2000);
      })
      .catch(() => {
        toaster.create({ title: "Could not copy commit SHA", type: "error" });
      });
  };

  const toggleFile = useCallback((filename: string) => {
    setExpandedFiles((prev) => ({ ...prev, [filename]: !prev[filename] }));
  }, []);

  const displayedFiles = commitFiles ?? files;
  const aiFindings = useMemo(
    () => extractAiReviewFindings(aiSession?.messages || [], displayedFiles),
    [aiSession?.messages, displayedFiles],
  );

  const toggleAllFiles = useCallback(
    (expand: boolean) => {
      const next: Record<string, boolean> = {};
      displayedFiles.forEach((f) => {
        next[f.filename] = expand;
      });
      setExpandedFiles(next);
    },
    [displayedFiles],
  );

  // Unified chronological timeline for Overview: Reviews + General Comments + Grouped Inline Review Threads
  const timelineItems = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [];

    for (const r of reviews) {
      if (r.body || r.state !== "COMMENTED") {
        items.push({
          kind: "review",
          sortAt: r.submitted_at || "",
          review: r,
        });
      }
    }

    for (const c of comments) {
      if (c.type !== "review_comment") {
        items.push({
          kind: "comment",
          sortAt: c.created_at || "",
          comment: c,
        });
      }
    }

    for (const thread of groupReviewCommentThreads(comments)) {
      items.push({
        kind: "thread",
        sortAt: thread.root.created_at || "",
        thread,
      });
    }

    return items.sort((a, b) => a.sortAt.localeCompare(b.sortAt));
  }, [reviews, comments]);

  const totalAdditions = detail?.additions ?? files.reduce((acc, f) => acc + (f.additions || 0), 0);
  const totalDeletions = detail?.deletions ?? files.reduce((acc, f) => acc + (f.deletions || 0), 0);
  const totalChangedFiles = detail?.changed_files ?? files.length;
  const totalCommitsCount = detail?.commits_count ?? commits.length;

  const checkCounts = checks.reduce(
    (acc, check) => {
      if (check.status !== "completed") acc.pending += 1;
      else if (
        ["failure", "timed_out", "cancelled", "action_required"].includes(check.conclusion || "")
      )
        acc.failed += 1;
      else acc.passed += 1;
      return acc;
    },
    { failed: 0, pending: 0, passed: 0 },
  );

  const mergeState =
    currentPull.state === "open" || currentPull.state === "draft"
      ? mergeReadiness(detail?.mergeable, detail?.mergeable_state)
      : null;

  const tabs = [
    {
      id: "overview" as const,
      label: t("pullRequests.tabs.overview"),
      icon: LuMessageSquare,
      count: timelineItems.length + (aiSession ? 1 : 0),
    },
    {
      id: "files" as const,
      label: t("pullRequests.tabs.filesChanged"),
      icon: LuFileCode,
      count: totalChangedFiles,
    },
    {
      id: "commits" as const,
      label: t("pullRequests.tabs.commits"),
      icon: LuGitCommitHorizontal,
      count: totalCommitsCount,
    },
    {
      id: "checks" as const,
      label: t("pullRequests.tabs.checks"),
      icon: checkCounts.failed > 0 ? LuCircleX : checkCounts.pending > 0 ? LuCircleDot : LuCircleCheck,
      count: checks.length,
    },
  ];

  const renderInlineCommentActions = (c: PullRequestComment) => (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => {
          setEditingCommentId(c.id);
          setEditingCommentBody(c.body);
          setConfirmDeleteCommentId(null);
        }}
        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        title={t("issues.edit")}
      >
        <LuPencil className="h-3 w-3" />
      </button>
      {confirmDeleteCommentId === c.id ? (
        <div className="flex items-center gap-1 rounded border border-destructive/30 bg-destructive/5 px-1.5 py-0.5 text-[10px]">
          <button
            type="button"
            disabled={deletingCommentId === c.id}
            onClick={() => void handleDeleteComment(c)}
            className="font-semibold text-destructive hover:underline"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteCommentId(null)}
            className="text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirmDeleteCommentId(c.id)}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
          title={t("explorer.delete")}
        >
          <LuTrash2 className="h-3 w-3" />
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Single Compact Sticky Top Bar */}
      <div className="sticky top-0 z-20 -mx-4 border-b border-border/80 bg-background/95 px-4 py-2.5 backdrop-blur-xl sm:-mx-8 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs">
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="h-8 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <LuArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t("pullRequests.backToList")}</span>
            </Button>
            <span className="text-border">/</span>
            <span className="hidden max-w-[180px] truncate font-mono text-muted-foreground md:inline">
              {repoName}
            </span>
            <span className="hidden text-border md:inline">/</span>
            <span className="font-mono font-semibold text-foreground">#{currentPull.number}</span>
            <PullStatus state={currentPull.state} />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {canMutateGithub && (
              <Button
                variant={reviewComposerOpen ? "secondary" : "outline"}
                size="sm"
                onClick={() => setReviewComposerOpen((v) => !v)}
                className="h-8 gap-1.5 px-2.5 text-xs font-medium"
              >
                <LuEye className="h-3.5 w-3.5" />
                <span>{t("pullRequests.submitReviewBtn")}</span>
              </Button>
            )}

            <Button
              size="sm"
              variant="outline"
              disabled={!canMutateGithub || isGeneratingAi}
              onClick={() =>
                setLaunch({
                  mode: "pr-review",
                  prompt: buildPRPrompt("pr-review"),
                  displayPrompt: `Run AI Code Review on PR #${currentPull.number}`,
                })
              }
              className="h-8 gap-1.5 border-indigo-500/35 bg-indigo-500/10 px-2.5 text-xs font-medium text-indigo-600 hover:bg-indigo-500/20 dark:text-indigo-300"
            >
              <LuSparkles className="h-3.5 w-3.5" />
              <span>{t("pullRequests.aiReview")}</span>
            </Button>

            <Button
              size="sm"
              disabled={!canMutateGithub || isGeneratingAi}
              onClick={() => {
                if (!guardCloudMutatingAi()) return;
                setLaunch({
                  mode: "pr-fix",
                  prompt: buildPRPrompt("pr-fix"),
                  displayPrompt: `Address feedback and fix issues on PR #${currentPull.number}`,
                });
              }}
              className="h-8 gap-1.5 bg-indigo-600 px-3 text-xs font-medium text-white shadow-xs hover:bg-indigo-700"
            >
              <LuSparkles className="h-3.5 w-3.5" />
              <span>{t("pullRequests.fixWithAi")}</span>
            </Button>

            {/* Overflow Menu: Edit, Worktree, Checkout, Refresh, GitHub */}
            <div ref={moreMenuRef} className="relative">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMoreMenuOpen((v) => !v)}
                aria-label="More PR actions"
                className="h-8 w-8 p-0"
              >
                {checkingOut || openingWorktree ? (
                  <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <LuEllipsis className="h-4 w-4" />
                )}
              </Button>

              {moreMenuOpen && (
                <div className="absolute right-0 top-full z-30 mt-1.5 w-52 overflow-hidden rounded-xl border border-border bg-popover p-1 shadow-lg">
                  {canMutateGithub && (
                    <button
                      type="button"
                      onClick={startEditPr}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted"
                    >
                      <LuPencil className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>Edit title & description</span>
                    </button>
                  )}
                  {effectiveGitUuid && repoPath && (
                    <button
                      type="button"
                      disabled={openingWorktree}
                      onClick={() => void handleOpenInWorktree()}
                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted"
                    >
                      <LuGitFork className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>Open PR in Worktree</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={checkingOut}
                    onClick={() => void handleCheckoutBranch()}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted"
                  >
                    <LuGitBranch className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>{t("pullRequests.checkoutBranch")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      refreshAllDetail();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted"
                  >
                    <LuRefreshCw className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>{t("common.refresh")}</span>
                  </button>
                  {currentPull.url && (
                    <>
                      <div className="my-1 border-t border-border/70" />
                      <a
                        href={currentPull.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => setMoreMenuOpen(false)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-foreground transition-colors hover:bg-muted"
                      >
                        <LuExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>{t("common.openOnGithub")}</span>
                      </a>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Inline Review Composer when toggled */}
      {canMutateGithub && (
        <PullRequestReviewComposer
          vmUuid={apiUuid}
          repoPath={repoPath}
          repoSlug={repoSlug}
          pullNumber={pull.number}
          headSha={effectiveHeadSha}
          open={reviewComposerOpen}
          onOpenChange={setReviewComposerOpen}
          onReviewSubmitted={(rev) => {
            setReviews((prev) => [...prev, rev]);
            refreshAllDetail();
          }}
        />
      )}

      {/* PR Title & Metadata Strip */}
      <div className="space-y-3">
        {editingPr ? (
          <div className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-xs">
            <Input
              value={draftPrTitle}
              onChange={(e) => setDraftPrTitle(e.target.value)}
              placeholder={t("pullRequests.titlePlaceholder")}
              className="text-base font-semibold"
            />
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                {t("issues.descriptionLabel")}
              </span>
              <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                {([false, true] as const).map((isPrev) => (
                  <button
                    key={String(isPrev)}
                    type="button"
                    onClick={() => setPreviewPrBody(isPrev)}
                    className={cn(
                      "rounded-md px-2 py-0.5 text-[11px] font-medium",
                      previewPrBody === isPrev
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {isPrev ? t("issues.preview") : t("issues.write")}
                  </button>
                ))}
              </div>
            </div>
            {previewPrBody ? (
              <div className="min-h-[120px] rounded-xl border border-input bg-background p-3.5">
                {draftPrBody.trim() ? (
                  <PrMarkdown>{draftPrBody}</PrMarkdown>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("issues.nothingToPreview")}</p>
                )}
              </div>
            ) : (
              <Textarea
                rows={6}
                value={draftPrBody}
                onChange={(e) => setDraftPrBody(e.target.value)}
                placeholder={t("pullRequests.bodyPlaceholder")}
                className="text-sm"
              />
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={savingPr}
                onClick={() => setEditingPr(false)}
              >
                {t("issues.cancel")}
              </Button>
              <Button
                size="sm"
                loading={savingPr}
                disabled={!draftPrTitle.trim()}
                onClick={() => void savePrEdit()}
              >
                {t("issues.save")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <h1 className="break-words text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              {currentPull.title}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <UserAvatar
                  name={currentPull.author || "?"}
                  src={currentPull.author_avatar}
                  className="h-5 w-5"
                />
                <span>@{currentPull.author || t("common.unknownAuthor")}</span>
              </span>
              <RepositoryTimestamp value={currentPull.updated_at} />

              <button
                type="button"
                onClick={handleCopyBranch}
                title={t("pullRequests.copyBranchTitle")}
                className="inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-muted/30 px-2 py-0.5 transition-colors hover:bg-muted"
              >
                <BranchComparison head={currentPull.head} base={currentPull.base} />
                {copiedBranch ? (
                  <LuCheck className="h-3 w-3 text-emerald-500" />
                ) : (
                  <LuCopy className="h-3 w-3 opacity-60" />
                )}
              </button>

              {(totalAdditions > 0 || totalDeletions > 0 || totalChangedFiles > 0) && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px]">
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                    +{totalAdditions}
                  </span>
                  <span className="font-semibold text-rose-600 dark:text-rose-400">
                    −{totalDeletions}
                  </span>
                  <span className="font-sans text-muted-foreground">
                    ·{" "}
                    {totalChangedFiles === 1
                      ? t("pullRequests.filesChangedOne", { count: totalChangedFiles })
                      : t("pullRequests.filesChangedOther", { count: totalChangedFiles })}
                  </span>
                </span>
              )}

              {mergeState && mergeState !== "unknown" && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                    mergeState === "clean"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : mergeState === "conflicts" || mergeState === "unstable"
                        ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                        : "border-border bg-muted/40 text-muted-foreground",
                  )}
                >
                  {t(MERGE_STATE_LABELS[mergeState])}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Tabs Bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-border pb-px">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors",
                isActive
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              <Icon
                className={cn(
                  "h-3.5 w-3.5",
                  tab.id === "checks" && checkCounts.failed > 0 && "text-rose-500",
                  tab.id === "checks" &&
                    checkCounts.failed === 0 &&
                    checkCounts.pending > 0 &&
                    "text-blue-500",
                  tab.id === "checks" &&
                    checkCounts.failed === 0 &&
                    checkCounts.pending === 0 &&
                    checkCounts.passed > 0 &&
                    "text-emerald-500",
                )}
              />
              <span>{tab.label}</span>
              {tab.id === "overview" && isGeneratingAi && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />
              )}
              {tab.id === "files" && aiFindings.length > 0 && (
                <span
                  className="inline-flex items-center gap-0.5 rounded-full bg-indigo-500/15 px-1.5 py-px text-[10px] font-semibold text-indigo-600 dark:text-indigo-300"
                  title={`${aiFindings.length} inline AI review findings`}
                >
                  <LuSparkles className="h-2.5 w-2.5" />
                  {aiFindings.length}
                </span>
              )}
              <span
                className={cn(
                  "rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums",
                  tab.id === "checks" && checkCounts.failed > 0
                    ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Adaptive Tab Content: Full-width for Files Changed, 2-column with Sidebar for Overview/Commits/Checks */}
      <div
        className={cn(
          "grid grid-cols-1 gap-6",
          activeTab !== "files" && "lg:grid-cols-[minmax(0,1fr)_272px]",
        )}
      >
        <div className="min-w-0 space-y-6">
          {/* OVERVIEW TAB */}
          {activeTab === "overview" && (
            <>
              {/* PR Description */}
              <div className="rounded-2xl border border-border bg-card p-5 shadow-xs">
                <div className="mb-3 flex items-center justify-between border-b border-border/60 pb-2.5">
                  <div className="flex items-center gap-2 text-xs">
                    <UserAvatar
                      name={currentPull.author || "?"}
                      src={currentPull.author_avatar}
                      className="h-5 w-5"
                    />
                    <span className="font-semibold text-foreground">
                      @{currentPull.author || t("common.unknownAuthor")}
                    </span>
                    <span className="text-muted-foreground">opened this pull request</span>
                  </div>
                  {canMutateGithub && !editingPr && (
                    <button
                      type="button"
                      onClick={startEditPr}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <LuPencil className="h-3 w-3" />
                      <span>{t("issues.edit")}</span>
                    </button>
                  )}
                </div>

                {currentPull.body ? (
                  <PrMarkdown>{currentPull.body}</PrMarkdown>
                ) : (
                  <p className="text-xs italic text-muted-foreground">
                    No description provided.
                  </p>
                )}
              </div>

              {/* Unified Chronological Activity Timeline (Reviews + Comments + Grouped Review Threads) */}
              {loadingComments ? (
                <div className="rounded-2xl border border-border bg-card/50 p-6">
                  <RepositoryLoading label="Loading discussion…" />
                </div>
              ) : commentsError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
                >
                  {commentsError}
                </div>
              ) : (
                timelineItems.length > 0 && (
                  <div className="space-y-3">
                    {timelineItems.map((item) => {
                      if (item.kind === "review") {
                        const r = item.review;
                        const isApproved = r.state === "APPROVED";
                        const isChanges = r.state === "CHANGES_REQUESTED";
                        return (
                          <div
                            key={`rev-${r.id}`}
                            className={cn(
                              "rounded-2xl border bg-card p-4 shadow-xs",
                              isApproved
                                ? "border-emerald-500/30"
                                : isChanges
                                  ? "border-rose-500/30"
                                  : "border-border",
                            )}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2">
                                <UserAvatar
                                  name={r.author || "?"}
                                  src={r.author_avatar}
                                  className="h-5 w-5"
                                />
                                <span className="font-semibold text-foreground">@{r.author}</span>
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                    isApproved
                                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                      : isChanges
                                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                                        : "bg-muted text-muted-foreground",
                                  )}
                                >
                                  {isApproved ? (
                                    <LuCircleCheck className="h-3 w-3" />
                                  ) : isChanges ? (
                                    <LuCircleX className="h-3 w-3" />
                                  ) : (
                                    <LuMessageSquare className="h-3 w-3" />
                                  )}
                                  {isApproved
                                    ? "Approved"
                                    : isChanges
                                      ? "Requested changes"
                                      : "Reviewed"}
                                </span>
                              </div>
                              {r.submitted_at && (
                                <RepositoryTimestamp value={r.submitted_at} prefix="" />
                              )}
                            </div>
                            {r.body && (
                              <PrMarkdown className="mt-3 border-t border-border/60 pt-3">
                                {r.body}
                              </PrMarkdown>
                            )}
                          </div>
                        );
                      }

                      if (item.kind === "thread") {
                        const thread = item.thread;
                        const allMsgs = [thread.root, ...thread.replies];
                        return (
                          <div
                            key={`thread-${thread.key}`}
                            className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
                          >
                            <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-4 py-2 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveTab("files");
                                  setExpandedFiles((prev) => ({ ...prev, [thread.path]: true }));
                                  window.setTimeout(() => {
                                    document
                                      .getElementById(`pr-file-${encodeURIComponent(thread.path)}`)
                                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                                  }, 80);
                                }}
                                className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-medium text-foreground hover:text-primary"
                              >
                                <LuFileCode className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                <span className="truncate">{thread.path}</span>
                                {thread.line > 0 && (
                                  <span className="shrink-0 text-muted-foreground">
                                    :L{thread.line}
                                  </span>
                                )}
                              </button>
                              <span className="shrink-0 text-[10px] text-muted-foreground">
                                {allMsgs.length} {allMsgs.length === 1 ? "comment" : "comments"}
                              </span>
                            </div>

                            {thread.diffHunk && (
                              <pre className="max-h-28 overflow-x-auto border-b border-border/60 bg-muted/20 px-3.5 py-2 font-mono text-[11px] leading-4 text-muted-foreground dark:bg-[#0d1117]">
                                {thread.diffHunk.split("\n").slice(-5).join("\n")}
                              </pre>
                            )}

                            <div className="divide-y divide-border/50">
                              {allMsgs.map((c, idx) => (
                                <div key={c.id} className={cn("p-4", idx > 0 && "bg-muted/10 pl-7")}>
                                  <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                                    <div className="flex items-center gap-2">
                                      <UserAvatar
                                        name={c.author || "?"}
                                        src={c.author_avatar}
                                        className="h-5 w-5"
                                      />
                                      <span className="font-semibold text-foreground">
                                        @{c.author}
                                      </span>
                                      <RepositoryTimestamp value={c.created_at} prefix="" />
                                    </div>
                                    {canMutateGithub && renderInlineCommentActions(c)}
                                  </div>
                                  {editingCommentId === c.id ? (
                                    <div className="space-y-2">
                                      <Textarea
                                        rows={3}
                                        value={editingCommentBody}
                                        onChange={(e) => setEditingCommentBody(e.target.value)}
                                        className="text-xs"
                                      />
                                      <div className="flex justify-end gap-2">
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => setEditingCommentId(null)}
                                          className="h-7 text-xs"
                                        >
                                          {t("issues.cancel")}
                                        </Button>
                                        <Button
                                          size="sm"
                                          loading={savingCommentEdit}
                                          onClick={() => void handleSaveCommentEdit(c)}
                                          className="h-7 text-xs"
                                        >
                                          {t("issues.save")}
                                        </Button>
                                      </div>
                                    </div>
                                  ) : (
                                    <PrMarkdown>{c.body}</PrMarkdown>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      }

                      // General PR Comment
                      const c = item.comment;
                      return (
                        <div
                          key={`cmt-${c.id}`}
                          className="rounded-2xl border border-border bg-card p-4 shadow-xs"
                        >
                          <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              {c.author_avatar ? (
                                <img
                                  src={c.author_avatar}
                                  alt={c.author}
                                  className="h-5 w-5 rounded-full object-cover"
                                />
                              ) : (
                                <LuUser className="h-4 w-4 text-muted-foreground" />
                              )}
                              <span className="font-semibold text-foreground">@{c.author}</span>
                              <RepositoryTimestamp value={c.created_at} prefix="" />
                            </div>
                            {canMutateGithub && renderInlineCommentActions(c)}
                          </div>
                          {editingCommentId === c.id ? (
                            <div className="space-y-2">
                              <Textarea
                                rows={3}
                                value={editingCommentBody}
                                onChange={(e) => setEditingCommentBody(e.target.value)}
                                className="text-xs"
                              />
                              <div className="flex justify-end gap-2">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setEditingCommentId(null)}
                                  className="h-7 text-xs"
                                >
                                  {t("issues.cancel")}
                                </Button>
                                <Button
                                  size="sm"
                                  loading={savingCommentEdit}
                                  onClick={() => void handleSaveCommentEdit(c)}
                                  className="h-7 text-xs"
                                >
                                  {t("issues.save")}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <PrMarkdown>{c.body}</PrMarkdown>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )
              )}

              {/* Live Continuable Inline PR AI Thread */}
              <PrAiThread
                key={sessionKey}
                sessionKey={sessionKey}
                repoKey={repoKey || repoPath}
                apiUuid={apiUuid}
                projectUuid={apiUuid}
                repoPath={repoPath}
                repoSlug={repoSlug}
                pullNumber={pull.number}
                pullTitle={currentPull.title}
                headSha={effectiveHeadSha}
                files={files}
                onJumpToFile={(filename) => {
                  setActiveTab("files");
                  setExpandedFiles((prev) => ({ ...prev, [filename]: true }));
                  window.setTimeout(() => {
                    document
                      .getElementById(`pr-file-${encodeURIComponent(filename)}`)
                      ?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }, 80);
                }}
                onFixFinding={handleFixAiFinding}
                onFixAllFindings={handleFixAllAiFindings}
                onCommentPosted={(c) => setComments((prev) => [...prev, c])}
                onReviewPosted={(rev) => {
                  setReviews((prev) => [...prev, rev]);
                  refreshAllDetail();
                }}
                onRunCompleted={refreshAllDetail}
              />

              {/* General GitHub Comment Composer */}
              {canMutateGithub && (
                <div className="rounded-2xl border border-border bg-card p-4 shadow-xs">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">
                      {t("issues.commentLabel")}
                    </span>
                    <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                      {([false, true] as const).map((isPrev) => (
                        <button
                          key={String(isPrev)}
                          type="button"
                          onClick={() => setNewCommentPreview(isPrev)}
                          className={cn(
                            "rounded-md px-2 py-0.5 text-[11px] font-medium",
                            newCommentPreview === isPrev
                              ? "bg-card text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {isPrev ? t("issues.preview") : t("issues.write")}
                        </button>
                      ))}
                    </div>
                  </div>
                  {newCommentPreview ? (
                    <div className="min-h-[84px] rounded-xl border border-input bg-background p-3.5">
                      {newCommentBody.trim() ? (
                        <PrMarkdown>{newCommentBody}</PrMarkdown>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          {t("issues.nothingToPreview")}
                        </p>
                      )}
                    </div>
                  ) : (
                    <Textarea
                      rows={3}
                      value={newCommentBody}
                      onChange={(e) => setNewCommentBody(e.target.value)}
                      placeholder={t("issues.commentPlaceholder")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          void handlePostComment();
                        }
                      }}
                      className="text-sm"
                    />
                  )}
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-muted-foreground">
                      Posts publicly on GitHub PR #{pull.number}
                    </span>
                    <Button
                      size="sm"
                      loading={postingComment}
                      disabled={!newCommentBody.trim()}
                      onClick={() => void handlePostComment()}
                      className="gap-1.5 text-xs"
                    >
                      <LuSend className="h-3.5 w-3.5" />
                      <span>{t("issues.comment")}</span>
                    </Button>
                  </div>
                </div>
              )}

              {/* Merge / Draft / Close / Reopen / Auto-Merge / Resolve Conflicts Controls */}
              <div ref={mergeSectionRef} className="scroll-mt-20">
                <PullRequestMergeSection
                  vmUuid={apiUuid}
                  repoPath={repoPath}
                  repoSlug={repoSlug}
                  pull={currentPull}
                  failingChecksCount={failingChecks.length}
                  pendingChecksCount={checkCounts.pending}
                  onPullUpdated={(updated) => {
                    setDetail(updated);
                    onListRefresh();
                  }}
                  onMerged={refreshAllDetail}
                  onResolveConflictsWithAI={apiUuid ? handleResolveConflictsWithAI : undefined}
                />
              </div>
            </>
          )}

          {/* FILES CHANGED TAB (Full-Width Studio) */}
          {activeTab === "files" && (
            <div className="space-y-4">
              {loadingFiles ? (
                <div className="rounded-xl border border-border bg-card/50 p-6 text-center">
                  <RepositoryLoading label={t("pullRequests.loadingFilesDiff")} />
                </div>
              ) : filesError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
                >
                  {filesError}
                </div>
              ) : files.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
                  <LuFileCode className="mb-2 h-5 w-5 text-muted-foreground/40" />
                  <p>{t("pullRequests.noFiles")}</p>
                </div>
              ) : (
                <PullRequestFilesViewer
                  vmUuid={apiUuid}
                  repoPath={repoPath}
                  repoSlug={repoSlug}
                  repoKey={repoKey || repoPath}
                  pullNumber={pull.number}
                  headSha={effectiveHeadSha}
                  files={displayedFiles}
                  commits={commits}
                  selectedCommitSha={selectedCommitSha}
                  loadingCommitFiles={loadingCommitFiles}
                  onSelectCommitSha={setSelectedCommitSha}
                  expandedFiles={expandedFiles}
                  onToggleFile={toggleFile}
                  onExpandAll={() => toggleAllFiles(true)}
                  onCollapseAll={() => toggleAllFiles(false)}
                  comments={comments}
                  reviewThreadStates={reviewThreadStates}
                  onReviewThreadResolvedChange={(threadId, resolved) =>
                    setReviewThreadStates((prev) =>
                      prev.map((th) => (th.id === threadId ? { ...th, is_resolved: resolved } : th)),
                    )
                  }
                  onCommentAdded={(c) => setComments((prev) => [...prev, c])}
                  onCommentUpdated={(c) =>
                    setComments((prev) =>
                      prev.map((item) => (item.id === c.id ? { ...item, ...c } : item)),
                    )
                  }
                  onCommentDeleted={(id) =>
                    setComments((prev) => prev.filter((item) => item.id !== id))
                  }
                  onSuggestionApplied={refreshAllDetail}
                  aiFindings={aiFindings}
                  onFixAiFinding={handleFixAiFinding}
                  onAskAiAboutFile={handleAskAiAboutFile}
                  onOpenFile={repoPath ? handleOpenFileInEditor : undefined}
                />
              )}
            </div>
          )}

          {/* COMMITS TAB */}
          {activeTab === "commits" && (
            <div className="space-y-4">
              <div className="border-b border-border pb-3 text-xs text-muted-foreground">
                <Trans
                  i18nKey="pullRequests.commitsSummary"
                  ns="git"
                  values={{ count: commits.length }}
                  components={{ countSpan: <span className="font-semibold text-foreground" /> }}
                />
              </div>

              {loadingCommits ? (
                <div className="rounded-xl border border-border bg-card/50 p-6 text-center">
                  <RepositoryLoading label={t("pullRequests.loadingCommits")} />
                </div>
              ) : commitsError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-xs text-destructive"
                >
                  {commitsError}
                </div>
              ) : commits.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 text-center text-xs text-muted-foreground">
                  <LuGitCommitHorizontal className="mb-2 h-5 w-5 text-muted-foreground/40" />
                  <p>{t("pullRequests.noCommits")}</p>
                </div>
              ) : (
                <ul className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
                  {commits.map((commit) => {
                    const firstLine = commit.message.split("\n")[0];
                    const rest = commit.message.split("\n").slice(1).join("\n").trim();
                    return (
                      <li
                        key={commit.sha}
                        className="flex flex-wrap items-start justify-between gap-3 p-4 transition-colors hover:bg-muted/30"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="break-words text-sm font-medium text-foreground">
                            {firstLine}
                          </p>
                          {rest && (
                            <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                              {rest}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-muted-foreground">
                            <UserAvatar
                              name={commit.author_login || commit.author_name || "?"}
                              src={commit.author_avatar}
                              className="h-4 w-4"
                            />
                            <span className="font-medium text-foreground/80">
                              {commit.author_login || commit.author_name}
                            </span>
                            {commit.date && <RepositoryTimestamp value={commit.date} prefix="" />}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleCopySha(commit.sha)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1 font-mono text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            title={t("pullRequests.copyShaTitle")}
                          >
                            <span>{commit.short_sha}</span>
                            {copiedSha === commit.sha ? (
                              <LuCheck className="h-3 w-3 text-emerald-500" />
                            ) : (
                              <LuCopy className="h-3 w-3" />
                            )}
                          </button>
                          {commit.url && (
                            <a
                              href={commit.url}
                              target="_blank"
                              rel="noreferrer"
                              className="rounded-lg border border-border p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                              title={t("pullRequests.openCommitOnGithub")}
                            >
                              <LuExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* CHECKS TAB */}
          {activeTab === "checks" && (
            <PullRequestChecksPanel
              vmUuid={apiUuid}
              repoPath={repoPath}
              repoSlug={repoSlug}
              pullNumber={pull.number}
              headRef={currentPull.head}
              headSha={effectiveHeadSha}
              checks={checks}
              loading={loadingChecks}
              error={checksError}
              onRefreshChecks={() => reloadChecks()}
              onFixWithAI={(check, logsContext) => {
                if (!guardCloudMutatingAi()) return;
                setLaunch({
                  mode: "pr-fix-ci",
                  prompt: buildPRPrompt("pr-fix-ci", check, logsContext),
                  displayPrompt: `Diagnose and fix failing CI check "${check.name}" on PR #${currentPull.number}`,
                });
              }}
            />
          )}
        </div>

        {/* Right Sidebar (hidden on Files Changed so diff studio gets full width) */}
        {activeTab !== "files" && (
          <aside className="min-w-0">
            <PullRequestSidebar
              vmUuid={apiUuid}
              repoPath={repoPath}
              repoSlug={repoSlug}
              repoName={repoName}
              pull={currentPull}
              reviews={reviews}
              checks={checks}
              onJumpToMerge={jumpToMerge}
              onResolveConflictsWithAI={apiUuid ? handleResolveConflictsWithAI : undefined}
              onPullUpdated={(updated) => {
                setDetail(updated);
                onListRefresh();
              }}
            />
          </aside>
        )}
      </div>

      {/* Launch Dialog for AI Review / Fix with AI / Fix CI / Ask AI */}
      {launch && (
        <AIAgentLaunchDialog
          open={Boolean(launch)}
          onOpenChange={(open) => {
            if (!open) setLaunch(null);
          }}
          mode={launch.mode}
          targetLabel={t("aiLaunch.prTarget", { number: currentPull.number })}
          targetTitle={currentPull.title}
          branch={launch.mode === "pr-review" ? undefined : currentPull.head}
          onStart={(choice: AIAgentLaunchChoice) => {
            const pending = launch;
            setLaunch(null);
            if (pending) {
              startPRAgent(pending.mode, pending.prompt, pending.displayPrompt, choice);
            }
          }}
        />
      )}

      {/* Compact Floating Status Bar only on non-Overview tabs (Overview already shows live PrAiThread) */}
      {activeTab !== "overview" && (
        <AIAgentStatusBar
          sessionKey={sessionKey}
          repoKey={repoKey || repoPath}
          onViewThread={jumpToAiThread}
          onFinished={refreshAllDetail}
        />
      )}
    </div>
  );
}
