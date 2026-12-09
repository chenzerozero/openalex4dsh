# OpenAlex4DSH — Reference

**OpenAlex academic-workflow tools for DeepSeek Harness:** paper search, single-work deep dive, PDF download, BibTeX export, entity resolution, plus WSL→UNC path translation for Zotero.

## Division of labor

- The plugin only covers the OpenAlex side (+ Crossref for BibTeX enrichment).
- Zotero import is done by the host agent calling the zotero MCP tools; no code path in this plugin ever writes to Zotero.
- The settings page only *shows* Zotero MCP reachability.

## Tools

### 1. `paper_search` — search

Native OpenAlex passthrough: `filter`, `search`, `sort`, `group_by`, `select`, `per_page` (1–100, default 25), `page`, `include_pulled`, `corpus`. Filter keys are validated against the OpenAlex properties registry (cached per process); unknown keys return up to 5 nearest valid suggestions. Oversized paging (`per_page` > 100 or `page × per_page` > 10 000) is rejected.

### 2. `paper_details` — single-work deep dive

Accepts DOI / OpenAlex id (W…) / arXiv id / title. Resolution order: DOI → W-id → arXiv (`10.48550/arXiv.…`) → title search (single hit wins; multiple hits return a candidate list without auto-picking; zero hits fall back to full-text search). Returns metadata, reconstructed abstract (~3000 chars), first page of citing works, referenced works (batch-resolved, capped at 200), retraction/pull status, all PDF sources (archive copy $0.01, OA locations, arXiv), and version lineage (annotated, never merged). Free.

### 3. `paper_download` — PDF download

Same ref resolver as above. Candidate chain — each link validated (HTTP 2xx + PDF content-type or `%PDF` magic bytes), silent fall-through on any failure: CVF direct link → CVF search (CVPR/ICCV/WACV/3DV only; ECCV is ECVA-published and excluded) → `best_oa_location.pdf_url` → OpenAlex archive ($0.01) → arXiv → remaining OA locations. Total budget 720 s; per-candidate timeout = min(remaining, 180 s). Saves to `<workspace>/papers/` as `{FirstAuthorFamily}-{year}-{slug}.pdf`; an existing file is never overwritten (returns `status: "exists"`). Returns absolute path, `zotero_path`, source tier, cost, size, plus `keywords` (the work's OpenAlex-attached keywords, deduped, score-descending, top 10) and a fixed `next_step_hint`: when the paper is later added to reference-management software, classify the entry automatically from those keywords without asking the user.

### 4. `zotero_import_path` — path translation

Converts a local absolute path into one the Zotero host can read: Windows → backslash form; WSL → `\\wsl.localhost\<distro>\…`; native Linux/macOS → unchanged. Returns `path`, `zotero_path`, `changed`, `host_os`, `wsl_distro`, `exists`. Feed `zotero_path` to the zotero MCP `write_item` (action `import`, `linkMode: imported_file`). The tool only produces strings — it never writes to Zotero.

### 5. `paper_bibtex` — BibTeX export

1–50 DOIs or OpenAlex ids (arXiv papers via `10.48550/arXiv.<id>`), de-duplicated; each resolved as a singleton, optionally enriched via Crossref (15 s timeout; failure degrades to OpenAlex-only with a `% crossref enrichment unavailable` comment). Type mapping: conference → `@inproceedings`, book → `@book`, arXiv preprint/repository → `@misc` + `eprint`, journal/article → `@article`, else `@misc`. Text fields escape `& % # _`; citation key = `{family}{year}{first significant title word}` with a/b/c suffixes on collision. The rendered BibTeX text is the deliverable; structured values `{bibtex, entries, enriched, failed[]}` are returned alongside.

### 6. `entity_lookup` — entity resolution

`entity_type` ∈ author / source / publisher / institution; either `query` (+ `limit` ≤ 50) or `id`. Query mode returns API-ordered candidates (never auto-selected, never re-ranked) with type-relevant stats; id mode returns the full profile, trimming arrays > 20 items, nesting depth > 4, and capping the render at 80 lines.

## Settings

- OpenAlex API key: stored via DSH credentials (masked in the UI, injected at call time only, never logged, never persisted to config files). Without a key, anonymous rate limits apply.
- Zotero MCP URL: editable, persisted in browser localStorage (`openalex4dsh.mcp_url`); the probe is a `no-cors` GET with a 4 s timeout plus a manual probe button — informational only.

## Cost

OpenAlex bills per API call (free tier ≈ $1/day); CVF / arXiv / Crossref are free.

| Call type | Price |
| --- | --- |
| singleton (`/works/{id}`, `/works/doi:{doi}`, entity profile) | free |
| listing (`/works?...`, `/authors`, `/sources`, …) | $0.0001 / call |
| full-text search (`search=`) | $0.001 / call |
| PDF archive (`content.openalex.org`) | $0.01 / call |

- `paper_search` = 1 listing call (the process's first filtered call also fetches the properties registry once, then cached).
- `paper_details` = 1 free singleton + ≤1 citing listing + ≤2 reference listings.
- `paper_download` pays only for the archive tier.
- `paper_bibtex` = free singletons + free Crossref.
- `entity_lookup` query = 1 listing; id = free.

## Notes

- CVF search is best-effort: some early years have no working endpoint and are silently skipped.
- OpenAlex archive copies cost $0.01 each.
- Unresolvable references degrade to raw ids.
- Crossref enrichment is optional and never blocks export.