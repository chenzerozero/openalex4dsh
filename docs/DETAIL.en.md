# OpenAlex4DSH — Reference

**Academic workflow for DeepSeek Harness:** OpenAlex and OpenReview search, single-work
dives, PDF download, Zotero filing plus a sidebar reader, BibTeX, entity resolution, item
retyping, and Zotero-visible path translation.

## Division of labour

| Part | Owns | Does not |
| --- | --- | --- |
| `index.js` | OpenAlex/OpenReview clients, the 9 agent tools, the panel data plane, the prompt policy | implement MCP |
| `server.mjs` (ZCode, MIT) | every Zotero read/write | know OpenAlex or OpenReview |
| `dsh-bridge.mjs` (original) | one shared server instance for panel and agent | business logic |
| `client.js` (original) | the sidebar tab and the SEP-1865 host side | touch the Zotero API |

## Tools

### `paper_search`

Native OpenAlex passthrough: `filter`, `search`, `sort`, `group_by`, `select`,
`per_page` (1–100, default 25), `page`, `include_pulled`, `corpus`. Filter keys are
validated against the properties registry (cached) with near-miss suggestions; paging past
`per_page`>100 or `page × per_page`>10000 fails. Minimal call:
`{search: "topic", sort: "cited_by_count:desc"}`.

### `paper_details`

Accepts DOI, OpenAlex id, arXiv id or title; resolves DOI → W-id → arXiv → title, then
full text. Several title hits return candidates instead of guessing. Returns metadata,
abstract (≈3000 chars), first page of citations, references (≤200), retraction status, PDF
sources, version lineage. Free.

### `paper_download`

Same ref rules. Chain, first valid PDF wins: CVF direct → CVF search (CVPR/ICCV/WACV/3DV;
ECCV is ECVA) → best OA → OpenAlex archive ($0.01) → arXiv → other OA. Budget 720 s, each
rung ≤ min(remaining, 180 s). Saves to `<workspace>/papers/` as
`{family}-{year}-{titleSlug}.pdf`; an existing file is never overwritten.

`save_to_zotero: true` stages the PDF into `.zotero-import/` (the server confines
`pdfPath` to that root), files it by root-relative name, then deletes the staged copy. The
`papers/` copy stays as cache; a failed save never fails the download.

### `openreview_search`

`term` (required), `venue` (e.g. `ICLR.cc/2025/Conference`), `mode` (`terms`/`prefix`),
`limit` (1–50), `offset`. Uses the public `/notes/search` only. The API cannot rank and
venue-filtered results include review replies, so results pass a phrase-weighted re-rank
(title +10, abstract +4) and a precision filter (multi-word queries keep only notes with
every token, when ≥3 survive). Returns id, title, authors, venue, year, abstract excerpt,
forum link. No credentials.

### `openreview_paper`

`ref` is a note/forum id or any `openreview.net` URL. Reads `/notes?id=` plus
`/notes?forum=` replies to extract the decision and ratings. `download: true` fetches
`/attachment?id=&name=pdf` into `papers/`. Needs credentials: anonymous requests answer
`403 ChallengeRequiredError`, which this plugin authenticates against rather than
circumvents.

### `paper_bibtex`

1–50 DOIs or OpenAlex ids (`10.48550/arXiv.<id>` for arXiv), de-duplicated, optional
Crossref enrichment (15 s; on failure the entry degrades with a
`% crossref enrichment unavailable` comment). Conference → `@inproceedings`, book →
`@book`, arXiv → `@misc`+`eprint`, journal → `@article`, else `@misc`. Escapes `& % # _`;
keys are `{family}{year}{word}` with a/b/c on collision.

### `entity_lookup`

`entity_type` = author / source / publisher / institution; `query` (limit ≤50) or `id`.
Query mode returns candidates in API order, never auto-selecting; id mode truncates arrays
past 20 entries and nesting past depth 4.

### `zotero_retype_item`

Zotero makes `itemType` immutable and `update_item` rejects the field, so this recreates:
read the raw item via the panel resource → `add_item` under the target type (title,
creators, `date`/`url`/`shortTitle`/`language`/`extra`, abstract, tags, collections;
`Conference Name:`/`Proceedings Title:` in `extra` become real fields) → copy each PDF from
`~/Zotero/storage/<key>/`, stage, `attach_pdf` → `DELETE` the source into the trash.

