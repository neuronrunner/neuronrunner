"use client";

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  LuArrowRight,
  LuBox,
  LuCheck,
  LuCopy,
  LuDownload,
  LuEye,
  LuNetwork,
  LuRefreshCw,
  LuSparkles,
  LuTerminal,
} from "react-icons/lu";
import { FaApple, FaLinux, FaWindows } from "react-icons/fa6";
import { IoLogoGithub } from "react-icons/io5";
import Landing3DShowcase from "@/components/landing/landing-3d-showcase";
import NeuronLogo from "@/components/neuron-logo";
import { SEO } from "@/components/seo";
import bundledReleases from "@/data/changelog-releases.json";
import {
  fetchLiveReleases,
  findLatestDesktopRelease,
  readCachedReleases,
  writeCachedReleases,
  type RawRelease,
  type ReleaseAsset,
} from "@/lib/changelog";
import { env } from "@/lib/env";
import { cn } from "@/lib/utils";
import useSignupStore from "@/stores/signup";

type DetectedOS = "mac-arm64" | "mac-x64" | "win" | "linux-deb" | "linux-appimage";

interface DesktopReleaseInfo {
  version: string;
  tag: string;
  publishedAt?: string;
  releaseUrl: string;
  assets: {
    macArmDmg?: string;
    macArmPkg?: string;
    macIntelDmg?: string;
    macIntelPkg?: string;
    winExe?: string;
    linuxDeb?: string;
    linuxAppImage?: string;
  };
}

const REPO_RELEASES_URL = "https://github.com/neuronrunner/neuronrunner/releases";

function toDesktopReleaseInfo(raw: RawRelease | null): DesktopReleaseInfo {
  if (!raw) {
    return {
      version: "0.2.7",
      tag: "desktop-v0.2.7",
      releaseUrl: REPO_RELEASES_URL,
      assets: {},
    };
  }
  const cleanVersion = raw.tag.replace(/^desktop-v/i, "").replace(/^v/i, "") || "0.2.7";
  return {
    version: cleanVersion,
    tag: raw.tag,
    publishedAt: raw.published_at,
    releaseUrl: raw.html_url || REPO_RELEASES_URL,
    assets: matchDesktopAssets(Array.isArray(raw.assets) ? raw.assets : []),
  };
}

function detectVisitorOS(): DetectedOS {
  if (typeof navigator === "undefined") return "mac-arm64";
  const ua = (navigator.userAgent || "").toLowerCase();
  const platform = (
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    ""
  ).toLowerCase();

  if (platform.includes("win") || ua.includes("windows")) return "win";
  if (platform.includes("linux") || ua.includes("linux")) {
    if (ua.includes("ubuntu") || ua.includes("debian") || ua.includes("mint") || ua.includes("pop")) {
      return "linux-deb";
    }
    return "linux-appimage";
  }
  if (platform.includes("mac") || ua.includes("mac os")) {
    if (ua.includes("intel") && !ua.includes("arm")) return "mac-x64";
    return "mac-arm64";
  }
  return "mac-arm64";
}

function matchDesktopAssets(assets: ReleaseAsset[]): DesktopReleaseInfo["assets"] {
  const byName = (re: RegExp) => assets.find((a) => re.test(a.name))?.browser_download_url;
  const anyDmg = byName(/\.dmg$/i);
  const anyPkg = byName(/\.pkg$/i);
  return {
    macArmDmg: byName(/arm64.*\.dmg$|apple.*\.dmg$/i) || anyDmg,
    macArmPkg: byName(/arm64.*\.pkg$|apple.*\.pkg$/i) || anyPkg,
    macIntelDmg: byName(/(x64|x86_64|intel).*\.dmg$/i) || anyDmg,
    macIntelPkg: byName(/(x64|x86_64|intel).*\.pkg$/i) || anyPkg,
    winExe: byName(/\.exe$/i),
    linuxDeb: byName(/\.deb$/i),
    linuxAppImage: byName(/\.AppImage$/i),
  };
}

