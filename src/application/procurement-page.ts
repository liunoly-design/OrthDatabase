import type { ProcurementReductionResponse } from "../../contracts/procurement-reduction-v1.d.ts";
import type { ProcurementEvent, ProcurementExecutionResponse, ProcurementResponse } from "../../contracts/procurement-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import { siteHeader } from "./page.ts";
import {
  priceExecutionDisclosure, pricePolicyLinks, priceSubjectLabels, procurementDisclosureLabels, procurementPricePeriod, procurementSourceLink
} from "./price-card.ts";
import type { ProcurementFilters } from "./procurement-query.ts";
import { sportsPriceLabels, sportsPriceSubjects, sportsRound } from "../sports-procurement.ts";
import { isTraumaRound } from "./price-query.ts";
import { eventLabels, procurementExecutionPage, procurementNavigation } from "./procurement-execution-page.ts";

function eventCard(event: ProcurementEvent) {
  const { evidence, effective_from: from, effective_to: to } = event;
  const schedule = from ? `<p>节点起日 ${h(from)}${to ? ` · 截至 ${h(to)}（不含当日）` : ""}</p>` : "";
  const attachments = evidence.attachments?.map((attachment) => `<li>${procurementSourceLink(attachment)}</li>`).join("");
  const predecessors = evidence.predecessor_rounds?.map(round =>
    `<li><a href="/procurement?round_id=${encodeURIComponent(round.round_id)}">${h(round.title)}</a>
      · ${procurementSourceLink(round.evidence)}</li>`).join("");
  return `<article class="card">
    <h3>${h(eventLabels[event.event_type])} · ${h(event.region ?? (event.round_id.startsWith("trauma-") ? "联盟层面" : "国家层面"))}</h3>
    <p>${h(event.round_title)} · ${h(event.round_id)}</p>
    <p>公开日期 ${h(event.announced_on)}</p>
    ${schedule}
    <p>${h(event.summary)}</p>
    <p>${h(procurementDisclosureLabels[event.price_disclosure])}</p>
    ${evidence.execution_end_basis ? `<p>${h(evidence.execution_end_basis)}</p>` : ""}
    ${evidence.applicable_price_basis ? `<p>${h(evidence.applicable_price_basis)}</p>` : ""}
    <p class="source">${h(event.source.publisher)} · ${procurementSourceLink(event.source)}</p>
    ${evidence.pricing_unit_source ? `<p class="source">计价单位依据 · ${procurementSourceLink(evidence.pricing_unit_source)}</p>` : ""}
    ${predecessors ? `<p>共同接续的原联盟</p><ul>${predecessors}</ul>` : ""}
    ${attachments ? `<ul>${attachments}</ul>` : ""}
  </article>`;
}

function priceCard(price: ProcurementResponse["prices"][number]) {
  const { execution } = price;
  const path = isTraumaRound(price.round_id) || price.round_id === sportsRound ? "/catalog/quotes/" : "/prices/";
  return `<article class="card">
    <h3><a href="${path}${encodeURIComponent(price.price_id)}">${h(price.product_system)}</a></h3>
    <p>${h(price.applicant)}</p>
    <p class="price-type">${h(price.sports_basis ? sportsPriceLabels[price.sports_basis] : price.price_type)}</p>
    ${price.sports_configuration ? `<p>原表型号或部件标识 <code>${h(price.sports_configuration)}</code></p>` : ""}
    <p class="amount">${h(price.amount)} ${h(price.unit)}</p>
    <dl>
      <dt>计价对象</dt><dd>${h(price.sports_basis ? sportsPriceSubjects[price.sports_basis] : priceSubjectLabels[price.subject_kind])}</dd>
      <dt>适用地区</dt><dd>${h(price.region)}</dd>
      ${price.hospital_id ? `<dt>适用医院</dt><dd>${h(price.hospital_id)}</dd>` : ""}
      <dt>执行期</dt><dd>${h(procurementPricePeriod(price.effective_from, price.applicable_to))}</dd>
      <dt>伴随服务费</dt><dd>${h(price.service_fee_basis)}</dd>
    </dl>
    <p>${h(priceExecutionDisclosure(price, execution))} · ${pricePolicyLinks(price.source, execution)}</p>
  </article>`;
}

