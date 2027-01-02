export type ServerProfileKind = "cloud" | "local" | "self-hosted";

export interface ServerProfile {
  id: string;
  name: string;
  kind: ServerProfileKind;
  apiUrl: string;
  googleClientId?: string;
  turnstileSiteKey?: string;
  isBuiltIn?: boolean;
  createdAt: string;
}

export interface ServerConnectionTestResult {
  ok: boolean;
  status?: number;
  latencyMs: number;
  url: string;
  message: string;
}

export interface DesktopAuthTokens {
  token: string;
  refreshToken?: string | null;
  userJson?: string | null;
}

export interface DesktopOAuthResult {
  ok: boolean;
  provider: "google" | "github";
  accessToken?: string;
  token?: string;
  refresh?: string;
  user?: Record<string, unknown>;
  error?: string;
}

export type SSHAuthMethod = "generated-key" | "agent" | "key-file";

export interface SSHServerProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMethod: SSHAuthMethod;
  privateKeyPath?: string;
  remoteWorkdir: string;
  useDocker: boolean;
  dockerImage: string;
  knownHostFingerprint?: string;
  lastTestedAt?: string;
  lastStatus?: "connected" | "error" | "unknown";
  lastError?: string;
  createdAt: string;
}

export interface SSHConfigHostCandidate {
  alias: string;
  host: string;
  port: number;
  username: string;
  identityFile?: string;
}

export interface SSHConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  hostname?: string;
  osInfo?: string;
  dockerAvailable?: boolean;
  dockerVersion?: string;
  fingerprint?: string;
  error?: string;
}

export interface SSHExecResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type PortForwardSource = "http-proxy" | "ssh-tunnel";

export interface PortForwardRule {
  id: string;
  label: string;
  source: PortForwardSource;
  localPort: number;
  targetUrl?: string;
  authHeader?: string;
  sshServerId?: string;
  remoteHost?: string;
  remotePort?: number;
  status: "active" | "stopped" | "error";
  error?: string;
  connections: number;
  createdAt: string;
}

export interface CreatePortForwardInput {
  label: string;
  source: PortForwardSource;
  localPort: number;
  targetUrl?: string;
  authHeader?: string;
  sshServerId?: string;
  remoteHost?: string;
  remotePort?: number;
}

export type LocalGpuMode = "auto" | "on" | "off";

export interface LocalGpuCapability {
  supported: boolean;
  provider: "nvidia" | "amd" | "intel" | "dri" | "none";
  label: string;
  reason?: string;
  devices?: string[];
}

export interface LocalDockerContainer {
  id: string;
  name: string;
  containerName: string;
  image: string;
  status: string;
  state: string;
  workspacePath?: string;
  ports?: string;
  cpuLimit?: number;
  memoryGb?: number;
  gpuEnabled?: boolean;
  gpuProvider?: string;
  createdAt?: string;
  managed: boolean;
}

export interface LocalContainerPortMapping {
  hostPort: number;
  containerPort: number;
}

export interface CreateLocalContainerInput {
  name: string;
  image?: string;
  workspacePath?: string;
  cpuLimit?: number;
  memoryGb?: number;
  ports?: LocalContainerPortMapping[];
  gpuMode?: LocalGpuMode;
}

export interface LocalContainerActionResult {
  ok: boolean;
  container?: LocalDockerContainer;
  containers?: LocalDockerContainer[];
  error?: string;
  gpuWarning?: string;
  dockerUnavailable?: boolean;
}

export type DockerInstallState =
  | "ready"
  | "daemon_stopped"
  | "permission_denied"
  | "not_installed"
  | "installing";

export interface DockerInstallProgress {
  stage: "checking" | "downloading" | "installing" | "configuring" | "starting" | "done" | "error";
  percent: number;
  message: string;
  logs?: string;
  done: boolean;
  ok?: boolean;
  requiresRelogin?: boolean;
  error?: string;
}

