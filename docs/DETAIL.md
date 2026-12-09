# OpenAlex4DSH

OpenAlex 学术检索工作流插件：论文检索、单篇深查、PDF 下载、BibTeX 导出、实体查询。

## 概述与分工

- **插件只负责 OpenAlex 一侧**（加上 BibTeX 富化用的 Crossref）。
- **Zotero 入库由 host agent 直接调用 zotero MCP 工具完成**（`add_by_identifier`、
  `get_collection_items` 等）。本插件的任何代码路径都不会写 Zotero。
- 设置页里的 Zotero MCP 状态仅用于**展示连通性**，不做任何写操作。
- 工具返回的结构化数据与 render 文本都携带真实数据（标题、计数、字段），
  agent 可直接据此调用 zotero MCP 或继续推理。

## 六个工具

### 1. `paper_search` — OpenAlex 原生透传检索

参数（全部可选）：`filter`、`search`、`sort`、`group_by`、`select`、
`per_page`（1–100，默认 25）、`page`（≥1，默认 1）、`include_pulled`、
`corpus`（如 `core`/`expansion`/`all`，透传）。

- `filter` 按逗号切分（双引号内的逗号不切），每段必须是 `key:value`；
  key 对照 OpenAlex properties registry（`GET /properties/works`，模块级缓存、
  懒加载）校验，兼容 `alternate_keys`；未知 key 报错并给出至多 5 个最相近的
  合法 key（前缀/token 重合 + 小 Levenshtein）。`cites:` 为 registry 之外
  OpenAlex 文档支持的合法 key，白名单放行。registry 不可达时跳过本地校验，
  由 OpenAlex 自身报错。
- `per_page > 100` 或 `page × per_page > 10,000` 直接报错。
- 返回 `meta.count`、裁剪后的结果记录（id、doi、标题、前 10 位作者、venue
  名称+类型、年份、被引数、arXiv id、OA PDF 可用性、retracted/pulled 标记、
  biblio）；请求了 `group_by` 时附原始分组输出。
- 成本：列表页单次请求（免费档内计 $0.0001/次量级；见预算表）。进程内首次
  带 `filter` 的调用会先触发 1 次 properties registry 请求（`GET
  /properties/works`，同量级计费），之后命中模块级缓存不再产生。

### 2. `paper_details` — 单篇深查（免费）

参数：`ref` — DOI（`10.…`）、OpenAlex id（`W…`）、arXiv id（现代式
`\d{4}\.\d{4,5}`，可带 `arXiv:` 前缀与 `vN` 版本，亦支持 legacy 式），
或纯标题。

解析顺序：DOI → `/works/doi:`；W-id → `/works/`；arXiv →
`/works/doi:10.48550/arxiv.{id}`（小写、去版本）；其余按标题 →
`filter=title.search:"…"&per_page=5`：恰好 1 条命中则采用；多条命中返回
候选列表（标题/年份/venue/doi/openalex id），状态 `ambiguous`，**不自动选**；
0 条则改用 `?search=…&per_page=5` 全文检索，规则相同；仍为 0 报未找到。

命中后组装：核心元数据；由 `abstract_inverted_index` 重建的摘要（render 约
3000 字符截断并标注 `[truncated]`）；被引首页（`filter=cites:{id}&per_page=25`
的条目与总数）；参考文献（`referenced_works` 经 `openalex:` 批量解析标题，
每批 ≤100，总量截断至前 200 条并注明；批量解析失败时退化为只返回原始 id）；
撤稿/拉取状态（`is_retracted`、`is_pulled`、`pull_notice_works`）；全部 PDF
来源（`content_urls.pdf` 标注 OpenAlex 档案 $0.01、各 `locations[].pdf_url`、
`best_oa_location`、arXiv PDF）；版本关系（`related_works`/`parent_works`/
`lineage`，只标注、绝不合并）。

- 成本：singleton 免费；被引/参考文献列表按列表页计。

### 3. `paper_download` — 下载 PDF 到工作区

参数：`ref`（解析规则与 `paper_details` 相同，共用同一 resolver；歧义时报错
并列出候选）。

候选链（逐个验证：HTTP ok 且 content-type 含 `pdf` 或首字节为 `%PDF`，
失败即落入下一档；全局按 URL 去重，同一链接只出现一次）：

1. **cvf**：记录里已带 `thecvf.com` 直链（`best_oa_location.pdf_url`、
   `locations[].pdf_url`、`landing_page_url`、`content_urls.*` 全部扫一遍，
   域名匹配 `thecvf.com` 及其子域）→ 提到链首（免费）；
