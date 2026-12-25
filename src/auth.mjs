// GitHub authentication: OAuth Device Flow (user-supplied OAuth App client ID,
// no client secret involved) and Personal Access Token.
// Nothing is bundled: there is no default client id, token or account.

import { GitHubClient, GitHubError } from "./githubClient.mjs";

const DEVICE_CODE_URL = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
const DEVICE_SCOPE = "repo read:org read:user";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const DEVICE_CLIENT_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

function cleanClientId(v) {
  const s = String(v || "").trim();
  if (!s || /^\$\{[^}]+\}$/.test(s)) return "";
  return s;
}

export class GitHubAuthManager {
  constructor({ store, logger, fetchImpl = globalThis.fetch, env = process.env, onAuthChanged = null } = {}) {
    this.store = store;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.env = env;
    this.onAuthChanged = onAuthChanged;
    this.pending = null; // active device flow: { deviceCode, userCode, verificationUri, expiresAt, interval, clientId, timer }
    this.client = new GitHubClient({ getToken: () => this.store.getToken(), fetchImpl, logger });
  }

  resolveClientId(override) {
    return (
      cleanClientId(override) ||
      cleanClientId(this.store?.data?.oauthClientId) ||
      cleanClientId(this.env?.GITHUB_OAUTH_CLIENT_ID || this.env?.LARRY_GITHUB_OAUTH_CLIENT_ID) ||
      ""
    );
  }

  getStatus() {
    const signedIn = this.store.isSignedIn();
    const pending = this.pending && this.pending.expiresAt > Date.now() ? this.pending : null;
    return {
      signedIn,
      account: signedIn ? this.store.toPublic() : null,
      hasClientId: Boolean(this.resolveClientId()),
      pendingDevice: pending
        ? {
            userCode: pending.userCode,
            verificationUri: pending.verificationUri,
            expiresAt: pending.expiresAt,
            interval: pending.interval,
          }
        : null,
    };
  }

  /* ---------- PAT ---------- */

  async signInWithToken(rawToken) {
    const token = String(rawToken || "").trim();
    if (!token) throw new Error("Token is required.");
    const probe = new GitHubClient({ getToken: () => token, fetchImpl: this.fetchImpl, logger: this.logger });
    let info;
    try {
      info = await probe.getAuthedUser();
    } catch (err) {
      if (err instanceof GitHubError) throw new Error(err.message);
      throw err;
    }
    const u = info.user || {};
    const session = await this.store.setSession({
      token,
      method: "pat",
      login: u.login || "",
      name: u.name || "",
      avatarUrl: u.avatar_url || "",
      htmlUrl: u.html_url || "",
      scopes: info.scopes || [],
      tokenType: info.tokenType,
      tokenExpiresAt: "",
    });
    this.logger?.addSecret?.(token);
    this.client.clearCache();
    this.client = new GitHubClient({ getToken: () => this.store.getToken(), fetchImpl: this.fetchImpl, logger: this.logger });
    this.onAuthChanged?.();
    this.logger?.info?.("auth.pat_signed_in", { login: session.login });
    return session;
  }

  /* ---------- Device Flow ---------- */

  async startDeviceFlow(rawClientId) {
    const clientId = this.resolveClientId(rawClientId);
    if (!clientId) {
      throw new Error("GITHUB_CLIENT_ID_REQUIRED");
    }
    if (!DEVICE_CLIENT_ID_RE.test(clientId)) {
      throw new Error("GITHUB_CLIENT_ID_INVALID");
    }
    this.cancelDeviceFlow();

    const res = await this.fetchImpl(DEVICE_CODE_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "larry-agent-github-plugin",
      },
      body: new URLSearchParams({ client_id: clientId, scope: DEVICE_SCOPE }).toString(),
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok || !data || data.error) {
      const code = data?.error || `http_${res.status}`;
      if (code === "unauthorized_client" || code === "unsupported_grant_type" || res.status === 404) {
        throw new Error("GITHUB_CLIENT_ID_INVALID");
      }
      if (code === "device_flow_disabled") throw new Error("GITHUB_DEVICE_FLOW_DISABLED");
      throw new Error(`GitHub device code request failed: ${data?.error_description || code}`);
    }
    // Only persist a client id that GitHub accepted.
    await this.store.setClientId(clientId);

