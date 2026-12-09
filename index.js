import path from "node:path";
import { access, mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const API_ROOT = "https://api.openalex.org";
const CONTENT_ROOT = "https://content.openalex.org";
const CROSSREF_ROOT = "https://api.crossref.org";
const CROSSREF_USER_AGENT = "OpenAlex4DSH/2.0 (DSH plugin; BibTeX enrichment for the OpenAlex4DSH tools)";
const MAX_PER_PAGE = 100;
const MAX_DEEP_PAGING = 10_000;
const REQUEST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MAX_RETRIES = 3;
const REFERENCE_CAP = 200;
const REFERENCE_CHUNK = 100;
const BIBTEX_BATCH_MAX = 50;
/** Wall-clock budget for one paper_bibtex call; stays under its 300s tool timeout. */
const BIBTEX_TIME_BUDGET_MS = 240_000;
/** Wall-clock budget for one paper_download call. The clock starts before work
 * resolution, so resolution and the CVF search probes consume it too; every
 * download attempt is then capped by the budget still left, so trailing
 * candidates cannot push the call past it. The 900s tool timeout stays above
 * this as a backstop. */
const DOWNLOAD_TIME_BUDGET_MS = 720_000;
/** Per-request cap for the CVF open-access search probes; failures are silent. */
const CVF_SEARCH_TIMEOUT_MS = 45_000;

/** Venues that map onto a CVF open-access conference year directory.
 * Word-bounded so ICCVW/CVPRW-style workshop names do not match; ECCV is
 * published by ECVA, not the CVF — it must never match here. */
const CVF_VENUE_PATTERN = /\b(CVPR|ICCV|WACV|3DV)\b|Computer Vision and Pattern Recognition|International Conference on Computer Vision|Winter Conference on Applications of Computer Vision/i;

/** CJK-aware name/script detection (Han, kana, Hangul). */
const CJK_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Filter keys OpenAlex documents but the properties registry does not list. */
const SPECIAL_FILTER_KEYS = new Set(["cites"]);

const ENTITY_TYPES = new Set(["author", "source", "publisher", "institution"]);

const TITLE_STOPWORDS = new Set([
	"a", "an", "the", "on", "of", "in", "for", "with", "and", "or", "to",
	"toward", "towards", "via", "from", "by", "this", "these", "those",
	"is", "are", "was", "were", "be", "we", "you", "their", "its", "it",
	"as", "at", "into", "about", "above", "after", "before", "between",
	"through", "against", "during", "but", "however", "thus", "therefore"
]);

/** Resolve the OpenAlex API key from the DSH credential store only (set from
 * the plugin's settings page). Without a stored key, requests run under
 * OpenAlex anonymous rate limits. Never log or surface the key itself. */
async function resolveApiKey(ctx) {
	try {
		const credentials = ctx.get?.("credentials");
		if (credentials != null) {
			const hit = await credentials.resolve("OPENALEX_API_KEY");
			if (hit != null && typeof hit.value === "string" && hit.value !== "") {
				return hit.value;
			}
		}
	} catch {
		// No credential store mounted: run anonymously.
	}
	return "";
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Retry-After-aware backoff: honor the header when usable, else 1s/2s/4s + jitter. */
function retryDelayMs(response, attempt) {
	let delayFromHeader = null;
	const header = response.headers?.get?.("retry-after");
	if (typeof header === "string" && header !== "") {
		const seconds = Number(header);
		if (Number.isFinite(seconds)) delayFromHeader = seconds * 1000;
		else {
			const when = Date.parse(header);
			if (Number.isFinite(when)) delayFromHeader = when - Date.now();
		}
	}
	if (delayFromHeader !== null && Number.isFinite(delayFromHeader)) {
		delayFromHeader = Math.max(0, Math.min(delayFromHeader, 30_000));
	}
	const backoff = 1000 * 2 ** attempt;
	return (delayFromHeader ?? backoff) + Math.floor(Math.random() * 250);
}

/** Fetch JSON with retry on 429/5xx. Errors never embed the URL (it may carry the api key). */
async function requestJson(url, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
	let attempt = 0;
	for (;;) {
		const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
		if (response.ok) return await response.json();
		const retryable = response.status === 429 || response.status >= 500;
		if (!retryable || attempt >= MAX_RETRIES) {
			const body = await response.text().catch(() => "");
			const error = new Error(
				`OpenAlex request failed (HTTP ${String(response.status)}): ${body.slice(0, 300)}`
			);
			error.status = response.status;
			throw error;
		}
		await sleep(retryDelayMs(response, attempt));
		attempt += 1;
	}
}

/** Attach the runtime api key to a URL when one is configured. */
function withApiKey(url, apiKey) {
	try {
		const parsed = new URL(url);
		if (apiKey !== "") parsed.searchParams.set("api_key", apiKey);
		return parsed.toString();
	} catch {
		return url;
	}
}

/** Build an OpenAlex works-list URL from whitelisted params. */
function worksUrl(apiKey, params = {}) {
	const url = new URL(`${API_ROOT}/works`);
	for (const [key, value] of Object.entries(params)) {
		if (value === undefined || value === null || value === "") continue;
		url.searchParams.set(key, String(value));
	}
	if (apiKey !== "") url.searchParams.set("api_key", apiKey);
	return url.toString();
}

const str = (value) => (typeof value === "string" ? value.trim() : "");
const strOrNull = (value) => (typeof value === "string" && value !== "" ? value : null);

/** Strip the https://openalex.org/ prefix from an entity id. */
function shortId(value) {
	return String(value ?? "").replace(/^https?:\/\/openalex\.org\//i, "");
}

/* ------------------------------------------------------------------ */
/* Zotero hand-off path resolution (WSL → UNC)                        */
/* ------------------------------------------------------------------ */

/** True when this process runs inside WSL (any distro). */
function runningInWsl() {
	if (process.platform !== "linux") return false;
	const fromEnv = process.env.WSL_DISTRO_NAME;
	if (typeof fromEnv === "string" && fromEnv !== "") return true;
	try {
		return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
	} catch {
		return false;
	}
}

/** WSL distro name (for the UNC share), or null when it cannot be determined.
 * Order: WSL_DISTRO_NAME env var → `wslpath -w /` (wslu package) → null. */
let cachedDistroName;
function wslDistroName() {
	if (cachedDistroName !== undefined) return cachedDistroName;
	const fromEnv = process.env.WSL_DISTRO_NAME;
	if (typeof fromEnv === "string" && fromEnv !== "") {
		cachedDistroName = fromEnv;
		return cachedDistroName;
	}
	try {
		const out = execFileSync("wslpath", ["-w", "/"], { timeout: 3_000, encoding: "utf8" });
		const match = out.trim().match(/^\\\\w(?:sl\.localhost)?\\([^\\]+)\\/);
		cachedDistroName = match?.[1] ?? null;
	} catch {
		cachedDistroName = null;
	}
	return cachedDistroName;
}

/** WSL distro name when running under WSL, else null (kept for output fields). */
function wslDistro() {
	return runningInWsl() ? wslDistroName() : null;
}

/** Classify the environment this plugin runs in, for path shaping:
 * "windows" | "wsl" (Windows Subsystem for Linux) | "macos" | "linux". */
function hostOsKind() {
	if (process.platform === "win32") return "windows";
	if (runningInWsl()) return "wsl";
	if (process.platform === "darwin") return "macos";
	return "linux";
}

/** Translate an agent-side absolute path into one the Zotero host can read,
 * shaped by where this plugin actually runs:
 * - Windows: normalize separators to backslashes — Zotero's path resolver
 *   rejects forward-slash forms (NS_ERROR_FILE_UNRECOGNIZED_PATH).
 * - WSL: Windows-side Zotero reaches the distro filesystem through the UNC
 *   share \\wsl.localhost\<distro>\...; non-POSIX input passes through.
 * - Native Linux/macOS: the path is already host-visible, returned unchanged.
 * The plugin never touches Zotero itself — this only shapes the path string
 * the host agent passes to the zotero MCP import tool. */
function toZoteroVisiblePath(filePath) {
	const text = String(filePath ?? "");
	if (text === "") return "";
	const kind = hostOsKind();
	if (kind === "windows") {
		return text.replace(/\//g, "\\");
	}
	if (kind === "wsl") {
		if (!text.startsWith("/")) return text;
		const distro = wslDistro();
		if (distro === null) return text; // distro name unknown: leave as-is rather than emit a broken UNC
		const unc = text.split("/").filter((part) => part !== "").join("\\");
		return `\\\\wsl.localhost\\${distro}\\${unc}`;
	}
	return text;
}

/** Strip the https://doi.org/ prefix and surrounding noise from a DOI. */
function bareDoi(value) {
	const text = String(value ?? "").trim();
	const doi = text.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
	return /^10\./.test(doi) ? doi : "";
}

/** Extract the bare arXiv id (modern dddd.ddddd or legacy archive/NNNNNNN, no version). */
function arxivBareId(value) {
	let text = String(value ?? "").trim();
	if (text === "") return "";
	text = text
		.replace(/^https?:\/\/arxiv\.org\//i, "")
		.replace(/^(abs|pdf)\//i, "")
		.replace(/^arXiv:/i, "");
	const modern = text.match(/^(\d{4}\.\d{4,5})(v\d+)?$/);
	if (modern !== null) return modern[1];
	const legacy = text.match(/^([a-zA-Z][a-zA-Z-]*(?:\.[a-zA-Z]+)?\/(?:\d{4}\.\d{4,5}|\d{7}))(v\d+)?$/);
	return legacy === null ? "" : legacy[1];
}

/** Ordered author display names of a work. */
function authorNames(work) {
	return (Array.isArray(work.authorships) ? work.authorships : [])
		.map((entry) => entry?.author?.display_name)
		.filter((name) => typeof name === "string" && name !== "");
}

/** OpenAlex "type" of a work, normalized (article, preprint, book, ...). */
function workType(work) {
	const type = work.type;
	return typeof type === "string" ? type : "";
}

/** Primary venue (source) name and type of a work. */
function primarySource(work) {
	const source = work.primary_location?.source;
	if (source === null || typeof source !== "object") return { name: "", type: "" };
	return {
		name: typeof source.display_name === "string" ? source.display_name : "",
		type: typeof source.type === "string" ? source.type : ""
	};
}

/** True when the work has any advertised PDF source. */
function hasAnyPdf(work) {
	if (typeof work.content_urls?.pdf === "string" && work.content_urls.pdf !== "") return true;
	if (work.has_content?.pdf === true) return true;
	if (typeof work.best_oa_location?.pdf_url === "string") return true;
	return (Array.isArray(work.locations) ? work.locations : []).some(
		(location) => typeof location?.pdf_url === "string" && location.pdf_url !== ""
	);
}

/** Normalize one API work record into the trimmed shape returned to callers. */
function trimWork(work) {
	const { name: sourceName, type: sourceType } = primarySource(work);
	return {
		id: shortId(work.id),
		doi: bareDoi(work.doi),
		title: str(work.title ?? work.display_name),
		year: typeof work.publication_year === "number" ? work.publication_year : null,
		authors: authorNames(work).slice(0, 10),
		source_name: sourceName,
		source_type: sourceType,
		cited_by_count: typeof work.cited_by_count === "number" ? work.cited_by_count : 0,
		arxiv_id: arxivBareId(work.ids?.arxiv),
		oa_pdf: hasAnyPdf(work),
		is_retracted: work.is_retracted === true,
		is_pulled: work.is_pulled === true,
		biblio: {
			volume: strOrNull(work.biblio?.volume),
			issue: strOrNull(work.biblio?.issue),
			first_page: strOrNull(work.biblio?.first_page),
			last_page: strOrNull(work.biblio?.last_page)
		}
	};
}

/** Richer summary used by paper_details. */
function trimWorkDetail(work) {
	const trimmed = trimWork(work);
	return {
		...trimmed,
		authors_total: authorNames(work).length,
		publication_date: strOrNull(work.publication_date),
		language: strOrNull(work.language),
		type: workType(work),
		referenced_works_count: Array.isArray(work.referenced_works) ? work.referenced_works.length : 0
	};
}

/** Reconstruct the abstract text from abstract_inverted_index. */
function reconstructAbstract(inverted) {
	if (inverted === null || typeof inverted !== "object") return "";
	const pairs = [];
	for (const [word, positions] of Object.entries(inverted)) {
		if (!Array.isArray(positions)) continue;
		for (const position of positions) {
			if (typeof position === "number") pairs.push([position, word]);
		}
	}
	pairs.sort((a, b) => a[0] - b[0]);
	return pairs.map(([, word]) => word).join(" ");
}

/* ------------------------------------------------------------------ */
/* Filter validation                                                    */
/* ------------------------------------------------------------------ */

let filterKeyCache = null;

/** Lazily load + cache the OpenAlex works filter-key registry (name + alternate keys), lowercased. */
async function getFilterKeys() {
	if (filterKeyCache === null) {
		filterKeyCache = (async () => {
			const data = await requestJson(`${API_ROOT}/properties/works`);
			const registry = data?.properties?.works ?? data?.works ?? null;
			if (registry === null || typeof registry !== "object") {
				throw new Error("OpenAlex properties registry returned an unexpected shape");
			}
			const keys = new Map();
			for (const [name, entry] of Object.entries(registry)) {
				keys.set(name.toLowerCase(), name);
				const alternates = Array.isArray(entry?.alternate_keys) ? entry.alternate_keys : [];
				for (const alt of alternates) {
					if (typeof alt === "string" && alt !== "") keys.set(alt.toLowerCase(), name);
				}
			}
			return keys;
		})().catch((error) => {
			filterKeyCache = null;
			throw error;
		});
	}
	return filterKeyCache;
}

/** Split a filter string on commas that are not inside double quotes. */
function splitFilterSegments(filter) {
	const segments = [];
	let current = "";
	let inQuotes = false;
	for (const ch of filter) {
		if (ch === '"') inQuotes = !inQuotes;
		if (ch === "," && !inQuotes) {
			segments.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	segments.push(current);
	return segments.map((segment) => segment.trim()).filter((segment) => segment !== "");
}

/** Bounded Levenshtein distance (early-exits when over `limit`). */
function levenshtein(a, b, limit) {
	if (a === b) return 0;
	const aLen = a.length;
	const bLen = b.length;
	if (Math.abs(aLen - bLen) > limit) return limit + 1;
	let prev = Array.from({ length: bLen + 1 }, (_, index) => index);
	for (let i = 1; i <= aLen; i += 1) {
		const row = [i];
		let rowMin = i;
		for (let j = 1; j <= bLen; j += 1) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
			if (row[j] < rowMin) rowMin = row[j];
		}
		if (rowMin > limit) return limit + 1;
		prev = row;
	}
	return prev[bLen];
}

/** Up to `count` nearest valid keys for an unknown filter key (prefix/token/levenshtein). */
function nearestKeys(offender, candidates, count) {
	const offenderLower = offender.toLowerCase();
	const offenderTokens = new Set(offenderLower.split(/[^a-z0-9]+/).filter((token) => token !== ""));
	const scored = [];
	for (const candidate of candidates) {
		const lower = candidate.toLowerCase();
		let score = 0;
		let prefix = 0;
		while (prefix < lower.length && prefix < offenderLower.length && lower[prefix] === offenderLower[prefix]) {
			prefix += 1;
		}
		if (prefix >= 3) score += prefix * 2;
		for (const token of lower.split(/[^a-z0-9]+/).filter((token) => token !== "")) {
			if (offenderTokens.has(token)) score += 3;
		}
		if (offenderLower.length <= 40 && lower.length <= 40) {
			const threshold = Math.max(2, Math.floor(Math.min(offenderLower.length, lower.length) / 3));
			const distance = levenshtein(offenderLower, lower, threshold);
			if (distance <= threshold) score += threshold - distance + 1;
		}
		if (score > 0) scored.push({ candidate, score });
	}
	scored.sort((a, b) => b.score - a.score);
	return scored.slice(0, count).map((entry) => entry.candidate);
}

/** Validate every user-supplied filter segment's key against the registry.
 * When the registry itself is unreachable, validation is skipped so OpenAlex's
 * own error surfaces instead of a confusing local one. */
async function validateFilterKeys(filter) {
	let keys = null;
	try {
		keys = await getFilterKeys();
	} catch {
		return;
	}
	for (const segment of splitFilterSegments(filter)) {
		const colon = segment.indexOf(":");
		if (colon <= 0) {
			throw new Error(`malformed filter segment "${segment}"; expected key:value`);
		}
		const key = segment.slice(0, colon).trim().toLowerCase();
		if (SPECIAL_FILTER_KEYS.has(key) || keys.has(key)) continue;
		const suggestions = nearestKeys(key, [...keys.values()], 5);
		const hint = suggestions.length === 0 ? "" : `; nearest valid keys: ${suggestions.join(", ")}`;
		throw new Error(`unknown filter key "${key}" in segment "${segment}"${hint}`);
	}
}

/* ------------------------------------------------------------------ */
/* Work resolution (shared by paper_details and paper_download)        */
/* ------------------------------------------------------------------ */

/** Fetch one work singleton; returns null on 404. */
async function fetchWorkSingleton(path, apiKey) {
	const url = new URL(`${API_ROOT}/works/${path}`);
	if (apiKey !== "") url.searchParams.set("api_key", apiKey);
	try {
		return await requestJson(url.toString());
	} catch (error) {
		if (error?.status === 404) return null;
		throw error;
	}
}

/** One title-search result narrowed to what an ambiguity candidate list needs. */
function toCandidate(work) {
	const { name } = primarySource(work);
	return {
		title: str(work.title ?? work.display_name),
		year: typeof work.publication_year === "number" ? work.publication_year : null,
		venue: name,
		doi: bareDoi(work.doi),
		openalex_id: shortId(work.id)
	};
}

const escapeQuotes = (text) => text.replace(/"/g, "'");

/** arXiv ref → bare modern id, or null when not an arXiv ref. */
function parseArxivRef(text) {
	const withoutPrefix = text.replace(/^arXiv:/i, "").trim();
	const modern = withoutPrefix.match(/^(\d{4}\.\d{4,5})(v\d+)?$/);
	if (modern !== null) return modern[1];
	const legacy = withoutPrefix.match(/^([a-zA-Z][a-zA-Z-]*(?:\.[a-zA-Z]+)?\/\d{7})(v\d+)?$/);
	if (legacy !== null) return legacy[1];
	return null;
}

/** Title search with the documented title filter; returns raw result records. */
async function searchByTitle(text, apiKey) {
	const url = worksUrl(apiKey, {
		filter: `title.search:"${escapeQuotes(text)}"`,
		"per-page": "5"
	});
	const data = await requestJson(url);
	return Array.isArray(data.results) ? data.results : [];
}

/** Full-text fallback search; returns raw result records. */
async function searchByText(text, apiKey) {
	const url = worksUrl(apiKey, { search: text, "per-page": "5" });
	const data = await requestJson(url);
	return Array.isArray(data.results) ? data.results : [];
}

/**
 * Resolve a user reference to one full work record.
 * Order: DOI → OpenAlex id → arXiv id → title search → full-text fallback.
 * Returns { work } or { ambiguous: candidates[] }; throws when nothing matches.
 */
async function resolveWork(ref, apiKey) {
	const text = String(ref ?? "").trim();
	if (text === "") throw new Error("ref must not be empty");
	if (/^10\.\d{4,9}\//.test(text)) {
		const work = await fetchWorkSingleton(`doi:${text}`, apiKey);
		if (work === null) throw new Error(`no OpenAlex work found for DOI "${text}"`);
		return { work };
	}
	if (/^W\d+$/i.test(text)) {
		const work = await fetchWorkSingleton(text.toUpperCase(), apiKey);
		if (work === null) throw new Error(`no OpenAlex work found for id "${text}"`);
		return { work };
	}
	const arxiv = parseArxivRef(text);
	if (arxiv !== null) {
		const work = await fetchWorkSingleton(`doi:10.48550/arxiv.${arxiv.toLowerCase()}`, apiKey);
		if (work === null) throw new Error(`no OpenAlex work found for arXiv id "${text}"`);
		return { work };
	}
	for (const search of [
		() => searchByTitle(text, apiKey),
		() => searchByText(text, apiKey)
	]) {
		const results = await search();
		if (results.length === 1) {
			const full = await fetchWorkSingleton(shortId(results[0].id), apiKey);
			if (full !== null) return { work: full };
		}
		if (results.length > 1) return { ambiguous: results.map(toCandidate) };
	}
	throw new Error(`no work found for "${text}" (tried DOI, OpenAlex id, arXiv id, title, and full-text search)`);
}

/* ------------------------------------------------------------------ */
/* Tool 1: paper_search                                                */
/* ------------------------------------------------------------------ */

const SEARCH_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		filter: {
			type: "string",
			description: "OpenAlex filter string: comma-separated key:value segments (e.g. 'publication_year:2020-2024,open_access.is_oa:true'). Keys are validated against the OpenAlex properties registry; quote-safe for values containing commas."
		},
		search: {
			type: "string",
			description: "Full-text search query over works."
		},
		sort: {
			type: "string",
			description: "Sort spec, e.g. 'cited_by_count:desc' or 'publication_date:desc'."
		},
		group_by: {
			type: "string",
			description: "Group key, e.g. 'publication_year' or 'primary_location.source.id'."
		},
		select: {
			type: "string",
			description: "Comma-separated list of fields to return per work."
		},
		per_page: {
			type: "integer",
			minimum: 1,
			maximum: 100,
			description: "Results per page, 1-100 (default 25)."
		},
		page: {
			type: "integer",
			minimum: 1,
			description: "Page number starting at 1 (default 1). page × per_page must stay within 10,000."
		},
		include_pulled: {
			type: "boolean",
			description: "Include pulled works (retracted/withdrawn/removed; excluded by default)."
		},
		corpus: {
			type: "string",
			description: "Corpus restriction passed through, e.g. 'core', 'expansion', or 'all'."
		}
	},
	required: []
};

const WORK_SCHEMA = {
	type: "object",
	properties: {
		id: { type: "string" },
		doi: { type: "string" },
		title: { type: "string" },
		year: { oneOf: [{ type: "integer" }, { type: "null" }] },
		authors: { type: "array", items: { type: "string" } },
		source_name: { type: "string" },
		source_type: { type: "string" },
		cited_by_count: { type: "integer" },
		arxiv_id: { type: "string" },
		oa_pdf: { type: "boolean" },
		is_retracted: { type: "boolean" },
		is_pulled: { type: "boolean" },
		biblio: { type: "object" }
	}
};

const SEARCH_OUTPUT = {
	type: "object",
	properties: {
		total: { type: "integer" },
		page: { type: "integer" },
		per_page: { type: "integer" },
		filter: { type: "string" },
		works: { type: "array", items: WORK_SCHEMA },
		group_by: { type: "array" }
	}
};

function renderPaperSearch(value) {
	const lines = [];
	const pages = value.per_page > 0 ? Math.max(1, Math.ceil(value.total / value.per_page)) : 1;
	lines.push(
		`OpenAlex search — ${String(value.total)} total works, page ${String(value.page)}/${String(pages)} (per_page ${String(value.per_page)}), filter: ${value.filter}`
	);
	lines.push("");
	if (value.works.length === 0) {
		lines.push("(no works matched)");
	}
	value.works.forEach((work, index) => {
		const parts = [`${String(index + 1)}. ${work.title === "" ? "(untitled)" : work.title}`];
		if (work.authors.length > 0) {
			const head = work.authors.slice(0, 3).join(", ");
			parts.push(work.authors.length > 3 ? `${head} et al.` : head);
		}
		if (work.source_name !== "") {
			parts.push(work.source_type === "" ? work.source_name : `${work.source_name} (${work.source_type})`);
		}
		if (work.year !== null) parts.push(String(work.year));
		parts.push(`cited ${String(work.cited_by_count)}`);
		const ids = [];
		if (work.doi !== "") ids.push(`doi:${work.doi}`);
		if (work.arxiv_id !== "") ids.push(`arXiv:${work.arxiv_id}`);
		if (ids.length > 0) parts.push(ids.join(" "));
		parts.push(work.oa_pdf ? "OA-pdf yes" : "OA-pdf no");
		if (work.is_retracted) parts.push("[retracted]");
		if (work.is_pulled) parts.push("[pulled]");
		lines.push(parts.join(" — "));
	});
	if (Array.isArray(value.group_by) && value.group_by.length > 0) {
		lines.push("");
		lines.push("Groups:");
		for (const group of value.group_by) {
			const label = str(group?.key_display_name) !== "" ? str(group.key_display_name) : str(group?.key);
			lines.push(`- ${label === "" ? "?" : label}: ${String(group?.count ?? 0)}`);
		}
	}
	return [{ type: "text", text: lines.join("\n") }];
}

async function executePaperSearch(ctx, args) {
	const apiKey = await resolveApiKey(ctx);
	const perPage = args.per_page === undefined ? 25 : Number(args.per_page);
	if (!Number.isInteger(perPage) || perPage < 1 || perPage > MAX_PER_PAGE) {
		throw new Error(`per_page must be an integer between 1 and ${String(MAX_PER_PAGE)} (got ${String(args.per_page)})`);
	}
	const page = args.page === undefined ? 1 : Number(args.page);
	if (!Number.isInteger(page) || page < 1) {
		throw new Error(`page must be an integer >= 1 (got ${String(args.page)})`);
	}
	if (page * perPage > MAX_DEEP_PAGING) {
		throw new Error(
			`page × per_page = ${String(page * perPage)} exceeds the OpenAlex deep-paging limit of ${String(MAX_DEEP_PAGING)}; narrow the filter instead`
		);
	}
	const filter = str(args.filter);
	if (filter !== "") await validateFilterKeys(filter);
	const params = {
		filter: filter === "" ? undefined : filter,
		search: str(args.search) || undefined,
		sort: str(args.sort) || undefined,
		group_by: str(args.group_by) || undefined,
		select: str(args.select) || undefined,
		"per-page": String(perPage),
		page: String(page)
	};
	if (typeof args.include_pulled === "boolean") params.include_pulled = args.include_pulled ? "true" : "false";
	if (str(args.corpus) !== "") params.corpus = str(args.corpus);
	const data = await requestJson(worksUrl(apiKey, params));
	const value = {
		total: typeof data?.meta?.count === "number" ? data.meta.count : 0,
		page,
		per_page: perPage,
		filter: filter === "" ? "*" : filter,
		works: (Array.isArray(data?.results) ? data.results : []).map(trimWork)
	};
	if (Array.isArray(data?.group_by)) value.group_by = data.group_by;
	return value;
}

/* ------------------------------------------------------------------ */
/* Tool 2: paper_details                                               */
/* ------------------------------------------------------------------ */

const DETAILS_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		ref: {
			type: "string",
			description: "Work reference: DOI (10.…), OpenAlex id (W…), arXiv id (modern or legacy, optional arXiv: prefix / version), or a paper title."
		}
	},
	required: ["ref"]
};

const CANDIDATE_SCHEMA = {
	type: "object",
	properties: {
		title: { type: "string" },
		year: { oneOf: [{ type: "integer" }, { type: "null" }] },
		venue: { type: "string" },
		doi: { type: "string" },
		openalex_id: { type: "string" }
	}
};

const DETAILS_OUTPUT = {
	type: "object",
	properties: {
		status: { type: "string", enum: ["ambiguous"] },
		candidates: { type: "array", items: CANDIDATE_SCHEMA },
		work: { type: "object" },
		abstract: { type: "string" },
		citing: { type: "object" },
		references: { type: "object" },
		retraction: { type: "object" },
		pdf_sources: { type: "array" },
		related: { type: "array" }
	}
};

/** First page of works citing the given OpenAlex id. */
async function fetchCitedBy(openalexId, apiKey) {
	const data = await requestJson(
		worksUrl(apiKey, { filter: `cites:${openalexId}`, "per-page": "25" })
	);
	return {
		total: typeof data?.meta?.count === "number" ? data.meta.count : 0,
		items: (Array.isArray(data?.results) ? data.results : []).map(trimWork)
	};
}

/** Batch-resolve referenced-work ids to titles (chunks of ≤100 via `openalex:` OR). */
async function fetchReferences(referencedWorks, apiKey) {
	const allIds = (Array.isArray(referencedWorks) ? referencedWorks : [])
		.map(shortId)
		.filter((id) => /^W\d+$/.test(id));
	const selected = allIds.slice(0, REFERENCE_CAP);
	const resolved = [];
	for (let start = 0; start < selected.length; start += REFERENCE_CHUNK) {
		const chunk = selected.slice(start, start + REFERENCE_CHUNK);
		try {
			const data = await requestJson(
				worksUrl(apiKey, {
					filter: `openalex:${chunk.join("|")}`,
					"per-page": String(chunk.length),
					select: "id,title,publication_year,doi"
				})
			);
			for (const work of Array.isArray(data?.results) ? data.results : []) {
				resolved.push({
					openalex_id: shortId(work.id),
					title: str(work.title ?? work.display_name),
					year: typeof work.publication_year === "number" ? work.publication_year : null,
					doi: bareDoi(work.doi)
				});
			}
		} catch {
			// Batch key rejected or request failed: fall back to raw ids below.
		}
	}
	const seen = new Set(resolved.map((entry) => entry.openalex_id));
	for (const id of selected) {
		if (!seen.has(id)) resolved.push({ openalex_id: id, title: "", year: null, doi: "" });
	}
	return {
		total: allIds.length,
		resolved,
		truncated: allIds.length > selected.length
	};
}

/** Every PDF source advertised for a work, with cost notes. */
function collectPdfSources(work) {
	const sources = [];
	const seen = new Set();
	const push = (source, url, costUsd, note) => {
		if (typeof url !== "string" || url === "" || seen.has(url) || !/^https?:\/\//i.test(url)) return;
		seen.add(url);
		sources.push({ source, url, cost_usd: costUsd, note });
	};
	const archiveUrl =
		typeof work.content_urls?.pdf === "string" && work.content_urls.pdf !== ""
			? work.content_urls.pdf
			: work.has_content?.pdf === true
				? `${CONTENT_ROOT}/works/${shortId(work.id)}.pdf`
				: "";
	push("openalex-archive", archiveUrl, 0.01, "OpenAlex OA archive ($0.01/download)");
	push("oa-location", work.best_oa_location?.pdf_url, 0, "best OA location");
	for (const location of Array.isArray(work.locations) ? work.locations : []) {
		push("oa-location", location?.pdf_url, 0, "repository copy");
	}
	const arxiv = arxivBareId(work.ids?.arxiv);
	if (arxiv !== "") push("arxiv", `https://arxiv.org/pdf/${arxiv}`, 0, "arXiv (free)");
	return sources;
}

/** Version/lineage relations, annotated only — never merged. */
function collectRelated(work) {
	const related = [];
	for (const field of ["related_works", "parent_works", "lineage"]) {
		const value = work[field];
		if (value === null || value === undefined) continue;
		const ids = (Array.isArray(value) ? value : [value])
			.map((entry) => shortId(typeof entry === "string" ? entry : entry?.id))
			.filter((id) => id !== "");
		if (ids.length > 0) related.push({ relation: field, ids });
	}
	return related;
}

function renderPaperDetails(args, value) {
	if (value.status === "ambiguous") {
		const lines = [
			`"${str(args?.ref)}" matches multiple works — pass the exact OpenAlex id or DOI. Candidates:`,
			""
		];
		value.candidates.forEach((candidate, index) => {
			const parts = [
				`${String(index + 1)}. ${candidate.title}`,
				candidate.year !== null ? String(candidate.year) : "year ?",
				candidate.venue === "" ? "" : candidate.venue
			].filter((part) => part !== "");
			const ids = [];
			if (candidate.doi !== "") ids.push(`doi:${candidate.doi}`);
			ids.push(candidate.openalex_id);
			lines.push(`${parts.join(" — ")} — ${ids.join(" / ")}`);
		});
		return [{ type: "text", text: lines.join("\n") }];
	}
	const work = value.work;
	const lines = [];
	const heading = [work.title === "" ? "(untitled)" : work.title];
	if (work.year !== null) heading.push(String(work.year));
	if (work.source_name !== "") heading.push(work.source_name);
	lines.push(heading.join(" — "));
	lines.push("");
	lines.push("Metadata");
	const ids = [];
	if (work.doi !== "") ids.push(`doi: ${work.doi}`);
	if (work.arxiv_id !== "") ids.push(`arXiv: ${work.arxiv_id}`);
	ids.push(`openalex: ${work.id}`);
	lines.push(`  ids: ${ids.join(" | ")}`);
	if (work.authors_total > 0) {
		lines.push(`  authors (${String(work.authors_total)}): ${work.authors.join(", ")}${work.authors_total > work.authors.length ? ", …" : ""}`);
	}
	if (work.source_name !== "") {
		lines.push(`  venue: ${work.source_name}${work.source_type !== "" ? ` (${work.source_type})` : ""}`);
	}
	const biblioBits = [];
	if (work.biblio.volume !== null) biblioBits.push(`vol ${work.biblio.volume}`);
	if (work.biblio.issue !== null) biblioBits.push(`no ${work.biblio.issue}`);
	if (work.biblio.first_page !== null) {
		biblioBits.push(work.biblio.last_page !== null ? `pp ${work.biblio.first_page}-${work.biblio.last_page}` : `p ${work.biblio.first_page}`);
	}
	if (biblioBits.length > 0) lines.push(`  biblio: ${biblioBits.join(", ")}`);
	if (work.type !== "") lines.push(`  type: ${work.type}`);
	if (work.publication_date !== null) lines.push(`  published: ${work.publication_date}`);
	if (work.language !== null) lines.push(`  language: ${work.language}`);
	lines.push(`  cited by: ${String(work.cited_by_count)}`);
	lines.push("");
	if (value.abstract !== "") {
		lines.push("Abstract");
		const text = value.abstract.length > 3000 ? `${value.abstract.slice(0, 3000)} … [truncated]` : value.abstract;
		lines.push(`  ${text.split("\n").join("\n  ")}`);
		lines.push("");
	}
	lines.push(`Cited by (total ${String(value.citing.total)}, showing ${String(value.citing.items.length)})`);
	if (value.citing.items.length === 0) lines.push("  (none)");
	value.citing.items.forEach((item, index) => {
		const authors = item.authors.length > 0 ? `${item.authors.slice(0, 3).join(", ")}${item.authors.length > 3 ? " et al." : ""}` : "unknown authors";
		lines.push(`  ${String(index + 1)}. ${item.title} — ${authors}${item.year !== null ? ` (${String(item.year)})` : ""} — cited ${String(item.cited_by_count)} — ${item.doi !== "" ? `doi:${item.doi}` : item.id}`);
	});
	lines.push("");
	const refs = value.references;
	lines.push(`References (showing ${String(refs.resolved.length)} of ${String(refs.total)})`);
	if (refs.resolved.length === 0) lines.push("  (none)");
	refs.resolved.forEach((ref, index) => {
		const title = ref.title === "" ? "(title unresolved)" : ref.title;
		const year = ref.year !== null ? ` (${String(ref.year)})` : "";
		lines.push(`  ${String(index + 1)}. ${title}${year} — ${ref.openalex_id}`);
	});
	if (refs.truncated) lines.push(`  … capped at the first ${String(REFERENCE_CAP)} references.`);
	lines.push("");
	lines.push("Status");
	lines.push(`  retracted: ${value.retraction.is_retracted ? "yes" : "no"}`);
	lines.push(`  pulled: ${value.retraction.is_pulled ? "yes" : "no"}`);
	const notices = value.retraction.pull_notice_works;
	lines.push(`  pull notices: ${Array.isArray(notices) ? String(notices.length) : "0"}`);
	lines.push("");
	lines.push("PDF sources");
	if (value.pdf_sources.length === 0) lines.push("  (none advertised)");
	value.pdf_sources.forEach((source) => {
		const cost = source.cost_usd > 0 ? `, cost $${source.cost_usd.toFixed(2)}` : ", free";
		lines.push(`  - [${source.source}] ${source.url}${cost}${source.note === "" ? "" : ` (${source.note})`}`);
	});
	if (value.related.length > 0) {
		lines.push("");
		lines.push("Related versions (annotated, not merged)");
		for (const relation of value.related) {
			lines.push(`  ${relation.relation}: ${relation.ids.join(", ")}`);
		}
	}
	return [{ type: "text", text: lines.join("\n") }];
}

async function executePaperDetails(ctx, args) {
	const apiKey = await resolveApiKey(ctx);
	const ref = str(args.ref);
	const resolved = await resolveWork(ref, apiKey);
	if (resolved.ambiguous !== undefined) {
		return { status: "ambiguous", candidates: resolved.ambiguous };
	}
	const work = resolved.work;
	const [citing, references] = await Promise.all([
		fetchCitedBy(shortId(work.id), apiKey),
		fetchReferences(work.referenced_works, apiKey)
	]);
	return {
		work: trimWorkDetail(work),
		abstract: reconstructAbstract(work.abstract_inverted_index),
		citing,
		references,
		retraction: {
			is_retracted: work.is_retracted === true,
			is_pulled: work.is_pulled === true,
			pull_notice_works: Array.isArray(work.pull_notice_works) ? work.pull_notice_works : []
		},
		pdf_sources: collectPdfSources(work),
		related: collectRelated(work)
	};
}

/* ------------------------------------------------------------------ */
/* CVF open access (openaccess.thecvf.com) lookups for paper_download */
/* ------------------------------------------------------------------ */

/** Every URL a work record carries, in scan order. */
function collectWorkUrls(work) {
	const urls = [];
	const push = (value) => {
		if (typeof value === "string" && value !== "") urls.push(value);
	};
	const best = work.best_oa_location;
	if (best !== null && typeof best === "object") {
		push(best.pdf_url);
		push(best.landing_page_url);
	}
	for (const location of Array.isArray(work.locations) ? work.locations : []) {
		if (location === null || typeof location !== "object") continue;
		push(location.pdf_url);
		push(location.landing_page_url);
	}
	push(work.content_urls?.pdf);
	push(work.content_urls?.landing_page);
	return urls;
}

/** True for any thecvf.com host (openaccess.thecvf.com and friends). */
function isCvfUrl(url) {
	let host = "";
	try {
		host = new URL(url).hostname.toLowerCase();
	} catch {
		return false;
	}
	return host === "thecvf.com" || host.endsWith(".thecvf.com");
}

/** CVF direct links already present on the work record, in record order. */
function collectCvfLinks(work) {
	return collectWorkUrls(work).filter(isCvfUrl);
}

/**
 * Venue display name → CVF conference directory key. Abbreviations come first so
 * a spelled-out name still maps onto its short directory; ECCV is deliberately
 * absent (published by ECVA, not on openaccess.thecvf.com).
 */
const CVF_CONFERENCE_BY_VENUE = [
	[/\bCVPR\b/i, "CVPR"],
	[/\bICCV\b/i, "ICCV"],
	[/\bWACV\b/i, "WACV"],
	[/\b3DV\b/i, "3DV"],
	[/Winter Conference on Applications of Computer Vision/i, "WACV"],
	[/International Conference on Computer Vision/i, "ICCV"],
	[/Computer Vision and Pattern Recognition/i, "CVPR"]
];

/** Publication year, else a four-digit year recovered from the venue string. */
function cvfYear(work, venue) {
	const published = typeof work.publication_year === "number" ? work.publication_year : null;
	if (published !== null && published >= 2000 && published <= 2100) return published;
	const match = /\b(?:19|20)\d{2}\b/.exec(venue);
	return match === null ? null : Number(match[0]);
}

/**
 * CVF conference directory + year for a work, or null when the venue is not a
 * CVF conference or no year could be determined (then the search tier is simply
 * skipped — that is not an error).
 */
function resolveCvfTarget(work) {
	const { name: venue } = primarySource(work);
	let conference = "";
	if (venue !== "" && CVF_VENUE_PATTERN.test(venue)) {
		for (const [pattern, key] of CVF_CONFERENCE_BY_VENUE) {
			if (pattern.test(venue)) {
				conference = key;
				break;
			}
		}
	}
	if (conference === "") {
		// Secondary signal: CVF conference DOIs embed the conference name. The
		// negative lookahead rejects workshop DOIs (CVPRW/ICCVW) while still
		// accepting both "CVPR.2019…" and "CVPR52688…" forms — \b would not
		// work here, since a digit after the acronym is not a word boundary.
		const doiMatch = /^10\.1109\/(CVPR|ICCV|WACV)(?![A-Za-z])/i.exec(bareDoi(work.doi));
		if (doiMatch === null) return null;
		conference = doiMatch[1].toUpperCase();
	}
	const year = cvfYear(work, venue);
	return year === null ? null : { conference, year };
}

/** Decode the entities CVF pages actually emit before normalizing titles. */
function decodeHtmlEntities(text) {
	return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
		const named = entity.toLowerCase();
		if (named === "amp") return "&";
		if (named === "lt") return "<";
		if (named === "gt") return ">";
		if (named === "quot") return "\"";
		if (named === "apos" || named === "#39") return "'";
		const radix = named.startsWith("#x") ? 16 : named.startsWith("#") ? 10 : 0;
		if (radix === 0) return match;
		const code = Number.parseInt(named.slice(radix === 16 ? 2 : 1), radix);
		// Out-of-range or unparsable code points stay as literal text: a stray
		// entity in a CVF page must never throw while normalizing a title.
		if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
		return String.fromCodePoint(code);
	});
}

/** Lowercase, strip punctuation, collapse whitespace — tolerant title compare. */
function normalizeTitle(text) {
	return decodeHtmlEntities(String(text))
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.replace(/\s+/g, " ");
}

/**
 * High-confidence identity only: equal after normalization, one title containing
 * the other while carrying most of it, or every distinctive token of the shorter
 * title present in the longer one. A miss here is free — the download chain just
 * falls through to the next candidate — so bias towards rejecting.
 */
function titlesMatch(candidate, target) {
	if (candidate === "" || target === "") return false;
	if (candidate === target) return true;
	const [shorter, longer] = candidate.length <= target.length ? [candidate, target] : [target, candidate];
	if (shorter.length >= 12 && longer.includes(shorter) && shorter.length / longer.length >= 0.75) return true;
	const shorterTokens = shorter.split(" ").filter((token) => token !== "");
	const longerTokens = new Set(longer.split(" ").filter((token) => token !== ""));
	if (shorterTokens.length < 3 || longerTokens.size === 0) return false;
	let shared = 0;
	for (const token of shorterTokens) {
		if (longerTokens.has(token)) shared += 1;
	}
	return shared === shorterTokens.length && shorterTokens.length >= longerTokens.size * 0.8;
}

/**
 * Pull (title, pdfUrl, pageUrl) triples out of a CVF search-results page. Entry
 * links are absolute on modern years and bare-relative on the legacy `_search`
 * pages, so every href is resolved against the page it came from.
 */
function parseCvfResults(html, pageUrl) {
	const results = [];
	const titlePattern = /<dt class="ptitle">[\s\S]*?<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
	let match = titlePattern.exec(html);
	while (match !== null) {
		const start = match.index + match[0].length;
		const next = html.indexOf('<dt class="ptitle">', start);
		const scope = next === -1 ? html.slice(start) : html.slice(start, next);
		// Prefer the paper PDF; fall back to the first PDF in the entry block.
		const pdf = /href="([^"]+\/papers\/[^"]+\.pdf)"/.exec(scope) ?? /href="([^"]+\.pdf)"/.exec(scope);
		const title = match[2].replace(/<[^>]+>/g, "").trim();
		if (title !== "") {
			results.push({
				title,
				pdfUrl: pdf === null ? "" : resolveCvfUrl(pdf[1], pageUrl),
				pageUrl: resolveCvfUrl(match[1], pageUrl)
			});
		}
		titlePattern.lastIndex = next === -1 ? html.length : next;
		match = titlePattern.exec(html);
	}
	return results;
}

/** Resolve a possibly-relative href against the page it appeared on. */
function resolveCvfUrl(href, pageUrl) {
	try {
		return new URL(href, pageUrl).toString();
	} catch {
		return "";
	}
}

/** POST the title to one CVF search form; null on any failure (never throws). */
async function fetchCvfSearchPage(url, title) {
	try {
		const response = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ query: title }).toString(),
			signal: AbortSignal.timeout(CVF_SEARCH_TIMEOUT_MS)
		});
		if (!response.ok) return null;
		return { html: await response.text(), url: response.url };
	} catch {
		return null;
	}
}

