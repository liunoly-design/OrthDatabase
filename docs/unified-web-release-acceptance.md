# 统一首页 Web 发布验收

任务 11 对应 WEB-01 至 WEB-03。2026-12-05 的准备验收以 `38dc82f075c48aad90fe84a9bb39c4727e1ab5f6` 为集成基线。正式验收由协调会话在任务 10 和本票修正合流后提供 SHA。用同一 SHA、锁文件及产物贯穿预生产、回退演练和上线烟测。

## 本轮隔离结果

- 基线使用真实湖北、深圳、历史药监和 UDI 原件完成五入口构建及 166 项回归。旧库从 40 条迁移升级至 55 条，两个数据库重跑结果一致。旧账号、收藏及历史政策链接可回访。
- 四专题回放 17,620 条发布价格、17,621 个价格版本和 37 个政策版本。候选重导 17,626 条，发布投影摘要与重导前相同。六条资格待核候选仍未公开。湖南巡查 188 个原表行对账为 167 个候选和 21 个仅留档行。同版重跑复用版本，附件故障可回查原公告。
- 本机 Chromium 使用回环 HTTPS 验证游客额度、邮件替身注册和登录、角色变更及运营隔离。修正首页窄屏导航溢出后，390 像素首页和账号流程通过。政策 Agent 替身返回湖南 2024-10-15 执行日及版本段落，Agent 返回 503 期间旧价和政策仍可读。
- 回放的 37 个政策版本均缺效力核验，默认「正在生效」列表为空。全量数按四种效力状态汇总，供发布时核对数据缺口。原版和段落可从已发布版本直接打开。

## WEB-01 构建、迁移与恢复

- 从固定提交执行 `npm ci`、类型检查、五入口构建和完整回归。保存完整 Git SHA、`package-lock.json` 的 SHA-256、运行时版本、各入口日志和测试结果。独立角色测试须接本机验收库。
- 在空库执行迁移。另用旧发布提交 `1a4422b98c2d5fb7e316bf96e5baf73780960824` 建库，保留既有应用密钥、账号、收藏和历史政策链接后升级。在两套库重复迁移，比较迁移登记，再以应用角色回访旧账号和收藏。
- 将隔离回放库的数据库、角色定义和归档作为同一恢复点。暂停应用、治理、运营以及写入任务，校验备份摘要，在独立 PostgreSQL 集群恢复。通过客户 API 复核湖南旧价格编码 `aj_8ccf6bc8657afcaaa14a3a3e901056fc`、5,896 元/套和发布时间。通过治理 API 比对发布沿革，并对可下载的附件逐一计算 SHA-256。

## WEB-02 预生产运行与权限

| 核对项 | 预生产提供的配置或权限 | 验证动作 |
| --- | --- | --- |
| 客户与运营入口 | 客户和运营各自获授权的 HTTPS origin，部署只读入口，反向代理信息。客户设置 `ORTH_WEB_ACCOUNT_ORIGIN`，运营设置 `ORTH_GOVERNANCE_API_URL`、`ORTH_APPLICATION_API_ORIGIN`。代理按需配置 `ORTH_FEEDBACK_TRUST_PROXY` | 检查证书、重定向、静态资源、保留查询的返回路径、Secure/HttpOnly/SameSite Cookie，核对两个主机的 Cookie 和路由隔离 |
| 邮件 | `ORTH_WEB_EMAIL_DELIVERY_URL`、`ORTH_WEB_EMAIL_DELIVERY_TOKEN`、`ORTH_WEB_EMAIL_FROM`、`ORTH_WEB_EMAIL_CODE_SECRET`，以及可收信的验收邮箱 | 确认实际收件并用验证码完成新账号注册和旧账号登录，记录请求时间与发送状态 |
| Agent | `ORTH_POLICY_AGENT_URL`、`ORTH_POLICY_AGENT_TOKEN`，按需提供 `ORTH_POLICY_AGENT_TIMEOUT_MS` 和任务 10 合流后的新增配置 | 用实际端点核对政策日期、版本引用和跨省价格问数，复算金额、条数、降幅。模拟不可用时复测耗材查询和政策原文 |
| 数据库与存储 | `DATABASE_URL`、`ORTH_ACCOUNT_MIGRATION_DATABASE_URL`、`ORTH_APPLICATION_DATABASE_URL`、`ORTH_GOVERNANCE_DATABASE_URL`、`ORTH_PUBLISHER_DATABASE_URL`、`ORTH_WORKER_DATABASE_URL` 和 `ORTH_DATA_DIR` 的部署位置及访问方式 | 应用、治理、发布和 Worker 用独立登录，复测角色拒绝。经运营认证下载湖南 XLS，核对 SHA-256 和 Sheet1!G5。验证备份归档与服务读路径 |
| 应用和运营身份 | 游客、新邮箱、默认组、受限组、应用管理员及单独的运营验收账号。治理配置 `ORTH_OPERATOR_USER`、`ORTH_OPERATOR_PASSWORD` | 游客首屏和单档案额度、旧报价、登录续接、功能与沿革拒绝、管理员设置及审计。运营账号只走运营入口，应用管理员不获运营权限 |
| 周期任务和隔离 | 调度平台、任务名、计划、最近运行和下次触发证据。周期入口为 `node dist/worker/start-worker.js --monitor --due` | 查调度状态、使用的 Worker 身份和同版归档。按授权演练到期、未到期、失败重试。分别停止治理、应用、运营及 Agent，检查其他入口与恢复后的最后发布 |

