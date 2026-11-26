import express from "express";
import type { Pool } from "pg";
import type {
  CatalogKey, CatalogList, CatalogPrice, CatalogStatus, CatalogSystemResponse, CatalogSystemSummary
} from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference, WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import {
  catalogSystemStatus, priceSystemFilters, queryCatalogPrice, queryCatalogPricedComponents, queryCatalogSystem,
  queryCatalogSystems, systemFilters, validCatalogKeyPart
} from "./catalog-system-query.ts";

const systemsPath = "/catalog/systems";
const keyPath = ({ namespace, value }: CatalogKey) => `${encodeURIComponent(namespace)}/${encodeURIComponent(value)}`;
const subjectLabels = {
  kit_category: "产品系统类别", kit: "具体产品系统", component: "部件", product_spec: "品规"
} satisfies Record<CatalogPrice["subject_kind"], string>;

function catalogPage(title: string, content: string) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${h(title)} · 骨科集采</title>
  <link rel="stylesheet" href="/assets/price-query/price.css">
</head>
<body>
  <header class="site-header"><a href="/">骨科集采<span> · 公开价格</span></a></header>
  <main>
    <h1>${h(title)}</h1>
    ${content}
  </main>
</body>
</html>`;
}

function officialLink(title: string, url: string) {
  const destination = URL.parse(url);
  return destination?.protocol === "https:" && !destination.username && !destination.password
    ? `<a href="${h(destination.href)}">${h(title)}</a>`
    : h(title);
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
  if (!results.items.length) return `<p>${h(empty)}</p>`;
  const items = results.items.map(({ key, name, category, applicant, status, scope }) => `<article class="card">
    <h3><a href="${systemsPath}/${keyPath(key)}">${h(name)} · ${h(key.value)}</a></h3>
    <p>${h(applicant)} · ${h(category)} · ${h(statusText(status))}</p>
    <p class="location">${h([key.namespace, scope.source_version].filter(Boolean).join(" · "))}</p>
  </article>`).join("");
  const next = results.next_cursor && `${path}?${new URLSearchParams({ ...filters, after: results.next_cursor })}`;
  return `${items}${next ? `<p><a href="${h(next)}">下一页系统</a></p>` : ""}`;
}

function priceEvidence(price: CatalogPrice) {
  if (!("source" in price)) {
    return price.evidence.map(ref => `<p class="source">${officialLink(ref.title, ref.url)} · ${h(evidenceLocation(ref))}</p>`).join("");
  }
  const source = price.source;
  return `<p class="source">${h(source.publisher)} · ${officialLink(source.notice_title, source.notice_url)}</p>
    <p class="source">${officialLink(source.attachment_title, source.attachment_url)}</p>
    <p class="location">${h(source.sheet_name)} · 第 ${h(source.row_number)} 行 · ${h(source.price_cell)}</p>`;
}

function pricePeriod(price: CatalogPrice) {
  const { effective_from: from, effective_to: to } = price;
  const open = !("source" in price) && price.effective_to_basis === "open";
  if (!from && !to && !open) return "适用期未披露";
  const start = from ? `自 ${from} 起` : "起始日期未披露";
  const end = to ? `截至 ${to}${"source" in price ? "（不含当日）" : "（含当日）"}`
    : open ? "无截止日期" : "截止日期未披露";
  return `${start}，${end}`;
}

function priceCard(price: CatalogPrice, evidence?: WorkbookEvidence) {
  return `<article class="card">
    <p class="price-type">${h(price.price_type)}</p>
    <p class="amount">${h(price.amount)} ${h(price.unit ?? "元")}</p>
    ${"source" in price ? `<p>${h(price.applicant)} · ${h(price.product_system)}</p>` : ""}
    <dl>
      <dt>原价格编码</dt><dd>${h(price.price_id)}</dd>
      <dt>计价对象</dt><dd>${h(subjectLabels[price.subject_kind])}</dd>
      <dt>适用地区</dt><dd>${h(price.region)}</dd>
      ${price.hospital_id ? `<dt>适用医院</dt><dd>${h(price.hospital_id)}</dd>` : ""}
      <dt>适用期</dt><dd>${h(pricePeriod(price))}</dd>
      ${price.unit === null ? "<dt>计价单位</dt><dd>计价单位未披露</dd>" : ""}
    </dl>
    ${"source" in price ? `<p><a href="/prices/${encodeURIComponent(price.price_id)}">查看原价详情</a></p>` : ""}
    ${priceEvidence(price)}
    ${evidence ? `<details class="source"><summary>核对系统与报价的关联证据</summary>${workbookEvidence(evidence)}</details>` : ""}
  </article>`;
}

function detailPage({ system, prices }: CatalogSystemResponse, pricedComponents: CatalogKey[]) {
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
    priceCard(price, system.price_links.find(link => link.price_id === price.price_id)?.evidence)).join("");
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
      res.status(400).send(catalogPage("查询条件无效", `<p><a href="${systemsPath}">返回按系统查</a></p>`));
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
      <form action="${systemsPath}" method="get" role="search">
        <label for="system-query">系统名称或编码</label>
        <div class="search-controls">
          <input id="system-query" name="q" value="${h(q ?? "")}" maxlength="200">
          <button type="submit">查询</button>
        </div>
        ${namespace ? `<input type="hidden" name="namespace" value="${h(namespace)}">` : ""}
        ${status ? `<input type="hidden" name="status" value="${h(status)}">` : ""}
      </form>
      <section aria-label="系统查询结果">
        ${systemResults(results, "暂无匹配的已发布系统，请核对名称或编码。", systemsPath, nextFilters)}
      </section>`));
  });
  router.get("/systems/:namespace/:value", async (req, res) => {
    const { namespace, value } = req.params;
    if (!validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).send(catalogPage("系统编码无效", `<p><a href="${systemsPath}">返回按系统查</a></p>`));
      return;
    }
    const detail = await queryCatalogSystem(pool, { namespace, value });
    if (!detail) {
      res.status(404).send(catalogPage("暂无这条已发布系统", `<p><a href="${systemsPath}">返回按系统查</a></p>`));
      return;
    }
    res.send(detailPage(detail, await queryCatalogPricedComponents(pool, detail.system)));
  });
  router.get("/prices/:priceId/systems", async (req, res) => {
    const filters = priceSystemFilters(req.query);
    const { priceId } = req.params;
    if (!filters || !validCatalogKeyPart(priceId)) {
      res.status(400).send(catalogPage("查询条件无效", '<p><a href="/">返回价格查询</a></p>'));
      return;
    }
    const price = await queryCatalogPrice(pool, priceId);
    if (!price) {
      res.status(404).send(catalogPage("暂无这条已发布价格", '<p><a href="/">返回价格查询</a></p>'));
      return;
    }
    const results = await queryCatalogSystems(pool, filters, priceId);
    res.send(catalogPage("报价关联的具体系统", `
      ${priceCard(price)}
      <section aria-labelledby="verified-systems">
        <h2 id="verified-systems">已核验的具体系统</h2>
        ${systemResults(results, "暂无已核验的具体系统。", `/catalog/prices/${encodeURIComponent(priceId)}/systems`)}
      </section>`));
  });
  return router;
}