export function procurementPage(filters: ProcurementFilters, results: ProcurementResponse | null,
  execution: ProcurementExecutionResponse | null = null, canViewPrices = true,
  reduction: ProcurementReductionResponse | null = null) {
  const { category, region, round_id, date } = filters;
  const spine = category === "骨科脊柱" || round_id === "GH-HD2022-1" || round_id === "national-spine-lens-sports-renewal-2026";
  const trauma = category === "骨科创伤" || isTraumaRound(round_id);
  const sports = category === "运动医学" || round_id === "GH-HD2023-1";
  const quoteRound = round_id ?? (sports ? "GH-HD2023-1" : spine ? "GH-HD2022-1" : trauma ? "LH-HD2023-12" : null);
  const next = results?.next_price_cursor;
  const nextPage = next ? `/procurement?${new URLSearchParams({ ...filters, after: next })}#prices` : null;
  return `<!doctype html>
<html lang="zh-CN"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>政策与执行价 · 骨科集采</title>
  <link rel="stylesheet" href="/assets/price-query/price.css">
  <link rel="stylesheet" href="/assets/price-query/procurement.css">
  <script src="/assets/price-query/catalog-navigation.js" defer></script>
</head><body>
  ${siteHeader}
  <main class="procurement-page">
    <h1>${sports ? "运动医学采购历史" : execution ? h(execution.category) + "集采专题" : "政策与执行价"}</h1>
    ${procurementNavigation(filters, execution)}
    ${execution ? procurementExecutionPage(execution, filters, canViewPrices, reduction) : ""}
    <section class="procurement-evidence" aria-labelledby="procurement-search">
    <h2 id="procurement-search">查询政策与执行价</h2>
    <p><a href="/policies">进入政策文件库，搜索与下载全文</a></p>
    <form action="/procurement" method="get" role="search" class="procurement-filters">
      <label>品类<input name="category" placeholder="如骨科脊柱或人工关节" value="${h(category ?? "")}" maxlength="200"></label>
      <label>地区<input name="region" placeholder="如湖南省" value="${h(region ?? "")}" maxlength="200"></label>
      <label>采购轮次<input name="round_id" list="procurement-rounds" placeholder="如 GH-HD2024-1" value="${h(round_id ?? "")}" maxlength="200"></label>
      <datalist id="procurement-rounds">
        <option value="GH-HD2021-1">人工关节国采首轮</option>
        <option value="GH-HD2024-1">人工关节协议期满接续</option>
        <option value="GH-HD2022-1">骨科脊柱国采首轮</option>
        <option value="GH-HD2023-1">运动医学国采首轮</option>
        <option value="national-spine-lens-sports-renewal-2026">骨科脊柱等接续进度</option>
        <option value="trauma-henan-alliance-2021">创伤河南十二省联盟</option>
        <option value="trauma-jjj-3n-2022">创伤京津冀「3+N」联盟</option>
        <option value="LH-HD2023-12">创伤省际联盟共同接续</option>
        <option value="trauma-jjj-renewal-2026">创伤京津冀接续进度</option>
      </datalist>
      <label>查询日期<input name="date" type="date" value="${h(date ?? "")}"></label>
      <div><button type="submit">查询</button> <a href="/procurement">清除筛选</a></div>
    </form>
    <p>政策按公开日期回看，价格按当地执行日期核对。请使用结果中的品类、地区和轮次名称筛选。</p>
    </section>
    ${results ? `<section aria-labelledby="prices">
      <h2 id="prices">执行价</h2>
      <p><a href="/catalog/quotes${quoteRound ? `?round_id=${encodeURIComponent(quoteRound)}` : ""}">按采购轮次查询已发布${spine || trauma || sports ? "价格" : "套价"}</a></p>
      ${results.prices.map(priceCard).join("") || "<p>当前筛选暂无带地方执行依据的已发布价格。</p>"}
      ${nextPage ? `<p><a href="${h(nextPage)}">下一页价格</a></p>` : ""}
    </section>
    <section aria-labelledby="events">
      <h2 id="events">政策与采购进度</h2>
      ${results.events.map(eventCard).join("") || "<p>当前筛选暂无已收录的公开政策。</p>"}
    </section>` : "<p role=\"alert\">筛选条件无效，请检查日期或其他输入。</p>"}
  </main>
</body></html>`;
}
