import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LocalTerminalEvent } from "../../shared/bridge-types";
import { resolveSafeLocalPath } from "./local-fs";
import { buildDockerPath, isManagedContainerName } from "../local-runtime/docker-runtime";

/**
 * Tiny Python stdlib PTY bridge for Linux/macOS so Electron gets a real
 * interactive PTY (colors, Ctrl+C, arrow keys, TIOCSWINSZ resize, vim, etc.)
 * with zero native module ABI rebuild requirements.
 *
 * Stdin receives newline-delimited JSON commands:
 *   {"t":"i","d":"<utf8 input>"}
 *   {"t":"r","c":120,"r":40}
 * Stdout streams raw PTY bytes directly back to the parent process.
 */
const PYTHON_PTY_BRIDGE = `
import fcntl, json, os, pty, select, signal, struct, sys, termios

cols = int(sys.argv[1])
rows = int(sys.argv[2])
cmd = sys.argv[3:]

pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.environ["COLORTERM"] = "truecolor"
    os.execvp(cmd[0], cmd)

def set_size(c, r):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(2, r), max(10, c), 0, 0))
    except OSError:
        pass

set_size(cols, rows)

stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
buf = b""

try:
    while True:
        rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.25)
        if master_fd in rlist:
            try:
                data = os.read(master_fd, 8192)
            except OSError:
                break
            if not data:
                break
            os.write(stdout_fd, data)
        if stdin_fd in rlist:
            chunk = os.read(stdin_fd, 8192)
            if not chunk:
                break
            buf += chunk
            while b"\\n" in buf:
                line, buf = buf.split(b"\\n", 1)
                if not line:
                    continue
                try:
                    msg = json.loads(line.decode("utf-8"))
                    if msg.get("t") == "i":
                        os.write(master_fd, msg.get("d", "").encode("utf-8"))
                    elif msg.get("t") == "r":
                        set_size(int(msg.get("c", 80)), int(msg.get("r", 24)))
                        try:
                            os.kill(pid, signal.SIGWINCH)
                        except OSError:
                            pass
                except Exception:
                    pass
finally:
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
    try:
        _, status = os.waitpid(pid, 0)
        code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else 0
    except OSError:
        code = 0
    sys.exit(code)
`;

interface LocalTerminalSession {
  sessionId: string;
  cwd: string;
  child: ChildProcess;
  usesPtyBridge: boolean;
}

