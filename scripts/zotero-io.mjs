// zotero-io.mjs — the bridge's write side of the Zotero local API.
//
// Everything here is plain IO against http://127.0.0.1:23119 (or ZOTERO_URL):
// reading the persisted write key, probing a library's version, creating item
// objects, and resolving an item/attachment to the PDF file on disk. No
// policy, no session state — annotations.mjs owns those and calls in here.
//
// The write-key handling mirrors bridge/local-tools.mjs: the key lives in
// vendor/zotero-mcp/.zotero-data/local-api-keys.json (written by server.mjs
// once the user approves a write with "Always Allow"), it is keyed by Zotero
// server id, and Zotero answers 428 to writes that omit the version
// precondition — so every write first reads `last-modified-version` and sends
// it back as If-Unmodified-Since-Version.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { API_BASE, KEY_PATTERN, WRITE_KEY_FILE, libraryPrefix } from "./zotero-client.mjs";

export { WRITE_KEY_FILE };

/** Error carrying a machine-readable code so the tool layer can shape a
 *  structured failure instead of a generic exception. */
export class ZoteroIoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ZoteroIoError";
    this.code = code;
  }
}

/** The persisted Zotero write key and the server id it belongs to. */
export async function readWriteKey() {
  try {
    const stored = JSON.parse(await readFile(WRITE_KEY_FILE, "utf8"));
    for (const [serverId, value] of Object.entries(stored)) {
      if (typeof value === "string" && /^[A-Za-z0-9]{16,64}$/u.test(value)) {
        return { apiKey: value, serverId };
      }
    }
  } catch {
    // No key file yet.
  }
  return { apiKey: "", serverId: "" };
}

/** Auth headers for a write, or a typed failure when no key is stored. */
async function writeHeaders() {
  const { apiKey, serverId } = await readWriteKey();
  if (apiKey === "") {
    throw new ZoteroIoError(
      "no_write_key",
      `no saved Zotero write key at ${WRITE_KEY_FILE}; approve one write in Zotero choosing "Always Allow", then retry`,
    );
  }
  return { "Zotero-API-Key": apiKey, "Zotero-Server-ID": serverId };
}

async function request(method, path, { headers = {}, body } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { "Zotero-API-Version": "3", ...headers },
      body,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new ZoteroIoError("zotero_unreachable", `could not reach the Zotero local API at ${API_BASE}: ${error.message}`);
  }
  const text = await response.text();
  let json;
  if ((response.headers.get("content-type") ?? "").includes("json") && text !== "") {
    try { json = JSON.parse(text); } catch { json = undefined; }
  }
  return { status: response.status, headers: response.headers, text, json };
}

/** The library's current version, read the same way local-tools.mjs does. */
export async function libraryVersion(library) {
  const prefix = libraryPrefix(library);
  const { apiKey, serverId } = await readWriteKey();
  const auth = apiKey === "" ? {} : { "Zotero-API-Key": apiKey, "Zotero-Server-ID": serverId };
  const response = await request("GET", `${prefix}/items?limit=1`, { headers: auth });
  const version = response.headers.get("last-modified-version");
  if (response.status < 200 || response.status >= 300 || version === null) {
    throw new ZoteroIoError("zotero_error", `could not read the library version (HTTP ${String(response.status)})`);
  }
  return version;
}

/**
 * Create objects (items, annotations, …) and return their keys in input
 * order. Mirrors server.mjs's Writer.create: batched POSTs, a failed entry
 * aborts the call, and every object must come back with a key.
 */
