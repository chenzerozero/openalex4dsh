# OpenAlex4DSH

[![npm version](https://img.shields.io/npm/v/openalex4dsh.svg)](https://www.npmjs.com/package/openalex4dsh)
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/chenzerozero/openalex4dsh)
[![dsh.so install · dsh 0.2.3-alpha.4](https://cdn.dsh.so/badge/install/openalex4dsh-chenzerozero@0.2.3-alpha.4.svg)](https://www.dsh.so/artifact/openalex4dsh-chenzerozero/?ref=badge-install)

**English** | [中文](README.zh.md)

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin that closes the loop
**search → download → file into Zotero → read and highlight** for an agent: OpenAlex and
OpenReview discovery, PDF download, a Zotero sidebar reader, library-only citations,
entity resolution, and session highlights you can save back to Zotero.

## Tools

| Tool | Does |
| --- | --- |
| `paper_search` | Find works on OpenAlex and OpenReview (ICLR/NeurIPS/ICML/TMLR): DOI, arXiv, venue, year, citations, OA-PDF. |
| `paper_details` | One work in depth: abstract, references, citations, retraction status; also resolves OpenReview note ids/URLs. |
| `paper_download` | Save the PDF to `<workspace>/papers/`; `save_to_zotero: true` also files it. |
| `entity_lookup` | Resolve authors, venues, publishers, institutions. |
| `zotero_import_path` | Convert a path into one the Zotero host can read (WSL → UNC). |

Citations and BibTeX are library-only: file a paper into Zotero first (`paper_download`
with `save_to_zotero`, or the MCP `add_item`), then cite it with the bundled `cite` tool.

The bundled Zotero MCP server exposes 15 tools under `mcp__openalex4zotero_stdio__*`:
the ZCode server's read/write tools plus `trash_item` (move an item to the Zotero
trash — a soft, recoverable delete), the bridge-native `cite` (BibTeX/BibLaTeX/CSL-JSON/RIS
or styled citations from your library, optionally writing a `.bib` file), and the merged
panel tools the bridge owns (`open_item` incl. list mode, `highlight` with actions
add/save/clear). `panel_launch_zotero`, `panel_refresh` and `authorize_writes` stay
panel-callable but hidden from the agent's tool list; everything else runs through the
vendored server.

## Zotero panel

A Zotero tab in DSH's right sidebar (Ctrl/Cmd+Alt+Z): library browser plus the vendored
PDF reader with highlights. It shares one server instance with the agent tools, so
highlights and state are common to both. The tab's toolbar counts the highlights that
are not saved yet and offers **Save to Zotero**; the agent is instructed to tell you
about unsaved highlights and to persist them only when you ask.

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

This repo is developed based on several amazing prior works:

- **ZCode Zotero MCP server 0.2.1** (MIT, © 2026 ZCode): `vendor/zotero-mcp/` (see `vendor/zotero-mcp/LICENSE` and `THIRD_PARTY_NOTICES.txt`)
    The origin of this plugin's Zotero half (vendored).
- **dsh-plugin (DSH Plugin Hub)**: https://dsh-plugin.org
    The community marketplace whose per-plugin update-queue model this plugin's auto-update borrows.

## Limits

- OpenReview gates note detail and PDFs behind a challenge; this plugin authenticates
  rather than circumventing it.
- Zotero `itemType` is immutable; there is no in-place retyping. To change an item's type,
  re-create it with `add_item` and move the old one to the trash with `trash_item`.
- OpenAlex archive copies cost $0.01 and are used only when no free source exists.
- An existing PDF in `papers/` is never overwritten.

## Docs

[Full reference](docs/DETAIL.en.md) · [中文说明](docs/DETAIL.zh.md) · MIT ([LICENSE](LICENSE))

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
