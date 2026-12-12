// zotero-client.mjs — small client for the Zotero local REST API, the same
// route bridge/local-tools.mjs's trash_item already uses. It owns transport
// and auth: connectivity probe, item reads (item / children / batch by keys),
// the /api/local/authorize dialog and the persisted write key
// (.zotero-data/local-api-keys.json). Item shaping moved to panel-nav.mjs
// (its only consumer); view construction lives there too, tool-level flows in
// panel-app.mjs.

import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const vendorDir = join(dirname(dirname(fileURLToPath(import.meta.url))), "vendor", "zotero-mcp");
const WRITE_KEY_FILE = join(vendorDir, ".zotero-data", "local-api-keys.json");
const API_BASE = (process.env.ZOTERO_URL || "http://127.0.0.1:23119").replace(/\/+$/u, "");
const READ_TIMEOUT_MS = 30_000;
const APP_NAME = "DeepSeek Harness (openalex4dsh)";

export const KEY_PATTERN = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u;

export function libraryPrefix(library) {
  if (library === "user") return "/api/users/0";
  const match = /^g(\d+)$/u.exec(library);
  if (!match) throw new ZoteroRequestError("invalid_input", `Unknown library "${library}". Use "user" or "g<groupId>".`);
  return `/api/groups/${match[1]}`;
}

/** Typed failure so callers can map errors to structured MCP results. */
export class ZoteroRequestError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = "ZoteroRequestError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Build the client. `fetchImpl` / `apiKeyFile` are injectable for offline
 * tests; everything else has production defaults.
 */
