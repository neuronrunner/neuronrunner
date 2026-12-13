"use client";

import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { useEnsureSandboxes } from "@/hooks/use-ensure-sandboxes";
import { isNoActiveVM, repositoryError, repositoryRequest, type WorkspaceRepository } from "@/lib/repository-api";
import { readListCache, writeListCache } from "@/lib/list-cache";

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
  const uuid = useSandboxProjectsStore((state) => state.workspaceSandbox?.uuid);
  const projectPath = useSandboxProjectsStore((state) => state.currentSandbox?.filesystem_path);
  const files = useSandboxProjectsStore((state) => state.files);
  const isVMRunning = true;
  const selectionKey = `${uuid}:${projectPath || "/workspace"}`;
  const selectedPath = useSelection((state) => uuid ? state.paths[selectionKey] : undefined);
  const select = useSelection((state) => state.select);
  // Start from the last list we saw so pages that depend on it (pull requests, issues) can begin loading at once.
  const [result, setResult] = useState<{ uuid?: string; repositories: WorkspaceRepository[]; error: string | null }>(() => {
    const cached = readListCache<WorkspaceRepository[]>(repositoriesCacheKey(uuid));
    return cached ? { uuid, repositories: cached, error: null } : { repositories: [], error: null };
  });
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!uuid || !isVMRunning) {
      setLoading(false);
      setResult({ uuid, repositories: [], error: null });
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setResult((previous) => ({
      uuid,
      repositories: previous.uuid === uuid ? previous.repositories : readListCache<WorkspaceRepository[]>(repositoriesCacheKey(uuid)) ?? [],
      error: null,
    }));
    repositoryRequest<{ repositories: WorkspaceRepository[] }>(uuid, "git/repositories", {}, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        writeListCache(repositoriesCacheKey(uuid), data.repositories);
        setResult((previous) => {
          if (previous.uuid === uuid && previous.error === null && repositoriesEqual(previous.repositories, data.repositories)) {
            return previous;
          }
          return { uuid, repositories: data.repositories, error: null };
        });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (isNoActiveVM(error)) {
          setResult({ uuid, repositories: [], error: null });
        } else {
          setResult((previous) => {
            if (previous.uuid === uuid && previous.repositories.length > 0) {
              return previous;
            }
            return { uuid, repositories: [], error: repositoryError(error) };
          });
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [uuid, isVMRunning, revision, files]);

  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const removeRepository = useCallback((path: string) => {
    setResult(previous => previous.uuid === uuid
      ? { ...previous, repositories: previous.repositories.filter(item => item.path !== path) }
      : previous);
    refresh();
  }, [uuid, refresh]);

  const repositories = (result.uuid === uuid ? result.repositories : []).filter(item => scope === "workspace" || !projectPath || projectPath === "/workspace" || item.path === projectPath || item.path.startsWith(`${projectPath.replace(/\/$/, "")}/`));
  const repository = repositories.find((item) => item.path === selectedPath) || repositories.find((item) => item.path === projectPath) || repositories[0];
  const hasCachedForUuid = result.uuid === uuid && result.repositories.length > 0;
  return {
    uuid,
    repositories,
    repository,
    isLoading: (!uuid && !sandboxesReady) || (loading && !hasCachedForUuid) || Boolean(uuid && result.uuid !== uuid),
    isRefreshing: loading,
    error: result.uuid === uuid ? result.error : null,
    selectRepository: (path: string) => { if (uuid) select(selectionKey, path); },
    refresh,
    removeRepository,
  };
}
