// local-tools.mjs — tools the bridge itself implements, next to the
// pass-through to server.mjs. ZCode's MCP server has no delete/trash tool
// (the highlight tool's clear action explicitly does not touch saved
// annotations), so the
// bridge owns trash_item and calls the Zotero local API directly.
//
// The write key lives in .zotero-data/local-api-keys.json, which server.mjs
// persists there once (see server-child.mjs ZCODE_PLUGIN_DATA) after the user
// approves a write in Zotero with "Always Allow". The library probe/DELETE
// sequence mirrors the retired host-side zoteroTrashItem: read the library's
// last-modified-version first, then DELETE with all three headers — Zotero
// answers 428 when If-Unmodified-Since-Version is missing.

import { readWriteKey } from "./zotero-io.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { onTrashed } from "./view-state.mjs";

const vendorDir = join(dirname(dirname(fileURLToPath(import.meta.url))), "vendor", "zotero-mcp");
const WRITE_KEY_FILE = join(vendorDir, ".zotero-data", "local-api-keys.json");
const API_BASE = (process.env.ZOTERO_URL || "http://127.0.0.1:23119").replace(/\/+$/u, "");
const ITEM_KEY_PATTERN = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u;

/** Structured failure in the {trashed, reason} style: text for the agent,
 *  machine-readable fields alongside, isError so MCP clients notice. */
function trashFailure(reason) {
  return {
    content: [{ type: "text", text: `Could not trash the item: ${reason}` }],
    structuredContent: { trashed: false, reason },
    isError: true,
  };
}

async function executeTrashItem(args) {
  const key = typeof args.key === "string" ? args.key.trim().toUpperCase() : "";
  const library = typeof args.library === "string" && args.library !== "" ? args.library : "user";
  if (!ITEM_KEY_PATTERN.test(key)) {
    return trashFailure(`key must be an 8-character Zotero item key (got ${JSON.stringify(args.key ?? "")})`);
  }
  let prefix;
  if (library === "user") prefix = "/api/users/0";
  else if (/^g[0-9A-Za-z]+$/u.test(library)) prefix = `/api/groups/${library.slice(1)}`;
  else return trashFailure(`library must be "user" or "g<groupId>" (got ${JSON.stringify(args.library)})`);

  const { apiKey, serverId } = await readWriteKey();
  if (apiKey === "") {
    return trashFailure(`no saved Zotero write key at ${WRITE_KEY_FILE}; approve one write in Zotero choosing "Always Allow", then retry`);
  }
  const auth = { "Zotero-API-Key": apiKey, "Zotero-Server-ID": serverId };
  // Zotero 428s a write that omits the version precondition, so read the
  // library's current version first and pass it as If-Unmodified-Since-Version.
  let probe;
  try {
    probe = await fetch(`${API_BASE}${prefix}/items?limit=1`, { headers: auth });
  } catch (error) {
    return trashFailure(`could not reach the Zotero local API at ${API_BASE}: ${error.message}`);
  }
  const version = probe.headers.get("last-modified-version");
  if (probe.ok !== true || version === null) {
    return trashFailure(`could not read the library version (HTTP ${String(probe.status)})`);
  }
  let response;
  try {
    response = await fetch(`${API_BASE}${prefix}/items?itemKey=${encodeURIComponent(key)}`, {
      method: "DELETE",
      headers: { ...auth, "If-Unmodified-Since-Version": version },
    });
  } catch (error) {
    return trashFailure(`the delete request to ${API_BASE} failed: ${error.message}`);
  }
  if (response.status !== 204) {
    const body = await response.text().catch(() => "");
    return trashFailure(`Zotero refused the delete (HTTP ${String(response.status)}): ${body.slice(0, 200)}`);
  }
  onTrashed(key);
  return {
    content: [{
      type: "text",
      text: `Moved item ${key} to the Zotero trash (library ${library}). Soft delete: the item stays recoverable in Zotero's trash until it is emptied.`,
    }],
    structuredContent: { trashed: true, reason: "" },
  };
}

/** Tool table the bridge merges into server.mjs's tools/list and dispatches
 *  tools/call for. Keep entries self-contained: one definition + one executor. */
export const TRASH_ITEM_TOOL = {
  name: "trash_item",
  description: "Move one item to the library's trash. Soft delete, not a hard delete: the item stays recoverable in Zotero until the trash is emptied. Replaces a removed-item workflow together with add_item (recreate, then trash the source). Uses the persisted Zotero write key; if none exists yet, approve one write in Zotero with \"Always Allow\" and retry.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      key: { type: "string", description: "8-character key of the item to move to the trash (Zotero's base-32 alphabet, as returned by get_item / search_library)." },
      library: { type: "string", description: "Library: \"user\" (My Library, default) or \"g<groupId>\"." },
    },
    required: ["key"],
  },
};

export const LOCAL_TOOLS = [TRASH_ITEM_TOOL];
export const LOCAL_TOOL_NAMES = new Set(LOCAL_TOOLS.map((tool) => tool.name));

/** Run one locally implemented tool; returns an MCP tool result object. */
export async function executeLocalTool(name, args) {
  if (name === "trash_item") return executeTrashItem(args ?? {});
  return {
    content: [{ type: "text", text: `unknown local tool: ${String(name)}` }],
    isError: true,
  };
}