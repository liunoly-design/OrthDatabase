import { FeedbackButton, FeedbackPage } from "./feedback.tsx";
import { feedbackPriceId, type FeedbackContext } from "../../feedback-contract.ts";
import { dossierFields, dossierTabs } from "../../catalog-dossier-fields.ts";
import { sportsConfigurationPackage, sportsPriceLabels, sportsPriceSubjects, sportsPricingRule, sportsRound, sportsRulesUrl } from "../../sports-procurement.ts";
import { catalogTheme } from "../../web-ant-theme.ts";
import { Alert, Button, Card, Collapse, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Table, Tabs, Tag } from "antd";
import type { DescriptionsProps, InputRef, TableColumnsType } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent, PointerEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebEntityArchive, WebEntityKind, WebEntityProduct,
  WebEntityProducts, WebEnterpriseRecord, WebHistoricalInsurance, WebNhsaRecord, WebNmpaRecord, WebObjectKey, WebPriceDetail, WebQuote, WebSource, WebUdiPackage,
  WebCatalogPriceHistory, WebHistoricalMatch, WebPriceHistoryRecord, WebPublicIdentifiers, WebSearchField, WebSearchFields
} from "../../../contracts/catalog-web-v1.d.ts";

import type { UdiSourceLookup } from "../../../contracts/udi-source-v1.d.ts";
import type { ProcurementTopicsResponse } from "../../../contracts/procurement-v1.d.ts";
import type { DossierCertificate, DossierHospital } from "../../../contracts/product-materials-v1.d.ts";
import { hospitalAmounts, hospitalEvents } from "../../product-materials-labels.ts";

import { MaterialSlots } from "../../web-material-slots.tsx";
import { DossierTable } from "../../web-dossier-table.tsx";
import type { WebAccess } from "../../../contracts/web-access-v1.d.ts";
import { webFeatureLabels, webFeaturePages } from "../../web-access-labels.ts";
import { catalogProvinces } from "../catalog-search-regions.ts";
import { accountReturnSuffix } from "../account-return-path.ts";
import { revalidateRestoredPage } from "./web-account-client.ts";

const searchPath = "/catalog/search";
const udiPath = "/catalog/udi";
type SearchField = WebSearchField | "region";
const searchFields = [
  ["name", "产品名称"], ["enterprise", "企业名称"], ["insurance", "耗材医保编码"],
  ["di", "UDI-DI"], ["registration", "注册证号"], ["category", "产品分类"], ["region", "地区"],
  ["specification", "品规"], ["manufacturer", "厂家编码"], ["certificate", "注册证产品名称"], ["system_id", "系统唯一 ID"]
] as const satisfies readonly [SearchField, string][];
const labels = { system: "系统", component: "部件", product_spec: "品规", udi: "独立 UDI" };
const statusLabels = { awarded: "中选", not_awarded: "未中选", not_bid: "未投标", outside_scope: "非招标范围",
  revoked: "取消资格" };
const locationParams = new URLSearchParams(location.search);
const queryKeys = new Set<string>([...searchFields.map(([field]) => field), "kind", "q", "after", "before", "page"]);
const searchState = new URLSearchParams([...locationParams].filter(([key]) => queryKeys.has(key)));
const initialArchiveTab = locationParams.get("tab");
const entityLabels = { enterprise: "厂家档案", registration: "注册证档案", insurance: "医保编码详情" };
const pathWith = (path: string, params: URLSearchParams) => path + (params.size ? "?" + params.toString() : "");
const pageNumber = (value: string | null) => value && /^(?:[1-9]\d{0,6})$/.test(value) ? Number(value) : 1;
const searchUrl = pathWith(searchPath, searchState);
const currentPage = pageNumber(searchState.get("page"));
const isSearch = location.pathname === searchPath || location.pathname === "/";
type SearchInput = WebSearchFields & { q?: string; region?: string };
const initialFilters: SearchInput = { ...Object.fromEntries(searchFields.map(([field]) => [field, searchState.get(field) ?? undefined])),
  q: searchState.get("q") ?? undefined };
const kind = searchState.get("kind") ?? "all";
const archiveLocation = /^\/catalog\/(?:archive\/(?:system|component|product_spec|udi)\/[^/?#]+\/[^/?#]+|entities\/(?:enterprise|registration|insurance)\/[^/?#]+)(?:\?[^#]*)?$/;
const returnDepth = 4;

function archiveDestination(value: string) {
  if (value.length > 4096 || !archiveLocation.test(value)) return null;
  const resolved = new URL(value, location.origin);
  if (resolved.origin !== location.origin || resolved.pathname !== value.split("?")[0]) return null;
  const params = resolved.searchParams;
  params.delete("return_to");
  return pathWith(resolved.pathname, params);
}

function returnTrail(params: URLSearchParams) {
  return params.getAll("return_to").slice(0, returnDepth).flatMap(value => {
    const archive = archiveDestination(value);
    return archive ? [archive] : [];
  });
}

function recordUrl(path: string) {
  const params = new URLSearchParams(searchState);
  if (location.pathname !== searchPath) {
    const current = new URLSearchParams(location.search);
    const trail = returnTrail(current);
    current.delete("return_to");
    const from = archiveDestination(pathWith(location.pathname, current));
    if (from) trail.unshift(from);
    for (const earlier of trail.slice(0, returnDepth)) params.append("return_to", earlier);
  }
  return pathWith(path, params);
}

function archivePath({ kind, key }: WebObjectKey) {
  return "/catalog/archive/" + [kind, key.namespace, key.value].map(encodeURIComponent).join("/");
}

function archiveUrl(object: WebObjectKey, tab?: string) {
  const url = new URL(recordUrl(archivePath(object)), location.origin);
  if (tab) url.searchParams.set("tab", tab);
  return url.pathname + url.search;
}
function entityUrl(kind: WebEntityKind, value: string, object?: WebObjectKey) {
  const url = new URL(recordUrl("/catalog/entities/" + kind + "/" + encodeURIComponent(value)), location.origin);
  if (kind === "registration" && object) {
    url.searchParams.set("object_kind", object.kind);
    url.searchParams.set("object_namespace", object.key.namespace);
    url.searchParams.set("object_value", object.key.value);
  }
  return url.pathname + url.search;
}
const fallback = (value: string | null | undefined) => value?.trim() ? value : "—";
const money = ({ amount, unit }: WebQuote) => amount == null ? "—" : String(amount).replace(/\B(?=(\d{3})+(?!\d)(?=\.|$))/g, ",") + " " + (unit || "元");
const rowKey = (row: WebObjectKey) => JSON.stringify([row.kind, row.key.namespace, row.key.value]);

type Pageable = Pick<WebEntityProducts, "previous" | "next">;

function selectPage(direction: "after" | "before", result: Pageable, entity = false) {
  const boundary = direction === "after" ? result.next : result.previous;
  if (!boundary) return;
  const next = new URLSearchParams(entity ? location.search : searchState);
  const prefix = entity ? "entity_" : "";
  const page = pageNumber(next.get(prefix + "page"));
  next.delete(prefix + "after");
  next.delete(prefix + "before");
  next.set(prefix + direction, boundary);
  next.set(prefix + "page", String(direction === "after" ? page + 1 : Math.max(1, page - 1)));
  location.assign(pathWith(location.pathname, next));
}

function StateMessage({ children }: { children: ReactNode }) {
  return <div className="catalog-message">{children}</div>;
}

function usePublicData<T>(path: string | null, initial?: T) {
  const [state, setState] = useState<{ data?: T; error?: number }>({ data: initial });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path || (initial && attempt === 0)) return;
    const abort = new AbortController();
    fetch(path, { signal: abort.signal }).then(async response => {
      if (response.ok) setState({ data: await response.json() as T });
      else setState({ error: response.status });
    }).catch(() => { if (!abort.signal.aborted) setState({ error: 500 }); });
    return () => abort.abort();
  }, [path, attempt, initial]);
  return { ...state, retry: () => { setState({}); setAttempt(value => value + 1); } };
}

const quotePath = "/catalog/quotes/";
const priceColumns = [
  ["national_price", "国采中选价"], ["alliance_price", "联盟集采价格"],
  ["latest_provincial_price", "最新省级价格"], ["highest_provincial_price", "最高省级价格"]
] as const;
type PriceColumn = typeof priceColumns[number][0];

function dateLabel({ date_basis, date }: WebQuote) {
  if (!date) return null;
  return (date_basis === "effective" ? "执行日 " : "公布日 ") + date;
}

function quoteUrl(quoteId: string, object: WebObjectKey, column: PriceColumn | "national" | "regional") {
  const url = new URL(recordUrl(quotePath + encodeURIComponent(quoteId)), location.origin);
  url.searchParams.set("object_namespace", object.key.namespace);
  url.searchParams.set("object_value", object.key.value);
  if (isSearch) {
    url.searchParams.set("price_column", column);
    url.searchParams.set("return_price", quoteId);
  }
  return url.pathname + url.search;
}

