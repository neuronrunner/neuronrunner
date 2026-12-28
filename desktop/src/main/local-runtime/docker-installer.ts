import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  DockerInstallProgress,
  DockerInstallResult,
  DockerInstallState,
} from "../../shared/bridge-types";
import type { CommandResult, DockerCommandRunner } from "./docker-runtime";

export interface DockerSetupInspection {
  cliInstalled: boolean;
  daemonRunning: boolean;
  permissionDenied: boolean;
  version: string | null;
  state: DockerInstallState;
  installMethod: string;
  error?: string;
}

export interface DockerInstallerOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  username?: string;
  isRoot?: boolean;
  commandRunner: DockerCommandRunner;
  sleep?: (ms: number) => Promise<void>;
  fileExists?: (filePath: string) => boolean;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPermissionDeniedError(text: string): boolean {
  return /permission denied|got permission denied while trying to connect/i.test(text);
}

/**
 * Builds a POSIX-valid shell script to mount and install Docker Desktop on macOS.
 * Exported for unit testing (e.g. `sh -n` syntax validation).
 */
export function buildMacDmgInstallScript(tmpDmgPath: string, username: string): string {
  const safeUser = username.replace(/[^a-zA-Z0-9._-]/g, "");
  const safeDmg = tmpDmgPath.replace(/'/g, "'\\''");
  const installLine = safeUser
    ? `  /Volumes/Docker/Docker.app/Contents/MacOS/install --accept-license --user='${safeUser}'`
    : `  /Volumes/Docker/Docker.app/Contents/MacOS/install --accept-license`;
  return [
    "set -e",
    `hdiutil attach '${safeDmg}' -nobrowse -quiet`,
    "if [ -x /Volumes/Docker/Docker.app/Contents/MacOS/install ]; then",
    installLine,
    "else",
    "  cp -R /Volumes/Docker/Docker.app /Applications/",
    "fi",
    "hdiutil detach /Volumes/Docker -quiet || true",
  ].join("\n");
}

function combineOutput(res: CommandResult): string {
  return [res.stdout, res.stderr].filter(Boolean).join("\n").trim();
}

export class DockerInstaller {
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly username: string;
  private readonly isRoot: boolean;
  private readonly runCmd: DockerCommandRunner;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fileExists: (filePath: string) => boolean;
  private activeInstall: Promise<DockerInstallResult> | null = null;
  private activeInstallCliPresent = false;

  constructor(options: DockerInstallerOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.username =
      options.username ??
      (() => {
        try {
          return os.userInfo().username;
        } catch {
          return process.env.USER || "";
        }
      })();
    this.isRoot =
      options.isRoot ??
      (typeof process.getuid === "function" ? process.getuid() === 0 : false);
    this.runCmd = options.commandRunner;
    this.sleep = options.sleep ?? defaultSleep;
    this.fileExists = options.fileExists ?? (() => false);
  }

  private hasInstalledDockerOnDisk(): boolean {
    const candidates: string[] = [];
    if (this.platform === "darwin") {
      const home = os.homedir();
      candidates.push(
        "/Applications/Docker.app",
        "/Applications/OrbStack.app",
        "/Applications/Rancher Desktop.app",
        "/usr/local/bin/docker",
        "/opt/homebrew/bin/docker",
        path.join(home, ".orbstack", "bin", "docker"),
        path.join(home, ".rd", "bin", "docker")
      );
    } else if (this.platform === "win32") {
      const pf = process.env.ProgramFiles || "C:\\Program Files";
      candidates.push(
        path.join(pf, "Docker", "Docker", "Docker Desktop.exe"),
        path.join(pf, "Docker", "Docker", "resources", "bin", "docker.exe")
      );
      if (process.env.LOCALAPPDATA) {
        candidates.push(path.join(process.env.LOCALAPPDATA, "Docker", "Docker Desktop.exe"));
      }
    } else {
      candidates.push(
        "/usr/bin/docker",
        "/usr/local/bin/docker",
        "/snap/bin/docker",
        "/usr/bin/dockerd",
        "/opt/docker-desktop/bin/docker-desktop"
      );
    }
    return candidates.some((candidate) => {
      try {
        return this.fileExists(candidate);
      } catch {
        return false;
      }
    });
  }

  isInstalling(): boolean {
    return this.activeInstall !== null;
  }

  getInstallMethodLabel(): string {
    switch (this.platform) {
      case "darwin":
        return "Docker Desktop (Homebrew / Docker.dmg)";
      case "win32":
        return "Docker Desktop (winget / Official Installer)";
      default:
        return "Docker Engine (apt / dnf / get.docker.com)";
    }
  }

  async inspectSetup(): Promise<DockerSetupInspection> {
    if (this.activeInstall) {
      return {
        cliInstalled: this.activeInstallCliPresent,
        daemonRunning: false,
        permissionDenied: false,
        version: null,
        state: this.activeInstallCliPresent ? "daemon_stopped" : "installing",
        installMethod: this.getInstallMethodLabel(),
      };
    }
    return this.probeSetup();
  }

  private async probeSetup(): Promise<DockerSetupInspection> {
    const installMethod = this.getInstallMethodLabel();

    const serverVer = await this.runCmd("docker", ["version", "--format", "{{.Server.Version}}"], 6000);
    if (serverVer.ok && serverVer.stdout) {
      return {
        cliInstalled: true,
        daemonRunning: true,
        permissionDenied: false,
        version: serverVer.stdout.trim() || null,
        state: "ready",
        installMethod,
      };
    }

    const cliVer = await this.runCmd("docker", ["--version"], 4000);
    const cliInstalled = cliVer.ok || this.hasInstalledDockerOnDisk();
    const rawErr = (serverVer.stderr || serverVer.stdout || "").trim();

    if (!cliInstalled) {
      return {
        cliInstalled: false,
        daemonRunning: false,
        permissionDenied: false,
        version: null,
        state: "not_installed",
        installMethod,
        error: "Docker is not installed. Click Install Docker to set up Docker automatically.",
      };
    }

    if (isPermissionDeniedError(rawErr)) {
      return {
        cliInstalled: true,
        daemonRunning: false,
        permissionDenied: true,
        version: null,
        state: "permission_denied",
        installMethod,
        error:
          "Docker is installed, but your user lacks permission to access the Docker socket. Click Fix Permissions to add your user to the docker group.",
      };
    }

    return {
      cliInstalled: true,
      daemonRunning: false,
      permissionDenied: false,
      version: null,
      state: "daemon_stopped",
      installMethod,
      error: "Docker is installed, but the Docker daemon is not running. Click Start Docker to launch it.",
    };
  }

  private async waitForDaemon(
    emit: (p: DockerInstallProgress) => void,
    attempts = 15,
    intervalMs = 2000
  ): Promise<DockerSetupInspection> {
    let last = await this.probeSetup();
    for (let i = 0; i < attempts; i++) {
      if (last.daemonRunning || last.permissionDenied) {
        return last;
      }
      emit({
        stage: "starting",
        percent: Math.min(95, 78 + Math.round(((i + 1) / attempts) * 17)),
        message: "Waiting for Docker Engine to become ready…",
        done: false,
      });
      await this.sleep(intervalMs);
      last = await this.probeSetup();
    }
    return last;
  }

  async startDockerDaemon(
    onProgress?: (progress: DockerInstallProgress) => void
  ): Promise<DockerInstallResult> {
    if (this.activeInstall) {
      return this.activeInstall;
    }

    const emit = (p: DockerInstallProgress) => {
      try {
        onProgress?.(p);
      } catch {
        // ignore listener errors
      }
    };

    const run = async (): Promise<DockerInstallResult> => {
      emit({
        stage: "checking",
        percent: 10,
        message: "Checking Docker Engine status…",
        done: false,
      });

      const before = await this.probeSetup();
      this.activeInstallCliPresent = before.cliInstalled;
      if (before.daemonRunning) {
        const msg = "Docker Engine is already running.";
        emit({ stage: "done", percent: 100, message: msg, done: true, ok: true });
        return { ok: true, alreadyInstalled: true, message: msg };
      }

      if (!before.cliInstalled) {
        return this.executeInstall(emit, before);
      }

      return this.executeStartDaemon(emit, before);
    };

    this.activeInstallCliPresent = true;
    const promise = run().finally(() => {
      this.activeInstall = null;
      this.activeInstallCliPresent = false;
    });
    this.activeInstall = promise;
    return promise;
  }

  private async executeStartDaemon(
    emit: (p: DockerInstallProgress) => void,
    before: DockerSetupInspection
  ): Promise<DockerInstallResult> {
    emit({
      stage: "starting",
      percent: 40,
      message: before.permissionDenied
        ? "Granting Docker socket access and starting Docker Engine…"
        : "Starting Docker Engine…",
      done: false,
    });

    let startRes: CommandResult;
    if (this.platform === "linux") {
      // First try user-level services (Docker Desktop for Linux or rootless Docker) which need no root elevation
      if (!before.permissionDenied) {
        const userDesktop = await this.runCmd(
          "sh",
          [
            "-c",
            "systemctl --user start docker-desktop 2>/dev/null || systemctl --user start docker 2>/dev/null",
          ],
          15_000
        );
        if (userDesktop.ok) {
          startRes = userDesktop;
        } else {
          const safeUser = this.username.replace(/[^a-zA-Z0-9._-]/g, "");
          const startScript = [
            "export PATH=\"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/linuxbrew/.linuxbrew/bin:$PATH\"",
            "if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] && systemctl cat docker.service >/dev/null 2>&1; then",
            "  systemctl enable --now docker",
            "elif command -v service >/dev/null 2>&1 && [ -x /etc/init.d/docker ]; then",
            "  service docker start",
            "elif command -v dockerd >/dev/null 2>&1; then",
            "  if ! pgrep -x dockerd >/dev/null 2>&1; then",
            "    nohup dockerd >/tmp/nr-dockerd.log 2>&1 </dev/null &",
            "  fi",
            "  for _i in 1 2 3 4 5 6 7 8 9 10; do [ -S /var/run/docker.sock ] && break; sleep 0.5; done",
            "  if [ ! -S /var/run/docker.sock ]; then",
            "    tail -n 20 /tmp/nr-dockerd.log 2>/dev/null >&2 || echo 'dockerd failed to create /var/run/docker.sock' >&2",
            "    exit 1",
            "  fi",
            safeUser
              ? `  if command -v setfacl >/dev/null 2>&1; then setfacl -m "u:${safeUser}:rw" /var/run/docker.sock || true; else groupadd -f docker 2>/dev/null || true; usermod -aG docker "${safeUser}" 2>/dev/null || true; chown root:docker /var/run/docker.sock 2>/dev/null || true; chmod 660 /var/run/docker.sock 2>/dev/null || true; fi`
              : "  true",
            "else",
            "  echo 'Docker Engine service (docker.service / dockerd) is not installed.' >&2",
            "  exit 1",
            "fi",
          ].join("\n");
          startRes = await this.runLinuxPrivileged(
            startScript,
            60_000,
            "sudo systemctl enable --now docker"
          );
        }
      } else {
        const safeUser = this.username.replace(/[^a-zA-Z0-9._-]/g, "") || "$USER";
        startRes = await this.runLinuxPrivileged(
          this.buildLinuxConfigureScript(),
          60_000,
          `sudo usermod -aG docker ${safeUser} && sudo systemctl enable --now docker`
        );
      }
    } else if (this.platform === "darwin") {
      const orbCheck = await this.runCmd("test", ["-d", "/Applications/OrbStack.app"], 3000);
      const rancherCheck = orbCheck.ok
        ? { ok: false, stdout: "", stderr: "" }
        : await this.runCmd("test", ["-d", "/Applications/Rancher Desktop.app"], 3000);
      const appName = orbCheck.ok
        ? "OrbStack"
        : rancherCheck.ok
          ? "Rancher Desktop"
          : "Docker";
      startRes = await this.runCmd("open", ["-a", appName], 15_000);
    } else {
      startRes = await this.runCmd(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "$exe = Join-Path $env:ProgramFiles 'Docker\\Docker\\Docker Desktop.exe'; if (Test-Path $exe) { Start-Process $exe } else { exit 1 }",
        ],
        15_000
      );
    }

    const logs = combineOutput(startRes);
    if (!startRes.ok) {
      const err = logs || "Failed to start Docker Engine.";
      emit({ stage: "error", percent: 100, message: err, logs, done: true, ok: false, error: err });
      return { ok: false, message: err, logs, error: err };
    }

    if (before.permissionDenied && this.platform === "linux") {
      const afterPerm = await this.waitForDaemon(emit, 5, 1000);
      if (afterPerm.daemonRunning) {
        const msg = `Docker Engine ${afterPerm.version || ""} is running and ready.`.trim();
        emit({ stage: "done", percent: 100, message: msg, logs, done: true, ok: true });
        return { ok: true, message: msg, logs };
      }
      const msg =
        "Added your user to the docker group and started Docker. Log out and sign back in (or restart) to apply group membership.";
      emit({
        stage: "done",
        percent: 100,
        message: msg,
        logs,
        done: true,
        ok: true,
        requiresRelogin: true,
      });
      return { ok: true, requiresRelogin: true, message: msg, logs };
    }

    const after = await this.waitForDaemon(emit, 10, 1500);
    if (after.daemonRunning) {
      const msg = `Docker Engine ${after.version || ""} is running and ready.`.trim();
      emit({ stage: "done", percent: 100, message: msg, logs, done: true, ok: true });
      return { ok: true, message: msg, logs };
    }

    if (after.permissionDenied) {
      const msg =
        "Docker Engine started, but your session needs a re-login to apply docker group permissions.";
      emit({
        stage: "done",
        percent: 100,
        message: msg,
        logs,
        done: true,
        ok: true,
        requiresRelogin: true,
      });
      return { ok: true, requiresRelogin: true, message: msg, logs };
    }

    const pendingMsg =
      "Docker launch was requested. It may take a few more seconds to finish initializing — click Refresh shortly.";
    emit({ stage: "done", percent: 100, message: pendingMsg, logs, done: true, ok: true });
    return { ok: true, message: pendingMsg, logs };
  }

  async installDocker(
    onProgress?: (progress: DockerInstallProgress) => void
  ): Promise<DockerInstallResult> {
    if (this.activeInstall) {
      return this.activeInstall;
    }

    const emit = (p: DockerInstallProgress) => {
      try {
        onProgress?.(p);
      } catch {
        // ignore listener errors
      }
    };

    const run = async (): Promise<DockerInstallResult> => {
      emit({
        stage: "checking",
        percent: 5,
        message: "Checking existing Docker installation…",
        done: false,
      });

      const current = await this.probeSetup();
      this.activeInstallCliPresent = current.cliInstalled;
      if (current.daemonRunning) {
        const msg = `Docker Engine ${current.version || ""} is already installed and running.`.trim();
        emit({ stage: "done", percent: 100, message: msg, done: true, ok: true });
        return { ok: true, alreadyInstalled: true, message: msg };
      }

      if (current.cliInstalled && !current.daemonRunning) {
        if (current.permissionDenied && this.platform === "linux") {
          emit({
            stage: "configuring",
            percent: 50,
            message: "Adding your user to the docker group and starting Docker…",
            done: false,
          });
          const res = await this.runLinuxPrivileged(this.buildLinuxConfigureScript(), 60_000);
          const logs = combineOutput(res);
          if (!res.ok) {
            const err = logs || "Failed to configure Docker group permissions.";
            emit({ stage: "error", percent: 100, message: err, logs, done: true, ok: false, error: err });
            return { ok: false, message: err, logs, error: err };
          }
          const afterPerm = await this.waitForDaemon(emit, 5, 1000);
          if (afterPerm.daemonRunning) {
            const msg = `Docker Engine ${afterPerm.version || ""} is running and ready.`.trim();
            emit({ stage: "done", percent: 100, message: msg, logs, done: true, ok: true });
            return { ok: true, message: msg, logs };
          }
          const msg =
            "Docker permissions updated and service started. Log out and sign back in to apply the docker group.";
          emit({
            stage: "done",
            percent: 100,
            message: msg,
            logs,
            done: true,
            ok: true,
            requiresRelogin: true,
          });
          return { ok: true, requiresRelogin: true, message: msg, logs };
        }
        return this.executeStartDaemon(emit, current);
      }

      return this.executeInstall(emit, current);
    };

    this.activeInstallCliPresent = this.hasInstalledDockerOnDisk();
    const promise = run().finally(() => {
      this.activeInstall = null;
      this.activeInstallCliPresent = false;
    });
    this.activeInstall = promise;
    return promise;
  }

  private buildLinuxConfigureScript(): string {
    const safeUser = this.username.replace(/[^a-zA-Z0-9._-]/g, "");
    return [
      "set -e",
      "export PATH=\"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/linuxbrew/.linuxbrew/bin:$PATH\"",
      "command -v groupadd >/dev/null 2>&1 && groupadd -f docker || true",
      safeUser ? `id "${safeUser}" >/dev/null 2>&1 && usermod -aG docker "${safeUser}" || true` : "true",
      "if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] && systemctl cat docker.service >/dev/null 2>&1; then systemctl enable --now docker || true; elif command -v service >/dev/null 2>&1 && [ -x /etc/init.d/docker ]; then service docker start || true; elif command -v dockerd >/dev/null 2>&1 && ! pgrep -x dockerd >/dev/null 2>&1; then nohup dockerd >/tmp/nr-dockerd.log 2>&1 </dev/null & fi",
      safeUser
        ? `if command -v setfacl >/dev/null 2>&1; then for _i in 1 2 3 4 5; do [ -S /var/run/docker.sock ] && break; sleep 1; done; [ -S /var/run/docker.sock ] && setfacl -m "u:${safeUser}:rw" /var/run/docker.sock || true; fi`
        : "true",
    ].join("\n");
  }

  private buildLinuxInstallScript(): string {
    const configure = this.buildLinuxConfigureScript();
    return [
      "set -e",
      "if ! command -v docker >/dev/null 2>&1; then",
      "  if command -v apt-get >/dev/null 2>&1; then",
      "    export DEBIAN_FRONTEND=noninteractive",
      "    apt-get update -qq",
      "    apt-get install -y docker.io docker-compose-v2 || apt-get install -y docker.io",
      "  elif command -v dnf >/dev/null 2>&1; then",
      "    dnf install -y docker || dnf install -y moby-engine",
      "  elif command -v pacman >/dev/null 2>&1; then",
      "    pacman -Sy --noconfirm docker docker-compose",
      "  elif command -v curl >/dev/null 2>&1; then",
      "    curl -fsSL https://get.docker.com | sh",
      "  else",
      "    echo 'No supported package manager (apt-get, dnf, pacman) or curl found.' >&2",
      "    exit 1",
      "  fi",
      "fi",
      configure,
    ].join("\n");
  }

  private async runLinuxPrivileged(
    script: string,
    timeoutMs: number,
    manualCommand = "sudo apt install -y docker.io && sudo systemctl enable --now docker && sudo usermod -aG docker $USER"
  ): Promise<CommandResult> {
    if (this.isRoot) {
      return this.runCmd("sh", ["-c", script], timeoutMs);
    }
    // 1. Passwordless sudo (if configured) works even when AppImage/sandbox sets PR_SET_NO_NEW_PRIVS on pkexec
    const sudoCheck = await this.runCmd("sudo", ["-n", "true"], 3000);
    if (sudoCheck.ok) {
      return this.runCmd("sudo", ["-n", "sh", "-c", script], timeoutMs);
    }
    // 2. Graphical PolicyKit prompt (pkexec)
    const pkexecCheck = await this.runCmd("which", ["pkexec"], 3000);
    if (pkexecCheck.ok) {
      const pkRes = await this.runCmd("pkexec", ["sh", "-c", script], timeoutMs);
      if (pkRes.ok) {
        return pkRes;
      }
      const combined = combineOutput(pkRes);
      if (/pkexec must be setuid root|no_new_privs|effective uid is not 0/i.test(combined)) {
        return {
          ok: false,
          stdout: "",
          stderr: `Linux AppImage/sandbox blocks automatic admin prompts (pkexec). Run this in a terminal instead:\n${manualCommand}`,
        };
      }
      return pkRes;
    }
    return {
      ok: false,
      stdout: "",
      stderr: `Administrator authorization is unavailable in this environment. Run this in a terminal instead:\n${manualCommand}`,
    };
  }

  private async executeInstall(
    emit: (p: DockerInstallProgress) => void,
    current: DockerSetupInspection
  ): Promise<DockerInstallResult> {
    if (this.platform === "linux") {
      emit({
        stage: "installing",
        percent: 25,
        message: "Installing Docker Engine via system package manager (admin prompt may appear)…",
        done: false,
      });

      const installRes = await this.runLinuxPrivileged(this.buildLinuxInstallScript(), 300_000);
      const logs = combineOutput(installRes);

      if (!installRes.ok) {
        const err = logs || "Docker installation failed or was canceled.";
        emit({ stage: "error", percent: 100, message: err, logs, done: true, ok: false, error: err });
        return { ok: false, message: err, logs, error: err };
      }

      emit({
        stage: "starting",
        percent: 80,
        message: "Verifying Docker Engine service…",
        logs,
        done: false,
      });

      const after = await this.waitForDaemon(emit, 5, 1000);
      if (after.daemonRunning) {
        const msg = `Docker Engine ${after.version || ""} installed and running!`.trim();
        emit({ stage: "done", percent: 100, message: msg, logs, done: true, ok: true });
        return { ok: true, message: msg, logs };
      }

      if (after.permissionDenied) {
        const msg =
          "Docker Engine was installed and your user was added to the docker group. Log out and sign back in (or reboot) to start creating local containers.";
        emit({
          stage: "done",
          percent: 100,
          message: msg,
          logs,
          done: true,
          ok: true,
          requiresRelogin: true,
        });
        return {
          ok: true,
          requiresRelogin: true,
          message: msg,
          logs,
        };
      }

      if (after.cliInstalled) {
        const err =
          "Docker CLI was installed, but the Docker daemon is not running yet. Start the Docker service (e.g. 'sudo systemctl start docker') or click Start Docker.";
        emit({
          stage: "error",
          percent: 100,
          message: err,
          logs,
          done: true,
          ok: false,
          requiresRelogin: false,
          error: err,
        });
        return {
          ok: false,
          requiresRelogin: false,
          message: err,
          logs,
          error: err,
        };
      }

      const err = "Docker installer finished, but the docker CLI was not found on PATH.";
      emit({ stage: "error", percent: 100, message: err, logs, done: true, ok: false, error: err });
      return { ok: false, message: err, logs, error: err };
    }

    if (this.platform === "darwin") {
      const logsParts: string[] = [];

      if (!current.cliInstalled) {
        const brewCheck = await this.runCmd("which", ["brew"], 4000);
        if (brewCheck.ok) {
          emit({
            stage: "installing",
            percent: 30,
            message: "Installing Docker Desktop via Homebrew…",
            done: false,
          });
          const brewRes = await this.runCmd("brew", ["install", "--cask", "docker"], 300_000);
          logsParts.push(combineOutput(brewRes));
          if (!brewRes.ok) {
            const err = combineOutput(brewRes) || "Homebrew Docker Desktop installation failed.";
            emit({ stage: "error", percent: 100, message: err, logs: err, done: true, ok: false, error: err });
            return { ok: false, message: err, logs: err, error: err };
          }
        } else {
          const dmgArch = this.arch === "arm64" ? "arm64" : "amd64";
          const dmgUrl = `https://desktop.docker.com/mac/main/${dmgArch}/Docker.dmg`;
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "neuronrunner-docker-"));
          const tmpDmg = path.join(tmpDir, "Docker.dmg");

          try {
            emit({
              stage: "downloading",
              percent: 25,
              message: `Downloading official Docker Desktop (${dmgArch})…`,
              done: false,
            });

            const dlRes = await this.runCmd("curl", ["-fsSL", dmgUrl, "-o", tmpDmg], 300_000);
            logsParts.push(combineOutput(dlRes));
            if (!dlRes.ok) {
              const err = combineOutput(dlRes) || "Failed to download Docker.dmg.";
              emit({ stage: "error", percent: 100, message: err, logs: err, done: true, ok: false, error: err });
              return { ok: false, message: err, logs: err, error: err };
            }

            emit({
              stage: "installing",
              percent: 55,
              message: "Installing Docker.app (macOS admin prompt may appear)…",
              done: false,
            });

            const macInstallCmd = buildMacDmgInstallScript(tmpDmg, this.username);
            const escapedForAppleScript = macInstallCmd
              .replace(/\\/g, "\\\\")
              .replace(/"/g, '\\"')
              .replace(/\n/g, "\\n");

            const installRes = await this.runCmd(
              "osascript",
              ["-e", `do shell script "${escapedForAppleScript}" with administrator privileges`],
              240_000
            );
            logsParts.push(combineOutput(installRes));
            if (!installRes.ok) {
              const err = combineOutput(installRes) || "Docker Desktop installation failed or was canceled.";
              emit({ stage: "error", percent: 100, message: err, logs: logsParts.join("\n"), done: true, ok: false, error: err });
              return { ok: false, message: err, logs: logsParts.join("\n"), error: err };
            }
          } finally {
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {
              // Ignore cleanup failures
            }
          }
        }
      }

      emit({
        stage: "starting",
        percent: 78,
        message: "Launching Docker Desktop…",
        done: false,
      });
      await this.runCmd("open", ["-a", "Docker"], 15_000);

      const after = await this.waitForDaemon(emit, 12, 2000);
      const logs = logsParts.filter(Boolean).join("\n").trim();
      const msg = after.daemonRunning
        ? `Docker Desktop ${after.version || ""} installed and running!`.trim()
        : "Docker Desktop was installed and launched. Complete any first-run prompt in Docker Desktop, then click Refresh.";
      emit({ stage: "done", percent: 100, message: msg, logs, done: true, ok: true });
      return { ok: true, message: msg, logs };
    }

    // Windows
    const logsParts: string[] = [];
    if (!current.cliInstalled) {
      const wingetCheck = await this.runCmd("where", ["winget.exe"], 4000);
      if (wingetCheck.ok) {
        emit({
          stage: "installing",
          percent: 30,
          message: "Installing Docker Desktop via winget…",
          done: false,
        });
        const wingetRes = await this.runCmd(
          "winget",
          [
            "install",
            "-e",
            "--id",
            "Docker.DockerDesktop",
            "--accept-package-agreements",
            "--accept-source-agreements",
            "--silent",
          ],
          360_000
        );
        logsParts.push(combineOutput(wingetRes));
        if (!wingetRes.ok) {
          const err = combineOutput(wingetRes) || "winget Docker Desktop installation failed.";
          emit({ stage: "error", percent: 100, message: err, logs: err, done: true, ok: false, error: err });
          return { ok: false, message: err, logs: err, error: err };
        }
      } else {
        const winArch = this.arch === "arm64" ? "arm64" : "amd64";
        emit({
          stage: "downloading",
          percent: 25,
          message: `Downloading and installing official Docker Desktop Installer (${winArch})…`,
          done: false,
        });
        const psScript = [
          "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12;",
          "$tmpDir = Join-Path $env:TEMP ('nr-docker-' + [System.IO.Path]::GetRandomFileName());",
          "New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null;",
          "$out = Join-Path $tmpDir 'DockerDesktopInstaller.exe';",
          `try { Invoke-WebRequest -Uri 'https://desktop.docker.com/win/main/${winArch}/Docker%20Desktop%20Installer.exe' -OutFile $out;`,
          "$proc = Start-Process -FilePath $out -ArgumentList 'install','--quiet','--accept-license' -Wait -PassThru;",
          "exit $proc.ExitCode }",
          "finally { Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }",
        ].join(" ");

        const psRes = await this.runCmd(
          "powershell.exe",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript],
          360_000
        );
        logsParts.push(combineOutput(psRes));
        if (!psRes.ok) {
          const err = combineOutput(psRes) || "Docker Desktop Installer failed.";
          emit({ stage: "error", percent: 100, message: err, logs: err, done: true, ok: false, error: err });
          return { ok: false, message: err, logs: err, error: err };
        }
      }
    }

    emit({
      stage: "starting",
      percent: 78,
      message: "Launching Docker Desktop…",
      done: false,
    });
    await this.runCmd(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "$exe = Join-Path $env:ProgramFiles 'Docker\\Docker\\Docker Desktop.exe'; if (Test-Path $exe) { Start-Process $exe }",
      ],
      15_000
    );

    const after = await this.waitForDaemon(emit, 12, 2000);
    const logs = logsParts.filter(Boolean).join("\n").trim();
    const msg = after.daemonRunning
      ? `Docker Desktop ${after.version || ""} installed and running!`.trim()
      : "Docker Desktop was installed. If Windows prompts for WSL2/restart, finish that step and click Refresh.";
    emit({ stage: "done", percent: 100, message: msg, logs, done: true, ok: true });
    return { ok: true, message: msg, logs };
  }
}
