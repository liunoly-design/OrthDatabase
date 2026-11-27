import { Alert, Anchor, Button, Collapse, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Table, Tabs, Tag } from "antd";
import type { TableColumnsType, ThemeConfig } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { EvidenceReference, WorkbookEvidence } from "../../../contracts/price-v1.d.ts";
import type { ProcurementEvent } from "../../../contracts/procurement-v1.d.ts";
import type {
  WebArchiveIdentifier, WebAuthorityRecords, WebCatalogArchive, WebCatalogRow, WebCatalogSearch, WebNationalPrice, WebNationalPrices,
  WebObjectKey, WebObjectRelation, WebSearchField, WebSearchFields
} from "../../../contracts/catalog-web-v1.d.ts";

const searchPath = "/catalog/search";
const searchFields = [
  ["insurance", "耗材医保编码"], ["name", "产品名称"], ["category", "产品分类"], ["registration", "注册证号"],
  ["certificate", "注册证产品名称"], ["enterprise", "企业名称"]
] as const satisfies readonly [WebSearchField, string][];
const labels = { system: "系统", component: "部件", product_spec: "品规" };
const statusLabels = { awarded: "中选", not_awarded: "未中选", not_bid: "未投标", outside_scope: "非招标范围",
  revoked: "取消资格", unknown: "待确认" };
const procurementTypes: Record<ProcurementEvent["event_type"], string> = {
  submission: "采购申报", official_award: "公布中选", annual_renewal: "年度续签", local_execution: "地方执行",
  product_information_maintenance: "产品信息维护", product_information_confirmation: "产品信息确认",
  product_information_notice: "产品信息公告"
};
const searchState = new URLSearchParams(location.search);
const initialArchiveTab = searchState.get("tab") ?? (location.hash === "#catalog-identifiers" ? "relations" : null);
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

function PriceCell({ price, showProcurement }: { price: WebNationalPrices; showProcurement?: () => void }) {
  if (price.kind === "unverified") return <span className="catalog-muted">暂无可核验国采价</span>;
  if (price.kind === "multiple") return <span className="catalog-muted">
    {showProcurement ? <Button type="link" onClick={showProcurement}>多条国采记录，见国家层</Button> : "多条国采记录，查看档案"}</span>;
  const [quote] = price.candidates;
  return <div className="catalog-price-cell">
    <strong>{money(quote)}</strong>
    {quote.category_price && <span className="catalog-muted">系统类别价</span>}
  </div>;
}

function IdentifierCell({ values }: { values: string[] }) {
  if (!values.length) return <span className="catalog-muted">—</span>;
  return <span className="catalog-mono" title={values.join(" · ")}>{values[0]}
    {values.length > 1 && <span className="catalog-muted"> 等 {values.length} 项</span>}</span>;
}