function CurrentPriceCell({ row, scope }: { row: WebCatalogRow; scope: "national" | "regional" }) {
  const prices = row.current_prices;
  const quotes = prices?.[scope];
  if (!quotes?.length) {
    if ((prices?.regional.length || prices?.national.length) || scope === "regional") return fieldValue(null);
    return <div className="catalog-price-cell">
      <span>暂无可确认的当前价格</span>
      {prices?.kind === "unverified" && <span className="catalog-price-context">效力待核</span>}
    </div>;
  }
  return <ul className="catalog-current-prices">
    {quotes.map(quote => <li key={quote.price_id} className="catalog-price-cell">
      <a href={quoteUrl(quote.price_id, row, scope)} data-price-id={quote.price_id}
        data-price-column={scope} data-price-object={rowKey(row)} onClick={rememberPricePosition}>{money(quote)}</a>
      <span className="catalog-price-context">{quote.region}{quote.category_price && " · 系统类别价"}</span>
      {scope === "national" && quote.applications.every(application => application.region !== "全国") &&
        <span className="catalog-price-context">已核验执行：{[...new Set(quote.applications.map(application => application.region))].join("、")}</span>}
      <details className="catalog-price-context">
        <summary>适用期和来源</summary>
        {quote.coverage && <p>{quote.coverage}</p>}
        {quote.service_fee_basis && <p>{quote.service_fee_basis}</p>}
        {quote.pack_quantity != null && <p>包装数量 {quote.pack_quantity}</p>}
        <p><a href={quote.source.url}>{quote.source.title}</a> · {quote.source.location}</p>
        <ul>
          {quote.applications.map(application => <li key={JSON.stringify([application.region, application.source.url, application.effective_from])}>
            {application.region} · 自 {application.effective_from} 起
            {application.effective_to_exclusive ? `，截至 ${application.effective_to_exclusive}（不含当日）` : "，执行至另行通知"}
            <div><a href={application.source.url}>{application.source.title}</a> · {application.source.location}</div>
          </li>)}
        </ul>
      </details>
    </li>)}
  </ul>;
}

function rememberPricePosition(event: MouseEvent<HTMLAnchorElement>) {
  const viewport = event.currentTarget.closest(".ant-table-content");
  if (!viewport) return;
  const url = new URL(event.currentTarget.href);
  url.searchParams.set("price_x", String(Math.ceil(viewport.scrollLeft)));
  event.currentTarget.href = url.pathname + url.search;
}

function PriceCell({ row, column }: { row: WebCatalogRow; column: PriceColumn }) {
  const quote = column === "national_price" ? row.national_price?.candidates?.[0] : row[column];
  const note = column === "national_price" ? (row.national_price?.kind === "multiple" ? "multiple" : null)
    : row.price_notes?.[column];
  if (!quote?.price_id) return note ? <Tag>{note === "multiple" ? "多条价格待区分" : "暂无同口径可比价"}</Tag>
    : <span className="catalog-muted" title="暂无已核验价格">—</span>;
  const context = [quote.alliance_name ?? (quote.tier === "national" ? null : quote.region),
    quote.tier === "national" ? null : dateLabel(quote), quote.unit ? null : "计价单位未披露"].filter(Boolean);
  return <div className="catalog-price-cell">
    <a href={quoteUrl(quote.price_id, row, column)} data-price-id={quote.price_id}
      data-price-column={column} data-price-object={rowKey(row)} onClick={rememberPricePosition}>{money(quote)}</a>
    {quote.tier === "national" && quote.category_price && <Tag>系统类别价</Tag>}
    {context.length > 0 && <span className="catalog-price-context">{context.join(" · ")}</span>}
  </div>;
}

function EntityLink({ kind, value, object }: { kind: WebEntityKind; value?: string | null; object?: WebObjectKey }) {
  if (!value?.trim()) return fieldValue(null);
  return <a href={entityUrl(kind, value, object)} className="catalog-field-link">{value}</a>;
}

function IdentifierValues({ values, link, object, confirmed }: {
  values: readonly string[]; link?: "insurance" | "registration"; object?: WebObjectKey; confirmed?: readonly string[];
}) {
  if (!values.length) return <span className="catalog-muted">—</span>;
  return <span className="catalog-mono catalog-identifiers">
    {values.map(value => link && (!confirmed || confirmed.includes(value)) ? <EntityLink key={value} kind={link} value={value} object={object} /> : <span key={value}>{value}</span>)}
  </span>;
}

function InsuranceIdentifiers({ row }: { row: WebPublicIdentifiers & WebObjectKey }) {
  const current = list(row.insurance);
  const historical = list(row.historical_insurance);
  if (!current.length && !historical.length) return fieldValue(null);
  return <div className="catalog-insurance-identifiers">
    {current.length > 0 && <IdentifierValues link="insurance" values={current} />}
    {historical.map(value => <span key={value} className="catalog-mono">
      {row.kind === "product_spec" && list(row.udi_di).length
        ? <EntityLink kind="insurance" value={value} />
        : <a href={archiveUrl(row, "insurance")} className="catalog-field-link">{value}</a>} <Tag>历史</Tag>
    </span>)}
  </div>;
}

const identifierColumns = {
  insurance: { title: "耗材医保编码", key: "insurance", width: 226,
    render: (_: unknown, row: WebPublicIdentifiers & WebObjectKey) => <InsuranceIdentifiers row={row} /> },
  udi: { title: "UDI-DI", key: "udi_di", width: 146,
    render: (_: unknown, row: WebPublicIdentifiers & WebObjectKey) => list(row.udi_di).length
      ? <a className="catalog-mono catalog-field-link" href={archiveUrl(row, "udi")}>{row.udi_di.join(" · ")}</a> : "—" },
  registration: { title: "注册证号", key: "registration", width: 176,
    render: (_: unknown, row: WebPublicIdentifiers & WebObjectKey) => <IdentifierValues link="registration" values={list(row.registration)} object={row} /> }
};

const columns: TableColumnsType<WebCatalogRow> = [
  { title: "产品名称", key: "name", width: 208, render: (_, row) => <div className="catalog-result-name">
    <a href={archiveUrl(row)}>{row.name}</a>
    <div><Tag>{labels[row.kind]}</Tag></div>
    {row.historical_matches?.length ? <div className="catalog-historical-match">
      <Tag color="gold">通过历史标识命中</Tag>
      {row.historical_matches.map(match => <div key={JSON.stringify([match.kind, match.value])}>
        <SourceLink url={match.source.url} title={`${match.source.title} · ${match.source.location}`}>
          {match.kind === "insurance" ? "旧医保码" : "旧注册证号"} {match.value}
        </SourceLink>
      </div>)}
    </div> : null}
  </div> },
  { title: "系统唯一 ID", key: "system_id", width: 152, render: (_, row) =>
    <a className="catalog-mono catalog-field-link" href={archiveUrl(row)}>{row.system_id}</a> },
  identifierColumns.insurance,
  identifierColumns.udi,
  { title: "品规", dataIndex: "specification", width: 144, render: fallback },
  { title: "分类名称", dataIndex: "category", width: 127, render: fallback },
  identifierColumns.registration,
  { title: "注册证产品名称", dataIndex: "certificate_name", width: 140, render: fallback },
  { title: "企业名称", dataIndex: "enterprise", width: 185, render: (value: string | null) =>
    value ? <EntityLink kind="enterprise" value={value} /> : "—" },
  { title: "厂家编码", dataIndex: "manufacturer_reference", width: 140, render: fallback },
  { title: "全国价", key: "national", width: 172, render: (_, row) => <CurrentPriceCell row={row} scope="national" /> },
  { title: initialFilters.region ? `${initialFilters.region}执行价` : "地区执行价", key: "regional", width: 172,
    render: (_, row) => <CurrentPriceCell row={row} scope="regional" /> }
];

function moveHomeArtwork(event: PointerEvent<HTMLElement>) {
  if (event.pointerType !== "mouse") return;
  const stage = event.currentTarget;
  const bounds = stage.getBoundingClientRect();
  stage.style.setProperty("--art-x", `${((event.clientX - bounds.left) / bounds.width - .5) * 14}px`);
  stage.style.setProperty("--art-y", `${((event.clientY - bounds.top) / bounds.height - .5) * 10}px`);
}

function resetHomeArtwork(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.removeProperty("--art-x");
  event.currentTarget.style.removeProperty("--art-y");
}

function homeSearchLink(query: string, mode?: "system") {
  const params = new URLSearchParams({ q: query });
  if (mode) params.set("kind", mode);
  return pathWith(searchPath, params);
}