const HIGHLIGHTS = [
  {
    id: "local",
    icon: LuBox,
    title: "Zero-Cost Local Execution ($0/hr)",
    description:
      "Run Claude Code, Codex, OpenCode, and Antigravity locally in an isolated Docker container or a bwrap-sandboxed project folder with zero cloud compute cost.",
    surface: "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    hoverBorder: "hover:border-emerald-500/40",
  },
  {
    id: "live-sync",
    icon: LuEye,
    title: "On-Demand Live Multi-Device Sync",
    description:
      "Start a local agent on your laptop and watch or cancel it live from your phone or browser. Offline-resilient outbox syncs your chats, memories, and git diffs.",
    surface: "border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
    hoverBorder: "hover:border-indigo-500/40",
  },
  {
    id: "ssh-ports",
    icon: LuNetwork,
    title: "Localhost Port Forwarding & SSH BYO-Server",
    description:
      "Open remote VM ports right on 127.0.0.1:3000, connect your own Hetzner/AWS/GPU server with auto-generated Ed25519 keys, and jump straight into Cursor or VS Code.",
    surface: "border-cyan-500/25 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400",
    hoverBorder: "hover:border-cyan-500/40",
  },
  {
    id: "native",
    icon: LuRefreshCw,
    title: "Native Experience & Auto-Updates",
    description:
      "Frameless custom titlebar, OS Keychain token encryption, system-browser OAuth, native agent completion alerts, and silent background updates via GitHub Releases.",
    surface: "border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-400",
    hoverBorder: "hover:border-violet-500/40",
  },
] as const;

const MODE_COMPARISON = [
  {
    feature: "Claude / Codex / OpenCode / Antigravity (BYOS & BYOK)",
    browser: true,
    desktop: true,
  },
  {
    feature: "Cloud Linux VMs with persistent workspace & live noVNC Desktop",
    browser: true,
    desktop: true,
  },
  {
    feature: "Free Local Docker Containers & Local Folder Mode ($0/hr)",
    browser: false,
    desktop: true,
  },
  {
    feature: "Live mobile/web watching & remote cancel for local agents",
    browser: false,
    desktop: true,
  },
  {
    feature: "Localhost port forwarding (127.0.0.1) & SSH BYO-Server + IDE launch",
    browser: false,
    desktop: true,
  },
  {
    feature: "OS Keychain storage, tray icon, native notifications & auto-updates",
    browser: false,
    desktop: true,
  },
];

