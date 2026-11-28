import { dossierFields } from "../catalog-dossier-fields.ts";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert, Button, Card, Checkbox, ConfigProvider, Descriptions, Empty, Form, Input, List, Select, Space, Spin, Tag, Typography, Upload
} from "antd";
import type { DescriptionsProps, UploadFile } from "antd";
import locale from "antd/locale/zh_CN";
import type { DossierKind, DossierSubmission, DossierTarget, FileKind, ProductMaterial } from "../../contracts/product-materials-v1.d.ts";
import { dossierKinds, enterpriseRoles, fileKinds, hospitalAmounts, hospitalEvents } from "../product-materials-labels.ts";

import { MaterialSlots } from "../web-material-slots.tsx";

const root = document.getElementById("product-materials-root")!;
const base = "/ops/materials";
const api = base + "/data";
const application = root.dataset.applicationOrigin;
const objectLabels = { system: "系统", component: "部件", product_spec: "品规", udi: "独立 UDI" };
const states = { draft: "待确认", rejected: "已驳回", published: "已发布", superseded: "已换版" };
const errors: Record<string, string> = {
  invalid_public_source: "请填写允许公开的 HTTPS 链接及来源名称。",
  invalid_search: "请检查查询条件。",
  invalid_material: "请检查对象和版本。",
  invalid_file: "文件类型不符或文件已损坏。请重新选择有效的文件。",
  invalid_request: "请求格式无效或文件超限。",
  file_required: "请选择文件。",
  file_too_large: "文件不能超过 8 MiB。",
  evidence_required: "请补齐证据定位、适用范围及业务字段。医院必须和证据中的医院一致，证据对象编号必须精确对应。",
  certificate_required: "请先发布本对象的对应证书版本。",
  target_changed: "适用对象版本已变更。请重新选择对象并核对适用范围。",
  slot_changed: "同类资料已有更新。请重新核对最新版本后建立预览。",
  certificate_changed: "证书版本已变更。请重新选择本对象的证书。",
  state: "当前审核状态无法执行该操作。",
  review_note_required: "请填写审核说明。",
  confirmation_required: "请确认已核对客户公开范围。",
  version_used: "该资料版本已有发布记录。请核对文件并登记新的版本。"
};
const options = (values: Record<string, string>) =>
  Object.entries(values).map(([value, label]) => ({ value, label }));
const field = (name: string, label: string, required = true, type = "text") =>
  <Form.Item name={name} label={label} rules={required ? [{ required: true, message: "请填写" }] : undefined}>
    <Input type={type} />
  </Form.Item>;
type Fields = NonNullable<DescriptionsProps["items"]>;
type Values = Record<string, string | null>;
type TargetResult = { target: DossierTarget; submissions: DossierSubmission[] };
type Notice = { type: "success" | "error"; text: string };

async function request<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(api + path, { signal, ...(body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  } : {}) });
  const json = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(errors[json?.error] ?? `请求失败（${response.status}），请重试。`);
  return json;
}

function useRead<T>(path: string | null, revision: number) {
  const [state, setState] = useState<{ path: string; revision: number; data?: T; error?: string }>();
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

function TargetFields({ target }: { target: DossierTarget }) {
  return <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }} items={[
    { key: "name", label: "对象名称", children: target.name },
    { key: "type", label: "对象粒度", children: objectLabels[target.kind] },
    { key: "id", label: "系统唯一 ID", children: <code>{target.system_id}</code> },
    { key: "version", label: "适用对象版本", children: <code>{target.revision.slice(0, 12)}</code> },
    { key: "spec", label: "型号规格", children: [target.model, target.specification].filter(Boolean).join(" · ") || "—" },
    { key: "key", label: "来源对象编号", children: <code>{target.key.namespace}/{target.key.value}</code> }
  ]} />;
}

function objectLabel(target: DossierTarget) {
  return [objectLabels[target.kind], target.name, target.specification, target.system_id].filter(Boolean).join(" · ");
}

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取文件。"));
    reader.readAsDataURL(file);
  });
}

