import { feedbackFormPath } from "../feedback-contract.ts";
import express from "express";
import type { Request, Response } from "express";
import type { Pool } from "pg";
import type {
  CatalogKey, CatalogList, CatalogPrice, CatalogStatus, CatalogSystemSummary
} from "../../contracts/catalog-v1.d.ts";
import type { PriceSearchResult } from "../../contracts/price-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import { catalogPricePeriod } from "./catalog-period.ts";
import { publicPage, searchStatus, webPageForRequest } from "./page.ts";
import {
  priceExecutionDisclosure, pricePolicyLinks, priceSubjectLabels, procurementPricePeriod
} from "./price-card.ts";
import { queryProcurementPriceContexts, readPriceSnapshot, type ProcurementPriceContext } from "./procurement-query.ts";
import { sportsPriceLabels, sportsPriceSubjects, sportsRound } from "../sports-procurement.ts";
import { isTraumaRound, searchQuotePrices } from "./price-query.ts";
import {
  catalogSystemStatus, priceSystemFilters, queryCatalogPrice, queryCatalogPricedComponents, queryCatalogSystem,
  queryCatalogSystems, systemFilters, validCatalogKeyPart, type CatalogSystemRead
} from "./catalog-system-query.ts";

const systemsPath = "/catalog/systems";
const keyPath = ({ namespace, value }: CatalogKey) => `${encodeURIComponent(namespace)}/${encodeURIComponent(value)}`;
const traumaCoverage: Record<string, string> = {
  "trauma-henan-alliance-2021": "已核验的河北、青海价格对应可单独采购的螺钉。接骨板和髓内钉系统执行套价。",
  "trauma-jjj-3n-2022": "本期核实的新疆名单和烟台结果表缺少可逐规格定位的部件价。",
  "LH-HD2023-12": "本期部件价来自青海品规表。湖南公开金额对应企业、目录和材质。",
  "trauma-jjj-renewal-2026": "北京已公告历史采购数据填报，四川和内蒙古已公告需求量填报。正式中选价格待公开核验。"
};

function catalogPage(title: string, content: string) {
  return publicPage(title, `<h1>${h(title)}</h1>${content}`);
}

function statusText({ kind, source_text }: CatalogStatus) {
  const label = catalogSystemStatus[kind];
  return source_text && source_text !== label ? `${label}（原文：${source_text}）` : label;
}

function systemResults(
  results: CatalogList<CatalogSystemSummary>, empty: string, path: string, filters: Record<string, string> = {}
) {
  if (!results.items.length) return `<p class="state state-info">${h(empty)}</p>`;
  const items = results.items.map(({ key, name, category, applicant, status, scope }) => `<article class="card">
    <h3><a href="${systemsPath}/${keyPath(key)}">${h(name)} · ${h(key.value)}</a></h3>
    <p>${h(applicant)} · ${h(category)} · ${h(statusText(status))}</p>
    <p class="location">${h([key.namespace, scope.source_version].filter(Boolean).join(" · "))}</p>
  </article>`).join("");
  const next = results.next_cursor && `${path}?${new URLSearchParams({ ...filters, after: results.next_cursor })}`;
  return `${items}${next ? `<p><a href="${h(next)}">下一页系统</a></p>` : ""}`;
}

