import type {
  DesktopAuthTokens,
  DesktopBridgeAPI,
  DesktopNotificationPayload,
} from "./desktop-bridge-types";

export * from "./desktop-bridge-types";

declare global {
  interface Window {
    nrDesktop?: DesktopBridgeAPI;
  }
}

export const DESKTOP_PROFILE_STORAGE_KEY = "nr_desktop_profile_id";

export function getDesktopBridge(): DesktopBridgeAPI | null {
  if (typeof window === "undefined") return null;
  return window.nrDesktop?.isDesktop ? window.nrDesktop : null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}

/**
 * Clears browser localStorage/sessionStorage session data when switching
 * desktop server profiles so credentials from one backend are never sent to
 * another backend, while preserving each profile's encrypted keychain entry.
 */
export function clearLocalAuthStorageForProfileSwitch(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem("token");
    localStorage.removeItem("refreshToken");
    localStorage.removeItem("user");
    localStorage.removeItem("sandbox-projects-storage");
    localStorage.removeItem("team-workspaces-storage");
    Object.keys(localStorage).forEach((key) => {
      if (key.startsWith("nr_selected_vm:")) {
        localStorage.removeItem(key);
      }
    });
  } catch {
    // Ignore storage errors
  }
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.removeItem("nr_workspace_tabs");
    } catch {
      // Ignore storage errors
    }
  }
}

export function syncAuthToDesktopKeychain(tokens: DesktopAuthTokens): void {
  const bridge = getDesktopBridge();
  if (!bridge || !tokens.token) return;
  void bridge.auth.saveTokens(tokens).catch(() => {});
}

export function clearDesktopKeychain(): void {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  void bridge.auth.clearTokens().catch(() => {});
}

export async function hydrateAuthFromDesktopKeychain(): Promise<DesktopAuthTokens | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  try {
    return await bridge.auth.getTokens();
  } catch {
    return null;
  }
}

export const LOCAL_CONTAINERS_CHANGED_EVENT = "nr-desktop:local-containers-changed";

export function notifyLocalContainersChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(LOCAL_CONTAINERS_CHANGED_EVENT));
}

export function notifyDesktopIfHidden(payload: DesktopNotificationPayload): void {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  if (typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus()) {
    return;
  }
  void bridge.notifications.send(payload).catch(() => {});
}
