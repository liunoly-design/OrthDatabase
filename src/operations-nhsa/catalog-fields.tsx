import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert, Button, Card, ConfigProvider, Descriptions, Empty, Form, Input, Select, Space, Spin, Table, Tag, Typography
} from "antd";
import type { DescriptionsProps, TableColumnsType } from "antd";
import locale from "antd/locale/zh_CN";
import type { WebInsuranceClassification } from "../../contracts/catalog-web-v1.d.ts";
import type { ClassificationMatch, ProductPage, SpecificationDetail, SummaryPage } from "../catalog-field-governance.ts";
import type { NhsaBatch } from "../nhsa-intake.ts";

const root = document.getElementById("catalog-fields-root")!;
const master = root.dataset.page === "master";
const base = master ? "/ops/master" : "/ops/options";
const api = base + "/data";
const origin = root.dataset.applicationOrigin;
const initial = new URLSearchParams(location.search);
const titles = { master: "医保通用分类主数据", options: "品规选项治理" };
const show = (value: string | number | null) => value === null || value === "" ? "—" : value;
const exact = (value: string | null) => <code className="field-value">{show(value)}</code>;

type Result<T> = { path: string; revision: number; data?: T; error?: string };
type Product = ProductPage["items"][number];
type Summary = SummaryPage["items"][number];
type Notice = { type: "error" | "success"; text: string };
type Items = NonNullable<DescriptionsProps["items"]>;

async function request<T>(url: string, signal?: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(url, { signal, ...(body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  } : {}) });
  const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error ?? `请求失败（${response.status}），请重试`);
  return data;
}

function useData<T>(path: string | null, revision: number): Result<T> | undefined {
  const [state, setState] = useState<Result<T>>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request<T>(path, controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ path, revision, data });
    }, (error: Error) => {
      if (!controller.signal.aborted) setState({ path, revision, error: error.message });
    });
    return () => controller.abort();
  }, [path, revision]);
  return state?.path === path && state.revision === revision ? state : undefined;
}

function ReadState({ error, retry }: { error?: string; retry: () => void }) {
  return error ? <Alert type="error" showIcon title={error} action={<Button onClick={retry}>重试</Button>} />
    : <div className="nhsa-wait" role="status"><Spin />正在读取数据…</div>;
}

function Fields({ items }: { items: Items }) {
  return <Descriptions bordered size="small" column={{ xs: 1, sm: 2, lg: 2 }} items={items} />;
}

function Filter({ name, label, initialValue, submit }: { name: string; label: string; initialValue: string; submit: (text: string) => void }) {
  return <Form name={name} className="field-filter" layout="vertical" initialValues={{ query: initialValue }}
    onFinish={({ query }: { query?: string }) => submit(query?.trim() ?? "")}>
    <Form.Item name="query" label={label}><Input maxLength={200} allowClear /></Form.Item>
    <Button htmlType="submit" type="primary">查询</Button>
  </Form>;
}

function Pages({ cursors, next, update }: { cursors: string[]; next?: string | null; update: (items: string[]) => void }) {
  if (cursors.length === 1 && !next) return null;
  return <Space wrap className="field-actions" aria-label="查询分页">
    <Button disabled={cursors.length === 1} onClick={() => update(cursors.slice(0, -1))}>上一页</Button>
    <span>第 {cursors.length} 页</span>
    <Button disabled={!next} onClick={() => { if (next) update([...cursors, next]); }}>下一页</Button>
  </Space>;
}

function ProductList({ selected, select, refresh, version }: {
  selected: string; select: (id: string) => void; refresh: () => void; version: number;
}) {
  const firstQuery = initial.get("product") ?? "";
  const [query, setQuery] = useState(firstQuery);
  const [cursors, setCursors] = useState([""]);
  const result = useData<ProductPage>(api + "/products?" + new URLSearchParams({ q: query, after: cursors.at(-1)! }), version);
  const columns: TableColumnsType<Product> = [
    { title: "系统唯一 ID", dataIndex: "id", width: 265, render: (id: string) => <code>{id}</code> },
    { title: "品规名称", dataIndex: "name", width: 220 },
    { title: "型号", dataIndex: "model", width: 100, render: show },
    { title: "规格原值", dataIndex: "raw", width: 125, render: exact },
    { title: "处理", width: 108, render: (_, row) =>
      <Button size="small" aria-pressed={selected === row.id} onClick={() => select(row.id)}>
        {selected === row.id ? "当前品规" : "选择品规"}
      </Button> }
  ];
  return <Card size="small" title={<h2>{master ? "已发布品规" : "品规列表"}</h2>}>
    <Filter name="product-filter" label="品规名称、型号或系统 ID" initialValue={firstQuery}
      submit={text => { setQuery(text); setCursors([""]); }} />
    {result?.data ? <>
      <Table aria-label="已发布品规" rowKey="id" size="small" columns={columns} dataSource={result.data.items}
        scroll={{ x: 818 }} pagination={false} locale={{ emptyText: <Empty description="暂无匹配的已发布品规" /> }} />
      <Pages cursors={cursors} next={result.data.next} update={setCursors} />
    </> : <ReadState error={result?.error} retry={refresh} />}
  </Card>;
}

