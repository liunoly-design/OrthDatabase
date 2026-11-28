# #13 脊柱国采历史回填验收

基线为 `72542c626015431f6dd9bb90cdbe006bf0eec558`，分支为 `codex/orth-issue-13-spine-backfill`。独立 PostgreSQL 监听 45690，客户 45691，治理 API 45692，运营 45693。 [工单 #13](https://github.com/liunoly-design/OrthDatabase/issues/13) · [官方原件台账](issue-13-sources.md)

| 已发布来源 | 记录 | 金额口径 |
| --- | ---: | --- |
| 国家正式表 F | 520 | 507 条竞价系统类别套价，另有 13 条按包装计价的骨水泥报价 |
| 北京组套 H/I | 1,470 | 735 个竞价组套，每个分别保存含与不含伴随服务的原列金额 |
| 北京部件 M | 7,302 | 当前中选的组套与部件原表组合，覆盖 5,978 个部件标识，含 22 条按包装计价的骨水泥记录 |
| 2026 接续专题 | 0 | 已登记产品信息维护、确认及公示三个已核实阶段 |

## 验收证据

- 首轮明细全部经过原件 SHA-256 和字段预检、运营身份审核及发布。客户 v1 API 分页回读 9,292 条，逐条核对轮次、金额、对象、单位、适用地区、服务费和执行日起。国家公布日和地方执行日分别记录。
- Chrome 158.0.8127.88 在 1440 px 和 390 px 复核并发布 5 个样本。公开 API 在发布前返回 404、发布后返回 200。留档原表下载仅对运营开放，样本哈希与官方原表一致。重跑审核环节可识别已发布样本。
- 两种宽度实测客户脊柱专题、轮次、组套与部件选项、原格定位、浏览器返回、接续公开边界和湖南旧分享 `aj_8ccf6bc8657afcaaa14a3a3e901056fc` 的 5,896 元及 G5。桌面实际打开天津公告并定位 3972，390 px 实际下载北京部件附件并核对 SHA-256。
- 两种宽度以本地客户身份登录、收藏北京原政策、退出及回看，匿名反馈在运营后台可读。公开读取、运营权限和数据库写入角色的互相隔离通过。浏览器无页面脚本、CSP 或整页横向溢出问题。
- Ant Design 6.7.2 价格详情、政策库及反馈沿用现有 JieLabVI 组件和字标。运营原表复核沿用现有工作台。类型检查、治理 API、运营、Worker、应用和目录 Worker 五入口构建通过。使用真实湖北供应清单、深圳工作簿及药监历史样本执行 127 项回归，0 失败，0 跳过。

| 本机入口 | 核查内容 |
| --- | --- |
| [脊柱采购历史](http://127.0.0.1:45691/procurement?category=%E9%AA%A8%E7%A7%91%E8%84%8A%E6%9F%B1) | 首轮正式结果、拟中选、地方执行、原轮次续签和接续过程 |
| [北京组套](http://127.0.0.1:45691/catalog/quotes?round_id=GH-HD2022-1&object=system&q=GH0501000001) · [北京部件](http://127.0.0.1:45691/catalog/quotes?round_id=GH-HD2022-1&object=component&q=GH0501000001) | 组套 4,538 / 4,458 元，与部件 674 元/个分列 |
| [国家正式价和原表](http://127.0.0.1:45691/catalog/quotes/aj_f35bdc384ca67f65b95f0f175aa88490) · [北京部件价和原表](http://127.0.0.1:45691/catalog/quotes/aj_8b52910bacfcf507c375d519acc26454) | 分别定位 F2、M2，带官方链接和 SHA-256 |
| [运营部件复核](http://127.0.0.1:45693/ops/candidates/aj_8b52910bacfcf507c375d519acc26454) · [运营政策采集](http://127.0.0.1:45693/ops/policies) | 下载归档工作簿，核对中选状态、审核、发布版本，以及 5 份官方政策 |
| [接续专题](http://127.0.0.1:45691/catalog/quotes?round_id=national-spine-lens-sports-renewal-2026) | 显示官方进度和未发布价格状态 |

## 自审与待核范围

- **规范**。发布复用 Worker、运营复核和客户只读投影。组套 H/I 用分别的价格单元格确定来源标识，重复导入按同一价格候选处理。北京部件按系统与部件组合标识，公开详情保留两级对象而没有生成品规价格。各项改动与旧记录和旧版迁移合同的回归均通过。
- **规格**。范围覆盖国家首轮正式类别附件和北京两份正式价格附件，西藏及北京转列仅作为执行政策证据。原件更新、无价、非中选、续签和接续公示均保留相应阶段。全国逐省的独立部件附件、吉林登录后的逐项变更、2026 接续正式结果以及每家机构历史实际成交仍待核。

## 本机复跑

```sh
npm ci
npm run build:catalog-web
npm run build:operations-web
scripts/acceptance/issue13-local.sh seed
scripts/acceptance/issue13-local.sh serve

# 另一个终端
source scripts/acceptance/issue13-env.sh
npm install --prefix .orth-data/browser --no-save --no-package-lock playwright
node scripts/acceptance/issue13-sources.mjs --fetch
python3 scripts/acceptance/issue13-prepare.py
node scripts/acceptance/issue13-prices.mjs preflight
node scripts/acceptance/issue13-prices.mjs stage
node scripts/acceptance/issue13-browser.mjs review
node scripts/acceptance/issue13-prices.mjs publish
node scripts/acceptance/issue13-prices.mjs verify
node scripts/acceptance/issue13-policies.mjs
node scripts/acceptance/issue13-browser.mjs verify
npm run typecheck
for entry in governance operations worker application catalog-worker; do npm run "build:$entry"; done
ORTH_TEST_SUPPLY_WORKBOOK=/absolute/path/to/hubei-20241115.xlsx \
ORTH_TEST_SHENZHEN_WORKBOOK=/absolute/path/to/shenzhen.xlsx \
ORTH_TEST_NMPA_HISTORY_DIR=/absolute/path/to/legacy-nmpa \
node --test --test-concurrency=3 test/*.test.ts
```

原件缓存已就绪时，原件台账脚本可省略 `--fetch`。复跑依赖本机 Chrome 与 macOS 的 `textutil`。准备附件差异脚本使用 Python 的 `openpyxl`。浏览器、对象对账、原件校验及回归证据位于 `.orth-data/evidence/`，包括 `screens/`、`browser-review.json`、`browser-verify.json`、`public-price-reconciliation.json`、`source-ledger.json`、`intake.json` 和构建测试日志。
