# #36 用户中心与政策收藏验收

本票以 `4a9c4aa8bb15a117dd333d3fb5e6e4940d42ecab` 为基线。客户 Web 沿用 Ant Design 6.7.2、JieLabVI 和公开发布的目录、价格、政策投影。交付覆盖 #21 的 Web 应用身份与会话。微信凭据、跨端绑定、对外开通及商业发码均待各自流程。 [#36 用户中心与政策收藏](https://github.com/liunoly-design/OrthDatabase/issues/36) · [#21 共用应用身份](https://github.com/liunoly-design/OrthDatabase/issues/21) · [#27 双系统规格](https://github.com/liunoly-design/OrthDatabase/issues/27)

## 产品验收

| 路径 | 预期行为 |
| --- | --- |
| 访客首页、耗材查询、政策正文、原价格分享 | 无会话即能访问。顶部从「用户中心」进入登录。在政策正文选择「登录后收藏」，登录成功回原文章，由读者确认收藏。 |
| 用户中心 | 显示名称可更改，退出并持同一把密钥重新登录后恢复资料和收藏。相同显示名的两个账号仍有不同身份。 |
| 收藏、取消和回访 | 收藏使用稳定政策 ID。双击或重复请求只保留一条。新公开版本沿用原收藏。从用户中心打开当前可读版本，可在政策正文或用户中心取消。 |
| 会话到期 | 保护操作返回 `401 session_expired`。政策正文仍可读，页面给出重新登录入口。用户中心清除已显示的私有内容。 |
| 政策撤回或离开公开投影 | 用户中心保留可移除的占位，隐藏正文标题和链接。已收藏链接打开时显示「政策已撤回或暂不可读」，保持 HTTP 404。 |
| 两套 Web | 客户账号 Cookie 不能打开运营页面。传入运营 Basic 凭证也不会建立应用用户会话。治理服务离线时可读上次发布结果。 |

既有治理契约拒绝直接将已发布政策版本改为撤回。测试只在隔离库里模拟政策移出公开投影，独立核验客户页面和收藏行为。发布更正、原件及附件的可见性仍以原公开契约为准。

## 工程验收

- 延用 `orth_app.account.account_id`。为现有账号补默认显示名称，保留原 ID 和创建时间。新账号签发原子写入，凭据绑定账号主键。将来接入外部身份时，应以外部签发方和核验过的主体标识显式绑定此主键；显示名称和邮箱声明不参与身份判定。
- 访问密钥和会话令牌均由 32 字节随机数生成，数据库仅保存 SHA-256 摘要。密钥不经 URL、响应或应用日志返回。签发工具仅输出一次。HTTPS 会话使用无 Domain 的 `__Host-` Cookie，带 `Secure`、`HttpOnly` 和 `SameSite=Lax`。显式配置回环 HTTP 时适用范围为账号 API。
- 登录在数据库中创建新会话，撤销浏览器提交的旧会话，同次清理已过期的会话。退出删除当前会话。会话有服务器绝对截止时间，私有响应禁用缓存。应用按同源 `Origin` 校验写请求，资料和收藏查询从会话确定用户。
- 收藏只接受当前公开的稳定政策 ID，写入唯一键为账号和政策 ID。取消收藏无需政策仍然公开。运营、发布和采集角色无法读取应用身份数据。
- 私有接口均在 `/api/v1/account` 下。会话为 `GET/POST/DELETE /session`，修改显示名称为 `PATCH /profile`，收藏列表为 `GET /favorites?page=1`，单条状态与操作为 `GET/PUT/DELETE /favorites/:policyId`。保护接口区分访客、过期、未开启登录与服务失败。日志记录故障类型，避免输出请求体、密钥、Cookie 或数据库错误原文。

## 本机复现

工作树为 `/Users/mac/Documents/OrthDatabase-ui-36`，分支 `codex/orth-ui-36-web-account`。本机使用 `45610/orth36_demo`、应用 Web `45611`、治理 API `45612`、运营 Web `45613`。应用、治理及发布使用分权数据库登录，运营 Web 只接入治理 API。构建、测试和截图写入此工作树，运行凭据位于 Git 忽略的 `.orth-data`。

```sh
source .orth-data/local.env
npm run typecheck
npm run build:application
npm run build:operations
npm run build:governance
npm run build:worker
npm run build:catalog-worker
npm test
```

浏览器脚本只接受本票的回环地址和库名。先构建并启动上述三个服务。脚本每次从构建产物为「采购买方甲」和「采购买方乙」各签发一把新密钥，通过治理 API 发布隔离政策。底层测试夹具只在本票数据库重放已发布目录与价格样例。

```sh
npm install --no-save --prefix .orth-data/browser playwright-core
source .orth-data/local.env
ORTH36_REFERENCE='/Users/mac/Documents/骨科行业观点-调研/2026-11-27-集采查询网站对标/新字段UI原型' \
  node scripts/acceptance/web-account.mjs
```

运行后桌面和窄屏截图位于 `.orth-data/evidence/screens/`。原版库没有浏览器可读的历史认证会话。新会话的到期分支通过把测试会话截止时间推进到当前时刻复核。撤回测试在独立事务中建立测试状态并恢复触发器。

## 验收结果与证据

| 验收 | 结果 | 工作树内证据 |
| --- | --- | --- |
| TDD | 会话、改名、稳定 ID 收藏分别先复现失败再实现。补验失效截止时间、跨源写入、格式错误、体积上限及数据库异常日志。 | `.orth-data/evidence/tdd-{session,profile,favorites}-{red,green}.log`、`security-tests.log` |
| 实际入口与 #27 回归 | Chromium 桌面 1440×900、窄屏 390×844 通过。覆盖用户中心、正文收藏、注销和返回、撤回占位、运营版本详情、GB-6 档案固定栏和旧湖南价格编号。两端脚本及 CSP 校验无误。 | `.orth-data/evidence/browser.log`、`screens/` |
| 独立服务与 HTTPS | 暂停治理进程时客户仍可查目录、读政策列表和回查湖南旧价。暂停应用进程时运营仍可读政策清单。回环 HTTPS 浏览器验证 Secure、HttpOnly、SameSite 和退出清理。 | `.orth-data/evidence/service-boundaries.log`、`tls-browser.log` |
| 构建、类型、回归 | 应用、运营、治理和两种 Worker 构建成功，类型检查通过。带湖北供应清单、深圳工作簿和药监历史原件运行全量回归，106 项通过，零跳过。 | `.orth-data/evidence/build-*.log`、`typecheck-final.log`、`full-regression-final.log` |

沿用 #27 的原件回归时，将 `ORTH_TEST_SUPPLY_WORKBOOK` 指向原型目录下的 `真实采集样本/原件/hubei-20241115.xlsx`，将 `ORTH_TEST_SHENZHEN_WORKBOOK` 和 `ORTH_TEST_NMPA_HISTORY_DIR` 分别指向既有本机留档中的 `shenzhen.xlsx` 和装有 `nmpa-dual-v1.json`、`nmpa-dual-v2.json` 的目录。

双轴自审以基线到本票的差异为范围。**标准**核对分权迁移、数据库查询参数化、CSP 和日志脱敏、窄屏及键盘焦点。迁移回归记录核对新增版本，浏览器回归修复 Ant Design 加载图标改变按钮可访问名称的问题。**规格**核对 Web 登录、资料和收藏回访、访客和旧分享、过期及撤回状态。跨端验证、实际已发布政策撤回的治理工作流及正式账号发放未纳入本票验收。
