# 采集治理与 Web 联合验收

本地分支 `codex/orth-collection-web-integration` 合并 Web、账号、反馈与治理基线 `469616ca15762d87fc42c576ebfda83915a318b7` 和 #10 验收提交 `1784596182fd0f10512e845538166288e262a295`。预览仅监听 Mac mini 回环地址。运营和治理要求单独生成的隔离凭据。

| 入口 | 本地地址 |
| --- | --- |
| 应用 Web | `http://127.0.0.1:45661/` |
| 湖南公开价历史链接 | `http://127.0.0.1:45661/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc` |
| 运营 Web | `http://127.0.0.1:45663/ops` |
| 官方信源巡查 | `http://127.0.0.1:45663/ops/monitor` |
| 省级查证台账 | `http://127.0.0.1:45663/ops/survey/tasks` |
| 治理 API | `http://127.0.0.1:45662/api/governance/v1/` |

PostgreSQL 使用 `45660`。官方原件回放使用 `orth_collection_web_preview`，受控换版使用 `orth_collection_web_rehearsal` 及应用、治理、运营端口 `45666/45667/45668`。两库分别归档。TLS 登录验收临时占用 `45665`，验收结束后关闭。工作树中的 `.orth-data/` 存放生成的预览配置、服务日志和验收证据，受 Git 忽略。

## 迁移和权限

- 两条旧库分别从精确提交的迁移开始。旧库先写入留档的湖南价格、原件及适用的账户或治理数据，再并发执行两次新迁移，随后单独重跑。Web 侧核对了账号、已登录会话、收藏、政策、反馈和处理历史。#10 侧核对了来源、任务、批次、原件字节、对账、行候选、台账和已发布版本。
- #10 的四份 SQL 字节保留，独立分支的 009–012 在合流后对应 023–026。迁移在事务内按完整文件名更新登记，避免与原 Web 基线 009–012 重号。原反馈迁移 021 到 022 的兼容登记继续生效。
- 应用角色不能查内部巡查、行候选、台账或反馈审计表。治理、发布及 Worker 角色不能读应用账号、密钥、会话、收藏或私有反馈表。Worker 不能执行价格发布。

## 桌面及 390 px 浏览器

- 运营从实际入口点击「手工重跑」，独立 Worker 进程经下载接缝读取已核验的湖南留档公告和正式 XLS。第二次手工入队记录新任务并复用版本。XLS 有 188 个原始数据行，167 个可形成候选，21 个仅留档，重复和异常均为 0。只提交 `Sheet1!G5` 一条样本，运营复核发布后应用查询为 5896.00 元／套。 [湖南省医保局公告](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html)
- 预览库台账的 272 项中，湖南对应采购轮次已核验，江苏对应轮次有缺口，270 项未核验。江苏父任务通过省医保局通知确认 `GH-HD2023-1`，地方线索链接回查苏州市政府正文。苏州记录的范围是市级公开引用，独立执行、医院采购和价格仍待查。 [江苏省医保局通知](https://ybj.jiangsu.gov.cn/art/2025/1/20/art_73935_11478375.html) · [苏州市政府公开正文](https://www.suzhou.gov.cn/szsrmzf/bmdt/202406/21579f75ae0244a0834a9d4704c7b640.shtml)
- 独立演练库从站点失败进入对应任务及留档公告，重跑成功后从附件异常回到 `Sheet1!G7` 与对应任务。演练制造商的初版 1000.00 元和更正版 1200.00 元经独立复核与发布，旧版本的金额和回查入口保留。演练价格无法从官方样本预览库读取。
- 关停隔离治理进程后，390 px Chrome 仍能打开应用、查询公开目录和 5896.00 元价格、阅读政策并提交反馈。重启治理后，运营可查看回执及价格出处。单独关停应用进程时，运营仍能保存处理状态和审计留痕。应用及治理均恢复监听。HTTPS 回归验证了账户及收藏跨会话保留、Secure/HttpOnly 会话 Cookie 与仅退出当前会话。
- 合流沿用现有 Ant Design 运营交互和 JieLabVI 字标、颜色。巡查及江苏缺口页在 390 px 检查了整体横向溢出，另实测应用用户中心和政策。 [JieLabVI 固定版本](https://github.com/liunoly-design/JieLabVI/tree/80b8c697dc222e0de09b91055b076944e602e73f)

## 复验记录

已执行 `npm run typecheck`、应用／运营／治理／采集 Worker／目录 Worker 的独立构建，以及 `npm test`。全量 122 项，116 项通过、6 项因可选历史原件条件跳过。旧库升级验收另计 2 项，均通过。

在本次工作树中加载本地隔离环境后，可复跑以下命令。Worker 回放限既有湖南留档与标记为演练的两份样本。浏览器脚本依赖 Mac mini 的 Chrome、`.orth-data/browser/` 下的 Playwright 以及隔离服务。

```sh
source .orth-data/preview.env
node --test scripts/acceptance/collection-web-upgrade.test.mjs
node scripts/acceptance/collection-web-browser.mjs
node scripts/acceptance/web-backend-browser.mjs
```

Chromium 截图和运行结果位于 `.orth-data/evidence/collection-browser/` 和 `.orth-data/evidence/combined-browser/`。故障及换版截图均来自演练库。全国逐项实查、现场官方换版、真实定时采集及正式发布未进入本次验收。