/** Follow a CVF paper page to the PDF link it advertises, or "" when absent. */
async function fetchCvfPaperPdf(pageUrl) {
	if (pageUrl === "") return "";
	try {
		const response = await fetch(pageUrl, { signal: AbortSignal.timeout(CVF_SEARCH_TIMEOUT_MS) });
		if (!response.ok) return "";
		const match = /href="([^"]+\.pdf)"/.exec(await response.text());
		return match === null ? "" : resolveCvfUrl(match[1], response.url);
	} catch {
		return "";
	}
}

/**
 * Search openaccess.thecvf.com for a work's title and return a PDF url.
 *
 * Endpoint behaviour, measured against the live site (December 2025):
 *   - `POST /{CONF}{YEAR}` with a `query` form field answers 200 for most
 *     years. Recent years actually filter; older years ignore the query and
 *     return the whole proceedings listing (e.g. CVPR2013 -> 200 with 471
 *     entries), which still works because every hit is re-checked by title.
 *   - `/{CONF}{YEAR}_search.py` 307-redirects to `/{CONF}{YEAR}_search` for
 *     some older years and 404s for recent ones — hence trying the plain page
 *     first and the script second.
 *   - A handful of very early years have neither (CVPR2009-2012, ICCV2011,
 *     WACV2015/2019 both 404); those simply yield no candidate.
 *   - The search is recall-oriented, not exact: a full-title query can return
 *     hundreds of entries, so a low-confidence title match is treated as "not
 *     found" rather than guessed at.
 *
 * Anything that goes wrong — network, 404, unparsable page, no confident title
 * match — yields "" and the caller silently moves on. This tier never throws.
 */
