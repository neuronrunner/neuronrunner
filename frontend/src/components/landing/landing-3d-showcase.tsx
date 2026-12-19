"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import type { IconType } from "react-icons";
import {
  LuArrowLeft,
  LuArrowRight,
  LuArrowUp,
  LuArrowUpRight,
  LuBrain,
  LuBug,
  LuCheck,
  LuChevronDown,
  LuChevronRight,
  LuChevronUp,
  LuChevronsUpDown,
  LuCircleDot,
  LuCode,
  LuCopy,
  LuEllipsis,
  LuExpand,
  LuFileCode,
  LuFileCode2,
  LuFileText,
  LuFolder,
  LuFolderCode,
  LuFolderOpen,
  LuGitBranch,
  LuGitCompare,
  LuGitPullRequest,
  LuGlobe,
  LuLoader,
  LuMic,
  LuMonitor,
  LuPanelLeftClose,
  LuPanelLeftOpen,
  LuPanelRightClose,
  LuPaperclip,
  LuPlug,
  LuPlus,
  LuRefreshCw,
  LuRocket,
  LuRotateCw,
  LuServer,
  LuSettings2,
  LuSquare,
  LuTerminal,
  LuUndo2,
  LuWrench,
} from "react-icons/lu";
import {
  AntigravityBrandLogo,
  ClaudeBrandLogo,
  OpenAICodexBrandLogo,
} from "@/components/brand-logos";
import { ChatLoadingDots } from "@/components/loading-dots";
import NeuronLogo from "@/components/neuron-logo";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ */
/* Types & Constants                                                   */
/* ------------------------------------------------------------------ */

type ToolId = "files" | "git" | "browser" | "desktop" | "terminal";
type PreviewAgentId = "neuron" | "claude" | "codex" | "antigravity";

export interface NeuronAnimationController {
  seek: (sec: number) => void;
  play: () => void;
  pause: () => void;
  getTime: () => number;
}

declare global {
  interface Window {
    neuronAnimation?: NeuronAnimationController;
  }
}

const DURATION = 36.0;
const BAR_TARGETS = [38, 52, 44, 66, 58, 80, 72, 94];

const MONO = "font-mono";

const TOOLS = [
  {
    id: "files",
    labelKey: "preview.tools.files",
    icon: LuFolderOpen,
    iconColor: "text-indigo-400",
    seekTime: 13.0,
  },
  {
    id: "git",
    labelKey: "preview.tools.git",
    icon: LuGitBranch,
    iconColor: "text-amber-500",
    seekTime: 27.0,
  },
  {
    id: "browser",
    labelKey: "preview.tools.browser",
    icon: LuGlobe,
    iconColor: "text-sky-500",
    seekTime: 21.8,
  },
  {
    id: "desktop",
    labelKey: "preview.tools.desktop",
    icon: LuMonitor,
    iconColor: "text-violet-400",
    seekTime: 24.8,
  },
  {
    id: "terminal",
    labelKey: "preview.tools.terminal",
    icon: LuTerminal,
    iconColor: "text-emerald-500",
    seekTime: 17.5,
  },
] as const satisfies readonly {
  id: ToolId;
  labelKey: string;
  icon: IconType;
  iconColor: string;
  seekTime: number;
}[];

const PREVIEW_AGENTS = [
  {
    id: "neuron",
    labelKey: "home.agentSelector.agents.neuron.name",
    descKey: "home.agentSelector.agents.neuron.desc",
    modelName: "Kimi K3.1 Pro",
    connected: true,
    modelCount: undefined as number | undefined,
    accentClasses:
      "border-foreground/15 bg-gradient-to-br from-foreground/[0.09] to-foreground/[0.03] text-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)]",
  },
  {
    id: "claude",
    labelKey: "home.agentSelector.agents.claude.name",
    descKey: "home.agentSelector.agents.claude.desc",
    modelName: "Claude Fable 5.2",
    connected: true,
    modelCount: 3 as number | undefined,
    accentClasses:
      "border-[#D97757]/30 bg-gradient-to-br from-[#D97757]/[0.16] to-[#D97757]/[0.05] text-[#D97757] shadow-[inset_0_1px_0_0_rgba(217,119,87,0.18)]",
  },
  {
    id: "codex",
    labelKey: "home.agentSelector.agents.codex.name",
    descKey: "home.agentSelector.agents.codex.desc",
    modelName: "GPT-6 Astra",
    connected: true,
    modelCount: 4 as number | undefined,
    accentClasses:
      "border-foreground/15 bg-gradient-to-br from-foreground/[0.09] to-foreground/[0.03] text-foreground shadow-[inset_0_1px_0_0_rgba(255,255,255,0.08)]",
  },
  {
    id: "antigravity",
    labelKey: "home.agentSelector.agents.antigravity.name",
    descKey: "home.agentSelector.agents.antigravity.desc",
    modelName: "Gemini 4 Hydrogen",
    connected: false,
    modelCount: undefined as number | undefined,
    accentClasses:
      "border-blue-500/25 bg-gradient-to-br from-blue-500/[0.14] via-indigo-500/[0.08] to-amber-500/[0.08] shadow-[inset_0_1px_0_0_rgba(96,165,250,0.18)]",
  },
] as const;

const DIFF_FILES = [
  { path: "src/app/page.tsx", additions: 48, deletions: 12 },
  { path: "src/components/chart.tsx", additions: 54, deletions: 0 },
  { path: "src/lib/analytics.ts", additions: 32, deletions: 0 },
] as const;

const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const seg = (now: number, start: number, end: number) =>
  clamp((now - start) / (end - start), 0, 1);
const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3);
const easeInCubic = (x: number) => x * x * x;

// Exact PROMPT_TRANSITION_DURATION easing from prompt-transition.ts: cubic-bezier(0.32, 0, 0.2, 1)
function easePromptHandoff(t: number): number {
  const x = clamp(t, 0, 1);
  if (x <= 0 || x >= 1) return x;
  const x1 = 0.32;
  const x2 = 0.2;
  let u = x;
  for (let i = 0; i < 6; i++) {
    const inv = 1 - u;
    const xu = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
    const dx =
      3 * inv * inv * x1 +
      6 * inv * u * (x2 - x1) +
      3 * u * u * (1 - x2);
    if (Math.abs(dx) < 1e-6) break;
    u = clamp(u - (xu - x) / dx, 0, 1);
  }
  const inv = 1 - u;
  return 3 * inv * u * u + u * u * u;
}

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* ------------------------------------------------------------------ */
/* Shared Visual Sub-Components (1-to-1 with Real App UI)              */
/* ------------------------------------------------------------------ */

function PreviewAgentLogo({ id, size = 14 }: { id: PreviewAgentId; size?: number }) {
  if (id === "neuron") {
    return <NeuronLogo size={size} variant="symbol" className="text-foreground" />;
  }
  const cls = size <= 16 ? "h-3.5 w-3.5" : "h-[18px] w-[18px]";
  if (id === "claude") return <ClaudeBrandLogo className={cls} />;
  if (id === "codex") return <OpenAICodexBrandLogo className={cls} />;
  return <AntigravityBrandLogo className={cls} />;
}

function IconBadge({
  children,
  tone,
}: {
  children: ReactNode;
  tone: "indigo" | "emerald" | "violet" | "cyan";
}) {
  const tones = {
    indigo: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
    emerald: "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
    violet: "bg-violet-500/12 text-violet-600 dark:text-violet-300",
    cyan: "bg-cyan-500/12 text-cyan-600 dark:text-cyan-300",
  };
  return (
    <span
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg",
        tones[tone]
      )}
    >
      {children}
    </span>
  );
}

function SidebarNavItem({
  icon: Icon,
  label,
}: {
  icon: IconType;
  label: string;
}) {
  return (
    <div className="flex h-7 items-center gap-2.5 rounded-lg px-2.5 text-[11.5px] font-medium text-foreground/90">
      <Icon className="h-3.5 w-3.5 shrink-0 text-foreground/80" />
      <span className="truncate">{label}</span>
    </div>
  );
}

