import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type {
  HarnessQuotaBucket,
  HarnessQuotaGroup,
  HarnessQuotaSnapshot,
  LocalAgentTarget,
} from "../../shared/bridge-types";
import { buildDockerPath, isManagedContainerName } from "../local-runtime/docker-runtime";

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const CACHE_TTL_MS = 45_000;

const quotaCache = new Map<string, { snapshot: HarnessQuotaSnapshot; expiresAt: number }>();

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function normalizeProvider(raw: string): HarnessQuotaSnapshot["provider"] | null {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "antigravity" || value === "antigravity_sub") return "antigravity_sub";
  if (value === "codex" || value === "openai_sub") return "openai_sub";
  if (value === "claude" || value === "claude_code" || value === "anthropic_sub") return "anthropic_sub";
  if (value === "opencode" || value === "opencode_sub") return "opencode_sub";
  if (value === "neuron") return "neuron";
  return null;
}

function formatWindowLabel(windowValue?: string, fallbackName?: string): string {
  const w = String(windowValue || "").trim().toLowerCase();
  const n = String(fallbackName || "").trim().toLowerCase();
  if (w === "5h" || n.includes("five hour") || n.includes("5-hour") || n.includes("5h")) return "5h";
  if (w === "weekly" || w === "7d" || n.includes("weekly") || n.includes("7-day") || n.includes("7d")) return "Weekly";
  if (w === "daily" || w === "24h" || n.includes("daily")) return "Daily";
  return fallbackName?.trim() || windowValue?.trim() || "Limit";
}

function formatMinutesLabel(minutes?: number): { window: string; label: string } {
  if (!Number.isFinite(minutes) || !minutes || minutes <= 0) {
    return { window: "limit", label: "Limit" };
  }
  if (minutes >= 10000) {
    return { window: "weekly", label: "Weekly" };
  }
  if (minutes >= 1400) {
    const days = Math.round(minutes / 1440);
    return { window: `${days}d`, label: days === 7 ? "Weekly" : `${days}d` };
  }
  if (minutes >= 60) {
    const hours = Math.round(minutes / 60);
    return { window: `${hours}h`, label: `${hours}h` };
  }
  return { window: `${Math.round(minutes)}m`, label: `${Math.round(minutes)}m` };
}