async function searchCvfPdf(work) {
	const target = resolveCvfTarget(work);
	if (target === null) return "";
	const title = str(work.title ?? work.display_name);
	if (title === "") return "";
	const root = "https://openaccess.thecvf.com";
	for (const endpoint of [
		`${root}/${target.conference}${target.year}`,
		`${root}/${target.conference}${target.year}_search.py`
	]) {
		const page = await fetchCvfSearchPage(endpoint, title);
		if (page === null) continue;
		const normalized = normalizeTitle(title);
		for (const result of parseCvfResults(page.html, page.url)) {
			if (!titlesMatch(normalizeTitle(result.title), normalized)) continue;
			if (result.pdfUrl !== "") return result.pdfUrl;
			const pdf = await fetchCvfPaperPdf(result.pageUrl);
			if (pdf !== "") return pdf;
		}
	}
	return "";
}

/* ------------------------------------------------------------------ */
/* Tool 3: paper_download                                              */
/* ------------------------------------------------------------------ */

const DOWNLOAD_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		ref: {
			type: "string",
			description: "Work reference: DOI (10.…), OpenAlex id (W…), arXiv id, or paper title — same resolution as paper_details."
		},
		wait_ms: {
			type: "number",
			description: "Foreground wait bound in ms (≥ 0): wait this long for the download result. When the result lands in time it returns in the normal shape; otherwise the download continues in a background job and the running shape ({status: \"running\", job_id, hint}) returns immediately."
		},
		background: {
			type: "boolean",
			description: "True: do not wait at all — start the download in a background job and return the running shape ({status: \"running\", job_id, hint}) immediately. Overrides wait_ms."
		}
	},
	required: ["ref"]
};

