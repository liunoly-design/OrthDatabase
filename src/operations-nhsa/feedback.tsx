import { Alert, Button, Card, ConfigProvider, Descriptions, Drawer, Empty, Form, Input, Select, Space, Spin, Tag } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  feedbackKinds, feedbackNoteLimit, feedbackStatuses, type FeedbackDetail, type FeedbackKind,
  type FeedbackStatus, type FeedbackSummary
} from "../feedback-contract.ts";
import { catalogTheme } from "../web-ant-theme.ts";

const mount = document.getElementById("feedback-root");
const applicationOrigin = mount?.dataset.applicationOrigin;
const itemsUrl = "/ops/feedback/data/items";
const statusColors = { open: "gold", reviewing: "processing", resolved: "success" };
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const statusOptions = Object.entries(feedbackStatuses).map(([value, label]) => ({ value, label }));
const kindOptions = Object.entries(feedbackKinds).map(([value, label]) => ({ value, label }));

type Queue = { items: FeedbackSummary[]; next: string | null };
type QueueFilters = { kind?: FeedbackKind; status?: FeedbackStatus };
type StatusFields = { status: FeedbackStatus; note: string };

function useFeedbackData<T>(path: string, revision: number): { data?: T; error?: string } {
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    const abort = new AbortController();
    fetch(path, { signal: abort.signal }).then(async response => {
      const next = response.ok ? { data: await response.json() as T } :
        { error: response.status === 404 ? "找不到该条反馈。" : "暂时无法读取反馈。" };
      if (!abort.signal.aborted) setResult({ path, revision, ...next });
    }).catch(() => {
      if (!abort.signal.aborted) setResult({ path, revision, error: "暂时无法读取反馈。" });
    });
    return () => abort.abort();
  }, [path, revision]);
  return result?.path === path && result.revision === revision ? result : {};
}

function StatusTag({ status }: { status: FeedbackStatus }) {
  return <Tag color={statusColors[status]}>{feedbackStatuses[status]}</Tag>;
}

function DateTime({ value }: { value: string }) {
  return <time dateTime={value}>{date.format(new Date(value))}</time>;
}

