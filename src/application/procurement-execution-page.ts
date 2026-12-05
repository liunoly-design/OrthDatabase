import type { ProcurementReductionResponse } from "../../contracts/procurement-reduction-v1.d.ts";
import type {
  ProcurementEvent, ProcurementExecutionResponse, ProcurementExecutionScope, ProcurementExecutionStatus,
  ProcurementTimelineEvent
} from "../../contracts/procurement-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import { procurementDisclosureLabels, procurementSourceLink } from "./price-card.ts";
import type { ProcurementFilters } from "./procurement-query.ts";
import { topics } from "./procurement-topics.ts";
import { procurementReductionPage } from "./procurement-reduction-page.ts";

export const eventLabels = {
  submission: "申报",
  official_award: "正式中选",
  provisional_award: "拟中选公示",
  transition: "过渡采购",
  catalog_update: "清单更新",
  historical_data_reporting: "历史采购数据填报",
  demand_reporting: "采购需求量填报",
  award_supplement: "原轮次增补",
  agreement_signing: "三方协议签订",
  annual_renewal: "年度续签",
  local_execution: "地方执行",
  product_information_maintenance: "产品信息维护",
  product_information_confirmation: "产品信息及企业关系确认",
  product_information_notice: "产品信息公示"
} satisfies Record<ProcurementEvent["event_type"], string>;

const statusLabels = {
  active: "执行中", upcoming: "待执行", ended: "已结束", unverified: "待核验"
} satisfies Record<ProcurementExecutionStatus, string>;

const disclosureLabels = {
  disclosed: "官方已公开", referenced: "引用公开价", not_disclosed: "公告未公开价格", not_stated: "价格披露待核"
} satisfies Record<ProcurementEvent["price_disclosure"], string>;

// Province tiles are arranged by relative location. Each position is a grid cell, not a boundary.
const tiles = [
  [8, 1, "黑龙江", "黑龙江省"],
  [1, 2, "新疆", "新疆维吾尔自治区"], [5, 2, "内蒙", "内蒙古自治区"], [8, 2, "吉林", "吉林省"],
  [2, 3, "甘肃", "甘肃省"], [4, 3, "宁夏", "宁夏回族自治区"], [5, 3, "山西", "山西省"],
  [6, 3, "北京", "北京市"], [7, 3, "天津", "天津市"], [8, 3, "辽宁", "辽宁省"],
  [1, 4, "西藏", "西藏自治区"], [2, 4, "青海", "青海省"], [4, 4, "陕西", "陕西省"],
  [5, 4, "河南", "河南省"], [6, 4, "河北", "河北省"], [7, 4, "山东", "山东省"],
  [3, 5, "四川", "四川省"], [4, 5, "重庆", "重庆市"], [5, 5, "湖北", "湖北省"],
  [6, 5, "安徽", "安徽省"], [7, 5, "江苏", "江苏省"], [8, 5, "上海", "上海市"],
  [3, 6, "云南", "云南省"], [4, 6, "贵州", "贵州省"], [5, 6, "湖南", "湖南省"],
  [6, 6, "江西", "江西省"], [7, 6, "浙江", "浙江省"],
  [4, 7, "广西", "广西壮族自治区"], [5, 7, "广东", "广东省"], [6, 7, "福建", "福建省"], [8, 7, "台湾", "台湾省"],
  [3, 8, "海南", "海南省"], [4, 8, "澳门", "澳门特别行政区"], [6, 8, "香港", "香港特别行政区"]
] as const;

function procurementUrl(filters: ProcurementFilters, anchor = "") {
  return h("/procurement?" + new URLSearchParams(filters).toString() + anchor);
}

export function procurementNavigation(filters: ProcurementFilters, execution: ProcurementExecutionResponse | null) {
  const category = execution?.category ?? filters.category;
  const topic = topics.find(item => item.category === category);
  const date = filters.date;
  return `<nav class="procurement-topics-nav" aria-label="集采专题">
    <a href="/topics">专题总览</a>
    ${topics.map(item => `<a href="${procurementUrl({ category: item.category, ...(date && { date }) })}"
      ${category === item.category ? 'aria-current="page"' : ""}>${item.category}</a>`).join("")}
  </nav>${topic ? `<nav class="procurement-rounds" aria-label="采购轮次">
    ${topic.rounds.map(([round_id, title]) => `<a href="${procurementUrl({ category: topic.category, round_id, ...(date && { date }) })}"
      ${round_id === execution?.round_id ? 'aria-current="page"' : ""}>${h(title)}</a>`).join("")}
  </nav>` : ""}`;
}

