import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type {
  CreateLocalContainerInput,
  DockerInstallProgress,
  DockerInstallResult,
  LocalAgentTarget,
  LocalContainerActionResult,
  LocalContainerPortMapping,
  LocalDockerContainer,
  LocalResourceMetrics,
  LocalRuntimeStatus,
} from "../../shared/bridge-types";
import { DockerInstaller } from "./docker-installer";

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type DockerCommandRunner = (
  cmd: string,
  args: string[],
  timeoutMs?: number,
  extraEnv?: NodeJS.ProcessEnv
) => Promise<CommandResult>;

const CONTAINER_PREFIX = "nr-local-";
const SANDBOX_PREFIX = "nr-sandbox-";
const DEFAULT_SANDBOX_IMAGE = "neuronrunner-sandbox:latest";
const FALLBACK_SANDBOX_IMAGE = "python:3.11-slim";

const DOCKER_IMAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,127}$/;
const MANAGED_CONTAINER_NAME_RE = /^(?:nr-local-|nr-sandbox-)[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const RESERVED_HOST_PORTS = new Set([22, 5901, 6080]);
const BLOCKED_EXACT_MOUNT_PATHS = new Set(["/"]);
const BLOCKED_SUBTREE_MOUNT_PATHS = [
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/lib",
  "/lib64",
  "/proc",
  "/root",
  "/run",
  "/sbin",
  "/sys",
  "/usr",
  "/var",
];

function defaultCommandRunner(
  cmd: string,
  args: string[],
  timeoutMs = 8000,
  extraEnv?: NodeJS.ProcessEnv
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            ok: false,
            stdout: (stdout || "").trim(),
            stderr: (stderr || error.message || "").trim(),
          });
          return;
        }
        resolve({
          ok: true,
          stdout: (stdout || "").trim(),
          stderr: (stderr || "").trim(),
        });
      }
    );
  });
}

export function sanitizeLocalContainerSlug(rawName: string): string {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/g, "");
  return slug;
}

export function isValidDockerImage(image: string): boolean {
  const trimmed = image.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  return DOCKER_IMAGE_RE.test(trimmed);
}

export function isManagedContainerName(containerName: string): boolean {
  return MANAGED_CONTAINER_NAME_RE.test(containerName.trim());
}

export function validateWorkspaceMountPath(
  hostPath: string
): { ok: true; resolved: string } | { ok: false; error: string } {
  const trimmed = hostPath.trim();
  if (!trimmed) {
    return { ok: false, error: "Workspace folder path cannot be empty." };
  }
  if (/[\0\r\n,]/.test(trimmed)) {
    return {
      ok: false,
      error: "Workspace folder path cannot contain commas or control characters.",
    };
  }
  const resolved = path.resolve(trimmed);
  const normalizedLower = resolved.toLowerCase();

  const isBlockedSubtree = BLOCKED_SUBTREE_MOUNT_PATHS.some(
    (blocked) => resolved === blocked || resolved.startsWith(`${blocked}${path.sep}`)
  );

  if (
    BLOCKED_EXACT_MOUNT_PATHS.has(resolved) ||
    isBlockedSubtree ||
    /^[a-z]:\\?$/i.test(resolved) ||
    normalizedLower === "c:\\windows" ||
    normalizedLower.startsWith("c:\\windows\\")
  ) {
    return {
      ok: false,
      error: "Mounting a system directory is blocked for safety. Choose a project folder instead.",
    };
  }

  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { ok: false, error: "Selected workspace path is not a directory." };
    }
  } catch {
    return { ok: false, error: `Workspace folder does not exist: ${resolved}` };
  }

  return { ok: true, resolved };
}

export function validatePortMappings(
  ports?: LocalContainerPortMapping[]
): { ok: true; dockerArgs: string[] } | { ok: false; error: string } {
  if (!ports || ports.length === 0) return { ok: true, dockerArgs: [] };
  if (ports.length > 8) {
    return { ok: false, error: "You can map at most 8 ports per container." };
  }

  const seenHost = new Set<number>();
  const dockerArgs: string[] = [];

  for (const mapping of ports) {
    const hostPort = Number(mapping.hostPort);
    const containerPort = Number(mapping.containerPort);

    if (!Number.isInteger(hostPort) || hostPort < 1024 || hostPort > 65535) {
      return { ok: false, error: `Host port must be an integer between 1024 and 65535 (got ${mapping.hostPort}).` };
    }
    if (RESERVED_HOST_PORTS.has(hostPort)) {
      return { ok: false, error: `Host port ${hostPort} is reserved and cannot be mapped.` };
    }
    if (!Number.isInteger(containerPort) || containerPort < 1 || containerPort > 65535) {
      return { ok: false, error: `Container port must be an integer between 1 and 65535 (got ${mapping.containerPort}).` };
    }
    if (seenHost.has(hostPort)) {
      return { ok: false, error: `Duplicate host port mapping: ${hostPort}.` };
    }
    seenHost.add(hostPort);
    dockerArgs.push("-p", `127.0.0.1:${hostPort}:${containerPort}`);
  }

  return { ok: true, dockerArgs };
}

