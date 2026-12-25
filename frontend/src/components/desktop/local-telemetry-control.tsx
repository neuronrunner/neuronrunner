"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LuBox,
  LuCpu,
  LuHardDrive,
  LuLaptop,
  LuMemoryStick,
  LuRefreshCw,
  LuSettings2,
} from "react-icons/lu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import {
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  getActiveLocalAgentTarget,
  setActiveLocalAgentTarget,
} from "@/lib/request-stream";
import {
  getDesktopBridge,
  type LocalAgentTarget,
  type LocalResourceMetrics,
} from "@/lib/desktop-bridge";
import { resetChatForMachineSwitch } from "@/lib/machine-switch";
import { usePathname, useRouter } from "@/lib/navigation";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { cn } from "@/lib/utils";

const MAX_HISTORY_POINTS = 20;

function getToneClasses(percent: number, warnAt = 80, critAt = 90) {
  if (percent >= critAt) {
    return {
      text: "text-red-500",
      stroke: "#ef4444",
      fill: "rgba(239, 68, 68, 0.16)",
      bar: "bg-red-500",
    };
  }
  if (percent >= warnAt) {
    return {
      text: "text-amber-500",
      stroke: "#f59e0b",
      fill: "rgba(245, 158, 11, 0.16)",
      bar: "bg-amber-500",
    };
  }
  return null;
}

