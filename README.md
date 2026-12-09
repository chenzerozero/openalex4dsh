# OpenAlex4DSH

[![npm version](https://img.shields.io/npm/v/openalex4dsh.svg)](https://www.npmjs.com/package/openalex4dsh)

A [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) plugin that brings OpenAlex
academic workflows into your agent: search papers, inspect a single work, download PDFs,
export BibTeX, and resolve entities — plus translate file paths for Zotero on Windows/WSL.

> Zotero import is performed by the **zotero MCP tools**, not by this plugin.
> This plugin never writes to Zotero itself.

## Tools

| Tool | What it does |
| --- | --- |
| `paper_search` | Search OpenAlex works with filters, grouping, and paging. |
| `paper_details` | Deep dive on one work (DOI / OpenAlex id / arXiv / title): metadata, abstract, citing & referenced works, PDF sources, version lineage. |
| `paper_download` | Download a paper's PDF into `<workspace>/papers/`. Tries CVF open access first for CVF-hosted conferences, then the OpenAlex OA archive, other OA locations, then arXiv. Never overwrites an existing file. |
| `paper_bibtex` | Generate BibTeX for 1–50 DOIs / OpenAlex ids, with optional Crossref enrichment. |
| `entity_lookup` | Resolve OpenAlex authors / venues / publishers / institutions by name, or fetch a profile by id. |
| `zotero_import_path` | Convert a local file path (e.g. a downloaded PDF) into a path the Zotero host can read (WSL → UNC). |

## Install

Published on npm as **[openalex4dsh](https://www.npmjs.com/package/openalex4dsh)**.

```bash
dsh plugin --profile web add openalex4dsh
```

In the DSH **Plugin Manager**, use *Add plugin* and point at the package directory —
or install the published npm package into your DSH profile and enable it there.

## Configure

- **OpenAlex API key** — set it on the plugin's settings page. It is stored in DSH
  credentials and only injected at call time; it is never logged or echoed back.
- **Zotero MCP** — the settings page shows whether your Zotero MCP endpoint is reachable
  (display only; it performs no writes).

## Notes

- PDF download order: CVF direct link → CVF search → best OA location → OpenAlex OA
  archive ($0.01) → arXiv → remaining OA locations. The first valid PDF wins.
- Full behavior, parameters, and limits: see [`docs/DETAIL.md`](docs/DETAIL.md) (Chinese).

## License

MIT — see [LICENSE](LICENSE).

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。