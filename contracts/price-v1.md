# 价格发布契约 v1

采集治理系统复核后发布价格。数据应用系统使用应用运行角色读取 PostgreSQL 视图 `orth_catalog.price_v1`。免登录的 `GET /api/v1/prices/{price_id}` 返回业务投影。未导入、待复核、已复核未发布的编码均返回 `404` 和 `{"error":"price_not_found"}`。事务提交后才返回 `200`。导入器识别人工关节接续采购的产品系统中选价附件及具有相同列布局的已核地区或联盟类别结果。响应字段类型见 [price-v1.d.ts](price-v1.d.ts)。

## 标识与计价

| 字段 | 含义 |
| --- | --- |
| `price_id` | 一条明确价格事实的稳定编码，用于查询和分享。现有导入器按公告 URL、附件 URL、文件 SHA-256、表名及明细行号生成 `aj_` 编码。原封重导及重试发布复用原编码。同一来源位置或同一计价范围出现冲突时，采集任务留存原记录和本次观察的金额与来源坐标。 |
| `round_id` | 采购轮次标识。轮次未核实时为 `null`。样本使用官方采购文件编号 `GH-HD2024-1`。独立适用范围或生效时期的不同价格事实各有价格编码。 |
| `subject_kind`、`product_system`、`applicant` | 计价对象区分独立品规 `product_spec`、具体套件 `kit` 和套件类别 `kit_category`。样本按原表披露的产品系统类别和申报企业计价，类别与申报企业保留原文。 |
| `product_spec_id`、`kit_version_id` | 分别引用已核验的独立品规和具体套件版本。原表该行披露到企业和产品系统类别，两个引用均为 `null`。按具体品规或具体套件版本计价时，两个引用只填其一。 |
| `price_type`、`amount`、`currency`、`unit` | 样本为正式中选价。金额在 PostgreSQL 中以 `numeric(12,2)` 保存，在视图和 JSON 中以两位小数的十进制字符串传递。币种为 `CNY`，单位为 `元/套`。 |
| `pack_quantity`、`service_fee_basis` | 分别表示来源核实的包装内数量和伴随服务费口径。样本包装数量未核实，填 `null`。湖南执行通知明确含伴随服务费。 |

## 适用范围与证据

| 字段 | 含义 |
| --- | --- |
| `region`、`hospital_id` | 湖南省执行口径来自当地执行通知。`hospital_id: null` 表示这条记录没有单独指定某一家医院。具体机构范围和条件以通知正文为准。 |
| `effective_from`、`effective_to` | 价格适用日期以公元 0001 至 9999 年的 `YYYY-MM-DD` 传递。起日含、止日不含。日期未核实时为 `null`。样本于 `2024-10-15` 开始执行。通知描述三年采购周期和年度签约，价格记录的确切结束日留空。 |
| `source` | 公开字段为 `publisher`、`notice_title`、`notice_url`。运营原价回查保留原表、指纹、表名、行号和价格格。 |

`source.attachment_format: "html"` 表示官方公告内嵌的结果表。该格式的 `sha256` 校验原网页中结果表元素的原始 UTF-8 字节。`sheet_name` 为网页附件表名，`row_number` 从表头所在的第 1 行计算，`price_cell` 以列字母和行号定位。既有工作簿继续省略该字段。`source.local_award_reference` 可指向地方附件的中选资格行，包含 PDF 页码、附件序号、对应企业和产品系统类别及附件 SHA-256。地方执行和国家金额出处也可通过 [政策与执行价查询契约](procurement-v1.md) 联查。

`source.attachment_format: "xlsx"` 在首轮回填中表示已核验的河北官方供货工作簿。校验整份 XLSX 的原始字节。Worker 从「人工关节」工作表 B、C、D、E、F、G 列读取系统编码、系统类型、类别、产品名称、申报企业和金额。发布快照的 `subject_kind` 为 `kit`，`kit_version_id` 为该版官方清单的系统编码，轮次为 `GH-HD2021-1`。原始证据记录 `source.system_award`。金额位置沿用 `price_cell`，查价关键词 `q` 可精确匹配系统编码。发布追加证据时保持具体系统和轮次一致。 [导入清单](../samples/hebei-joint-first-system.json)

