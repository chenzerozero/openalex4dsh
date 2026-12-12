// mcp-endpoint.mjs — the takeover layer between DSH and server.mjs.
//
// DSH talks MCP to this bridge, not to server.mjs directly:
//   * tools/list: the bridge fetches server.mjs's real list and merges the
//     locally implemented tools (bridge/local-tools.mjs + bridge/panel-nav.mjs
//     + bridge/panel-app.mjs + bridge/annotations.mjs) on top. A name clash is
//     logged and the local definition wins.
//   * tools/call: local tools run here; everything else is forwarded. The
//     server's response goes back verbatim. The highlight tools live in the
//     bridge now (bridge/annotations.mjs), so their session-only reminder is
//     part of the tool result, not a response intercept.
//   * state.json (ui://zotero/state.json) is owned by the bridge: panel-state
//     fetches server.mjs's state and serves view/viewSeq from view-state.mjs.
//   * resources/*, prompts, initialize and server→DSH notifications stay
//     pass-through, exactly as before the takeover.
//
// The same endpoint also serves the panel HTTP plane (panel-ipc.mjs) through
// dispatch(): promise-shaped requests over the same stdio channel, with
// "ui:"-prefixed ids so they never collide with DSH's own request ids.

import { LOCAL_TOOLS, executeLocalTool } from "./local-tools.mjs";
import { CITE_TOOLS, CITE_TOOL_NAMES, executeCiteTool } from "./cite-tool.mjs";
import { PANEL_NAV_TOOLS, PANEL_NAV_TOOL_NAMES, executePanelNavTool } from "./panel-nav.mjs";
import { PANEL_APP_TOOLS, PANEL_APP_TOOL_NAMES, executePanelAppTool } from "./panel-app.mjs";
import { ANNOTATION_TOOLS, ANNOTATION_TOOL_NAMES, executeAnnotationTool } from "./annotations.mjs";
import { createStateProvider } from "./panel-state.mjs";
import { createZoteroClient } from "./zotero-client.mjs";

// Agent-side tool calls the browser should know about (auto-open/focus panel).
const OPEN_PANEL_TOOLS = new Set(["open_item", "highlight"]);

// Local tools whose success can move the panel view: after one, nudge the
// panel to re-read state.json (server.mjs no longer emits that notification
// for these, because they never reach it). The annotation tools own the
// highlight store, so every one of them changes what the panel must show.
const VIEW_TOOLS = new Set(["open_item", "trash_item", "highlight"]);

// UI-only tools: the panel calls them through dispatch(), but the agent's
// tools/list must not advertise them. They stay dispatched locally.
const HIDDEN_FROM_AGENT_LIST = new Set(["panel_launch_zotero", "panel_refresh", "authorize_writes"]);

// server.mjs still registers show_items, but the bridge folded it into
// open_item (keys/itemKeys list mode); citations moved into
// scripts/cite-tool.mjs (the local `cite` tool shadows any server
// definition). export_bib's server registration was removed with that
// extraction — both names are struck here so a re-vendor cannot resurrect
// them in the merged list.
const RETIRED_SERVER_TOOLS = new Set(["show_items", "export_bib"]);

const ALL_LOCAL_TOOLS = [...LOCAL_TOOLS, ...CITE_TOOLS, ...PANEL_NAV_TOOLS, ...PANEL_APP_TOOLS, ...ANNOTATION_TOOLS];
const ALL_LOCAL_TOOL_NAMES = new Set(ALL_LOCAL_TOOLS.map((tool) => tool.name));

const log = (line) => process.stderr.write(`[zotero-bridge] ${line}\n`);

/** Merge the local tool definitions into a tools/list result. Paginated
 *  results (nextCursor set) pass through untouched — the vendored server
 *  fits all its tools in one page, but merging per page would duplicate. */
function mergeToolsList(msg) {
  if (msg.error != null || msg.result == null) return msg;
  if (!Array.isArray(msg.result.tools) || msg.result.nextCursor != null) return msg;
  const merged = [...msg.result.tools];
  for (const tool of ALL_LOCAL_TOOLS) {
    const definition = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
      ...(tool.meta ? { _meta: tool.meta } : {}),
    };
    const index = merged.findIndex((entry) => entry?.name === tool.name);
    if (index === -1) merged.push(definition);
    else {
      log(`tools/list: "${tool.name}" also exists on server.mjs; the local definition wins`);
      merged[index] = definition;
    }
  }
  // Hide UI-only tools and retired server registrations from the agent's view.
  const tools = merged.filter(
    (entry) => !HIDDEN_FROM_AGENT_LIST.has(entry?.name) && !RETIRED_SERVER_TOOLS.has(entry?.name),
  );
  return { ...msg, result: { ...msg.result, tools } };
}

/**
 * Build the endpoint. `sendToServer(message)` writes one JSON-RPC message to
 * server.mjs; `emitEvent(type, payload)` fans out to the panel SSE relay.
 */
