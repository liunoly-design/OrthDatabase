import { Alert, Button, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Table, Tabs, Tag } from "antd";
import type { DescriptionsProps, TableColumnsType, ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  WebAuthorityRecords, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebNationalPrice, WebNationalPrices,
  WebObjectKey, WebSearchField, WebSearchFields
} from "../../../contracts/catalog-web-v1.d.ts";

const searchPath = "/catalog/search";
const searchFields = [
  ["insurance", "耗材医保编码"], ["name", "产品名称"], ["category", "产品分类"], ["registration", "注册证号"],
  ["certificate", "注册证产品名称"], ["enterprise", "企业名称"]
] as const satisfies readonly [WebSearchField, string][];
const labels = { system: "系统", component: "部件", product_spec: "品规" };
const statusLabels = { awarded: "中选", not_awarded: "未中选", not_bid: "未投标", outside_scope: "非招标范围",
  revoked: "取消资格" };
const searchState = new URLSearchParams(location.search);
const initialArchiveTab = searchState.get("tab");
searchState.delete("tab");
const searchQuery = searchState.size ? "?" + searchState.toString() : "";
const currentPage = /^(?:[1-9]\d{0,6})$/.test(searchState.get("page") ?? "") ? Number(searchState.get("page")) : 1;
const initialFilters: WebSearchFields = Object.fromEntries(searchFields.map(([field]) => [field, searchState.get(field) ?? undefined]));
const kind = searchState.get("kind") ?? "all";
const theme: ThemeConfig = {
  token: {
    colorPrimary: "#286BCC", colorInfo: "#286BCC", colorLink: "#286BCC", colorText: "#1E293B",
    colorTextSecondary: "#5A6A7F", colorBgLayout: "#F8FAFC", colorBgContainer: "#FFFFFF",
    colorBorder: "#71839B", colorBorderSecondary: "#CCD8E7", colorWarning: "#895100", colorError: "#B42332",
    borderRadius: 8, fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif'
  },
  components: {
    Table: { headerBg: "#EDF3FB", borderColor: "#CCD8E7", cellPaddingBlock: 14 },
    Alert: { defaultPadding: "12px 16px" }
  }
};

const archiveUrl = ({ kind, key }: WebObjectKey) => "/catalog/archive/" +
  [kind, key.namespace, key.value].map(encodeURIComponent).join("/") + searchQuery;
const fallback = (value: string | null | undefined) => value?.trim() ? value : "—";
const money = ({ amount, unit }: WebNationalPrice) => amount.replace(/\B(?=(\d{3})+(?!\d)(?=\.|$))/g, ",") + " " + unit;

function dataUrl(params: URLSearchParams) {
  return searchPath + (params.size ? "?" + params.toString() : "");
}

