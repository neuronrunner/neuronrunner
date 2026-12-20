import { useEffect } from "react";
import { create } from "zustand";
import {
  getDesktopBridge,
  notifyLocalContainersChanged,
  type DockerInstallProgress,
  type DockerInstallResult,
  type LocalRuntimeStatus,
} from "@/lib/desktop-bridge";

interface DesktopDockerSetupState {
  installing: boolean;
  progress: DockerInstallProgress | null;
  setProgress: (progress: DockerInstallProgress | null) => void;
  setInstalling: (installing: boolean) => void;
}

const useDesktopDockerSetupStore = create<DesktopDockerSetupState>((set) => ({
  installing: false,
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

/**
 * Shared hook that coordinates one-click Docker install / daemon start across
 * DesktopChrome, DesktopControlCenter, and CreateVMDialog so progress stays
 * consistent and synchronized everywhere.
 */
export function useDesktopDockerSetup(enabled = true) {
  const installing = useDesktopDockerSetupStore((s) => s.installing);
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

    useDesktopDockerSetupStore.setState({
      installing: true,
      progress: {
        stage: "checking",
        percent: 5,
        message: options?.initialMessage || "Preparing Docker setup…",
        done: false,
      },
    });

    try {
      const isDaemonOnly = options?.localStatus?.dockerInstallState === "daemon_stopped";
      const res = isDaemonOnly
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
    dockerInstallProgress: progress,
    runDockerSetup,
  };
}
