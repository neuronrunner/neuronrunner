import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import type {
  CreateLocalContainerInput,
  DockerInstallProgress,
  DockerInstallResult,
  LocalAgentTarget,
  LocalContainerActionResult,
  LocalContainerPortMapping,
  LocalDockerContainer,
  LocalGpuCapability,
  LocalGpuMode,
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

export const HOST_AGENT_CREDENTIAL_FILES = [
  ".claude/.credentials.json",
  ".claude/credentials.json",
  ".claude/.claude.json",
  ".codex/auth.json",
  ".codex/config.toml",
  ".config/antigravity/credential-user-scope",
  ".gemini/antigravity-cli/antigravity-oauth-token-unified",
  ".gemini/antigravity-cli/antigravity-oauth-token-unified-session",
  ".gemini/antigravity-cli/antigravity-oauth-token",
  ".gemini/antigravity-cli/settings.json",
  ".gemini/oauth_creds.json",
  ".local/share/opencode/auth.json",
] as const;

export const HOST_AGENT_CREDENTIAL_ENV_VARS = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
] as const;

export interface HostCredentialFileEntry {
  relPath: string;
  hostPath: string;
  mtimeSec: number;
}

export function getLocalDockerCredentialCacheDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".neuronrunner", "docker-credentials");
}

export function collectHostAgentCredentialFiles(
  homeDir: string = os.homedir(),
  fileExists: (p: string) => boolean = fs.existsSync
): HostCredentialFileEntry[] {
  const cacheDir = getLocalDockerCredentialCacheDir(homeDir);
  const entries: HostCredentialFileEntry[] = [];
  for (const relPath of HOST_AGENT_CREDENTIAL_FILES) {
    const candidates = [path.join(homeDir, relPath), path.join(cacheDir, relPath)];
    let bestPath: string | null = null;
    let bestMtime = -1;
    for (const candidate of candidates) {
      if (!fileExists(candidate)) continue;
      try {
        const lstat = fs.lstatSync(candidate);
        // Never follow symlinks inside the local credential cache directory
        if (candidate.startsWith(cacheDir) && lstat.isSymbolicLink()) continue;
        const stat = lstat.isSymbolicLink() ? fs.statSync(candidate) : lstat;
        if (stat.isFile() && stat.size > 0 && stat.mtimeMs >= bestMtime) {
          bestPath = candidate;
          bestMtime = stat.mtimeMs;
        }
      } catch {
        // Ignore unreadable or disappeared host files
      }
    }
    if (bestPath) {
      entries.push({
        relPath,
        hostPath: bestPath,
        mtimeSec: bestMtime > 0 ? Math.floor(bestMtime / 1000) : 0,
      });
    }
  }

  // Antigravity CLI versions differ on whether file-based OAuth fallback reads
  // `antigravity-oauth-token` or `antigravity-oauth-token-unified`. Mirror the
  // newest available file across both target paths inside the container so
  // headless Docker `agy` always picks up the OAuth token automatically.
  const AGY_TOKEN_LEGACY = ".gemini/antigravity-cli/antigravity-oauth-token";
  const AGY_TOKEN_UNIFIED = ".gemini/antigravity-cli/antigravity-oauth-token-unified";
  const legacyEntry = entries.find((e) => e.relPath === AGY_TOKEN_LEGACY);
  const unifiedEntry = entries.find((e) => e.relPath === AGY_TOKEN_UNIFIED);
  if (unifiedEntry && (!legacyEntry || unifiedEntry.mtimeSec > legacyEntry.mtimeSec)) {
    if (legacyEntry) {
      legacyEntry.hostPath = unifiedEntry.hostPath;
      legacyEntry.mtimeSec = unifiedEntry.mtimeSec;
    } else {
      entries.push({
        relPath: AGY_TOKEN_LEGACY,
        hostPath: unifiedEntry.hostPath,
        mtimeSec: unifiedEntry.mtimeSec,
      });
    }
  } else if (legacyEntry && (!unifiedEntry || legacyEntry.mtimeSec > unifiedEntry.mtimeSec)) {
    if (unifiedEntry) {
      unifiedEntry.hostPath = legacyEntry.hostPath;
      unifiedEntry.mtimeSec = legacyEntry.mtimeSec;
    } else {
      entries.push({
        relPath: AGY_TOKEN_UNIFIED,
        hostPath: legacyEntry.hostPath,
        mtimeSec: legacyEntry.mtimeSec,
      });
    }
  }

  return entries;
}

const SAFE_CONTAINER_HOME_RE = /^\/(?:root|home\/[A-Za-z0-9._-]+|workspace)$/;

