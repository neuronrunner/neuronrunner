import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { EditorDiagnostic, LocalFileLintResult } from "../../shared/bridge-types";
import { buildDockerPath } from "../local-runtime/docker-runtime";
import { parseDockerFsUri, resolveSafeLocalPath } from "./local-fs";

const LINT_TIMEOUT_MS = 12_000;
const MAX_DIAGNOSTICS = 200;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

// Coalesce concurrent `tsc --noEmit` runs for the same tsconfig so opening/saving
// several TypeScript files quickly never spawns duplicate compiler processes.
const inFlightTscRuns = new Map<string, Promise<RunResult>>();

function runTscCoalesced(key: string, runner: () => Promise<RunResult>): Promise<RunResult> {
  const existing = inFlightTscRuns.get(key);
  if (existing) return existing;
  const promise = runner().finally(() => {
    inFlightTscRuns.delete(key);
  });
  inFlightTscRuns.set(key, promise);
  return promise;
}

function execSafe(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = LINT_TIMEOUT_MS,
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        cwd,
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 6 * 1024 * 1024,
        env: {
          ...process.env,
          PATH: buildDockerPath(process.env.PATH || ""),
          NO_COLOR: "1",
          FORCE_COLOR: "0",
        },
      },
      (error, stdout, stderr) => {
        const exitCode =
          error && typeof (error as any).code === "number"
            ? ((error as any).code as number)
            : error
              ? 1
              : 0;
        resolve({
          code: exitCode,
          stdout: stdout || "",
          stderr: stderr || "",
        });
      },
    );
  });
}

