# OpenAlex4DSH

[![npm version](https://img.shields.io/npm/v/openalex4dsh.svg)](https://www.npmjs.com/package/openalex4dsh)
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/chenzerozero/openalex4dsh)
[![dsh.so install · dsh 0.2.3-alpha.4](https://cdn.dsh.so/badge/install/openalex4dsh-chenzerozero@0.2.3-alpha.4.svg)](https://www.dsh.so/artifact/openalex4dsh-chenzerozero/?ref=badge-install)

[English](README.md) | **中文**

面向 [DeepSeek Harness](https://github.com/deepseek-ai) 的插件，为智能体打通
**检索 → 下载 → 入库 Zotero → 阅读与高亮** 全流程：OpenAlex 与 OpenReview 检索、PDF 下载、
Zotero 侧边栏阅读器、仅基于文献库的引用导出、实体解析、会话高亮保存与条目回收。

## 工具

| 工具 | 作用 |
| --- | --- |
| `paper_search` | 在 OpenAlex 与 OpenReview（ICLR/NeurIPS/ICML/TMLR）找文献：DOI、arXiv、会议期刊、年份、引用数、OA 全文。 |
| `paper_details` | 单篇深查：摘要、参考文献、被引、撤稿状态；也解析 OpenReview note id / URL。 |
| `paper_download` | 下载 PDF 到 `<workspace>/papers/`；`save_to_zotero: true` 同时入库。 |
| `entity_lookup` | 解析作者、期刊、出版社、机构。 |
| `zotero_import_path` | 转成 Zotero 宿主机可读路径（WSL → UNC）。 |

引用与 BibTeX 只从文献库导出：先把论文入库（`paper_download` 的 `save_to_zotero`，或 MCP 的
`add_item`），再用捆绑的 `cite` 工具生成引用。

捆绑的 Zotero MCP 服务器暴露 15 个工具，前缀 `mcp__openalex4zotero_stdio__`：ZCode 服务端的
读写工具，加桥接层自行实现的 `trash_item`（把条目移入回收站——软删除，可恢复）、`cite`
（仅从文献库生成 BibTeX/BibLaTeX/CSL-JSON/RIS 或按样式生成引用，可写出 `.bib` 文件），以及合并后的
面板工具（`open_item` 含列表模式、`highlight` 含 add/save/clear 三种 action）。
`panel_launch_zotero`、`panel_refresh`、`authorize_writes` 仍可由面板调用，但不出现在 agent
的工具列表；其余工具仍走 vendored 的 server.mjs。

## Zotero 侧边栏

右侧栏 Zotero 标签（Ctrl/Cmd+Alt+Z）：文献浏览器 + 内置 PDF 阅读器与高亮。它与 agent 工具
共用同一个服务实例，高亮和状态在两边一致。标签页工具栏会显示尚未保存的高亮数，并提供
「保存到 Zotero」按钮；agent 被要求主动告知未保存的高亮，且只在你明确要求时才保存。

## 安装

```bash
dsh plugin --profile web add openalex4dsh
```

或在 DSH **插件管理器**里 *添加插件* → 指向包目录。

## 配置

- **OpenAlex API key** —— 插件设置页填写；存于 DSH 凭证，仅在调用时注入。
- **Zotero** —— 自动挂载；需 Zotero 运行并开启本地 API（读 Zotero 7+，写 Zotero 8+）。
  首次写入会在 Zotero 弹授权框。
- **OpenReview**（可选）—— 搜索无需凭据；详情与 PDF 需要 `OPENREVIEW_TOKEN`，或
  `~/.dsh/openreview.json` 里的 `{"token": …}` / `{"user": …, "password": …}`。只读，不回写。

## 致谢

本仓库基于以下出色的前人工作：

- **ZCode Zotero MCP server 0.2.1**（MIT，© 2026 ZCode）：`vendor/zotero-mcp/`（许可见 `vendor/zotero-mcp/LICENSE` 与 `THIRD_PARTY_NOTICES.txt`）
    本插件 Zotero 部分的来源（vendored）。
- **dsh-plugin（DSH Plugin Hub）**：https://dsh-plugin.org
    社区插件市场；本插件自动更新的更新队列模型借鉴自它。

## 限制

- OpenReview 对单篇详情与 PDF 设有人机挑战；本插件走正常认证，不绕过挑战。
- Zotero 的 `itemType` 不可变，没有原地改类型的接口。要换类型，用 `add_item` 重建，再用
  `trash_item` 把旧条目移入回收站。
- OpenAlex 档案副本 $0.01/次，仅在无免费来源时使用。
- `papers/` 中已存在的 PDF 不覆盖。

## 文档

[中文详解](docs/DETAIL.zh.md) · [English reference](docs/DETAIL.en.md) · MIT（[LICENSE](LICENSE)）

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
