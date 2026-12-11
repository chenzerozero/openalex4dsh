# OpenAlex4DSH — 参考

**面向 DeepSeek Harness 的学术工作流插件：** 文献检索（OpenAlex + OpenReview）、单篇深查、
PDF 下载、Zotero 入库与侧边栏阅读标注、BibTeX 导出、实体解析、条目类型重建，以及面向 Zotero
的 WSL→UNC 路径转换。

## 分工

| 组件 | 负责 | 不负责 |
| --- | --- | --- |
| `index.js`（本插件） | OpenAlex / OpenReview 客户端、9 个 agent 工具、Zotero 面板数据面与 `zotero://` 路由、提示词策略 | 不实现 MCP 协议 |
| `vendor/zotero-mcp/server.mjs`（ZCode Zotero MCP 0.2.1，MIT） | 全部 Zotero 读写（建条目、挂 PDF、更新字段、高亮、导出） | 不认识 OpenAlex / OpenReview |
| `vendor/zotero-mcp/dsh-bridge.mjs`（本项目原创） | 让 agent 工具与侧边栏面板共用同一个 server 实例 | 不含业务逻辑 |
| `client.js`（本项目原创） | 右侧边栏 tab、SEP-1865（MCP Apps）宿主侧握手与代理 | 不碰 Zotero API |

## 工具详解

### 1. `paper_search` — 检索

OpenAlex 原生透传检索，参数：`filter`、`search`、`sort`、`group_by`、`select`、`per_page`（1–100，默认 25）、`page`、`include_pulled`、`corpus`。`filter` 键对照官方 properties registry（进程内缓存）校验，未知键给出至多 5 个相近合法键建议；超量翻页（`per_page`>100 或 `page × per_page`>10000）直接报错。最小可用调用：`{search: "topic", sort: "cited_by_count:desc"}`。

### 2. `paper_details` — 单篇深查

接受 DOI / OpenAlex id（W…）/ arXiv id / 标题，按 DOI → W-id → arXiv（`10.48550/arXiv.…`）→ 标题检索逐级解析；标题单条命中直接采用，多条命中返回候选列表而不自动选择，零命中转全文检索。输出元数据、重建摘要（约 3000 字符）、被引首页、参考文献（批量解析、上限 200 条）、撤稿/拉取状态、全部 PDF 来源与版本谱系（只标注、不合并）。免费。

### 3. `paper_download` — PDF 下载

ref 解析同上。候选链逐档验证（HTTP 2xx 且 content-type 为 PDF 或首字节 `%PDF`），失败静默落入下一档：CVF 直链 → CVF 搜索（仅 CVPR/ICCV/WACV/3DV；ECCV 由 ECVA 出版，排除）→ best_oa_location → OpenAlex 档案（$0.01）→ arXiv → 其余 OA 位置。总预算 720 秒，单档超时取剩余预算与 180 秒的较小值。文件存入 `<workspace>/papers/`，命名 `{第一作者姓}-{年}-{标题slug}.pdf`；已存在则不下载、不覆盖（返回 `status: "exists"`）。

`save_to_zotero: true` 时还会入库 Zotero：PDF 先暂存到 `vendor/zotero-mcp/.zotero-import/`（服务端把 `pdfPath` 限制在该根内），再以工作区相对名交给 `add_item`，随后删除暂存文件；本地 `papers/` 副本始终保留作为缓存，入库失败不影响下载结果。

### 4. `openreview_search` — OpenReview 检索

参数：`term`（必填）、`venue`（会场组 id，如 `ICLR.cc/2025/Conference`）、`mode`（`terms` 宽搜 / `prefix` 标题前缀）、`limit`（1–50，默认 10）、`offset`。

只使用公开的 `/notes/search` 端点。OpenReview 自身排序几乎不可用，且混入审稿回复，因此本地做两件事：**整句加权重排**（标题命中 +10、摘要命中 +4，再叠加逐词命中）；**全词精度过滤**（多词查询时只保留所有词都出现的条目，剩余 ≥3 条才生效）。返回 id、标题、作者、venue、年份、摘要片段、forum 链接。无需凭据。

### 5. `openreview_paper` — OpenReview 单篇 / 下载

