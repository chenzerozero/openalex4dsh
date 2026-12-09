# OpenAlex4DSH

[![npm version](https://img.shields.io/npm/v/openalex4dsh.svg)](https://www.npmjs.com/package/openalex4dsh)

A [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) plugin that brings OpenAlex
academic workflows into your agent: search papers, inspect a single work, download PDFs,
export BibTeX, and resolve entities — plus translate file paths for Zotero on Windows/WSL.

> **一句话价值 / One-line value**: 让 DSH 智能体自己查文献、下 PDF、生成引用——
> 科研问答不再靠手动粘贴摘要，智能体直接给出结论和可下载的原文。

> Zotero import is performed by the **zotero MCP tools**, not by this plugin.
> This plugin never writes to Zotero itself.

## Tools

| Tool | What it does |
| --- | --- |
| `paper_search` | Search OpenAlex works with filters, grouping, and paging. |
| `paper_details` | Deep dive on one work (DOI / OpenAlex id / arXiv / title): metadata, abstract, citing & referenced works, PDF sources, version lineage. |
| `paper_download` | Download a paper's PDF into `<workspace>/papers/`. Tries CVF open access first for CVF-hosted conferences, then the OpenAlex OA archive, other OA locations, then arXiv. Never overwrites an existing file. Results also carry the work's OpenAlex keywords and a fixed `next_step_hint` telling the agent to auto-classify the entry from those keywords if it later imports the paper into reference-management software. |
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
- Full behavior, parameters, and limits: see [`docs/DETAIL.en.md`](docs/DETAIL.en.md) (English) / [`docs/DETAIL.zh.md`](docs/DETAIL.zh.md)（中文）.

## Example output (真实输出)

`paper_search` — query "TopoField":

```text
OpenAlex search — 6 total works, page 1/2 (per_page 3)
1. TopoField: Technical Report for ECCV 2026 SceneFun3D Challenge — 2026 — doi:10.48550/arxiv.2610.37218
2. Learning Topology-Aware Implicit Field for Unified Pulmonary Tree Modeling … — 2026
3. A Lightweight Topological Cognition Framework for Indoor Mobile Robots — 2026
```

`paper_download` — ECCV 2024 paper by DOI, resolved free via OA location:

```text
PDF downloaded.
path: papers/Liu-2024-mmbench-is-your-multi-modal-model-an-all-around-player.pdf
source: oa-location (free)   size: 7.3 MB
work: MMBench: Is Your Multi-modal Model an All-Around Player? — doi:10.1007/978-3-031-72658-3_13
```

`paper_bibtex` — truncated:

```bibtex
@misc{liu2024mmbench,
  title  = {MMBench: Is Your Multi-modal Model an All-Around Player?},
  author = {Liu, Yuan and Duan, Haodong and Zhang, Yuanhan and …},
  year   = {2024},
  doi    = {10.1007/978-3-031-72658-3_13},
}
```

## Permissions, external services & compatibility

- **Network egress**: `api.openalex.org` (search / details / BibTeX), `openalex.org`
  archive copies (**paid, $0.01 per document**, tried only when no free source exists),
  `arxiv.org`, `thecvf.com` / `openaccess.thecvf.com` (CVF-hosted conferences),
  `api.crossref.org` (optional BibTeX enrichment).
- **Local writes**: only `<workspace>/papers/` for downloaded PDFs; existing files are
  never overwritten. No other filesystem access.
- **Secrets**: the optional OpenAlex API key lives in DSH credentials and is injected
  only at call time; never logged.
- **No telemetry**; the plugin never writes to Zotero (see note at top).
- **Compatibility**: host-side Node plugin for DSH builds supporting `dsh.bundle.patch`;
  install via the npm package `openalex4dsh`.

## License

MIT — see [LICENSE](LICENSE).

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。