function eventRegion(event: ProcurementEvent) {
  return event.region ?? (event.categories.includes("骨科创伤") ? "联盟层面" : "国家层面");
}

function timeline(entries: ProcurementTimelineEvent[]) {
  if (!entries.length) return "<p>截至查询日，暂无已收录的公开节点。</p>";
  return `<ol class="procurement-timeline">${entries.map(entry => {
    const { event, start_on: start, end_on_exclusive: end, start_time, deadline_time, start_source, end_source, end_basis, open_end } = entry;
    const isExecution = event.event_type === "local_execution" || event.event_type === "annual_renewal" || event.event_type === "transition";
    const startLabel = event.event_type === "submission" ? "申报开始" : isExecution ? "执行起日" :
      event.event_type === "catalog_update" || event.event_type === "award_supplement" ? "清单执行起日" : "开始日期";
    const endLabel = event.event_type === "submission" ? "申报截止" : isExecution ? "执行止日" :
      event.event_type === "award_supplement" ? "增补执行止日" : "截止日期";
    const group = event.event_type === "official_award" ? "正式中选公布" : eventLabels[event.event_type];
    const sameDayDeadline = start && deadline_time;
    return `<li>
      <h4>${h(group)} <span>· ${h(eventRegion(event))}</span></h4>
      <p>${event.event_type === "official_award" ? "公布日期" : "公开日期"}
        <time datetime="${h(event.announced_on)}">${h(event.announced_on)}</time>
        · ${procurementSourceLink(event.source)}</p>
      ${start ? `<p>${startLabel} <time datetime="${h(start)}">${h(start)}${start_time ? " " + h(start_time) : ""}</time>
        · ${procurementSourceLink(start_source)}</p>` : ""}
      ${sameDayDeadline ? `<p>${endLabel} <time datetime="${h(start)}">${h(start)} ${h(deadline_time)}</time>
        · ${procurementSourceLink(start_source)}</p>` : end ? `<p>${endLabel} <time datetime="${h(end)}">${h(end)}</time>（不含当日）
        · ${procurementSourceLink(end_source)}</p>` : open_end ? "<p>执行至另行通知。</p>" : ""}
      ${end_basis ? `<p>${h(end_basis)}</p>` : ""}
      <p>${h(event.summary)}</p>
    </li>`;
  }).join("")}</ol>`;
}

function provinceMap(data: ProcurementExecutionResponse, regionUrl: (region: string) => string, selectedProvince?: string) {
  const positions = new Map(tiles.map(([col, row, label, name]) => [name as string, { col, row, label }]));
  return `<figure class="procurement-map">
    <figcaption>省份执行地图 <small>地理位置示意</small></figcaption>
    <div class="procurement-map-grid">
      ${data.provinces.map(province => {
        const position = positions.get(province.region);
        if (!position) return "";
        const { col, row, label } = position;
        const scopeLabel = province.local_scopes.length ? "，含子范围资料" : "";
        const title = `${province.region} · ${statusLabels[province.status]}${scopeLabel}`;
        return `<a class="procurement-tile col-${col} row-${row}" data-status="${province.status}" data-region="${h(province.region)}"
          href="${regionUrl(province.region)}" title="${h(title)}" aria-label="${h(title)}" tabindex="-1"
          ${selectedProvince === province.region ? 'aria-current="location"' : ""}>${h(label)}
          ${province.local_scopes.length ? '<span class="procurement-subscope-mark" aria-hidden="true"></span>' : ""}</a>`;
      }).join("")}
    </div>
    <ul class="procurement-map-legend">${Object.entries(statusLabels).map(([status, label]) =>
      `<li><span class="procurement-map-key" data-status="${status}"></span>${label}</li>`).join("")}
      <li><span class="procurement-subscope-mark"></span>含子范围资料</li></ul>
  </figure>`;
}

function disclosure(scope: ProcurementExecutionScope) {
  return scope.price_disclosure === "not_stated" && scope.price_coverage.length ? "本库有公开价格" : disclosureLabels[scope.price_disclosure];
}

