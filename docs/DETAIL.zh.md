# OpenAlex4DSH — 参考

**面向 DeepSeek Harness 的 OpenAlex 学术工作流插件：** 论文检索、单篇深查、PDF 下载、BibTeX 导出、实体查询，以及面向 Zotero 的 WSL→UNC 路径转换。

## 分工

- 插件只负责 OpenAlex 一侧（外加 BibTeX 富化用的 Crossref）。
- Zotero 入库由 host agent 调用 zotero MCP 工具完成，本插件任何代码路径都不写 Zotero。
- 设置页仅展示 Zotero MCP 连通性。

## 工具

### 1. `paper_search` — 检索

OpenAlex 原生透传检索，参数：`filter`、`search`、`sort`、`group_by`、`select`、`per_page`（1–100，默认 25）、`page`、`include_pulled`、`corpus`。`filter` 键对照官方 properties registry（进程内缓存）校验，未知键给出至多 5 个相近合法键建议；超量翻页（`per_page`>100 或 `page × per_page`>10000）直接报错。

### 2. `paper_details` — 单篇深查

接受 DOI / OpenAlex id（W…）/ arXiv id / 标题，按 DOI → W-id → arXiv（`10.48550/arXiv.…`）→ 标题检索逐级解析；标题单条命中直接采用，多条命中返回候选列表而不自动选择，零命中转全文检索。输出元数据、重建摘要（约 3000 字符）、被引首页、参考文献（批量解析、上限 200 条）、撤稿/拉取状态、全部 PDF 来源（档案副本 $0.01、OA 位置、arXiv）与版本谱系（只标注、不合并）。免费。

### 3. `paper_download` — PDF 下载

ref 解析与上文相同。候选链逐档验证（HTTP 2xx 且 content-type 为 PDF 或首字节 `%PDF`），失败静默落入下一档：CVF 直链 → CVF 搜索（仅 CVPR/ICCV/WACV/3DV；ECCV 由 ECVA 出版，排除）→ best_oa_location → OpenAlex 档案（$0.01）→ arXiv → 其余 OA 位置。总预算 720 秒，单档超时取剩余预算与 180 秒的较小值。文件存入 `<workspace>/papers/`，命名 `{第一作者姓}-{年}-{标题slug}.pdf`；已存在则不下载、不覆盖（返回 `status: "exists"`）。返回绝对路径、`zotero_path`、来源档、费用与字节数，另附 `keywords`（OpenAlex 为该文献标注的关键词，去重后按置信度降序取前 10）与固定文案的 `next_step_hint`：如需加入文献管理软件，应依据这些关键词自动为条目选择分类，无需再问用户。

### 4. `zotero_import_path` — 路径转换

把本地绝对路径转成 Zotero 宿主机可读形式：Windows 用反斜杠；WSL 转 `\\wsl.localhost\<发行版>\…`；原生 Linux/macOS 原样返回。返回 `path`/`zotero_path`/`changed`/`host_os`/`wsl_distro`/`exists`。把 `zotero_path` 交给 zotero MCP 的 `write_item`（action `import`，`linkMode: imported_file`）即可。本工具只产字符串，从不写 Zotero。

### 5. `paper_bibtex` — 引用导出

接受 1–50 个 DOI 或 OpenAlex id（arXiv 论文用 `10.48550/arXiv.<id>`），自动去重；逐条 singleton 解析，可选 Crossref 富化（15 秒超时，失败降级为仅 OpenAlex 并加 `% crossref enrichment unavailable` 注释）。类型映射：会议→`@inproceedings`、图书→`@book`、arXiv 预印/仓库→`@misc`+`eprint`、期刊→`@article`、其余→`@misc`。文本字段转义 `& % # _`；引用键为 `{姓}{年}{标题首个实词}`，批内冲突加 a/b/c 后缀。渲染出的 BibTeX 文本即交付物，同时返回结构化值 `{bibtex, entries, enriched, failed[]}`。

### 6. `entity_lookup` — 实体解析

`entity_type` 取 author / source / publisher / institution；`query`（可配 `limit`≤50）与 `id` 二选一。query 模式按 API 原始顺序返回候选（绝不自动选择、不重排），附类型相关统计；id 模式返回完整档案，>20 项的数组截断、嵌套深度 >4 省略、渲染上限 80 行。

## 设置

- OpenAlex API key 经 DSH 凭证存储（界面掩码显示，仅调用时注入，不落日志、不写入配置文件）；未配置时走匿名限流。
- Zotero MCP 地址可编辑，保存在浏览器 localStorage（`openalex4dsh.mcp_url`）；探测为 4 秒超时的 no-cors GET，另有手动「检测」按钮——状态仅供参考。

## 费用

OpenAlex 按 API 调用计费（免费档≈$1/天）；CVF / arXiv / Crossref 免费。

| 调用类型 | 单价 |
| --- | --- |
| singleton（`/works/{id}`、`/works/doi:{doi}`、实体档案） | 免费 |
| 列表/过滤页（`/works?...`、`/authors`、`/sources` 等） | $0.0001 / 次 |
| 全文搜索（`search=`） | $0.001 / 次 |
| PDF 档案（`content.openalex.org`） | $0.01 / 次 |

- `paper_search` 单次 = 1 次列表请求（进程内首次带 filter 另加 1 次 registry 请求，之后缓存命中）。
- `paper_details` = 1 次免费 singleton + 至多 1 次被引列表 + 至多 2 次参考文献列表。
- `paper_download` 仅档案档计费。
- `paper_bibtex` = 免费 singleton + 免费 Crossref。
- `entity_lookup` query 模式 1 次列表，id 模式免费。

## 说明

- CVF 搜索尽力而为：部分早年无可用端点，静默跳过。
- OpenAlex 档案副本 $0.01/次。
- 无法解析的参考文献退化为原始 id。
- Crossref 富化为可选项，失败不阻断导出。