`ref` 接受 note/forum id 或任意 `openreview.net` 链接。读取 `/notes?id=` 并附带 `/notes?forum=` 的回复，提取 **decision**（录用/拒稿）与 **rating 列表**。`download: true` 时走 `/attachment?id=&name=pdf` 把 camera-ready PDF 存进 `<workspace>/papers/`（命名规则同 `paper_download`，已存在不覆盖）。

这一步需要凭据（见下节）：匿名请求会被 `403 ChallengeRequiredError` 拦下。插件**不尝试绕过**该挑战，只做正常认证。

### 6. `paper_bibtex` — 引用导出

接受 1–50 个 DOI 或 OpenAlex id（arXiv 论文用 `10.48550/arXiv.<id>`），自动去重；逐条 singleton 解析，可选 Crossref 富化（15 秒超时，失败降级为仅 OpenAlex 并加 `% crossref enrichment unavailable` 注释）。类型映射：会议→`@inproceedings`、图书→`@book`、arXiv 预印/仓库→`@misc`+`eprint`、期刊→`@article`、其余→`@misc`。文本字段转义 `& % # _`；引用键为 `{姓}{年}{标题首个实词}`，批内冲突加 a/b/c 后缀。

### 7. `entity_lookup` — 实体解析

`entity_type` 取 author / source / publisher / institution；`query`（可配 `limit`≤50）与 `id` 二选一。query 模式按 API 原始顺序返回候选（绝不自动选择、不重排）；id 模式返回完整档案，>20 项的数组截断、嵌套深度 >4 省略、渲染上限 80 行。

### 8. `zotero_retype_item` — 条目类型重建

Zotero 的 `itemType` 创建后不可变，且捆绑的 MCP 服务端在 `update_item` 里显式拒绝该字段（无替代参数），所以唯一可行路径是重建：

1. 通过面板的 item 资源读取原始 Zotero 字段（`fields`/`creators`/`tags`/`collections`/`attachments`）；
2. `add_item` 按目标类型新建（标题、作者、`date`/`url`/`shortTitle`/`language`/`extra`、摘要、标签、分类全部带过去；`extra` 里的 `Conference Name:` / `Proceedings Title:` 会被 Zotero 自动提升为正式字段）；
3. 从 `~/Zotero/storage/<附件key>/` 取 PDF 暂存后 `attach_pdf` 挂到新条目；
4. 用持久化的 Zotero 写入密钥对旧条目发一个 `DELETE`，**进回收站**（不是永久删除）。

写入需要三个头，缺一即 428：`Zotero-API-Key`、`Zotero-Server-ID`、`If-Unmodified-Since-Version`（先 `GET /items?limit=1` 取库版本）。

### 9. `zotero_import_path` — 路径转换

把本地绝对路径转成 Zotero 宿主机可读形式：Windows 用反斜杠；WSL 转 `\\\\wsl.localhost\\<发行版>\\…`；原生 Linux/macOS 原样返回。返回 `path`/`zotero_path`/`changed`/`host_os`/`wsl_distro`/`exists`。只产字符串，从不写 Zotero。

## 捆绑的 Zotero MCP（21 个工具）

`cordis.patch.yml` 自动挂载 `openalex4zotero_stdio`，下列 21 个工具以 `mcp__openalex4zotero_stdio__*` 前缀暴露：

- 读：`list_collections`、`search_library`、`search_annotations`、`get_item`、`show_items`、`read_fulltext`、`find_in_pdf`、`cite`、`export_bib`
- 写：`add_item`、`add_note`、`attach_pdf`、`update_item`、`create_collection`、`highlight`、`save_highlights`、`clear_highlights`、`authorize_writes`
- 面板/连接：`open_item`、`panel_launch_zotero`、`panel_refresh`

条目的原始 JSON 还通过面板资源模板暴露（`ui://zotero/lib/{library}/item/{key}.json` 等），`zotero_retype_item` 正是用它读取迁移源。

## Zotero 右侧面板