function Detail({ id, onChange }: { id: string; onChange: () => void }) {
  const [refresh, setRefresh] = useState(0);
  const [form] = Form.useForm<StatusFields>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ success: boolean; text: string }>();
  const inFlight = useRef(false);
  const path = itemsUrl + "/" + id;
  const result = useFeedbackData<FeedbackDetail>(path, refresh);
  const item = result.data;
  const reload = () => setRefresh(value => value + 1);

  async function save(fields: StatusFields) {
    if (!item || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setMessage(undefined);
    try {
      const response = await fetch(path + "/status", {
        method: "POST", headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({ ...fields, revision: item.revision })
      });
      if (response.status === 409) {
        setMessage({ success: false, text: "状态已更新。请核对最新记录后再登记。" });
        reload();
        onChange();
      } else if (response.status === 204) {
        form.resetFields();
        setMessage({ success: true, text: "处理状态已保存。" });
        reload();
        onChange();
      } else {
        setMessage({ success: false, text: "暂时无法保存，请重试。" });
      }
    } catch {
      setMessage({ success: false, text: "暂时无法确认是否保存，请重试。" });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (result.error) return <Alert showIcon type="error" title={result.error} action={<Button onClick={reload}>重试</Button>} />;
  if (!item) return <p role="status"><Spin size="small" /> 正在读取反馈…</p>;
  const source = applicationOrigin ? new URL(item.customer_path, applicationOrigin).href : null;
  return <div className="feedback-detail">
    <Descriptions column={1} size="small" items={[
      { key: "type", label: "反馈类型", children: feedbackKinds[item.kind] },
      { key: "status", label: "当前状态", children: <StatusTag status={item.status} /> },
      { key: "created", label: "提交时间", children: <DateTime value={item.submitted_at} /> },
      { key: "message", label: "反馈说明", children: <div className="feedback-text">{item.message}</div> },
      { key: "evidence", label: "访客提供的依据线索", children: <div className="feedback-text">{item.evidence ?? "未提供"}</div> },
      { key: "origin", label: "回查定位", children: <code>{item.customer_path}</code> }
    ]} />
    <Space wrap>
      {source && <a href={source} target="_blank" rel="noopener noreferrer">{"filters" in item.context || item.context.page === "price-code" ? "回查原查询" : "查看原价格"}</a>}
      {item.review_path && <a href={item.review_path} target="_blank" rel="noopener noreferrer">查看价格依据与版本</a>}
    </Space>
    <Card size="small" title="登记处理">
      {message && <Alert showIcon type={message.success ? "success" : "error"} title={message.text} />}
      <Form name="feedback-status" form={form} layout="vertical" onFinish={save} requiredMark={false} disabled={saving}>
        <Form.Item name="status" label="处理状态" rules={[
          { required: true, message: "请选择处理状态。" },
          { validator: (_, value) => value === item.status ? Promise.reject(new Error("请选择新的处理状态。")) : Promise.resolve() }
        ]}>
          <Select virtual={false} placeholder="选择处理状态" options={statusOptions.filter(option => option.value !== item.status)} />
        </Form.Item>
        <Form.Item name="note" label="处理说明" rules={[{ required: true, whitespace: true, message: "请填写处理说明。" }]}>
          <Input.TextArea rows={3} maxLength={feedbackNoteLimit} showCount />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={saving}>保存处理状态</Button>
      </Form>
    </Card>
    <Card size="small" title="处理记录">
      {item.history.length ? <ol className="feedback-history">{item.history.map(entry => <li key={entry.revision}>
        <Space wrap><StatusTag status={entry.status} /><span>{entry.operator}</span><DateTime value={entry.recorded_at} /></Space>
        <p className="feedback-text">{entry.note}</p>
      </li>)}</ol> : <p className="nhsa-muted">暂无处理记录。</p>}
    </Card>
  </div>;
}

function FeedbackQueue() {
  const [refresh, setRefresh] = useState(0);
  const [filters, setFilters] = useState<QueueFilters>({});
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const query = new URLSearchParams();
  if (filters.kind) query.set("kind", filters.kind);
  if (filters.status) query.set("status", filters.status);
  if (cursors.length) query.set("after", cursors.at(-1)!);
  const result = useFeedbackData<Queue>(itemsUrl + "?" + query, refresh);
  const reload = () => setRefresh(value => value + 1);

  return <>
    <header className="nhsa-header">
      <a className="nhsa-brand" href="/ops"><img src="/ops/nhsa/assets/english-short-light.svg" width="95" height="30" alt="Jie Lab" /></a>
      <span>采集治理</span>
      <nav aria-label="治理导航"><a href="/ops">价格复核</a><a href="/ops/nhsa">医保采集</a>
        <a href="/ops/feedback" aria-current="page">用户反馈</a></nav>
    </header>
    <main className="nhsa-main feedback-main">
      <div className="nhsa-heading"><h1 className="ant-typography">用户反馈</h1><Button onClick={reload}>刷新</Button></div>
      <Card size="small">
        <Form<QueueFilters> name="feedback-filters" className="nhsa-filters feedback-filters" layout="vertical" onFinish={values => { setFilters(values); setCursors([]); }}>
          <Form.Item name="kind" label="反馈类型"><Select virtual={false} allowClear placeholder="全部类型" options={kindOptions} /></Form.Item>
          <Form.Item name="status" label="处理状态"><Select virtual={false} allowClear placeholder="全部状态" options={statusOptions} /></Form.Item>
          <Button type="primary" htmlType="submit">筛选</Button>
        </Form>
      </Card>
      <Card title="反馈列表" size="small">
        {result.error ? <Alert showIcon type="error" title={result.error} action={<Button onClick={reload}>重试</Button>} />
          : !result.data ? <p role="status"><Spin size="small" /> 正在读取反馈列表…</p>
          : result.data.items.length ? <ul className="feedback-queue">
            {result.data.items.map(item => <li key={item.id}>
              <span className="feedback-item-meta"><strong>{feedbackKinds[item.kind]}</strong><StatusTag status={item.status} />
                <DateTime value={item.submitted_at} /></span>
              <Button onClick={() => setSelected(item.id)} aria-label={feedbackKinds[item.kind] + " · 查看反馈"}>查看反馈</Button>
            </li>)}
          </ul> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的反馈" />}
        {(cursors.length > 0 || result.data?.next) && <Space wrap className="feedback-pager">
          <Button onClick={() => setCursors(cursors.slice(0, -1))} disabled={!cursors.length}>上一页</Button>
          <span>第 {cursors.length + 1} 页</span>
          <Button onClick={() => { if (result.data?.next) setCursors([...cursors, result.data.next]); }}
            disabled={!result.data?.next}>下一页</Button>
        </Space>}
      </Card>
      <Drawer title="反馈详情" open={Boolean(selected)} onClose={() => setSelected(null)} size="min(100vw, 640px)">
        {selected && <Detail key={selected} id={selected} onChange={reload} />}
      </Drawer>
    </main>
  </>;
}

if (mount) createRoot(mount).render(<ConfigProvider locale={zhCN} theme={catalogTheme} button={{ autoInsertSpace: false }}>
  <FeedbackQueue />
</ConfigProvider>);
