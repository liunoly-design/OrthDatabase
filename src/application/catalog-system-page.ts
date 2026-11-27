import express from "express";
import type { Pool } from "pg";
import type {
  CatalogKey, CatalogList, CatalogPrice, CatalogStatus, CatalogSystemResponse, CatalogSystemSummary
} from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference, WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import { catalogPricePeriod } from "./catalog-period.ts";
import { publicPage, searchStatus } from "./page.ts";
import {
  officialLink, priceExecutionDisclosure, priceSubjectLabels, procurementPricePeriod, publishedPriceEvidence
} from "./price-card.ts";
import { queryProcurementPriceContexts, readPriceSnapshot, type ProcurementPriceContext } from "./procurement-query.ts";
import { searchSystemPrices } from "./price-query.ts";
import {
  catalogSystemStatus, priceSystemFilters, queryCatalogPrice, queryCatalogPricedComponents, queryCatalogSystem,
  queryCatalogSystems, systemFilters, validCatalogKeyPart
} from "./catalog-system-query.ts";

const systemsPath = "/catalog/systems";
const keyPath = ({ namespace, value }: CatalogKey) => `${encodeURIComponent(namespace)}/${encodeURIComponent(value)}`;

function catalogPage(title: string, content: string) {
  return publicPage(title, `<h1>${h(title)}</h1>${content}`);
}

function evidenceLocation(evidence: EvidenceReference) {
  if ("section" in evidence) return evidence.section;
  if ("page" in evidence) return `第 ${evidence.page} 页`;
  const cells = new Set([...(evidence.cells ?? []), ...(evidence.price_cell ? [evidence.price_cell] : [])]);
  return [evidence.sheet_name, `第 ${evidence.row_number} 行`, [...cells].join("、")].filter(Boolean).join(" · ");
}

