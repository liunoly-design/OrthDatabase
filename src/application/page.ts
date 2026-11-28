import { escapeHtml as h } from "../http.ts";

export const pageCsp = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const assets = "/assets/price-query";
export const siteHeader = `<header class="site-header">
  <div class="site-header-inner">
    <a class="wordmark" href="/"><img src="${assets}/english-short-light.svg" width="84" height="38" alt="Jie Lab"></a>
    <a class="site-name" href="/">骨科集采查价</a>
    <nav class="site-primary-nav" aria-label="主要导航">
      <a href="/catalog/search">耗材查询</a><a href="/topics">集采专题</a><a href="/policies">政策文件</a><a href="/analysis">AI 分析</a>
    </nav>
    <a class="site-account-link" href="/account">用户中心</a>
  </div>
</header>`;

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

export const homePage = publicPage("公开价格查询", `
  <h1>查公开价格</h1>
  <a class="card entry-path" href="/catalog/search">
    <strong>骨科耗材查询</strong><span>查询目录、国采中选价和耗材档案</span>
  </a>
  <nav class="entry-paths" aria-label="选择查询方式">
    <a class="card entry-path" href="/catalog/systems">
      <strong>按系统查</strong><span>查套价、具体系统和组成部件</span>
    </a>
    <a class="card entry-path" href="/catalog/products">
      <strong>按产品查</strong><span>按名称或编码查部件、品规与报价</span>
    </a>
  </nav>
  <section class="card">${priceCodeForm()}</section>
  <p><a href="/procurement">按地区和日期查询政策与执行价</a></p>`);

export const searchStatus = '<p class="state state-info" role="status" data-search-status hidden></p>';