价格详情档案的公开证据显示官方附件和原始位置。记录有多个发布版本时，可以回看各版已公开的价格、附件位置和发布时间。运营复核记录、原字段和治理理由仍在运营权限内。

创伤正式部件价在 `source.trauma_award` 保存原表部件编码、医保品规编码（如有）、注册证、规格、型号、材质、生产企业及列明的其他费用。首轮可单独采购螺钉引用 M 列金额。青海共同接续部件价引用规格型号表 Y 列，与 X 列中选价和 Z 列伴随服务金额分别保留。未单列的服务金额、未披露的包装数量为 `null`。两个地方档案在同轮次、相同原表标识和全部品规字段吻合时关联执行记录。 [创伤官方原件台账](../docs/issue-14-sources.md)

## 状态与版本

- `record_status: "published"` 表示已复核并在正式区发布。治理区记录「待复核」「已复核」状态，发布后运营端显示「已发布」。业务日期由 `effective_from` 和 `effective_to` 表达。
- `contract_version: 1` 标识响应契约版本，与数据库视图及 API 的 `v1` 对应。每条价格事实的 `record_version` 从 1 起算。`published_at` 是系统首次发布时间，以带毫秒的 UTC ISO 8601 字符串传递。迁移和重复发布保留首次发布时间。
- `supersedes_price_id: null` 表示样本无前序价格。官方调价或实质更正应产生新价格编码，并指向上一条价格。同一价格事实增加已核验的证据时沿用价格编码，通过记录版本区分。平台误录纠错也沿用该价格编码，并在版本历史保留旧的误录快照。官方更正后的新价格仍从版本 1 开始，原编码可查。

## 运营原价与版本回查

运营通过 Basic 认证访问 `GET /api/governance/v1/prices/{price_id}/origin` 或在 `/ops` 粘贴价格 ID。接口按原 ID 返回获准查阅的 `history`、候选和下载入口。部件及品规返回原报价、原件定位和已留档原件。尚未发布的 ID 返回 `404`。

| 字段 | 含义 |
| --- | --- |
| `contract_version`、`price_id` | 契约版本 1 及这条价格的稳定编码。 |
| `superseded_by_price_id` | 有正式更正时指向后继价格。其他情况下为 `null`。 |
| `current_governance` | 当前有效的已发布治理证据，按版本由近到远排列。平台纠错提交替换包时，用该包和其后的追加证据构成当前证据。 |
| `revisions` | 版本降序。每项有 `record_version`、操作 `operation`、变更理由 `reason`、本次证据来源 `source`、当时的公开价格快照 `price` 和本次发布时间 `published_at`。 |
| `revisions[].governance` | 可空。含类别组成 `category_composition`、补充清单中选定的同类别中选系统示例 `related_system`、逐项标识关联 `identifier_links` 及待查说明 `unresolved`。组成和标识都带证据定位。附件可按 SHA-256 和表、行、单元格核对，政策文件可按章节或 PDF 文件页码核对。 |

- `initial` 首次正式发布。旧版本迁移时保留原快照和首次发布时间，已有记录也能读取原价格证据。
- `additional_evidence` 在同一价格事实下新增证据。该版本的 `source` 是本次提交的证据来源。价格快照的主 `source` 仍指向原价出处。
- `official_correction` 根据有出处的正式变更发布新编码，价格快照的 `supersedes_price_id` 记录原编码。
- `platform_correction` 在同一价格编码下更新当前快照。更正之前的快照用于解释误录历史，当前价格以详情接口为准。

变更提交时须指明目标版本并经运营复核。发现目标版本已变化、目标已有正式后继或证据与操作条件冲突时返回 `409`。采集失败及运营身份只在治理端查询。

## 公开搜索

免登录的 `GET /api/v1/prices` 读取正式区视图 `orth_catalog.price_search_v1`。可选参数 `q` 在产品名称、检索别名或申报企业名称中匹配字面子串，去掉首尾空白并忽略英文大小写，也可以精确匹配价格编码。人工关节接续的四个产品系统类别有按官方名称和材料组合整理的检索别名，例如「合金对聚乙烯髋关节」。详情继续使用 `GET /api/v1/prices/{price_id}`。

