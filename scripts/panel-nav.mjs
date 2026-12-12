// panel-nav.mjs — open_item, natively (the former show_items is folded in:
// keys/itemKeys list mode). Both modes fetch item data through
// zotero-client.mjs, decide the target view exactly like server.mjs did
// (item vs reader, parent key, missing-key handling), and hand the view to
// view-state.mjs so state.json carries it at the source instead of the panel
// ever seeing a dead view.

import { navigate } from "./view-state.mjs";
import { KEY_PATTERN } from "./zotero-client.mjs";

const LIBRARY_PATTERN = /^(user|g\d+)$/u;

function failure(code, message) {
  return {
    content: [{ type: "text", text: `[${code}] ${message}` }],
    structuredContent: { error: { code, message } },
    isError: true,
  };
}

function readArgs(args) {
  const key = typeof args.key === "string" ? args.key.trim().toUpperCase() : "";
  if (!KEY_PATTERN.test(key)) return { error: failure("invalid_input", `Invalid key ${JSON.stringify(args.key ?? "")} — expected an 8-character Zotero item key such as 7ERC5QFW.`) };
  const library = args.library ?? "user";
  if (!LIBRARY_PATTERN.test(library)) return { error: failure("invalid_input", `Unknown library ${JSON.stringify(args.library)}. Use "user" or "g<groupId>".`) };
  return { key, library };
}

function attachmentInfo(raw) {
  const contentType = String(raw.data.contentType ?? "");
  return {
    key: raw.key,
    title: String(raw.data.title || raw.data.filename || "Attachment"),
    contentType,
    linkMode: String(raw.data.linkMode ?? ""),
    ...raw.data.filename ? { filename: String(raw.data.filename) } : {},
    ...raw.data.url ? { url: String(raw.data.url) } : {},
    isPdf: contentType === "application/pdf" && raw.data.linkMode !== "linked_url",
    parent: raw.data.parentItem ?? null,
  };
}

/** Minimal mirror of server.mjs's summarize(): enough for open_item's title
 *  and PDF detection (no venue/creator/year fields needed there). */
function summarize(raw) {
  const data = raw.data;
  const isPdfAttachment = data.itemType === "attachment" && data.contentType === "application/pdf";
  const best = raw.links?.attachment;
  const bestKey = best?.href?.split("/").pop();
  const pdf = isPdfAttachment
    ? { key: raw.key }
    : best?.attachmentType === "application/pdf" && bestKey ? { key: bestKey } : null;
  const title = String(data.title ?? "").trim()
    || (data.itemType === "note" ? String(data.note ?? "").replace(/<[^>]+>/gu, " ").split("\n")[0].slice(0, 120) : "")
    || String(data.filename ?? "")
    || "(untitled)";
  return { key: raw.key, itemType: data.itemType, title, pdf };
}

/** Item detail shaped for open_item: title, parent, attachments, pdf key. */
async function itemDetail(client, library, key) {
  const raw = await client.getItem(library, key);
  const children = raw.data.itemType === "attachment" || raw.data.itemType === "note" ? [] : await client.getChildren(library, key);
  const attachments = [];
  const own = raw.data.itemType === "attachment" ? [raw] : children;
  for (const child of own) {
    if (child.data.itemType === "attachment") attachments.push(attachmentInfo(child));
  }
  attachments.sort((a, b) => Number(b.isPdf) - Number(a.isPdf) || a.title.localeCompare(b.title));
  const summary = summarize(raw);
  const firstPdf = attachments.find((attachment) => attachment.isPdf);
  return {
    ...summary,
    library,
    attachments,
    parent: raw.data.parentItem ?? null,
    pdf: summary.pdf ?? (firstPdf ? { key: firstPdf.key } : null),
  };
}

async function executeOpenItem(args, ctx) {
  const { key, library, error } = readArgs(args ?? {});
  if (error) return error;
  const view = args.view;
  if (view !== undefined && view !== "reader" && view !== "details") {
    return failure("invalid_input", `Unknown view ${JSON.stringify(view)}. Use "reader" or "details".`);
  }
  if (args.page !== undefined && (!Number.isInteger(args.page) || args.page < 1)) {
    return failure("invalid_input", `page must be an integer >= 1 (got ${JSON.stringify(args.page)}).`);
  }

  let detail;
  try {
    detail = await itemDetail(ctx.client, library, key);
  } catch (err) {
    return failure(err.code ?? "zotero_error", err.message ?? String(err));
  }

  const pdfKey = detail.itemType === "attachment" && detail.attachments[0]?.isPdf ? detail.key : detail.pdf?.key;
  if (view === "details" || !pdfKey) {
    navigate({ kind: "item", library, key: detail.parent ?? detail.key });
    return {
      content: [{ type: "text", text: `Showing "${detail.title}" in the Zotero panel${!pdfKey && view !== "details" ? " (it has no PDF)" : ""}.` }],
      structuredContent: { library, key: detail.key, view: "item" },
    };
  }

  // server.mjs resolves page/quote against extracted PDF text; the bridge has
  // no pdfjs, so a physical page maps straight through and a quote opens at
  // the start with the same note server.mjs uses when the quote is missed.
  let pageIndex;
  let note = "";
  if (args.page !== undefined) pageIndex = args.page - 1;
  if (typeof args.quote === "string" && args.quote !== "") note = " The quote was not found; opened at the start.";
  navigate({ kind: "reader", library, itemKey: detail.parent ?? detail.key, attachmentKey: pdfKey, ...(pageIndex !== undefined ? { pageIndex } : {}) });
  return {
    content: [{ type: "text", text: `Opened "${detail.title}" in the Zotero panel${pageIndex !== undefined ? ` at page ${pageIndex + 1}` : ""}.${note}` }],
    structuredContent: { library, key: detail.key, attachmentKey: pdfKey, view: "reader", page: pageIndex !== undefined ? pageIndex + 1 : null },
  };
}