function SearchPage() {
  const apiParams = new URLSearchParams(searchState);
  apiParams.set("view", "current");
  const catalogForbidden = !!(pageAccess?.group && !pageAccess.permissions?.catalog);
  const showResults = location.pathname === searchPath || !!searchState.size;
  const initialFieldsOpen = searchFields.some(([field]) => initialFilters[field]);
  const [loadOptions, setLoadOptions] = useState(initialFieldsOpen);
  const result = usePublicData<WebCatalogSearch>(showResults && !catalogForbidden ? pathWith("/api/v1" + searchPath, apiParams) : null);
  const facets = usePublicData<Pick<WebCatalogSearch, "categories">>(loadOptions && !showResults && !catalogForbidden
    ? "/api/v1/catalog/search/options" : null);
  const [form] = Form.useForm<SearchInput>();
  const keyword = useRef<InputRef>(null);
  const table = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ overflow: false, atPrices: false });
  const hasRows = showResults && !!result.data?.items.length;
  useEffect(() => {
    if (showResults || catalogForbidden) return;
    function focusSearch(event: KeyboardEvent) {
      if (event.key !== "/" || event.altKey || event.ctrlKey || event.metaKey || event.isComposing ||
          (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], [role=combobox]"))) return;
      event.preventDefault();
      keyword.current?.focus();
    }
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, [showResults, catalogForbidden]);
  useEffect(() => {
    const viewport = table.current?.querySelector<HTMLElement>(".ant-table-content");
    if (!hasRows || !viewport) return;
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "查询结果表，可横向滚动");
    const update = () => {
      const maximum = viewport.scrollWidth - viewport.clientWidth;
      setScroll({ overflow: maximum > 8, atPrices: maximum > 8 && viewport.scrollLeft >= maximum - 8 });
    };
    const returnX = locationParams.get("price_x");
    if (returnX && /^\d{1,5}$/.test(returnX)) viewport.scrollLeft = Number(returnX);
    const focus = Array.from(viewport.querySelectorAll<HTMLAnchorElement>("[data-price-id]")).find(link =>
      link.dataset.priceId === locationParams.get("return_price") &&
      link.dataset.priceColumn === locationParams.get("price_column") &&
      link.dataset.priceObject === locationParams.get("return_object"));
    if (focus) {
      focus.focus({ preventScroll: true });
      focus.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    update();
    viewport.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(viewport);
    return () => { viewport.removeEventListener("scroll", update); resize.disconnect(); };
  }, [hasRows]);
  function jumpPrices() {
    const viewport = table.current?.querySelector<HTMLElement>(".ant-table-content");
    if (viewport) viewport.scrollLeft = scroll.atPrices ? 0 : viewport.scrollWidth;
  }
  function submit(fields: SearchInput, selectedKind = kind) {
    const query = new URLSearchParams();
    if (fields.q?.trim()) query.set("q", fields.q.trim());
    for (const [field] of searchFields) {
      const value = fields[field]?.trim();
      if (value) query.set(field, value);
    }
    if (selectedKind !== "all") query.set("kind", selectedKind);
    location.assign(pathWith(searchPath, query));
  }
  const categories = result.data?.categories ?? facets.data?.categories ?? [];
  const current = initialFilters.category;
  const options = current && !categories.includes(current) ? [current, ...categories] : categories;
  if (catalogForbidden) return <StateMessage><Alert showIcon type="info"
    title="当前用户组未开放耗材查询" description="可从顶部打开已授权功能，或联系应用管理员。" /></StateMessage>;
  const search = <>
    <section className={showResults ? "catalog-query-hero" : "catalog-query-hero catalog-home-hero"}>
      <h1>骨科耗材查询</h1>
    </section>
    <section className={showResults ? "catalog-panel catalog-search-panel" : "catalog-home-search catalog-search-panel"} aria-label="查询条件">
      <Form aria-label="耗材查询" role="search" form={form} layout="vertical" initialValues={initialFilters} onFinish={values => submit(values)}>
        <div className="catalog-keyword-line">
          <Form.Item name="q" label="搜索关键词" rules={[{ max: 200, message: "最多输入 200 个字符。" }]}>
            <Input ref={keyword} allowClear size={showResults ? undefined : "large"} maxLength={200}
              prefix={showResults ? undefined : <span className="catalog-search-icon" aria-hidden="true" />}
              suffix={showResults ? undefined : <kbd className="catalog-search-key" aria-hidden="true">/</kbd>}
              aria-keyshortcuts={showResults ? undefined : "/"}
              placeholder={showResults ? "输入产品名称、企业、编码或注册证号" : "产品、企业或编码"} />
          </Form.Item>
          <Button type="primary" size={showResults ? undefined : "large"} htmlType="submit">查询</Button>
        </div>
        <Collapse className="catalog-advanced-filters" ghost
          defaultActiveKey={initialFieldsOpen ? ["fields"] : []}
          onChange={keys => { if (keys.includes("fields")) setLoadOptions(true); }}
          items={[{ key: "fields", label: "按字段筛选", forceRender: true, children:
            <div className="catalog-filters">
              {searchFields.map(([field, label]) => <Form.Item key={field} name={field} label={label}
                rules={[{ max: 200, message: "最多输入 200 个字符。" }]}>
                {field === "category" || field === "region" ? <Select allowClear showSearch virtual={field === "category"}
                  loading={field === "category" && !showResults && loadOptions && !facets.data && !facets.error}
                  options={(field === "category" ? options : catalogProvinces).map(item => ({ value: item, label: item }))}
                  placeholder={field === "category" ? "全部品类" : "全部地区"} />
                  : <Input allowClear maxLength={200} placeholder={`填写${label}`} />}
              </Form.Item>)}
            </div>
          }]} />
        <div className="catalog-search-actions">
          <div className="catalog-modes" role="group" aria-label="对象范围">
            {[["all", "全部"], ["system", "按系统查"], ["products", "按产品查"]].map(([value, label]) =>
              <Button key={value} type={kind === value ? "primary" : "default"} ghost={kind === value}
                aria-pressed={kind === value} onClick={() => void form.validateFields().then(fields => submit(fields, value)).catch(() => {})}>{label}</Button>)}
          </div>
          <div className="catalog-actions">
            <Button href={udiPath}>查国家 UDI</Button>
            {showResults &&
            <Button onClick={() => submit({}, kind === "system" || kind === "products" ? kind : "all")}>清空</Button>}
          </div>
        </div>
      </Form>
    </section>
  </>;
  return <>
    {showResults ? search : <section className="catalog-home-stage" aria-label="骨科耗材查询"
      onPointerMove={moveHomeArtwork} onPointerLeave={resetHomeArtwork}>
      <div className="catalog-home-content">
        {search}
        <nav className="catalog-home-examples" aria-label="搜索示例">
          <span>试试</span>
          <a href={homeSearchLink("GB-6")}>GB-6</a>
          <a href={homeSearchLink("天津正天")}>天津正天</a>
        </nav>
      </div>
      <div className="catalog-home-visual">
        <picture aria-hidden="true">
          <source media="(max-width: 820px)" srcSet="/assets/price-query/catalog-home-implant-mobile.webp" />
          <img src="/assets/price-query/catalog-home-implant.webp" alt="" fetchPriority="high" />
        </picture>
        <a className="catalog-home-image-link" href={homeSearchLink("髋关节", "system")}>
          查找髋关节系统 <span className="catalog-home-link-arrow" aria-hidden="true" />
        </a>
      </div>
    </section>}
    {showResults && <section className="catalog-results" aria-labelledby="catalog-results-title">
      <header className="catalog-section-head">
        <h2 id="catalog-results-title">查询结果</h2>
        <div className="catalog-results-actions">
          {result.data && <p className="catalog-muted" role="status">
            {result.data.as_of}（北京时间） · {result.data.region ?? "全部地区"} · 本页 {result.data.items.length} 条
          </p>}
          {hasRows && scroll.overflow && <Button onClick={jumpPrices} aria-controls="catalog-results-table"
            aria-pressed={scroll.atPrices}>{scroll.atPrices ? "返回产品字段" : "定位价格列"}</Button>}
        </div>
      </header>
      {result.data?.insurance_archive_code && <p>
        医保编码档案 · <EntityLink kind="insurance" value={result.data.insurance_archive_code} />
      </p>}
      {result.error ? <StateMessage><Alert showIcon type={result.error === 400 ? "warning" : "error"}
        title={result.error === 400 ? "查询条件无效" : "查询暂未完成"}
        description={result.error === 400 ? "清空后可重新提交查询。" : "暂时无法读取目录，请重试。"}
        action={<Button onClick={() => result.error === 400 ? submit({}, "all") : result.retry()}>
          {result.error === 400 ? "清空条件" : "重试"}</Button>} /></StateMessage>
        : <div ref={table} id="catalog-results-table" className="catalog-panel catalog-table" aria-label="耗材查询结果表" role="region">
          <Table<WebCatalogRow> rowKey={rowKey}
            columns={columns} dataSource={result.data?.items ?? []} loading={!result.data}
            pagination={false} scroll={{ x: "max-content" }} locale={{ emptyText: result.data ? <Empty description="暂无匹配的当前耗材">
              <div className="catalog-actions catalog-empty-actions">
                <Button onClick={() => submit({})}>清空条件</Button>
                <FeedbackButton context={{ page: "catalog", filters: Object.fromEntries(searchState) }} />
              </div>
            </Empty> : <span role="status">正在查询目录…</span> }} />
          {result.data && (result.data.previous || result.data.next || currentPage > 1) &&
            <div className="catalog-pager">
              {(searchState.has("page") || !result.data.previous) && <span className="catalog-muted">第 {currentPage} 页</span>}
              <CursorPagination result={result.data} />
              {!result.data.items.length && <a href={pathWith(searchPath, new URLSearchParams([...searchState].filter(([key]) =>
                key !== "after" && key !== "before" && key !== "page")))}>回到第一页</a>}
            </div>}
          {result.data?.guest_limited && <p className="catalog-pager catalog-muted">
            <span>游客仅可查看首屏</span><a href={"/login" + accountReturnSuffix(currentLocation())}>登录后查看更多</a>
          </p>}
        </div>}
    </section>}
  </>;
}

function SearchHeader() {
  const next = (location.pathname === searchPath || searchState.size) ? accountReturnSuffix(currentLocation()) : "";
  return pageAccess?.group ? <>
    <nav className="site-primary-nav" aria-label="主要导航">
      {(Object.keys(webFeaturePages) as (keyof typeof webFeaturePages)[])
        .filter(feature => pageAccess.permissions?.[feature])
        .map(feature => <a key={feature} href={feature === "catalog" ? searchUrl : webFeaturePages[feature]}>{webFeatureLabels[feature]}</a>)}
    </nav>
    <a className="site-account-link" href={"/account" + next}>用户中心</a>
  </> : <>
    <a className="site-account-link" href={"/register" + next}>注册</a>
    <a className="site-account-link" href={"/login" + next}>登录</a>
    <a className="site-account-link" href={"/account" + next}>用户中心</a>
  </>;
}

function currentLocation() {
  return location.pathname + location.search + location.hash;
}

function updateArchiveAccountLink() {
  const account = document.querySelector<HTMLAnchorElement>(".site-header .site-account-link");
  if (account) account.href = "/account" + accountReturnSuffix(currentLocation());
}

function CursorPagination({ result, entity = false }: { result: Pageable; entity?: boolean }) {
  const current = result.previous ? 2 : 1;
  return <Pagination simple={{ readOnly: true }} current={current} pageSize={1}
    total={current + Number(!!result.next)} onChange={page => {
      if (page === current + 1) selectPage("after", result, entity);
      else if (page === current - 1) selectPage("before", result, entity);
    }} />;
}

function officialUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

function SourceLink({ url, children, title }: { url: string; children: ReactNode; title?: string }) {
  const href = officialUrl(url);
  return href ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children} ↗</a> : <span>{children}</span>;
}

