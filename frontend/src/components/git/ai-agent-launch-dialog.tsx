"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuBot,
  LuCheck,
  LuEye,
  LuGitBranch,
  LuInfo,
  LuLoaderCircle,
  LuPlay,
  LuSparkles,
  LuWrench,
  LuX,
} from "react-icons/lu";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  AGENT_DEFINITIONS,
  AgentBrandLogo,
  BYOS_PROVIDER_IDS,
  type AgentId,
} from "@/components/chat/cloud-agent-selector";
import useChatStore from "@/stores/chat";
import useModelStore from "@/stores/search-models";
import type { Model } from "@/types/model";
import type { AIStudioMode } from "@/stores/git-ai-sessions";
import { cn } from "@/lib/utils";

export interface AIAgentLaunchChoice {
  agentId: AgentId;
  agentLabel: string;
  model: string;
  modelLabel: string;
  instructions: string;
}

interface AIAgentLaunchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: AIStudioMode;
  /** e.g. "Issue #12" / "PR #4" */
  targetLabel: string;
  targetTitle?: string;
  branch?: string;
  onStart: (choice: AIAgentLaunchChoice) => void | Promise<void>;
}

const PREFS_KEY = "git-ai-launch-prefs";

function agentOfModel(m: Pick<Model, "name" | "provider_name" | "is_byos">): AgentId | null {
  const p = m.provider_name || "";
  if (p === "anthropic_sub" || m.name.includes("-byos-claude-")) return "anthropic_sub";
  if (p === "openai_sub" || m.name.includes("-byos-gpt-") || m.name.includes("-byos-codex-")) return "openai_sub";
  if (p === "antigravity_sub" || m.name.includes("-byos-antigravity-")) return "antigravity_sub";
  if (p === "opencode_sub" || m.name.includes("-byos-opencode-")) return "opencode_sub";
  if (!m.is_byos && !BYOS_PROVIDER_IDS.has(p)) return "neuron";
  return null;
}

function cleanModelLabel(m: Model): string {
  return (m.display_name || m.name).replace(/\s*\(BYOS\)\s*$/i, "").trim();
}

function readPrefs(): { agentId?: AgentId; model?: string } {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
  } catch {
    return {};
  }
}

const MODE_META: Record<AIStudioMode, { icon: typeof LuSparkles; review: boolean }> = {
  "issue-review": { icon: LuEye, review: true },
  "pr-review": { icon: LuEye, review: true },
  "issue-solve": { icon: LuSparkles, review: false },
  "pr-fix": { icon: LuWrench, review: false },
  "pr-fix-ci": { icon: LuWrench, review: false },
};

