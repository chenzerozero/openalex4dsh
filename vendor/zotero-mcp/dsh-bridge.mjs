// dsh-bridge.mjs — thin stdio JSON-RPC multiplexer for the vendored Zotero MCP
// server (ZCode zotero plugin 0.2.1, MIT — see VENDORED.md). server.mjs itself
// is UNMODIFIED; this wrapper exists because the MCP SDK's Server binds exactly
// one transport, while the DSH side needs two consumers of the same server
// instance:
//
//   1. DSH's MCP client (agent tools mcp__openalex4zotero_stdio__*) — speaks raw
//      MCP over this process's stdin/stdout, forwarded verbatim to server.mjs.
//   2. openalex4dsh's index.js (the right-sidebar panel data plane) — reaches
//      this process over a token-authenticated local HTTP IPC (ephemeral port on
//      127.0.0.1) to issue tools/call and resources/read against the SAME
//      server.mjs instance, so panel and agent share one memory (highlight
//      session state, ui://zotero/state.json).
//
// While proxying, this process also taps agent-side tools/call for the
// openPanel tools (open_item / show_items / highlight) and forwards the raw
// result (structuredContent, _meta included) plus resources/updated
// notifications to HTTP /events subscribers (SSE), which index.js relays to the
// browser so it can auto-open/focus the panel tab.
//
// The IPC endpoint is advertised by writing { port, token } to
// .runtime-zotero-bridge.json next to this file on every start (overwritten,
// never read by the server itself).

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RUNTIME_FILE = join(here, ".runtime-zotero-bridge.json");
const TOKEN = randomBytes(32).toString("hex");

// MCP methods the panel data plane is allowed to issue. Write-tool gating
// happens one layer up (index.js), at the browser-facing choke point.
const RPC_METHODS = new Set([
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
]);

// Agent-side tool calls the browser should know about (auto-open/focus panel).
const OPEN_PANEL_TOOLS = new Set(["open_item", "show_items", "highlight"]);

const log = (line) => process.stderr.write(`[zotero-bridge] ${line}\n`);

/* ------------------------------------------------------------------ */
/* server.mjs child process (single instance; owns all Zotero state)  */
/* ------------------------------------------------------------------ */

// server.mjs confines every pdfPath to ZCODE_WORKSPACE_ROOT (else its cwd,
// which is not the DSH session workspace). Pin it to a staging dir next to
// this file so openalex4dsh's save_to_zotero can hand it the downloaded PDF
// by a workspace-relative name; see index.js ZOTERO_IMPORT_ROOT.
const ZOTERO_IMPORT_ROOT = join(here, ".zotero-import");
// server.mjs keeps the Zotero write-authorization key in memory unless it has a
// plugin data directory, and only then writes local-api-keys.json. Pin one next
// to this file so the key survives a restart AND so openalex4dsh's
// zotero_retype_item can trash the source item it replaced (see index.js
// ZOTERO_WRITE_KEY_FILE). Without it that tool reports the key as unavailable.
const ZOTERO_PLUGIN_DATA = join(here, ".zotero-data");
const child = spawn(process.execPath, [join(here, "server.mjs")], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, ZCODE_WORKSPACE_ROOT: ZOTERO_IMPORT_ROOT, ZCODE_PLUGIN_DATA: ZOTERO_PLUGIN_DATA },
});