function batchLabel(batch: NhsaBatch) {
  const checksum = !batch.expectedMd5 ? "公告 MD5 待核" : batch.expectedMd5 !== batch.md5 ? "公告 MD5 不一致" : "公告 MD5 一致";
  const stage = { preview: "待留档", confirmed: "已留档", failed: "预检失败" }[batch.status];
  return `${batch.version} · ${batch.title} · ${stage} · ${checksum}`;
}

const summaryStates = {
  verified: ["success", "汇总已核"],
  pending: ["warning", "候选待核"],
  failed: ["error", "行校验失败"]
} as const;

function SummaryList({ selected, select, version, refresh }: {
  selected: string; select: (id: string) => void; version: number; refresh: () => void;
}) {
  const [batchValue, setBatch] = useState(initial.get("batch") ?? selected.split(".")[0] ?? "");
  const firstQuery = initial.get("summary") ?? "";
  const [query, setQuery] = useState(firstQuery);
  const [cursors, setCursors] = useState([""]);
  const batches = useData<NhsaBatch[]>("/ops/nhsa/data/batches?kind=summary", version);
  const available = batches?.data ?? [];
  const batch = available.find(item => item.id === batchValue) ?? available[0];
  const result = useData<SummaryPage>(batch ? api + "/summaries?" +
    new URLSearchParams({ batch: batch.id, q: query, after: cursors.at(-1)! }) : null, version);
  const columns: TableColumnsType<Summary> = [
    { title: "分类路径", dataIndex: "path", width: 300, render: show },
    { title: "三级分类编码", dataIndex: "category_code", width: 120, render: exact },
    { title: "医保通用名", dataIndex: "generic_name", width: 174, render: show },
    { title: "通用名编号", dataIndex: "generic_code", width: 110, render: exact },
    { title: "20 位汇总编码", dataIndex: "aggregate_code", width: 175, render: exact },
    { title: "核验状态", width: 125, render: (_, row) => <Tag color={summaryStates[row.status][0]}>{summaryStates[row.status][1]}</Tag> },
    { title: "匹配", width: 108, render: (_, row) => <Button aria-pressed={selected === row.id} size="small"
      onClick={() => select(row.id)}>{selected === row.id ? "当前候选" : "选择候选"}</Button> }
  ];
  return <Card size="small" title={<h2>国家医保局目录 · 20 位汇总</h2>}
    extra={<a href="/ops/nhsa#view=intake&kind=summary">登记医保原件</a>}>
    {!batches?.data ? <ReadState error={batches?.error} retry={refresh} /> : !batch ?
      <Empty description="暂无登记的医保 20 位目录批次" /> : <>
        <div className="field-batch">
          <label htmlFor="classification-batch">目录来源版本</label>
          <Select id="classification-batch" aria-label="目录来源版本" value={batch.id} onChange={value => {
            setBatch(value); setCursors([""]); select("");
          }} options={available.map(item => ({ value: item.id, label: batchLabel(item) }))} />
        </div>
        {batch.expectedMd5 !== batch.md5 && <Alert showIcon type="warning"
          title={batch.expectedMd5 ? "公告 MD5 与实收文件不一致，汇总候选待核" : "缺少公告 MD5，汇总候选待核"}
          action={<a href={`/ops/nhsa/data/batches/${batch.id}/original`}>下载留档原件</a>} />}
        {batch.error && <Alert showIcon type="error" title={batch.error} />}
        <Filter name="classification-filter" label="分类名称或 20 位汇总编码" initialValue={firstQuery} submit={text => {
          setQuery(text); setCursors([""]);
        }} />
        {result?.data ? <>
          <Table aria-label="医保通用分类" rowKey="id" size="small" columns={columns} dataSource={result.data.items}
            pagination={false} scroll={{ x: 1135 }} locale={{ emptyText: <Empty description="暂无匹配分类" /> }} />
          <Pages cursors={cursors} next={result.data.next} update={setCursors} />
        </> : <ReadState error={result?.error} retry={refresh} />}
      </>}
  </Card>;
}

function customerUrl(product: Product, tab?: string) {
  if (!origin) return undefined;
  const url = new URL("/catalog/archive/product_spec/" + [product.namespace, product.value].map(encodeURIComponent).join("/"), origin);
  if (tab) url.searchParams.set("tab", tab);
  return url.href;
}

