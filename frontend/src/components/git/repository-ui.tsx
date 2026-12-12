"use client";

import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  LuArrowRight,
  LuCircleCheck,
  LuCircleDot,
  LuCircleX,
  LuGitBranch,
  LuGitMerge,
  LuGitPullRequest,
  LuGitPullRequestDraft,
  LuInbox,
  LuMessageSquareWarning,
  LuThumbsUp,
  LuTriangleAlert,
} from "react-icons/lu";
import { Skeleton } from "@/components/ui/skeleton";
import type { PullRequest, PullRequestStatusSummary } from "@/lib/repository-api";
import { formatRepositoryTime } from "@/lib/git-display";
import { cn } from "@/lib/utils";

export { labelChipStyle, mergeReadiness, type MergeReadiness } from "@/lib/git-display";

export function PullStatus({ state }: { state: PullRequest["state"] }) {
  const { t } = useTranslation("git");
  const Icon = state === "merged" ? LuGitMerge : state === "draft" ? LuGitPullRequestDraft : LuGitPullRequest;
  const label =
    state === "open"
      ? t("status.open")
      : state === "merged"
        ? t("status.merged")
        : state === "closed"
          ? t("status.closed")
          : state === "draft"
            ? t("status.draft")
            : state;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium capitalize",
      state === "open" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" :
      state === "merged" ? "bg-violet-500/10 text-violet-700 dark:text-violet-400" :
      state === "closed" ? "bg-rose-500/10 text-rose-700 dark:text-rose-400" : "bg-muted text-muted-foreground")}
    >
      <Icon aria-hidden className="h-3.5 w-3.5" />{label}
    </span>
  );
}

export function BranchComparison({ head, base }: { head: string; base: string }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono text-[11px] text-muted-foreground" title={`${head} → ${base}`}>
      <LuGitBranch aria-hidden className="h-3 w-3 shrink-0 opacity-70" />
      <span className="min-w-0 truncate text-foreground/75">{head}</span>
      <LuArrowRight aria-hidden className="h-3 w-3 shrink-0 opacity-50" />
      <span className="min-w-0 truncate">{base}</span>
    </span>
  );
}

const AVATAR_TONES = [
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
  "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300",
];

/** Small round avatar that falls back to a tinted initial when the image is missing or fails. */
export function UserAvatar({ name, src, className, title }: { name: string; src?: string | null; className?: string; title?: string }) {
  const [failed, setFailed] = useState(false);
  const base = cn("inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full", className);
  if (src && !failed) {
    return <img src={src} alt={name} title={title} loading="lazy" onError={() => setFailed(true)} className={cn(base, "object-cover")} />;
  }
  const clean = name.replace(/\[bot\]$/i, "").trim();
  let hash = 0;
  for (const ch of clean) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return (
    <span role="img" aria-label={name} title={title} className={cn(base, "text-[9px] font-semibold uppercase leading-none", AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length])}>
      {clean.charAt(0) || "?"}
    </span>
  );
}

export function RepositoryTimestamp({ value, prefix = "" }: { value: string; prefix?: string }) {
  const { i18n } = useTranslation("git");
  const locale = i18n.resolvedLanguage || "en";
  const label = formatRepositoryTime(value, locale);
  if (!label) return null;
  return <time dateTime={value} title={new Date(value).toLocaleString(locale)}>{prefix}{label}</time>;
}

const SIGNAL_CLASS = "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium";

/** CI, review and conflict badges for a pull request row. Renders nothing when unknown. */
export function PullSignals({ status, draft }: { status?: PullRequestStatusSummary; draft?: boolean }) {
  const { t } = useTranslation("git");
  const items: ReactNode[] = [];
  if (draft) {
    items.push(
      <span key="draft" className={cn(SIGNAL_CLASS, "bg-muted text-muted-foreground")}>
        <LuGitPullRequestDraft aria-hidden className="h-3 w-3" />
        {t("status.draft")}
      </span>
    );
  }
  if (status?.conflicts) {
    items.push(
      <span key="conflicts" className={cn(SIGNAL_CLASS, "bg-amber-500/10 text-amber-700 dark:text-amber-400")}>
        <LuTriangleAlert aria-hidden className="h-3 w-3" />
        {t("pullRequests.signals.conflicts")}
      </span>
    );
  }
  if (status?.checks === "failure") {
    items.push(
      <span key="checks" className={cn(SIGNAL_CLASS, "bg-rose-500/10 text-rose-700 dark:text-rose-400")}>
        <LuCircleX aria-hidden className="h-3 w-3" />
        {t("pullRequests.signals.checksFailing")}
      </span>
    );
  } else if (status?.checks === "pending") {
    items.push(
      <span key="checks" className={cn(SIGNAL_CLASS, "bg-amber-500/10 text-amber-700 dark:text-amber-400")}>
        <LuCircleDot aria-hidden className="h-3 w-3 motion-safe:animate-pulse" />
        {t("pullRequests.signals.checksPending")}
      </span>
    );
  } else if (status?.checks === "success") {
    items.push(
      <span key="checks" className={cn(SIGNAL_CLASS, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400")}>
        <LuCircleCheck aria-hidden className="h-3 w-3" />
        {t("pullRequests.signals.checksPassing")}
      </span>
    );
  }
  if (status?.review === "approved") {
    items.push(
      <span key="review" className={cn(SIGNAL_CLASS, "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400")}>
        <LuThumbsUp aria-hidden className="h-3 w-3" />
        {t("pullRequests.signals.approved")}
      </span>
    );
  } else if (status?.review === "changes_requested") {
    items.push(
      <span key="review" className={cn(SIGNAL_CLASS, "bg-rose-500/10 text-rose-700 dark:text-rose-400")}>
        <LuMessageSquareWarning aria-hidden className="h-3 w-3" />
        {t("pullRequests.signals.changesRequested")}
      </span>
    );
  } else if (status?.review === "review_required") {
    items.push(
      <span key="review" className={cn(SIGNAL_CLASS, "bg-sky-500/10 text-sky-700 dark:text-sky-400")}>
        <LuCircleDot aria-hidden className="h-3 w-3" />
        {t("pullRequests.signals.reviewRequired")}
      </span>
    );
  }
  if (!items.length) return null;
  return <span className="inline-flex flex-wrap items-center gap-1.5">{items}</span>;
}

export function RepositoryEmptyState({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-card/50 px-5 py-12 text-center">
      <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-background text-muted-foreground"><LuInbox aria-hidden className="h-5 w-5" /></span>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-2 max-w-xs text-xs leading-relaxed text-muted-foreground">{description}</p>
      {children && <div className="mt-5">{children}</div>}
    </div>
  );
}

export function RepositoryLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="overflow-hidden rounded-xl border border-border bg-card">
      <span className="sr-only">{label}</span>
      {Array.from({ length: 3 }, (_, index) => <div key={index} aria-hidden className="flex gap-3 border-b border-border/60 p-5 last:border-0">
        <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
        <div className="min-w-0 flex-1 space-y-3"><Skeleton className={cn("h-3.5", index === 1 ? "w-3/5" : "w-4/5")} /><Skeleton className="h-2.5 w-2/5" /></div>
      </div>)}
    </div>
  );
}
