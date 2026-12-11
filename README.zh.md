# OpenAlex4DSH

[![npm version](https://img.shields.io/npm/v/openalex4dsh.svg)](https://www.npmjs.com/package/openalex4dsh)

[English](README.md) | **中文**

面向 [DeepSeek Harness](https://github.com/deepseek-ai) 的插件，为智能体打通
**检索 → 下载 → 入库 Zotero → 阅读与高亮** 全流程：OpenAlex 与 OpenReview 检索、PDF 下载、
Zotero 侧边栏阅读器、BibTeX 导出、实体解析、条目类型重建。

## 工具

| 工具 | 作用 |
| --- | --- |
| `paper_search` | 在 OpenAlex 找文献：DOI、arXiv、会议期刊、年份、引用数、OA 全文。 |
| `paper_details` | 单篇深查：摘要、参考文献、被引、撤稿状态。 |
| `paper_download` | 下载 PDF 到 `<workspace>/papers/`；`save_to_zotero: true` 同时入库。 |
| `openreview_search` | 检索 ICLR/NeurIPS/ICML/TMLR 投稿，可按会场过滤。 |
| `openreview_paper` | 单篇投稿：decision、评分、链接；`download: true` 存 PDF。 |
| `paper_bibtex` | 1–50 个 DOI / OpenAlex id 生成 BibTeX，可选 Crossref 富化。 |
| `entity_lookup` | 解析作者、期刊、出版社、机构。 |
| `zotero_retype_item` | 改条目类型：重建、迁移 PDF、旧条目进回收站。 |
| `zotero_import_path` | 转成 Zotero 宿主机可读路径（WSL → UNC）。 |

捆绑的 Zotero MCP 服务器另有 21 个工具，前缀 `mcp__openalex4zotero_stdio__`。

## Zotero 侧边栏

右侧栏 Zotero 标签（Ctrl/Cmd+Alt+Z）：文献浏览器 + 内置 PDF 阅读器与高亮。它与 agent 工具
共用同一个服务实例，高亮和状态在两边一致。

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

## 致谢与来源

本插件的 Zotero 部分来自 **ZCode 的 Zotero MCP 服务器 0.2.1（MIT，© 2026 ZCode）**，
以 vendored 形式放在 `vendor/zotero-mcp/`：

| 内容 | 状态 |
| --- | --- |
| `server.mjs`、`ui/panel.html` | 逐字复制；仅改 `APP_NAME` 与 `USER_AGENT` 两个常量。 |
| `LICENSE`、`THIRD_PARTY_NOTICES.txt` | 原文保留。 |
| `dsh-bridge.mjs`、`client.js`、全部 `paper_*` / `openreview_*` / `zotero_*` 工具 | 本项目原创。 |

出处与本地改动见 [`VENDORED.md`](vendor/zotero-mcp/VENDORED.md)。MIT 允许此类复用，版权声明已保留；
本项目不代表 ZCode 背书。

## 限制

- OpenReview 对单篇详情与 PDF 设有人机挑战；本插件走正常认证，不绕过挑战。
- Zotero 的 `itemType` 不可变 —— `zotero_retype_item` 重建条目并把旧条目放进 Zotero 回收站，
  可随时恢复。
- OpenAlex 档案副本 $0.01/次，仅在无免费来源时使用。
- `papers/` 中已存在的 PDF 不覆盖。

## 文档

[中文详解](docs/DETAIL.zh.md) · [English reference](docs/DETAIL.en.md) · MIT（[LICENSE](LICENSE)）

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
