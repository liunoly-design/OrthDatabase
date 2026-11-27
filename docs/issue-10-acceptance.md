# #10 采集巡查与省级摸排

执行 `npm run migrate` 应用 009 至 011。治理 API 与 Worker 使用各自的数据库角色和同一个绝对留档目录，由独立运营 Web 打开 `/ops/monitor`。页面使用 JieLabVI 3.0.0 的浅色语义颜色和正式英文短字标。 [固定版本](https://github.com/liunoly-design/JieLabVI/tree/80b8c697dc222e0de09b91055b076944e602e73f)

## 巡查与复核

- 目前配置湖南省医保局人工关节接续执行公告。Worker 读取公告和公告中明确标注的正式中选结果 XLS。替换链接须指向已核验的同站点目录。留档原件按 SHA-256 寻址。同一公告、附件地址和内容组合复用版本，执行记录各自保留。 [官方公告](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html)
- 运营 Web 点「手工重跑」后，运行 `npm run start:worker -- --monitor` 消费队列，空队列输出 `null`。需要按周巡查时，由外部调度调用 `npm run start:worker -- --monitor --due`。该入口优先处理手工队列。成功后距上次启动满 168 小时可创建每周任务。最近一轮失败时，结束满 1 小时可再次尝试。手工任务可立即排队。实际执行时间取决于外部调用频率。
- 版本页提供公告与附件原件、摘要、解析器及 Skill 版本，并按整份 XLS 展示对账汇总和逐行 JSON。运营从可形成候选的行中指定原表位置，生成初次导入、追加证据或官方更正候选，再进入已有的价格复核发布流程。仅需确认公告留档时填写核对依据并选择「只确认留档」。候选的价格、证据及历史沿用现有发布契约。
- 巡查失败保留阶段、时间和原因。已下载的公告可从任务回到原件。已下载但解析异常的附件可从版本回到原件。Worker 和手工队列使用同一个数据库信源锁。持锁的任务保持运行状态。Worker 退出并释放锁后，下次巡查或手工重跑可标记遗留任务为中断。

治理 API 使用运营身份，路由相对于 `/api/governance/v1`。

| 路由 | 用途 |
| --- | --- |
| `GET /monitor/sources` | 查看公告入口、最近检查、成功时间与最近失败原因 |
| `POST /monitor/sources/hunan-joint-renewal-2024/rerun` | 提交空 JSON 对象，返回供 Worker 处理的任务 ID |
| `GET /monitor/runs`、`GET /monitor/runs/:runId` | 查看近 100 条执行记录或单条任务，读取阶段、错误、版本和候选状态 |
| `GET /monitor/runs/:runId/notice` | 下载任务已保存的公告 |
| `GET /monitor/versions/:versionId` | 查看留档摘要、整份原件的计数、版本和复核状态 |
| `GET /monitor/versions/:versionId/reconciliation` | 查看每张表的原始数据行、分类、异常原因、相关行以及已有候选的复核发布状态 |
| `GET /monitor/versions/:versionId/notice`、`GET /monitor/versions/:versionId/attachment` | 下载版本原件 |
| `POST /monitor/versions/:versionId/propose` | 提交 `operation`。价格操作须指定 `sheet_name` 和 `row_number`，旧调用省略两项时仍定位 `Sheet1!G5`。初次导入用 `initial`，追加证据或更正用 `additional_evidence` 或 `official_correction` 并提供 `target_price_id`、`target_record_version`、`reason`。仅确认留档用 `no_publication` 并提供 `reason` |

### 整附件对账口径

原始数据行计数等于可形成候选、重复、仅留档和异常四类之和。已识别正式结果表的第 1 至 4 行是标题和表头，纯空白行不计。重复指同申报企业和类别、同字段的价格事实，保留首行和重复行位置。同一主体的不同价格或口径进入异常。合并单元格内的注册人续行保留原单元格及主行坐标。无法识别的工作表保留原始数据行与出处。只有符合正式结果表头和价格口径的独立行可提交候选。

| 工作表 | 原始数据行 | 可形成候选 | 重复 | 仅留档 | 异常 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sheet1 | 188 | 167 | 0 | 21 | 0 |
| Sheet2 | 0 | 0 | 0 | 0 | 0 |
| Sheet3 | 0 | 0 | 0 | 0 | 0 |

以上计数来自仓库留档的正式 XLS，SHA-256 为 `b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5`。原件重跑只登记执行记录和对账。由 010 升级的历史版本保留原候选和编码，同版重跑后生成整表报告。实际入审和发布数量另计。

## 省级台账

010 建立 34 个省级地区与 8 个核心采购轮次的 272 个任务。脊柱与运动医学的联合接续共用同一轮次。初始状态为 `unverified`（未核验），记录实查后按最新实查时间计算状态。 `found`（找到资料）或 `no_public_material`（在所记录范围内查无公开资料）为 `verified`（已核验）。 `access_restricted`（访问受限）或 `needs_follow_up`（待复查）为 `gap`（有缺口）。历史补录保留在详情里。

| 路由 | 用途 |
| --- | --- |
| `GET /survey/tasks` | 查看台账，可按 `province_code`、`round_id` 和 `status` 筛选 |
| `GET /survey/tasks/:province/:round` | 查看最新查证、历史和市、区县、医院线索 |
| `POST /survey/tasks/:province/:round/checks` | 记录 `checked_at`（UTC）、`source_url`、`source_title`、`outcome`、`summary`。找到资料须提供 `evidence` 或关联同一省份和轮次的成功 `monitor_run_id` |
| `POST /survey/tasks/:province/:round/leads` | 在对应 `check_id` 下补录 `scope_type`（`city`、`county` 或 `hospital`）、`scope_name` 和公开 `evidence` |

证据记录标题、公开 HTTPS 地址、页或段等定位信息以及可选 SHA-256。关联 Worker 执行的记录还可通过任务与版本 ID 下载留档原件。

## 已验证范围

测试用两份隔离演练数据经过重跑、留档、待审、复核与发布，从公开价格 API 验证金额和更正关系。另验证了仅公告变更、附件入口缺失以及省级台账回溯原件。实际公开源抽检覆盖湖南医保局公告和其中的正式 XLS 链接。本轮以既有留档回放湖南正式 XLS，无新增网络采集。隔离测试核对了周巡查边界、失败退避、手工优先、并行 Worker 与进程被杀后的恢复。全国实查录入、更多信源、正式价格逐行复核与真实定时运行留待后续验收。
