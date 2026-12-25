// Structured logger for the stdio MCP server: NEVER writes to stdout.
// Routes logs to Larry Agent Host RPC `log.write` and redacts secrets.

const MAX_MSG = 3800;
const SENSITIVE_KEY_HINTS = [
  "token",
  "secret",
  "apikey",
  "api_key",
  "devicecode",
  "device_code",
  "authorization",
  "password",
];

export class Logger {
  constructor({ rpc = null, secrets = [], mirrorStderr = false, prefix = "github-plugin" } = {}) {
    this.rpc = rpc;
    this.secrets = new Set(secrets.filter((s) => typeof s === "string" && s.length >= 6));
    this.mirrorStderr = mirrorStderr;
    this.prefix = prefix;
  }

  addSecret(secret) {
    if (typeof secret === "string" && secret.length >= 6) {
      this.secrets.add(secret);
    }
  }

  redact(value) {
    if (typeof value === "string") {
      let out = value;
      for (const s of this.secrets) {
        if (s && out.includes(s)) out = out.replaceAll(s, "[redacted]");
      }
      return out;
    }
    if (Array.isArray(value)) return value.map((v) => this.redact(v));
    if (value && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        const lower = k.toLowerCase();
        if (SENSITIVE_KEY_HINTS.some((hint) => lower.includes(hint))) {
          out[k] = "[redacted]";
        } else {
          out[k] = this.redact(v);
        }
      }
      return out;
    }
    return value;
  }

  write(level, event, data) {
    const cleanData = data ? this.redact(data) : undefined;
    const msg = this.redact(typeof data === "string" ? data : event).slice(0, MAX_MSG);

    if (this.mirrorStderr) {
      try {
        process.stderr.write(
          `[${this.prefix}:${level}] ${event}${cleanData && typeof cleanData === "object" ? ` ${JSON.stringify(cleanData)}` : ""}\n`,
        );
      } catch {
        // ignore stderr errors
      }
    }

    if (this.rpc && this.rpc.isAvailable()) {
      void this.rpc
        .call("log.write", {
          level,
          event,
          message: msg,
          ...(cleanData && typeof cleanData === "object" ? { data: cleanData } : {}),
        })
        .catch(() => {});
    }
  }

  debug(event, data) { this.write("debug", event, data); }
  info(event, data) { this.write("info", event, data); }
  warn(event, data) { this.write("warn", event, data); }
  error(event, data) { this.write("error", event, data); }
}
