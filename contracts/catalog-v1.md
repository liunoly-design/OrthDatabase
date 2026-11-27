# 人工关节供应目录发布与查询契约 v1

采集治理系统复核官方资料后发布目录事实。数据应用系统通过授权视图读取正式数据。既有[价格发布](price-v1.md)、[品规追溯](specification-v1.md)和[地区执行价](procurement-v1.md)的契约继续适用。目录查询由后续票实现。本页固定接口和对应样例。

## 身份、状态与证据

- 系统、部件和规格型号各有来源命名空间与原值组成的 `key`。查询时类型、命名空间和原值共同确定对象，原值按文本保存。样例沿用现有部件命名空间 `gh-hd2024-1`。规格型号编号、部件编号、系统编码、医保码和 UDI-DI 各自保留来源语义。
- 目录发布时保留采购轮次、清单来源地区和文件版本，组成关系沿用所属系统的来源范围。每个系统、部件、品规和组成关系带各自的原件 URL、公告 URL、文件 SHA-256、工作表、行号和相关单元格。价格详情沿用对应价格契约的证据与适用范围。湖南执行价、国家结果和湖北清单分别保留自身出处。
- `status.kind` 可为 `awarded`、`not_awarded`、`not_bid`、`outside_scope`、`revoked` 或 `unknown`。分别对应中选、未中选、未投标、非招标范围、取消资格、待确认状态。`source_text` 保留所用官方行的原文。部件各自的状态与系统状态分别读取。`accessory` 是组成属性，原件未说明时为 `null`。
- 目录关联和价格引用须经复核才对外可读。治理投影的 `price_links` 记录原报价编码和支持关联的供应清单行，公开响应保留报价编码。产品详情的系统关联带支持该关联的组成记录；品规经部件关联时，可沿品规的部件引用和组成记录逐级核对。空列表表示当前范围内无可返回的已发布关系。独立部件或品规报价仍按其价格编码查询。没有独立价证据的部件显示「单价未披露」，有独立金额但缺单位或日期则逐项标明。
- 治理端按 `CatalogReconciliationRow` 核对每行的原件位置、可识别的目录标识、处理状态及原因。待审及异常信息留在治理区。正式区的发布结果由 `CatalogPublishedData` 表示。

## 查询接口

接口均使用正式数据并返回 `contract_version: 1`。列表通过 `after` 游标续页，保持原有参数、按稳定的对象类型及来源标识排序，每页至多 30 项。有效条件无匹配时返回空列表。无效参数返回 `400`，详情标识未发布或不存在时返回 `404`。

| 路径 | 输入及输出 |
|---|---|
| `GET /api/v1/catalog/systems` | `q` 按系统名称或系统编码查，`namespace` 和 `status` 可选精确筛选，`after` 续页。返回 `CatalogList<CatalogSystemSummary>`。 |
| `GET /api/v1/catalog/systems/{namespace}/{value}` | 返回 `CatalogSystemResponse`。组成保留官方部件顺序，可从部件的 `key` 转到产品详情。 |
| `GET /api/v1/catalog/prices/{price_id}/systems` | 按原编码从已发布的 `price_links` 反查明确核验过关联的系统，`after` 续页，返回 `CatalogList<CatalogSystemSummary>`。价格和组成各用自己的证据，单独的组成关系不产生价格关联。已发布价格可以返回空列表。 |
| `GET /api/v1/catalog/products` | `q` 用产品名称搜索，也可用部件编号、规格型号编号或已核验的注册证精确查询。27 位医保码和 UDI-DI 按品规已核验标识查询。可按 `kind` 或 `namespace` 筛选，`after` 续页。返回 `CatalogList<CatalogProductSearchHit>`，`matches` 标记名称、目录编号或已核验的标识命中，无 `q` 时为空。 |
| `GET /api/v1/catalog/products/{kind}/{namespace}/{value}` | 返回 `CatalogProductResponse`，含命中的部件或品规、已核验系统关系、该计价对象的直接报价。规格对应的部件报价列入 `component_prices`，便于标明其计价粒度。 |
| `GET /api/v1/catalog/products/component/{namespace}/{value}/specifications` | 按部件编码分页返回已核验的品规，`after` 续页，返回 `CatalogList<CatalogSpecification>`。已发布部件可以返回空列表。 |

列表名称匹配按字面子串，编码匹配按完整原值。`kind` 取 `component` 或 `product_spec`。路径参数由调用端 URL 编码。目录价格沿用既有价格类型和业务字段，并支持原件未披露品规计价单位时返回 `null`。既有价格详情和分享仍用各自的入口。天津的类别价保留同一个 `aj_` 编码，部件价沿用 `cp_` 编码。

## 共享样例与验证

[共享发布样例](../samples/joint-catalog-v1.json)提供 `CatalogPublishedData` 的可移植截面，供治理端核对实际发布结果、应用端各自验证查询。它包含天津正天 8 个具体系统及组成、一个未中选系统、股骨柄部件和对应 GB-6 品规、两条国采类别价、两条部件价和旧湖南分享。未匹配类别价选用国家结果 `G24`。原件全量对账使用湖北 `20241115` 版和国采结果原页。

执行 `node --test test/catalog-contract.test.ts` 验证共享样例与已知官方事实，`npm run typecheck` 检查类型。查询实现各自使用该样例跑自己的 HTTP 测试，整合时再用运营复核发布生成的正式数据和旧分享跑联合验收。 [官方供应清单公告](https://hbyxjzcg.cn/work/show25003.html) · [天津国采结果](https://hc.tjmpc.cn:10128/public/show14438.html)