export function createZoteroClient({ fetchImpl, apiKeyFile } = {}) {
  const doFetch = fetchImpl ?? ((...args) => fetch(...args));
  const keyFile = apiKeyFile ?? WRITE_KEY_FILE;

  async function request(method, path, { headers = {}, body, timeoutMs = READ_TIMEOUT_MS } = {}) {
    let response;
    try {
      response = await doFetch(`${API_BASE}${path}`, {
        method,
        headers: { "Zotero-API-Version": "3", ...headers },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const code = error?.cause?.code;
      if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EPIPE") {
        throw new ZoteroRequestError("zotero_not_running", "Zotero is not running. Ask the user to start the Zotero desktop app (version 7 or later), then try again.");
      }
      if (error?.name === "TimeoutError") {
        throw new ZoteroRequestError("zotero_error", `Zotero did not answer ${method} ${path} in time.`);
      }
      throw new ZoteroRequestError("zotero_error", `Could not reach Zotero at ${API_BASE}: ${String(code ?? error?.message ?? error)}`);
    }
    const text = await response.text();
    let json;
    if ((response.headers.get("content-type") ?? "").includes("json") && text) {
      try { json = JSON.parse(text); } catch { json = undefined; }
    }
    return { status: response.status, headers: response.headers, text, json };
  }

  /** Is Zotero up, is its local API on, which instance answers? Never throws. */
  async function probe() {
    try {
      const response = await request("GET", "/api/", { timeoutMs: 5_000 });
      if (response.status === 403 && /local api is not enabled/i.test(response.text)) {
        return { state: "api_disabled", error: 'Zotero is running, but its local API is turned off. Ask the user to enable "Allow other applications on this computer to communicate with Zotero" in Zotero Settings \u2192 Advanced, then try again.' };
      }
      if (response.status === 404) {
        return { state: "api_disabled", error: "This Zotero version has no local API; Zotero 7 or later is required." };
      }
      if (response.status < 200 || response.status >= 300) {
        return { state: "error", error: `GET /api/ failed with HTTP ${String(response.status)}` };
      }
      return {
        state: "ready",
        ...(response.headers.get("x-zotero-version") ? { version: response.headers.get("x-zotero-version") } : {}),
        ...(response.headers.get("zotero-server-id") ? { serverId: response.headers.get("zotero-server-id") } : {}),
      };
    } catch (error) {
      if (error instanceof ZoteroRequestError && error.code === "zotero_not_running") return { state: "not_running", error: error.message };
      return { state: "error", error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Empty write without Server-ID: versions that can write answer 428/401/412. No side effects. */
  async function detectWrites() {
    const response = await request("POST", "/api/users/0/items", {
      body: "[]",
      headers: { "Content-Type": "application/json" },
      timeoutMs: 5_000,
    });
    return response.status === 428 || response.status === 401 || response.status === 412 ? "available" : "unsupported";
  }

  /** The persisted write key for one server id, "" when none is stored. */
  async function savedKeyFor(serverId) {
    let stored;
    try { stored = JSON.parse(await readFile(keyFile, "utf8")); } catch { return ""; }
    const value = serverId ? stored?.[serverId] : undefined;
    return typeof value === "string" && /^[A-Za-z0-9]{16,64}$/u.test(value) ? value : "";
  }

  /** Merge one key into the persisted map (mirrors server.mjs storeKey). */
  async function writeKey(serverId, key) {
    if (!serverId) return;
    let stored = {};
    try { stored = JSON.parse(await readFile(keyFile, "utf8")); } catch { /* no file yet */ }
    if (key) stored[serverId] = key;
    else delete stored[serverId];
    await mkdir(dirname(keyFile), { recursive: true });
    await writeFile(keyFile, JSON.stringify(stored, null, 2), { mode: 0o600 });
    await chmod(keyFile, 0o600).catch(() => void 0);
  }

  /** Raise Zotero's permission dialog and wait. Returns a structured outcome. */
  async function authorize(serverId, { timeoutMs = 180_000 } = {}) {
    const response = await request("POST", "/api/local/authorize", {
      body: JSON.stringify({ appName: APP_NAME }),
      headers: { "Content-Type": "application/json", "Zotero-Server-ID": serverId ?? "" },
      timeoutMs,
    });
    if (response.status === 403) return { denied: true };
    if (response.status === 429) return { rateLimited: true, retryAfter: response.headers.get("retry-after") ?? "60" };
    if (response.status === 404 || response.status === 405 || (response.status === 400 && response.json === undefined)) {
      return { unsupported: true };
    }
    if (response.status !== 200 || !response.json?.key) {
      throw new ZoteroRequestError("write_failed", `POST /api/local/authorize failed with HTTP ${String(response.status)}.`, response.status);
    }
    return { key: response.json.key, remember: !!response.json.remember };
  }

  async function getItem(library, key) {
    if (!KEY_PATTERN.test(key)) throw new ZoteroRequestError("invalid_input", `Invalid key ${key}`);
    const response = await request("GET", `${libraryPrefix(library)}/items/${encodeURIComponent(key)}`);
    if (response.status === 404) {
      throw new ZoteroRequestError("not_found", `No item with key ${key} in ${library === "user" ? "My Library" : `library ${library}`}.`, 404);
    }
    if (response.status < 200 || response.status >= 300 || response.json === undefined) {
      throw new ZoteroRequestError("zotero_error", `GET item ${key} failed with HTTP ${String(response.status)}.`, response.status);
    }
    return response.json;
  }

  async function getChildren(library, key) {
    const response = await request("GET", `${libraryPrefix(library)}/items/${encodeURIComponent(key)}/children`);
    if (response.status < 200 || response.status >= 300 || !Array.isArray(response.json)) {
      throw new ZoteroRequestError("zotero_error", `GET children of ${key} failed with HTTP ${String(response.status)}.`, response.status);
    }
    return response.json;
  }

  /** Batch lookup by key (Zotero caps one query at reasonable sizes; 50 mirror server.mjs). */
  async function getItemsByKeys(library, keys) {
    const prefix = libraryPrefix(library);
    const results = [];
    for (let index = 0; index < keys.length; index += 50) {
      const batch = keys.slice(index, index + 50);
      const response = await request("GET", `${prefix}/items?itemKey=${batch.map(encodeURIComponent).join(",")}`);
      if (response.status < 200 || response.status >= 300 || !Array.isArray(response.json)) {
        throw new ZoteroRequestError("zotero_error", `GET items by key failed with HTTP ${String(response.status)}.`, response.status);
      }
      results.push(...response.json);
    }
    return results;
  }

  return { API_BASE, request, probe, detectWrites, savedKeyFor, writeKey, authorize, getItem, getChildren, getItemsByKeys };
}

export { WRITE_KEY_FILE, API_BASE };