function FactFields({ kind }: { kind: DossierKind }) {
  return <>
    {kind === "registration" && <>
      {field("number", "注册证号")}{field("product_name", "注册证产品名称")}
      {field("version", "证书版本")}{field("registrant", "医疗器械注册人", false)}
      <Form.Item name="status" label="证书状态" rules={[{ required: true }]}>
        <Select virtual={false} aria-label="证书状态" options={options({ current: "现行", historical: "历史" })} />
      </Form.Item>
      {field("valid_from", "有效期开始", false, "date")}{field("valid_to", "有效期截至", false, "date")}
    </>}
    {kind === "enterprise" && <>
      {field("name", "企业全称")}
      <Form.Item name="role" label="企业角色" rules={[{ required: true }]}>
        <Select virtual={false} aria-label="企业角色" options={enterpriseRoles.map(role => ({ value: role, label: role }))} />
      </Form.Item>
    </>}
    {kind === "hospital" && <>
      {field("name", "医院名称")}{field("subject_code", "医院主体码", false)}
      <Form.Item name="event" label="实际发生事项" rules={[{ required: true }]}>
        <Select virtual={false} aria-label="实际发生事项" options={options(hospitalEvents)} />
      </Form.Item>
      {field("date", "采购／执行日期", true, "date")}{field("record_reference", "采购或执行记录编号")}
      <Form.Item name="amount_kind" label="金额口径">
        <Select virtual={false} aria-label="金额口径" options={options(hospitalAmounts)} allowClear />
      </Form.Item>
      {field("amount", "披露金额", false)}
      <Form.Item noStyle shouldUpdate={(before, after) => before.amount_kind !== after.amount_kind}>
        {({ getFieldValue }) => getFieldValue("amount_kind") === "unit" && field("unit", "原单价单位")}
      </Form.Item>
      {field("evidence_hospital", "证据中的医院全称")}{field("evidence_object_key", "证据对应的系统 ID 或对象类型／命名空间／来源编号")}
    </>}
    {field("evidence_url", "证据链接")}{field("evidence_reference", "证据位置（页、行或段落）")}
    {field("evidence_scope", "直接适用证据")}
    {field("public_source_url", "客户公开来源链接", false)}
    {field("public_source_title", "客户公开来源名称", false)}
  </>;
}

function DraftForm({ current, create, busy }: {
  current: TargetResult; create: (values: Values, file?: File) => Promise<boolean>; busy: boolean;
}) {
  const [form] = Form.useForm<Values>();
  const kind = (Form.useWatch("kind", form) ?? "instructions") as DossierKind;
  const isFile = Object.hasOwn(fileKinds, kind);
  const [file, setFile] = useState<File>();
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [error, setError] = useState<string>();
  const photo = kind === "certificate-photo";
  const accepts = photo ? ".png,.jpg,.jpeg,.webp" : ".pdf,.png,.jpg,.jpeg,.webp";
  const certificates = current.submissions.filter(entry => entry.kind === "registration" &&
    entry.status === "published" && entry.target_revision === current.target.revision);
  return <Form form={form} name="product-material-draft" className="material-form" layout="vertical" preserve={false}
    initialValues={{ kind: "instructions" }} disabled={busy} onFinish={async (values: Values) => {
      if (isFile && !file) { setError(errors.file_required); return; }
      if (await create(values, file)) { setFile(undefined); setFileList([]); form.resetFields(); }
    }}>
    <Form.Item name="kind" label="资料类型" rules={[{ required: true }]}>
      <Select virtual={false} aria-label="资料类型" options={options(dossierKinds)} onChange={() => { setFile(undefined); setFileList([]); setError(undefined); }} />
    </Form.Item>
    {isFile ? <>
      {field("version", "资料版本")}
      {photo && <Form.Item name="certificate_id" label="适用证书版本" rules={[{ required: true, message: errors.certificate_required }]}>
        <Select virtual={false} aria-label="适用证书版本" placeholder="选择本对象已发布证书" options={certificates.map(entry => ({
          value: entry.id, label: `${entry.business.number} · ${entry.business.version}`
        }))} />
      </Form.Item>}
      <Form.Item label="产品文件" extra={photo ? "PNG、JPEG、WebP，最多 8 MiB。" : "PDF、PNG、JPEG、WebP，最多 8 MiB。"}>
        <Upload accept={accepts} maxCount={1} fileList={fileList} onRemove={() => {
          setFile(undefined); setFileList([]); setError(undefined);
        }} beforeUpload={selected => {
          setFile(undefined);
          setFileList([]);
          if (!selected.size || selected.size > 8 * 1024 * 1024) {
            setError(selected.size ? errors.file_too_large : errors.file_required);
            return Upload.LIST_IGNORE;
          }
          setFile(selected);
          setFileList([{ uid: selected.uid, name: selected.name }]);
          setError(undefined);
          return false;
        }}>
          <Button>选择文件</Button>
        </Upload>
      </Form.Item>
    </> : <FactFields key={kind} kind={kind} />}
    {error && <Alert showIcon type="error" title={error} />}
    <div className="material-form-submit"><Button type="primary" htmlType="submit" loading={busy}>关联并预览</Button></div>
  </Form>;
}