2. **cvf-search**：上一步没找到直链、且 venue 判定为 CVF 系会议时，向
   openaccess.thecvf.com 搜标题拿到的 PDF（免费）；
3. `best_oa_location.pdf_url`；
4. OpenAlex 档案：`content_urls.pdf`/`has_content.pdf` 存在时
   `content.openalex.org/works/{W-id}.pdf`（$0.01/次）；
5. arXiv：`ids.arxiv` → `arxiv.org/pdf/{bare-id}`（免费）；
6. 其余 `locations[].pdf_url`（仅 http/https；已在 1/2 档出现过的不再重复）。

CVF 搜索的触发与失败语义：

- **触发条件**（记录里没有任何 thecvf 链接时才走）：`primary_location.source
  .display_name` 命中 CVF 系会议名（CVPR / ICCV / WACV / 3DV 及其全称，缩写
  两侧带词边界，避免 ICCVW/CVPRW 之类 workshop 名误命中）；**ECCV 由 ECVA
  出版、不在 CVF 开放库，绝不纳入**。DOI 形如 `10.1109/{CVPR|ICCV|WACV}…`
  作为补充信号，用负向 lookahead 挡掉 workshop DOI，同时放行 `CVPR.2019…`
  与 `CVPR52688…` 两种写法（此处不能用 `\b`：缩写后跟数字不构成词边界）。
  会议目录键取 CVPR/ICCV/WACV/3DV，年份取 `publication_year`，缺失时退回
  venue 字符串里的四位年份，再没有就**跳过搜索档（不算错误）**。
- **端点**：先试 `POST /{CONF}{YEAR}`（表单字段 `query=<完整标题>`），拿不到
  再试 `/{CONF}{YEAR}_search.py`（早年 307 跳到 `/{CONF}{YEAR}_search`）。
  实测：多数年份 base 页返回 200——近年真的按 query 过滤，早年则忽略 query
  返回全量列表（如 CVPR2013 → 200／471 条），但靠标题匹配照样能命中；
  `_search.py` 部分早年有效、近年 404；仅极早年两档皆 404（CVPR2009–2012、
  ICCV2011、WACV2015/2019），此时静默跳过该档。
- **结果解析**：逐条抓 `<dt class="ptitle">` 里的论文链接与同块内的 PDF 链接
  （拿不到 PDF 就再抓论文页取链接）；标题归一化（小写、去标点、压空白）后与
  `work.title` 比对，**只接受高置信匹配**。CVF 搜索是召回型的——一次完整标题
  查询可能返回几百条，所以宁可判为"没找到"也不下错论文。
- **失败即静默**：网络错误、非 2xx、页面解析不出、无置信匹配，一律返回空并
  直接落到下一档，绝不抛错、不阻塞主链。单次调用最多触发一次搜索，探测请求
  各自 45s 超时（`CVF_SEARCH_TIMEOUT_MS`）。

整体时间预算 `DOWNLOAD_TIME_BUDGET_MS = 720s`：计时从调用开始（早于工作解析），
因此工作解析与 CVF 搜索探测同样占用预算。每处理一个候选前先算剩余预算，用尽
即停止尝试并用已收集的失败原因抛错（消息里注明预算耗尽）；每档的下载超时取
`min(剩余预算, 180s)`，因此靠后的候选不会把调用拖过预算线。工具 timeout 为
900s，留作解析与写盘的兜底余量。

全部失败 → 报错并列出各档失败原因。保存目录 `<workspace>/papers`
（优先取会话工作目录服务，取不到退回进程 cwd），`mkdir -p`，始终返回
**绝对路径**。文件名 `{FirstAuthorFamily}-{year}-{slug}.pdf`；slug 为标题
小写、非字母数字转 `-`、合并重复、约 60 字符处按词边界截断；作者名含 CJK
字符时整体保留（去空白）作为 family。目标文件已存在 → 不下载、不覆盖，
返回 `{ status: "exists", path }`。

返回/渲染：status（`downloaded`|`exists`）、绝对路径、**`zotero_path`**
（WSL 下自动转成 UNC 形式，见 §3b）、来源
（`cvf`|`cvf-search`|`oa-location`|`openalex-archive`|`arxiv`）、cost_usd、
字节数、标题+DOI。成本：CVF 两档免费，OpenAlex 档案仍 $0.01/次。

### 3b. `zotero_import_path` — 本地路径 → Zotero 可读路径

