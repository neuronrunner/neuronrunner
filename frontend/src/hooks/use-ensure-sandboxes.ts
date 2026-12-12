"use client";

import { useEffect, useState } from "react";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import useWorkspacesStore from "@/stores/workspaces";

/**
 * Loads the current workspace's sandbox list on mount.
 *
 * Pages like Issues and Pull Requests read the sandbox store, which the
 * sidebar normally populates — but only while it is open. Calling this keeps
 * those pages working when the sidebar is collapsed (and on mobile, where it
 * starts collapsed). `ensureSandboxes` dedupes, so this is cheap when the
 * sidebar already loaded the list. Returns whether the list is ready.
 */
export function useEnsureSandboxes(): boolean {
  const currentWorkspaceUuid = useWorkspacesStore((state) => state.currentWorkspace?.uuid);
  const loadedFor = useSandboxProjectsStore((state) => state.sandboxesLoadedFor);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSettled(false);
    const load = async () => {
      try {
        let workspaceUuid = useWorkspacesStore.getState().currentWorkspace?.uuid;
        if (!workspaceUuid) {
          await useWorkspacesStore.getState().fetchWorkspaces();
          workspaceUuid = useWorkspacesStore.getState().currentWorkspace?.uuid;
        }
        if (!workspaceUuid || cancelled) return;
        await useSandboxProjectsStore.getState().ensureSandboxes(workspaceUuid);
      } catch {
        // The store surfaces its own errors; the page falls back to its empty state.
      } finally {
        if (!cancelled) setSettled(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [currentWorkspaceUuid]);

  return settled || loadedFor !== null;
}
