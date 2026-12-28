"use client";

import React, { useEffect, useState } from "react";
import { Cloud, Copy, HardDrive, Minus, Server, Settings2, Square, X } from "lucide-react";
import { getDesktopBridge, type ServerProfile } from "@/lib/desktop-bridge";
import { usePathname } from "@/lib/navigation";
import useAuthStore from "@/stores/auth";
import useWorkspaceTabsStore from "@/stores/workspace-tabs";
import type { DesktopControlTab } from "./desktop-control-center";

interface DesktopTitlebarProps {
  activeProfile: ServerProfile | null;
  onOpenControlCenter: (tab: DesktopControlTab) => void;
}

/**
 * Unified Desktop window controls that sit seamlessly inside the app's own 44px
 * top bar (no separate double titlebar or duplicate logo). When logged out on the
 * auth screen, renders a subtle invisible drag strip across the top edge.
 */
export default function DesktopTitlebar({
  activeProfile,
  onOpenControlCenter,
}: DesktopTitlebarProps) {
  const bridge = getDesktopBridge();
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const pathname = usePathname() || "";
  const isSplit = useWorkspaceTabsStore((s) => s.isSplit);
  const tabs = useWorkspaceTabsStore((s) => s.tabs);
  const activeTabId = useWorkspaceTabsStore((s) => s.activeTabId);
  const activePrimaryTab = tabs.find((item) => item.id === activeTabId) || tabs[0];
  const hasPrimaryFileTab = Boolean(
    activePrimaryTab &&
      !["chat", "files", "terminal", "git", "browser", "desktop"].includes(activePrimaryTab.type) &&
      (pathname.startsWith("/pull-requests") || pathname.startsWith("/issues")),
  );
  const isLoggedIn = Boolean(user && token);
  const hasAdjacentToolbar =
    isLoggedIn &&
    (pathname === "/new" ||
      pathname === "/chat" ||
      pathname.startsWith("/chat/") ||
      hasPrimaryFileTab ||
      isSplit);
  const [isMaximized, setIsMaximized] = useState(false);

  const isMac = bridge?.platform === "darwin";

  useEffect(() => {
    if (!bridge) return;
    document.documentElement.classList.toggle("nr-desktop-mac", isMac);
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
      document.documentElement.classList.remove("nr-desktop-mac");
      off();
    };
  }, [bridge, isMac]);

  if (!bridge) return null;

  const handleToggleMaximize = async () => {
    try {
      const next = await bridge.window.toggleMaximize();
      setIsMaximized(Boolean(next));
    } catch {
      // Ignore transient IPC errors
    }
  };

  const showProfileChip = Boolean(activeProfile && activeProfile.kind !== "cloud");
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

      {/* Auth / logged-out screens have no workspace header, so keep a transparent top drag strip */}
      {!isLoggedIn && (
        <div
          aria-hidden="true"
          onDoubleClick={() => void handleToggleMaximize()}
          className="desktop-drag-region fixed top-0 left-0 right-[var(--desktop-win-controls-inset,172px)] z-[1190] h-11 select-none"
        />
      )}

      {/* Top-right window controls unified into the 44px app header row */}
      <div
        data-testid="desktop-titlebar"
        className="desktop-no-drag fixed top-0 right-0 z-[1200] flex h-11 items-center gap-0.5 pr-2 select-none"
      >
        {showProfileChip && activeProfile && (
          <button
            type="button"
            onClick={() => onOpenControlCenter("servers")}
            data-testid="desktop-titlebar-profile"
            className="hidden md:inline-flex items-center gap-1.5 mr-1 rounded-full border border-border/70 dark:border-white/[0.08] bg-muted/40 dark:bg-white/[0.03] px-2 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors max-w-[160px]"
            title="Server & Runtime Profiles (Ctrl+Shift+D)"
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
            <ProfileIcon className="h-3 w-3 shrink-0 opacity-80" />
            <span className="truncate font-medium text-foreground/90">
              {activeProfile.name}
            </span>
          </button>
        )}

        {hasAdjacentToolbar && (
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-border/60" />
        )}

        <button
          type="button"
          onClick={() => onOpenControlCenter("servers")}
          data-testid="desktop-titlebar-settings"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
          aria-label="Desktop Control Center"
          title="Desktop Control Center (Ctrl+Shift+D)"
        >
          <Settings2 className="h-3.5 w-3.5" />
        </button>

        {!isMac && (
          <div className="flex items-center gap-0.5" role="group" aria-label="Window controls">
            <button
              type="button"
              onClick={() => void bridge.window.minimize()}
              data-testid="desktop-win-minimize"
              aria-label="Minimize"
              title="Minimize"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
            >
              <Minus className="h-3.5 w-3.5 stroke-[1.75]" />
            </button>
            <button
              type="button"
              onClick={() => void handleToggleMaximize()}
              data-testid="desktop-win-maximize"
              aria-label={isMaximized ? "Restore" : "Maximize"}
              title={isMaximized ? "Restore" : "Maximize"}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors"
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
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-red-500/90 hover:text-white transition-colors"
            >
              <X className="h-3.5 w-3.5 stroke-[1.75]" />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
