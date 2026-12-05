import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Alert, Button, Card, Collapse, ConfigProvider, Descriptions, Empty, Form, Input, List,
  Pagination, Select, Space, Spin, Table, Tag, Typography
} from "antd";
import locale from "antd/locale/zh_CN";
import type { AssociationAction, AssociationCandidate, AssociationDirection, AssociationMatter, AssociationQueue,
  AssociationSource, AssociationStatus } from "../code-association.ts";

const root = document.getElementById("associations-root")!;
const origin = root.dataset.applicationOrigin;
const base = "/ops/associations";
const api = base + "/data/matters";
const pageSize = 20;
const statusLabels: Record<AssociationStatus, string> = {
  pending: "待处理", published: "已发布", rejected: "已驳回", closed: "当前无匹配", revoked: "已撤销"
};
const actionLabels: Record<AssociationAction | "blocked", string> = {
  publish: "确认并发布", reject: "驳回", close: "确认当前无匹配", reopen: "补证重开",
  revoke: "撤销发布", blocked: "发布校验未通过"
};
const blockedNotes: Record<string, string> = {
  stale: "事项或证据版本已变更", evidence: "范围冲突或缺少直接证据",
  conflict: "编码范围与已发布关系冲突", state: "事项状态不允许此操作", write_failed: "写入失败，已保留上一版"
};
type Loaded<T> = { path: string; version: number; data?: T; error?: string };

function udiOriginPath(scope: "sample" | "production", recordId: string) {
  const [batch, part, ordinal] = recordId.split(".");
  return scope === "production" ? `/ops/udi/data/source-releases/batches/${batch}/rows/${part}/${ordinal}`
    : "/ops/udi#record=" + recordId;
}

async function request<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(path, { signal, ...(body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  } : {}) });
  const json = response.headers.get("content-type")?.includes("json") ? await response.json() : undefined;
  if (!response.ok) throw new Error(json?.error ?? `暂时无法读取审核信息（${response.status}）`);
  return json as T;
}

function useData<T>(path: string | null, version: number) {
  const [result, setResult] = useState<Loaded<T>>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    request<T>(path, abort.signal).then(data => {
      if (!abort.signal.aborted) setResult({ path, version, data });
    }, (error: Error) => {
      if (!abort.signal.aborted) setResult({ path, version, error: error.message });
    });
    return () => abort.abort();
  }, [path, version]);
  return result?.path === path && result.version === version ? result : undefined;
}

function Status({ value }: { value: AssociationStatus }) {
  const color = value === "published" ? "success" : value === "rejected" ? "error" : value === "pending" ? "warning" : "default";
  return <Tag color={color}>{statusLabels[value]}</Tag>;
}

function ReadState({ error, retry, label }: { error?: string; retry: () => void; label: string }) {
  return error ? <Alert type="error" showIcon title={error} action={<Button onClick={retry}>重试</Button>} />
    : <div className="nhsa-wait" role="status"><Spin />{label}</div>;
}

const empty = (value: string | number | null) => value ?? "—";

