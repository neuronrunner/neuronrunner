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

const MAX_LIST_ENTRIES = 4000;
const MAX_LIST_DEPTH = 10;
const MAX_READ_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_BINARY_READ_BYTES = 25 * 1024 * 1024; // 25 MiB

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

function isProtectedRoot(target: string): boolean {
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

export class LocalWorkspaceFs {
  async list(rootPath?: string | null): Promise<LocalFsListResult> {
    try {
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