function DossierFields<const K extends string>({ labels, values }: {
  labels: Readonly<Record<K, string>>; values: Partial<Record<K, ReactNode>>;
}) {
  const items = (Object.keys(labels) as K[]).map(key => ({
    key, label: labels[key], children: fieldValue(values[key])
  }));
  return <DossierTable items={items} />;
}

const list = <T,>(items?: readonly T[] | null): readonly T[] => Array.isArray(items) ? items : [];
function fieldValue(value: ReactNode) {
  if (value == null || (typeof value === "string" && !value.trim())) return <span className="catalog-muted">—</span>;
  if (typeof value === "boolean") return value ? "是" : "否";
  return value;
}

function DossierSource({ source }: { source?: WebSource | null }) {
  if (!source?.title) return fieldValue(null);
  return <SourceLink url={source.url}>{source.title}{source.location && ` · ${source.location}`}</SourceLink>;
}

function DossierRecords<T>({ records, recordKey, render }: {
  records?: readonly T[] | null; recordKey: (record: T) => string; render: (record?: T) => ReactNode;
}) {
  const rows = list(records);
  return rows.length ? rows.map((record, index) => <article className="catalog-registry-record" key={recordKey(record) || index}>{render(record)}</article>)
    : <article className="catalog-registry-record">{render()}</article>;
}

const priceTiers = { national: "国家", alliance: "联盟", provincial: "省级" };
const publicationOperations = {
  initial: "首次发布", additional_evidence: "追加证据", official_correction: "官方更正", platform_correction: "平台纠错"
};
const priceSubjects = { kit_category: "产品系统类别", kit: "具体产品系统", component: "部件", product_spec: "品规" };
function PriceFields({ record, idLink }: { record?: Partial<WebPriceDetail>; idLink?: string }) {
  return <DossierFields labels={dossierFields.price} values={{
    id: record?.price_id && (idLink ? <a href={idLink}>{record.price_id}</a> : <code>{record.price_id}</code>),
    type: record?.price_type,
    amount: record?.amount,
    subject: record?.subject,
    basis: record?.sports_award ? sportsPriceSubjects[record.sports_award.basis] : record?.subject_kind && priceSubjects[record.subject_kind],
    round: record?.round_id,
    tier: record?.tier && priceTiers[record.tier],
    unit: record?.price_id && (record.unit || "计价单位未披露"),
    fee: record?.service_fee_basis,
    region: record?.region,
    from: record?.effective_from,
    to: record?.effective_to,
    coverage: record?.coverage,
    categoryPrice: record?.category_price,
    alliance: record?.alliance_name ?? (record?.tier === "national" ? "不适用" : null),
    announcement: record?.announced_on,
    execution: record?.effective_date_text,
    pack: record?.pack_quantity,
    applicant: record?.applicant
  }} />;
}

const validityLabels = { current: "正在生效", historical: "已结束", upcoming: "待执行", unverified: "效力待核" };
const validityColors = { current: "green", historical: "default", upcoming: "blue", unverified: "gold" };

function PriceHistory({ object }: { object: WebObjectKey }) {
  const [open, setOpen] = useState(locationParams.get("price_history") === "1");
  const result = usePublicData<WebCatalogPriceHistory>(open ? `/api/v1/catalog/archive/${object.kind}/${encodeURIComponent(object.key.namespace)}/${encodeURIComponent(object.key.value)}/price-history` : null);
  const columns: TableColumnsType<WebPriceHistoryRecord> = [
    { title: "效力", width: 94, render: (_, row) => <Tag color={validityColors[row.status]}>{validityLabels[row.status]}</Tag> },
    { title: "计价对象与价格", width: 218, render: (_, row) => <>
      <a href={quoteUrl(row.price_id, object, row.tier === "national" ? "national" : "regional")}>{money(row)}</a>
      <div>{priceSubjects[row.subject_kind]} · {row.price_type}</div><code>{row.price_id}</code>
    </> },
    { title: "地区与计价口径", width: 170, render: (_, row) => <>
      <div>{row.region}{row.alliance_name ? ` · ${row.alliance_name}` : ""}</div>
      <div>{fieldValue(row.service_fee_basis)}</div>
      {row.pack_quantity != null && <div>包装数量 {row.pack_quantity}</div>}
      {row.coverage && <div>{row.coverage}</div>}
    </> },
    { title: "适用期", width: 172, render: (_, row) => row.periods.length ? <ul className="catalog-dossier-list">
      {row.periods.map(period => <li key={JSON.stringify([period.region, period.effective_from, period.source.url])}>
        <DossierSource source={period.source} />
        <div>{period.region} · 自 {period.effective_from} 起</div>
        <div>{period.effective_to_exclusive ? `至 ${period.effective_to_exclusive}（不含当日）` : "执行至另行通知"}</div>
      </li>)}
    </ul> : <>
      {row.effective_from && <div>自 {row.effective_from} 起</div>}
      {row.effective_to_exclusive && <div>至 {row.effective_to_exclusive}（不含当日）</div>}
      {!row.effective_from && !row.effective_to_exclusive && fieldValue(null)}
    </> },
    { title: "原件与位置", width: 190, render: (_, row) => <DossierSource source={row.source} /> }
  ];
  return <section className="catalog-price-history" aria-label="价格沿革">
    <Button onClick={() => {
      const params = new URLSearchParams(location.search);
      if (open) params.delete("price_history");
      else params.set("price_history", "1");
      history.replaceState(null, "", pathWith(location.pathname, params) + location.hash);
      updateArchiveAccountLink();
      setOpen(!open);
    }} aria-expanded={open} aria-controls="catalog-price-history">{open ? "收起价格沿革" : "查看价格沿革"}</Button>
    <div id="catalog-price-history" hidden={!open}>
      {open && (result.error === 403 ? <Alert showIcon type="info" title="当前用户组暂无价格沿革权限" />
        : !result.data ? <ArchiveState error={result.error} retry={result.retry} />
          : <>
            <p className="catalog-muted">效力核对日 {result.data.as_of}（北京时间）</p>
            <div className="catalog-table">
              <Table<WebPriceHistoryRecord> aria-label="价格沿革记录" className="catalog-dossier-data-table" size="small"
                rowKey="price_id" columns={columns} dataSource={result.data.records} pagination={false} scroll={{ x: 844 }}
                locale={{ emptyText: "暂无已发布的价格沿革" }} />
            </div>
          </>)}
    </div>
  </section>;
}

function ProcurementDossier({ data: { object, price_records } }: { data: WebCatalogArchive }) {
  if (object.current_prices) return <>
    <DossierFields labels={{ national: "当前全国价", regional: "当前地区执行价" }} values={{
      national: <CurrentPriceCell row={object} scope="national" />, regional: <CurrentPriceCell row={object} scope="regional" />
    }} />
    {pageAccess?.permissions?.price_history && <PriceHistory object={object} />}
  </>;
  const selections = priceColumns.flatMap(([column]) => {
    const quote = column === "national_price" ? list(object.national_price?.candidates)[0] : object[column];
    return quote?.price_id ? [{ column, quote }] : [];
  });
  const distinct = [...new Map(selections.map(entry => [entry.quote.price_id, entry])).values()];
  return <>
    <DossierFields labels={dossierFields.prices} values={Object.fromEntries(priceColumns.map(([column]) =>
      [column, <PriceCell row={object} column={column} />]))} />
    <section className="catalog-dossier-group" aria-label="价格记录">
      <h3>价格记录</h3>
      <DossierRecords records={distinct} recordKey={({ quote }) => quote.price_id}
        render={entry => <PriceFields record={entry && (list(price_records).find(record => record.price_id === entry.quote.price_id) ?? entry.quote)}
          idLink={entry && quoteUrl(entry.quote.price_id, object, entry.column)} />} />
    </section>
  </>;
}

const udiPackageColumns: TableColumnsType<WebUdiPackage> = Object.entries(dossierFields.package).map(([key, title]) => ({
  key, title, dataIndex: key, width: key === "di" || key === "child_di" ? "29%" : "21%",
  render: (value: string | number | null) => fieldValue(value)
}));

function UdiDossier({ records, object, lookup }: { records?: WebNmpaRecord[]; object?: WebCatalogRow; lookup?: boolean }) {
  return <DossierRecords records={records} recordKey={record => record.di} render={record => <>
    <DossierFields labels={dossierFields.udi} values={{
      di: record?.di, issuer: record?.issuer, name: record?.product_name, model: record?.model_specification,
      level: record?.packaging_level ?? (record?.di ? "最小销售单元" : null), quantity: record?.packaging_quantity,
      uses: record?.package_quantity, reference: record?.manufacturer_reference, classification: record?.nmpa_classification_code,
      registration: <IdentifierValues link="registration" values={record?.registrations == null
        ? record?.registration?.split(/[,，;；、]/u).map(value => value.trim()).filter(Boolean) ?? []
        : list(record.registrations)} object={object}
        confirmed={record?.registrations == null ? list(object?.registration) : undefined} />,
      registrant: <EntityLink kind="enterprise" value={record?.registrant} />, credit: record?.registrant_credit_code,
      publication: record?.di_publication_date, version: record?.version, versionDate: record?.version_date,
      tradeName: record?.trade_name, versionStatus: record?.version_status, correction: record?.correction,
      correctionDate: record?.correction_date, retirement: record?.retirement_date,
      source: <DossierSource source={record?.source} />
    }} />
    <section className="catalog-dossier-group" aria-label="上级包装"><h3>上级包装</h3>
      <Table<WebUdiPackage> className={lookup && record?.packages?.length
        ? "catalog-dossier-data-table catalog-udi-package-table" : "catalog-dossier-data-table"}
        rowKey="di" columns={udiPackageColumns} dataSource={list(record?.packages)} pagination={false}
        size="small" tableLayout="fixed" locale={{ emptyText: fieldValue(null) }} />
      {lookup && !!record?.packages?.length && <div className="catalog-udi-package-list">
        {record.packages.map(pack => <dl key={pack.di}>
          <dt>{dossierFields.package.di}</dt><dd><code>{pack.di}</code></dd>
          <dt>{dossierFields.package.level}</dt><dd>{fieldValue(pack.level)}</dd>
          <dt>{dossierFields.package.quantity}</dt><dd>{fieldValue(pack.quantity)}</dd>
          <dt>{dossierFields.package.child_di}</dt><dd>{fieldValue(pack.child_di)}</dd>
        </dl>)}
      </div>}
    </section>
  </>} />;
}

