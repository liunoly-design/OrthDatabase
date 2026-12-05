# 国家 UDI 原始数据源契约 v1

T1 的样例作用域使用从官方全量包和晚间日包选出的少量记录。官方 ZIP 原件、既有详情预检和品规价格契约继续作为证据。发布作用域显式为 `sample`，供 T2、T3、T4 共用。

## 原件与批次

- 运营上传 ZIP 至既有 `PUT /api/governance/v1/udi/originals/{sha256}`，再提交 `POST /api/governance/v1/udi/preflight`。清单保留外层官方附件地址、MD5、SHA-256、选定 XML 成员和 device 序号。日包嵌在周包时，清单增加 `nestedArchive` 和 `nestedSha256`，服务端逐层验证；读回位置包含日包路径。
- 预检沿用现有 UDI 映射。记录的源内身份是 `deviceRecordKey`，包装 DI 保留父子结构。原始源字段和原件在治理权限下回查。公开响应只返回明确允许的字段。药监 XML 内报告的完整 27 位码单列，保留其来源语义。
- 将 `scope`、`batch_id` 和 `base_release_id` 提交至 `POST /api/governance/v1/udi/source-releases/preview` 得到对账，初次基线使用显式空值。回执报告作用域、映射版本、逐行定位、分类数和记录结果。分类是新增、变更、重复、旧版、冲突、解析失败。样例计数表示选中范围。
- 运营从同一回执核对后提交 `POST /api/governance/v1/udi/source-releases`，请求另带 `evidence_checked: true` 及审核备注 `note`。发布角色执行。同一作用域仅在基线相符时推进。解析异常和同版本内容冲突阻塞发布。相同当前发布可安全重试。

## 查询与关联交接

- `GET /api/v1/catalog/udi/lookup?scope=sample&di={DI}` 返回当前来源版本、精确命中类型、业务字段及官方出处。命中类型区分器械主 DI 和包装 DI，状态区分单条、多条和无结果。既有按 DI 核验过的品规、价格路径各自保有原契约。
- 对账的 `review_associations` 表示这次源内更新改变了关系依赖的证据。DI、码制、证号、注册人、规格、医保码、包装及退市证据会触发标记，只有原文版本信息改变时维持原关系判断。T4 在来源版本切换的同一事务中应用受影响状态，并用当前来源版本约束公开联查。T2 与 T4 以来源版本、原记录键、实际变动和作用域为交接，回退时采用可核验的目标来源版本关系。
- [共享样例](../samples/udi-source-v1.json) 使用 5 条实际全量记录和 3 条实际晚间日包记录。预期晚间对账包含 1 条重复、2 条变更，保留带前导零的基础 DI、真实两级包装、GB-6 的待核医保码与价格证据。样例里医保码来自湖北供应表，湖北 `AA9734` 为 2,600 元部件价。完整批次对账、生产范围发布与回退、两端页面、关联实施属于后续各票。

## 复验

用开发或测试数据库及已归档的两个官方 ZIP。测试经真实治理 API 验证来源回执和发布角色，经应用 API 验证发布前后可见性、两级包装、日包更新和原件回查。

```sh
ORTH_TEST_UDI_ARCHIVES=/absolute/path/to/archives \
TEST_DATABASE_URL=postgresql://localhost/postgres \
node --test test/udi-source.test.ts
```

## 完整批次

应用端使用同一个查找入口，查询参数为 `scope=production`。样例入口继续使用 `scope=sample`。治理接口沿用前缀 `/api/governance/v1/udi/source-releases`。完整批次的对账回执返回统计、日期区间、阻断项和 SHA-256。逐条结果按分片和记录序号分页。

### 导入原件

在已执行迁移的库中使用 `ORTH_WORKER_DATABASE_URL`，并为 Worker 和治理服务配置同一个 `ORTH_DATA_DIR`。

```sh
npm run start:udi-source-worker -- /absolute/path/manifest.json /absolute/path/archives 采集操作人
```

清单字段为 `kind`（`full` 或 `day`）、`date`、`file`、官方直链 `original_url`、外包 `sha256` 和公告 `md5`。从周包或月包取日包时，另填 `nested_archive` 和 `nested_sha256`。在全量清单中填写公告标注数 `advertised_count`，回执会单列它与 XML 标头数并核对一致性。省略公告标注数时，回执标明计数取自 XML 标头。可从 [共享样例](../samples/udi-source-v1.json) 取两个实际附件的地址和摘要。全量使用 `UDID_FULL_RELEASE_20261101.zip`，标注数为 6,400,134。日包使用周包 `UDID_WEEKLY_UPDATE_20261026_20261101.zip` 中的 `UDID_DAY_UPDATE_20261101.zip`，两个清单的日期均为 `2026-11-01`。

