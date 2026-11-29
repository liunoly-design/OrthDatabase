import { catalogTheme } from "../web-ant-theme.ts";
import {
  Alert, Button, Card, Checkbox, ConfigProvider, Descriptions, Empty, Form, Input, Popconfirm, Spin, Tag, Typography, Upload
} from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PolicyDraft, PolicyMetadata, PolicyReview } from "../../contracts/policy-library-v1.d.ts";
import { policyDates, policyVersionUrl } from "../policy-display.ts";
import { PolicyAssessmentForm } from "./policy-assessment.tsx";

const root = document.getElementById("policy-intake-root")!;
const base = "/ops/policies";
const api = base + "/data";
const application = root.dataset.applicationOrigin;
const labels = { draft: "待转换", failed: "转换失败", ready: "待确认公开", published: "已公开", withdrawn: "已作废" };
const errors: Record<string, string> = {
  invalid_request: "登记请求格式无效或文件超限。",
  version_used: "该政策已登记同名版本，请打开该版本或换一个原件版本名称。",
  policy_not_found: "找不到已有政策 ID，请从版本清单选择。",
  state: "当前状态无法执行此操作，请重新读取版本。",
  conversion_changed: "转换结果已更新，请重新查看并核对正文。",
  newer_published: "同一政策已有更新版本公开，请按最新原件重新核对。",
  assessment_changed: "审核记录已有更新，请从版本清单重新打开后核对。",
  confirmation_required: "请勾选公开确认并填写审核记录。",
  review_note_required: "请填写作废原因。"
};
type Registration = PolicyMetadata & { policy_id?: string; selector?: string };
type Attachment = { key: number; name: string; url: string; public: boolean; file?: File };
type VersionSummary = Pick<PolicyDraft, "id" | "policy_id" | "title" | "version_label" | "state">;
type ResultList = { items: VersionSummary[]; next_cursor: string | null };
type Notice = { type: "success" | "error"; text: string };

async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(api + path, { signal, ...(body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  } : {}) });
  const json = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(json?.message ?? errors[json?.error] ?? `请求失败（${response.status}），请重试。`);
  return json;
}

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("无法读取文件。"));
    reader.readAsDataURL(file);
  });
}

function useVersionList(before: string | null, query: string, refresh: number) {
  const [state, setState] = useState<{ data?: ResultList; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: query, ...(before ? { before } : {}) });
    request<ResultList>("/versions?" + params, undefined, controller.signal).then(data => setState({ data }),
      (error: Error) => { if (!controller.signal.aborted) setState({ error: error.message }); });
    return () => controller.abort();
  }, [before, query, refresh]);
  return state;
}

function InputField({ name, label, required = false, maxLength, type = "text", hint }: {
  name: keyof Registration; label: string; required?: boolean; maxLength?: number; type?: string; hint?: string;
}) {
  return <Form.Item name={name} label={label} extra={hint}
    rules={required ? [{ required: true, message: `请填写${label}。` }] : undefined}>
    <Input maxLength={maxLength} type={type} />
  </Form.Item>;
}

function FileChoice({ label, file, accept, disabled, setFile }: {
  label: string; file?: File; accept?: string; disabled: boolean; setFile: (file: File) => void;
}) {
  return <div className="policy-ops-upload">
    <Upload accept={accept} maxCount={1} showUploadList={false} disabled={disabled} beforeUpload={selected => {
      setFile(selected);
      return false;
    }}>
      <Button disabled={disabled}>{label}</Button>
    </Upload>
    {file && <span className="nhsa-muted">{file.name}</span>}
  </div>;
}

