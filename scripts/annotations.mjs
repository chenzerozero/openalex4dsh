// annotations.mjs — the bridge owns session highlights end to end.
//
// What lives here:
//   * the in-memory highlight store (ids, savedAs bookkeeping, clearing),
//   * the PDF quote→rect geometry (pdfjs-dist as a library — no bundle edit),
//   * the single local `highlight` tool with three actions: add (session
//     highlight), save (persist session highlights to Zotero), clear (remove
//     session highlights from the panel).
//
// action "add" has NO save parameter by design: a new highlight is always
// session only, and persisting one is a separate, user-authorized call with
// action "save". Writes go through zotero-io.mjs; this module never talks to
// the Zotero API directly.
//
// The text/geometry routines below are a port of the vendored server's
// src/domain/text.ts (buildPage / normalize / findQuote / rectsFor /
// sortIndex). They are kept here so the bridge can resolve a quote without
// round-tripping through server.mjs; server.mjs keeps its own copy for
// read_fulltext / find_in_pdf, so the two must stay behaviorally identical.

import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, sep } from "node:path";
import { navigate } from "./view-state.mjs";
import { ZoteroIoError, attachmentFilePath, createItems, resolvePdf } from "./zotero-io.mjs";

const LIBRARY_PATTERN = /^(user|g\d+)$/u;
const KEY_PATTERN = /^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u;
const QUOTE_MIN = 3;
const QUOTE_MAX = 5000;
const COMMENT_MAX = 5000;

const COLORS = {
  yellow: "#ffd400",
  red: "#ff6666",
  green: "#5fb236",
  blue: "#2ea8e5",
  purple: "#a28ae5",
  magenta: "#e56eee",
  orange: "#f19837",
  gray: "#aaaaaa",
};

// ---------------------------------------------------------------------------
// Text geometry (port of server.mjs src/domain/text.ts)
// ---------------------------------------------------------------------------

function buildPage(items, page) {
  let text = "";
  const spans = [];
  let previous = null;
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = item.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || item.height || 10;
    if (previous && item.str) {
      const sameLine = Math.abs(f - previous.y) < size * 0.5;
      const last = text.at(-1) ?? "\n";
      if (!sameLine && !/\s/.test(last)) text += "\n";
      else if (sameLine && e - previous.x2 > size * 0.15 && !/\s/.test(last) && !/^\s/.test(item.str)) text += " ";
    }
    if (item.str) {
      const start = text.length;
      text += item.str;
      spans.push({ start, end: text.length, x: e, y: f, width: item.width, size });
      previous = { x2: e + item.width, y: f, size };
    }
    if (item.hasEOL && !text.endsWith("\n")) text += "\n";
  }
  return {
    index: page.index,
    label: page.label,
    width: page.width,
    height: page.height,
    originX: page.originX ?? 0,
    originY: page.originY ?? 0,
    text,
    spans,
  };
}

function readableText(text) {
  return text
    .replace(new RegExp("(\\p{Ll})-\\n(\\p{Ll})", "gu"), "$1$2")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const FOLD = {
  "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u201B": "'", "\u2032": "'",
  "\u201C": '"', "\u201D": '"', "\u201E": '"', "\u2033": '"',
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2015": "-", "\u2212": "-",
  "\u00AD": "", "\u200B": "", "\u2026": "...",
};

function normalize(text, compact = false) {
  let value = "";
  const map = [];
  let pendingSpace = -1;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "-" && text[index + 1] === "\n" && /\p{Ll}/u.test(text[index - 1] ?? "") && /\p{Ll}/u.test(text[index + 2] ?? "")) {
      index += 1;
      continue;
    }
    if (/\s/.test(char)) {
      if (!compact && pendingSpace < 0 && value.length) pendingSpace = index;
      continue;
    }
    const folded = (FOLD[char] ?? char).normalize("NFKC").toLowerCase();
    if (!folded) continue;
    if (pendingSpace >= 0) {
      value += " ";
      map.push(pendingSpace);
      pendingSpace = -1;
    }
    for (const part of folded) {
      value += part;
      map.push(index);
    }
  }
  return { value, map };
}

