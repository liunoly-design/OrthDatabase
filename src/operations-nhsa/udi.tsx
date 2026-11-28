import { dossierFields } from "../catalog-dossier-fields.ts";
import { Alert, Button, Card, Checkbox, Collapse, ConfigProvider, Descriptions, Drawer,
  Empty, Form, Input, Modal, Pagination, Select, Space, Spin, Table, Tag, Typography, Upload } from "antd";
import type { TableColumnsType, UploadFile } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { UdiBatch, UdiPage, UdiRecord, UdiRow } from "../udi-intake.ts";
import { udiFieldPlacement } from "../udi-mapping.ts";

const mount = document.getElementById("udi-root")!;
const api = "/ops/udi/data";
const kindLabels = { detail: "公开详情", package: "官方包" };
const statuses = {
  failed: { color: "error", text: "预检失败" },
  pending: { color: "warning", text: "待独立核验" },
  published: { color: "success", text: "已独立发布" }
};
const statusTag = (status: UdiRow["status"]) => <Tag color={statuses[status].color}>{statuses[status].text}</Tag>;
const shown = (value: string | null) => value?.trim() || "—";
const batchLabel = (batch: UdiBatch) => `${kindLabels[batch.kind]} · ${batch.version} · ${batch.fileName}`;

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(api + path, options);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const message = response.status === 401 ? "请使用运营账号登录。" : data?.error;
    throw new Error(typeof message === "string" && /[\p{Script=Han}]/u.test(message) ? message : "治理请求失败，请重试。");
  }
  return response.status === 204 ? undefined as T : response.json();
}

function post<T>(path: string, data: object) {
  return request<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
}

function useData<T>(path: string | null, revision: number) {
  const [state, setState] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request<T>(path, { signal: controller.signal }).then(data => setState({ path, revision, data }))
      .catch((error: Error) => { if (!controller.signal.aborted) setState({ path, revision, error: error.message }); });
    return () => controller.abort();
  }, [path, revision]);
  return state?.path === path && state.revision === revision ? state : undefined;
}

function FetchState({ error, retry }: { error?: string; retry: () => void }) {
  return error ? <Alert type="error" showIcon title={error} action={<Button onClick={retry}>重试</Button>} />
    : <div className="nhsa-wait" role="status"><Spin /> 正在读取数据…</div>;
}

type BatchForm = { kind: UdiBatch["kind"]; originalUrl: string };
function Intake({ onClose, onImport }: { onClose: () => void; onImport: (batch: UdiBatch) => void }) {
  const [form] = Form.useForm<BatchForm>();
  const kind = Form.useWatch("kind", form);
  const [files, setFiles] = useState<UploadFile[]>([]);
  const [archives, setArchives] = useState<UploadFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  async function submit(fields: BatchForm) {
    setError("");
    const file = files[0]?.originFileObj;
    const archive = archives[0]?.originFileObj;
    if (!file || file.size > 16 * 1024 * 1024) { setError("请选择不超过 16 MiB 的 JSON 文件。"); return; }
    setBusy(true);
    try {
      if (fields.kind === "package" && archive) {
        if (archive.size > 400 * 1024 * 1024) throw new Error("请选择不超过 400 MiB 的官方 ZIP 原件。");
        const manifest = JSON.parse(await file.text());
        if (!/^[a-f0-9]{64}$/.test(manifest?.archiveSha256 ?? "")) throw new Error("清单缺少官方 ZIP 的 SHA-256。");
        setProgress("正在保存官方 ZIP 原件…");
        await request("/originals/" + manifest.archiveSha256, { method: "PUT", headers: { "content-type": "application/zip" }, body: archive });
      }
      setProgress("正在预检登记字段…");
      const bytes = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("无法读取 JSON 原件。"));
        reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
        reader.readAsDataURL(file);
      });
      onImport(await post<UdiBatch>("/preflight", { ...fields, fileName: file.name, bytes }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "原件预检失败。");
    } finally { setBusy(false); setProgress(""); }
  }
  return <Modal open title="登记药监 UDI 批次" onCancel={onClose} closable={!busy} mask={{ closable: !busy }}
    keyboard={!busy} footer={null}>
    <Form form={form} layout="vertical" initialValues={{ kind: "detail" }} onFinish={submit} disabled={busy}>
      <Form.Item name="kind" label="来源类型">
        <Select virtual={false} options={Object.entries(kindLabels).map(([value, label]) => ({ value, label }))} />
      </Form.Item>
      <Form.Item name="originalUrl" label="药监官方链接" rules={[{ required: true, message: "请填写药监链接" }]}>
        <Input placeholder={kind === "package" ? "官方 ZIP 下载链接" : "含 deviceRecordKey 的公开详情链接"} maxLength={2048} />
      </Form.Item>
      <Form.Item label={kind === "package" ? "官方包 JSON 清单" : "详情导出的 JSON"}>
        <Upload accept=".json,application/json" beforeUpload={() => false} maxCount={1} fileList={files}
          onChange={({ fileList }) => setFiles(fileList)}><Button>选择 JSON 文件</Button></Upload>
      </Form.Item>
      {kind === "package" && <Form.Item label="官方 ZIP 原件" extra="原件已上传时可复用同一文件指纹。">
        <Upload accept=".zip,application/zip" beforeUpload={() => false} maxCount={1} fileList={archives}
          onChange={({ fileList }) => setArchives(fileList)}><Button>选择 ZIP 文件</Button></Upload>
      </Form.Item>}
      {error && <Alert type="error" showIcon title={error} />}
      <Space className="udi-submit" wrap>
        <Button htmlType="submit" type="primary" loading={busy}>开始预检</Button>
        {progress && <span role="status">{progress}</span>}
      </Space>
    </Form>
  </Modal>;
}

