# #14 创伤联盟历史验收

基线 `7254da9a9ab37522e24d1956b337f19c1feef943`。分支 `codex/orth-issue-14-trauma-backfill`，独立 PostgreSQL 为 45700。发布适用本机预览。 [工单 #14](https://github.com/liunoly-design/OrthDatabase/issues/14) · [官方原件台账及空值](issue-14-sources.md)

| 本机入口 | 核查内容 |
| --- | --- |
| [客户创伤专题](http://127.0.0.1:45701/procurement?category=%E9%AA%A8%E7%A7%91%E5%88%9B%E4%BC%A4) | 两个独立首轮、共同接续正式文件、2026 年历史填报及需求填报 |
| [同品规两地执行价](http://127.0.0.1:45701/catalog/quotes?round_id=trauma-henan-alliance-2021&q=185294) | 两条 8.81 元/个结果，各有日期和原表 M1958 |
| [青海部件及服务费](http://127.0.0.1:45701/catalog/quotes/aj_92b01281d91c646410834b9b924e771e) | 青海 902 元/个，另列原表 120 元服务费及 1,022 元中选价 |
| [运营候选及原件](http://127.0.0.1:45703/ops/candidates/aj_92b01281d91c646410834b9b924e771e) · [发布版本](http://127.0.0.1:45703/ops/prices/aj_92b01281d91c646410834b9b924e771e/origin) | 标记 Y2158、核对产品表原坐标、下载原件、复核及发布人 |
| [运营政策采集](http://127.0.0.1:45703/ops/policies) · [客户政策库](http://127.0.0.1:45701/policies) | 8 份官方政策原件及发布版本 |

运营预览经 Basic 认证，本机账号名和口令在 [issue14-env.sh](../scripts/acceptance/issue14-env.sh)。

## 走查与自审

- **规格**。湖北 PDF 首页验证两个原联盟和 `LH-HD2023-12`。原联盟各有独立公告、地方执行和价格覆盖。2026 年北京、四川和内蒙古仅为填报进度。部件价导入 377 条，全部经运营复核发布。对价格、日期、地区、单位和费用口径逐条分页回读。两地同品规链接依赖同轮次和原表完整标识。重复导入 377 条，正式区条数和首版保留。跨轮次同一品规、2022 京津冀逐规格价格及湖南等地 2024 逐规部件价留下空值。
- **规范**。复用采集任务、候选、引用原件与发布视图。原 XLSX 整文件校验；大原件按有限坐标读取，所有金额来自表内值。应用只读业务投影和治理端隔离。客户公开价在审核发布前返回 404，发布后返回 200。留档原件下载需要运营身份。五入口构建、类型检查、逐项测试和全量回归通过。
- **浏览器**。Chrome 158 在 1440px、390px 验证候选原表、工作台确认复核和发布、发布版本、专题导航、按地区和编码检索同一品规、费用分列、点击官方 XLSX 并独立按 SHA-256 回读。旧湖南关节分享 5,896 元与 G5，北京脊柱部件 674 元/个与 M2 都可查询。
- **本机日志**。`.orth-data/evidence/` 中保留 `stage.log`、`replay.log`、`trauma-intake.json`、`trauma-public-reconciliation.json`、`trauma-policies.json`、`trauma-browser-review.json`、`trauma-browser-verify.json`、`screens/` 和构建回归日志。首轮工作簿和青海 185 MB 原件可用运营留档链接回读。

## 复跑

```sh
npm ci
npm run build:catalog-web
npm run build:operations-web
scripts/acceptance/issue14-local.sh seed
scripts/acceptance/issue14-local.sh serve

# 另一个终端
source scripts/acceptance/issue14-env.sh
npm install --prefix .orth-data/browser --no-save --no-package-lock playwright
node scripts/acceptance/issue14-policies.mjs fetch
node scripts/acceptance/issue14-prices.mjs preflight
node scripts/acceptance/issue14-prices.mjs stage
node scripts/acceptance/issue14-browser.mjs review
node scripts/acceptance/issue14-prices.mjs publish
node scripts/acceptance/issue14-prices.mjs seed-regressions
node scripts/acceptance/issue14-prices.mjs verify
node scripts/acceptance/issue14-policies.mjs publish
node scripts/acceptance/issue14-browser.mjs verify

npm run typecheck
for entry in governance operations worker application catalog-worker; do npm run "build:$entry"; done
ORTH_TEST_SUPPLY_WORKBOOK=/absolute/path/to/hubei-20241115.xlsx \
ORTH_TEST_SHENZHEN_WORKBOOK=/absolute/path/to/shenzhen.xlsx \
ORTH_TEST_NMPA_HISTORY_DIR=/absolute/path/to/legacy-nmpa \
node --test --test-concurrency=3 test/*.test.ts
```

原件准备使用 Python 3 标准库。桌面和手机预览测试使用本机 Chrome。首次浏览器操作应在批量发布前，以验证可见性切换。已有候选可直接复核原件及版本。