本机原件回放使用官方附件的既有字节和真实发布接口，湖南巡查用替身下载器读取原件。周巡查 168 小时、失败后 1 小时重试及手工优先由隔离时钟测试覆盖。TLS 浏览器测试使用自签证书，邮件投递与 Agent 请求分别命中本机 HTTPS 替身。候选域名、真实收件、真实 Agent、正式存储和生产调度需要预生产提供对应入口。证据记录引用、状态和摘要，凭据、验证码、会话值留在秘密存储或进程内。

## WEB-03 四项功能、适用地区及发布

| 入口 | 以真实数据执行的验收 |
| --- | --- |
| 耗材与价格 | 在统一首页搜索湖北供应清单中的 `GH0101003129`，展开字段筛选，换系统/产品模式并从档案返回原查询。按已核验医保码、证号、UDI 及历史标识走正反例。查湖南旧价、湖北部件及价格沿革，逐项对照金额、地区、执行日期、计价单位和原件 |
| 集采专题 | 打开四专题和轮次时间线，核对地图与地区列表的执行状态，分别对照执行依据与价格披露。以湖南和福建的时间边界、青海与河北创伤报价及深圳市子范围验证地区。真实可比样本必须能点开两条价格来源。按同口径逐对复算降幅。4/5 对门槛用隔离边界样本复测 |
| 政策文件 | 按发布主体和效力过滤，在湖南原版、国家公告及地方转发间回查文号、发文方、发布日期、执行起日和原文。复看旧版本的段落和收藏。部分条款失效与全失效使用有相应证据的样本 |
| AI 分析 | 询问湖南关节接续起日，打开官方版本段落。任务 10 合流后，在固定查询日选两地同轮次、同计价对象、同费用口径的公开金额，从结果逐项复算价格、条数和降幅。保留已发布原件、输入维度、计算式、输出和拒绝样例 |

以 `release-ledger.json` 和实际发布版本的专题覆盖导出核对首发。历史回放的价格样本包括人工关节全国、河北、湖南、福建，脊柱全国、北京，创伤河北、青海，运动医学全国、深圳市、青海、江苏。福建只有国家表联证样例，青海创伤接续只有回放抽查区间，深圳仅核到市级。吉林明细需地方平台权限，尚缺的本地价格或全省覆盖不得据公告推定。地区和状态随查询日和输入范围记录，当前执行状态从已核验执行依据取得。

### 发布、回退与上线后烟测

1. 在预生产复跑同一候选的所有 Web 验收项。登记候选与当前版本的 Git SHA、锁文件摘要、入口产物、角色与来源配置版本、预生产覆盖导出和缺口。保留上一发行产物及启动配置。
2. 在变更窗口暂停写入任务，记下最后一次发布版本和调度状态。取同一恢复点的库、角色或授权备份及归档快照。用独立恢复环境确认可读、耗时与留档摘要，并核对上一发行产物是否支持升级后数据库。
3. 获准后按目标环境应用迁移，部署五入口并恢复调度。先复核治理、运营和各角色的健康状态，再检查客户 HTTPS、首页查询、游客直链限制、注册登录、四项功能、旧价格和原件。执行一次经授权的调度核对，确认已发布记录和同版归档未出现变化。
4. TLS、账号、权限、迁移、四项功能任一关键烟测失败时暂停写入与调度。已验证兼容的上一发行可只回退产物与配置。有库结构或数据兼容问题时，在隔离副本恢复对应数据库和归档并烟测，由发布负责人决定切回。若切换后已有新写入，先记录待协调的用户或运营变更，避免快照回退抹去新数据。
5. 回退后复核客户登录和原查询、旧价格及原件哈希、政策原版、运营权限、周期任务和历次发布。登记时间、操作者、实际结果与未恢复项。

