"use client";

import { create } from "zustand";

/** A branch picked before the chat exists; kept for backward compatibility. */
export interface PendingChatBranch {
  project: string;
  branch: string;
  create: boolean;
}

/** Active Git worktree selected for a project across Chat, Files, Git, and Terminal. */
export interface ActiveWorktree {
  path: string;
  name: string;
  branch: string;
  isMain: boolean;
}

interface ChatBranchState {
  pending: PendingChatBranch | null;
  setPending: (pending: PendingChatBranch | null) => void;
  activeByProject: Record<string, ActiveWorktree | null>;
  setActiveWorktree: (projectUuid: string, worktree: ActiveWorktree | null) => void;
  clearActiveWorktree: (projectUuid: string) => void;
}

export const useChatBranchStore = create<ChatBranchState>((set) => ({
  pending: null,
  setPending: (pending) => set({ pending }),
  activeByProject: {},
  setActiveWorktree: (projectUuid, worktree) =>
    set((state) => ({
      activeByProject: {
        ...state.activeByProject,
        [projectUuid]: worktree && !worktree.isMain ? worktree : null,
      },
    })),
  clearActiveWorktree: (projectUuid) =>
    set((state) => {
      if (!(projectUuid in state.activeByProject)) return state;
      const next = { ...state.activeByProject };
      delete next[projectUuid];
      return { activeByProject: next };
    }),
}));

export function getActiveWorktreeForProject(projectUuid?: string | null): ActiveWorktree | null {
  if (!projectUuid) return null;
  return useChatBranchStore.getState().activeByProject[projectUuid] || null;
}
