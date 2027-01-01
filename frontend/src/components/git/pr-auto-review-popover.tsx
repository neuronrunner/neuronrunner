"use client";

import { useEffect, useRef, useState } from "react";
import {
  LuBot,
  LuCheck,
  LuCircleAlert,
  LuCopy,
  LuExternalLink,
  LuLoaderCircle,
  LuUser,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { toaster } from "@/components/ui/toaster";
import {
  getAutoReviewConfig,
  repositoryError,
  updateAutoReviewConfig,
  type GitHubPRAutoReviewConfigData,
} from "@/lib/repository-api";
import { cn } from "@/lib/utils";

interface PrAutoReviewPopoverProps {
  apiUuid?: string;
  repoPath?: string;
  repoSlug?: string;
  repoName?: string;
}

export function PrAutoReviewPopover({
  apiUuid,
  repoPath,
  repoSlug,
  repoName,
}: PrAutoReviewPopoverProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [config, setConfig] = useState<GitHubPRAutoReviewConfigData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const canConfigure = Boolean(apiUuid && (repoPath || repoSlug));

  useEffect(() => {
    if (!canConfigure || !apiUuid) {
      setConfig(null);
      setLoadError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    getAutoReviewConfig(apiUuid, repoPath || "", controller.signal, repoSlug)
      .then((res) => {
        if (!controller.signal.aborted) {
          setConfig(res);
          setLoadError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setConfig(null);
          setLoadError(repositoryError(err));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [canConfigure, apiUuid, repoPath, repoSlug]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  if (!canConfigure || !apiUuid) return null;

  const patchConfig = async (
    patch: Partial<{
      enabled: boolean;
      post_to_github: boolean;
      review_on_push: boolean;
      skip_drafts: boolean;
      allow_comment_commands: boolean;
    }>,
  ) => {
    if (saving || loading) return;
    setSaving(true);
    try {
      const updated = await updateAutoReviewConfig(apiUuid, {
        path: repoPath || "",
        repo: repoSlug,
        ...patch,
      });
      setConfig(updated);
      setLoadError(null);
      if (typeof patch.enabled === "boolean") {
        toaster.create({
          title: patch.enabled
            ? `Auto-Review enabled for ${updated.repository}`
            : `Auto-Review disabled for ${updated.repository}`,
          description:
            patch.enabled && !updated.webhook_registered
              ? "Configure the webhook URL in GitHub repo settings if automatic hook registration was skipped."
              : undefined,
          type: "success",
        });
      }
    } catch (err) {
      toaster.create({ title: repositoryError(err), type: "error" });
    } finally {
      setSaving(false);
    }
  };

  const isEnabled = Boolean(config?.enabled);

  return (
    <div ref={containerRef} className="relative">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "gap-2 rounded-lg text-xs",
          isEnabled && "border-emerald-500/35 bg-emerald-500/[0.06] text-foreground",
        )}
        title="Configure automated GitHub Pull Request AI reviews"
      >
        <span
          className={cn(
            "h-2 w-2 rounded-full",
            isEnabled ? "bg-emerald-500" : "bg-muted-foreground/40",
          )}
        />
        <span className="hidden sm:inline">Auto-Review</span>
        <LuBot className="h-3.5 w-3.5 sm:hidden" />
      </Button>

      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-80 overflow-hidden rounded-2xl border border-border bg-popover p-4 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-foreground">GitHub Auto-Review</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                Automatically review new PRs in{" "}
                <span className="font-mono text-foreground/80">
                  {config?.repository || repoName || "this repo"}
                </span>{" "}
                with a single updated bug summary.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={isEnabled}
              disabled={saving || loading}
              onClick={() => void patchConfig({ enabled: !isEnabled })}
              className={cn(
                "relative mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors disabled:opacity-50",
                isEnabled
                  ? "border-emerald-500 bg-emerald-500"
                  : "border-border bg-muted",
              )}
            >
              <span
                className={cn(
                  "inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform",
                  isEnabled ? "translate-x-4" : "translate-x-0.5",
                )}
              />
            </button>
          </div>

          {loading && !config ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
              <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" />
              <span>Loading settings…</span>
            </div>
          ) : (
            <div className="mt-3.5 space-y-2 border-t border-border/70 pt-3">
              {(
                [
                  {
                    key: "post_to_github" as const,
                    label: "Post living summary & bugs to GitHub",
                    checked: config?.post_to_github ?? true,
                  },
                  {
                    key: "review_on_push" as const,
                    label: "Re-review on new commits",
                    checked: config?.review_on_push ?? true,
                  },
                  {
                    key: "skip_drafts" as const,
                    label: "Skip draft pull requests",
                    checked: config?.skip_drafts ?? true,
                  },
                  {
                    key: "allow_comment_commands" as const,
                    label: "Trigger on @neuronrunner review",
                    checked: config?.allow_comment_commands ?? true,
                  },
                ] as const
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-1 text-xs text-foreground/90 hover:bg-muted/40"
                >
                  <span>{item.label}</span>
                  <input
                    type="checkbox"
                    checked={item.checked}
                    disabled={saving || loading}
                    onChange={(e) => void patchConfig({ [item.key]: e.target.checked })}
                    className="h-3.5 w-3.5 rounded accent-foreground"
                  />
                </label>
              ))}

              {/* Bot Identity & Webhook Status Footer */}
              <div className="mt-2 space-y-2 border-t border-border/70 pt-2.5 text-[11px] text-muted-foreground">
                {config?.bot_installed ? (
                  <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-2.5 py-1.5 text-emerald-600 dark:text-emerald-400">
                    <LuBot className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate font-medium">
                      Posting as {config.bot_login || "neuronrunner[bot]"}
                    </span>
                  </div>
                ) : config?.bot_configured && config?.bot_install_url ? (
                  <div className="space-y-1.5 rounded-lg border border-border/70 bg-muted/35 p-2">
                    <p className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                      <LuUser className="h-3 w-3 shrink-0" />
                      <span>Using your GitHub account until the bot app is installed.</span>
                    </p>
                    <a
                      href={config.bot_install_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-foreground px-2.5 py-1 text-[11px] font-medium text-background transition-opacity hover:opacity-90"
                    >
                      <LuBot className="h-3 w-3 shrink-0" />
                      <span>Install {config.bot_login || "neuronrunner[bot]"}</span>
                      <LuExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  </div>
                ) : (
                  <p className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                    <LuUser className="h-3 w-3 shrink-0" />
                    <span>Posting via your GitHub account (manual approvals always use your account).</span>
                  </p>
                )}

                {config?.webhook_registered ? (
                  <p className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                    <LuCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {config.bot_installed ? "GitHub App webhook active" : "GitHub webhook active"}
                    </span>
                  </p>
                ) : isEnabled && config?.webhook_url ? (
                  <div className="space-y-1">
                    <p className="text-[10px] text-muted-foreground">
                      Webhook URL (auto-registered on HTTPS repos with admin access):
                    </p>
                    <div className="flex items-center gap-1 rounded-lg border border-border bg-muted/40 px-2 py-1">
                      <span className="min-w-0 flex-1 truncate font-mono text-[10px]">
                        {config.webhook_url}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard
                            ?.writeText(config.webhook_url || "")
                            .then(() => {
                              setCopiedWebhook(true);
                              window.setTimeout(() => setCopiedWebhook(false), 1800);
                            })
                            .catch(() => {
                              toaster.create({ title: "Could not copy webhook URL", type: "error" });
                            });
                        }}
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                        title="Copy webhook URL"
                      >
                        {copiedWebhook ? (
                          <LuCheck className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <LuCopy className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>
                ) : null}

                {config?.last_reviewed_pr && (
                  <p>Last auto-reviewed PR #{config.last_reviewed_pr}</p>
                )}

                {(loadError || config?.last_error) && (
                  <p className="flex items-start gap-1.5 text-rose-600 dark:text-rose-400">
                    <LuCircleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="line-clamp-2">{loadError || config?.last_error}</span>
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
