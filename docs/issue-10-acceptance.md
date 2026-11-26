# #10 采集巡查与省级摸排

执行 `npm run migrate` 应用 009 和 010。治理 API 与 Worker 使用各自的数据库角色和同一个绝对留档目录，由独立运营 Web 打开 `/ops/monitor`。页面使用 JieLabVI 3.0.0 的浅色语义颜色和正式英文短字标。 [固定版本](https://github.com/liunoly-design/JieLabVI/tree/80b8c697dc222e0de09b91055b076944e602e73f)

## 巡查与复核

- 目前配置湖南省医保局人工关节接续执行公告。Worker 读取公告和公告中明确标注的正式中选结果 XLS。替换链接须指向已核验的同站点目录。留档原件按 SHA-256 寻址。同一公告、附件地址和内容组合复用版本，执行记录各自保留。 [官方公告](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html)
- 运营 Web 点「手工重跑」后，运行 `npm run start:worker -- --monitor` 消费队列，空队列输出 `null`。需要按周巡查时，由外部调度调用 `npm run start:worker -- --monitor --due`。该入口先处理手工队列，空队列且距上次启动满 7 天时创建每周任务。服务本身没有启用调度。
- 版本页提供公告与附件原件、摘要、解析器及 Skill 版本。解析范围是 `Sheet1!G5` 对应的一条人工关节中选记录。运营可生成初次导入、追加证据或官方更正候选，交由已有的价格复核发布流程。仅需确认公告留档时填写核对依据并选择「只确认留档」。候选的价格、证据及历史沿用现有发布契约。
- 巡查失败保留阶段、时间和原因。已下载的公告可从任务回到原件。已下载但解析异常的附件可从版本回到原件。下次运行时 Worker 将上次遗留的运行中任务标记为中断，随后可重新巡查。

治理 API 使用运营身份，路由相对于 `/api/governance/v1`。

| 路由 | 用途 |
| --- | --- |
| `GET /monitor/sources` | 查看公告入口、最近检查、成功时间与最近失败原因 |
| `POST /monitor/sources/hunan-joint-renewal-2024/rerun` | 提交空 JSON 对象，返回供 Worker 处理的任务 ID |
| `GET /monitor/runs`、`GET /monitor/runs/:runId` | 查看近 100 条执行记录或单条任务，读取阶段、错误、版本和候选状态 |
| `GET /monitor/runs/:runId/notice` | 下载任务已保存的公告 |
| `GET /monitor/versions/:versionId` | 查看留档摘要、解析范围、版本和复核状态 |
| `GET /monitor/versions/:versionId/notice`、`GET /monitor/versions/:versionId/attachment` | 下载版本原件 |
| `POST /monitor/versions/:versionId/propose` | 提交 `operation`。初次导入用 `initial`，追加证据或更正用 `additional_evidence` 或 `official_correction` 并提供 `target_price_id`、`target_record_version`、`reason`。仅确认留档用 `no_publication` 并提供 `reason` |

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

测试用两份隔离演练数据经过重跑、留档、待审、复核与发布，从公开价格 API 验证金额和更正关系。另验证了仅公告变更、附件入口缺失以及省级台账回溯原件。实际公开源抽检覆盖湖南医保局公告和其中的正式 XLS 链接。全国省级地区的实查录入、更多信源、整份附件原始行数与已发布／重复／待审／异常对账，以及真实定时采集留待后续验收。