export function AIAgentLaunchDialog({
  open,
  onOpenChange,
  mode,
  targetLabel,
  targetTitle,
  branch,
  onStart,
}: AIAgentLaunchDialogProps) {
  const { t } = useTranslation("git");
  const { t: tl } = useTranslation("landing");
  const models = useModelStore((s) => s.models);
  const chatSelectedModel = useChatStore((s) => s.selectedModel);

  const [agentId, setAgentId] = useState<AgentId | null>(null);
  const [model, setModel] = useState<string>("");
  const [instructions, setInstructions] = useState("");
  const [starting, setStarting] = useState(false);

  // Refresh the model catalogue when the dialog opens (BYOS models only exist once fetched).
  useEffect(() => {
    if (open) void useModelStore.getState().fetchFirstPage();
  }, [open]);

  const modelsByAgent = useMemo(() => {
    const map = new Map<AgentId, Model[]>();
    const seen = new Set<string>();
    for (const m of models) {
      if (m.model_type && m.model_type !== "text") continue;
      const a = agentOfModel(m);
      if (!a) continue;
      const dedupeKey = `${a}::${cleanModelLabel(m).toLowerCase()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      map.set(a, [...(map.get(a) || []), m]);
    }
    return map;
  }, [models]);

  // Pick a sensible default each time the dialog opens: last choice → chat's agent → first connected one.
  useEffect(() => {
    if (!open) return;
    setInstructions("");
    setStarting(false);
    const prefs = readPrefs();
    const chatModel = models.find((m) => m.name === chatSelectedModel);
    const candidates: Array<AgentId | null | undefined> = [
      prefs.agentId,
      chatModel ? agentOfModel(chatModel) : null,
      ...AGENT_DEFINITIONS.map((a) => a.id),
    ];
    const nextAgent = candidates.find((a): a is AgentId => Boolean(a && modelsByAgent.get(a)?.length)) || null;
    setAgentId(nextAgent);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const agentModels = useMemo(() => (agentId ? modelsByAgent.get(agentId) || [] : []), [agentId, modelsByAgent]);

  // Keep the chosen model valid for the chosen agent.
  useEffect(() => {
    if (!agentId) return;
    if (agentModels.some((m) => m.name === model)) return;
    const prefs = readPrefs();
    const def = AGENT_DEFINITIONS.find((a) => a.id === agentId);
    const pick =
      agentModels.find((m) => m.name === prefs.model) ||
      agentModels.find((m) => m.name === chatSelectedModel) ||
      (def?.preferredModelSuffix ? agentModels.find((m) => m.name.endsWith(def.preferredModelSuffix!)) : undefined) ||
      agentModels[0];
    setModel(pick?.name || "");
  }, [agentId, agentModels, model, chatSelectedModel]);

  const meta = MODE_META[mode];
  const ModeIcon = meta.icon;
  const title = t(`aiLaunch.title.${mode}`, { target: targetLabel });
  const selectedModelObj = agentModels.find((m) => m.name === model);
  const selectedAgentDef = AGENT_DEFINITIONS.find((a) => a.id === agentId);

  const handleStart = async () => {
    if (!agentId || !selectedModelObj || !selectedAgentDef || starting) return;
    setStarting(true);
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ agentId, model }));
    } catch {
      // ignore
    }
    try {
      await onStart({
        agentId,
        agentLabel: tl(selectedAgentDef.labelKey, { defaultValue: selectedAgentDef.fallbackLabel }),
        model,
        modelLabel: cleanModelLabel(selectedModelObj),
        instructions: instructions.trim(),
      });
      onOpenChange(false);
    } finally {
      setStarting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !starting && onOpenChange(next)}>
      <DialogContent
        hideClose
        className="flex max-h-[calc(100dvh-2rem)] max-w-[600px] flex-col gap-0 overflow-hidden rounded-2xl border-border/80 p-0 sm:rounded-2xl"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void handleStart();
          }
        }}
      >
        {/* Header */}
        <div className="relative shrink-0 overflow-hidden border-b border-border/70 bg-gradient-to-br from-indigo-500/[0.14] via-purple-500/[0.07] to-transparent px-6 pb-5 pt-6">
          <div
            aria-hidden
            className="pointer-events-none absolute -right-16 -top-20 h-48 w-48 rounded-full bg-purple-500/20 blur-3xl"
          />
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            disabled={starting}
            aria-label={t("aiLaunch.close")}
            className="absolute right-4 top-4 inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <LuX className="h-4 w-4" />
          </button>
          <div className="relative flex items-start gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 text-white shadow-lg shadow-indigo-500/25">
              <ModeIcon className="h-5 w-5" />
            </span>
            <div className="min-w-0 pr-8">
              <DialogTitle className="text-base font-semibold tracking-tight text-foreground">{title}</DialogTitle>
              <DialogDescription className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t(`aiLaunch.subtitle.${mode}`)}
              </DialogDescription>
              {(targetTitle || branch) && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {targetTitle && (
                    <span className="max-w-[320px] truncate rounded-md border border-border/70 bg-background/70 px-2 py-0.5 text-[11px] font-medium text-foreground/90">
                      {targetTitle}
                    </span>
                  )}
                  {branch && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/70 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                      <LuGitBranch className="h-3 w-3 text-indigo-500" />
                      {branch}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Agent */}
          <section className="space-y-2.5">
            <h4 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-500/15 text-[10px] font-bold text-indigo-500">1</span>
              {t("aiLaunch.agent")}
            </h4>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {AGENT_DEFINITIONS.map((agent) => {
                const count = modelsByAgent.get(agent.id)?.length || 0;
                const available = count > 0;
                const selected = agentId === agent.id;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    disabled={!available}
                    onClick={() => setAgentId(agent.id)}
                    className={cn(
                      "group relative flex items-center gap-3 rounded-xl border p-2.5 text-left transition-all duration-150",
                      selected
                        ? "border-indigo-500/60 bg-indigo-500/[0.08] ring-1 ring-indigo-500/30"
                        : "border-border/70 bg-background/40 hover:border-foreground/20 hover:bg-muted/40",
                      !available && "cursor-not-allowed opacity-45 hover:border-border/70 hover:bg-background/40"
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border",
                        agent.accentClasses
                      )}
                    >
                      <AgentBrandLogo id={agent.id} size={18} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold leading-tight text-foreground">
                        {tl(agent.labelKey, { defaultValue: agent.fallbackLabel })}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                        {available
                          ? t("aiLaunch.modelCount", { count })
                          : t("aiLaunch.notConnected")}
                      </span>
                    </span>
                    {selected && (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500 text-white">
                        <LuCheck className="h-3 w-3" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {AGENT_DEFINITIONS.some((a) => !modelsByAgent.get(a.id)?.length) && (
              <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <LuInfo className="h-3.5 w-3.5" />
                {t("aiLaunch.noAgents")}
              </p>
            )}
          </section>

          {/* Model */}
          <section className="space-y-2.5">
            <h4 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-500/15 text-[10px] font-bold text-indigo-500">2</span>
              {t("aiLaunch.model")}
            </h4>
            {agentModels.length > 0 ? (
              <div
                role="radiogroup"
                aria-label={t("aiLaunch.model")}
                className="max-h-[188px] space-y-1 overflow-y-auto rounded-xl border border-border/70 bg-muted/20 p-1.5"
              >
                {agentModels.map((m) => {
                  const selected = m.name === model;
                  return (
                    <button
                      key={m.name}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setModel(m.name)}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                        selected
                          ? "bg-background text-foreground shadow-sm ring-1 ring-indigo-500/40"
                          : "text-foreground/85 hover:bg-background/70"
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                          selected ? "border-indigo-500 bg-indigo-500" : "border-muted-foreground/40"
                        )}
                      >
                        {selected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{cleanModelLabel(m)}</span>
                      {m.is_free_tier && (
                        <span className="shrink-0 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                          {t("aiLaunch.free")}
                        </span>
                      )}
                      {m.is_reasoning && (
                        <span className="shrink-0 rounded-md border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {t("aiLaunch.reasoning")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-border/80 px-3 py-4 text-center text-xs text-muted-foreground">
                {t("aiLaunch.pickAgentFirst")}
              </div>
            )}
          </section>

          {/* Extra instructions */}
          <section className="space-y-2.5">
            <h4 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-indigo-500/15 text-[10px] font-bold text-indigo-500">3</span>
              {t("aiLaunch.instructions")}
              <span className="font-normal normal-case tracking-normal text-muted-foreground/70">
                {t("aiLaunch.optional")}
              </span>
            </h4>
            <textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              rows={3}
              placeholder={t(meta.review ? "aiLaunch.instructionsPlaceholderReview" : "aiLaunch.instructionsPlaceholderWork")}
              className="w-full resize-none rounded-xl border border-border/80 bg-background px-3.5 py-3 text-sm leading-relaxed outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-indigo-500/60 focus:ring-2 focus:ring-indigo-500/15"
            />
          </section>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-col-reverse gap-3 border-t border-border/70 bg-muted/20 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted-foreground sm:max-w-[290px]">
            <LuBot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
            {t("aiLaunch.backgroundNote")}
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={starting} className="h-9 text-xs">
              {t("aiLaunch.cancel")}
            </Button>
            <Button
              size="sm"
              onClick={() => void handleStart()}
              disabled={!agentId || !selectedModelObj || starting}
              className="h-9 gap-1.5 bg-gradient-to-r from-indigo-500 to-purple-600 px-4 text-xs font-semibold text-white shadow-md shadow-indigo-500/20 hover:from-indigo-600 hover:to-purple-700"
            >
              {starting ? <LuLoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <LuPlay className="h-3.5 w-3.5" />}
              {t(meta.review ? "aiLaunch.startReview" : "aiLaunch.startAgent")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