The write needs `Zotero-API-Key`, `Zotero-Server-ID` and `If-Unmodified-Since-Version`
(from `GET /items?limit=1`); missing any, Zotero answers 428.

### `zotero_import_path`

Local absolute path → Zotero-host-readable: backslashes on Windows,
`\\wsl.localhost\<distro>\…` under WSL, unchanged elsewhere. Returns `path`, `zotero_path`,
`changed`, `host_os`, `wsl_distro`, `exists`. Strings only; never writes.

## Bundled Zotero MCP (21 tools)

Mounted by `cordis.patch.yml` as `openalex4zotero_stdio`, exposed with the
`mcp__openalex4zotero_stdio__*` prefix:

- read: `list_collections`, `search_library`, `search_annotations`, `get_item`,
  `show_items`, `read_fulltext`, `find_in_pdf`, `cite`, `export_bib`
- write: `add_item`, `add_note`, `attach_pdf`, `update_item`, `create_collection`,
  `highlight`, `save_highlights`, `clear_highlights`, `authorize_writes`
- panel: `open_item`, `panel_launch_zotero`, `panel_refresh`

Raw item JSON also comes through panel resources (`ui://zotero/lib/{library}/item/{key}.json`),
which `zotero_retype_item` uses as its source.

## Zotero sidebar panel

- Ctrl/Cmd+Alt+Z; registers in `sidebar.right.pane.tab` with `keepMounted`.
- Runs ZCode's `panel.html` (2.5 MB MCP App) under a `wasm-unsafe-eval` CSP in a sandboxed
  iframe.
- Host side: `ui/initialize` (`displayMode: "fullscreen"`), `tools/call`, `resources/read`,
  `ui/open-link`, `ui/update-model-context` (fills the composer with a quote),
  `ui/message` (sends a user turn), `ui/download-file`, `ui/request-display-mode`,
  `ui/set-widget-state`, `ui/resource-teardown`.
- "Show in Zotero" passes the `zotero://` URL to `/api/openalex4dsh/zotero/open`, which
  calls the OS protocol handler.

## Configuration and credentials

- **OpenAlex key** — DSH credentials; injected at call time only, never logged. Anonymous
  requests fall back to the public rate limit.
- **Zotero** — no address to configure; the settings page only probes reachability. Writes
  need Zotero 8+; "Always Allow" stores the key at
  `.zotero-data/local-api-keys.json` (0600, git-ignored).
- **OpenReview** — `OPENREVIEW_TOKEN` → `~/.dsh/openreview.json`
  (`{"token": …}` or `{"user": …, "password": …}`, token cached, refreshed once on 401) →
  `OPENREVIEW_USER`/`OPENREVIEW_PASSWORD`. Read-only.

## Prompt policy

A system-prompt section at `order: 1990` (before the built-in `TOOL_WEB_SEARCH` at 2000)
routes literature to `paper_search`/`paper_details`/`entity_lookup`, OpenReview venues to
`openreview_search`/`openreview_paper`, and leaves `web_search` for news, blogs, docs and
anything OpenAlex does not index.

## Cost

| Call type | Price |
| --- | --- |
| singleton (`/works/{id}`, `/works/doi:{doi}`, profiles) | free |
| list/filter pages | $0.0001 |
| full-text search (`search=`) | $0.001 |
| PDF archive | $0.01 |

`paper_search` = one list call; `paper_details` = one singleton + up to one citing list +
two reference lists; `paper_download` bills only on the archive rung; `paper_bibtex` =
free singleton + free Crossref; `entity_lookup` query = one list, id = free. OpenReview,
CVF, arXiv and Crossref are free.

## Known limits

- OpenReview gates note detail and PDFs behind a challenge; search stays public.
- `total` from `openreview_search` is an API hit count, not a count of usable rows.
- Zotero `itemType` is immutable; retyping recreates and trashes, recoverable from trash.
- CVF search is best effort; older venues are skipped silently.
- Unresolvable references degrade to raw ids; failed Crossref enrichment never blocks export.