export interface DockerInstallResult {
  ok: boolean;
  alreadyInstalled?: boolean;
  requiresRelogin?: boolean;
  message: string;
  logs?: string;
  error?: string;
  status?: LocalRuntimeStatus;
}

export interface LocalRuntimeStatus {
  dockerAvailable: boolean;
  dockerCliInstalled?: boolean;
  dockerPermissionDenied?: boolean;
  dockerInstallState?: DockerInstallState;
  dockerInstallMethod?: string;
  dockerRuntime: string | null;
  dockerVersion: string | null;
  composeAvailable: boolean;
  composeFilePath: string | null;
  stackStatus: "running" | "starting" | "stopped" | "unavailable" | "error";
  backendUrl: string;
  backendHealthy: boolean;
  containers: Array<{
    name: string;
    status: string;
    state: string;
  }>;
  managedContainers?: LocalDockerContainer[];
  gpuCapability?: LocalGpuCapability;
  error?: string;
}

export interface LocalBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LocalBrowserState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  attached: boolean;
  visible: boolean;
  interactive: boolean;
  agentActive: boolean;
  agentAction: string;
  agentLabel: string;
}

export interface LocalResourceMetrics {
  ok: boolean;
  cpuPercent: number;
  cpuCount: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  memoryPercent: number;
  diskUsedBytes: number;
  diskTotalBytes: number;
  diskPercent: number;
  source: "host" | "docker";
  error?: string;
}

export interface DesktopNotificationPayload {
  title: string;
  body: string;
  route?: string;
  silent?: boolean;
}

export interface DetectedIDE {
  id: string;
  name: string;
  command: string;
}

export type LocalAgentTargetKind = "docker" | "local" | "folder";

export type LocalAgentProvider = "auto" | "claude" | "codex" | "opencode" | "antigravity";

export interface LocalAgentTarget {
  kind: LocalAgentTargetKind;
  label?: string;
  containerName?: string;
  folderPath?: string;
  workdir?: string;
  useBwrap?: boolean;
}

export interface LocalComputerProject {
  id: string;
  name: string;
  path: string;
}

export interface LocalAgentProviderStatus {
  id: Exclude<LocalAgentProvider, "auto">;
  providerKey: "anthropic_sub" | "openai_sub" | "opencode_sub" | "antigravity_sub";
  name: string;
  command: string;
  available: boolean;
  authenticated: boolean;
  loginCommand: string;
  installCommand?: string;
}

export interface HarnessQuotaBucket {
  id: string;
  label: string;
  window?: string;
  remainingPercent: number;
  resetAt?: string | null;
  description?: string;
}

export interface HarnessQuotaGroup {
  name: string;
  modelsHint?: string;
  buckets: HarnessQuotaBucket[];
}

export interface HarnessQuotaSnapshot {
  ok: boolean;
  provider: "antigravity_sub" | "openai_sub" | "anthropic_sub" | "opencode_sub" | "neuron";
  source?: string;
  planLabel?: string | null;
  groups: HarnessQuotaGroup[];
  fetchedAt: string;
  error?: string;
}

export interface LocalAgentCapabilities {
  bwrapAvailable: boolean;
  providers: LocalAgentProviderStatus[];
  activeRunIds: string[];
}

export interface LocalContextUsage {
  usedTokens: number;
  limit: number;
  source: "provider_usage" | "estimated";
  resumed: boolean;
  compacted: boolean;
}

export interface StartLocalAgentRunInput {
  history?: { messages: Array<{ role: "user" | "assistant"; content: string }>; compacted: boolean };
  contextLimit?: number;
  systemPrompt?: string;
  conversationId?: string;
  requestId?: string;
  userMessageId?: string;
  parentMessageId?: string;
  sandboxUuid?: string;
  prompt: string;
  title?: string;
  provider?: LocalAgentProvider;
  modelName?: string;
  target: LocalAgentTarget;
  reasoningEffort?: string;
  resumeSessionId?: string;
}

