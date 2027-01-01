import type { IProject } from "@/stores/sandbox-projects";
import type React from "react";
import type { IconType } from "react-icons";

export type MovableProject = Pick<IProject, "display_name" | "workspace_uuid" | "runtime_kind" | "filesystem_path" | "vm_uuid"> & {
  uuid?: string;
};

export interface ExtensionRouteSpec {
  path: string;
  element: React.ReactNode;
}

export interface ExtensionSettingsTabSpec {
  id: string;
  labelKey: string;
  sectionKey: "workspace" | "account";
  icon: IconType;
  Component: React.ComponentType;
}

export interface ExtensionToolbarActionSpec {
  id: string;
  labelKey: string;
  icon: IconType;
  iconColor: string;
  onClick: () => void;
}

export interface SidebarMachineSwitcherProps {
  showAllMachines: boolean;
  onShowAllMachinesChange: (showAll: boolean) => void;
  projectCountsByMachine: Record<string, number>;
  totalProjectsCount: number;
  onCreateProject: () => void;
}

export interface ExtensionRuntimeBridge {
  getSelectedRuntimeUuid: () => string | null;
  getRequestHeaders: (workspaceUuid: string) => Record<string, string>;
  fetchRuntimes: (workspaceUuid?: string, force?: boolean) => Promise<void>;
  resolveProjectRuntimeLabel: (project: { vm_uuid?: string | null }) => string | null;
  onToolEvent: (toolName: string) => void;
  useRuntimeList: () => { items: Array<{ uuid: string; name?: string; status?: string }>; selectedUuid: string | null };
  ensureRuntimeRunning?: (workspaceUuid?: string) => Promise<boolean>;
}

export interface ExtensionQuotaBridge {
  notifyQuotaIfNeeded: (err: unknown, message?: string | null) => void;
  handleApiError: (status: number | undefined, error: unknown, originalRequest?: Record<string, unknown>) => void;
}

export interface NeuronRunnerFrontendExtension {
  edition: "oss" | "cloud";
  routes: ExtensionRouteSpec[];
  NavigationEffects: React.ComponentType;
  settingsTabs: ExtensionSettingsTabSpec[];
  WorkspaceToolbarLeading: React.ComponentType;
  MoveProjectDialog?: React.ComponentType<{ project: MovableProject; onClose: () => void }>;
  SidebarMachineSwitcher?: React.ComponentType<SidebarMachineSwitcherProps>;
  getWorkspaceToolbarActions: (helpers: { openDesktopTab?: () => void }) => ExtensionToolbarActionSpec[];
  DesktopTabPanel: React.ComponentType<{ sandboxUuid?: string | null }>;
  SidebarPlanBadge: React.ComponentType<{ workspace: unknown; isLoading?: boolean }>;
  runtimeBridge: ExtensionRuntimeBridge;
  quotaBridge: ExtensionQuotaBridge;
}
