// cite-tool.mjs — the bridge's citation surface, implemented natively.
//
// The vendored server.mjs used to own both halves of this: Library.export /
// Library.cite behind the `cite` tool, and exportBib behind `export_bib`.
// Both live here now, so the bridge answers citations without a round trip
// into server.mjs and one tool covers item keys and collections. Transport is
// zotero-client.mjs's createZoteroClient().request — base URL,
// Zotero-API-Version header, timeouts and typed errors are not re-implemented
// here; the 50-item batches follow the same convention.
//
// Workspace note: this process is an MCP child, not the DSH host, so it has no
// access to the session working directory. A relative `path` therefore lands in
// the Zotero staging root that server-child.mjs already pins as server.mjs's
// ZCODE_WORKSPACE_ROOT (vendor/zotero-mcp/.zotero-import) — the same anchor the
// panel HTML hangs off, derived from this file's own location. Paths escaping
// it are refused, exactly as server.mjs's workspacePath did.

import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createZoteroClient, KEY_PATTERN, ZoteroRequestError, libraryPrefix } from "./zotero-client.mjs";

const LIBRARY_PATTERN = /^(user|g\d+)$/u;
const FORMATS = new Set(["bibtex", "biblatex", "csljson", "ris", "text"]);
/** Zotero answers one query at a time; both sides of the old tools batched at 50. */
const BATCH = 50;
const KEY_MAX = 200;
/** Items that carry no citable metadata of their own. */
const NON_CITABLE = new Set(["attachment", "note", "annotation"]);

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const WORKSPACE_ROOT = join(packageRoot, "vendor", "zotero-mcp", ".zotero-import");

/* ------------------------------------------------------------------ */
/* Transport — zotero-client.mjs owns fetch, headers, timeouts and    */
/* error mapping; nothing here is hand-rolled.                        */
/* ------------------------------------------------------------------ */

const zotero = createZoteroClient();

async function getJson(path) {
  const response = await zotero.request("GET", path);
  if (response.status < 200 || response.status >= 300 || response.json === undefined) {
    throw new ZoteroRequestError("zotero_error", `GET ${path} failed with HTTP ${String(response.status)}.`, response.status);
  }
  return response.json;
}

/** UTF-8 text of one endpoint; Zotero's `format=` exports come back as text. */
async function getText(path) {
  const response = await zotero.request("GET", path);
  if (response.status < 200 || response.status >= 300) {
    throw new ZoteroRequestError("zotero_error", `GET ${path} failed with HTTP ${String(response.status)}.`, response.status);
  }
  return response.text;
}

/* ------------------------------------------------------------------ */
/* Library reads (ports of the server.mjs methods this tool replaces) */
/* ------------------------------------------------------------------ */