function FieldsAction({ url, body, disabled, label, success, refresh, children }: {
  url: string; body: object; disabled: boolean; label: string; success: string; refresh: (notice: Notice) => void; children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  async function publish() {
    if (busy || disabled) return;
    setBusy(true);
    try {
      await request(url, undefined, body);
    } catch (error) {
      refresh({ type: "error", text: (error as Error).message });
      return;
    } finally {
      setBusy(false);
    }
    refresh({ type: "success", text: success });
  }
  return <Space wrap className="field-actions">
    <Button type="primary" disabled={disabled} loading={busy} onClick={() => void publish()}>{label}</Button>
    {children}
  </Space>;
}

function Specification({ detail, refresh }: { detail: SpecificationDetail; refresh: (notice: Notice) => void }) {
  const states = {
    pending: ["warning", "待确认"], published: ["success", "已发布"],
    unchanged: ["blue", "符合当前规则"], blocked: ["default", "缺少可治理原值"]
  } as const;
  const fields = [
    { label: "产品", children: detail.name },
    { label: "系统唯一 ID", children: exact(detail.id) },
    { label: "原始规格", children: exact(detail.raw) },
    { label: "规格治理值", children: exact(detail.candidate) },
    { label: "拟展示位置", children: detail.placement },
    { label: "客户当前显示", children: exact(detail.current) },
    { label: "规则版本", children: exact(detail.rule.version) },
    { label: "处理规则", children: detail.rule.label },
    { label: "原件位置", children: <a href={detail.evidence.url} target="_blank" rel="noreferrer">
      {detail.evidence.sheet_name} · N{detail.evidence.row_number}</a> },
    { label: "来源版本", children: show(detail.sourceVersion) }
  ];
  const url = api + "/specifications/" + detail.id;
  const customer = customerUrl(detail);
  return <Card size="small" title={<h2>字段对照 · 产品规格</h2>}
    extra={<Tag color={states[detail.state][0]}>{states[detail.state][1]}</Tag>}>
    <Fields items={fields.map(field => ({ ...field, key: field.label }))} />
    {detail.state === "blocked" && <Alert className="field-actions" showIcon type="warning"
      title="原格缺失或含不可转换内容，保留客户当前显示" />}
    {detail.published && <div className="field-actions nhsa-muted">
      {detail.published.publishedBy} · {new Date(detail.published.publishedAt).toLocaleString("zh-CN")} 发布
    </div>}
    <FieldsAction url={url + "/publish"} body={{ revision: detail.revision }} disabled={detail.state !== "pending"}
      label="确认并发布" success="规格已发布" refresh={refresh}>
      <Button href={url + "/original"}>下载原始字段</Button>
      <Button href={url + "/governed"}>下载治理后字段</Button>
      {customer && <Button href={customer} target="_blank" rel="noreferrer">查看客户当前显示</Button>}
    </FieldsAction>
  </Card>;
}

function ClassificationFields({ entry }: { entry: WebInsuranceClassification }) {
  const fields = [
    { label: "20 位汇总编码", children: exact(entry.aggregate_code) },
    { label: "三级分类编码", children: exact(entry.category_code) },
    { label: "分类路径", children: show(entry.path) },
    { label: "医保通用名", children: show(entry.generic_name) },
    { label: "通用名编号", children: exact(entry.generic_code) },
    { label: "目录版本", children: <a href={entry.source.url} target="_blank" rel="noreferrer">{entry.version} · {entry.source.title}</a> }
  ];
  return <Fields items={fields.map(field => ({ ...field, key: field.label }))} />;
}

function Match({ detail, refresh, clear }: { detail: ClassificationMatch; refresh: (notice: Notice) => void; clear: () => void }) {
  const registry = detail.registry;
  const candidate = detail.selected ?? registry;
  const source = detail.selected?.id ?? "registry";
  const blockReason = detail.selected ? detail.selected.blockReason : detail.registryBlockReason;
  const current = detail.published;
  const publishedSource = detail.selected ? source : registry ? `registry:${registry.version}:${detail.registryCode}` : "";
  const customer = customerUrl(detail, "insurance");
  return <Card size="small" title={<h2>品规匹配</h2>} extra={<Tag color={current ? "success" : "warning"}>{current ? "已发布分类" : "待确认"}</Tag>}>
    <Fields items={[
      { key: "product", label: "品规", children: detail.name },
      { key: "id", label: "系统唯一 ID", children: exact(detail.id) },
      { key: "scope", label: "关联粒度", children: "已发布品规 → 20 位医保分类汇总" },
      { key: "entry", label: "拟展示位置", children: "耗材筛选 · 产品分类；基本信息及医保档案" },
      { key: "registry", label: "独立已核现行码", children: exact(detail.registryCode) },
      { key: "published", label: "客户当前发布分类", children: current ? `${current.value.path} · ${current.value.version}` : "暂无新确认分类" }
    ]} />
    <h3>{detail.selected ? "所选 PDF 候选" : "国家医保库逐品规来源"}</h3>
    {candidate ? <ClassificationFields entry={candidate} /> :
      <Empty description="此品规暂无可核分类证据" />}
    {detail.selected && <Space wrap className="field-actions">
      <a href={"/ops/nhsa#" + new URLSearchParams({ view: "record", kind: "summary", id: detail.selected.id })}>
        查看原始记录 · PDF 第 {show(detail.selected.location.page ?? null)} 页
      </a>
      <Button onClick={clear}>使用逐品规来源</Button>
    </Space>}
    {blockReason && <Alert showIcon type="warning" className="field-actions" title={blockReason}
      description={detail.selected?.issues.join("；") || undefined} />}
    <FieldsAction url={api + "/matches/" + detail.id + "/publish"} body={{ revision: detail.revision, source }}
      disabled={!candidate || !!blockReason || current?.sourceKey === publishedSource}
      label="确认分类关系" success="分类关系已发布" refresh={refresh}>
      {customer && <Button href={customer} target="_blank" rel="noreferrer">查看客户医保档案</Button>}
    </FieldsAction>
  </Card>;
}

function App() {
  const [id, setId] = useState(initial.get("id") ?? "");
  const [selected, setSelected] = useState(master ? initial.get("source") ?? "" : "");
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<Notice>();
  const detailBox = useRef<HTMLElement>(null);
  const path = id ? api + (master ? "/matches/" : "/specifications/") + encodeURIComponent(id) +
    (selected ? "?" + new URLSearchParams({ source: selected }) : "") : null;
  const detail = useData<ClassificationMatch | SpecificationDetail>(path, version);
  function refresh(next?: Notice) {
    setNotice(next);
    setVersion(value => value + 1);
  }
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (id) params.set("id", id);
    else params.delete("id");
    if (selected) params.set("source", selected);
    else params.delete("source");
    history.replaceState(null, "", params.size ? base + "?" + params : base);
  }, [id, selected]);
  const chooseProduct = (value: string) => {
    setId(value);
    setNotice(undefined);
    detailBox.current?.focus({ preventScroll: true });
    detailBox.current?.scrollIntoView({ block: "nearest" });
  };
  const chooseSummary = (value: string) => { setSelected(value); setNotice(undefined); };
  const title = master ? titles.master : titles.options;
  return <ConfigProvider locale={locale} button={{ autoInsertSpace: false }} theme={{ token: {
    colorPrimary: "#1765c5", borderRadius: 9, colorText: "#182537", colorBorder: "#d6e0ec",
    fontFamily: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
  }, components: { Table: { headerBg: "#eaf0f6" } } }}>
    <header className="nhsa-header">
      <a href="/ops/nhsa" className="nhsa-brand"><img src="/ops/nhsa/assets/english-short-light.svg" width="84" height="38" alt="Jie Lab" /></a>
      <span>采集治理</span>
      <nav aria-label="运营导航">
        <a href="/ops/nhsa">医保采集数据</a><a href="/ops/udi">药监 UDI</a><a href="/ops/associations">编码关联审核</a>
        <a href="/ops/master" aria-current={master ? "page" : undefined}>分类主数据</a>
        <a href="/ops/options" aria-current={master ? undefined : "page"}>品规选项</a>
        <a href="/ops/materials">产品资料</a>
      </nav>
    </header>
    <main className="nhsa-main field-main">
      <div className="nhsa-heading"><Typography.Title level={1}>{title}</Typography.Title></div>
      {master && <SummaryList selected={selected} select={chooseSummary} version={version} refresh={() => refresh()} />}
      <ProductList selected={id} select={chooseProduct} version={version} refresh={() => refresh()} />
      <section ref={detailBox} tabIndex={-1} aria-label={master ? "分类匹配详情" : "规格治理详情"}>
        {notice && <Alert className="field-notice" showIcon type={notice.type} title={notice.text} />}
        {!id ? <Card size="small"><Empty description="选择一条已发布品规查看详情" /></Card> :
          detail?.data ? ("rule" in detail.data ? <Specification key={id} detail={detail.data} refresh={refresh} /> :
            <Match key={id + selected} detail={detail.data} refresh={refresh} clear={() => chooseSummary("")} />) :
          <Card size="small"><ReadState error={detail?.error} retry={() => refresh()} /></Card>}
      </section>
    </main>
  </ConfigProvider>;
}

createRoot(root).render(<App />);