async function executeShowItems(args, ctx) {
  const input = args ?? {};
  const list = input.keys ?? input.itemKeys;
  const keys = [...new Set(Array.isArray(list) ? list : [])].map((key) => (typeof key === "string" ? key.trim().toUpperCase() : key));
  if (keys.length === 0 || keys.length > 200) return failure("invalid_input", `keys must be a list of 1..200 item keys (got ${JSON.stringify(list)}).`);
  for (const key of keys) {
    if (typeof key !== "string" || !KEY_PATTERN.test(key)) return failure("invalid_input", `Invalid key ${JSON.stringify(key)} — expected an 8-character Zotero item key.`);
  }
  const title = typeof input.title === "string" ? input.title : "";
  if (title.length < 1 || title.length > 120) return failure("invalid_input", `title must be a string of 1..120 characters (got ${JSON.stringify(input.title)}).`);
  const library = input.library ?? "user";
  if (!LIBRARY_PATTERN.test(library)) return failure("invalid_input", `Unknown library ${JSON.stringify(input.library)}. Use "user" or "g<groupId>".`);

  let found;
  try {
    found = await ctx.client.getItemsByKeys(library, keys);
  } catch (err) {
    return failure(err.code ?? "zotero_error", err.message ?? String(err));
  }
  const foundKeys = new Set(found.map((item) => item.key));
  const missing = keys.filter((key) => !foundKeys.has(key));
  if (missing.length === keys.length) return failure("not_found", `None of these keys exist: ${missing.join(", ")}.`);

  navigate({ kind: "items", library, title, keys: keys.filter((key) => !missing.includes(key)) });
  return {
    content: [{ type: "text", text: `Showing ${keys.length - missing.length} item(s) in the Zotero panel under "${title}".${missing.length ? ` Unknown keys skipped: ${missing.join(", ")}.` : ""}` }],
    structuredContent: { library, keys, view: "items" },
  };
}

export const OPEN_ITEM_TOOL = {
  name: "open_item",
  description: "Show item(s) in the Zotero side panel. With `key`: its PDF in the reader (optionally at a physical page, or at the page of a quote), or its details — use it to point the user at evidence. With `keys` (or the alias `itemKeys`): a list of items under a title, e.g. the papers you used for an answer, so the user can browse, open and select them.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      key: { type: "string", pattern: "^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$", description: "8-character key of the item to show (Zotero's base-32 alphabet, as returned by get_item / search_library)." },
      keys: { type: "array", items: { type: "string", pattern: "^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$" }, minItems: 1, maxItems: 200, description: "List mode: 8-character keys of the items to show under `title` instead of opening a single item." },
      itemKeys: { type: "array", items: { type: "string", pattern: "^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$" }, minItems: 1, maxItems: 200, description: "Alias for `keys`." },
      title: { type: "string", minLength: 1, maxLength: 120, description: 'Heading for the list (list mode: required), e.g. "Papers on capture checking".' },
      page: { type: "integer", minimum: 1, description: "Physical page to open (as in read_fulltext)." },
      quote: { type: "string", description: "Open at the page containing this text." },
      view: { type: "string", enum: ["reader", "details"], description: "Default: reader when the item has a PDF, otherwise details." },
      library: { type: "string", pattern: "^(user|g\\d+)$", description: 'Library: "user" (My Library, default) or "g<groupId>" for a group library (see list_collections).' },
    },
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  meta: {
    ui: { resourceUri: "ui://zotero/panel.html", surface: "zotero", visibility: ["model", "app"] },
    "openai/ui": { preferredModelDisplayMode: "fullscreen" },
  },
};

export const PANEL_NAV_TOOLS = [OPEN_ITEM_TOOL];
export const PANEL_NAV_TOOL_NAMES = new Set(PANEL_NAV_TOOLS.map((tool) => tool.name));

/** Run the merged nav tool. `context` = { client } (the zotero-client
 *  instance). keys/itemKeys present → list mode (the former show_items),
 *  otherwise single-item mode. */
export async function executePanelNavTool(name, args, context) {
  const ctx = { client: context?.client ?? null };
  if (name !== "open_item") return failure("invalid_input", `unknown panel-nav tool: ${String(name)}`);
  const input = args ?? {};
  if (input.keys !== undefined || input.itemKeys !== undefined) return executeShowItems(input, ctx);
  return executeOpenItem(input, ctx);
}