const columns: TableColumnsType<WebCatalogRow> = [
  { title: "耗材医保编码", key: "insurance", width: 176, render: (_, row) => <IdentifierCell values={row.insurance} /> },
  { title: "产品代码", dataIndex: ["key", "value"], width: 146, render: (value: string) => <span className="catalog-mono">{value}</span> },
  { title: "产品名称", key: "name", width: 258, render: (_, row) => <div className="catalog-result-name">
    <a href={archiveUrl(row)}>{row.name}</a>
    <div><Tag>{labels[row.kind]}</Tag>{row.match && <Tag color={row.match === "related" ? "gold" : "blue"}>
      {row.match === "related" ? "关联命中" : "直接命中"}</Tag>}</div>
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
      <p>查询耗材目录和国采中选价，点击产品名称查看档案。</p>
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
      {result.data?.items.length ? <p className="catalog-table-note">每行对应一个目录对象。原表缺证字段显示「—」。</p> : null}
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

function sourceLocation(reference: EvidenceReference | WorkbookEvidence) {
  if ("sheet_name" in reference) return [reference.sheet_name, `第 ${reference.row_number} 行`, reference.cells.join("、")].filter(Boolean).join(" · ");
  if ("page" in reference) return `第 ${reference.page} 页`;
  return reference.section;
}

function SourceRow({ reference }: { reference: EvidenceReference | WorkbookEvidence }) {
  return <li><SourceLink url={reference.url}>{reference.title}</SourceLink>
    <span className="catalog-muted"> · {sourceLocation(reference)}</span></li>;
}

function Relations({ relations }: { relations: WebObjectRelation[] }) {
  return <ul className="catalog-evidence-list">
    {relations.map((relation, index) => <li key={archiveUrl(relation) + index}>
      <a href={archiveUrl(relation)}>{relation.name}</a>
      <span className="catalog-muted"> · {relation.role} · </span>
      <SourceLink url={relation.evidence.url}>{sourceLocation(relation.evidence)}</SourceLink>
      {relation.supporting_evidence && <> · <SourceLink url={relation.supporting_evidence.url}>
        {sourceLocation(relation.supporting_evidence)}</SourceLink></>}
    </li>)}
  </ul>;
}

const levels = [["national", "国家"], ["alliance", "联盟"], ["province", "地区（省级）"], ["city", "城市"], ["hospital", "医院"]] as const;
function EventCard({ event }: { event: ProcurementEvent }) {
  const execution = event.event_type === "local_execution" || event.event_type === "annual_renewal";
  const dateLabel = execution ? "执行" : event.event_type === "submission" ? "申报" : "节点";
  return <article className="catalog-event">
    <div className="catalog-event-head">
      <h3>{event.region ?? "全国"} · {procurementTypes[event.event_type]}</h3>
      <span className="catalog-muted">{event.source.publisher}</span>
    </div>
    <p>{event.summary}</p>
    <p className="catalog-event-dates">
      <span>公告发布 {event.announced_on}</span>
      <span>{dateLabel}起日 {event.effective_from ?? "未披露"}</span>
      <span>{dateLabel}止日 {event.effective_to ? `${event.effective_to}（不含）` : "未披露"}</span>
    </p>
    {event.evidence.execution_end_basis && <p className="catalog-muted">{event.evidence.execution_end_basis}</p>}
    <p><SourceLink url={event.source.url}>{event.source.title}</SourceLink> <span className="catalog-muted">· {event.source.location}</span></p>
    {!!event.evidence.attachments?.length && <ul className="catalog-evidence-list">
      {event.evidence.attachments.map(attachment => <li key={attachment.url}>
        <SourceLink url={attachment.url}>{attachment.title}</SourceLink>
        <span className="catalog-muted"> · {attachment.location}</span>
      </li>)}
    </ul>}
  </article>;
}

function NationalEvidence({ quote, multiple }: { quote: WebNationalPrice; multiple: boolean }) {
  const pricePath = quote.subject_kind === "component" || quote.subject_kind === "product_spec" ?
    "/api/v1/specifications/prices/" : "/prices/";
  return <div className="catalog-event">
    <h3>{multiple ? money(quote) + " · " : ""}{quote.category_price ? "系统类别价" : "正式中选价"} · {quote.round_id}</h3>
    <p>{quote.subject} · <SourceLink url={quote.source.url}>{quote.source.title}</SourceLink> · {quote.source.location}</p>
    {quote.association && <p>系统关联依据 <SourceLink url={quote.association.url}>{sourceLocation(quote.association)}</SourceLink></p>}
    <a href={pricePath + encodeURIComponent(quote.price_id)}>打开原价格记录</a>
  </div>;
}

function EvidenceList({ evidence }: { evidence: readonly (EvidenceReference | WorkbookEvidence)[] }) {
  const unique = [...new Map(evidence.map(reference =>
    [reference.url + sourceLocation(reference), reference])).values()];
  return <ul className="catalog-evidence-list">{unique.map(reference =>
    <SourceRow key={reference.url + sourceLocation(reference)} reference={reference} />)}</ul>;
}

function RegistryRecords({ records, udi }: { records: WebAuthorityRecords; udi: boolean }) {
  if (udi) return records.nmpa.map(record => <article className="catalog-event catalog-typed-record" key={record.di}>
    <div className="catalog-event-head"><h3>UDI-DI <span className="catalog-record-code">{record.di}</span></h3>
      <Tag color="blue">国家药监局 UDI 数据库</Tag></div>
    <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 3 }} colon={false} items={[
      { key: "name", label: "产品名称", children: record.product_name },
      { key: "model", label: "型号规格（原文）", children: record.model_specification },
      { key: "issuer", label: "编码体系", children: record.issuer },
      { key: "register", label: "注册证号", children: record.registration },
      { key: "registrant", label: "注册人", children: record.registrant },
      { key: "pack", label: "最小销售单元内使用单元数", children: record.package_quantity },
      { key: "publication", label: "标识发布日期", children: record.di_publication_date },
      { key: "version", label: "公开版本", children: record.version + " · " + record.version_date }
    ]} />
    <p><SourceLink url={record.source.url}>{record.source.title}</SourceLink> · {record.source.location}</p>
  </article>);

  return records.nhsa.map(record => <article className="catalog-event catalog-typed-record" key={record.code}>
    <div className="catalog-event-head"><h3>医保耗材编码 <span className="catalog-record-code">{record.code}</span></h3>
      <Tag color="blue">国家医保局 · {record.release_version} 批次</Tag></div>
    <Descriptions size="small" column={{ xs: 1, sm: 2, xl: 3 }} colon={false} items={[
      { key: "name", label: "医保通用名", children: record.insurance_name },
      { key: "namecode", label: "医保通用名编号", children: record.insurance_name_code },
      { key: "classification", label: "医保分类代码", children: record.classification_code },
      { key: "product", label: "单件产品名称", children: record.product_name },
      { key: "model", label: "型号规格", children: record.model + " · " + record.specification },
      { key: "registration", label: "注册备案号", children: record.registration },
      { key: "company", label: "耗材企业", children: record.company },
      { key: "published-di", label: "医保库列示的 UDI-DI", children: record.udi_di },
      { key: "path", label: "医保分类路径", span: "filled", children: record.classification }
    ]} />
    <p><SourceLink url={record.source.url}>{record.source.title}</SourceLink> · {record.source.location}</p>
  </article>);
}

