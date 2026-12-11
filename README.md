# OpenAlex4DSH

[![npm version](https://img.shields.io/npm/v/openalex4dsh.svg)](https://www.npmjs.com/package/openalex4dsh)

**English** | [中文](README.zh.md)

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin that closes the loop
**search → download → file into Zotero → read and highlight** for an agent: OpenAlex and
OpenReview discovery, PDF download, a Zotero sidebar reader, BibTeX, entity resolution,
and item retyping.

## Tools

| Tool | Does |
| --- | --- |
| `paper_search` | Find works on OpenAlex: DOI, arXiv, venue, year, citations, OA-PDF. |
| `paper_details` | One work in depth: abstract, references, citations, retraction status. |
| `paper_download` | Save the PDF to `<workspace>/papers/`; `save_to_zotero: true` also files it. |
| `openreview_search` | Search ICLR/NeurIPS/ICML/TMLR submissions, optionally scoped to a venue. |
| `openreview_paper` | One submission: decision, ratings, links; `download: true` saves the PDF. |
| `paper_bibtex` | BibTeX for 1–50 DOIs or OpenAlex ids, optional Crossref enrichment. |
| `entity_lookup` | Resolve authors, venues, publishers, institutions. |
| `zotero_retype_item` | Change an item's type: recreate, carry the PDFs, trash the source. |
| `zotero_import_path` | Convert a path into one the Zotero host can read (WSL → UNC). |

The bundled Zotero MCP server adds 21 tools under `mcp__openalex4zotero_stdio__*`.

## Zotero panel

A Zotero tab in DSH's right sidebar (Ctrl/Cmd+Alt+Z): library browser plus the vendored
PDF reader with highlights. It shares one server instance with the agent tools, so
highlights and state are common to both.

## Install

```bash
dsh plugin --profile web add openalex4dsh
```

Or in the DSH **Plugin Manager**: *Add plugin* → point at the package directory.

## Configure

- **OpenAlex API key** — plugin settings page; stored in DSH credentials, injected at call
  time only.
- **Zotero** — mounts automatically; Zotero must run with its local API enabled (read
  Zotero 7+, write Zotero 8+). The first write prompts for authorization.
- **OpenReview** (optional) — search needs nothing; detail and PDFs need
  `OPENREVIEW_TOKEN`, or `~/.dsh/openreview.json` with `{"token": …}` or
  `{"user": …, "password": …}`. Read-only; never written back.

## Attribution

The Zotero half of this plugin is **ZCode's Zotero MCP server 0.2.1 (MIT, © 2026 ZCode)**,
vendored under `vendor/zotero-mcp/`:

| Item | Status |
| --- | --- |
| `server.mjs`, `ui/panel.html` | Verbatim; only `APP_NAME` and `USER_AGENT` changed. |
| `LICENSE`, `THIRD_PARTY_NOTICES.txt` | Preserved verbatim. |
| `dsh-bridge.mjs`, `client.js`, all `paper_*` / `openreview_*` / `zotero_*` tools | Original to this project. |

Provenance and local changes: [`VENDORED.md`](vendor/zotero-mcp/VENDORED.md). MIT permits
this reuse with the notices kept, which they are. No endorsement by ZCode is implied.

## Limits

- OpenReview gates note detail and PDFs behind a challenge; this plugin authenticates
  rather than circumventing it.
- Zotero `itemType` is immutable — `zotero_retype_item` recreates and moves the old item to
  the Zotero trash, where it stays recoverable.
- OpenAlex archive copies cost $0.01 and are used only when no free source exists.
- An existing PDF in `papers/` is never overwritten.

## Docs

[Full reference](docs/DETAIL.en.md) · [中文说明](docs/DETAIL.zh.md) · MIT ([LICENSE](LICENSE))

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
