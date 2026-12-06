# 本地数据更新程序

每个来源有独立的 Python 入口。打开[来源清单](来源清单.md)，按发布单位或数据栏目选取程序。国家药监局 UDI、国家医保编码、国家骨科集采、京津冀联盟、省级招采以及已归档的独立发布方分别保留入口。同一网站发布的不同分页数据也可有独立入口，例如云南耗材与药品目录、宁夏挂网公告与调价目录。

## 查看和运行

以下命令从项目根目录运行。Python 需要 3.10 或更新版本。部分沿用的专项采集器还使用已有的 requests、lxml 或 PDF 工具。

```sh
python3 .orth-data/更新程序/sources/national-orthopedic.py --plan
python3 .orth-data/更新程序/sources/national-orthopedic.py
python3 .orth-data/更新程序/sources/national-orthopedic.py --check
python3 .orth-data/更新程序/sources/nmpa-udi-packages.py --native update-day YYYY-MM-DD
python3 .orth-data/更新程序/sources/yunnan-consumables.py --native snapshot --snapshot YYYY-MM-DD
```

- `--plan` 离线显示官网入口、出处及专项程序的名称和参数。来源清单中的「公开栏目和附件」可直接运行，默认只处理登记的栏目入口，并跟随最多 20 篇公告、120 个附件。可用 `--url` 指定同一发布方另一页，用 `--max-notices`、`--max-attachments` 调整范围。
- `--native` 复用该来源已存的分页、下载或核验程序。参数和适用版本见 `--plan`。页数、行数和价格金额以该来源的专项核验结果为准。例如 UDI 日包复核官方 MD5、解包后的 XML 实数和官网报数。云南同版挂网目录逐页核对官网报数、原始响应与 SQLite 行。
- 仅提供官方网页或经正常入口登录后导出的文件时，用 `--url` 指定公告或附件原始 URL。可用 `--urls-file` 批量导入正常下载链接。用 `--url` 加 `--import-file` 归档已取得的官方文件，需要校对官方原件 MD5 时加 `--md5`。
- 通用程序把原始文件和运行清单写入 `运行归档/来源 ID/`，保存父公告、文件字节数、SHA-256、MD5 和格式检查结果。已有原始文件按哈希保留，各次记录独立。内容格式或公开访问失败写入运行清单，遇到 HTTP 401、403、429 或明确访问验证时停止这次采集。
- `--check` 离线复算该入口的文件哈希和字节数。通用归档的文件完整性或 PDF 页数核验仅代表原件读取结果。公告报数与价格行对账仍由对应专项脚本或逐表核验产出。
- 已经完成的一次性采购公告以已知官方链接、下载及手工导入入口续存。部分发布渠道的明细入口由网页动态生成或需要账号授权，先用正常网页取得公开链接或有权限的导出，再交给该来源程序。程序不会配置定时运行。

## 保存新增来源的更新程序

将新发布方的原件、官方 URL 和核验记录一起归档。来源首次归档后运行以下命令，重建索引和独立入口。这个命令只读本地出处并写入程序目录，不发起网络请求。

```sh
python3 scripts/source-updates/build_catalog.py
```

有稳定的公开栏目或分页接口时，将入口登记到项目的 `scripts/source-updates/channels.tsv`。已有能接续运行的专项脚本，在 `native.tsv` 记录脚本、参数和适用版本。防止跨源混用的主机依据记录在 `allowed.tsv`。其余发布方从 UDI、医保编码、国采、省级四区的归档说明及指定的原始出处清单发现。商业转载、镜像和仅供检索的线索保留在原查证记录中。每次新增来源，都同步运行生成程序并离线检查新入口的 `--plan`。

## 采集进度看板

