// panel-ipc.mjs — the token-authenticated local HTTP plane for openalex4dsh's
// index.js (the right-sidebar panel data plane):
//   * POST /rpc    — method-allowlisted MCP requests, dispatched through the
//                    takeover endpoint on the SAME server.mjs session the
//                    agent tools use (one memory: highlight session state,
//                    ui://zotero/state.json).
//   * GET  /events — SSE relay of agent-tool / resource-updated events that
//                    index.js forwards to the browser so the panel can
//                    auto-open/focus and refresh.
// Both paths authenticate with the per-startup bearer token written to
// .runtime-zotero-bridge.json next to dsh-bridge.mjs.

import { createServer } from "node:http";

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

const log = (line) => process.stderr.write(`[zotero-bridge] ${line}\n`);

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

/**
 * Create the IPC server. `dispatch(method, params)` resolves with the MCP
 * result or rejects with the error message; `emitEvent(type, payload)` is
 * handed to the endpoint so its taps reach the SSE subscribers below.
 */
export function createPanelIpc({ token, dispatch }) {
  const sseClients = new Set();

  function emitEvent(type, payload) {
    const frame = `data: ${JSON.stringify({ type, ...payload })}\n\n`;
    for (const res of sseClients) {
      try { res.write(frame); } catch { sseClients.delete(res); }
    }
  }

  async function handleRpc(req, res) {
    let body;
    try { body = JSON.parse(await readBody(req, 16 * 1024 * 1024)); }
    catch { return sendJson(res, 400, { ok: false, error: "bad-json-body" }); }
    const method = body?.method;
    if (!RPC_METHODS.has(method)) {
      return sendJson(res, 400, { ok: false, error: `method-not-allowed: ${String(method)}` });
    }
    try {
      const result = await dispatch(method, body.params ?? {});
      sendJson(res, 200, { ok: true, result });
    } catch (error) {
      // 503 keeps the old contract: index.js re-discovers the bridge when the
      // child is gone; anything else is a plain 502 upstream failure.
      sendJson(res, error?.message === "server-exited" ? 503 : 502, { ok: false, error: error?.message ?? "rpc-failed" });
    }
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.headers.authorization !== `Bearer ${token}`) {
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

  server.on("error", (error) => log(`IPC server error: ${error.message}`));

  return { server, emitEvent };
}