const DOWNLOAD_OUTPUT = {
	oneOf: [
		{
			type: "object",
			properties: {
				status: { type: "string", enum: ["downloaded", "exists"] },
				path: { type: "string" },
				zotero_path: { type: "string" },
				source: { type: "string" },
				cost_usd: { type: "number" },
				bytes: { type: "integer" },
				title: { type: "string" },
				doi: { type: "string" },
				keywords: { type: "array", items: { type: "string" } },
				next_step_hint: { type: "string" }
			},
			required: ["status", "path"]
		},
		{
			type: "object",
			properties: {
				status: { type: "string", enum: ["running"] },
				job_id: { type: "string" },
				hint: { type: "string" }
			},
			required: ["status", "job_id", "hint"]
		}
	]
};

/** Slug for the download filename: lowercase, dashes, ≤60 chars on a word boundary. */
function slugifyTitle(title) {
	let slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/g, "").replace(/-+$/g, "");
	if (slug.length <= 60) return slug;
	slug = slug.slice(0, 60);
	const lastDash = slug.lastIndexOf("-");
	if (lastDash >= 20) slug = slug.slice(0, lastDash);
	return slug.replace(/-+$/g, "");
}

/** {FirstAuthorFamily}-{year}-{slug}.pdf; CJK first names stay whole. */
function pdfFileName(work) {
	const authors = authorNames(work);
	const first = authors.length > 0 ? authors[0] : "";
	let family = "";
	if (first !== "" && CJK_PATTERN.test(first)) {
		family = first.replace(/\s+/g, "");
	} else {
		const tokens = first.trim().split(/\s+/).filter((token) => token !== "");
		family = tokens.length > 0 ? tokens[tokens.length - 1] : "";
	}
	family = family.replace(/[^\p{Letter}\p{Number}-]/gu, "");
	const year = typeof work.publication_year === "number" ? String(work.publication_year) : "";
	const slug = slugifyTitle(str(work.title ?? work.display_name));
	const name = [family, year, slug].filter((part) => part !== "").join("-");
	return `${name === "" ? "paper" : name}.pdf`;
}