function MiniSparkline({
  values,
  stroke,
  fill,
  width = 28,
  height = 14,
  className,
}: {
  values: number[];
  stroke: string;
  fill?: string;
  width?: number;
  height?: number;
  className?: string;
}) {
  const padY = 1.5;
  const usableH = Math.max(1, height - padY * 2);
  const clamped = values.length > 0 ? values.map((v) => Math.min(100, Math.max(0, v))) : [0];
  const pts =
    clamped.length === 1
      ? [
          { x: 0, y: padY + usableH * (1 - clamped[0] / 100) },
          { x: width, y: padY + usableH * (1 - clamped[0] / 100) },
        ]
      : clamped.map((v, i) => ({
          x: (i / (clamped.length - 1)) * width,
          y: padY + usableH * (1 - v / 100),
        }));

  const linePath = pts
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${width.toFixed(1)},${height.toFixed(1)} L0,${height.toFixed(1)} Z`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("shrink-0 overflow-visible", className)}
      aria-hidden="true"
    >
      {fill && <path d={areaPath} fill={fill} />}
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function formatGb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0";
  const gb = bytes / 1024 ** 3;
  return gb >= 10 ? gb.toFixed(1) : gb.toFixed(2);
}

function formatRamTotal(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0";
  const gb = bytes / 1024 ** 3;
  return Math.abs(gb - Math.round(gb)) < 0.05 ? String(Math.round(gb)) : gb.toFixed(1);
}

function formatRamUsed(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.0";
  const gb = bytes / 1024 ** 3;
  return gb.toFixed(1);
}

export function LocalTelemetryControl({
  target,
  className,
  showSwitchToCloud = false,
}: {
  target: LocalAgentTarget;
  className?: string;
  showSwitchToCloud?: boolean;
}) {
  const { t } = useTranslation("workspace");
  const pathname = usePathname();
  const router = useRouter();
  const bridge = getDesktopBridge();
  const targetKind = target.kind;
  const targetContainer = target.containerName;
  const targetFolder = target.folderPath;
  const targetWorkdir = target.workdir;
  const targetLabel = target.label;
  const isLocalHost = targetKind === "local" || targetKind === "folder";
  const targetKey = targetKind === "docker" ? `docker:${targetContainer || ""}` : "host";

  const [open, setOpen] = useState(false);
  const [metricsByKey, setMetricsByKey] = useState<Record<string, LocalResourceMetrics>>({});
  const [historyByKey, setHistoryByKey] = useState<Record<string, Array<{ cpu: number; mem: number }>>>({});
  const [errorByKey, setErrorByKey] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(false);

  const inFlightRef = useRef(false);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchMetrics = useCallback(async (force = false) => {
    if (!bridge?.localRuntime?.getMetrics) return;
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const payload: LocalAgentTarget = {
        kind: targetKind,
        containerName: targetContainer,
        folderPath: targetFolder,
        workdir: targetWorkdir,
        label: targetLabel,
      };
      const res = await bridge.localRuntime.getMetrics(payload);
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      if (res?.ok) {
        setMetricsByKey((prev) => ({ ...prev, [targetKey]: res }));
        setErrorByKey((prev) => ({ ...prev, [targetKey]: null }));
        setHistoryByKey((prev) => {
          const existing = prev[targetKey] || [];
          const next = [...existing, { cpu: res.cpuPercent, mem: res.memoryPercent }];
          return {
            ...prev,
            [targetKey]: next.length > MAX_HISTORY_POINTS ? next.slice(-MAX_HISTORY_POINTS) : next,
          };
        });
      } else {
        setErrorByKey((prev) => ({ ...prev, [targetKey]: res?.error || "Metrics unavailable" }));
      }
    } catch (err: any) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setErrorByKey((prev) => ({ ...prev, [targetKey]: err?.message || "Metrics unavailable" }));
    } finally {
      if (seq === requestSeqRef.current) {
        inFlightRef.current = false;
        if (mountedRef.current) setLoading(false);
      }
    }
  }, [bridge, targetKind, targetContainer, targetFolder, targetWorkdir, targetLabel, targetKey]);

  useEffect(() => {
    if (!bridge?.localRuntime?.getMetrics) return;
    inFlightRef.current = false;
    const sample = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void fetchMetrics(false);
    };
    sample();
    const id = window.setInterval(sample, open ? 3500 : 6000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") sample();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [bridge, open, fetchMetrics]);

  const metrics = metricsByKey[targetKey] || null;
  const metricsErr = errorByKey[targetKey] || null;
  const history = historyByKey[targetKey] || [];

  const cpuPct = metrics ? Math.min(100, Math.max(0, metrics.cpuPercent)) : null;
  const memPct = metrics ? Math.min(100, Math.max(0, metrics.memoryPercent)) : null;
  const memTotalBytes = metrics?.memoryTotalBytes ?? 0;
  const memUsedBytes = metrics?.memoryUsedBytes ?? 0;
  const memFreeGb = Math.max(0, (memTotalBytes - memUsedBytes) / 1024 ** 3);
  const ramUsageLabel = metrics
    ? `${formatRamUsed(memUsedBytes)}/${formatRamTotal(memTotalBytes)} GB`
    : "…";

  const diskTotalBytes = metrics?.diskTotalBytes ?? 0;
  const diskUsedBytes = metrics?.diskUsedBytes ?? 0;
  const diskPct =
    metrics && diskTotalBytes > 0
      ? Math.min(100, Math.max(0, metrics.diskPercent))
      : null;

  const cpuValues = history.length > 0 ? history.map((s) => s.cpu) : cpuPct !== null ? [cpuPct] : [];
  const memValues = history.length > 0 ? history.map((s) => s.mem) : memPct !== null ? [memPct] : [];

  const cpuTone = cpuPct !== null ? getToneClasses(cpuPct, 85, 95) : null;
  const memTone = memPct !== null ? getToneClasses(memPct, 80, 90) : null;
  const diskTone = diskPct !== null ? getToneClasses(diskPct, 80, 90) : null;

  const activeFolderName = target.folderPath
    ? target.folderPath.split(/[\\/]/).filter(Boolean).pop()
    : null;
  const titleLabel = isLocalHost
    ? activeFolderName || "This Computer"
    : target.label || target.containerName || "Local Docker";
  const subtitlePath = isLocalHost
    ? target.folderPath || "Home directory"
    : target.containerName || "/workspace";

  const tooltip = metrics
    ? `${titleLabel} · CPU ${cpuPct!.toFixed(0)}% · RAM ${ramUsageLabel}${
        diskPct !== null
          ? ` · Disk ${formatGb(diskUsedBytes)}/${formatGb(diskTotalBytes)} GB (${Math.round(diskPct)}%)`
          : ""
      }`
    : isLocalHost
      ? target.folderPath
        ? `This Computer · ${target.folderPath}`
        : "This Computer"
      : `Local Docker: ${target.containerName}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="vm-header-trigger"
          title={tooltip}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground",
            className,
          )}
        >
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              metricsErr
                ? "bg-amber-500"
                : "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]",
            )}
          />
          {isLocalHost ? (
            <LuLaptop className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
          ) : (
            <LuBox className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          )}
          <span className="hidden md:inline-flex items-center">
            <MiniSparkline
              values={cpuValues}
              stroke={cpuTone?.stroke || "#38bdf8"}
              fill={cpuTone?.fill || "rgba(56, 189, 248, 0.14)"}
              width={26}
              height={13}
            />
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums">
            <span className="hidden lg:inline text-[10px] font-sans text-muted-foreground/80">
              {t("vm.header.cpu", { defaultValue: "CPU" })}
            </span>
            <span className={cn("font-semibold", cpuTone?.text || "text-foreground/90")}>
              {cpuPct !== null ? `${Math.round(cpuPct)}%` : metricsErr ? "—" : "…"}
            </span>
          </span>
          <span className="text-border/80 text-[10px]">·</span>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums">
            <span className="hidden lg:inline text-[10px] font-sans text-muted-foreground/80">
              {t("vm.header.ram", { defaultValue: "RAM" })}
            </span>
            <span className={cn("font-semibold", memTone?.text || "text-foreground/90")}>
              {metrics ? ramUsageLabel : metricsErr ? "—" : "…"}
            </span>
          </span>
          {diskPct !== null && (
            <>
              <span className="hidden xl:inline text-border/80 text-[10px]">·</span>
              <span className="hidden xl:inline-flex items-center gap-1 font-mono text-[11px] tabular-nums">
                <span className="text-[10px] font-sans text-muted-foreground/80">Disk</span>
                <span className={cn("font-semibold", diskTone?.text || "text-foreground/90")}>
                  {Math.round(diskPct)}%
                </span>
              </span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        onFocusOutside={(e) => e.preventDefault()}
        className="w-[344px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/12 text-emerald-500">
              {isLocalHost ? (
                <LuLaptop className="h-4 w-4" />
              ) : (
                <LuBox className="h-4 w-4 text-sky-500" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-full",
                    metricsErr
                      ? "bg-amber-500"
                      : "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.7)]",
                  )}
                />
                <span className="truncate text-xs font-semibold text-foreground">
                  {isLocalHost ? "This Computer" : titleLabel}
                </span>
              </div>
              <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">
                {metrics
                  ? `${metrics.cpuCount} cores · ${formatRamTotal(memTotalBytes)} GB · ${subtitlePath}`
                  : subtitlePath}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void fetchMetrics(true)}
            title={t("vm.header.refreshTitle", { defaultValue: "Refresh metrics" })}
            aria-label={t("vm.header.refreshAria", { defaultValue: "Refresh metrics" })}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <LuRefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </button>
        </div>

        {/* Metrics body */}
        <div className="p-3 space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            {/* CPU Card */}
            <div className="rounded-lg border border-border/50 bg-muted/20 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-muted-foreground">
                  <LuCpu className="h-3 w-3 text-sky-400" />
                  {t("vm.header.cpu", { defaultValue: "CPU" })}
                </span>
                <span
                  className={cn(
                    "font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap",
                    cpuTone?.text || "text-foreground",
                  )}
                >
                  {cpuPct !== null ? `${cpuPct.toFixed(1)}%` : metricsErr ? "—" : "…"}
                </span>
              </div>
              <MiniSparkline
                values={cpuValues}
                stroke={cpuTone?.stroke || "#38bdf8"}
                fill={cpuTone?.fill || "rgba(56, 189, 248, 0.14)"}
                width={126}
                height={28}
                className="w-full"
              />
              <div className="font-mono text-[10px] text-muted-foreground">
                {metrics ? `${metrics.cpuCount} cores` : "—"}
              </div>
            </div>

            {/* RAM Card */}
            <div className="rounded-lg border border-border/50 bg-muted/20 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-medium text-muted-foreground">
                  <LuMemoryStick className="h-3 w-3 text-emerald-400" />
                  {t("vm.header.ram", { defaultValue: "RAM" })}
                </span>
                <span
                  className={cn(
                    "font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap",
                    memTone?.text || "text-foreground",
                  )}
                >
                  {metrics ? ramUsageLabel : metricsErr ? "—" : "…"}
                </span>
              </div>
              <MiniSparkline
                values={memValues}
                stroke={memTone?.stroke || "#10b981"}
                fill={memTone?.fill || "rgba(16, 185, 129, 0.14)"}
                width={126}
                height={28}
                className="w-full"
              />
              <div className="font-mono text-[10px] tabular-nums text-muted-foreground whitespace-nowrap">
                {memPct !== null
                  ? `${Math.round(memPct)}% · ${memFreeGb.toFixed(1)} GB free`
                  : "—"}
              </div>
            </div>
          </div>

          {/* Disk bar */}
          <div className="rounded-lg border border-border/50 bg-muted/15 px-2.5 py-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10.5px]">
              <span className="inline-flex items-center gap-1 text-muted-foreground font-medium">
                <LuHardDrive className="h-3 w-3" />
                Disk
              </span>
              <span
                className={cn(
                  "font-mono tabular-nums",
                  diskTone?.text || "text-muted-foreground",
                )}
              >
                {diskPct !== null
                  ? `${formatGb(diskUsedBytes)} / ${formatGb(diskTotalBytes)} GB (${Math.round(diskPct)}%)`
                  : metricsErr
                    ? "—"
                    : "…"}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/80">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-300",
                  diskTone?.bar || "bg-indigo-400",
                )}
                style={{ width: `${diskPct !== null ? Math.max(diskPct, 2) : 0}%` }}
              />
            </div>
          </div>

          {metricsErr && (
            <p className="px-0.5 text-[10.5px] text-amber-600 dark:text-amber-400 truncate">
              {metricsErr}
            </p>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                window.dispatchEvent(
                  new CustomEvent("nr-desktop:open-control-center", { detail: "local" }),
                );
              }}
              className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <LuSettings2 className="h-3 w-3" />
              <span>Control Center</span>
            </Button>
            {showSwitchToCloud && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const currentSandbox = useSandboxProjectsStore.getState().currentSandbox;
                  if (currentSandbox?.runtime_kind === "local") {
                    useSandboxProjectsStore.setState({ currentSandbox: null });
                  }
                  setActiveLocalAgentTarget(null);
                  resetChatForMachineSwitch({
                    pathname,
                    push: router.push,
                    chatMode: "chat",
                  });
                  setOpen(false);
                }}
                className="h-7 px-2.5 text-[11px]"
              >
                Switch to Cloud
              </Button>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function OssLocalTelemetrySlot() {
  const isDesktop = getDesktopBridge() !== null;
  const [activeLocalTarget, setLocalTargetState] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget(),
  );

  useEffect(() => {
    if (!isDesktop) return;
    const onTargetChanged = () => setLocalTargetState(getActiveLocalAgentTarget());
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    return () => {
      window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    };
  }, [isDesktop]);

  if (!isDesktop || !activeLocalTarget) return null;
  return <LocalTelemetryControl target={activeLocalTarget} showSwitchToCloud={false} />;
}

export default LocalTelemetryControl;
