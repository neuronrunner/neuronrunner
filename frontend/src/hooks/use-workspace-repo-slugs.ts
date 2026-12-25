import { useMemo } from "react";
import { readListCache } from "@/lib/list-cache";
import useSandboxProjectsStore from "@/stores/sandbox-projects";

export function useWorkspaceRepoSlugs(): string[] {
  const sandboxes = useSandboxProjectsStore((state) => state.sandboxes);
  const currentSandbox = useSandboxProjectsStore((state) => state.currentSandbox);
  const workspaceSandboxUuid = useSandboxProjectsStore((state) => state.workspaceSandbox?.uuid);

  return useMemo(() => {
    const slugs = new Set<string>();
    const add = (value?: string | null) => {
      const clean = (value || "").trim();
      if (clean) slugs.add(clean);
    };
    for (const sb of sandboxes) {
      add(sb.repo_full_name);
      add(sb.repo_url);
    }
    if (currentSandbox) {
      add(currentSandbox.repo_full_name);
      add(currentSandbox.repo_url);
    }
    if (workspaceSandboxUuid) {
      const cached = readListCache<Array<{ github_repository?: string | null; remote_url?: string | null }>>(
        `repositories:${workspaceSandboxUuid}`
      );
      if (Array.isArray(cached)) {
        for (const repo of cached) {
          add(repo.github_repository);
          add(repo.remote_url);
        }
      }
    }
    return Array.from(slugs);
  }, [sandboxes, currentSandbox, workspaceSandboxUuid]);
}
