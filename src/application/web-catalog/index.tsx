import { Alert, Button, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Table, Tabs, Tag } from "antd";
import type { DescriptionsProps, TableColumnsType, ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type {
  WebAuthorityRecords, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebEntityArchive, WebEntityKind, WebEntityProduct,
  WebEntityProducts, WebEnterpriseRecord, WebNationalPrice, WebNationalPrices, WebNhsaRecord, WebObjectKey,
  WebPublicIdentifiers, WebSearchField, WebSearchFields
} from "../../../contracts/catalog-web-v1.d.ts";

const searchPath = "/catalog/search";
const searchFields = [
  ["insurance", "耗材医保编码"], ["name", "产品名称"], ["category", "产品分类"], ["registration", "注册证号"],
  ["certificate", "注册证产品名称"], ["enterprise", "企业名称"]
] as const satisfies readonly [WebSearchField, string][];
const labels = { system: "系统", component: "部件", product_spec: "品规" };
const statusLabels = { awarded: "中选", not_awarded: "未中选", not_bid: "未投标", outside_scope: "非招标范围",
  revoked: "取消资格" };
const locationParams = new URLSearchParams(location.search);
const queryKeys = new Set<string>([...searchFields.map(([field]) => field), "kind", "after", "before", "page"]);
const searchState = new URLSearchParams([...locationParams].filter(([key]) => queryKeys.has(key)));
const initialArchiveTab = locationParams.get("tab");
const entityLabels = { enterprise: "厂家档案", registration: "注册证档案", insurance: "医保编码详情" };
const pathWith = (path: string, params: URLSearchParams) => path + (params.size ? "?" + params.toString() : "");
const pageNumber = (value: string | null) => value && /^(?:[1-9]\d{0,6})$/.test(value) ? Number(value) : 1;
const searchUrl = pathWith(searchPath, searchState);
const currentPage = pageNumber(searchState.get("page"));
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

const archiveLocation = /^\/catalog\/(?:archive\/(?:system|component|product_spec)\/[^/?#]+\/[^/?#]+|entities\/(?:enterprise|registration|insurance)\/[^/?#]+)(?:\?[^#]*)?$/;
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

const archiveUrl = ({ kind, key }: WebObjectKey) => recordUrl("/catalog/archive/" +
  [kind, key.namespace, key.value].map(encodeURIComponent).join("/"));
const entityUrl = (kind: WebEntityKind, value: string) => recordUrl("/catalog/entities/" + kind + "/" + encodeURIComponent(value));
const fallback = (value: string | null | undefined) => value?.trim() ? value : "—";
const money = ({ amount, unit }: WebNationalPrice) => amount.replace(/\B(?=(\d{3})+(?!\d)(?=\.|$))/g, ",") + " " + unit;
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

function PriceCell({ price }: { price: WebNationalPrices }) {
  const [quote] = price.candidates;
  if (!quote) return <Tag>{price.kind === "multiple" ? "暂无唯一国采价" : "暂无可核验国采价"}</Tag>;
  return <div className="catalog-price-cell">
    <strong>{money(quote)}</strong>
    {quote.category_price && <Tag>系统类别价</Tag>}
  </div>;
}

function EntityLink({ kind, value }: { kind: WebEntityKind; value: string }) {
  return <a href={entityUrl(kind, value)} className="catalog-field-link">{value}</a>;
}

function IdentifierValues({ values, link }: { values: string[]; link?: "insurance" | "registration" }) {
  if (!values.length) return <span className="catalog-muted">—</span>;
  return <span className="catalog-mono catalog-identifiers">
    {values.map(value => link ? <EntityLink key={value} kind={link} value={value} /> : <span key={value}>{value}</span>)}
  </span>;
}

const identifierColumns = {
  insurance: { title: "耗材医保编码", key: "insurance", width: 226,
    render: (_: unknown, row: WebPublicIdentifiers) => <IdentifierValues link="insurance" values={row.insurance} /> },
  udi: { title: "UDI-DI", key: "udi_di", width: 146,
    render: (_: unknown, row: WebPublicIdentifiers) => <IdentifierValues values={row.udi_di} /> },
  registration: { title: "注册证号", key: "registration", width: 176,
    render: (_: unknown, row: WebPublicIdentifiers) => <IdentifierValues link="registration" values={row.registration} /> }
};

const columns: TableColumnsType<WebCatalogRow> = [
  identifierColumns.insurance,
  identifierColumns.udi,
  { title: "产品名称", key: "name", width: 208, render: (_, row) => <div className="catalog-result-name">
    <a href={archiveUrl(row)}>{row.name}</a>
    <div><Tag>{labels[row.kind]}</Tag></div>
  </div> },
  { title: "分类名称", dataIndex: "category", width: 127, render: fallback },
  identifierColumns.registration,
  { title: "注册证产品名称", dataIndex: "certificate_name", width: 140, render: fallback },
  { title: "企业名称", dataIndex: "enterprise", width: 185, render: (value: string | null) =>
    value ? <EntityLink kind="enterprise" value={value} /> : "—" },
  { title: "国采中选价", key: "price", width: 175, render: (_, row) => <PriceCell price={row.national_price} /> }
];

function SearchPage() {
  const result = usePublicData<WebCatalogSearch>("/api/v1" + searchUrl);
  const [form] = Form.useForm<WebSearchFields>();
  function submit(fields: WebSearchFields, selectedKind = kind) {
    const query = new URLSearchParams();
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
          <Table<WebCatalogRow> rowKey={rowKey}
            columns={columns} dataSource={result.data?.items ?? []} loading={!result.data}
            pagination={false} scroll={{ x: 1383 }} locale={{ emptyText: result.data ? <Empty description="没有匹配的产品">
              <Button onClick={() => submit({})}>清空条件</Button>
            </Empty> : <span role="status">正在查询目录…</span> }} />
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
      { key: "reference", label: "企业货号或编号", children: record.manufacturer_reference },
      { key: "classification", label: "药监分类编码", children: record.nmpa_classification_code },
      { key: "register", label: "注册证号", children: <EntityLink kind="registration" value={record.registration} /> },
      { key: "registrant", label: "注册人", children: <EntityLink kind="enterprise" value={record.registrant} /> },
      { key: "registrant-credit", label: "注册人统一社会信用代码", children: record.registrant_credit_code },
      { key: "pack", label: "最小销售单元内使用单元数", children: record.package_quantity },
      { key: "publication", label: "标识发布日期", children: record.di_publication_date },
      { key: "source", label: "来源", span: "filled", children: <DossierSource source={record.source} /> }
    ]} />
  </article>) : <EmptyDossier />;

  return records.nhsa.length ? records.nhsa.map(record => <article className="catalog-registry-record" key={record.code}>
    <DossierFields fields={insuranceFields(record, true)} />
  </article>) : <EmptyDossier />;
}

function insuranceFields(record: WebNhsaRecord, includeCode: boolean): NonNullable<DescriptionsProps["items"]> {
  return [
    { key: "code", label: "耗材医保编码", children: includeCode ? <IdentifierValues link="insurance" values={[record.code]} /> : null },
    { key: "name", label: "医保通用名", children: record.insurance_name },
    { key: "version", label: "发布批次", children: record.release_version },
    { key: "classification", label: "医保分类代码", children: record.classification_code },
    { key: "product", label: "单件产品名称", children: record.product_name },
    { key: "model", label: "型号规格", children: record.model + " · " + record.specification },
    { key: "registration", label: "注册备案号", children: <EntityLink kind="registration" value={record.registration} /> },
    { key: "company", label: "耗材企业", children: <EntityLink kind="enterprise" value={record.company} /> },
    { key: "path", label: "医保分类路径", span: "filled", children: record.classification },
    { key: "source", label: "来源", span: "filled", children: <DossierSource source={record.source} /> }
  ];
}

function ManufacturerDossier({ records }: { records: WebEnterpriseRecord[] }) {
  if (!records.length) return <EmptyDossier />;
  return records.map(company => <article className="catalog-registry-record" key={JSON.stringify([company.name, company.role])}>
    <DossierFields fields={[
      { key: "name", label: "企业名称", children: <EntityLink kind="enterprise" value={company.name} /> },
      { key: "role", label: "企业角色", children: company.role && <Tag>{company.role}</Tag> },
      { key: "source", label: "来源", span: "filled", children: company.source && <DossierSource source={company.source} /> }
    ]} />
  </article>);
}

function ArchiveContent({ data }: { data: WebCatalogArchive }) {
  const { object } = data;
  const items = [
    { key: "procurement", label: "集采档案", children: <ProcurementDossier data={data} /> },
    { key: "udi", label: "UDI 档案", children: <RegistryRecords records={data.authority_records} udi /> },
    { key: "insurance", label: "医保档案", children: <RegistryRecords records={data.authority_records} udi={false} /> },
    { key: "manufacturer", label: "厂家档案", children: <ManufacturerDossier records={data.enterprise_records} /> },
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
        { key: "insurance", label: "耗材医保编码", children: object.insurance.length ?
          <IdentifierValues link="insurance" values={object.insurance} /> : null },
        { key: "udi", label: "UDI-DI", children: object.udi_di.length ? <IdentifierValues values={object.udi_di} /> : null },
        { key: "category", label: "分类名称", children: object.category },
        { key: "enterprise", label: "企业名称", children: object.enterprise && <EntityLink kind="enterprise" value={object.enterprise} /> },
        { key: "registration", label: "注册证号", children: object.registration.length ? <IdentifierValues link="registration" values={object.registration} /> : null },
        { key: "certificate", label: "注册证产品名称", children: object.certificate_name },
        { key: "model", label: "型号", children: data.model },
        { key: "specification", label: "规格", children: data.specification }
      ]} />
    </section>
    <Tabs className="catalog-archive-tabs" defaultActiveKey={activeTab} items={items} onChange={tab => {
      const params = new URLSearchParams(location.search);
      params.set("tab", tab);
      history.replaceState(null, "", pathWith(location.pathname, params));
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
  const fields = data.kind === "registration" ? [
    { key: "product", label: "注册证产品名称", children: data.product_name },
    { key: "company", label: "注册人", children: data.registrant && <EntityLink kind="enterprise" value={data.registrant} /> },
    { key: "source", label: "目录登记出处", span: "filled" as const, children: data.source && <DossierSource source={data.source} /> }
  ] : data.kind === "insurance" ? insuranceFields(data.record, false) : [];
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
  const result = usePublicData<WebEntityArchive>(pathWith("/api/v1" + location.pathname, cursor));
  return <>
    <ArchiveReturn label={entityLabels[entityKind]} />
    {result.data ? <EntityArchiveContent data={result.data} /> : <ArchiveState error={result.error} retry={result.retry} />}
  </>;
}

const mount = document.getElementById("catalog-web");
if (mount) createRoot(mount).render(
  <ConfigProvider locale={zhCN} theme={theme} csp={{ nonce: mount.dataset.styleNonce }}>
    {location.pathname.startsWith("/catalog/entities/") ? <EntityArchivePage /> :
      location.pathname.startsWith("/catalog/archive/") ? <ArchivePage /> : <SearchPage />}
  </ConfigProvider>
);
