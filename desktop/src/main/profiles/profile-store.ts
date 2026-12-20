import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { ServerConnectionTestResult, ServerProfile } from "../../shared/bridge-types";

const BUILTIN_PROFILES: ServerProfile[] = [
  {
    id: "cloud",
    name: "Neuron Runner Cloud",
    kind: "cloud",
    apiUrl: process.env.NR_DEFAULT_CLOUD_API_URL || "https://api.neuronrunner.com",
    googleClientId: process.env.NR_DEFAULT_GOOGLE_CLIENT_ID || "",
    turnstileSiteKey: process.env.NR_DEFAULT_TURNSTILE_SITE_KEY || "",
    isBuiltIn: true,
    createdAt: "2025-01-01T00:00:00.000Z",
  },
  {
    id: "local",
    name: "Local Runtime (Docker)",
    kind: "local",
    apiUrl: process.env.NR_LOCAL_API_URL || "http://127.0.0.1:8000",
    googleClientId: "",
    turnstileSiteKey: "",
    isBuiltIn: true,
    createdAt: "2025-01-01T00:00:00.000Z",
  },
];

interface PersistedProfiles {
  activeProfileId: string;
  profiles: ServerProfile[];
}

export function normalizeApiUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Server URL cannot be empty.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format. Include http:// or https://.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Server URL must start with http:// or https://.");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export class ProfileStore {
  private readonly filePath: string;
  private state: PersistedProfiles;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, "profiles.json");
    this.state = this.load();
  }

  private load(): PersistedProfiles {
    const defaults: PersistedProfiles = {
      activeProfileId: process.env.NR_INITIAL_PROFILE_ID || "cloud",
      profiles: BUILTIN_PROFILES.map((p) => ({ ...p })),
    };

    if (!fs.existsSync(this.filePath)) {
      return defaults;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<PersistedProfiles>;
      const stored = Array.isArray(raw.profiles) ? raw.profiles : [];
      const merged: ServerProfile[] = [];
      const seen = new Set<string>();

      for (const builtIn of BUILTIN_PROFILES) {
        const existing = stored.find((item) => item?.id === builtIn.id);
        merged.push({
          ...builtIn,
          ...(existing
            ? {
                name: existing.name || builtIn.name,
                apiUrl: existing.apiUrl || builtIn.apiUrl,
                googleClientId: existing.googleClientId ?? builtIn.googleClientId,
                turnstileSiteKey: existing.turnstileSiteKey ?? builtIn.turnstileSiteKey,
              }
            : {}),
          isBuiltIn: true,
        });
        seen.add(builtIn.id);
      }

      for (const item of stored) {
        if (!item || typeof item.id !== "string" || seen.has(item.id)) continue;
        try {
          merged.push({
            id: item.id,
            name: String(item.name || "Self-Hosted").slice(0, 80),
            kind: item.kind === "local" || item.kind === "cloud" ? item.kind : "self-hosted",
            apiUrl: normalizeApiUrl(String(item.apiUrl || "")),
            googleClientId: item.googleClientId ? String(item.googleClientId) : "",
            turnstileSiteKey: item.turnstileSiteKey ? String(item.turnstileSiteKey) : "",
            isBuiltIn: false,
            createdAt: item.createdAt || new Date().toISOString(),
          });
          seen.add(item.id);
        } catch {
          // Skip malformed persisted entry
        }
      }

      const activeId =
        typeof raw.activeProfileId === "string" && merged.some((p) => p.id === raw.activeProfileId)
          ? raw.activeProfileId
          : defaults.activeProfileId;

      return { activeProfileId: activeId, profiles: merged };
    } catch {
      return defaults;
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), { mode: 0o600 });
  }

  list(): { profiles: ServerProfile[]; activeProfileId: string } {
    return {
      profiles: this.state.profiles.map((p) => ({ ...p })),
      activeProfileId: this.state.activeProfileId,
    };
  }

  getActive(): ServerProfile {
    const found = this.state.profiles.find((p) => p.id === this.state.activeProfileId);
    return found ? { ...found } : { ...this.state.profiles[0] };
  }

  setActive(profileId: string): ServerProfile {
    const found = this.state.profiles.find((p) => p.id === profileId);
    if (!found) {
      throw new Error(`Profile '${profileId}' not found.`);
    }
    this.state.activeProfileId = found.id;
    this.save();
    return { ...found };
  }

  upsert(input: Omit<ServerProfile, "id" | "createdAt"> & { id?: string }): ServerProfile {
    const name = input.name.trim();
    if (!name) throw new Error("Profile name is required.");
    const apiUrl = normalizeApiUrl(input.apiUrl);

    if (input.id) {
      const idx = this.state.profiles.findIndex((p) => p.id === input.id);
      if (idx !== -1) {
        const current = this.state.profiles[idx];
        const updated: ServerProfile = {
          ...current,
          name: name.slice(0, 80),
          apiUrl,
          kind: current.isBuiltIn ? current.kind : input.kind,
          googleClientId: input.googleClientId?.trim() || "",
          turnstileSiteKey: input.turnstileSiteKey?.trim() || "",
        };
        this.state.profiles[idx] = updated;
        this.save();
        return { ...updated };
      }
    }

    const created: ServerProfile = {
      id: input.id || `srv_${crypto.randomBytes(6).toString("hex")}`,
      name: name.slice(0, 80),
      kind: input.kind || "self-hosted",
      apiUrl,
      googleClientId: input.googleClientId?.trim() || "",
      turnstileSiteKey: input.turnstileSiteKey?.trim() || "",
      isBuiltIn: false,
      createdAt: new Date().toISOString(),
    };
    this.state.profiles.push(created);
    this.save();
    return { ...created };
  }

  remove(profileId: string): void {
    const target = this.state.profiles.find((p) => p.id === profileId);
    if (!target) throw new Error("Profile not found.");
    if (target.isBuiltIn) throw new Error("Built-in profiles cannot be removed.");
    this.state.profiles = this.state.profiles.filter((p) => p.id !== profileId);
    if (this.state.activeProfileId === profileId) {
      this.state.activeProfileId = "cloud";
    }
    this.save();
  }

  async testConnection(rawApiUrl: string): Promise<ServerConnectionTestResult> {
    let baseUrl: string;
    try {
      baseUrl = normalizeApiUrl(rawApiUrl);
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: 0,
        url: rawApiUrl,
        message: err?.message || "Invalid URL",
      };
    }

    const candidates = [`${baseUrl}/health/`, `${baseUrl}/api/health/`, `${baseUrl}/`];
    const start = Date.now();
    let lastError = "Server unreachable";

    for (const url of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(url, {
          method: "GET",
          signal: controller.signal,
          headers: { Accept: "application/json, text/plain, */*" },
        });
        clearTimeout(timer);
        const latencyMs = Date.now() - start;
        if (res.status < 500) {
          return {
            ok: true,
            status: res.status,
            latencyMs,
            url,
            message: `Reachable (HTTP ${res.status}, ${latencyMs} ms)`,
          };
        }
        lastError = `HTTP ${res.status}`;
      } catch (err: any) {
        clearTimeout(timer);
        lastError = err?.name === "AbortError" ? "Connection timed out (5s)" : err?.message || "Connection failed";
      }
    }

    return {
      ok: false,
      latencyMs: Date.now() - start,
      url: baseUrl,
      message: lastError,
    };
  }
}