export default function DownloadPage() {
  const { i18n } = useTranslation("landing");
  const isTr = (i18n.language || "").toLowerCase().startsWith("tr");
  const openSignup = useSignupStore((s) => s.setOpen);

  const [detectedOS, setDetectedOS] = useState<DetectedOS>("mac-arm64");
  const [release, setRelease] = useState<DesktopReleaseInfo>(() => {
    const cached = readCachedReleases();
    const initial = cached && cached.length > 0 ? cached : (bundledReleases as RawRelease[]);
    return toDesktopReleaseInfo(findLatestDesktopRelease(initial));
  });
  const [shell, setShell] = useState<"bash" | "powershell" | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");

  useEffect(() => {
    setDetectedOS(detectVisitorOS());
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetchLiveReleases(env.API_URL, controller.signal)
      .then((live) => {
        if (!active || !live || live.length === 0) return;
        writeCachedReleases(live);
        const latest = findLatestDesktopRelease(live);
        if (latest) setRelease(toDesktopReleaseInfo(latest));
      })
      .catch(() => {
        // Keep bundled release snapshot fallback
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  const primaryDownload = useMemo(() => {
    const fallback = release.releaseUrl;
    switch (detectedOS) {
      case "mac-arm64":
        return {
          osName: "macOS (Apple Silicon)",
          badge: "M1 / M2 / M3 / M4",
          primaryLabel: isTr ? "macOS için İndir (Apple Silicon)" : "Download for macOS (Apple Silicon)",
          primaryUrl: release.assets.macArmDmg || release.assets.macArmPkg || fallback,
          primaryExt: release.assets.macArmDmg ? ".dmg" : ".pkg",
          secondaryLabel: isTr ? "Otomatik Docker Kurulumlu (.pkg)" : "Installer with Auto-Docker (.pkg)",
          secondaryUrl: release.assets.macArmPkg || fallback,
          icon: FaApple,
        };
      case "mac-x64":
        return {
          osName: "macOS (Intel)",
          badge: "x86_64",
          primaryLabel: isTr ? "macOS için İndir (Intel)" : "Download for macOS (Intel)",
          primaryUrl: release.assets.macIntelDmg || release.assets.macIntelPkg || fallback,
          primaryExt: release.assets.macIntelDmg ? ".dmg" : ".pkg",
          secondaryLabel: isTr ? "Otomatik Docker Kurulumlu (.pkg)" : "Installer with Auto-Docker (.pkg)",
          secondaryUrl: release.assets.macIntelPkg || fallback,
          icon: FaApple,
        };
      case "win":
        return {
          osName: "Windows 10 / 11",
          badge: "64-bit Installer",
          primaryLabel: isTr ? "Windows için İndir (.exe)" : "Download for Windows (.exe)",
          primaryUrl: release.assets.winExe || fallback,
          primaryExt: ".exe",
          secondaryLabel: isTr ? "Tüm Sürümleri Gör" : "View All Releases",
          secondaryUrl: fallback,
          icon: FaWindows,
        };
      case "linux-deb":
        return {
          osName: "Linux (Debian / Ubuntu)",
          badge: "amd64 .deb",
          primaryLabel: isTr ? "Linux için İndir (.deb)" : "Download for Linux (.deb)",
          primaryUrl: release.assets.linuxDeb || fallback,
          primaryExt: ".deb",
          secondaryLabel: isTr ? "Taşınabilir AppImage İndir" : "Download Portable .AppImage",
          secondaryUrl: release.assets.linuxAppImage || fallback,
          icon: FaLinux,
        };
      default:
        return {
          osName: "Linux",
          badge: "x86_64 AppImage",
          primaryLabel: isTr ? "Linux için İndir (.AppImage)" : "Download for Linux (.AppImage)",
          primaryUrl: release.assets.linuxAppImage || release.assets.linuxDeb || fallback,
          primaryExt: ".AppImage",
          secondaryLabel: isTr ? "Debian / Ubuntu (.deb)" : "Debian / Ubuntu (.deb)",
          secondaryUrl: release.assets.linuxDeb || fallback,
          icon: FaLinux,
        };
    }
  }, [detectedOS, release, isTr]);

  const windows = (shell ?? (detectedOS === "win" ? "powershell" : "bash")) === "powershell";
  const scriptUrl = windows ? "https://neuronrunner.com/install.ps1" : "https://neuronrunner.com/install.sh";
  const command = windows ? `irm ${scriptUrl} | iex` : `curl -fsSL ${scriptUrl} | bash`;

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyState("copied");
    } catch {
      setCopyState("manual");
    }
  };

  const PrimaryIcon = primaryDownload.icon;

  return (
    <div className="landing-scroll relative flex-1 min-h-0 overflow-x-hidden overflow-y-auto">
      <SEO
        title="Download Neuron Runner Desktop — macOS, Windows & Linux"
        description="Download Neuron Runner Desktop for macOS, Windows, and Linux. Run Claude Code, Codex, OpenCode, and Antigravity locally ($0/hr) or on Cloud VMs with automatic Cloud Sync, SSH BYO-Server, and localhost port forwarding."
        canonical="https://neuronrunner.com/download"
      />

      <div className="relative isolate flex min-h-full flex-col">
        {/* Ambient backdrop matching LandingPage */}
        <div
          aria-hidden="true"
          className="nr-enter-backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-[720px] bg-[radial-gradient(ellipse_55%_44%_at_50%_-4%,rgba(99,102,241,0.18),transparent_68%),radial-gradient(ellipse_40%_32%_at_82%_14%,rgba(34,211,238,0.12),transparent_65%),radial-gradient(ellipse_35%_28%_at_16%_18%,rgba(16,185,129,0.09),transparent_65%)]"
        />
        <div
          aria-hidden="true"
          className="landing-grid nr-enter-backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-[560px] opacity-65 dark:opacity-90"
        />

        <section className="relative mx-auto grid w-full max-w-[1280px] items-center gap-6 px-5 pt-24 sm:px-8 lg:grid-cols-2 lg:gap-14 lg:pt-32">
          <div className="mx-auto flex w-full min-w-0 max-w-xl flex-col items-center text-center lg:items-start lg:text-left">
            <div className="nr-enter inline-flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <span className="size-2 rounded-full bg-emerald-500" />
              Desktop v{release.version} · {isTr ? "Ücretsiz yerel mod" : "Free local mode"}
            </div>
            <h1 className="nr-enter nr-d1 mt-3 text-balance text-4xl font-semibold leading-tight tracking-[-0.05em] sm:text-5xl xl:text-6xl">
              Neuron Runner{" "}
              <span className="bg-gradient-to-r from-indigo-500 via-violet-500 to-cyan-500 bg-clip-text text-transparent">
                Desktop
              </span>
            </h1>
            <p className="nr-enter nr-d2 mt-3 max-w-2xl text-pretty text-sm leading-relaxed text-muted-foreground sm:text-base">
              {isTr
                ? "Claude Code, Codex, OpenCode ve Antigravity’yi bilgisayarında çalıştır. Kod değişikliklerini incele, sonucu her yerden canlı izle."
                : "Run Claude Code, Codex, OpenCode and Antigravity on your computer. Review code changes and watch your agent work from anywhere."}
            </p>
            {/* Primary OS-aware CTA */}
            <div className="nr-enter nr-d3 mt-5 flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap sm:justify-center lg:justify-start">
              <a
                href={primaryDownload.primaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="download-primary-cta"
                className="group inline-flex min-h-12 items-center justify-center gap-2.5 rounded-xl bg-foreground px-6 text-sm font-semibold text-background shadow-lg shadow-indigo-500/20 transition-all duration-200 hover:-translate-y-0.5 hover:opacity-95"
              >
                <PrimaryIcon className="h-4 w-4 shrink-0" />
                <span>{primaryDownload.primaryLabel}</span>
                <LuDownload className="h-4 w-4 shrink-0 transition-transform group-hover:translate-y-0.5" />
              </a>

              <a
                href={primaryDownload.secondaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-border/80 bg-background/80 px-5 text-sm font-medium text-foreground backdrop-blur-md transition-colors hover:bg-muted/70"
              >
                <span>{primaryDownload.secondaryLabel}</span>
                <LuArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
              </a>
            </div>

            <div className="nr-enter nr-d4 mt-5 w-full max-w-xl rounded-2xl border bg-card/90 p-2 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2 text-xs">
                <span className="inline-flex items-center gap-2 font-medium">
                  <LuTerminal /> {isTr ? "Tek komutla kur" : "One-line install"}
                </span>
                <div className="flex gap-1">
                  {(["bash", "powershell"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={windows === (option === "powershell")}
                      className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                      onClick={() => { setShell(option); setCopyState("idle"); }}
                    >
                      {option === "bash" ? "macOS / Linux" : "Windows"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-xl bg-zinc-950 py-2 pl-4 pr-2 text-left text-white">
                <code className="min-w-0 select-all break-words text-xs sm:text-sm">{command}</code>
                <button
                  type="button"
                  onClick={copyCommand}
                  aria-label={isTr ? "Komutu kopyala" : "Copy command"}
                  className="rounded-lg p-2 hover:bg-white/15"
                >
                  {copyState === "copied" ? <LuCheck className="text-emerald-400" /> : <LuCopy />}
                </button>
              </div>
              <div className="flex flex-wrap justify-between gap-1 px-2 pt-2 text-[11px] text-muted-foreground">
                <span role="status">
                  {copyState === "manual" ? (isTr ? "Komutu seçip kopyala" : "Select and copy the command")
                    : copyState === "copied" ? (isTr ? "Kopyalandı" : "Copied")
                    : windows ? "PowerShell" : "Bash · Python 3 / Node.js"}
                </span>
                <a href={scriptUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                  {isTr ? "Kurulum betiğini incele" : "Inspect installer"}
                </a>
              </div>
            </div>
          </div>
          <div className="nr-enter-stage nr-d3 mx-auto w-full min-w-0 max-w-xl sm:[zoom:0.5] sm:max-w-6xl lg:[zoom:0.42] xl:[zoom:0.5]">
            <Landing3DShowcase startOnDesktop />
          </div>
        </section>

        {/* All Platforms Grid */}
        <section className="px-5 py-14 sm:px-8" id="platforms">
          <div className="mx-auto max-w-6xl">
            <div className="nr-enter nr-d4 mb-10 flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-end">
              <div>
                <p className="mb-2 font-mono text-xs uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">
                  {isTr ? "Tüm Platformlar" : "All Platforms"}
                </p>
                <h2 className="text-2xl font-semibold tracking-[-0.03em] text-foreground sm:text-3xl">
                  {isTr ? "İşletim sistemini seç" : "Choose your platform"}
                </h2>
              </div>
              <a
                href={release.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
              >
                <IoLogoGithub className="h-4 w-4" />
                <span>{isTr ? `GitHub Releases (v${release.version})` : `All GitHub Releases (v${release.version})`}</span>
              </a>
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
              {/* macOS Card */}
              <div
                data-testid="download-card-macos"
                style={{ animationDelay: "280ms" }}
                className={cn(
                  "nr-enter flex flex-col justify-between rounded-2xl border bg-card/70 p-6 backdrop-blur-sm transition-colors",
                  detectedOS.startsWith("mac")
                    ? "border-indigo-500/45 shadow-lg shadow-indigo-500/10"
                    : "border-border/70 hover:border-border"
                )}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-border/60 bg-background text-foreground">
                      <FaApple className="h-6 w-6" />
                    </span>
                    {detectedOS.startsWith("mac") && (
                      <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-indigo-500 dark:text-indigo-300">
                        {isTr ? "Önerilen" : "Detected"}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-4 text-lg font-semibold text-foreground">macOS</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    macOS 13 (Ventura) or newer · Apple Silicon &amp; Intel
                  </p>
                </div>

                <div className="mt-6 space-y-2">
                  <a
                    href={release.assets.macArmDmg || release.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center justify-between rounded-xl bg-foreground px-4 py-2.5 text-xs font-semibold text-background transition-opacity hover:opacity-90"
                  >
                    <span>Apple Silicon (.dmg)</span>
                    <LuDownload className="h-3.5 w-3.5" />
                  </a>
                  <a
                    href={release.assets.macIntelDmg || release.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center justify-between rounded-xl border border-border/70 bg-background/70 px-4 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
                  >
                    <span>Intel x64 (.dmg)</span>
                    <LuDownload className="h-3.5 w-3.5 text-muted-foreground" />
                  </a>
                  <a
                    href={release.assets.macArmPkg || release.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center justify-between rounded-xl border border-border/50 px-4 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                  >
                    <span>Universal Installer + Docker (.pkg)</span>
                    <LuDownload className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>

              {/* Windows Card */}
              <div
                data-testid="download-card-windows"
                style={{ animationDelay: "350ms" }}
                className={cn(
                  "nr-enter flex flex-col justify-between rounded-2xl border bg-card/70 p-6 backdrop-blur-sm transition-colors",
                  detectedOS === "win"
                    ? "border-indigo-500/45 shadow-lg shadow-indigo-500/10"
                    : "border-border/70 hover:border-border"
                )}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-border/60 bg-background text-sky-500">
                      <FaWindows className="h-5 w-5" />
                    </span>
                    {detectedOS === "win" && (
                      <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-indigo-500 dark:text-indigo-300">
                        {isTr ? "Önerilen" : "Detected"}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-4 text-lg font-semibold text-foreground">Windows</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Windows 10 / 11 (64-bit) · NSIS Installer with optional Docker Desktop setup
                  </p>
                </div>

                <div className="mt-6 space-y-2">
                  <a
                    href={release.assets.winExe || release.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center justify-between rounded-xl bg-foreground px-4 py-2.5 text-xs font-semibold text-background transition-opacity hover:opacity-90"
                  >
                    <span>Windows 64-bit (.exe)</span>
                    <LuDownload className="h-3.5 w-3.5" />
                  </a>
                  <div className="rounded-xl border border-border/50 bg-muted/25 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
                    {isTr
                      ? "Kurulum sırasında Docker Desktop yoksa otomatik kurulum sunar; doğrudan klasör ve Bulut VM modları Docker'sız da çalışır."
                      : "Offers automatic Docker Desktop setup during install. Local Folder and Cloud VM modes also work without Docker."}
                  </div>
                </div>
              </div>

              {/* Linux Card */}
              <div
                data-testid="download-card-linux"
                style={{ animationDelay: "420ms" }}
                className={cn(
                  "nr-enter flex flex-col justify-between rounded-2xl border bg-card/70 p-6 backdrop-blur-sm transition-colors",
                  detectedOS.startsWith("linux")
                    ? "border-indigo-500/45 shadow-lg shadow-indigo-500/10"
                    : "border-border/70 hover:border-border"
                )}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-border/60 bg-background text-amber-500">
                      <FaLinux className="h-6 w-6" />
                    </span>
                    {detectedOS.startsWith("linux") && (
                      <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 font-mono text-[10px] font-medium text-indigo-500 dark:text-indigo-300">
                        {isTr ? "Önerilen" : "Detected"}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-4 text-lg font-semibold text-foreground">Linux</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Ubuntu, Debian, Fedora, Arch · Native `bwrap` sandbox &amp; Docker Engine support
                  </p>
                </div>

                <div className="mt-6 space-y-2">
                  <a
                    href={release.assets.linuxDeb || release.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center justify-between rounded-xl bg-foreground px-4 py-2.5 text-xs font-semibold text-background transition-opacity hover:opacity-90"
                  >
                    <span>Debian / Ubuntu (.deb)</span>
                    <LuDownload className="h-3.5 w-3.5" />
                  </a>
                  <a
                    href={release.assets.linuxAppImage || release.releaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full items-center justify-between rounded-xl border border-border/70 bg-background/70 px-4 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
                  >
                    <span>Universal Portable (.AppImage)</span>
                    <LuDownload className="h-3.5 w-3.5 text-muted-foreground" />
                  </a>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Desktop Highlights */}
        <section className="px-5 py-14 sm:px-8">
          <div className="mx-auto max-w-6xl">
            <div className="mb-10 max-w-2xl">
              <p className="mb-2 font-mono text-xs uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">
                {isTr ? "Neden Masaüstü?" : "Why Desktop"}
              </p>
              <h2 className="text-2xl font-semibold tracking-[-0.03em] text-foreground sm:text-3xl">
                {isTr
                  ? "Tarayıcı sekmesinden çok daha fazlası"
                  : "Built for developers who run parallel AI agents"}
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {HIGHLIGHTS.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "rounded-2xl border border-border/70 bg-card/60 p-6 backdrop-blur-sm transition-colors",
                      item.hoverBorder
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex h-10 w-10 items-center justify-center rounded-xl border",
                        item.surface
                      )}
                    >
                      <Icon className="h-5 w-5" />
                    </span>
                    <h3 className="mt-4 text-base font-semibold text-foreground">{item.title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                      {item.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Browser vs Desktop Comparison */}
        <section className="px-5 py-14 sm:px-8">
          <div className="mx-auto max-w-4xl">
            <div className="overflow-hidden rounded-2xl border border-border/70 bg-card/70 backdrop-blur-sm">
              <div className="border-b border-border/60 bg-muted/25 px-6 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-foreground">
                      {isTr ? "Web vs. Masaüstü" : "Web App vs. Desktop App"}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {isTr
                        ? "İkisi aynı hesapta, aynı sohbet ve hafıza geçmişiyle anlık senkron çalışır."
                        : "Both stay synced to the same account, chats, memories, and workspaces."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openSignup(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted transition-colors"
                  >
                    <LuSparkles className="h-3.5 w-3.5 text-indigo-400" />
                    <span>{isTr ? "Tarayıcıda Hemen Dene" : "Try in Browser First"}</span>
                  </button>
                </div>
              </div>

              <div className="divide-y divide-border/50 text-xs">
                <div className="grid grid-cols-12 bg-muted/15 px-6 py-2.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                  <div className="col-span-8">{isTr ? "Özellik" : "Capability"}</div>
                  <div className="col-span-2 text-center">Web</div>
                  <div className="col-span-2 text-center text-foreground">Desktop</div>
                </div>
                {MODE_COMPARISON.map((row) => (
                  <div key={row.feature} className="grid grid-cols-12 items-center px-6 py-3">
                    <div className="col-span-8 pr-3 text-foreground/90">{row.feature}</div>
                    <div className="col-span-2 flex justify-center">
                      {row.browser ? (
                        <LuCheck className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <span className="text-muted-foreground/40">—</span>
                      )}
                    </div>
                    <div className="col-span-2 flex justify-center">
                      <LuCheck className="h-4 w-4 text-emerald-500" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Bottom CTA & Footer */}
        <footer className="mt-auto border-t border-border/60 px-5 py-10 sm:px-8">
          <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 sm:flex-row">
            <Link to="/" className="flex items-center gap-2 text-foreground">
              <NeuronLogo className="h-5 w-5" />
              <span className="font-mono text-sm font-semibold tracking-tight">neuron_runner</span>
            </Link>
            <div className="flex flex-wrap items-center gap-5 text-xs text-muted-foreground">
              <Link to="/" className="hover:text-foreground transition-colors">
                Home
              </Link>
              <Link to="/integrations" className="hover:text-foreground transition-colors">
                Integrations
              </Link>
              <Link to="/docs" className="hover:text-foreground transition-colors">
                Docs
              </Link>
              <a
                href={REPO_RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-foreground transition-colors"
              >
                Releases
              </a>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
