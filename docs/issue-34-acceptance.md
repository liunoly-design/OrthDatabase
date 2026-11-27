# #34 政策采集转 Markdown 并进入政策库

基线为 `f32bda91bcad163d9cf0176206bfc8109a0621fe`，工作树为 `/Users/mac/Documents/OrthDatabase-ui-34`，分支为 `codex/orth-ui-34-policy-library`。复测使用本票的 PostgreSQL 实例、运营凭据、浏览器和附件存储。 [工单 #34](https://github.com/liunoly-design/OrthDatabase/issues/34) · [父规格 #27](https://github.com/liunoly-design/OrthDatabase/issues/27)

## 业务入口

| 入口 | 地址 | 验收动作 |
| --- | --- | --- |
| 原型验收索引 | [review.html](http://127.0.0.1:45414/review.html) | 进入政策列表、正文、原附件、Markdown 下载及治理文件处理 |
| 运营 | [政策采集](http://127.0.0.1:45412/ops/policies) | 登记官方原件与附件，查看 SHA-256，转换、核对段落位置及附件范围后公开 |
| 访客 | [政策文件](http://127.0.0.1:45413/policies) | 按标题、正文、文号或轮次检索，组合地区和产品分类，查看正文及下载 |
| 原有入口 | [政策与执行价](http://127.0.0.1:45413/procurement) | 继续按旧条件查地方执行与原价，从页内进入政策文件 |

HTML 以登记的正文容器定位，留空时查找唯一的 `article` 或 `main`。正文也支持带文字层的 PDF、DOCX、UTF-8 文本和 Markdown。PDF 转换用治理 API 主机上的 `pdftotext`。单件文件最多 8 MiB，单个版本合计上传最多 24 MiB，附件最多 12 件。附件可登记官网地址、上传原文件，或同时登记两者。

转换失败后可修正 HTML 定位并重跑。误登记可填写原因并作废，运营仍可回查原件，再沿用同一政策 ID 和真实版本名称登记。审核绑定当次转换结果。新旧已公开版按公开日期排序，同日按登记顺序，补录较早版本会进入历史。客户全文搜索返回各政策的最新公开版本。历史版本、原文和其已批准附件均可按版本链接回访。

后续引用路径为 `/policies/{policy_id}/versions/{version_id}#p-N`。政策 ID、版本 ID 和段落 ID 对应一版已批准正文。运营可核对原件指纹、转换器版本及 HTML 行列、PDF 页行或文档段落。Markdown 与附件下载沿用版本 ID。

## 官方样本

| 政策 | 日期及适用口径 | 原件和附件 |
| --- | --- | --- |
| 国家 | 2024-05-24 公布；指导月份 2024-06，具体执行日期由联盟各地区确定；采购文件编号 GH-HD2024-1 | 国家医保局归档 HTML、天津官网中选结果发布页面完整 HTML 快照 |
| 福建 | 2024-09-14 成文、2024-09-18 公开，闽医保〔2024〕73号；2024-10-10 挂网、2024-10-12 执行；相关公立医疗机构含驻闽军队医疗机构 | 福建省医保局归档 HTML、结果附件 PDF、正式通知 PDF |
| 湖南 | 2024-09-18 成文、2024-09-19 公开，湘医保函〔2024〕48号；2024-10-15 执行；具备资质的公立医疗机构含军队医疗机构及参与报量的医疗机构 | 湖南省医保局归档 HTML、官方 4 件附件（XLS、DOC、XLSX、DOC） |

本机验收正文可直接回访。[国家](http://127.0.0.1:45413/policies/c07ffeee-82a5-46cc-a593-4bd975ee4e69) · [福建](http://127.0.0.1:45413/policies/00c6752a-4641-4f3b-8e11-19f49db4ab31) · [湖南](http://127.0.0.1:45413/policies/c7d1f3cc-0c3a-479a-aa13-0905df05b9b8)

三份 HTML 的 SHA-256 与原型旁的留档清单一致，客户正文由实际上传原件转换。国家官网的「原件」入口来自国家医保局；天津官网公告内嵌中选结果表，下载提供该发布页面的原始快照。福建两份 PDF 分别是结果表和正式通知。附件逐件核对来源、名称和下载字节。三个政策记录均承载通知与适用范围，不记录单家医院的交易事实。 [国家医保局通知](https://www.nhsa.gov.cn/art/2024/5/24/art_187_12786.html) · [天津中选结果](https://hc.tjmpc.cn:10128/public/show14438.html) · [福建通知](https://ybj.fujian.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/t20240918_6523431.htm) · [湖南通知](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html)

## 验收证据

- 浏览器从实际运营表单登记三份官方留档并确认公开，再从访客入口核对筛选、返回、日期、正文、段落锚点、官网下载入口与本地下载，共 3 份 Markdown 和 7 件原始文件或完整网页快照。桌面 1440 px 与窄屏 390 px 复测见 `.orth-data/evidence/browser-final.log` 和 `.orth-data/evidence/screens/`。
- 全量回归 88 通过、0 失败、0 跳过。权限、失败重跑、作废重登记、公开幂等、历史回溯、稳定游标、旧库迁移与旧分享见 `.orth-data/evidence/focused-policy-final.log` 和 `.orth-data/evidence/full-regression-final.log`。上传格式独立复验见 `.orth-data/evidence/upload-formats.log`。
- 类型及五入口构建见 `.orth-data/evidence/types-final.log` 和 `.orth-data/evidence/build-*.log`。本机可运行 `bash .orth-data/evidence/run-local.sh --foreground` 恢复验收入口。
- 规范轴按仓库角色隔离、Ant Design ADR 和 JieLabVI 基线复审，补齐作废重录、按官方日期定位现行版本、语义隐藏过滤及共用主题。工单轴按 #34、#27 与原型复审，补齐国家原始快照、HTML 行列定位、Select／Upload 和运营稳定游标。
