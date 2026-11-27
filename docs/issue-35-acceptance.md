# #35 LLM 文件索引与有原文引用的 AI 问答

基线 `eb0e95ebae6cc85163c8de67c7b18c6f12c75ebf`，分支 `codex/orth-ui-35-policy-qa`。验收使用独立数据库、角色、附件目录和本机端口。两端 Web 使用 Ant Design 6.7.2 与项目 JieLabVI 主题。 [#35 工单](https://github.com/liunoly-design/OrthDatabase/issues/35) · [#27 父规格](https://github.com/liunoly-design/OrthDatabase/issues/27)

## 复测入口

| 入口 | 本机地址 | 验收顺序 |
| --- | --- | --- |
| 原型 | [review.html](http://127.0.0.1:45419/review.html) | 分别打开客户 AI 分析、运营 LLM 文件处理和湖北文件目录 |
| 客户 | [AI 分析](http://127.0.0.1:45418/analysis) | 问国家指导时间，再问「那湖南、福建的执行时间和适用机构呢？」。依次打开引用。右栏可打开文件和分段 |
| 客户旧链接 | [政策与执行价](http://127.0.0.1:45418/procurement) · [价格分享](http://127.0.0.1:45418/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc) | 回查已发布的政策与原价口径。政策正文仍提供历史版本、Markdown 和公开附件 |
| 运营 | [LLM 文件处理](http://127.0.0.1:45417/ops/file-index) | 找到已公开政策，核对原件指纹、转换版本、分段坐标和索引记录。切至采集文件，打开失败记录或重跑 |
| 运营上游 | [政策采集](http://127.0.0.1:45417/ops/policies) · [医保采集](http://127.0.0.1:45417/ops/nhsa) | 政策沿原转换及公开流程建立索引。医保批次或原始记录可进入文件工作台登记，回链按批次指纹和记录编号核对 |

进入工作树后运行 `bash .orth-data/evidence/run-local.sh --foreground`。如需重建演练数据，另开终端运行 `bash .orth-data/evidence/seed.sh` 和 `bash .orth-data/evidence/browser.sh`。运营账号配置在本机忽略目录 `.orth-data/evidence/operator.env`。原型位于本机研究归档，可通过同目录的 `check-prototype.mjs` 复跑浏览器路径。

## 逐项结果

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 国家指导 | PASS | 国家原件正文 `p-2` 明确联盟各地区于 2024 年 6 月执行，具体日期由各地区确定 |
| 福建追问 | PASS | `p-6` 同时明确 2024-10-10 挂网、10-12 执行。`p-9` 明确相关公立医疗机构含驻闽军队 |
| 湖南追问 | PASS | `p-14` 明确 2024-10-15 执行。`p-5` 明确有资质的公立医疗机构（含军队）及参与报量的各类医疗机构应按要求采购、使用，其他医保协议医疗机构仅鼓励 |
| 证据口径 | PASS | 隔离库实际发布湖南系统类别价 5,896 元/套。GB-6 单件价及某医院实际成交均返回证据不足，保留旧价入口 |
| 版本与权限 | PASS | 更正版生效后问答使用最新公开版。旧版引用、正文及 Markdown 仍可回访。候选、内部文件、非公开附件和错配的政策/版本组合通过访问及检索边界测试 |
| 失败与重跑 | PASS | 空检索、访客临时 503 后重试、转换失败后纠正 HTML 容器、政策索引写入失败后重跑均有留档验证。同一版本重跑失败时沿用其上一次成功索引 |
| 运营溯源 | PASS | 三份实际政策原件与存档清单 SHA-256 一致。官网 XLSX 验证工作表及单元格范围。医保批次/原始行绑定、错误指纹拒绝、跨页找回 21 次运行、XLSX 解包超限失败通过接口测试 |
| Web 交互 | PASS | Chromium 158，1440 与 390 px。回车提问后保持焦点，目录往返、引用定位、状态提示、权限与原文件下载均有断言。页面脚本错误及 CSP 违规为 0 |

三份官方留档的哈希和引用路径分别见 `.orth-data/evidence/official-import.log` 与 `.orth-data/evidence/browser-final.log`。截图在 `.orth-data/evidence/screens/`，包括 `analysis-desktop.png`、`analysis-narrow.png`、`operations-published-index.png`、`operations-processing-failed.png`、`operations-narrow.png` 和 `operations-workbook.png`。完整回归 96 项通过、0 项失败、0 项跳过。类型检查及 Governance API、运营 Web、Worker、应用 Web、目录 Worker 五个构建入口均通过，日志保存在该证据目录。 [国家公告](https://www.nhsa.gov.cn/art/2024/5/24/art_187_12786.html) · [福建通知](https://ybj.fujian.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/t20240918_6523431.htm) · [湖南通知](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html)

## 模式与边界

- 当前为 `local_extractive`。数据库索引已批准政策的标题、章节与段落。访客用本地词项及日期、机构条件挑出原文摘录，引用绑定政策 ID、版本 ID 和 #34 的段落锚点。追问上下文来自本页已有引用的答复所对应的问题。当前模式无需模型配置。生成式模型及其费用和数据传输边界未配置、未验收。
- 迁移 019 回填已有公开版本。新公开版建立独立索引；若该版首次构建失败，它会在运营侧留有失败记录，并从当前问答候选中暂时缺席。历史公开正文与其成功索引仍可按原链接回查。应用数据库角色只读公开投影。
- 内部采集处理目前覆盖单件 8 MiB 内的 HTML、含文字层 PDF、DOCX、TXT、Markdown、XLSX 和 CSV。XLSX 展开总量上限 32 MiB，最多 5,000 个段落。约 28 MiB 的湖北全量工作簿超过本入口的上传上限，完整回归仍用它验证原有采集路径。已回链的采集入口是医保批次/原始记录；其他采集来源可由运营授权并单独登记原件。
- 新文件工作台的浏览器转换验收覆盖 HTML 与 XLSX。新工作台其余文件格式、OCR、Safari、真机及生产联调未在本票单独复测。

规范轴复审核对了 XLSX 解包边界、日期和轮次精度、键盘焦点。工单轴复审核对了更正摘录、部分证据说明、采集回链、运行记录翻页和追问恢复。修复均经专项或正式浏览器路径复跑。
