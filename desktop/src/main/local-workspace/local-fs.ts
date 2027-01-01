import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  LocalFsFileEntry,
  LocalFsListResult,
  LocalFsReadBase64Result,
  LocalFsReadResult,
} from "../../shared/bridge-types";
import { buildDockerPath, isManagedContainerName } from "../local-runtime/docker-runtime";

const MAX_LIST_ENTRIES = 4000;
const MAX_LIST_DEPTH = 10;
const MAX_READ_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_BINARY_READ_BYTES = 25 * 1024 * 1024; // 25 MiB

export function getFileHost() {
  const homeDirectory = os.homedir();
  return {
    homeDirectory,
    deviceId: createHash("sha256").update(JSON.stringify([process.platform, os.hostname(), homeDirectory])).digest("hex"),
  };
}

// Heavy directories shown as collapsed entries without walking their thousands of children
const SKIP_RECURSE_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "target",
  ".cache",
  ".turbo",
  ".pytest_cache",
  ".mypy_cache",
]);

function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function guessMimeType(filePath: string, isDir: boolean): string {
  if (isDir) return "inode/directory";
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".ts":
    case ".tsx":
      return "text/typescript";
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return "text/javascript";
    case ".json":
      return "application/json";
    case ".py":
      return "text/x-python";
    case ".md":
      return "text/markdown";
    case ".html":
    case ".htm":
      return "text/html";
    case ".css":
      return "text/css";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".svg":
      return "image/svg+xml";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".pdf":
      return "application/pdf";
    default:
      return "text/plain";
  }
}

export function resolveSafeLocalPath(rawPath?: string | null): string {
  const input = (rawPath || "").trim();
  if (!input) return path.resolve(os.homedir());
  if (input.includes("\0") || /[\x00-\x1f\x7f]/.test(input)) {
    throw new Error("Path contains invalid control characters.");
  }
  return path.resolve(input);
}

export function isProtectedRoot(target: string): boolean {
  const home = path.resolve(os.homedir());
  let homeReal = home;
  try {
    homeReal = fs.realpathSync(home);
  } catch {
    // ignore
  }
  const check = (candidate: string) => {
    const resolved = path.resolve(candidate);
    const parsed = path.parse(resolved);
    return resolved === parsed.root || resolved === home || resolved === homeReal;
  };
  if (check(target)) return true;
  try {
    const real = fs.realpathSync(target);
    if (check(real)) return true;
  } catch {
    // Target may not exist yet (e.g., create/rename destination)
  }
  return false;
}

export interface DockerFsTarget {
  containerName: string;
  innerPath: string;
  uri: string;
}

export function parseDockerFsUri(rawPath?: string | null): DockerFsTarget | null {
  const input = (rawPath || "").trim();
  if (!input.startsWith("docker://")) return null;
  if (input.includes("\0") || /[\x00-\x1f\x7f]/.test(input)) {
    throw new Error("Path contains invalid control characters.");
  }
  const rest = input.slice("docker://".length);
  const slashIdx = rest.indexOf("/");
  const containerName = (slashIdx === -1 ? rest : rest.slice(0, slashIdx)).trim();
  if (!containerName || !isManagedContainerName(containerName)) {
    throw new Error(`Invalid or unmanaged Docker container "${containerName}".`);
  }
  const rawInner = slashIdx === -1 ? "/workspace" : rest.slice(slashIdx);
  const normalized = path.posix.normalize(rawInner.startsWith("/") ? rawInner : `/${rawInner}`);
  const innerPath = normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
  return {
    containerName,
    innerPath,
    uri: `docker://${containerName}${innerPath}`,
  };
}

function isProtectedDockerPath(innerPath: string): boolean {
  const norm = path.posix.normalize(innerPath || "/").replace(/\/+$/, "") || "/";
  return norm === "/" || norm === "/workspace";
}

