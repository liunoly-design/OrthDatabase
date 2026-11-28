# #15 运动医学历史验收

基线 `92ab0a44697300e47955bd549e56b79854aa25ec`。工作树 `/Users/mac/Documents/OrthDatabase-issue-15`，分支 `codex/orth-issue-15-sports-backfill`，本机 PostgreSQL 为 45710。 [工单 #15](https://github.com/liunoly-design/OrthDatabase/issues/15) · [原件台账及覆盖边界](issue-15-sources.md)

| 入口 | 可复核内容 |
| --- | --- |
| [运动医学采购历史](http://127.0.0.1:45711/procurement?category=%E8%BF%90%E5%8A%A8%E5%8C%BB%E5%AD%A6) | GH-HD2023-1 全名、首轮拟中选与签约、地方执行、原轮次增补及 2026 接续进度 |
| [同品种多配置](http://127.0.0.1:45711/catalog/quotes?round_id=GH-HD2023-1&sports_basis=national_supply&q=%E4%B8%8A%E6%B5%B7%E9%AA%81%E5%8D%9A%E7%A7%91%E6%8A%80%E5%8F%91%E5%B1%95%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8) | 上海骁博异种骨，217 元/1 cm³ 与 260 元/1.2 cm³ |
| [江苏增补型号](http://127.0.0.1:45711/catalog/quotes/aj_77cc62301f49797435278240167cb52a) | 型号 800108000、1,496 元、官方 PDF 第 2 页 H9 |
| [运营原表复核](http://127.0.0.1:45713/ops/candidates/aj_069b14d4bf426e56f4e06bb39c2740c6) · [发布版本](http://127.0.0.1:45713/ops/prices/aj_069b14d4bf426e56f4e06bb39c2740c6/origin) | 深圳 N4、原件 SHA-256、已核规格和发布版本 |
| [运营政策](http://127.0.0.1:45713/ops/policies) · [客户政策库](http://127.0.0.1:45711/policies) | 18 份已发布政策、官方原件、登录收藏 |

本机运营身份见 [issue15-env.sh](../scripts/acceptance/issue15-env.sh)。独立治理 API 为 45712。

## 可回查证据

- 预检覆盖五份价格原件及四份交叉复核附件。6,901 条价格由联采办正式结果 390 条、供应清单 1,062 条、两个地方各 2,720 条和江苏增补 9 条组成。公开 API 逐条翻 231 页，核对已发布金额、单位、地区、日期、分组、价格来源和包装字段。
- Chromium 158.0.8127.88 在 1440px 与 390px 核对四条运营样本，从候选、复核但仍未公开到发布后可见。客户侧实测同一品种多个体积、官方 DOCX/XLSX/PDF 点击和独立散列回读、登录收藏回访及反馈。界面使用仓库 Ant Design 6.7.2 和 JieLabVI 品牌。 [JieLabVI 3.0.0](https://github.com/liunoly-design/JieLabVI/tree/80b8c697dc222e0de09b91055b076944e602e73f)
- 类型检查和五个入口构建通过。使用既有湖北供应工作簿、深圳关节工作簿及早期药监历史原件跑完 132 项测试，0 失败、0 跳过。旧湖南原价、北京脊柱部件与创伤两地同品规执行价在独立预览回归。
- 暂停治理 API 时客户仍可读价格与政策。暂停客户应用时运营仍可读候选和政策。未登录访问治理候选及留档原件返回 401。
- 本机 `.orth-data/evidence/` 保存逐条对账、导入、发布、原件回读、完整回归 `complete-regression.log`、首次发布状态 `sports-browser-initial-publication.json` 和 `screens/`。扫描页图在同工作树的 `.orth-data/sources/jiangsu-1.png` 与 `.orth-data/sources/jiangsu-2.png`。

## 复跑

```sh
npm ci
npm run build:catalog-web
npm run build:operations-web
scripts/acceptance/issue15-local.sh seed
scripts/acceptance/issue15-local.sh serve
```

```sh
source scripts/acceptance/issue15-env.sh
npm install --prefix .orth-data/browser --no-save --no-package-lock playwright
node scripts/acceptance/issue15-prices.mjs fetch
node scripts/acceptance/issue15-policies.mjs fetch
node scripts/acceptance/issue15-prices.mjs preflight
node scripts/acceptance/issue15-prices.mjs stage
node scripts/acceptance/issue15-browser.mjs review
node scripts/acceptance/issue15-prices.mjs publish
node scripts/acceptance/issue15-prices.mjs verify
ORTH15_TRAUMA_ORIGINALS=/absolute/path/to/issue-14-originals node scripts/acceptance/issue15-prices.mjs seed-regressions
node scripts/acceptance/issue15-policies.mjs publish
node scripts/acceptance/issue15-browser.mjs verify
scripts/acceptance/issue15-boundaries.sh

npm run typecheck
for entry in governance operations worker application catalog-worker; do npm run "build:$entry"; done
ORTH_TEST_SUPPLY_WORKBOOK=/absolute/path/to/hubei-20241115.xlsx \
ORTH_TEST_SHENZHEN_WORKBOOK=/absolute/path/to/shenzhen-joint.xlsx \
ORTH_TEST_NMPA_HISTORY_DIR=/absolute/path/to/legacy-nmpa \
node --test --test-concurrency=3 test/*.test.ts
```

首次在批量发布之前运行浏览器 `review` 可观察 HTTP 状态切换。已发布后的复跑仍会核对原件与版本。运动医学供应表与历史回归用深圳关节供应表为不同的官方文件。
