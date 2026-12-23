"use client";

import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { useChatBranchStore } from "@/stores/chat-branch";
import { useEnsureSandboxes } from "@/hooks/use-ensure-sandboxes";
import { LOCAL_REPOSITORY_UUID, isNoActiveVM, repositoryError, repositoryRequest, type WorkspaceRepository } from "@/lib/repository-api";
import { readListCache, writeListCache } from "@/lib/list-cache";
import {
  LOCAL_AGENT_TARGET_CHANGED_EVENT,
  getActiveLocalAgentTarget,
} from "@/lib/request-stream";
import type { LocalAgentTarget } from "@/lib/desktop-bridge-types";

const repositoriesCacheKey = (uuid: string | undefined) => (uuid ? `repositories:${uuid}` : null);

const useSelection = create<{ paths: Record<string, string>; select: (uuid: string, path: string) => void }>((set) => ({
  paths: {},
  select: (uuid, path) => set((state) => ({ paths: { ...state.paths, [uuid]: path } })),
}));

function repositoriesEqual(a: WorkspaceRepository[], b: WorkspaceRepository[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].path !== b[i].path ||
      a[i].name !== b[i].name ||
      a[i].github_repository !== b[i].github_repository ||
      a[i].remote_url !== b[i].remote_url
    ) {
      return false;
    }
  }
  return true;
}

// `scope: "project"` (default) limits the list to the open project's folder; `"workspace"` lists every
// repository in the workspace while still preselecting the open project's one.
export function useWorkspaceRepositories({ scope = "project" }: { scope?: "project" | "workspace" } = {}) {
  const sandboxesReady = useEnsureSandboxes();
  const [activeLocalTarget, setLocalTargetState] = useState<LocalAgentTarget | null>(() =>
    getActiveLocalAgentTarget(),
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onTargetChanged = () => setLocalTargetState(getActiveLocalAgentTarget());
    window.addEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
    return () => window.removeEventListener(LOCAL_AGENT_TARGET_CHANGED_EVENT, onTargetChanged);
  }, []);

  const isLocalComputer = Boolean(
    typeof window !== "undefined" &&
      (window as any).nrDesktop?.localGit &&
      (activeLocalTarget?.kind === "local" || activeLocalTarget?.kind === "folder"),
  );
  const localRootPath = isLocalComputer
    ? activeLocalTarget?.folderPath?.replace(/\\/g, "/").replace(/\/+$/, "") || ""
    : "";

  const cloudUuid = useSandboxProjectsStore((state) => state.workspaceSandbox?.uuid);
  const uuid = isLocalComputer ? LOCAL_REPOSITORY_UUID : cloudUuid;
  const currentProject = useSandboxProjectsStore((state) => state.currentSandbox);
  const projectPath = isLocalComputer ? localRootPath || undefined : currentProject?.filesystem_path;
  const activeWorktree = useChatBranchStore((state) =>
    !isLocalComputer && currentProject?.uuid ? state.activeByProject[currentProject.uuid] || null : null,
  );
  const activeCheckoutPath =
    activeWorktree && !activeWorktree.isMain ? activeWorktree.path : projectPath;
  const files = useSandboxProjectsStore((state) => state.files);
  const isVMRunning = true;
  const cacheScopeId = isLocalComputer ? `${LOCAL_REPOSITORY_UUID}:${localRootPath || "home"}` : uuid;
  const selectionKey = `${uuid}:${activeCheckoutPath || "/workspace"}`;
  const selectedPath = useSelection((state) => uuid ? state.paths[selectionKey] : undefined);
  const select = useSelection((state) => state.select);
  // Start from the last list we saw so pages that depend on it (pull requests, issues) can begin loading at once.
  const [result, setResult] = useState<{ uuid?: string; repositories: WorkspaceRepository[]; error: string | null }>(() => {
    const cached = isLocalComputer ? null : readListCache<WorkspaceRepository[]>(repositoriesCacheKey(uuid));
    return cached ? { uuid: cacheScopeId, repositories: cached, error: null } : { repositories: [], error: null };
  });
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!uuid || !isVMRunning) {
      setLoading(false);
      setResult({ uuid: cacheScopeId, repositories: [], error: null });
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setResult((previous) => ({
      uuid: cacheScopeId,
      repositories:
        previous.uuid === cacheScopeId
          ? previous.repositories
          : isLocalComputer
            ? []
            : readListCache<WorkspaceRepository[]>(repositoriesCacheKey(uuid)) ?? [],
      error: null,
    }));
    const reqParams: Record<string, string | number> = isLocalComputer && localRootPath ? { path: localRootPath } : {};
    repositoryRequest<{ repositories: WorkspaceRepository[] }>(uuid, "git/repositories", reqParams, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (!isLocalComputer) writeListCache(repositoriesCacheKey(uuid), data.repositories);
        setResult((previous) => {
          if (previous.uuid === cacheScopeId && previous.error === null && repositoriesEqual(previous.repositories, data.repositories)) {
            return previous;
          }
          return { uuid: cacheScopeId, repositories: data.repositories, error: null };
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (isNoActiveVM(error)) {
          setResult({ uuid: cacheScopeId, repositories: [], error: null });
        } else {
          setResult((previous) => {
            if (previous.uuid === cacheScopeId && previous.repositories.length > 0) {
              return previous;
            }
            return { uuid: cacheScopeId, repositories: [], error: repositoryError(error) };
          });
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [uuid, cacheScopeId, isLocalComputer, localRootPath, isVMRunning, revision, files]);

  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const removeRepository = useCallback((path: string) => {
    setResult(previous => previous.uuid === cacheScopeId
      ? { ...previous, repositories: previous.repositories.filter(item => item.path !== path) }
      : previous);
    refresh();
  }, [cacheScopeId, refresh]);

  const baseRepositories = (result.uuid === cacheScopeId ? result.repositories : []).filter(item =>
    isLocalComputer ||
    scope === "workspace" ||
    !projectPath ||
    projectPath === "/workspace" ||
    item.path === projectPath ||
    item.path.startsWith(`${projectPath.replace(/\/$/, "")}/`),
  );
  const mainRepo = baseRepositories.find((item) => item.path === projectPath) || baseRepositories[0];
  const repositories: WorkspaceRepository[] =
    activeWorktree && !activeWorktree.isMain && !baseRepositories.some((item) => item.path === activeWorktree.path)
      ? [
          {
            path: activeWorktree.path,
            name: `${mainRepo?.name || currentProject?.display_name || activeWorktree.name} (${activeWorktree.branch})`,
            github_repository: mainRepo?.github_repository ?? currentProject?.repo_full_name ?? null,
            remote_url: mainRepo?.remote_url ?? currentProject?.repo_url ?? null,
          },
          ...baseRepositories,
        ]
      : baseRepositories;
  const repository =
    repositories.find((item) => item.path === selectedPath) ||
    repositories.find((item) => item.path === activeCheckoutPath) ||
    repositories.find((item) => item.path === projectPath) ||
    repositories[0];
  const hasCachedForUuid = result.uuid === cacheScopeId && result.repositories.length > 0;
  return {
    uuid,
    repositories,
    repository,
    isLoading: (!uuid && !sandboxesReady) || (loading && !hasCachedForUuid) || Boolean(cacheScopeId && result.uuid !== cacheScopeId),
    isRefreshing: loading,
    error: result.uuid === cacheScopeId ? result.error : null,
    selectRepository: (path: string) => { if (uuid) select(selectionKey, path); },
    refresh,
    removeRepository,
  };
}
