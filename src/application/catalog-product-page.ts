import type {
  CatalogKey, CatalogList, CatalogPrice, CatalogProduct, CatalogProductResponse, CatalogProductSearchHit,
  CatalogSpecification, CatalogStatus
} from "../../contracts/catalog-v1.d.ts";
import type { EvidenceReference, WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import type { SpecificationIdentifier } from "../../contracts/specification-v1.d.ts";
import { escapeHtml as h } from "../http.ts";

export const catalogProductPath = "/catalog/products";
const labels = { component: "部件", product_spec: "品规" } satisfies Record<CatalogProduct["kind"], string>;
const statuses = {
  awarded: "中选",
  not_awarded: "未中选",
  not_bid: "未投标",
  outside_scope: "非招标范围",
  revoked: "取消资格",
  unknown: "待确认"
} satisfies Record<CatalogStatus["kind"], string>;
const schemes = {
  registration_number: "注册证号",
  nhsa_27: "27 位医保码",
  udi_di: "UDI-DI",
  platform_component_code: "所关联的部件编号"
} satisfies Record<SpecificationIdentifier["scheme"], string>;

function keyPath(key: CatalogKey) {
  return `${encodeURIComponent(key.namespace)}/${encodeURIComponent(key.value)}`;
}

function detailPath(kind: CatalogProduct["kind"], key: CatalogKey) {
  return `${catalogProductPath}/${kind}/${keyPath(key)}`;
}

function page(title: string, content: string) {
  return `<!doctype html>
<html lang="zh-CN"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${h(title)} · 骨科集采</title><link rel="stylesheet" href="/assets/price-query/price.css">
</head><body>
  <header class="site-header"><a href="/">骨科集采<span> · 公开价格</span></a></header>
  <main>${content}</main>
</body></html>`;
}

function sourceLink(url: string, title: string) {
  try {
    const link = new URL(url);
    if (link.protocol === "https:" && !link.username && !link.password) {
      return `<a href="${h(link.href)}">${h(title)}</a>`;
    }
  } catch {
    // The evidence title and location remain readable.
  }
  return h(title);
}

function evidence(ref: EvidenceReference | WorkbookEvidence) {
  const location = "sheet_name" in ref ? [ref.sheet_name, `第 ${ref.row_number} 行`,
    ...new Set([...(ref.price_cell ? [ref.price_cell] : []), ...ref.cells])].join(" · ") :
    "page" in ref ? `第 ${ref.page} 页` : ref.section;
  const notice = "notice_url" in ref ? ` · ${sourceLink(ref.notice_url, "公告")}` : "";
  return `${sourceLink(ref.url, ref.title)}${notice} <span class="location">${h(location)}</span>`;
}

function evidenceList(references: readonly EvidenceReference[]) {
  return references.length ? `<ul>${references.map((ref) => `<li>${evidence(ref)}</li>`).join("")}</ul>` : "";
}

function statusText({ kind, source_text }: CatalogStatus) {
  const label = statuses[kind];
  return source_text && source_text !== label ? `${label}（原文 ${source_text}）` : label;
}

function identifierLine(identifier: SpecificationIdentifier) {
  const viaComponent = "via_component" in identifier ? "（经部件核验）" : "";
  return `<li>${schemes[identifier.scheme]}${viaComponent} <code>${h(identifier.value)}</code>
    ${evidenceList(identifier.evidence)}</li>`;
}

function productCard(product: CatalogProduct, matches: CatalogProductSearchHit["matches"] = []) {
  const { kind, key, name, scope } = product;
  const identifiers = matches.flatMap((match) => match.kind === "identifier" ? [identifierLine(match.identifier)] : []);
  const matchLabels = matches.flatMap((match) =>
    match.kind === "name" ? ["名称命中"] : match.kind === "catalog_code" ? ["编号命中"] : []);
  const model = kind === "product_spec" ? [product.model, product.specification].filter(Boolean).join(" · ") : "";
  return `<article class="card">
    <h3><a href="${detailPath(kind, key)}">${labels[kind]} · ${h(name)}</a></h3>
    <p><code>${h(key.value)}</code> · ${h(scope.round_id)}</p>
    ${model ? `<p>${h(model)}</p>` : ""}
    ${matchLabels.length ? `<p>${matchLabels.join(" · ")}</p>` : ""}
    ${identifiers.length ? `<ul>${identifiers.join("")}</ul>` : ""}
    <p class="source">${evidence(product.evidence)}</p>
  </article>`;
}

export function catalogProductSearchPage(
  { q = "", kind, namespace }: { q?: string; kind?: CatalogProduct["kind"]; namespace?: string },
  results: CatalogList<CatalogProductSearchHit> | null
) {
  const params = new URLSearchParams({ q, ...(kind && { kind }), ...(namespace && { namespace }) });
  if (results?.next_cursor) params.set("after", results.next_cursor);
  return page("按产品查", `<h1>按产品查</h1>
    <form action="${catalogProductPath}" method="get" role="search">
      <label for="product-query">产品名称或已核验编码</label>
      <div class="search-controls">
        <input id="product-query" name="q" value="${h(q)}" maxlength="200">
        <button type="submit">查询</button>
      </div>
      <p><label for="product-kind">结果类型</label>
        <select id="product-kind" name="kind">
          <option value="">全部</option>
          ${(Object.keys(labels) as CatalogProduct["kind"][]).map((value) =>
            `<option value="${value}"${value === kind ? " selected" : ""}>${labels[value]}</option>`).join("")}
        </select>
      </p>
      ${namespace ? `<input type="hidden" name="namespace" value="${h(namespace)}">` : ""}
    </form>
    ${results ? `<section aria-labelledby="product-results">
      <h2 id="product-results">查询结果</h2>
      ${results.items.map(({ product, matches }) => productCard(product, matches)).join("") ||
        "<p>暂无匹配的已发布产品。</p>"}
      ${results.next_cursor ? `<p><a href="${catalogProductPath}?${h(params.toString())}#product-results">下一页产品</a></p>` : ""}
    </section>` : "<p role=\"alert\">查询参数无效，请检查输入。</p>"}`);
}

function effectivePeriod(price: CatalogPrice) {
  if ("effective_date_text" in price && price.effective_date_text) return price.effective_date_text;
  const openEnded = "effective_to_basis" in price && price.effective_to_basis === "open";
  const exclusiveEnd = "source" in price ? price.effective_to : price.effective_to_exclusive;
  if (!price.effective_from && !price.effective_to && !exclusiveEnd && !openEnded) return "适用期未披露";
  const from = price.effective_from ? `自 ${price.effective_from} 起` : "起始日期未披露";
  const to = exclusiveEnd ? `截至 ${exclusiveEnd}（不含当日）` :
    price.effective_to ? `截至 ${price.effective_to}（含当日）` :
    openEnded ? "持续有效" : "截止日期未披露";
  return `${from} · ${to}`;
}

function priceEvidence(price: CatalogPrice) {
  if ("evidence" in price) return evidenceList(price.evidence);
  const { source } = price;
  return `<p class="source">${evidence({
    title: source.attachment_title, url: source.attachment_url, notice_url: source.notice_url, sha256: source.sha256,
    sheet_name: source.sheet_name, row_number: source.row_number, cells: [source.price_cell]
  })}</p>`;
}

function priceCard(price: CatalogPrice, componentPath?: string) {
  const { price_id, subject_kind, amount, unit, price_type, region, hospital_id, round_id, pack_quantity,
    service_fee_basis } = price;
  const encodedId = encodeURIComponent(price_id);
  const amountText = Number(amount).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pricePath = "source" in price ? `/prices/${encodedId}` : `/api/v1/specifications/prices/${encodedId}`;
  return `<article class="card" id="price-${h(price_id)}">
    <h3>${subject_kind === "component" ? "部件计价" : "品规计价"} · ${h(price_type)}</h3>
    <p class="amount">${h(amountText)} 元</p>
    <dl>
      <dt>计价单位</dt><dd>${h(unit ?? "计价单位未披露")}</dd>
      <dt>适用地区</dt><dd>${h(region)}</dd>
      ${hospital_id ? `<dt>适用医院</dt><dd>${h(hospital_id)}</dd>` : ""}
      ${round_id ? `<dt>采购轮次</dt><dd>${h(round_id)}</dd>` : ""}
      <dt>适用期</dt><dd>${h(effectivePeriod(price))}</dd>
      ${pack_quantity != null ? `<dt>包装量</dt><dd>${h(pack_quantity)}</dd>` : ""}
      <dt>伴随服务费</dt><dd>${h(service_fee_basis)}</dd>
      <dt>价格唯一编码</dt><dd><a href="${pricePath}">${h(price_id)}</a></dd>
    </dl>
    ${componentPath ? `<p><a href="${componentPath}#price-${encodedId}">查看所关联部件的报价</a></p>` : ""}
    ${priceEvidence(price)}
  </article>`;
}

export function catalogProductDetailPage(detail: CatalogProductResponse, specifications?: CatalogList<CatalogSpecification>) {
  const { product, prices, component_prices, systems } = detail;
  const { kind, key, name, status, scope } = product;
  const componentPath = kind === "product_spec" && product.component ? detailPath("component", product.component) : undefined;
  const specificationPage = specifications?.next_cursor ?
    detailPath(kind, key) + "?" + new URLSearchParams({ after: specifications.next_cursor }) + "#product-specifications" : "";
  return page(name, `<p><a href="${catalogProductPath}">按产品查</a></p>
    <h1>${h(name)}</h1>
    <article class="card">
      <h2>${labels[kind]}详情</h2>
      <dl>
        <dt>${labels[kind]}编号</dt><dd><code>${h(key.value)}</code></dd>
        <dt>采购轮次</dt><dd>${h(scope.round_id)}</dd>
        ${scope.source_region ? `<dt>清单地区</dt><dd>${h(scope.source_region)}</dd>` : ""}
        ${scope.source_version ? `<dt>清单版本</dt><dd>${h(scope.source_version)}</dd>` : ""}
        <dt>状态</dt><dd>${h(statusText(status))}</dd>
        ${kind === "product_spec" && product.model ? `<dt>型号</dt><dd>${h(product.model)}</dd>` : ""}
        ${kind === "product_spec" && product.specification ? `<dt>规格</dt><dd>${h(product.specification)}</dd>` : ""}
        ${componentPath ? `<dt>所属部件</dt><dd><a href="${componentPath}">查看部件及其来源</a></dd>` : ""}
      </dl>
      <p class="source">${evidence(product.evidence)}</p>
      ${product.identifiers.length ? `<details><summary>已核验编码与依据</summary>
        <ul>${product.identifiers.map(identifierLine).join("")}</ul></details>` : ""}
    </article>
    <section id="direct-prices" aria-labelledby="direct-prices-heading">
      <h2 id="direct-prices-heading">${labels[kind]}报价</h2>
      ${prices.map((price) => priceCard(price)).join("") || "<p>单价未披露。</p>"}
    </section>
    ${component_prices.length ? `<section aria-labelledby="component-prices-heading">
      <h2 id="component-prices-heading">所属部件报价</h2>
      ${component_prices.map((price) => priceCard(price, componentPath)).join("")}
    </section>` : ""}
    <section aria-labelledby="systems-heading">
      <h2 id="systems-heading">已核验的系统关联</h2>
      ${componentPath && systems.length ? "<p>关联依据来自上述部件及其系统组成记录。</p>" : ""}
      ${systems.map(({ system, members }) => `<article class="card">
        <h3><a href="/catalog/systems/${keyPath(system.key)}">${h(system.name)} · ${h(system.key.value)}</a></h3>
        <p>系统状态 ${h(statusText(system.status))}</p>
        <ul>${members.map((member) => `<li>${h(member.role)} · ${h(statusText(member.status))}
          ${member.accessory ? " · 配件" : ""}<br>${evidence(member.evidence)}</li>`).join("")}</ul>
      </article>`).join("") || "<p>暂无已核验的具体系统。</p>"}
    </section>
    ${specifications ? `<section aria-labelledby="product-specifications">
      <h2 id="product-specifications">已核验品规</h2>
      ${specifications.items.map((specification) => productCard(specification)).join("") ||
        "<p>暂无已核验的品规。</p>"}
      ${specificationPage ? `<p><a href="${h(specificationPage)}">下一页品规</a></p>` : ""}
    </section>` : ""}`);
}

export function catalogProductUnavailablePage(message: string) {
  return page("产品详情", `<h1>产品详情</h1><p role="alert">${h(message)}</p>
    <p><a href="${catalogProductPath}">返回按产品查</a></p>`);
}
