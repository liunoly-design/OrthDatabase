import { escapeHtml as h } from "../http.ts";
import { accountReturnSuffix } from "./account-return-path.ts";

export const pageCsp = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const assets = "/assets/price-query";
export const siteHeader = siteHeaderWithAccountReturn();

export function siteHeaderWithAccountReturn(path?: string) {
  return `<header class="site-header">
  <div class="site-header-inner">
    <a class="wordmark" href="/"><img src="${assets}/english-short-light.svg" width="84" height="38" alt="Jie Lab"></a>
    <a class="site-name" href="/">骨科集采查价</a>
    <nav class="site-primary-nav" aria-label="主要导航">
      <a href="/catalog/search">耗材查询</a><a href="/topics">集采专题</a><a href="/policies">政策文件</a><a href="/analysis">AI 分析</a>
    </nav>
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
    <div id="catalog-search-header" class="catalog-search-header-actions">
      <a class="site-account-link" href="/register${next}">注册</a><a class="site-account-link" href="/login${next}">登录</a>
      <a class="site-account-link" href="/account${next}">用户中心</a>
    </div>
  </div>
</header>`;
}

export function publicPage(title: string, content: string, script = "catalog-navigation.js") {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${h(title)} · 骨科集采</title>
  <link rel="stylesheet" href="${assets}/price.css">
  <script src="${assets}/${script}" defer></script>
</head>
<body>
  ${siteHeader}
  <main>${content}</main>
</body>
</html>`;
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