function findInPage(page, quote, from = 0) {
  for (const compact of [false, true]) {
    const haystack = normalize(page.text, compact);
    const needle = normalize(quote, compact).value.trim();
    if (!needle) return null;
    const startAt = haystack.map.findIndex((original) => original >= from);
    if (startAt < 0) continue;
    const position = haystack.value.indexOf(needle, startAt);
    if (position >= 0) {
      return {
        pageIndex: page.index,
        start: haystack.map[position],
        end: haystack.map[position + needle.length - 1] + 1,
      };
    }
  }
  const parts = quote.split(/\s*(?:\.\.\.|…|\[\s*\.\.\.\s*\])\s*/).filter((part) => part.trim().length >= 8);
  if (parts.length >= 2) {
    const first = findInPage(page, parts[0], from);
    if (first) {
      const last = findInPage(page, parts.at(-1), first.end);
      if (last && last.end - first.start < 3000) return { pageIndex: page.index, start: first.start, end: last.end };
    }
  }
  return null;
}

function findQuote(pages, quote, preferredPage) {
  const order = preferredPage !== undefined && pages[preferredPage]
    ? [pages[preferredPage], ...pages.filter((page) => page.index !== preferredPage)]
    : pages;
  for (const page of order) {
    const match = findInPage(page, quote);
    if (match) return match;
  }
  for (let index = 0; index + 1 < pages.length; index++) {
    const a = pages[index];
    const b = pages[index + 1];
    const joined = { ...a, text: `${a.text}\n${b.text}` };
    const match = findInPage(joined, quote);
    if (match && match.start < a.text.length && match.end > a.text.length) {
      return { pageIndex: a.index, start: match.start, end: a.text.length };
    }
  }
  return null;
}

// Helvetica advance widths for ASCII 32..126, used to split a span's width
// across the characters a match covers.
const ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

function charWidth(char) {
  const code = char.codePointAt(0) ?? 32;
  if (code >= 32 && code < 127) return ASCII_WIDTHS[code - 32];
  if ((code >= 11904 && code <= 40959) || (code >= 44032 && code <= 55215) || (code >= 65280 && code <= 65519)) return 1000;
  return 556;
}

function fraction(text, offset) {
  let before = 0;
  let total = 0;
  let index = 0;
  for (const char of text) {
    const width = charWidth(char);
    if (index < offset) before += width;
    total += width;
    index += char.length;
  }
  return total ? before / total : 0;
}

function rectsFor(page, start, end) {
  const rects = [];
  for (const span of page.spans) {
    if (span.end <= start || span.start >= end) continue;
    const text = page.text.slice(span.start, span.end);
    const from = Math.max(start, span.start) - span.start;
    const to = Math.min(end, span.end) - span.start;
    const x1 = span.x + span.width * fraction(text, from);
    const x2 = span.x + span.width * fraction(text, to);
    const rect = [x1, span.y - span.size * 0.25, x2, span.y + span.size * 0.75];
    const last = rects.at(-1);
    if (last && Math.abs(last[1] - rect[1]) < span.size * 0.3 && rect[0] - last[2] < span.size * 1.5 && rect[0] >= last[0] - 1) {
      last[2] = Math.max(last[2], rect[2]);
      last[1] = Math.min(last[1], rect[1]);
      last[3] = Math.max(last[3], rect[3]);
    } else {
      rects.push(rect);
    }
  }
  return rects.map((rect) => rect.map((value) => Math.round(value * 1000) / 1000));
}

function sortIndex(page, offset, rects) {
  const top = rects.length ? Math.max(0, Math.floor(page.originY + page.height - Math.max(...rects.map((rect) => rect[3])))) : 0;
  const pad = (value, width) => String(Math.min(Math.max(Math.floor(value), 0), 10 ** width - 1)).padStart(width, "0");
  return `${pad(page.index, 5)}|${pad(offset, 6)}|${pad(top, 5)}`;
}

function textAt(page, start, end) {
  return readableText(page.text.slice(start, end)).replace(/\s+/g, " ");
}

function pageIndexFor(pages, page) {
  const number = Number(page);
  if (Number.isInteger(number) && number >= 1 && number <= pages.length) return number - 1;
  return undefined;
}

