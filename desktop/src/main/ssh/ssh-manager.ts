import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import type {
  DetectedIDE,
  SSHConfigHostCandidate,
  SSHConnectionTestResult,
  SSHExecResult,
  SSHServerProfile,
} from "../../shared/bridge-types";

export const HOST_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
export const USER_REGEX = /^[a-zA-Z0-9_][a-zA-Z0-9._-]*$/;

function isSafePathArgument(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("-")) return false;
  if (/[\0\r\n]/.test(trimmed)) return false;
  return true;
}

export function parseSSHConfigText(content: string): SSHConfigHostCandidate[] {
  const candidates: SSHConfigHostCandidate[] = [];
  let current: Partial<SSHConfigHostCandidate> | null = null;

  const flush = () => {
    if (!current || !current.alias) return;
    if (current.alias.includes("*") || current.alias.includes("?")) return;
    candidates.push({
      alias: current.alias,
      host: current.host || current.alias,
      port: current.port || 22,
      username: current.username || os.userInfo().username || "root",
      identityFile: current.identityFile,
    });
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = line.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim().replace(/^["']|["']$/g, "");

    if (key === "host") {
      flush();
      const firstAlias = val.split(/\s+/)[0];
      current = { alias: firstAlias };
      continue;
    }
    if (!current) continue;
    if (key === "hostname") current.host = val;
    else if (key === "user") current.username = val;
    else if (key === "port") {
      const parsedPort = Number.parseInt(val, 10);
      if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
        current.port = parsedPort;
      }
    } else if (key === "identityfile") {
      current.identityFile = val.replace(/^~(?=\/|$)/, os.homedir());
    }
  }
  flush();
  return candidates;
}

export class SSHManager {
  private readonly storePath: string;
  private readonly keysDir: string;
  private readonly generatedKeyPath: string;
  private readonly knownHostsPath: string;
  private servers: SSHServerProfile[];

  constructor(userDataDir: string) {
    this.storePath = path.join(userDataDir, "ssh-servers.json");
    this.keysDir = path.join(userDataDir, "ssh-keys");
    this.generatedKeyPath = path.join(this.keysDir, "neuronrunner_ed25519");
    this.knownHostsPath = path.join(this.keysDir, "known_hosts");
    this.servers = this.load();
  }

  private load(): SSHServerProfile[] {
    if (!fs.existsSync(this.storePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
      return Array.isArray(parsed) ? (parsed as SSHServerProfile[]) : [];
    } catch {
      return [];
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    fs.writeFileSync(this.storePath, JSON.stringify(this.servers, null, 2), { mode: 0o600 });
  }

  list(): SSHServerProfile[] {
    return this.servers.map((s) => ({ ...s }));
  }

  getById(id: string): SSHServerProfile | undefined {
    const found = this.servers.find((s) => s.id === id);
    return found ? { ...found } : undefined;
  }

  upsert(input: Omit<SSHServerProfile, "id" | "createdAt"> & { id?: string }): SSHServerProfile {
    const name = input.name.trim();
    const host = input.host.trim();
    const username = input.username.trim();
    const port = Number(input.port) || 22;

    if (!name) throw new Error("Server name is required.");
    if (!host || !HOST_REGEX.test(host)) throw new Error("Invalid SSH hostname or IP address.");
    if (!username || !USER_REGEX.test(username)) throw new Error("Invalid SSH username.");
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port must be between 1 and 65535.");

    const remoteWorkdir = input.remoteWorkdir?.trim() || "/workspace";
    if (!isSafePathArgument(remoteWorkdir)) {
      throw new Error("Invalid remote working directory path.");
    }

    const normalized: Omit<SSHServerProfile, "id" | "createdAt"> = {
      name: name.slice(0, 80),
      host,
      port,
      username,
      authMethod: input.authMethod || "generated-key",
      privateKeyPath: input.privateKeyPath?.trim() || undefined,
      remoteWorkdir,
      useDocker: Boolean(input.useDocker),
      dockerImage: input.dockerImage?.trim() || "ghcr.io/neuronrunner/sandbox:latest",
      knownHostFingerprint: input.knownHostFingerprint,
      lastTestedAt: input.lastTestedAt,
      lastStatus: input.lastStatus || "unknown",
      lastError: input.lastError,
    };

    if (input.id) {
      const idx = this.servers.findIndex((s) => s.id === input.id);
      if (idx !== -1) {
        const updated: SSHServerProfile = { ...this.servers[idx], ...normalized };
        this.servers[idx] = updated;
        this.save();
        return { ...updated };
      }
    }

    const created: SSHServerProfile = {
      id: input.id || `ssh_${crypto.randomBytes(6).toString("hex")}`,
      ...normalized,
      createdAt: new Date().toISOString(),
    };
    this.servers.push(created);
    this.save();
    return { ...created };
  }

  remove(id: string): void {
    this.servers = this.servers.filter((s) => s.id !== id);
    this.save();
  }

  ensureGeneratedKey(forceRegenerate = false): { publicKey: string; keyPath: string } {
    fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    const pubPath = `${this.generatedKeyPath}.pub`;

    if (forceRegenerate) {
      fs.rmSync(this.generatedKeyPath, { force: true });
      fs.rmSync(pubPath, { force: true });
    }

    if (!fs.existsSync(this.generatedKeyPath) || !fs.existsSync(pubPath)) {
      const res = spawnSync(
        "ssh-keygen",
        [
          "-t",
          "ed25519",
          "-N",
          "",
          "-C",
          "neuronrunner-desktop",
          "-f",
          this.generatedKeyPath,
        ],
        { encoding: "utf8" }
      );
      if (res.error || res.status !== 0) {
        throw new Error(res.stderr || res.error?.message || "Failed to generate Ed25519 SSH key.");
      }
      try {
        fs.chmodSync(this.generatedKeyPath, 0o600);
        fs.chmodSync(pubPath, 0o644);
      } catch {
        // Ignore on non-POSIX
      }
    }

    const publicKey = fs.readFileSync(pubPath, "utf8").trim();
    return { publicKey, keyPath: this.generatedKeyPath };
  }

  importConfigHosts(configPath?: string): SSHConfigHostCandidate[] {
    const resolvedPath = configPath || path.join(os.homedir(), ".ssh", "config");
    if (!fs.existsSync(resolvedPath)) return [];
    try {
      return parseSSHConfigText(fs.readFileSync(resolvedPath, "utf8"));
    } catch {
      return [];
    }
  }

  buildBaseSSHArgs(server: SSHServerProfile): string[] {
    fs.mkdirSync(this.keysDir, { recursive: true, mode: 0o700 });
    const args: string[] = [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      `UserKnownHostsFile=${this.knownHostsPath}`,
      "-p",
      String(server.port),
    ];

    if (server.authMethod === "generated-key") {
      this.ensureGeneratedKey(false);
      args.push("-i", this.generatedKeyPath, "-o", "IdentitiesOnly=yes");
    } else if (server.authMethod === "key-file" && server.privateKeyPath) {
      const expanded = server.privateKeyPath.replace(/^~(?=\/|$)/, os.homedir());
      args.push("-i", expanded, "-o", "IdentitiesOnly=yes");
    }

    return args;
  }

  async exec(serverId: string, remoteCommand: string, timeoutMs = 15000): Promise<SSHExecResult> {
    const server = this.servers.find((s) => s.id === serverId);
    if (!server) {
      return { ok: false, exitCode: 1, stdout: "", stderr: "SSH server not found." };
    }

    const args = [
      ...this.buildBaseSSHArgs(server),
      "--",
      `${server.username}@${server.host}`,
      remoteCommand,
    ];

    return new Promise<SSHExecResult>((resolve) => {
      const child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill("SIGTERM");
        resolve({
          ok: false,
          exitCode: 124,
          stdout,
          stderr: stderr || `SSH command timed out after ${timeoutMs}ms.`,
        });
      }, timeoutMs);

      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, exitCode: 1, stdout, stderr: err.message });
      });

      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const exitCode = code ?? 1;
        resolve({ ok: exitCode === 0, exitCode, stdout, stderr });
      });
    });
  }

  async testConnection(serverId: string): Promise<SSHConnectionTestResult> {
    const server = this.servers.find((s) => s.id === serverId);
    if (!server) {
      return { ok: false, latencyMs: 0, error: "SSH server not found." };
    }

    const start = Date.now();
    const probeCmd =
      "echo NR_HOST=$(hostname) && echo NR_OS=$(uname -sr) && (docker --version 2>/dev/null || echo NR_NO_DOCKER)";
    const res = await this.exec(serverId, probeCmd, 10000);
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      server.lastTestedAt = new Date().toISOString();
      server.lastStatus = "error";
      server.lastError = res.stderr.trim() || `SSH exited with code ${res.exitCode}`;
      this.save();
      return {
        ok: false,
        latencyMs,
        error: server.lastError,
      };
    }

    let hostname: string | undefined;
    let osInfo: string | undefined;
    let dockerAvailable = false;
    let dockerVersion: string | undefined;

    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.startsWith("NR_HOST=")) hostname = line.slice(8).trim();
      else if (line.startsWith("NR_OS=")) osInfo = line.slice(6).trim();
      else if (line.startsWith("Docker version")) {
        dockerAvailable = true;
        dockerVersion = line.trim();
      }
    }

    server.lastTestedAt = new Date().toISOString();
    server.lastStatus = "connected";
    server.lastError = undefined;
    this.save();

    return {
      ok: true,
      latencyMs,
      hostname,
      osInfo,
      dockerAvailable,
      dockerVersion,
    };
  }

  detectInstalledIDEs(): DetectedIDE[] {
    const candidates: DetectedIDE[] = [
      { id: "cursor", name: "Cursor", command: "cursor" },
      { id: "vscode", name: "VS Code", command: "code" },
      { id: "zed", name: "Zed", command: "zed" },
      { id: "agy", name: "Antigravity", command: "agy" },
    ];
    const checkCmd = process.platform === "win32" ? "where" : "which";
    return candidates.filter((ide) => {
      const res = spawnSync(checkCmd, [ide.command], { stdio: "ignore" });
      return res.status === 0;
    });
  }

  openInIde(
    ideId: string,
    target: { sshServerId?: string; localPath?: string }
  ): { ok: boolean; error?: string } {
    const ide = this.detectInstalledIDEs().find((item) => item.id === ideId);
    if (!ide) {
      return { ok: false, error: `IDE '${ideId}' is not installed on PATH.` };
    }

    if (target.sshServerId) {
      const server = this.servers.find((s) => s.id === target.sshServerId);
      if (!server) return { ok: false, error: "SSH server not found." };
      if (!HOST_REGEX.test(server.host) || !USER_REGEX.test(server.username)) {
        return { ok: false, error: "Invalid SSH server host or username." };
      }
      const workdir = server.remoteWorkdir?.trim() || "/workspace";
      if (!isSafePathArgument(workdir) || !workdir.startsWith("/")) {
        return { ok: false, error: "Invalid remote working directory path." };
      }
      const remoteTarget = `${server.username}@${server.host}`;
      const args =
        ide.id === "zed"
          ? [`ssh://${remoteTarget}:${server.port}${workdir}`]
          : ["--remote", `ssh-remote+${remoteTarget}`, "--", workdir];
      const child = spawn(ide.command, args, { detached: true, stdio: "ignore" });
      child.unref();
      return { ok: true };
    }

    if (target.localPath) {
      if (!isSafePathArgument(target.localPath)) {
        return { ok: false, error: "Invalid local path." };
      }
      const resolvedLocalPath = path.resolve(target.localPath.trim());
      const args = ide.id === "zed" ? [resolvedLocalPath] : ["--", resolvedLocalPath];
      const child = spawn(ide.command, args, { detached: true, stdio: "ignore" });
      child.unref();
      return { ok: true };
    }

    return { ok: false, error: "No target path or SSH server specified." };
  }
}