const rawColumns: TableColumnsType<{ key: string; value: unknown }> = [
  { title: "原始字段", dataIndex: "key", width: 185, render: (key: string) => <code>{key}</code> },
  { title: "原值", dataIndex: "value", width: 225, render: (value: unknown) =>
    typeof value === "object" && value !== null ? <pre>{JSON.stringify(value, null, 2)}</pre> : shown(value == null ? null : String(value)) },
  { title: "发布落位", width: 170, render: (_, row) => Object.hasOwn(udiFieldPlacement, row.key) ?
    udiFieldPlacement[row.key] : "治理核验" }
];

function OriginalLinks({ batch }: { batch: UdiBatch }) {
  return <Space wrap>
    <a href={batch.originalUrl} target="_blank" rel="noreferrer">{batch.kind === "detail" ? "打开官方详情" : "打开官方包下载"}</a>
    <a href={api + `/batches/${batch.id}/original`} download>下载原件 JSON</a>
    {batch.archiveSha256 && <a href={api + `/batches/${batch.id}/archive`} download>下载原件 ZIP</a>}
  </Space>;
}

function ApprovedLink({ systemId }: { systemId: string }) {
  const origin = mount.dataset.applicationOrigin;
  return origin ? <a href={new URL("/catalog/archive/udi/nmpa/" + systemId, origin).href}
    target="_blank" rel="noreferrer">查看客户档案</a> : null;
}

function RecordContent({ record, refreshed }: { record: UdiRecord; refreshed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [published, setPublished] = useState(record.systemId);
  const business = record.business;
  const raw = typeof record.raw === "object" && record.raw !== null && !Array.isArray(record.raw)
    ? Object.entries(record.raw).map(([key, value]) => ({ key, value })) : [];
  async function confirm(values: { evidenceChecked: boolean; note: string }) {
    setBusy(true);
    setFailure("");
    try {
      const { systemId } = await post<{ systemId: string }>(`/records/${record.id}/confirm`, { ...values, version: record.version });
      setPublished(systemId);
      refreshed();
    } catch (error) { setFailure((error as Error).message); }
    finally { setBusy(false); }
  }
  return <Space orientation="vertical" size="middle" className="udi-record">
    <Card size="small" title="预检与原件" extra={statusTag(published ? "published" : record.status)}>
      <Descriptions size="small" column={1} items={[
        { key: "batch", label: "来源批次", children: batchLabel(record.batch) },
        { key: "location", label: "原件位置", children: record.location },
        { key: "sha", label: "JSON SHA-256", children: <code>{record.batch.sha256}</code> },
        { key: "mapping", label: "映射版本", children: record.batch.mapping },
        { key: "source", label: "回查", children: <Space wrap><OriginalLinks batch={record.batch} />
          <a href={"/ops/associations?direction=udi&record=" + encodeURIComponent(record.id)}>查看关联审核</a>
        </Space> }
      ]} />
      {record.issues.map(issue => <Alert key={issue} type="error" showIcon title={issue} />)}
    </Card>
    {business && <Card size="small" title="客户拟显示字段">
      <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
        { key: "di", label: dossierFields.udi.di, children: <code>{business.di}</code> },
        { key: "name", label: dossierFields.udi.name, children: business.product_name },
        { key: "spec", label: dossierFields.udi.model, children: shown(business.model_specification) },
        { key: "ref", label: dossierFields.udi.reference, children: shown(business.manufacturer_reference) },
        { key: "registrant", label: dossierFields.udi.registrant, children: business.registrant },
        { key: "registration", label: dossierFields.udi.registration, children: shown(business.registration) },
        { key: "version", label: dossierFields.udi.version, children: business.version },
        { key: "quantity", label: dossierFields.udi.uses, children: business.package_quantity ?? "—" },
        { key: "packages", label: "登记上级包装", children: business.packages?.length || "未登记" }
      ]} />
    </Card>}
    <Collapse items={[{ key: "raw", label: "原始字段与落位", children:
      <Table size="small" rowKey="key" columns={rawColumns} dataSource={raw} scroll={{ x: 580 }} pagination={false} /> }]} />
    {published ? <Alert type="success" showIcon title="已独立发布"
      description={<Space wrap><code>{published}</code><ApprovedLink systemId={published} /></Space>} />
      : record.batch.kind === "package" ? <Alert type="info" showIcon title="等待独立公开详情" description="取得同一 DI 的药监公开详情后，可登记详情并确认独立发布。" />
      : record.status === "pending" && <Card title="独立核验与发布" size="small">
        <Form layout="vertical" onFinish={confirm} disabled={busy}>
          <Form.Item name="evidenceChecked" valuePropName="checked" rules={[{
            validator: (_, value) => value === true ? Promise.resolve() : Promise.reject(new Error("请先核对药监公开详情"))
          }]}>
            <Checkbox>已独立核对官方详情中的 DI、品规、版本和包装</Checkbox>
          </Form.Item>
          <Form.Item name="note" label="核验说明" rules={[{ required: true, whitespace: true, message: "请填写核验说明" }]}>
            <Input.TextArea rows={2} maxLength={500} />
          </Form.Item>
          {failure && <Alert type="error" showIcon title={failure} />}
          <Button type="primary" htmlType="submit" loading={busy}>确认并独立发布</Button>
        </Form>
      </Card>}
  </Space>;
}