const udiAssociationLabels = {
  verified: "跨库证据已核验", pending_review: "跨库关联待核验", unlinked: "暂无可用的已核验跨库关联"
};

function UdiLookupResult({ di, sample }: { di: string; sample: boolean }) {
  const query = new URLSearchParams(sample ? { scope: "sample", di } : { di });
  const result = usePublicData<UdiSourceLookup>(pathWith("/api/v1/catalog/udi/lookup", query));
  if (result.error === 400) return <StateMessage><Alert type="warning" showIcon
    title="DI 格式有误" description="请输入完整的器械主 DI 或包装 DI。" /></StateMessage>;
  if (result.error === 401) return <ArchiveState error={result.error} retry={result.retry} />;
  if (result.error) return <StateMessage><Alert type="error" showIcon title="暂时无法查询国家 UDI"
    action={<Button onClick={result.retry}>重试</Button>} /></StateMessage>;
  if (!result.data) return <StateMessage><p role="status">正在查询国家 UDI…</p></StateMessage>;
  const { status, release_id, items } = result.data;
  return <section className="catalog-results" aria-label="国家 UDI 查询结果">
    {release_id && <p className="catalog-muted">来源发布版本 <code className="catalog-mono">{release_id}</code></p>}
    {status === "not_found" ? <StateMessage><Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={sample ? (release_id ? "已发布样例中没有匹配的 DI。请核对完整标识。" : "暂无已发布的国家 UDI 样例。")
        : "已发布的国家 UDI 资料中没有匹配的 DI。请核对完整标识。"} /></StateMessage>
      : <>
        {status === "ambiguous" && <Alert type="warning" showIcon title={`同一 DI 命中 ${items.length} 条官方记录`}
          description="请核对各条记录的产品、包装层级和出处。" />}
        <div className="catalog-panel catalog-identity catalog-udi-records">
          {items.map(hit => <div key={hit.record_key}>
            <h2>{hit.device.product_name}</h2>
            <p><Tag>{hit.matched_kind === "device" ? "命中器械主 DI" : "命中包装 DI"}</Tag><code>{hit.matched_di}</code></p>
            <UdiDossier records={[{ ...hit.device, correction: String(hit.correction_order) }]} lookup />
            <p className="catalog-muted">{udiAssociationLabels[hit.association_status]}</p>
            {!!hit.reported_nhsa_27.length && <p>药监档案填报医保码 {hit.reported_nhsa_27.join("、")}</p>}
            {hit.associations.map(association => <section key={association.specification.href}>
              <h3>已核验品规与部件报价</h3>
              <a href={association.specification.href}>查看品规档案</a>
              <p>医保 27 位码 {association.nhsa_27.join("、")}</p>
              {association.component_prices.map(quote => <p key={quote.price_id}>
                部件计价 · {quote.price_type} · {quote.amount} 元{quote.unit ? ` · ${quote.unit}` : " · 计价单位未披露"}
                {" · "}<a href={quote.href}>查看原价 {quote.price_id}</a>
              </p>)}
            </section>)}
          </div>)}
        </div>
      </>}
  </section>;
}

function UdiLookupPage() {
  const di = locationParams.get("di")?.trim();
  const sample = locationParams.get("scope") === "sample";
  return <>
    <section className="catalog-query-hero">
      <h1>国家 UDI 查询</h1>
    </section>
    <section className="catalog-panel catalog-search-panel" aria-label="DI 查询条件">
      <form action={udiPath} method="get" role="search">
        {sample && <input type="hidden" name="scope" value="sample" />}
        <div className="catalog-keyword-line">
          <div className="catalog-udi-field">
            <label htmlFor="udi-di">完整 DI</label>
            <Input id="udi-di" name="di" defaultValue={di} required autoComplete="off" spellCheck={false}
              placeholder="输入器械主 DI 或包装 DI" />
          </div>
          <Button type="primary" htmlType="submit">查询</Button>
        </div>
      </form>
      {sample && <p className="catalog-muted">查询范围为已发布的国家药监局数据样例。</p>}
    </section>
    {di ? <UdiLookupResult di={di} sample={sample} /> : locationParams.has("di") &&
      <StateMessage><Alert type="warning" showIcon title="请输入完整 DI" /></StateMessage>}
  </>;
}


function InsuranceCurrent({ record, object, entity, classification }: {
  record?: WebNhsaRecord; object?: WebObjectKey; entity?: boolean; classification?: WebCatalogArchive["insurance_classification"];
}) {
  const verifiedClassification = classification && record?.classification === classification.path ? classification : undefined;
  const observed = record?.status === "observed";
  const labels = { ...dossierFields.insurance, ...(observed ? { code: "耗材医保编码" } : {}) };
  return <><DossierFields labels={labels} values={{
    code: entity ? record?.code : <IdentifierValues link="insurance" values={record?.code ? [record.code] : []} />,
    status: record?.code ? (observed ? "来源已证实" : "现行") : null, name: record?.insurance_name, classification: record?.classification,
    categoryCode: record?.category_code ?? verifiedClassification?.category_code, genericCode: record?.generic_code ?? verifiedClassification?.generic_code,
    aggregate: record?.aggregate_code ?? verifiedClassification?.aggregate_code ??
      (/^C[0-9]{19}$/.test(record?.classification_code ?? "") ? record?.classification_code : null), product: record?.product_name,
    company: <EntityLink kind="enterprise" value={record?.company} />,
    registration: <EntityLink kind="registration" value={record?.registration} object={object} />,
    model: record?.model, specification: record?.specification, version: record?.release_version,
    source: <DossierSource source={record?.source} />
  }} />{record?.scope && <p>发文范围 · {record.scope}</p>}</>;
}

function InsuranceHistory({ record, linkCode }: { record?: WebHistoricalInsurance; linkCode?: boolean }) {
  return <DossierFields labels={dossierFields.history} values={{
    code: linkCode ? <EntityLink kind="insurance" value={record?.code} /> : record?.code,
    status: record?.status === "historical" ? "历史" : null, ended: record?.ended_on,
    current: <IdentifierValues link="insurance" values={list(record?.current_codes)} />
  }} />;
}

function InsuranceDossier({ data }: { data: WebCatalogArchive }) {
  const { insurance_classification: classification, object } = data;
  const heading = list(data.authority_records?.nhsa).some(record => record.status === "observed") ? "医保品规记录" : "现行医保记录";
  const histories = list(object.historical_insurance).map(code =>
    list(data.historical_insurance_details).find(record => record.code === code) ?? { code, status: "historical" as const, current_codes: [] });
  return <>
    <section className="catalog-dossier-group" aria-label={heading}><h3>{heading}</h3>
      <DossierRecords records={data.authority_records?.nhsa} recordKey={record => record.code}
        render={record => <InsuranceCurrent record={record} classification={classification} object={object} />} />
    </section>
    <section className="catalog-dossier-group" aria-label="历史医保记录"><h3>历史医保记录</h3>
      <DossierRecords records={histories} recordKey={record => record.code}
        render={record => <InsuranceHistory record={record} linkCode={list(object.udi_di).length > 0} />} />
    </section>
    <section className="catalog-dossier-group" aria-label="医保通用分类"><h3>医保通用分类</h3>
      <DossierFields labels={dossierFields.insuranceClassification} values={{
        aggregate: classification?.aggregate_code, categoryCode: classification?.category_code, name: classification?.generic_name,
        genericCode: classification?.generic_code, version: classification?.version, path: classification?.path,
        source: <DossierSource source={classification?.source} />
      }} />
    </section>
  </>;
}

function EnterpriseFields({ record, entity }: { record?: Partial<WebEnterpriseRecord>; entity?: boolean }) {
  const website = record?.website && officialUrl(record.website);
  return <DossierFields labels={dossierFields.enterprise} values={{
    name: entity ? record?.name : <EntityLink kind="enterprise" value={record?.name} />, role: record?.role,
    credit: record?.credit_code, website: website && <SourceLink url={website}>{website}</SourceLink>,
    source: <DossierSource source={record?.source} />
  }} />;
}

function ManufacturerDossier({ data }: { data: WebCatalogArchive }) {
  return <DossierRecords records={data.enterprise_records ?? (data.manufacturer ? [data.manufacturer] : [])} recordKey={record => JSON.stringify([record.name, record.role])}
    render={record => <EnterpriseFields record={record} />} />;
}

function CertificateFields({ record, object, history, related, aliases }: {
  record?: Partial<DossierCertificate>; object?: WebObjectKey; history?: readonly DossierCertificate[];
  related?: WebCatalogArchive["related_components"]; aliases?: readonly WebHistoricalMatch[];
}) {
  const statuses = { current: "现行（据已收录记录）", historical: "历史", unverified: "暂无已核验状态" };
  return <DossierFields labels={dossierFields.certificate} values={{
    number: object ? <EntityLink kind="registration" value={record?.number} object={object} /> : record?.number,
    product: record?.product_name, registrant: <EntityLink kind="enterprise" value={record?.registrant} />,
    status: record?.status && statuses[record.status], version: record?.version,
    validity: record?.valid_from || record?.valid_to
      ? `${record.valid_from ?? "起始日未披露"} 至 ${record.valid_to ?? "截止日未披露"}` : null,
    historical: history?.length || aliases?.length ? <>
      {history?.length ? <IdentifierValues link={object ? "registration" : undefined} values={history.map(item => item.number)} object={object} /> : null}
      {aliases?.length ? <IdentifierValues values={aliases.map(alias => alias.value)} /> : null}
    </> : null,
    component: related?.length ? <ul className="catalog-dossier-list">{related.map(({ object, certificates }) =>
      <li key={rowKey(object)}><IdentifierValues link="registration" values={certificates} object={object} /></li>)}</ul> : null
  }} />;
}