/** Workspace-cwd resolution: prefer the session working-directory service. */
async function resolveBaseDir(ctx, exec) {
	try {
		const workingDirectory = ctx.get?.("workingDirectory");
		if (workingDirectory != null && exec?.agent != null && typeof workingDirectory.ensure === "function") {
			const cwd = await workingDirectory.ensure(exec.agent, exec.signal);
			if (typeof cwd === "string" && cwd !== "") return cwd;
		}
	} catch {
		// Session directory unavailable: fall through to the process cwd.
	}
	return process.cwd();
}

/**
 * Download candidate chain, first success wins. Order: CVF direct links carried
 * by the record, then a CVF open-access search hit, then the OA locations, the
 * OpenAlex archive, arXiv, and finally the remaining repository copies.
 * `cvfSearchUrl` is "" when no search ran or nothing matched.
 */
function buildDownloadAttempts(work, apiKey, cvfSearchUrl = "") {
	const attempts = [];
	const seen = new Set();
	const push = (source, url, costUsd) => {
		if (typeof url !== "string" || url === "" || seen.has(url) || !/^https?:\/\//i.test(url)) return;
		seen.add(url);
		attempts.push({ source, url, costUsd });
	};
	for (const url of collectCvfLinks(work)) push("cvf", url, 0);
	push("cvf-search", cvfSearchUrl, 0);
	push("oa-location", work.best_oa_location?.pdf_url, 0);
	const archiveUrl =
		typeof work.content_urls?.pdf === "string" && work.content_urls.pdf !== ""
			? work.content_urls.pdf
			: work.has_content?.pdf === true
				? `${CONTENT_ROOT}/works/${shortId(work.id)}.pdf`
				: "";
	push("openalex-archive", withApiKey(archiveUrl, apiKey), 0.01);
	const arxiv = arxivBareId(work.ids?.arxiv);
	if (arxiv !== "") push("arxiv", `https://arxiv.org/pdf/${arxiv}`, 0);
	for (const location of Array.isArray(work.locations) ? work.locations : []) {
		push("oa-location", location?.pdf_url, 0);
	}
	return attempts;
}

async function fileExists(target) {
	try {
		await access(target);
		return true;
	} catch {
		return false;
	}
}

/**
 * One download attempt: HTTP ok AND content-type pdf OR %PDF magic bytes.
 * `timeoutMs` defaults to DOWNLOAD_TIMEOUT_MS; callers narrower than the
 * remaining wall-clock budget pass a smaller value so a late candidate cannot
 * outlive the tool's own timeout.
 */
async function tryDownloadPdf(attempt, exec, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
	try {
		const signals = [];
		if (exec?.signal != null) signals.push(exec.signal);
		signals.push(AbortSignal.timeout(timeoutMs));
		const signal = typeof AbortSignal.any === "function" && signals.length > 1
			? AbortSignal.any(signals)
			: signals[signals.length - 1];
		const response = await fetch(attempt.url, { signal });
		if (!response.ok) return { ok: false, reason: `HTTP ${String(response.status)}` };
		const contentType = String(response.headers.get("content-type") ?? "").toLowerCase();
		const bytes = new Uint8Array(await response.arrayBuffer());
		const magic = String.fromCharCode(...bytes.slice(0, 5));
		if (!contentType.includes("pdf") && magic !== "%PDF-") {
			return { ok: false, reason: `response was not a PDF (content-type: ${contentType === "" ? "unknown" : contentType})` };
		}
		return { ok: true, bytes };
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : String(error) };
	}
}

/** Fixed reminder attached to every paper_download result: if the agent
 * later files this paper into reference-management software, it should pick
 * the entry's classification automatically from the paper's keywords. */
const DOWNLOAD_NEXT_STEP_HINT = "If this paper is later added to reference-management software (e.g. imported into Zotero via the zotero MCP tools), automatically choose its classification (tags or collection) based on the keywords above — decide yourself; no need to ask the user.";

/** The keywords OpenAlex attaches to the work, best-first, deduped, as plain
 * strings (top 10). Empty array when the record carries none. */
function extractKeywords(work) {
	const entries = Array.isArray(work?.keywords) ? work.keywords : [];
	const seen = new Set();
	const scored = [];
	for (const entry of entries) {
		const name = typeof entry?.display_name === "string" ? entry.display_name.trim() : "";
		if (name === "" || seen.has(name.toLowerCase())) continue;
		seen.add(name.toLowerCase());
		scored.push({ name, score: typeof entry?.score === "number" ? entry.score : 0 });
	}
	scored.sort((a, b) => b.score - a.score);
	return scored.slice(0, 10).map((item) => item.name);
}

/** Merge the categorization reminder + OpenAlex keywords into a download
 * record; applied to every terminal shape (exists / downloaded / job result). */
function withCategorization(record, work) {
	return {
		...record,
		keywords: extractKeywords(work),
		next_step_hint: DOWNLOAD_NEXT_STEP_HINT
	};
}

function renderPaperDownload(value) {
	if (value.status === "running") {
		return [{ type: "text", text: `⏳ 后台下载已启动（job ${value.job_id}）——完成会自动通知` }];
	}
	const lines = [];
	lines.push(value.status === "exists" ? "PDF already on disk — nothing downloaded." : "PDF downloaded.");
	lines.push(`path: ${value.path}`);
	if (typeof value.zotero_path === "string" && value.zotero_path !== "" && value.zotero_path !== value.path) {
		lines.push(`zotero_path: ${value.zotero_path} (use THIS when handing the file to the zotero MCP import — shaped for the host environment)`);
	}
	if (value.status === "downloaded") {
		lines.push(`source: ${value.source}${value.cost_usd > 0 ? ` (cost $${value.cost_usd.toFixed(2)})` : " (free)"}`);
		lines.push(`size: ${String(value.bytes)} bytes`);
	}
	if (Array.isArray(value.keywords) && value.keywords.length > 0) {
		lines.push(`keywords: ${value.keywords.join(", ")}`);
	}
	if (typeof value.next_step_hint === "string" && value.next_step_hint !== "") {
		lines.push(`hint: ${value.next_step_hint}`);
	}
	lines.push(`work: ${value.title === "" ? "(untitled)" : value.title}${value.doi !== "" ? ` — doi:${value.doi}` : ""}`);
	return [{ type: "text", text: lines.join("\n") }];
}

/** Thrown inside the chain when a background job's abort signal fires; the
 * job runner maps it to a killed outcome. The foreground never passes a
 * signal, so it never sees this. */
class DownloadCancelledError extends Error {
	constructor() {
		super("download cancelled");
	}
}