function RegisterForm({ policyId, busy, perform, created }: {
  policyId: string; busy: boolean; perform: (operation: () => Promise<void>) => Promise<void>; created: (draft: PolicyDraft) => void;
}) {
  const [file, setFile] = useState<File>();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [nextKey, setNextKey] = useState(1);
  function attachment(key: number, changes: Partial<Attachment>) {
    setAttachments(items => items.map(item => item.key === key ? { ...item, ...changes } : item));
  }
  async function submit(fields: Registration) {
    await perform(async () => {
      if (!file) throw new Error("请选择政策正文原件。");
      const files = [file, ...attachments.flatMap(item => item.file ? [item.file] : [])];
      if (files.some(item => item.size > 8 * 1024 * 1024) ||
        files.reduce((sum, item) => sum + item.size, 0) > 24 * 1024 * 1024) {
        throw new Error("每件文件最多 8 MiB，所有文件合计最多 24 MiB。");
      }
      const draft = await request<PolicyDraft>("/versions", {
        ...fields, original: { name: file.name, content: await readBase64(file) },
        attachments: await Promise.all(attachments.map(async item => ({
          name: item.name.trim() || item.file?.name || "",
          url: item.url.trim(), public: item.public,
          ...(item.file ? { content: await readBase64(item.file) } : {})
        })))
      });
      created(draft);
    });
  }
  return <Form<Registration> initialValues={{ policy_id: policyId }} layout="vertical" className="policy-ops-form" disabled={busy} onFinish={submit}>
    <div className="policy-ops-wide"><InputField name="policy_id" label="已有政策 ID" maxLength={36}
      hint="登记新版本时填写已有政策 ID；首次登记留空。" /></div>
    <div className="policy-ops-wide"><InputField name="title" label="政策标题" maxLength={240} required /></div>
    <Form.Item className="policy-ops-wide" name="summary" label="摘要" rules={[{ required: true, message: "请填写摘要。" }]}>
      <Input.TextArea rows={2} maxLength={800} />
    </Form.Item>
    <InputField name="region" label="地区" maxLength={60} required />
    <InputField name="category" label="产品分类" maxLength={120} required />
    <InputField name="document_number" label="发文字号" maxLength={120} />
    <InputField name="round" label="采购轮次" maxLength={160} required />
    {policyDates.map(([name, label]) => <InputField key={name} name={name} label={label}
      type={name === "guidance_month" ? "month" : "date"} required={name === "published_date"} />)}
    <InputField name="version_label" label="原件版本" maxLength={80} required />
    <div className="policy-ops-wide"><InputField name="source_url" label="官方原文网址" maxLength={2048} type="url" required /></div>
    <div className="policy-ops-wide"><InputField name="selector" label="HTML 正文容器" maxLength={120}
      hint="可填写单个 ID（如 #zw）、类名或标签；留空时查找唯一 article 或 main。" /></div>
    <div className="policy-ops-wide policy-ops-file">
      <FileChoice label="选择政策正文原件" file={file} accept=".html,.htm,.raw,.pdf,.docx,.txt,.md"
        disabled={busy} setFile={setFile} />
      <small>HTML、带文字层的 PDF、DOCX、TXT 或 Markdown，单件最多 8 MiB。</small>
    </div>
    <div className="policy-ops-wide policy-ops-attachments">
      <Typography.Title level={3}>附件</Typography.Title>
      {attachments.map((item, index) => <fieldset key={item.key} className="policy-ops-attachment">
        <legend>附件 {index + 1}</legend>
        <label>附件名称 <Input value={item.name} maxLength={180} onChange={event => attachment(item.key, { name: event.target.value })} /></label>
        <label>附件官网链接 <Input type="url" value={item.url} onChange={event => attachment(item.key, { url: event.target.value })} /></label>
        <FileChoice label="选择附件原文件" file={item.file} disabled={busy}
          setFile={selected => attachment(item.key, { file: selected })} />
        <div className="policy-ops-actions"><Checkbox checked={item.public}
          onChange={event => attachment(item.key, { public: event.target.checked })}>随政策公开</Checkbox>
          <Button onClick={() => setAttachments(items => items.filter(entry => entry.key !== item.key))}>移除</Button></div>
      </fieldset>)}
      <Button disabled={attachments.length >= 12 || busy} onClick={() => {
        setAttachments([...attachments, { key: nextKey, name: "", url: "", public: false }]);
        setNextKey(nextKey + 1);
      }}>添加附件</Button>
    </div>
    <Button className="policy-ops-submit" type="primary" htmlType="submit" loading={busy}>登记原件</Button>
  </Form>;
}

