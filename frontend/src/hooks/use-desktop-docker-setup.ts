import { useEffect } from "react";
import { create } from "zustand";
import {
  getDesktopBridge,
  notifyLocalContainersChanged,
  type DockerInstallProgress,
  type DockerInstallResult,
  type LocalRuntimeStatus,
} from "@/lib/desktop-bridge";

export type DockerSetupAction = "start" | "permissions" | "install";

interface DesktopDockerSetupState {
  installing: boolean;
  action: DockerSetupAction;
  progress: DockerInstallProgress | null;
  setProgress: (progress: DockerInstallProgress | null) => void;
  setInstalling: (installing: boolean) => void;
}

const useDesktopDockerSetupStore = create<DesktopDockerSetupState>((set) => ({
  installing: false,
  action: "install",
  progress: null,
  setProgress: (progress) => set({ progress }),
  setInstalling: (installing) => set({ installing }),
}));

let listenerRefCount = 0;
let unsubscribeProgress: (() => void) | null = null;

function ensureProgressSubscription(): () => void {
  const bridge = getDesktopBridge();
  if (!bridge) return () => {};

  listenerRefCount += 1;
  if (!unsubscribeProgress) {
    unsubscribeProgress = bridge.events.onDockerInstallProgress((progress) => {
      useDesktopDockerSetupStore.setState({
        progress,
        ...(progress.done ? { installing: false } : {}),
      });
    });
  }

  return () => {
    listenerRefCount = Math.max(0, listenerRefCount - 1);
    if (listenerRefCount === 0 && unsubscribeProgress) {
      unsubscribeProgress();
      unsubscribeProgress = null;
    }
  };
}

export interface RunDockerSetupOptions {
  localStatus?: LocalRuntimeStatus | null;
  initialMessage?: string;
  onStatus?: (status: LocalRuntimeStatus) => void;
}

export function resolveDockerSetupAction(
  localStatus?: LocalRuntimeStatus | null
): DockerSetupAction {
  if (localStatus?.dockerInstallState === "permission_denied" || localStatus?.dockerPermissionDenied) {
    return "permissions";
  }
  if (localStatus?.dockerInstallState === "daemon_stopped" || localStatus?.dockerCliInstalled) {
    return "start";
  }
  return "install";
}

/**
 * Shared hook that coordinates one-click Docker install / daemon start across
 * DesktopChrome, DesktopControlCenter, and CreateVMDialog so progress stays
 * consistent and synchronized everywhere.
 */
export function useDesktopDockerSetup(enabled = true) {
  const installing = useDesktopDockerSetupStore((s) => s.installing);
  const action = useDesktopDockerSetupStore((s) => s.action);
  const progress = useDesktopDockerSetupStore((s) => s.progress);

  useEffect(() => {
    if (!enabled) return;
    return ensureProgressSubscription();
  }, [enabled]);

  const runDockerSetup = async (
    options?: RunDockerSetupOptions
  ): Promise<DockerInstallResult | null> => {
    const bridge = getDesktopBridge();
    if (!bridge || useDesktopDockerSetupStore.getState().installing) return null;

    const resolvedAction = resolveDockerSetupAction(options?.localStatus);
    const defaultMessage =
      resolvedAction === "start"
        ? "Starting Docker…"
        : resolvedAction === "permissions"
          ? "Configuring Docker permissions…"
          : "Preparing Docker installation…";

    useDesktopDockerSetupStore.setState({
      installing: true,
      action: resolvedAction,
      progress: {
        stage: resolvedAction === "start" ? "starting" : "checking",
        percent: 5,
        message: options?.initialMessage || defaultMessage,
        done: false,
      },
    });

    try {
      const res =
        resolvedAction === "start" || resolvedAction === "permissions"
          ? await bridge.localRuntime.startDockerDaemon()
          : await bridge.localRuntime.installDocker();
      if (res.status) {
        options?.onStatus?.(res.status);
      }
      notifyLocalContainersChanged();
      return res;
    } finally {
      useDesktopDockerSetupStore.setState({ installing: false });
    }
  };

  return {
    dockerInstalling: installing,
    dockerSetupAction: action,
    dockerInstallProgress: progress,
    runDockerSetup,
  };
}