function publishedCertificates(data: WebCatalogArchive): readonly DossierCertificate[] {
  if (data.certificates != null) return list(data.certificates);
  const numbers = list(data.object.registration);
  return numbers.map(number => ({
    number, product_name: numbers.length === 1 ? data.object.certificate_name ?? null : null,
    status: "unverified", registrant: null, version: null, valid_from: null, valid_to: null, source: null
  }));
}

function CertificateDossier({ data }: { data: WebCatalogArchive }) {
  const certificates = publishedCertificates(data);
  const history = certificates.filter(record => record.status === "historical");
  const aliases = list(data.historical_registration_details).filter(alias => !history.some(record => record.number === alias.value));
  const related = list(data.related_components).filter(component => list(component.certificates).length);
  return <Card className="catalog-certificate" title="注册证信息" size="small">
    <DossierRecords records={certificates} recordKey={record => record.number}
      render={record => <CertificateFields record={record} object={data.object} history={history} aliases={aliases} related={related} />} />
  </Card>;
}

function IdentifierDossiers({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const insurance = list(data.authority_records?.nhsa);
  const udi = list(data.authority_records?.nmpa);
  const certificates = publishedCertificates(data);
  const history = list(data.historical_insurance_details);
  const currentCertificate = certificates.filter(record => record.status === "current");
  const pastCertificate = certificates.filter(record => record.status === "historical");
  const histories = list(object.historical_insurance);
  const schemeNames = { insurance: "耗材医保编码", udi: "UDI-DI", certificate: "注册证号", ref: "厂家编码／REF" };
  const scope = object.name && [object.name, data.model, data.specification].filter(Boolean).join(" · ");
  const fields = Object.keys(dossierFields.identifiers) as (keyof typeof dossierFields.identifiers)[];
  function group(historical: boolean) {
    return (Object.keys(schemeNames) as (keyof typeof schemeNames)[]).flatMap(scheme => {
      const dataRows: { code: string; version?: string | null; status?: string; related?: readonly string[] }[] = scheme === "insurance"
        ? historical ? histories.map(code => {
          const detail = history.find(item => item.code === code);
          return { code, version: detail?.ended_on, related: detail?.current_codes };
        }) : list(object.insurance).map(code => ({
          code, version: insurance.find(record => record.code === code)?.release_version,
          status: insurance.some(record => record.code === code && record.status === "observed") ? "来源已证实" : undefined,
          related: history.filter(record => list(record.current_codes).includes(code)).map(record => record.code)
        }))
        : scheme === "udi" ? historical ? [] : list(object.udi_di).map(code => ({ code, version: udi.find(record => record.di === code)?.version }))
        : scheme === "certificate" ? (historical ? pastCertificate : currentCertificate).map(record => ({
          code: record.number, version: record.version, status: record.status === "unverified" ? "暂无已核验状态" : undefined
        }))
        : historical || !object.manufacturer_reference ? [] : [{ code: object.manufacturer_reference }];
      return (dataRows.length ? dataRows : [undefined]).map(record => {
        const linkKind = scheme === "certificate" ? "registration" :
          scheme === "insurance" && (!historical || list(object.udi_di).length > 0) ? "insurance" : undefined;
        const values = {
          scheme: schemeNames[scheme], code: <IdentifierValues link={linkKind} values={record ? [record.code] : []} object={object} />,
          status: record && (record.status ?? (historical ? "历史" : scheme === "insurance" ? "现行" : "已发布")),
          scope: record && scope, version: record?.version, related: <IdentifierValues values={list(record?.related)} />
        };
        return <tr key={`${scheme}-${record?.code ?? ""}`}>
          {fields.map(field => field === "scheme" ? <th key={field} scope="row">{values[field]}</th>
            : <td key={field}>{fieldValue(values[field])}</td>)}
        </tr>;
      });
    });
  }
  return <div className="catalog-identifier-groups">
    {(["现行编码", "历史编码"] as const).map((title, index) => <section key={title} aria-label={title}>
      <h2>{title}</h2>
      <div className="catalog-dossier-scroll" role="region" aria-label={title + "表格"} tabIndex={0}>
        <table className="catalog-dossier-list-table">
          <thead><tr>{fields.map(field => <th key={field} scope="col">{dossierFields.identifiers[field]}</th>)}</tr></thead>
          <tbody>{group(index === 1)}</tbody>
        </table>
      </div>
    </section>)}
  </div>;
}

function MaterialsDossier({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const certificates = publishedCertificates(data);
  const record = certificates.find(certificate => certificate.status === "current") ?? certificates[0];
  const related = list(data.related_components).find(component => list(component.certificates).length);
  const registration = record?.number ? entityUrl("registration", record.number, object) :
    related ? entityUrl("registration", related.certificates[0], related.object) : null;
  const components = list(data.related_components);
  const specifications = list(data.related_specifications);
  return <div className="catalog-materials">
    <section aria-label="产品文件"><h3>产品文件</h3>
      <MaterialSlots compact files={list(data.materials).filter(file => file.id && file.name).map(file => ({
        ...file, href: `/api/v1${archivePath(object)}/materials/${file.id}`
      }))} />
    </section>
    <section aria-label="关联档案"><h3>关联档案</h3>
      <DossierTable singleColumn items={[
        { key: "registration", label: "注册证档案", children: registration
          ? <a href={registration} aria-label="查看注册证档案">查看</a> : fieldValue(null) },
        ...Object.entries(dossierTabs).filter(([tab]) => tab !== "materials").map(([tab, label]) => ({
          key: tab, label, children: <a href={archiveUrl(object, tab)} aria-label={`查看${label}`}>查看</a>
        }))
      ]} />
    </section>
    <section className="catalog-material-relations" aria-label="产品层级"><h3>产品层级</h3>
      <DossierFields labels={dossierFields.relations} values={{
        components: components.length ? <ul className="catalog-dossier-list">{components.map(({ object: component, name }) =>
          <li key={rowKey(component)}><a href={archiveUrl(component)}>{name}</a></li>)}</ul> : null,
        specifications: specifications.length ? <ul className="catalog-dossier-list">{specifications.map(specification =>
          <li key={rowKey(specification)}><a href={archiveUrl(specification)}>{specification.name}</a></li>)}</ul> : null
      }} />
    </section>
  </div>;
}

function HospitalDossier({ records }: { records?: DossierHospital[] }) {
  return <DossierRecords records={records} recordKey={record => JSON.stringify(record)}
    render={record => <DossierFields labels={dossierFields.hospital} values={{
      name: record?.name, nhsa: record?.nhsa_hospital_code, platform: record?.platform_hospital_code, credit: record?.credit_code,
      scope: record?.scope, execution: record?.event === "execution" ? record.date : record?.event === "purchase" ? "不适用" : null, publisher: record?.publisher,
      subject: record?.subject_code, event: record?.event && hospitalEvents[record.event],
      purchase: record?.event === "purchase" ? record.date : record?.event === "execution" ? "不适用" : null,
      amount: record?.amount, amountKind: record?.amount_kind && hospitalAmounts[record.amount_kind],
      unit: record?.unit, source: <DossierSource source={record?.source} />
    }} />} />;
}

function ArchiveContent({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const requestedTab = initialArchiveTab === "maker" ? "manufacturer" : initialArchiveTab;
  const defaultTab = pageAccess ? "procurement" : "materials";
  const [activeTab, setActiveTab] = useState(requestedTab ?? defaultTab);
  const panels = {
    materials: <MaterialsDossier data={data} />, procurement: <ProcurementDossier data={data} />,
    udi: <UdiDossier records={data.authority_records?.nmpa} object={object} />,
    insurance: <InsuranceDossier data={data} />, manufacturer: <ManufacturerDossier data={data} />,
    hospital: <HospitalDossier records={data.hospital_records} />
  };
  const items = (Object.keys(dossierTabs) as (keyof typeof dossierTabs)[]).map(key =>
    ({ key, label: dossierTabs[key], children: panels[key] }));
  return <>
    <section className="catalog-panel catalog-identity" aria-label="耗材基本信息">
      <div className="catalog-title-label">
        <Tag color="blue">{labels[object.kind]}</Tag>
        {data.status && data.status !== "unknown" && <Tag>{statusLabels[data.status]}</Tag>}
      </div>
      <h1>{object.name}</h1>
      <DossierFields labels={dossierFields.identity} values={{
        id: object.system_id, kind: labels[object.kind], name: object.name, category: object.category,
        classification: data.insurance_classification?.path, enterprise: <EntityLink kind="enterprise" value={object.enterprise} />,
        role: object.enterprise_role, model: data.model, specification: data.specification,
        reference: object.manufacturer_reference,
        insurance: <InsuranceIdentifiers row={object} />, udi: <IdentifierValues values={list(object.udi_di)} />
      }} />
    </section>
    <Tabs className="catalog-archive-tabs" classNames={{ body: "catalog-tab-body" }} activeKey={items.some(item => item.key === activeTab) ? activeTab : defaultTab}
      items={items} onChange={tab => {
      const params = new URLSearchParams(location.search);
      params.set("tab", tab);
      history.replaceState(null, "", pathWith(location.pathname, params) + location.hash);
      updateArchiveAccountLink();
      setActiveTab(tab);
    }} />
    <CertificateDossier data={data} />
    <IdentifierDossiers data={data} />
  </>;
}

function ArchiveReturn({ label }: { label: string }) {
  const [back, ...earlier] = returnTrail(locationParams);
  const destination = back ? new URL(back, location.origin) : null;
  for (const archive of earlier) destination?.searchParams.append("return_to", archive);
  return <nav className="catalog-return" aria-label="当前位置">
    <a href={destination ? destination.pathname + destination.search : searchUrl}>{destination ? "← 返回上一级档案" : "← 返回查询结果"}</a>
    <span>{label}</span>
  </nav>;
}

function ArchiveState({ error, retry }: { error?: number; retry: () => void }) {
  if (error === 401) {
    const next = accountReturnSuffix(currentLocation());
    return <StateMessage><Alert showIcon type="info" title="请注册或登录后继续"
      description={<><a href={"/register" + next}>注册</a> · <a href={"/login" + next}>登录</a></>} /></StateMessage>;
  }
  return error ? <StateMessage><Alert showIcon type={error === 404 ? "warning" : "error"}
    title={error === 404 ? "暂无可查看的档案" : "暂时无法打开档案"}
    action={error === 404 ? null : <Button onClick={retry}>重试</Button>} /></StateMessage>
    : <StateMessage><Spin /><p role="status">正在加载档案…</p></StateMessage>;
}

function ArchivePage() {
  const result = usePublicData<WebCatalogArchive>("/api/v1" + location.pathname, initialArchive as WebCatalogArchive | undefined);
  return <div className="catalog-dossier">
    <ArchiveReturn label="耗材档案" />
    {result.data ? <ArchiveContent data={result.data} /> : <ArchiveState error={result.error} retry={result.retry} />}
  </div>;
}

const entityColumns: TableColumnsType<WebEntityProduct> = [
  { title: "产品名称", key: "name", render: (_, row) => <a href={archiveUrl(row)}>{row.name}</a> },
  { title: "对象类型", key: "kind", width: "9%", render: (_, row) => <Tag>{labels[row.kind]}</Tag> },
  { ...identifierColumns.insurance, width: "19%" },
  { ...identifierColumns.udi, width: "14%" },
  { ...identifierColumns.registration, width: "16%" },
  { title: "型号", dataIndex: "model", width: "10%", render: fallback },
  { title: "规格", dataIndex: "specification", width: "10%", render: fallback }
];

function EntityArchiveContent({ data }: { data: WebEntityArchive }) {
  const title = (data.kind === "enterprise" ? data.name : data.kind === "registration" ? data.number : data.record?.code) ?? entityLabels[data.kind];
  const fields = data.kind === "registration" ? <CertificateFields record={data.certificate ?? {
    number: data.number, product_name: data.product_name, registrant: data.registrant
  }} /> : data.kind === "insurance" ? data.record.status === "historical"
    ? <InsuranceHistory record={data.record} /> : <InsuranceCurrent record={data.record} entity />
    : <EnterpriseFields record={data.enterprise ?? { name: data.name }} entity />;
  const columns = data.kind === "enterprise" ? [...entityColumns, {
    title: "企业角色", dataIndex: "enterprise_roles", width: "10%", render: (roles: string[]) =>
      list(roles).length ? <div className="catalog-role-tags">{roles.map(role => <Tag key={role}>{role}</Tag>)}</div> : "—"
  }] : entityColumns;
  const section = data.kind === "enterprise" ? "全部已收录产品" : data.kind === "registration" ? "证书对应产品" : "编码对应品规";
  const page = pageNumber(locationParams.get("entity_page"));
  const firstPage = new URLSearchParams([...locationParams].filter(([key]) => !["entity_after", "entity_before", "entity_page"].includes(key)));
  return <>
    <section className="catalog-panel catalog-identity" aria-label={entityLabels[data.kind]}>
      <div className="catalog-title-label"><Tag color="blue">{entityLabels[data.kind]}</Tag></div>
      <h1>{title}</h1>
      {fields}
    </section>
    {data.kind === "insurance" && list(data.observations).length > 0 &&
      <section className="catalog-panel catalog-dossier-group" aria-label="品规来源">
        <h2>品规来源</h2>
        <ul>{list(data.observations).map((record, index) => <li key={index}>
          {record.release_version} · {record.scope} · <DossierSource source={record.source} />
        </li>)}</ul>
      </section>}
    <section className="catalog-results" aria-labelledby="catalog-entity-products">
      <header className="catalog-section-head">
        <h2 id="catalog-entity-products">{section}</h2>
        <p className="catalog-muted" role="status">本页 {list(data.items).length} 条</p>
      </header>
      <div className="catalog-panel catalog-table">
        <Table<WebEntityProduct> className="catalog-dossier-data-table" rowKey={rowKey} dataSource={list(data.items)}
          columns={columns} pagination={false} size="small" tableLayout="fixed"
          scroll={{ x: 760 }} locale={{ emptyText: fieldValue(null) }} />
        {(data.previous || data.next || locationParams.has("entity_after") || locationParams.has("entity_before")) &&
          <div className="catalog-pager">
            <span className="catalog-muted">第 {page} 页</span>
            <CursorPagination result={data} entity />
            {!list(data.items).length && <a href={pathWith(location.pathname, firstPage)}>回到第一页</a>}
          </div>}
      </div>
    </section>
  </>;
}

function EntityArchivePage() {
  const cursor = new URLSearchParams();
  for (const key of ["after", "before"]) {
    for (const value of locationParams.getAll("entity_" + key)) cursor.append(key, value);
  }
  const entityKind = location.pathname.split("/")[3] as WebEntityKind;
  if (entityKind === "registration") {
    for (const key of ["object_kind", "object_namespace", "object_value"]) {
      for (const value of locationParams.getAll(key)) cursor.append(key, value);
    }
  }
  const result = usePublicData<WebEntityArchive>(pathWith("/api/v1" + location.pathname, cursor), initialArchive as WebEntityArchive | undefined);
  return <div className="catalog-dossier">
    <ArchiveReturn label={entityLabels[entityKind]} />
    {result.data ? <EntityArchiveContent data={result.data} /> : <ArchiveState error={result.error} retry={result.retry} />}
  </div>;
}

function QuotePage() {
  const selected = new URLSearchParams();
  for (const key of ["object_namespace", "object_value"]) {
    const value = locationParams.get(key);
    if (value) selected.set(key, value);
  }
  const result = usePublicData<WebPriceDetail>(pathWith("/api/v1" + location.pathname, selected), initialArchive as WebPriceDetail | undefined);
  const quote = result.data;
  const preferred = quote?.objects?.find(({ key }) => key.namespace === selected.get("object_namespace") &&
    key.value === selected.get("object_value"));
  const [back, ...earlier] = returnTrail(locationParams);
  const quoteResults = locationParams.get("quote_results");
  const quoteReturn = quoteResults && /^\/catalog\/quotes\?[^#]*$/.test(quoteResults) ? quoteResults : null;
  const backUrl = new URL(back ?? quoteReturn ?? searchUrl, location.origin);
  for (const ancestor of earlier) backUrl.searchParams.append("return_to", ancestor);
  const column = locationParams.get("price_column");
  if (!back && column && preferred && quote) {
    backUrl.searchParams.set("price_column", column);
    backUrl.searchParams.set("return_price", locationParams.get("return_price") ?? quote.price_id);
    backUrl.searchParams.set("return_object", rowKey(preferred));
    const saved = locationParams.get("price_x");
    if (saved) backUrl.searchParams.set("price_x", saved);
  }
  const quoteLink = (id: string) => pathWith(quotePath + encodeURIComponent(id), locationParams);
  const objects = preferred ? [preferred] : list(quote?.objects);
  return <>
    <nav className="catalog-return" aria-label="当前位置">
      <a href={backUrl.pathname + backUrl.search}>{back ? "← 返回上一级档案" : "← 返回查询结果"}</a>
      <span>价格详情</span>
    </nav>
    {quote ? <section className="catalog-panel catalog-identity catalog-quote-detail">
      <div className="catalog-title-label"><Tag color="blue">{quote.price_type}</Tag>
        {quote.tier && <Tag>{priceTiers[quote.tier]}</Tag>}
        <Tag>{quote.record_status === "superseded" ? "已被官方更正" : "已发布"}</Tag>
      </div>
      <h1>{quote.subject}</h1>
      <p className="catalog-quote-amount">{money(quote)}</p>
      <PriceFields record={quote} />
      {(quote.kit_version_id || quote.attachment) && <div className="catalog-quote-objects">
        <h2>价格出处</h2>
        {quote.kit_version_id && <p>产品系统编码 <code>{quote.kit_version_id}</code></p>}
        {quote.kit_category && <p>产品系统类别 {quote.kit_category}</p>}
        {quote.spine_award && <>
          {quote.spine_award.subject_kind !== "kit_category" && <p>系统类别 {quote.spine_award.category}</p>}
          {quote.spine_award.bidding_group && <p>竞价单元 {quote.spine_award.bidding_group}</p>}
          {quote.spine_award.subject_kind === "component" && <p>部件编号 <code>{quote.spine_award.subject_code}</code></p>}
          {quote.spine_award.parent_system_code && <p>原表组套编码 <code>{quote.spine_award.parent_system_code}</code></p>}
          {quote.spine_award.qualification && <p>原表计价备注 {quote.spine_award.qualification}</p>}
          <p>首轮历史报价 · <a href="/procurement?category=骨科脊柱&amp;round_id=GH-HD2022-1">查看采购政策与适用范围</a></p>
        </>}
        {quote.sports_award && <SportsPriceEvidence award={quote.sports_award} />}
        {quote.trauma_award && <TraumaPriceEvidence award={quote.trauma_award} round={quote.round_id} />}
        {quote.attachment && <p><DossierSource source={quote.attachment} /></p>}
        {quote.attachment_sha256 && <p>SHA-256 <code>{quote.attachment_sha256}</code></p>}
      </div>}
      {quote.trauma_award && <div className="catalog-quote-objects">
        <h2>同品规各地执行记录</h2>
        {quote.related_trauma_prices?.length ? <ul>{quote.related_trauma_prices.map(price =>
          <li key={price.price_id}><a href={quoteLink(price.price_id)}>{price.region} · {price.effective_from} · {price.amount} {price.unit}</a></li>
        )}</ul> : <p>暂无其他地区经原表确认的同品规执行价格。</p>}
      </div>}
      {!!quote.published_versions?.length && <div className="catalog-quote-objects">
        <h2>发布版本</h2>
        <ul>{quote.published_versions.map(version => <li key={version.record_version}>
          第 {version.record_version} 版 · {version.amount} {version.unit} · {version.published_at.slice(0, 10)} · {publicationOperations[version.operation]}
          <br /><DossierSource source={version.attachment} />
          {version.evidence.length > 0 && <ul>{version.evidence.map((source, index) =>
            <li key={index}><DossierSource source={source} /></li>
          )}</ul>}
        </li>)}</ul>
      </div>}
      {feedbackPriceId.test(quote.price_id) && <div className="catalog-actions catalog-feedback-entry">
        <FeedbackButton context={{ page: "catalog-price", price_id: quote.price_id }} />
      </div>}
      {objects.length > 0 && <div className="catalog-quote-objects"><h2>计价对象档案</h2>
        <ul>{objects.map(object => <li key={rowKey(object)}>
          <a href={archiveUrl(object, "procurement")}>{object.name} · {object.key.value}</a>
        </li>)}</ul>
      </div>}
      {(quote.supersedes_price_id || quote.superseded_by_price_id) && <div className="catalog-actions catalog-quote-objects">
        {quote.supersedes_price_id && <a href={quoteLink(quote.supersedes_price_id)}>查看更正前价格</a>}
        {quote.superseded_by_price_id && <a href={quoteLink(quote.superseded_by_price_id)}>查看正式更正版</a>}
      </div>}
    </section> : result.error === 404
      ? <StateMessage><Empty description="暂无这条已发布价格" /></StateMessage>
      : <ArchiveState error={result.error} retry={result.retry} />}
  </>;
}

function SportsPriceEvidence({ award }: { award: NonNullable<WebPriceDetail["sports_award"]> }) {
  type Configuration = typeof award.configurations[number];
  const items: DescriptionsProps["items"] = [
    { key: "basis", label: "价格来源", children: sportsPriceLabels[award.basis] },
    { key: "category", label: "产品类别", children: award.category },
    { key: "registrant", label: "医疗器械注册人", children: award.registrant },
    { key: "registration", label: "注册证", children: award.registration ?? "原表未披露" },
    { key: "code", label: "产品编码", children: award.product_code ?? "原表未披露" },
    { key: "amount", label: "原表金额", children: award.amount_text },
    { key: "unit", label: "实物计价单位", children: award.unit === "元" ? "原表未披露" : award.unit },
    { key: "volume", label: "计价配置体积", children: award.volume_cm3 ? `${award.volume_cm3} cm³` : "原表未披露" },
    { key: "pack", label: "计价记录包装数量", children: award.pack_quantity ?? "价格原表未披露" },
    { key: "version", label: "公告版本", children: award.source_version }
  ];
  if (award.bidding_group) items.push({ key: "group", label: "竞价单元", children: award.bidding_group });
  if (award.model) items.push({ key: "model", label: "型号", children: award.model });
  const columns: TableColumnsType<Configuration> = [
    { title: "原表行", dataIndex: "row_number", width: 82 },
    { title: "规格", dataIndex: "specification", width: 160, render: (value: string | null) => value ?? "未披露" },
    { title: "型号", dataIndex: "model", width: 160, render: (value: string | null) => value ?? "未披露" },
    { title: "规格内包装", width: 110, render: (_: unknown, row: Configuration) =>
      sportsConfigurationPackage(row.specification) ?? "—" },
    { title: "医保品规编码", dataIndex: "specification_code", width: 225, render: (value: string | null) => value ?? "未披露" }
  ];
  const topic = new URLSearchParams({ category: "运动医学", round_id: sportsRound });
  const rule = sportsPricingRule(award.category);
  if (rule) items.push({ key: "rule", label: "采购规则计价单位",
    children: <SourceLink url={sportsRulesUrl + "#page=" + rule.page}>{rule.unit} · 第 {rule.page} 页</SourceLink> });
  return <>
    <Descriptions column={{ xs: 1, sm: 2 }} size="small" items={items} />
    {award.basis === "national_supply" && !award.volume_cm3 &&
      <p>本条按原表申报类别列示，规格配置未披露。</p>}
    {award.configurations.length > 0 && <>
      <h3>同部件标识及注册证关联的规格</h3>
      <p>下表取自规格型号信息表 B、E、M、N、P 列。金额来自部件信息表。</p>
      <Table<Configuration> aria-label="关联规格" size="small" columns={columns} dataSource={award.configurations}
        rowKey="row_number" pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }} scroll={{ x: 737 }} />
    </>}
    {(award.basis === "national_category" || award.basis === "national_supply") &&
      <p>采购文件第63页列申报价格所含配送、配套工具及伴随服务。<SourceLink url={sportsRulesUrl + "#page=67"}>查看采购计价规则</SourceLink></p>}
    <p><a href={pathWith("/procurement", topic)}>查看采购政策与适用范围</a></p>
  </>;
}

function TraumaPriceEvidence({ award, round }: {
  award: NonNullable<WebPriceDetail["trauma_award"]>;
  round: WebPriceDetail["round_id"];
}) {
  return <>
    <p>部件类别 {award.category} · 生产企业 {award.manufacturer}</p>
    <p>注册证 <code>{award.registration}</code> · 型号 {award.model} · 规格 {award.specification} · 材质 {award.material}</p>
    <p>原表部件标识 <code>{award.component_code}</code></p>
    {award.specification_code && <p>医保品规编码 <code>{award.specification_code}</code></p>}
    {award.bundled_amount !== null && <p>原表中选价 {award.bundled_amount} 元 · 伴随服务金额
      {award.service_amount === null ? " 未单列" : ` ${award.service_amount} 元`}</p>}
    {award.other_fee_basis && <p>{award.other_fee_basis}</p>}
    {award.product_row && <p>企业及部件核对 · 产品表第 {award.product_row} 行</p>}
    <p><a href={pathWith("/procurement", new URLSearchParams({ category: "骨科创伤", ...(round && { round_id: round }) }))}>查看采购政策与适用范围</a></p>
  </>;
}

function ProcurementTopicsPage() {
  const result = usePublicData<ProcurementTopicsResponse>("/api/v1/procurement/topics");
  return <>
    <header className="catalog-query-hero">
      <h1>集采专题</h1>
      <p className="catalog-muted">选择专题和轮次，查阅招采时间线、地区执行依据及已发布价格。</p>
    </header>
    {result.data ? <div className="catalog-topic-grid">
      {result.data.topics.map(({ category, rounds }) => <Card key={category} className="catalog-topic"
        title={<h2><a href={pathWith("/procurement", new URLSearchParams({ category }))}>{category}</a></h2>}
        extra={<a href={pathWith("/policies", new URLSearchParams({ category }))}>政策文件</a>}>
        {rounds.map(({ round_id, title, coverage }) => <section className="catalog-topic-round" key={round_id}>
          <h3>{title}</h3>
          <div className="catalog-actions">
            <a href={pathWith("/procurement", new URLSearchParams({ category, round_id }))}>时间线与地区执行</a>
            {!!coverage.length && <a href={pathWith("/catalog/quotes", new URLSearchParams({ round_id }))}>查已发布价格</a>}
          </div>
          {coverage.length > 0 ? <ul>
            {[...new Set(coverage.map(row => row.region))].map(region => <li key={region}>
              <strong>{region}</strong> · {coverage.filter(row => row.region === region).map(row => `${row.granularity} ${row.price_count.toLocaleString("zh-CN")} 条`).join("、")}
            </li>)}
          </ul> : <p className="catalog-muted">暂无已发布价格</p>}
        </section>)}
      </Card>)}
    </div> : <ArchiveState error={result.error} retry={result.retry} />}
  </>;
}

const mount = document.getElementById("catalog-web");
const initialArchive: WebCatalogArchive | WebEntityArchive | WebPriceDetail | undefined = mount?.dataset.catalogArchive
  ? JSON.parse(mount.dataset.catalogArchive) : undefined;
const pageAccess = mount?.dataset.webAccess ? JSON.parse(mount.dataset.webAccess) as Omit<WebAccess, "guest_limits"> : undefined;
if (pageAccess) revalidateRestoredPage();
const searchHeader = document.getElementById("catalog-search-header");
if (searchHeader) createRoot(searchHeader).render(<SearchHeader />);
else if (location.pathname.startsWith("/catalog/")) updateArchiveAccountLink();
if (mount) createRoot(mount).render(
  <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }} theme={catalogTheme} csp={{ nonce: mount.dataset.styleNonce }}>
    {mount.dataset.feedbackContext ? <FeedbackPage context={JSON.parse(mount.dataset.feedbackContext) as FeedbackContext} /> :
      location.pathname === "/topics" ? <ProcurementTopicsPage /> :
      location.pathname.startsWith("/catalog/entities/") ? <EntityArchivePage /> :
      location.pathname.startsWith("/catalog/archive/") ? <ArchivePage /> :
      location.pathname.startsWith(quotePath) ? <QuotePage /> :
      location.pathname === udiPath ? <UdiLookupPage /> : <SearchPage />}
  </ConfigProvider>
);