function resolveColor(color) {
  if (color === undefined || color === null || color === "") return COLORS.purple;
  const named = COLORS[String(color).toLowerCase()];
  if (named) return named;
  if (/^#[0-9a-f]{6}$/iu.test(color)) return String(color).toLowerCase();
  throw new ZoteroIoError("invalid_input", `Unknown color ${JSON.stringify(color)}. Use ${Object.keys(COLORS).join(", ")} or #rrggbb.`);
}

// ---------------------------------------------------------------------------
// PDF extraction cache
// ---------------------------------------------------------------------------

const pdfCache = new Map();
const PDF_CACHE_LIMIT = 4;
let pdfjsModule = null;

async function loadPdfjs() {
  if (pdfjsModule === null) pdfjsModule = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsModule;
}

/** cmaps + standard fonts ship inside pdfjs-dist; without them CJK text is
 *  silently missing, so resolve the data dir the same way server.mjs does. */
function pdfjsDataDir() {
  try {
    const require = createRequire(import.meta.url);
    const candidate = dirname(require.resolve("pdfjs-dist/package.json"));
    return `${candidate}${sep}`;
  } catch {
    return null;
  }
}

async function pdfPages(path) {
  const info = await stat(path);
  const stamp = `${info.mtimeMs}:${info.size}`;
  const cached = pdfCache.get(path);
  if (cached?.stamp === stamp) return cached.pages;
  const pdfjs = await loadPdfjs();
  const dataDir = pdfjsDataDir();
  const data = new Uint8Array(await readFile(path));
  const task = pdfjs.getDocument({
    data,
    ...(dataDir ? { cMapUrl: `${dataDir}cmaps/`, standardFontDataUrl: `${dataDir}standard_fonts/`, cMapPacked: true } : {}),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (error) {
    throw new ZoteroIoError("not_pdf", error?.name === "PasswordException" ? "The PDF is password-protected." : `Could not read the PDF: ${error?.message ?? String(error)}`);
  }
  try {
    const labels = await doc.getPageLabels().catch(() => null);
    const pages = [];
    for (let index = 0; index < doc.numPages; index++) {
      const page = await doc.getPage(index + 1);
      const [x1, y1, x2, y2] = page.view;
      const content = await page.getTextContent();
      pages.push(buildPage(content.items, {
        index,
        label: Array.isArray(labels) ? labels[index] || String(index + 1) : String(index + 1),
        width: x2 - x1,
        height: y2 - y1,
        originX: x1,
        originY: y1,
      }));
      page.cleanup();
    }
    const entry = { stamp, pages };
    pdfCache.delete(path);
    pdfCache.set(path, entry);
    while (pdfCache.size > PDF_CACHE_LIMIT) pdfCache.delete(pdfCache.keys().next().value);
    return pages;
  } finally {
    await task.destroy();
  }
}

/** Pages for an attachment, resolving the file path through Zotero. */
async function pagesFor(library, attachmentKey) {
  return pdfPages(await attachmentFilePath(library, attachmentKey));
}

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

const highlights = [];
let sequence = 0;

/** Snapshot for the panel state (panel-state.mjs folds this into state.json). */
export function sessionHighlights() {
  return highlights.map((highlight) => ({ ...highlight }));
}

function findHighlights(ids, key) {
  if (Array.isArray(ids) && ids.length > 0) {
    const missing = ids.filter((id) => !highlights.some((highlight) => highlight.id === id));
    if (missing.length > 0) throw new ZoteroIoError("not_found", `No highlight ${missing.join(", ")} in this session.`);
    return highlights.filter((highlight) => ids.includes(highlight.id));
  }
  if (typeof key === "string" && key !== "") {
    return highlights.filter((highlight) => highlight.itemKey === key || highlight.attachmentKey === key);
  }
  return [...highlights];
}

// ---------------------------------------------------------------------------
// Tool results
// ---------------------------------------------------------------------------

function failure(error) {
  const code = error instanceof ZoteroIoError ? error.code : "zotero_error";
  const message = error instanceof Error ? error.message : String(error);
  return {
    content: [{ type: "text", text: `[${code}] ${message}` }],
    structuredContent: { error: { code, message } },
    isError: true,
  };
}

function ok(text, structured) {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

const SESSION_REMINDER = "\n\n[openalex4dsh] This highlight exists only for the current session. Tell the user it can be saved to Zotero as a real annotation with the highlight tool's save action, and call that only with the user's explicit agreement.";

// ---------------------------------------------------------------------------
// Executors
// ---------------------------------------------------------------------------

async function executeHighlight(args) {
  const library = args.library ?? "user";
  if (!LIBRARY_PATTERN.test(library)) return failure(new ZoteroIoError("invalid_input", `Unknown library ${JSON.stringify(args.library)}. Use "user" or "g<groupId>".`));
  const key = typeof args.key === "string" ? args.key.trim().toUpperCase() : "";
  if (!KEY_PATTERN.test(key)) return failure(new ZoteroIoError("invalid_input", `Invalid key ${JSON.stringify(args.key ?? "")} — expected an 8-character Zotero item key.`));
  const quote = typeof args.quote === "string" ? args.quote : "";
  if (quote.length < QUOTE_MIN || quote.length > QUOTE_MAX) {
    return failure(new ZoteroIoError("invalid_input", `quote must be a string of ${QUOTE_MIN}..${QUOTE_MAX} characters.`));
  }
  const comment = typeof args.comment === "string" ? args.comment.slice(0, COMMENT_MAX) : "";
  let color;
  try {
    color = resolveColor(args.color);
  } catch (error) {
    return failure(error);
  }

  const { item, attachment } = await resolvePdf(library, key);
  const pages = await pagesFor(library, attachment.key);
  const preferred = args.page === undefined ? undefined : pageIndexFor(pages, args.page);
  const match = findQuote(pages, quote, preferred);
  if (match === null) {
    const title = String(item.data.title ?? key);
    return failure(new ZoteroIoError("quote_not_found", `Could not find the quote in "${title}". Copy the passage exactly from read_fulltext or find_in_pdf (a shorter, distinctive quote works best).`));
  }
  const page = pages[match.pageIndex];
  const highlight = {
    id: `h${++sequence}`,
    library,
    attachmentKey: attachment.key,
    itemKey: item.key,
    pageIndex: page.index,
    pageLabel: page.label,
    quote: textAt(page, match.start, match.end),
    comment,
    color,
    rects: rectsFor(page, match.start, match.end),
    createdAt: Date.now(),
  };
  highlights.push(highlight);
  if (args.open !== false) {
    navigate({ kind: "reader", library, itemKey: highlight.itemKey, attachmentKey: highlight.attachmentKey, pageIndex: highlight.pageIndex, highlightId: highlight.id });
  }
  const printed = highlight.pageLabel !== String(highlight.pageIndex + 1) ? ` (printed ${highlight.pageLabel})` : "";
  return ok(`Highlighted ${highlight.id} on page ${highlight.pageIndex + 1}${printed}: \u201C${highlight.quote}\u201D.${SESSION_REMINDER}`, {
    library,
    highlight: { id: highlight.id, page: highlight.pageIndex + 1, attachmentKey: highlight.attachmentKey, savedAs: null },
  });
}

async function executeSaveToZotero(args) {
  const selected = findHighlights(Array.isArray(args.ids) ? args.ids : undefined, typeof args.key === "string" ? args.key : undefined);
  const pending = selected.filter((highlight) => !highlight.savedAs);
  if (pending.length === 0) {
    return ok("Nothing to save; those highlights are already in Zotero.", { saved: [] });
  }
  const byLibrary = new Map();
  for (const highlight of pending) {
    const list = byLibrary.get(highlight.library) ?? [];
    list.push(highlight);
    byLibrary.set(highlight.library, list);
  }
  const saved = [];
  for (const [library, list] of byLibrary) {
    const objects = [];
    for (const highlight of list) {
      const pages = await pagesFor(library, highlight.attachmentKey);
      const page = pages[highlight.pageIndex];
      const match = page === undefined ? null : findQuote([page], highlight.quote);
      objects.push({
        itemType: "annotation",
        parentItem: highlight.attachmentKey,
        annotationType: "highlight",
        annotationText: highlight.quote,
        annotationComment: highlight.comment,
        annotationColor: highlight.color,
        annotationPageLabel: highlight.pageLabel,
        annotationSortIndex: page === undefined ? "" : sortIndex(page, match?.start ?? 0, highlight.rects),
        annotationPosition: JSON.stringify({ pageIndex: highlight.pageIndex, rects: highlight.rects }),
        tags: [],
      });
    }
    const keys = await createItems(library, objects);
    list.forEach((highlight, index) => {
      highlight.savedAs = keys[index];
      saved.push({ id: highlight.id, key: keys[index] });
    });
  }
  const already = selected.length - saved.length;
  const pairs = saved.map((entry) => `${entry.id} \u2192 ${entry.key}`).join(", ");
  return ok(`Saved ${saved.length} highlight(s) to Zotero: ${pairs}.${already > 0 ? ` ${already} were already saved.` : ""}`, { saved });
}

function executeClearHighlights(args) {
  const selected = findHighlights(Array.isArray(args.ids) ? args.ids : undefined, typeof args.key === "string" ? args.key : undefined);
  const remove = new Set(selected.map((highlight) => highlight.id));
  for (let index = highlights.length - 1; index >= 0; index -= 1) {
    if (remove.has(highlights[index].id)) highlights.splice(index, 1);
  }
  return ok(`Removed ${remove.size} highlight(s).`, { removed: remove.size });
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

export const HIGHLIGHT_TOOL = {
  name: "highlight",
  description: "One tool, three actions. add: highlight a passage in an item's PDF with an optional comment, shown in the panel's reader as your highlight (distinct from the user's); the highlight lasts for this session only and is never written to Zotero here. save: persist session highlights to Zotero as real highlight annotations on the PDF (with their comments), so they stay in the user's library — only with the user's explicit agreement. clear: remove your session highlights from the panel; annotations already saved to Zotero stay. For add, the quote must be copied from the PDF text (read_fulltext / find_in_pdf); matching ignores case, spacing and hyphenation, and \"start \u2026 end\" spans a longer passage.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["add", "save", "clear"], description: "add = create a session highlight (needs key + quote); save = persist session highlights to Zotero (only with the user's explicit agreement); clear = remove session highlights from the panel." },
      key: { type: "string", description: "Item key or PDF attachment key (add: required; save/clear: scope to this item)." },
      quote: { type: "string", minLength: QUOTE_MIN, maxLength: QUOTE_MAX, description: "Passage to highlight, copied from the PDF text (add: required)." },
      page: { type: "integer", minimum: 1, description: "Physical page to look on first." },
      comment: { type: "string", maxLength: COMMENT_MAX, description: "Optional comment attached to the highlight." },
      color: { type: "string", description: `${Object.keys(COLORS).join(", ")} or #rrggbb (default purple).` },
      open: { type: "boolean", description: "Open the reader at the highlight (default true)." },
      library: { type: "string", description: "Library: \"user\" (My Library, default) or \"g<groupId>\"." },
      ids: { type: "array", items: { type: "string" }, description: "Highlight ids for save/clear; omit to affect every session highlight (save: only the unsaved ones)." },
    },
    required: ["action"],
  },
};

export const ANNOTATION_TOOLS = [HIGHLIGHT_TOOL];
export const ANNOTATION_TOOL_NAMES = new Set(ANNOTATION_TOOLS.map((tool) => tool.name));

/** Run the merged highlight tool; `args.action` routes to add/save/clear.
 *  Returns an MCP tool result object. */
export async function executeAnnotationTool(name, args) {
  const input = args ?? {};
  try {
    if (name === "highlight") {
      if (input.action === "add") return await executeHighlight(input);
      if (input.action === "save") return await executeSaveToZotero(input);
      if (input.action === "clear") return executeClearHighlights(input);
      return failure(new ZoteroIoError("invalid_input", `Unknown action ${JSON.stringify(input.action ?? "")}. Use "add", "save" or "clear".`));
    }
  } catch (error) {
    return failure(error);
  }
  return { content: [{ type: "text", text: `unknown annotation tool: ${String(name)}` }], isError: true };
}