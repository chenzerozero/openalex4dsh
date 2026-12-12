Academic workflow plugin: OpenAlex/OpenReview search, single-work dives, PDF download, Zotero filing + sidebar reader, BibTeX, entity resolution, soft-delete trash, WSL→UNC path translation.

- **Tools**: `paper_search` / `paper_details` / `paper_download` / `openreview_search` / `openreview_paper` / `paper_bibtex` / `entity_lookup` / `zotero_import_path`.
- **Bundled Zotero MCP (16 exposed tools, `openalex4zotero_stdio`)**: read/write via `server.mjs`; the panel domain and the merged `highlight` tool (actions add/save/clear) are bridge-native in `scripts/`; the UI-only tools (`panel_launch_zotero`, `panel_refresh`, `authorize_writes`) stay panel-callable but hidden from the agent.
- **Sidebar**: Ctrl/Cmd+Alt+Z, SEP-1865 host; "Save to Zotero" → `highlight` (action `save`).
- **Credentials**: OpenAlex key (DSH credentials); Zotero local API (8+, write key 0600); OpenReview optional.
- **Cost**: singletons free; list pages $0.0001; full-text $0.001; PDF archive $0.01.