const businessLabels: Record<string, string> = {
  version: "资料版本", certificate_number: dossierFields.certificate.number,
  certificate_version: dossierFields.certificate.version, number: dossierFields.certificate.number,
  product_name: dossierFields.certificate.product, registrant: dossierFields.certificate.registrant,
  status: dossierFields.certificate.status, role: dossierFields.enterprise.role, subject_code: dossierFields.hospital.subject,
  event: dossierFields.hospital.event, amount: dossierFields.hospital.amount, amount_kind: dossierFields.hospital.amountKind,
  unit: dossierFields.hospital.unit
};
function previewLabel(entry: DossierSubmission, key: string) {
  if (key === "name") return entry.kind === "hospital" ? dossierFields.hospital.name
    : entry.kind === "enterprise" ? dossierFields.enterprise.name : "文件名称";
  if (key === "date") return entry.business.event === "execution" ? dossierFields.hospital.execution : dossierFields.hospital.purchase;
  if (key === "version" && entry.kind === "registration") return dossierFields.certificate.version;
  return businessLabels[key];
}
function businessValue(key: string, value: string | null) {
  if (!value) return "—";
  if (key === "status") return value === "current" ? "现行" : "历史";
  if (key === "event") return hospitalEvents[value as keyof typeof hospitalEvents];
  if (key === "amount_kind") return hospitalAmounts[value as keyof typeof hospitalAmounts];
  return value;
}

function previewFiles(entry: DossierSubmission, candidates: DossierSubmission[]) {
  const visible = candidates.filter(candidate => candidate.visible && candidate.mime && candidate.id !== entry.id);
  const files = [entry, ...visible.filter(candidate => candidate.kind !== entry.kind ||
    (entry.kind === "certificate-photo" && candidate.business.certificate_number !== entry.business.certificate_number))];
  return files.flatMap(({ id, kind, business }): (ProductMaterial & { href: string })[] =>
    business.name && business.version ? [{ id, kind: kind as FileKind, name: business.name, version: business.version,
      certificate_number: business.certificate_number ?? undefined, certificate_version: business.certificate_version ?? undefined,
      href: api + "/submissions/" + id + "/file" }] : []);
}