function IdentifierClues({ identifiers, udi }: { identifiers: WebArchiveIdentifier[]; udi: boolean }) {
  const clues = identifiers.filter(id => id.scheme === (udi ? "udi_di" : "nhsa_27"));
  if (!clues.length) return null;
  return <Collapse size="small" ghost items={[{ key: "clues", label: "目录标识与关联出处", children: <>
    <p className="catalog-muted">保留发布目录的原值。官方数据库字段见上方记录。</p>
    <ul className="catalog-evidence-list">{clues.map(id => <li key={id.id}>
      <strong className="catalog-record-code">{id.value}</strong>
      <EvidenceList evidence={id.evidence} />
    </li>)}</ul>
  </> }]} />;
}

function IdentifierArchive({ data, scheme }: { data: WebCatalogArchive; scheme: "udi_di" | "nhsa_27" }) {
  const udi = scheme === "udi_di";
  const authority = udi ? "nmpa" : "nhsa";
  const label = udi ? "国家药监局 UDI 数据库" : "国家医保局医用耗材库";
  const searchLink = udi ? "https://udi.nmpa.gov.cn/" : "https://code.nhsa.gov.cn/toSearch.html?sysflag=1004";
  const related = data.related_identifiers.filter(item =>
    item.authority_records[authority].length > 0 || item.identifiers.some(id => id.scheme === scheme));
  const hasOfficial = data.authority_records[authority].length > 0;
  const missing = <p className="catalog-muted">这个对象暂无已核对入档的{label}记录。</p>;

  return <section className="catalog-panel catalog-dossier">
    <header className="catalog-dossier-head">
      <h2>{udi ? "UDI 档案" : "医保档案"}</h2>
      <SourceLink url={searchLink}>{label}</SourceLink>
    </header>
    {data.model && <p className="catalog-muted">档案对象 {data.object.name} · {[data.model, data.specification].filter(Boolean).join(" · ")}</p>}
    <h3>本对象的官方库记录</h3>
    {hasOfficial ? <RegistryRecords records={data.authority_records} udi={udi} /> : missing}
    <IdentifierClues identifiers={data.identifiers} udi={udi} />
    {related.length > 0 && <>
      <h3>关联品规的官方库记录</h3>
      <p className="catalog-muted">按已发布的组成关系展开。编码保留在实际归属的品规。</p>
      <Collapse size="small" defaultActiveKey={[archiveUrl(related[0])]} items={related.map(relation => ({
        key: archiveUrl(relation),
        label: [relation.name, relation.model, relation.specification].filter(Boolean).join(" · "),
        children: <><p><a href={archiveUrl(relation) + (searchQuery ? "&" : "?") + "tab=" + (udi ? "udi" : "insurance")}>打开关联品规</a></p>
          {relation.authority_records[authority].length > 0 ? <RegistryRecords records={relation.authority_records} udi={udi} /> : missing}
          <EvidenceList evidence={[relation.evidence, ...(relation.supporting_evidence ? [relation.supporting_evidence] : [])]} />
          <IdentifierClues identifiers={relation.identifiers} udi={udi} />
        </>
      }))} />
    </>}
    {data.related_identifiers_limited && <p className="catalog-muted">当前展示前 20 个有关联标识的品规，可沿关联对象查看完整品规目录。</p>}
  </section>;
}

