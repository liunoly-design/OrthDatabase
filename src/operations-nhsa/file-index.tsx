import { Alert, Button, Card, Checkbox, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Table, Tabs, Tag, Typography, Upload } from "antd";
import type { TableColumnsType } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { FileIndexDetail, FileIndexPage, FileIndexRun, FileIndexSummary } from "../../contracts/policy-analysis-v1.d.ts";
import { policyVersionUrl } from "../policy-display.ts";
import { catalogTheme } from "../web-ant-theme.ts";

const root = document.getElementById("file-index-root")!;
const base = "/ops/file-index";
const api = base + "/data";
const application = root.dataset.applicationOrigin;
const states = { draft: "待转换", failed: "处理失败", ready: "待确认公开", withdrawn: "已作废", pending: "待处理", indexed: "已建立索引" };
const statusColors = { draft: "default", failed: "error", ready: "processing", withdrawn: "default", pending: "warning", indexed: "success" };
const errors: Record<string, string> = {
  invalid_file: "请核对来源、格式及处理授权。",
  already_registered: "同一来源版本的原件已登记，可按文件名搜索并打开。",
  invalid_request: "请核对正文容器或处理参数。",
  run_changed: "处理记录已更新，请重新读取再提交。",
  policy_not_published: "请先在政策采集中核对正文并批准公开。"
};
type Kind = FileIndexSummary["kind"];
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type NhsaReference = { batch: string; record?: number };
type Registration = { title: string; source: string; version_label: string; selector?: string; confirmed?: boolean };

async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(api + path, {
    signal, ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
  });
  const result = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(result?.message ?? errors[result?.error] ?? `请求失败（${response.status}），请重试。`);
  return result;
}

function useFileIndex<T>(path: string | null, revision: number): { data?: T; error?: string } {
  const key = path + "@" + revision;
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>({ key });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request<T>(path, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ key, data });
    }, (error: Error) => {
      if (!controller.signal.aborted) setResult({ key, error: error.message });
    });
    return () => controller.abort();
  }, [key, path]);
  return result.key === key ? result : {};
}

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取原件。"));
    reader.readAsDataURL(file);
  });
}