- 快捷键 Ctrl/Cmd+Alt+Z 打开；tab 类型注册在 `sidebar.right.pane.tab`，`keepMounted`，跟随会话切换。
- 面板是 ZCode 原版 `panel.html`（2.5 MB 单文件 MCP App），由 `index.js` 以 `wasm-unsafe-eval` CSP 提供，沙箱 iframe 内运行。
- 宿主侧由 `client.js` 实现 SEP-1865：`ui/initialize`（`displayMode: "fullscreen"`，因为窗格本身就是满高）、`tools/call`、`resources/read`、`ui/open-link`、`ui/update-model-context`（写入输入框的引用，等同于 DSH 的「引用文本」）、`ui/message`（作为用户消息发送）、`ui/download-file`、`ui/request-display-mode`、`ui/set-widget-state`、`ui/resource-teardown`。
- 「在 Zotero 中打开」把 `zotero://…` 交给 Host 的 `/api/openalex4dsh/zotero/open` 路由，由宿主调用操作系统协议处理器（沙箱 iframe 无法自行打开自定义协议）。

## 配置与凭据

- **OpenAlex API key**：DSH 凭证存储，界面掩码显示，仅调用时注入，不落日志、不写入配置文件；未配置时走匿名限流。
- **Zotero**：无需配置地址。设置页只做连通性探测（`GET 127.0.0.1:23119/api/users/0/items/0/top?limit=1`，4 秒超时）。写入需 Zotero 8+，首次写入会在 Zotero 弹授权框；选 **Always Allow** 后密钥由 MCP 服务端保存到 `vendor/zotero-mcp/.zotero-data/local-api-keys.json`（0600，已 gitignore），供建材目、挂 PDF 与回收站操作复用。
- **OpenReview（可选）**：匿名只能搜索。需要详情/PDF 时，按优先级读取 `OPENREVIEW_TOKEN` → `~/.dsh/openreview.json` 的 `{"token": …}` 或 `{"user": …, "password": …}`（后者会 `POST /login` 换 token 并缓存，401 时刷新一次）→ `OPENREVIEW_USER`/`OPENREVIEW_PASSWORD` 环境变量。插件只读不写。

## 提示词策略

插件向系统提示注入一段 `order: 1990` 的段落（紧邻内置 `TOOL_WEB_SEARCH`=2000），内容为：学术文献优先用 `paper_search` / `paper_details` / `entity_lookup`；OpenReview 会场（ICLR/NeurIPS/ICML/TMLR）用 `openreview_search` / `openreview_paper`；`web_search` 只用于新闻、博客、文档和 OpenAlex 不收录的内容。这是为了让智能体在“要不要用专用工具”这个决策点上有依据，而不是默认走通用搜索。

## 费用

| 调用类型 | 单价 |
| --- | --- |
| singleton（`/works/{id}`、`/works/doi:{doi}`、实体档案） | 免费 |
| 列表/过滤页（`/works?...`、`/authors`、`/sources` 等） | $0.0001 / 次 |
| 全文搜索（`search=`） | $0.001 / 次 |
| PDF 档案（`content.openalex.org`） | $0.01 / 次 |

`paper_search` = 1 次列表（首次带 filter 另加 1 次 registry 请求，之后缓存命中）；`paper_details` = 1 次免费 singleton + 至多 1 次被引列表 + 至多 2 次参考文献列表；`paper_download` 仅档案档计费；`paper_bibtex` = 免费 singleton + 免费 Crossref；`entity_lookup` query 模式 1 次列表，id 模式免费。OpenReview、CVF、arXiv、Crossref 免费。

## 已知限制

- **OpenReview 匿名门禁**：`/notes?id=` 与 `/attachment` 需要认证，否则 `403 ChallengeRequiredError`；搜索端点公开。
- **OpenReview 排序**：API 自身排序不可用，结果由本地重排与过滤给出，因此 `total` 是 API 命中的粗计数，不等于可用条目数。
- **Zotero `itemType` 不可变**：不存在原地修改的接口，`zotero_retype_item` 是“重建 + 进回收站”，旧条目可从 Zotero 回收站恢复。
- **CVF 搜索尽力而为**：部分早年无可用端点，静默跳过。
- **无法解析的参考文献**退化为原始 id；Crossref 富化失败不阻断导出。
- **PDF 全部走 `papers/`**：已存在同名文件时不覆盖，返回 `status: "exists"`。
