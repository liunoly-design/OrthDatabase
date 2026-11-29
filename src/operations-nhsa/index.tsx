import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert, Breadcrumb, Button, Card, ConfigProvider, Descriptions, Empty, Form, Input,
  Pagination, Select, Space, Spin, Statistic, Table, Tag, Typography, Upload
} from "antd";
import type { TableColumnsType } from "antd";
import locale from "antd/locale/zh_CN";
import type { NhsaBatch, NhsaFacet, NhsaListRow, NhsaRecord, NhsaRecordPage } from "../nhsa-intake.ts";
import type { NhsaKind } from "../nhsa-mapping.ts";
import type { UploadFile } from "antd";

const api = "/ops/nhsa/data";
const mount = document.getElementById("nhsa-root")!;
const labels = {
  summary: {
    tab: "医保 · 20 位目录", title: "国家医保耗材查询", category: "一级分类", code: "耗材代码",
    intro: "查询国家医保发布批次的 20 位汇总记录，医保分类与规格特征沿用原始汇总粒度。"
  },
  history: {
    tab: "医保 · 27 位历史品规", title: "医保历史品规查询", category: "二级分类", code: "历史医保码",
    intro: "查询湖北供应清单中的历史医保编码。医保现行规格需按现行库逐条确认。"
  }
} as const;
const statuses = {
  preview: ["blue", "待确认留档"], confirmed: ["success", "已留档"], failed: ["error", "预检失败"],
  unlinked: ["blue", "历史来源 · 待关联"], file_pending: ["warning", "待核验"], classification: ["blue", "汇总 · 待审核"]
} as const;
const tagFor = (status: keyof typeof statuses) =>
  <Tag color={statuses[status][0]}>{statuses[status][1]}</Tag>;
const displayed = (value: string | null) => value || "—";
const n = (value: number) => value.toLocaleString("zh-CN");
const anchor = (view: string, kind: NhsaKind, args?: Record<string, string>) =>
  "#" + new URLSearchParams({ view, kind, ...args }).toString();

function useHash() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return new URLSearchParams(hash.slice(1));
}

async function apiRequest<T>(path: string, signal?: AbortSignal, data?: object): Promise<T> {
  const response = await fetch(api + path, {
    signal,
    ...(data ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {})
  });
  if (!response.ok) {
    if (response.status === 401) throw new Error("请使用运营账号登录。");
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error && /[\p{Script=Han}]/u.test(detail.error) ? detail.error : "治理服务请求失败，请重试。");
  }
  return response.json();
}

function useData<T>(path: string | null, revision = 0) {
  type State = { path: string; revision: number; data?: T; error?: string };
  const [state, setState] = useState<State>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    apiRequest<T>(path, controller.signal)
      .then((data) => setState({ path, revision, data }))
      .catch((error: Error) => {
        if (!controller.signal.aborted) setState({ path, revision, error: error.message });
      });
    return () => controller.abort();
  }, [path, revision]);
  return state?.path === path && state.revision === revision ? state : undefined;
}

function Result<T>({ result, loading, retry, children }: {
  result?: { data?: T; error?: string }; loading: string; retry: () => void; children: (data: T) => ReactNode;
}) {
  if (result?.error) return <Alert type="error" showIcon title={result.error} action={<Button onClick={retry}>重试</Button>} />;
  if (result?.data === undefined) return <div className="nhsa-wait" role="status"><Spin /> {loading}</div>;
  return children(result.data);
}

