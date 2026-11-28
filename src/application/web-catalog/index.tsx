import { catalogTheme } from "../../web-ant-theme.ts";
import { Alert, Button, Card, Collapse, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Table, Tabs, Tag } from "antd";
import type { DescriptionsProps, TableColumnsType } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  WebAuthorityRecords, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebEntityArchive, WebEntityKind, WebEntityProduct,
  WebEntityProducts, WebEnterpriseRecord, WebNhsaRecord, WebNmpaRecord, WebObjectKey, WebPriceDetail, WebQuote, WebSource, WebUdiPackage,
  WebPublicIdentifiers, WebSearchField, WebSearchFields
} from "../../../contracts/catalog-web-v1.d.ts";
import type { UdiSourceItem, UdiSourceLookup } from "../../../contracts/udi-source-v1.d.ts";

import type { DossierCertificate, DossierHospital } from "../../../contracts/product-materials-v1.d.ts";
import { enterpriseRoles, hospitalAmounts, hospitalEvents } from "../../product-materials-labels.ts";

import { MaterialSlots } from "../../web-material-slots.tsx";

const searchPath = "/catalog/search";
const udiPath = "/catalog/udi";
const searchFields = [
  ["system_id", "系统唯一 ID"], ["insurance", "耗材医保编码"], ["di", "UDI-DI"], ["specification", "品规"],
  ["manufacturer", "厂家编码"], ["name", "产品名称"], ["category", "产品分类"], ["registration", "注册证号"],
  ["certificate", "注册证产品名称"], ["enterprise", "企业名称"]
] as const satisfies readonly [WebSearchField, string][];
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
type SearchInput = WebSearchFields & { q?: string };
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
const money = ({ amount, unit }: WebQuote) => amount.replace(/\B(?=(\d{3})+(?!\d)(?=\.|$))/g, ",") + " " + (unit || "元");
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

function usePublicData<T>(path: string) {
  const [state, setState] = useState<{ data?: T; error?: number }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetch(path, { signal: abort.signal }).then(async response => {
      if (response.ok) setState({ data: await response.json() as T });
      else setState({ error: response.status });
    }).catch(() => { if (!abort.signal.aborted) setState({ error: 500 }); });
    return () => abort.abort();
  }, [path, attempt]);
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

function quoteUrl(quoteId: string, object: WebObjectKey, column: PriceColumn) {
  const url = new URL(recordUrl(quotePath + encodeURIComponent(quoteId)), location.origin);
  url.searchParams.set("object_namespace", object.key.namespace);
  url.searchParams.set("object_value", object.key.value);
  if (location.pathname === searchPath) {
    url.searchParams.set("price_column", column);
    url.searchParams.set("return_price", quoteId);
  }
  return url.pathname + url.search;
}

function rememberPricePosition(event: MouseEvent<HTMLAnchorElement>) {
  const viewport = event.currentTarget.closest(".ant-table-content");
  if (!viewport) return;
  const url = new URL(event.currentTarget.href);
  url.searchParams.set("price_x", String(Math.ceil(viewport.scrollLeft)));
  event.currentTarget.href = url.pathname + url.search;
}

