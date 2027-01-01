import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDownToLine, Check, Loader2, RotateCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DesktopBridgeAPI, DesktopUpdateStatus } from "@/lib/desktop-bridge";

interface Props {
  status: DesktopUpdateStatus;
  updater: DesktopBridgeAPI["updater"];
  aboveActivity: boolean;
  hidden: boolean;
}

export default function DesktopUpdateNotice({ status, updater, aboveActivity, hidden }: Props) {
  const { t } = useTranslation("workspace");
  const [dismissed, setDismissed] = useState<string>();
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);
  const ready = status.state === "downloaded";
  const noticeId = `${status.availableVersion}:${status.state}`;
  if (hidden || (!ready && status.state !== "downloading") || dismissed === noticeId) return null;

  const percent = Math.max(0, Math.min(100, Math.round(status.progressPercent ?? 0)));
  const title = ready ? t("desktopUpdates.noticeReady") : t("desktopUpdates.noticeDownloading");
  const Icon = ready ? Check : ArrowDownToLine;

  async function restart() {
    setInstalling(true);
    setFailed(false);
    try {
      const result = await updater.quitAndInstall();
      if (result.ok) return;
    } catch {
      // Keep the action available if the desktop bridge disconnects.
    }
    setFailed(true);
    setInstalling(false);
  }

  return (
    <aside
      data-testid="desktop-update-notice"
      aria-label={title}
      className={`fixed right-4 z-[1090] w-[264px] max-w-[calc(100vw-2rem)] select-none rounded-2xl border border-black/10 bg-popover p-3.5 text-popover-foreground shadow-[0_8px_32px_rgba(0,0,0,0.16)] dark:border-white/10 dark:bg-[#17171b] dark:shadow-[0_12px_40px_rgba(0,0,0,0.42)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 ${aboveActivity ? "bottom-14" : "bottom-4"}`}
    >
      <div className="flex items-center gap-2.5">
        <div className={`grid size-9 shrink-0 place-items-center rounded-xl ${ready ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-sky-500/10 text-sky-700 dark:text-sky-400"}`}>
          <Icon aria-hidden className="size-[18px]" strokeWidth={2.3} />
        </div>
        <div className="min-w-0 flex-1" role="status">
          <p className="text-[13px] font-semibold leading-4">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Desktop{status.availableVersion && ` v${status.availableVersion}`}
          </p>
        </div>
        <Button type="button" size="icon-xs" variant="ghost" className="-mr-1 -mt-1 self-start text-muted-foreground" aria-label={t("common.close")} onClick={() => setDismissed(noticeId)}>
          <X aria-hidden />
        </Button>
      </div>
      {ready ? (
        <Button
          type="button"
          data-testid="desktop-bar-install-update"
          size="sm"
          className="mt-3 w-full rounded-lg px-1 font-semibold"
          disabled={installing}
          onClick={restart}
        >
          {installing ? <Loader2 aria-hidden className="animate-spin" /> : <RotateCw aria-hidden />}
          {t("desktopUpdates.restart")}
        </Button>
      ) : (
        <div className="mt-3 flex items-center gap-3">
          <div role="progressbar" aria-label={title} aria-valuenow={percent} className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/10">
            <div className="h-full rounded-full bg-sky-500 motion-safe:transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <span className="text-xs font-medium tabular-nums">{percent}%</span>
        </div>
      )}
      {failed && <p role="alert" className="mt-2 text-xs text-destructive">{t("desktopUpdates.failed")}</p>}
    </aside>
  );
}
