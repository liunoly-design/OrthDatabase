# #33 补验 · 产品档案固定字段

本次以 `5fc06b79d45375b3ac08f588d257058604aea65e` 为实现基线，延续本机 `codex/orth-ui-33-product-materials`。字段清单以 #27 更新后的「产品档案固定字段与空值展示」为准。旧原型仍用来对照布局与交互。 [父规格 #27](https://github.com/liunoly-design/OrthDatabase/issues/27?plain=1)

## 验收项目

| 场景 | 实测内容 |
| --- | --- |
| 基本信息、注册证、现行／历史编码 | 基本信息、证书详情和各编码体系保留固定行。证书版本、有效期、停用日缺证时原位显示「—」。旧响应中的已发布证号可回看，状态未证实的证号保留在证照区。 |
| GB-6 148 mm 无 UDI | 15 项业务字段及附加的公开登记字段保留原序，上级包装表有四个列头与记录空态。没有具体 UDI 记录和链接。 |
| 股骨柄部件无医保 | 现行、历史及通用分类三组仍可见。GB-6 125 mm 的已发布 7 位三级分类码为 `C034401`，20 位汇总代码为 `C0344011071414501884`，两个字段分列。 |
| 医院、集采、产品资料和厂家 | 无医院、无独立报价与无附件各保留固定字段。湖北原价格编号 `cp_hb_gh_hd2024_1_9734` 保留具体股骨柄部件名称、金额 2,600.00 和「计价单位未披露」。关联证照、厂家、医保编码和价格详情沿用固定字段。 |
| 旧接口和特殊值 | 响应缺键、部分缺值、整组空或空数组均有测试。0 和布尔「否」保留，确定不适用的联盟字段可显示「不适用」。测试核对了仅有旧注册证号时无错误链接，也核对运营证据未渲染到客户页面。 |
| 预检与补录 | UDI 原始字段落位和客户字段均使用「企业货号或编号」。隔离演练用相同对象及公开版本重发一个已审核货号，核对 UDI 页签字段位置和链接。医保预检区分可公开的字段与来源核验值。 |
| 浏览器 | Chromium 桌面 1440 px 和窄屏 390 px。核对字段顺序、空表列头、桌面键盘、从关联档案返回原页签，再返回原检索第 2 页。 |

已发布资料缺失的场景直接使用原 #33 真实回放数据。医院专用机构码、发布主体、厂家官网、部分包装数量和证书有效期等，本地样本没有相应的已核发布值，验收检查其固定空位。版本、层级、数量、企业身份等字段沿用已审核投影。

## 独立验收入口

| 入口 | 地址 |
| --- | --- |
| 实际客户首页 | [耗材查询入口](http://127.0.0.1:45313/) |
| 无 UDI 的真实品规 | [GB-6 148 mm · UDI 档案](http://127.0.0.1:45313/catalog/archive/product_spec/gh-hd2024-1/7d1cd76c-da96-11e9-953f-fa163e0a8baf?tab=udi) |
| 无医保的真实部件 | [股骨柄 · 医保档案](http://127.0.0.1:45313/catalog/archive/component/gh-hd2024-1/cc20e421-0a13-11ea-99e3-fa163e0a8baf?tab=insurance) |
| 有数据的真实样例 | [GB-6 125 mm · 医保](http://127.0.0.1:45313/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=insurance) · [湖北部件原价](http://127.0.0.1:45313/catalog/quotes/cp_hb_gh_hd2024_1_9734) |
| 现有运营预检 | [药监 UDI](http://127.0.0.1:45312/ops/udi) · [医保采集](http://127.0.0.1:45312/ops/nhsa) |

本机验收证据在 `.orth-data/fixed-fields/`。构建在该目录内的独立副本完成，服务指向本票克隆库 `orth33_fixed`。运行 `bash .orth-data/fixed-fields/build.sh` 和 `bash .orth-data/fixed-fields/start.sh` 可恢复独立入口。证据路径含 `screens/`、TDD 红绿日志、Chromium 脚本和检查日志。

## 复验步骤

1. 从客户首页搜索 GB-6。打开 148 mm 的 UDI 页签，核对固定字段和包装列头。依次打开医院、集采、资料和证照页签，核对对应空位。打开股骨柄部件的医保页签，再与 125 mm 的已发布医保字段对照。
2. 在桌面 Chromium 用键盘切换页签。在查询第 2 页打开档案，从关联档案逐级返回，核对回到原页签和原查询页码。以 390 px 宽度重复打开 UDI、医保、医院与资料档案。
3. 以本机隔离运营账号打开「药监 UDI」。在预检中查看「企业货号或编号」的落位。补录并发布验收数据后，回到同一客户对象。脚本会逐项比对发布前后的标签、值和链接。已发布的演练记录也可以直接查看。 [隔离演练 UDI 档案](http://127.0.0.1:45313/catalog/archive/udi/nmpa/udi_3f1b65f55925e5d517caccb71f1caef4?tab=udi)
4. 在本机工作树运行下列命令可重跑 Chromium 验收。每次完整运行会在隔离库创建新的演练记录。只检查客户页面时可设置 `CATALOG_FIXED_BROWSER_PUBLISH=0`。

   ```sh
   source .orth-data/evidence/local.env
   node .orth-data/fixed-fields/browser.mjs
   ```

## 检查结果

| 检查 | 结果与本机证据 |
| --- | --- |
| TDD | PASS。红灯复现整组无 UDI 时缺少固定字段，补齐后五项定向测试通过。见首项红绿日志 `tdd-red.log`、`tdd-green.log` 及最终 `regression-verified.log`。 |
| Chromium | PASS。19 张验收截图，页面 JavaScript 与 CSP 错误均为 0。见 `browser-verified.log` 和 `screens/01-148-udi-desktop.png`、`screens/12-148-udi-mobile.png`、`screens/16-operator-ref-placement-empty.png` 至 `screens/19-customer-after-ref.png`。 |
| 类型检查 | PASS。主项目、小程序、客户 Web 与运营 Web 通过。见 `types-verified.log`。 |
| 五入口构建 | PASS。worker、catalog-worker、operations、governance、application 均通过。见 `build-summary.log`。 |
| 全量回归 | PASS。102 项通过，0 失败，0 跳过。见 `regression-verified.log`。 |
| 规格与代码规范审查 | PASS。复审覆盖医保 7 位与 20 位分类、历史价格计价对象、旧响应弱证号和证照状态。 |