export async function captureContainerAgentCredentials(
  containerName: string,
  options?: {
    homeDir?: string;
    commandRunner?: DockerCommandRunner;
  }
): Promise<{ captured: string[] }> {
  const trimmed = (containerName || "").trim();
  if (!isManagedContainerName(trimmed)) {
    return { captured: [] };
  }
  const runCmd = options?.commandRunner || defaultCommandRunner;
  const homeDir = options?.homeDir || os.homedir();
  const cacheDir = getLocalDockerCredentialCacheDir(homeDir);

  const probeLines = [
    'printf "HOME:%s\\n" "$HOME"',
    ...HOST_AGENT_CREDENTIAL_FILES.map(
      (relPath) =>
        `if [ -f "$HOME/${relPath}" ] && [ ! -L "$HOME/${relPath}" ] && [ -s "$HOME/${relPath}" ]; then printf "PRESENT:%s\\t%s\\n" ${shQuote(relPath)} "$(stat -c %Y "$HOME/${relPath}" 2>/dev/null || echo 0)"; fi`
    ),
  ].join("\n");

  const probeRes = await runCmd("docker", ["exec", trimmed, "sh", "-c", probeLines], 6000);
  if (!probeRes.ok) {
    return { captured: [] };
  }

  let containerHome = "";
  const present: Array<{ relPath: string; mtimeSec: number }> = [];
  for (const line of (probeRes.stdout || "").split(/\r?\n/)) {
    if (line.startsWith("HOME:")) {
      const candidateHome = line.slice(5).trim();
      if (SAFE_CONTAINER_HOME_RE.test(candidateHome)) {
        containerHome = candidateHome;
      }
    } else if (line.startsWith("PRESENT:")) {
      const [relPath, mtimeRaw] = line.slice(8).split("\t");
      if (relPath && (HOST_AGENT_CREDENTIAL_FILES as readonly string[]).includes(relPath.trim())) {
        present.push({ relPath: relPath.trim(), mtimeSec: Number(mtimeRaw || 0) || 0 });
      }
    }
  }

  if (!containerHome || present.length === 0) {
    return { captured: [] };
  }

  const captured: string[] = [];
  for (const item of present) {
    const destPath = path.join(cacheDir, item.relPath);
    // Skip copying if local cache already has an equally new or newer regular non-empty copy
    try {
      if (fs.existsSync(destPath)) {
        const st = fs.lstatSync(destPath);
        if (!st.isSymbolicLink() && st.isFile() && st.size > 0 && item.mtimeSec > 0 && Math.floor(st.mtimeMs / 1000) >= item.mtimeSec) {
          continue;
        }
      }
    } catch {
      // Proceed to copy
    }

    try {
      fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(cacheDir, 0o700);
      } catch {
        // ignore on Windows
      }
    } catch {
      continue;
    }

    const remotePath = path.posix.join(containerHome, item.relPath);
    const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const cpRes = await runCmd("docker", ["cp", `${trimmed}:${remotePath}`, tmpPath], 8000);
    if (cpRes.ok) {
      try {
        const st = fs.lstatSync(tmpPath);
        if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > 512 * 1024) {
          fs.rmSync(tmpPath, { force: true });
          continue;
        }
        try {
          fs.chmodSync(tmpPath, 0o600);
        } catch {
          // ignore on Windows
        }
        fs.renameSync(tmpPath, destPath);
        captured.push(item.relPath);
      } catch {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore
        }
      }
    } else {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
    }
  }

  return { captured };
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

export async function injectHostCredentialsIntoContainer(
  containerName: string,
  options?: {
    homeDir?: string;
    fileExists?: (p: string) => boolean;
    commandRunner?: DockerCommandRunner;
  }
): Promise<{ injected: string[] }> {
  const trimmed = (containerName || "").trim();
  if (!isManagedContainerName(trimmed)) {
    return { injected: [] };
  }
  const entries = collectHostAgentCredentialFiles(options?.homeDir, options?.fileExists);
  if (entries.length === 0) {
    return { injected: [] };
  }
  const runCmd = options?.commandRunner || defaultCommandRunner;

  // Query container's default user home, uid/gid, and which credential files are missing/empty or older than host.
  // Use non-login `sh -c` so user-writable ~/.profile cannot spoof META/MISSING lines.
  const probeLines = [
    'printf "META:%s\\t%s\\t%s\\n" "$HOME" "$(id -u)" "$(id -g)"',
    ...entries.map(
      (e) =>
        `if [ ! -L "$HOME/${e.relPath}" ]; then if [ ! -s "$HOME/${e.relPath}" ]; then printf "MISSING:%s\\n" ${shQuote(e.relPath)}; else _m=$(stat -c %Y "$HOME/${e.relPath}" 2>/dev/null || echo 0); if [ "${e.mtimeSec}" -gt 0 ] && [ "$_m" -gt 0 ] && [ "${e.mtimeSec}" -gt "$_m" ] 2>/dev/null; then printf "MISSING:%s\\n" ${shQuote(e.relPath)}; fi; fi; fi`
    ),
  ].join("\n");

  const probeRes = await runCmd("docker", ["exec", trimmed, "sh", "-c", probeLines], 6000);
  if (!probeRes.ok) {
    return { injected: [] };
  }

  let containerHome = "";
  let containerUid = "";
  let containerGid = "";
  const missingSet = new Set<string>();
  for (const line of (probeRes.stdout || "").split(/\r?\n/)) {
    if (line.startsWith("META:")) {
      const [home, uid, gid] = line.slice(5).split("\t");
      const h = (home || "").trim();
      const u = (uid || "").trim();
      const g = (gid || "").trim();
      if (SAFE_CONTAINER_HOME_RE.test(h)) containerHome = h;
      if (/^\d+$/.test(u)) containerUid = u;
      if (/^\d+$/.test(g)) containerGid = g;
    } else if (line.startsWith("MISSING:")) {
      missingSet.add(line.slice(8).trim());
    }
  }

  if (!containerHome || !containerUid || !containerGid || missingSet.size === 0) {
    return { injected: [] };
  }

  const toInject = entries.filter((e) => missingSet.has(e.relPath));
  if (toInject.length === 0) {
    return { injected: [] };
  }

  const parentDirs = Array.from(
    new Set(
      toInject
        .map((e) => path.posix.dirname(path.posix.join(containerHome, e.relPath)))
        .filter((d) => d && d !== containerHome)
    )
  );
  if (parentDirs.length > 0) {
    // Create parent dirs as the container's default user so intermediate directories
    // (such as ~/.config, ~/.local, ~/.local/share, ~/.gemini) are owned by that user, not root.
    const mkdirCmd = `mkdir -p ${parentDirs.map(shQuote).join(" ")} && chmod 700 ${parentDirs.map(shQuote).join(" ")}`;
    await runCmd("docker", ["exec", trimmed, "sh", "-c", mkdirCmd], 6000);
  }

  const injected: string[] = [];
  const injectedRemotePaths: string[] = [];
  for (const entry of toInject) {
    const remotePath = path.posix.join(containerHome, entry.relPath);
    const cpRes = await runCmd("docker", ["cp", "-L", entry.hostPath, `${trimmed}:${remotePath}`], 8000);
    if (cpRes.ok) {
      injected.push(entry.relPath);
      injectedRemotePaths.push(remotePath);
    }
  }

  if (injectedRemotePaths.length > 0) {
    // Verify each path is a non-symlink regular file before chmod/chown as root (-h never follows symlinks)
    const fixPermsCmd = injectedRemotePaths
      .map(
        (p) =>
          `if [ -f ${shQuote(p)} ] && [ ! -L ${shQuote(p)} ]; then chmod 600 ${shQuote(p)} && chown -h ${shQuote(`${containerUid}:${containerGid}`)} ${shQuote(p)}; fi`
      )
      .join(" && ");
    await runCmd("docker", ["exec", "-u", "0", trimmed, "sh", "-c", fixPermsCmd], 6000);
  }

  return { injected };
}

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

