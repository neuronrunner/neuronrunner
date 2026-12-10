"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuCopy,
  LuFileCode,
  LuMessageSquarePlus,
  LuPencil,
  LuSearch,
  LuSend,
  LuTrash2,
  LuUser,
} from "react-icons/lu";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import { RepositoryTimestamp } from "@/components/git/repository-ui";
import {
  addPullRequestComment,
  deletePullRequestComment,
  repositoryError,
  updatePullRequestComment,
  type PullRequestComment,
  type PullRequestFile,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";

interface ParsedDiffLine {
  type: "hunk" | "add" | "del" | "context" | "meta";
  raw: string;
  oldLine: number | null;
  newLine: number | null;
}

function parseUnifiedPatch(patch: string): ParsedDiffLine[] {
  const lines = patch.split("\n");
  const result: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;
  const hunkRe = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

  for (const raw of lines) {
    const match = hunkRe.exec(raw);
    if (match) {
      oldNum = Number.parseInt(match[1], 10);
      newNum = Number.parseInt(match[2], 10);
      result.push({ type: "hunk", raw, oldLine: null, newLine: null });
      continue;
    }
    if (raw.startsWith("diff ") || raw.startsWith("index ") || raw.startsWith("---") || raw.startsWith("+++") || raw.startsWith("\\ No newline")) {
      result.push({ type: "meta", raw, oldLine: null, newLine: null });
      continue;
    }
    if (raw.startsWith("+")) {
      result.push({ type: "add", raw, oldLine: null, newLine: newNum });
      newNum += 1;
    } else if (raw.startsWith("-")) {
      result.push({ type: "del", raw, oldLine: oldNum, newLine: null });
      oldNum += 1;
    } else {
      result.push({ type: "context", raw, oldLine: oldNum || null, newLine: newNum || null });
      if (oldNum) oldNum += 1;
      if (newNum) newNum += 1;
    }
  }
  return result;
}

interface PullRequestFilesViewerProps {
  vmUuid?: string;
  repoPath?: string;
  pullNumber: number;
  headSha?: string;
  files: PullRequestFile[];
  expandedFiles: Record<string, boolean>;
  onToggleFile: (filename: string) => void;
  comments: PullRequestComment[];
  onCommentAdded: (comment: PullRequestComment) => void;
  onCommentUpdated: (comment: PullRequestComment) => void;
  onCommentDeleted: (commentId: number) => void;
}

export function PullRequestFilesViewer({
  vmUuid,
  repoPath,
  pullNumber,
  headSha,
  files,
  expandedFiles,
  onToggleFile,
  comments,
  onCommentAdded,
  onCommentUpdated,
  onCommentDeleted,
}: PullRequestFilesViewerProps) {
  const { t } = useTranslation("git");
  const [fileFilter, setFileFilter] = useState("");
  const [viewedFiles, setViewedFiles] = useState<Record<string, boolean>>({});
  const [copiedFileDiff, setCopiedFileDiff] = useState<string | null>(null);
  const [activeInlineTarget, setActiveInlineTarget] = useState<{
    filename: string;
    line: number;
    side: "LEFT" | "RIGHT";
  } | null>(null);
  const [inlineDraft, setInlineDraft] = useState("");
  const [postingInline, setPostingInline] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.filename.toLowerCase().includes(q));
  }, [files, fileFilter]);

  const inlineCommentsByKey = useMemo(() => {
    const map: Record<string, PullRequestComment[]> = {};
    for (const c of comments) {
      if (c.type === "review_comment" && c.path && c.line) {
        const side = c.side === "LEFT" ? "LEFT" : "RIGHT";
        const key = `${c.path}:${side}:${c.line}`;
        if (!map[key]) map[key] = [];
        map[key].push(c);
      }
    }
    return map;
  }, [comments]);

  const handleCopyFileDiff = (filename: string, patch: string) => {
    navigator.clipboard.writeText(patch);
    setCopiedFileDiff(filename);
    toaster.create({ title: t("pullRequests.diffCopied", { file: filename }), type: "success" });
    setTimeout(() => setCopiedFileDiff(null), 2000);
  };

  const toggleViewed = (filename: string) => {
    const nextViewed = !viewedFiles[filename];
    setViewedFiles((prev) => ({ ...prev, [filename]: nextViewed }));
    if (nextViewed && expandedFiles[filename]) {
      onToggleFile(filename);
    }
  };

  const submitInlineComment = async () => {
    if (!vmUuid || !repoPath || !activeInlineTarget || !inlineDraft.trim() || postingInline) return;
    setPostingInline(true);
    try {
      const res = await addPullRequestComment(vmUuid, pullNumber, {
        path: repoPath,
        body: inlineDraft.trim(),
        file_path: activeInlineTarget.filename,
        line: activeInlineTarget.line,
        side: activeInlineTarget.side,
        commit_id: headSha,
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

  const saveCommentEdit = async (c: PullRequestComment) => {
    if (!vmUuid || !repoPath || !editDraft.trim() || savingEdit) return;
    setSavingEdit(true);
    try {
      const res = await updatePullRequestComment(vmUuid, pullNumber, c.id, {
        path: repoPath,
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
    if (!vmUuid || !repoPath) return;
    try {
      await deletePullRequestComment(vmUuid, pullNumber, c.id, {
        path: repoPath,
        type: c.type || "review_comment",
      });
      onCommentDeleted(c.id);
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    }
  };

  const viewedCount = Object.values(viewedFiles).filter(Boolean).length;

  return (
    <div className="space-y-4">
      {/* File filter & viewed progress bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative flex-1 sm:max-w-xs">
          <LuSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={fileFilter}
            onChange={(e) => setFileFilter(e.target.value)}
            placeholder={t("pullRequests.filterFilesPlaceholder")}
            className="h-8 w-full rounded-lg border border-border bg-card pl-8 pr-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          />
        </div>
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("pullRequests.viewedProgress", { viewed: viewedCount, total: files.length })}
        </span>
      </div>

      {/* Quick jump file pills when > 2 files */}
      {filteredFiles.length > 2 && (
        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-border/70 bg-muted/15 p-2.5">
          {filteredFiles.map((f) => {
            const shortName = f.filename.split("/").pop() || f.filename;
            const isViewed = Boolean(viewedFiles[f.filename]);
            return (
              <a
                key={`jump-${f.filename}`}
                href={`#pr-file-${encodeURIComponent(f.filename)}`}
                onClick={(e) => {
                  e.preventDefault();
                  if (!expandedFiles[f.filename]) onToggleFile(f.filename);
                  document
                    .getElementById(`pr-file-${encodeURIComponent(f.filename)}`)
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[11px] transition-colors",
                  isViewed
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-border bg-card text-foreground hover:bg-muted"
                )}
                title={f.filename}
              >
                <LuFileCode className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="max-w-[180px] truncate">{shortName}</span>
                {isViewed && <LuCheck className="h-3 w-3 text-emerald-500" />}
              </a>
            );
          })}
        </div>
      )}

      {filteredFiles.map((file) => {
        const isExpanded = expandedFiles[file.filename] ?? false;
        const isViewed = Boolean(viewedFiles[file.filename]);
        const statusColor =
          file.status === "added"
            ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/20"
            : file.status === "removed"
              ? "bg-rose-500/10 text-rose-600 border-rose-500/20"
              : "bg-blue-500/10 text-blue-600 border-blue-500/20";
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

        const parsedLines = isExpanded && file.patch ? parseUnifiedPatch(file.patch) : [];

        return (
          <div
            key={file.filename}
            id={`pr-file-${encodeURIComponent(file.filename)}`}
            className="scroll-mt-4 overflow-hidden rounded-xl border border-border bg-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2.5">
              <button
                type="button"
                onClick={() => onToggleFile(file.filename)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left transition-colors hover:text-primary"
              >
                {isExpanded ? (
                  <LuChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : (
                  <LuChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                )}
                <span
                  className={cn(
                    "rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase",
                    statusColor
                  )}
                >
                  {fileStatusLabel}
                </span>
                <span className="truncate font-mono text-xs font-semibold text-foreground">
                  {file.filename}
                </span>
                {file.previous_filename && (
                  <span className="truncate text-[11px] text-muted-foreground">
                    {t("pullRequests.renamedFrom", { name: file.previous_filename })}
                  </span>
                )}
              </button>

              <div className="flex shrink-0 items-center gap-3">
                <span className="font-mono text-xs">
                  <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>{" "}
                  <span className="text-rose-600 dark:text-rose-400">−{file.deletions}</span>
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground">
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
                    onClick={() => handleCopyFileDiff(file.filename, file.patch!)}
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

            {isExpanded && (
              <div className="overflow-x-auto bg-zinc-950 font-mono text-[12px] leading-5">
                {file.patch ? (
                  <div className="min-w-full py-1.5">
                    {parsedLines.map((row, idx) => {
                      let lineCls = "text-zinc-300";
                      if (row.type === "add") {
                        lineCls = "bg-emerald-950/60 text-emerald-300";
                      } else if (row.type === "del") {
                        lineCls = "bg-rose-950/60 text-rose-300";
                      } else if (row.type === "hunk") {
                        lineCls = "bg-cyan-950/30 text-cyan-400 font-semibold";
                      } else if (row.type === "meta") {
                        lineCls = "text-zinc-500";
                      }

                      const commentSide: "LEFT" | "RIGHT" = row.type === "del" ? "LEFT" : "RIGHT";
                      const targetLine = commentSide === "LEFT" ? row.oldLine : row.newLine;
                      const canComment = Boolean(vmUuid && repoPath && targetLine && (row.type === "add" || row.type === "del" || row.type === "context"));
                      const threadKey = targetLine ? `${file.filename}:${commentSide}:${targetLine}` : "";
                      const lineComments = threadKey ? inlineCommentsByKey[threadKey] || [] : [];
                      const isComposerOpen =
                        activeInlineTarget &&
                        activeInlineTarget.filename === file.filename &&
                        activeInlineTarget.line === targetLine &&
                        activeInlineTarget.side === commentSide;

                      return (
                        <div key={idx}>
                          <div className={cn("group flex items-stretch px-2 hover:brightness-110", lineCls)}>
                            <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] text-zinc-600">
                              {row.oldLine ?? ""}
                            </span>
                            <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] text-zinc-600">
                              {row.newLine ?? ""}
                            </span>
                            <span className="flex w-6 shrink-0 items-center justify-center">
                              {canComment && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveInlineTarget({
                                      filename: file.filename,
                                      line: targetLine!,
                                      side: commentSide,
                                    });
                                    setInlineDraft("");
                                  }}
                                  title={t("pullRequests.addInlineCommentTitle", { line: targetLine })}
                                  className="hidden h-4 w-4 items-center justify-center rounded bg-indigo-600 text-white group-hover:inline-flex"
                                >
                                  <LuMessageSquarePlus className="h-3 w-3" />
                                </button>
                              )}
                            </span>
                            <span className="whitespace-pre pl-1">{row.raw || " "}</span>
                          </div>

                          {/* Existing inline review comments on this line */}
                          {lineComments.length > 0 && (
                            <div className="space-y-2 border-y border-zinc-800 bg-card px-4 py-3 font-sans text-foreground">
                              {lineComments.map((c) => (
                                <div key={c.id} className="rounded-xl border border-border bg-background p-3 text-xs">
                                  <div className="mb-1.5 flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-1.5">
                                      {c.author_avatar ? (
                                        <img src={c.author_avatar} alt={c.author} className="h-4 w-4 rounded-full" />
                                      ) : (
                                        <LuUser className="h-3.5 w-3.5 text-muted-foreground" />
                                      )}
                                      <span className="font-semibold">@{c.author}</span>
                                      <span className="text-muted-foreground">·</span>
                                      <RepositoryTimestamp value={c.created_at} prefix="" />
                                    </div>
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingId(c.id);
                                          setEditDraft(c.body);
                                        }}
                                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                                        title={t("issues.edit")}
                                      >
                                        <LuPencil className="h-3 w-3" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => void removeComment(c)}
                                        className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                                        title={t("explorer.delete")}
                                      >
                                        <LuTrash2 className="h-3 w-3" />
                                      </button>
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
                                    <div className="prose prose-sm dark:prose-invert max-w-none text-xs leading-relaxed">
                                      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>
                                        {c.body}
                                      </ReactMarkdown>
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Active inline comment composer */}
                          {isComposerOpen && (
                            <div className="border-y border-indigo-500/30 bg-card p-3 font-sans text-foreground">
                              <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                                {t("pullRequests.inlineCommentOnLine", {
                                  file: file.filename,
                                  line: targetLine,
                                })}
                              </p>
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
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="p-3 text-xs italic text-zinc-500">
                    {t("pullRequests.binaryOrNoChanges")}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