function selectPage(direction: "after" | "before", result: WebCatalogSearch) {
  const boundary = direction === "after" ? result.next : result.previous;
  if (!boundary) return;
  const next = new URLSearchParams(searchState);
  next.delete("after");
  next.delete("before");
  next.set(direction, boundary);
  next.set("page", String(direction === "after" ? currentPage + 1 : Math.max(1, currentPage - 1)));
  location.assign(dataUrl(next));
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

function PriceCell({ price }: { price: WebNationalPrices }) {
  const [quote] = price.candidates;
  if (!quote) return <Tag>{price.kind === "multiple" ? "暂无唯一国采价" : "暂无可核验国采价"}</Tag>;
  return <div className="catalog-price-cell">
    <strong>{money(quote)}</strong>
    {quote.category_price && <Tag>系统类别价</Tag>}
  </div>;
}

function IdentifierCell({ values }: { values: string[] }) {
  if (!values.length) return <span className="catalog-muted">—</span>;
  return <span className="catalog-mono" title={values.join(" · ")}>{values[0]}
    {values.length > 1 && <span className="catalog-muted"> 等 {values.length} 项</span>}</span>;
}

const columns: TableColumnsType<WebCatalogRow> = [
  { title: "耗材医保编码", key: "insurance", width: 226, render: (_, row) => <IdentifierCell values={row.insurance} /> },
  { title: "产品代码", dataIndex: ["key", "value"], width: 146, render: (value: string) => <span className="catalog-mono">{value}</span> },
  { title: "产品名称", key: "name", width: 208, render: (_, row) => <div className="catalog-result-name">
    <a href={archiveUrl(row)}>{row.name}</a>
    <div><Tag>{labels[row.kind]}</Tag></div>
  </div> },
  { title: "分类名称", dataIndex: "category", width: 127, render: fallback },
  { title: "注册证号", key: "registration", width: 176, render: (_, row) => <IdentifierCell values={row.registration} /> },
  { title: "注册证产品名称", dataIndex: "certificate_name", width: 140, render: fallback },
  { title: "企业名称", dataIndex: "enterprise", width: 185, render: fallback },
  { title: "国采中选价", key: "price", width: 175, render: (_, row) => <PriceCell price={row.national_price} /> }
];

function SearchPage() {
  const result = usePublicData<WebCatalogSearch>("/api/v1" + searchPath + searchQuery);
  const [form] = Form.useForm<WebSearchFields>();
  function submit(fields: WebSearchFields, selectedKind = kind) {
    const query = new URLSearchParams();
    for (const [field] of searchFields) {
      const value = fields[field]?.trim();
      if (value) query.set(field, value);
    }
    if (selectedKind !== "all") query.set("kind", selectedKind);
    location.assign(dataUrl(query));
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
        <div className="catalog-filters">
          {searchFields.map(([field, label]) => <Form.Item key={field} name={field} label={label}
            rules={[{ max: 200, message: "最多输入 200 个字符。" }]}>
            {field === "category" ? <Select allowClear showSearch options={options.map(item => ({ value: item, label: item }))}
              placeholder="全部分类" /> : <Input allowClear maxLength={200} placeholder={`填写${label}`} />}
          </Form.Item>)}
        </div>
        <div className="catalog-search-actions">
          <div className="catalog-modes" role="group" aria-label="对象范围">
            {[["all", "全部对象"], ["system", "按系统查"], ["products", "按产品查"]].map(([value, label]) =>
              <Button key={value} type={kind === value ? "primary" : "default"} ghost={kind === value}
                aria-pressed={kind === value} onClick={() => submit(initialFilters, value)}>{label}</Button>)}
          </div>
          <div className="catalog-actions">
            <Button onClick={() => submit({}, kind === "system" || kind === "products" ? kind : "all")}>清空</Button>
            <Button type="primary" htmlType="submit">查询</Button>
          </div>
        </div>
      </Form>
    </section>
    <section className="catalog-results" aria-labelledby="catalog-results-title">
      <header className="catalog-section-head">
        <h2 id="catalog-results-title">查询结果</h2>
        {result.data && <p className="catalog-muted" role="status">本页 {result.data.items.length} 条</p>}
      </header>
      {result.error ? <StateMessage><Alert showIcon type={result.error === 400 ? "warning" : "error"}
        title={result.error === 400 ? "查询条件无效" : "查询暂未完成"}
        description={result.error === 400 ? "清空后可重新提交查询。" : "暂时无法读取目录，请重试。"}
        action={<Button onClick={() => result.error === 400 ? submit({}, "all") : result.retry()}>
          {result.error === 400 ? "清空条件" : "重试"}</Button>} /></StateMessage>
        : <div className="catalog-panel catalog-table">
          <Table<WebCatalogRow> rowKey={row => JSON.stringify([row.kind, row.key.namespace, row.key.value])}
            columns={columns} dataSource={result.data?.items ?? []} loading={!result.data}
            pagination={false} scroll={{ x: 1383 }} locale={{ emptyText: result.data ? <Empty description="没有匹配的产品">
              <Button onClick={() => submit({})}>清空条件</Button>
            </Empty> : <span role="status">正在查询目录…</span> }} />
          {result.data && (result.data.previous || result.data.next || currentPage > 1) &&
            <div className="catalog-pager">
              {(searchState.has("page") || !result.data.previous) && <span className="catalog-muted">第 {currentPage} 页</span>}
              <CursorPagination result={result.data} />
              {!result.data.items.length && <a href={dataUrl(new URLSearchParams([...searchState].filter(([key]) =>
                key !== "after" && key !== "before" && key !== "page")))}>回到第一页</a>}
            </div>}
        </div>}
    </section>
  </>;
}

function CursorPagination({ result }: { result: WebCatalogSearch }) {
  const current = result.previous ? 2 : 1;
  return <Pagination simple={{ readOnly: true }} current={current} pageSize={1}
    total={current + Number(!!result.next)} onChange={page => {
      if (page === current + 1) selectPage("after", result);
      else if (page === current - 1) selectPage("before", result);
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

function DossierSource({ source }: { source: WebNationalPrice["source"] }) {
  return <SourceLink url={source.url}>{source.title}{source.location && ` · ${source.location}`}</SourceLink>;
}

function ProcurementDossier({ data }: { data: WebCatalogArchive }) {
  const price = data.object.national_price;
  const [quote] = price.candidates;
  if (!quote) return price.kind === "multiple" ? <Tag>暂无唯一国采价</Tag> : <EmptyDossier />;
  return <DossierFields fields={[
    { key: "price", label: "国采中选价", children: <PriceCell price={price} /> },
    { key: "level", label: "发布层级", children: <Tag color="blue">国家</Tag> },
    { key: "round", label: "国采批次", children: quote.round_id },
    { key: "subject", label: "计价对象", children: quote.subject },
    { key: "source", label: "来源", span: "filled", children: <DossierSource source={quote.source} /> }
  ]} />;
}

function RegistryRecords({ records, udi }: { records: WebAuthorityRecords; udi: boolean }) {
  if (udi) return records.nmpa.length ? records.nmpa.map(record => <article className="catalog-registry-record" key={record.di}>
    <DossierFields fields={[
      { key: "di", label: "UDI-DI", children: <span className="catalog-mono">{record.di}</span> },
      { key: "issuer", label: "编码体系", children: record.issuer },
      { key: "version", label: "公开版本", children: record.version + " · " + record.version_date },
      { key: "name", label: "产品名称", children: record.product_name },
      { key: "model", label: "型号规格（原文）", children: record.model_specification },
      { key: "register", label: "注册证号", children: record.registration },
      { key: "registrant", label: "注册人", children: record.registrant },
      { key: "pack", label: "最小销售单元内使用单元数", children: record.package_quantity },
      { key: "publication", label: "标识发布日期", children: record.di_publication_date },
      { key: "source", label: "来源", span: "filled", children: <DossierSource source={record.source} /> }
    ]} />
  </article>) : <EmptyDossier />;

  return records.nhsa.length ? records.nhsa.map(record => <article className="catalog-registry-record" key={record.code}>
    <DossierFields fields={[
      { key: "code", label: "耗材医保编码", children: <span className="catalog-mono">{record.code}</span> },
      { key: "name", label: "医保通用名", children: record.insurance_name },
      { key: "version", label: "发布批次", children: record.release_version },
      { key: "classification", label: "医保分类代码", children: record.classification_code },
      { key: "product", label: "单件产品名称", children: record.product_name },
      { key: "model", label: "型号规格", children: record.model + " · " + record.specification },
      { key: "registration", label: "注册备案号", children: record.registration },
      { key: "company", label: "耗材企业", children: record.company },
      { key: "path", label: "医保分类路径", span: "filled", children: record.classification },
      { key: "source", label: "来源", span: "filled", children: <DossierSource source={record.source} /> }
    ]} />
  </article>) : <EmptyDossier />;
}

function ManufacturerDossier({ company }: { company: WebCatalogArchive["manufacturer"] }) {
  if (!company) return <EmptyDossier />;
  return <DossierFields fields={[
    { key: "name", label: "企业名称", children: company.name },
    { key: "role", label: "企业角色", children: company.role },
    { key: "source", label: "来源", span: "filled", children: company.source && <DossierSource source={company.source} /> }
  ]} />;
}

function ArchiveContent({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const items = [
    { key: "procurement", label: "集采档案", children: <ProcurementDossier data={data} /> },
    { key: "udi", label: "UDI 档案", children: <RegistryRecords records={data.authority_records} udi /> },
    { key: "insurance", label: "医保档案", children: <RegistryRecords records={data.authority_records} udi={false} /> },
    { key: "manufacturer", label: "厂家档案", children: <ManufacturerDossier company={data.manufacturer} /> },
    { key: "hospital", label: "医院档案", children: <EmptyDossier /> }
  ];
  const activeTab = items.find(item => item.key === initialArchiveTab)?.key ?? "procurement";
  return <>
    <section className="catalog-panel catalog-identity" aria-label="耗材基本信息">
      <div className="catalog-title-label">
        <Tag color="blue">{labels[object.kind]}</Tag>
        {data.status !== "unknown" && <Tag>{statusLabels[data.status]}</Tag>}
      </div>
      <h1>{object.name}</h1>
      <DossierFields fields={[
        { key: "code", label: "产品代码", children: <span className="catalog-mono">{object.key.value}</span> },
        { key: "category", label: "分类名称", children: object.category },
        { key: "enterprise", label: "企业名称", children: object.enterprise },
        { key: "registration", label: "注册证号", children: object.registration.join(" · ") },
        { key: "certificate", label: "注册证产品名称", children: object.certificate_name },
        { key: "model", label: "型号", children: data.model },
        { key: "specification", label: "规格", children: data.specification }
      ]} />
    </section>
    <Tabs className="catalog-archive-tabs" defaultActiveKey={activeTab} items={items} />
  </>;
}

function ArchivePage() {
  const result = usePublicData<WebCatalogArchive>("/api/v1" + location.pathname + searchQuery);
  return <>
    <nav className="catalog-return" aria-label="当前位置"><a href={searchPath + searchQuery}>← 返回查询结果</a>
      <span>耗材档案</span></nav>
    {result.data ? <ArchiveContent data={result.data} /> : result.error ?
      <StateMessage><Alert showIcon type={result.error === 404 ? "warning" : "error"}
        title={result.error === 404 ? "暂无可查看的耗材档案" : "暂时无法打开档案"}
        action={result.error === 404 ? null : <Button onClick={result.retry}>重试</Button>} /></StateMessage>
      : <StateMessage><Spin /><p role="status">正在加载耗材档案…</p></StateMessage>}
  </>;
}

const mount = document.getElementById("catalog-web");
if (mount) createRoot(mount).render(
  <ConfigProvider locale={zhCN} theme={theme} csp={{ nonce: mount.dataset.styleNonce }}>
    {location.pathname.startsWith("/catalog/archive/") ? <ArchivePage /> : <SearchPage />}
  </ConfigProvider>
);