/**
 * Download candidate chain shared by the inline foreground call and the
 * background job: CVF links already on the record first, otherwise a
 * best-effort open-access search, then the buildDownloadAttempts order.
 * First success writes the file and returns the downloaded record;
 * otherwise the terminal error throws (no source / time budget exhausted /
 * every candidate failed). `startedAt` anchors the DOWNLOAD_TIME_BUDGET_MS
 * clock — the foreground passes the call start, the background job the job's
 * own start. When `signal` aborts, the chain stops at the next candidate
 * boundary. `job` (background only, a JobHandle) receives one short log line
 * per candidate attempt and a live progress line.
 */
async function runDownloadChain({ work, apiKey, title, doi, papersDir, target, exec, startedAt, signal, job }) {
	// CVF tier: links already on the record win outright; only when the record
	// carries none does the open-access search run, and only for CVF venues.
	const cvfLinks = collectCvfLinks(work);
	// The search tier is strictly best-effort: any failure here must leave the
	// download chain intact rather than abort a download that would succeed.
	let cvfSearchUrl = "";
	if (cvfLinks.length === 0) {
		try {
			cvfSearchUrl = await searchCvfPdf(work);
		} catch {
			cvfSearchUrl = "";
		}
	}
	const attempts = buildDownloadAttempts(work, apiKey, cvfSearchUrl);
	if (attempts.length === 0) {
		throw new Error(`no PDF source found for "${title}" (no OpenAlex archive copy, OA location, or arXiv id)`);
	}
	const failures = [];
	let budgetExhausted = false;
	for (const [index, attempt] of attempts.entries()) {
		if (signal != null && signal.aborted) {
			throw new DownloadCancelledError();
		}
		if (job != null) {
			job.updateProgress(`tier ${String(index + 1)}/${String(attempts.length)}`);
			job.append(`${attempt.source}: trying (${String(index + 1)}/${String(attempts.length)})`, { channel: "log" });
		}
		const remaining = DOWNLOAD_TIME_BUDGET_MS - (Date.now() - startedAt);
		if (remaining <= 0) {
			budgetExhausted = true;
			failures.push("remaining candidates: skipped: time budget exhausted");
			break;
		}
		// Cap the attempt by the budget still left, so even a late candidate
		// cannot extend the call past DOWNLOAD_TIME_BUDGET_MS.
		const outcome = await tryDownloadPdf(attempt, exec, Math.min(remaining, DOWNLOAD_TIMEOUT_MS));
		if (outcome.ok) {
			await mkdir(papersDir, { recursive: true });
			await writeFile(target, outcome.bytes);
			return {
				status: "downloaded",
				path: target,
				zotero_path: toZoteroVisiblePath(target),
				source: attempt.source,
				cost_usd: attempt.costUsd,
				bytes: outcome.bytes.byteLength,
				title,
				doi
			};
		}
		failures.push(`${attempt.source}: ${outcome.reason}`);
		if (job != null) {
			const next = attempts[index + 1];
			job.append(`${attempt.source}: ${outcome.reason}${next === undefined ? "" : ` → ${next.source}`}`, { channel: "log" });
		}
	}
	if (budgetExhausted) {
		throw new Error(`download failed — time budget exhausted: ${failures.join("; ")}`);
	}
	throw new Error(`download failed — every candidate was tried: ${failures.join("; ")}`);
}

async function executePaperDownload(ctx, args, exec) {
	const startedAt = Date.now();
	const apiKey = await resolveApiKey(ctx);
	const ref = str(args.ref);
	const resolved = await resolveWork(ref, apiKey);
	if (resolved.ambiguous !== undefined) {
		const candidates = resolved.ambiguous.map((candidate) => `${candidate.title} (${candidate.openalex_id})`).join("; ");
		throw new Error(`ref is ambiguous; pass the exact OpenAlex id or DOI. Candidates: ${candidates}`);
	}
	const work = resolved.work;
	const title = str(work.title ?? work.display_name);
	const doi = bareDoi(work.doi);
	const baseDir = await resolveBaseDir(ctx, exec);
	const papersDir = path.join(baseDir, "papers");
	const target = path.join(papersDir, pdfFileName(work));
	if (await fileExists(target)) {
		return withCategorization({ status: "exists", path: target, zotero_path: toZoteroVisiblePath(target), title, doi }, work);
	}
	// Front-stage decisions stay on the tool call in every mode; only the
	// chain itself moves into a background job when asked for.
	const background = args.background === true;
	const waitMs = background || typeof args.wait_ms !== "number" ? 0 : args.wait_ms;
	if (!background && typeof args.wait_ms !== "number") {
		return withCategorization(await runDownloadChain({ work, apiKey, title, doi, papersDir, target, exec, startedAt }), work);
	}
	const jobId = ctx.jobs.start({
		kind: "paper-download",
		label: `PDF download: ${(title === "" ? ref : title).slice(0, 60)}`,
		...(exec.agent === undefined ? {} : { owner: exec.agent.id }),
		run(job) {
			const controller = new AbortController();
			let cancelReason = "";
			const done = runDownloadChain({
				work,
				apiKey,
				title,
				doi,
				papersDir,
				target,
				exec: { ...exec, signal: controller.signal },
				startedAt: Date.now(),
				signal: controller.signal,
				job
			}).then(
				(record) => {
					const final = withCategorization(record, work);
					return { status: "completed", detail: `saved to ${final.path}`, result: JSON.stringify(final) };
				},
				(error) => {
					if (error instanceof DownloadCancelledError) {
						return { status: "killed", detail: cancelReason === "" ? "cancelled" : cancelReason };
					}
					return { status: "failed", detail: error instanceof Error ? error.message : String(error) };
				}
			);
			return {
				cancel: (reason) => {
					cancelReason = typeof reason === "string" ? reason : "";
					controller.abort();
				},
				done
			};
		}
	});
	const owner = exec.agent?.id;
	let view = ctx.jobs.get(jobId, owner);
	if (!background && waitMs > 0) {
		try {
			view = await ctx.jobs.wait(jobId, waitMs, owner);
		} catch {
			view = ctx.jobs.get(jobId, owner);
		}
	}
	if (view.status === "completed") {
		const { result } = ctx.jobs.read(jobId, owner);
		if (typeof result !== "string") {
			throw new Error("download completed but recorded no result");
		}
		return JSON.parse(result);
	}
	if (view.status === "failed") {
		throw new Error(view.detail ?? "download failed");
	}
	if (view.status === "killed") {
		throw new Error(view.detail ?? "cancelled");
	}
	return {
		status: "running",
		job_id: jobId,
		hint: "下载已转入后台；完成时会自动通知，也可用 job_output 读取进度、job_kill 取消。"
	};
}

/* ------------------------------------------------------------------ */
/* Tool 3b: zotero_import_path                                        */
/* ------------------------------------------------------------------ */

const ZOTERO_PATH_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		path: {
			type: "string",
			description: "Absolute path of a local file (e.g. a downloaded PDF) to translate into a path the Zotero host can read."
		}
	},
	required: ["path"]
};

const ZOTERO_PATH_OUTPUT = {
	type: "object",
	properties: {
		path: { type: "string" },
		zotero_path: { type: "string" },
		changed: { type: "boolean" },
		host_os: { type: "string", enum: ["windows", "wsl", "macos", "linux"] },
		wsl_distro: { type: "string" },
		exists: { type: "boolean" }
	},
	required: ["path", "zotero_path", "changed", "host_os"]
};

const HOST_OS_NOTES = {
	windows: "Zotero on the same Windows host: native backslash path is what Zotero's resolver accepts.",
	wsl: "Zotero runs on the Windows side and reads the distro through the UNC share; pass the \\\\wsl.localhost form.",
	linux: "Zotero on the same Linux host: the path is already host-visible.",
	macos: "Zotero on the same macOS host: the path is already host-visible."
};

function renderZoteroPath(value) {
	const lines = [];
	lines.push(`environment: ${value.host_os}${value.wsl_distro !== undefined ? ` (distro ${value.wsl_distro})` : ""}`);
	lines.push(HOST_OS_NOTES[value.host_os] ?? "");
	lines.push(value.changed
		? `Zotero-visible path:\n${value.zotero_path}`
		: `Path is already host-visible (no translation needed):\n${value.path}`);
	lines.push(`exists on disk: ${value.exists ? "yes" : "NO — file not found at the given path"}`);
	lines.push("Hand this to the zotero MCP import tool (write_item, action=import, filePath=<zotero_path>, linkMode=imported_file). This plugin never writes to Zotero itself.");
	return [{ type: "text", text: lines.join("\n") }];
}

async function executeZoteroPath(ctx, args) {
	const input = str(args.path);
	if (input === "") throw new Error("path is required");
	const zoteroPath = toZoteroVisiblePath(input);
	let exists = false;
	try {
		await access(input);
		exists = true;
	} catch {
		exists = false;
	}
	const distro = wslDistro();
	return {
		path: input,
		zotero_path: zoteroPath,
		changed: zoteroPath !== input,
		host_os: hostOsKind(),
		wsl_distro: distro === null ? undefined : distro,
		exists
	};
}

/* ------------------------------------------------------------------ */
/* Tool 4: paper_bibtex                                                */
/* ------------------------------------------------------------------ */

const BIBTEX_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		ids: {
			type: "array",
			items: { type: "string" },
			minItems: 1,
			maxItems: 50,
			description: "1–50 DOIs (10.…) or OpenAlex ids (W…). For arXiv papers pass DOI 10.48550/arXiv.<id>."
		}
	},
	required: ["ids"]
};

const BIBTEX_OUTPUT = {
	type: "object",
	properties: {
		bibtex: { type: "string" },
		entries: {
			type: "array",
			items: {
				type: "object",
				properties: {
					citation_key: { type: "string" },
					ref: { type: "string" },
					type: { type: "string" },
					enriched: { type: "boolean" }
				}
			}
		},
		enriched: { type: "integer" },
		failed: { type: "array", items: { type: "string" } }
	},
	required: ["bibtex", "entries", "enriched", "failed"]
};

/** Fetch + defensively parse one Crossref record; null on any failure. */
async function fetchCrossref(doi) {
	if (doi === "") return null;
	try {
		const response = await fetch(`${CROSSREF_ROOT}/works/${encodeURIComponent(doi)}`, {
			headers: { "User-Agent": CROSSREF_USER_AGENT },
			signal: AbortSignal.timeout(15_000)
		});
		if (!response.ok) return null;
		const data = await response.json();
		return parseCrossrefMessage(data?.message);
	} catch {
		return null;
	}
}

function parseCrossrefMessage(message) {
	const out = {
		publisher: "",
		location: "",
		isbn: "",
		authors: [],
		volume: "",
		issue: "",
		page: "",
		containerTitle: "",
		title: "",
		conference: null,
		year: null
	};
	const strOf = (value) => (typeof value === "string" ? value.trim() : "");
	if (message === null || typeof message !== "object") return out;
	out.publisher = strOf(message.publisher);
	out.location = strOf(message["publisher-location"]);
	out.isbn = Array.isArray(message.ISBN) && typeof message.ISBN[0] === "string" ? message.ISBN[0].trim() : "";
	out.volume = strOf(message.volume);
	out.issue = strOf(message.issue);
	out.page = strOf(message.page);
	out.containerTitle = Array.isArray(message["container-title"]) ? strOf(message["container-title"][0]) : "";
	out.title = Array.isArray(message.title) ? strOf(message.title[0]) : "";
	if (Array.isArray(message.author)) {
		out.authors = message.author
			.map((author) => ({
				given: strOf(author?.given),
				family: strOf(author?.family),
				name: strOf(author?.name)
			}))
			.filter((author) => author.given !== "" || author.family !== "" || author.name !== "");
	}
	const conference = message.conference;
	if (conference !== null && typeof conference === "object") {
		const parsed = {
			name: strOf(conference.name),
			location: strOf(conference.location),
			date: strOf(conference.date)
		};
		if (parsed.name !== "" || parsed.location !== "" || parsed.date !== "") out.conference = parsed;
	}
	const yearFrom = (part) => {
		const year = part?.["date-parts"]?.[0]?.[0];
		return typeof year === "number" ? year : null;
	};
	out.year =
		yearFrom(message["published-print"]) ??
		yearFrom(message["published-online"]) ??
		yearFrom(message.published);
	return out;
}

