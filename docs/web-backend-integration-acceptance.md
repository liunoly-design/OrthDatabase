# #36 与 #11 Web／治理联合验收

工作树为 `/Users/mac/Documents/OrthDatabase-web-backend-integration`，分支为 `codex/orth-web-backend-integration`。合并父提交分别是 #36 的 `f7e84282eaed159a9002466212fbf2acb73940dc` 和 #11 的 `52c71446352045c943ac949a4d8b33a37a6d57aa`，共同基线为 `4a9c4aa8bb15a117dd333d3fb5e6e4940d42ecab`。合并保留已有用户入口、Ant Design 6.7.2、JieLabVI 和公开发布契约。 [#36](https://github.com/liunoly-design/OrthDatabase/issues/36) · [#11](https://github.com/liunoly-design/OrthDatabase/issues/11) · [#27](https://github.com/liunoly-design/OrthDatabase/issues/27)

## 本机复测入口

| 入口 | 可复测内容 |
| --- | --- |
| [客户首页](http://127.0.0.1:45651/) · [用户中心](http://127.0.0.1:45651/account) | 从顶部登录、改名、退出。用本机单独签发的读者密钥回访收藏。 |
| [耗材查询无结果](http://127.0.0.1:45651/catalog/search?q=integration-preview-missing) | 填写缺失、建议或依据线索。提交后在运营队列回查原查询。 |
| [湖南旧价格分享](http://127.0.0.1:45651/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc) | 原 ID、金额 5896.00 元/套、官方依据及旧页面的纠错入口。 |
| [湖南官方政策正文](http://127.0.0.1:45651/policies/a2dbfffe-f366-444c-9c3b-4f1e44a7e77e) | 原件 HTML 转换的正文、Markdown、已批准附件和收藏。 |
| [GB-6 148 mm UDI 档案](http://127.0.0.1:45651/catalog/archive/product_spec/gh-hd2024-1/7d1cd76c-da96-11e9-953f-fa163e0a8baf?tab=udi) | 缺失 UDI 时的固定栏和包装列；全量回归覆盖有数据的档案标签和关联报价。 |
| [运营首页](http://127.0.0.1:45653/ops) · [用户反馈](http://127.0.0.1:45653/ops/feedback) · [政策采集](http://127.0.0.1:45653/ops/policies) | 以隔离运营账号查看反馈、原价格、原件及处理人、时间、说明；查看政策转换和版本。 |

隔离库为回环 `45650/orth_web_integration`，治理 API 为 `45652`。两个 Web 进程和治理 API 独立运行，应用、治理、发布使用不同的 PostgreSQL 登录。预览环境变量在权限受限的 `.orth-data/preview.env`，单独签发的手工复测密钥在 `.orth-data/demo-reader.key`。HTTPS 验收使用短时回环 `45655` 和本机证书。

## 迁移与分权

- `021-web-account.sql` 保留 #36 原名和内容。独立 #11 的 `021-customer-feedback.sql` 重排为 `022-customer-feedback.sql`，SQL 字节相同，SHA-256 为 `700794fc404ca0543950bef275edabc210d23bf4629c42ae998b2683501b6f3b`。迁移器在已有事务和锁内将旧登记改为新名，再按完整文件名跳过已应用迁移。
- 使用两个原提交的真实迁移器，从空库分别建立独立 #11 和 #36 存量。升级时运行两个并发迁移，再重复运行一次。#11 保留反馈正文、私密依据、回执编号和处理留痕。#36 保留原账号 ID、显示名、已建立会话和政策收藏。早期目录升级、价格与旧分享继续由全量迁移回归核验。
- 收件依靠应用库受限写入函数。治理只通过受限视图和留痕函数读写反馈，应用读不到私密收件、治理审计或限权数据。治理、发布和采集角色均读不到应用账号、密钥、会话及收藏；运营 Basic 与应用 Cookie 单独认证。带应用会话提交的反馈也不记录账号 ID 或显示名称。

## 验收结果与证据

| 项目 | 已验证 | 日志或截图路径 |
| --- | --- | --- |
| 桌面与 390 px 客户 Web | 首页、访客查价、旧分享、档案固定字段、政策、登录改名、重新登录、收藏取消及回访、过期与撤回占位。 | `.orth-data/evidence/browser-account.log`、`screens/` |
| 桌面与 390 px 反馈及运营 | 缺失、纠错、建议，收件后响应中断的幂等重试，查询回放，原价格、原件的 SHA-256、私密内容鉴权和结案留痕。 | `.orth-data/evidence/browser-feedback.log`、`feedback-browser/` |
| 两端暂停、实收和恢复 | 暂停本票治理进程，真实 390 px 浏览器仍查目录、读政策，从旧湖南分享提交并收到 201。恢复后运营回查同一回执，暂停本票应用进程时从运营页面结案。 | `.orth-data/evidence/browser-combined.log`、`combined-browser/02-*.png` 至 `04-*.png` |
| 本机 HTTPS | 用同一读者密钥从 HTTPS 登录，读回 HTTP 会话收藏的湖南政策，验证 Secure、HttpOnly、SameSite 和退出清理。两种浏览器会话分别验证。 | `.orth-data/evidence/combined-browser/05-https-cross-session-favorite.png` |
| 原库升级与权限 | 两个原提交建立的旧库升级、并发及重复迁移均通过。 | `.orth-data/evidence/upgrade-branches.log` |
| 构建、类型、全量 | 应用、运营、治理及两种 Worker 全部构建。类型检查通过。带湖北供应、深圳历史与药监历史原件的全量回归 111 项通过，零跳过。 | `.orth-data/evidence/build-*.log`、`typecheck.log`、`full-regression.log` |

湖南政策 HTML 用原型留档清单校验，附件1及价格原件使用仓库留档并复核下载字节。Chromium 验收包含 #27 原型入口，两套 Web 的页面异常和 CSP 错误记录为空。已发布政策撤回只在隔离夹具中复现客户侧状态；演练不改变已有治理发布契约。

## 复跑命令

以下在本工作树运行。已有隔离库及预览参数可以直接复用。若手工启动进程，在三个终端分别执行各自的 `PORT` 行。

```sh
source .orth-data/preview.env
PORT=45651 node dist/application/application/start.js
PORT=45652 node dist/governance/start-governance.js
PORT=45653 node dist/operations/start-operations.js
```

```sh
source .orth-data/preview.env
npm run migrate
npm run typecheck
for target in application operations governance worker catalog-worker; do npm run build:$target || break; done
npm test
node --test scripts/acceptance/web-backend-upgrade.test.mjs
node scripts/acceptance/web-backend-originals.mjs
node scripts/acceptance/web-account.mjs
node scripts/acceptance/feedback-browser.mjs
node scripts/acceptance/web-backend-browser.mjs
```

浏览器脚本使用本机 Chromium、`.orth-data/browser` 内的 playwright-core 和 `.orth-data/tls` 下的测试证书。反馈沿用每来源每小时 6 条的额度，复跑可用新隔离库或在额度恢复后进行。

联合验收范围为本机 Web 与治理。#10、生产反代和部署、真实采集、正式账号开通、微信登录与跨端绑定待各自验收。两个原分支和原预览地址保持各自独立。