function parseDockerPsLine(line: string, managed: boolean): LocalDockerContainer | null {
  if (!line.trim()) return null;
  const [
    id = "",
    containerName = "",
    image = "",
    status = "",
    state = "",
    ports = "",
    createdAt = "",
    displayName = "",
    workspacePath = "",
    cpusRaw = "",
    memRaw = "",
  ] = line.split("\t");

  if (!containerName) return null;

  const fallbackDisplay = containerName.startsWith(CONTAINER_PREFIX)
    ? containerName.slice(CONTAINER_PREFIX.length)
    : containerName;

  const cpuLimit = cpusRaw ? Number(cpusRaw) : undefined;
  const memoryGb = memRaw ? Number(memRaw) : undefined;

  return {
    id,
    name: displayName || fallbackDisplay,
    containerName,
    image,
    status,
    state: (state || "unknown").toLowerCase(),
    ports: ports || undefined,
    createdAt: createdAt || undefined,
    workspacePath: workspacePath || undefined,
    cpuLimit: Number.isFinite(cpuLimit) ? cpuLimit : undefined,
    memoryGb: Number.isFinite(memoryGb) ? memoryGb : undefined,
    managed,
  };
}

export function parseDockerByteSize(raw: string): number {
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]*)$/.exec((raw || "").trim());
  if (!match) return 0;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return 0;
  const unit = match[2].toLowerCase();
  switch (unit) {
    case "":
    case "b":
      return value;
    case "kb":
      return value * 1000;
    case "kib":
    case "k":
      return value * 1024;
    case "mb":
      return value * 1000 ** 2;
    case "mib":
    case "m":
      return value * 1024 ** 2;
    case "gb":
      return value * 1000 ** 3;
    case "gib":
    case "g":
      return value * 1024 ** 3;
    case "tb":
      return value * 1000 ** 4;
    case "tib":
    case "t":
      return value * 1024 ** 4;
    default:
      return 0;
  }
}

function readHostCpuTotals(): { idle: number; total: number; count: number } {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total, count: cpus.length || 1 };
}

function readHostAvailableMemoryBytes(): number {
  if (process.platform === "linux") {
    try {
      const meminfo = fs.readFileSync("/proc/meminfo", "utf8");
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
      if (match) {
        const kb = Number(match[1]);
        if (Number.isFinite(kb) && kb >= 0) return kb * 1024;
      }
    } catch {
      // Fall back to os.freemem()
    }
  }
  return os.freemem();
}

export class LocalDockerRuntime {
  private readonly backendUrl: string;
  private readonly composeFilePath: string | null;
  private readonly runCmd: DockerCommandRunner;
  private readonly installer: DockerInstaller;
  private readonly sleep: (ms: number) => Promise<void>;
  private lastHostCpuSample: { idle: number; total: number } | null = null;
  private desktopStartInFlight = new Map<
    string,
    Promise<{ ok: boolean; url?: string; error?: string }>
  >();

  constructor(options?: {
    backendUrl?: string;
    coreRootDir?: string;
    commandRunner?: DockerCommandRunner;
    platform?: NodeJS.Platform;
    arch?: string;
    username?: string;
    isRoot?: boolean;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.backendUrl = (options?.backendUrl || process.env.NR_LOCAL_API_URL || "http://127.0.0.1:8000").replace(
      /\/+$/,
      ""
    );
    const candidates = [
      options?.coreRootDir ? path.join(options.coreRootDir, "desktop", "docker-compose.desktop.yml") : null,
      options?.coreRootDir ? path.join(options.coreRootDir, "docker-compose.yml") : null,
      typeof process.resourcesPath === "string"
        ? path.join(process.resourcesPath, "docker-compose.yml")
        : null,
      path.resolve(process.cwd(), "docker-compose.desktop.yml"),
      path.resolve(process.cwd(), "..", "docker-compose.yml"),
    ].filter(Boolean) as string[];
    this.composeFilePath = candidates.find((p) => fs.existsSync(p)) || null;
    this.runCmd = options?.commandRunner || defaultCommandRunner;
    this.sleep = options?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.installer = new DockerInstaller({
      platform: options?.platform,
      arch: options?.arch,
      username: options?.username,
      isRoot: options?.isRoot,
      commandRunner: this.runCmd,
      sleep: options?.sleep,
    });
  }

  private async checkBackendHealthy(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const res = await fetch(`${this.backendUrl}/health/`, { signal: controller.signal });
      clearTimeout(timer);
      return res.ok;
    } catch {
      clearTimeout(timer);
      return false;
    }
  }

  private friendlyDockerError(rawErr: string): string {
    if (!rawErr || /ENOENT|EACCES|not found|Cannot connect to the Docker daemon/i.test(rawErr)) {
      return "Docker Engine is not installed or not running. Install or start Docker Desktop / Docker Engine / OrbStack to create local containers.";
    }
    return rawErr;
  }

  private async checkDockerVersion(): Promise<{ ok: boolean; version: string | null; error?: string }> {
    const dockerVer = await this.runCmd("docker", ["version", "--format", "{{.Server.Version}}"], 6000);
    if (!dockerVer.ok) {
      return {
        ok: false,
        version: null,
        error: this.friendlyDockerError(dockerVer.stderr),
      };
    }
    return { ok: true, version: dockerVer.stdout || null };
  }

