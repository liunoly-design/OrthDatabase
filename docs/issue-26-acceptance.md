# #26 联合验收

验收日期为 2026-11-27。集成分支为 `codex/issue-26-catalog-integration`，基线为 T1 `3c9cd10d77d7955b7470c89af1dbddb24b78fa2a`。合流保留 [#23](https://github.com/liunoly-design/OrthDatabase/issues/23) `a61c86836afa1e7ef6c8597c6b95880beccd3f75`、[#24](https://github.com/liunoly-design/OrthDatabase/issues/24) `1c1a884833b33214e7cc2f9532630d76bc883c4d`、[#25](https://github.com/liunoly-design/OrthDatabase/issues/25) `674bd9e681d341feecb0df269fc5bd2629ca23e4` 的完整历史。 [验收票 #26](https://github.com/liunoly-design/OrthDatabase/issues/26)

后续骨科耗材 Web 查询表和档案的验收按 [Web 查询与档案规格](web-catalog-search-and-archive.md)。本页记录 #26 集成时的行为与证据。

## 原件与逐行复核

| 原件 | SHA-256 | 核验 |
| --- | --- | --- |
| 湖北 20241115 供应清单 | `b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a` | 系统表 27,757 行、5,996 个系统、1,078 个标为中选。产品表 7,814 个部件编号。规格型号表 233,369 个品规编号。三张表逐行检查库内原值、行号和处理结果。 |
| 天津国采留档结果表 | `196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e` | 167 条原价逐行逐格核对。164 条报价的 1,078 项中选系统关联核对企业、类别、金额和中选标记。 |
| 湖南正式中选附件 | `b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5` | 核回 Sheet1 第 5 行 G5、5,896.00 元/套与原价格编码。 |

对账总数为 269,107 行。27,020 条系统与部件关联、230,562 条品规与部件关联均核对了关系的两侧原行。覆盖未匹配、作废、重复、既有价格冲突与关联待核。测试还核对冲突双方的原件位置，以及源文件重放和摘要不符时的处理。留档原件按摘要保存在本地证据目录的 `archived/`。 [湖北原件](https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx) · [天津公告与结果](https://hc.tjmpc.cn:10128/public/show14438.html) · [湖南公告](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html)

## 正式发布路径

- **按系统查。** 以运营身份复核并发布天津正天合金-聚乙烯类别价 `aj_f627116755ca95eb79f372547034d66a`。从套价搜索打开 5,896.00 元/套与天津 G2，展开 `GH0101003122` 至 `GH0101003129` 八个具体系统。末项的关联依据为湖北 J9734，组成里的股骨柄可进入部件与 GB-6 125mm 品规。另验收 `GH0101003117` 未中选及配件在只有套价证据时显示「单价未披露」。
- **按产品查。** 部件编号 `cc20e421-0a13-11ea-99e3-fa163e0a8baf` 直接命中股骨柄。部件价 `cp_hb_gh_hd2024_1_9734` 为 2,600.00 元，回查湖北系统表 AA9734，计价单位和适用期逐项标明「未披露」。GB-6 125mm 品规可回到这条部件价。先发布同一部件与报价、稍后发布组成关联的验收过程也确认了独立价可查。
- **待核关联。** G24 对应 `aj_2b2651407659802984f94f371be86e04`、5,900.00 元/套。G63 对应 `aj_e153437ff39122ed6911900aefd81b63`、7,111.00 元/套。G167 对应 `aj_da5b9358ca5c416be5999032a41e8c24`、5,432.00 元/套。三条原价和证据均可查询，治理对账保留待核原因，公开页面显示「暂无已核验的具体系统」。
- **可见性与迁移。** 隔离 PostgreSQL 18 中，待审与已复核未发布时两个入口均读不到目录样例。发布后，应用角色可读正式视图，读取治理区和写入正式区均被拒绝。新库迁移、007 老库升级、并发和重复执行 008，以及原先直接执行 008 的迁移登记均已验证。旧湖南编码 `aj_8ccf6bc8657afcaaa14a3a3e901056fc` 在 Web 详情与小程序分享继续返回原价和 G5。

## Web 与小程序 VI

采用 JieLabVI 3.0.0 固定提交 `80b8c697dc222e0de09b91055b076944e602e73f` 的浅色主题与正式短字标 `assets/brand/english-short-light.svg`。两端字标字节一致，SHA-256 为 `53151c6e0ba888afd1402708f2be000b4b03f7dc535f147e1837bdac010547c0`。展示宽 84 px，保留原比例，外留白 14 px。 [JieLabVI 3.0.0](https://github.com/liunoly-design/JieLabVI/tree/80b8c697dc222e0de09b91055b076944e602e73f)

| 语义 | 采用值 |
| --- | --- |
| 布局背景 / 容器 | `colorBgLayout #F8FAFC` / `colorBgContainer #FFFFFF` |
| 正文 / 次级文字 | `colorText #1E293B` / `colorTextSecondary #5A6A7F` |
| 主操作 / 按钮文字 / 链接 | `colorPrimary #286BCC` / `colorTextLightSolid #FFFFFF` / `colorLink #286BCC` |
| 控件边框 / 次级边框 | `colorBorder #71839B` / `colorBorderSecondary #CCD8E7` |
| 加载与空结果 / 错误 / 更正提醒 | `colorInfo #286BCC` / `colorError #B42332` / `colorWarning #895100` |

Web 在 Chrome 桌面与 390 px 视口实际操作。两条路径均从首页进入，通过治理发布后的隔离库查看价格和原件坐标。延迟请求时显示加载反馈，零命中和查询错误有分别可读的提示；另验证实际 HTTP 500 的错误页。

小程序以官方 WXML/WXSS 编译结果核对模板和样式，通过 `miniprogram-simulate` 运行页面处理逻辑并访问同一正式目录 API。Chrome 390 px 预览用于核对编译后模板的布局、字标和状态配色。小程序当前项目的 `touristappid` 被微信开发者工具 CLI 拒绝，IDE 授权请求超时，本次证据来自编译模板和运行模拟。

本地证据目录为工作树中的 `.orth-data/issue-26-evidence/`。其中包含两端首页、加载、空结果、错误、八个系统、组成和 2,600 元报价截图，以及日志与三份原件。

## 回归与复审

- `npm test` 共 52 项通过，0 项跳过。另单独执行 #4 品规追溯与 #6 地区执行价测试，共 16 项通过。测试使用湖北原件、深圳原件、药监局历史原件和采购政策留档。
- `npm run typecheck` 和应用、目录 Worker、治理 API、运营 Web、通用 Worker 的构建均通过。构建后的应用用隔离库打开目录并读取正式字标。将目录 Worker 构建复制至独立目录后，复跑原件摘要和重放。
- 代码规范复审后补全冲突双方来源位置、目录 Worker 自带的证据文件和 Web 共用的适用期展示。规格复审后补全小程序的报价层级、类别价关联依据以及天津逐条关联复算。