/** { key, name, parent } for every collection, in name order. */
async function collections(library) {
  const prefix = libraryPrefix(library);
  const rows = await getJson(`${prefix}/collections`);
  const list = Array.isArray(rows) ? rows : [];
  return list
    .map((row) => ({
      key: String(row.key ?? ""),
      name: String(row.data?.name ?? ""),
      parent: row.data?.parentCollection ? String(row.data.parentCollection) : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Collection key or name (case-insensitive, "parent/child" paths allowed). */
async function resolveCollection(library, ref) {
  const tree = await collections(library);
  const byKey = tree.find((node) => node.key === ref);
  if (byKey !== undefined) return byKey;
  const path = ref.split("/").map((part) => part.trim().toLowerCase()).filter(Boolean);
  const matches = tree.filter((node) => {
    let current = node;
    for (let index = path.length - 1; index >= 0; index--) {
      if (current === null) return false;
      if (current.name.toLowerCase() !== path[index]) return false;
      current = current.parent === null ? null : tree.find((other) => other.key === current.parent) ?? null;
    }
    return true;
  });
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new ZoteroRequestError("invalid_input", `Several collections are named "${ref}": ${matches.map((node) => node.key).join(", ")}. Use a key.`);
  }
  throw new ZoteroRequestError("not_found", `No collection "${ref}". Call list_collections to see the collections.`);
}

/** The collection's keys and, when recursive, those of every subcollection. */
async function collectionItemKeys(library, collection, recursive) {
  const prefix = libraryPrefix(library);
  const tree = await collections(library);
  const keys = [collection];
  if (recursive) {
    for (let index = 0; index < keys.length; index++) {
      for (const node of tree) {
        if (node.parent === keys[index] && !keys.includes(node.key)) keys.push(node.key);
      }
    }
  }
  const found = new Set();
  for (const key of keys) {
    // `format=keys` answers one key per line, not JSON.
    const text = await getText(`${prefix}/collections/${encodeURIComponent(key)}/items/top?format=keys`);
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (trimmed !== "") found.add(trimmed);
    }
  }
  return [...found];
}

/** Raw items by key, 50 at a time (Zotero caps a single query). */
async function itemsByKey(library, keys) {
  const prefix = libraryPrefix(library);
  const results = [];
  for (let index = 0; index < keys.length; index += BATCH) {
    const batch = keys.slice(index, index + BATCH);
    const rows = await getJson(`${prefix}/items?itemKey=${batch.map(encodeURIComponent).join(",")}`);
    results.push(...(Array.isArray(rows) ? rows : []));
  }
  return results;
}

/* ------------------------------------------------------------------ */
/* Export / citation rendering                                        */
/* ------------------------------------------------------------------ */

/** Drop local file paths and the RIS L1 line, as the vendored exporter did. */
function stripLocalPaths(text) {
  return text
    .replace(/^[ \t]*file[ \t]*=[ \t]*\{.*\},?[ \t]*\r?\n/gim, "")
    .replace(/^L1  - .*\r?\n/gm, "");
}

const ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
  rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201D", ldquo: "\u201C",
};

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** CSL renders citations as HTML; the tool answers with plain text. */
function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<span class="Z3988"[^>]*>[\s\S]*?<\/span>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<\/(p|div|h[1-6]|ul|ol|blockquote|pre|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** bibtex / biblatex / csljson / ris text for the given keys. */
async function exportItems(library, keys, format) {
  const prefix = libraryPrefix(library);
  const parts = [];
  const csl = [];
  for (let index = 0; index < keys.length; index += BATCH) {
    const batch = keys.slice(index, index + BATCH);
    const text = await getText(`${prefix}/items?itemKey=${batch.map(encodeURIComponent).join(",")}&format=${format}`);
    if (format === "csljson") {
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      const rows = Array.isArray(parsed) ? parsed : parsed?.items ?? [];
      csl.push(...rows);
    } else {
      parts.push(stripLocalPaths(text).trim());
    }
  }
  if (format === "csljson") return JSON.stringify(csl, null, 2);
  return `${parts.filter(Boolean).join("\n\n")}\n`;
}

/** In-text citation plus bibliography entry per key, as plain text. */
async function citeItems(library, keys, style, locale) {
  const prefix = libraryPrefix(library);
  const params = new URLSearchParams({ include: "citation,bib", style });
  if (locale !== "") params.set("locale", locale);
  const entries = [];
  for (let index = 0; index < keys.length; index += BATCH) {
    const batch = keys.slice(index, index + BATCH);
    const rows = await getJson(`${prefix}/items?itemKey=${batch.map(encodeURIComponent).join(",")}&${params}`);
    const byKey = new Map((Array.isArray(rows) ? rows : []).map((row) => [row.key, row]));
    for (const key of batch) {
      const row = byKey.get(key);
      if (row === undefined) throw new ZoteroRequestError("not_found", `No item with key ${key}.`);
      entries.push({ key, citation: htmlToText(String(row.citation ?? "")), bib: htmlToText(String(row.bib ?? "")) });
    }
  }
  return entries;
}

/* ------------------------------------------------------------------ */
/* Path handling                                                       */
/* ------------------------------------------------------------------ */

function isInside(root, target) {
  const relativePath = relative(root, target);
  return !isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(`..${sep}`);
}

/** Resolve a workspace-relative output path, refusing anything outside it.
 *  Mirrors server.mjs's old workspacePath guard: the nearest existing ancestor
 *  is realpath'ed before the containment check, so a symlink inside the
 *  workspace cannot redirect the write outside it. */
async function resolveOutputPath(input) {
  const target = resolve(WORKSPACE_ROOT, input);
  const root = await realpath(WORKSPACE_ROOT).catch(() => WORKSPACE_ROOT);
  let real = target;
  let parent = dirname(target);
  for (;;) {
    const resolved = await realpath(parent).catch(() => null);
    if (resolved !== null) {
      real = resolve(resolved, relative(parent, target));
      break;
    }
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  if (!isInside(root, real)) {
    throw new ZoteroRequestError("path_outside_workspace", `${input} is outside the Zotero workspace (${WORKSPACE_ROOT}).`);
  }
  return real;
}

/* ------------------------------------------------------------------ */
/* Tool                                                                */
/* ------------------------------------------------------------------ */

function readKeys(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ZoteroRequestError("invalid_input", `keys must be a non-empty array of item keys (got ${JSON.stringify(input)}).`);
  }
  if (input.length > KEY_MAX) {
    throw new ZoteroRequestError("invalid_input", `keys supports at most ${String(KEY_MAX)} items (got ${String(input.length)}).`);
  }
  const keys = [];
  for (const raw of input) {
    const key = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    if (!KEY_PATTERN.test(key)) {
      throw new ZoteroRequestError("invalid_input", `Invalid key ${JSON.stringify(raw)} — expected an 8-character Zotero item key such as 7ERC5QFW.`);
    }
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

async function executeCite(args) {
  const input = args ?? {};
  const library = typeof input.library === "string" && input.library !== "" ? input.library : "user";
  if (!LIBRARY_PATTERN.test(library)) {
    throw new ZoteroRequestError("invalid_input", `Unknown library ${JSON.stringify(input.library)}. Use "user" or "g<groupId>".`);
  }
  const format = input.format === undefined ? "bibtex" : String(input.format);
  if (!FORMATS.has(format)) {
    throw new ZoteroRequestError("invalid_input", `format must be one of ${[...FORMATS].join(", ")} (got ${JSON.stringify(input.format)}).`);
  }
  const outputPath = typeof input.path === "string" ? input.path.trim() : "";
  if (outputPath !== "" && format !== "bibtex" && format !== "biblatex") {
    throw new ZoteroRequestError(
      "invalid_input",
      `Writing a file via path needs format "bibtex" or "biblatex" (got ${JSON.stringify(format)}); the other formats are not valid BibTeX.`
    );
  }
  const hasKeys = Array.isArray(input.keys) && input.keys.length > 0;
  const collection = typeof input.collection === "string" ? input.collection.trim() : "";
  const hasCollection = collection !== "";
  if (!hasKeys && !hasCollection) {
    throw new ZoteroRequestError("invalid_input", "Give at least one of keys or collection.");
  }

  // Union, matching the old export_bib (keys ∪ collection): collection
  // expansion first, then explicit keys, deduplicated in first-seen order.
  const labels = [];
  const collected = [];
  if (hasCollection) {
    const node = await resolveCollection(library, collection);
    const recursive = input.recursive === undefined ? true : Boolean(input.recursive);
    collected.push(...await collectionItemKeys(library, node.key, recursive));
    labels.push(`collection "${node.name}"`);
  }
  const explicit = hasKeys ? readKeys(input.keys) : [];
  const keys = [...new Set([...collected, ...explicit])];
  if (keys.length === 0) {
    throw new ZoteroRequestError("invalid_input", `${labels.join(" + ")} is empty — nothing to cite.`);
  }
  if (hasKeys) labels.push(`${String(explicit.length)} item(s)`);
  const label = labels.join(" + ");

  // Notes and attachments carry no citable metadata; drop them and say how many
  // went (export_bib's behaviour, now applied to both modes).
  const raws = await itemsByKey(library, keys);
  const citable = raws
    .filter((raw) => !NON_CITABLE.has(String(raw.data?.itemType ?? "")))
    .map((raw) => String(raw.key));
  const skipped = keys.length - citable.length;
  if (citable.length === 0) {
    throw new ZoteroRequestError("invalid_input", "None of the items can be cited (only notes or attachments).");
  }

  const style = typeof input.style === "string" && input.style !== "" ? input.style : "apa";
  const locale = typeof input.locale === "string" ? input.locale : "";
  const text = format === "text"
    ? (await citeItems(library, citable, style, locale))
      .map((entry) => `[${entry.key}] in-text: ${entry.citation}\n${entry.bib}`)
      .join("\n\n")
    : await exportItems(library, citable, format);

  const structured = { library, format, text, count: citable.length, skipped };
  if (outputPath === "") return { content: [{ type: "text", text }], structuredContent: structured };

  if (!/\.(bib|bibtex)$/i.test(outputPath)) {
    throw new ZoteroRequestError("invalid_input", "The export path must end in .bib.");
  }
  const target = await resolveOutputPath(outputPath);
  await mkdir(dirname(target), { recursive: true });
  // export_bib's replaced semantics: report "Updated" when the file existed.
  const previous = await readFile(target, "utf8").catch(() => null);
  await writeFile(target, text, "utf8");
  const citationKeys = [...text.matchAll(/^@\w+\{([^,\s]+),/gm)].map((match) => match[1]);
  structured.path = target;
  structured.citationKeys = citationKeys;
  structured.replaced = previous !== null;
  const keyList = citationKeys.length > 60 ? `${citationKeys.slice(0, 60).join(", ")}, …` : citationKeys.join(", ");
  const summary = `${previous === null ? "Wrote" : "Updated"} ${target} with ${String(citable.length)} entr${citable.length === 1 ? "y" : "ies"} from ${label}.${skipped > 0 ? ` Skipped ${String(skipped)} note(s) or attachment(s).` : ""}\nCitation keys: ${keyList}`;
  return { content: [{ type: "text", text: summary }], structuredContent: structured };
}

function failure(error) {
  const code = error instanceof ZoteroRequestError ? error.code : "zotero_error";
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text", text: `[${code}] ${message}` }],
    structuredContent: { error: { code, message } },
    isError: true,
  };
}

export const CITE_TOOL = {
  name: "cite",
  description: "Format citations for library items: BibTeX or BibLaTeX entries, CSL-JSON, RIS, or formatted text in a citation style (in-text citation plus bibliography entry, e.g. style \"apa\", \"chicago-author-date\", \"ieee\", \"nature\"). Library-only — give keys (1–200 item keys), a collection (with subcollections when recursive), or both (the union is cited); there is no way to cite a paper that is not in Zotero yet, so file it first with add_item or paper_download's save_to_zotero. Pass path to also write the export into the bridge's Zotero workspace (format bibtex or biblatex) and get the citation keys back for \\cite.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      keys: { type: "array", items: { type: "string" }, minItems: 1, maxItems: KEY_MAX, description: "1–200 Zotero item keys (8-character base32, as returned by get_item / search_library). May be combined with collection (the union is cited)." },
      collection: { type: "string", description: "Collection key or name (\"parent/child\" paths work). May be combined with keys (the union is cited)." },
      recursive: { type: "boolean", description: "Include subcollections in collection mode (default true)." },
      format: { type: "string", enum: ["bibtex", "biblatex", "csljson", "ris", "text"], description: "Output format (default bibtex). \"text\" renders an in-text citation plus bibliography entry in a CSL style. Writing a file via path requires bibtex or biblatex." },
      style: { type: "string", description: "CSL style id for format \"text\" (default \"apa\")." },
      locale: { type: "string", description: "For format \"text\", e.g. \"en-US\", \"zh-CN\"." },
      library: { type: "string", description: "Library: \"user\" (My Library, default) or \"g<groupId>\"." },
      path: { type: "string", description: "Workspace-relative .bib path to write the export to (format must be bibtex or biblatex); the result then carries the absolute path, the citation keys for \\cite, and whether the file was created or replaced. Refused when it escapes the bridge's Zotero workspace." },
    },
    required: [],
  },
};

export const CITE_TOOLS = [CITE_TOOL];
export const CITE_TOOL_NAMES = new Set(CITE_TOOLS.map((tool) => tool.name));

/** Run the local cite tool; returns an MCP tool result object. */
export async function executeCiteTool(name, args) {
  if (name !== "cite") {
    return {
      content: [{ type: "text", text: `unknown cite tool: ${String(name)}` }],
      isError: true,
    };
  }
  try {
    return await executeCite(args ?? {});
  } catch (error) {
    return failure(error);
  }
}