function defaultShell(): string {
  if (process.platform === "win32") {
    return process.env.COMSPEC || "powershell.exe";
  }
  const envShell = process.env.SHELL;
  if (envShell && fs.existsSync(envShell)) return envShell;
  for (const candidate of ["/bin/bash", "/bin/zsh", "/bin/sh"]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "/bin/sh";
}

function findPython3(): string | null {
  if (process.platform === "win32") return null;
  for (const candidate of ["/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "python3";
}

export class LocalTerminalManager {
  private sessions = new Map<string, LocalTerminalSession>();
  private onEvent: (ev: LocalTerminalEvent) => void;

  constructor(onEvent: (ev: LocalTerminalEvent) => void) {
    this.onEvent = onEvent;
  }

  create(input: {
    sessionId: string;
    cwd?: string | null;
    containerName?: string | null;
    workdir?: string | null;
    cols?: number;
    rows?: number;
  }): { ok: boolean; cwd?: string; error?: string } {
    const sessionId = (input.sessionId || "").trim();
    if (!sessionId) return { ok: false, error: "sessionId is required." };

    // Close any previous session with the same tab id
    this.close(sessionId);

    const cols = Math.max(10, Math.min(400, Math.floor(input.cols || 80)));
    const rows = Math.max(4, Math.min(200, Math.floor(input.rows || 24)));
    const python = findPython3();

    const containerName = (input.containerName || "").trim();
    let cwd = os.homedir();
    let targetCmd: string[];
    let reportedCwd: string;

    if (containerName) {
      if (!isManagedContainerName(containerName)) {
        return { ok: false, error: `Refusing to open terminal in unmanaged container "${containerName}".` };
      }
      const workdir = (input.workdir || "/workspace").trim() || "/workspace";
      targetCmd = [
        "docker",
        "exec",
        "-it",
        "-w",
        workdir,
        "-e",
        "TERM=xterm-256color",
        "-e",
        "COLORTERM=truecolor",
        containerName,
        "sh",
        "-lc",
        "if command -v bash >/dev/null 2>&1; then exec bash -i; else exec sh -i; fi",
      ];
      reportedCwd = workdir;
    } else {
      try {
        const candidate = resolveSafeLocalPath(input.cwd);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
          cwd = candidate;
        }
      } catch {
        cwd = os.homedir();
      }
      const shell = defaultShell();
      targetCmd = process.platform === "win32" ? [shell] : [shell, "-i"];
      reportedCwd = cwd.replace(/\\/g, "/");
    }

    let child: ChildProcess;
    let usesPtyBridge = false;
    const termEnv = {
      ...process.env,
      PATH: buildDockerPath(process.env.PATH || ""),
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    };
    try {
      if (python && process.platform !== "win32") {
        usesPtyBridge = true;
        child = spawn(python, ["-u", "-c", PYTHON_PTY_BRIDGE, String(cols), String(rows), ...targetCmd], {
          cwd,
          env: termEnv,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } else {
        const fallbackCmd = containerName
          ? targetCmd.map((arg) => (arg === "-it" ? "-i" : arg))
          : targetCmd;
        child = spawn(fallbackCmd[0], fallbackCmd.slice(1), {
          cwd,
          env: termEnv,
          stdio: ["pipe", "pipe", "pipe"],
        });
      }
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to start local shell." };
    }

    const session: LocalTerminalSession = { sessionId, cwd: reportedCwd, child, usesPtyBridge };
    this.sessions.set(sessionId, session);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (this.sessions.get(sessionId) !== session) return;
      this.onEvent({ sessionId, type: "data", data: chunk.toString("utf8") });
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.sessions.get(sessionId) !== session) return;
      if (!usesPtyBridge) {
        this.onEvent({ sessionId, type: "data", data: chunk.toString("utf8") });
      }
    });

    child.on("close", (code) => {
      if (this.sessions.get(sessionId) !== session) return;
      this.sessions.delete(sessionId);
      this.onEvent({ sessionId, type: "exit", exitCode: code ?? 0 });
    });

    child.on("error", (err) => {
      if (this.sessions.get(sessionId) !== session) return;
      this.sessions.delete(sessionId);
      this.onEvent({ sessionId, type: "data", data: `\r\n\x1b[31mLocal shell error: ${err.message}\x1b[0m\r\n` });
      this.onEvent({ sessionId, type: "exit", exitCode: 1 });
    });

    return { ok: true, cwd: reportedCwd };
  }

  write(sessionId: string, data: string): { ok: boolean } {
    const session = this.sessions.get(sessionId);
    if (!session || !session.child.stdin || session.child.stdin.destroyed) {
      return { ok: false };
    }
    try {
      if (session.usesPtyBridge) {
        session.child.stdin.write(`${JSON.stringify({ t: "i", d: data })}\n`);
      } else {
        session.child.stdin.write(data);
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  resize(sessionId: string, cols: number, rows: number): { ok: boolean } {
    const session = this.sessions.get(sessionId);
    if (!session || !session.usesPtyBridge || !session.child.stdin || session.child.stdin.destroyed) {
      return { ok: false };
    }
    try {
      session.child.stdin.write(
        `${JSON.stringify({ t: "r", c: Math.max(10, Math.floor(cols)), r: Math.max(4, Math.floor(rows)) })}\n`,
      );
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  close(sessionId: string): { ok: boolean } {
    const session = this.sessions.get(sessionId);
    if (!session) return { ok: true };
    this.sessions.delete(sessionId);
    try {
      session.child.stdin?.end();
      session.child.kill("SIGTERM");
      const child = session.child;
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 2000);
      killTimer.unref?.();
      child.once("exit", () => clearTimeout(killTimer));
    } catch {
      // ignore
    }
    return { ok: true };
  }

  closeAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.close(id);
    }
  }
}
