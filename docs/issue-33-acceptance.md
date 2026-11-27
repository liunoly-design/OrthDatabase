# #33 注册证、厂家、医院和产品资料汇总

工作树 `/Users/mac/Documents/OrthDatabase-ui-33`，分支 `codex/orth-ui-33-product-materials`，基线 `c69bd8890ffbd973c482212aa7f9a6dd05686f71`。真实回放库与演练库使用本票独立 PostgreSQL 实例，应用和运营各走正式 Web 与 API。 [工单 #33](https://github.com/liunoly-design/OrthDatabase/issues/33) · [父规格 #27](https://github.com/liunoly-design/OrthDatabase/issues/27)

## 逐项验收

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 注册证与版本 | PASS | 125 mm、148 mm 和股骨柄部件分别显示 `国械注准20173130995`、证书产品名称「髋关节假体」、证书版本及有效期固定字段。已收录材料仅能核对号码、名称与注册人，版本和有效期显示空态。药监 UDI 公开第 6 版仍在 UDI 档案。旧证 `国械注准20173460995` 走部件证照，125 mm 和 148 mm 的对应档案各守审批范围。隔离演练证照显示 R1／R2、适用对象和录入的有效期，名称更正同时影响查询与档案。 |
| 厂家角色及编码 | PASS | 125 mm、148 mm 分别核对医疗器械注册人和医保耗材企业。部件按产品表核对申报企业与注册人。生产企业没有真实直接证据时相应位置留空，演练另发独立生产企业并可回查。125 mm 的 REF 为 `C25810125`，148 mm 与部件显示「暂无已核验厂家编码」。 |
| 产品资料关联与发布 | PASS | 在运营端选中精确对象、填写资料版本、上传并打开客户落位预览。三类文件均完成隔离发布，客户从资料汇总可下载并浏览关联档案。Chromium 原生 PDF 预览、PNG 预览和下载原字节一致均实测。照片绑定同对象的已审核证书版本。 |
| 拒绝、失败与权限 | PASS | 缺文件在表单提示，截断 PNG 返回 400。匿名访问运营及私有文件返回 401。客户访问草稿、驳回文件、被替换文件和另一品规或部件的文件返回 404。关联版本变化、并发重试、证书换版、同版重发及关联再撤销专项有接口断言。 |
| 医院范围与金额 | PASS | 真实 125 mm、148 mm 和部件档案均为空。隔离浏览器演练通过实际采购记录，保留医院主体码 `0000123` 和「采购包总价」`52600.00` 元。隔离接口另核执行日期及「单价」原单位 `元/件`。错医院、错对象、E 号价格公示、采购包总价填写单价单位均受阻。运营核对来源原件和适用范围，客户仅能看到放行的业务值与另行批准的公开出处。 |
| 查询和价格回归 | PASS | 十四列表头按既定顺序，十个字段筛选及关键词入口可用。从查询第 2 页进产品和厂家，再返回原档案标签与原查询页。湖北部件原价格 ID `cp_hb_gh_hd2024_1_9734`、湖南旧分享 `aj_8ccf6bc8657afcaaa14a3a3e901056fc` 和小程序公开读契约通过。 |
| 原型、组件与窄屏 | PASS | 从 `review.html` 进入 `index.html` 与 `governance.html` 对照正式页。在 1440 px 和 390 px Chromium 核对 Ant Design 6.7.2、JieLabVI、分栏及窄屏布局。客户与运营 390 px 页面宽度均为 390 px。截图和浏览器记录可在本机复查。 |

## 样本与验收边界

- 湖北官方工作簿 SHA-256 为 `b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a`。真实回放经运营复核包 `6284cd0a7267e4efc63a2b9a995e7fc84fc8fbcf6cb1502945ed6f46f0e6dffb` 发布。产品表第 5840 行支持本部件证照，规格型号表第 99456、99465 行分别定位 125 mm 和 148 mm。 [湖北发布公告](https://hbyxjzcg.cn/work/show25003.html)
- 125 mm 的国家药监公开 JSON 原件通过运营 UDI 核验，关联事项为 `hc_140ac8ddac2b91327c8d2189e9bd2ca0`，核对最小销售单元 `06921814258644`、型号规格和 REF。现证产品名称与 UDI 版本字段分别展示。 [国家药监公开详情](https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=13cb40c7-1482-48c6-b89d-fc4d92346250)
- 烟台 Q2 公示的股骨柄条目列天津正天和 2,600 元，另一张价格公示序号 19 的 2,600 元对应一组 E 号规格，两表均缺精确 GB-6 规格对应的医院采购或执行证据。仅作为负向核验，真实库医院档案空态。 [烟台 Q2 公示](https://www.yantai.gov.cn/col/col66948/art/2026/art_6976e1e821c64d7884a767e94b93a855.html) · [烟台规格公示](https://www.yantai.gov.cn/col/col43245/art/2026/art_29245ba4060c4ca0948f6e1974061dd8.html)
- 证书原件、有效期、三类文件及医院正例没有可用于本次公开验收的真实原件或采购执行记录，正向通过单独演练库完成。文件上限为 8 MiB。同一对象版本的说明书、手册各保留当前批准件，注册证照片按证号及批准版本绑定。对象或适用证书版本变更后重新核验资料，旧条目仍可供运营回查。医院证据由运营逐项核对，录入时校验同院及精确对象标识。

## 复测入口

| 入口 | 本机地址 |
| --- | --- |
| 原型验收索引 | [review.html](http://127.0.0.1:45304/review.html) |
| 真实 GB-6 125 mm | [产品资料汇总](http://127.0.0.1:45303/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=materials) · [医院档案](http://127.0.0.1:45303/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=hospital) |
| 真实 GB-6 148 mm 与部件 | [148 mm 空态](http://127.0.0.1:45303/catalog/archive/product_spec/gh-hd2024-1/7d1cd76c-da96-11e9-953f-fa163e0a8baf?tab=materials) · [股骨柄部件](http://127.0.0.1:45303/catalog/archive/component/gh-hd2024-1/cc20e421-0a13-11ea-99e3-fa163e0a8baf?tab=materials) |
| 演练客户 | [三类资料](http://127.0.0.1:45309/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=materials) · [医院采购演练](http://127.0.0.1:45309/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=hospital) |
| 演练运营 | [产品资料审核](http://127.0.0.1:45308/ops/materials?target=hc_140ac8ddac2b91327c8d2189e9bd2ca0) |
| 原价格回查 | [湖北部件价格](http://127.0.0.1:45303/catalog/quotes/cp_hb_gh_hd2024_1_9734) · [湖南旧分享](http://127.0.0.1:45303/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc) |

本机 `.orth-data/evidence` 中留存截图、TDD 红绿日志、原件复跑日志、浏览器断言和启动脚本。先后运行 `bash .orth-data/evidence/run-local.sh` 和 `bash .orth-data/evidence/run-demo.sh` 可恢复上述本机服务。演练运营账号存于同目录本机环境文件。

## 双轴复审

- 规范轴复审批准事务、目录及关联锁顺序、发布角色、公开投影和文件路径。修正编码关联撤销后的旧版本重现、公开字段与运营证据边界、同号更名旧词检索及医院完整对象键。
- 工单轴复审客户落位预览、证照和产品层级跳转、企业落列、医院适用证明及查询返回。补上与客户共用的产品文件展示、不超出公开范围的证照和厂家出处，以及部件到已发布品规的入口。

## 检查结果

- 全量回归 83 通过、0 失败、0 跳过。加载湖北、深圳及药监历史原件，另验证旧库迁移和小程序公开读模拟。
- 类型检查通过。governance、operations、application、worker 和 catalog-worker 五个入口均构建通过。
- Chromium 的主要浏览器证据为 `browser-final.log`、`browser-hospital-final.log` 和 `screens/`。核对了 PDF 原生预览、同名对象隔离、三类文件、系统经部件到五个品规、真实医院空态及隔离医院采购。客户与运营页 JavaScript 和 CSP 错误为 0。
- 连续运行整链脚本时，医院纠错后的提交偶有浏览器事件等待超时。独立打开运营工作台复验，错规格预检返回 400，改为 125 mm 后创建预览返回 201，确认发布返回 200。