export function buildDockerPath(
  basePath = process.env.PATH || "",
  platform: NodeJS.Platform = process.platform,
  homeDir = os.homedir()
): string {
  const sep = platform === "win32" ? ";" : ":";
  const extra =
    platform === "win32"
      ? [
          path.join(process.env.ProgramFiles || "C:\\Program Files", "Docker", "Docker", "resources", "bin"),
          ...(process.env.LOCALAPPDATA
            ? [path.join(process.env.LOCALAPPDATA, "Docker", "resources", "bin")]
            : []),
        ]
      : platform === "darwin"
        ? [
            "/Applications/Docker.app/Contents/Resources/bin",
            path.join(homeDir, ".orbstack", "bin"),
            path.join(homeDir, ".rd", "bin"),
            "/opt/homebrew/bin",
            "/usr/local/bin",
          ]
        : ["/home/linuxbrew/.linuxbrew/bin", "/usr/local/bin", "/usr/bin", "/snap/bin", "/opt/docker-desktop/bin"];
  const parts = [...extra, ...basePath.split(sep).filter(Boolean)];
  const seen = new Set<string>();
  return parts
    .filter((p) => {
      if (seen.has(p)) return false;
      seen.add(p);
      return true;
    })
    .join(sep);
}

function defaultCommandRunner(
  cmd: string,
  args: string[],
  timeoutMs = 8000,
  extraEnv?: NodeJS.ProcessEnv
): Promise<CommandResult> {
  const mergedEnv: NodeJS.ProcessEnv = extraEnv ? { ...process.env, ...extraEnv } : { ...process.env };
  mergedEnv.PATH = buildDockerPath(mergedEnv.PATH || "");
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        env: mergedEnv,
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
    gpuRaw = "",
    gpuProviderRaw = "",
  ] = line.split("\t");

  if (!containerName) return null;

  const fallbackDisplay = containerName.startsWith(CONTAINER_PREFIX)
    ? containerName.slice(CONTAINER_PREFIX.length)
    : containerName;

  const cpuLimit = cpusRaw ? Number(cpusRaw) : undefined;
  const memoryGb = memRaw ? Number(memRaw) : undefined;
  const gpuEnabled = gpuRaw.trim().toLowerCase() === "true";
  const gpuProvider = gpuProviderRaw.trim() || undefined;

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
    gpuEnabled: gpuEnabled || undefined,
    gpuProvider: gpuEnabled ? gpuProvider : undefined,
    managed,
  };
}

export function buildDockerGpuArgs(
  capability: LocalGpuCapability,
  mode: LocalGpuMode,
  platform: NodeJS.Platform = process.platform
): { args: string[]; provider: LocalGpuCapability["provider"] | null } {
  if (mode === "off" || platform === "darwin") {
    return { args: [], provider: null };
  }
  if (capability.supported) {
    if (capability.provider === "nvidia") {
      return { args: ["--gpus", "all"], provider: "nvidia" };
    }
    if (capability.devices && capability.devices.length > 0) {
      const args: string[] = [];
      for (const dev of capability.devices) {
        args.push("--device", dev);
      }
      return { args, provider: capability.provider };
    }
  }
  if (mode === "on") {
    return { args: ["--gpus", "all"], provider: "nvidia" };
  }
  return { args: [], provider: null };
}