function ManufacturerDossier({ data }: { data: WebCatalogArchive }) {
  const company = data.manufacturer;
  return <section className="catalog-panel catalog-dossier">
    <header className="catalog-dossier-head"><h2>厂家档案</h2></header>
    {company ? <>
      <Descriptions column={{ xs: 1, sm: 2 }} size="small" colon={false} items={[
        { key: "name", label: "关联企业", children: company.name },
        { key: "role", label: "原件角色", children: company.role ?? "未披露" },
        { key: "product", label: "对应目录对象", children: data.object.name },
        { key: "registration", label: "关联注册证号", children: data.object.registration.join(" · ") || "—" }
      ]} />
      <h3>目录关联依据</h3><EvidenceList evidence={company.evidence} />
      <h3>官方网页</h3>
      {!company.links.some(link => link.kind === "company") && <p className="catalog-muted">厂家独立官网尚未核验。</p>}
      <ul className="catalog-evidence-list">{company.links.map(link =>
        <li key={link.url}><SourceLink url={link.url}>{link.title}</SourceLink> <span className="catalog-muted">· {link.location}</span></li>)}</ul>
    </> : <p className="catalog-muted">当前对象暂无可核验的厂家关联。</p>}
  </section>;
}

const hospitalCodeLabels = { nhsa_institution: "医保定点医疗机构代码", social_credit: "统一社会信用代码",
  regional_platform: "地方招采平台机构代码" };