export async function createItems(library, objects) {
  if (objects.length === 0) return [];
  const prefix = libraryPrefix(library);
  const keys = [];
  for (let index = 0; index < objects.length; index += 50) {
    const batch = objects.slice(index, index + 50);
    // Re-read per batch: each successful POST bumps the library version, so
    // a version fetched before the loop would be stale for batch 2+.
    const version = await libraryVersion(library);
    const response = await request("POST", `${prefix}/items`, {
      headers: {
        ...(await writeHeaders()),
        "Content-Type": "application/json",
        "If-Unmodified-Since-Version": version,
      },
      body: JSON.stringify(batch),
    });
    if (response.status !== 200) {
      throw new ZoteroIoError("write_failed", `Zotero refused the write (HTTP ${String(response.status)}): ${response.text.slice(0, 200)}`);
    }
    const result = response.json ?? {};
    const failed = Object.entries(result.failed ?? {});
    if (failed.length > 0) {
      const [position, failure] = failed[0];
      throw new ZoteroIoError("write_failed", `Zotero rejected item ${Number(position) + index + 1}: ${failure.message} (HTTP ${failure.code})`);
    }
    for (let position = 0; position < batch.length; position += 1) {
      const key = result.successful?.[String(position)]?.key ?? result.success?.[position] ?? result.unchanged?.[String(position)];
      if (!key) throw new ZoteroIoError("write_failed", `Zotero did not report a key for item ${position + 1}.`);
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Resolve a user-supplied key to the item and the PDF attachment to work on:
 * an attachment key resolves to itself (plus its parent), anything else to its
 * first PDF child. Mirrors server.mjs's Library.resolvePdf.
 */
export async function resolvePdf(library, key) {
  if (!KEY_PATTERN.test(key)) {
    throw new ZoteroIoError("invalid_input", `key must be an 8-character Zotero item key (got ${JSON.stringify(key)})`);
  }
  const prefix = libraryPrefix(library);
  const raw = await request("GET", `${prefix}/items/${encodeURIComponent(key)}`);
  if (raw.status === 404) throw new ZoteroIoError("not_found", `no item with key ${key} in ${library}`);
  if (raw.status < 200 || raw.status >= 300 || raw.json === undefined) {
    throw new ZoteroIoError("zotero_error", `GET item ${key} failed with HTTP ${String(raw.status)}`);
  }
  if (raw.json.data.itemType === "attachment") {
    if (raw.json.data.contentType !== "application/pdf") {
      throw new ZoteroIoError("not_pdf", `${key} is a ${raw.json.data.itemType}, not a PDF.`);
    }
    const parentKey = raw.json.data.parentItem;
    const item = parentKey ? (await request("GET", `${prefix}/items/${encodeURIComponent(parentKey)}`)).json : raw.json;
    return { item: item ?? raw.json, attachment: raw.json };
  }
  const children = await request("GET", `${prefix}/items/${encodeURIComponent(key)}/children`);
  if (children.status < 200 || children.status >= 300 || !Array.isArray(children.json)) {
    throw new ZoteroIoError("zotero_error", `GET children of ${key} failed with HTTP ${String(children.status)}`);
  }
  const pdfs = children.json.filter(
    (child) => child.data.itemType === "attachment" && child.data.contentType === "application/pdf" && child.data.linkMode !== "linked_url",
  );
  const best = raw.json.links?.attachment?.href?.split("/").pop();
  const attachment = pdfs.find((child) => child.key === best) ?? pdfs[0];
  if (attachment === undefined) {
    throw new ZoteroIoError("not_pdf", `"${String(raw.json.data.title ?? key)}" (${key}) has no PDF attachment.`);
  }
  return { item: raw.json, attachment };
}

/** The attachment's local file path, as reported by Zotero itself. */
export async function attachmentFilePath(library, attachmentKey) {
  const prefix = libraryPrefix(library);
  const response = await request("GET", `${prefix}/items/${encodeURIComponent(attachmentKey)}/file/view/url`);
  if (response.status === 400) throw new ZoteroIoError("not_pdf", `${attachmentKey} is not a file attachment.`);
  if (response.status < 200 || response.status >= 300) {
    throw new ZoteroIoError("zotero_error", `GET file url for ${attachmentKey} failed with HTTP ${String(response.status)}`);
  }
  const url = response.text.trim();
  if (!url.startsWith("file:")) throw new ZoteroIoError("file_missing", `Zotero has no local file for attachment ${attachmentKey}.`);
  return fileURLToPath(url);
}