function execDockerBuffer(
  args: string[],
  options?: { maxBuffer?: number; timeoutMs?: number; stdin?: Buffer },
): Promise<{ ok: boolean; stdout: Buffer; stderr: string }> {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const maxBuffer = options?.maxBuffer ?? MAX_READ_BYTES + 1024;
  const dockerEnv = { ...process.env, PATH: buildDockerPath(process.env.PATH || "") };
  return new Promise((resolve) => {
    if (options?.stdin !== undefined) {
      const child = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"], env: dockerEnv });
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let total = 0;
      let killed = false;
      const timer = setTimeout(() => {
        killed = true;
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
      }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total <= maxBuffer) outChunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ ok: false, stdout: Buffer.alloc(0), stderr: err.message });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          ok: !killed && code === 0,
          stdout: Buffer.concat(outChunks),
          stderr: Buffer.concat(errChunks).toString("utf8").trim(),
        });
      });
      child.stdin.end(options.stdin);
      return;
    }

    execFile(
      "docker",
      args,
      { encoding: "buffer", timeout: timeoutMs, maxBuffer, env: dockerEnv },
      (error, stdout, stderr) => {
        if (error) {
          resolve({
            ok: false,
            stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0),
            stderr: (Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr || error.message)).trim(),
          });
          return;
        }
        resolve({
          ok: true,
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout || ""), "utf8"),
          stderr: (Buffer.isBuffer(stderr) ? stderr.toString("utf8") : String(stderr || "")).trim(),
        });
      },
    );
  });
}

const DOCKER_LIST_SCRIPT = `
ROOT="$1"
mkdir -p "$ROOT" 2>/dev/null || true
if command -v python3 >/dev/null 2>&1; then
  python3 - "$ROOT" <<'PY'
import json, os, sys
from datetime import datetime, timezone

root = sys.argv[1]
skip = {".git","node_modules",".venv","venv","__pycache__",".next",".nuxt","dist","build","target",".cache",".turbo",".pytest_cache",".mypy_cache"}
entries = []
truncated = False
max_entries = 4000
max_depth = 10

def walk(d, depth):
    global truncated
    if depth > max_depth or len(entries) >= max_entries:
        truncated = True
        return
    try:
        items = list(os.scandir(d))
    except OSError:
        return
    items.sort(key=lambda e: (not e.is_dir(follow_symlinks=False), e.name))
    for e in items:
        if len(entries) >= max_entries:
            truncated = True
            return
        full = e.path
        is_dir = e.is_dir(follow_symlinks=False)
        size = 0
        mtime = ""
        try:
            st = e.stat(follow_symlinks=False)
            size = 0 if is_dir else int(st.st_size)
            mtime = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat()
        except OSError:
            pass
        entries.append({"path": full, "is_directory": is_dir, "size": size, "mtime": mtime})
        if is_dir and not e.is_symlink() and e.name not in skip:
            walk(full, depth + 1)

walk(root, 0)
print(json.dumps({"entries": entries, "truncated": truncated}))
PY
else
  find "$ROOT" -maxdepth 6 -mindepth 1 \\( -name .git -o -name node_modules -o -name .venv -o -name __pycache__ \\) -prune -o -printf '%y\\t%s\\t%p\\n' 2>/dev/null | head -n 4000
fi
`;

export class LocalWorkspaceFs {
  async list(rootPath?: string | null): Promise<LocalFsListResult> {
    try {
      const dockerTarget = parseDockerFsUri(rootPath);
      if (dockerTarget) {
        const res = await execDockerBuffer(
          ["exec", dockerTarget.containerName, "sh", "-lc", DOCKER_LIST_SCRIPT, "_", dockerTarget.innerPath],
          { timeoutMs: 15_000, maxBuffer: 12 * 1024 * 1024 },
        );
        if (!res.ok) {
          return {
            ok: false,
            root: dockerTarget.uri,
            files: [],
            error: res.stderr || `Could not list files in container "${dockerTarget.containerName}".`,
          };
        }
        const text = res.stdout.toString("utf8").trim();
        const files: LocalFsFileEntry[] = [];
        let truncated = false;
        if (text.startsWith("{")) {
          const parsed = JSON.parse(text) as {
            entries?: Array<{ path: string; is_directory: boolean; size: number; mtime?: string }>;
            truncated?: boolean;
          };
          truncated = Boolean(parsed.truncated);
          for (const item of parsed.entries || []) {
            const fullUri = `docker://${dockerTarget.containerName}${item.path}`;
            files.push({
              uuid: `local:${fullUri}`,
              path: fullUri,
              file_size_bytes: item.size || 0,
              sha256: "",
              mime_type: guessMimeType(item.path, item.is_directory),
              is_directory: Boolean(item.is_directory),
              modified_at: item.mtime || null,
              created_at: item.mtime || "",
            });
          }
        } else if (text) {
          for (const line of text.split(/\r?\n/)) {
            const [kind, sizeStr, innerPath] = line.split("\t");
            if (!innerPath) continue;
            const isDir = kind === "d";
            const fullUri = `docker://${dockerTarget.containerName}${innerPath}`;
            files.push({
              uuid: `local:${fullUri}`,
              path: fullUri,
              file_size_bytes: isDir ? 0 : Number(sizeStr) || 0,
              sha256: "",
              mime_type: guessMimeType(innerPath, isDir),
              is_directory: isDir,
              modified_at: null,
              created_at: "",
            });
          }
        }
        return { ok: true, root: dockerTarget.uri, files, truncated };
      }

      const root = resolveSafeLocalPath(rootPath);
      const stat = await fsp.stat(root);
      if (!stat.isDirectory()) {
        return { ok: false, root: toPosixPath(root), files: [], error: "Target path is not a directory." };
      }

      const files: LocalFsFileEntry[] = [];
      let truncated = false;

      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > MAX_LIST_DEPTH || files.length >= MAX_LIST_ENTRIES) {
          truncated = true;
          return;
        }
        let dirents: fs.Dirent[];
        try {
          dirents = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        dirents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));