function PriceCell({ row, column }: { row: WebCatalogRow; column: PriceColumn }) {
  const quote = column === "national_price" ? row.national_price.candidates[0] : row[column];
  const note = column === "national_price" ? (row.national_price.kind === "multiple" ? "multiple" : null)
    : row.price_notes[column];
  if (!quote) return note ? <Tag>{note === "multiple" ? "多条价格待区分" : "暂无同口径可比价"}</Tag>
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

function EntityLink({ kind, value, object }: { kind: WebEntityKind; value: string; object?: WebObjectKey }) {
  return <a href={entityUrl(kind, value, object)} className="catalog-field-link">{value}</a>;
}

function IdentifierValues({ values, link, object }: {
  values: string[]; link?: "insurance" | "registration"; object?: WebObjectKey;
}) {
  if (!values.length) return <span className="catalog-muted">—</span>;
  return <span className="catalog-mono catalog-identifiers">
    {values.map(value => link ? <EntityLink key={value} kind={link} value={value} object={object} /> : <span key={value}>{value}</span>)}
  </span>;
}

function InsuranceIdentifiers({ row }: { row: WebPublicIdentifiers & WebObjectKey }) {
  if (!row.insurance.length && !row.historical_insurance.length) return <span className="catalog-muted">—</span>;
  return <div className="catalog-insurance-identifiers">
    {row.insurance.length > 0 && <IdentifierValues link="insurance" values={row.insurance} />}
    {row.historical_insurance.map(value => <span key={value} className="catalog-mono">
      {row.kind === "product_spec" && row.udi_di.length
        ? <EntityLink kind="insurance" value={value} />
        : <a href={archiveUrl(row, "insurance")} className="catalog-field-link">{value}</a>} <Tag>历史</Tag>
    </span>)}
  </div>;
}

const identifierColumns = {
  insurance: { title: "耗材医保编码", key: "insurance", width: 226,
    render: (_: unknown, row: WebPublicIdentifiers & WebObjectKey) => <InsuranceIdentifiers row={row} /> },
  udi: { title: "UDI-DI", key: "udi_di", width: 146,
    render: (_: unknown, row: WebPublicIdentifiers & WebObjectKey) => row.udi_di.length
      ? <a className="catalog-mono catalog-field-link" href={archiveUrl(row, "udi")}>{row.udi_di.join(" · ")}</a> : "—" },
  registration: { title: "注册证号", key: "registration", width: 176,
    render: (_: unknown, row: WebPublicIdentifiers & WebObjectKey) => <IdentifierValues link="registration" values={row.registration} object={row} /> }
};

const columns: TableColumnsType<WebCatalogRow> = [
  { title: "系统唯一 ID", key: "system_id", width: 152, fixed: "left", render: (_, row) =>
    <a className="catalog-mono catalog-field-link" href={archiveUrl(row)}>{row.system_id}</a> },
  identifierColumns.insurance,
  identifierColumns.udi,
  { title: "产品名称", key: "name", width: 208, render: (_, row) => <div className="catalog-result-name">
    <a href={archiveUrl(row)}>{row.name}</a>
    <div><Tag>{labels[row.kind]}</Tag></div>
  </div> },
  { title: "品规", dataIndex: "specification", width: 144, render: fallback },
  { title: "分类名称", dataIndex: "category", width: 127, render: fallback },
  identifierColumns.registration,
  { title: "注册证产品名称", dataIndex: "certificate_name", width: 140, render: fallback },
  { title: "企业名称", dataIndex: "enterprise", width: 185, render: (value: string | null) =>
    value ? <EntityLink kind="enterprise" value={value} /> : "—" },
  { title: "厂家编码", dataIndex: "manufacturer_reference", width: 140, render: fallback },
  ...priceColumns.map(([column, title]) => ({
    title, key: column, width: 156, render: (_: unknown, row: WebCatalogRow) => <PriceCell row={row} column={column} />
  }))
];

function SearchPage() {
  const result = usePublicData<WebCatalogSearch>("/api/v1" + searchUrl);
  const [form] = Form.useForm<SearchInput>();
  const table = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ overflow: false, atPrices: false });
  const hasRows = !!result.data?.items.length;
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
  const categories = result.data?.categories ?? [];
  const current = initialFilters.category;
  const options = current && !categories.includes(current) ? [current, ...categories] : categories;
  return <>
    <section className="catalog-query-hero">
      <h1>骨科耗材查询</h1>
    </section>
    <section className="catalog-panel catalog-search-panel" aria-label="查询条件">
      <Form form={form} layout="vertical" initialValues={initialFilters} onFinish={values => submit(values)}>
        <div className="catalog-keyword-line">
          <Form.Item name="q" label="搜索关键词" rules={[{ max: 200, message: "最多输入 200 个字符。" }]}>
            <Input allowClear maxLength={200} placeholder="输入编码、型号规格、证号或企业名称" />
          </Form.Item>
          <Button type="primary" htmlType="submit">查询</Button>
        </div>
        <Collapse className="catalog-advanced-filters" ghost
          defaultActiveKey={searchFields.some(([field]) => initialFilters[field]) ? ["fields"] : []}
          items={[{ key: "fields", label: "按字段筛选", forceRender: true, children:
            <div className="catalog-filters">
              {searchFields.map(([field, label]) => <Form.Item key={field} name={field} label={label}
                rules={[{ max: 200, message: "最多输入 200 个字符。" }]}>
                {field === "category" ? <Select allowClear showSearch options={options.map(item => ({ value: item, label: item }))}
                  placeholder="全部分类" /> : <Input allowClear maxLength={200} placeholder={`填写${label}`} />}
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
            <Button onClick={() => submit({}, kind === "system" || kind === "products" ? kind : "all")}>清空</Button>
          </div>
        </div>
      </Form>
    </section>
    <section className="catalog-results" aria-labelledby="catalog-results-title">
      <header className="catalog-section-head">
        <h2 id="catalog-results-title">查询结果</h2>
        <div className="catalog-results-actions">
          {result.data && <p className="catalog-muted" role="status">本页 {result.data.items.length} 条</p>}
          {hasRows && scroll.overflow && <Button onClick={jumpPrices} aria-controls="catalog-results-table"
            aria-pressed={scroll.atPrices}>{scroll.atPrices ? "返回产品字段" : "定位价格列"}</Button>}
        </div>
      </header>
      {result.error ? <StateMessage><Alert showIcon type={result.error === 400 ? "warning" : "error"}
        title={result.error === 400 ? "查询条件无效" : "查询暂未完成"}
        description={result.error === 400 ? "清空后可重新提交查询。" : "暂时无法读取目录，请重试。"}
        action={<Button onClick={() => result.error === 400 ? submit({}, "all") : result.retry()}>
          {result.error === 400 ? "清空条件" : "重试"}</Button>} /></StateMessage>
        : <div ref={table} id="catalog-results-table" className="catalog-panel catalog-table" aria-label="耗材查询结果表" role="region">
          <Table<WebCatalogRow> rowKey={rowKey}
            columns={columns} dataSource={result.data?.items ?? []} loading={!result.data}
            pagination={false} scroll={{ x: "max-content" }} locale={{ emptyText: result.data ? <Empty description="没有匹配的产品">
              <Button onClick={() => submit({})}>清空条件</Button>
            </Empty> : <span role="status">正在查询目录…</span> }} />
          {hasRows && <p className="catalog-price-note">省级最高价按已收录的同对象、同口径价格计算。</p>}
          {result.data && (result.data.previous || result.data.next || currentPage > 1) &&
            <div className="catalog-pager">
              {(searchState.has("page") || !result.data.previous) && <span className="catalog-muted">第 {currentPage} 页</span>}
              <CursorPagination result={result.data} />
              {!result.data.items.length && <a href={pathWith(searchPath, new URLSearchParams([...searchState].filter(([key]) =>
                key !== "after" && key !== "before" && key !== "page")))}>回到第一页</a>}
            </div>}
        </div>}
    </section>
  </>;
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

function SourceLink({ url, children }: { url: string; children: ReactNode }) {
  const href = officialUrl(url);
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{children} ↗</a> : <span>{children}</span>;
}

function EmptyDossier() {
  return <Tag>暂无已核验记录</Tag>;
}

function DossierFields({ fields }: { fields: NonNullable<DescriptionsProps["items"]> }) {
  return <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 3 }} colon={false}
    items={fields.filter(({ children }) => children !== null && children !== undefined && children !== "")} />;
}

function DossierSource({ source }: { source: WebSource }) {
  return <SourceLink url={source.url}>{source.title}{source.location && ` · ${source.location}`}</SourceLink>;
}

function ProcurementDossier({ data: { object } }: { data: WebCatalogArchive }) {
  return <DossierFields fields={priceColumns.map(([column, label]) => ({
    key: column, label, children: <PriceCell row={object} column={column} />
  }))} />;
}

function RegistryRecords({ records, udi, object }: {
  records: WebAuthorityRecords; udi: boolean; object: WebObjectKey;
}) {
  if (udi) return records.nmpa.length ? records.nmpa.map(record =>
    <UdiDossier key={record.di} record={record} object={object} />) : <EmptyDossier />;

  return records.nhsa.length ? records.nhsa.map(record => <article className="catalog-registry-record" key={record.code}>
    <DossierFields fields={insuranceFields(record, true, object)} />
  </article>) : <EmptyDossier />;
}

const udiPackageColumns: TableColumnsType<WebUdiPackage> = [
  { title: "包装产品标识", dataIndex: "di", width: 165 },
  { title: "产品包装级别", dataIndex: "level", width: 122, render: fallback },
  { title: "下一级包装数量", dataIndex: "quantity", width: 130, render: (quantity: number | null) => quantity ?? "—" },
  { title: "下一级包装产品标识", dataIndex: "child_di", width: 172, render: fallback }
];

function UdiDossier({ record, object, hit }: { record: WebNmpaRecord; object?: WebObjectKey; hit?: UdiSourceItem }) {
  return <article className="catalog-registry-record">
    {hit && <>
      <h2>{record.product_name}</h2>
      <p><Tag>{hit.matched_kind === "device" ? "命中器械主 DI" : "命中包装 DI"}</Tag>
        <code className="catalog-mono">{hit.matched_di}</code></p>
    </>}
    <DossierFields fields={[
      { key: "di", label: "UDI-DI", children: <span className="catalog-mono">{record.di}</span> },
      { key: "issuer", label: "编码体系", children: record.issuer },
      { key: "version", label: "公开版本", children: record.version },
      { key: "version-date", label: "版本发布日期", children: fallback(record.version_date) },
      { key: "version-status", label: "版本状态", children: fallback(record.version_status) },
      { key: "correction", label: "纠错序号", children: hit?.correction_order },
      { key: "name", label: "产品名称", children: hit ? null : record.product_name },
      { key: "trade-name", label: "商品名称", children: fallback(record.trade_name) },
      { key: "model", label: "型号规格／包装规格", children: fallback(record.model_specification) },
      { key: "reference", label: "厂家编码／REF", children: fallback(record.manufacturer_reference) },
      { key: "classification", label: "药监分类编码", children: fallback(record.nmpa_classification_code) },
      { key: "register", label: "注册证号", children: record.registrations.length ? <IdentifierValues link={object ? "registration" : undefined} values={record.registrations} object={object} /> : "—" },
      { key: "registrant", label: "注册人", children: object ? <EntityLink kind="enterprise" value={record.registrant} /> : record.registrant },
      { key: "registrant-credit", label: "注册人统一社会信用代码", children: fallback(record.registrant_credit_code) },
      { key: "level", label: "包装层级", children: "最小销售单元" },
      { key: "pack", label: "最小销售单元内使用单元数", children: record.package_quantity ?? "—" },
      { key: "publication", label: "标识发布日期", children: fallback(record.di_publication_date) },
      { key: "source", label: "公开登记", span: "filled", children: <DossierSource source={record.source} /> }
    ]} />
    <h3>上级包装</h3>
    {record.packages?.length
      ? <>
        <Table<WebUdiPackage> className={hit ? "catalog-udi-package-table" : undefined} rowKey="di"
          columns={udiPackageColumns} dataSource={record.packages} pagination={false} size="small" scroll={{ x: 589 }} />
        {hit && <div className="catalog-udi-package-list">
          {record.packages.map(pack => <dl key={pack.di}>
            <dt>包装产品标识</dt><dd><code className="catalog-mono">{pack.di}</code></dd>
            <dt>产品包装级别</dt><dd>{fallback(pack.level)}</dd>
            <dt>下一级包装数量</dt><dd>{pack.quantity ?? "—"}</dd>
            <dt>下一级包装产品标识</dt><dd><code className="catalog-mono">{fallback(pack.child_di)}</code></dd>
          </dl>)}
        </div>}
      </>
      : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未登记上级包装" />}
  </article>;
}

function UdiLookupResult({ di }: { di: string }) {
  const query = new URLSearchParams({ scope: "sample", di });
  const result = usePublicData<UdiSourceLookup>(pathWith("/api/v1/catalog/udi/lookup", query));
  if (result.error === 400) return <StateMessage><Alert type="warning" showIcon
    title="DI 格式有误" description="请输入完整的器械主 DI 或包装 DI。" /></StateMessage>;
  if (result.error) return <StateMessage><Alert type="error" showIcon title="暂时无法查询国家 UDI"
    action={<Button onClick={result.retry}>重试</Button>} /></StateMessage>;
  if (!result.data) return <StateMessage><p role="status">正在查询国家 UDI…</p></StateMessage>;
  const { status, release_id, items } = result.data;
  return <section className="catalog-results" aria-label="国家 UDI 查询结果">
    {release_id && <p className="catalog-muted">来源发布版本 <code className="catalog-mono">{release_id}</code></p>}
    {status === "not_found" ? <StateMessage><Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={release_id ? "已发布样例中没有匹配的 DI。请核对完整标识。" : "暂无已发布的国家 UDI 样例。"} /></StateMessage>
      : <>
        {status === "ambiguous" && <Alert type="warning" showIcon title={`同一 DI 命中 ${items.length} 条官方记录`}
          description="请核对各条记录的产品、包装层级和出处。" />}
        <p className="catalog-muted">当前样例查询暂无可用的已核验跨库关联。</p>
        <div className="catalog-panel catalog-identity catalog-udi-records">
          {items.map(hit => <UdiDossier key={hit.record_key} record={hit.device} hit={hit} />)}
        </div>
      </>}
  </section>;
}

function UdiLookupPage() {
  const di = locationParams.get("di")?.trim();
  return <>
    <section className="catalog-query-hero">
      <h1>国家 UDI 查询</h1>
    </section>
    <section className="catalog-panel catalog-search-panel" aria-label="DI 查询条件">
      <form action={udiPath} method="get" role="search">
        <div className="catalog-keyword-line">
          <div className="catalog-udi-field">
            <label htmlFor="udi-di">完整 DI</label>
            <Input id="udi-di" name="di" defaultValue={di} required autoComplete="off" spellCheck={false}
              placeholder="输入器械主 DI 或包装 DI" />
          </div>
          <Button type="primary" htmlType="submit">查询</Button>
        </div>
      </form>
      <p className="catalog-muted">查询范围为已发布的国家药监局数据样例。</p>
    </section>
    {di ? <UdiLookupResult di={di} /> : locationParams.has("di") &&
      <StateMessage><Alert type="warning" showIcon title="请输入完整 DI" /></StateMessage>}
  </>;
}

function insuranceFields(record: WebNhsaRecord, includeCode: boolean, object?: WebObjectKey): NonNullable<DescriptionsProps["items"]> {
  return [
    { key: "code", label: "耗材医保编码", children: includeCode ? <IdentifierValues link="insurance" values={[record.code]} /> : null },
    { key: "name", label: "医保通用名", children: record.insurance_name },
    { key: "version", label: "发布批次", children: record.release_version },
    { key: "classification", label: "医保分类代码", children: record.classification_code },
    { key: "product", label: "单件产品名称", children: record.product_name },
    { key: "model", label: "型号规格", children: record.model + " · " + record.specification },
    { key: "registration", label: "注册备案号", children: <EntityLink kind="registration" value={record.registration} object={object} /> },
    { key: "company", label: "耗材企业", children: <EntityLink kind="enterprise" value={record.company} /> },
    { key: "path", label: "医保分类路径", span: "filled", children: record.classification },
    { key: "source", label: "来源", span: "filled", children: <DossierSource source={record.source} /> }
  ];
}

function ManufacturerDossier({ records }: { records: WebEnterpriseRecord[] }) {
  return <DossierFields fields={enterpriseRoles.map(role => ({
    key: role, label: role, children: records.some(record => record.role === role)
      ? <ul className="catalog-dossier-list">{records.filter(record => record.role === role).map(company =>
        <li key={company.name}><EntityLink kind="enterprise" value={company.name} />
          {company.source && <small><DossierSource source={company.source} /></small>}
        </li>)}</ul> : <EmptyDossier />
  }))} />;
}

function certificateFields(record: DossierCertificate, object?: WebObjectKey): NonNullable<DescriptionsProps["items"]> {
  const statuses = { current: "现行（据已收录记录）", historical: "历史", unverified: "暂无已核验状态" };
  return [
    { key: "number", label: "注册证号", children: object
      ? <EntityLink kind="registration" value={record.number} object={object} /> : <code>{record.number}</code> },
    { key: "product", label: "注册证产品名称", children: fallback(record.product_name) },
    { key: "version", label: "证书版本", children: record.version ?? <Tag>暂无已核验版本</Tag> },
    { key: "status", label: "记录状态", children: <Tag>{statuses[record.status]}</Tag> },
    { key: "registrant", label: "医疗器械注册人", children: record.registrant
      ? <EntityLink kind="enterprise" value={record.registrant} /> : "—" },
    { key: "validity", label: "注册证有效期", children: record.valid_from || record.valid_to
      ? `${record.valid_from ?? "起始日未披露"} 至 ${record.valid_to ?? "截止日未披露"}` : <Tag>暂无已核验有效期</Tag> },
    { key: "source", label: "公开登记出处", span: "filled", children: record.source && <DossierSource source={record.source} /> }
  ];
}

function CertificateDossier({ data }: { data: WebCatalogArchive }) {
  const related = data.related_components.filter(component => component.certificates.length);
  return <Card className="catalog-certificate" title="注册证信息">
    {data.certificates.length ? data.certificates.map(record =>
      <article className="catalog-registry-record" key={record.number}>
        <DossierFields fields={certificateFields(record, data.object)} />
      </article>) : <DossierFields fields={[
      { key: "number", label: "注册证号", children: <Tag>暂无本对象注册证</Tag> },
      { key: "product", label: "注册证产品名称", children: "—" },
      { key: "validity", label: "注册证有效期", children: <Tag>暂无已核验有效期</Tag> }
    ]} />}
    {related.length > 0 && <DossierFields fields={[{
      key: "component", label: "关联部件证照", span: "filled",
      children: <ul className="catalog-dossier-list">{related.map(({ object, certificates }) =>
        <li key={rowKey(object)}><IdentifierValues link="registration" values={certificates} object={object} /></li>)}</ul>
    }]} />}
  </Card>;
}

function MaterialsDossier({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const record = data.certificates.find(certificate => certificate.status === "current") ?? data.certificates[0];
  const related = data.related_components.find(component => component.certificates.length);
  const registration = record ? entityUrl("registration", record.number, object) :
    related ? archiveUrl(related.object, "materials") : null;
  const labels = [["procurement", "集采档案"], ["udi", "UDI 档案"], ["insurance", "医保档案"],
    ["manufacturer", "厂家档案"], ["hospital", "医院档案"]] as const;
  return <div className="catalog-materials">
    <section aria-label="产品文件"><h3>产品文件</h3>
      <MaterialSlots files={data.materials.map(file => ({
        ...file, href: `/api/v1${archivePath(object)}/materials/${file.id}`
      }))} />
    </section>
    <section aria-label="关联档案"><h3>关联档案</h3>
      <ul className="catalog-dossier-list">
        <li>{registration ? <a href={registration}>注册证档案</a> : <>注册证档案 <EmptyDossier /></>}</li>
        {labels.map(([tab, label]) => <li key={tab}><a href={archiveUrl(object, tab)}>{label}</a></li>)}
      </ul>
    </section>
    {(data.related_components.length > 0 || data.related_specifications.length > 0) &&
      <section className="catalog-material-relations" aria-label="产品层级">
        <h3>产品层级</h3>
        <DossierFields fields={[{
          key: "related", label: object.kind === "component" ? "对应品规" : "对应部件", span: "filled",
          children: <ul className="catalog-dossier-list">
            {data.related_components.map(({ object: component, name }) =>
              <li key={rowKey(component)}><a href={archiveUrl(component)}>{name}</a></li>)}
            {data.related_specifications.map(specification =>
              <li key={rowKey(specification)}><a href={archiveUrl(specification)}>{specification.name}</a></li>)}
          </ul>
        }]} />
      </section>}
  </div>;
}

function HospitalDossier({ records }: { records: DossierHospital[] }) {
  if (!records.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无本对象的已核验医院采购或执行记录" />;
  return records.map((record, index) => <article className="catalog-registry-record" key={index}>
    <DossierFields fields={[
      { key: "name", label: "医院名称", children: record.name },
      { key: "code", label: "医院主体码", children: record.subject_code ? <code>{record.subject_code}</code> : "未披露" },
      { key: "event", label: "记录类型", children: hospitalEvents[record.event] },
      { key: "date", label: record.event === "execution" ? "执行日期" : "采购日期", children: record.date },
      { key: "amount", label: record.amount_kind ? hospitalAmounts[record.amount_kind] : "披露金额",
        children: record.amount ? `${record.amount} ${record.unit ?? "元"}` : "未披露" },
      { key: "source", label: "公开来源", span: "filled", children: record.source && <DossierSource source={record.source} /> }
    ]} />
  </article>);
}

function ArchiveContent({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const requestedTab = initialArchiveTab === "maker" ? "manufacturer" : initialArchiveTab;
  const [activeTab, setActiveTab] = useState(requestedTab ?? "materials");
  const items = [
    { key: "materials", label: "产品资料汇总", children: <MaterialsDossier data={data} /> },
    { key: "procurement", label: "集采档案", children: <ProcurementDossier data={data} /> },
    { key: "udi", label: "UDI 档案", children: <RegistryRecords records={data.authority_records} object={object} udi /> },
    { key: "insurance", label: "医保档案", children: <>
      {data.insurance_classification && <article className="catalog-registry-record" aria-label="已核医保通用分类">
        <h3>医保通用分类</h3>
        <DossierFields fields={[
          { key: "aggregate", label: "20 位汇总编码", children: <code>{data.insurance_classification.aggregate_code}</code> },
          { key: "class-code", label: "三级分类编码", children: data.insurance_classification.category_code },
          { key: "name", label: "医保通用名", children: data.insurance_classification.generic_name },
          { key: "name-code", label: "通用名编号", children: data.insurance_classification.generic_code },
          { key: "version", label: "分类来源版本", children: data.insurance_classification.version },
          { key: "path", label: "分类路径", span: "filled", children: data.insurance_classification.path },
          { key: "source", label: "分类来源", span: "filled", children: <DossierSource source={data.insurance_classification.source} /> }
        ]} />
      </article>}
      {!!object.historical_insurance.length && <DossierFields fields={[
        { key: "historical", label: "历史医保编码", children: <IdentifierValues link={object.udi_di.length ? "insurance" : undefined} values={object.historical_insurance} /> }
      ]} />}
      {(data.authority_records.nhsa.length > 0 || (!object.historical_insurance.length && !data.insurance_classification)) &&
        <RegistryRecords records={data.authority_records} object={object} udi={false} />}
    </> },
    { key: "manufacturer", label: "厂家档案", children: <ManufacturerDossier records={data.enterprise_records} /> },
    { key: "hospital", label: "医院档案", children: <HospitalDossier records={data.hospital_records} /> }
  ];
  return <>
    <section className="catalog-panel catalog-identity" aria-label="耗材基本信息">
      <div className="catalog-title-label">
        <Tag color="blue">{labels[object.kind]}</Tag>
        {data.status !== "unknown" && <Tag>{statusLabels[data.status]}</Tag>}
      </div>
      <h1>{object.name}</h1>
      <DossierFields fields={[
        { key: "system-id", label: "系统唯一 ID", children: <span className="catalog-mono">{object.system_id}</span> },
        { key: "manufacturer-reference", label: "厂家编码（货号／REF）",
          children: object.manufacturer_reference ?? <Tag>暂无已核验厂家编码</Tag> },
        { key: "insurance", label: "耗材医保编码", children: object.insurance.length || object.historical_insurance.length
          ? <InsuranceIdentifiers row={object} /> : null },
        { key: "udi", label: "UDI-DI", children: object.udi_di.length ? <IdentifierValues values={object.udi_di} /> : null },
        { key: "category", label: "分类名称", children: object.category },
        { key: "insurance-classification", label: "医保通用分类", children: data.insurance_classification?.path },
        { key: "enterprise", label: "企业名称", children: object.enterprise && <EntityLink kind="enterprise" value={object.enterprise} /> },
        { key: "model", label: "型号", children: data.model },
        { key: "specification", label: "规格", children: data.specification }
      ]} />
    </section>
    <CertificateDossier data={data} />
    <Tabs className="catalog-archive-tabs" classNames={{ body: "catalog-tab-body" }} activeKey={items.some(item => item.key === activeTab) ? activeTab : "materials"}
      items={items} onChange={tab => {
      const params = new URLSearchParams(location.search);
      params.set("tab", tab);
      history.replaceState(null, "", pathWith(location.pathname, params));
      setActiveTab(tab);
    }} />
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
  return error ? <StateMessage><Alert showIcon type={error === 404 ? "warning" : "error"}
    title={error === 404 ? "暂无可查看的档案" : "暂时无法打开档案"}
    action={error === 404 ? null : <Button onClick={retry}>重试</Button>} /></StateMessage>
    : <StateMessage><Spin /><p role="status">正在加载档案…</p></StateMessage>;
}

function ArchivePage() {
  const result = usePublicData<WebCatalogArchive>("/api/v1" + location.pathname);
  return <>
    <ArchiveReturn label="耗材档案" />
    {result.data ? <ArchiveContent data={result.data} /> : <ArchiveState error={result.error} retry={result.retry} />}
  </>;
}

const entityColumns: TableColumnsType<WebEntityProduct> = [
  { title: "产品名称", key: "name", width: 280, render: (_, row) => <a href={archiveUrl(row)}>{row.name}</a> },
  { title: "对象类型", key: "kind", width: 100, render: (_, row) => <Tag>{labels[row.kind]}</Tag> },
  identifierColumns.insurance,
  identifierColumns.udi,
  identifierColumns.registration,
  { title: "型号", dataIndex: "model", width: 120, render: fallback },
  { title: "规格", dataIndex: "specification", width: 125, render: fallback }
];

function EntityArchiveContent({ data }: { data: WebEntityArchive }) {
  const title = data.kind === "enterprise" ? data.name : data.kind === "registration" ? data.number : data.record.code;
  const fields = data.kind === "registration" ? certificateFields(data.certificate ?? {
    number: data.number, product_name: data.product_name, registrant: data.registrant, source: data.source,
    status: "unverified", version: null, valid_from: null, valid_to: null
  }) : data.kind === "insurance" ? "status" in data.record ? [
    { key: "status", label: "编码状态", children: <Tag>历史</Tag> },
    { key: "current", label: "本页品规的已核现行医保编码", children: <IdentifierValues link="insurance" values={data.record.current_codes} /> }
  ] : insuranceFields(data.record, false) : [];
  const columns = data.kind === "enterprise" ? [...entityColumns, {
    title: "企业角色", dataIndex: "enterprise_roles", width: 175, render: (roles: string[]) =>
      roles.length ? <div className="catalog-role-tags">{roles.map(role => <Tag key={role}>{role}</Tag>)}</div> : "—"
  }] : entityColumns;
  const section = data.kind === "enterprise" ? "全部已收录产品" : data.kind === "registration" ? "证书对应产品" : "编码对应品规";
  const page = pageNumber(locationParams.get("entity_page"));
  const firstPage = new URLSearchParams([...locationParams].filter(([key]) => !["entity_after", "entity_before", "entity_page"].includes(key)));
  return <>
    <section className="catalog-panel catalog-identity" aria-label={entityLabels[data.kind]}>
      <div className="catalog-title-label"><Tag color="blue">{entityLabels[data.kind]}</Tag></div>
      <h1>{title}</h1>
      {!!fields.length && <DossierFields fields={fields} />}
    </section>
    <section className="catalog-results" aria-labelledby="catalog-entity-products">
      <header className="catalog-section-head">
        <h2 id="catalog-entity-products">{section}</h2>
        <p className="catalog-muted" role="status">本页 {data.items.length} 条</p>
      </header>
      <div className="catalog-panel catalog-table">
        <Table<WebEntityProduct> rowKey={rowKey} dataSource={data.items} columns={columns} pagination={false}
          scroll={{ x: data.kind === "enterprise" ? 1348 : 1173 }} locale={{ emptyText: <Empty description="本页暂无已核验记录" /> }} />
        {(data.previous || data.next || locationParams.has("entity_after") || locationParams.has("entity_before")) &&
          <div className="catalog-pager">
            <span className="catalog-muted">第 {page} 页</span>
            <CursorPagination result={data} entity />
            {!data.items.length && <a href={pathWith(location.pathname, firstPage)}>回到第一页</a>}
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
  const result = usePublicData<WebEntityArchive>(pathWith("/api/v1" + location.pathname, cursor));
  return <>
    <ArchiveReturn label={entityLabels[entityKind]} />
    {result.data ? <EntityArchiveContent data={result.data} /> : <ArchiveState error={result.error} retry={result.retry} />}
  </>;
}

const priceTiers = { national: "国家", alliance: "联盟", provincial: "省级" };
const priceSubjects = { kit_category: "产品系统类别", kit: "具体产品系统", component: "部件", product_spec: "品规" };

function QuotePage() {
  const selected = new URLSearchParams();
  for (const key of ["object_namespace", "object_value"]) {
    const value = locationParams.get(key);
    if (value) selected.set(key, value);
  }
  const result = usePublicData<WebPriceDetail>(pathWith("/api/v1" + location.pathname, selected));
  const quote = result.data;
  const preferred = quote?.objects.find(({ key }) => key.namespace === selected.get("object_namespace") &&
    key.value === selected.get("object_value"));
  const [back, ...earlier] = returnTrail(locationParams);
  const backUrl = new URL(back ?? searchUrl, location.origin);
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
  const objects = preferred ? [preferred] : quote?.objects ?? [];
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
      <DossierFields fields={[
        { key: "id", label: "价格 ID", children: <code>{quote.price_id}</code> },
        { key: "subject", label: "计价对象", children: priceSubjects[quote.subject_kind] },
        { key: "applicant", label: "申报企业", children: quote.applicant },
        { key: "round", label: "采购轮次", children: quote.round_id || "未披露" },
        { key: "coverage", label: "计价范围", children: quote.coverage },
        { key: "unit", label: "原计价单位", children: quote.unit ?? "计价单位未披露" },
        { key: "region", label: "适用地区", children: quote.region },
        { key: "alliance", label: "联盟", children: quote.alliance_name },
        { key: "announcement", label: "公布日", children: quote.announced_on },
        { key: "execution", label: "执行期", children: quote.effective_date_text ||
          (quote.effective_from ? [quote.effective_from, quote.effective_to].filter(Boolean).join(" 至 ") : "执行起日未核实") },
        { key: "fee", label: "伴随服务费", children: quote.service_fee_basis || "未披露" },
        { key: "pack", label: "包装数量", children: quote.pack_quantity }
      ]} />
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

const mount = document.getElementById("catalog-web");
if (mount) createRoot(mount).render(
  <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }} theme={catalogTheme} csp={{ nonce: mount.dataset.styleNonce }}>
    {location.pathname.startsWith("/catalog/entities/") ? <EntityArchivePage /> :
      location.pathname.startsWith("/catalog/archive/") ? <ArchivePage /> :
      location.pathname.startsWith(quotePath) ? <QuotePage /> :
      location.pathname === udiPath ? <UdiLookupPage /> : <SearchPage />}
  </ConfigProvider>
);