function SubmissionPreview({ entry, target, candidates, decide, busy }: {
  entry: DossierSubmission; target: DossierTarget; candidates: DossierSubmission[]; decide: (id: string, action: "publish" | "reject", note: string) => void; busy: boolean;
}) {
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const current = entry.target_revision === target.revision;
  const file = api + "/submissions/" + entry.id + "/file";
  const fields: Fields = Object.entries(entry.business).flatMap(([key, value]) => {
    const label = previewLabel(entry, key);
    return label ? [{ key, label, children: businessValue(key, value) }] : [];
  });
  if (entry.kind === "registration") {
    const { valid_from, valid_to } = entry.business;
    fields.push({ key: "validity", label: dossierFields.certificate.validity,
      children: valid_from || valid_to ? `${valid_from ?? "起始日未披露"} 至 ${valid_to ?? "截止日未披露"}` : "—" });
  }
  const archived = entry.status === "published" && !entry.visible;
  return <Card title="发布预览" className="material-preview">
    <Space wrap className="material-status">
      <Tag color={entry.visible ? "green" : "default"}>{archived ? "适用旧对象或证书版本" : states[entry.status]}</Tag>
      <Tag color="blue">{dossierKinds[entry.kind]}</Tag>
    </Space>
    <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }} items={[
      { key: "target", label: "适用对象", children: <code>{target.system_id}</code> },
      { key: "revision", label: "适用对象版本", children: <code>{entry.target_revision.slice(0, 12)}</code> },
      ...fields
    ]} />
    {entry.mime && <>
      <Card size="small" title="产品资料汇总 · 客户预览" className="material-customer-preview">
        <MaterialSlots files={previewFiles(entry, candidates)} preview />
      </Card>
      <div className="material-file-preview">
        {entry.mime.startsWith("image/") && <img src={file} alt="上传资料预览" />}
        <a href={file} target="_blank" rel="noopener noreferrer">打开文件预览 ↗</a>
      </div>
    </>}
    {entry.public_source && <p>客户公开来源　<a href={entry.public_source.url} target="_blank" rel="noopener noreferrer">
      {entry.public_source.title} ↗</a></p>}
    {entry.evidence && <section className="material-evidence">
      <h3>运营证据</h3>
      <a href={entry.evidence.url} target="_blank" rel="noopener noreferrer">{entry.evidence.reference} ↗</a>
      <p>{entry.evidence.scope}</p>
      {entry.evidence.hospital && <p>{entry.evidence.hospital} · {entry.evidence.record_reference} · <code>{entry.evidence.object_key}</code></p>}
    </section>}
    {entry.review_note && <p>审核说明　{entry.review_note}</p>}
    {entry.status === "draft" && <div className="material-decision">
      {entry.previous_id && <Alert type="info" showIcon title="确认发布会替换本对象版本的上一份同类资料。" />}
      {!current && <Alert type="warning" showIcon title={errors.target_changed} />}
      <label htmlFor="material-review-note">审核说明</label>
      <Input.TextArea id="material-review-note" value={note} onChange={event => setNote(event.target.value)}
        rows={2} maxLength={500} disabled={busy} />
      <Checkbox checked={checked} onChange={event => setChecked(event.target.checked)} disabled={busy || !current}>
        已核对对象、版本及客户公开范围
      </Checkbox>
      <Space wrap>
        <Button type="primary" loading={busy} disabled={!current || !checked || !note.trim()}
          onClick={() => decide(entry.id, "publish", note.trim())}>确认发布</Button>
        <Button danger disabled={busy || !note.trim()} onClick={() => decide(entry.id, "reject", note.trim())}>驳回</Button>
      </Space>
    </div>}
  </Card>;
}