## 本机续跑

从任务 10 合流后的固定提交重建空验收工作树。以下命令用 Bash。用当前工作树的 `.orth-data` 存放结果。旧工作树的官方数据和 Playwright 依赖仅用作输入。按本机端口情况选择一段连续的四个空闲回环端口。

```bash
npm ci
export ORTH_TEST_UDI_ARCHIVES='/Users/mac/Documents/骨科观点/.orth-data/udi/archives'
export ORTH_TEST_UDI_GB6_DETAIL='/Users/mac/Documents/OrthDatabase-issue-17/.orth-data/official/catalog/udi.nmpa.gov.cn.json'
bash '/Users/mac/.codex/worktrees/unified-home-integration/骨科观点/.orth-data/unified-home-01-02/run-regression.sh' task-11-final
bash scripts/acceptance/unified-web-release-db.sh upgrade

mkdir -p .orth-data/browser .orth-data/evidence/13
cp -R '/Users/mac/Documents/OrthDatabase-issue-17/.orth-data/official' .orth-data/official
ln -s '/Users/mac/Documents/OrthDatabase-issue-17/.orth-data/browser/node_modules' .orth-data/browser/node_modules
export ORTH17_PORT_BASE=45860 ORTH17_WEB_ACCOUNT_ORIGIN=''
bash scripts/acceptance/issue17-local.sh seed
source scripts/acceptance/issue17-env.sh
```

在三个独立终端分别设置相同的 `ORTH17_PORT_BASE` 和空的 `ORTH17_WEB_ACCOUNT_ORIGIN`，运行 `bash scripts/acceptance/issue17-local.sh application`、`governance`、`operations`。该配置供旧回放脚本读取隔离投影。下方另起的 HTTPS 应用使用账号权限和实际部署的邮件客户端。

```bash
node scripts/acceptance/issue13-sources.mjs
python3 -B scripts/acceptance/issue13-prepare.py .orth-data/official/13 .orth-data/evidence/13/prepare-comparison.json
bash scripts/acceptance/issue17-replay.sh initial
bash scripts/acceptance/issue17-replay.sh repeat
node dist/catalog-worker/src/start-catalog-worker.js .orth-data/official/catalog/hubei-20241115.xlsx
node scripts/acceptance/seed-mixed-demo.mjs .orth-data/official/catalog .orth-data/official/catalog - .orth-data/evidence
node scripts/acceptance/issue17-monitor.mjs
node scripts/acceptance/issue17-ledger.mjs
node scripts/acceptance/issue17-boundaries.mjs

export ORTH_PLAYWRIGHT_MODULE="$PWD/.orth-data/browser/node_modules/playwright/index.mjs"
export ORTH_PLAYWRIGHT_CHROMIUM='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
export ORTH_BROWSER_EVIDENCE_DIR="$PWD/.orth-data/evidence/email-browser"
export ORTH_POLICY_BROWSER_EVIDENCE_DIR="$PWD/.orth-data/evidence/agent-browser"
node --test scripts/acceptance/web-email-account.mjs test/policy-analysis.test.ts

umask 077
out=$(mktemp -d "$PWD/.orth-data/evidence/https.XXXXXX")
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost \
  -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout "$out/localhost.key" -out "$out/localhost.crt"
NODE_EXTRA_CA_CERTS="$out/localhost.crt" node scripts/acceptance/unified-web-release-browser.mjs "$out"
rm -f "$out/localhost.key"

for service in application governance operations; do
  bash scripts/acceptance/issue17-local.sh stop "$service"
done
bash scripts/acceptance/unified-web-release-db.sh restore
bash scripts/acceptance/issue17-local.sh stop-db
```
