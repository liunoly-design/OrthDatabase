import { escapeHtml as h } from "../http.ts";
import type { EmailAuthIntent } from "../../contracts/web-account-v1.d.ts";
import { siteHeaderWithAccountReturn } from "./page.ts";
import type { WebPermissions } from "../../contracts/web-access-v1.d.ts";

const assets = "/assets/price-query";

export function accountAuthPage(intent: EmailAuthIntent, next: string, enabled: boolean, permissions?: WebPermissions | null) {
  const registration = intent === "register";
  const action = registration ? "注册" : "登录";
  const alternate = registration ? "/login" : "/register";
  const query = "?" + new URLSearchParams({ next });
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${action} · 骨科集采</title>
  <link rel="icon" href="${assets}/english-short-light.svg">
  <link rel="stylesheet" href="${assets}/price.css">
  <link rel="stylesheet" href="${assets}/account-auth.css">
  ${enabled ? `<script src="${assets}/account-auth.js" defer></script>` : ""}
</head>
<body>
  ${siteHeaderWithAccountReturn(undefined, permissions)}
  <main class="account-auth" data-intent="${intent}" data-next="${h(next)}">
    <section class="card account-auth-card" aria-labelledby="auth-heading">
      <h1 id="auth-heading">${action}</h1>
      ${enabled ? `<p>使用邮箱验证码${action}骨科集采。</p>
      <noscript><p>请启用 JavaScript 后再使用邮箱验证码。</p></noscript>
      <form id="request-code" method="post" hidden>
        <label for="email">邮箱</label>
        <input id="email" type="email" autocomplete="email" maxlength="254" spellcheck="false" required>
        <button id="send-code" type="submit">发送验证码</button>
      </form>
      <p id="auth-status" role="status"></p>
      <form id="verify-code" method="post" hidden>
        <label for="code">邮箱验证码</label>
        <input id="code" type="text" inputmode="numeric" autocomplete="one-time-code"
          maxlength="6" pattern="[0-9]{6}" required>
        <button id="verify-submit" type="submit">验证并${action}</button>
      </form>
      <p id="auth-error" role="alert"></p>`
        : `<p class="state state-info">此环境暂未启用邮箱验证码。</p>`}
      <div class="account-auth-links">
        <a href="${h(alternate + query)}">${registration ? "已有账号？去登录" : "还没有账号？去注册"}</a>
        ${registration ? "" : `<a href="${h("/account" + query)}">使用已签发的访问密钥</a>`}
        <a href="${h(next)}">返回原页面</a>
      </div>
    </section>
  </main>
</body>
</html>`;
}
