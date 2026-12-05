# 统一首页任务 12 小程序验收

集成基线为 `38dc82f075c48aad90fe84a9bb39c4727e1ab5f6`。任务沿 [GitHub #9](https://github.com/liunoly-design/OrthDatabase/issues/9)、[GitHub #21](https://github.com/liunoly-design/OrthDatabase/issues/21) 和 [GitHub #43](https://github.com/liunoly-design/OrthDatabase/issues/43) 执行。正式放行在任务 10 与 11 完成、Web 发布后复测。

## MINI-01 共用应用账号

首次绑定时，用户在 Web 用已验证邮箱对应的账号登录，在用户中心生成一次性绑定码，再粘贴到小程序「应用账号」。绑定码最长有效五分钟，随签发它的 Web 会话到期或注销而失效。服务端使用 `wx.login` 的临时代码向微信换取当前 AppID 的 OpenID，将其对应到同一个应用账号。已绑定用户可直接微信登录。两个入口分别签发和撤销自己的会话，应用权限随当前用户组重新判定。小程序会话供小程序会话和目录、查价读接口使用。

本地用隔离 PostgreSQL 和受控邮箱、微信替身验证了两端账号、用户组和同一价格响应。覆盖未验证邮箱、跨站签发、客户端提供身份、微信换票错误、绑定码过期和并发重用、不同微信重复绑定、两端会话隔离、用户组变更、游客首屏和档案额度。

[微信 wx.login 文档](https://developers.weixin.qq.com/miniprogram/dev/api/open-api/login/wx.login.html) · [微信 code2Session 文档](https://developers.weixin.qq.com/miniprogram/dev/server/API/user-login/api_code2session.html)

## MINI-02 扫码、详情及分享

小程序「查国家 UDI」调用微信相机，支持条形码、二维码和 Data Matrix。解析 GS1 AI（01）中的 GTIN 或读取单独编码的完整 DI。两种不同批号的模拟扫描只上传同一 DI。其他整串编码或不可识别标签可以手输完整 DI。包装命中显示上下级关系，并可按明示的最小销售单元查对应档案及已核验部件报价。旧价格分享保留原有价格编码。

本地通过 WXML、WXSS 编译和组件模拟，以官方全量 ZIP 及其周包内日包中的真实记录验证回读。扫描替身使用外箱 DI `26941397814932`，核对盒 `16941397814935`、主 DI `06941397814938`、上下级数量和来源位置，再打开同一档案分享。另用真实药监 GB-6 详情核对湖北部件报价 2,600 元及原表 `AA9734`，覆盖关联状态切换、旧价格分享和游客档案用量。真实原件供回读和样本对账，受控批次供发布、回退、冲突和接口故障演练。样本证明湖北报价，跨省价格的真机验收待选择已核验多省报价的实物。

[微信 wx.scanCode 文档](https://developers.weixin.qq.com/miniprogram/dev/api/device/scan/wx.scanCode.html) · [已发布 UDI 契约](../contracts/udi-source-v1.md)

## 本地复跑

在当前工作树准备 Node 24、依赖和可执行的 PostgreSQL 工具。以下脚本新建临时数据库实例，在工作树下写入验收日志。两个输入路径指向原件的只读来源。

```sh
ORTH_TEST_UDI_ARCHIVES='/Users/mac/Documents/骨科观点/.orth-data/udi/archives' \
ORTH_TEST_UDI_GB6_DETAIL='/Users/mac/Documents/OrthDatabase-issue-17/.orth-data/official/catalog/udi.nmpa.gov.cn.json' \
bash '/Users/mac/.codex/worktrees/unified-home-integration/骨科观点/.orth-data/unified-home-01-02/run-regression.sh' task-12
```

## Web 发布后真机复测

本机可见微信开发者工具历史缓存，未发现当前可执行的 IDE／CLI 和已授权的小程序配置。仓库仍使用 `touristappid` 与本地回环地址。须准备开发者角色、真实 AppID、相同 AppID 的服务端密钥、可从手机访问的应用 HTTPS 源和实物包装。

1. 在 Web 预生产或获准的验收环境运行迁移 `056-mini-wechat-account.sql`，设置 `ORTH_WEB_ACCOUNT_ORIGIN`、`ORTH_MINIPROGRAM_APP_ID` 和 `ORTH_MINIPROGRAM_APP_SECRET`。AppSecret 由应用服务的密钥管理注入。避免在日志、命令行参数和验收截图记录密钥、绑定码、票据或会话令牌。
2. 用获授权的微信开发者工具在本地验收配置中设置同一 AppID，将 `miniprogram/app.js` 内的 API 源设为手机可访问的 HTTPS 地址，在微信管理后台配置相同的 request 合法域名，开启开发者工具域名校验。用体验版或真机预览记录微信和设备版本，并检查应用请求实际使用该 HTTPS 域名。[微信网络与服务器域名文档](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)
3. 用默认组和受限组账号分别登录 Web，在用户中心生成绑定码。在真机完成首次绑定、再次登录、双端价格及用户组对照、两端分别退出和权限收回。用另一个微信验证账号无法被重复绑定。游客从首屏和旧分享进入，核对同一档案回访及第二个独立档案受限。
4. 扫两件 DI 相同、批号不同的骨科包装，并扫上级包装。核对产品、企业、注册证、规格、包装关系、明确计价范围的已发布价格及出处。复测拒绝相机权限、取消、手输、无报价和歧义。分别从另一微信打开包装、产品或报价分享以及历史价格卡片，核对 DI 和价格编码。
5. 将设备与版本、测试环境、实物 DI、价格编码、来源版本及结果写入发布验收。确认 MINI-01 和 MINI-02 后，由发布负责人执行小程序审核、发布及发布后复测。