function Review({ draft, busy, convert, publish, withdraw, usePolicy, saveAssessment }: {
  draft: PolicyDraft; busy: boolean; convert: (selector: string) => void;
  publish: (note: string) => void; withdraw: (note: string) => void; usePolicy: (draft: PolicyDraft) => void;
  saveAssessment: (review: PolicyReview) => void;
}) {
  const [selector, setSelector] = useState(draft.selector);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const path = api + "/versions/" + draft.id;
  const editable = draft.state !== "published" && draft.state !== "withdrawn";
  const html = /\.html?(?:\.raw)?$/i.test(draft.original_name);
  const versionUrl = application && new URL(policyVersionUrl(draft), application).href;
  return <div className="policy-ops-review">
    <Typography.Title level={3}>{draft.title}</Typography.Title>
    <div className="policy-ops-actions">
      <Tag color={draft.state === "failed" ? "red" : draft.state === "published" ? "green" : "blue"}>{labels[draft.state]}</Tag>
      <Button size="small" disabled={busy} onClick={() => usePolicy(draft)}>
        {draft.state === "withdrawn" ? "重新登记同一政策" : "登记同一政策的新版本"}
      </Button>
      {draft.state === "published" && versionUrl &&
        <Button size="small" href={versionUrl} target="_blank" rel="noopener noreferrer">查看客户正文 ↗</Button>}
    </div>
    <Descriptions size="small" column={1} items={[
      { key: "id", label: "政策 ID", children: <code>{draft.policy_id}</code> },
      { key: "version", label: "原件版本", children: draft.version_label },
      { key: "version-id", label: "版本 ID", children: <code>{draft.id}</code> },
      { key: "area", label: "地区与分类", children: draft.region + " · " + draft.category },
      { key: "document", label: "发文字号", children: draft.document_number ?? "—" },
      { key: "round", label: "采购轮次", children: draft.round },
      ...policyDates.filter(([key]) => !!draft[key]).map(([key, label]) => ({ key, label, children: draft[key] })),
      { key: "summary", label: "摘要", children: draft.summary },
      { key: "official", label: "官方原文", children: <a href={draft.source_url} target="_blank" rel="noopener noreferrer">打开官网 ↗</a> },
      { key: "source", label: "归档原件", children: <a href={path + "/original"} download>{draft.original_name}</a> },
      { key: "hash", label: "原件 SHA-256", children: <code>{draft.original_sha256}</code> },
      { key: "attempt", label: "转换次数", children: draft.attempt },
      ...(draft.converter ? [{ key: "converter", label: "转换器版本", children: draft.converter }] : [])
    ]} />
    {draft.attachments.length > 0 && <ul className="policy-ops-filelist" aria-label="已登记附件">
      {draft.attachments.map(file => <li key={file.id}>
        <Tag color={file.public ? "green" : undefined}>{file.public ? "随政策公开" : "仅运营"}</Tag>
        {file.downloadable ? <a href={path + "/attachments/" + file.id} download>{file.name}</a> : <span>{file.name}</span>}
        {file.url && <> · <a href={file.url} target="_blank" rel="noopener noreferrer">官网附件 ↗</a></>}
        {file.sha256 && <small className="policy-ops-attachment-hash">SHA-256 <code>{file.sha256}</code></small>}
      </li>)}
    </ul>}
    {draft.error && <Alert type="error" showIcon title="转换失败" description={draft.error} />}
    {draft.withdrawal_note && <Alert type="info" showIcon title="已作废登记" description={draft.withdrawal_note} />}
    {editable && <div className="policy-ops-convert">
      {html && <label htmlFor="policy-retry-selector">转换用 HTML 正文容器
        <Input id="policy-retry-selector" value={selector} onChange={event => setSelector(event.target.value)} maxLength={120} /></label>}
      <Button loading={busy} onClick={() => convert(selector)}>{draft.attempt ? "重新转换" : "转换正文"}</Button>
    </div>}
    {draft.paragraphs && <section aria-label="正文与原件定位" className="policy-ops-preview">
      <Typography.Title level={4}>正文预览</Typography.Title>
      {draft.paragraphs.map(part => <div key={part.id}>
        <small>{part.id} · {part.source_position}</small>
        {part.heading ? <h5>{part.text}</h5> : <p>{part.text}</p>}
      </div>)}
    </section>}
    {draft.state === "published" && <PolicyAssessmentForm key={draft.review?.revision ?? 0}
      review={draft.review ?? null} busy={busy} save={saveAssessment} />}
    {editable && <div className="policy-ops-convert">
      {draft.state === "ready" && <Checkbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>
        我已核对全文、日期和附件公开范围
      </Checkbox>}
      <label htmlFor="policy-review-note">审核记录
        <Input id="policy-review-note" value={note} onChange={event => setNote(event.target.value)} maxLength={500} /></label>
      {draft.state === "ready" && <small>客户默认查看公开日期最新的版本，同日以登记顺序为准。</small>}
      <div className="policy-ops-actions">
        {draft.state === "ready" && <Button type="primary" disabled={!confirmed || !note.trim() || selector !== draft.selector}
          loading={busy} onClick={() => publish(note)}>确认公开</Button>}
        <Popconfirm title="作废当前登记？" description="保留归档原件，可按同一正式版本重新登记。"
          okText="作废登记" cancelText="取消" onConfirm={() => withdraw(note)}>
          <Button danger disabled={!note.trim() || busy}>作废当前登记</Button>
        </Popconfirm>
      </div>
    </div>}
  </div>;
}