| 参数 | 匹配规则 |
| --- | --- |
| `round_id`、`published_group`、`price_type`、`unit` | 精确匹配采购轮次、已公布分组、价格类型和计价单位。湖南和运动医学联采办样本的分组取自原表「竞价单元」列。 |
| `sports_basis` | 运动医学价格来源，精确匹配 `national_category`、`national_supply`、`local_component` 或 `local_supplement`。 |
| `pack_quantity` | 精确匹配包装内数量，传正整数或 `unknown`（原记录为 `null`）。 |
| `product_spec_id`、`kit_version_id`、`region` | 通过详情继续按已核验的品规、套件版本或地区精确查询。 |
| `product_system` | 按名称精确查询同一产品系统类别的套价。 |
| `after` | 加载下一页时传入上次返回的 `next_cursor`，其余查询条件保持一致。 |

不同条件取交集。响应的 `prices` 按 `price_id` 升序返回至多 30 项，每项沿用详情字段并补充 `published_group`（未公布时为 `null`）和 `superseded_by_price_id`（无正式后继时为 `null`）。小程序详情请求可用 `?include_correction=1` 取得同一后继字段，旧分享仍打开原价格。默认详情保留原 ID 和价格业务字段。`filters` 给出全站已发布记录的五类标签值，即使当前条件命中为空也返回。包装内数量的 `null` 可选，未知的轮次和分组不生成标签。`next_cursor` 为 `null` 时已到末页。已知参数的格式无效时返回 `400` 和 `{"error":"invalid_price_search"}`。

## 客户目录四类价格

`GET /api/v1/catalog/quotes/{price_id}` 直接查询这条正式报价。可选的 `object_namespace`、`object_value` 将已核关联对象排在前面。国采、联盟、省级在同一计价对象分别计算。最新省级优先按核验执行日排序，缺少执行日时用已核公布日；并列有歧义时保留状态。最高按已收录的同对象、同范围、同原单位、同包装和同费用口径比较。未知单位或费用的报价可独立查询。当前及历史价格互链，旧 ID 保留旧金额。

联盟或省级类别工作簿的导入清单可附 `procurement_scope`，包括 `tier`、`round_id`、`coverage`、`announced_on`、`unit`、`basis_evidence`，以及 `category_anchor_id` 或 `category_system`。联盟还需 `alliance_name`。当前类别适配器只支持原单位已核为元/套的中选表。独立部件或品规的采购层级随其治理候选复核。来源原件仍按 SHA-256 留档并走原复核发布流程。

### 运动医学 GH-HD2023-1

价格详情保留四个价源。国家结果和供应配置使用各自原表的类别、申报企业、注册人、竞价单元和金额。地方部件价格与其已核范围及部件标识绑定。江苏原轮次增补保留型号、原件页、行与金额列。相同金额可对应不同型号或体积。原件只以「元」列示时，实物计价单位留待核验。计价体积分列，包装数量仅在证据明确为包装内数量时填报。地方供应关联规格可按原表医保品规编码、规格或型号查询，部件金额仍按原表归属。

## 共享回归样本

治理端使用原表与导入清单，应用端使用发布快照检查字段和值。`published_at` 在数据库发布时生成。 [原表](../samples/hunan-joint-results.xls) · [导入清单](../samples/hunan-joint-results.json) · [发布快照](../samples/hunan-joint-results.published.json)

样本来自湘医保函〔2024〕48 号附件 1 的 `Sheet1!G5`，为天津正天医疗器械有限公司的合金-聚乙烯类髋关节产品系统，金额 **5896.00 元/套**，价格编码 `aj_8ccf6bc8657afcaaa14a3a3e901056fc`。 [湖南省医保局执行通知](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html) · [官方原表](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/33458275/files/0ac80457057341528553dae98aee88b0.xls)

GH-HD2022-1 的 `subject_kind` 可为 `kit_category`、`kit` 或 `component`。历史价格复用 `product_system` 作为原表计价对象显示名，具体组套使用 `kit_version_id`。部件的原编号及所在组套由价格出处投影提供。骨水泥保留包装重量和元/包，其他组套或部件分别按元/套与元/个。发布类别或部件报价不生成独立品规价格。公告发布和价格执行日期各有自己的证据。
