// Larry Agent GitHub Plugin — Stdio JSON-RPC 2.0 MCP server (zero external deps).
// Exposes:
//   - Third Pane MCP App (`ui://github/pane.html`, `aux_pane`, `online.larryagent/ui`)
//   - Model-visible GitHub tools (profile, repos, runners, code stats, workflow runs)
//   - App-only panel tools used by ui/pane.html
// No accounts, tokens, client ids or secrets are bundled; sign-in data is
// stored only under ${PLUGIN_DATA} (0600) after the user provides it.

import { realpathSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { GitHubAuthManager } from "./auth.mjs";
import { GitHubClient } from "./githubClient.mjs";
import { HostRpcClient } from "./host.mjs";
import { Logger } from "./logger.mjs";
import { PanelService } from "./panelService.mjs";
import { AuthStore } from "./store.mjs";
import { ALL_TOOLS, createToolHandlers } from "./tools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(HERE, "..");
const UI_URI = "ui://github/pane.html";
const PLUGIN_VERSION = "0.1.3";
// Remote origins the pane may load inside the host's strict MCP App CSP.
// GitHub serves user avatars from avatars.githubusercontent.com; the host maps
// `_meta.ui.csp.resourceDomains` on resources/read into img-src.
const UI_CSP_RESOURCE_DOMAINS = ["https://avatars.githubusercontent.com"];

function parseLanguage(language, locale) {
  const s = String(language || locale || "").toLowerCase();
  if (s.startsWith("en")) return "en";
  if (s.startsWith("zh")) return "zh";
  return "zh";
}

export async function createGitHubPluginServer({
  pluginRoot = DEFAULT_PLUGIN_ROOT,
  dataDir = process.env.PLUGIN_DATA || path.join(pluginRoot, ".data"),
  uiFile = path.join(pluginRoot, "ui", "pane.html"),
  send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`),
  hostRpc = new HostRpcClient(),
  fetchImpl = globalThis.fetch,
  env = process.env,
} = {}) {
  const logger = new Logger({
    rpc: hostRpc,
    secrets: [env.LARRY_PLUGIN_TOKEN],
    mirrorStderr: env.GITHUB_PLUGIN_LOG_STDERR === "1",
  });

  let lang = parseLanguage(env.LARRY_LANGUAGE, env.LARRY_LOCALE);

  const store = await new AuthStore(dataDir).init();
  if (store.getToken()) logger.addSecret(store.getToken());

  const client = new GitHubClient({
    getToken: () => store.getToken(),
    fetchImpl,
    logger,
  });

  const auth = await new GitHubAuthManager({
    store,
    logger,
    fetchImpl,
    env,
    onAuthChanged: () => {
      const token = store.getToken();
      if (token) logger.addSecret(token);
    },
  });

  const panel = new PanelService({ auth, client, logger });
  const handlers = createToolHandlers({ auth, client, panel, logger, hostRpc });

  let uiCache = null;
  let uiMtime = -1;
  async function readUiHtml() {
    const s = await stat(uiFile);
    if (uiCache === null || s.mtimeMs !== uiMtime) {
      uiCache = await readFile(uiFile, "utf8");
      uiMtime = s.mtimeMs;
    }
    return uiCache;
  }

  function bootstrapAsync() {
    if (hostRpc.isAvailable()) {
      void hostRpc.getEnvironment().then((info) => {
        if (info && (info.language || info.locale)) {
          lang = parseLanguage(info.language, info.locale);
        }
      });
    }
  }

  async function handleNotification(method, params) {
    if (method === "notifications/larry/event") {
      const topic = params?.topic || params?.event || params?.type;
      if (topic === "app.environment_changed") {
        const payload = params?.payload || params?.data || params || {};
        if (payload.language || payload.locale) {
          lang = parseLanguage(payload.language, payload.locale);
        }
        logger.debug("event.env_changed", { lang, theme: payload.theme || null });
      }
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params = {} } = msg;

    if (id == null) {
      await handleNotification(method, params);
      return;
    }

    const ok = (result) => send({ jsonrpc: "2.0", id, result });
    const fail = (code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

    try {
      switch (method) {
        case "initialize": {
          logger.info("rpc.initialize", { client: params?.clientInfo?.name || null });
          const uiExt = {
            entrypoints: [
              {
                id: "pane",
                title: "GitHub",
                surface: "aux_pane",
                toolName: "panel_get_state",
                resourceUri: UI_URI,
                scrollable: false,
                hideFloatingComposer: false,
              },
            ],
          };
          ok({
            protocolVersion: "2025-06-18",
            capabilities: {
              tools: {},
              resources: {},
              extensions: {
                "online.larryagent/ui": uiExt,
                "com.google.antigravity/ui": uiExt,
              },
            },
            serverInfo: { name: "github", version: PLUGIN_VERSION },
          });
          bootstrapAsync();
          return;
        }

        case "ping":
          return ok({});

        case "tools/list":
          return ok({ tools: ALL_TOOLS });

        case "resources/list":
        case "resources/templates/list":
          return ok({
            resources: [
              {
                uri: UI_URI,
                name: "GitHub Pane",
                mimeType: "text/html;profile=mcp-app",
                description: "GitHub-style Third Pane for repositories, Actions runners and code stats in Larry Agent.",
              },
            ],
          });

        case "resources/read": {
          if (params?.uri !== UI_URI) {
            return fail(-32002, `Unknown resource: ${params?.uri}`);
          }
          const text = await readUiHtml();
          return ok({
            contents: [
              {
                uri: UI_URI,
                mimeType: "text/html;profile=mcp-app",
                text,
                _meta: {
                  ui: {
                    csp: {
                      resourceDomains: UI_CSP_RESOURCE_DOMAINS,
                    },
                  },
                },
              },
            ],
          });
        }

        case "tools/call": {
          const name = String(params?.name || "");
          const handler = handlers[name];
          if (!handler) {
            return fail(-32602, `Unknown tool: ${name}`);
          }
          const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
          const result = await handler(args);
          return ok(result);
        }

        default:
          return fail(-32601, `Method not found: ${method}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn("rpc.error", { method, error: message });
      if (method === "tools/call") {
        return ok({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: message }) }] });
      }
      return fail(-32603, message);
    }
  }

  function dispose() {
    auth.dispose();
  }

  return { handleMessage, dispose, store, auth, client, panel, logger };
}

// Run as stdio MCP server when executed directly. Compare real paths so the
// entrypoint still matches when the plugin lives under a symlinked directory
// (e.g. mkdtemp() on macOS returns /var/folders/... -> /private/var/folders/...).
function resolveEntry(value) {
  if (!value) return "";
  const abs = path.resolve(value);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}
const isMain = Boolean(process.argv[1]) && resolveEntry(process.argv[1]) === resolveEntry(fileURLToPath(import.meta.url));
if (isMain) {
  const srv = await createGitHubPluginServer();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    void srv.handleMessage(msg);
  });

  const shutdown = () => {
    srv.dispose();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  rl.on("close", shutdown);
}
