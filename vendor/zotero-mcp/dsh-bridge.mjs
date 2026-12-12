// dsh-bridge.mjs — entry point of the openalex4dsh Zotero MCP bridge.
//
// This process IS the MCP endpoint DSH talks to (cordis.patch.yml spawns it
// as server "openalex4zotero_stdio"). It owns the single vendored server.mjs
// instance and presents the full tool surface: server.mjs's 21 tools plus the
// locally implemented ones (bridge/local-tools.mjs, e.g. trash_item). The
// takeover logic lives in bridge/mcp-endpoint.mjs; this file only wires the
// parts together:
//
//   1. DSH's MCP client (agent tools mcp__openalex4zotero_stdio__*) — speaks
//      raw MCP over this process's stdin/stdout; the endpoint decides which
//      requests run locally and which are forwarded to server.mjs.
//   2. openalex4dsh's index.js (the right-sidebar panel data plane) — reaches
//      this process over a token-authenticated local HTTP IPC (ephemeral port
//      on 127.0.0.1, bridge/panel-ipc.mjs) to issue tools/call and
//      resources/read against the SAME server.mjs instance, so panel and agent
//      share one memory (highlight session state, ui://zotero/state.json).
//      While proxying, agent-side openPanel tools (open_item / show_items /
//      highlight) are tapped and forwarded to HTTP /events subscribers (SSE),
//      which index.js relays to the browser so it can auto-open/focus the
//      panel tab.
//
// The IPC endpoint is advertised by writing { port, token, pid } to
// .runtime-zotero-bridge.json next to this file on every start (overwritten,
// never read by the server itself).

import { writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnServerMjs } from "../../scripts/server-child.mjs";
import { createMcpEndpoint } from "../../scripts/mcp-endpoint.mjs";
import { createPanelIpc } from "../../scripts/panel-ipc.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const RUNTIME_FILE = join(here, ".runtime-zotero-bridge.json");
const TOKEN = randomBytes(32).toString("hex");

const log = (line) => process.stderr.write(`[zotero-bridge] ${line}\n`);

/* ------------------------------------------------------------------ */
/* server.mjs child process (single instance; owns all Zotero state)  */
/* ------------------------------------------------------------------ */

const { child } = spawnServerMjs();

let childExited = false;
child.on("exit", (code, signal) => {
  childExited = true;
  endpoint.rejectAllPending(new Error(`server.mjs exited (${signal ?? code})`));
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
/* endpoint + panel IPC wiring                                        */
/* ------------------------------------------------------------------ */

let endpoint = null;
const ipc = createPanelIpc({ token: TOKEN, dispatch: (method, params) => endpoint.dispatch(method, params) });
endpoint = createMcpEndpoint({
  sendToServer: (message) => {
    if (childExited || child.stdin.destroyed) return;
    child.stdin.write(JSON.stringify(message) + "\n");
  },
  emitEvent: ipc.emitEvent,
});

/* ------------------------------------------------------------------ */
/* stdio framing: DSH MCP client <-> endpoint <-> server.mjs          */
/* ------------------------------------------------------------------ */

function pipeInput(source, handleLine) {
  let buf = "";
  source.setEncoding("utf8");
  source.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) handleLine(line);
    }
  });
}

pipeInput(process.stdin, (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; /* malformed line: drop */ }
  endpoint.handleDshMessage(msg);
});
pipeInput(child.stdout, (line) => endpoint.handleServerLine(line));

ipc.server.listen(0, "127.0.0.1", async () => {
  const { port } = ipc.server.address();
  await writeFile(RUNTIME_FILE, JSON.stringify({ port, token: TOKEN, pid: process.pid }) + "\n");
  log(`IPC listening on 127.0.0.1:${port}; runtime file written`);
});

process.stdin.once("end", shutdown);