function HospitalDossier({ data }: { data: WebCatalogArchive }) {
  const events = data.events.filter(event => event.level === "hospital");
  return <section className="catalog-panel catalog-dossier">
    <header className="catalog-dossier-head"><h2>医院档案</h2>
      <SourceLink url="https://code.nhsa.gov.cn/">国家医保机构编码入口</SourceLink>
    </header>
    <h3>本轮医院发布记录</h3>
    {events.length ? events.map(event => <EventCard event={event} key={event.event_id} />)
      : <p className="catalog-muted">当前对象暂无可核验的医院执行或成交记录。</p>}
    {data.hospital_clues.length > 0 && <><h3>同型号公开线索</h3>
      {data.hospital_clues.map(hospital => <article key={hospital.source.url} className="catalog-event catalog-typed-record">
        <div className="catalog-event-head"><h3>{hospital.name}</h3><Tag color="gold">型号线索</Tag></div>
        <Descriptions column={{ xs: 1, sm: 2 }} size="small" colon={false} items={[
          { key: "area", label: "医院地区", children: hospital.region },
          { key: "model", label: "公示型号", children: hospital.model },
          { key: "published", label: "公示日期", children: hospital.published_on },
          ...hospital.codes.map(code => ({ key: code.scheme, label: hospitalCodeLabels[code.scheme],
            children: <SourceLink url={code.source.url}>{code.value}</SourceLink> })),
          ...(!hospital.codes.some(code => code.scheme === "nhsa_institution") ? [
            { key: "nhsa", label: "医保定点医疗机构代码", children: "尚未核验" }] : [])
        ]} />
        <p>公告仅支持型号线索，规格、注册证号及 UDI 均无法据此核对，无法确认具体品规采购。</p>
        <p><SourceLink url={hospital.source.url}>{hospital.source.title}</SourceLink> · {hospital.source.location}</p>
        <p><SourceLink url={hospital.official_website}>医院官网</SourceLink></p>
        {hospital.related && <Relations relations={[hospital.related]} />}
      </article>)}
    </>}
  </section>;
}

