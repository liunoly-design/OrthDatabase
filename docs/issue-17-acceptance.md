# #17 四专题本机 Web 和采集治理验收

Mac mini 独立工作树 `/Users/mac/Documents/OrthDatabase-issue-17`，分支 `codex/orth-issue-17-web-release-acceptance`，已验收累积基线 `5420c7622d9312f9a62b1ed847a6a8a3c3955b15`。本次构建和复验 Git SHA 为 `678ba65344d84f2a2492330c62cfbf935d7848c4`。四专题在同一版本、同一 `orth17` 正式留档回放库验收。PostgreSQL 18.7、Node 24.18.0、Chromium 158.0.8127.88、Ant Design 6.7.2，沿用 JieLabVI。 [原工单](https://github.com/liunoly-design/OrthDatabase/issues/17)

## 本机入口

| 入口 | 地址 |
| --- | --- |
| 客户集采专题 | [四专题覆盖](http://127.0.0.1:45721/topics) · [覆盖 API](http://127.0.0.1:45721/api/v1/procurement/topics) |
| 客户产品、政策和账号 | [耗材查询](http://127.0.0.1:45721/catalog/search) · [政策文件](http://127.0.0.1:45721/policies) · [用户中心](http://127.0.0.1:45721/account) |
| 湖南历史分享 | [旧价格入口](http://127.0.0.1:45721/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc) · [G5 和两个发布版本](http://127.0.0.1:45721/catalog/quotes/aj_8ccf6bc8657afcaaa14a3a3e901056fc) |
| 采集治理 | [运营工作台](http://127.0.0.1:45723/ops) · [信源巡查](http://127.0.0.1:45723/ops/monitor) · [覆盖台账](http://127.0.0.1:45723/ops/survey/tasks) · [反馈处理](http://127.0.0.1:45723/ops/feedback) · [治理 API](http://127.0.0.1:45722/api/governance/v1/) |
| 隔离数据库 | 回环 45720，`orth17`。运营身份在本机独立生成，凭据文件权限 0600。 |

从耗材查询的「集采专题」进入四专题。卡片从公开投影读取已发布历史价格的地区和计价对象，逐轮提供价格与政策入口。缺少正式价格的轮次显示空态。2026 年脊柱、运动医学共享接续可从两个专题追到公告，价格展示等待能按品类区分的正式结果。

## 同库实测

| 专题 | 已发布历史价 | 可查询政策 | 实际价格覆盖 |
| --- | ---: | ---: | --- |
| 人工关节 | 1,050 | 9 | 河北首轮 721 条具体系统套价。接续全国 164、湖南 164、福建 1 条系统类别套价。 |
| 脊柱 | 9,292 | 5 | 全国 507 条系统类别套价、13 条骨水泥包装价。北京 1,470 条组套双口径、7,280 条部件价、22 条骨水泥包装价。 |
| 创伤 | 377 | 8 | 河南联盟首轮河北、青海各 8 条部件价。共同接续青海 361 条部件价。 |
| 运动医学 | 6,901 | 18 | 全国 390 条申报类别价、1,062 条供应清单条目。深圳、青海各 2,720 条部件价。江苏 9 条增补型号价。 |
| 四专题去重 | **17,620** | **37** | 17,621 个公开价格版本，包含湖南 1 次证据追加。40 个政策输入中有 3 份接续公告共用发布版本。 |

政策共用版本对应天津联采办 14522、14566、14567。两个专题各自的 HTML 哈希不同，同一选择器抽取的 Markdown 逐字节一致。两类筛选都返回相同政策 ID 和版本 ID，运营可回读发布原件。湖北股骨柄 2,600 元是另外通过目录投影发布的部件报价，在厂家场景单列核验。 [逐价格、政策来源与版本台账](../.orth-data/evidence/release-ledger.json)

### 正式价格附件口径

| 原件和版本 | 原始范围 | 发布 | 重复、待复查与排除 |
| --- | ---: | ---: | --- |
| 关节首轮河北供应 XLSX，人工关节 G 列 | 721 有价行 | 721 | 0 重复、0 待核。国家首轮 115 项名单缺金额，仅作政策依据。 |
| 关节接续天津国家正式表 G 列 | 167 有价行 | 164 | 0 原表重复。序号 23、62、166 待核资格变更原文和起日。 |
| 关节接续湖南附件 1，Sheet1 G 列 | 188 数据行，167 有价 | 164 | 21 行仅留档，0 原表重复。同三项资格待核，运营可定位，客户 API 返回 404。 |
| 关节接续福建资格 PDF 与国家 G2 | 164 项资格，PDF 无金额 | 1 | 发布一个联证执行样例，其余 163 项待完成地方价格联证。 |
| 脊柱首轮国家正式表 F 列 | 520 | 520 | 拟中选表、北京转列、西藏转列各 520 个序号，经核对后作为对应政策证据，价格采用国家正式表。 |
| 脊柱北京中选组套 H、I 列 | 每列 757 个有效组套及 7,787 空行 | 735 + 735 | 每列 22 个骨水泥单元格与部件表 M 重叠，包装价只采用 M。H 含伴随服务费，I 不含。 |
| 脊柱北京中选部件 M 列 | 8,544 | 7,302 | 60 行非当前系统招标范围有金额、1,182 行无金额，均排除。911 个部件标识跨系统重复出现，保留正式组套与部件组合，涉及 5,978 个标识。 |
| 创伤首轮青海、承德 XLSX M 列 | 每份 21,065 | 8 + 8 | 每份 2,646 个其余螺钉待核，18,411 个系统金额排除。相同规格在两地保留各自原件和执行起日。 |
| 创伤共同接续青海附件 2，品规表 1–3 Y 列 | 2,230,062 | 361 | 核验范围内 0 重复、0 排除，区间之外 2,229,701 行尚未逐行判别。产品表 17,784 行及协议量 361 行单列。 |
| 运动医学国家正式结果 DOCX | 451 | 390 | 排除眼科 61 行，0 重复、0 待核。深圳、青海结果 DOCX 与国家表逐格一致，作为地方执行证据。 |
| 运动医学国家供应 DOCX | 1,162 | 1,062 | 排除眼科 96 行。1054／1055 和 1068／1069 四行身份和配置相同、金额不同，缺少可区分产品码，保留在预检台账。 |
| 运动医学深圳、青海供应 XLSX | 每份 2,856 | 2,720 + 2,720 | 每份排除眼科 136 行、0 原表重复。各自规格表 141 行缺唯一部件对应，协议量对账另有青海 38 行差异，均保留原位。 |
| 运动医学江苏增补扫描 PDF 与联采办 DOCX | 9 | 9 | 逐页人工核验与 DOCX 交叉复核，按型号金额发布。 |

重导 17,626 个价格输入，包括 6 个资格待核候选，复用原候选身份。重跑前后公开价格、价格沿革、政策版本和候选复核状态摘要完全一致。北京准备版对账实读 8,544 个最终组合中的 8,540 个匹配组合，20 个部件金额变动留作版本差异。限价、协议量、拟中选、眼科范围及其他逐项待核边界继续保留。 [重跑前摘要](../.orth-data/evidence/before-repeat.txt) · [重跑后摘要](../.orth-data/evidence/after-repeat.txt) · [北京新旧版比对](../.orth-data/evidence/13/prepare-comparison.json) · [关节原件](issue-12-sources.md) · [脊柱原件](issue-13-sources.md) · [创伤原件](issue-14-sources.md) · [运动医学原件](issue-15-sources.md)

## 客户场景

- **经销商。** 同轮 `185294` 通过地区筛选分别返回青海和河北各一条 8.81 元/个。原表 M1958、规格 φ4.5 和执行起日各自回查。湖南旧链接仍显示 5,896 元/套，原表 G5 和两个版本均可访问。 [青海比价](http://127.0.0.1:45721/catalog/quotes?round_id=trauma-henan-alliance-2021&q=185294&region=%E9%9D%92%E6%B5%B7%E7%9C%81) · [河北比价](http://127.0.0.1:45721/catalog/quotes?round_id=trauma-henan-alliance-2021&q=185294&region=%E6%B2%B3%E5%8C%97%E7%9C%81)
- **厂家。** 按注册证 `国械注准20173130995`、UDI-DI 和规格定位 GB-6 品规。两条公开 UDI 详情经运营复核关联到各自 125／154 mm，错选 125 mm 时禁止发布 154 mm 的关联。Web 和 API 核对厂家 REF、医保编码、证号、固定档案字段及具体系统和组成部件。湖南 5,896 元归系统类别。湖北 2,600 元归独立部件，原单位未披露，最高可比价格为空，原价链接定位系统表 AA9734。GB-6 品规独立集采报价为空。 [具体系统](http://127.0.0.1:45721/catalog/archive/system/gh-hd2024-1/GH0101003129) · [GB-6 125](http://127.0.0.1:45721/catalog/search?di=06921814258644) · [湖北官方原价](http://127.0.0.1:45721/catalog/quotes/cp_hb_gh_hd2024_1_9734)
- **医院。** 湖南 2024-10-14 查询为空，10-15 开始只显示湖南执行范围。福建于 2024-10-12 才出现福建联证价，湖北同轮保持空态。执行依据地区与价格地区一致。国家公告可回看，国采价未混入地方执行价。GB-6 的单院采购或执行记录保持空态。 [湖南执行价](http://127.0.0.1:45721/procurement?round_id=GH-HD2024-1&region=%E6%B9%96%E5%8D%97%E7%9C%81&date=2024-10-15) · [医院档案](http://127.0.0.1:45721/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=hospital)
- **医院金额反例。** XJTF(GK)2026ZF240 的 3,600 元摘要、3,585.80 元合计、525 元多型号原行各有自己的金额口径。仅凭多型号同一行或合计无法核出单一型号单价。该公告仅作判定规则反例，未采集或收录。客户价格查询无记录，隔离回归验证型号不明确及跨医院记录不得进入公开档案。 [公告](https://www.ccgp.gov.cn/cggg/dfgg/zbgg/202610/t20261031_27598311.htm) · [产品资料测试](../test/product-materials.test.ts)

访客查价并开启旧分享，登录后收藏政策，从用户中心回访并退出。退出后收藏 API 返回 401。政策答复打开原发布版的段落锚点。访客提交反馈，运营查看原价并登记已处理，留下处理状态和审计历史。最终复跑按相同视口回访已有回执及记录，保留反馈限流行为。 [双视口场景断言](../.orth-data/evidence/browser.json)

## 治理、故障与部署边界

- **站点层。** 运营入口手工提交湖南原件巡查。独立 Worker 两次读取既有留档公告及 XLS，第二次复用巡查版本。随后有意模拟附件不可用，运营可回查失败阶段、原因、留档公告与 SHA-256，客户侧湖南价格和版本保持一致。
- **批次层。** 34 个地区、8 个轮次共 272 项台账。实录 9 项已核、5 项有缺口、258 项未核。湖南可回到巡查版本，江苏可回到苏州市公开引用。广东当前只有深圳市子范围。吉林公开通知对应的逐项清单需要地方平台权限。
- **附件层。** 通过运营 Web 下载原始 XLS 和对账 JSON，核对 188 个原始行、167 个候选位置、21 个仅留档、0 重复、0 解析异常。四专题分别有人工原件复核和发布的浏览器证据，受保护的原件按 SHA-256 回读。其余符合口径的记录走同一治理 API 复核发布。
- **权限、事务和孤儿。** 匿名运营与原附件访问均被拒。客户、治理、发布和 Worker 的数据库权限分别受限。回滚演练使用同一隔离 PostgreSQL 实例的临时测试库和两份真实关节原件，故意在已写价格后的沿革写入环节触发失败。湖南最后发布继续可读，福建候选仍已复核，价记录和沿革均回滚，解除故障后重试发布通过。主验收库导入、发布、沿革、巡查关联的四项孤儿检查均为 0。 [巡查与台账](../.orth-data/evidence/monitor-survey.json) · [发布回滚](../.orth-data/evidence/topics-alias-green.log)
- **独立运行。** 逐个停止并重启客户应用、治理 API 和运营 Web。治理 API 停机时，客户专题、政策和旧分享仍读到同一发布内容。客户应用停机时，运营巡查、原价和沿革仍可访问。运营 Web 停机时，客户与治理 API 各自可读。各进程恢复监听。 [进程停机与恢复](../.orth-data/evidence/independent-services.json)

类型检查、治理 API、运营 Web、采集 Worker、客户应用和目录 Worker 五入口构建通过。使用湖北真实供应 XLSX、深圳工作簿和两版药监历史原件跑全量回归，134 项通过、0 失败、0 跳过。Chromium 在 1440 与 390 像素通查四专题、厂商、医院和运营流程，无整页横向溢出或 CSP 报错。公开页核对原件链接和坐标，本机运营归档按实际哈希回读。 [全量回归](../.orth-data/evidence/full-regression-final.log) · [桌面专题](../.orth-data/evidence/screens/topics-1440.png) · [390 全页](../.orth-data/evidence/screens/topics-390-full.png) · [湖北原价](../.orth-data/evidence/screens/hubei-component-390.png) · [运营反馈](../.orth-data/evidence/screens/feedback-resolved-390.png)

性能沿用 #16 的限定口径。M4 Mac mini 本机、确定性合成 50 万条套价、两个客户端、每路 12 次、240 ms 固定节拍，写入阶段并发独立目录 Worker 暂存。优化后中文模糊 P95 空闲 11.72 ms、写入期 932.48 ms，价格游标下一页分别为 97.71 ms、294.89 ms。未命中词仍有全表遍历。本轮 17,620 条真实价格用于业务验收。#16 的结论限当时的环境和请求，生产 SLA、长时间高并发、冷缓存和新专题接口的容量未实测。 [#16 原始测量](issue-16-acceptance.md)

## 复现与部署检查

以下命令在验收工作树中用 Bash 执行，已有预览可直接做只读回查。完整回放从空的 `orth17` 库和独立归档目录起步。早期官方快照位于 #12、#13 各票的 `.orth-data/originals/` 和 #14、#15 各票的 `.orth-data/sources/`，本工作树对应 `.orth-data/official/12` 至 `15`。目录证据 `.orth-data/official/catalog/` 使用 #37 的 `hubei-20241115.xlsx` 和 #29 的 `udi.nmpa.gov.cn.json`、`udi-154.json`。源路径只读，隔离运营凭据由本机初始化生成。Python 的 `openpyxl` 用于脊柱准备表对账。

```sh
npm ci
npm run typecheck
for entry in governance operations worker application catalog-worker; do npm run "build:$entry"; done
scripts/acceptance/issue17-local.sh seed
npm install --prefix .orth-data/browser --no-save --no-package-lock playwright

# 三个终端分别保持运行
scripts/acceptance/issue17-local.sh application
scripts/acceptance/issue17-local.sh governance
scripts/acceptance/issue17-local.sh operations
```

```bash
source scripts/acceptance/issue17-env.sh
mkdir -p .orth-data/evidence/13
node scripts/acceptance/issue13-sources.mjs
python3 -B scripts/acceptance/issue13-prepare.py .orth-data/official/13 .orth-data/evidence/13/prepare-comparison.json
scripts/acceptance/issue17-replay.sh initial
scripts/acceptance/issue17-replay.sh repeat
node dist/catalog-worker/src/start-catalog-worker.js .orth-data/official/catalog/hubei-20241115.xlsx
node scripts/acceptance/seed-mixed-demo.mjs .orth-data/official/catalog .orth-data/official/catalog - .orth-data/evidence
node scripts/acceptance/issue17-monitor.mjs
node scripts/acceptance/issue17-ledger.mjs
node scripts/acceptance/issue17-browser.mjs
for issue in 12 13 14 15; do node "scripts/acceptance/issue$issue-browser.mjs" verify; done
node scripts/acceptance/issue17-boundaries.mjs

ORTH_TEST_SUPPLY_WORKBOOK="$PWD/.orth-data/official/catalog/hubei-20241115.xlsx" \
ORTH_TEST_SHENZHEN_WORKBOOK=/absolute/path/to/shenzhen.xlsx \
ORTH_TEST_NMPA_HISTORY_DIR=/absolute/path/to/legacy-nmpa \
node --test --test-concurrency=3 test/*.test.ts
```

部署检查清单用于复现和复核。

1. 固定源 Git SHA 和依赖锁，按五入口构建。记录输出、导入器版本、政策和价格原件摘要。
2. 按同一时间点备份数据库、发布投影和原件目录。在隔离副本验证迁移、重复迁移、最后发布恢复和附件哈希。启动前检查服务工作目录、端口和数据目录。
3. 客户进程配置应用角色 DSN 和明确的 Web 来源。运营 Web 配置治理 API 地址，治理 API 配置治理与发布角色 DSN、原件目录和运营凭据。两类 Worker 使用 Worker 角色 DSN。检查各进程访问权限、公开与运营路由、TLS、会话和日志。
4. 检查未授权、未复核、发布失败和正常发布的 HTTP 状态。故障及单独重启后回查最后公开版本、旧链接和原件。按来源、范围和计价对象确认新数据。
5. 对缺原件或身份、范围、单位、日期冲突的候选保留待复核。恢复时按数据库快照和配套原件目录核对两套系统的回查结果。外部网络、实际授权和周期任务留待后续上线阶段验收。

本轮外部待核包括完整省级覆盖、平台权限下的清单、尚缺的正式接续价格、明确到规格的单院价格正例和微信真机。正式发布、外部联通及真实定时任务均未执行。预览维持 Mac mini 回环监听。
