// Crash-safe JSON store for GitHub session state under ${PLUGIN_DATA}.
// The access token is written with mode 0600 and never leaves this module
// except through `getToken()`. No accounts, client IDs or keys are bundled.

import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_AUTH = {
  version: 1,
  method: null, // "pat" | "device" | null
  token: "",
  login: "",
  name: "",
  avatarUrl: "",
  htmlUrl: "",
  scopes: [],
  tokenType: "unknown", // "classic" | "fine-grained" | "unknown"
  tokenExpiresAt: "",
  oauthClientId: "",
  signedInAt: 0,
};

export class AuthStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.file = path.join(this.dataDir, "auth.json");
    this.data = structuredClone(DEFAULT_AUTH);
    this._writeQueue = Promise.resolve();
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await readFile(this.file, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        this.data = { ...structuredClone(DEFAULT_AUTH), ...parsed };
        if (!Array.isArray(this.data.scopes)) this.data.scopes = [];
      }
    } catch (err) {
      if (!err || err.code !== "ENOENT") {
        // Corrupt store: start signed out instead of crashing the server.
        this.data = structuredClone(DEFAULT_AUTH);
      }
    }
    return this;
  }

  getToken() {
    return String(this.data.token || "");
  }

  isSignedIn() {
    return Boolean(this.data.token);
  }

  save() {
    const snapshot = structuredClone(this.data);
    const task = this._writeQueue.then(async () => {
      await mkdir(this.dataDir, { recursive: true });
      const tmp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(snapshot, null, 2), { encoding: "utf8", mode: 0o600 });
      try { await chmod(tmp, 0o600); } catch { /* Windows ignores POSIX chmod */ }
      try {
        await rename(tmp, this.file);
      } catch (err) {
        await unlink(tmp).catch(() => {});
        throw err;
      }
    });
    this._writeQueue = task.catch(() => {});
    return task;
  }

  async setSession({ token, method, login, name, avatarUrl, htmlUrl, scopes, tokenType, tokenExpiresAt }) {
    Object.assign(this.data, {
      token: String(token || ""),
      method: method || null,
      login: String(login || ""),
      name: String(name || ""),
      avatarUrl: String(avatarUrl || ""),
      htmlUrl: String(htmlUrl || ""),
      scopes: Array.isArray(scopes) ? scopes.slice() : [],
      tokenType: tokenType || "unknown",
      tokenExpiresAt: String(tokenExpiresAt || ""),
      signedInAt: Date.now(),
    });
    await this.save();
    return this.toPublic();
  }

  async updateProfile({ login, name, avatarUrl, htmlUrl, scopes, tokenType, tokenExpiresAt }) {
    const next = {
      login: String(login ?? this.data.login ?? ""),
      name: String(name ?? this.data.name ?? ""),
      avatarUrl: String(avatarUrl ?? this.data.avatarUrl ?? ""),
      htmlUrl: String(htmlUrl ?? this.data.htmlUrl ?? ""),
      scopes: Array.isArray(scopes) ? scopes.slice() : this.data.scopes,
      tokenType: tokenType || this.data.tokenType,
      tokenExpiresAt: String(tokenExpiresAt ?? this.data.tokenExpiresAt ?? ""),
    };
    const changed = Object.keys(next).some((k) => JSON.stringify(next[k]) !== JSON.stringify(this.data[k]));
    if (!changed) return false;
    Object.assign(this.data, next);
    await this.save();
    return true;
  }

  async setClientId(clientId) {
    this.data.oauthClientId = String(clientId || "");
    await this.save();
  }

  async clearSession() {
    Object.assign(this.data, {
      method: null,
      token: "",
      login: "",
      name: "",
      avatarUrl: "",
      htmlUrl: "",
      scopes: [],
      tokenType: "unknown",
      tokenExpiresAt: "",
      signedInAt: 0,
    });
    await this.save();
  }

  // Safe projection for the UI: never includes the token or any secret.
  toPublic() {
    return {
      method: this.data.method,
      login: this.data.login,
      name: this.data.name,
      avatarUrl: this.data.avatarUrl,
      htmlUrl: this.data.htmlUrl,
      scopes: this.data.scopes.slice(),
      tokenType: this.data.tokenType,
      tokenExpiresAt: this.data.tokenExpiresAt,
      signedInAt: this.data.signedInAt,
    };
  }
}