function ArchiveContent({ data }: { data: WebCatalogArchive }) {
  const { object, scope } = data;
  const legacyComponent = object.kind === "component" ?
    "/catalog/products/component/" + [object.key.namespace, object.key.value].map(encodeURIComponent).join("/") : null;
  const national = object.national_price;
  const verified = national.kind === "verified" ? national.candidates[0] : undefined;
  const tabKeys = ["procurement", "udi", "insurance", "manufacturer", "hospital", "relations"];
  const [activeTab, setActiveTab] = useState(initialArchiveTab && tabKeys.includes(initialArchiveTab) ? initialArchiveTab : "procurement");
  useEffect(() => { document.title = data.object.name + " · 耗材档案"; }, [data.object.name]);
  return <>
    <section className="catalog-archive-hero">
      <div className="catalog-panel catalog-identity">
        <div className="catalog-title-label"><Tag color="blue">{labels[object.kind]}</Tag>
          <span>{object.key.value}</span>{object.match === "related" && <Tag color="gold">关联命中</Tag>}</div>
        <h1>{object.name}</h1>
        <Descriptions column={{ xs: 1, sm: 2, xl: 3 }} size="small" colon={false} items={[
          { key: "enterprise", label: "企业名称", children: object.enterprise ? object.enterprise + `（${object.enterprise_role}）` : "—" },
          { key: "category", label: "分类名称", children: fallback(object.category) },
          { key: "certificate", label: "注册证产品名称", children: fallback(object.certificate_name) },
          { key: "namespace", label: "来源命名空间", children: object.key.namespace },
          { key: "scope", label: "清单来源", children: [scope.source_region, scope.source_version].filter(Boolean).join(" · ") || "未披露" },
          { key: "status", label: "目录状态", children: statusLabels[data.status.kind] },
          ...(data.model || data.specification ? [{ key: "model", label: "型号规格",
            children: [data.model, data.specification].filter(Boolean).join(" · ") }] : [])
        ]} />
      </div>
      <aside className="catalog-quote catalog-panel">
        <h2>国采中选价</h2>
        <PriceCell price={national} showProcurement={() => setActiveTab("procurement")} />
        {verified && <>
          <p>{verified.subject} · {verified.round_id}</p>
          <p><SourceLink url={verified.source.url}>{verified.source.location}</SourceLink></p>
        </>}
      </aside>
    </section>
    <Tabs className="catalog-archive-tabs" activeKey={activeTab} onChange={setActiveTab} items={[
      { key: "procurement", label: "集采档案", children: <section className="catalog-archive-grid">
      <nav className="catalog-panel catalog-outline" aria-label="档案目录">
        <h2>档案目录</h2>
        <Anchor affix={false} items={[
          ...levels.map(([key, title]) => ({ key, title, href: "#catalog-" + key }))
        ]} />
      </nav>
      <div className="catalog-archive-records">
        <p className="catalog-archive-note">按发布主体排列。通知按文件范围展示，同轮次通知需核实具体对象与机构的适用情况。</p>
        {levels.map(([key, name]) => {
          const events = data.events.filter(event => event.level === key);
          const quotes = key === "national" ? national.candidates : [];
          const hasNationalAward = key === "national" && events.some(event => event.event_type === "official_award");
          const additional = hasNationalAward ? events.filter(event => event.event_type !== "official_award") : [];
          const shown = hasNationalAward ? events.filter(event => event.event_type === "official_award") : events;
          return <section className="catalog-panel catalog-level" id={"catalog-" + key} key={key} aria-label={name}>
            <h2>{name}</h2>
            <div>{key === "province" && events.length > 0 && <p className="catalog-muted">同轮次省级执行通知</p>}
              {quotes.map(quote => <NationalEvidence key={quote.price_id} quote={quote} multiple={national.kind === "multiple"} />)}
              {shown.length ? <div className={key === "province" ? "catalog-province-events" : undefined}>
                {shown.map(event => <EventCard event={event} key={event.event_id} />)}
              </div> : !quotes.length && <p className="catalog-muted">暂无可核验记录</p>}
              {additional.length > 0 && <Collapse size="small" ghost items={[{
                key: "more", label: "其他国家采购节点",
                children: additional.map(event => <EventCard event={event} key={event.event_id} />)
              }]} />}
            </div>
          </section>;
        })}
      </div>
    </section> },
      { key: "udi", label: "UDI 档案", children: <IdentifierArchive data={data} scheme="udi_di" /> },
      { key: "insurance", label: "医保档案", children: <IdentifierArchive data={data} scheme="nhsa_27" /> },
      { key: "manufacturer", label: "厂家档案", children: <ManufacturerDossier data={data} /> },
      { key: "hospital", label: "医院档案", children: <HospitalDossier data={data} /> },
      { key: "relations", label: "标识与组成", children: <section className="catalog-panel catalog-identifiers" id="catalog-identifiers">
          <h2>标识与组成</h2>
          <ul className="catalog-evidence-list">
            <SourceRow reference={data.evidence} />
            {data.identity_evidence.map((reference, index) => <SourceRow key={reference.url + index} reference={reference} />)}
          </ul>
          {object.match === "related" && data.related_matches.length > 0 && <>
            <h3>本次查询的关联依据</h3><Relations relations={data.related_matches} />
          </>}
          {data.matched_identifiers.map(identifier => <div key={identifier.value}>
            <strong>关联命中证号 {identifier.value}</strong>
            <ul className="catalog-evidence-list">{identifier.evidence.map((reference, index) =>
              <SourceRow key={reference.url + index} reference={reference} />)}</ul>
          </div>)}
          {data.identifiers.length > 0 && <>
            <h3>核验标识</h3>
            <ul className="catalog-evidence-list">{data.identifiers.map((identifier, index) => <li key={identifier.scheme + index}>
              <strong>{{ nhsa_27: "耗材医保编码", registration_number: "注册证号", udi_di: "UDI-DI",
                platform_component_code: "关联部件代码" }[identifier.scheme] ?? identifier.scheme}</strong>
              {" · "}{identifier.value}{identifier.via_component ? "（经部件关联）" : ""}
              {identifier.certificate && ` · 证照有效期 ${identifier.certificate.valid_from ?? "未披露"} 至 ${identifier.certificate.valid_to ?? "未披露"}`}
              {identifier.packaging && ` · ${identifier.packaging.description} · 包装数量 ${identifier.packaging.quantity ?? "未披露"}`}
              <ul className="catalog-evidence-list">{identifier.evidence.map((reference, i) =>
                <SourceRow key={reference.url + i} reference={reference} />)}</ul>
            </li>)}</ul>
          </>}
          {data.relations.length > 0 && <><h3>已核验目录关系</h3><Relations relations={data.relations} /></>}
          {legacyComponent && <p><a href={legacyComponent}>查看部件完整品规与原记录</a></p>}
        </section> }
    ]} />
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