function App() {
  const initial = new URLSearchParams(location.search);
  const [selected, setSelected] = useState(() => {
    const value = initial.get("target") ?? "";
    return /^(hc|udi)_[0-9a-f]{32}$/.test(value) ? value : "";
  });
  const [query, setQuery] = useState(initial.get("q") ?? "");
  const [queryInput, setQueryInput] = useState(query);
  const [revision, setRevision] = useState(0);
  const [displayed, setDisplayed] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const targets = useRead<{ items: DossierTarget[]; has_more: boolean }>(
    "/targets?" + new URLSearchParams(query ? { q: query } : {}), revision);
  const detail = useRead<TargetResult>(selected ? "/targets/" + selected : null, revision);
  const current = detail?.data;
  const preview = current?.submissions.find(entry => entry.id === displayed) ?? current?.submissions[0];
  const retry = () => setRevision(value => value + 1);
  const persist = (target: string, q: string) => {
    const params = new URLSearchParams();
    if (target) params.set("target", target);
    if (q) params.set("q", q);
    history.replaceState(null, "", base + (params.size ? "?" + params : ""));
  };
  const choose = (id: string) => {
    setSelected(id); setDisplayed(""); setNotice(undefined); persist(id, query);
  };
  const items = targets?.data?.items ?? [];
  const candidates = current && !items.some(item => item.system_id === selected) ? [current.target, ...items] : items;
  const customer = application && current && new URL("/catalog/archive/" +
    [current.target.kind, current.target.key.namespace, current.target.key.value].map(encodeURIComponent).join("/") +
    "?tab=materials", application).href;
  async function create(values: Values, file?: File) {
    if (!current) return false;
    setBusy(true); setNotice(undefined);
    try {
      const data = await request<DossierSubmission>("/submissions", undefined, { ...values,
        target_id: current.target.system_id, target_revision: current.target.revision,
        ...(file ? { name: file.name, content: await readBase64(file) } : {})
      });
      setDisplayed(data.id);
      setNotice({ type: "success", text: "已生成预览，等待确认发布。" });
      retry();
      return true;
    } catch (error) {
      setNotice({ type: "error", text: (error as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function decide(id: string, action: "publish" | "reject", note: string) {
    setBusy(true); setNotice(undefined);
    try {
      await request("/submissions/" + id + "/" + action, undefined, { note, ...(action === "publish" ? { confirmed: true } : {}) });
      setNotice({ type: "success", text: action === "publish" ? "已确认发布。" : "已驳回。" });
      retry();
    } catch (error) {
      setNotice({ type: "error", text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header className="nhsa-header">
      <a className="nhsa-brand" href="/ops"><img src="/ops/nhsa/assets/english-short-light.svg" width="96" height="26" alt="JieLab" /></a>
      <span>采集治理</span>
      <nav aria-label="运营导航">
        <a href="/ops">价格复核</a><a href="/ops/nhsa">医保采集数据</a><a href="/ops/udi">药监 UDI</a>
        <a href="/ops/associations">编码关联审核</a><a href="/ops/master">分类主数据</a><a href="/ops/options">品规选项</a>
        <a href={base} aria-current="page">产品资料</a>
      </nav>
    </header>
    <main className="nhsa-main">
      <header className="nhsa-heading"><Typography.Title level={1}>产品资料</Typography.Title></header>
      <Card title="适用对象" extra={customer && <a href={customer} target="_blank" rel="noopener noreferrer">打开客户档案 ↗</a>}>
        <form className="material-search" onSubmit={event => {
          event.preventDefault(); setQuery(queryInput.trim()); persist(selected, queryInput.trim());
        }}>
          <label htmlFor="material-search">对象名称、型号规格或系统 ID</label>
          <Space.Compact block>
            <Input id="material-search" maxLength={200} value={queryInput} onChange={event => setQueryInput(event.target.value)} />
            <Button htmlType="submit" type="primary" disabled={busy}>查询</Button>
          </Space.Compact>
        </form>
        <label htmlFor="material-target">选择精确对象</label>
        <Select virtual={false} id="material-target" value={selected || undefined} loading={!targets} onChange={choose}
          placeholder="请选择系统、部件或品规" disabled={busy} className="material-select"
          options={candidates.map(target => ({ value: target.system_id, label: objectLabel(target) }))} />
        {targets?.error && <ReadState error={targets.error} retry={retry} />}
        {targets?.data?.has_more && <p className="nhsa-muted">仅显示前 20 条，请补充规格或系统 ID。</p>}
        {current && <TargetFields target={current.target} />}
        {selected && !current && <ReadState error={detail?.error} retry={retry} />}
      </Card>
      {notice && <Alert showIcon type={notice.type} title={notice.text} />}
      {current && <div className="material-workbench">
        <Card title="产品资料关联">
          <DraftForm key={current.target.system_id + current.target.revision} current={current} create={create} busy={busy} />
        </Card>
        <div className="material-review">
          {preview ? <SubmissionPreview key={preview.id + preview.status} entry={preview} target={current.target}
            candidates={current.submissions} decide={decide} busy={busy} /> : <Card title="发布预览"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待预览资料" /></Card>}
          {current.submissions.length > 0 && <Card title="关联记录"><List dataSource={current.submissions}
            pagination={current.submissions.length > 5 ? { pageSize: 5, size: "small", showSizeChanger: false } : false}
            renderItem={(entry: DossierSubmission) => <List.Item>
              <Button type="link" className="nhsa-record-link" disabled={busy} onClick={() => setDisplayed(entry.id)}>
                {dossierKinds[entry.kind]} · {entry.business.name || entry.business.number}
                {entry.business.version && ` · ${entry.business.version}`}
              </Button>
              <Tag>{entry.status === "published" && !entry.visible ? "适用旧对象或证书版本" : states[entry.status]}</Tag>
            </List.Item>} /></Card>}
        </div>
      </div>}
    </main>
  </>;
}

createRoot(root).render(<ConfigProvider locale={locale} button={{ autoInsertSpace: false }} theme={{
  token: { colorPrimary: "#286BCC", colorLink: "#286BCC", colorText: "#182537", borderRadius: 8,
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif' }
}}><App /></ConfigProvider>);
