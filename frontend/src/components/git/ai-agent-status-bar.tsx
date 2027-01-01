"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuArrowRight,
  LuChevronDown,
  LuCircleAlert,
  LuCircleCheck,
  LuCircleStop,
  LuLoaderCircle,
  LuSquare,
  LuX,
} from "react-icons/lu";
import { PrMarkdown } from "@/components/git/pr-markdown";
import useGitAISessionsStore, {
  cancelGitAISession,
  isGitAIReviewMode,
  isGitAISessionActiveStatus,
  useSyncGitAISessions,
} from "@/stores/git-ai-sessions";
import { cn } from "@/lib/utils";

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Slim status bar pinned to the bottom of an Issue / Pull Request page while a background agent
 * runs ("Agent working…", "Agent reviewing…"), then shows the outcome until dismissed.
 */
export function AIAgentStatusBar({
  sessionKey,
  repoKey,
  onFinished,
  onViewThread,
  hideWhen,
}: {
  sessionKey: string;
  repoKey?: string;
  /** Called once when the run completes, e.g. to reload comments the agent posted. */
  onFinished?: () => void;
  /** Jump directly to the inline AI thread (e.g. from PR Files Changed / Checks tabs). */
  onViewThread?: () => void;
  /** Suppresses the floating bar when the inline AI thread is already visible. */
  hideWhen?: boolean;
}) {
  const { t } = useTranslation("git");
  const session = useGitAISessionsStore((s) => s.sessions[sessionKey]);
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useSyncGitAISessions(repoKey);

  const active = isGitAISessionActiveStatus(session?.status);
  const review = isGitAIReviewMode(session?.mode);

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);

  const prevStatus = useRef({ key: sessionKey, status: session?.status });
  const onFinishedRef = useRef(onFinished);
  onFinishedRef.current = onFinished;
  useEffect(() => {
    const prev = prevStatus.current;
    prevStatus.current = { key: sessionKey, status: session?.status };
    if (
      !hideWhen &&
      prev.key === sessionKey &&
      isGitAISessionActiveStatus(prev.status) &&
      session?.status === "completed"
    ) {
      onFinishedRef.current?.();
    }
  }, [hideWhen, sessionKey, session?.status]);

  useEffect(() => setExpanded(false), [session?.startedAt]);

  if (!session || !session.barVisible || hideWhen) return null;

  const target =
    session.kind === "issue"
      ? t("aiLaunch.issueTarget", { number: session.number })
      : t("aiLaunch.prTarget", { number: session.number });

  const headline = active
    ? t(review ? "aiLaunch.bar.reviewing" : "aiLaunch.bar.working", { target })
    : session.status === "completed"
      ? t(review ? "aiLaunch.bar.reviewDone" : "aiLaunch.bar.workDone", { target })
      : session.status === "error"
        ? t("aiLaunch.bar.failed", { target })
        : t("aiLaunch.bar.stopped", { target });

  const detail = active
    ? session.status === "preparing"
      ? t("aiLaunch.bar.starting")
      : session.phaseLabel || t(review ? "aiLaunch.bar.readingCode" : "aiLaunch.bar.thinking")
    : session.status === "error"
      ? session.errorMessage
      : session.status === "completed"
        ? t(review ? "aiLaunch.bar.reviewDoneHint" : "aiLaunch.bar.workDoneHint")
        : null;

  const canExpand = !active && Boolean(session.summary);

  return (
    <div className="pointer-events-none sticky bottom-4 z-30 mt-6 flex justify-center">
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "pointer-events-auto w-full max-w-3xl overflow-hidden rounded-2xl border bg-card/95 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.45)] backdrop-blur-xl transition-colors",
          active && "border-indigo-500/35",
          session.status === "completed" && "border-emerald-500/35",
          session.status === "error" && "border-rose-500/35",
          session.status === "canceled" && "border-border"
        )}
      >
        {active && (
          <div className="h-0.5 w-full overflow-hidden bg-indigo-500/10">
            <div className="h-full w-1/3 animate-[ai-bar-slide_1.6s_ease-in-out_infinite] rounded-full bg-gradient-to-r from-indigo-500 via-purple-500 to-indigo-500" />
          </div>
        )}
        <div className="flex items-center gap-3 px-4 py-2.5">
          <span
            className={cn(
              "flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
              active && "bg-gradient-to-br from-indigo-500 to-purple-600 text-white shadow-md shadow-indigo-500/30",
              session.status === "completed" && "bg-emerald-500/15 text-emerald-500",
              session.status === "error" && "bg-rose-500/15 text-rose-500",
              session.status === "canceled" && "bg-muted text-muted-foreground"
            )}
          >
            {active ? (
              <LuLoaderCircle className="h-4 w-4 animate-spin" />
            ) : session.status === "completed" ? (
              <LuCircleCheck className="h-4 w-4" />
            ) : session.status === "error" ? (
              <LuCircleAlert className="h-4 w-4" />
            ) : (
              <LuCircleStop className="h-4 w-4" />
            )}
          </span>

          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-foreground">{headline}</p>
            {detail && (
              <p
                className={cn(
                  "truncate text-[11px]",
                  active ? "font-mono text-indigo-600 dark:text-indigo-400" : "text-muted-foreground",
                  session.status === "error" && "text-rose-600 dark:text-rose-400"
                )}
              >
                {detail}
              </p>
            )}
          </div>

          {(session.agentLabel || session.modelLabel) && (
            <span className="hidden shrink-0 items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground md:inline-flex">
              {session.agentLabel}
              {session.agentLabel && session.modelLabel && <span className="opacity-50">·</span>}
              <span className="max-w-[160px] truncate">{session.modelLabel}</span>
            </span>
          )}

          {active && (
            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
              {formatElapsed(now - session.startedAt)}
            </span>
          )}

          {onViewThread && (
            <button
              type="button"
              onClick={onViewThread}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2.5 text-[11px] font-medium text-indigo-600 transition-colors hover:bg-indigo-500/20 dark:text-indigo-300"
            >
              <span>View AI Thread</span>
              <LuArrowRight className="h-3 w-3" />
            </button>
          )}

          {canExpand && !onViewThread && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {t("aiLaunch.bar.details")}
              <LuChevronDown className={cn("h-3.5 w-3.5 transition-transform", expanded && "rotate-180")} />
            </button>
          )}

          {active ? (
            <button
              type="button"
              onClick={() => void cancelGitAISession(sessionKey)}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 text-[11px] font-medium text-rose-600 transition-colors hover:bg-rose-500/20 dark:text-rose-400"
            >
              <LuSquare className="h-2.5 w-2.5 fill-current" />
              {t("aiLaunch.bar.stop")}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => useGitAISessionsStore.getState().setBarVisible(sessionKey, false)}
              aria-label={t("aiLaunch.close")}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <LuX className="h-4 w-4" />
            </button>
          )}
        </div>

        {canExpand && expanded && (
          <div className="max-h-[min(320px,45vh)] overflow-y-auto border-t border-border/70 bg-muted/10 px-5 py-4">
            <PrMarkdown>{session.summary || ""}</PrMarkdown>
          </div>
        )}
      </div>
    </div>
  );
}
