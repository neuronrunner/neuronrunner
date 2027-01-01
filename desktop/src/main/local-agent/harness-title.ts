import { execFile } from "node:child_process";
import lookup from "../../../../backend/chat/services/harness_title.py";
import type { LocalAgentTarget } from "../../shared/bridge-types";

export function harnessTitle(provider: string, id: string, target: LocalAgentTarget, path: string): Promise<string> {
  const docker = target.kind === "docker";
  const cwd = docker ? target.workdir || "/workspace" : target.folderPath || process.cwd();
  const args = ["-I", "-c", lookup, provider, id, cwd];
  const command = docker ? "docker" : process.platform === "win32" ? "python" : "python3";
  if (docker) args.unshift("exec", target.containerName!, "python3");
  return new Promise(resolve => {
    execFile(command, args, {
      timeout: 1800, maxBuffer: 4096, windowsHide: true,
      env: { ...process.env, PATH: path },
    }, (error, stdout) => resolve(error ? "" : stdout.trim()));
  });
}
