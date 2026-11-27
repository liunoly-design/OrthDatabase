# #37 混合来源回放、字段对账与联合验收

基线 `d356355e822523720f9891f110080def95fdbc3e`，分支 `codex/orth-ui-37-replay-acceptance`。验收时间为北京时间 2026-11-28。 [工单 #37](https://github.com/liunoly-design/OrthDatabase/issues/37) · [规格 #27](https://github.com/liunoly-design/OrthDatabase/issues/27) · [容量口径 #16](https://github.com/liunoly-design/OrthDatabase/issues/16)

## 逐项验收

| 项目 | 结果 | 实测 |
|---|---|---|
| 四组原件和字段落位 | PASS | 在工作树内重提取原件，核对原始清单的文件指纹、四组分布和 4,000 条原记录。厂家角色 2 项和政策文件 3 件随批附验。数据库的 4,005 条记录逐条与重提取结果比对，公开的 10 个链接逐个经客户 API 回读。 |
| 原件可追溯、阻塞和幂等 | PASS | 运营按来源、分类、关键词、完整标识、版本及处理状态查询。抽屉显示原件坐标、原值、留档下载、字段映射、目标 ID 和客户落点。未知列与空值分别显示理由。模拟最后一行写入失败时事务回滚，并发重跑得到一个批次和一份记录。下载 64 字符来源键的原件通过。 |
| GB-6 125 / 154 mm | PASS | Chromium 核对 125 mm 现行码、历史码、UDI-DI、REF、注册人和资料／医院空态。154 mm 由医保与 UDI 进入同一审核事项，先选 125 mm 时规格冲突，发布按钮禁用。按原件复核后，两条独立结果归并为一条，UDI 原 ID `udi_bc16f2283db48f7db7e5c47d2f8dfbc8` 仍打开目标档案 `hc_9b8060d270bcce45b53acabe55333be4`。 |
| 计价及旧分享 | PASS | 国采原行的类别价 5,896 元/套，湖北股骨柄部件 2,600 元且原单位未披露。GB-6 品规保留单件价空态。湖南旧分享按 `aj_8ccf6bc8657afcaaa14a3a3e901056fc` 回查。 |
| 政策原版与问答 | PASS | 三份正式政策留档通过相同版本的转换、批准、原文及索引。实际提问返回福建执行版 `#p-6` 和湖南执行版 `#p-14`，引用能打开原版本段落，湖南公开 XLS 附件经下载与留档 SHA-256 一致。某院实际成交单价显示证据不足。 |
| 真实产品资料与医院 | PASS（真实空态） | 授权范围内未取得适用的说明书、手册、证照图片或单院采购／执行正例，实际 GB-6 保留空态。产品资料批准、下载权限与医院证据正例由全量回归的隔离案例覆盖。真实授权正例仍待实物证据。 |
| 两端 Web 与权限 | PASS | Chrome 158.0.8127.88，Ant Design 6.7.2，JieLabVI 字标和共享主题。运营键盘进入原字段，Escape 后回到触发记录，精确筛选、下一页和客户落地链接可用。390 px 两端横向滚动，客户返回保留查询。访客访问治理返回 401，公开价格和政策无需登录。没有浏览器 JavaScript 或 CSP 错误。 |
| 用户中心和政策收藏 | FAIL（上游阻塞） | #36 仍依赖 #21。此次浏览器覆盖访客／运营权限与已公开读取。应用用户登录、显示名称、收藏隔离和退出未验收。 |
| 新库、升级与独立读取 | PASS | 新库迁移及 #37 Worker 通过。以指定基线建立旧库、发布湖南原价，再升级并重复迁移，保留原 ID、金额与单位。另回归含旧 007 库升级及旧分享。暂停本票治理 API 时 Web 回复 502，客户湖南原价、湖北部件价、现码三处仍返回 200，响应 SHA-256 一致。治理服务已恢复。 |
| 隔离扩容与故障恢复 | PASS | 500,000 条价格完整写入隔离 PostgreSQL，7 类 API 各在基线与实际写入时采样 12 次。Worker 收到错原件产生失败记录，重新投入正确原件后处理 269,107 行。详见下方实测。 |

真实客户库使用官方留档和既有核验资料。医院与资料正例在回归临时库，容量数据在单独的扩容库。账号边界见 [#36](https://github.com/liunoly-design/OrthDatabase/issues/36) 与 [#21](https://github.com/liunoly-design/OrthDatabase/issues/21)。

## 原件与计数

批次 `698dafcf80bfba20e5d449a4bc0645fd84c2baf71b2a305468eacecb2c5f5b4b`。识别表示至少一个原字段命中该来源的版本化映射。重复为同一来源业务键和版本在样本中的额外位置。候选、阻塞、已公开是行的处理状态，三者共计原件记录数。已公开由正式发布投影确认。

| 来源组 | 原件记录 | 识别 | 重复 | 候选 | 阻塞 | 已公开 |
|---|---:|---:|---:|---:|---:|---:|
| 医保 20 位 PDF | 1,000 | 1,000 | 0 | 0 | 1,000 | 0 |
| 湖北历史 27 位 | 1,000 | 1,000 | 0 | 998 | 0 | 2 |
| 药监 UDI | 1,000 | 1,000 | 0 | 998 | 0 | 2 |
| 国家集采四轮 | 1,000 | 1,000 | 0 | 144 | 855 | 1 |
| 厂家角色附验 | 2 | 2 | 0 | 0 | 0 | 2 |
| 政策文件附验 | 3 | 3 | 0 | 0 | 0 | 3 |

- 医保 PDF 的公告 MD5 是 `a006c0e4aef00390b2b22521956f191a`，实收是 `a9f9d2b2196fafccb0a952ae6564158c`。全部保持待核。匹配同一正式分类原件与原行且该分类当前公开时，运营可跳客户档案。这个正向状态迁移在隔离测试验证。
- 湖北原工作簿抽到的历史 27 位来源是 1,000 条。另回读同两品规的既有现行核验 `C03440110714145018840000011`、`C03440110714145018840000015`，按 20261120 批次分计为 2 条。现场复用既有核验投影，没有取得新的现码原件。两组分别查询。
- UDI 按样本清单去重。998 条来自药监全量 ZIP 的 XML 版本和序号，仅有候选状态。独立详情两条的 HTML 与 #29 留存的官方 JSON 双指纹配对，当前正式登记均为第 6 版。厂家附验复用这两份详情的「医疗器械注册人」原值，两个对象对应同一家企业。
- 国家集采抽样分布为接续 145、脊柱 403、运动医学等 354、首轮 98。原表披露金额 902 条。正式接续映射匹配 145 行，其中 1 条已批准公开。其余 855 条保留原行及原因，其中 757 条的其他表型需核定正式价格落点，98 条的原表无金额。
- 原型抽样池为医保 PDF 13,391 个解析记录、湖北 175,294 个可用历史码、药监全量 1,005 个目标 DI 和 2 份独立详情，四轮原表的结果池分别为 167、469、412、115 行。月份包清单记载的两份无效 XML 成员不属于此次留档抽样。逐条处理使用原件重提取结果，原型 SQLite 未输入运行库。

## 扩容实测

Mac mini（Mac16,10，Apple M4，10 个逻辑 CPU，16 GiB），macOS 26.5.2，Node 24.18.0，PostgreSQL 18.7。本机 HTTP 和数据库通过回环地址，PostgreSQL `shared_buffers=128 MiB`，慢语句日志阈值 250 ms。共享电脑有其他低并发活动，单次短测可观察压力差异。

隔离库含 500,000 条价格及对应 500,000 条沿革证据，覆盖 18 个地区、4 个轮次、8 种名称、241 家样例企业，500 条更正链。另有 5,000 个品规关联、5,000 个正式投影形状的独立样例 DI 和 120 家样例医院对应的 1,000 条可读关联。库占 2,823,820,991 字节。合成定价与统计分布不外推到生产。

| API 路径 | 基线 P95（ms） | 导入写入时 P95（ms） | 基线／写入请求 |
|---|---:|---:|---:|
| 耗材精确 DI | 63.38 | 301.09 | 12／12 |
| 价格中文模糊 | 2,823.00 | 3,087.95 | 12／12 |
| 价格多筛选 | 3,328.48 | 3,146.06 | 12／12 |
| 耗材分类 | 44.05 | 644.33 | 12／12 |
| 价格更正沿革 | 2.87 | 10.24 | 12／12 |
| 运营原字段详情 | 10.03 | 72.20 | 12／12 |
| 价格带游标下一页 | 2,808.25 | 3,286.50 | 12／12 |

基线 84 次、写入期间 84 次，HTTP 与业务断言错误均为 0。2 个并发请求客户端，1 个独立目录 Worker。写入段按实际 attempt ID 回查阶段与行数，从已暂存 35,738 行开始采样，到末次采样为 105,738 行，37.92 秒完成 269,107 行。84 次请求都在该次写入结束前完成。Worker 样本峰值 RSS 1,466.2 MiB、CPU 122.8%，PostgreSQL 同库单进程峰值 RSS 214.0 MiB、CPU 83.7%，应用进程峰值 RSS 75.9 MiB。CPU 以单核为 100%，RSS 分进程采样。

慢查询主要集中在价格列表和筛选。数据库诊断的价格 ID 使用主键索引仅 0.40 ms，带多维条件及中文词的列表裁页 SQL 为 51.79 ms，执行计划使用 bitmap index/heap scan 和排序。价格全局筛选标签聚合扫描 500,000 行，采用并行顺序扫描和 Gather Merge，单独执行 972.25 ms。API 每页附带标签聚合，这是其慢于单独裁页的已见因素。测量通过，中文列表和翻页 P95 约 3 秒。#16 未给出性能阈值，吞吐上限、冷热缓存及生产性能留待下一轮测量。

## 复测与本机证据

- 正式运营入口为 [混合来源回放](http://127.0.0.1:45739/ops/replay)，客户入口为 [耗材查询](http://127.0.0.1:45740/catalog/search) 与 [AI 分析](http://127.0.0.1:45740/analysis)。运营通过隔离账号访问，配置保存在工作树 `.orth-data/local.env`。本机服务和 PostgreSQL 使用 45737–45740，压测证明库用 45745–45746。
- 在工作树运行 `source .orth-data/local.env`，再运行下方命令。准备真实演示时只读本地研究原件与 #29、#35 的官方留档；若重建这些留档，可沿各自的验收说明取得相同版本。样本重提取需 `pdftotext`、Python 的 `beautifulsoup4` 和 `openpyxl`。浏览器脚本需要本机 Chrome 和隔离安装的 Playwright。
- `.orth-data/evidence` 中保留 `manifest-check.log`、`reconcile.log`、`browser.json`、`screens/`、`governance-pause.log`、`upgrade-final.log`、`build-final.log`、`regression-confirmed.log` 和 `capacity-proof/capacity.json`。后者含逐次时间窗、进程资源、阶段进度与 SQL 执行计划。

```sh
# 首次独立启动时，完成迁移并创建仅继承四个既有服务角色的 orth37_* 登录。
# 本机账户变量、连接串和原型根目录在 .orth-data/local.env。
source .orth-data/local.env
npm run migrate
npm run build:operations-web
npm run build:catalog-web
PORT=45738 node src/start-governance.ts & echo $! > .orth-data/governance.pid
PORT=45739 node src/start-operations.ts & echo $! > .orth-data/operations.pid
PORT=45740 node src/application/start.ts & echo $! > .orth-data/application.pid

# 从研究原件重提取。输入位置保持只读。
sample="$ORTH37_REFERENCE/真实采集样本"
mkdir -p .orth-data/derive/原件 .orth-data/demo-originals
cp "$sample/build_sample.py" "$sample/serve_sample.py" .orth-data/derive/
python3 .orth-data/derive/build_sample.py "$sample/原件"
for raw in "$sample"/原件/*; do ln -sf "$raw" ".orth-data/demo-originals/${raw##*/}"; done
node src/start-catalog-worker.ts "$sample/原件/hubei-20241115.xlsx"
node src/start-worker.ts samples/hunan-joint-results.json samples/hunan-joint-results.xls
node scripts/acceptance/seed-mixed-demo.mjs .orth-data/demo-originals "$NMPA_ARCHIVE" "$POLICY_ARCHIVE" .orth-data/demo-originals
python3 scripts/acceptance/prepare-mixed-replay.py .orth-data/derive "$sample" .orth-data/demo-originals .orth-data/demo-originals/replay.json
node src/start-catalog-worker.ts --mixed-replay .orth-data/demo-originals/replay.json .orth-data/demo-originals
node scripts/acceptance/verify-mixed-replay.mjs .orth-data/demo-originals/replay.json "$REPLAY_BATCH_ID"

npm install --prefix .orth-data/browser --no-save --no-package-lock --cache .orth-data/npm-cache playwright
node scripts/acceptance/browser.mjs
node scripts/acceptance/pause-governance.mjs
```

容量复测先迁移一个新 `orth37_capacity*` 库，通过 `psql "$DATABASE_URL" -v price_count=500000 -f scripts/acceptance/capacity-fixture.sql` 写入合成数据。以相同库的正式只读及治理角色启动应用和治理服务，传入容量端口对应的 `ORTH_APPLICATION_API_ORIGIN`、`ORTH_GOVERNANCE_API_URL` 和专用附件目录。数据库与附件使用该轮独立目录。运行下列命令后查看 `capacity.json` 的阶段和请求计数。

```sh
node scripts/acceptance/capacity.mjs "$sample/原件/hubei-20241115.xlsx" \
  .orth-data/demo-originals/replay.json .orth-data/demo-originals .orth-data/evidence/capacity-proof
```

类型检查和治理 API、运营 Web、价格 Worker、应用 Web、目录 Worker 五个构建入口通过。全量回归 97 项通过，0 失败、0 跳过。

规范轴复审收紧了浏览器演练目标的隔离校验、HTML 与 JSON 原件配对和正式 UDI 版本。工单轴复审补上国采冲突优先、文件失败计入阻塞、同源公开分类客户落点、浏览器实际点击及导入阶段的时序凭证。先验收并提交本地工作树，正式合并和部署由后续流程决定。