        for (const dirent of dirents) {
          if (files.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            return;
          }
          const full = path.join(dir, dirent.name);
          const posix = toPosixPath(full);
          const isDir = dirent.isDirectory();
          let size = 0;
          let modifiedAt: string | null = null;
          let createdAt = "";
          try {
            const st = await fsp.lstat(full);
            size = st.isFile() ? st.size : 0;
            modifiedAt = st.mtime.toISOString();
            createdAt = st.birthtime ? st.birthtime.toISOString() : modifiedAt;
          } catch {
            // Skip unreadable entries gracefully
          }

          files.push({
            uuid: `local:${posix}`,
            path: posix,
            file_size_bytes: size,
            sha256: "",
            mime_type: guessMimeType(posix, isDir),
            is_directory: isDir,
            modified_at: modifiedAt,
            created_at: createdAt,
          });

          if (isDir && !dirent.isSymbolicLink() && !SKIP_RECURSE_DIRS.has(dirent.name)) {
            await walk(full, depth + 1);
          }
        }
      };

      await walk(root, 0);
      return { ok: true, root: toPosixPath(root), files, truncated };
    } catch (err: any) {
      return {
        ok: false,
        root: toPosixPath(rootPath || os.homedir()),
        files: [],
        error: err?.message || "Could not list local directory.",
      };
    }
  }

  async read(filePath: string): Promise<LocalFsReadResult> {
    try {
      const dockerTarget = parseDockerFsUri(filePath);
      if (dockerTarget) {
        const res = await execDockerBuffer(
          ["exec", dockerTarget.containerName, "cat", "--", dockerTarget.innerPath],
          { maxBuffer: MAX_READ_BYTES + 1024, timeoutMs: 15_000 },
        );
        if (!res.ok) {
          return {
            ok: false,
            path: dockerTarget.uri,
            content: "",
            isBinary: false,
            size: 0,
            error: res.stderr || "Could not read file from Docker container.",
          };
        }
        const buf = res.stdout;
        const sampleLen = Math.min(buf.length, 8192);
        let isBinary = false;
        for (let i = 0; i < sampleLen; i++) {
          if (buf[i] === 0) {
            isBinary = true;
            break;
          }
        }
        return {
          ok: true,
          path: dockerTarget.uri,
          content: isBinary ? "" : buf.toString("utf8"),
          isBinary,
          size: buf.length,
        };
      }

      const resolved = resolveSafeLocalPath(filePath);
      const stat = await fsp.stat(resolved);
      if (!stat.isFile()) {
        return { ok: false, path: toPosixPath(resolved), content: "", isBinary: false, size: 0, error: "Not a file." };
      }
      if (stat.size > MAX_READ_BYTES) {
        return {
          ok: false,
          path: toPosixPath(resolved),
          content: "",
          isBinary: false,
          size: stat.size,
          error: `File is too large to open in editor (${Math.round(stat.size / 1024 / 1024)} MB).`,
        };
      }
      const buf = await fsp.readFile(resolved);
      // Detect binary by scanning the first 8 KiB for NUL bytes
      const sampleLen = Math.min(buf.length, 8192);
      let isBinary = false;
      for (let i = 0; i < sampleLen; i++) {
        if (buf[i] === 0) {
          isBinary = true;
          break;
        }
      }
      return {
        ok: true,
        path: toPosixPath(resolved),
        content: isBinary ? "" : buf.toString("utf8"),
        isBinary,
        size: stat.size,
      };
    } catch (err: any) {
      return {
        ok: false,
        path: toPosixPath(filePath),
        content: "",
        isBinary: false,
        size: 0,
        error: err?.message || "Could not read file.",
      };
    }
  }

  async readBase64(filePath: string): Promise<LocalFsReadBase64Result> {
    try {
      const dockerTarget = parseDockerFsUri(filePath);
      if (dockerTarget) {
        const res = await execDockerBuffer(
          ["exec", dockerTarget.containerName, "cat", "--", dockerTarget.innerPath],
          { maxBuffer: MAX_BINARY_READ_BYTES + 1024, timeoutMs: 20_000 },
        );
        if (!res.ok) {
          return {
            ok: false,
            path: dockerTarget.uri,
            base64: "",
            mimeType: "application/octet-stream",
            size: 0,
            error: res.stderr || "Could not read binary file from Docker container.",
          };
        }
        return {
          ok: true,
          path: dockerTarget.uri,
          base64: res.stdout.toString("base64"),
          mimeType: guessMimeType(dockerTarget.innerPath, false),
          size: res.stdout.length,
        };
      }

      const resolved = resolveSafeLocalPath(filePath);
      const stat = await fsp.stat(resolved);
      if (!stat.isFile()) {
        return {
          ok: false,
          path: toPosixPath(resolved),
          base64: "",
          mimeType: "application/octet-stream",
          size: 0,
          error: "Not a file.",
        };
      }
      if (stat.size > MAX_BINARY_READ_BYTES) {
        return {
          ok: false,
          path: toPosixPath(resolved),
          base64: "",
          mimeType: guessMimeType(resolved, false),
          size: stat.size,
          error: `File is too large to preview (${Math.round(stat.size / 1024 / 1024)} MB).`,
        };
      }
      const buf = await fsp.readFile(resolved);
      return {
        ok: true,
        path: toPosixPath(resolved),
        base64: buf.toString("base64"),
        mimeType: guessMimeType(resolved, false),
        size: stat.size,
      };
    } catch (err: any) {
      return {
        ok: false,
        path: toPosixPath(filePath),
        base64: "",
        mimeType: "application/octet-stream",
        size: 0,
        error: err?.message || "Could not read binary file.",
      };
    }
  }

  async write(filePath: string, content: string): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
      const dockerTarget = parseDockerFsUri(filePath);
      if (dockerTarget) {
        if (isProtectedDockerPath(dockerTarget.innerPath)) {
          return { ok: false, error: "Cannot write to a protected root path." };
        }
        const res = await execDockerBuffer(
          ["exec", "-i", dockerTarget.containerName, "sh", "-lc", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "_", dockerTarget.innerPath],
          { stdin: Buffer.from(content, "utf8"), timeoutMs: 15_000 },
        );
        return res.ok ? { ok: true, path: dockerTarget.uri } : { ok: false, error: res.stderr || "Could not write file in Docker container." };
      }

      const resolved = resolveSafeLocalPath(filePath);
      if (isProtectedRoot(resolved)) {
        return { ok: false, error: "Cannot write to a protected root path." };
      }
      await fsp.mkdir(path.dirname(resolved), { recursive: true });
      await fsp.writeFile(resolved, content, "utf8");
      return { ok: true, path: toPosixPath(resolved) };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Could not write file." };
    }
  }

  async writeBase64(filePath: string, base64: string): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
      const dockerTarget = parseDockerFsUri(filePath);
      if (dockerTarget) {
        if (isProtectedDockerPath(dockerTarget.innerPath)) {
          return { ok: false, error: "Cannot write to a protected root path." };
        }
        const buf = Buffer.from(base64, "base64");
        if (buf.length > 100 * 1024 * 1024) {
          return { ok: false, error: "File exceeds the 100 MB copy limit." };
        }
        const res = await execDockerBuffer(
          ["exec", "-i", dockerTarget.containerName, "sh", "-lc", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "_", dockerTarget.innerPath],
          { stdin: buf, timeoutMs: 30_000 },
        );
        return res.ok ? { ok: true, path: dockerTarget.uri } : { ok: false, error: res.stderr || "Could not write binary file in Docker container." };
      }

      const resolved = resolveSafeLocalPath(filePath);
      if (isProtectedRoot(resolved)) {
        return { ok: false, error: "Cannot write to a protected root path." };
      }
      const buf = Buffer.from(base64, "base64");
      if (buf.length > 100 * 1024 * 1024) {
        return { ok: false, error: "File exceeds the 100 MB copy limit." };
      }
      await fsp.mkdir(path.dirname(resolved), { recursive: true });
      await fsp.writeFile(resolved, buf);
      return { ok: true, path: toPosixPath(resolved) };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Could not write binary file." };
    }
  }

  async create(targetPath: string, isDirectory: boolean): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
      const dockerTarget = parseDockerFsUri(targetPath);
      if (dockerTarget) {
        if (isProtectedDockerPath(dockerTarget.innerPath)) {
          return { ok: false, error: "Cannot create at a protected root path." };
        }
        const script = isDirectory
          ? 'mkdir -p -- "$1"'
          : 'mkdir -p "$(dirname "$1")" && { [ -e "$1" ] || : > "$1"; }';
        const res = await execDockerBuffer(
          ["exec", dockerTarget.containerName, "sh", "-lc", script, "_", dockerTarget.innerPath],
          { timeoutMs: 10_000 },
        );
        return res.ok ? { ok: true, path: dockerTarget.uri } : { ok: false, error: res.stderr || "Could not create entry in Docker container." };
      }

      const resolved = resolveSafeLocalPath(targetPath);
      if (isProtectedRoot(resolved)) {
        return { ok: false, error: "Cannot create at a protected root path." };
      }
      if (isDirectory) {
        await fsp.mkdir(resolved, { recursive: true });
      } else {
        await fsp.mkdir(path.dirname(resolved), { recursive: true });
        if (!fs.existsSync(resolved)) {
          await fsp.writeFile(resolved, "", "utf8");
        }
      }
      return { ok: true, path: toPosixPath(resolved) };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Could not create entry." };
    }
  }

  async rename(oldPath: string, newPath: string): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
      const dockerFrom = parseDockerFsUri(oldPath);
      const dockerTo = parseDockerFsUri(newPath);
      if (dockerFrom || dockerTo) {
        if (!dockerFrom || !dockerTo || dockerFrom.containerName !== dockerTo.containerName) {
          return {
            ok: false,
            error: "Cannot move files across different containers or between host and container.",
          };
        }
        if (isProtectedDockerPath(dockerFrom.innerPath) || isProtectedDockerPath(dockerTo.innerPath)) {
          return { ok: false, error: "Cannot rename a protected root path." };
        }
        const res = await execDockerBuffer(
          ["exec", dockerFrom.containerName, "sh", "-lc", 'mkdir -p "$(dirname "$2")" && mv -- "$1" "$2"', "_", dockerFrom.innerPath, dockerTo.innerPath],
          { timeoutMs: 10_000 },
        );
        return res.ok ? { ok: true, path: dockerTo.uri } : { ok: false, error: res.stderr || "Could not rename entry in Docker container." };
      }

      const from = resolveSafeLocalPath(oldPath);
      const to = resolveSafeLocalPath(newPath);
      if (isProtectedRoot(from) || isProtectedRoot(to)) {
        return { ok: false, error: "Cannot rename a protected root path." };
      }
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.rename(from, to);
      return { ok: true, path: toPosixPath(to) };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Could not rename entry." };
    }
  }

  async remove(targetPath: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const dockerTarget = parseDockerFsUri(targetPath);
      if (dockerTarget) {
        if (isProtectedDockerPath(dockerTarget.innerPath)) {
          return { ok: false, error: "Refusing to delete a protected root or workspace directory." };
        }
        const res = await execDockerBuffer(
          ["exec", dockerTarget.containerName, "rm", "-rf", "--", dockerTarget.innerPath],
          { timeoutMs: 15_000 },
        );
        return res.ok ? { ok: true } : { ok: false, error: res.stderr || "Could not delete entry in Docker container." };
      }

      const resolved = resolveSafeLocalPath(targetPath);
      if (isProtectedRoot(resolved)) {
        return { ok: false, error: "Refusing to delete a protected root or home directory." };
      }
      await fsp.rm(resolved, { recursive: true, force: true });
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Could not delete entry." };
    }
  }
}