用下面的命令启动本机更新服务，再打开 [进度总览](http://127.0.0.1:18765/)。

```sh
python3 scripts/source-updates/serve_progress.py
```

「地方执行档案」按省份和医保耗材类别显示价格覆盖。绿色表示该类已有核实价格。省级目录中没有国采或联盟标记的价格按省采口径显示，具体金额类型沿用原表，例如挂网价、医保支付限价。只核到政策公告或混合工作簿金额的格子显示「待核」。同格可以有多种采购来源，格内按采购类型显示最近的已核生效日，各来源分别保留自己的日期。

「省级明细」按省列出价格目录和执行来源。可在每个来源里查看原件、已采数量、运行参数和采集代码。接入编码检索的来源可按完整 15、20 或 27 位码查询原表金额和位置。15、20 位码按分类码计，27 位码按具体品规计。每个来源内去重，跨来源不相加。未核到生效日的来源保留待核标识。更新按钮使用已登记的来源程序，公开通用入口先归档公告及附件，有专项解析的来源可直接刷新核验结果。

「国采与联盟」的「各地落地日期」保留按轮次查看的执行通知。国家或联盟行显示中选结果公布日，省级格子显示正式生效日和价格口径。同轮同版的中选价由适用地区共用，各地分别保存政策日期。点「运行更新」后，页面显示运行状态和日志。

新增品种或轮次时，在 `进度核验/<项目ID>.json` 登记 `group: "category"`，用 `matrix_round` 指定列标题，并提供 `procurement` 字段。最少填写 `scope`（`national` 或 `alliance`）和 `source`（适用范围的官方来源）。联盟需填写 `members`。有正式中选结果公布日时填写 `price_date`（`YYYY-MM-DD`），本地价表尚待补齐但已确认官方发布时可设 `price_confirmed: true`。使用 `update_source: ["已登记来源ID", "item"]` 连接该品种的官方更新程序。

各地执行日期经公告核验后，可在归档根目录的 `地方执行核验/<省份>.json` 写入记录数组。每条填 `area`、`rounds`（轮次 ID 数组）、`url` 和 `effective_on`（`YYYY-MM-DD`）。可附 `evidence`（归档相对路径）与 `note`。有明确执行日时默认 `effective`，仅核到部分适用品规用 `partial`。有执行公告但日期待核用 `announced`，公告明确本轮未跟进用 `provincial`，后两种不填 `effective_on`。同一省份和轮次只留一条新增记录，可覆盖随看板提供的初始记录。公告日期、提前挂网日和备货日期分别保留在来源记录里。核验后重建看板即可显示。

## 骨科集采增量补采

打开「集采明细」，在对应轮次的「补采与日志」中点「补采本项」。程序只读取登记的公告和该轮次匹配的公开栏目记录。复用已保存的文件，同一 SHA-256 的原件只存一份。公告、附件原址、文件哈希、复用结果和访问失败都逐次记录。重复执行时已归档链接直接复用。

```sh
python3 .orth-data/更新程序/orthopedic_delta.py --target trauma-20260908
python3 .orth-data/更新程序/orthopedic_delta.py --target cement-first --receipt 已核原件记录.json
```

项目的最新日志和完整运行历史存于 `.orth-data/national/orthopedic-increments/<项目ID>/`。看板直接读取新附件和补采日志，新附件先显示「待明细核验」。完成同版、同口径对账后，以 `--receipt` 登记 `id`、`status`、`official`、`collected`、`unit`、`note`、`evidence` 和 `files`。每个 `files` 元素填写官方 `url`、归档相对路径 `file` 和实际 `sha256`。登记时检查文件格式及哈希，之后看板更新该项明细数量。完整结果、单批增补和限价分别登记。


归档内的入口是[采集进度看板](../进度看板/index.html)。各来源更新入口成功完成后会重建看板，重建来源清单时也会刷新。打开的本机服务页面会自动读取更新。离线页面可以点「刷新」读取新结果。直接运行旧版专项脚本或手工整理归档时，保存核验记录后可从项目根目录执行以下命令。

```sh
python3 scripts/source-updates/build_progress.py
```

UDI 日增量、27 位综合索引、新疆和云南等已接入项目直接读取本地审计。通用下载保存原件，项目数量以来源审计的业务行对账为准。未接入的项目完成核验后，在 `.orth-data/进度核验/<项目 ID>.json` 存一条记录并刷新。同名项目按 ID 更新。数据变化时原地重生成，已保存的看板链接继续有效。

```json
{
  "id": "new-batch",
  "group": "province",
  "area": "云南",
  "title": "项目或目录名称",
  "version": "发布版次",
  "official": null,
  "collected": 12,
  "unit": "条挂网记录",
  "status": "archived",
  "note": "已核验的批次及金额口径。",
  "evidence": "provinces/云南/example/audit.json"
}
```

`group` 取 `national`、`province` 或 `category`。状态使用 `complete`（已收齐）、`partial`（部分采集）、`difference`（数量有差）、`blocked`（下载受阻）、`pending`（待取得）、`archived`（已核部分来源）。未知数量填 `null`。核验记录路径相对 `.orth-data`，也可填写项目内 `docs/` 下的出处。可选的 `url` 填官方发布页。

价格矩阵按医保耗材分类 C01–C17、C99 和单列的体外诊断试剂显示。骨科可展开查看人工关节、脊柱、创伤与运动医学。全省目录的总量和缺口使用同版同口径对账。

更新省级报数时，在省级项目的核验记录 JSON 加 `"province_price_total": true`。登记已核品类可加 `"price_category": "C03"`，试剂用 `IVD`，骨科子类使用 `C03-joint`、`C03-spine`、`C03-trauma` 或 `C03-sports`。价格归属可用 `price_scope` 登记 `national`、`alliance` 或 `provincial`，省级目录默认 `provincial`。金额字段名称填 `price_field`，正式生效日填 `effective_on`。新增或更正国采与联盟轮次格可加 `"matrix_cell": "云南:joint-20260915"`。同一国采或联盟轮次、版次使用同一个中选结果 ID。