解决的问题：agent 与 Zotero 可能不在同一侧文件系统上（agent 在 WSL、
Zotero 在 Windows），路径格式不对时 Zotero 解析不了
（`NS_ERROR_FILE_UNRECOGNIZED_PATH`）。转换**按实际运行环境**决定：

| 运行环境 | 判定依据 | 产出 |
| --- | --- | --- |
| Windows | `process.platform === "win32"` | 分隔符统一为反斜杠 `C:\Users\...`（Zotero 拒绝正斜杠形式） |
| WSL | `WSL_DISTRO_NAME` 或 `/proc/version` 的 Microsoft 标记 | `/a/b/c` → `\\wsl.localhost\<distro>\a\b\c` |
| 原生 Linux / macOS | 其余 | 原样返回（本就宿主机可见） |

- 参数：`path` — 本地文件的绝对路径。
- 返回：`path`、`zotero_path`、`changed`、`host_os`、`wsl_distro`（仅 WSL）、
  `exists`（`access()` 检查）。
- 用法：把 `zotero_path` 喂给 zotero MCP 的 `write_item`（`action: "import"`，
  `linkMode: "imported_file"`），Zotero 会复制一份进自己的存储库。
  **注意**：UNC 直读要求 Windows 侧能访问该 WSL 发行版；若跨机部署
  （Zotero 在另一台机器），UNC 不适用，仍需先把文件放到 Zotero 可达的位置。
- 与插件分工铁律一致：本工具只产路径字符串，从不写 Zotero。

### 4. `paper_bibtex` — BibTeX 导出（仅文本，不写文件）

参数：`ids` — 1–50 个字符串；每个必须是 DOI（`10.…`）或 OpenAlex id
（`W\d+`），其余逐项报错：“only DOI or OpenAlex ID accepted; for arXiv
papers use DOI 10.48550/arXiv.<id>”。自动去重。

逐条解析 singleton；有 DOI 时尝试 Crossref 富化（15s 超时；失败标记该条
未富化并继续）。条目类型判定（顺序固定）：

1. `source.type == "conference"` → `@inproceedings`（booktitle = source 名）；
2. `work.type == "book"` → `@book`（publisher 优先 Crossref，否则 source 宿主名）；
3. 有 arXiv id 且（`work.type == "preprint"` 或 `source.type == "repository"`）
   → `@misc` + `eprint = {arxiv-id}` + `archivePrefix = {arXiv}`；
4. `source.type == "journal"` 或 `work.type == "article"` → `@article`
  （journal = source 名）；
5. 其余 → `@misc`。

字段：author（Crossref given/family → `Family, Given and …`；否则 OpenAlex
显示名启发式拆分：含 CJK 整体保留，否则末词为 family）、title（BibTeX 转义
`& % # _`，不动既有花括号）、year（publication_year 或 Crossref date-parts）、
volume/number/pages（OpenAlex biblio 优先，Crossref 兜底）、publisher/
address(Crossref publisher-location)/isbn（Crossref，已知才写）、doi（裸值）、
url（有 doi 时 `https://doi.org/{doi}`）。`@inproceedings` 且 Crossref 带
`conference{name,location,date}` 时折入 `note`。Crossref 不可用/失败时，
条目上方输出一行注释 `% crossref enrichment unavailable — fields from
OpenAlex only`。引用键 `{first-author-family 小写字母数字}{year}{标题首个
非虚词小写}`，批内冲突按 a/b/c… 后缀去重。

渲染输出即拼接后的 BibTeX 文本（条目间空行分隔）——这就是交付物。结构化值：
`{ bibtex, entries, enriched, failed[] }`。

### 5. `entity_lookup` — 实体名→ID 解析与档案

参数：`entity_type`（`author`|`source`|`publisher`|`institution`）、
`query`（名称检索）与 `id`（档案模式）二选一、`limit`（仅 query 模式，
默认 10，上限 50）。

- Query 模式：`GET /{entity_type}s?search={query}&per_page={limit}`，按 API
  原始排序返回候选（**绝不自动选择、绝不重排**）。候选含短 id、display_name
  及类型相关统计：author — works_count、cited_by_count、orcid（如有）；
  source — type、issn、host_organization_name、is_oa、h_index、country_code；
  publisher/institution — works_count、cited_by_count 及 parent：institution 取
  associated_institutions 中 relationship 为 parent 者的 display_name，publisher
  取 parent_publisher 的 OpenAlex id（均无则省略）；institution 另有 type、
  country_code，publisher 另有 country_codes。