function TreeRow({
  depth = 0,
  icon: Icon,
  label,
  active,
  open,
  folder,
  badge,
}: {
  depth?: number;
  icon?: IconType;
  label: string;
  active?: boolean;
  open?: boolean;
  folder?: boolean;
  badge?: "M" | "A";
}) {
  return (
    <div
      className={cn(
        "flex h-6 items-center gap-1.5 rounded px-1.5 text-[11px] transition-colors duration-200",
        active
          ? "bg-accent font-medium text-accent-foreground"
          : "text-foreground/85"
      )}
      style={{ paddingLeft: 6 + depth * 14 }}
    >
      {folder ? (
        open ? (
          <LuChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        ) : (
          <LuChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
        )
      ) : (
        <span className="w-3 shrink-0" />
      )}
      {Icon ? (
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0",
            folder ? "text-amber-500" : "text-sky-500"
          )}
        />
      ) : null}
      <span
        className={cn(
          MONO,
          "min-w-0 flex-1 truncate",
          badge === "M" && "text-amber-600 dark:text-amber-400",
          badge === "A" && "text-emerald-600 dark:text-emerald-400"
        )}
      >
        {label}
      </span>
      {badge && (
        <span
          className={cn(
            MONO,
            "text-[9.5px] font-semibold",
            badge === "A"
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-amber-600 dark:text-amber-400"
          )}
        >
          {badge}
        </span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Animated Right Panel Views (1-to-1 with Real Workspace Views)       */
/* ------------------------------------------------------------------ */

function AnimatedTerminalView({
  now,
  isLiveRun,
}: {
  now: number;
  isLiveRun: boolean;
}) {
  const { t } = useTranslation("landing");
  const cmd1Full = "npm run test";
  const cmd2Full = "npm run dev";

  const tp = isLiveRun ? seg(now, 15.2, 19.8) : 1;
  const cmd1 = isLiveRun
    ? cmd1Full.slice(0, Math.ceil(clamp(tp / 0.22) * cmd1Full.length))
    : cmd1Full;
  const showPass1 = !isLiveRun || tp >= 0.25;
  const showPass2 = !isLiveRun || tp >= 0.35;
  const showSummary = !isLiveRun || tp >= 0.45;
  const showPrompt2 = !isLiveRun || tp >= 0.55;
  const cmd2 = isLiveRun
    ? cmd2Full.slice(0, Math.ceil(clamp((tp - 0.56) / 0.16) * cmd2Full.length))
    : cmd2Full;
  const showVite = !isLiveRun || tp >= 0.74;
  const showLocal = !isLiveRun || tp >= 0.8;
  const showNet = !isLiveRun || tp >= 0.85;
  const showTail = !isLiveRun || tp >= 0.9;

  return (
    <div className="flex h-full flex-col bg-background">
      {/* Terminal Sub-toolbar matching TerminalTabView.tsx */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/40 bg-muted/15 px-2.5">
        <div className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background/70 px-2.5 py-1 font-mono text-[10px] text-foreground">
          <LuTerminal className="h-3 w-3 text-muted-foreground" />
          <span>{t("preview.terminal.tabTitle", { number: 2 })}</span>
          <LuChevronDown className="h-3 w-3 text-muted-foreground" />
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <span className="flex h-5 w-4 items-center justify-center">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          </span>
          <LuPlus className="h-3.5 w-3.5" />
          <LuEllipsis className="h-3.5 w-3.5" />
        </div>
      </div>

      {/* Terminal Viewport */}
      <div
        className={cn(
          MONO,
          "flex-1 overflow-hidden bg-white p-3 text-[10.5px] leading-[1.65] text-zinc-700 dark:bg-[#050508] dark:text-zinc-300"
        )}
      >
        <div>
          <span className="text-emerald-600 dark:text-emerald-400">root@neuronrunner</span>
          <span className="text-zinc-500 dark:text-zinc-400">:</span>
          <span className="text-cyan-600 dark:text-cyan-400">/workspace/neuronrunner</span>
          <span className="text-zinc-700 dark:text-zinc-200"># </span>
          <span className="text-zinc-900 dark:text-white">{cmd1}</span>
          {isLiveRun && tp < 0.25 && (
            <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-zinc-900 align-middle dark:bg-zinc-200" />
          )}
        </div>

        {showPass1 && (
          <div className="mt-1 text-zinc-500 dark:text-zinc-400">
            <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400">
              {t("preview.terminal.passBadge")}
            </span>{" "}
            tests/execution-lifecycle.test.cjs
          </div>
        )}
        {showPass2 && (
          <div className="text-zinc-500 dark:text-zinc-400">
            <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400">
              {t("preview.terminal.passBadge")}
            </span>{" "}
            tests/sandbox-projects-selection.test.cjs
          </div>
        )}
        {showSummary && (
          <div className="text-emerald-600 dark:text-emerald-400">
            {t("preview.terminal.testsPassed")}
          </div>
        )}

        {showPrompt2 && (
          <div className="mt-2">
            <span className="text-emerald-600 dark:text-emerald-400">root@neuronrunner</span>
            <span className="text-zinc-500 dark:text-zinc-400">:</span>
            <span className="text-cyan-600 dark:text-cyan-400">/workspace/neuronrunner</span>
            <span className="text-zinc-700 dark:text-zinc-200"># </span>
            <span className="text-zinc-900 dark:text-white">{cmd2}</span>
            {isLiveRun && tp < 0.74 && (
              <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-zinc-900 align-middle dark:bg-zinc-200" />
            )}
          </div>
        )}
        {showVite && (
          <div className="mt-0.5 text-emerald-600 dark:text-emerald-400">
            &nbsp;&nbsp;VITE v8.3.4{" "}
            <span className="text-zinc-500 dark:text-zinc-400">ready in</span>{" "}
            <span className="text-zinc-900 dark:text-white">312 ms</span>
          </div>
        )}
        {showLocal && (
          <div className="text-zinc-700 dark:text-zinc-300">
            &nbsp;&nbsp;
            <span className="text-emerald-600 dark:text-emerald-400">➜</span>
            &nbsp;&nbsp;
            <span className="font-semibold text-zinc-900 dark:text-white">Local:</span>
            &nbsp;&nbsp;&nbsp;
            <span className="text-cyan-600 underline dark:text-cyan-400">
              http://localhost:5173/
            </span>
          </div>
        )}
        {showNet && (
          <div className="text-zinc-500 dark:text-zinc-400">
            &nbsp;&nbsp;
            <span className="text-emerald-600/70 dark:text-emerald-400/70">➜</span>
            &nbsp;&nbsp;Network: http://10.0.4.12:5173/
          </div>
        )}

        {showTail && (
          <div className="mt-2 flex flex-wrap items-center">
            <span className="text-emerald-600 dark:text-emerald-400">root@neuronrunner</span>
            <span className="text-zinc-500 dark:text-zinc-400">:</span>
            <span className="text-cyan-600 dark:text-cyan-400">/workspace/neuronrunner</span>
            <span className="text-zinc-700 dark:text-zinc-200"># </span>
            <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-zinc-900 dark:bg-zinc-200" />
          </div>
        )}
      </div>
    </div>
  );
}

function AnimatedFilesView({ now }: { now: number }) {
  const fp = seg(now, 11.4, 15.0);
  const activeFile = fp < 0.34 ? "page" : fp < 0.68 ? "chart" : "analytics";

  return (
    <div className="flex h-full flex-col justify-between overflow-hidden bg-background p-2">
      <div>
        <TreeRow folder open icon={LuFolderOpen} label="neuronrunner" />
        <TreeRow folder open depth={1} icon={LuFolder} label="src" />
        <TreeRow folder open depth={2} icon={LuFolder} label="app" />
        <TreeRow
          depth={3}
          icon={LuFileCode2}
          label="page.tsx"
          active={activeFile === "page"}
          badge="M"
        />
        <TreeRow depth={3} icon={LuFileCode2} label="globals.css" />
        <TreeRow folder open depth={2} icon={LuFolder} label="components" />
        <TreeRow
          depth={3}
          icon={LuFileCode2}
          label="chart.tsx"
          active={activeFile === "chart"}
          badge="A"
        />
        <TreeRow folder open depth={2} icon={LuFolder} label="lib" />
        <TreeRow
          depth={3}
          icon={LuFileCode2}
          label="analytics.ts"
          active={activeFile === "analytics"}
          badge="A"
        />
        <TreeRow depth={1} icon={LuFileCode2} label="package.json" />
        <TreeRow depth={1} icon={LuFileCode2} label="vite.config.ts" />
      </div>

      {/* Compact inline diff preview matching DiffContentBlock */}
      <div
        className={cn(
          MONO,
          "mt-2 rounded-lg border border-border/60 bg-muted/25 p-2.5 text-[9.5px] leading-[1.6] text-muted-foreground"
        )}
      >
        <div className="mb-1 flex items-center justify-between text-[9px] text-muted-foreground/80">
          <span>
            {activeFile === "page"
              ? "src/app/page.tsx"
              : activeFile === "chart"
                ? "src/components/chart.tsx"
                : "src/lib/analytics.ts"}
          </span>
          <span className="text-emerald-600 dark:text-emerald-400">+134 −12</span>
        </div>
        {activeFile === "page" ? (
          <>
            <div>
              <span className="text-violet-600 dark:text-violet-400">export default function</span>{" "}
              <span className="text-foreground">LaunchPage</span>() {"{"}
            </div>
            <div className="bg-emerald-500/10 pl-2 text-emerald-700 dark:text-emerald-300">
              + return &lt;AnalyticsDashboard live /&gt;;
            </div>
            <div>{"}"}</div>
          </>
        ) : activeFile === "chart" ? (
          <>
            <div>
              <span className="text-violet-600 dark:text-violet-400">export function</span>{" "}
              <span className="text-foreground">SignupBars</span>(props) {"{"}
            </div>
            <div className="bg-emerald-500/10 pl-2 text-emerald-700 dark:text-emerald-300">
              + return &lt;BarChart data={"{days}"} /&gt;;
            </div>
            <div>{"}"}</div>
          </>
        ) : (
          <>
            <div>
              <span className="text-violet-600 dark:text-violet-400">export async function</span>{" "}
              <span className="text-foreground">getMetrics</span>() {"{"}
            </div>
            <div className="bg-emerald-500/10 pl-2 text-emerald-700 dark:text-emerald-300">
              + return streamAnalytics(&quot;8d&quot;);
            </div>
            <div>{"}"}</div>
          </>
        )}
      </div>
    </div>
  );
}

function AnimatedBrowserView({ now }: { now: number }) {
  const { t } = useTranslation("landing");
  const bp = easeOutCubic(seg(now, 20.0, 22.4));
  const visitors = `${(12.4 * bp).toFixed(1)}k`;
  const signups = `${Math.round(842 * bp)}`;
  const conversion = `${(6.8 * bp).toFixed(1)}%`;

  const metrics = [
    { key: "visitors", label: t("preview.browser.visitors"), value: visitors },
    { key: "signups", label: t("preview.browser.signups"), value: signups },
    { key: "conversion", label: t("preview.browser.conversion"), value: conversion },
  ];

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/50 px-2">
        <LuArrowLeft className="h-3.5 w-3.5 text-muted-foreground" />
        <LuArrowRight className="h-3.5 w-3.5 text-muted-foreground/50" />
        <LuRotateCw className="h-3 w-3 text-muted-foreground" />
        <div className="ml-1 flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border/60 bg-background px-2">
          <LuGlobe className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className={cn(MONO, "truncate text-[10px] text-muted-foreground")}>
            localhost:3000
          </span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden bg-gradient-to-b from-indigo-500/[0.06] to-transparent p-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-foreground">
            {t("preview.browser.dashboardTitle")}
          </span>
          <span className="flex items-center gap-1 text-[9px] text-emerald-600 dark:text-emerald-400">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
            {t("preview.browser.live")}
          </span>
        </div>

        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {metrics.map((m) => (
            <div
              key={m.key}
              className="rounded-lg border border-border/60 bg-card/70 px-2 py-1.5"
            >
              <div className="text-[9px] text-muted-foreground">{m.label}</div>
              <div className="text-[13px] font-semibold tabular-nums tracking-tight text-foreground">
                {m.value}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-2 rounded-lg border border-border/60 bg-card/70 p-2">
          <div className="mb-1.5 text-[9px] text-muted-foreground">
            {t("preview.browser.chartTitle")}
          </div>
          <div className="flex h-20 items-end gap-1.5">
            {BAR_TARGETS.map((h, i) => {
              const barP = easeOutCubic(seg(now, 20.1 + i * 0.1, 21.4 + i * 0.1));
              return (
                <div
                  key={i}
                  className="flex-1 rounded-t bg-gradient-to-t from-indigo-500/60 to-violet-400/80"
                  style={{ height: `${Math.max(4, h * barP)}%` }}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function AnimatedDesktopView({ now }: { now: number }) {
  const { t } = useTranslation("landing");
  const dp = seg(now, 23.4, 26.0);
  const check1 = dp >= 0.15;
  const check2 = dp >= 0.4;
  const check3 = dp >= 0.65;
  const check4 = dp >= 0.85;
  const passedCount = [check1, check2, check3, check4].filter(Boolean).length;

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/50 px-2.5">
        <div className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          <span className={cn(MONO, "text-[10px] text-muted-foreground")}>
            VNC · :5901 · 1280×800
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground">
          <LuRefreshCw className="h-3 w-3" />
          <LuExpand className="h-3 w-3" />
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col justify-between overflow-hidden bg-gradient-to-br from-indigo-950/40 via-slate-900/60 to-violet-950/40 p-2.5">
        <div className="rounded-lg border border-white/15 bg-[#0c0d14]/95 shadow-lg">
          <div className="flex h-5 items-center justify-between border-b border-white/10 px-2">
            <div className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-red-400/80" />
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400/80" />
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/80" />
            </div>
            <span className={cn(MONO, "text-[9px] text-zinc-400")}>
              {t("preview.desktop.windowTitle")}
            </span>
            <span className="w-4" />
          </div>
          <div className="space-y-1.5 p-2.5 text-[10px] text-zinc-300">
            <div className="flex items-center justify-between">
              <span className="font-medium text-white">
                {t("preview.desktop.checkTitle")}
              </span>
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
                {passedCount === 4
                  ? t("preview.desktop.checksPassed")
                  : `${passedCount} / 4`}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              <div
                className={cn(
                  "rounded border px-2 py-1 font-mono text-[9px] transition-all duration-200",
                  check1
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-white/10 bg-white/5 text-zinc-500"
                )}
              >
                {t("preview.desktop.checkCanvas")}
              </div>
              <div
                className={cn(
                  "rounded border px-2 py-1 font-mono text-[9px] transition-all duration-200",
                  check2
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-white/10 bg-white/5 text-zinc-500"
                )}
              >
                {t("preview.desktop.checkResponsive")}
              </div>
              <div
                className={cn(
                  "rounded border px-2 py-1 font-mono text-[9px] transition-all duration-200",
                  check3
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-white/10 bg-white/5 text-zinc-500"
                )}
              >
                ✓ 0 console errors
              </div>
              <div
                className={cn(
                  "rounded border px-2 py-1 font-mono text-[9px] transition-all duration-200",
                  check4
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                    : "border-white/10 bg-white/5 text-zinc-500"
                )}
              >
                ✓ dark / light OK
              </div>
            </div>
          </div>
        </div>

        <div className="mx-auto flex items-center gap-1.5 rounded-full border border-white/10 bg-black/50 px-2.5 py-1 backdrop-blur">
          <LuTerminal className="h-3 w-3 text-indigo-300" />
          <LuGlobe className="h-3 w-3 text-cyan-300" />
          <LuFolder className="h-3 w-3 text-amber-300" />
          <span className={cn(MONO, "ml-1 text-[9px] text-zinc-400")}>
            {t("preview.desktop.linuxGui")}
          </span>
        </div>
      </div>
    </div>
  );
}

function AnimatedGitView({ now }: { now: number }) {
  const { t } = useTranslation("landing");
  const committed = now >= 27.4 && now < 34.8;
  const changes = [
    { file: "src/app/page.tsx", s: "M" },
    { file: "src/lib/analytics.ts", s: "A" },
    { file: "src/components/chart.tsx", s: "A" },
  ];

  return (
    <div className="h-full overflow-hidden bg-background p-3 text-[11px]">
      <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2">
        <LuGitBranch className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
        <span className={cn(MONO, "text-foreground")}>feat/launch-page</span>
        <span className="ml-auto text-[10px] text-muted-foreground">
          {t("preview.git.changesCount", { count: 3 })}
        </span>
      </div>
      <div className="mt-3 px-1 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("preview.git.changesHeading")}
      </div>
      <div className="mt-1 space-y-0.5">
        {changes.map((c) => (
          <div key={c.file} className="flex items-center gap-2 rounded px-1.5 py-1">
            <span
              className={cn(
                MONO,
                "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[9.5px] font-semibold",
                c.s === "A"
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                  : "bg-amber-500/10 text-amber-700 dark:text-amber-400"
              )}
            >
              {c.s}
            </span>
            <span className={cn(MONO, "truncate text-[10px] text-foreground")}>
              {c.file}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-3 rounded-lg border border-border/60 bg-background px-2.5 py-2 text-[10px] text-muted-foreground">
        {t("preview.git.commitMessage")}
      </div>
      <div
        className={cn(
          "mt-2 flex h-7 items-center justify-center gap-1.5 rounded-md text-[11px] font-medium transition-colors duration-300",
          committed
            ? "bg-emerald-500 text-white shadow-sm shadow-emerald-500/25"
            : "bg-foreground text-background"
        )}
      >
        {committed ? (
          <>
            <LuCheck className="h-3.5 w-3.5" />
            <span>PR #42</span>
          </>
        ) : (
          t("preview.git.commitButton")
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main Authentic 3D Animated Workspace Showcase                       */
/* ------------------------------------------------------------------ */

export default function Landing3DShowcase() {
  const { t } = useTranslation("landing");
  const { t: tChat } = useTranslation("chat");

  const stageRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const floatRefs = useRef<(HTMLDivElement | null)[]>([]);

  const initialParams = useMemo(() => {
    if (typeof window === "undefined") return { t: 0, paused: false };
    const p = new URLSearchParams(window.location.search);
    const parsedT = parseFloat(p.get("t") || "0");
    return {
      t: Number.isFinite(parsedT) ? clamp(parsedT, 0, DURATION) : 0,
      paused: p.get("paused") === "1",
    };
  }, []);

  const timeRef = useRef(initialParams.t);
  const playingRef = useRef(!initialParams.paused);
  const hoverTargetRef = useRef({ rx: 0, ry: 0 });
  const hoverCurrentRef = useRef({ rx: 0, ry: 0 });

  // Quantized state (~20Hz, 60Hz during transitions) while 3D plane runs at 60fps
  const [now, setNow] = useState(initialParams.t);

  const seekTo = useCallback((sec: number) => {
    const next = ((sec % DURATION) + DURATION) % DURATION;
    timeRef.current = next;
    setNow(next);
  }, []);

  const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || prefersReducedMotion()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    hoverTargetRef.current = { rx: -y * 6, ry: x * 8 };
  }, []);

  const onPointerLeave = useCallback(() => {
    hoverTargetRef.current = { rx: 0, ry: 0 };
  }, []);

  useEffect(() => {
    let rafId = 0;
    let lastMs = performance.now();
    let lastReactSyncMs = 0;

    const depths = [54, 68, 48, 60];
    const phaseOffsets = [0, 1.4, 2.7, 0.8];

    const apply3D = (curTime: number) => {
      const reduced = prefersReducedMotion();
      const phase = (curTime / DURATION) * Math.PI * 2;
      const cur = hoverCurrentRef.current;
      const tgt = hoverTargetRef.current;
      cur.rx = lerp(cur.rx, tgt.rx, 0.08);
      cur.ry = lerp(cur.ry, tgt.ry, 0.08);

      const baseRx = reduced ? 12 : 11.5 + Math.sin(phase * 2) * 1.6;
      const baseRy = reduced ? 0 : Math.sin(phase) * 3.4;

      if (planeRef.current) {
        planeRef.current.style.transform = `rotateX(${(baseRx + cur.rx).toFixed(2)}deg) rotateY(${(baseRy + cur.ry).toFixed(2)}deg)`;
      }

      for (let i = 0; i < 4; i++) {
        const el = floatRefs.current[i];
        if (!el) continue;
        const bobY = reduced ? 0 : Math.sin(phase * 5 + phaseOffsets[i]) * -5;
        el.style.transform = `translate3d(0, ${bobY.toFixed(1)}px, ${depths[i]}px)`;
      }
    };

    const controller: NeuronAnimationController = {
      seek(sec: number) {
        const next = ((sec % DURATION) + DURATION) % DURATION;
        timeRef.current = next;
        apply3D(next);
        setNow(next);
      },
      play() {
        playingRef.current = true;
      },
      pause() {
        playingRef.current = false;
      },
      getTime() {
        return timeRef.current;
      },
    };
    window.neuronAnimation = controller;

    apply3D(timeRef.current);

    const tick = (ms: number) => {
      const dt = Math.min(0.1, (ms - lastMs) / 1000);
      lastMs = ms;

      if (playingRef.current) {
        timeRef.current = (timeRef.current + dt) % DURATION;
      }

      apply3D(timeRef.current);

      const curT = timeRef.current;
      const inSmoothTransition =
        (curT >= 8.2 && curT <= 9.2) ||
        (curT >= 11.2 && curT <= 12.1) ||
        (curT >= 27.9 && curT <= 30.8) ||
        (curT >= 34.2 && curT <= 35.3);
      const syncInterval = inSmoothTransition ? 16 : 50;

      if (playingRef.current && ms - lastReactSyncMs >= syncInterval) {
        lastReactSyncMs = ms;
        setNow(curT);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      if (window.neuronAnimation === controller) {
        delete window.neuronAnimation;
      }
    };
  }, []);

  /* ---------------------------------------------------------------- */
  /* 1-to-1 Real NeuronRunner Command Lifecycle Timeline (36s Loop)    */
  /* ---------------------------------------------------------------- */

  // Phase 1: /new Home Screen (0.0s – 8.4s)
  // 1a. Cloud Agent Selector Dropdown (1.2s – 4.2s): Neuron Agent -> Claude Code
  const agentOpenP =
    easeOutCubic(seg(now, 1.2, 1.6)) * (1 - easeInCubic(seg(now, 3.8, 4.2)));
  const isAgentDropdownOpen = agentOpenP > 0.02;
  const isClaudeHover = now >= 2.0 && now < 2.7;
  const selectedAgentId: PreviewAgentId =
    now >= 2.7 && now < 34.8 ? "claude" : "neuron";
  const activeAgent =
    PREVIEW_AGENTS.find((a) => a.id === selectedAgentId) || PREVIEW_AGENTS[0];

  // 1b. Typing a real command into PromptInput (4.6s – 8.4s)
  const fullPrompt = t("preview.mobile.userPrompt");
  const isTyping = now >= 4.6 && now < 8.4;
  const typedChars = isTyping
    ? Math.floor(seg(now, 4.6, 7.8) * fullPrompt.length)
    : 0;
  const typedPrompt = isTyping ? fullPrompt.slice(0, typedChars) : "";
  const isSendReady = isTyping && typedChars > 6;
  const isSendPressed = now >= 8.05 && now < 8.4;

  // Phase 2: Command Sent -> Real Conversation Transition (8.4s – 34.4s)
  // Exact match to WorkspaceTabContainer: isNewChatScreen = false -> header appears,
  // PromptInput glides down (650ms cubic-bezier), user bubble + ChatLoadingDots appear.
  const isLiveConversation = now >= 8.4 && now < 34.4;
  const isAgentGenerating = now >= 8.4 && now < 28.0;

  const dockDownP = easePromptHandoff(seg(now, 8.4, 9.05));
  const dockUpP = easePromptHandoff(seg(now, 34.4, 35.05));
  const dockP = now < 34.4 ? dockDownP : 1 - dockUpP;

  const homeChromeOpacity =
    now < 34.4
      ? 1 - easeOutCubic(seg(now, 8.4, 8.62))
      : easeOutCubic(seg(now, 34.72, 35.1));
  const convOpacity =
    now < 34.4
      ? easeOutCubic(seg(now, 8.5, 8.95))
      : 1 - easeOutCubic(seg(now, 34.4, 34.65));
  const showComposerAgent = dockP > 0.35;

  // Phase 2b: Real <ChatLoadingDots /> before first agent event (8.4s – 9.6s)
  const showLoadingDots = isLiveConversation && now < 9.6;

  // Phase 3: Real Progressive ExecutionBlock ActivityRows (9.6s – 28.0s)
  // Rows appear ONE BY ONE as the agent actually calls each tool (never dimmed future steps!)
  const showExecutionBlock = isLiveConversation && now >= 9.6;
  const isExecutionCompleted = isLiveConversation && now >= 28.0;

  // Right Panel slides open smoothly when agent starts editing files (11.4s -> 11.85s)
  // and closes cleanly on loop reset (34.4s -> 34.85s), matching WorkspaceTabContainer.tsx!
  const rightPanelOpenP =
    now < 34.4
      ? easeOutCubic(seg(now, 11.4, 11.85))
      : 1 - easeOutCubic(seg(now, 34.4, 34.85));
  const isRightPanelOpen = rightPanelOpenP > 0.02;

  // Progressive Activity Items (exact match to execution-block.tsx ActivityRow)
  const activities = useMemo(
    () => [
      {
        id: "thought",
        start: 9.6,
        end: 11.4,
        label: tChat("execution.thought"),
        detail: undefined as string | undefined,
        duration: "1.2s",
        icon: LuBrain,
        diff: undefined as { add: number; del: number } | undefined,
      },
      {
        id: "edit",
        start: 11.4,
        end: 15.2,
        label: tChat("execution.edit"),
        detail: "src/app/page.tsx",
        duration: "0.8s",
        icon: LuFileCode,
        diff: { add: 134, del: 12 },
      },
      {
        id: "shell",
        start: 15.2,
        end: 20.0,
        label: tChat("execution.shell"),
        detail: "npm run test && npm run dev",
        duration: "1.4s",
        icon: LuTerminal,
        diff: undefined,
      },
      {
        id: "browser",
        start: 20.0,
        end: 23.4,
        label: t("preview.tools.browser"),
        detail: "http://localhost:3000",
        duration: "0.9s",
        icon: LuGlobe,
        diff: undefined,
      },
      {
        id: "desktop",
        start: 23.4,
        end: 26.2,
        label: t("preview.tools.desktop"),
        detail: "VNC :5901 · 1280×800",
        duration: "1.1s",
        icon: LuMonitor,
        diff: undefined,
      },
      {
        id: "git",
        start: 26.2,
        end: 28.0,
        label: t("preview.tools.git"),
        detail: "feat/launch-page → PR #42",
        duration: "0.5s",
        icon: LuGitPullRequest,
        diff: undefined,
      },
    ],
    [t, tChat]
  );

  const visibleActivities = isLiveConversation
    ? activities.filter((a) => now >= a.start)
    : [];
  const currentActivity = isAgentGenerating
    ? [...visibleActivities].reverse().find((a) => now < a.end) ||
      visibleActivities[visibleActivities.length - 1]
    : undefined;

  // Exact ExecutionBlock header text from execution-block.tsx
  const executionHeaderTitle = isAgentGenerating
    ? tChat("execution.working")
    : [
        tChat("execution.summary.changes", { count: 3 }),
        tChat("execution.summary.commands", { count: 1 }),
        tChat("execution.summary.other", { count: 3 }),
      ].join(" · ");

  const executionHeaderSubtitle =
    isAgentGenerating && currentActivity
      ? currentActivity.detail
        ? `${currentActivity.label} · ${currentActivity.detail}`
        : currentActivity.label
      : "";

  // Phase 4: Assistant Reply Streaming (28.1s – 30.4s) & Footer (30.4s+)
  const replyStreamP = isExecutionCompleted
    ? easeOutCubic(seg(now, 28.1, 30.4))
    : 0;
  const showReplyFooter = isExecutionCompleted && now >= 30.4;

  // Right Panel Active Tool (synchronized with live tool calls)
  let activeToolId: ToolId = "files";
  let isLiveTerminalRun = false;
  if (now >= 11.4 && now < 15.2) {
    activeToolId = "files";
  } else if (now >= 15.2 && now < 20.0) {
    activeToolId = "terminal";
    isLiveTerminalRun = true;
  } else if (now >= 20.0 && now < 23.4) {
    activeToolId = "browser";
  } else if (now >= 23.4 && now < 26.2) {
    activeToolId = "desktop";
  } else if (now >= 26.2 && now < 34.8) {
    activeToolId = "git";
  }

  const activeTool = TOOLS.find((item) => item.id === activeToolId)!;
  const ActiveToolIcon = activeTool.icon;

  // Floating Card Synchronized Highlights
  const pulseCard0 = (now >= 1.2 && now <= 4.2) || (now >= 11.4 && now <= 15.2);
  const pulseCard1 = now >= 15.2 && now <= 20.0;
  const pulseCard2 = now >= 23.4 && now <= 26.2;
  const pulseCard3 = now >= 26.2 && now <= 33.8;

  // Localized lists matching real HomeSuggestions (chat.json) & sidebar conversations
  const historyItems = t("preview.sidebar.historyItems", {
    returnObjects: true,
  }) as string[];
  const projectSuggestions = useMemo(
    () => [
      {
        icon: LuTerminal,
        label: tChat("suggestions.projectFallback.runTerminalLabel"),
        prompt: tChat("suggestions.projectFallback.runTerminalPrompt", {
          name: "neuronrunner",
        }),
      },
      {
        icon: LuCode,
        label: tChat("suggestions.projectFallback.exploreArchLabel"),
        prompt: tChat("suggestions.projectFallback.exploreArchPrompt", {
          name: "neuronrunner",
        }),
      },
      {
        icon: LuBug,
        label: tChat("suggestions.projectFallback.debugLogsLabel"),
        prompt: tChat("suggestions.projectFallback.debugLogsPrompt", {
          name: "neuronrunner",
        }),
      },
      {
        icon: LuRocket,
        label: tChat("suggestions.projectFallback.addFeatureLabel"),
        prompt: tChat("suggestions.projectFallback.addFeaturePrompt", {
          name: "neuronrunner",
        }),
      },
      {
        icon: LuGitPullRequest,
        label: tChat("suggestions.projectFallback.gitDiffLabel"),
        prompt: tChat("suggestions.projectFallback.gitDiffPrompt", {
          name: "neuronrunner",
        }),
      },
    ],
    [tChat]
  );

  return (
    <div
      ref={stageRef}
      className="landing-stage relative mx-auto w-full max-w-6xl py-8"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      <div aria-hidden="true" className="landing-floor" />
      <div
        aria-hidden="true"
        className="absolute -inset-x-10 -top-10 bottom-10 -z-10 bg-[radial-gradient(ellipse_at_50%_40%,rgba(99,102,241,0.22),transparent_62%)] blur-2xl"
      />

      <div
        ref={planeRef}
        className="landing-stage__plane relative"
        style={{ transition: "none" }}
      >
        {/* Exact LandingWorkspacePreview Shell */}
        <div
          className="landing-workspace relative mx-auto w-full max-w-[390px] overflow-hidden rounded-[1.5rem] border border-border/70 bg-background/95 text-left backdrop-blur sm:max-w-none"
          aria-label={t("preview.rootAriaLabel")}
        >
          {/* Mobile Animated Workspace (< 640px) — 1-to-1 Mobile Flow */}
          <div className="relative flex h-[540px] w-full flex-col overflow-hidden bg-background sm:hidden">
            <header className="relative z-20 flex h-11 shrink-0 items-center justify-between gap-2 bg-background/80 px-3 backdrop-blur-xl">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <span
                  aria-hidden="true"
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground"
                >
                  <LuPanelLeftOpen className="h-4 w-4" />
                </span>
                <span className="truncate px-1 text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {isLiveConversation
                    ? t("preview.mobile.title")
                    : t("preview.chat.newConversation")}
                </span>
              </div>

              <div className="flex shrink-0 items-center rounded-lg border border-border/40 bg-muted/40 p-0.5 shadow-2xs">
                <span className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)]" />
                  <LuServer className="h-3.5 w-3.5 shrink-0" />
                  <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                    1
                  </span>
                </span>
                <div className="mx-1 h-3.5 w-px bg-border/60" />
                <span className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground">
                  <ActiveToolIcon className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                  <span className="text-[11px] font-medium">
                    {t(activeTool.labelKey)}
                  </span>
                </span>
              </div>
            </header>

            <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden px-3.5 pb-3 pt-3">
              <div className="ml-auto max-w-[84%] rounded-2xl border border-zinc-500/20 bg-zinc-500/15 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-foreground shadow-sm">
                {fullPrompt}
              </div>

              {showLoadingDots ? (
                <div className="mt-3 px-1">
                  <ChatLoadingDots />
                </div>
              ) : (
                <div className="mb-2 mt-3 min-w-0">
                  <div className="flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-left">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/60 text-muted-foreground">
                      {isAgentGenerating ? (
                        <LuLoader className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <LuWrench className="h-3.5 w-3.5" />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="shrink-0 text-xs font-medium text-foreground">
                        {executionHeaderTitle}
                      </span>
                      {executionHeaderSubtitle && (
                        <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                          {executionHeaderSubtitle}
                        </span>
                      )}
                    </span>
                    <LuChevronDown
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                        !isExecutionCompleted && "rotate-180"
                      )}
                    />
                  </div>

                  {!isExecutionCompleted && (
                    <div className="mt-2 space-y-1">
                      {(visibleActivities.length > 0
                        ? visibleActivities
                        : activities.slice(0, 4)
                      ).map((item) => {
                        const StepIcon = item.icon;
                        const isAct = isAgentGenerating && now < item.end;
                        return (
                          <div
                            key={item.id}
                            className="flex items-start gap-2 rounded-lg px-2 py-1 text-left"
                          >
                            <span className="mt-0.5 shrink-0 text-muted-foreground">
                              {isAct ? (
                                <LuLoader className="h-3 w-3 animate-spin" />
                              ) : (
                                <StepIcon className="h-3 w-3" />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-[11px] font-medium text-foreground">
                                <span className="truncate">{item.label}</span>
                                {item.diff && (
                                  <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                                    <span className="text-emerald-600 dark:text-emerald-400">
                                      +{item.diff.add}
                                    </span>
                                    <span className="text-rose-500 dark:text-rose-400">
                                      -{item.diff.del}
                                    </span>
                                  </span>
                                )}
                                {!isAct && (
                                  <span
                                    className={cn(
                                      MONO,
                                      "shrink-0 text-[9.5px] font-normal text-muted-foreground/60"
                                    )}
                                  >
                                    {item.duration}
                                  </span>
                                )}
                              </div>
                              {item.detail && (
                                <p
                                  className={cn(
                                    MONO,
                                    "mt-0.5 truncate text-[10px] text-muted-foreground/80"
                                  )}
                                >
                                  {item.detail}
                                </p>
                              )}
                            </div>
                            <LuChevronDown className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {isExecutionCompleted && (
                    <div className="mt-2 space-y-1">
                      <div className="flex items-center justify-between gap-2 px-1">
                        <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                          <LuGitCompare className="h-3 w-3 shrink-0" />
                          <span className="truncate">
                            {tChat("diff.filesModifiedOther", { count: 3 })}
                          </span>
                          <span className="flex shrink-0 items-center gap-1 font-mono">
                            <span className="text-emerald-600 dark:text-emerald-400">+134</span>
                            <span className="text-rose-600 dark:text-rose-400">-12</span>
                          </span>
                        </div>
                        <LuUndo2 className="h-3 w-3 text-muted-foreground" />
                      </div>
                      {DIFF_FILES.map((file) => (
                        <div
                          key={file.path}
                          className="flex items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-2.5 py-1.5"
                        >
                          <LuChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                          <LuFileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                          <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-foreground/90">
                            {file.path}
                          </span>
                          <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                            <span className="text-emerald-600 dark:text-emerald-400">
                              +{file.additions}
                            </span>
                            {file.deletions > 0 && (
                              <span className="text-rose-600 dark:text-rose-400">
                                -{file.deletions}
                              </span>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div
                style={{ opacity: isExecutionCompleted ? replyStreamP : 0 }}
                className="space-y-1.5 pl-0.5 text-[12px] leading-relaxed text-foreground/95"
              >
                <p>
                  <Trans
                    t={t}
                    i18nKey="preview.mobile.assistantSummary1"
                    components={{
                      branch: (
                        <span
                          className={cn(
                            MONO,
                            "rounded bg-muted/70 px-1 py-0.5 text-[11px] text-foreground"
                          )}
                        />
                      ),
                      passed: (
                        <span className="font-medium text-emerald-600 dark:text-emerald-400" />
                      ),
                      vm: <span className={cn(MONO, "text-[11.5px] text-foreground")} />,
                    }}
                  />
                </p>
              </div>
            </div>

            <div className="relative z-20 mt-auto px-3 pb-3 pt-1.5">
              <div className="rounded-2xl border border-black/[0.06] bg-card p-1.5 shadow-[0_4px_24px_-4px_rgba(0,0,0,0.06)] backdrop-blur-2xl dark:border-white/[0.07] dark:bg-[#0c0d14]/95">
                <div className="min-h-[34px] px-2.5 py-1 text-[12.5px] leading-[1.5] text-muted-foreground/60">
                  {t("preview.mobile.askPlaceholder")}
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-1.5 px-1 pt-0.5">
                  <div className="flex min-w-0 items-center gap-1">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground">
                      <LuPaperclip className="h-4 w-4" />
                    </span>
                    <span className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-1 text-[11px] font-medium text-foreground/90">
                      <PreviewAgentLogo id={activeAgent.id} size={13} />
                      <span className="max-w-[78px] truncate">
                        {t(activeAgent.labelKey)}
                      </span>
                      <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                    </span>
                    <span
                      className="h-3.5 w-px shrink-0 bg-border/70"
                      aria-hidden="true"
                    />
                    <span className="inline-flex min-w-0 items-center gap-1 px-0.5 text-[11px] text-muted-foreground">
                      <span className="truncate text-muted-foreground">
                        {activeAgent.modelName}
                      </span>
                      <span className="shrink-0 text-muted-foreground/75">
                        {t("preview.chat.reasoningLevel")}
                      </span>
                      <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground">
                      <LuMic className="h-4 w-4" />
                    </span>
                    {isAgentGenerating ? (
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-rose-600 text-white shadow-sm shadow-rose-600/30">
                        <LuSquare className="h-2.5 w-2.5 fill-current" />
                      </span>
                    ) : (
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-muted text-muted-foreground/45">
                        <LuArrowUp className="h-3.5 w-3.5 stroke-[2.5]" />
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Desktop Animated Workspace (>= 640px) — 1-to-1 Real NeuronRunner Shell */}
          <div className="hidden sm:flex sm:h-[560px] sm:flex-row">
            {/* Column 1: Sidebar (1-to-1 with sidebar.tsx) */}
            <aside className="hidden w-[252px] shrink-0 flex-col border-r border-border/50 bg-white/95 dark:border-white/10 dark:bg-[#050508] md:flex lg:w-[264px]">
              {/* Sidebar Header */}
              <div className="flex h-11 items-center justify-between border-b border-border/50 px-3">
                <div className="flex min-w-0 items-center gap-2">
                  <NeuronLogo size={22} className="shrink-0 text-foreground" />
                  <div
                    className={cn(
                      MONO,
                      "truncate text-[12.5px] tracking-[-0.02em] text-foreground"
                    )}
                  >
                    <span className="font-bold">neuron</span>
                    <span className="font-light text-muted-foreground">_runner</span>
                  </div>
                </div>
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground">
                  <LuPanelLeftClose className="h-4 w-4" />
                </span>
              </div>

              {/* Primary Nav */}
              <div className="flex flex-col gap-0.5 border-b border-border/40 px-2.5 py-2">
                <button
                  type="button"
                  onClick={() => seekTo(0.4)}
                  className={cn(
                    "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[11.5px] transition-colors",
                    !isLiveConversation
                      ? "bg-secondary font-semibold text-foreground"
                      : "font-medium text-foreground/90 hover:bg-muted/60"
                  )}
                >
                  <LuPlus className="h-3.5 w-3.5 text-foreground/85" />
                  {t("preview.sidebar.newChat")}
                </button>
                <SidebarNavItem icon={LuCircleDot} label={t("preview.sidebar.issues")} />
                <SidebarNavItem
                  icon={LuGitPullRequest}
                  label={t("preview.sidebar.pullRequests")}
                />
                <SidebarNavItem
                  icon={LuPlug}
                  label={t("preview.sidebar.integrations")}
                />
              </div>

              {/* Environments & Project Conversations (1-to-1 with real NeuronRunner sidebar) */}
              <div className="min-h-0 flex-1 overflow-hidden px-2 py-2">
                <div className="flex items-center justify-between px-2 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                  <span>{t("preview.sidebar.projectsHeading", { count: 1 })}</span>
                  <LuPlus className="h-3 w-3" />
                </div>
                <div className="mt-0.5 space-y-0.5">
                  {/* Project Row with right-aligned VM badge matching real UI */}
                  <div className="flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-[11.5px] font-medium text-foreground">
                    <LuChevronRight className="h-3 w-3 shrink-0 rotate-90 text-foreground/85" />
                    <LuFolderCode className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      neuronrunner
                    </span>
                    <span className="inline-flex max-w-[94px] shrink-0 items-center gap-1 rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[9px] text-muted-foreground">
                      <LuServer className="h-2.5 w-2.5 shrink-0" />
                      <span className="truncate">lightning-atla…</span>
                    </span>
                  </div>

                  {/* Conversations directly inside neuronrunner environment */}
                  <div className="space-y-0.5 pl-4">
                    {historyItems.map((title, idx) => {
                      const isActiveConv = isLiveConversation && idx === 0;
                      return (
                        <div
                          key={idx}
                          className={cn(
                            "flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] transition-colors",
                            isActiveConv
                              ? "bg-accent font-medium text-accent-foreground"
                              : "text-foreground/85"
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate">{title}</span>
                          {isActiveConv && isAgentGenerating && (
                            <LuLoader className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* User / Workspace Footer (1-to-1 with sidebar-avatar.tsx) */}
              <div className="shrink-0 border-t border-border/60 p-2.5">
                <div className="flex items-center gap-2.5 rounded-lg border border-border/60 bg-background p-2">
                  <div className="relative shrink-0">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-200 text-[10px] font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-100">
                      KK
                    </span>
                    <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded bg-indigo-500/20 text-[7px] font-semibold text-indigo-600 ring-2 ring-background dark:bg-indigo-500/25 dark:text-indigo-300">
                      KW
                    </span>
                  </div>
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="truncate text-[11.5px] font-semibold text-foreground">
                      Kaan Kutan
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                      kaankutan&apos;s workspace
                    </div>
                  </div>
                  <LuChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </div>
              </div>
            </aside>

            {/* Column 2 & 3 Container (1-to-1 with WorkspaceTabContainer.tsx) */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-row">
              {/* Column 2: Center Workspace (/new -> Active Conversation) */}
              <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
                {/* Real AmbientGlow (ambient-glow.tsx) — layered indigo/violet/cyan orbs on /new, fades out when sending */}
                <div
                  aria-hidden="true"
                  style={{
                    maskImage:
                      "radial-gradient(ellipse 75% 70% at 50% 48%, black 25%, transparent 82%)",
                    WebkitMaskImage:
                      "radial-gradient(ellipse 75% 70% at 50% 48%, black 25%, transparent 82%)",
                  }}
                  className={cn(
                    "pointer-events-none absolute inset-0 overflow-hidden transition-opacity duration-500",
                    isLiveConversation ? "opacity-0" : "opacity-100"
                  )}
                >
                  <div className="absolute left-1/2 top-[48%] h-[280px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-tr from-indigo-500/22 via-violet-500/18 to-cyan-400/12 blur-[85px] dark:from-indigo-600/32 dark:via-violet-600/26 dark:to-cyan-400/16" />
                  <div className="absolute left-[26%] top-[50%] h-[210px] w-[320px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-br from-violet-600/18 via-purple-600/14 to-indigo-600/8 blur-[75px] dark:from-violet-500/22 dark:via-purple-500/18 dark:to-indigo-500/12" />
                  <div className="absolute right-[22%] top-[42%] h-[190px] w-[290px] translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-tl from-cyan-400/15 via-sky-500/12 to-indigo-500/8 blur-[75px] dark:from-cyan-400/16 dark:via-sky-400/12 dark:to-indigo-500/10" />
                </div>

                {/* WorkspacePageHeader — ALWAYS visible (shows "New conversation" on /new, then "neuronrunner / title" when sent),
                    1-to-1 with real NeuronRunner UI */}
                <header className="absolute inset-x-0 top-0 z-30 flex h-11 shrink-0 items-center justify-between gap-2 bg-transparent px-4">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px]">
                    {isLiveConversation ? (
                      <>
                        <span className="shrink-0 font-medium text-muted-foreground">
                          neuronrunner
                        </span>
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-muted-foreground/40"
                        >
                          /
                        </span>
                        <span className="truncate font-semibold leading-none tracking-[-0.01em] text-foreground/85">
                          {historyItems[0] || t("preview.mobile.title")}
                        </span>
                      </>
                    ) : (
                      <span className="truncate font-semibold leading-none tracking-[-0.01em] text-foreground/85">
                        {t("preview.chat.newConversation")}
                      </span>
                    )}
                  </div>

                  {/* Exact WorkspaceHeaderToolbar: VM badge + 5 colored tools when right panel is closed,
                      collapses to just VM badge once right panel slides open */}
                  <div className="flex shrink-0 items-center rounded-lg border border-border/40 bg-muted/40 p-0.5 shadow-2xs">
                    <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md bg-background/50 px-2 text-xs font-medium text-foreground">
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]"
                      />
                      <LuServer className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <span
                        className={cn(
                          MONO,
                          "max-w-[110px] truncate text-[10.5px] font-medium text-foreground/85"
                        )}
                      >
                        lightning-atlas
                      </span>
                      <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold text-emerald-600 dark:text-emerald-400">
                        1
                      </span>
                    </span>

                    {!isRightPanelOpen && (
                      <div className="flex items-center">
                        {TOOLS.map(({ id, labelKey, icon: Icon, iconColor, seekTime }) => {
                          const label = t(labelKey);
                          return (
                            <button
                              key={id}
                              type="button"
                              title={label}
                              aria-label={label}
                              onClick={() => seekTo(seekTime)}
                              className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
                            >
                              <Icon className={cn("h-3 w-3 shrink-0", iconColor)} />
                              <span className="hidden lg:inline">{label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </header>

                {/* Center Body: /new Home Screen -> Active Conversation with Single Gliding PromptInput */}
                <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden">
                  {/* /new Home Chrome: ChatProjectSelector (with LuSettings2) + CloudAgentSelector */}
                  {homeChromeOpacity > 0.01 && (
                    <div
                      style={{
                        opacity: homeChromeOpacity,
                        transform: `translateY(${((1 - homeChromeOpacity) * -6).toFixed(1)}px)`,
                      }}
                      className={cn(
                        "absolute inset-x-0 top-[194px] z-30 px-4",
                        homeChromeOpacity < 0.5 && "pointer-events-none"
                      )}
                    >
                      <div className="mx-auto flex w-full max-w-[504px] items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[12px] font-medium text-foreground">
                        <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5">
                          <LuFolderCode className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>neuronrunner</span>
                          <LuChevronDown className="h-3 w-3 text-muted-foreground" />
                        </span>
                        <span className="h-3.5 w-px bg-border/60" />
                        <span className="inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-muted-foreground">
                          <LuGitBranch className="h-3 w-3" />
                          <span className={cn(MONO, "text-[11px] text-foreground/90")}>
                            main
                          </span>
                          <LuChevronDown className="h-3 w-3" />
                        </span>
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground">
                          <LuSettings2 className="h-3.5 w-3.5" />
                        </span>
                      </div>

                      {/* Exact CloudAgentSelector (pill) */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => seekTo(2.4)}
                          aria-expanded={isAgentDropdownOpen}
                          className={cn(
                            "group inline-flex items-center gap-2 rounded-full border py-1 pl-2.5 pr-2.5 font-mono text-[11px] shadow-sm backdrop-blur-md transition-all",
                            isAgentDropdownOpen
                              ? "border-indigo-500/45 bg-card text-foreground"
                              : "border-border/75 bg-card/65 text-muted-foreground hover:border-foreground/25 hover:bg-card hover:text-foreground"
                          )}
                        >
                          <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                            <PreviewAgentLogo id={activeAgent.id} size={14} />
                            <span className="absolute -bottom-0.5 -right-0.5 flex h-1.5 w-1.5 rounded-full bg-emerald-500 ring-2 ring-background" />
                          </span>
                          <span className="max-w-[140px] truncate font-medium tracking-tight text-foreground/95">
                            {t(activeAgent.labelKey)}
                          </span>
                          <LuChevronDown
                            className={cn(
                              "h-3 w-3 shrink-0 opacity-60 transition-transform duration-200",
                              isAgentDropdownOpen && "rotate-180"
                            )}
                          />
                        </button>

                        {isAgentDropdownOpen && (
                          <div
                            style={{
                              opacity: agentOpenP,
                              transform: `translateY(${((1 - agentOpenP) * -6).toFixed(1)}px) scale(${lerp(0.97, 1, agentOpenP).toFixed(3)})`,
                            }}
                            className="absolute right-0 top-full z-40 mt-2 w-[316px] overflow-hidden rounded-2xl border border-border/80 bg-popover/95 shadow-[0_24px_64px_-12px_rgba(0,0,0,0.45)] backdrop-blur-2xl"
                          >
                            <div className="flex items-center justify-between border-b border-border/60 bg-gradient-to-b from-muted/30 to-transparent px-3.5 py-2.5">
                              <div>
                                <p className="text-[12px] font-semibold tracking-tight text-foreground">
                                  {t("home.agentSelector.title")}
                                </p>
                                <p className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                                  <span className="inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]" />
                                  <span>{t("home.status.vmAttached")}</span>
                                </p>
                              </div>
                            </div>

                            <div className="space-y-1 p-1.5">
                              {PREVIEW_AGENTS.map((agent) => {
                                const isSelected = agent.id === selectedAgentId;
                                const isHovered =
                                  agent.id === "claude" && isClaudeHover;
                                return (
                                  <div
                                    key={agent.id}
                                    className={cn(
                                      "flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-all duration-150",
                                      isSelected
                                        ? "border-emerald-500/40 bg-gradient-to-r from-emerald-500/[0.09] via-emerald-500/[0.04] to-transparent shadow-[inset_0_1px_0_0_rgba(16,185,129,0.12)]"
                                        : isHovered
                                          ? "border-border/70 bg-muted/55"
                                          : "border-transparent"
                                    )}
                                  >
                                    <span
                                      className={cn(
                                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border",
                                        agent.accentClasses
                                      )}
                                    >
                                      <PreviewAgentLogo id={agent.id} size={17} />
                                    </span>
                                    <span className="min-w-0 flex-1">
                                      <span className="flex flex-wrap items-center gap-1.5">
                                        <span className="text-[11.5px] font-semibold leading-none tracking-tight text-foreground">
                                          {t(agent.labelKey)}
                                        </span>
                                        {agent.modelCount && (
                                          <span className="rounded-md border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[8.5px] font-medium leading-none text-muted-foreground">
                                            {agent.modelCount} models
                                          </span>
                                        )}
                                      </span>
                                      <span className="mt-1 block truncate text-[10px] leading-snug text-muted-foreground/90">
                                        {t(agent.descKey)}
                                      </span>
                                    </span>

                                    {agent.connected ? (
                                      isSelected ? (
                                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/15 text-emerald-500 dark:text-emerald-400">
                                          <LuCheck className="h-3 w-3" />
                                        </span>
                                      ) : (
                                        <span className="shrink-0 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-mono text-[9px] font-medium text-emerald-600 dark:text-emerald-400">
                                          {agent.id === "neuron"
                                            ? t("home.agentSelector.readyBadge")
                                            : t("home.agentSelector.connectedBadge")}
                                        </span>
                                      )
                                    ) : (
                                      <span className="shrink-0 rounded-full border border-border/80 bg-background/85 px-2 py-0.5 font-mono text-[9px] font-medium text-foreground/85 shadow-sm">
                                        {t("home.agentSelector.oauthConnectBadge")}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                      </div>
                    </div>
                  )}

                  {/* /new HomeSuggestions (exact 5 rows from home-welcome.tsx / chat.json, 0.75x proportional scale) */}
                  {homeChromeOpacity > 0.01 && (
                    <div
                      style={{
                        opacity: homeChromeOpacity,
                        transform: `translateY(${((1 - homeChromeOpacity) * 8).toFixed(1)}px)`,
                      }}
                      className={cn(
                        "absolute inset-x-0 top-[319px] z-10 px-4",
                        homeChromeOpacity < 0.5 && "pointer-events-none"
                      )}
                    >
                      <div className="mx-auto flex w-full max-w-[504px] flex-col gap-1.5">
                      {projectSuggestions.map((item, idx) => {
                        const ItemIcon = item.icon;
                        return (
                          <div
                            key={idx}
                            className="flex h-[30px] items-center justify-between gap-2.5 rounded-[9px] border border-border/70 bg-card/40 px-2.5 text-[10.5px] text-muted-foreground backdrop-blur"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <ItemIcon className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
                              <span className="shrink-0 font-medium text-foreground">
                                {item.label}
                              </span>
                              <span className="shrink-0 text-muted-foreground/50">
                                —
                              </span>
                              <span className="truncate text-muted-foreground/80">
                                {item.prompt}
                              </span>
                            </div>
                            <LuArrowUpRight className="h-3 w-3 shrink-0 text-muted-foreground/50" />
                          </div>
                        );
                      })}
                      </div>
                    </div>
                  )}

                  {/* Active Conversation Stream (1-to-1 with chat-workspace.tsx + execution-block.tsx + diff-view.tsx) */}
                  {convOpacity > 0.01 && (
                    <div
                      style={{
                        opacity: convOpacity,
                        transform: `translateY(${((1 - convOpacity) * 8).toFixed(1)}px)`,
                      }}
                      className="absolute inset-0 z-10 flex flex-col overflow-hidden px-4 pb-24 pt-12"
                    >
                      <div className="mx-auto flex w-full max-w-[560px] flex-col">
                        {/* User Message Bubble (chat-message.tsx) */}
                        <div className="ml-auto max-w-[78%] rounded-2xl border border-zinc-500/20 bg-zinc-500/15 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-foreground shadow-sm">
                          {fullPrompt}
                        </div>

                        {/* Real <ChatLoadingDots /> before first agent event */}
                        {showLoadingDots && (
                          <div className="mt-2.5 inline-flex items-center gap-2 px-1 py-1.5">
                            <ChatLoadingDots />
                          </div>
                        )}

                        {/* Real ExecutionBlock (execution-block.tsx) — progressive rows while running, auto-collapses when done */}
                        {showExecutionBlock && (
                          <div className="my-2 min-w-0 pl-0.5">
                            <div className="flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-left">
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/60 text-muted-foreground">
                                {isAgentGenerating ? (
                                  <LuLoader className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <LuWrench className="h-3.5 w-3.5" />
                                )}
                              </span>
                              <span className="flex min-w-0 flex-1 items-center gap-2">
                                <span className="shrink-0 text-[11.5px] font-medium text-foreground">
                                  {executionHeaderTitle}
                                </span>
                                {executionHeaderSubtitle && (
                                  <span className="min-w-0 truncate text-[10.5px] text-muted-foreground">
                                    {executionHeaderSubtitle}
                                  </span>
                                )}
                              </span>
                              <LuChevronDown
                                className={cn(
                                  "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
                                  !isExecutionCompleted && "rotate-180"
                                )}
                              />
                            </div>

                            {/* Progressive ActivityRows while running */}
                            {!isExecutionCompleted && (
                              <div className="mt-1.5 space-y-0.5">
                                {visibleActivities.map((item) => {
                                  const StepIcon = item.icon;
                                  const isAct = isAgentGenerating && now < item.end;
                                  return (
                                    <div
                                      key={item.id}
                                      className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1 text-left"
                                    >
                                      <span className="mt-0.5 shrink-0 text-muted-foreground">
                                        {isAct ? (
                                          <LuLoader className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <StepIcon className="h-3 w-3" />
                                        )}
                                      </span>
                                      <div className="min-w-0 flex-1">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                          <span className="truncate text-[11px] font-medium text-foreground">
                                            {item.label}
                                          </span>
                                          {item.diff && (
                                            <span className="flex shrink-0 items-center gap-1 font-mono text-[9.5px]">
                                              <span className="text-emerald-600 dark:text-emerald-400">
                                                +{item.diff.add}
                                              </span>
                                              <span className="text-rose-600 dark:text-rose-400">
                                                -{item.diff.del}
                                              </span>
                                            </span>
                                          )}
                                          {!isAct && (
                                            <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground/60">
                                              {item.duration}
                                            </span>
                                          )}
                                        </div>
                                        {item.detail && (
                                          <p
                                            className={cn(
                                              MONO,
                                              "mt-0.5 truncate text-[10px] text-muted-foreground/80"
                                            )}
                                          >
                                            {item.detail}
                                          </p>
                                        )}
                                      </div>
                                      <LuChevronDown className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {/* Real Compact DiffView (diff-view.tsx lines 201–258) when completed */}
                            {isExecutionCompleted && (
                              <div className="mt-2 space-y-1">
                                <div className="flex items-center justify-between gap-2 px-1">
                                  <div className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground">
                                    <LuGitCompare className="h-3 w-3 shrink-0" />
                                    <span className="truncate">
                                      {tChat("diff.filesModifiedOther", { count: 3 })}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1 font-mono">
                                      <span className="text-emerald-600 dark:text-emerald-400">
                                        +134
                                      </span>
                                      <span className="text-rose-600 dark:text-rose-400">
                                        -12
                                      </span>
                                    </span>
                                  </div>
                                  <span className="rounded p-0.5 text-muted-foreground">
                                    <LuUndo2 className="h-3 w-3" />
                                  </span>
                                </div>
                                {DIFF_FILES.map((file) => (
                                  <div
                                    key={file.path}
                                    className="flex items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-2.5 py-1.5"
                                  >
                                    <LuChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                                    <LuFileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                                    <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-foreground/90">
                                      {file.path}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[9.5px]">
                                      <span className="text-emerald-600 dark:text-emerald-400">
                                        +{file.additions}
                                      </span>
                                      {file.deletions > 0 && (
                                        <span className="text-rose-600 dark:text-rose-400">
                                          -{file.deletions}
                                        </span>
                                      )}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {/* Streamed Assistant Response + Real ChatMessage Footer */}
                        {isExecutionCompleted && (
                          <div className="mt-1 space-y-1.5 px-1 text-[11px] leading-relaxed text-foreground/95">
                            <p
                              style={{
                                opacity: clamp(replyStreamP * 1.8),
                                transform: `translateY(${((1 - clamp(replyStreamP * 1.8)) * 4).toFixed(1)}px)`,
                              }}
                            >
                              <Trans
                                t={t}
                                i18nKey="preview.mobile.assistantSummary1"
                                components={{
                                  branch: (
                                    <span
                                      className={cn(
                                        MONO,
                                        "rounded bg-muted/70 px-1 py-0.5 text-[10px] text-foreground"
                                      )}
                                    />
                                  ),
                                  passed: (
                                    <span className="font-medium text-emerald-600 dark:text-emerald-400" />
                                  ),
                                  vm: (
                                    <span className={cn(MONO, "text-[10.5px] text-foreground")} />
                                  ),
                                }}
                              />
                            </p>
                            <p
                              style={{
                                opacity: clamp((replyStreamP - 0.45) * 2.2),
                                transform: `translateY(${((1 - clamp((replyStreamP - 0.45) * 2.2)) * 4).toFixed(1)}px)`,
                              }}
                            >
                              <Trans
                                t={t}
                                i18nKey="preview.mobile.assistantSummary2"
                                components={{
                                  pr: (
                                    <span className="font-medium text-indigo-500 dark:text-indigo-400" />
                                  ),
                                }}
                              />
                            </p>
                            <div
                              className={cn(
                                "flex items-center gap-1.5 pt-0.5 text-[10px] text-muted-foreground/80 transition-opacity duration-200",
                                showReplyFooter ? "opacity-100" : "opacity-0"
                              )}
                            >
                              <LuCopy className="h-3 w-3 shrink-0 text-muted-foreground/75" />
                              <span>{activeAgent.modelName}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {tChat("message.durationSeconds", { count: 4 })}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Bottom gradient veil (exact match to chat-workspace.tsx) */}
                  {convOpacity > 0.01 && (
                    <div
                      style={{ opacity: convOpacity }}
                      className="pointer-events-none absolute inset-x-0 bottom-0 z-[15] h-24 bg-gradient-to-t from-background via-background/80 to-transparent"
                    />
                  )}

                  {/* Single Authentic PromptInput — exact 0.75x proportional scale of prompt-input.tsx (504px x 77px, 6.55:1 aspect)
                      glides seamlessly from /new center (top: 231px) -> conversation bottom (bottom: 12px) */}
                  <div
                    style={{
                      transform: `translate3d(0, ${(-240 * (1 - dockP)).toFixed(1)}px, 0)`,
                    }}
                    className="absolute inset-x-0 bottom-3 z-20 px-4 will-change-transform"
                  >
                    <div className="relative mx-auto w-full max-w-[504px]">
                      {/* Ambient color burst glow behind prompt card (prompt-input.tsx) */}
                      <div
                        aria-hidden="true"
                        className={cn(
                          "pointer-events-none absolute -inset-1 rounded-[20px] bg-gradient-to-r from-indigo-500 via-purple-500 to-cyan-400 blur-xl transition-opacity duration-500",
                          isTyping ? "opacity-40 dark:opacity-55" : "opacity-0"
                        )}
                      />
                      <div
                        className={cn(
                          "relative z-10 rounded-[16px] border bg-card p-[5px] shadow-[0_4px_24px_-4px_rgba(0,0,0,0.04)] backdrop-blur-2xl transition-[border-color,box-shadow] duration-200 dark:bg-[#0c0d14]/90 dark:shadow-[0_10px_35px_-8px_rgba(0,0,0,0.6)]",
                          isTyping
                            ? "border-indigo-500/40 shadow-[0_0_30px_-5px_rgba(99,102,241,0.22),0_12px_36px_-10px_rgba(0,0,0,0.08)] dark:border-indigo-400/50 dark:shadow-[0_0_38px_-5px_rgba(99,102,241,0.3),0_16px_44px_-12px_rgba(0,0,0,0.85)]"
                            : "border-black/[0.05] dark:border-white/[0.06]"
                        )}
                      >
                        {/* Exact 0.75x scaled textarea area (real: px-3 pt-1 + px-1.5 py-1.5 min-h-[44px] text-base -> 34px) */}
                        <div className="px-2.5 pt-[2px]">
                          <div className="min-h-[34px] overflow-hidden px-1 py-1 text-[12px] leading-[1.5]">
                            {isTyping ? (
                              <span className="text-foreground">
                                {typedPrompt}
                                <span className="ml-0.5 inline-block h-3.5 w-[1.5px] animate-pulse bg-indigo-500 align-middle" />
                              </span>
                            ) : (
                              <span className="text-muted-foreground/60">
                                {showComposerAgent
                                  ? t("preview.mobile.askPlaceholder")
                                  : t("preview.chat.promptPlaceholder")}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Bottom toolbar — exact 0.75x scale of prompt-input.tsx (real: mt-1 pt-1 px-1.5, h-8.5 buttons -> 25px) */}
                        <div className="mt-[2px] flex min-w-0 items-center justify-between gap-1 px-1 pt-[2px]">
                          <div className="flex min-w-0 items-center gap-1">
                            <span className="inline-flex h-[25px] w-[25px] shrink-0 items-center justify-center rounded-full text-muted-foreground">
                              <LuPaperclip className="h-[13px] w-[13px]" />
                            </span>

                            {/* Active-chat CloudAgentSelector (variant="composer") + divider */}
                            {showComposerAgent && (
                              <>
                                <span className="inline-flex h-[25px] shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-[11px] font-medium text-foreground/90">
                                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                                    <PreviewAgentLogo
                                      id={activeAgent.id}
                                      size={13}
                                    />
                                  </span>
                                  <span className="max-w-[92px] truncate">
                                    {t(activeAgent.labelKey)}
                                  </span>
                                  <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                                </span>
                                <span
                                  className="h-3.5 w-px shrink-0 bg-border/70"
                                  aria-hidden="true"
                                />
                              </>
                            )}

                            {/* Unified Model & Reasoning Selector */}
                            <span className="inline-flex h-[25px] min-w-0 items-center gap-1.5 rounded-lg px-1.5 text-[11px] text-muted-foreground">
                              <span className="truncate font-normal text-muted-foreground">
                                {activeAgent.modelName}
                              </span>
                              <span className="shrink-0 font-normal text-muted-foreground/75">
                                {t("preview.chat.reasoningLevel")}
                              </span>
                              <LuChevronUp className="h-3 w-3 shrink-0 text-muted-foreground/70" />
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="inline-flex h-[25px] w-[25px] items-center justify-center rounded-full text-muted-foreground">
                              <LuMic className="h-[13px] w-[13px]" />
                            </span>
                            {isAgentGenerating ? (
                              <span className="inline-flex h-[25px] w-[25px] items-center justify-center rounded-full bg-rose-600 text-white shadow-sm shadow-rose-600/30">
                                <LuSquare className="h-2.5 w-2.5 fill-current" />
                              </span>
                            ) : (
                              <span
                                className={cn(
                                  "inline-flex h-[25px] w-[25px] items-center justify-center rounded-full transition-all duration-150",
                                  isSendReady
                                    ? "bg-foreground text-background shadow-sm"
                                    : "bg-muted text-muted-foreground/40",
                                  isSendPressed && "scale-95 bg-foreground/90 text-background"
                                )}
                              >
                                <LuArrowUp className="h-[13px] w-[13px] stroke-[2.5]" />
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Column 3: Right Panel — slides open smoothly when agent invokes tools (1-to-1 with WorkspaceTabContainer.tsx) */}
              {isRightPanelOpen && (
                <div
                  style={{
                    width: `${(35 * rightPanelOpenP).toFixed(2)}%`,
                    opacity: rightPanelOpenP,
                  }}
                  className="flex min-w-0 shrink-0 flex-col overflow-hidden border-l border-border/50"
                >
                  <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border/40 bg-background/80 px-2.5">
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground">
                      <LuPanelRightClose className="h-4 w-4" />
                    </span>
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/40 text-muted-foreground">
                      <ActiveToolIcon className="h-3 w-3" />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] font-semibold tracking-[-0.01em] text-foreground">
                      {t(activeTool.labelKey)}
                    </span>
                    <div
                      role="group"
                      aria-label={t("preview.toolsGroupAriaLabel")}
                      className="flex shrink-0 items-center gap-0.5 rounded-lg border border-border/50 bg-muted/30 p-0.5"
                    >
                      {TOOLS.map(({ id, labelKey, icon: Icon, seekTime }) => {
                        const label = t(labelKey);
                        return (
                          <button
                            key={id}
                            type="button"
                            title={label}
                            aria-label={label}
                            aria-pressed={activeToolId === id}
                            onClick={() => seekTo(seekTime)}
                            className={cn(
                              "inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                              activeToolId === id &&
                                "bg-background text-foreground shadow-sm"
                            )}
                          >
                            <Icon className="h-3 w-3" />
                          </button>
                        );
                      })}
                    </div>
                  </header>

                  <div className="min-h-0 flex-1 overflow-hidden">
                    {activeToolId === "terminal" && (
                      <AnimatedTerminalView
                        now={now}
                        isLiveRun={isLiveTerminalRun}
                      />
                    )}
                    {activeToolId === "files" && <AnimatedFilesView now={now} />}
                    {activeToolId === "git" && <AnimatedGitView now={now} />}
                    {activeToolId === "browser" && (
                      <AnimatedBrowserView now={now} />
                    )}
                    {activeToolId === "desktop" && (
                      <AnimatedDesktopView now={now} />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,transparent_55%,rgba(99,102,241,0.04))]" />
        </div>

        {/* 4 True-3D Floating Depth Cards — Cleanly Positioned Outside Window Corners (Zero UI Overlap) */}
        <div
          ref={(el) => {
            floatRefs.current[0] = el;
          }}
          aria-hidden="true"
          className="landing-float pointer-events-none absolute -top-11 left-2 z-20 hidden md:block lg:-left-8 lg:-top-11"
        >
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
              pulseCard0
                ? "border-violet-500/60 shadow-[0_0_28px_-6px_rgba(139,92,246,0.45)]"
                : "border-border/80"
            )}
          >
            <IconBadge tone="violet">
              <LuBrain className="h-3.5 w-3.5" />
            </IconBadge>
            <div className="leading-tight">
              <div className="font-medium text-foreground">
                {t("architecture.floatCards.vmAttachedTitle")}
              </div>
              <div className="font-mono text-[11px] text-muted-foreground">
                {t("architecture.floatCards.vmAttachedSubtitle")}
              </div>
            </div>
          </div>
        </div>

        <div
          ref={(el) => {
            floatRefs.current[1] = el;
          }}
          aria-hidden="true"
          className="landing-float pointer-events-none absolute -top-11 right-2 z-20 hidden md:block lg:-right-8 lg:-top-11"
        >
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
              pulseCard1
                ? "border-emerald-500/60 shadow-[0_0_28px_-6px_rgba(16,185,129,0.45)]"
                : "border-border/80"
            )}
          >
            <IconBadge tone="emerald">
              <LuCheck className="h-3.5 w-3.5" />
            </IconBadge>
            <div className="leading-tight">
              <div className="font-medium text-foreground">
                {t("architecture.floatCards.testsPassedTitle")}
              </div>
              <div className="font-mono text-[11px] text-muted-foreground">
                root@neuronrunner:/workspace/neuronrunner
              </div>
            </div>
          </div>
        </div>

        <div
          ref={(el) => {
            floatRefs.current[2] = el;
          }}
          aria-hidden="true"
          className="landing-float pointer-events-none absolute -bottom-11 left-2 z-20 hidden md:block lg:-bottom-11 lg:-left-8"
        >
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
              pulseCard2
                ? "border-cyan-500/60 shadow-[0_0_28px_-6px_rgba(6,182,212,0.45)]"
                : "border-border/80"
            )}
          >
            <IconBadge tone="cyan">
              <LuMonitor className="h-3.5 w-3.5" />
            </IconBadge>
            <div className="leading-tight">
              <div className="font-medium text-foreground">
                {t("architecture.floatCards.vncTitle")}
              </div>
              <div className="font-mono text-[11px] text-muted-foreground">
                {t("architecture.floatCards.vncSubtitle")}
              </div>
            </div>
          </div>
        </div>

        <div
          ref={(el) => {
            floatRefs.current[3] = el;
          }}
          aria-hidden="true"
          className="landing-float pointer-events-none absolute -bottom-11 right-2 z-20 hidden md:block lg:-bottom-11 lg:-right-8"
        >
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border bg-card/90 px-3 py-2 text-xs shadow-xl shadow-indigo-950/10 backdrop-blur-md transition-all duration-300 dark:shadow-black/40",
              pulseCard3
                ? "border-indigo-500/60 shadow-[0_0_28px_-6px_rgba(99,102,241,0.45)]"
                : "border-border/80"
            )}
          >
            <IconBadge tone="indigo">
              <LuGitPullRequest className="h-3.5 w-3.5" />
            </IconBadge>
            <div className="leading-tight">
              <div className="font-medium text-foreground">
                {t("architecture.floatCards.prOpenedTitle")}
              </div>
              <div className="text-[11px] text-muted-foreground">
                neuronrunner · feat/launch → main
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