export function createMcpEndpoint({ sendToServer, emitEvent }) {
  // id -> { name, arguments } for agent calls the panel should observe.
  const panelCalls = new Map();
  // id -> { kind: "merge-tools" }
  const intercepts = new Map();
  // id -> { resolve, reject } for dispatch() callers (panel HTTP IPC).
  const pending = new Map();
  let pendingSeq = 0;
  let serverGone = false;

  const client = createZoteroClient();
  const stateProvider = createStateProvider({ request });

  const writeClient = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
  // Pass-through writes: pipeInput in dsh-bridge.mjs strips the "\n" before
  // handing us a line, so every frame leaving this module must re-add the
  // delimiter — MCP stdio is newline-delimited JSON-RPC.
  const writeRaw = (line) => process.stdout.write(line + "\n");

  /** Fire one request at server.mjs and resolve with its result (dispatch()). */
  function request(method, params, intercept = null) {
    if (serverGone) return Promise.reject(new Error("server-exited"));
    return new Promise((resolve, reject) => {
      const id = `ui:${++pendingSeq}`;
      pending.set(id, { resolve, reject });
      if (intercept !== null) intercepts.set(id, intercept);
      sendToServer({ jsonrpc: "2.0", id, method, params: params ?? {} });
      setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); reject(new Error("rpc-timeout")); }
      }, 300_000).unref?.();
    });
  }

  /** Run one locally implemented tool with its dependencies. */
  function runLocalTool(name, args) {
    if (ANNOTATION_TOOL_NAMES.has(name)) return executeAnnotationTool(name, args);
    if (CITE_TOOL_NAMES.has(name)) return executeCiteTool(name, args);
    const context = { client, request };
    if (PANEL_NAV_TOOL_NAMES.has(name)) return executePanelNavTool(name, args, context);
    if (PANEL_APP_TOOL_NAMES.has(name)) return executePanelAppTool(name, args, context);
    return executeLocalTool(name, args);
  }

  /** Promise-shaped entry for the panel HTTP plane. Local tools run here;
   *  tools/list merges; state.json is served by the bridge. */
  async function dispatch(method, params) {
    if (method === "tools/call") {
      const name = params?.name;
      if (ALL_LOCAL_TOOL_NAMES.has(name)) return runLocalTool(name, params?.arguments ?? {});
      return request("tools/call", params);
    }
    if (method === "tools/list") return request("tools/list", params, { kind: "merge-tools" });
    if (method === "resources/read" && params?.uri === stateProvider.uri) return stateProvider.read();
    return request(method, params);
  }

  /** One parsed message from DSH (agent side). */
  function handleDshMessage(msg) {
    const { id, method } = msg ?? {};
    if (id == null || method == null) { sendToServer(msg); return; }
    if (method === "tools/list") {
      sendToServer(msg);
      intercepts.set(id, { kind: "merge-tools" });
      return;
    }
    if (method === "tools/call") {
      const name = msg.params?.name;
      if (ALL_LOCAL_TOOL_NAMES.has(name)) {
        const args = msg.params?.arguments ?? {};
        void runLocalTool(name, args)
          .then((result) => {
            writeClient({ jsonrpc: "2.0", id, result });
            if (OPEN_PANEL_TOOLS.has(name)) {
              emitEvent("agent-tool", { name, arguments: args, isError: result?.isError === true, result });
            }
            if (VIEW_TOOLS.has(name) && result?.isError !== true) {
              emitEvent("resource-updated", { uri: stateProvider.uri });
            }
          })
          .catch((error) => {
            writeClient({
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: `local tool ${String(name)} failed: ${error?.message ?? String(error)}` }], isError: true },
            });
            if (OPEN_PANEL_TOOLS.has(name)) {
              emitEvent("agent-tool", { name, arguments: args, isError: true, result: null });
            }
          });
        return;
      }
      if (OPEN_PANEL_TOOLS.has(name)) panelCalls.set(id, { name, arguments: msg.params?.arguments ?? {} });
      sendToServer(msg);
      return;
    }
    if (method === "resources/read" && msg.params?.uri === stateProvider.uri) {
      // state.json is bridge-owned: fetch server.mjs's state and serve the
      // bridge's view over it (panel-state.mjs), instead of forwarding raw.
      void stateProvider.read()
        .then((result) => writeClient({ jsonrpc: "2.0", id, result }))
        .catch((error) => writeClient({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: error?.message ?? String(error) },
        }));
      return;
    }
    sendToServer(msg);
  }

  /** Settle a dispatch() waiter with a (possibly transformed) server message. */
  function settleWaiter(id, msg) {
    const waiter = pending.get(id);
    if (waiter == null) return;
    pending.delete(id);
    if (msg.error != null) waiter.reject(new Error(msg.error.message ?? "MCP error"));
    else waiter.resolve(msg.result ?? {});
  }

  /** Apply an intercept transform to a server message, if one is configured. */
  function applyIntercept(msg, tap) {
    if (tap.kind === "merge-tools") return mergeToolsList(msg);
    return msg;
  }

  /** One raw line from server.mjs. Unparseable lines go out verbatim, as
   *  before the takeover; parse failures here are never fatal. */
  function handleServerLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { writeRaw(line); return; }
    if (msg === null || typeof msg !== "object") { writeRaw(line); return; }

    // 1) Complete the panel taps for agent-side tool calls.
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

    // 2) Intercepted responses (tools/list merge). Apply
    //    the transform once, then route the result to whoever owns the id: a
    //    dispatch() waiter resolves with it, an agent stdio request goes to
    //    stdout. Intercepts are checked BEFORE the plain-waiter branch so a
    //    dispatch("tools/list") still receives the merged list.
    if (msg.id != null && intercepts.has(msg.id)) {
      const tap = intercepts.get(msg.id);
      intercepts.delete(msg.id);
      const transformed = applyIntercept(msg, tap);
      if (pending.has(msg.id)) settleWaiter(msg.id, transformed);
      else writeClient(transformed);
      return;
    }
    if (msg.id != null && pending.has(msg.id)) { settleWaiter(msg.id, msg); return; }
    writeRaw(line);
  }

  return {
    handleDshMessage,
    handleServerLine,
    dispatch,
    rejectAllPending: (error) => {
      for (const [, waiter] of pending) waiter.reject(error);
      pending.clear();
    },
  };
}