- ID 模式：`GET /{entity_type}s/{id}` 全档案，清洗后按 `key: value` 渲染：跳过
  `works`/`topics` 键；≤20 项的数组原样保留，>20 项只留前 20 项并加省略标记；
  对象嵌套深度超过 4 记为 `[omitted]`（数组不计深度）；最终渲染再按 80 行截断。

## 设置页

- **OpenAlex API key**：经 DSH 凭证存储（`credentials`）describe/set，掩码
  显示；未配置时走匿名限流。key 只在运行时解析注入请求，不落盘、不进日志、
  不进错误消息。
- **Zotero MCP**：URL 输入框，默认 `http://127.0.0.1:23120/mcp`，持久化在
  `localStorage`（键 `openalex4dsh.mcp_url`，挂载时读取，变更/失焦时保存）。
  状态指示：空 URL → `未配置`；探测中 → `检测中…`；探测
  `fetch(url, { method: "GET", mode: "no-cors", signal: AbortSignal.timeout(4000) })`
  resolve（opaque 响应也算）→ `可达`，reject/超时 → `不可达`；
  另有“检测”按钮可手动重探。该状态**仅供参考**：Zotero 入库始终由 agent
  调用 zotero MCP 工具完成。

## 下载目录与命名规则

- 目录：`<workspace>/papers`（workspace 优先取会话工作目录，否则进程 cwd）；
  目录不存在时自动创建。
- 文件名：`{FirstAuthorFamily}-{year}-{slug}.pdf`。family 取第一作者显示名
  的最后一个词；显示名含 CJK 字符时整体保留（去空白）。slug：标题小写、
  非字母数字转 `-`、合并重复、约 60 字符处按词边界（最后一个 `-`）截断。
- 已存在同名文件：跳过下载，返回 `status: "exists"`，绝不覆盖。

## BibTeX 约定

- 条目类型映射见 `paper_bibtex`（conference → inproceedings，book → book，
  arXiv 预印/仓库 → misc+eprint，journal/article → article，其余 misc）。
- Crossref 富化为可选增强：15s 超时、防御式解析（任何字段可缺失），失败
  不阻断导出，仅在对应条目上方加一行 `% crossref enrichment unavailable`
  注释。
- 转义规则：title 及 venue/publisher/note 等文本字段中 `&`→`\&`、`%`→`\%`、
  `#`→`\#`、`_`→`\_`；不触碰既有花括号，故不会双重转义。
- 引用键：`{family}{year}{首个非虚词标题词}`，批内 a/b/c… 去重。

## 预算表

OpenAlex 按 API 调用计费（有免费档 $1/天）：

| 调用类型 | 单价 |
| --- | --- |
| singleton（`/works/{id}`、`/works/doi:{doi}`、实体档案） | 免费 |
| 列表/过滤页（`/works?...`、`/authors`、`/sources` 等） | $0.0001/次 |
| 全文搜索（`search=` 参数） | $0.001/次 |
| PDF 档案下载（content.openalex.org） | $0.01/次 |

`paper_search` 单次调用 = 1 次列表请求（进程内首次带 `filter` 的调用另加
1 次 registry 请求 `GET /properties/works`，之后命中模块级缓存不再计费）；
`paper_details` = 1 次 singleton（免费）+ 至多 1 次被引列表 + 至多 2 次参考
文献批量列表；`paper_download` 仅档案下载计费（arXiv/OA 链接免费）；
`paper_bibtex` 每条 1 次 singleton（免费）+ Crossref（免费，无 key）；
`entity_lookup` query 模式 1 次列表、id 模式免费。开销大头是全文搜索与 PDF
下载，日常检索几乎只消耗免费档。

## 已知限制

- 默认不含被拉取（pulled）的工作，除非显式 `include_pulled=true`。
- `per_page` 上限 100；深分页受 `page × per_page ≤ 10,000` 限制。
- OpenAlex 不提供 publisher-location、ISBN、版次等出版字段 → 由 Crossref
  补齐；Crossref 为可选项，失败时相应字段缺失并加注释行标记。
- OpenAlex works 无 `publisher` 字段：出版方信息取自
  `source.host_organization_name` 或 Crossref。
- 参考文献标题批量解析依赖 `openalex:` 过滤键；若该键不可用，退化为只返回
  原始 id。
- Zotero MCP 探测为 no-cors 探查，只能证明端口可达，不能证明 Zotero 服务
  本身健康。