function priceCard(
  price: (CatalogPrice | PriceSearchResult) & { superseded_by_price_id?: string | null },
  context?: ProcurementPriceContext,
  returnTo?: string
) {
  const nationalAward = price.region === "全国" && price.price_type === "正式中选价";
  const code = encodeURIComponent(price.price_id);
  const params = returnTo ? "?" + new URLSearchParams({ quote_results: returnTo }) : "";
  const spine = price.round_id === "GH-HD2022-1";
  const trauma = isTraumaRound(price.round_id);
  const sports = price.round_id === sportsRound;
  const basis = "sports_basis" in price ? price.sports_basis : undefined;
  const configuration = "sports_configuration" in price ? price.sports_configuration : undefined;
  const detail = spine || trauma || sports ? `/catalog/quotes/${code}${params}` : `/prices/${code}`;
  const localLookup = price.round_id && `/procurement?${new URLSearchParams({ round_id: price.round_id })}`;
  return `<article class="card">
    ${"source" in price ? `<h3><a href="${detail}">${h(price.product_system)}</a></h3>
    <p>${h(price.applicant)}</p>` : ""}
    <p class="price-type">${h(basis ? sportsPriceLabels[basis] : price.price_type)}</p>
    ${configuration ? `<p>原表型号或部件标识 <code>${h(configuration)}</code></p>` : ""}
    <p>${nationalAward ? "发布范围 · 全国（国采中选结果）" : `适用地区 · ${h(price.region || "未披露")}`}</p>
    <p class="amount">${h(price.amount)} ${h(price.unit ?? "元")}</p>
    ${price.superseded_by_price_id ? '<p class="state state-warning">已被官方更正</p>' : ""}
    <dl>
      <dt>原价格编码</dt><dd>${h(price.price_id)}</dd>
      <dt>计价对象</dt><dd>${h(basis ? sportsPriceSubjects[basis] : priceSubjectLabels[price.subject_kind])}</dd>
      ${price.round_id ? `<dt>采购轮次</dt><dd>${h(price.round_id)}</dd>` : ""}
      ${price.subject_kind === "kit" ? `<dt>产品系统编码</dt><dd>${h(price.kit_version_id)}</dd>` : ""}
      ${spine || trauma ? `<dt>伴随服务费</dt><dd>${h(price.service_fee_basis)}</dd>` : ""}
      ${price.hospital_id ? `<dt>适用医院</dt><dd>${h(price.hospital_id)}</dd>` : ""}
      <dt>${context ? "执行期" : "适用期"}</dt>
      <dd>${h(context ? procurementPricePeriod(price.effective_from, context.applicable_to) : catalogPricePeriod(price, "，"))}</dd>
      ${price.unit === null ? "<dt>计价单位</dt><dd>计价单位未披露</dd>" : ""}
    </dl>
    ${nationalAward ? `<p>地方执行日期以当地政策为准。${localLookup ? `<a href="${h(localLookup)}">查看本轮地方执行依据</a>` : ""}</p>` : ""}
    ${context && "source" in price ? `<p>${h(priceExecutionDisclosure(price, context.execution))} ·
      ${pricePolicyLinks(price.source, context.execution)}</p>` : ""}
  </article>`;
}

function detailPage(
  { system, prices }: CatalogSystemRead, pricedComponents: CatalogKey[],
  priceContexts: ReadonlyMap<string, ProcurementPriceContext>
) {
  const members = system.members.map(member => {
    const priced = pricedComponents.some(({ namespace, value }) =>
      namespace === member.component.namespace && value === member.component.value);
    return `<article class="card">
      <h3><a href="/catalog/products/component/${keyPath(member.component)}">${h(member.role)}</a></h3>
      <p class="location">部件编号 ${h(member.component.value)}</p>
      <p>${h(statusText(member.status))}${member.accessory && !member.role.includes("配件") ? " · 配件" : ""}</p>
      <p>${priced ? "已披露部件价" : "单价未披露"}</p>
    </article>`;
  }).join("");
  const linkedPrices = prices.map(price =>
    priceCard(price, priceContexts.get(price.price_id))).join("");
  return catalogPage(system.name, `
    <p><a href="${systemsPath}">按系统查</a></p>
    <section class="card" aria-label="系统信息">
      <dl>
        <dt>系统编码</dt><dd>${h(system.key.value)}</dd>
        <dt>来源命名空间</dt><dd>${h(system.key.namespace)}</dd>
        <dt>申报企业</dt><dd>${h(system.applicant)}</dd>
        <dt>产品系统类别</dt><dd>${h(system.category)}</dd>
        <dt>系统状态</dt><dd>${h(statusText(system.status))}</dd>
        <dt>采购轮次</dt><dd>${h(system.scope.round_id)}</dd>
        <dt>清单来源</dt><dd>${h([system.scope.source_region, system.scope.source_version].filter(Boolean).join(" · ") || "未披露")}</dd>
      </dl>
    </section>
    <section aria-labelledby="composition">
      <h2 id="composition">组成部件</h2>
      ${members || "<p>暂无已核验的组成部件。</p>"}
    </section>
    <section aria-labelledby="linked-prices">
      <h2 id="linked-prices">已核验报价</h2>
      ${linkedPrices || "<p>暂无已核验的关联报价。</p>"}
    </section>`);
}