    const interval = Math.max(5, Number(data.interval || 5));
    this.pending = {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri || "https://github.com/login/device",
      expiresAt: Date.now() + Number(data.expires_in || 900) * 1000,
      interval,
      clientId,
      timer: null,
      lastError: "",
    };
    this.logger?.info?.("auth.device_flow_started", { expiresIn: data.expires_in || 900 });
    this._schedulePoll();
    return this.getStatus().pendingDevice;
  }

  _schedulePoll() {
    const p = this.pending;
    if (!p) return;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => { void this._pollOnce(); }, p.interval * 1000);
    p.timer.unref?.();
  }

  async _pollOnce() {
    const p = this.pending;
    if (!p) return;
    if (p.expiresAt <= Date.now()) {
      this.pending = null;
      this.logger?.info?.("auth.device_flow_expired");
      return;
    }
    try {
      const res = await this.fetchImpl(ACCESS_TOKEN_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "larry-agent-github-plugin",
        },
        body: new URLSearchParams({
          client_id: p.clientId,
          device_code: p.deviceCode,
          grant_type: DEVICE_GRANT_TYPE,
        }).toString(),
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (data?.access_token) {
        const token = String(data.access_token);
        const scopeList = String(data.scope || "").split(",").map((s) => s.trim()).filter(Boolean);
        this.pending = null;
        await this._finishDeviceSignIn(token, scopeList);
        return;
      }
      const err = data?.error || "";
      if (err === "authorization_pending" || err === "slow_down") {
        if (err === "slow_down") p.interval = Math.min(60, p.interval + 5);
      } else if (err === "expired_token" || err === "access_denied" || err === "unsupported_grant_type" || err === "incorrect_client_credentials") {
        p.lastError = err;
        this.pending = null;
        this.logger?.info?.("auth.device_flow_ended", { error: err });
        return;
      }
    } catch (err) {
      p.lastError = err?.message || String(err);
    }
    if (this.pending === p) this._schedulePoll();
  }

  async _finishDeviceSignIn(token, scopes) {
    const probe = new GitHubClient({ getToken: () => token, fetchImpl: this.fetchImpl, logger: this.logger });
    let user = {};
    try {
      const { data } = await probe._request("https://api.github.com/user");
      user = data || {};
    } catch {
      user = {};
    }
    if (!user.login) {
      this.logger?.warn?.("auth.device_flow_user_fetch_failed");
      return;
    }
    const session = await this.store.setSession({
      token,
      method: "device",
      login: user.login || "",
      name: user.name || "",
      avatarUrl: user.avatar_url || "",
      htmlUrl: user.html_url || "",
      scopes,
      tokenType: "classic",
      tokenExpiresAt: "",
    });
    this.logger?.addSecret?.(token);
    this.client.clearCache();
    this.client = new GitHubClient({ getToken: () => this.store.getToken(), fetchImpl: this.fetchImpl, logger: this.logger });
    this.onAuthChanged?.();
    this.logger?.info?.("auth.device_signed_in", { login: session.login });
  }

  cancelDeviceFlow() {
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending = null;
      this.logger?.info?.("auth.device_flow_cancelled");
    }
  }

  // User-triggered immediate check ("I authorized — check now").
  async pollDeviceNow() {
    if (this.pending) await this._pollOnce();
    return this.getStatus();
  }

  async signOut() {
    this.cancelDeviceFlow();
    await this.store.clearSession();
    this.client.clearCache();
    this.onAuthChanged?.();
    this.logger?.info?.("auth.signed_out");
  }

  /* ---------- Session refresh (validates token against /user) ---------- */

  async refreshProfile() {
    if (!this.store.isSignedIn()) throw new Error("Not signed in.");
    const info = await this.client.getAuthedUser().catch((err) => {
      if (err instanceof GitHubError && err.status === 401) {
        throw new Error("TOKEN_INVALID");
      }
      throw err;
    });
    const u = info.user || {};
    const scopes = info.scopes || this.store.data.scopes;
    const tokenType = info.scopes == null ? "fine-grained" : "classic";
    const changed = await this.store.updateProfile({
      login: u.login || this.store.data.login,
      name: u.name || "",
      avatarUrl: u.avatar_url || "",
      htmlUrl: u.html_url || "",
      scopes,
      tokenType,
      tokenExpiresAt: this.store.data.tokenExpiresAt,
    });
    if (changed) this.onAuthChanged?.();
    return this.store.toPublic();
  }

  dispose() {
    this.cancelDeviceFlow();
  }
}
