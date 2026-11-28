# #12 人工关节国采历史回填验收

验收基线为 `ca9fc3e183c1823d1ea5dbb252b97e0da220426a`。工作树为 `/Users/mac/Documents/OrthDatabase-issue-12`，分支为 `codex/orth-issue-12-joint-backfill`。隔离 PostgreSQL 监听 45680，应用 Web 45681，治理 API 45682，运营 Web 45683。 [工单 #12](https://github.com/liunoly-design/OrthDatabase/issues/12) · [逐份原件清单](issue-12-sources.md)

## 公开查询

| 轮次与范围 | 正式附件有价行 | 已发布 | 待复核 | 公开计价对象 |
| --- | ---: | ---: | ---: | --- |
| GH-HD2021-1 河北 | 721 | 721 | 0 | 具体产品系统 |
| GH-HD2024-1 全国 | 167 | 164 | 3 | 产品系统类别 |
| GH-HD2024-1 湖南 | 167 | 164 | 3 | 产品系统类别 |
| GH-HD2024-1 福建 | 国家金额原表联证 1 条样例 | 1 | 0 | 产品系统类别 |

- **首轮**。国家正式名单 115 条，未列逐项金额。河北经官方执行通知、供应 XLSX、首轮采购文件和深圳 1.13 版目录交叉核对后，发布具体系统套价。样例 GH0101000001 为 5,081 元/套，含伴随服务费。河北执行起日为 2022-04-30，清单公开日为 2022-06-01，原价坐标为「人工关节」G3。 [首轮正式名单](https://hc.tjmpc.cn:10128/public/show14378.html) · [河北官方清单](https://ylbzj.hebei.gov.cn/content/2047)
- **期满接续**。全国样例为 5,896 元/套，金额定位到天津正式表 G2。国家公告公布日为 2024-05-24，具体执行日由各地决定。湖南原件同金额位于 Sheet1 G5，执行日起于 2024-10-15。福建资格 PDF 核出 164 行。预览的 1 条福建地方样例同时保留福建资格和国家表金额出处。 [国家接续公布](https://www.nhsa.gov.cn/art/2024/5/24/art_187_12786.html) · [湖南执行](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html) · [福建执行](https://ybj.fujian.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/t20240918_6523431.htm)
- **资格差异**。重庆执行附件的国家表原序号 23、62、166 标注取消中选资格。福建附件未列这三条。官方全国取消原文和湖南生效日待核。系统继续保存天津和湖南两个原表中的六个已导入位置，价格只在运营待复核队列可见。 [重庆执行及备注](https://ylbzj.cq.gov.cn/zwgk_535/gstz/202411/t20241125_13830709_wap.html)
- **版本和续签**。湖南旧分享 `aj_8ccf6bc8657afcaaa14a3a3e901056fc` 保留原金额、执行日、业务编码和系统首发时刻。追加湖北供应原件与采购规则后由版本 1 升至版本 2。访客可分别定位两版的 G5、首次发布及追加证据。湖南和深圳首轮第二采购年仍属 GH-HD2021-1，西藏接续第二年度仍属 GH-HD2024-1。

## 验收路径

| 入口 | 打开后可核对 |
| --- | --- |
| [客户首轮套价](http://127.0.0.1:45681/catalog/quotes?round_id=GH-HD2021-1&q=GH0101000001) | 按轮次、企业、系统类别或系统编码查。列表显示本轮已发布范围。进入样例可回查河北 XLSX、G3、执行日和公布日。 |
| [客户接续套价](http://127.0.0.1:45681/catalog/quotes?round_id=GH-HD2024-1) | 查看国家和地方已发布覆盖，翻页保留轮次。 |
| [首轮政策与执行](http://127.0.0.1:45681/procurement?round_id=GH-HD2021-1) · [接续政策与执行](http://127.0.0.1:45681/procurement?round_id=GH-HD2024-1) | 区分正式中选、地方执行和原轮次续签，打开相应官方附件。 |
| [客户政策库](http://127.0.0.1:45681/policies) · [运营政策采集](http://127.0.0.1:45683/ops/policies) | 两轮共 9 份公告和政策，核对正文归档、转换、复核以及附件。深圳 36,076,410 字节工作簿保留官方链接与本地核验原件。 |
| [湖南旧分享](http://127.0.0.1:45681/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc) · [发布版本](http://127.0.0.1:45681/catalog/quotes/aj_8ccf6bc8657afcaaa14a3a3e901056fc) | 回查 5,896 元/套、原附表及第 2 版追加依据。 |
| [运营河北原表与复核](http://127.0.0.1:45683/ops/candidates/aj_464c066c4ca8a3298b0a678333903131) · [运营价格队列](http://127.0.0.1:45683/ops) · [省级查证台账](http://127.0.0.1:45683/ops/survey/tasks) | 原表高亮 G3、完整 XLSX 下载、复核与发布、三条资格差异各自的原表位置。预览台账 272 个批次任务中实际登记 7 个查证，265 个仍为未核验。台账历史 ID `national-joint-2021` 对应该轮官方文号 GH-HD2021-1。 |

Chrome 158.0.8127.88 在 1440px 和 390px 实际通过运营 Web 复核、发布代表样本。待复核价格在客户 API 返回 404，发布后返回 200。浏览器实测两个轮次的查价、显示覆盖、翻页、官方附件链接及旧分享两版证据。检查页面横向尺寸、前端错误和 CSP，未发现问题。其余通过判定的原始行由验收脚本调用相同治理 API 逐条复核和发布。客户 API 分页回读 1,050 条，与各自原件逐条核对金额、轮次、地区、计价对象、单位和服务费口径。六个资格异常候选均可在运营端定位，并在客户 API 返回 404。

以实际湖北供应清单、深圳 UDI 样本和药监历史留档开启完整回归。类型检查、治理 API、运营 Web、Worker、应用、目录 Worker 五入口构建通过。回归 124 项通过，0 失败，0 跳过，含从已发布湖南旧价的 007 数据库升级并重复迁移。

## 复核结论

- **规范**。为首轮 XLSX 登记解析版本和 Skill 版本，固定已核原件指纹。补充证据发布现在校验相同具体系统及轮次。具体系统旧分享直接显示已核编码和价格出处，已对照目录关联能力处理导航。公开历史投影包含版本操作与可定位的正式附件证据。
- **规格**。现有套价入口支持首轮类别搜索，按实际发布记录展示轮次覆盖。湖南第 2 版列出新增采购文件和湖北供应清单。两轮的价格源和计价粒度均以原表为准。

未实测全国逐省覆盖、生产发布或真实定时任务，亦未实测微信真机。深圳部件及品规级计价、福建其余执行价、新疆和重庆独立发布仍有数据和口径边界，详见原件清单。

## 本机复跑和证据

从独立工作树运行。根据原件清单与验收脚本中的固定文件名和指纹准备 `.orth-data/originals/`。河北、湖南、国家接续表也有仓库内的原件或原始表元素留档。所有命令使用隔离库。

```sh
npm ci
scripts/acceptance/issue12-local.sh seed
scripts/acceptance/issue12-local.sh serve

# 另一个终端
source scripts/acceptance/issue12-env.sh
npm install --prefix .orth-data/browser --no-save --no-package-lock playwright
node scripts/acceptance/issue12-prices.mjs stage
node scripts/acceptance/issue12-browser.mjs review
node scripts/acceptance/issue12-prices.mjs publish
node scripts/acceptance/issue12-prices.mjs revise-hunan /absolute/path/to/hubei-20241115.xlsx
node scripts/acceptance/issue12-prices.mjs verify
node scripts/acceptance/issue12-policies.mjs
node scripts/acceptance/issue12-browser.mjs verify
npm run typecheck
for entry in governance operations worker application catalog-worker; do npm run "build:$entry"; done
ORTH_TEST_SUPPLY_WORKBOOK=/absolute/path/to/hubei-20241115.xlsx \
ORTH_TEST_SHENZHEN_WORKBOOK=/absolute/path/to/shenzhen.xlsx \
ORTH_TEST_NMPA_HISTORY_DIR=/absolute/path/to/legacy-nmpa \
node --test --test-concurrency=3 test/*.test.ts
```

`.orth-data/evidence/` 保存逐附件审计、采购原始行和候选对账、`public-price-reconciliation.json`、`hunan-legacy-version.json`、`policies.json`、`survey-coverage.json`、`browser.json`、`screens/`、类型检查及构建日志。浏览器的 review 步骤用于新导入的待复核样例，已发布库可直接运行 verify。