export interface StartLocalAgentRunResult {
  ok: boolean;
  conversationId?: string;
  requestId?: string;
  userMessageId?: string;
  assistantMessageId?: string;
  provider?: string;
  error?: string;
}

export interface LocalAgentStreamEvent {
  requestId: string;
  conversationId: string;
  seq: number;
  type: "delta" | "snapshot" | "title" | "terminal" | "viewers";
  status?: "processing" | "completed" | "failed" | "canceled";
  viewers?: number;
  data: Record<string, any>;
}

export interface CloudSyncStatus {
  enabled: boolean;
  connected: boolean;
  controlLinkConnected: boolean;
  pendingCount: number;
  lastSyncedAt?: string;
  lastError?: string;
  syncedConversations: Record<string, { syncedAt: string; lastRequestId?: string }>;
}

export type DesktopUpdateState =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "up_to_date"
  | "error";

export interface DesktopUpdateStatus {
  state: DesktopUpdateState;
  currentVersion: string;
  availableVersion?: string;
  progressPercent?: number;
  releaseNotes?: string;
  lastCheckedAt?: string;
  error?: string;
  autoUpdateSupported: boolean;
}

export interface DesktopAppInfo {
  version: string;
  electronVersion: string;
  platform: string;
  arch: string;
  isPackaged: boolean;
  loopbackOrigin: string;
  activeProfileId: string;
}

export interface EditorDiagnostic {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  severity: "error" | "warning" | "info";
  message: string;
  source: string;
  code?: string;
}

export interface LocalFileLintResult {
  ok: boolean;
  diagnostics: EditorDiagnostic[];
  tools: string[];
  error?: string;
}

export interface LocalGitFileHeadResult {
  isGitRepo: boolean;
  isUntracked: boolean;
  originalContent: string | null;
  diff: string;
  repoRoot?: string;
  relativePath?: string;
}

export interface LocalFsFileEntry {
  uuid: string;
  path: string;
  file_size_bytes: number;
  sha256: string;
  mime_type: string;
  is_directory: boolean;
  modified_at: string | null;
  created_at: string;
}

export interface LocalFsListResult {
  ok: boolean;
  root: string;
  files: LocalFsFileEntry[];
  truncated?: boolean;
  error?: string;
}

export interface LocalFsReadResult {
  ok: boolean;
  path: string;
  content: string;
  isBinary: boolean;
  size: number;
  error?: string;
}

export interface LocalFsReadBase64Result {
  ok: boolean;
  path: string;
  base64: string;
  mimeType: string;
  size: number;
  error?: string;
}

export interface LocalGitCallResult<T = any> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
}

export interface LocalTerminalEvent {
  sessionId: string;
  type: "data" | "exit";
  data?: string;
  exitCode?: number;
}

export interface DesktopBridgeAPI {
  isDesktop: true;
  platform: string;
  getAppInfo: () => Promise<DesktopAppInfo>;
  openExternal: (url: string) => Promise<{ ok: boolean; error?: string }>;
  openDetachedWindow: (route: string, title?: string) => Promise<{ ok: boolean }>;

