"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuArrowRight,
  LuCircleAlert,
  LuGitBranch,
  LuGitPullRequest,
  LuLoaderCircle,
  LuSparkles,
  LuUpload,
} from "react-icons/lu";
import { PrMarkdown } from "@/components/git/pr-markdown";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toaster } from "@/components/ui/toaster";
import {
  createPullRequest,
  generatePullRequestDescription,
  getGithubRepositoryMetadata,
  repositoryError,
  repositoryMutation,
  repositoryRequest,
  type PullRequest,
  type RepositoryStatus,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";

interface CreatePullRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vmUuid: string;
  gitUuid?: string;
  repoPath: string;
  repoSlug?: string;
  repoName: string;
  initialHead?: string;
  initialBase?: string;
  initialTitle?: string;
  initialBody?: string;
  onCreated: (pr: PullRequest) => void;
}

export function CreatePullRequestDialog({
  open,
  onOpenChange,
  vmUuid,
  gitUuid,
  repoPath,
  repoSlug,
  repoName,
  initialHead,
  initialBase,
  initialTitle,
  initialBody,
  onCreated,
}: CreatePullRequestDialogProps) {
  const effectiveGitUuid = gitUuid || vmUuid;
  const { t } = useTranslation("git");
  const [title, setTitle] = useState(initialTitle || "");
  const [body, setBody] = useState(initialBody || "");
  const [preview, setPreview] = useState(false);
  const [baseBranch, setBaseBranch] = useState(initialBase || "main");
  const [headBranch, setHeadBranch] = useState(initialHead || "");
  const [draft, setDraft] = useState(false);
  const [remoteBranches, setRemoteBranches] = useState<string[]>([]);
  const [ghBranches, setGhBranches] = useState<string[]>([]);
  const [localStatus, setLocalStatus] = useState<RepositoryStatus | null>(null);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [pushFirst, setPushFirst] = useState(false);
  const [generatingDesc, setGeneratingDesc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    setTitle(initialTitle || "");
    setBody(initialBody || "");
    setPreview(false);
    setDraft(false);
    setError(null);
    setBusy(false);

    const controller = new AbortController();
    setLoadingBranches(true);
    Promise.allSettled([
      getGithubRepositoryMetadata(vmUuid, repoPath, controller.signal, repoSlug),
      repositoryRequest<RepositoryStatus>(effectiveGitUuid, "git/repository", { path: repoPath }, controller.signal),
    ])
      .then(([metaRes, statusRes]) => {
        if (controller.signal.aborted) return;
        let defBranch = initialBase || "main";
        let ghBranches: string[] = [];
        if (metaRes.status === "fulfilled") {
          defBranch = initialBase || metaRes.value.default_branch || "main";
          ghBranches = metaRes.value.branches || [];
        }
        let currentLocal = "";
        let locBranches: string[] = [];
        let statusObj: RepositoryStatus | null = null;
        if (statusRes.status === "fulfilled") {
          statusObj = statusRes.value;
          currentLocal = statusObj.branch || "";
          locBranches = (statusObj.branches || []).map((b) => b.name.replace(/^origin\//, ""));
        }
        setLocalStatus(statusObj);
        setGhBranches(ghBranches);
        const merged = Array.from(new Set([defBranch, ...ghBranches, ...locBranches].filter(Boolean)));
        setRemoteBranches(merged);
        setBaseBranch(defBranch);

        const pickedHead =
          initialHead ||
          (currentLocal && currentLocal !== defBranch
            ? currentLocal
            : merged.find((b) => b !== defBranch) || "");
        setHeadBranch(pickedHead);

        const isOnlyLocal = Boolean(pickedHead && !ghBranches.includes(pickedHead));
        const hasAhead = Boolean(statusObj && statusObj.branch === pickedHead && (statusObj.ahead ?? 0) > 0);
        setPushFirst(isOnlyLocal || hasAhead);

        if (!initialTitle && pickedHead && pickedHead !== defBranch) {
          const humanized = pickedHead
            .replace(/^(feat|fix|chore|refactor|docs|bugfix|hotfix|issue)[/-]/i, "$1: ")
            .replace(/[-_]+/g, " ");
          setTitle((prev) => prev || humanized);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingBranches(false);
      });

    return () => controller.abort();
  }, [open, vmUuid, effectiveGitUuid, repoPath, repoSlug, initialHead, initialBase, initialTitle, initialBody]);

  useEffect(() => {
    if (!headBranch) return;
    const isOnlyLocal = Boolean(ghBranches.length > 0 && !ghBranches.includes(headBranch));
    const hasAhead = Boolean(
      localStatus && localStatus.branch === headBranch && (localStatus.ahead ?? 0) > 0,
    );
    setPushFirst(isOnlyLocal || hasAhead);
  }, [headBranch, ghBranches, localStatus]);

  const allBranches = useMemo(() => {
    const set = new Set(remoteBranches);
    if (baseBranch) set.add(baseBranch);
    if (headBranch) set.add(headBranch);
    return Array.from(set);
  }, [remoteBranches, baseBranch, headBranch]);

  const handleGenerateWithAI = async () => {
    const cleanHead = headBranch.trim();
    const cleanBase = baseBranch.trim();
    if (generatingDesc || !cleanHead || !cleanBase || cleanHead === cleanBase) {
      return;
    }
    if (ghBranches.length > 0 && !ghBranches.includes(cleanHead)) {
      toaster.create({
        title: `Branch "${cleanHead}" is local-only`,
        description: "Push the branch to GitHub first so AI can inspect its commits and diff.",
        type: "info",
      });
      return;
    }
    setGeneratingDesc(true);
    setError(null);
    try {
      const res = await generatePullRequestDescription(vmUuid, {
        path: repoPath,
        repo: repoSlug,
        base: cleanBase,
        head: cleanHead,
      });
      if (res.title) setTitle(res.title);
      if (res.body) setBody(res.body);
      setPreview(false);
      toaster.create({
        title: res.source === "ai" ? "Generated PR title & description with AI" : "Generated PR summary from branch changes",
        type: "success",
      });
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setGeneratingDesc(false);
    }
  };

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (busy || !title.trim() || !headBranch.trim() || !baseBranch.trim()) return;
    if (headBranch.trim() === baseBranch.trim()) {
      setError(t("pullRequests.sameBranchError"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (pushFirst && localStatus) {
        await repositoryMutation<RepositoryStatus>(effectiveGitUuid, "git/push", {
          path: repoPath,
          branch: headBranch.trim(),
        });
      }
      const res = await createPullRequest(vmUuid, {
        path: repoPath,
        repo: repoSlug,
        title: title.trim(),
        head: headBranch.trim(),
        base: baseBranch.trim(),
        body,
        draft,
      });
      toaster.create({
        title: t("pullRequests.createdToast", { number: res.pull_request.number }),
        description: res.pull_request.title,
        type: "success",
      });
      onOpenChange(false);
      onCreated(res.pull_request);
    } catch (err) {
      setError(repositoryError(err));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent
        hideClose={busy}
        className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-xl gap-0 overflow-y-auto rounded-2xl p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          formRef.current?.querySelector<HTMLInputElement>("#pr-title-input")?.focus();
        }}
      >
        <DialogHeader className="flex-row items-center gap-3 space-y-0 border-b border-border/70 px-5 py-4 text-left">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <LuGitPullRequest aria-hidden className="h-4 w-4" />
          </span>
          <div className="min-w-0 pr-6">
            <DialogTitle className="text-base font-semibold leading-tight">
              {t("pullRequests.newPrTitle")}
            </DialogTitle>
            <DialogDescription className="mt-1 flex items-center gap-1.5 text-xs">
              <LuGitBranch aria-hidden className="h-3 w-3 shrink-0" />
              <span className="truncate">{repoName}</span>
            </DialogDescription>
          </div>
        </DialogHeader>

        <form
          ref={formRef}
          onSubmit={submit}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        >
          <div className="space-y-4 px-5 py-5">
            {/* Branch selector bar: base <- head */}
            <div className="rounded-xl border border-border bg-muted/25 p-3">
              <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>{t("pullRequests.compareBranches")}</span>
                {loadingBranches && <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              </div>
              <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_auto_1fr]">
                <div>
                  <span className="mb-1 block text-[10px] uppercase tracking-wider text-muted-foreground">
                    {t("pullRequests.baseBranch")}
                  </span>
                  {allBranches.length > 0 ? (
                    <Select value={baseBranch} onValueChange={setBaseBranch}>
                      <SelectTrigger className="h-9 rounded-lg font-mono text-xs">
                        <SelectValue placeholder="main" />
                      </SelectTrigger>
                      <SelectContent>
                        {allBranches.map((b) => (
                          <SelectItem key={`base-${b}`} value={b} className="font-mono text-xs">
                            {b}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <input
                      value={baseBranch}
                      onChange={(e) => setBaseBranch(e.target.value)}
                      placeholder="main"
                      className="h-9 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-xs outline-none"
                    />
                  )}
                </div>

                <div className="hidden pt-4 text-muted-foreground sm:flex">
                  <LuArrowRight className="h-4 w-4 rotate-180" />
                </div>

                <div>
                  <span className="mb-1 block text-[10px] uppercase tracking-wider text-muted-foreground">
                    {t("pullRequests.headBranch")}
                  </span>
                  {allBranches.length > 1 ? (
                    <Select value={headBranch} onValueChange={setHeadBranch}>
                      <SelectTrigger className="h-9 rounded-lg font-mono text-xs">
                        <SelectValue placeholder={t("pullRequests.selectHeadBranch")} />
                      </SelectTrigger>
                      <SelectContent>
                        {allBranches.map((b) => (
                          <SelectItem key={`head-${b}`} value={b} className="font-mono text-xs">
                            {b}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <input
                      value={headBranch}
                      onChange={(e) => setHeadBranch(e.target.value)}
                      placeholder="feature/my-branch"
                      className="h-9 w-full rounded-lg border border-input bg-background px-2.5 font-mono text-xs outline-none"
                    />
                  )}
                </div>
              </div>

              {localStatus && headBranch && (
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={pushFirst}
                    onChange={(e) => setPushFirst(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-border accent-indigo-600"
                  />
                  <LuUpload className="h-3 w-3" />
                  <span>{t("pullRequests.pushBranchBeforePr", { branch: headBranch })}</span>
                </label>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="pr-title-input" className="text-xs font-medium text-muted-foreground">
                  {t("issues.titleLabel")}
                </label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  loading={generatingDesc}
                  disabled={
                    busy ||
                    generatingDesc ||
                    !headBranch.trim() ||
                    !baseBranch.trim() ||
                    headBranch.trim() === baseBranch.trim()
                  }
                  onClick={() => void handleGenerateWithAI()}
                  className="h-7 gap-1.5 border-indigo-500/35 bg-indigo-500/10 px-2.5 text-[11px] font-medium text-indigo-600 hover:bg-indigo-500/20 dark:text-indigo-300"
                >
                  <LuSparkles className="h-3 w-3" />
                  <span>{generatingDesc ? "Generating…" : "Generate with AI"}</span>
                </Button>
              </div>
              <input
                id="pr-title-input"
                value={title}
                maxLength={256}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t("pullRequests.titlePlaceholder")}
                className="h-10 w-full rounded-xl border border-input bg-background px-3.5 text-sm font-medium outline-none transition-colors placeholder:font-normal placeholder:text-muted-foreground focus-visible:border-indigo-500/60 focus-visible:ring-4 focus-visible:ring-indigo-500/10"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="pr-body-input" className="text-xs font-medium text-muted-foreground">
                  {t("issues.descriptionLabel")}
                </label>
                <div className="inline-flex gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5">
                  {([false, true] as const).map((isPreview) => (
                    <button
                      key={String(isPreview)}
                      type="button"
                      aria-pressed={preview === isPreview}
                      onClick={() => setPreview(isPreview)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
                        preview === isPreview
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {isPreview ? t("issues.preview") : t("issues.write")}
                    </button>
                  ))}
                </div>
              </div>
              {preview ? (
                <div className="h-[10rem] overflow-y-auto rounded-xl border border-input bg-background px-3.5 py-3">
                  {body.trim() ? (
                    <PrMarkdown>{body}</PrMarkdown>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("issues.nothingToPreview")}</p>
                  )}
                </div>
              ) : (
                <Textarea
                  id="pr-body-input"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder={t("pullRequests.bodyPlaceholder")}
                  className="h-[10rem] resize-none rounded-xl px-3.5 py-3 text-sm leading-relaxed"
                />
              )}
            </div>

            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-border bg-muted/15 px-3.5 py-2.5 text-xs">
              <input
                type="checkbox"
                checked={draft}
                onChange={(e) => setDraft(e.target.checked)}
                className="h-4 w-4 rounded border-border accent-indigo-600"
              />
              <div>
                <p className="font-medium text-foreground">{t("pullRequests.createAsDraft")}</p>
                <p className="text-[11px] text-muted-foreground">{t("pullRequests.createAsDraftDesc")}</p>
              </div>
            </label>

            {error && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-xs text-destructive"
              >
                <LuCircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border/70 bg-muted/15 px-5 py-3">
            <span className="hidden text-[11px] text-muted-foreground sm:block">
              {t("issues.createShortcut")}
            </span>
            <div className="ml-auto flex items-center gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
                {t("issues.cancel")}
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={!title.trim() || !headBranch.trim() || !baseBranch.trim()}
              >
                {busy
                  ? t("pullRequests.creatingPr")
                  : draft
                    ? t("pullRequests.createDraftPrBtn")
                    : t("pullRequests.createPrBtn")}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
