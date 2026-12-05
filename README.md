# 骨科集采查价

从官方结果表导入产品系统中选价，在 Web 后台对照原表、确认复核并发布，然后通过用户 Web 和微信小程序共用的公开 API 查价。两套系统共用 [价格发布契约 v1](contracts/price-v1.md) 和 PostgreSQL，使用独立的运行登录。

## Web 查询与档案规格

首页从「骨科耗材查询」进入 Ant Design 目录查询。查询表、档案、四类价格口径与组件行为以 [Web 查询与档案规格](docs/web-catalog-search-and-archive.md) 为准。厂家、产品、注册证和医保编码的使用路径见 [档案使用说明](docs/catalog-archives.md)。验收与开发过程见 [开发记录](docs/development-log.md) 和 [#26 联合验收](docs/issue-26-acceptance.md)。

## 真实样本

原表是湖南省医疗保障局发布的湘医保函〔2024〕48 号附件 1。工作簿标题为《国家组织人工关节集中带量采购协议期满接续中选结果》。`Sheet1` 第 5 行为天津正天医疗器械有限公司，合金-聚乙烯类髋关节产品系统，价格格 `G5` 为 5896。按采购文件 GH-HD2024-1 正文第 24–25 页的产品系统报价规则记录为 **5896.00 元/套**。湖南执行通知明确自 2024-10-15 执行并包含伴随服务费。 [湖南执行通知](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html) · [官方原表](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/33458275/files/0ac80457057341528553dae98aee88b0.xls) · [采购文件](https://ylbzj.qdn.gov.cn/xwzx_500425/tzgg_5823021/202405/P020240501382474157441.pdf)

`samples/hunan-joint-results.xls` 是原表字节快照，SHA-256 记录在同目录清单中。导入器从原表读取所选行的金额、产品系统和申报企业，从清单读取官方链接、地区与执行口径。工作簿按哈希留档，候选与发布状态存在 PostgreSQL。[发布快照](samples/hunan-joint-results.published.json) 提供双方可复用的期望响应值。

### 两地政策与执行价

`/procurement` 和 [公开查询 API](contracts/procurement-v1.md) 支持按品类、地区、采购轮次和日期核对政策节点及已发布的执行价。迁移 007 登记已核查的政策。价格用原表经 Worker 采集，复核发布后即可查询。

- 湖南的湘医保函〔2024〕48 号第二节给出 **2024-10-15** 执行日，第一节第（三）项确定含伴随服务费。附件 1 的 `Sheet1!G5` 为 **5896.00 元/套**。 [湖南通知](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html) · [湖南附件 1](https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/33458275/files/0ac80457057341528553dae98aee88b0.xls)
- 福建的闽医保〔2024〕73 号第二节明确 **2024-10-12** 执行，第五节明确按含伴随服务费的中选价挂网。福建附件 PDF 第 1 页序号 1 核对中选企业和产品系统类别。所引用的国家正式结果附件表中，序号 1 的中选价格列，即表头计为第一行的 `G2`，为 **5896.00 元/套**。两地单位依据均为 GH-HD2024-1 采购文件正文第 24–25 页的产品系统类别报价规则。 [福建通知](https://ybj.fj.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/t20240918_6523431.htm) · [福建附件](https://ybj.fujian.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/P020240918628974592265.pdf#page=1) · [国家正式结果表](https://hc.tjmpc.cn:10128/public/show14438.html) · [计价规则](https://www.nhsa.gov.cn/module/download/downfile.jsp?classid=0&filename=b7cee42cfccc4c8a8a947ee4891606a0.pdf#page=26)

```sh
npm run start:worker -- samples/hunan-joint-results.json samples/hunan-joint-results.xls
npm run start:worker -- samples/fujian-joint-results.json
```

在运营 Web 分别复核、发布两条候选。离线导入福建样本时，用 `gzip -dc samples/national-joint-results.html.gz` 将国家结果表的原始字节写入临时 HTML，再把路径作为 Worker 的第二个参数。清单校验内嵌结果表的原始 UTF-8 字节哈希，页面会话字段不计入哈希。以下查询返回福建执行价及其地方政策；将日期改为 `2024-10-15` 可查询两地价格。

```sh
curl --get 'http://127.0.0.1:3000/api/v1/procurement' \
  --data-urlencode 'category=人工关节' --data-urlencode 'round_id=GH-HD2024-1' \
  --data-urlencode 'date=2024-10-12'
```

### 治理 Skill 验收

项目 [数据治理 Skill](.agents/skills/orth-price-governance/SKILL.md) 说明如何从官方公告、附件和供应清单生成候选，并交给运营复核。实际样本使用湖南正式结果和执行通知，补充湖北省公共资源交易中心发布的同轮次供应清单。湖南原表仍按企业与产品系统类别计价。选取同价的供应系统 `GH0101003129` 核对部件组成和注册证关联。其股骨柄的注册证号为 `国械注准20173130995`，可定位到 `系统表!B9734,K9734,Q9734`。 [湖北供应清单公告](https://hbyxjzcg.cn/work/show25003.html) · [官方补充原表](https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx)

新旧证照、27 位医保码及已核验 UDI-DI 的查询、复核发布和湖北、深圳及国家药监局真实验收见 [品规追溯契约](contracts/specification-v1.md)。

下载补充工作簿并核对 [治理样本清单](samples/hunan-joint-governance.json) 中的 SHA-256。在空的开发库中运行下方命令，然后从运营 Web 下载留档、比对候选、复核并发布。在已有首条价格的开发库中，按 Skill 的追加证据流程填写 `change`。

```sh
npm run start:worker -- samples/hunan-joint-governance.json samples/hunan-joint-results.xls /path/to/official-supply.xlsx
curl -i http://127.0.0.1:3000/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc/evidence
```

独立进程联调用例默认使用仓库内的真实湖南中选表和类别组成证据。设置 `ORTH_TEST_LIVE_HUNAN=1` 可由 Worker 直采湖南中选原表。设置 `ORTH_TEST_SUPPLY_WORKBOOK=/path/to/official-supply.xlsx` 可用留档原表和供应清单一起核对组成、标识和公开版本。冲突和官方更正场景使用隔离测试库中的演练副本。

## 数据库分权

| PostgreSQL 运行角色 | 授权 |
| --- | --- |
| `orth_governance` | 读取官方信源、采集任务和候选，记录复核结果，读取正式区的候选发布状态和发布人。兼容手工导入入口沿用此登录，进入与 Worker 相同的采集流程。医保采集可登记只读原件证据、写入预检行并更新批次预检和留档状态。 |
| `orth_worker` | 登记官方信源和采集任务，读写导入所需候选字段。 |
| `orth_publisher` | 通过 `orth_catalog.publish_price` 和 `orth_catalog.publish_specification` 事务发布已复核候选和证据。 |
| `orth_application` | 通过正式发布视图只读查价、品规追溯及政策与执行价。应用账号、Web 访问密钥摘要、会话与收藏保存在独立的 `orth_app`，反馈通过受限入队函数提交。 |

## 本地复现

需要 Node.js 24 和 PostgreSQL。用迁移账号连接开发库，在初始化时创建四个权限组。迁移账号需要建 schema 和角色的权限。升级 Issue #2 的库时，迁移账号还需要拥有原 `public` 模式下的两张表。迁移保留已有候选和已发布记录，用新角色授权替换旧表授权。已有执行日期超出公元 0001 至 9999 年时，迁移会报错并回滚。

```sh
npm ci
export DATABASE_URL='postgresql://localhost/orthdatabase'
npm run migrate
```

上例使用 PostgreSQL 本地默认登录，按实际迁移账号填写 `DATABASE_URL`。再在 `psql` 中用有角色管理权限的账号配置四个独立登录。开发库如有单独的连接权限策略，同时为四个登录授予该库的 `CONNECT`。

```sql
CREATE ROLE orth_governance_login LOGIN IN ROLE orth_governance;
CREATE ROLE orth_worker_login LOGIN IN ROLE orth_worker;
CREATE ROLE orth_publisher_login LOGIN IN ROLE orth_publisher;
CREATE ROLE orth_application_login LOGIN IN ROLE orth_application;
\password orth_governance_login
\password orth_worker_login
\password orth_publisher_login
\password orth_application_login
```

## 独立运行

在不同进程启动以下入口。将示例连接串里的密码替换成实际值并按 URL 规则编码。治理 API 和 Worker 使用同一个绝对留档目录，跨主机部署时将同一存储挂载给这两个进程。

治理 API 使用治理和发布两个数据库登录。运营账号在这个进程中配置，复核和发布以该运营用户名留痕。

```sh
export ORTH_GOVERNANCE_DATABASE_URL='postgresql://orth_governance_login:PASSWORD@localhost/orthdatabase'
export ORTH_PUBLISHER_DATABASE_URL='postgresql://orth_publisher_login:PASSWORD@localhost/orthdatabase'
export ORTH_OPERATOR_USER='reviewer'
export ORTH_OPERATOR_PASSWORD='填写运营账号密码'
export ORTH_DATA_DIR="$PWD/.orth-data"
npm run start:governance
```

运营 Web 把登录请求和操作交给治理 API，使用服务端配置的 API 地址。浏览器在 HTTP Basic 登录提示中输入运营用户名和密码。两个服务默认绑定回环地址。跨主机通信和对外入口应使用 HTTPS，治理 API 应部署在受限网络。

```sh
npm run build:operations-web
ORTH_GOVERNANCE_API_URL='http://127.0.0.1:3001/api/governance/v1' ORTH_APPLICATION_API_ORIGIN='http://127.0.0.1:3000' npm run start:operations
```

`ORTH_APPLICATION_API_ORIGIN` 用于在已发布候选和用户反馈中显示公开回查链接，可省略。治理 API 提供 `/api/governance/v1/sources`、`/tasks`、`/candidates` 和候选的附件、复核、发布路由。

采集 Worker 每次运行处理一份清单指定的价格明细位置。省略本地原表路径时从清单的官方附件地址下载，离线回放时可在命令末尾加上 `samples/hunan-joint-results.xls`。两种模式都核对清单中的 SHA-256。清单读取并校验通过后登记独立任务，重复导入复用原价格编码。任务登记前的清单错误由 Worker 写入进程日志。Worker 异常退出后，运营端会标记中断的任务，重新执行会生成新任务。可从外部调度器定时执行同一入口。

```sh
export ORTH_WORKER_DATABASE_URL='postgresql://orth_worker_login:PASSWORD@localhost/orthdatabase'
export ORTH_DATA_DIR="$PWD/.orth-data"
npm run start:worker -- samples/hunan-joint-results.json
```

湖南人工关节接续的公告巡查、省级台账和接口验收范围见 [#10 采集巡查与省级摸排](docs/issue-10-acceptance.md)。
应用 Web、运营、治理和采集合流的旧库升级与隔离浏览器验收见 [采集治理与 Web 联合验收](docs/collection-web-integration-acceptance.md)。

### 医保采集与逐行预检

在运营 Web「医保采集数据」打开 `/ops/nhsa`。登记公告、版本和原件链接后，选择国家医保公开分类 PDF（20 位汇总）或湖北历史供应 XLSX（27 位品规，含「规格型号表」），原件上限 32 MiB。批次版本使用 `YYYYMMDD` 或 `YYYY-MM-DD` 的发布日期，当前规则以医保 20261120 与湖北 20241115 版表头为基线。治理 API 主机需要 Poppler 的 `pdftotext` 命令读取 PDF 的文字层。部署的反向代理需允许 44 MiB 的 JSON 请求体及最多 240 秒的预检响应时间。

预检生成可分页的逐行落位，显示原件定位、缺失和冲突。确认留档后可从信源、批次或记录 ID 回查。相同来源、版本与文件指纹复用批次和记录；医保 PDF 的公告 MD5 缺失或不一致时，保留实收文件并标明待核。留档数据和待关联记录留在治理系统。

### 数据应用系统

应用服务同时提供访客 Web 和查询 API，使用自己的数据库登录。应用默认监听 `127.0.0.1:3000`，治理 API 和采集 Worker 暂停时仍可查到最后一次发布的价格事实。

```sh
npm run build:catalog-web
ORTH_APPLICATION_DATABASE_URL='postgresql://orth_application_login:PASSWORD@localhost/orthdatabase' npm run start:application
```

#### Web 用户中心

客户通过 `/register` 和 `/login` 使用邮箱验证码，成功后回到指定的站内查询或档案。先执行数据库迁移，再设置应用服务的 `ORTH_WEB_ACCOUNT_ORIGIN`。HTTPS 环境填完整公开 origin，省略末尾斜杠，并使用独立于运营 Web 的主机名。本机演练可用 `http://127.0.0.1:3000`。生产会话使用 Secure、HttpOnly Cookie，默认有效期 8 小时，可通过 `ORTH_WEB_SESSION_SECONDS` 配置为 60 至 86400 秒。

邮箱启用时同时配置以下环境变量，并通过服务密钥配置传递令牌和验证码密钥。

| 变量 | 用法 |
| --- | --- |
| `ORTH_WEB_EMAIL_DELIVERY_URL` | 邮件服务的 HTTPS POST 端点。请求使用 `Authorization: Bearer …` 和 JSON `{from,to:[email],subject,text}`，2xx 视为接受发信。 |
| `ORTH_WEB_EMAIL_DELIVERY_TOKEN` | 生产发信令牌。 |
| `ORTH_WEB_EMAIL_FROM` | 发信服务已验证的发件邮箱。 |
| `ORTH_WEB_EMAIL_CODE_SECRET` | 同一环境各应用实例共用的独立随机密钥，至少 32 字节。轮换会使未使用的验证码失效。 |
| `ORTH_WEB_EMAIL_CODE_SECONDS` | 验证码有效期，默认 600 秒。 |
| `ORTH_WEB_EMAIL_RESEND_SECONDS` | 同一邮箱两次请求的最短间隔，默认 60 秒。 |
| `ORTH_WEB_EMAIL_WINDOW_SECONDS` | 请求限流窗口，默认 3600 秒。 |
| `ORTH_WEB_EMAIL_MAX_EMAIL_REQUESTS` | 每个邮箱在窗口内的请求上限，默认 5 次。 |
| `ORTH_WEB_EMAIL_MAX_SOURCE_REQUESTS` | 每个来源地址在窗口内的请求上限，默认 30 次。通过反向代理部署时用 `ORTH_FEEDBACK_TRUST_PROXY` 指定受信任代理地址范围。 |
| `ORTH_WEB_EMAIL_MAX_ATTEMPTS` | 单个验证码的错误尝试上限，默认 5 次。 |

没有配置发信服务时，已有访问密钥仍可通过 `/account` 使用。每次签发创建独立应用账号。密钥仅在签发时输出，请保存在权限受限的文件并通过受控渠道交给对应读者。

```sh
mkdir -p .orth-data
(umask 077; node src/application/issue-web-key.ts '采购读者' > .orth-data/reader.key)
ORTH_WEB_ACCOUNT_ORIGIN=http://127.0.0.1:3000 npm run start:application
```

旧账号在核验邮箱确属该账号持有人后，使用数据库迁移角色执行下列命令。逐个输入包含 `account_id`、`email` 和 `verification_reference` 的 JSON，证据引用填内部核验记录编号。命令保留原账号、显示名称、密钥和收藏，允许重跑同一关联。显示名称相同的账号仍保持独立。

```sh
node src/application/link-verified-email.ts < .orth-data/verified-account.json
```

执行前通过 `ORTH_ACCOUNT_MIGRATION_DATABASE_URL` 提供迁移数据库连接。发布构建在 `dist/application/application/` 下包含 `link-verified-email.js` 与 `issue-web-key.js`。

启用 `ORTH_WEB_ACCOUNT_ORIGIN` 后，已有账号和新注册账号默认使用「默认用户组」，初始开放四项功能和价格沿革。用迁移角色给指定应用账号授予管理员身份后，该账号可以从用户中心打开 `/account/access`，设置用户组、分配账号、修改功能和沿革权限，并查看操作人、时间和前后值。分组变更从下一次请求生效。

游客每次查询默认只能查看首屏 20 条，同一浏览器默认可解锁 1 个档案。修改配置后，新的查询和档案解锁按更新后的额度处理，已解锁档案可继续访问。关联档案的单条旧报价沿用已解锁额度，独立报价按原价格编码计入。游客 Cookie 有效期为一年。启用 Web 用户中心后，游客访问旧系统和产品查价入口会转到当前查询或档案，旧价格沿革集合继续按用户组授权。

统一查询可以用已核验的旧医保码或旧注册证号定位当前对象，命中的结果会显示标识和核验出处。耗材档案默认打开当前价格。获授权的账号可展开价格沿革，按北京时间查看执行状态、适用期、计价口径和原件位置。已有分享仍按原价格编码返回对应报价。

授予或撤销管理员身份时，用实际应用账号 UUID 替换 `ACCOUNT_ID`。发布构建中的命令位于 `dist/application/application/manage-web-admin.js`。

```sh
node src/application/manage-web-admin.ts grant ACCOUNT_ID
node src/application/manage-web-admin.ts revoke ACCOUNT_ID
```

本机验收使用隔离 PostgreSQL 和测试邮箱投递器。下列浏览器测试需要已安装 Chromium 的 Playwright，可通过 `ORTH_PLAYWRIGHT_MODULE` 和 `ORTH_PLAYWRIGHT_CHROMIUM` 指定现有安装。发布验收用预生产域名和发信服务复测真实收信。

```sh
npm run build:catalog-web
TEST_DATABASE_URL='postgresql://localhost/postgres' node --test scripts/acceptance/web-email-account.mjs
```

#### AI 分析

`/analysis` 的政策问答通过应用服务调用 Agent。启用 Web 用户中心后，用户须同时有「AI 分析」和「政策文件」权限。应用从已批准发布的政策索引检索段落，默认使用最新公开版本。打开文件目录中的指定版本后，提问可限定到该版本。应用核对原文中的日期，并生成可跳转至相应版本原文段落的引用。

| 应用服务环境变量 | 用法 |
| --- | --- |
| `ORTH_POLICY_AGENT_URL` | Agent 的 HTTPS POST 端点。本机接口替身可使用回环 HTTP。 |
| `ORTH_POLICY_AGENT_TOKEN` | 通过服务密钥配置传入的 Bearer 令牌。 |
| `ORTH_POLICY_AGENT_TIMEOUT_MS` | 包括读取响应在内的等待上限。默认 8000 毫秒，可设置为 50 至 30000 毫秒。 |

应用向端点发送 JSON `{contract_version:1, question, previous_questions, evidence}`。每条 `evidence` 含本次请求内的整数 `id`、地区 `region`、轮次 `round`、标题 `title`、版本 `version_label`、章节 `section`、摘录 `excerpt`、类型 `aspect`，以及可核对时的 `date:{kind,value}`。Agent 用 `{"selected_evidence":[1]}` 返回可支持答复的段落，按展示顺序排列；无充分证据时返回空数组。应用根据选中的原文和已核对日期生成答复，证据来自当前访问权限下的政策索引。

同一端点也接收价格问数，应用发送 `{contract_version:1, task:"interpret_verified_data_question", question, previous_questions, context:{today, operation, regions, rounds}}`。`context` 提供北京时间查询日、候选操作、省份全名，以及含 `id`、`title` 和 `category` 的轮次字典。Agent 返回结构化查询条件，例如下方的两省比较与条数查询。

```json
{
  "intent": {
    "operation": "compare_and_count",
    "regions": ["青海省", "河北省"],
    "round_id": "trauma-henan-alliance-2021",
    "subject_code": "185294",
    "date": null
  }
}
```

操作支持 `compare_prices`、`count_prices`、`compare_and_count` 和 `reduction`。按日查询使用 `YYYY-MM-DD`，未指定同一查询日时填 `null`，应用按各省公布的轮次执行价查询，降幅默认截至北京时间当天。价格比较和计数需提供具体对象编码，按地区查询降幅时编码可填 `null`。若降幅问题指明基准轮次，填写 `baseline_round_id`，`round_id` 填中选轮次。无法确认查询范围时返回 `{"intent":{"operation":"clarify"}}`。数值、比较及引用由应用从正式发布查询生成。价格问数需要「AI 分析」「耗材查询」「历史价格」权限，降幅还需要「集采专题」权限。

配置缺失或服务异常时，问答显示对应提示。耗材查询和政策原文继续使用各自的应用入口。

## 联调查价

1. 打开 `http://127.0.0.1:3002/ops`，登录后查看「官方信源」「采集任务」和「价格复核」。从任务打开候选，核对公告、官方原表、留档文件和高亮价格格。
2. 点击「确认复核」，再点击「发布价格」。
3. 执行下方公开查询。导入后及已复核未发布时返回 `404`，发布后返回 `200`。金额是十进制字符串，`source` 提供官方公告。运营在 `/ops` 按价格 ID 查阅原表、指纹、工作表、行号、价格格和历史版本。

```sh
curl -i http://127.0.0.1:3000/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc
```

- Web 打开 `http://127.0.0.1:3000/prices` 输入价格编码，或直接打开 `http://127.0.0.1:3000/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc`。详情保留湖南执行公告、原金额和原价格 ID。
- 微信开发者工具导入仓库根目录。启动页可按产品名、别名或企业搜索，选择已公布标签后打开结果，也可输入价格编码。详情可分享同一价格编码、查看历次正式更正并复制官方公告链接。
- 小程序游客配置默认连接 `http://127.0.0.1:3000`。接入真机或发布时，在 `miniprogram/app.js` 配置应用服务的 HTTPS 地址，并设置小程序请求合法域名。Web 和小程序共用 `GET /api/v1/prices/{price_id}`。

### 访客反馈

在耗材查询无结果、按系统／产品／套价查询无结果、价格编码查不到或已发布价格详情中，访客可以提交缺失数据、价格纠错或功能建议。应用保存该次查询条件或稳定价格 ID。运营登录后从「用户反馈」打开原查询、价格或留档依据，并登记处理状态和说明。处理记录包含操作人和时间。

应用和治理连接同一 PostgreSQL 库，继续使用各自的运行角色。先运行迁移 `022-customer-feedback.sql`，再更新应用、治理 API 和运营 Web。已运行独立 #11 迁移的库会自动更新登记名称并保留原收件记录。应用提交直接写入持久收件表，治理 API 恢复后即可读取停机期间收到的反馈。反馈及处理记录独立于已发布价格。运营端配置 `ORTH_APPLICATION_API_ORIGIN` 后可以从反馈打开原客户页面。

提交成功或重试返回收件确认。反馈说明限 1,000 字符，访客提供的依据线索限 500 字符。每个来源每小时最多接收 6 条，应用总计每小时最多接收 1,200 条。直连默认取连接地址。应用位于反向代理后时，将 `ORTH_FEEDBACK_TRUST_PROXY` 设为受控代理的 IP 或 CIDR，多个条目用逗号分隔，由代理覆盖客户端传入的转发头。限额表仅用带盐摘要计数。

## 构建与部署

| 独立构建 | 生成的 Node.js 24 入口 | 默认监听 |
| --- | --- | --- |
| `npm run build:governance` | `node dist/governance/start-governance.js` | `127.0.0.1:3001` |
| `npm run build:operations` | `node dist/operations/start-operations.js` | `127.0.0.1:3002` |
| `npm run build:worker` | `node dist/worker/start-worker.js <manifest.json> [results.xls 或 results.html] [supply.xlsx]` | 单次任务 |

部署时分发对应的输出目录和根目录的 npm 清单及锁文件，执行 `npm ci --omit=dev` 安装运行依赖。HTTP 服务的监听地址和端口可用 `HOST` 和 `PORT` 配置。数据库迁移在部署前单独执行一次。

数据应用系统可用 Node.js 24 执行 `npm run start:application`。分发 `src/application`、其导入的服务端文件与 npm 清单及锁文件。源码方式运行时先构建 Web 查询与档案资源，将生成的 `src/application/public/catalog-web` 随同其他静态资源分发。

## 验证

```sh
export TEST_DATABASE_URL='postgresql://localhost/postgres'
npm run test:governance-api
npm run test:worker
npm run test:governance
node --test test/procurement.test.ts
npm test
npm run typecheck
```

请使用开发或测试 PostgreSQL 实例。测试账号需要建库和管理角色的权限。测试为每个用例创建临时数据库及独立登录，用运行角色直接检查数据库权限，通过导入命令、后台 HTTP 操作及公开查询 API 验证发布可见性。临时数据库与运行登录在用例结束后清理。测试独立启动应用进程，并在关闭治理服务后通过应用 API 复验最后一次发布。Web 测试提交实际页面表单、执行浏览器脚本并检查官方链接。小程序模拟测试加载实际页面脚本与 WXML，经同一 API 验证分享路径、正式更正和官方公告入口。

政策与执行价专项使用真实原件回放。设置 `ORTH_TEST_LIVE_FUJIAN=1` 可由 Worker 从国家联采办公告直采内嵌正式结果表。

## 离线归档流式批次

离线归档的有界分批、断点重跑和运营对账使用目录 Worker 的 `--stream-intake` 入口。参见[流式批次契约与隔离容量验收](docs/stream-intake.md)。

## 人工关节完整供应清单

目录 Worker 回放[湖北 20241115 版原件](https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx)及仓库留档的[天津国采结果表](https://hc.tjmpc.cn:10128/public/show14438.html)。Worker 校验两份原件的 SHA-256，沿用 `ORTH_WORKER_DATABASE_URL` 和 `ORTH_DATA_DIR`，与治理 API 共用留档目录。同一原件和解析版本的重复回放会返回已有批次。运营可查看读取、入库、完成、中断及失败信息。

运行 `npm run migrate` 应用包含 `008-catalog-governance.sql` 的共享迁移。新库和已登记至 007 的库使用同一命令，迁移登记表避免重复应用。

```sh
npm run start:catalog-worker -- /absolute/path/to/supply-complete.xlsx
```

治理 API 沿用运营账号 Basic 认证。以 `/api/governance/v1/catalog-replays/{replay_id}` 为基准路径，按下列顺序核对并发布。

| 方法及相对路径 | 用途 |
| --- | --- |
| `GET /` | 获取原件摘要、范围和对账计数。批次列表在 `GET /api/governance/v1/catalog-replays`，回放进度和失败原因在其 `/attempts` 子路径。 |
| `GET /sources/supply` 或 `GET /sources/awards` | 下载原始工作簿或留档结果表。 |
| `GET /rows?sheet=系统表` | 按原表行浏览。使用 `value` 精确筛选原编码，使用 `disposition` 筛选结果，并用响应里的 `next_after` 续页。 |
| `POST /reviews` | 从原表核对后选取拟发布的 `systems`、`components`、`specifications` 或 `prices` 编码。请求体对应字段均为数组，可省略空组。 |
| `GET /reviews/{review_id}` | 核对拟发布快照及其自动纳入的、可回查原表的依赖。 |
| `POST /reviews/{review_id}/review` | 记录复核人和时间，请求体传 `{}`。 |
| `POST /reviews/{review_id}/publish` | 事务发布，请求体传 `{}`。已发布的相同批次可重试。 |

行级结果保留原件位置、原值、处理状态和原因。系统表的 `component_price_id` 可用于单独复核和发布部件报价。国采结果的 `publication` 记录原报价的发布进度，`system_matches` 列出各候选系统关联的进度。G24、G63、G167 对应的原价可独立发布，行级结果继续保留关联待核原因。原表标为重复的系统和作废的部件留在治理区，供运营查证。系统表 D 列留空时，只用同一行 C 列明确列出的「初次半髋」「初次单髁」注明类别及证据。旧库的同口径价格冲突留在对应报价行，其他行继续入库。

应用角色使用 `orth_catalog.catalog_system_v1`、`catalog_component_v1`、`catalog_specification_v1` 和 `catalog_price_v1` 的 `snapshot` 组成 [CatalogPublishedData](contracts/catalog-v1.d.ts)。前三者提供 `namespace` 与 `value`，报价视图提供 `price_id`。还可从 `orth_catalog.catalog_system_price_v1` 按报价编码查已发布的系统关联及清单行证据。类别报价和部件价沿用既有正式价格表及编码。应用首页提供「按系统查」与「按产品查」，原 Web 详情 `/prices/{price_id}` 和小程序分享 `/pages/price/index?price_id=…` 继续可用。

使用 `npm run build:application` 打包应用 API、Web 页面和静态资源，运行 `node dist/application/application/start.js`。使用 `npm run build:catalog-worker` 打包目录 Worker 与随附的国采留档和品规证据，运行 `node dist/catalog-worker/src/start-catalog-worker.js /absolute/path/to/supply-complete.xlsx`。

```sh
ORTH_TEST_SUPPLY_WORKBOOK=/absolute/path/to/supply-complete.xlsx \
  TEST_DATABASE_URL=postgresql://localhost/postgres \
  node --test test/catalog-governance.test.ts
```

真实原件验收会逐行复算 27,757 条系统明细、5,996 个具体系统（其中 1,078 个标为中选）、7,814 个部件编号和 233,369 个规格型号编号。它以 167 条国采结果为分母查得 164 条有中选系统关联，并经治理 API 发布并验证天津正天的 8 个中选系统、一个未中选系统、5 个 GB-6 品规和 AA9734 的 2,600 元部件价。临时测试库和原件留档在验收结束后清理。
