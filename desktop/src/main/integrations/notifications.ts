import { Notification, app } from "electron";
import type { DesktopNotificationPayload } from "../../shared/bridge-types";

export class NotificationManager {
  constructor(
    private readonly iconPath: string,
    private readonly onActivateRoute: (route?: string) => void
  ) {}

  send(payload: DesktopNotificationPayload): { ok: boolean } {
    if (!Notification.isSupported()) {
      return { ok: false };
    }
    const notification = new Notification({
      title: payload.title || "Neuron Runner",
      body: payload.body || "",
      icon: this.iconPath,
      silent: Boolean(payload.silent),
    });
    notification.on("click", () => {
      this.onActivateRoute(payload.route);
    });
    notification.show();
    return { ok: true };
  }

  setBadgeCount(count: number): { ok: boolean } {
    const safeCount = Math.max(0, Math.floor(Number(count) || 0));
    try {
      app.setBadgeCount(safeCount);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }
}
