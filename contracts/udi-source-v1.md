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