  private loadDisplayNameOverrides(): Record<string, string> {
    try {
      const file = path.join(os.homedir(), ".neuronrunner", "local-containers.json");
      if (!fs.existsSync(file)) return {};
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  }

  private saveDisplayNameOverride(containerId: string, displayName: string): void {
    if (!containerId) return;
    try {
      const dir = path.join(os.homedir(), ".neuronrunner");
      const file = path.join(dir, "local-containers.json");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const current = this.loadDisplayNameOverrides();
      current[containerId] = displayName;
      fs.writeFileSync(file, JSON.stringify(current, null, 2), { mode: 0o600 });
    } catch {
      // non-fatal
    }
  }

  private async fetchManagedContainersInternal(): Promise<LocalDockerContainer[]> {
    const overrides = this.loadDisplayNameOverrides();
    const format = [
      "{{.ID}}",
      "{{.Names}}",
      "{{.Image}}",
      "{{.Status}}",
      "{{.State}}",
      "{{.Ports}}",
      "{{.CreatedAt}}",
      '{{.Label "neuronrunner.display_name"}}',
      '{{.Label "neuronrunner.workspace_path"}}',
      '{{.Label "neuronrunner.cpus"}}',
      '{{.Label "neuronrunner.memory_gb"}}',
    ].join("\t");

    const [desktopPs, sandboxPs] = await Promise.all([
      this.runCmd("docker", ["ps", "-a", "--filter", "label=neuronrunner.desktop=true", "--format", format], 8000),
      this.runCmd("docker", ["ps", "-a", "--filter", `name=${SANDBOX_PREFIX}`, "--format", format], 8000),
    ]);

    const byName = new Map<string, LocalDockerContainer>();

    if (desktopPs.ok && desktopPs.stdout) {
      for (const line of desktopPs.stdout.split(/\r?\n/)) {
        const parsed = parseDockerPsLine(line, true);
        if (parsed) {
          if (overrides[parsed.id]) parsed.name = overrides[parsed.id];
          byName.set(parsed.containerName, parsed);
        }
      }
    }

    if (sandboxPs.ok && sandboxPs.stdout) {
      for (const line of sandboxPs.stdout.split(/\r?\n/)) {
        const parsed = parseDockerPsLine(line, false);
        if (parsed && !byName.has(parsed.containerName)) {
          if (overrides[parsed.id]) parsed.name = overrides[parsed.id];
          byName.set(parsed.containerName, parsed);
        }
      }
    }

    return Array.from(byName.values()).sort((a, b) => {
      if (a.state === "running" && b.state !== "running") return -1;
      if (a.state !== "running" && b.state === "running") return 1;
      return a.name.localeCompare(b.name);
    });
  }

  async getStatus(): Promise<LocalRuntimeStatus> {
    const [backendHealthy, setup] = await Promise.all([
      this.checkBackendHealthy(),
      this.installer.inspectSetup(),
    ]);

    if (!setup.daemonRunning) {
      return {
        dockerAvailable: false,
        dockerCliInstalled: setup.cliInstalled,
        dockerPermissionDenied: setup.permissionDenied,
        dockerInstallState: setup.state,
        dockerInstallMethod: setup.installMethod,
        dockerRuntime: null,
        dockerVersion: null,
        composeAvailable: false,
        composeFilePath: this.composeFilePath,
        stackStatus: backendHealthy ? "running" : "unavailable",
        backendUrl: this.backendUrl,
        backendHealthy,
        containers: [],
        managedContainers: [],
        error: setup.error,
      };
    }

    const [info, composeVer, ps, managedContainers] = await Promise.all([
      this.runCmd("docker", ["info", "--format", "{{.OperatingSystem}}"], 6000),
      this.runCmd("docker", ["compose", "version"], 6000),
      this.runCmd(
        "docker",
        ["ps", "-a", "--filter", "name=neuronrunner", "--format", "{{.Names}}\t{{.Status}}\t{{.State}}"],
        6000
      ),
      this.fetchManagedContainersInternal(),
    ]);

    const osName = info.stdout.toLowerCase();
    let dockerRuntime = "Docker Engine";
    if (osName.includes("orbstack")) dockerRuntime = "OrbStack";
    else if (osName.includes("docker desktop")) dockerRuntime = "Docker Desktop";
    else if (osName.includes("colima")) dockerRuntime = "Colima";
    else if (osName.includes("rancher")) dockerRuntime = "Rancher Desktop";

    const containers =
      ps.ok && ps.stdout
        ? ps.stdout.split(/\r?\n/).map((line) => {
            const [name = "", status = "", state = ""] = line.split("\t");
            return { name, status, state };
          })
        : [];

    const hasRunning =
      containers.some((c) => c.state === "running") ||
      managedContainers.some((c) => c.state === "running");

    return {
      dockerAvailable: true,
      dockerCliInstalled: true,
      dockerPermissionDenied: false,
      dockerInstallState: "ready",
      dockerInstallMethod: setup.installMethod,
      dockerRuntime,
      dockerVersion: setup.version,
      composeAvailable: composeVer.ok,
      composeFilePath: this.composeFilePath,
      stackStatus: backendHealthy || hasRunning ? "running" : "stopped",
      backendUrl: this.backendUrl,
      backendHealthy,
      containers,
      managedContainers,
    };
  }

  async installDocker(
    onProgress?: (progress: DockerInstallProgress) => void
  ): Promise<DockerInstallResult> {
    const result = await this.installer.installDocker(onProgress);
    const status = await this.getStatus();
    return { ...result, status };
  }

  async startDockerDaemon(
    onProgress?: (progress: DockerInstallProgress) => void
  ): Promise<DockerInstallResult> {
    const result = await this.installer.startDockerDaemon(onProgress);
    const status = await this.getStatus();
    return { ...result, status };
  }

  async listContainers(): Promise<LocalContainerActionResult> {
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return {
        ok: false,
        dockerUnavailable: true,
        containers: [],
        error: dockerCheck.error,
      };
    }

    const containers = await this.fetchManagedContainersInternal();
    return { ok: true, containers };
  }

