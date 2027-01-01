import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { buildDockerPath } from "../local-runtime/docker-runtime";
import { isProtectedRoot, parseDockerFsUri } from "./local-fs";

const MAX_BYTES = 64 * 1024 * 1024;

function run(command: string, args: string[], input?: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      windowsHide: true, timeout: 300_000, env: { ...process.env, PATH: buildDockerPath() },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let error = "";
    proc.on("error", reject);
    proc.stderr.on("data", chunk => { if (error.length < 512) error += chunk.toString(); });
    proc.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        proc.kill();
        reject(new Error("Compressed project exceeds 64 MiB."));
      } else chunks.push(chunk);
    });
    proc.on("close", code => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(error.trim() || "Project transfer failed."));
    });
    proc.stdin.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EPIPE") reject(err);
    });
    proc.stdin.end(input);
  });
}

async function exists(file: string) {
  try {
    await fs.lstat(file);
    return true;
  } catch (err: any) {
    if (err.code === "ENOENT") return false;
    throw err;
  }
}

function validateName(name: string) {
  if (!name || name.startsWith(".") || name.trim() !== name || /[\\/:\x00-\x1f]/.test(name)) {
    throw new Error("Invalid project folder name.");
  }
}

export async function exportProject(source: string) {
  const docker = parseDockerFsUri(source);
  if (docker) {
    validateName(path.posix.basename(docker.innerPath));
    if (source !== docker.uri || path.posix.dirname(docker.innerPath) !== "/workspace") {
      throw new Error("Select a project inside /workspace.");
    }
    return run("docker", ["exec", docker.containerName, "sh", "-ec", `
      test -d "$1" && test ! -L "$1" || exit 1
      cd "$1"
      if test -f .git || test -d .git/worktrees; then echo "Remove linked Git worktrees first." >&2; exit 1; fi
      exec tar -czf - .
    `, "move", docker.innerPath]);
  }
  if (!path.isAbsolute(source) || isProtectedRoot(source) || !(await fs.lstat(source)).isDirectory()) {
    throw new Error("Select a project directory.");
  }
  const git = path.join(source, ".git");
  if (await exists(git) && (!(await fs.lstat(git)).isDirectory() || await exists(path.join(git, "worktrees")))) {
    throw new Error("Remove linked Git worktrees first.");
  }
  return run("tar", ["-czf", "-", "-C", source, "."]);
}

export async function importProject(parent: string, name: string, archive: Uint8Array) {
  validateName(name);
  if (!(archive instanceof Uint8Array) || !archive.length || archive.byteLength > MAX_BYTES) {
    throw new Error("Invalid archive or compressed project exceeds 64 MiB.");
  }
  const docker = parseDockerFsUri(parent);
  if (docker) {
    if (parent !== `docker://${docker.containerName}/workspace`) throw new Error("Invalid workspace.");
    await run("docker", ["exec", "-i", docker.containerName, "sh", "-ec", `
      dest="/workspace/$1"
      if test -e "$dest" || test -L "$dest"; then echo "Destination already exists." >&2; exit 1; fi
      stage=$(mktemp -d /workspace/.nr-move.XXXXXXXX)
      trap 'rm -rf -- "$stage"' EXIT
      tar --no-same-owner -xzf - -C "$stage"
      mv -nT -- "$stage" "$dest"
      test ! -d "$stage"
    `, "move", name], archive);
    return parent + "/" + name;
  }
  if (!path.isAbsolute(parent)) throw new Error("Invalid destination.");
  const dest = path.join(parent, name);
  if (await exists(dest)) throw new Error("Destination already exists.");
  const stage = await fs.mkdtemp(path.join(parent, ".nr-move-"));
  try {
    await run("tar", ["--no-same-owner", "-xzf", "-", "-C", stage], archive);
    if (await exists(dest)) throw new Error("Destination already exists.");
    await fs.rename(stage, dest);
    return dest;
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}