function regionRow(scope: ProcurementExecutionScope, href: string, nested: boolean, selected: boolean) {
  return `<tr data-region="${h(scope.region)}" data-status="${scope.status}"${nested ? ' class="procurement-local-scope"' : ""}>
    <th scope="row"><a href="${href}"${selected ? ' aria-current="location"' : ""}>${h(scope.region)}</a></th>
    <td><span class="procurement-status" data-status="${scope.status}">${statusLabels[scope.status]}</span></td>
    <td>${h(disclosure(scope))}</td>
  </tr>`;
}

function regionDetail(scope: ProcurementExecutionScope, children: ProcurementExecutionScope[], data: ProcurementExecutionResponse,
  regionUrl: (region: string) => string, canViewPrices: boolean) {
  const quoteLinks = scope.price_coverage.length
    ? [...new Set(scope.price_coverage.map(row => row.region))].map(region =>
      `<a href="/catalog/quotes?${h(new URLSearchParams({ round_id: data.round_id, region }).toString())}">查已发布价格（含历史）</a>`).join(" · ")
    : "";
  const sources = scope.timeline.filter(({ event }) => event.price_disclosure === "referenced")
    .flatMap(({ event }) => data.timeline.filter(({ event: award }) => award.event_id === event.evidence.referenced_award_event_id));
  return `<section class="procurement-region-detail" aria-labelledby="region-detail">
    <h3 id="region-detail" tabindex="-1">${h(scope.region)}</h3>
    <a class="procurement-back-to-list" href="#region-list">返回地区列表</a>
    <dl class="procurement-region-facts">
      <dt>执行状态</dt><dd><span class="procurement-status" data-status="${scope.status}">${statusLabels[scope.status]}</span></dd>
      <dt>价格披露</dt><dd>${h(disclosure(scope))}</dd>
      <dt>已入库价格</dt><dd>${scope.price_coverage.length ? scope.price_coverage.map(row =>
        `${h(row.granularity)} ${row.price_count.toLocaleString("zh-CN")} 条`).join("、") : "暂无"}${canViewPrices && quoteLinks ? ` · ${quoteLinks}` : ""}</dd>
    </dl>
    ${children.length ? `<p>子范围资料 ${children.map(child => `<a href="${regionUrl(child.region)}">${h(child.region)}</a>`).join("、")}</p>` : ""}
    ${!scope.timeline.length ? "<p>这个范围暂无可核验的已收录执行公告。</p>" : `<h4>当地依据</h4>
      <ul class="procurement-region-sources">${scope.timeline.map(({ event }) => `<li>
        <p><strong>${h(eventLabels[event.event_type])}</strong> · ${h(event.source.publisher)}
          · ${procurementSourceLink(event.source)}</p>
        <p>${h(event.summary)}</p>
        <p>${h(procurementDisclosureLabels[event.price_disclosure])}</p>
        ${event.evidence.attachments?.length ? `<ul>${event.evidence.attachments.map(attachment =>
          `<li>${procurementSourceLink(attachment)}</li>`).join("")}</ul>` : ""}
      </li>`).join("")}</ul>
      ${sources.length ? `<p>引用的正式价格依据 ${[...new Set(sources.map(({ event }) => procurementSourceLink(event.source)))].join(" · ")}</p>` : ""}
      <details><summary>查看该地区的起止节点</summary>${timeline(scope.timeline)}</details>`}
  </section>`;
}

