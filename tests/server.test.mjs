import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createGitHubPluginServer } from "../src/server.mjs";

function makeSender() {
  const sent = [];
  return { sent, send: (msg) => sent.push(msg) };
}

test("MCP server: initialize advertises aux_pane entrypoint + antigravity fallback", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { sent, send } = makeSender();
  const srv = await createGitHubPluginServer({ dataDir: dir, send, hostRpc: { isAvailable: () => false }, fetchImpl: async () => { throw new Error("no network"); } });
  await srv.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "test" } } });
  const res = sent.find((m) => m.id === 1).result;
  assert.equal(res.protocolVersion, "2025-06-18");
  const ep = res.capabilities.extensions["online.larryagent/ui"].entrypoints[0];
  assert.equal(ep.id, "pane");
  assert.equal(ep.surface, "aux_pane");
  assert.equal(ep.toolName, "panel_get_state");
  assert.equal(ep.resourceUri, "ui://github/pane.html");
  assert.ok(res.capabilities.extensions["com.google.antigravity/ui"]);
  srv.dispose();
});

test("MCP server: tools/list separates model tools from app-only panel tools", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { sent, send } = makeSender();
  const srv = await createGitHubPluginServer({ dataDir: dir, send, hostRpc: { isAvailable: () => false }, fetchImpl: async () => { throw new Error("no network"); } });
  await srv.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const tools = sent.find((m) => m.id === 2).result.tools;
  const model = tools.filter((t) => !t._meta);
  const app = tools.filter((t) => t._meta?.ui?.visibility?.includes("app"));
  assert.deepEqual(model.map((t) => t.name).sort(), [
    "github_get_code_stats",
    "github_get_profile",
    "github_list_repos",
    "github_list_runners",
    "github_list_workflows",
  ]);
  assert.ok(app.some((t) => t.name === "panel_get_state"));
  assert.ok(app.some((t) => t.name === "panel_sign_in_token"));
  assert.ok(app.every((t) => t.name.startsWith("panel_")));
  srv.dispose();
});

test("MCP server: resources/read serves the pane HTML with MCP App mime type", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { sent, send } = makeSender();
  const srv = await createGitHubPluginServer({ dataDir: dir, send, hostRpc: { isAvailable: () => false }, fetchImpl: async () => { throw new Error("no network"); } });
  await srv.handleMessage({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "ui://github/pane.html" } });
  const content = sent.find((m) => m.id === 3).result.contents[0];
  assert.equal(content.mimeType, "text/html;profile=mcp-app");
  assert.ok(content.text.includes("<!doctype html>"));
  assert.ok(content.text.includes("const ICONS ="));
  assert.ok(!content.text.includes("__ICONS_LINE__"));
  // The pane must have no hardcoded account or bundled oauth client id
  assert.ok(!/octo-dev|octocat/i.test(content.text));
  // GitHub avatars are loaded from avatars.githubusercontent.com; the host maps
  // resources/read _meta.ui.csp.resourceDomains into the MCP App img-src.
  assert.deepEqual(content._meta?.ui?.csp?.resourceDomains, ["https://avatars.githubusercontent.com"]);
  srv.dispose();
});

test("MCP server: signed-out state never touches the network and returns mode=signed_out", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { sent, send } = makeSender();
  let netCalls = 0;
  const srv = await createGitHubPluginServer({
    dataDir: dir,
    send,
    hostRpc: { isAvailable: () => false },
    fetchImpl: async () => { netCalls++; throw new Error("network must not be called"); },
  });
  await srv.handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "panel_get_state", arguments: {} } });
  const payload = JSON.parse(sent.find((m) => m.id === 4).result.content[0].text);
  assert.equal(payload.mode, "signed_out");
  assert.equal(payload.auth.signedIn, false);
  assert.equal(payload.auth.hasClientId, false);
  assert.equal(netCalls, 0);
  srv.dispose();
});

test("MCP server: empty token is rejected with a friendly error, unknown tool returns -32602", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { sent, send } = makeSender();
  const srv = await createGitHubPluginServer({ dataDir: dir, send, hostRpc: { isAvailable: () => false }, fetchImpl: async () => { throw new Error("no network"); } });
  await srv.handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "panel_sign_in_token", arguments: { token: "  " } } });
  const r5 = sent.find((m) => m.id === 5).result;
  assert.equal(r5.isError, true);
  assert.match(r5.content[0].text, /Token is required/);

  await srv.handleMessage({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "ghost_tool", arguments: {} } });
  const r6 = sent.find((m) => m.id === 6);
  assert.equal(r6.error.code, -32602);

  await srv.handleMessage({ jsonrpc: "2.0", id: 7, method: "nope/method" });
  assert.equal(sent.find((m) => m.id === 7).error.code, -32601);
  srv.dispose();
});

test("MCP server: app.environment_changed notification updates language", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { send } = makeSender();
  const srv = await createGitHubPluginServer({ dataDir: dir, send, hostRpc: { isAvailable: () => false }, env: { LARRY_LANGUAGE: "zh" } });
  assert.equal(srv.logger && typeof srv.logger.info, "function");
  await srv.handleMessage({ jsonrpc: "2.0", method: "notifications/larry/event", params: { topic: "app.environment_changed", payload: { language: "en", locale: "en-US" } } });
  srv.dispose();
});

test("host env GITHUB_OAUTH_CLIENT_ID is honored but never required or bundled", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gh-srv-"));
  const { send } = makeSender();
  const srv = await createGitHubPluginServer({ dataDir: dir, send, hostRpc: { isAvailable: () => false }, env: { GITHUB_OAUTH_CLIENT_ID: "" } });
  assert.equal(srv.auth.resolveClientId(), "");
  srv.dispose();
  const { send: send2 } = makeSender();
  const srv2 = await createGitHubPluginServer({ dataDir: dir, send: send2, hostRpc: { isAvailable: () => false }, env: { GITHUB_OAUTH_CLIENT_ID: "Iv1.envclient123" } });
  assert.equal(srv2.auth.resolveClientId(), "Iv1.envclient123");
  srv2.dispose();
});