  private async resolveImage(requested?: string): Promise<string> {
    const trimmed = (requested || "").trim();
    if (trimmed && trimmed.toLowerCase() !== "auto") {
      return trimmed;
    }
    const inspect = await this.runCmd("docker", ["image", "inspect", DEFAULT_SANDBOX_IMAGE], 6000);
    return inspect.ok ? DEFAULT_SANDBOX_IMAGE : FALLBACK_SANDBOX_IMAGE;
  }

  async createContainer(input: CreateLocalContainerInput): Promise<LocalContainerActionResult> {
    const displayName = (input.name || "").trim();
    const slug = sanitizeLocalContainerSlug(displayName);
    if (!slug) {
      return {
        ok: false,
        error: "Container name must include at least one letter or number.",
      };
    }

    const requestedImage = (input.image || "").trim();
    if (requestedImage && requestedImage.toLowerCase() !== "auto" && !isValidDockerImage(requestedImage)) {
      return {
        ok: false,
        error: "Invalid Docker image name. Example: ubuntu:24.04, node:22-bookworm, or python:3.12-slim.",
      };
    }

    let resolvedWorkspacePath: string | undefined;
    if (input.workspacePath && input.workspacePath.trim()) {
      const mountCheck = validateWorkspaceMountPath(input.workspacePath);
      if (!mountCheck.ok) {
        return { ok: false, error: mountCheck.error };
      }
      resolvedWorkspacePath = mountCheck.resolved;
    }

    let cpuLimit: number | undefined;
    if (input.cpuLimit !== undefined && input.cpuLimit !== null) {
      const parsed = Number(input.cpuLimit);
      if (!Number.isFinite(parsed) || parsed < 0.5 || parsed > 64) {
        return { ok: false, error: "CPU limit must be between 0.5 and 64 cores." };
      }
      cpuLimit = parsed;
    }

    let memoryGb: number | undefined;
    if (input.memoryGb !== undefined && input.memoryGb !== null) {
      const parsed = Number(input.memoryGb);
      if (!Number.isFinite(parsed) || parsed < 0.5 || parsed > 256) {
        return { ok: false, error: "Memory limit must be between 0.5 and 256 GB." };
      }
      memoryGb = parsed;
    }

    const portsCheck = validatePortMappings(input.ports);
    if (!portsCheck.ok) {
      return { ok: false, error: portsCheck.error };
    }

    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return {
        ok: false,
        dockerUnavailable: true,
        error: dockerCheck.error,
      };
    }

    const containerName = `${CONTAINER_PREFIX}${slug}`;
    const existing = await this.runCmd(
      "docker",
      ["ps", "-a", "--filter", `name=^/${containerName}$`, "--format", "{{.Names}}"],
      6000
    );
    if (existing.ok && existing.stdout.split(/\r?\n/).some((n) => n.trim() === containerName)) {
      return {
        ok: false,
        error: `A local container named "${containerName}" already exists. Choose a different name or remove the existing one.`,
      };
    }

    const resolvedImage = await this.resolveImage(requestedImage);

    const args: string[] = [
      "run",
      "-d",
      "--name",
      containerName,
      "--hostname",
      slug,
      "--label",
      "neuronrunner.desktop=true",
      "--label",
      `neuronrunner.display_name=${displayName}`,
      "--add-host=host.docker.internal:host-gateway",
    ];

    if (resolvedWorkspacePath) {
      args.push("--label", `neuronrunner.workspace_path=${resolvedWorkspacePath}`);
      args.push("--mount", `type=bind,source=${resolvedWorkspacePath},target=/workspace`);
    }
    if (cpuLimit !== undefined) {
      args.push("--label", `neuronrunner.cpus=${cpuLimit}`);
      args.push("--cpus", String(cpuLimit));
    }
    if (memoryGb !== undefined) {
      args.push("--label", `neuronrunner.memory_gb=${memoryGb}`);
      args.push("--memory", `${memoryGb}g`);
    }
    if (portsCheck.dockerArgs.length > 0) {
      args.push(...portsCheck.dockerArgs);
    }
    // Publish container noVNC port 6080 on an ephemeral localhost port so the Desktop tab can connect
    const alreadyMaps6080 = (input.ports || []).some((p) => Number(p.containerPort) === 6080);
    if (!alreadyMaps6080) {
      args.push("-p", "127.0.0.1:0:6080");
    }

    args.push("-w", "/workspace", resolvedImage, "sleep", "infinity");

    const runRes = await this.runCmd("docker", args, 180_000);
    if (!runRes.ok) {
      return {
        ok: false,
        error: runRes.stderr || `Failed to create local Docker container "${containerName}".`,
      };
    }