  window: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<boolean>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
  };

  profiles: {
    list: () => Promise<{ profiles: ServerProfile[]; activeProfileId: string }>;
    setActive: (profileId: string) => Promise<{ ok: boolean; profile?: ServerProfile; reloadRequired?: boolean; error?: string }>;
    upsert: (profile: Omit<ServerProfile, "id" | "createdAt"> & { id?: string }) => Promise<{ ok: boolean; profile?: ServerProfile; error?: string }>;
    remove: (profileId: string) => Promise<{ ok: boolean; error?: string }>;
    testConnection: (apiUrl: string) => Promise<ServerConnectionTestResult>;
  };

  auth: {
    getTokens: (profileId?: string) => Promise<DesktopAuthTokens | null>;
    saveTokens: (tokens: DesktopAuthTokens, profileId?: string) => Promise<{ ok: boolean; encrypted: boolean }>;
    clearTokens: (profileId?: string) => Promise<{ ok: boolean }>;
  };

  oauth: {
    start: (provider: "google" | "github", options?: { apiUrl?: string; googleClientId?: string }) => Promise<DesktopOAuthResult>;
    startMcp?: (input: {
      serverUuid: string;
      clientId?: string;
      clientSecret?: string;
      apiUrl?: string;
      authToken?: string;
    }) => Promise<{
      ok: boolean;
      authorization_url?: string;
      state?: string;
      attempt_id?: string;
      error?: string;
      error_code?: string;
    }>;
  };

  notifications: {
    send: (payload: DesktopNotificationPayload) => Promise<{ ok: boolean }>;
    setBadgeCount: (count: number) => Promise<{ ok: boolean }>;
  };

  portForwards: {
    list: () => Promise<PortForwardRule[]>;
    create: (input: CreatePortForwardInput) => Promise<{ ok: boolean; rule?: PortForwardRule; suggestedPort?: number; error?: string }>;
    stop: (id: string) => Promise<{ ok: boolean; error?: string }>;
    start: (id: string) => Promise<{ ok: boolean; rule?: PortForwardRule; error?: string }>;
    remove: (id: string) => Promise<{ ok: boolean; error?: string }>;
  };

  ssh: {
    list: () => Promise<SSHServerProfile[]>;
    upsert: (server: Omit<SSHServerProfile, "id" | "createdAt"> & { id?: string }) => Promise<{ ok: boolean; server?: SSHServerProfile; error?: string }>;
    remove: (id: string) => Promise<{ ok: boolean; error?: string }>;
    getPublicKey: () => Promise<{ ok: boolean; publicKey?: string; keyPath?: string; error?: string }>;
    regenerateKey: () => Promise<{ ok: boolean; publicKey?: string; keyPath?: string; error?: string }>;
    importConfigHosts: () => Promise<SSHConfigHostCandidate[]>;
    testConnection: (id: string) => Promise<SSHConnectionTestResult>;
    listIdes: () => Promise<DetectedIDE[]>;
    openInIde: (ideId: string, target: { sshServerId?: string; localPath?: string }) => Promise<{ ok: boolean; error?: string }>;
  };

  localRuntime: {
    getStatus: () => Promise<LocalRuntimeStatus>;
    start: () => Promise<LocalRuntimeStatus>;
    stop: () => Promise<LocalRuntimeStatus>;
    installDocker: () => Promise<DockerInstallResult>;
    startDockerDaemon: () => Promise<DockerInstallResult>;
    listContainers: () => Promise<LocalContainerActionResult>;
    createContainer: (input: CreateLocalContainerInput) => Promise<LocalContainerActionResult>;
    startContainer: (containerName: string) => Promise<LocalContainerActionResult>;
    stopContainer: (containerName: string) => Promise<LocalContainerActionResult>;
    removeContainer: (containerName: string) => Promise<LocalContainerActionResult>;
    renameContainer: (containerName: string, newName: string) => Promise<LocalContainerActionResult>;
    getDesktopUrl: (containerName: string) => Promise<{ ok: boolean; url?: string; error?: string }>;
    resizeDesktop?: (
      containerName: string,
      width: number,
      height: number
    ) => Promise<{ ok: boolean; width?: number; height?: number; error?: string }>;
    getMetrics: (target?: LocalAgentTarget | null) => Promise<LocalResourceMetrics>;
    pickFolder: () => Promise<{ ok: boolean; path?: string; canceled?: boolean }>;
  };

  localAgent: {
    getCapabilities: (target?: LocalAgentTarget | null) => Promise<LocalAgentCapabilities>;
    getQuota?: (
      provider: string,
      target?: LocalAgentTarget | null,
      options?: { forceRefresh?: boolean }
    ) => Promise<HarnessQuotaSnapshot>;
    startRun: (input: StartLocalAgentRunInput) => Promise<StartLocalAgentRunResult>;
    cancelRun: (requestId: string) => Promise<{ ok: boolean; error?: string }>;
    listActiveRuns: () => Promise<Array<{ requestId: string; conversationId: string; viewers: number; provider: string; target: LocalAgentTarget }>>;
    getSyncStatus: () => Promise<CloudSyncStatus>;
    setSyncEnabled: (enabled: boolean) => Promise<CloudSyncStatus>;
    flushSync: () => Promise<CloudSyncStatus>;
  };

  localFs: {
    exportProject: (source: string) => Promise<Uint8Array | null>;
    importProject: (container: string | null, name: string, archive: Uint8Array) => Promise<string | null>;
    getFileHost?: () => Promise<{ homeDirectory: string; deviceId: string }>;
    list: (rootPath?: string | null) => Promise<LocalFsListResult>;
    read: (filePath: string) => Promise<LocalFsReadResult>;
    readBase64: (filePath: string) => Promise<LocalFsReadBase64Result>;
    write: (filePath: string, content: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
    writeBase64: (filePath: string, base64: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
    create: (targetPath: string, isDirectory: boolean) => Promise<{ ok: boolean; path?: string; error?: string }>;
    rename: (oldPath: string, newPath: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
    remove: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
    reveal: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
    lintFile?: (filePath: string) => Promise<LocalFileLintResult>;
  };

  localGit: {
    call: <T = any>(endpoint: string, params?: Record<string, unknown>) => Promise<LocalGitCallResult<T>>;
  };

  localTerminal: {
    create: (input: {
      sessionId: string;
      cwd?: string | null;
      containerName?: string | null;
      workdir?: string | null;
      cols?: number;
      rows?: number;
    }) => Promise<{ ok: boolean; cwd?: string; error?: string }>;
    write: (sessionId: string, data: string) => Promise<{ ok: boolean }>;
    resize: (sessionId: string, cols: number, rows: number) => Promise<{ ok: boolean }>;
    close: (sessionId: string) => Promise<{ ok: boolean }>;
  };

  localBrowser?: {
    getState: () => Promise<LocalBrowserState>;
    setBounds: (bounds: LocalBrowserBounds) => Promise<{ ok: boolean }>;
    setVisible: (visible: boolean) => Promise<{ ok: boolean }>;
    setInteractive: (interactive: boolean) => Promise<{ ok: boolean }>;
    navigate: (url: string) => Promise<{ ok: boolean; url?: string; error?: string }>;
    goBack: () => Promise<{ ok: boolean }>;
    goForward: () => Promise<{ ok: boolean }>;
    reload: () => Promise<{ ok: boolean }>;
  };

  updater: {
    getStatus: () => Promise<DesktopUpdateStatus>;
    checkForUpdates: () => Promise<DesktopUpdateStatus>;
    downloadUpdate: () => Promise<DesktopUpdateStatus>;
    quitAndInstall: () => Promise<{ ok: boolean; error?: string }>;
  };

  events: {
    onOpenControlCenter: (cb: (tab?: string) => void) => () => void;
    onNavigate: (cb: (route: string) => void) => () => void;
    onProfileChanged: (cb: (profile: ServerProfile) => void) => () => void;
    onWindowMaximizedChange: (cb: (isMaximized: boolean) => void) => () => void;
    onDockerInstallProgress: (cb: (progress: DockerInstallProgress) => void) => () => void;
    onPortForwardsChanged: (cb: (rules: PortForwardRule[]) => void) => () => void;
    onLocalAgentStream: (cb: (event: LocalAgentStreamEvent) => void) => () => void;
    onLocalTerminalEvent: (cb: (event: LocalTerminalEvent) => void) => () => void;
    onLocalBrowserStateChanged?: (cb: (state: LocalBrowserState) => void) => () => void;
    onCloudSyncStatusChanged: (cb: (status: CloudSyncStatus) => void) => () => void;
    onUpdateStatusChanged: (cb: (status: DesktopUpdateStatus) => void) => () => void;
  };
}
