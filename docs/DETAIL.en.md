Academic workflow plugin: OpenAlex/OpenReview search, single-work dives, PDF download, Zotero filing + sidebar reader, library-only citations (BibTeX/BibLaTeX/CSL-JSON/RIS/styled text), entity resolution, soft-delete trash, WSL→UNC path translation.

- **Tools**: `paper_search` (OpenAlex + OpenReview, `source` selects one or both) / `paper_details` (also resolves OpenReview note ids/URLs) / `paper_download` / `entity_lookup` / `zotero_import_path`.
- **Bundled Zotero MCP (15 exposed tools, `openalex4zotero_stdio`)**: read/write via `server.mjs`; the panel domain, the merged `highlight` tool (actions add/save/clear), and `cite` (library-only citations) are bridge-native in `scripts/`; the UI-only tools (`panel_launch_zotero`, `panel_refresh`, `authorize_writes`) stay panel-callable but hidden from the agent.
- **Sidebar**: Ctrl/Cmd+Alt+Z, SEP-1865 host; "Save to Zotero" → `highlight` (action `save`).
- **Credentials**: OpenAlex key (DSH credentials); Zotero local API (8+, write key 0600); OpenReview optional.
- **Cost**: singletons free; list pages $0.0001; full-text $0.001; PDF archive $0.01.