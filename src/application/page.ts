import { escapeHtml as h } from "../http.ts";
import { accountReturnSuffix } from "./account-return-path.ts";
import type { WebPermissions } from "../../contracts/web-access-v1.d.ts";
import type { Response } from "express";
import { webFeatureLabels, webFeaturePages } from "../web-access-labels.ts";

export const pageCsp = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const assets = "/assets/price-query";
export const siteHeader = siteHeaderWithAccountReturn();

export function siteHeaderWithAccountReturn(path?: string, permissions?: WebPermissions | null) {
  const links = (Object.keys(webFeaturePages) as (keyof typeof webFeaturePages)[])
    .filter(feature => permissions === undefined || permissions?.[feature])
    .map(feature => `<a href="${webFeaturePages[feature]}">${webFeatureLabels[feature]}</a>`).join("");
  return `<header class="site-header">
  <div class="site-header-inner">
    <a class="wordmark" href="/"><img src="${assets}/english-short-light.svg" width="84" height="38" alt="Jie Lab"></a>
    <a class="site-name" href="/">骨科集采查价</a>
    ${links ? `<nav class="site-primary-nav" aria-label="主要导航">${links}</nav>` : ""}
    <a class="site-account-link" href="/account${h(accountReturnSuffix(path))}">用户中心</a>
  </div>
</header>`;
}

export function catalogSearchHeader(path?: string) {
  const next = h(accountReturnSuffix(path));
  return `<header class="site-header">
  <div class="site-header-inner">
    <a class="wordmark" href="/"><img src="${assets}/english-short-light.svg" width="84" height="38" alt="Jie Lab"></a>
    <a class="site-name" href="/catalog/search">骨科集采查价</a>
    <a class="site-account-link" href="/catalog/udi">查国家 UDI</a>
    <a class="site-account-link" href="/catalog/provincial-prices">省级价格</a>
    <div id="catalog-search-header" class="catalog-search-header-actions">
      <a class="site-account-link" href="/register${next}">注册</a><a class="site-account-link" href="/login${next}">登录</a>
      <a class="site-account-link" href="/account${next}">用户中心</a>
    </div>
  </div>
</header>`;
}

export function publicPage(title: string, content: string, script = "catalog-navigation.js", header = siteHeader) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${h(title)} · 骨科集采</title>
  <link rel="stylesheet" href="${assets}/price.css">
  <script src="${assets}/${script}" defer></script>
</head>
<body>
  ${header}
  <main>${content}</main>
</body>
</html>`;
}

export function webPageForRequest(res: Response, page: string, path?: string) {
  if (!res.locals.webAccess) return page;
  return page.replace("<body>", "<body data-web-access-page>")
    .replace(siteHeader, () => siteHeaderWithAccountReturn(path, res.locals.webAccess.permissions));
}

export function priceCodeForm() {
  return `<form method="get" action="/prices" role="search">
    <label for="price-id">按价格编码查询</label>
    <div class="search-controls">
      <input id="price-id" name="price_id" type="text" placeholder="输入价格编码"
        spellcheck="false" autocomplete="off" maxlength="200" required>
      <button type="submit">查询价格</button>
    </div>
  </form>`;
}

export const searchStatus = '<p class="state state-info" role="status" data-search-status hidden></p>';