原件按外包 SHA-256 保存。日包按日期与日包本身的 SHA-256 归并，保留每个入口的附件地址、摘要、嵌套路径和采集人。同日不同内容、分片间断和计数差异出现在对账阻断项中。全量标注数可按产品标识首次发布日期 `cpbsfbrq` 复算。首次发布日期早于截点的 6,400,134 条与标注数一致，截点当天的 2,234 条使原包合计达到 6,402,368 条。原件中的 XML 禁用字符在解析副本中以 `U+FFFD` 表示，记录位置和各字符的替换次数可查。

### 对账与版本切换

| 方法和相对路径 | 参数或用途 |
| --- | --- |
| `GET /batches`、`GET /batches/{batch_id}` | 查看导入批次、原件入口、分片标头及实数 |
| `GET /batches/{batch_id}/origins/{origin_id}/archive` | 下载指定入口的字节保留 ZIP |
| `POST /preview` | 提交 `scope: "production"`、`batch_id`、`base_release_id`，首个全量的基线显式填 `null` |
| `GET /batches/{batch_id}/rows` | 以 `base_release_id` 指定日包的对账基线，按 `outcome` 筛选，`after` 接收上一页的 `next` |
| `GET /batches/{batch_id}/rows/{part}/{ordinal}` | 查看原字段、映射异常、字符修复与原件位置 |
| `POST /` | 授权发布。沿用预览参数，并提供 `evidence_checked: true` 和非空 `note` |
| `POST /rollback` | 授权回退。提供作用域、`current_release_id`、`target_release_id`、`evidence_checked: true` 和非空 `note` |
| `GET /head`、`GET /versions/{release_id}`、`GET /history` | 查看当前版本、指定版本回执和操作审计 |

仅完整全量的现存映射异常可按回执确认。查阅 `outcome=failed` 的原件位置后，用 `failed_count_checked` 提交准确异常条数并填写审核原因。异常行随原件保留供治理回查，公开查询使用成功映射的行。审计记录确认条数。日包中的映射失败、缺包、分片缺失、同版本冲突和无法解释的数差均阻断发布。全量发布后始于同日晚间日包，再按自然日推进。回退目标为当前版本的直接前序。回退后按之前的审批参数再次发布该批次，会重用已验收版本和增量，并追加重发审计。

生产来源切换调用 `orth_catalog.apply_udi_source_association_transition(jsonb)`。交接结构见契约的 `UdiProductionAssociationTransition`。消息含切换动作、前后版本、原记录键、证据变化标志和前后记录位置。回退交换记录位置，后退到没有该条记录的版本时触发复核标志。首次全量的交接含目标版本和空的变更数组。来源指针、交接消费和审计在同一数据库事务提交。本票用数据库夹具验证消费失败时整次切换回滚，正式关联消费由合流票接入。

## 统一应用入口

Web `/catalog/udi` 与小程序「查国家 UDI」使用 `GET /api/v1/catalog/udi/lookup?di={DI}`。主 DI 与上级包装 DI 按原始文本精确匹配。一次请求读取同一快照的来源版本、官方档案、关联状态和部件报价。包装命中显示所属器械与直接包含关系。价格联查使用已核验的最小销售单元。退市器械保留精确回查，游客继续使用档案额度。同一器械的主 DI、包装 DI 与旧档案标识共用额度。

默认范围 `effective` 在整包来源首次发布前读取既有已核验档案。首个整包发布后，该来源版本统一供精确 DI、目录档案和 27 位证据联查读取。048 的采集批次、复核历史和独立医保观察可继续回查。整包来源生效后，完整 ZIP 的版本推进使用整包发布入口。独立公开详情仍可供跨库关联复核。显式 `scope=sample` 和 `scope=production` 分别支持共享样例验收和整包验收。

部件金额、计价对象、单位、适用期沿用品规和价格原证据。GB-6 的药监记录、湖北 27 位码和 AA9734 部件报价各保有来源。价码与公开详情链接可独立访问。新来源版本改变关联依据时，旧关联暂停用于联查。回退沿用目标版本已发布且仍有效的审批记录。