function findNearestUp(startDir: string, relativeTargets: string[], maxDepth = 10): string | null {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < maxDepth; depth += 1) {
    for (const rel of relativeTargets) {
      const candidate = path.join(current, rel);
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        // ignore permission errors
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export function parseEslintJsonOutput(stdout: string): EditorDiagnostic[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    const results: EditorDiagnostic[] = [];
    for (const fileEntry of parsed) {
      if (!Array.isArray(fileEntry?.messages)) continue;
      for (const msg of fileEntry.messages) {
        if (!msg || typeof msg.message !== "string") continue;
        const startLine = Math.max(1, Number(msg.line) || 1);
        const startColumn = Math.max(1, Number(msg.column) || 1);
        const endLine = Math.max(startLine, Number(msg.endLine) || startLine);
        const endColumn = Math.max(
          endLine === startLine ? startColumn + 1 : 1,
          Number(msg.endColumn) || startColumn + 1,
        );
        results.push({
          startLine,
          startColumn,
          endLine,
          endColumn,
          severity: msg.severity === 2 ? "error" : "warning",
          message: msg.message,
          source: "eslint",
          code: typeof msg.ruleId === "string" ? msg.ruleId : undefined,
        });
        if (results.length >= MAX_DIAGNOSTICS) return results;
      }
    }
    return results;
  } catch {
    return [];
  }
}

export function parseTscOutput(
  stdout: string,
  targetFilePath: string,
  projectDir: string,
): EditorDiagnostic[] {
  if (!stdout.trim()) return [];
  const normalizedTarget = path.resolve(targetFilePath).replace(/\\/g, "/");
  const targetBase = path.basename(normalizedTarget);
  const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;
  const results: EditorDiagnostic[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const m = re.exec(rawLine.trim());
    if (!m) continue;
    const rawFile = m[1].trim();
    const resolvedFile = path.resolve(projectDir, rawFile).replace(/\\/g, "/");
    const matchesTarget =
      resolvedFile === normalizedTarget ||
      (rawFile.replace(/\\/g, "/").endsWith(`/${targetBase}`) &&
        normalizedTarget.endsWith(rawFile.replace(/\\/g, "/").replace(/^\.\//, "")));
    if (!matchesTarget) continue;

    const line = Math.max(1, Number(m[2]) || 1);
    const col = Math.max(1, Number(m[3]) || 1);
    results.push({
      startLine: line,
      startColumn: col,
      endLine: line,
      endColumn: col + 1,
      severity: m[4] === "warning" ? "warning" : "error",
      message: m[6].trim(),
      source: "tsc",
      code: m[5],
    });
    if (results.length >= MAX_DIAGNOSTICS) break;
  }
  return results;
}

export function parseRuffJsonOutput(stdout: string): EditorDiagnostic[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    const results: EditorDiagnostic[] = [];
    for (const item of parsed) {
      if (!item || typeof item.message !== "string") continue;
      const startLine = Math.max(1, Number(item.location?.row) || 1);
      const startColumn = Math.max(1, Number(item.location?.column) || 1);
      const endLine = Math.max(startLine, Number(item.end_location?.row) || startLine);
      const endColumn = Math.max(
        endLine === startLine ? startColumn + 1 : 1,
        Number(item.end_location?.column) || startColumn + 1,
      );
      const code = typeof item.code === "string" ? item.code : undefined;
      const isError = Boolean(code && (code.startsWith("E9") || code.startsWith("F82") || code === "syntax-error"));
      results.push({
        startLine,
        startColumn,
        endLine,
        endColumn,
        severity: isError ? "error" : "warning",
        message: item.message,
        source: "ruff",
        code,
      });
      if (results.length >= MAX_DIAGNOSTICS) return results;
    }
    return results;
  } catch {
    return [];
  }
}

export function parseShellcheckJsonOutput(stdout: string): EditorDiagnostic[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    const results: EditorDiagnostic[] = [];
    for (const item of parsed) {
      if (!item || typeof item.message !== "string") continue;
      const startLine = Math.max(1, Number(item.line) || 1);
      const startColumn = Math.max(1, Number(item.column) || 1);
      const endLine = Math.max(startLine, Number(item.endLine) || startLine);
      const endColumn = Math.max(
        endLine === startLine ? startColumn + 1 : 1,
        Number(item.endColumn) || startColumn + 1,
      );
      results.push({
        startLine,
        startColumn,
        endLine,
        endColumn,
        severity: item.level === "error" ? "error" : item.level === "info" || item.level === "style" ? "info" : "warning",
        message: item.message,
        source: "shellcheck",
        code: item.code ? `SC${item.code}` : undefined,
      });
      if (results.length >= MAX_DIAGNOSTICS) return results;
    }
    return results;
  } catch {
    return [];
  }
}

function dedupeDiagnostics(items: EditorDiagnostic[]): EditorDiagnostic[] {
  const seen = new Set<string>();
  const out: EditorDiagnostic[] = [];
  for (const d of items) {
    const key = `${d.source}:${d.startLine}:${d.startColumn}:${d.code || ""}:${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
    if (out.length >= MAX_DIAGNOSTICS) break;
  }
  return out;
}

async function lintDockerFile(containerName: string, containerPath: string): Promise<LocalFileLintResult> {
  const ext = path.posix.extname(containerPath).toLowerCase();
  const dir = path.posix.dirname(containerPath);
  const diagnostics: EditorDiagnostic[] = [];
  const tools: string[] = [];

  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    const tasks: Array<Promise<void>> = [];

    const eslintScript = [
      'f="$1"',
      'd="$(dirname "$f")"',
      'while [ "$d" != "/" ] && [ ! -x "$d/node_modules/.bin/eslint" ]; do d="$(dirname "$d")"; done',
      'if [ -x "$d/node_modules/.bin/eslint" ]; then cd "$d" && ./node_modules/.bin/eslint --format json --no-color "$f"; fi',
    ].join("; ");
    tasks.push(
      execSafe("docker", ["exec", containerName, "sh", "-c", eslintScript, "--", containerPath], process.cwd()).then(
        (res) => {
          const parsed = parseEslintJsonOutput(res.stdout);
          if (res.stdout.trim().startsWith("[")) tools.push("eslint");
          diagnostics.push(...parsed);
        },
      ),
    );

    if (ext === ".ts" || ext === ".tsx") {
      const tscLocateScript = [
        'f="$1"',
        'd="$(dirname "$f")"',
        'while [ "$d" != "/" ] && [ ! -f "$d/tsconfig.json" ]; do d="$(dirname "$d")"; done',
        'if [ -f "$d/tsconfig.json" ]; then',
        '  b="$d"',
        '  while [ "$b" != "/" ] && [ ! -x "$b/node_modules/.bin/tsc" ]; do b="$(dirname "$b")"; done',
        '  if [ -x "$b/node_modules/.bin/tsc" ]; then printf "%s\\t%s\\n" "$d" "$b/node_modules/.bin/tsc"; fi',
        'fi',
      ].join("; ");
      tasks.push(
        execSafe("docker", ["exec", containerName, "sh", "-c", tscLocateScript, "--", containerPath], process.cwd(), 5000).then(
          async (locRes) => {
            const line = locRes.stdout.trim().split(/\r?\n/)[0] || "";
            const [tsconfigDir = "", tscBin = ""] = line.split("\t");
            if (!tsconfigDir || !tscBin) return;
            const tscRes = await runTscCoalesced(`docker:${containerName}:${tsconfigDir}`, () =>
              execSafe(
                "docker",
                ["exec", "-w", tsconfigDir, containerName, tscBin, "--noEmit", "--pretty", "false", "-p", `${tsconfigDir}/tsconfig.json`],
                process.cwd(),
                15_000,
              ),
            );
            tools.push("tsc");
            diagnostics.push(...parseTscOutput(`${tscRes.stdout}\n${tscRes.stderr}`, containerPath, tsconfigDir));
          },
        ),
      );
    }

    await Promise.all(tasks);
  } else if (ext === ".py") {
    const res = await execSafe(
      "docker",
      ["exec", "-w", dir, containerName, "sh", "-c", 'command -v ruff >/dev/null 2>&1 && ruff check --output-format json "$1"', "--", containerPath],
      process.cwd(),
    );
    const parsed = parseRuffJsonOutput(res.stdout);
    if (res.stdout.trim().startsWith("[")) tools.push("ruff");
    diagnostics.push(...parsed);
  } else if (ext === ".sh" || ext === ".bash") {
    const res = await execSafe(
      "docker",
      ["exec", "-w", dir, containerName, "sh", "-c", 'command -v shellcheck >/dev/null 2>&1 && shellcheck -f json "$1"', "--", containerPath],
      process.cwd(),
    );
    const parsed = parseShellcheckJsonOutput(res.stdout);
    if (res.stdout.trim().startsWith("[")) tools.push("shellcheck");
    diagnostics.push(...parsed);
  }

  return { ok: true, diagnostics: dedupeDiagnostics(diagnostics), tools };
}

export async function lintLocalFile(rawFilePath: string): Promise<LocalFileLintResult> {
  if (!rawFilePath || !rawFilePath.trim()) {
    return { ok: true, diagnostics: [], tools: [] };
  }

  const dockerTarget = parseDockerFsUri(rawFilePath);
  if (dockerTarget) {
    return lintDockerFile(dockerTarget.containerName, dockerTarget.innerPath);
  }

  let resolved: string;
  try {
    resolved = resolveSafeLocalPath(rawFilePath);
  } catch (err: any) {
    return { ok: false, diagnostics: [], tools: [], error: err?.message || "Invalid file path." };
  }

  if (!fs.existsSync(resolved)) {
    return { ok: true, diagnostics: [], tools: [] };
  }

  const ext = path.extname(resolved).toLowerCase();
  const dir = path.dirname(resolved);
  const diagnostics: EditorDiagnostic[] = [];
  const tools: string[] = [];

  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
    const eslintBinName = process.platform === "win32" ? "eslint.cmd" : "eslint";
    const eslintBin = findNearestUp(dir, [path.join("node_modules", ".bin", eslintBinName)]);

    const tscBinName = process.platform === "win32" ? "tsc.cmd" : "tsc";
    const tsconfigPath =
      ext === ".ts" || ext === ".tsx" ? findNearestUp(dir, ["tsconfig.json"]) : null;
    const tscBin = tsconfigPath
      ? findNearestUp(path.dirname(tsconfigPath), [path.join("node_modules", ".bin", tscBinName)])
      : null;

    const tasks: Array<Promise<void>> = [];

    if (eslintBin) {
      const eslintCwd = path.resolve(path.dirname(eslintBin), "..", "..");
      tasks.push(
        execSafe(eslintBin, ["--format", "json", "--no-color", resolved], eslintCwd).then((res) => {
          if (res.stdout.trim().includes("[")) tools.push("eslint");
          diagnostics.push(...parseEslintJsonOutput(res.stdout));
        }),
      );
    }

    if (tscBin && tsconfigPath) {
      const tscCwd = path.dirname(tsconfigPath);
      tasks.push(
        runTscCoalesced(`host:${tsconfigPath}`, () =>
          execSafe(tscBin, ["--noEmit", "--pretty", "false", "-p", tsconfigPath], tscCwd, 15_000),
        ).then((res) => {
          tools.push("tsc");
          diagnostics.push(...parseTscOutput(`${res.stdout}\n${res.stderr}`, resolved, tscCwd));
        }),
      );
    }

    await Promise.all(tasks);
  } else if (ext === ".py") {
    const res = await execSafe("ruff", ["check", "--output-format", "json", resolved], dir);
    if (res.stdout.trim().startsWith("[")) {
      tools.push("ruff");
      diagnostics.push(...parseRuffJsonOutput(res.stdout));
    }
  } else if (ext === ".sh" || ext === ".bash") {
    const res = await execSafe("shellcheck", ["-f", "json", resolved], dir);
    if (res.stdout.trim().startsWith("[")) {
      tools.push("shellcheck");
      diagnostics.push(...parseShellcheckJsonOutput(res.stdout));
    }
  }

  return { ok: true, diagnostics: dedupeDiagnostics(diagnostics), tools };
}