export function createCatalogSystemPageRouter(pool: Pool) {
  const router = express.Router();
  const render = (req: Request, res: Response, title: string, content: string) =>
    webPageForRequest(res, catalogPage(title, content), req.originalUrl);
  router.get("/systems", async (req, res) => {
    const filters = systemFilters(req.query);
    if (!filters) {
      res.status(400).send(render(req, res, "按系统查", `<p class="state state-error" role="alert">查询条件无效，请检查输入。</p>
        <p><a href="${systemsPath}">返回按系统查</a></p>`));
      return;
    }
    const { q, namespace, status } = filters;
    const results = await queryCatalogSystems(pool, filters);
    const nextFilters = {
      ...(q !== undefined && { q }),
      ...(namespace !== undefined && { namespace }),
      ...(status !== undefined && { status })
    };
    res.send(render(req, res, "按系统查", `
      <p><a href="/catalog/quotes">按企业或类别查套价</a></p>
      <form action="${systemsPath}" method="get" role="search" data-catalog-search>
        <label for="system-query">系统名称或编码</label>
        <div class="search-controls">
          <input id="system-query" name="q" value="${h(q ?? "")}" maxlength="200">
          <button type="submit">查询</button>
        </div>
        ${namespace ? `<input type="hidden" name="namespace" value="${h(namespace)}">` : ""}
        ${status ? `<input type="hidden" name="status" value="${h(status)}">` : ""}
      </form>
      ${searchStatus}
      <section aria-label="系统查询结果" data-catalog-results>
        ${systemResults(results, "暂无匹配的已发布系统，请核对名称或编码。", systemsPath, nextFilters)}
        ${results.items.length ? "" : `<p><a href="${h(feedbackFormPath({
          page: "systems", filters: { ...nextFilters, ...(typeof req.query.after === "string" && { after: req.query.after }) }
        }))}">提交反馈</a></p>`}
      </section>`));
  });
  router.get("/quotes", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const round = typeof req.query.round_id === "string" ? req.query.round_id : "";
    const spine = round === "GH-HD2022-1";
    const pending = round === "national-spine-lens-sports-renewal-2026";
    const trauma = isTraumaRound(round);
    const sports = round === sportsRound;
    const region = (trauma || sports) && typeof req.query.region === "string" ? req.query.region : "";
    const object = req.query.object === "system" || req.query.object === "component" ? req.query.object : "";
    const sportsBasis = sports && typeof req.query.sports_basis === "string" ? req.query.sports_basis : "";
    const filters = { q, ...(round && { round_id: round }), ...(object && { object }), ...(region && { region }),
      ...(sportsBasis && { sports_basis: sportsBasis }) };
    const returnTo = "/catalog/quotes?" + new URLSearchParams({
      ...filters, ...(typeof req.query.after === "string" && { after: req.query.after })
    });
    const { results, contexts, coverage } = await readPriceSnapshot(pool, async reader => {
      const results = await searchQuotePrices(reader, req.query);
      const contexts = await queryProcurementPriceContexts(reader, results?.prices.map(price => price.price_id) ?? []);
      const coverage = results && (trauma || sports || ["GH-HD2021-1", "GH-HD2022-1", "GH-HD2024-1"].includes(round)) && !req.query.after
        ? (await reader.query<{ region: string; subject_kind: "kit" | "kit_category" | "component"; total: string }>(`
          SELECT region, subject_kind, count(*)::text AS total FROM orth_catalog.price_v1
          WHERE round_id = $1
          GROUP BY region, subject_kind ORDER BY region, subject_kind
        `, [round])).rows : [];
      return { results, contexts, coverage };
    });
    if (!results) res.status(400);
    const next = results?.next_cursor && new URLSearchParams({ ...filters, after: results.next_cursor });
    const componentHistory = spine || pending || trauma || sports;
    const title = sports ? "运动医学中选价格" : trauma ? "创伤部件价格沿革" : spine || pending ? "脊柱历史中选价" : "查询套价";
    const category = sports ? "运动医学" : trauma ? "骨科创伤" : spine || pending ? "骨科脊柱" : "人工关节";
    const policy = new URLSearchParams({ category, ...(round && { round_id: round }) });
    res.send(render(req, res, title, `
      ${sports ? "" : `<p><a href="${systemsPath}">按名称或编码查具体系统</a></p>`}
      <p><a href="/procurement?${h(policy.toString())}">查看${category}政策与官方附件</a>
        ${sports ? ' · <a href="/procurement?category=运动医学">全部运动医学进度</a>' :
          trauma ? ' · <a href="/procurement?category=骨科创伤">全部创伤轮次</a>' :
          spine || pending ? ` · <a href="/catalog/quotes?round_id=${spine ? "national-spine-lens-sports-renewal-2026" : "GH-HD2022-1"}">${spine ? "查看接续阶段" : "查看首轮价格"}</a>` :
          ' · <a href="/catalog/quotes?round_id=GH-HD2022-1">查看脊柱国采首轮</a> · <a href="/catalog/quotes?round_id=LH-HD2023-12">查看创伤部件价格</a> · <a href="/catalog/quotes?round_id=GH-HD2023-1">查看运动医学价格</a>'}</p>
      <form method="get" action="/catalog/quotes" role="search" data-catalog-search>
        <label for="quote-round">采购轮次</label>
        <input id="quote-round" name="round_id" list="quote-rounds" value="${h(round)}" maxlength="200">
        <datalist id="quote-rounds">
          <option value="GH-HD2021-1">人工关节国采首轮</option>
          <option value="GH-HD2024-1">人工关节协议期满接续</option>
          <option value="GH-HD2022-1">骨科脊柱国采首轮</option>
          <option value="${sportsRound}">运动医学国采首轮</option>
          <option value="national-spine-lens-sports-renewal-2026">骨科脊柱等接续进度</option>
          <option value="trauma-henan-alliance-2021">创伤河南十二省联盟</option>
          <option value="trauma-jjj-3n-2022">创伤京津冀「3+N」联盟</option>
          <option value="LH-HD2023-12">创伤省际联盟共同接续</option>
          <option value="trauma-jjj-renewal-2026">创伤京津冀接续进度</option>
        </datalist>
        ${trauma || sports ? `<label for="quote-region">地区</label>
          <input id="quote-region" name="region" value="${h(region)}" maxlength="200" placeholder="如青海省">` : ""}
        ${sports ? `<label for="quote-sports-basis">价格来源</label>
          <select id="quote-sports-basis" name="sports_basis">
            <option value="">全部</option>
            ${Object.entries(sportsPriceLabels).map(([value, label]) => `<option value="${value}"${value === sportsBasis ? " selected" : ""}>${h(label)}</option>`).join("")}
          </select>` : ""}
        ${spine ? `<label for="quote-object">计价对象</label>
          <select id="quote-object" name="object">
            <option value="">全部</option>
            <option value="system"${object === "system" ? " selected" : ""}>竞价组套（含国家类别报价）</option>
            <option value="component"${object === "component" ? " selected" : ""}>部件</option>
          </select>` : ""}
        <label for="quote-query">${trauma || sports ? "品种名称、型号、注册证、产品编码或医保品规编码" :
          spine ? "申报企业、系统或部件名称及编码" : "申报企业、产品系统类别或价格编码"}</label>
        <div class="search-controls">
          <input id="quote-query" name="q" value="${h(q)}" maxlength="200" placeholder="${sports ? "如半月板缝合系统" : "也可输入具体产品系统编码"}">
          <button type="submit">${componentHistory ? "查询价格" : "查询套价"}</button>
        </div>
      </form>
      ${coverage.length ? `<section aria-labelledby="round-price-coverage">
        <h2 id="round-price-coverage">本轮已发布${componentHistory ? "价格" : "套价"}范围</h2>
        <p>${coverage.map(({ region, subject_kind, total }) => `${h(region)} · ${h(priceSubjectLabels[subject_kind])} ${h(total)} 条`).join(" · ")}</p>
        ${round === "GH-HD2021-1" ? "<p>首轮联采办正式名单未列金额。具体系统金额采用已核验的地方官方供应清单。</p>" : ""}
      </section>` : ""}
      ${spine ? "<p>本页收录首轮历史报价。组套、部件和骨水泥包装以各自官方金额为准。全国公告公布日与地方执行日分别记录。</p>" : ""}
      ${pending ? "<p>已核实的接续阶段为产品信息维护、确认及公示。正式结果和价格附件待公开核验。</p>" : ""}
      ${trauma ? `<p>${h(traumaCoverage[round])}</p>` : ""}
      ${sports ? "<p>供应配置以原表体积、型号或部件标识区分。仅标为「元」的金额未披露实物计价单位。</p>" : ""}
      ${searchStatus}
      ${results ? `<section aria-label="${sports ? "运动医学价格查询结果" : trauma ? "部件价格查询结果" : "套价查询结果"}" data-catalog-results>
        ${results.prices.map(price => priceCard(price, contexts.get(price.price_id), returnTo)).join("") ||
          `<p class="state state-info">暂无匹配的已发布${componentHistory ? "价格" : "套价"}。</p><p><a href="${h(feedbackFormPath({
            page: "quotes", filters: { ...filters, ...(typeof req.query.after === "string" && { after: req.query.after }) }
          }))}">提交反馈</a></p>`}
        ${next ? `<p><a href="/catalog/quotes?${h(next.toString())}">下一页${componentHistory ? "价格" : "套价"}</a></p>` : ""}
      </section>` : '<p class="state state-error" role="alert">查询条件无效，请检查输入。</p>'}`));
  });
  router.get("/systems/:namespace/:value", async (req, res) => {
    const { namespace, value } = req.params;
    if (!validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).send(render(req, res, "系统详情", `<p class="state state-error" role="alert">系统编码无效。</p><p><a href="${systemsPath}">返回按系统查</a></p>`));
      return;
    }
    const result = await readPriceSnapshot(pool, async reader => {
      const detail = await queryCatalogSystem(reader, { namespace, value });
      if (!detail) return null;
      const components = await queryCatalogPricedComponents(reader, detail.system);
      const contexts = await queryProcurementPriceContexts(reader, detail.prices.map(price => price.price_id));
      return { detail, components, contexts };
    });
    if (!result) {
      res.status(404).send(render(req, res, "系统详情", `<p class="state state-info">暂无这条已发布系统。</p><p><a href="${systemsPath}">返回按系统查</a></p>`));
      return;
    }
    res.send(webPageForRequest(res, detailPage(result.detail, result.components, result.contexts), req.originalUrl));
  });
  router.get("/prices/:priceId/systems", async (req, res) => {
    const filters = priceSystemFilters(req.query);
    const { priceId } = req.params;
    if (!filters || !validCatalogKeyPart(priceId)) {
      res.status(400).send(render(req, res, "报价关联的具体系统", `<p class="state state-error" role="alert">查询条件无效，请检查输入。</p>
        <p><a href="/">返回价格查询</a></p>`));
      return;
    }
    const result = await readPriceSnapshot(pool, async reader => {
      const price = await queryCatalogPrice(reader, priceId);
      if (!price) return null;
      const systems = await queryCatalogSystems(reader, filters, priceId);
      const contexts = await queryProcurementPriceContexts(reader, [priceId]);
      return { price, systems, context: contexts.get(priceId) };
    });
    if (!result) {
      res.status(404).send(render(req, res, "报价关联的具体系统", `<p class="state state-info">暂无这条已发布价格。</p>
        <p><a href="/">返回价格查询</a></p>`));
      return;
    }
    const { price, systems, context } = result;
    res.send(render(req, res, "报价关联的具体系统", `
      ${priceCard(price, context)}
      <section aria-labelledby="verified-systems">
        <h2 id="verified-systems">已核验的具体系统</h2>
        ${systemResults(systems, "暂无已核验的具体系统。", `/catalog/prices/${encodeURIComponent(priceId)}/systems`)}
      </section>`));
  });
  return router;
}
