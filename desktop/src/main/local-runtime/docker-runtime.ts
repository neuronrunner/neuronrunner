import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type {
  CreateLocalContainerInput,
  DockerInstallProgress,
  DockerInstallResult,
  LocalContainerActionResult,
  LocalContainerPortMapping,
  LocalDockerContainer,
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

export class LocalDockerRuntime {
  private readonly backendUrl: string;
  private readonly composeFilePath: string | null;
  private readonly runCmd: DockerCommandRunner;
  private readonly installer: DockerInstaller;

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

  private async fetchManagedContainersInternal(): Promise<LocalDockerContainer[]> {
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
        if (parsed) byName.set(parsed.containerName, parsed);
      }
    }

    if (sandboxPs.ok && sandboxPs.stdout) {
      for (const line of sandboxPs.stdout.split(/\r?\n/)) {
        const parsed = parseDockerPsLine(line, false);
        if (parsed && !byName.has(parsed.containerName)) {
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
