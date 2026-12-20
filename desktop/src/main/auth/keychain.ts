import fs from "node:fs";
import path from "node:path";
import type { DesktopAuthTokens } from "../../shared/bridge-types";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredSecretRecord {
  encrypted: boolean;
  payload: string;
  updatedAt: string;
}

type SecretVault = Record<string, StoredSecretRecord>;

/**
 * Stores per-profile auth tokens using Electron's OS-backed `safeStorage`
 * (macOS Keychain, Windows DPAPI, Linux libsecret) with restrictive file
 * permissions (0600) and graceful fallback when headless/minimal Linux lacks
 * a running Secret Service daemon.
 */
export class AuthKeychain {
  private readonly filePath: string;
  private readonly safeStorage?: SafeStorageAdapter;

  constructor(userDataDir: string, safeStorageAdapter?: SafeStorageAdapter) {
    this.filePath = path.join(userDataDir, "auth-vault.json");
    this.safeStorage = safeStorageAdapter;
  }

  private readVault(): SecretVault {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return parsed && typeof parsed === "object" ? (parsed as SecretVault) : {};
    } catch {
      return {};
    }
  }

  private writeVault(vault: SecretVault): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(vault, null, 2), { mode: 0o600 });
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Best effort on non-POSIX filesystems
    }
  }

  private canEncrypt(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  saveTokens(profileId: string, tokens: DesktopAuthTokens): { encrypted: boolean } {
    const vault = this.readVault();
    const serialized = JSON.stringify({
      token: tokens.token,
      refreshToken: tokens.refreshToken ?? null,
      userJson: tokens.userJson ?? null,
    });

    if (this.canEncrypt() && this.safeStorage) {
      const encryptedBuf = this.safeStorage.encryptString(serialized);
      vault[profileId] = {
        encrypted: true,
        payload: encryptedBuf.toString("base64"),
        updatedAt: new Date().toISOString(),
      };
      this.writeVault(vault);
      return { encrypted: true };
    }

    vault[profileId] = {
      encrypted: false,
      payload: Buffer.from(serialized, "utf8").toString("base64"),
      updatedAt: new Date().toISOString(),
    };
    this.writeVault(vault);
    return { encrypted: false };
  }

  getTokens(profileId: string): DesktopAuthTokens | null {
    const vault = this.readVault();
    const record = vault[profileId];
    if (!record || typeof record.payload !== "string") return null;

    try {
      let plain: string;
      if (record.encrypted) {
        if (!this.canEncrypt() || !this.safeStorage) return null;
        plain = this.safeStorage.decryptString(Buffer.from(record.payload, "base64"));
      } else {
        plain = Buffer.from(record.payload, "base64").toString("utf8");
      }
      const parsed = JSON.parse(plain) as Partial<DesktopAuthTokens>;
      if (!parsed.token) return null;
      return {
        token: String(parsed.token),
        refreshToken: parsed.refreshToken ? String(parsed.refreshToken) : null,
        userJson: parsed.userJson ? String(parsed.userJson) : null,
      };
    } catch {
      return null;
    }
  }

  clearTokens(profileId: string): void {
    const vault = this.readVault();
    if (profileId in vault) {
      delete vault[profileId];
      this.writeVault(vault);
    }
  }
}
