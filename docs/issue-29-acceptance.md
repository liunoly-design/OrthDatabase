# #29 药监 UDI 独立发布验收

基线为 #28 的 `30164318bc6b324f096087d7b2e6620ca1244a4e`，分支为 `codex/orth-ui-29-udi-catalog`。验收日期为 2026-11-28（北京时间）。 [#29](https://github.com/liunoly-design/OrthDatabase/issues/29) [父规格 #27](https://github.com/liunoly-design/OrthDatabase/issues/27)

## 复测入口

| 入口 | 地址 |
| --- | --- |
| 采集治理 · 药监 UDI | http://127.0.0.1:42902/ops/udi |
| 客户 · 耗材查询 | http://127.0.0.1:42903/catalog/search |
| 客户 · 125 mm 独立 UDI 档案 | http://127.0.0.1:42903/catalog/archive/udi/nmpa/udi_c8b6efeae71c4a7dfa25a011edd314f4 |
| 客户 · 154 mm 独立 UDI 档案 | http://127.0.0.1:42903/catalog/archive/udi/nmpa/udi_bc16f2283db48f7db7e5c47d2f8dfbc8 |

验收启动的是构建后的运营 Web、治理 API 和客户应用，使用工作树自己的 PostgreSQL 18（55429）、`orth_udi29_final`、缓存和附件目录。运营 Web 由本地 Basic Auth 保护，应用和治理分别使用 `orth_application`、`orth_governance` 登录角色，确认由 `orth_publisher` 调用发布函数。

## 真实来源

| 数据 | 核验结果 |
| --- | --- |
| 2026-11-01 药监全量 ZIP | 338,005,180 字节。公告 MD5 为 `d0b12ef66cdbc0048e39a40d065d109f`，SHA-256 为 `0da050ea1845c0d1c9f692f81b01fee65b06747056941a37a47814dbf45d3e90`。预检 998 条、失败 0 条。998 个 DI、XML 成员和 device 序号按顺序与原型样本逐条一致。 [药监下载公告](https://udi.nmpa.gov.cn/download.html) |
| GB-6 125 mm · `06921814258644` | JSON 导出和留档 HTML 的登记版本均为 6，版本发布日期 2022-10-28，GS1，最小销售单元内使用单元数 1，REF `C25810125`，注册证号 `国械注准20173130995`。JSON SHA-256 为 `2c3c6edb9f5c6481c836aaf182e174d9e6965e3cb8f84ad767981643475da98d`。 [药监公开详情](https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=13cb40c7-1482-48c6-b89d-fc4d92346250) |
| GB-6 154 mm · `06921814268520` | 同证、同版本和码制，品规为 `154mm,GB-6`，REF `C25810154`。最小销售单元内使用单元数 1。JSON SHA-256 为 `9ffa92094f3989cdd587e199d4f2232a536b86681d36bd5908d940fa5583feb8`。 [药监公开详情](https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=5fe74b47-ef2d-4fd8-9335-974595d327bf) |

原件和截图位于本工作树的 `.orth-data/evidence/` 与 `.orth-data/attachments/`。完整 ZIP 可从批次回读，详情 JSON 也按收到的字节提供给运营人员。

## 操作路径

1. 从「价格复核」顶部打开「药监 UDI」。选择「官方包」，上传原件与预选 JSON 清单，或复用相同指纹的已上传 ZIP。服务按文件指纹、成员名和 device 序号重读 XML，再逐项比较清单内容。
2. 查询 `06936607368738`、登记版本 1，展开「原始字段与落位」。原件指向 `UDID_FULL_DOWNLOAD_PART1009_Of_1281_2026-11-01.xml` 第 4479 个 device。展开 `storageList` 可核对嵌套业务字段。官方包记录维持待独立核验。
3. 两条 GB-6 分别选择「公开详情」，导入官方 JSON。比对官网页面、版本、DI、品规、证号、REF 和包装。勾选核验并填写说明后点击「确认并独立发布」。两次发布之间，154 mm 仍只在运营入口可查。
4. 访客打开「耗材查询」，输入 `GB-6 154` 并选择「按产品查」，可区分医保品规和独立 UDI。点 UDI-DI 直接进入 UDI 档案。输入历史医保码 `C03440210701011018840000653` 可查旧版已发布品规并看到「历史」标记。
5. 从「按字段筛选」可组合十项字段。编码字段支持完整值，单个关键词输入跨业务字段模糊匹配并优先显示精确值。客户列表固定十四列，品规和产品名独立显示。四个价格列各自保留缺值，沿用已核验国采价。
6. UDI 档案显示登记中的最小销售单元。两条公开详情均未登记上级包装，档案显示空态。实际 PI、原始数据、审核备注和附件下载由运营权限保护。上级包装层级、下级 DI、数量以及嵌套字段的非空分支使用定向接口测试验证。

准备同一份全量 ZIP 的 998 条清单时，可在工作树运行以下命令。原始 ZIP 仍保留在原路径。

```sh
python3 scripts/prepare-udi-intake.py "$NMPA_ZIP" .orth-data/evidence/nmpa-998.json \
  --release 2026-11-01 --advertised-md5 d0b12ef66cdbc0048e39a40d065d109f \
  --registrant 天津正天医疗器械有限公司 --exclude-di 06921814258644 --exclude-di 06921814268520 --limit 998
```

复跑接口测试时，在独立 PostgreSQL 设定 `TEST_DATABASE_URL`。全回归同时提供 `ORTH_TEST_SUPPLY_WORKBOOK`、`ORTH_TEST_SHENZHEN_WORKBOOK` 和 `ORTH_TEST_NMPA_HISTORY_DIR`。构建命令为 `npm run typecheck`，以及 `npm run build:governance`、`npm run build:operations`、`npm run build:application`、`npm run build:worker`、`npm run build:catalog-worker`。

## 浏览器与复审证据

- `04-治理-998条.png` 到 `06-治理-125确认并独立发布.png` 记录正式运营入口、原件位置、嵌套字段和审核结果。三份原件经授权回读的 SHA-256 与上传前一致。
- `07-客户-154独立双行.png`、`07b-客户-四价格列.png` 和 `08-客户-UDI档案.png` 对应查询、横向价格列和独立档案。`09-客户-返回第2页.png` 验证保留「髋关节」和第 2 页。`11b-客户-历史医保档案.png` 记录历史编码。
- Chrome 覆盖桌面及 390 px，核对无结果、无效条件、独立档案、运营抽屉和表格横向滚动。客户页保留原有 nonce CSP，Ant Design 表格测量滚动条时也使用同一 nonce。浏览器复测日志记录零 JavaScript 或 CSP 错误。
- 与原型相比，治理分类分组使用真实完整药监编码。客户独立编码框接受完整值，部分码由关键词查询。UDI 证书产品名称、医保分类和四类独立价格保留证据空态。两条详情的无上级包装空态已在浏览器验证，非空包装只在隔离接口测试中验证。
- 规范和规格两轴分别审查了 ZIP 溯源、版本和审核留痕、证书来源、查找顺序、历史标签、缺值及 VI。修正后重新执行定向与完整回归。
- 完整回归 73 项通过、0 项跳过。类型检查和五个目标的构建通过。短时停止隔离治理 API 时，治理入口返回 502，客户仍可读取已发布 UDI。
