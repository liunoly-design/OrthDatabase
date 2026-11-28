# #16 价格查询与并发导入容量验收

基线为 `c56988d8b0b36b0b5b4fab305f27502bf9a67a9d`。在 Apple M4 Mac mini、16 GiB RAM、10 个逻辑 CPU、Node 24.18.0 和 PostgreSQL 18.7 上运行。应用、治理、Worker 和数据库都使用本机回环连接。PostgreSQL 的 `shared_buffers` 为 128 MiB，慢语句记录阈值为 250 ms。性能库使用 45670–45672，正式留档回放 Web 使用 45674–45676。 [工单 #16](https://github.com/liunoly-design/OrthDatabase/issues/16) · [#37 历史口径](issue-37-acceptance.md)

## 价格查询改动

价格列表在同一数据库快照内查当前发布的全局标签。递归索引查找从上一项直接找下一个不同值。轮次、分组、地区与价格 ID 的组合索引也服务需要这几个条件的列表。未知包装作为 `null` 保留在最后，其他标签排除 `null`。只要发布事务提交，下一次查询即可看到当前标签值。价格关键词仍按字面子串匹配，目录的多词搜索仍可跨字段命中，价格翻页继续按唯一 `price_id` 严格比较。

最新基线 HTTP 实际语句的标签子计划并行扫描 500,000 行。中文首屏的调试计划为 709.36 ms，下一页为 655.34 ms，组合筛选为 765.41 ms，标签排序为外部归并，三进程合计约 200 MiB 排序文件。新版组合筛选从按地区读取 27,785 个索引命中后再裁剪，改为在组合索引上读取 51 行并取得 31 行备选。新版标签子计划分别查找 4 个轮次、5 个分组，不产生标签排序临时块。相同三条实际 HTTP 语句的新版单次 EXPLAIN 分别为 29.87、8.92 和 1.70 ms。单次诊断用于核对实际执行路径，延迟对照见下节。

## 合成规模与测量口径

沿用 #37 的同一份生成 SQL 和数据分布。500,000 条公开价格及 500,000 条沿革证据，18 个地区、4 个轮次、5 个分组、8 种产品系统名称和 241 个企业标签，500 条更正链。另有 5,000 个品规标识关联、5,000 个公开形状的独立 DI、120 家样例医院对应的 1,000 条公开关联。数据是确定性合成，价格样本都是套价，包装数量均未知。价格按确定公式分布在约 100–33,100 元，生效日覆盖自 2022-01-01 起的 1,600 天，约每 31 条有 1 条匹配“天津正天”。已知包装、不同价格类型和计价单位通过小规模定向契约测试覆盖。

两客户端依同一顺序发送七种请求，每路每阶段 12 次，共 84 次查询阶段及 84 次写入阶段。写入阶段在同一公开湖北 XLSX 的独立目录 Worker 已进入 staging 后启动。每条响应验证业务结果并记录时间、错误、写入窗口。P50/P95 使用最近秩法。每秒记录应用、治理、Worker 及同库 PostgreSQL 进程的 CPU 和 RSS，CPU 以一核为 100%，RSS 为各进程峰值。

### 固定节拍结果

每隔 240 ms 释放一个请求，计划时间跨度 19.92 秒，最多两个请求在途。前后均从 Worker 已暂存 35,738 行开始。优化前和优化后完成采样时分别达到 115,738 与 145,738 行，全部 84 条请求均在当次写入结束前返回。无 Worker 时实际请求窗口为 24.84 → 19.93 秒，有 Worker 时为 28.00 → 20.01 秒。两轮计划释放窗口相同，优化前因两个客户端都在等待响应，完成时间超过计划。四个阶段每路各 12 次，合计 336 次，HTTP 和业务断言错误均为 0。

| 请求 | 无 Worker 优化前 P50 / P95 | 无 Worker 优化后 P50 / P95 | 写入中优化前 P50 / P95 | 写入中优化后 P50 / P95 |
|---|---:|---:|---:|---:|
| 精确 DI | 74.94 / 101.41 | 78.53 / 101.96 | 89.26 / 117.28 | 72.29 / 154.85 |
| 价格中文模糊 | 972.81 / 2214.77 | 6.95 / 11.72 | 1030.42 / 4308.95 | 6.95 / 932.48 |
| 中文与多标签 | 1034.18 / 3904.44 | 9.81 / 20.34 | 1200.91 / 2981.87 | 4.87 / 44.79 |
| 耗材分类 | 49.64 / 69.99 | 54.03 / 89.01 | 51.52 / 71.41 | 47.14 / 134.27 |
| 价格更正沿革 | 2.22 / 4.01 | 2.85 / 5.40 | 2.22 / 16.16 | 2.53 / 6.39 |
| 运营原字段 | 3.08 / 30.46 | 4.98 / 14.77 | 4.73 / 27.92 | 3.79 / 8.02 |
| 价格游标下一页 | 909.83 / 3149.33 | 13.06 / 97.71 | 894.29 / 2617.12 | 7.22 / 294.89 |

表内单位为毫秒。在 12 个样本下，最近秩 P95 取最大值。优化后写入期的 932.48 ms 中文请求和 294.89 ms 翻页请求仍有慢尾。实际 SQL 分别耗时 927.08 和 288.63 ms，裁页分别读入 965 和 795 个共享缓冲页，标签仍只命中约 53 个共享缓冲页。两次均处于 WAL 检查点窗口。该记录支持标签开销已移除，且裁页仍受 I/O 影响。采样频率与计划设置不足以单独归因检查点。

| 单进程峰值 RSS / CPU | 无 Worker 优化前 → 后 | 写入中优化前 → 后 |
|---|---:|---:|
| 应用 | 91.9 MiB / 1.3% → 112.4 MiB / 9.1% | 52.2 MiB / 1.1% → 59.1 MiB / 0.5% |
| 治理 | 126.9 MiB / 0.8% → 137.5 MiB / 15.4% | 70.0 MiB / 0.4% → 62.8 MiB / 0.3% |
| PostgreSQL | 176.3 MiB / 89.5% → 87.4 MiB / 25.2% | 150.9 MiB / 83.5% → 178.9 MiB / 62.1% |
| 目录 Worker | — | 1001.3 MiB / 123.7% → 992.8 MiB / 126.4% |

两库大小约 2.815 → 2.867 GB，包含新索引和导入阶段表。每轮先用不匹配的输入验证 SHA-256 失败，随后用同一正式 XLSX 完成 269,107 行。两次耗时 50.50 与 38.52 秒。成功后各重跑一次，返回同一批次及 `replayed=true`。

### 历史口径与边界

同一基线额外按 #37 的无节拍循环复测。写入期中文模糊 P95 为 919.59 → 9.86 ms，组合筛选 1012.70 → 6.62 ms，游标 906.54 → 7.98 ms。优化后窗口短，末次采样仍是 35,738 行。该组用于验证历史脚本口径，写入阶段横向比较以固定节拍组为主。#37 旧报告使用较早提交，主机后台活动和缓存状态也有差异。

目前的未命中中文词仍遍历 50 万行。独立诊断中优化前和优化后分别为 3.23 和 3.83 秒，两次是不同缓存状态下的单次读数。DI 与耗材分类的固定节拍 P95 也未改善。此次测量覆盖短时间、本机且低并发的目录暂存。长时间高并发、冷缓存、批量发布写入、高基数标签、外部网络和生产 SLA 未验收。

## 公开原件和两套系统

- 正式留档在独立库回放。沿 #36 公开源路径找到湖北、药监和深圳留档，沿 #37 清单复用四组原件及附验文件。目录 Worker 对文件重新校验指纹，4,005 条数据库记录逐条与留档清单比对，关联复核后 10 个公开落点均经客户 API 回读。混合 Worker 两次返回同一批次，第二次标为已回放。医保 PDF 的公告 MD5 与收到的文件不一致，1,000 条继续待核。
- 运营三层对账均通过。站点层从 Web 手工提交并回查两次巡查任务，第二次复用同一官方留档版本。省级层从湖南对应任务回到巡查版本，34 地区 × 8 轮次中 1 项核验、271 项未核验。附件层从运营页下载逐行 JSON 和正式 XLS，对账为 188 原始行、167 可形成候选、21 仅留档、0 重复、0 异常。Sheet1 的 G5 和已发布沿革均为 5,896 元/套，原件 SHA-256 与仓库留档相同。
- Chrome 158.0.8127.88 在 1440 像素和 390 像素点击产品查询、打开档案、返回保留条件、按旧价格编码查到 5,896 元。官方 GB-6 检查覆盖多词、历史与现行医保码、精确 DI、旧 UDI ID 跳转和发布前规格冲突。湖北部件价仍为 2,600 元，原单位未披露。政策引用进入归档段落。用户可通过旧分享查看同一条湖南套价。另在合成容量库的套价 Web 上通过中文搜索连续打开三页，分别在 1440 和 390 像素核对 90 个 ID、游标、返回和横向尺寸。
- 暂停隔离治理进程时，运营 Web 返回 502。湖南已发布价格、湖北部件价和现行医保记录均返回 200，与暂停前响应 SHA-256 一致。恢复后治理探针返回 204。
- 定向验收覆盖过滤条件字面量、包装空值、同值记录连续三页、尾页边界、完整序列与提交后标签即时生效。迁移在空库、007 旧库和 500,000 条存量库验证，重复迁移成功。五入口构建和类型检查通过。全量回归 123 项通过、0 失败、0 跳过。

## 复审

- **规范** · 治理暂停保留原进程 PID，恢复时继续使用同一绑定。运营验证现要求上游成功响应，并在暂停时核对 502。发布角色的实际可用性通过独立治理发布和应用公开回读验证。巡查台账改为核对稳定的版本链接，保留同库复测。
- **规格** · 补上实际报价网页的中文三页翻页，写入采样逐条核对轮次与分组，并记录同一请求节拍和两次可见写入进展。

## 复测

从工作树执行，使用 PostgreSQL 18、Node 24 和 Chrome。已有 #37 原件目录须包含 `replay.json` 与其中列出的原件。#29 留档用于 UDI 正式映射和深圳工作簿，#35 留档用于三份政策 HTML 和湖南公告。路径需为绝对路径，所有源文件只读。

```sh
npm ci
npm run typecheck
for entry in governance operations worker application catalog-worker; do
  npm run "build:$entry"
done

ARCHIVE37=/absolute/path/to/issue37/demo-originals
ARCHIVE29=/absolute/path/to/issue29/official-files
ARCHIVE35=/absolute/path/to/issue35/official
for stage in before-paced after-paced; do
  scripts/acceptance/issue16-local.sh seed "$stage"
done
for stage in before-paced after-paced; do
  scripts/acceptance/issue16-local.sh measure "$stage" \
    "$ARCHIVE37/hubei-20241115.xlsx" "$ARCHIVE37/replay.json"
done

# 新建不同的正式留档回放库。服务在单独终端前台运行。
scripts/acceptance/issue16-local.sh seed official
scripts/acceptance/issue16-local.sh serve official

# 在第二个终端运行以下命令。
source scripts/acceptance/issue16-env.sh official
scripts/acceptance/issue16-official.sh "$ARCHIVE37" "$ARCHIVE29" "$ARCHIVE35"
npm install --prefix .orth-data/browser --no-save --no-package-lock playwright
# 如需复跑 #37 的扩展验收，在同一官方库先执行以下两行。
# export ORTH37_REFERENCE=/absolute/path/to/archived/UI-prototype
# node scripts/acceptance/browser.mjs .orth-data/evidence/official
node scripts/acceptance/issue16-browser.mjs "$ARCHIVE35/hunan.html.raw"
node scripts/acceptance/pause-governance.mjs
ORTH_TEST_SUPPLY_WORKBOOK="$ARCHIVE37/hubei-20241115.xlsx" \
ORTH_TEST_SHENZHEN_WORKBOOK="$ARCHIVE29/shenzhen.xlsx" \
ORTH_TEST_NMPA_HISTORY_DIR="$ARCHIVE29/legacy-nmpa" \
node --test --test-concurrency=3 test/*.test.ts
```

报价 Web 的样本翻页单独复测。在 `after` 库已建好且未运行容量采样时，从另一终端执行 `scripts/acceptance/issue16-local.sh serve after`，然后 `source scripts/acceptance/issue16-env.sh after` 并运行 `node scripts/acceptance/issue16-prices-browser.mjs`。

把容量命令中的 `before-paced`、`after-paced` 换成 `before`、`after` 可复测 #37 的无节拍口径，用 `scripts/acceptance/issue16-local.sh plans before` 和 `plans after` 采集这两库的实际 HTTP SQL 计划。各容量数据库是新建、单次导入的样本库。需要验证幂等时，可在测量后加载对应环境并再次调用 `node src/start-catalog-worker.ts "$ARCHIVE37/hubei-20241115.xlsx"`。复测同一库名时先保留证据，在新的隔离 PostgreSQL 实例重建，确保 Worker 会写入新批次。

- 性能证据在 `.orth-data/evidence/{before,after,before-paced,after-paced}/capacity.json`。含逐路样本、起止时间、错误、资源与 Worker 行数。`before/http-explain.log`、`after/http-explain.log` 留有实际 HTTP 计划，`plan-requests.json` 记录每次诊断请求。
- 客户 Web [耗材查询](http://127.0.0.1:45674/catalog/search)、[旧分享](http://127.0.0.1:45674/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc)，运营 Web [原件回放](http://127.0.0.1:45676/ops/replay)、[信源巡查](http://127.0.0.1:45676/ops/monitor)。截图、重跑、对账与浏览器结果在 `.orth-data/evidence/official/`。