function RegisterFile({ saved, origin }: { saved: (id: string) => void; origin?: NhsaReference }) {
  const [form] = Form.useForm<Registration>();
  const [file, setFile] = useState<File>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(values: Registration) {
    if (!file || !file.size || file.size > 8 * 1024 * 1024) { setError("请选择有效原件，单件上限为 8 MiB。"); return; }
    if (!values.confirmed) { setError("请确认此文件允许在运营端处理。"); return; }
    setPending(true);
    setError("");
    try {
      const original = { name: file.name, content: await readBase64(file) };
      const data = await request<FileIndexDetail>("/collected", { ...values, original,
        nhsa_batch_id: origin?.batch, nhsa_record_ordinal: origin?.record });
      setFile(undefined);
      form.resetFields();
      saved(data.id);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }
  return <Card title="登记采集文件" className="file-index-register">
    {origin && <Alert type="info" showIcon title="登记该批次的原件"
      description={<><code>{origin.batch}{origin.record && "." + origin.record}</code>
        <p className="nhsa-muted">请上传与此批次一致的原件。登记时会核对 SHA-256。</p></>} />}
    <Form form={form} layout="vertical" disabled={pending} onFinish={submit} className="file-index-form"
      initialValues={origin ? { source: "医保采集批次" } : undefined}>
      <Form.Item label="文件标题" name="title" rules={[{ required: true, whitespace: true }]}><Input maxLength={240} /></Form.Item>
      <Form.Item label="采集来源" name="source" rules={[{ required: true, whitespace: true }]}><Input maxLength={160} /></Form.Item>
      <Form.Item label="原件版本" name="version_label" rules={[{ required: true, whitespace: true }]}><Input maxLength={80} /></Form.Item>
      <div className="file-index-upload">
        <Upload maxCount={1} showUploadList={false} accept=".html,.htm,.pdf,.docx,.txt,.md,.xlsx,.csv"
          beforeUpload={chosen => { setFile(chosen); setError(""); return Upload.LIST_IGNORE; }}>
          <Button>选择原件</Button>
        </Upload>
        <span className="nhsa-muted">{file?.name ?? "HTML、PDF、DOCX、TXT、Markdown、XLSX 或 CSV · 8 MiB"}</span>
      </div>
      {/\.html?$/i.test(file?.name ?? "") && <Form.Item label="HTML 正文容器" name="selector" extra="留空时从 article 或 main 定位。">
        <Input placeholder="例如 #body" maxLength={120} />
      </Form.Item>}
      <div className="file-index-form-actions">
        <Form.Item name="confirmed" valuePropName="checked">
          <Checkbox>确认此原件允许处理，范围为内部使用</Checkbox>
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={pending}>登记原件</Button>
      </div>
    </Form>
    {error && <Alert type="error" showIcon title={error} />}
  </Card>;
}

function SegmentDirectory({ run }: { run: NonNullable<FileIndexDetail["run"]> }) {
  const [search, setSearch] = useState("");
  const [section, setSection] = useState("");
  const [page, setPage] = useState(1);
  const size = 10;
  const matches = run.segments.filter(part => (!section || part.section_title === section) &&
    [part.section_title, part.body, part.source_position].some(value => value.toLowerCase().includes(search.trim().toLowerCase())));
  const sections = [...new Set(run.segments.filter(part => part.heading).map(part => part.section_title))];
  return <div className="file-index-segments">
    <div className="file-index-segment-toolbar">
      <h3>分段目录与索引条目</h3>
      <Input.Search aria-label="搜索本次分段" allowClear placeholder="搜正文、章节或原件位置"
        onSearch={value => { setSearch(value); setPage(1); }} />
      {!!sections.length && <Select aria-label="选择章节" placeholder="全部章节" allowClear options={sections.map(value => ({ value, label: value }))}
        onChange={value => { setSection(value ?? ""); setPage(1); }} />}
    </div>
    {matches.length ? <ol className="file-index-parts">{matches.slice((page - 1) * size, page * size).map(part =>
      <li key={part.paragraph_id}>
        <strong>{part.paragraph_id} · {part.section_title}{part.heading ? " · 标题" : ""}</strong>
        <p className="nhsa-muted">{part.source_position}</p>
        {!part.heading && <p>{part.body}</p>}
      </li>)}</ol> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的分段" />}
    {matches.length > size && <Pagination responsive align="end" showSizeChanger={false} current={page}
      pageSize={size} total={matches.length} onChange={setPage} />}
  </div>;
}

function WorkFile({ data, selectRun, changed, close }: {
  data: FileIndexDetail; selectRun: (id?: string) => void; changed: () => void; close: () => void
}) {
  const [selector, setSelector] = useState(data.selector);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [extraRuns, setExtraRuns] = useState<FileIndexRun[]>([]);
  const [older, setOlder] = useState(data.next_run_cursor);
  const [historyPending, setHistoryPending] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const canProcess = data.kind === "collected" || data.scope === "public";
  const wasIndexed = !!data.latest_run;
  const publicPath = data.policy_id && data.scope === "public" && application
    ? new URL(policyVersionUrl({ policy_id: data.policy_id, id: data.id }), application).href : null;
  useEffect(() => setSelector(data.selector), [data.selector]);

  async function loadOlder() {
    if (!older || historyPending) return;
    setHistoryPending(true);
    setHistoryError("");
    try {
      const next = await request<FileIndexDetail>("/" + data.kind + "/" + data.id + "?runs_before=" + older);
      setExtraRuns([...extraRuns, ...next.runs]);
      setOlder(next.next_run_cursor);
    } catch (failure) {
      setHistoryError((failure as Error).message);
    } finally {
      setHistoryPending(false);
    }
  }
  const runs = data.runs.concat(extraRuns);
  if (data.run && !runs.some(run => run.id === data.run!.id)) runs.push(data.run);

  async function run() {
    setPending(true);
    setError("");
    try {
      const body = data.kind === "collected" ? { selector, expected_run: data.latest_run } : {};
      await request("/" + data.kind + "/" + data.id + "/run", body);
      changed();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  const fields = [
    { key: "original", label: "原件", children: <a href={data.original_path} download>{data.original_name}</a> },
    { key: "hash", label: "原件 SHA-256", children: <code>{data.original_sha256}</code> },
    { key: "source", label: "来源", children: data.source },
    { key: "version", label: "原件版本", children: data.version_label },
    { key: "converter", label: "转换版本", children: data.converter ?? "待转换" },
    { key: "attempt", label: "政策转换轮次", children: data.conversion_attempt },
    { key: "active", label: "最近成功索引", children: data.active_run ? "#" + data.active_run : "暂无" },
    { key: "approval", label: "处理授权", children: data.approved_by && data.approved_at
      ? data.approved_by + " · " + new Date(data.approved_at).toLocaleString("zh-CN") : null }
  ].filter(item => item.children !== null);
  return <Card className="file-index-detail" title={<div className="file-index-item-title">
    <h2>{data.title}</h2><Tag color={statusColors[data.state]}>{states[data.state]}</Tag>
    <Tag color={data.scope === "public" ? "blue" : undefined}>{data.scope === "public" ? "政策已公开" : "内部使用"}</Tag>
  </div>} extra={<Button onClick={close}>返回文件队列</Button>}>
    <Descriptions size="small" column={{ xs: 1, md: 2 }} items={fields} />
    <div className="file-index-actions">
      {data.origin_path && <Button href={data.origin_path}>回查采集档案</Button>}
      {data.review_path && <Button href={data.review_path}>查看政策采集与转换</Button>}
      {data.source_url && <Button href={data.source_url} target="_blank" rel="noopener noreferrer">官网原件 ↗</Button>}
      {publicPath && <Button href={publicPath} target="_blank" rel="noopener noreferrer">查看公开正文 ↗</Button>}
    </div>
    {data.conversion_error && <Alert showIcon type="warning" title={data.conversion_error} />}
    {canProcess && <div className="file-index-actions">
      {data.kind === "collected" && /\.html?(?:\.raw)?$/i.test(data.original_name) &&
        <label>HTML 正文容器 <Input value={selector} disabled={pending} maxLength={120}
          onChange={event => setSelector(event.target.value)} placeholder="例如 #body" /></label>}
      <Button type="primary" onClick={() => void run()} loading={pending}>{wasIndexed ? "重跑处理" : "开始处理"}</Button>
    </div>}
    {error && <Alert showIcon type="error" title={error} action={<Button onClick={changed}>重新读取</Button>} />}
    {!!data.runs.length && <div className="file-index-runs">
      <label htmlFor="file-index-run">处理记录</label>
      <Select id="file-index-run" value={data.run?.id} disabled={pending}
        options={runs.map(run => ({ value: run.id, label: "#" + run.id + " · " + (run.error ? "失败" : "成功") + " · " + run.algorithm }))}
        onChange={id => selectRun(id === data.latest_run ? undefined : id)} />
      {older && <Button size="small" loading={historyPending} onClick={() => void loadOlder()}>加载更早的处理记录</Button>}
      {historyError && <Alert type="error" showIcon title={historyError} />}
      {data.run && <p className="nhsa-muted">{data.run.processed_by} · {new Date(data.run.processed_at).toLocaleString("zh-CN")}
        {data.run.selector && " · " + data.run.selector}{data.run.converter && " · " + data.run.converter}</p>}
    </div>}
    {data.run?.error && <Alert showIcon type="warning" title={data.run.error} />}
    {!!data.run?.segments.length && <SegmentDirectory key={data.run.id} run={data.run} />}
  </Card>;
}

function IndexWorkbench() {
  const url = new URLSearchParams(location.search);
  const [origin, setOrigin] = useState<NhsaReference | undefined>(() => {
    const batch = url.get("nhsa_batch") ?? "";
    const record = url.get("nhsa_record")?.split(".");
    if (!uuid.test(batch)) return undefined;
    return { batch, record: record?.[0] === batch && /^\d{1,7}$/.test(record[1]) ? Number(record[1]) : undefined };
  });
  const [kind, setKind] = useState<Kind>(url.get("kind") === "collected" ? "collected" : "policy");
  const [id, setId] = useState<string | null>(url.get("file"));
  const [run, setRun] = useState<string | null>(url.get("run"));
  const [before, setBefore] = useState<(string | null)[]>([null]);
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [create, setCreate] = useState(!!origin);
  const cursor = before.at(-1);
  const queryParams = new URLSearchParams({ q: query, ...(cursor ? { before: cursor } : {}) });
  const list = useFileIndex<FileIndexPage>("/" + kind + "?" + queryParams, revision);
  const fileParams = run ? "?" + new URLSearchParams({ run }) : "";
  const detail = useFileIndex<FileIndexDetail>(id ? "/" + kind + "/" + encodeURIComponent(id) + fileParams : null, revision);
  function select(nextKind: Kind, nextId?: string, nextRun?: string) {
    setKind(nextKind);
    setId(nextId ?? null);
    setRun(nextRun ?? null);
    const params = new URLSearchParams({ kind: nextKind });
    if (nextId) params.set("file", nextId);
    if (nextRun) params.set("run", nextRun);
    history.replaceState(null, "", base + "?" + params);
  }
  function changed() {
    select(kind, id ?? undefined);
    setRevision(value => value + 1);
  }
  const columns: TableColumnsType<FileIndexSummary> = [
    { title: "文件标题", key: "title", width: 320, render: (_, item) => <Button type="link" onClick={() => select(kind, item.id)}>{item.title}</Button> },
    { title: "来源", dataIndex: "source", width: 136 },
    { title: "原件版本", dataIndex: "version_label", width: 150 },
    { title: "处理状态", dataIndex: "state", width: 130, render: (state: FileIndexSummary["state"]) => <Tag color={statusColors[state]}>{states[state]}</Tag> },
    { title: "范围", dataIndex: "scope", width: 120, render: scope => scope === "public" ? "政策已公开" : "内部使用" },
    { title: "索引版本", dataIndex: "index_version", width: 220, render: value => value ?? "—" }
  ];
  return <>
    <header className="nhsa-header">
      <a className="nhsa-brand" href="/ops"><img src="/ops/nhsa/assets/english-short-light.svg" width="84" height="38" alt="Jie Lab" /></a>
      <span>采集治理</span>
      <nav aria-label="治理导航">
        <a href="/ops">价格复核</a><a href="/ops/nhsa">医保采集</a><a href="/ops/udi">药监 UDI</a>
        <a href="/ops/policies">政策采集</a><a href={base} aria-current="page">LLM 文件处理</a>
        <a href="/ops/materials">产品资料</a>
      </nav>
    </header>
    <main className="nhsa-main file-index-workbench">
      <header className="nhsa-heading"><Typography.Title level={1}>LLM 文件处理</Typography.Title>
        <Button type={create ? "default" : "primary"} onClick={() => setCreate(!create)}>{create ? "收起登记" : "登记采集文件"}</Button>
      </header>
      {create && <RegisterFile origin={origin} saved={nextId => { setCreate(false); setOrigin(undefined); setBefore([null]); select("collected", nextId); setRevision(value => value + 1); }} />}
      {id && (detail.data ? <WorkFile key={id + "@" + detail.data.latest_run} data={detail.data} close={() => select(kind)}
        selectRun={nextRun => select(kind, id, nextRun)} changed={changed} />
        : detail.error ? <Alert type="error" showIcon title={detail.error}
          action={<Button onClick={changed}>重试</Button>} />
        : <p role="status"><Spin size="small" /> 正在加载档案…</p>)}
      <Card className="file-index-list" title="文件队列">
        <Tabs activeKey={kind} items={[{ key: "policy", label: "政策版本" }, { key: "collected", label: "采集文件" }]}
          onChange={next => { select(next as Kind); setBefore([null]); }} />
        <Input.Search aria-label="筛选文件队列" placeholder="搜文件标题、来源或版本" maxLength={200} allowClear
          onSearch={value => { setQuery(value); setBefore([null]); }} />
        {list.error ? <Alert showIcon type="error" title={list.error} action={<Button onClick={changed}>重试</Button>} /> :
          <Table rowKey="id" pagination={false} size="small" dataSource={list.data?.items ?? []} columns={columns}
            loading={!list.data} scroll={{ x: 1080 }} locale={{ emptyText: "没有匹配文件" }} />}
        <div className="file-index-actions">
          <Button disabled={before.length === 1} onClick={() => setBefore(before.slice(0, -1))}>上一页</Button>
          <Button disabled={!list.data?.next_cursor} onClick={() => setBefore([...before, list.data!.next_cursor])}>下一页</Button>
        </div>
      </Card>
    </main>
  </>;
}

createRoot(root).render(<ConfigProvider theme={catalogTheme} locale={locale} button={{ autoInsertSpace: false }}><IndexWorkbench /></ConfigProvider>);
