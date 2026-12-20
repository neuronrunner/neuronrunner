"use client";

import React, { useEffect, useState } from "react";
import { Cloud, Copy, HardDrive, Minus, Server, Settings2, Square, X } from "lucide-react";
import { NeuronLogo } from "@/components/neuron-logo";
import { getDesktopBridge, type ServerProfile } from "@/lib/desktop-bridge";
import { cn } from "@/lib/utils";
import type { DesktopControlTab } from "./desktop-control-center";

interface DesktopTitlebarProps {
  activeProfile: ServerProfile | null;
  onOpenControlCenter: (tab: DesktopControlTab) => void;
}

export default function DesktopTitlebar({
  activeProfile,
  onOpenControlCenter,
}: DesktopTitlebarProps) {
  const bridge = getDesktopBridge();
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    let mounted = true;
    void bridge.window
      .isMaximized()
      .then((max) => {
        if (mounted) setIsMaximized(Boolean(max));
      })
      .catch(() => {});

    const off = bridge.events.onWindowMaximizedChange((max) => {
      setIsMaximized(Boolean(max));
    });

    return () => {
      mounted = false;
      off();
    };
  }, [bridge]);

  if (!bridge) return null;

  const isMac = bridge.platform === "darwin";

  const handleToggleMaximize = async () => {
    try {
      const next = await bridge.window.toggleMaximize();
      setIsMaximized(Boolean(next));
    } catch {
      // Ignore transient IPC errors
    }
  };

  const ProfileIcon =
    activeProfile?.kind === "local"
      ? HardDrive
      : activeProfile?.kind === "self-hosted"
        ? Server
        : Cloud;

  return (
    <>
      {!isMac && !isMaximized && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[1300] ring-1 ring-inset ring-border/80 dark:ring-white/[0.09]"
        />
      )}
      <header
      className={cn(
        "desktop-drag-region fixed top-0 inset-x-0 z-[1200] flex h-9 items-center justify-between border-b border-border/70 dark:border-white/[0.06] bg-background/95 dark:bg-[#07070c]/95 text-foreground backdrop-blur-md select-none",
        isMac ? "pl-[78px] pr-2.5" : "pl-3 pr-0"
      )}
      onDoubleClick={() => void handleToggleMaximize()}
      data-testid="desktop-titlebar"
    >
      {/* Left: Brand */}
      <div className="flex items-center gap-2 min-w-0">
        <NeuronLogo size={16} className="text-foreground shrink-0" />
        <span className="font-mono text-[12px] tracking-[-0.02em] leading-none truncate">
          <span className="font-semibold text-foreground">neuron</span>
          <span className="font-light text-muted-foreground">_runner</span>
        </span>
      </div>

      {/* Center: Active Server Profile Pill */}
      <div className="desktop-no-drag absolute left-1/2 -translate-x-1/2 hidden sm:flex items-center">
        <button
          type="button"
          onClick={() => onOpenControlCenter("servers")}
          data-testid="desktop-titlebar-profile"
          className="flex items-center gap-1.5 rounded-full border border-border/70 dark:border-white/[0.08] bg-muted/40 dark:bg-white/[0.03] px-2.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted/80 dark:hover:bg-white/[0.07] hover:text-foreground transition-colors max-w-[260px]"
          title="Server & Runtime Profiles (Ctrl+Shift+D)"
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]" />
          <ProfileIcon className="h-3 w-3 shrink-0 opacity-80" />
          <span className="truncate font-medium text-foreground/90">
            {activeProfile?.name || "Neuron Runner Cloud"}
          </span>
        </button>
      </div>

      {/* Right: Utility & Native-Style Window Controls */}
      <div className="desktop-no-drag flex items-center h-full shrink-0">
        <button
          type="button"
          onClick={() => onOpenControlCenter("servers")}
          data-testid="desktop-titlebar-settings"
          className={cn(
            "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground transition-colors",
            !isMac && "mr-1.5"
          )}
          aria-label="Desktop Control Center"
          title="Desktop Control Center (Ctrl+Shift+D)"
        >
          <Settings2 className="h-3.5 w-3.5" />
        </button>

        {!isMac && (
          <div className="flex items-center h-full" role="group" aria-label="Window controls">
            <button
              type="button"
              onClick={() => void bridge.window.minimize()}
              data-testid="desktop-win-minimize"
              aria-label="Minimize"
              title="Minimize"
              className="inline-flex h-full w-11 items-center justify-center text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground transition-colors"
            >
              <Minus className="h-3.5 w-3.5 stroke-[1.75]" />
            </button>
            <button
              type="button"
              onClick={() => void handleToggleMaximize()}
              data-testid="desktop-win-maximize"
              aria-label={isMaximized ? "Restore" : "Maximize"}
              title={isMaximized ? "Restore" : "Maximize"}
              className="inline-flex h-full w-11 items-center justify-center text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground transition-colors"
            >
              {isMaximized ? (
                <Copy className="h-3 w-3 stroke-[1.75] -scale-x-100" />
              ) : (
                <Square className="h-3 w-3 stroke-[1.75]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void bridge.window.close()}
              data-testid="desktop-win-close"
              aria-label="Close"
              title="Close"
              className="inline-flex h-full w-11 items-center justify-center text-muted-foreground hover:bg-[#e81123] hover:text-white transition-colors"
            >
              <X className="h-3.5 w-3.5 stroke-[1.75]" />
            </button>
          </div>
        )}
      </div>
    </header>
    </>
  );
}