function App() {
  const [tab, setTab] = useState<"review" | "register">(new URLSearchParams(location.search).has("version") ? "review" : "register");
  const [draft, setDraft] = useState<PolicyDraft>();
  const [policyId, setPolicyId] = useState("");
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [query, setQuery] = useState("");
  const [queryInput, setQueryInput] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const list = useVersionList(cursors.at(-1) ?? null, query, refresh);

  function select(version: PolicyDraft) {
    setDraft(version);
    setTab("review");
    history.replaceState(null, "", base + "?version=" + version.id);
  }
  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setNotice(undefined);
    try { await operation(); }
    catch (error) { setNotice({ type: "error", text: (error as Error).message }); }
    finally { setBusy(false); }
  }
  function reload() { setRefresh(value => value + 1); }
  useEffect(() => {
    const id = new URLSearchParams(location.search).get("version");
    if (id && /^[a-f0-9-]{36}$/.test(id)) void perform(async () => select(await request<PolicyDraft>("/versions/" + id)));
  }, []);

  return <>
    <header className="nhsa-header">
      <a className="nhsa-brand" href="/ops"><img src="/ops/nhsa/assets/english-short-light.svg" width="96" height="26" alt="JieLab" /></a>
      <span>采集治理</span>
      <nav aria-label="运营导航"><a href="/ops">价格复核</a><a href="/ops/nhsa">采集数据</a>
        <a href="/ops/sources">官方信源</a><a href={base} aria-current="page">政策采集</a><a href="/ops/file-index">LLM 文件处理</a></nav>
    </header>
    <main className="nhsa-main policy-ops">
      <header className="nhsa-heading"><Typography.Title level={1}>政策采集</Typography.Title></header>
      <div className="policy-ops-actions policy-ops-tabs">
        <Button type={tab === "register" ? "primary" : "default"} onClick={() => { setPolicyId(""); setTab("register"); }}>登记政策原件</Button>
        <Button type={tab === "review" ? "primary" : "default"} onClick={() => setTab("review")}>版本处理与公开</Button>
      </div>
      {notice && <Alert showIcon type={notice.type} title={notice.text} />}
      {tab === "register" ? <Card title="登记政策原件">
        <RegisterForm key={policyId} policyId={policyId} busy={busy} perform={perform} created={version => {
          select(version); setCursors([null]); setQuery(""); setQueryInput(""); reload();
          setNotice({ type: "success", text: "原件已登记，可以转换正文。" });
        }} />
      </Card> : <div className="policy-ops-columns">
        <Card title="版本清单">
          <form className="policy-ops-version-search" onSubmit={event => {
            event.preventDefault(); setCursors([null]); setQuery(queryInput.trim());
          }}>
            <label htmlFor="policy-version-query">版本关键词</label>
            <Input id="policy-version-query" value={queryInput} onChange={event => setQueryInput(event.target.value)}
              maxLength={200} placeholder="标题、文号、版本或政策 ID" />
            <Button htmlType="submit">查询版本</Button>
          </form>
          {list.error && <Alert type="error" title={list.error} action={<Button onClick={reload}>重试</Button>} />}
          {!list.data && !list.error && <Spin />}
          {list.data && (list.data.items.length ? <ul className="policy-ops-versionlist">
            {list.data.items.map(item => <li key={item.id}>
              <Button type="link" className="nhsa-record-link" disabled={busy} aria-pressed={item.id === draft?.id}
                onClick={() => perform(async () => select(await request<PolicyDraft>("/versions/" + item.id)))}>{item.title}</Button>
              <small>{item.version_label} · {labels[item.state]}</small>
            </li>)}</ul> : <Empty description="暂无登记版本" />)}
          {list.data && (cursors.length > 1 || list.data.next_cursor) && <div className="policy-ops-actions">
            <Button disabled={cursors.length <= 1} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</Button>
            <Button disabled={!list.data.next_cursor} onClick={() => {
              if (list.data?.next_cursor) setCursors([...cursors, list.data.next_cursor]);
            }}>下一页</Button></div>}
        </Card>
        <Card title="转换与公开审核" id="policy-review">
          {draft ? <Review key={draft.id + ":" + draft.attempt + ":" + draft.state} draft={draft} busy={busy}
            usePolicy={version => { setPolicyId(version.policy_id); setTab("register"); }}
            convert={selector => perform(async () => {
              select(await request<PolicyDraft>("/versions/" + draft.id + "/convert", { selector })); reload();
            })}
            withdraw={note => perform(async () => {
              select(await request<PolicyDraft>("/versions/" + draft.id + "/withdraw", { note }));
              reload(); setNotice({ type: "success", text: "登记已作废，原件已保留。" });
            })}
            publish={note => perform(async () => {
              select(await request<PolicyDraft>("/versions/" + draft.id + "/publish", { note, confirmed: true, attempt: draft.attempt }));
              reload(); setNotice({ type: "success", text: "已公开到客户政策库。" });
            })}
            saveAssessment={review => perform(async () => {
              select(await request<PolicyDraft>("/versions/" + draft.id + "/assessment", review));
              setNotice({ type: "success", text: "发文层级与效力审核已保存。" });
            })} /> : <Empty description="请选择一个版本" />}
        </Card>
      </div>}
    </main>
  </>;
}

createRoot(root).render(<ConfigProvider locale={locale} button={{ autoInsertSpace: false }}
  theme={catalogTheme}><App /></ConfigProvider>);