let childExited = false;
child.on("exit", (code, signal) => {
  childExited = true;
  for (const pending of uiPending.values()) {
    pending.reject(new Error(`server.mjs exited (${signal ?? code})`));
  }
  uiPending.clear();
  process.exit(code ?? 0);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { child.kill("SIGTERM"); } catch { /* already gone */ }
  setTimeout(() => process.exit(0), 2000).unref();
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

/* ------------------------------------------------------------------ */
/* stdio proxy: DSH MCP client <-> server.mjs, with openPanel tap     */
/* ------------------------------------------------------------------ */

// id -> { name, arguments } for agent calls we want to report to the panel.
const panelCalls = new Map();
// ui:<n> -> { resolve, reject } for index.js RPCs issued over HTTP IPC.
const uiPending = new Map();
let uiNextId = 1;

function sendToServer(message) {
  if (childExited || child.stdin.destroyed) return;
  child.stdin.write(JSON.stringify(message) + "\n");
}

/** Observe an agent-bound line; remember openPanel calls for the tap. */
function tapRequest(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "tools/call" && msg.id != null) {
    const name = msg.params?.name;
    if (OPEN_PANEL_TOOLS.has(name)) {
      panelCalls.set(msg.id, { name, arguments: msg.params?.arguments ?? {} });
    }
  }
}

/** Observe a server-bound line; complete taps, relay resource updates, and
 *  resolve pending UI RPCs. Everything else is written to stdout verbatim. */
function tapResponse(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { process.stdout.write(line); return; }

  if (msg.id != null && panelCalls.has(msg.id)) {
    const tap = panelCalls.get(msg.id);
    panelCalls.delete(msg.id);
    emitEvent("agent-tool", {
      name: tap.name,
      arguments: tap.arguments,
      isError: msg.error != null || msg.result?.isError === true,
      result: msg.error ?? msg.result ?? null,
    });
  }
  if (msg.method === "notifications/resources/updated") {
    emitEvent("resource-updated", { uri: msg.params?.uri });
  }
  if (typeof msg.id === "string" && msg.id.startsWith("ui:") && uiPending.has(msg.id)) {
    const pending = uiPending.get(msg.id);
    uiPending.delete(msg.id);
    if (msg.error != null) pending.reject(new Error(msg.error.message ?? "MCP error"));
    else pending.resolve(msg.result ?? {});
    return; // UI RPC responses never go to stdout.
  }
  process.stdout.write(line);
}

function pipeInput(source, tap) {
  let buf = "";
  source.setEncoding("utf8");
  source.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) tap(line + "\n");
    }
  });
}

pipeInput(process.stdin, (line) => {
  tapRequest(line);
  try { sendToServer(JSON.parse(line)); } catch { /* malformed line: drop */ }
});
pipeInput(child.stdout, tapResponse);

/* ------------------------------------------------------------------ */
/* HTTP IPC for index.js: POST /rpc + GET /events (SSE)               */
/* ------------------------------------------------------------------ */

const sseClients = new Set();

function emitEvent(type, payload) {
  const frame = `data: ${JSON.stringify({ type, ...payload })}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) { reject(new Error("body-too-large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleRpc(req, res) {
  let body;
  try { body = JSON.parse(await readBody(req, 16 * 1024 * 1024)); }
  catch { return sendJson(res, 400, { ok: false, error: "bad-json-body" }); }
  const method = body?.method;
  if (!RPC_METHODS.has(method)) {
    return sendJson(res, 400, { ok: false, error: `method-not-allowed: ${String(method)}` });
  }
  if (childExited) return sendJson(res, 503, { ok: false, error: "server-exited" });
  const id = `ui:${uiNextId++}`;
  const reply = await new Promise((resolve, reject) => {
    uiPending.set(id, { resolve, reject });
    sendToServer({ jsonrpc: "2.0", id, method, params: body.params ?? {} });
    setTimeout(() => {
      if (uiPending.has(id)) { uiPending.delete(id); reject(new Error("rpc-timeout")); }
    }, 300_000).unref?.();
  }).catch((error) => ({ __error: error.message }));
  if (reply && reply.__error) return sendJson(res, 502, { ok: false, error: reply.__error });
  sendJson(res, 200, { ok: true, result: reply });
}

const ipc = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    return sendJson(res, 401, { ok: false, error: "unauthorized" });
  }
  if (url.pathname === "/rpc" && req.method === "POST") {
    handleRpc(req, res).catch((error) => sendJson(res, 500, { ok: false, error: error.message }));
    return;
  }
  if (url.pathname === "/events" && req.method === "GET") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    res.write(": keepalive\n\n");
    sseClients.add(res);
    const keepalive = setInterval(() => {
      try { res.write(": keepalive\n\n"); } catch { /* closing */ }
    }, 25_000);
    req.on("close", () => { clearInterval(keepalive); sseClients.delete(res); });
    return;
  }
  sendJson(res, 404, { ok: false, error: "not-found" });
});

ipc.on("error", (error) => log(`IPC server error: ${error.message}`));

ipc.listen(0, "127.0.0.1", async () => {
  const { port } = ipc.address();
  await writeFile(RUNTIME_FILE, JSON.stringify({ port, token: TOKEN, pid: process.pid }) + "\n");
  log(`IPC listening on 127.0.0.1:${port}; runtime file written`);
});

process.stdin.once("end", shutdown);