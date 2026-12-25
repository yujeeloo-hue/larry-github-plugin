// Thin loopback JSON-RPC 2.0 client for Larry Agent Host RPC.
// Never persists tokens or endpoint details to disk.

const DEFAULT_TIMEOUT_MS = 10000;

export class HostError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HostError";
    this.code = code;
  }
}

export function normalizeHostRpcUrl(rawUrl) {
  const clean = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  return clean.endsWith("/rpc") ? clean : `${clean}/rpc`;
}

export class HostRpcClient {
  constructor({
    url = process.env.LARRY_HOST_RPC_URL,
    token = process.env.LARRY_PLUGIN_TOKEN,
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.url = normalizeHostRpcUrl(url);
    this.token = String(token || "").trim();
    this.fetchImpl = fetchImpl;
    this.seq = 1;
  }

  isAvailable() {
    return Boolean(this.url && this.token && typeof this.fetchImpl === "function");
  }

  async call(method, params = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    if (!this.isAvailable()) {
      throw new HostError(-32003, `Larry Host RPC unavailable for ${method}`);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: this.seq++, method, params }),
        signal: ctrl.signal,
      });
      let json;
      try {
        json = await res.json();
      } catch {
        throw new HostError(-32003, `Host RPC ${method}: invalid JSON response (HTTP ${res.status})`);
      }
      if (json?.error) {
        throw new HostError(json.error.code ?? -32003, json.error.message || `Host RPC ${method} failed`);
      }
      if (!res.ok) {
        throw new HostError(-32003, `Host RPC ${method}: HTTP ${res.status}`);
      }
      return json?.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async getEnvironment() {
    if (!this.isAvailable()) return null;
    try {
      return await this.call("env.get", {}, 3500);
    } catch {
      return null;
    }
  }
}