    const containers = await this.fetchManagedContainersInternal();
    const created =
      containers.find((c) => c.containerName === containerName) || {
        id: runRes.stdout.slice(0, 12),
        name: displayName,
        containerName,
        image: resolvedImage,
        status: "Up 1 second",
        state: "running",
        workspacePath: resolvedWorkspacePath,
        cpuLimit,
        memoryGb,
        managed: true,
      };

    return { ok: true, container: created, containers };
  }

  async startContainer(containerName: string): Promise<LocalContainerActionResult> {
    if (!isManagedContainerName(containerName)) {
      return { ok: false, error: "Only Neuron Runner local containers can be started here." };
    }
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return { ok: false, dockerUnavailable: true, error: dockerCheck.error };
    }

    const res = await this.runCmd("docker", ["start", containerName.trim()], 30_000);
    if (!res.ok) {
      return { ok: false, error: res.stderr || `Failed to start container "${containerName}".` };
    }
    const containers = await this.fetchManagedContainersInternal();
    return {
      ok: true,
      container: containers.find((c) => c.containerName === containerName.trim()),
      containers,
    };
  }

  async stopContainer(containerName: string): Promise<LocalContainerActionResult> {
    if (!isManagedContainerName(containerName)) {
      return { ok: false, error: "Only Neuron Runner local containers can be stopped here." };
    }
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return { ok: false, dockerUnavailable: true, error: dockerCheck.error };
    }

    const res = await this.runCmd("docker", ["stop", containerName.trim()], 30_000);
    if (!res.ok) {
      return { ok: false, error: res.stderr || `Failed to stop container "${containerName}".` };
    }
    const containers = await this.fetchManagedContainersInternal();
    return {
      ok: true,
      container: containers.find((c) => c.containerName === containerName.trim()),
      containers,
    };
  }

  async removeContainer(containerName: string): Promise<LocalContainerActionResult> {
    if (!isManagedContainerName(containerName)) {
      return { ok: false, error: "Only Neuron Runner local containers can be removed here." };
    }
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return { ok: false, dockerUnavailable: true, error: dockerCheck.error };
    }

    const res = await this.runCmd("docker", ["rm", "-f", containerName.trim()], 30_000);
    if (!res.ok) {
      return { ok: false, error: res.stderr || `Failed to remove container "${containerName}".` };
    }
    const containers = await this.fetchManagedContainersInternal();
    return { ok: true, containers };
  }

  async renameContainer(containerName: string, newName: string): Promise<LocalContainerActionResult> {
    const oldName = (containerName || "").trim();
    if (!isManagedContainerName(oldName)) {
      return { ok: false, error: "Only Neuron Runner local containers can be renamed here." };
    }
    const displayName = (newName || "").trim();
    const slug = sanitizeLocalContainerSlug(displayName);
    if (!slug) {
      return { ok: false, error: "Container name must include at least one letter or number." };
    }
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return { ok: false, dockerUnavailable: true, error: dockerCheck.error };
    }

    const prefix = oldName.startsWith(SANDBOX_PREFIX) ? SANDBOX_PREFIX : CONTAINER_PREFIX;
    const targetContainerName = `${prefix}${slug}`;

    const before = await this.fetchManagedContainersInternal();
    const existing = before.find((c) => c.containerName === oldName);
    if (!existing) {
      return { ok: false, error: `Container "${oldName}" was not found.` };
    }

    if (targetContainerName !== oldName) {
      if (before.some((c) => c.containerName === targetContainerName)) {
        return {
          ok: false,
          error: `A container named "${targetContainerName}" already exists. Choose a different name.`,
        };
      }
      const res = await this.runCmd("docker", ["rename", oldName, targetContainerName], 15_000);
      if (!res.ok) {
        return { ok: false, error: res.stderr || `Failed to rename container "${oldName}".` };
      }
    }

    this.saveDisplayNameOverride(existing.id, displayName);
    const containers = await this.fetchManagedContainersInternal();
    return {
      ok: true,
      container: containers.find((c) => c.containerName === targetContainerName),
      containers,
    };
  }

  async getDesktopUrl(containerName: string): Promise<{ ok: boolean; url?: string; error?: string }> {
    const trimmed = (containerName || "").trim();
    if (!isManagedContainerName(trimmed)) {
      return { ok: false, error: "Invalid local Docker container name." };
    }
    const inFlight = this.desktopStartInFlight.get(trimmed);
    if (inFlight) {
      return inFlight;
    }
    const promise = this.getDesktopUrlInternal(trimmed).finally(() => {
      this.desktopStartInFlight.delete(trimmed);
    });
    this.desktopStartInFlight.set(trimmed, promise);
    return promise;
  }

  private async getDesktopUrlInternal(
    trimmed: string
  ): Promise<{ ok: boolean; url?: string; error?: string }> {
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return { ok: false, error: dockerCheck.error };
    }

    const portRes = await this.runCmd("docker", ["port", trimmed, "6080/tcp"], 6000);
    if (!portRes.ok || !portRes.stdout) {
      return {
        ok: false,
        error:
          "This Docker container does not expose noVNC desktop port 6080. Create a new container using the NeuronRunner sandbox image to use the live Desktop view.",
      };
    }

    const firstLine = portRes.stdout.split(/\r?\n/)[0]?.trim() || "";
    const portMatch = firstLine.match(/:(\d+)$/);
    if (!portMatch) {
      return { ok: false, error: `Could not parse mapped desktop port from: ${firstLine}` };
    }
    const hostPort = portMatch[1];

    // Best-effort start desktop services inside the container if installed and not running yet
    const startScript = [
      "is_port_open() {",
      "  if command -v python3 >/dev/null 2>&1; then",
      "    python3 -c \"import socket,sys; s=socket.socket(); s.settimeout(0.3); sys.exit(0 if s.connect_ex(('127.0.0.1', int('$1')))==0 else 1)\" >/dev/null 2>&1",
      "    return $?",
      "  fi",
      "  ss -tln 2>/dev/null | grep -q \":$1 \" || netstat -tln 2>/dev/null | grep -q \":$1 \"",
      "}",
      "if is_port_open 6080; then exit 0; fi",
      "if [ -x /usr/local/bin/start-desktop.sh ]; then",
      "  nohup /usr/local/bin/start-desktop.sh </dev/null >/tmp/nr-desktop.log 2>&1 &",
      "  i=0; while [ \"$i\" -lt 50 ]; do if is_port_open 6080; then exit 0; fi; sleep 0.1; i=$((i+1)); done",
      "  exit 1",
      "fi",
      "if command -v Xvfb >/dev/null 2>&1 && command -v x11vnc >/dev/null 2>&1 && command -v websockify >/dev/null 2>&1; then",
      "  NOVNC_DIR=$(ls -d /usr/share/novnc /opt/novnc 2>/dev/null | head -n1)",
      "  if [ -z \"$NOVNC_DIR\" ]; then exit 42; fi",
      "  mkdir -p /tmp/.X11-unix 2>/dev/null || true",
      "  chmod 1777 /tmp/.X11-unix 2>/dev/null || true",
      "  if [ ! -S /tmp/.X11-unix/X1 ]; then",
      "    nohup Xvfb :1 -screen 0 1280x720x24 -ac </dev/null >/tmp/xvfb.log 2>&1 &",
      "    i=0; while [ \"$i\" -lt 30 ] && [ ! -S /tmp/.X11-unix/X1 ]; do sleep 0.1; i=$((i+1)); done",
      "  fi",
      "  if command -v fluxbox >/dev/null 2>&1 && ! pgrep -x fluxbox >/dev/null 2>&1; then",
      "    DISPLAY=:1 nohup fluxbox </dev/null >/tmp/fluxbox.log 2>&1 &",
      "  elif command -v openbox >/dev/null 2>&1 && ! pgrep -x openbox >/dev/null 2>&1; then",
      "    DISPLAY=:1 nohup openbox </dev/null >/tmp/openbox.log 2>&1 &",
      "  elif command -v xfwm4 >/dev/null 2>&1 && ! pgrep -x xfwm4 >/dev/null 2>&1; then",
      "    DISPLAY=:1 nohup xfwm4 </dev/null >/tmp/xfwm4.log 2>&1 &",
      "  fi",
      "  if ! is_port_open 5901; then",
      "    DISPLAY=:1 nohup x11vnc -display :1 -nopw -forever -shared -rfbport 5901 -localhost </dev/null >/tmp/x11vnc.log 2>&1 &",
      "    i=0; while [ \"$i\" -lt 30 ] && ! is_port_open 5901; do sleep 0.1; i=$((i+1)); done",
      "  fi",
      "  nohup websockify --web=\"$NOVNC_DIR\" 6080 127.0.0.1:5901 </dev/null >/tmp/novnc.log 2>&1 &",
      "  i=0; while [ \"$i\" -lt 50 ]; do if is_port_open 6080; then exit 0; fi; sleep 0.1; i=$((i+1)); done",
      "  exit 1",
      "fi",
      "exit 42",
    ].join("\n");

    const startRes = await this.runCmd("docker", ["exec", trimmed, "sh", "-lc", startScript], 15_000);
    if (!startRes.ok) {
      const installScript = [
        "if ! command -v apt-get >/dev/null 2>&1; then exit 43; fi",
        "export DEBIAN_FRONTEND=noninteractive",
        "apt-get update -qq",
        "apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify fluxbox xterm x11-xserver-utils fonts-dejavu-core",
        "mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix",
        "rm -rf /var/lib/apt/lists/*",
      ].join(" && ");

      const installRes = await this.runCmd(
        "docker",
        ["exec", "-u", "0", trimmed, "sh", "-lc", installScript],
        240_000
      );
      if (!installRes.ok) {
        return {
          ok: false,
          error:
            "Desktop environment (Xvfb / x11vnc / noVNC) is not installed in this container image and automatic installation failed.",
        };
      }

      const retryRes = await this.runCmd("docker", ["exec", trimmed, "sh", "-lc", startScript], 15_000);
      if (!retryRes.ok) {
        return {
          ok: false,
          error: "Desktop environment was installed, but noVNC failed to start inside the container.",
        };
      }
    }

    return {
      ok: true,
      url: `http://127.0.0.1:${hostPort}/vnc.html?autoconnect=true&resize=scale`,
    };
  }

  async getMetrics(target?: LocalAgentTarget | null): Promise<LocalResourceMetrics> {
    if (target?.kind === "docker") {
      const containerName = (target.containerName || "").trim();
      if (!isManagedContainerName(containerName)) {
        return {
          ok: false,
          cpuPercent: 0,
          cpuCount: 0,
          memoryUsedBytes: 0,
          memoryTotalBytes: 0,
          memoryPercent: 0,
          diskUsedBytes: 0,
          diskTotalBytes: 0,
          diskPercent: 0,
          source: "docker",
          error: "Invalid or unmanaged Docker container name.",
        };
      }

      const [statsRes, diskRes] = await Promise.all([
        this.runCmd(
          "docker",
          ["stats", "--no-stream", "--format", "{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}", containerName],
          6000,
        ),
        this.runCmd(
          "docker",
          [
            "exec",
            containerName,
            "sh",
            "-lc",
            "df -Pk /workspace 2>/dev/null || df -Pk /; echo '---NR_SPLIT---'; nproc 2>/dev/null || echo 1",
          ],
          5000,
        ),
      ]);

      if (!statsRes.ok || !statsRes.stdout.trim()) {
        return {
          ok: false,
          cpuPercent: 0,
          cpuCount: 0,
          memoryUsedBytes: 0,
          memoryTotalBytes: 0,
          memoryPercent: 0,
          diskUsedBytes: 0,
          diskTotalBytes: 0,
          diskPercent: 0,
          source: "docker",
          error: statsRes.stderr || "Container is not running.",
        };
      }

      const firstLine = statsRes.stdout.split(/\r?\n/)[0] || "";
      const [cpuRaw = "", memUsageRaw = "", memPercRaw = ""] = firstLine.split("\t");
      const [usedStr = "", totalStr = ""] = memUsageRaw.split("/");
      const memoryUsedBytes = parseDockerByteSize(usedStr);
      const memoryTotalBytes = parseDockerByteSize(totalStr);

      // On stopped containers `docker stats --no-stream` can exit 0 with `0B / 0B`.
      if (memoryTotalBytes === 0 && !diskRes.ok) {
        return {
          ok: false,
          cpuPercent: 0,
          cpuCount: 0,
          memoryUsedBytes: 0,
          memoryTotalBytes: 0,
          memoryPercent: 0,
          diskUsedBytes: 0,
          diskTotalBytes: 0,
          diskPercent: 0,
          source: "docker",
          error: "Container is not running.",
        };
      }

      const parsedMemPerc = Number(memPercRaw.replace("%", "").trim());
      const memoryPercent = Number.isFinite(parsedMemPerc) && parsedMemPerc > 0
        ? Math.min(100, Math.max(0, parsedMemPerc))
        : memoryTotalBytes > 0
          ? Math.min(100, Math.max(0, (memoryUsedBytes / memoryTotalBytes) * 100))
          : 0;

      let diskUsedBytes = 0;
      let diskTotalBytes = 0;
      let diskPercent = 0;
      let cpuCount = os.cpus().length || 1;

      if (diskRes.ok && diskRes.stdout) {
        const [dfPart = "", nprocPart = ""] = diskRes.stdout.split("---NR_SPLIT---");
        const dfLines = dfPart
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (let i = dfLines.length - 1; i >= 0; i--) {
          const cols = dfLines[i].split(/\s+/);
          if (cols.length >= 5 && /^\d+$/.test(cols[1]) && /^\d+$/.test(cols[2])) {
            const blocksKb = Number(cols[1]);
            const usedKb = Number(cols[2]);
            diskTotalBytes = blocksKb * 1024;
            diskUsedBytes = usedKb * 1024;
            diskPercent = blocksKb > 0 ? Math.min(100, Math.max(0, (usedKb / blocksKb) * 100)) : 0;
            break;
          }
        }
        const parsedCores = Number(nprocPart.trim().split(/\r?\n/)[0]);
        if (Number.isFinite(parsedCores) && parsedCores >= 1) {
          cpuCount = Math.floor(parsedCores);
        }
      }

      // `docker stats` reports CPU% summed across cores; normalize to 0..100%.
      const parsedCpu = Number(cpuRaw.replace("%", "").trim());
      const cpuPercent = Number.isFinite(parsedCpu)
        ? Math.min(100, Math.max(0, parsedCpu / Math.max(1, cpuCount)))
        : 0;

      return {
        ok: true,
        cpuPercent,
        cpuCount,
        memoryUsedBytes,
        memoryTotalBytes,
        memoryPercent,
        diskUsedBytes,
        diskTotalBytes,
        diskPercent,
        source: "docker",
      };
    }

    // Host ("This Computer") metrics
    if (!this.lastHostCpuSample) {
      const initial = readHostCpuTotals();
      this.lastHostCpuSample = { idle: initial.idle, total: initial.total };
      await this.sleep(120);
    }
    const current = readHostCpuTotals();
    const totalDelta = current.total - this.lastHostCpuSample.total;
    const idleDelta = current.idle - this.lastHostCpuSample.idle;
    this.lastHostCpuSample = { idle: current.idle, total: current.total };
    const cpuPercent =
      totalDelta > 0
        ? Math.min(100, Math.max(0, ((totalDelta - idleDelta) / totalDelta) * 100))
        : 0;

    const memoryTotalBytes = os.totalmem();
    let availableRaw = readHostAvailableMemoryBytes();
    if (process.platform === "darwin") {
      const vmStatRes = await this.runCmd("vm_stat", [], 1500);
      if (vmStatRes.ok && vmStatRes.stdout) {
        const pageSizeMatch = /page size of\s+(\d+)\s+bytes/i.exec(vmStatRes.stdout);
        const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096;
        const readPages = (label: string) => {
          const m = new RegExp(`^${label}:\\s+(\\d+)\\.`, "m").exec(vmStatRes.stdout);
          return m ? Number(m[1]) : 0;
        };
        const availPages =
          readPages("Pages free") + readPages("Pages inactive") + readPages("Pages speculative");
        if (availPages > 0 && Number.isFinite(pageSize) && pageSize > 0) {
          availableRaw = availPages * pageSize;
        }
      }
    }
    const availableBytes = Math.min(memoryTotalBytes, Math.max(0, availableRaw));
    const memoryUsedBytes = Math.max(0, memoryTotalBytes - availableBytes);
    const memoryPercent =
      memoryTotalBytes > 0
        ? Math.min(100, Math.max(0, (memoryUsedBytes / memoryTotalBytes) * 100))
        : 0;

    let diskUsedBytes = 0;
    let diskTotalBytes = 0;
    let diskPercent = 0;
    try {
      const preferred =
        target?.folderPath && fs.existsSync(target.folderPath)
          ? target.folderPath
          : os.homedir();
      const rootFallback = path.parse(os.homedir()).root || "/";
      const probePath = fs.existsSync(preferred) ? preferred : rootFallback;
      const st = fs.statfsSync(probePath);
      const bsize = Number(st.bsize);
      const blocks = Number(st.blocks);
      const bfree = Number(st.bfree);
      diskTotalBytes = Math.max(0, blocks * bsize);
      diskUsedBytes = Math.max(0, (blocks - bfree) * bsize);
      diskPercent =
        diskTotalBytes > 0
          ? Math.min(100, Math.max(0, (diskUsedBytes / diskTotalBytes) * 100))
          : 0;
    } catch {
      diskUsedBytes = 0;
      diskTotalBytes = 0;
      diskPercent = 0;
    }

    return {
      ok: true,
      cpuPercent,
      cpuCount: current.count,
      memoryUsedBytes,
      memoryTotalBytes,
      memoryPercent,
      diskUsedBytes,
      diskTotalBytes,
      diskPercent,
      source: "host",
    };
  }

  private getOrCreateLocalSecretKey(): string {
    if (process.env.NR_DESKTOP_SECRET_KEY) return process.env.NR_DESKTOP_SECRET_KEY;
    try {
      const secretDir = path.join(os.homedir(), ".neuronrunner");
      const secretFile = path.join(secretDir, "local-stack-secret.key");
      if (fs.existsSync(secretFile)) {
        const existing = fs.readFileSync(secretFile, "utf8").trim();
        if (existing.length >= 32) return existing;
      }
      fs.mkdirSync(secretDir, { recursive: true, mode: 0o700 });
      const generated = crypto.randomBytes(36).toString("base64url");
      fs.writeFileSync(secretFile, `${generated}\n`, { mode: 0o600 });
      return generated;
    } catch {
      return crypto.randomBytes(36).toString("base64url");
    }
  }

  async start(): Promise<LocalRuntimeStatus> {
    let current = await this.getStatus();
    if (!current.dockerAvailable) {
      if (current.dockerCliInstalled) {
        const daemonRes = await this.installer.startDockerDaemon();
        current = await this.getStatus();
        if (!current.dockerAvailable) {
          return {
            ...current,
            stackStatus: "error",
            error: daemonRes.error || current.error || "Docker Engine is not running.",
          };
        }
      } else {
        return current;
      }
    }
    if (!current.composeAvailable || !this.composeFilePath) {
      return {
        ...current,
        stackStatus: "error",
        error: "Docker Compose or bundled docker-compose.yml was not found.",
      };
    }

    const secretKey = this.getOrCreateLocalSecretKey();
    const res = await this.runCmd(
      "docker",
      [
        "compose",
        "-p",
        "neuronrunner-desktop",
        "-f",
        this.composeFilePath,
        "up",
        "-d",
        "postgres",
        "redis",
        "docker-proxy",
        "backend",
      ],
      300_000,
      { NR_DESKTOP_SECRET_KEY: secretKey }
    );

    const updated = await this.getStatus();
    if (!res.ok) {
      return {
        ...updated,
        stackStatus: "error",
        error: res.stderr || res.stdout || "Failed to start local Docker runtime stack.",
      };
    }
    return updated;
  }

  async stop(): Promise<LocalRuntimeStatus> {
    const current = await this.getStatus();
    if (!current.dockerAvailable || !current.composeAvailable || !this.composeFilePath) {
      return current;
    }

    const res = await this.runCmd(
      "docker",
      ["compose", "-p", "neuronrunner-desktop", "-f", this.composeFilePath, "stop"],
      30_000
    );
    const updated = await this.getStatus();
    if (!res.ok) {
      return {
        ...updated,
        stackStatus: "error",
        error: res.stderr || "Failed to stop local Docker runtime stack.",
      };
    }
    return updated;
  }
}