export function isGpuDockerRunError(stderr: string): boolean {
  if (!stderr) return false;
  return /could not select device driver|unknown or invalid runtime|device request|error gathering device information|libnvidia|nvidia-container|cdi\b|\/dev\/dri\b|\/dev\/kfd\b|capabilities:\s*\[\[gpu\]\]|failed to create task for container.*(?:nvidia|gpu|dri|kfd)/i.test(
    stderr
  );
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

const DOCKER_DESKTOP_TCP_BRIDGE_PY = [
  "import os, select, socket, sys",
  "s = socket.create_connection(('127.0.0.1', 6080), timeout=5)",
  "s.setblocking(False)",
  "in_fd = sys.stdin.fileno()",
  "out_fd = sys.stdout.fileno()",
  "in_open = True",
  "try:",
  "  while True:",
  "    rlist = [s] + ([in_fd] if in_open else [])",
  "    r, _, _ = select.select(rlist, [], [], 30)",
  "    if s in r:",
  "      data = s.recv(65536)",
  "      if not data: break",
  "      mv = memoryview(data)",
  "      while mv:",
  "        n = os.write(out_fd, mv)",
  "        mv = mv[n:]",
  "    if in_open and in_fd in r:",
  "      data = os.read(in_fd, 65536)",
  "      if not data:",
  "        in_open = False",
  "        try: s.shutdown(socket.SHUT_WR)",
  "        except OSError: pass",
  "      else:",
  "        s.setblocking(True)",
  "        s.sendall(data)",
  "        s.setblocking(False)",
  "finally:",
  "  try: s.close()",
  "  except OSError: pass",
].join("\n");

export class LocalDockerRuntime {
  private readonly backendUrl: string;
  private readonly composeFilePath: string | null;
  private readonly runCmd: DockerCommandRunner;
  private readonly installer: DockerInstaller;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly platform: NodeJS.Platform;
  private readonly fileExists: (filePath: string) => boolean;
  private readonly readDir: (dirPath: string) => string[];
  private lastHostCpuSample: { idle: number; total: number } | null = null;
  private desktopStartInFlight = new Map<
    string,
    Promise<{ ok: boolean; url?: string; error?: string }>
  >();
  private desktopProxies = new Map<
    string,
    { server: net.Server; port: number; sockets: Set<net.Socket> }
  >();
  private readonly coreRootDir: string | null;

  constructor(options?: {
    backendUrl?: string;
    coreRootDir?: string;
    commandRunner?: DockerCommandRunner;
    platform?: NodeJS.Platform;
    arch?: string;
    username?: string;
    isRoot?: boolean;
    sleep?: (ms: number) => Promise<void>;
    fileExists?: (filePath: string) => boolean;
    readDir?: (dirPath: string) => string[];
  }) {
    this.coreRootDir = options?.coreRootDir || null;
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
    this.platform = options?.platform || process.platform;
    this.fileExists = options?.fileExists ?? (options?.commandRunner ? () => false : fs.existsSync);
    this.readDir =
      options?.readDir ??
      (options?.commandRunner
        ? () => []
        : (dirPath: string) => {
            try {
              return fs.readdirSync(dirPath);
            } catch {
              return [];
            }
          });
    this.sleep = options?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.installer = new DockerInstaller({
      platform: this.platform,
      arch: options?.arch,
      username: options?.username,
      isRoot: options?.isRoot,
      commandRunner: this.runCmd,
      sleep: options?.sleep,
      fileExists: this.fileExists,
    });
  }

  async detectGpuCapability(): Promise<LocalGpuCapability> {
    if (this.platform === "darwin") {
      return {
        supported: false,
        provider: "none",
        label: "Unavailable on macOS Docker",
        reason:
          "Docker on macOS runs inside a Linux VM and cannot pass through Apple Metal GPUs. Use This Computer for local Metal GPU access.",
      };
    }

    const [runtimesRes, nvidiaSmiRes] = await Promise.all([
      this.runCmd("docker", ["info", "--format", "{{json .Runtimes}}"], 3000),
      this.runCmd("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"], 3000),
    ]);

    let hasNvidiaRuntime = false;
    if (runtimesRes.ok && runtimesRes.stdout) {
      try {
        const parsed = JSON.parse(runtimesRes.stdout);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          hasNvidiaRuntime = Object.keys(parsed).some((k) => k.toLowerCase() === "nvidia");
        }
      } catch {
        hasNvidiaRuntime = /\bnvidia\b/i.test(runtimesRes.stdout);
      }
    }

    const nvidiaModel =
      nvidiaSmiRes.ok && nvidiaSmiRes.stdout
        ? nvidiaSmiRes.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean) || ""
        : "";

    if (this.platform === "win32") {
      if (hasNvidiaRuntime || nvidiaModel) {
        return {
          supported: true,
          provider: "nvidia",
          label: nvidiaModel ? `NVIDIA GPU (${nvidiaModel})` : "NVIDIA GPU",
        };
      }
      return {
        supported: false,
        provider: "none",
        label: "No compatible GPU detected",
        reason: "No NVIDIA GPU was detected for Docker WSL2 GPU passthrough.",
      };
    }

    // Linux: NVIDIA container runtime -> missing NVIDIA toolkit warning -> AMD ROCm (/dev/kfd + /dev/dri) -> generic Linux DRM (/dev/dri)
    if (hasNvidiaRuntime || (nvidiaModel && this.fileExists("/usr/bin/nvidia-container-runtime"))) {
      return {
        supported: true,
        provider: "nvidia",
        label: nvidiaModel ? `NVIDIA GPU (${nvidiaModel})` : "NVIDIA GPU",
      };
    }

    if (nvidiaModel) {
      return {
        supported: false,
        provider: "nvidia",
        label: `NVIDIA GPU (${nvidiaModel})`,
        reason:
          "Install nvidia-container-toolkit and restart Docker to enable GPU passthrough into containers.",
      };
    }

    const hasDri = this.fileExists("/dev/dri");
    const hasKfd = this.fileExists("/dev/kfd");
    if (hasKfd && hasDri) {
      return {
        supported: true,
        provider: "amd",
        label: "AMD GPU (ROCm / DRI)",
        devices: ["/dev/kfd", "/dev/dri"],
      };
    }

    if (hasDri) {
      const entries = this.readDir("/dev/dri");
      if (entries.some((name) => /^(renderD|card)\d+$/.test(name))) {
        return {
          supported: true,
          provider: "dri",
          label: "Linux GPU (/dev/dri)",
          devices: ["/dev/dri"],
        };
      }
    }

    return {
      supported: false,
      provider: "none",
      label: "No GPU detected",
    };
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
      '{{.Label "neuronrunner.gpu"}}',
      '{{.Label "neuronrunner.gpu_provider"}}',
    ].join("\t");

    // Backend sandboxes are recreated on demand and are not desktop-managed machines.
    const desktopPs = await this.runCmd("docker", [
      "ps", "-a", "--filter", "label=neuronrunner.desktop=true", "--format", format,
    ], 8000);
    if (!desktopPs.ok) throw new Error(desktopPs.stderr || "Could not list Docker containers.");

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

    const [info, composeVer, ps, managedContainers, gpuCapability] = await Promise.all([
      this.runCmd("docker", ["info", "--format", "{{.OperatingSystem}}"], 6000),
      this.runCmd("docker", ["compose", "version"], 6000),
      this.runCmd(
        "docker",
        ["ps", "-a", "--filter", "name=neuronrunner", "--format", "{{.Names}}\t{{.Status}}\t{{.State}}"],
        6000
      ),
      this.fetchManagedContainersInternal().catch(() => undefined),
      this.detectGpuCapability(),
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
      managedContainers?.some((c) => c.state === "running");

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
      gpuCapability,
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

    try {
      return { ok: true, containers: await this.fetchManagedContainersInternal() };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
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
    const gpuMode: LocalGpuMode =
      input.gpuMode === "off" || input.gpuMode === "on" || input.gpuMode === "auto"
        ? input.gpuMode
        : "auto";

    const gpuCapability = gpuMode === "off" ? null : await this.detectGpuCapability();
    const gpuPlan = gpuCapability
      ? buildDockerGpuArgs(gpuCapability, gpuMode, this.platform)
      : { args: [], provider: null };

    const buildRunArgs = (withGpu: boolean): string[] => {
      const runArgs: string[] = [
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
        runArgs.push("--label", `neuronrunner.workspace_path=${resolvedWorkspacePath}`);
        runArgs.push("--mount", `type=bind,source=${resolvedWorkspacePath},target=/workspace`);
      }
      if (cpuLimit !== undefined) {
        runArgs.push("--label", `neuronrunner.cpus=${cpuLimit}`);
        runArgs.push("--cpus", String(cpuLimit));
      }
      if (memoryGb !== undefined) {
        runArgs.push("--label", `neuronrunner.memory_gb=${memoryGb}`);
        runArgs.push("--memory", `${memoryGb}g`);
      }
      if (withGpu && gpuPlan.args.length > 0 && gpuPlan.provider) {
        runArgs.push("--label", "neuronrunner.gpu=true");
        runArgs.push("--label", `neuronrunner.gpu_provider=${gpuPlan.provider}`);
        runArgs.push(...gpuPlan.args);
      }
      if (portsCheck.dockerArgs.length > 0) {
        runArgs.push(...portsCheck.dockerArgs);
      }
      // Publish container noVNC port 6080 on an ephemeral localhost port so the Desktop tab can connect
      const alreadyMaps6080 = (input.ports || []).some((p) => Number(p.containerPort) === 6080);
      if (!alreadyMaps6080) {
        runArgs.push("-p", "127.0.0.1:0:6080");
      }

      runArgs.push("-w", "/workspace", resolvedImage, "sleep", "infinity");
      return runArgs;
    };

    const attemptedGpu = gpuPlan.args.length > 0 && Boolean(gpuPlan.provider);
    let gpuEnabled = attemptedGpu;
    let gpuProvider: string | undefined = attemptedGpu ? gpuPlan.provider || undefined : undefined;
    let gpuWarning: string | undefined;

    let runRes = await this.runCmd("docker", buildRunArgs(attemptedGpu), 180_000);
    if (!runRes.ok && attemptedGpu && isGpuDockerRunError(runRes.stderr)) {
      const gpuErr = runRes.stderr.trim();
      await this.runCmd("docker", ["rm", "-f", containerName], 6000);
      runRes = await this.runCmd("docker", buildRunArgs(false), 180_000);
      if (runRes.ok) {
        gpuEnabled = false;
        gpuProvider = undefined;
        gpuWarning = `GPU passthrough unavailable (${gpuErr || "runtime error"}); container started in CPU-only mode.`;
      }
    }

    if (!runRes.ok) {
      return {
        ok: false,
        error: runRes.stderr || `Failed to create local Docker container "${containerName}".`,
      };
    }

    // Best-effort: inject existing host CLI credentials (Claude, Codex, Antigravity, OpenCode) into the new container.
    await injectHostCredentialsIntoContainer(containerName, {
      fileExists: this.fileExists,
      commandRunner: this.runCmd,
    }).catch(() => {});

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
        gpuEnabled: gpuEnabled || undefined,
        gpuProvider,
        managed: true,
      };

    return { ok: true, container: created, containers, gpuWarning };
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
    // Sync any newly added or refreshed host CLI credentials whenever an existing container starts.
    await injectHostCredentialsIntoContainer(containerName.trim(), {
      fileExists: this.fileExists,
      commandRunner: this.runCmd,
    }).catch(() => {});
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

    this.closeDesktopProxy(containerName.trim());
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

    const managed = await this.fetchManagedContainersInternal();
    const selected = managed.find(c => c.containerName === containerName.trim());
    if (!selected?.id) {
      return { ok: false, error: "Container is not managed by Desktop." };
    }
    this.closeDesktopProxy(containerName.trim());
    const res = await this.runCmd("docker", ["rm", "-f", selected.id], 30_000);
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
      this.closeDesktopProxy(oldName);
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

  closeDesktopProxy(containerName: string): void {
    const entry = this.desktopProxies.get(containerName);
    if (!entry) return;
    this.desktopProxies.delete(containerName);
    for (const sock of entry.sockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    entry.sockets.clear();
    try {
      entry.server.close();
    } catch {
      // ignore
    }
  }

  dispose(): void {
    for (const name of Array.from(this.desktopProxies.keys())) {
      this.closeDesktopProxy(name);
    }
  }

  private async ensureDesktopBridge(containerName: string): Promise<number> {
    const existing = this.desktopProxies.get(containerName);
    if (existing && existing.server.listening) {
      return existing.port;
    }

    const sockets = new Set<net.Socket>();
    const dockerEnv = { ...process.env, PATH: buildDockerPath(process.env.PATH || "") };

    const server = net.createServer((clientSocket) => {
      sockets.add(clientSocket);
      const child = spawn(
        "docker",
        ["exec", "-i", containerName, "python3", "-u", "-c", DOCKER_DESKTOP_TCP_BRIDGE_PY],
        { stdio: ["pipe", "pipe", "ignore"], env: dockerEnv }
      );

      const teardown = () => {
        sockets.delete(clientSocket);
        if (!clientSocket.destroyed) clientSocket.destroy();
        if (!child.killed) {
          try {
            child.kill("SIGTERM");
          } catch {
            // ignore
          }
        }
      };

      clientSocket.pipe(child.stdin);
      child.stdout.pipe(clientSocket);

      clientSocket.on("error", teardown);
      clientSocket.on("close", teardown);
      child.on("error", teardown);
      child.on("close", () => {
        sockets.delete(clientSocket);
        if (!clientSocket.destroyed) clientSocket.end();
      });
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          reject(new Error("Could not bind loopback desktop proxy port."));
          return;
        }
        resolve(addr.port);
      });
    });

    this.desktopProxies.set(containerName, { server, port, sockets });
    return port;
  }

  private resolveDesktopAsset(filename: string): string | null {
    const candidates = [
      this.coreRootDir ? path.join(this.coreRootDir, "desktop", "assets", filename) : null,
      typeof process.resourcesPath === "string"
        ? path.join(process.resourcesPath, "assets", filename)
        : null,
      path.resolve(__dirname, "..", "..", "assets", filename),
      path.resolve(process.cwd(), "assets", filename),
      path.resolve(process.cwd(), "desktop", "assets", filename),
    ].filter(Boolean) as string[];
    const found = candidates.find((p) => this.fileExists(p));
    if (!found) return null;
    if (!found.includes(".asar")) return found;
    try {
      const stageDir = path.join(os.homedir(), ".neuronrunner", "desktop-assets");
      fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(stageDir, 0o700);
      } catch {
        // ignore on Windows
      }
      const staged = path.join(stageDir, filename);
      const tmp = `${staged}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, fs.readFileSync(found), { mode: 0o644 });
      fs.renameSync(tmp, staged);
      return staged;
    } catch {
      return null;
    }
  }

  private async syncDesktopAssets(containerName: string): Promise<void> {
    const scriptPath = this.resolveDesktopAsset("sandbox-desktop.py");
    const wallpaperPath = this.resolveDesktopAsset("neuronrunner-wallpaper.jpg");
    if (scriptPath) {
      await this.runCmd(
        "docker",
        ["cp", scriptPath, `${containerName}:/usr/local/bin/neuronrunner-desktop.py`],
        8000
      );
      await this.runCmd(
        "docker",
        [
          "exec",
          "-u",
          "0",
          containerName,
          "sh",
          "-lc",
          [
            "chmod 755 /usr/local/bin/neuronrunner-desktop.py",
            "(if ! command -v pulseaudio >/dev/null 2>&1 || ! command -v parec >/dev/null 2>&1; then if command -v apt-get >/dev/null 2>&1; then export DEBIAN_FRONTEND=noninteractive && apt-get update -qq && apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils && rm -rf /var/lib/apt/lists/*; fi; fi || true)",
            "python3 /usr/local/bin/neuronrunner-desktop.py --prepare-system",
          ].join(" && "),
        ],
        120_000
      );
    }
    if (wallpaperPath) {
      await this.runCmd(
        "docker",
        ["cp", wallpaperPath, `${containerName}:/usr/share/backgrounds/neuronrunner.jpg`],
        8000
      );
    }
  }

  private async getDesktopUrlInternal(
    trimmed: string
  ): Promise<{ ok: boolean; url?: string; error?: string }> {
    const dockerCheck = await this.checkDockerVersion();
    if (!dockerCheck.ok) {
      return { ok: false, error: dockerCheck.error };
    }

    // Auto-start stopped container (matching Cloud VM auto-resume behavior)
    const inspectRes = await this.runCmd(
      "docker",
      ["inspect", "-f", "{{.State.Running}}", trimmed],
      6000
    );
    if (inspectRes.ok && inspectRes.stdout.trim().toLowerCase() === "false") {
      const startContainerRes = await this.runCmd("docker", ["start", trimmed], 30_000);
      if (!startContainerRes.ok) {
        return {
          ok: false,
          error: startContainerRes.stderr || `Failed to start container "${trimmed}".`,
        };
      }
    }

    await this.syncDesktopAssets(trimmed);

    // Ensure the full XFCE4 + Plank + NeuronRunner-Dark desktop (matching Cloud VMs) and noVNC are alive.
    const startScript = [
      "if [ -f /usr/local/bin/neuronrunner-desktop.py ] && command -v python3 >/dev/null 2>&1; then",
      "  python3 /usr/local/bin/neuronrunner-desktop.py --ensure",
      "  rc=$?",
      "  if [ $rc -eq 42 ]; then echo DESKTOP_STACK_MISSING >&2; fi",
      "  exit $rc",
      "fi",
      "if [ -x /usr/local/bin/start-desktop.sh ]; then",
      "  exec /usr/local/bin/start-desktop.sh",
      "fi",
      "echo DESKTOP_STACK_MISSING >&2",
      "exit 42",
    ].join("\n");

    const startRes = await this.runCmd("docker", ["exec", trimmed, "sh", "-lc", startScript], 25_000);
    if (!startRes.ok) {
      const missingDesktopStack =
        /DESKTOP_STACK_MISSING|exit 42|\b42\b|not installed|No such file/i.test(
          `${startRes.stderr || ""}\n${startRes.stdout || ""}`
        ) || !(startRes.stderr || "").trim();
      if (!missingDesktopStack) {
        return {
          ok: false,
          error:
            startRes.stderr?.trim() ||
            "Desktop environment is installed, but failed to start inside the container.",
        };
      }
      const desktopPackages = [
        "procps",
        "pulseaudio",
        "pulseaudio-utils",
        "dbus-x11",
        "tigervnc-standalone-server",
        "novnc",
        "websockify",
        "xfce4-session",
        "xfwm4",
        "xfdesktop4",
        "xfce4-panel",
        "xfce4-settings",
        "xfce4-terminal",
        "xfce4-notifyd",
        "thunar",
        "mousepad",
        "plank",
        "arc-theme",
        "papirus-icon-theme",
        "adwaita-icon-theme",
        "libglib2.0-bin",
        "librsvg2-common",
        "dconf-cli",
        "xdg-utils",
        "x11-xserver-utils",
        "x11-utils",
        "xdotool",
        "scrot",
        "xclip",
        "ffmpeg",
        "fonts-dejavu-core",
        "fonts-noto-core",
        "fonts-noto-mono",
      ].join(" ");
      const installScript = [
        "if ! command -v apt-get >/dev/null 2>&1; then exit 43; fi",
        "export DEBIAN_FRONTEND=noninteractive",
        "apt-get update -qq",
        `apt-get install -y --no-install-recommends ${desktopPackages}`,
        "(if [ \"$(dpkg --print-architecture)\" = \"amd64\" ]; then curl -fsSL -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && apt-get install -y --no-install-recommends /tmp/google-chrome.deb && rm -f /tmp/google-chrome.deb && ln -sf /usr/bin/google-chrome-stable /usr/local/bin/chrome && ln -sf /usr/bin/google-chrome-stable /usr/local/bin/chromium && ln -sf /usr/bin/google-chrome-stable /usr/local/bin/chromium-browser; else apt-get install -y --no-install-recommends chromium && ln -sf \"$(command -v chromium)\" /usr/local/bin/google-chrome && ln -sf \"$(command -v chromium)\" /usr/local/bin/chromium-browser; fi || true)",
        "mkdir -p /tmp/.X11-unix /usr/share/backgrounds /usr/share/pixmaps && chmod 1777 /tmp/.X11-unix",
        "if [ -f /usr/local/bin/neuronrunner-desktop.py ] && command -v python3 >/dev/null 2>&1; then chmod 755 /usr/local/bin/neuronrunner-desktop.py && python3 /usr/local/bin/neuronrunner-desktop.py --prepare-system; fi",
        "rm -rf /var/lib/apt/lists/*",
      ].join(" && ");

      const installRes = await this.runCmd(
        "docker",
        ["exec", "-u", "0", trimmed, "sh", "-lc", installScript],
        360_000
      );
      if (!installRes.ok) {
        return {
          ok: false,
          error:
            "Desktop environment (XFCE / TigerVNC / noVNC) is not installed in this container image and automatic installation failed.",
        };
      }

      // Copy wallpaper again in case /usr/share/backgrounds did not exist before apt-get
      await this.syncDesktopAssets(trimmed);

      const retryRes = await this.runCmd("docker", ["exec", trimmed, "sh", "-lc", startScript], 25_000);
      if (!retryRes.ok) {
        return {
          ok: false,
          error: "Desktop environment was installed, but noVNC failed to start inside the container.",
        };
      }
    }

    const portRes = await this.runCmd("docker", ["port", trimmed, "6080/tcp"], 6000);
    const firstLine = portRes.ok && portRes.stdout ? portRes.stdout.split(/\r?\n/)[0]?.trim() || "" : "";
    const portMatch = firstLine.match(/:(\d+)$/);
    if (portMatch) {
      return {
        ok: true,
        url: `http://127.0.0.1:${portMatch[1]}/vnc.html?autoconnect=true&resize=scale`,
      };
    }

    // Legacy container without published port 6080: transparently tunnel localhost -> container 127.0.0.1:6080 via docker exec
    try {
      const bridgePort = await this.ensureDesktopBridge(trimmed);
      return {
        ok: true,
        url: `http://127.0.0.1:${bridgePort}/vnc.html?autoconnect=true&resize=scale`,
      };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || "Could not start local desktop bridge for this Docker container.",
      };
    }
  }

  async resizeDesktop(
    containerName: string,
    width: number,
    height: number
  ): Promise<{ ok: boolean; width?: number; height?: number; error?: string }> {
    const trimmed = (containerName || "").trim();
    if (!isManagedContainerName(trimmed)) {
      return { ok: false, error: "Invalid or unmanaged Docker container name." };
    }
    const w = Math.round(Number(width) / 2) * 2;
    const h = Math.round(Number(height) / 2) * 2;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || w > 4096 || h < 200 || h > 2160) {
      return { ok: false, error: "Desktop resolution must be between 320x200 and 4096x2160." };
    }

    const mode = `${w}x${h}`;
    const pclk = ((w * h * 60) / 1_000_000).toFixed(2);
    const refitPy = [
      "import os, re, shutil, subprocess, sys, time",
      "old_w, old_h, new_w, new_h = map(int, sys.argv[1:5])",
      "if not (shutil.which('xprop') and shutil.which('xdotool')) or old_w <= 0 or old_h <= 0 or (old_w == new_w and old_h == new_h): sys.exit(0)",
      "SKIP = ('_NET_WM_WINDOW_TYPE_DOCK','_NET_WM_WINDOW_TYPE_DESKTOP','_NET_WM_WINDOW_TYPE_SPLASH','_NET_WM_WINDOW_TYPE_NOTIFICATION','_NET_WM_WINDOW_TYPE_TOOLTIP','_NET_WM_WINDOW_TYPE_MENU','_NET_WM_WINDOW_TYPE_POPUP_MENU','_NET_WM_WINDOW_TYPE_DROPDOWN_MENU')",
      "def workarea(sw, sh):",
      "  out = subprocess.run(['xprop', '-root', '_NET_WORKAREA'], capture_output=True, text=True, timeout=2).stdout",
      "  nums = [int(n) for n in re.findall(r'\\d+', out)]",
      "  if len(nums) >= 4 and nums[2] > 0 and nums[3] > 0:",
      "    wx = max(0, min(nums[0], max(0, sw - 200)))",
      "    wy = max(0, min(nums[1], max(0, sh - 150)))",
      "    return wx, wy, max(200, min(nums[2], sw - wx)), max(150, min(nums[3], sh - wy))",
      "  return 0, 0, sw, sh",
      "time.sleep(0.12)",
      "owx, owy, oww, owh = 0, 0, old_w, old_h",
      "nwx, nwy, nww, nwh = workarea(new_w, new_h)",
      "sx, sy = nww / max(1, oww), nwh / max(1, owh)",
      "wids = re.findall(r'0x[0-9a-fA-F]+', subprocess.run(['xprop', '-root', '_NET_CLIENT_LIST'], capture_output=True, text=True, timeout=2).stdout)",
      "for wid in wids:",
      "  try:",
      "    props = subprocess.run(['xprop', '-id', wid, '_NET_WM_WINDOW_TYPE', '_NET_WM_STATE', '_NET_FRAME_EXTENTS'], capture_output=True, text=True, timeout=2).stdout",
      "    if any(t in props for t in SKIP) or '_NET_WM_STATE_HIDDEN' in props: continue",
      "    maximized = '_NET_WM_STATE_MAXIMIZED_HORZ' in props and '_NET_WM_STATE_MAXIMIZED_VERT' in props",
      "    em = re.search(r'_NET_FRAME_EXTENTS\\(CARDINAL\\)\\s*=\\s*(\\d+),\\s*(\\d+),\\s*(\\d+),\\s*(\\d+)', props)",
      "    fl, fr, ft, fb = (int(em.group(i)) for i in range(1, 5)) if em else (0, 0, 0, 0)",
      "    max_w, max_h = max(160, nww - fl - fr), max(120, nwh - ft - fb)",
      "    geom = subprocess.run(['xdotool', 'getwindowgeometry', '--shell', wid], capture_output=True, text=True, timeout=2).stdout",
      "    vals = dict(re.findall(r'^([A-Z]+)=(-?\\d+)$', geom, re.M))",
      "    if not all(k in vals for k in ('X','Y','WIDTH','HEIGHT')): continue",
      "    wx, wy, ww, wh = int(vals['X']), int(vals['Y']), int(vals['WIDTH']), int(vals['HEIGHT'])",
      "    if ww <= 0 or wh <= 0: continue",
      "    if maximized:",
      "      nx, ny, nw, nh = nwx + fl, nwy + ft, max_w, max_h",
      "    else:",
      "      nw = max(min(ww, min(280, max_w)), min(max_w, int(round(ww * sx))))",
      "      nh = max(min(wh, min(180, max_h)), min(max_h, int(round(wh * sy))))",
      "      nx = max(nwx + fl, min(max(nwx + fl, nwx + nww - fr - nw), nwx + int(round((wx - owx) * sx))))",
      "      ny = max(nwy + ft, min(max(nwy + ft, nwy + nwh - fb - nh), nwy + int(round((wy - owy) * sy))))",
      "    if (nx, ny, nw, nh) != (wx, wy, ww, wh):",
      "      subprocess.run(['xdotool', 'windowmove', wid, str(nx), str(ny), 'windowsize', wid, str(nw), str(nh)], capture_output=True, timeout=2)",
      "  except Exception: pass",
    ].join("\n");
    const refitB64 = Buffer.from(refitPy, "utf8").toString("base64");
    const resizeScript = [
      "if [ -f /usr/local/bin/neuronrunner-desktop.py ] && command -v python3 >/dev/null 2>&1; then",
      `  exec python3 /usr/local/bin/neuronrunner-desktop.py --resize "${mode}"`,
      "fi",
      "export DISPLAY=:1",
      "if ! command -v xrandr >/dev/null 2>&1; then exit 44; fi",
      "Q=$(xrandr --query 2>/dev/null)",
      "OUT=$(printf '%s\\n' \"$Q\" | awk '/ connected/{print $1; exit}')",
      "if [ -z \"$OUT\" ]; then exit 44; fi",
      "OLD_SIZE=$(printf '%s\\n' \"$Q\" | sed -n 's/.*current \\([0-9]*\\) x \\([0-9]*\\).*/\\1 \\2/p' | head -n1)",
      "OLD_W=$(printf '%s' \"$OLD_SIZE\" | awk '{print $1}')",
      "OLD_H=$(printf '%s' \"$OLD_SIZE\" | awk '{print $2}')",
      `if ! printf '%s\\n' "$Q" | grep -q " ${mode} "; then`,
      `  xrandr --newmode "${mode}" ${pclk} ${w} ${w + 16} ${w + 32} ${w + 64} ${h} ${h + 4} ${h + 8} ${h + 16} >/dev/null 2>&1 || true`,
      `  xrandr --addmode "$OUT" "${mode}" >/dev/null 2>&1 || true`,
      "fi",
      `xrandr --output "$OUT" --mode "${mode}" || exit 1`,
      `if [ -n "$OLD_W" ] && [ -n "$OLD_H" ] && command -v python3 >/dev/null 2>&1 && command -v xdotool >/dev/null 2>&1; then`,
      `  python3 -c "import base64,sys; exec(base64.b64decode('${refitB64}').decode())" "$OLD_W" "$OLD_H" "${w}" "${h}" >/dev/null 2>&1 || true`,
      "fi",
    ].join("\n");

    const res = await this.runCmd("docker", ["exec", trimmed, "sh", "-lc", resizeScript], 10_000);
    if (!res.ok) {
      return {
        ok: false,
        error: res.stderr || "Dynamic desktop resize is not supported in this container.",
      };
    }
    return { ok: true, width: w, height: h };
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
