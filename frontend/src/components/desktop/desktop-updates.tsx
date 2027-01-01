import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DesktopBridgeAPI, DesktopUpdateStatus } from "@/lib/desktop-bridge";

interface Props {
  updater: DesktopBridgeAPI["updater"];
  status: DesktopUpdateStatus | null;
  onStatus: (status: DesktopUpdateStatus) => void;
}

export default function DesktopUpdates({ updater, status, onStatus }: Props) {
  const { t } = useTranslation("workspace");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = status?.state;
  const ready = state === "downloaded";
  const busy = pending || state === "checking" || state === "available" || state === "downloading";
  const unsupported = status?.autoUpdateSupported === false;
  const error = failed || state === "error";

  async function handleClick() {
    setPending(true);
    setFailed(false);
    try {
      if (ready) {
        const result = await updater.quitAndInstall();
        setFailed(!result.ok);
      } else {
        onStatus(await updater.checkForUpdates());
      }
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  function message() {
    if (unsupported) return t("desktopUpdates.noPending");
    if (error) return t("desktopUpdates.failed");
    if (state === "up_to_date") return t("desktopUpdates.current");
    if (state === "available") return t("desktopUpdates.available");
    if (state === "downloading") return t("desktopUpdates.downloading", { percent: status?.progressPercent ?? 0 });
    if (ready) return [status?.availableVersion && `v${status.availableVersion}`, t("desktopUpdates.ready")].filter(Boolean).join(" · ");
    return null;
  }

  const Icon = busy ? Loader2 : ready ? RotateCw : RefreshCw;
  return (
    <div className="mt-auto space-y-2 border-t border-border px-1 pt-3">
      {status && <p className="text-xs font-medium">Desktop v{status.currentVersion}</p>}
      <p role="status" className={`text-xs empty:hidden ${error ? "text-destructive" : "text-muted-foreground"}`}>
        {message()}
      </p>
      <Button
        type="button"
        size="sm"
        variant={ready ? "default" : "outline"}
        className="h-auto w-full whitespace-normal px-1 py-2 leading-tight"
        data-testid="desktop-cc-update"
        disabled={busy || unsupported}
        onClick={handleClick}
      >
        <Icon aria-hidden className={busy ? "animate-spin" : ""} />
        {ready ? t("desktopUpdates.restart") : state === "checking" ? t("desktopUpdates.checking") : t("desktopUpdates.check")}
      </Button>
    </div>
  );
}