type Filters = { q?: string; di?: string; batch?: string; recordVersion?: string };
type Facet = { category: string; count: number };

function App() {
  const [form] = Form.useForm<Filters>();
  const [filters, setFilters] = useState<Filters>({});
  const [category, setCategory] = useState("");
  const [cursors, setCursors] = useState<string[]>([""]);
  const [importing, setImporting] = useState(false);
  const [revision, setRevision] = useState(0);
  const [batchNotice, setBatchNotice] = useState<UdiBatch>();
  const [selected, setSelected] = useState<string | null>(new URLSearchParams(location.hash.slice(1)).get("record"));
  const retry = () => setRevision(value => value + 1);
  const page = cursors.length;
  const selectRecord = (id: string | null) => {
    setSelected(id);
    history.replaceState(null, "", location.pathname + (id ? "#" + new URLSearchParams({ record: id }) : ""));
  };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...filters, category, after: cursors.at(-1) })) {
    if (value?.trim()) params.set(key, value.trim());
  }
  const batchScope = new URLSearchParams(filters.batch ? { batch: filters.batch } : {});
  const batchList = useData<UdiBatch[]>("/batches", revision);
  const result = useData<UdiPage>("/records?" + params, revision);
  const facets = useData<Facet[]>("/facets?" + batchScope, revision);
  const detail = useData<UdiRecord>(selected ? "/records/" + encodeURIComponent(selected) : null, revision);
  const search = (values: Filters, facet = category) => {
    setCategory(facet); setFilters(values); setCursors([""]);
  };
  const columns: TableColumnsType<UdiRow> = [
    { title: "UDI-DI", width: 165, render: (_, row) => <Button type="link" className="nhsa-record-link"
      onClick={() => selectRecord(row.id)}>{shown(row.di)}</Button> },
    { title: "产品名称", dataIndex: "name", width: 163, render: shown },
    { title: "型号规格", dataIndex: "specification", width: 140, render: shown },
    { title: "药监分类编码", dataIndex: "category", width: 110, render: shown },
    { title: "注册人", dataIndex: "company", width: 180, render: shown },
    { title: "登记版本", dataIndex: "version", width: 90, render: shown },
    { title: "状态", dataIndex: "status", width: 123, render: statusTag }
  ];
  return <ConfigProvider locale={locale} button={{ autoInsertSpace: false }} theme={{
    token: { colorPrimary: "#286BCC", colorInfo: "#286BCC", colorLink: "#286BCC", borderRadius: 8,
      colorText: "#1E293B", colorTextSecondary: "#5A6A7F", colorBorder: "#71839B", colorBorderSecondary: "#CCD8E7",
      fontFamily: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif' },
    components: { Table: { headerBg: "#eaf0f6" } }
  }}>
    <header className="nhsa-header">
      <a href="/ops/udi" className="nhsa-brand"><img src="/ops/nhsa/assets/english-short-light.svg" width="84" height="38" alt="Jie Lab" /></a>
      <span>采集治理</span>
      <nav aria-label="运营导航"><a href="/ops/udi" aria-current="page">采集数据</a><a href="/ops/associations?direction=udi">UDI 待关联</a><a href="/ops">价格复核</a>
        <a href="/ops/sources">官方信源</a><a href="/ops/tasks">采集任务</a><a href="/ops/materials">产品资料</a></nav>
    </header>
    <main className="nhsa-main">
      <nav className="nhsa-types" aria-label="查询数据类型">
        <a href="/ops/nhsa">医保 · 20 位目录</a>
        <a href="/ops/nhsa#view=records&kind=history">医保 · 27 位历史品规</a>
        <a href="/ops/udi" aria-current="page">药监 · UDI</a>
      </nav>
      <div className="nhsa-heading">
        <Typography.Title level={1}>药监 UDI 数据查询</Typography.Title>
        <Button type="primary" onClick={() => { setBatchNotice(undefined); setImporting(true); }}>登记 UDI 批次</Button>
      </div>
      {batchNotice && <Alert showIcon type={batchNotice.error || batchNotice.failed ? "warning" : "success"}
        title={batchNotice.error ?? `预检完成，共 ${batchNotice.total} 条，失败 ${batchNotice.failed} 条`}
        description={<OriginalLinks batch={batchNotice} />} />}
      <Card>
        <Form form={form} layout="vertical" className="nhsa-filters" onFinish={values => search(values)}>
          <Form.Item name="batch" label="来源批次">
            <Select allowClear showSearch loading={!batchList} status={batchList?.error ? "error" : undefined}
              placeholder="全部批次" options={batchList?.data?.map(batch => ({ value: batch.id, label: batchLabel(batch) }))} />
          </Form.Item>
          <Form.Item name="di" label="精确 DI"><Input allowClear maxLength={100} /></Form.Item>
          <Form.Item name="recordVersion" label="登记版本"><Input allowClear maxLength={30} /></Form.Item>
          <Form.Item name="q" label="关键词"><Input allowClear maxLength={200} placeholder="产品、型规、证号或注册人" /></Form.Item>
          <Form.Item><Space wrap><Button type="primary" htmlType="submit">查询</Button>
            <Button onClick={() => { form.resetFields(); search({}, ""); setBatchNotice(undefined); }}>清空</Button></Space></Form.Item>
        </Form>
        {batchList?.error && <Alert type="error" title={batchList.error} action={<Button onClick={retry}>重试</Button>} />}
      </Card>
      <div className="nhsa-results">
        <Card size="small" title="药监分类编码">
          <p className="nhsa-muted">按所选批次统计</p>
          {facets?.data ? <div className="nhsa-facets">
            <Button type="text" aria-pressed={!category} onClick={() => search(filters, "")}>全部分类</Button>
            {facets.data.map(facet => <Button key={facet.category} aria-pressed={category === facet.category}
              type={category === facet.category ? "primary" : "text"} onClick={() => search(filters, facet.category)}>
              <span>{facet.category}</span><span>{facet.count}</span>
            </Button>)}
          </div> : <FetchState error={facets?.error} retry={retry} />}
        </Card>
        <Card size="small" title={result?.data ? `预检记录 · ${result.data.total.toLocaleString("zh-CN")} 条` : "预检记录"}>
          {result?.data ? <>
            <Table rowKey="id" columns={columns} dataSource={result.data.rows} pagination={false} scroll={{ x: 970 }}
              locale={{ emptyText: <Empty description="暂无匹配的 UDI 记录" /> }} />
            {(result.data.next || page > 1) && <Pagination className="nhsa-pagination" current={page} pageSize={20}
              total={result.data.total} simple showSizeChanger={false} onChange={next => {
                const cursor = result.data?.next;
                if (next < page) setCursors(cursors.slice(0, next));
                else if (next === page + 1 && cursor) setCursors([...cursors, cursor]);
              }} />}
          </> : <FetchState error={result?.error} retry={retry} />}
        </Card>
      </div>
    </main>
    {importing && <Intake onClose={() => setImporting(false)} onImport={batch => {
      const values = { batch: batch.id, q: "", di: "", recordVersion: "" };
      setImporting(false); setBatchNotice(batch); form.setFieldsValue(values); search(values, ""); retry();
    }} />}
    <Drawer size="min(700px, 100vw)" title="UDI 原始记录" open={!!selected} onClose={() => selectRecord(null)}>
      {detail?.data ? <RecordContent key={detail.data.id} record={detail.data} refreshed={retry} />
        : selected && <FetchState error={detail?.error} retry={retry} />}
    </Drawer>
  </ConfigProvider>;
}

createRoot(mount).render(<App />);