function SourceCard({ label, source }: { label: string; source: AssociationSource }) {
  return <Card size="small" title={label} className="association-source">
    <Descriptions size="small" column={{ xs: 1, sm: 2, md: 1, xxl: 2 }} items={[
      { key: "name", label: "产品名称", children: source.name },
      { key: "scope", label: "对象范围", children: source.scope },
      { key: "id", label: "记录标识", children: <code>{source.id}</code> },
      { key: "version", label: "来源版本", children: <code>{source.version}</code> },
      { key: "model", label: "型号", children: empty(source.model) },
      { key: "spec", label: "规格原值", children: empty(source.rawSpecification ?? source.specification) },
      { key: "registration", label: "注册证原值", children: empty(source.registration) },
      { key: "company", label: source.role ?? "企业原值", children: empty(source.company) },
      { key: "current", label: "现行医保码", children: <code>{empty(source.current?.code ?? null)}</code> },
      { key: "history", label: "历史医保码", children: source.codes.length ? <code>{source.codes.join(" · ")}</code> : "—" },
      { key: "di", label: "UDI-DI 原值", children: <code>{empty(source.di)}</code> },
      { key: "packing", label: "包装范围 / 使用单元数", children: [source.packing, source.quantity].filter(x => x !== null).join(" · ") || "—" }
    ]} />
    {!!source.notes.length && <Alert type="warning" showIcon title={source.notes.join("；")} />}
    <Collapse size="small" items={[{ key: "evidence", label: `来源证据（${source.evidence.length}）`, children:
      <ul className="association-evidence">{source.evidence.map((item, index) => <li key={index}>
        <a href={item.url} target="_blank" rel="noreferrer">{item.title}</a>
        <div>{item.location}</div>
        {item.sha256 && <small>SHA-256 <code>{item.sha256}</code></small>}
        <Space wrap>
          {item.record && <a href={item.record} target="_blank" rel="noreferrer">查看采集原始记录</a>}
          {item.download && <a href={item.download} download>下载留档原件</a>}
        </Space>
      </li>)}</ul> }]} />
  </Card>;
}

