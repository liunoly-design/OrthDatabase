# 采集 Worker 流式批次

一份清单登记一个原件版本的一段记录。迁移 `047-stream-intake.sql` 增加治理暂存、检查点和对账。流式批次由目录 Worker 执行，运营在「混合来源回放 → 流式批次」复核。应用继续读取正式视图。

## 登记原件和记录流

从已核对的归档复制到受控本地目录，或直接使用已有的只读原件目录。原件和派生文件用目录内的文件名，原件地址和公告使用 HTTPS。清单不超过 64 KiB。原件和派生文件各支持至 1 TiB，使用流式 SHA-256 和 MD5 校验与留档。原件、首份登记清单和派生记录流按 SHA-256 存入 `ORTH_DATA_DIR/mixed-replay/`。运营可下载三者，也可以用 HTTP Range 读取部分字节。原件本身符合本契约的 NDJSON 时，省略 `records`。

```json
{
  "format": "orth-stream-intake/1",
  "source": {
    "name": "official.zip",
    "publisher": "发布机构",
    "version": "2026-11-01",
    "url": "https://example.test/official.zip",
    "notice": "https://example.test/release",
    "sha256": "<实收 SHA-256>",
    "officialMd5": "<公告 MD5>"
  },
  "parserVersion": "adapter/1",
  "shard": { "id": "part-42", "first": 420001, "last": 425000, "member": "xml/part-42.xml" },
  "records": { "name": "part-42.ndjson", "sha256": "<派生记录流 SHA-256>" }
}
```

`notice`、`officialMd5`、`officialSha256`、`shard.member` 可以省略。`first` 和 `last` 为闭区间，按文件顺序为每行分配批次序号。对于同一 ZIP 的多层解包，用完整路径链记录内层包名和 XML 文件名。单分片指定 `shard.member` 后，每条记录须指向相同位置。

每行是一个 UTF-8 JSON 对象。位置从 1 起计，使用下列坐标之一。原始字段保留字段名、顺序和字符串原值。派生文件的 SHA-256 校验确保重跑读取已登记的字节，原表字段如何提取由对应适配器版本负责。

```ndjson
{"position":{"member":"xml/part-42.xml","record":1},"key":"ID-0001","fields":[["原字段","001"]]}
{"position":{"sheet":"Sheet1","row":42,"cell":"G42"},"fields":[["字段","原值"]]}
{"position":{"page":2,"row":8},"fields":[["价格",""]],"issue":"来源未披露金额"}
{"position":{"record":3},"fields":[["名称","原文"]]}
```

`key` 是适配器可选的来源内业务键。`issue` 是适配器提供的缺证原因。长度超过 256 KiB、非法 UTF-8、无效 JSON 和缺坐标等输入按缺证单独暂存，保留记录流的字节偏移和长度以供回查。偏移从 0 起计，长度不含行末 LF。流提前结束时按缺失尾段计数，流超过声明范围则批次标为失败并保留已有检查点。

## 运行和续跑

```sh
ORTH_WORKER_DATABASE_URL='<Worker 连接>' ORTH_DATA_DIR='<隔离留档目录>' \
  npm run start:catalog-worker -- --stream-intake <manifest.json> <受控原件目录>
```

- 每次提交最多 500 行，待处理原始行字节累计最多 2 MiB。行、身份登记、计数和下一字节偏移在同一事务中提交。中断后再次执行同一命令，重验原件和记录流，再从已提交的偏移继续。已完成的同批重跑只返回原结果。强制终止可能留下「暂存中／待续跑」，已提交进度可以立刻查询。
- 同发布主体、发布版本、原件 URL、解析版本及分片 ID 只登记一次。再次运行核对原件、记录流、范围及来源信息，原件版本、解析版本或分片范围发生变化时，核实后登记新版本、解析版本或分片 ID。每批使用独立锁，来自同一实收原件的分片只在提交检查点时协调判重。
- 同一原件版本及解析版本内，原始位置相同且内容相同计为重复，内容不同计为冲突。适配器提供 `key` 时，同键同原始字段也计为重复，同键异值计为冲突。相同位置优先于业务键。并行分片以先提交的记录为参照，后续记录保留自身与参照位置。公告校验值不符时，把可读行记为冲突并保留证据。原件 SHA-256 与清单不符时终止当次运行。
- 对账同时报告原件数、预计行数、已提交来源行、已导入、重复、缺证、冲突及断点。已完成时，`预计行数 = 已导入 + 重复 + 缺证 + 冲突`。缺证包括已读取的坏行和缺失尾段。管理员可用 `/ops/replay?mode=stream` 打开运营复核，列表按序号分页，可筛缺证、冲突并打开原文与参照记录。

经已核验档案准备的省级报价可附加 `provincialPrice`，在原批次对账后生成按来源类型复核的报价观察记录。参阅[省级价格采集与复核](provincial-price-intake.md)。

## 隔离容量验收

2026-11-29 在 Apple Silicon、Node 24.18、PostgreSQL 18.7 的独立本地实例上，以只读 `udi-locators.sqlite3` 的 `record_locations` 视图选取 `occurrence_id` 1–1,000,000，按序写入派生 NDJSON。2026-11-01 官方 ZIP 使用只读隔离副本，实收 SHA-256 为 `0da050ea1845c0d1c9f692f81b01fee65b06747056941a37a47814dbf45d3e90`，公告 MD5 与实收一致。派生文件 167,906,970 字节，SHA-256 为 `f6cc88f24cb198ad6d7df621419ce20afeab5add00e8596d56d8bac36d093780`。第 1、500,000、1,000,000 条均按 XML 文件名和 device 序号与原包核对。

| 操作 | 结果 |
| --- | --- |
| 强制终止 Worker | 20,000 条已提交，下一序号 20,001，偏移 3,360,168 |
| 同清单续跑 | 133.34 秒，Worker 峰值 RSS 255.4 MiB。最终实读及导入 1,000,000 条，重复、缺证、冲突均为 0 |
| 已完成批次再跑 | 13.16 秒，Worker 峰值 RSS 103.5 MiB。返回同一批次，暂存仍为 1,000,000 条 |
| 411 MiB 可控离线原件 | 留档并登记全部 430,964,736 字节。耗时 4.19 秒，Worker 峰值 RSS 131.4 MiB |

耗时包含 Worker 重新流式校验原件和派生记录，峰值 RSS 由 macOS `/usr/bin/time -l` 记录。真实样本只验证流式暂存与来源坐标，UDI、27 位和价格业务解析及正式发布分别在后续任务验证。

国家及联盟骨科采购原件的来源配置、价格候选与版次对照见[国家与联盟骨科集采原件回放](national-intake.md)。
