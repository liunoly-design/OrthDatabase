import { priceCodeForm, publicPage } from "./page.ts";

export const pricePage = publicPage("公开价格查询", `
    <h1>按价格编码查询</h1>
    ${priceCodeForm()}
    <p><a href="/procurement">按地区和日期查询政策与执行价</a></p>
    <p id="status" class="state" role="status"></p>
    <p id="price-feedback" hidden><a>提交反馈</a></p>
    <noscript><p>请启用 JavaScript 查看价格和官方出处。</p></noscript>
    <article id="price-detail" aria-labelledby="product" hidden>
      <section class="card">
        <p class="price-type" id="price-type"></p>
        <p class="amount" id="amount"></p>
        <h2 id="product"></h2>
        <p id="applicant"></p>
        <dl>
          <dt>价格编码</dt><dd id="original-price-code"></dd>
          <dt>计价对象</dt><dd id="subject-kind"></dd>
          <dt>采购轮次</dt><dd id="round"></dd>
          <dt>价格状态</dt><dd id="price-business-status">已发布</dd>
          <dt id="region-label">适用地区</dt><dd id="region"></dd>
          <dt>价格记录适用期</dt><dd id="effective-period"></dd>
          <dt>伴随服务费</dt><dd id="service-fee"></dd>
        </dl>
        <p id="national-execution" hidden>地方执行日期以当地政策为准。
          <a id="local-execution-link" hidden>查看本轮地方执行依据</a>
        </p>
        <p id="regional-policy" hidden><a>查看该地区的政策与执行价</a></p>
        <p><a id="previous-price" hidden>查看更正前价格</a> <a id="corrected-price" hidden>查看正式更正版</a></p>
        <p id="price-system-code" hidden></p>
        <p id="catalog-systems" hidden><a>查看已核验的具体系统</a></p>
      </section>
      <section class="card">
        <h2>官方公告</h2>
        <p id="publisher"></p>
        <p class="source"><a id="notice" target="_blank" rel="noopener noreferrer" hidden></a></p>
        <p><a id="quote-provenance" hidden>查看价格原件与发布版本</a></p>
      </section>
    </article>`, "price.js");