function Review({ item, direction, refresh }: { item: AssociationMatter; direction: AssociationDirection; refresh: () => void }) {
  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string }>();
  const [form] = Form.useForm<{ note: string }>();
  const inspected = item.candidates.find(row => row.id === selection) ?? item.candidates[0];
  const top = item.candidates[0];
  const available: AssociationAction[] = item.status === "pending" ? ["reject", "close", "publish"] :
    item.status === "published" ? ["revoke", "publish"] : ["reopen"];
  async function decide(action: AssociationAction) {
    const ready = await form.validateFields().catch(() => null);
    if (!ready || busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      await request(api + "/" + item.id + "/decision", undefined, {
        action, note: ready.note, revision: item.revision,
        ...(action === "publish" ? { candidate: inspected.id, sourceRevision: inspected.revision } : {})
      });
      form.resetFields();
      setFeedback({ type: "success", text: actionLabels[action] + "已记录" });
      refresh();
    } catch (error) {
      setFeedback({ type: "error", text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return <div className="association-review">
    <Card size="small">
      <div className="association-heading">
        <div><Typography.Title level={2}>{[item.model, item.specification].filter(Boolean).join(" · ") || item.name}</Typography.Title>
          <span className="nhsa-muted">{item.name} · <code>{item.id}</code></span></div>
        <Status value={item.status} />
      </div>
      <Space wrap className="association-tags">
        <Tag color="blue">{direction === "nhsa" ? "从医保核对 UDI" : "从 UDI 核对医保"}</Tag>
        <Tag>审核版本 <code>{item.revision}</code></Tag>
        {item.status === "published" && origin && item.applicationPath &&
          <a href={new URL(item.applicationPath + "?tab=insurance", origin).href} target="_blank" rel="noreferrer">查看发布后的客户档案</a>}
      </Space>
    </Card>
    {item.udi_source_review && <Alert showIcon
      type={item.udi_source_review.status === "pending" ? "warning" : "info"}
      title={item.udi_source_review.status === "pending" ? "当前 UDI 来源版本待复核" : "当前 UDI 来源版本已核验"}
      description={<Space wrap>
        {item.udi_source_review.record_id && <a href={udiOriginPath(item.udi_source_review.scope, item.udi_source_review.record_id)}>核对 UDI 来源记录</a>}
        <span>{item.udi_source_review.source?.location ?? "当前来源版本未包含该设备记录"}</span>
        {item.udi_source_review.matches?.filter(match => match.record_id !== item.udi_source_review?.record_id).map(match =>
          <a key={match.record_key} href={udiOriginPath(item.udi_source_review!.scope, match.record_id)}>
            {match.matched_kind === "package" ? "同码包装" : "同码器械"} · {match.source.location}
          </a>)}
      </Space>} />}
    <Card size="small" title="Agent 关联建议" extra={<Button size="small" onClick={refresh}>重新评估</Button>}>
      {top ? <>
        <Alert showIcon type={top.eligible ? "info" : "warning"}
          title={`最高关联度 ${top.score} / 100 · ${top.eligible ? "疑似同一条" : "需核对冲突或补证"}`}
          description="得分用于排序。发布前请逐项核对原值、对象范围与直接证据。" />
        <div className="association-table" tabIndex={0} aria-label="候选列表，可横向滚动">
          <Table<AssociationCandidate> rowKey="id" size="small" pagination={false} scroll={{ x: 590 }}
            dataSource={item.candidates} columns={[
              { title: "次序", width: 56, render: (_, __, i) => i + 1 },
              { title: "医保品规 / 编码", width: 185, render: (_, row) => <>
                {row.left.specification ?? "—"}<br /><code>{row.left.current?.code ?? row.left.codes[0] ?? "—"}</code>
              </> },
              { title: "候选 UDI-DI", width: 155, render: (_, row) => <code>{row.right.di}</code> },
              { title: "关联度", width: 80, render: (_, row) => `${row.score} / 100` },
              { title: "判定", width: 105, render: (_, row) => <Tag color={row.eligible ? "success" : "warning"}>
                {row.eligible ? "可复核" : "待核"}
              </Tag> },
              { title: "证据", width: 105, render: (_, row) => <Space size={4} wrap>
                <Button size="small" aria-pressed={row.id === inspected?.id} onClick={() => setSelection(row.id)}>对照</Button>
                {item.id.startsWith("udi_") && <a href={base + "?direction=udi&id=" + row.left.id}>打开该医保事项</a>}
              </Space> }
            ]} />
        </div>
        <Collapse size="small" defaultActiveKey={["checks"]} items={[{ key: "checks", label: "当前候选的分项得分与冲突", children:
          <>
            <ul className="association-checks">{inspected.checks.map(check => <li key={check.field}>
              <strong>{check.field}</strong> <Tag color={check.state === "conflict" ? "error" : check.state === "missing" ? "warning" : "success"}>
                {check.state === "equal" ? "一致" : check.state === "missing" ? "缺证" : "冲突"}
              </Tag><span>{check.state === "equal" ? check.weight : 0} / {check.weight} 分</span>
              {check.state !== "equal" && <div><code>{empty(check.expected)}</code> ↔ <code>{empty(check.observed)}</code></div>}
            </li>)}</ul>
            {!!inspected.blockers.length && <Alert type="warning" showIcon title="发布条件待核"
              description={<ul>{inspected.blockers.map((reason, i) => <li key={i}>{reason}</li>)}</ul>} />}
          </> }]} />
      </> : <Empty description="暂无候选，可结案或等待补证" />}
    </Card>
    <div className="association-sources">
      {inspected ? <>
        <SourceCard label="医保原值与证据" source={inspected.left} />
        <SourceCard label="药监 UDI 原值与证据" source={inspected.right} />
      </> : <SourceCard label="起始记录原值与证据" source={item.anchor} />}
    </div>
    <Card size="small" title="审核处理">
      {available.includes("reopen") && <p className="nhsa-muted">请先在 <a href="/ops/nhsa#view=import&kind=history">医保原件登记</a> 或
        <a href="/ops/udi">药监 UDI</a> 登记并核验补充证据，再记录对应批次或原件位置。</p>}
      {feedback && <Alert showIcon type={feedback.type} title={feedback.text} className="association-feedback" />}
      <Form layout="vertical" form={form}>
        <Form.Item name="note" label="处理依据" rules={[{ required: true, whitespace: true, message: "请填写处理依据" }]}>
          <Input.TextArea rows={3} maxLength={1000} showCount placeholder={item.status === "pending"
            ? "填写核对范围、确认依据或驳回原因" : "填写补证记录或撤销原因"} />
        </Form.Item>
      </Form>
      <Space wrap>
        {available.map(action => <Button key={action} type={action === "publish" ? "primary" : "default"}
          danger={action === "revoke"} disabled={busy || (action === "publish" && !inspected?.eligible)}
          onClick={() => void decide(action)}>{actionLabels[action]}</Button>)}
      </Space>
    </Card>
    <Card size="small" title="审核与发布记录">
      <List locale={{ emptyText: "暂无处理记录" }} dataSource={item.events}
        renderItem={event => <List.Item>
          <div><strong>{actionLabels[event.action]}</strong> · {event.operator} · {new Date(event.date).toLocaleString("zh-CN")}
            <div>{event.action === "blocked" ? blockedNotes[event.note] ?? event.note : event.note}</div>
          </div>
        </List.Item>} />
    </Card>
  </div>;
}

const initial = new URLSearchParams(location.search);
const initialDirection = initial.get("direction") === "udi" ? "udi" : "nhsa";
const incomingRecord = initial.get("record") || "";
const directions: { key: AssociationDirection; title: string }[] = [
  { key: "nhsa", title: "医保待关联" }, { key: "udi", title: "UDI 待关联" }
];

function App() {
  const [direction, setDirection] = useState<AssociationDirection>(initialDirection);
  const [filters, setFilters] = useState({ status: initial.has("id") || incomingRecord ? "all" : "pending", q: "" });
  const [cursors, setCursors] = useState([""]);
  const [id, setId] = useState(initial.get("id") ?? "");
  const [revision, setRevision] = useState(0);
  const [focus, setFocus] = useState(incomingRecord);
  const detail = useRef<HTMLElement>(null);
  const held = useRef<AssociationMatter | undefined>(undefined);
  const refresh = () => setRevision(value => value + 1);
  const current = cursors.length;
  const query = new URLSearchParams({ direction, status: filters.status, q: filters.q,
    after: cursors.at(-1) ?? "", record: focus });
  const list = useData<AssociationQueue>(api + "?" + query, revision);
  const unresolved = !!focus && !!list?.data && !list.data.focus && !id;
  const selected = id || (focus ? list?.data?.focus : list?.data?.items[0]?.id) || "";
  const response = useData<AssociationMatter>(selected ? api + "/" + encodeURIComponent(selected) : null, revision);
  if (response?.data) held.current = response.data;
  const data = response?.data ?? (held.current?.id === selected ? held.current : undefined);
  useEffect(() => {
    if (!id && selected) setId(selected);
    if (focus && list?.data?.focus) setFocus("");
  }, [list, focus, id, selected]);
  useEffect(() => {
    const state = new URLSearchParams({ direction });
    if (id) state.set("id", id);
    if (focus) state.set("record", focus);
    history.replaceState(null, "", base + "?" + state);
  }, [direction, id, focus]);
  function open(id: string) {
    setId(id);
    setFocus("");
    if (matchMedia("(max-width: 850px)").matches) detail.current?.scrollIntoView({ block: "start" });
    detail.current?.focus({ preventScroll: true });
  }
  function change(next: Partial<typeof filters>) {
    setId("");
    setFocus("");
    setCursors([""]);
    setFilters({ ...filters, ...next });
  }
  return <ConfigProvider locale={locale} button={{ autoInsertSpace: false }} theme={{ token: {
    colorPrimary: "#1765c5", borderRadius: 9, colorText: "#182537", colorBorder: "#d6e0ec",
    fontFamily: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
  }, components: { Table: { headerBg: "#eaf0f6" } } }}>
    <header className="nhsa-header">
      <a href="/ops/nhsa" className="nhsa-brand"><img src="/ops/nhsa/assets/english-short-light.svg" width="84" height="38" alt="Jie Lab" /></a>
      <span>采集治理</span>
      <nav aria-label="运营导航"><a href="/ops/nhsa">医保采集数据</a><a href="/ops/udi">药监 UDI</a>
        <a href={base} aria-current="page">编码关联审核</a>
        <a href="/ops/master">分类主数据</a><a href="/ops/options">品规选项</a><a href="/ops">价格复核</a><a href="/ops/materials">产品资料</a></nav>
    </header>
    <main className="nhsa-main">
      <div className="nhsa-heading"><Typography.Title level={1}>编码关联审核</Typography.Title>
        {origin && <Button href={new URL("/catalog/search", origin).href} target="_blank" rel="noreferrer">打开客户查询</Button>}
      </div>
      <div className="association-grid">
        <aside aria-label="审核队列">
          <Card size="small" title={<h2>关联队列</h2>}>
            <Space wrap className="association-directions">
              {directions.map(({ key, title }) => <Button key={key} size="small" type={direction === key ? "primary" : "default"}
                aria-pressed={direction === key} onClick={() => {
                  if (key === direction) return;
                  setDirection(key);
                  setCursors([""]);
                  setFocus("");
                  if ((key === "udi" && !data?.dis.length) || (key === "nhsa" && id.startsWith("udi_"))) setId("");
                }}>{title}</Button>)}
            </Space>
            <Form layout="vertical" key={direction} initialValues={{ q: filters.q, status: filters.status }}
              onFinish={values => change({ q: values.q ?? "", status: values.status })}>
              <Form.Item label="搜索审核队列" name="q">
                <Input allowClear maxLength={200} placeholder="编码、品规或系统 ID" />
              </Form.Item>
              <Form.Item label="状态" name="status">
                <Select options={[{ value: "all", label: "全部状态" }, ...Object.entries(statusLabels)
                  .map(([value, label]) => ({ value, label }))]} />
              </Form.Item>
              <Button htmlType="submit">筛选</Button>
            </Form>
            {list?.data ? <>
              <List dataSource={list.data.items} rowKey="id" locale={{ emptyText: "暂无符合条件的事项" }}
                renderItem={row => <List.Item>
                  <Button className="association-item" type="text" onClick={() => open(row.id)} aria-pressed={row.id === selected}>
                    <span><strong>{[row.model, row.specification].filter(Boolean).join(" · ") || row.name}</strong><Status value={row.status} />
                      {row.udi_source_status === "pending" && <Tag color="orange">UDI 来源待复核</Tag>}</span>
                    <code>{direction === "udi" ? row.dis.join(" · ") : row.code}</code>
                    <small>{row.id}</small>
                  </Button>
                </List.Item>} />
              <div className="association-pager">
                <span className="nhsa-muted" role="status">第 {current} 页 · 共 {list.data.total} 条</span>
                {(list.data.next || current > 1) && <Pagination size="small" simple={{ readOnly: true }} current={current}
                  pageSize={pageSize} total={Math.max((current - 1) * pageSize + list.data.items.length + Number(!!list.data.next), current)}
                  onChange={page => {
                    if (page > current && !list.data?.next) return;
                    setId("");
                    setCursors(page < current ? cursors.slice(0, -1) : [...cursors, list.data!.next!]);
                  }} />}
              </div>
            </> : <ReadState error={list?.error} retry={refresh} label="正在读取审核队列…" />}
          </Card>
        </aside>
        <section aria-label="审核事项详情" ref={detail} tabIndex={-1}>
          {unresolved ? <Alert type="warning" showIcon title={list?.data?.total ? "该采集记录涉及多个候选范围" : "此采集记录暂无可打开的审核事项"}
            description={list?.data?.total ? "请选择左侧要核对的范围。" : "请核对该批次的确认状态，或调整筛选返回队列。"} /> :
            response?.error ? <ReadState error={response.error} retry={refresh} label="" /> :
            data ? <Review key={data.id} item={data} direction={direction} refresh={refresh} /> :
            selected ? <ReadState retry={refresh} label="正在读取审核事项…" /> :
            <Card><Empty description="请选择审核事项" /></Card>}
        </section>
      </div>
    </main>
  </ConfigProvider>;
}

createRoot(root).render(<App />);