function workbookEvidence(evidence: WorkbookEvidence) {
  return `<p class="source">${officialLink(evidence.title, evidence.url)} · ${officialLink("发布公告", evidence.notice_url)}</p>
    <p class="location">${h(evidenceLocation(evidence))}</p>`;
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

function priceEvidence(price: CatalogPrice, execution?: ProcurementPriceContext["execution"]) {
  return "source" in price ? publishedPriceEvidence(price.source, execution) :
    price.evidence.map(ref => `<p class="source">${officialLink(ref.title, ref.url)} · ${h(evidenceLocation(ref))}</p>`).join("");
}

function priceCard(
  price: CatalogPrice & { superseded_by_price_id?: string | null },
  context?: ProcurementPriceContext,
  association?: WorkbookEvidence
) {
  const nationalAward = price.region === "全国" && price.price_type === "正式中选价";
  const detail = `/prices/${encodeURIComponent(price.price_id)}`;
  const localLookup = price.round_id && `/procurement?${new URLSearchParams({ round_id: price.round_id })}`;
  return `<article class="card">
    ${"source" in price ? `<h3><a href="${detail}">${h(price.product_system)}</a></h3>
    <p>${h(price.applicant)}</p>` : ""}
    <p class="price-type">${h(price.price_type)}</p>
    <p>${nationalAward ? "发布范围 · 全国（国采中选结果）" : `适用地区 · ${h(price.region || "未披露")}`}</p>
    <p class="amount">${h(price.amount)} ${h(price.unit ?? "元")}</p>
    ${price.superseded_by_price_id ? '<p class="state state-warning">已被官方更正</p>' : ""}
    <dl>
      <dt>原价格编码</dt><dd>${h(price.price_id)}</dd>
      <dt>计价对象</dt><dd>${h(priceSubjectLabels[price.subject_kind])}</dd>
      ${price.hospital_id ? `<dt>适用医院</dt><dd>${h(price.hospital_id)}</dd>` : ""}
      <dt>${context ? "执行期" : "适用期"}</dt>
      <dd>${h(context ? procurementPricePeriod(price.effective_from, context.applicable_to) : catalogPricePeriod(price, "，"))}</dd>
      ${price.unit === null ? "<dt>计价单位</dt><dd>计价单位未披露</dd>" : ""}
    </dl>
    ${nationalAward ? `<p>地方执行日期以当地政策为准。${localLookup ? `<a href="${h(localLookup)}">查看本轮地方执行依据</a>` : ""}</p>` : ""}
    ${context && "source" in price ? `<p>${h(priceExecutionDisclosure(price.source, context.execution))}</p>` : ""}
    ${priceEvidence(price, context?.execution)}
    ${association ? `<details class="source"><summary>核对系统与报价的关联证据</summary>${workbookEvidence(association)}</details>` : ""}
  </article>`;
}

function detailPage(
  { system, prices }: CatalogSystemResponse, pricedComponents: CatalogKey[],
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
      <details class="source"><summary>核对组成证据</summary>${workbookEvidence(member.evidence)}</details>
    </article>`;
  }).join("");
  const linkedPrices = prices.map(price =>
    priceCard(price, priceContexts.get(price.price_id), system.price_links.find(link => link.price_id === price.price_id)?.evidence)).join("");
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
      ${workbookEvidence(system.evidence)}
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
  router.get("/systems", async (req, res) => {
    const filters = systemFilters(req.query);
    if (!filters) {
      res.status(400).send(catalogPage("按系统查", `<p class="state state-error" role="alert">查询条件无效，请检查输入。</p>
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
    res.send(catalogPage("按系统查", `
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
      </section>`));
  });
  router.get("/quotes", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const { results, contexts } = await readPriceSnapshot(pool, async reader => {
      const results = await searchSystemPrices(reader, req.query);
      const contexts = await queryProcurementPriceContexts(reader, results?.prices.map(price => price.price_id) ?? []);
      return { results, contexts };
    });
    if (!results) res.status(400);
    const next = results?.next_cursor && new URLSearchParams({ q, after: results.next_cursor });
    res.send(catalogPage("查询套价", `
      <p><a href="${systemsPath}">按名称或编码查具体系统</a></p>
      <form method="get" action="/catalog/quotes" role="search" data-catalog-search>
        <label for="quote-query">申报企业、产品系统类别或价格编码</label>
        <div class="search-controls">
          <input id="quote-query" name="q" value="${h(q)}" maxlength="200">
          <button type="submit">查询套价</button>
        </div>
      </form>
      ${searchStatus}
      ${results ? `<section aria-label="套价查询结果" data-catalog-results>
        ${results.prices.map(price => priceCard(price, contexts.get(price.price_id))).join("") || '<p class="state state-info">暂无匹配的已发布套价。</p>'}
        ${next ? `<p><a href="/catalog/quotes?${h(next.toString())}">下一页套价</a></p>` : ""}
      </section>` : '<p class="state state-error" role="alert">查询条件无效，请检查输入。</p>'}`));
  });
  router.get("/systems/:namespace/:value", async (req, res) => {
    const { namespace, value } = req.params;
    if (!validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).send(catalogPage("系统详情", `<p class="state state-error" role="alert">系统编码无效。</p><p><a href="${systemsPath}">返回按系统查</a></p>`));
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
      res.status(404).send(catalogPage("系统详情", `<p class="state state-info">暂无这条已发布系统。</p><p><a href="${systemsPath}">返回按系统查</a></p>`));
      return;
    }
    res.send(detailPage(result.detail, result.components, result.contexts));
  });
  router.get("/prices/:priceId/systems", async (req, res) => {
    const filters = priceSystemFilters(req.query);
    const { priceId } = req.params;
    if (!filters || !validCatalogKeyPart(priceId)) {
      res.status(400).send(catalogPage("报价关联的具体系统", `<p class="state state-error" role="alert">查询条件无效，请检查输入。</p>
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
      res.status(404).send(catalogPage("报价关联的具体系统", `<p class="state state-info">暂无这条已发布价格。</p>
        <p><a href="/">返回价格查询</a></p>`));
      return;
    }
    const { price, systems, context } = result;
    res.send(catalogPage("报价关联的具体系统", `
      ${priceCard(price, context)}
      <section aria-labelledby="verified-systems">
        <h2 id="verified-systems">已核验的具体系统</h2>
        ${systemResults(systems, "暂无已核验的具体系统。", `/catalog/prices/${encodeURIComponent(priceId)}/systems`)}
      </section>`));
  });
  return router;
}
