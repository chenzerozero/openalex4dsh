学术工作流插件：OpenAlex/OpenReview 检索、单篇深查、PDF 下载、Zotero 入库 + 侧栏阅读、BibTeX、实体解析、软删除、WSL→UNC 路径转换。

- **工具**：`paper_search` / `paper_details` / `paper_download` / `openreview_search` / `openreview_paper` / `paper_bibtex` / `entity_lookup` / `zotero_import_path`。
- **捆绑 Zotero MCP（暴露 16 个工具，`openalex4zotero_stdio`）**：读/写经 `server.mjs`；面板域与合并后的 `highlight` 工具（action：add/save/clear）由 `scripts/` 原生实现；仅 UI 工具（`panel_launch_zotero`、`panel_refresh`、`authorize_writes`）仍可由面板调用，但不出现在 agent 的工具列表。
- **侧栏**：Ctrl/Cmd+Alt+Z，SEP-1865 宿主；「保存到 Zotero」→ `highlight`（action `save`）。
- **凭据**：OpenAlex key（DSH 凭证）；Zotero 本地 API（8+，写密钥 0600）；OpenReview 可选。
- **费用**：singleton 免费；列表 $0.0001；全文 $0.001；PDF 档案 $0.01。