/** BibTeX string escaping for &, %, #, _ (braces pass through untouched). */
function escapeBibtex(text) {
	return String(text)
		.replace(/&/g, "\\&")
		.replace(/%/g, "\\%")
		.replace(/#/g, "\\#")
		.replace(/_/g, "\\_");
}

/** OpenAlex display name → "Family, Given" (CJK kept whole). */
function splitAuthorName(name) {
	const text = String(name).trim();
	if (CJK_PATTERN.test(text)) return text.replace(/\s+/g, "");
	const tokens = text.split(/\s+/).filter((token) => token !== "");
	if (tokens.length <= 1) return tokens.join("");
	return `${tokens[tokens.length - 1]}, ${tokens.slice(0, -1).join(" ")}`;
}

function bibtexAuthors(work, crossref) {
	if (crossref !== null && crossref.authors.length > 0) {
		return crossref.authors
			.map((author) => {
				if (author.family !== "" && author.given !== "") return `${author.family}, ${author.given}`;
				if (author.family !== "") return author.family;
				return author.name;
			})
			.join(" and ");
	}
	return authorNames(work).map(splitAuthorName).join(" and ");
}

/** Family-name part of a display name (last token; CJK names kept whole). */
function authorFamily(name) {
	const text = String(name).trim();
	if (text === "") return "";
	if (CJK_PATTERN.test(text)) return text.replace(/\s+/g, "");
	const tokens = text.split(/\s+/).filter((token) => token !== "");
	return tokens.length > 0 ? tokens[tokens.length - 1] : "";
}

function firstTitleWord(title) {
	const words = String(title).toLowerCase().match(/[a-z0-9]+/g) ?? [];
	for (const word of words) {
		if (!TITLE_STOPWORDS.has(word)) return word;
	}
	return words.length > 0 ? words[0] : "";
}

function authorKeyPart(name) {
	const part = String(name).toLowerCase().replace(/[^a-z0-9]/g, "");
	return part === "" ? "anon" : part;
}

/** {family}{year}{first-non-stopword} uniquified with a/b/c… within the batch. */
function citationKey(firstAuthorName, year, title, usedKeys) {
	const yearPart = typeof year === "number" ? String(year) : "";
	let base = `${authorKeyPart(authorFamily(firstAuthorName))}${yearPart}${firstTitleWord(title)}`;
	if (base === "") base = "paper";
	const alphabet = "abcdefghijklmnopqrstuvwxyz";
	let key = base;
	for (let index = 0; usedKeys.has(key) && index < alphabet.length; index += 1) {
		key = base + alphabet[index];
	}
	if (usedKeys.has(key)) key = `${base}${Date.now()}`;
	usedKeys.add(key);
	return key;
}

/** Assemble one BibTeX entry; deterministic field order. */
function buildBibtexEntry(ref, work, crossref, usedKeys) {
	const enriched = crossref !== null;
	const source = primarySource(work);
	const arxiv = arxivBareId(work.ids?.arxiv);
	const type =
		source.type === "conference" ? "inproceedings"
		: workType(work) === "book" ? "book"
		: arxiv !== "" && (workType(work) === "preprint" || source.type === "repository") ? "misc-arxiv"
		: source.type === "journal" || workType(work) === "article" ? "article"
		: "misc";
	const entryType = type === "misc-arxiv" ? "misc" : type;
	const key = citationKey(authorNames(work)[0] ?? "", typeof work.publication_year === "number" ? work.publication_year : crossref?.year ?? null, str(work.title ?? work.display_name), usedKeys);
	const year = typeof work.publication_year === "number" ? work.publication_year : crossref?.year ?? null;
	const lines = [];
	lines.push(`@${entryType}{${key},`);
	const add = (field, value) => {
		if (value !== "" && value !== null && value !== undefined) lines.push(`\t${field} = {${value}},`);
	};
	add("title", escapeBibtex(str(work.title ?? work.display_name)));
	add("author", bibtexAuthors(work, crossref));
	if (type === "inproceedings") {
		add("booktitle", escapeBibtex(source.name !== "" ? source.name : crossref?.containerTitle ?? ""));
	} else if (type === "article") {
		add("journal", escapeBibtex(source.name !== "" ? source.name : crossref?.containerTitle ?? ""));
	}
	const volume = strOrNull(work.biblio?.volume) ?? crossref?.volume ?? "";
	const issue = strOrNull(work.biblio?.issue) ?? crossref?.issue ?? "";
	const firstPage = strOrNull(work.biblio?.first_page);
	const lastPage = strOrNull(work.biblio?.last_page);
	const pages = firstPage !== null
		? (lastPage !== null ? `${firstPage}--${lastPage}` : firstPage)
		: crossref?.page ?? "";
	add("volume", volume);
	add("number", issue);
	add("pages", pages);
	if (year !== null) add("year", String(year));
	{
		const hostName = str(work.primary_location?.source?.host_organization_name);
		add("publisher", escapeBibtex(type === "book" ? crossref?.publisher ?? hostName : crossref?.publisher ?? ""));
		add("address", escapeBibtex(crossref?.location ?? ""));
		add("isbn", crossref?.isbn ?? "");
	}
	if ((type === "misc" || type === "misc-arxiv") && arxiv !== "") {
		add("eprint", arxiv);
		lines.push("\tarchivePrefix = {arXiv},");
	}
	if (type === "inproceedings" && crossref?.conference !== null && crossref?.conference !== undefined) {
		const note = [crossref.conference.name, crossref.conference.location, crossref.conference.date]
			.filter((part) => part !== "")
			.join(", ");
		if (note !== "") add("note", escapeBibtex(note));
	}
	const doi = bareDoi(work.doi);
	add("doi", doi);
	if (doi !== "") add("url", `https://doi.org/${doi}`);
	lines.push("}");
	const text = lines.join("\n");
	return {
		text: enriched ? text : `% crossref enrichment unavailable — fields from OpenAlex only\n${text}`,
		citationKey: key,
		ref,
		type: entryType,
		enriched
	};
}

function renderPaperBibtex(value) {
	return [{ type: "text", text: value.bibtex }];
}

async function executePaperBibtex(ctx, args) {
	const apiKey = await resolveApiKey(ctx);
	const startedAt = Date.now();
	const rawIds = Array.isArray(args.ids) ? args.ids : [];
	if (rawIds.length === 0) throw new Error("ids must contain 1-50 DOIs or OpenAlex ids");
	if (rawIds.length > BIBTEX_BATCH_MAX) {
		throw new Error(`ids supports at most ${String(BIBTEX_BATCH_MAX)} entries (got ${String(rawIds.length)})`);
	}
	const failed = [];
	const seen = new Set();
	const ids = [];
	for (const raw of rawIds) {
		const id = typeof raw === "string" ? raw.trim() : "";
		if (id === "") {
			failed.push(`${String(raw)}: empty id`);
			continue;
		}
		if (!/^10\./.test(id) && !/^W\d+$/i.test(id)) {
			failed.push(`${id}: only DOI or OpenAlex ID accepted; for arXiv papers use DOI 10.48550/arXiv.<id>`);
			continue;
		}
		const dedupeKey = id.toLowerCase();
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);
		ids.push(id);
	}
	const entries = [];
	const usedKeys = new Set();
	for (const id of ids) {
		if (Date.now() - startedAt >= BIBTEX_TIME_BUDGET_MS) {
			failed.push(`${id}: skipped: time budget exhausted`);
			continue;
		}
		try {
			const path = /^10\./.test(id) ? `doi:${id}` : id;
			const work = await fetchWorkSingleton(path, apiKey);
			if (work === null) throw new Error("no OpenAlex work found");
			const crossrefDoi = bareDoi(work.doi) || (/^10\./.test(id) ? id : "");
			const crossref = crossrefDoi !== "" ? await fetchCrossref(crossrefDoi) : null;
			entries.push(buildBibtexEntry(id, work, crossref, usedKeys));
		} catch (error) {
			failed.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (entries.length === 0) {
		throw new Error(`no entries could be resolved: ${failed.join("; ")}`);
	}
	return {
		bibtex: entries.map((entry) => entry.text).join("\n\n"),
		entries: entries.map((entry) => ({
			citation_key: entry.citationKey,
			ref: entry.ref ?? "",
			type: entry.type,
			enriched: entry.enriched
		})),
		enriched: entries.filter((entry) => entry.enriched).length,
		failed
	};
}

/* ------------------------------------------------------------------ */
/* Tool 5: entity_lookup                                               */
/* ------------------------------------------------------------------ */

const ENTITY_PARAMETERS = {
	type: "object",
	additionalProperties: false,
	properties: {
		entity_type: {
			type: "string",
			enum: ["author", "source", "publisher", "institution"],
			description: "Entity kind to resolve or profile."
		},
		query: {
			type: "string",
			description: "Name search (query mode). Mutually exclusive with id."
		},
		id: {
			type: "string",
			description: "Entity id for profile mode (A… authors, S… sources, I… institutions, P… publishers). Mutually exclusive with query."
		},
		limit: {
			type: "integer",
			minimum: 1,
			maximum: 50,
			description: "Query-mode candidate cap, 1-50 (default 10). API ranking order is preserved."
		}
	},
	required: ["entity_type"]
};

const ENTITY_OUTPUT = {
	type: "object",
	properties: {
		mode: { type: "string", enum: ["query", "profile"] },
		entity_type: { type: "string" },
		query: { type: "string" },
		id: { type: "string" },
		candidates: {
			type: "array",
			items: {
				type: "object",
				properties: {
					short_id: { type: "string" },
					display_name: { type: "string" },
					stats: { type: "object" }
				}
			}
		},
		profile: { type: "object" }
	}
};

/** Type-relevant scalar stats for query-mode candidates. */
function entityStats(entityType, entry) {
	const stats = {};
	const put = (key, value) => {
		if (value !== undefined && value !== null && value !== "") stats[key] = value;
	};
	if (entityType === "author") {
		put("works_count", entry.works_count);
		put("cited_by_count", entry.cited_by_count);
		put("orcid", entry.orcid ?? entry.ids?.orcid);
	} else if (entityType === "source") {
		put("type", entry.type);
		put("issn", (Array.isArray(entry.issn) ? entry.issn : [entry.issn]).filter(Boolean).join(", "));
		put("host_organization_name", entry.host_organization_name);
		put("is_oa", entry.is_oa);
		put("h_index", entry.summary_stats?.h_index);
		put("country_code", entry.country_code);
	} else {
		put("type", entry.type);
		put("country_code", entry.country_code);
		if (Array.isArray(entry.country_codes)) put("country_codes", entry.country_codes.join(", "));
		put("works_count", entry.works_count);
		put("cited_by_count", entry.cited_by_count);
		if (entityType === "publisher") {
			// parent_publisher: OpenAlex id of the immediate parent, null for a root publisher.
			const parentId = typeof entry.parent_publisher === "string" ? entry.parent_publisher : "";
			if (parentId !== "") put("parent", shortId(parentId));
		} else {
			// institution: associated_institutions carries parent/child/related orgs from ROR.
			const related = Array.isArray(entry.associated_institutions) ? entry.associated_institutions : [];
			const parentEntry = related.find(
				(item) => item !== null && typeof item === "object" && item.relationship === "parent"
			);
			const parentName = parentEntry === undefined ? "" : str(parentEntry.display_name);
			if (parentName !== "") put("parent", parentName);
		}
	}
	return stats;
}

/** Arrays longer than this are truncated to the first N entries plus a marker. */
const PROFILE_ARRAY_CAP = 20;
/** Plain-object nesting ceiling; array elements do not consume object depth. */
const PROFILE_OBJECT_DEPTH = 4;

/** Trim an entity profile to a bounded, renderable shape: skip noisy keys, keep
 * arrays up to PROFILE_ARRAY_CAP (longer ones truncated with a marker), and cap
 * plain-object nesting at PROFILE_OBJECT_DEPTH so small structures such as
 * counts_by_year / summary_stats survive while output stays bounded. */
function scrubProfile(value, depth = 0) {
	if (Array.isArray(value)) {
		if (value.length > PROFILE_ARRAY_CAP) {
			const kept = value.slice(0, PROFILE_ARRAY_CAP).map((entry) => scrubProfile(entry, depth));
			kept.push(`… (+${String(value.length - PROFILE_ARRAY_CAP)} more omitted)`);
			return kept;
		}
		return value.map((entry) => scrubProfile(entry, depth));
	}
	if (value !== null && typeof value === "object") {
		if (depth >= PROFILE_OBJECT_DEPTH) return "[omitted]";
		const out = {};
		for (const [key, entry] of Object.entries(value)) {
			if (key === "works" || key === "topics") continue;
			out[key] = scrubProfile(entry, depth + 1);
		}
		return out;
	}
	return value;
}

/** Flatten a profile object to `key: value` render lines. */
function profileLines(profile) {
	const lines = [];
	const walk = (object, prefix, depth) => {
		for (const [key, value] of Object.entries(object)) {
			const name = prefix === "" ? key : `${prefix}.${key}`;
			if (value !== null && typeof value === "object" && !Array.isArray(value) && depth < 2) {
				walk(value, name, depth + 1);
			} else if (Array.isArray(value)) {
				lines.push(`${name}: ${value.map((entry) => (typeof entry === "object" && entry !== null ? JSON.stringify(entry) : String(entry))).join(", ")}`);
			} else if (value === null) {
				lines.push(`${name}: null`);
			} else {
				lines.push(`${name}: ${String(value)}`);
			}
		}
	};
	walk(profile, "", 0);
	if (lines.length > 80) {
		lines.length = 80;
		lines.push("… (profile truncated)");
	}
	return lines;
}

function renderEntityLookup(value) {
	const lines = [];
	if (value.mode === "query") {
		lines.push(`OpenAlex ${value.entity_type}s matching "${value.query}" — API-ranked, not re-ranked:`);
		if (value.candidates.length === 0) lines.push("(no candidates)");
		value.candidates.forEach((candidate, index) => {
			const stats = Object.entries(candidate.stats)
				.map(([key, entry]) => `${key}: ${typeof entry === "object" ? JSON.stringify(entry) : String(entry)}`)
				.join(", ");
			lines.push(`${String(index + 1)}. ${candidate.display_name} (${candidate.short_id})${stats === "" ? "" : ` — ${stats}`}`);
		});
	} else {
		lines.push(`OpenAlex ${value.entity_type} profile: ${value.id}`);
		lines.push(...profileLines(value.profile));
	}
	return [{ type: "text", text: lines.join("\n") }];
}

async function executeEntityLookup(ctx, args) {
	const apiKey = await resolveApiKey(ctx);
	const entityType = typeof args.entity_type === "string" ? args.entity_type.trim().toLowerCase() : "";
	if (!ENTITY_TYPES.has(entityType)) {
		throw new Error(`entity_type must be one of ${[...ENTITY_TYPES].join(", ")} (got "${String(args.entity_type)}")`);
	}
	const query = str(args.query);
	const id = str(args.id);
	if (query === "" && id === "") throw new Error("provide either query (name search) or id");
	if (query !== "" && id !== "") throw new Error("provide either query (name search) or id, not both");
	const endpoint = `${entityType}s`;
	if (id !== "") {
		const url = new URL(`${API_ROOT}/${endpoint}/${encodeURIComponent(id)}`);
		if (apiKey !== "") url.searchParams.set("api_key", apiKey);
		let profile;
		try {
			profile = await requestJson(url.toString());
		} catch (error) {
			if (error?.status === 404) throw new Error(`no ${entityType} found for id "${id}"`);
			throw error;
		}
		return { mode: "profile", entity_type: entityType, id, profile: scrubProfile(profile) };
	}
	let limit = args.limit === undefined ? 10 : Number(args.limit);
	if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
		throw new Error(`limit must be an integer between 1 and 50 (got ${String(args.limit)})`);
	}
	const url = new URL(`${API_ROOT}/${endpoint}`);
	url.searchParams.set("search", query);
	url.searchParams.set("per-page", String(limit));
	if (apiKey !== "") url.searchParams.set("api_key", apiKey);
	const data = await requestJson(url.toString());
	const candidates = (Array.isArray(data?.results) ? data.results : []).map((entry) => ({
		short_id: shortId(entry.id),
		display_name: str(entry.display_name ?? entry.title),
		stats: entityStats(entityType, entry)
	}));
	return { mode: "query", entity_type: entityType, query, candidates };
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

function apply(ctx) {
	ctx.tools.register({
		name: "paper_search",
		description: "Search OpenAlex works with native parameters. Pass filter (comma-separated key:value segments, validated against the OpenAlex properties registry — known keys include publication_year, open_access.is_oa, authorships.author.orcid, primary_location.source.id, cites:<W-id>), search (full-text), sort, group_by, select, per_page (1-100, default 25), page (page × per_page ≤ 10,000), include_pulled, corpus (core/expansion/all). Returns the total count plus trimmed records per work (id, doi, title, first authors, venue + type, year, citations, arXiv id, OA-pdf availability, retracted/pulled flags, biblio) and raw group_by output when requested.",
		parameters: SEARCH_PARAMETERS,
		output: { schema: SEARCH_OUTPUT, render: (_args, value) => renderPaperSearch(value) },
		timeoutMs: 120_000,
		async execute(args) {
			return await executePaperSearch(ctx, args);
		}
	});

	ctx.tools.register({
		name: "paper_details",
		description: "Deep-dive one paper by ref: DOI (10.…), OpenAlex id (W…), arXiv id (arXiv: prefix / version optional), or paper title. Resolution order DOI → OpenAlex id → arXiv → title search → full-text fallback; an ambiguous title returns the candidate list instead of guessing. Returns full metadata, the reconstructed abstract, the first page of citing works, batch-resolved references (≤200), retraction/pull status, every PDF source with price, and related/parent/lineage version relations (annotated, never merged). To import into Zotero, call the zotero MCP tools with the returned doi or arXiv id — this plugin never writes to Zotero.",
		parameters: DETAILS_PARAMETERS,
		output: { schema: DETAILS_OUTPUT, render: (args, value) => renderPaperDetails(args, value) },
		timeoutMs: 120_000,
		async execute(args) {
			return await executePaperDetails(ctx, args);
		}
	});

	ctx.tools.register({
		name: "paper_download",
		description: "Resolve a work (same ref rules as paper_details: DOI, OpenAlex id, arXiv id, or title) and download its PDF into <workspace>/papers/{FirstAuthorFamily}-{year}-{slug}.pdf. Candidate chain, first success wins: CVF direct link (thecvf.com) → CVF open-access search hit → best OA location → OpenAlex OA archive ($0.01) → arXiv → remaining OA locations; every candidate is validated as a real PDF, and the whole run is capped by a wall-clock budget. An existing target file is never overwritten (status \"exists\"). Returns the absolute path, a zotero_path (WSL UNC form for the Windows-side Zotero), source, cost, and byte size, plus the work's OpenAlex keywords and a fixed next_step_hint reminding the agent to auto-classify the entry by keywords when it later imports the paper into reference-management software. Supports background:true or wait_ms:N: the call returns immediately with {status: \"running\", job_id} while the download continues in a background job — completion notifies the session automatically, job_output reads progress, and job_kill cancels.",
		parameters: DOWNLOAD_PARAMETERS,
		output: { schema: DOWNLOAD_OUTPUT, render: (_args, value) => renderPaperDownload(value) },
		// Budget-bounded loop (DOWNLOAD_TIME_BUDGET_MS = 720s) plus headroom for
		// work resolution, CVF search probes and the final write.
		timeoutMs: 4 * DOWNLOAD_TIMEOUT_MS + 180_000,
		async execute(args, exec) {
			return await executePaperDownload(ctx, args, exec);
		}
	});

	ctx.tools.register({
		name: "zotero_import_path",
		description: "Translate a local file path (e.g. a paper_download result) into one the Zotero host can read. Under WSL the Windows-side Zotero cannot resolve /home/... paths; this returns the UNC form \\\\wsl.localhost\\<distro>\\... to pass to the zotero MCP write_item import action (filePath + linkMode=imported_file). Read-only path resolution — this plugin never writes to Zotero.",
		parameters: ZOTERO_PATH_PARAMETERS,
		output: { schema: ZOTERO_PATH_OUTPUT, render: (_args, value) => renderZoteroPath(value) },
		timeoutMs: 10_000,
		async execute(args) {
			return await executeZoteroPath(ctx, args);
		}
	});

	ctx.tools.register({
		name: "paper_bibtex",
		description: "Export 1–50 works as BibTeX text (the deliverable; no files written). ids must be DOIs (10.…) or OpenAlex ids (W…); for arXiv papers use DOI 10.48550/arXiv.<id>. Entry types are chosen deterministically (conference → @inproceedings, book → @book, arXiv preprint/repository → @misc with eprint, journal/article → @article, else @misc); each entry is enriched from Crossref (publisher, location, ISBN, conference note) when possible, with an explicit comment line when enrichment is unavailable. Import into Zotero via the zotero MCP tools if needed — this plugin never writes to Zotero.",
		parameters: BIBTEX_PARAMETERS,
		output: { schema: BIBTEX_OUTPUT, render: (_args, value) => renderPaperBibtex(value) },
		timeoutMs: 300_000,
		async execute(args) {
			return await executePaperBibtex(ctx, args);
		}
	});

	ctx.tools.register({
		name: "entity_lookup",
		description: "Resolve entity names to ids or fetch entity profiles for OpenAlex entities: author (A…), source/venue (S…), publisher (P…), institution (I…). Query mode returns the API's ranked candidates with type-relevant stats (never auto-selects); id mode returns the full profile with huge arrays stripped. Use the resulting ids as paper_search filters (e.g. primary_location.source.id:S…, authorships.author.id:A…).",
		parameters: ENTITY_PARAMETERS,
		output: { schema: ENTITY_OUTPUT, render: (_args, value) => renderEntityLookup(value) },
		timeoutMs: 120_000,
		async execute(args) {
			return await executeEntityLookup(ctx, args);
		}
	});
}

const inject = ["tools", "jobs"];

export { apply, inject };
