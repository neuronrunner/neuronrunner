"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { LuArrowRight, LuCloud, LuLaptop, LuServer } from "react-icons/lu";
import Landing3DShowcase from "@/components/landing/landing-3d-showcase";
import { cn } from "@/lib/utils";

/**
 * Interactive quickstart path selector and live Neuron Runner Workspace
 * preview (reusing the exact Landing3DShowcase workspace component) shown at
 * `/docs` (`/docs/introduction`).
 */
export function DocsOverviewHero() {
  const { t } = useTranslation("docs");
  const [activeCallout, setActiveCallout] = useState<"machine" | "chat" | "tools" | null>(null);

  const paths = [
    {
      id: "local",
      icon: LuLaptop,
      badge: t("overview.localBadge"),
      title: t("overview.localTitle"),
      desc: t("overview.localDesc"),
      to: "/docs/install-desktop",
      cta: t("overview.localCta"),
    },
    {
      id: "cloud",
      icon: LuCloud,
      badge: t("overview.cloudBadge"),
      title: t("overview.cloudTitle"),
      desc: t("overview.cloudDesc"),
      to: "/docs/cloud-vms",
      cta: t("overview.cloudCta"),
    },
    {
      id: "ssh",
      icon: LuServer,
      badge: t("overview.sshBadge"),
      title: t("overview.sshTitle"),
      desc: t("overview.sshDesc"),
      to: "/docs/ssh-servers",
      cta: t("overview.sshCta"),
    },
  ];

  const callouts: {
    id: "machine" | "chat" | "tools";
    num: string;
    title: string;
    desc: string;
    seekSec: number;
  }[] = [
    {
      id: "machine",
      num: "1",
      title: t("overview.calloutMachine"),
      desc: t("overview.calloutMachineDesc"),
      seekSec: 0.85,
    },
    {
      id: "chat",
      num: "2",
      title: t("overview.calloutChat"),
      desc: t("overview.calloutChatDesc"),
      seekSec: 2.4,
    },
    {
      id: "tools",
      num: "3",
      title: t("overview.calloutTools"),
      desc: t("overview.calloutToolsDesc"),
      seekSec: 28.8,
    },
  ];

  const jumpToScene = (id: "machine" | "chat" | "tools", seekSec: number) => {
    setActiveCallout(id);
    if (typeof window !== "undefined") {
      window.neuronAnimation?.seek(seekSec);
    }
  };

  return (
    <section className="mb-8 space-y-5">
      {/* Three-way runtime path chooser */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {paths.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.id}
              to={item.to}
              className="group flex flex-col justify-between rounded-xl border border-border/80 bg-card/55 p-4 transition-all hover:-translate-y-0.5 hover:border-indigo-500/45 hover:bg-card"
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-500/25 bg-indigo-500/10 text-indigo-500 dark:text-indigo-400">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {item.badge}
                  </span>
                </div>
                <h2 className="text-sm font-semibold text-foreground group-hover:text-indigo-500 dark:group-hover:text-indigo-400">
                  {item.title}
                </h2>
                <p className="text-xs leading-relaxed text-muted-foreground">{item.desc}</p>
              </div>
              <div className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-indigo-500 dark:text-indigo-400">
                <span>{item.cta}</span>
                <LuArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </div>
            </Link>
          );
        })}
      </div>

      {/* Real live Neuron Runner Workspace (exact same component as / and /download) */}
      <div className="overflow-hidden rounded-2xl border border-border/80 bg-card/40 shadow-lg shadow-black/10 dark:border-white/10 dark:shadow-black/50">
        <div className="p-3 sm:p-4">
          <div className="mx-auto w-full min-w-0 sm:[zoom:0.64]">
            <Landing3DShowcase controls flat />
          </div>
        </div>

        {/* Interactive 1 · 2 · 3 workspace control callouts */}
        <div className="grid grid-cols-1 divide-y divide-border/60 border-t border-border/70 bg-muted/20 md:grid-cols-3 md:divide-x md:divide-y-0">
          {callouts.map((item) => {
            const isSelected = activeCallout === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => jumpToScene(item.id, item.seekSec)}
                className={cn(
                  "flex items-start gap-2.5 px-3.5 py-3 text-left transition-colors",
                  isSelected ? "bg-indigo-500/[0.08]" : "hover:bg-muted/40"
                )}
              >
                <span
                  className={cn(
                    "mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold transition-colors",
                    isSelected
                      ? "bg-indigo-500 text-white"
                      : "bg-indigo-500/20 text-indigo-600 dark:text-indigo-300"
                  )}
                >
                  {item.num}
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">{item.title}</div>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                    {item.desc}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {/* Footer CTAs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 bg-muted/30 px-4 py-3">
          <Link
            to="/docs/first-task"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-500"
          >
            <span>{t("overview.firstTaskCta")}</span>
            <LuArrowRight className="h-3.5 w-3.5" />
          </Link>
          <Link
            to="/docs/quickstart"
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>{t("overview.selfHostCta")}</span>
            <LuArrowRight className="h-3 w-3" />
          </Link>
        </div>
      </div>
    </section>
  );
}