function toIsoIfValid(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const d = new Date(raw.trim());
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

/**
 * Parse output from `agy usage --json` (or plain `agy usage` TSV fallback).
 */
export function parseAntigravityUsageOutput(rawOutput: string): {
  groups: HarnessQuotaGroup[];
  source: string;
} {
  const cleaned = String(rawOutput || "").replace(ANSI_RE, "").trim();
  if (!cleaned) return { groups: [], source: "agy_cli" };

  const braceIdx = cleaned.indexOf("{");
  if (braceIdx !== -1) {
    try {
      const parsed = JSON.parse(cleaned.slice(braceIdx)) as Record<string, any>;
      const rawGroups = parsed?.command?.data?.groups ?? parsed?.data?.groups ?? parsed?.groups;
      if (Array.isArray(rawGroups)) {
        const groups: HarnessQuotaGroup[] = [];
        for (const group of rawGroups) {
          if (!group || typeof group !== "object") continue;
          const name = String(group.name || "").trim();
          const rawBuckets = Array.isArray(group.buckets) ? group.buckets : [];
          const buckets: HarnessQuotaBucket[] = [];
          for (const bucket of rawBuckets) {
            if (!bucket || typeof bucket !== "object") continue;
            const frac =
              typeof bucket.remaining_fraction === "number"
                ? bucket.remaining_fraction
                : typeof bucket.remainingFraction === "number"
                  ? bucket.remainingFraction
                  : null;
            if (frac === null || !Number.isFinite(frac)) continue;
            const windowStr = String(bucket.window || "").trim() || undefined;
            buckets.push({
              id: String(bucket.id || `${name}-${windowStr || buckets.length}`),
              label: formatWindowLabel(windowStr, String(bucket.name || "")),
              window: windowStr,
              remainingPercent: clampPercent(frac * 100),
              resetAt: toIsoIfValid(bucket.reset_time ?? bucket.resetTime),
              description: typeof bucket.description === "string" ? bucket.description : undefined,
            });
          }
          // Sort shorter windows (5h) before weekly so the primary bar comes first.
          buckets.sort((a, b) => {
            const rank = (bkt: HarnessQuotaBucket) =>
              bkt.window === "5h" || bkt.label === "5h" ? 0 : bkt.window === "weekly" || bkt.label === "Weekly" ? 1 : 2;
            return rank(a) - rank(b);
          });
          if (name && buckets.length > 0) {
            groups.push({
              name,
              modelsHint: typeof group.description === "string" ? group.description : undefined,
              buckets,
            });
          }
        }
        if (groups.length > 0) {
          return { groups, source: "agy_cli" };
        }
      }
    } catch {
      // Fall through to TSV parser below.
    }
  }

  // Tab-separated fallback: `Group\tLimit Name\t95%\t2027-01-01T16:35:50Z`
  const byGroup = new Map<string, HarnessQuotaBucket[]>();
  for (const line of cleaned.split(/\r?\n/)) {
    const parts = line.split("\t").map((s) => s.trim());
    if (parts.length < 3) continue;
    const [groupName, limitName, pctStr, resetStr] = parts;
    const pctMatch = pctStr.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!groupName || !pctMatch) continue;
    const pct = clampPercent(Number(pctMatch[1]));
    const label = formatWindowLabel(undefined, limitName);
    const list = byGroup.get(groupName) || [];
    list.push({
      id: `${groupName}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      label,
      window: label.toLowerCase(),
      remainingPercent: pct,
      resetAt: toIsoIfValid(resetStr),
    });
    byGroup.set(groupName, list);
  }
  const groups: HarnessQuotaGroup[] = Array.from(byGroup.entries()).map(([name, buckets]) => ({
    name,
    buckets: buckets.sort((a, b) => (a.label === "5h" ? -1 : b.label === "5h" ? 1 : 0)),
  }));
  return { groups, source: "agy_cli" };
}

/**
 * Parse Codex session `rate_limits` payload into normalized quota groups.
 */
export function parseCodexRateLimits(
  rateLimits: unknown,
  nowMs: number = Date.now(),
): { groups: HarnessQuotaGroup[]; planLabel: string | null } {
  if (!rateLimits || typeof rateLimits !== "object") {
    return { groups: [], planLabel: null };
  }
  const rl = rateLimits as Record<string, any>;
  const buckets: HarnessQuotaBucket[] = [];

  for (const [key, fallbackMinutes] of [
    ["primary", 300],
    ["secondary", 10080],
  ] as const) {
    const entry = rl[key];
    if (!entry || typeof entry !== "object") continue;
    const used = Number(entry.used_percent);
    if (!Number.isFinite(used)) continue;
    const windowMinutes = Number(entry.window_minutes) || fallbackMinutes;
    const { window: win, label } = formatMinutesLabel(windowMinutes);
    const resetIso = toIsoIfValid(entry.resets_at);
    const isExpired = Boolean(resetIso && Date.parse(resetIso) <= nowMs);
    buckets.push({
      id: `codex-${key}`,
      label,
      window: win,
      remainingPercent: isExpired ? 100 : clampPercent(100 - used),
      resetAt: isExpired ? null : resetIso,
    });
  }

  const rawPlan = typeof rl.plan_type === "string" ? rl.plan_type.trim() : "";
  const planLabel = rawPlan ? rawPlan.charAt(0).toUpperCase() + rawPlan.slice(1) : null;
  if (buckets.length === 0) return { groups: [], planLabel };

  return {
    groups: [
      {
        name: planLabel ? `Codex (${planLabel})` : "Codex",
        buckets,
      },
    ],
    planLabel,
  };
}

/**
 * Parse Claude OAuth usage response (`/api/oauth/usage`).
 */
export function parseClaudeUsagePayload(
  payload: unknown,
  nowMs: number = Date.now(),
): { groups: HarnessQuotaGroup[]; planLabel: string | null } {
  if (!payload || typeof payload !== "object") {
    return { groups: [], planLabel: null };
  }
  const data = payload as Record<string, any>;
  const buckets: HarnessQuotaBucket[] = [];

  const entries: Array<[string, string, string]> = [
    ["five_hour", "5h", "5h"],
    ["seven_day", "weekly", "Weekly"],
  ];

  for (const [field, win, label] of entries) {
    const raw = data[field];
    if (!raw || typeof raw !== "object") continue;
    const util = Number(raw.utilization);
    if (!Number.isFinite(util)) continue;
    const resetIso = toIsoIfValid(raw.resets_at);
    const isExpired = Boolean(resetIso && Date.parse(resetIso) <= nowMs);
    buckets.push({
      id: `claude-${field}`,
      label,
      window: win,
      remainingPercent: isExpired ? 100 : clampPercent(100 - util),
      resetAt: isExpired ? null : resetIso,
    });
  }

  if (buckets.length === 0) return { groups: [], planLabel: null };
  return {
    groups: [{ name: "Claude Code", buckets }],
    planLabel: null,
  };
}

function buildEnrichedHostPath(): string {
  const home = os.homedir();
  const extras = [
    path.join(home, ".gemini", "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".local", "bin"),
    path.join(home, ".npm-global", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const current = process.env.PATH || "";
  return [...extras, current].filter(Boolean).join(path.delimiter);
}

function execPromise(
  file: string,
  args: string[],
  options: { timeout: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        timeout: options.timeout,
        maxBuffer: 1024 * 1024,
        encoding: "utf8",
        env: options.env,
      },
      (err, stdout, stderr) => {
        resolve({
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
          ok: !err,
        });
      }
    );
  });
}

const CONTAINER_PATH_PREFIX =
  'PATH="$HOME/.gemini/bin:$HOME/.opencode/bin:$HOME/.local/bin:$HOME/.npm-global/bin:/root/.gemini/bin:/root/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"';

async function runInDocker(containerName: string, shellCommand: string, timeout = 8000): Promise<string> {
  if (!isManagedContainerName(containerName)) return "";
  const res = await execPromise(
    "docker",
    ["exec", containerName, "sh", "-lc", `${CONTAINER_PATH_PREFIX} ${shellCommand}`],
    {
      timeout,
      env: { ...process.env, PATH: buildDockerPath(process.env.PATH || "") },
    }
  );
  return res.stdout;
}

function findLatestCodexRateLimitsOnHost(codexHome?: string): unknown | null {
  const baseDir = codexHome || process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const sessionsDir = path.join(baseDir, "sessions");
  if (!fs.existsSync(sessionsDir)) return null;

  const files: Array<{ filePath: string; mtimeMs: number }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const stat = fs.statSync(full);
          files.push({ filePath: full, mtimeMs: stat.mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  };
  walk(sessionsDir, 0);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const { filePath } of files.slice(0, 6)) {
    try {
      const stat = fs.statSync(filePath);
      // Read up to the last 256 KB to keep lookup instant even on huge transcripts.
      const readSize = Math.min(stat.size, 256 * 1024);
      const fd = fs.openSync(filePath, "r");
      const buf = Buffer.alloc(readSize);
      try {
        fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
      } finally {
        fs.closeSync(fd);
      }
      const lines = buf.toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i];
        if (!line || !line.includes("rate_limits")) continue;
        try {
          const parsed = JSON.parse(line);
          const rl = parsed?.payload?.rate_limits ?? parsed?.rate_limits;
          if (rl && typeof rl === "object" && (rl.primary || rl.secondary)) {
            return rl;
          }
        } catch {
          // ignore truncated first line
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

const DOCKER_CODEX_QUOTA_SCRIPT = `python3 -c '
import glob, json, os
files = sorted(glob.glob(os.path.expanduser("~/.codex/sessions/*/*/*/*.jsonl")), key=lambda p: os.path.getmtime(p), reverse=True)
for f in files[:6]:
    try:
        with open(f, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            fh.seek(max(0, size - 262144))
            data = fh.read().decode("utf-8", "ignore")
        for line in reversed(data.splitlines()):
            if "rate_limits" not in line:
                continue
            d = json.loads(line)
            rl = (d.get("payload") or {}).get("rate_limits") or d.get("rate_limits")
            if isinstance(rl, dict) and (rl.get("primary") or rl.get("secondary")):
                print(json.dumps(rl))
                raise SystemExit(0)
    except Exception:
        pass
' 2>/dev/null`;

async function fetchClaudeOAuthUsage(accessToken: string): Promise<unknown | null> {
  if (!accessToken.trim()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readClaudeAccessTokenFromHost(): string | null {
  const candidates = [
    path.join(os.homedir(), ".claude", ".credentials.json"),
    path.join(os.homedir(), ".config", "claude", "credentials.json"),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const token = parsed?.claudeAiOauth?.accessToken || parsed?.accessToken;
      if (typeof token === "string" && token.trim().length >= 12) {
        return token.trim();
      }
    } catch {
      // ignore
    }
  }
  return null;
}

const DOCKER_CLAUDE_QUOTA_SCRIPT = `python3 -c '
import json, os, urllib.request
for rel in ("~/.claude/.credentials.json", "~/.config/claude/credentials.json"):
    p = os.path.expanduser(rel)
    if not os.path.isfile(p):
        continue
    try:
        d = json.load(open(p))
        tok = (d.get("claudeAiOauth") or {}).get("accessToken") or d.get("accessToken")
        if not tok:
            continue
        req = urllib.request.Request(
            "https://api.anthropic.com/api/oauth/usage",
            headers={"Authorization": "Bearer " + tok, "Accept": "application/json", "anthropic-beta": "oauth-2025-04-20"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            print(resp.read().decode("utf-8", "ignore"))
            raise SystemExit(0)
    except Exception:
        pass
' 2>/dev/null`;

export async function fetchLocalHarnessQuota(
  rawProvider: string,
  target?: LocalAgentTarget | null,
  options?: { forceRefresh?: boolean }
): Promise<HarnessQuotaSnapshot> {
  const provider = normalizeProvider(rawProvider);
  const fetchedAt = new Date().toISOString();
  if (!provider || provider === "neuron" || provider === "opencode_sub") {
    return {
      ok: false,
      provider: provider || "neuron",
      source: "unavailable",
      groups: [],
      fetchedAt,
    };
  }

  const containerName =
    target?.kind === "docker" && target.containerName && isManagedContainerName(target.containerName)
      ? target.containerName
      : null;
  const cacheKey = `${provider}:${containerName || "host"}`;

  if (!options?.forceRefresh) {
    const cached = quotaCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.snapshot;
    }
  }

  let snapshot: HarnessQuotaSnapshot = {
    ok: false,
    provider,
    source: "unavailable",
    groups: [],
    fetchedAt,
  };

  try {
    if (provider === "antigravity_sub") {
      let stdout = "";
      if (containerName) {
        stdout = await runInDocker(containerName, "agy usage --json", 8000);
      }
      let parsed = parseAntigravityUsageOutput(stdout);
      if (parsed.groups.length === 0) {
        // Fallback to host agy CLI (credentials are mirrored with Local Docker containers).
        const hostRes = await execPromise("agy", ["usage", "--json"], {
          timeout: 8000,
          env: { ...process.env, PATH: buildEnrichedHostPath() },
        });
        parsed = parseAntigravityUsageOutput(hostRes.stdout);
      }
      if (parsed.groups.length > 0) {
        snapshot = {
          ok: true,
          provider,
          source: parsed.source,
          groups: parsed.groups,
          fetchedAt,
        };
      }
    } else if (provider === "openai_sub") {
      let rawRl: unknown = null;
      if (containerName) {
        const out = await runInDocker(containerName, DOCKER_CODEX_QUOTA_SCRIPT, 5000);
        if (out.trim()) {
          try {
            rawRl = JSON.parse(out.trim());
          } catch {
            rawRl = null;
          }
        }
      }
      if (!rawRl) {
        rawRl = findLatestCodexRateLimitsOnHost();
      }
      const parsed = parseCodexRateLimits(rawRl);
      if (parsed.groups.length > 0) {
        snapshot = {
          ok: true,
          provider,
          source: "codex_sessions",
          planLabel: parsed.planLabel,
          groups: parsed.groups,
          fetchedAt,
        };
      }
    } else if (provider === "anthropic_sub") {
      let rawUsage: unknown = null;
      if (containerName) {
        const out = await runInDocker(containerName, DOCKER_CLAUDE_QUOTA_SCRIPT, 6000);
        if (out.trim()) {
          try {
            rawUsage = JSON.parse(out.trim());
          } catch {
            rawUsage = null;
          }
        }
      }
      if (!rawUsage) {
        const token = readClaudeAccessTokenFromHost();
        if (token) {
          rawUsage = await fetchClaudeOAuthUsage(token);
        }
      }
      const parsed = parseClaudeUsagePayload(rawUsage);
      if (parsed.groups.length > 0) {
        snapshot = {
          ok: true,
          provider,
          source: "claude_oauth",
          planLabel: parsed.planLabel,
          groups: parsed.groups,
          fetchedAt,
        };
      }
    }
  } catch (err: any) {
    snapshot = {
      ok: false,
      provider,
      source: "error",
      groups: [],
      fetchedAt,
      error: err?.message || "Failed to fetch quota.",
    };
  }

  quotaCache.set(cacheKey, {
    snapshot,
    expiresAt: Date.now() + (snapshot.ok ? CACHE_TTL_MS : 10_000),
  });
  return snapshot;
}
