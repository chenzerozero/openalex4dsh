# Vendored: ZCode Zotero MCP server

This directory contains a copy of the Zotero plugin distributed by the ZCode plugin
marketplace. **The vendored files are unmodified** apart from the two constants listed
below; all copyright and licensing belong to the original authors. openalex4dsh depends
on them for its entire Zotero integration — without ZCode there would be no Zotero side
of this plugin.

## Provenance

| Field | Value |
|---|---|
| Upstream | ZCode plugin marketplace, `zcode-plugins-official/zotero` |
| Version | 0.2.1 |
| Local source of copy | `~/.zcode/cli/plugins/cache/zcode-plugins-official/zotero/0.2.1/` |
| Copied on | 2026-12-10 (Asia/Shanghai) |
| Files copied | `dist/server.mjs`, `dist/pdfjs/`, `dist/THIRD_PARTY_NOTICES.txt`, `LICENSE`; 2026-12-11 additionally `dist/ui/panel.html` → `ui/panel.html` (verbatim; the MCP-App panel document) |
| Integrity | MD5 verified identical to source at copy time |
| Post-copy change | 2026-12-10: the copied `dist/pdfjs/` data directory (cmaps/standard_fonts/wasm, 2.9MB) was removed after `pdfjs-dist@6.3.289` was added as a formal npm dependency. `server.mjs`'s `pdfjsDataDir()` resolves the same assets from `node_modules/pdfjs-dist` via `require.resolve("pdfjs-dist/package.json")`. |
| Local modification | 2026-12-11: two constants in `server.mjs` were changed so Zotero's write-authorization prompt identifies this integration instead of the upstream host: `APP_NAME` → `"DeepSeek Harness (openalex4dsh)"` (sent as `appName` in the authorization request) and `USER_AGENT` → `"openalex4dsh/0.2.5 (DeepSeek Harness plugin)"`. MIT permits modification; everything else in `server.mjs` remains byte-identical to upstream 0.2.1. |

## License

- `server.mjs`, `ui/panel.html` and the plugin as a whole: MIT License, Copyright (c) 2026
  ZCode (see `LICENSE`, preserved verbatim).
- Bundled/third-party dependencies: see `THIRD_PARTY_NOTICES.txt` (preserved verbatim).
  Notably `pdfjs-dist` is Apache-2.0.

MIT permits copy, modification, and redistribution provided the license and copyright
notices are preserved. They are preserved here. This project does not imply endorsement
by ZCode or the plugin authors.

## What this is used for

`server.mjs` is a stdio MCP server that talks to the Zotero local API
(`http://127.0.0.1:23119` by default, overridable via the `ZOTERO_URL` environment
variable). It is launched by DSH through `@deepseek-ai/dsh-mcp-client` with
`transport: stdio`, and it is the only path through which openalex4dsh creates items,
attaches PDFs, updates fields and saves highlights.

Environment variables read by `server.mjs` (all optional, defaults apply):

- `ZOTERO_URL` — Zotero local API base URL
- `ZCODE_PLUGIN_DATA` — data directory for plugin state (write-authorization material);
  when unset the server falls back to its internal default
- `ZCODE_WORKSPACE_ROOT` — workspace root hint

## Local addition: `dsh-bridge.mjs` (NOT ZCode code)

`dsh-bridge.mjs` is an openalex4dsh-original file placed in this directory. It is a thin
stdio JSON-RPC multiplexer: DSH's MCP client connects to it, and it owns the single
`server.mjs` child process, so the agent's tools and the right-sidebar panel (served by
openalex4dsh's `index.js` webServer routes over a token-authenticated local HTTP IPC)
share one server instance and one memory (highlight session state).

It also pins two environment variables for that child:

| Variable | Value | Why |
|---|---|---|
| `ZCODE_WORKSPACE_ROOT` | `.zotero-import/` next to this file | `server.mjs` confines every `pdfPath` to that root, which is not the DSH session workspace. `paper_download(save_to_zotero)` and `zotero_retype_item` stage PDFs there and pass a root-relative name. |
| `ZCODE_PLUGIN_DATA` | `.zotero-data/` next to this file | Without a data directory `server.mjs` keeps the Zotero write key **in memory only** and writes no `local-api-keys.json`. With it, the key that Zotero issues on "Always Allow" persists (mode 0600), which `zotero_retype_item` needs to move a replaced item to the trash. |

The bridge also taps agent-side `open_item` / `show_items` / `highlight` calls and
forwards them (SSE) so the panel tab can auto-open.

## openalex4dsh code that talks to Zotero directly

Everything else in this plugin goes through `server.mjs`, with one deliberate exception:
`zotero_retype_item` issues a single `DELETE /api/users/0/items?itemKey=…` against the
Zotero local API, because the vendored server exposes no delete tool and Zotero makes
`itemType` immutable. It authenticates with the persisted key above plus
`Zotero-Server-ID` and `If-Unmodified-Since-Version`. The call moves the replaced item to
the Zotero trash; nothing is permanently deleted.

Runtime files kept here and never committed (see the repository `.gitignore`):
`.runtime-zotero-bridge.json`, `.zotero-import/`, `.zotero-data/`.

Rollback: point the `mcp-zotero-ext` patch entry back at `server.mjs` to drop the panel
data plane and the shared-instance behaviour.

## Updating

To sync with a newer upstream release, re-copy `dist/server.mjs`, `dist/pdfjs/`, and
`dist/THIRD_PARTY_NOTICES.txt` from the marketplace cache (or upstream source if publicly
available), refresh this file's provenance table, and re-verify checksums. Do not
hand-edit the vendored files; local changes would break upstream diffing and complicate
future syncs.