export function procurementExecutionPage(data: ProcurementExecutionResponse, filters: ProcurementFilters, canViewPrices: boolean,
  reduction: ProcurementReductionResponse | null) {
  const { category, round_id, date, provinces, other_regions, national_prices } = data;
  const { region } = filters;
  const exact = { category, round_id, ...(filters.date && { date }) };
  const regionUrl = (selected: string) => procurementUrl({ ...exact, region: selected }, "#region-detail");
  const selectedProvince = provinces.find(scope => scope.region === region || scope.local_scopes.some(child => child.region === region));
  const subregions = provinces.flatMap(scope => scope.local_scopes);
  const selected = [...provinces, ...subregions, ...other_regions].find(scope => scope.region === region);
  const withEvidence = (scope: ProcurementExecutionScope) => scope.timeline.length > 0 || scope.price_coverage.length > 0;
  const list = [...provinces].sort((a, b) =>
    Number(withEvidence(b) || b.local_scopes.length > 0) - Number(withEvidence(a) || a.local_scopes.length > 0));
  const visibleTimeline = data.timeline.filter(({ event }) => !event.region);
  const localTimeline = data.timeline.filter(({ event }) => event.region && (!region || event.region === region));
  const verified = provinces.filter(scope => scope.has_execution_evidence).length;
  const partial = provinces.filter(scope => !scope.has_execution_evidence && scope.local_scopes.some(child => child.has_execution_evidence)).length;
  const title = topics.find(topic => topic.category === category)?.rounds.find(([id]) => id === round_id)?.[1] ?? round_id;
  const sourceRoundTitle = data.timeline[0]?.event.round_title;
  const regionalReduction = !!region && region !== "全国";
  const reductionSection = reduction ? procurementReductionPage(reduction, regionalReduction ?
    procurementUrl(exact, "#procurement-reductions") : undefined) : "";
  return `<section class="procurement-round-heading" aria-labelledby="round-title">
    <h2 id="round-title">${h(title)} <span>${h(round_id)}</span></h2>
    ${sourceRoundTitle ? `<p>${h(sourceRoundTitle)}</p>` : ""}
    <form class="procurement-date" action="/procurement#regional-execution" method="get">
      <input type="hidden" name="category" value="${h(category)}">
      <input type="hidden" name="round_id" value="${h(round_id)}">
      ${region ? `<input type="hidden" name="region" value="${h(region)}">` : ""}
      <label>查询日（北京时间）<input name="date" type="date" value="${h(date)}" required></label>
      <button type="submit">查看该日</button>
    </form>
    <p class="procurement-section-links"><a href="#timeline">轮次时间线</a> <a href="#regional-execution">地区执行</a>
      ${reduction ? '<a href="#procurement-reductions">可比降幅</a>' : ""}</p>
  </section>
  <section class="procurement-evidence" aria-labelledby="timeline">
    <h3 id="timeline">轮次时间线</h3>
    ${timeline(visibleTimeline.length ? visibleTimeline : localTimeline)}
    ${visibleTimeline.length && localTimeline.length
      ? `<details><summary>地区时间线 · ${localTimeline.length} 个节点</summary>${timeline(localTimeline)}</details>` : ""}
    ${national_prices.length ? `<p>全国已入库价格
      ${national_prices.map(row => `${h(row.granularity)} ${row.price_count.toLocaleString("zh-CN")} 条`).join("、")}
      ${canViewPrices ? ` · <a href="/catalog/quotes?${h(new URLSearchParams({ round_id, region: "全国" }).toString())}">查全国已发布价格（含历史）</a>` : ""}</p>` : ""}
    ${regionalReduction ? "" : reductionSection}
  </section>
  <section class="procurement-evidence" aria-labelledby="regional-execution">
    <h3 id="regional-execution">地区执行</h3>
    <p>已收录执行起日依据 ${verified} 个省级范围、${partial} 个仅有子范围依据的省级地区。</p>
    <p class="procurement-muted">执行状态按查询日和公告适用范围判断。只有起日、缺少后续效力依据的，后续日期显示待核验。价格披露和入库情况单独列示。</p>
    <div class="procurement-region-grid">
      ${provinceMap(data, regionUrl, selectedProvince?.region)}
      <section class="procurement-list" aria-labelledby="region-list">
        <h4 id="region-list" tabindex="-1">地区列表</h4>
        <div class="procurement-list-scroll">
          <table><thead><tr><th scope="col">地区</th><th scope="col">执行状态</th><th scope="col">价格披露</th></tr></thead>
          <tbody>${list.map(province => regionRow(province, regionUrl(province.region), false, selected === province) +
            province.local_scopes.map(child => regionRow(child, regionUrl(child.region), true, selected === child)).join("")).join("")}
            ${other_regions.map(scope => regionRow(scope, regionUrl(scope.region), false, selected === scope)).join("")}
          </tbody></table>
        </div>
      </section>
    </div>
    ${selected ? regionDetail(selected, selectedProvince === selected ? selectedProvince.local_scopes : [], data, regionUrl, canViewPrices) :
      `<p id="region-detail">${region ? "该筛选地区暂无已收录资料。" : "选择地区查看当地公告、适用范围和公开价格。"}</p>`}
    ${regionalReduction ? reductionSection : ""}
  </section>`;
}