function Heading({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return <div className="nhsa-heading">
    <div><Typography.Title level={1}>{title}</Typography.Title>{description && <div className="nhsa-muted">{description}</div>}</div>
    {actions && <Space wrap>{actions}</Space>}
  </div>;
}

function TypeTabs({ kind, view }: { kind: NhsaKind; view: string }) {
  return <nav className="nhsa-types" aria-label="查询数据类型">
    {(Object.keys(labels) as NhsaKind[]).map((type) => <a href={anchor(view, type)} aria-current={kind === type ? "page" : undefined}
      key={type}>{labels[type].tab}</a>)}
    <a href="/ops/udi">药监 · UDI</a>
    <a href="/ops/master">分类主数据</a><a href="/ops/options">品规选项</a>
  <a href="/ops/materials">产品资料</a><a href="/ops/policies">政策采集</a><a href="/ops/file-index">LLM 文件处理</a></nav>;
}

function Crumb({ kind, title, back }: { kind: NhsaKind; title: string; back?: string }) {
  return <Breadcrumb items={[{ title: <a href={back ?? anchor("intake", kind)}>返回</a> }, { title }]} />;
}

function fileStatus(batch: NhsaBatch) {
  if (!batch.expectedMd5) return batch.kind === "summary"
    ? <Tag color="warning">公告 MD5 待核</Tag> : <Tag color="blue">已记录 SHA-256</Tag>;
  return batch.md5 === batch.expectedMd5 ? <Tag color="success">公告 MD5 一致</Tag> : <Tag color="warning">公告 MD5 不一致</Tag>;
}

const needsChecksumReview = (batch: NhsaBatch) => batch.kind === "summary" && batch.expectedMd5 !== batch.md5;

function md5Notice(batch: NhsaBatch) {
  if (batch.expectedMd5 && batch.expectedMd5 !== batch.md5) {
    return <Alert type="warning" showIcon title="公告 MD5 与实收文件不一致。原件已保留，相关候选待核。" />;
  }
  if (batch.kind === "summary" && !batch.expectedMd5) {
    return <Alert type="warning" showIcon title="未登记公告 MD5。原件已保留，相关候选待核。" />;
  }
  return null;
}

function BatchLinks({ batch, inspect = false, page, record }: {
  batch: NhsaBatch; inspect?: boolean; page?: number; record?: string
}) {
  const original = new URL(batch.originalUrl);
  if (page) original.hash = "page=" + page;
  return <Space wrap>
    {inspect && <Button href={anchor("batch", batch.kind, { id: batch.id })}>查看批次</Button>}
    <Button href={api + "/batches/" + batch.id + "/original"}>下载留档原件</Button>
    <Button href={original.href} target="_blank" rel="noreferrer">官方原件</Button>
    <Button href={"/ops/file-index?" + new URLSearchParams({
      kind: "collected", nhsa_batch: batch.id, ...(record ? { nhsa_record: record } : {})
    })}>在文件工作台登记</Button>
  </Space>;
}

function Intake({ kind, view, source }: { kind: NhsaKind; view: string; source: string }) {
  const [revision, setRevision] = useState(0);
  const request = useData<NhsaBatch[]>("/batches?kind=" + kind, revision);
  const title = view === "sources" ? "信源管理" : view === "batches" ? "采集批次" : "采集数据";
  const actions = <>
    <Button href={anchor("sources", kind)}>信源管理</Button>
    <Button href={anchor("batches", kind)}>采集批次</Button>
    <Button type="primary" href={anchor("import", kind)}>导入医保原件</Button>
  </>;
  return <>
    <Heading title={title} description="查看医保信源、原件、采集批次和字段治理状态。" actions={actions} />
    <TypeTabs kind={kind} view={view} />
    {view === "intake" && <div className="nhsa-shortcuts">
      {(Object.keys(labels) as NhsaKind[]).map((type) => <Card size="small" key={type}>
        <span className="nhsa-muted">{labels[type].tab}</span>
        <a href={anchor("records", type)}>{labels[type].title} ›</a>
      </Card>)}
    </div>}
    <Result result={request} loading="正在读取采集批次…" retry={() => setRevision(revision + 1)}>
      {(batches) => {
        const bySource = new Map<string, NhsaBatch[]>();
        for (const batch of batches) {
          const group = bySource.get(batch.noticeUrl);
          if (group) group.push(batch);
          else bySource.set(batch.noticeUrl, [batch]);
        }
        const sources = [...bySource.entries()].map(([notice, relevant]) => ({ notice, batch: relevant[0], all: relevant }));
        const selected = source ? sources.find(({ notice }) => notice === source) : undefined;
        if (source && !selected) return <Empty description="该信源暂无采集批次" />;
        if (view === "batches" || selected) {
          const data = selected?.all ?? batches;
          return <Card title={selected?.batch.title ?? "医保采集批次"} size="small" extra={selected &&
            <a href={anchor("records", kind, { source })}>查询该信源的留档记录</a>}>
            {selected && <Descriptions size="small" column={2} items={[
              { key: "publisher", label: "发布机构", children: selected.batch.publisher },
              { key: "notice", label: "发布页面", children: <a href={source} target="_blank" rel="noreferrer">打开公告</a> }
            ]} />}
            <Table size="small" rowKey="id" dataSource={data} scroll={{ x: 710 }} pagination={{ pageSize: 20, showSizeChanger: false }}
              locale={{ emptyText: <Empty description="暂无采集批次" /> }} columns={[
                { title: "批次版本", width: 150, render: (_, batch) => <a href={anchor("batch", kind, { id: batch.id })}>{batch.version}</a> },
                { title: "信源", dataIndex: "title" },
                { title: "采集状态", render: (_, batch) => tagFor(batch.status) },
                { title: "解析记录", render: (_, batch) => n(batch.total) + " 条" },
                { title: "原件校验", render: (_, batch) => fileStatus(batch) }
              ]} />
          </Card>;
        }
        return <Card title="医保数据" size="small">
          <Table size="small" rowKey="notice" dataSource={sources} scroll={{ x: 700 }} pagination={{ pageSize: 20, showSizeChanger: false }}
            locale={{ emptyText: <Empty description="暂未登记医保信源" /> }} columns={[
              { title: "信源名称", render: (_, { notice, batch }) => <a href={anchor("sources", kind, { source: notice })}>{batch.title}</a> },
              { title: "发布机构", render: (_, { batch }) => batch.publisher },
              { title: "数据版本", render: (_, { batch }) => batch.version },
              { title: "采集批次", render: (_, { notice, all }) => <a href={anchor("sources", kind, { source: notice })}>查看批次 · {all.length}</a> },
              { title: "原始记录", render: (_, { notice, all }) => <a href={anchor("records", kind, { source: notice })}>
                {n(all.filter(({ status }) => status === "confirmed").reduce((sum, { total }) => sum + total, 0))} 条
              </a> }
            ]} />
        </Card>;
      }}
    </Result>
  </>;
}

interface MetadataForm { title: string; publisher: string; version: string; noticeUrl: string; originalUrl: string; expectedMd5?: string }

function fileBytes(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function Import({ kind }: { kind: NhsaKind }) {
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const format = kind === "summary" ? ".pdf" : ".xlsx";
  const submit = async (values: MetadataForm) => {
    setError("");
    if (!file) { setError(`请选择 ${format} 原件。`); return; }
    if (!file.name.toLowerCase().endsWith(format) || file.size > 32 * 1024 * 1024) {
      setError(`请选择不超过 32 MiB 的 ${format} 原件。`);
      return;
    }
    setBusy(true);
    try {
      const bytes = await fileBytes(file);
      const batch = await apiRequest<NhsaBatch>("/preflight", undefined, { ...values, kind, fileName: file.name, bytes });
      location.hash = anchor("batch", kind, { id: batch.id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法读取原件，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <Crumb kind={kind} title="导入医保原件" />
    <Heading title="导入医保原件" description="登记官方文件和发布版本，预检通过后由运营确认留档。" />
    {busy ? <Tag color="blue">{labels[kind].tab}</Tag> : <TypeTabs kind={kind} view="import" />}
    <Card title="信源与原件" size="small">
      <Form<MetadataForm> layout="vertical" onFinish={submit} disabled={busy} requiredMark={false} className="nhsa-import">
        <Form.Item name="title" label="信源名称" rules={[{ required: true }]}><Input maxLength={160} /></Form.Item>
        <Form.Item name="publisher" label="发布机构" rules={[{ required: true }]}><Input maxLength={160} /></Form.Item>
        <Form.Item name="version" label="批次版本" rules={[{ required: true }]}><Input maxLength={10} placeholder="YYYYMMDD 或 YYYY-MM-DD" /></Form.Item>
        <Form.Item name="expectedMd5" label="公告 MD5" rules={[{ pattern: /^[a-fA-F0-9]{32}$/, message: "请输入 32 位十六进制文本" }]}>
          <Input maxLength={32} placeholder="公告未提供时可留空" />
        </Form.Item>
        <Form.Item name="noticeUrl" label="公告链接" rules={[{ required: true, type: "url" }]}><Input maxLength={2048} /></Form.Item>
        <Form.Item name="originalUrl" label="官方原件链接" rules={[{ required: true, type: "url" }]}><Input maxLength={2048} /></Form.Item>
        <Form.Item label="原件">
          <Upload accept={format} maxCount={1} fileList={files} beforeUpload={(next) => { setFile(next); return false; }}
            onChange={({ fileList }) => { setFiles(fileList); if (!fileList.length) setFile(undefined); }}>
            <Button>选择 {format.toUpperCase()} 原件</Button>
          </Upload>
        </Form.Item>
        <Form.Item className="nhsa-import-actions"><Button type="primary" htmlType="submit" loading={busy}>开始预检</Button></Form.Item>
      </Form>
      {busy && <Alert role="status" type="info" showIcon title="正在读取原件并生成逐行预检。大文件可能需要一段时间。" />}
      {error && <Alert role="alert" type="error" showIcon title={error} />}
    </Card>
  </>;
}

function ChecksumReview({ batch, busy, submit, onError }: {
  batch: NhsaBatch; busy: boolean; submit: BatchSubmit; onError: (error: string) => void;
}) {
  const review = batch.checksumReview;
  return <Card size="small" title="月报校验处置" extra={batch.status !== "failed" &&
    <Upload accept=".pdf" disabled={busy} showUploadList={false} beforeUpload={(file) => {
      if (!file.name.toLowerCase().endsWith(".pdf") || file.size > 32 * 1024 * 1024) {
        onError("请选择不超过 32 MiB 的 PDF 原件。");
      } else {
        void submit("readback", async () => ({ bytes: await fileBytes(file) }));
      }
      return Upload.LIST_IGNORE;
    }}><Button loading={busy}>登记原件回读</Button></Upload>}>
    <Descriptions size="small" column={1} items={[
      { key: "progress", label: "处置进度", children: review
        ? (review.disposition === "archive_only" ? "已复核留档 · 分类候选待核" : "已按公告更正留档")
        : batch.status === "confirmed" ? "历史已留档 · 校验待核"
          : batch.readbacks.length < 2 ? "待回读原件" : "待复核处置" },
      ...(review ? [
        { key: "operator", label: "复核人", children: review.operator + " · " + new Date(review.at).toLocaleString("zh-CN") },
        { key: "reason", label: "复核记录", children: review.reason }
      ] : [])
    ]} />
    <Table size="small" rowKey="id" dataSource={batch.readbacks} scroll={{ x: 920 }}
      pagination={{ pageSize: 5, hideOnSinglePage: true }} locale={{ emptyText: "暂无原件回读记录" }} columns={[
        { title: "回读时间", render: (_, read) => new Date(read.at).toLocaleString("zh-CN") },
        { title: "登记人", dataIndex: "operator" },
        { title: "字节数", dataIndex: "bytes", render: (value: number) => n(value) },
        { title: "回读 MD5", render: (_, read) => <code>{read.md5}</code> },
        { title: "回读 SHA-256", render: (_, read) => <code>{read.sha256}</code> },
        { title: "与留档原件比较", render: (_, read) => read.sha256 === batch.sha256
          ? <Tag color="success">一致</Tag> : <Tag color="warning">不同</Tag> }
      ]} />
    {batch.status === "preview" && <>
      {batch.officialCorrection && <Button disabled={busy} onClick={() => void submit("confirm", () => ({
        checksumDisposition: "official_correction"
      }))}>按已核公告更正留档</Button>}
      {batch.readbacks.length < 2
        ? <p className="nhsa-muted">请从官方原件入口重新下载 PDF，再登记回读结果。</p>
        : <Form<{ reason: string }> layout="vertical" disabled={busy} onFinish={({ reason }) => {
          void submit("confirm", () => ({ checksumDisposition: "archive_only", reason }));
        }}>
          <Form.Item name="reason" label="留档复核理由" rules={[{ required: true, whitespace: true }]}>
            <Input.TextArea rows={2} maxLength={1000} />
          </Form.Item>
          <Button htmlType="submit" loading={busy}>复核并仅留档</Button>
        </Form>}
    </>}
  </Card>;
}

type BatchSubmit = (action: "readback" | "confirm", body: () => object | Promise<object>) => Promise<void>;

function Batch({ kind, id }: { kind: NhsaKind; id: string }) {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useData<NhsaBatch>(`/batches/${encodeURIComponent(id)}`, revision);
  const submit: BatchSubmit = async (action, body) => {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/batches/${id}/${action}`, undefined, await body());
      setRevision(revision + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return <>
    <Crumb kind={kind} title="批次详情" back={anchor("batches", kind)} />
    <Result result={request} loading="正在读取采集批次…" retry={() => setRevision(revision + 1)}>
      {(batch) => <>
        <Heading title={batch.title} description={<>{labels[batch.kind].tab} · {batch.version} {tagFor(batch.status)}</>}
          actions={<BatchLinks batch={batch} />} />
        {md5Notice(batch)}
        {batch.error && <Alert type="error" showIcon title={batch.error} />}
        {error && <Alert type="error" showIcon title={error} />}
        <Card size="small" title="批次信息" extra={batch.status === "preview" && !needsChecksumReview(batch) &&
          <Button type="primary" loading={busy} onClick={() => void submit("confirm", () => ({}))}>确认留档</Button>}>
          <Descriptions column={{ xs: 1, sm: 2, lg: 3 }} size="small" items={[
            { key: "id", label: "批次 ID", children: <code>{batch.id}</code> },
            { key: "issuer", label: "发布机构", children: batch.publisher },
            { key: "mapping", label: "字段映射", children: batch.mapping },
            { key: "total", label: "解析记录", children: `${n(batch.total)} 条 · ${n(batch.failed)} 条需处理` },
            { key: "hash", label: "SHA-256", children: <code>{batch.sha256}</code> },
            { key: "checksum", label: "字节校验", children: fileStatus(batch) },
            { key: "md5", label: "实收 MD5", children: <code>{batch.md5}</code> },
            { key: "expected", label: "公告 MD5", children: displayed(batch.expectedMd5) },
            { key: "notice", label: "发布公告", children: <a href={batch.noticeUrl} target="_blank" rel="noreferrer">打开公告</a> }
          ]} />
          {batch.total > 0 && <Space wrap>
            {batch.status === "preview"
              ? <Button href={anchor("records", batch.kind, { preview: batch.id })}>逐行预检</Button>
              : <Button type="primary" href={anchor("records", batch.kind, { batch: batch.id })}>查询该批次记录</Button>}
            <a href={anchor("sources", batch.kind, { source: batch.noticeUrl })}>返回信源</a>
          </Space>}
        </Card>
        {needsChecksumReview(batch) && <ChecksumReview batch={batch} busy={busy} submit={submit} onError={setError} />}
        {!!batch.unknownColumns.length && <Alert type="warning" showIcon
          title={`未知列（保留原值）：${batch.unknownColumns.join("、")}`} />}
        {!!batch.columns.length && <Card size="small" title="字段落位">
          <Table size="small" rowKey="position" pagination={false} scroll={{ x: 740 }} dataSource={batch.columns} columns={[
            { title: "原始列", render: (_, col) => col.heading || "未命名列" },
            { title: "原列位置", dataIndex: "position" },
            { title: "业务字段", render: (_, col) => col.label || "未知列" },
            { title: "拟显示位置", render: (_, col) => col.issue || col.placement || "保留原值，待映射" }
          ]} />
        </Card>}
      </>}
    </Result>
  </>;
}

interface Filters { q?: string; code?: string; category?: string; batch?: string }

function Collection({ kind, batch, source, preview, onOpen }: {
  kind: NhsaKind; batch: string; source: string; preview: string; onOpen: (id: string) => void;
}) {
  const [form] = Form.useForm<Filters>();
  const [filters, setFilters] = useState<Filters>({ batch: batch || undefined });
  const [cursors, setCursors] = useState<string[]>([""]);
  const [revision, setRevision] = useState(0);
  const metadata = useData<NhsaBatch[]>("/batches?kind=" + kind, revision);
  const scoped = new URLSearchParams({ kind });
  if (source) scoped.set("source", source);
  if (preview) scoped.set("preview", preview);
  if (filters.batch) scoped.set("batch", filters.batch);
  const categories = useData<NhsaFacet[]>("/facets?" + scoped.toString(), revision);
  const scope = useData<NhsaBatch>((preview || filters.batch) ? "/batches/" + (preview || filters.batch) : null, revision);
  const options = metadata?.data?.filter(({ status, noticeUrl }) => status === "confirmed" && (!source || source === noticeUrl)) ?? [];
  const totalInScope = preview ? scope?.data?.total : options
    .filter(({ id }) => !filters.batch || id === filters.batch).reduce((sum, { total }) => sum + total, 0);
  const setup = new URLSearchParams(scoped);
  if (filters.q) setup.set("q", filters.q.trim());
  if (filters.code) setup.set("code", filters.code.trim());
  if (filters.category) setup.set("category", filters.category);
  if (cursors.at(-1)) setup.set("after", cursors.at(-1)!);
  const pageData = useData<NhsaRecordPage>("/records?" + setup.toString(), revision);
  const l = labels[kind];
  const submit = (values: Filters) => {
    setFilters(values);
    setCursors([""]);
    setRevision(revision + 1);
  };
  const chooseFacet = (category: string) => {
    const value = filters.category === category ? undefined : category;
    form.setFieldValue("category", value);
    submit({ ...filters, category: value });
  };
  const columns: TableColumnsType<NhsaListRow> = [
    { title: l.code, width: kind === "summary" ? 200 : 240, render: (_, row) => <Button type="link" className="nhsa-record-link"
      onClick={() => onOpen(row.id)}>{row.code || "无有效编码"}</Button> },
    { title: "名称", render: (_, row) => <Button type="link" className="nhsa-record-link" onClick={() => onOpen(row.id)}>{displayed(row.name)}</Button> },
    { title: "企业", dataIndex: "company", render: displayed },
    { title: l.category, dataIndex: "category", render: displayed },
    { title: "型号规格 / 规格特征", dataIndex: "model", render: displayed },
    { title: preview ? "预检状态" : "入库情况", width: 146, render: (_, row) => <RecordStatus row={row} /> }
  ];
  return <>
    <Crumb kind={kind} title={preview ? "逐行预检" : "采集记录查询"}
      back={preview || batch ? anchor("batch", kind, { id: preview || batch }) : source ? anchor("sources", kind, { source }) : undefined} />
    <Heading title={preview ? "逐行预检" : l.title} description={preview ? `${l.tab} · ${scope?.data?.version ?? ""}` : l.intro} />
    {!preview && <TypeTabs kind={kind} view="records" />}
    {scope?.data && md5Notice(scope.data)}
    {!scope?.data && !preview && options.some((item) => item.expectedMd5 && item.expectedMd5 !== item.md5) &&
      <Alert type="warning" showIcon title="部分批次公告 MD5 与实收文件不一致，可从批次或记录详情核对。" />}
    <div className="nhsa-stats">
      <Card size="small"><Statistic title={preview ? "预检记录" : "已留档记录"} value={totalInScope ?? "—"} /></Card>
      <Card size="small"><Statistic title="分类" value={categories?.data?.length ?? "—"} /></Card>
      <Card size="small"><Statistic title={preview ? "需处理的行" : "本粒度留档批次"} value={preview ? scope?.data?.failed ?? "—" : options.length} /></Card>
    </div>
    <Card size="small">
      <Form form={form} layout="vertical" className="nhsa-filters" initialValues={{ batch: batch || undefined }} onFinish={submit}>
        <Form.Item name="q" label="数据关键词"><Input placeholder="产品、型号、证号或厂家" maxLength={120} /></Form.Item>
        <Form.Item name="code" label={`精确${l.code}`}><Input placeholder="输入完整值" maxLength={40} /></Form.Item>
        <Form.Item name="category" label={l.category}><Select virtual={false} allowClear placeholder="全部分类" options={categories?.data?.map(({ category, count }) =>
          ({ value: category, label: `${category} · ${n(count)}` }))} /></Form.Item>
        {!preview && <Form.Item name="batch" label="原件批次"><Select virtual={false} allowClear placeholder="全部批次" options={options.map((item) =>
          ({ value: item.id, label: `${item.version} · ${item.title}` }))} /></Form.Item>}
        <Form.Item className="nhsa-query-actions"><Space>
          <Button type="primary" htmlType="submit">查询</Button>
          <Button onClick={() => {
            form.setFieldsValue({ q: "", code: "", category: undefined, batch: undefined });
            submit({});
          }}>清空</Button>
        </Space></Form.Item>
      </Form>
    </Card>
    <div className="nhsa-results">
      <Card size="small" title="分类分布" aria-label="分类分布">
        <p className="nhsa-muted">按所选信源与批次统计</p>
        <Result result={categories} loading="读取分类…" retry={() => setRevision(revision + 1)}>
          {(groups) => groups.length ? <div className="nhsa-facets">{groups.map(({ category, count }) =>
            <Button size="small" key={category} aria-pressed={filters.category === category}
              type={filters.category === category ? "primary" : "text"} onClick={() => chooseFacet(category)}>
              <span>{category}</span><span>{n(count)}</span>
            </Button>)}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无分类" />}
        </Result>
      </Card>
      <Card size="small" title="数据记录" extra={pageData?.data && `匹配 ${n(pageData.data.total)} 条`}>
        <Result result={pageData} loading="正在查询…" retry={() => setRevision(revision + 1)}>
          {(page) => <>
            <Table size="small" rowKey="id" dataSource={page.rows} columns={columns} pagination={false} scroll={{ x: 940 }}
              locale={{ emptyText: <Empty description="没有匹配的记录，可调整关键词或分类。" /> }} />
            <Pagination className="nhsa-pagination" current={cursors.length} pageSize={20}
              total={(cursors.length + (page.next ? 1 : 0)) * 20} hideOnSinglePage simple={{ readOnly: true }}
              onChange={(next) => {
                if (next < cursors.length) setCursors(cursors.slice(0, -1));
                else if (page.next) setCursors([...cursors, page.next]);
              }} />
          </>}
        </Result>
      </Card>
    </div>
  </>;
}

function RecordStatus({ row }: { row: NhsaListRow }) {
  return <Space size={3} wrap title={row.issues.join("；")}>
    {tagFor(row.status)}
    {row.checksumPending && row.status !== "file_pending" && <Tag color="warning">文件待核</Tag>}
  </Space>;
}

function Detail({ kind, id, back }: { kind: NhsaKind; id: string; back: string }) {
  const [revision, setRevision] = useState(0);
  const request = useData<NhsaRecord>("/records/" + encodeURIComponent(id), revision);
  return <>
    <Crumb kind={kind} title="采集记录详情" back={back} />
    <Result result={request} loading="正在读取原始字段…" retry={() => setRevision(revision + 1)}>
      {(row) => <>
        <Heading title={row.name ?? "采集记录详情"} description={<><code>{displayed(row.code)}</code> · {row.target}</>}
          actions={<Space wrap><BatchLinks batch={row.batch} inspect page={row.location.page} record={row.id} />
            {kind === "summary" && <Button href={"/ops/master?source=" + encodeURIComponent(row.id)}>查看分类候选</Button>}
            {kind === "history" && <Button href={"/ops/associations?direction=nhsa&record=" + encodeURIComponent(row.id)}>查看关联审核</Button>}
          </Space>} />
        {md5Notice(row.batch)}
        {!!row.issues.length && <Alert type={row.status === "failed" ? "error" : "warning"} showIcon title="预检原因"
          description={<ul>{row.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>} />}
        <Card size="small"><Descriptions column={{ xs: 1, sm: 2, lg: 3 }} size="small" items={[
          { key: "id", label: "入库记录 ID", children: <code>{row.id}</code> },
          { key: "source", label: "原件", children: row.batch.title },
          { key: "version", label: "批次版本", children: row.version },
          { key: "category", label: labels[row.batch.kind].category, children: displayed(row.category) },
          { key: "location", label: "原件定位", children: row.location.page
            ? `PDF 第 ${row.location.page} 页 · 第 ${row.location.row} 条`
            : `${row.location.sheet} · 第 ${row.location.row} 行` },
          { key: "status", label: "记录状态", children: <RecordStatus row={row} /> },
          { key: "checksum", label: "字节校验", children: fileStatus(row.batch) },
          { key: "sha", label: "原件 SHA-256", children: <code>{row.batch.sha256}</code> },
          { key: "notice", label: "发布页面", children: <a target="_blank" rel="noreferrer" href={row.batch.noticeUrl}>打开公告</a> }
        ]} /></Card>
        <Card size="small" title="原始字段与落位预检">
          <Table size="small" rowKey="cell" pagination={false} scroll={{ x: 820 }} dataSource={row.fields} columns={[
            { title: "原字段", render: (_, col) => col.heading || "未命名列" },
            { title: "原值", dataIndex: "value", render: displayed },
            { title: "原件格", dataIndex: "cell" },
            { title: "目标业务字段", render: (_, col) => col.label || "未知列" },
            { title: "拟显示位置", render: (_, col) => col.issue || col.placement || "保留原值，待映射" }
          ]} />
        </Card>
      </>}
    </Result>
  </>;
}

function App() {
  const route = useHash();
  const kind = route.get("kind") === "history" ? "history" : "summary";
  const view = route.get("view") ?? "intake";
  const id = route.get("id") ?? "";
  const preview = route.get("preview") ?? "";
  const batch = route.get("batch") ?? "";
  const source = route.get("source") ?? "";
  const collectionKey = JSON.stringify([kind, preview, batch, source]);
  const previousCollection = useRef<string>(null);
  useEffect(() => {
    if (view === "records") previousCollection.current = collectionKey;
    else if (view !== "record") previousCollection.current = null;
  }, [view, collectionKey]);
  const recordsHref = anchor("records", kind, Object.fromEntries(Object.entries({ preview, batch, source }).filter(([, value]) => value)));
  return <ConfigProvider locale={locale} button={{ autoInsertSpace: false }} theme={{ token: {
    colorPrimary: "#1765c5", borderRadius: 9, colorText: "#182537", colorBorder: "#d6e0ec",
    fontFamily: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
  }, components: { Table: { headerBg: "#eaf0f6" } } }}>
    <header className="nhsa-header">
      <a href={anchor("intake", kind)} className="nhsa-brand"><img src="/ops/nhsa/assets/english-short-light.svg" width="84" height="38" alt="Jie Lab" /></a><span>采集治理</span>
      <nav aria-label="运营导航"><a href={anchor("intake", kind)} aria-current="page">采集数据</a>
        <a href="/ops/associations?direction=nhsa">医保待关联</a><a href="/ops">价格复核</a><a href="/ops/sources">官方信源</a><a href="/ops/tasks">采集任务</a></nav>
    </header>
    <main className="nhsa-main">
      {view === "import" ? <Import key={kind} kind={kind} /> : view === "batch" ? <Batch key={id} kind={kind} id={id} /> :
        view === "records" || view === "record" ? <>
          {(view === "records" || previousCollection.current === collectionKey) && <div hidden={view === "record"}>
            <Collection key={collectionKey} kind={kind} batch={batch} source={source} preview={preview}
              onOpen={(record) => { location.hash = recordsHref.replace("view=records", "view=record") + "&id=" + encodeURIComponent(record); }} />
          </div>}
          {view === "record" && <Detail key={id} kind={kind} id={id} back={recordsHref} />}
        </> : <Intake key={kind + view + source} kind={kind} view={view} source={source} />}
    </main>
  </ConfigProvider>;
}

createRoot(mount).render(<App />);
