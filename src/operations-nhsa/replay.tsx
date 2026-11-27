import { Alert, Button, Card, ConfigProvider, Descriptions, Drawer, Empty, Form, Input, Select, Space, Table, Tag, Typography } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { catalogTheme } from "../web-ant-theme.ts";

const root = document.getElementById("replay-root")!;
const api = "/ops/replay/data/batches";
const initial = new URLSearchParams(location.search);
const states = { blocked: "已阻断", candidate: "候选", published: "已公开" };
const colors = { blocked: "warning", candidate: "processing", published: "success" } as const;
type Batch = { id: string; mapping_version: string; created_at: string };
type Count = { group: string; original: number; recognized: number; duplicate: number; candidate: number; blocked: number; published: number };
type Row = { ordinal: number; group: string; code: string; name: string; company: string; category: string; location: string;
  status: keyof typeof states; reason: string; version: string; target_id: string | null; duplicate_of: number | null;
  customer_path: string | null; operator_path: string | null };
type Detail = Row & { fields: [string, string][]; targets: { index: number; field: string; object: string; position: string }[];
  source: { key: string; sha256: string; md5: string; advertised_md5: string | null; url: string; notice: string | null; version: string } };
type Page = { rows: Row[]; next_after: number | null };

function useReplayData<T>(path: string | null, revision: number): { data?: T; error?: string } {
  const key = path + "@" + revision;
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    fetch(api + path, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("读取失败（" + response.status + "）");
      return await response.json() as T;
    }).then(data => {
      if (!controller.signal.aborted) setResult({ key, data });
    }, (error: Error) => {
      if (!controller.signal.aborted) setResult({ key, error: error.message });
    });
    return () => controller.abort();
  }, [path, key]);
  return result?.key === key ? result : {};
}

function RecordDetail({ data, batchPath, select }: { data: Detail; batchPath: string; select: (ordinal: number) => void }) {
  const targets = new Map(data.targets.map(target => [target.index, target]));
  const customer = data.customer_path && root.dataset.applicationOrigin
    ? new URL(data.customer_path, root.dataset.applicationOrigin).href : null;
  return <Space orientation="vertical" style={{ width: "100%" }}>
    <Alert title={states[data.status]} description={data.reason} type={data.status === "candidate" ? "info" : colors[data.status]} showIcon />
    <Descriptions column={1} size="small" items={[
      { label: "标识原值", children: data.code || "—" },
      { label: "原件定位", children: data.location },
      { label: "批次／记录版本", children: data.source.version + "／" + data.version },
      { label: "目标对象 ID", children: data.target_id || "—" },
      { label: "留档 SHA-256", children: <code>{data.source.sha256}</code> },
      { label: "公告／实收 MD5", children: <code>{data.source.advertised_md5 ?? "未公布"} / {data.source.md5}</code> }
    ]} />
    <Space wrap>
      <a href={api + batchPath + "/originals/" + data.source.key}>下载留档原件</a>
      <a href={data.source.url} target="_blank" rel="noreferrer">来源页面／原件</a>
      {data.source.notice && <a href={data.source.notice} target="_blank" rel="noreferrer">发布公告</a>}
      {data.operator_path && <a href={data.operator_path} target="_blank" rel="noreferrer">打开正式治理记录</a>}
      {customer && <a href={customer} target="_blank" rel="noreferrer">查看客户页面</a>}
      {data.duplicate_of && <Button type="link" onClick={() => select(data.duplicate_of!)}>查看首条记录</Button>}
    </Space>
    <Table size="small" rowKey="index" aria-label="原字段与业务落点" pagination={false} scroll={{ x: 580 }}
      dataSource={data.fields.map(([label, value], index) => ({ label, value, index }))}
      columns={[
        { title: "原字段", dataIndex: "label", width: 140 },
        { title: "原值", dataIndex: "value", render: value => <span className="field-value">{value || "—"}</span> },
        { title: "业务字段／对象／客户落点", width: 220, render: (_, { index }) => {
          const target = targets.get(index);
          return target ? [target.field, target.object, target.position].join(" · ")
            : data.fields[index][1] ? "映射未声明落点" : "原件字段为空";
        } }
      ]} />
  </Space>;
}

function Replay() {
  const [revision, retry] = useState(0);
  const [chosen, choose] = useState(initial.get("batch"));
  const [selected, select] = useState<number | null>(Number(initial.get("row")) || null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [cursors, setCursors] = useState([0]);
  const batches = useReplayData<{ batches: Batch[]; groups: Record<string, string> }>("", revision);
  const groups = Object.entries(batches.data?.groups ?? {});
  const batch = batches.data?.batches.find(item => item.id === chosen) ?? batches.data?.batches[0];
  const path = batch ? "/" + batch.id : null;
  const query = new URLSearchParams({ ...filters, after: String(cursors.at(-1)) });
  const counts = useReplayData<{ counts: Count[]; current_27: { code: string; version: string; customer_path: string }[] }>(path, revision);
  const page = useReplayData<Page>(path && path + "/rows?" + query, revision);
  const detail = useReplayData<Detail>(path && selected ? path + "/rows/" + selected : null, revision);
  const error = batches.error ?? counts.error ?? page.error;
  return <><header className="nhsa-header"><a className="nhsa-brand" href="/ops">
    <img src="/ops/nhsa/assets/english-short-light.svg" width="95" height="30" alt="Jie Lab" /></a><span>采集治理</span>
    <nav aria-label="治理导航"><a href="/ops">价格复核</a><a href="/ops/nhsa">医保采集</a><a href="/ops/udi">药监 UDI</a>
    <a href="/ops/file-index">LLM 文件处理</a><a aria-current="page" href="/ops/replay">混合来源回放</a></nav></header>
    <main className="nhsa-main"><div className="nhsa-heading"><Typography.Title level={1}>混合来源回放</Typography.Title></div>
    {error && <Alert type="error" title={error} action={<Button onClick={() => retry(revision + 1)}>重试</Button>} />}
    {batch ? <>
      <Card size="small">
        <div className="field-batch"><label htmlFor="replay-batch">采集批次</label>
          <Select id="replay-batch" value={batch.id} options={batches.data?.batches.map(item => ({
            value: item.id, label: new Date(item.created_at).toLocaleString("zh-CN") + " · " + item.id.slice(0, 12)
          }))} onChange={value => { choose(value); select(null); setCursors([0]); }} /></div>
        <p className="nhsa-muted">映射版本 {batch.mapping_version}。识别和重复可与处理状态重叠。每条原记录有一个处理状态。</p>
        {counts.data && <p><Space wrap>
          <span>已核现行 27 位（沿用已核公开记录） {counts.data.current_27.length} 条</span>
          {root.dataset.applicationOrigin && counts.data.current_27.map(item => <a key={item.code} target="_blank" rel="noreferrer"
            href={new URL(item.customer_path, root.dataset.applicationOrigin).href}>{item.code}</a>)}
        </Space></p>}
        <Table<Count> size="small" rowKey="group" pagination={false} scroll={{ x: 710 }} loading={!counts.data && !error}
          dataSource={counts.data?.counts} columns={[
            { title: "来源组", dataIndex: "group", render: value => batches.data?.groups[value] },
            { title: "原件记录", dataIndex: "original" }, { title: "已识别", dataIndex: "recognized" },
            { title: "重复", dataIndex: "duplicate" }, { title: "候选", dataIndex: "candidate" },
            { title: "已阻断", dataIndex: "blocked" }, { title: "已公开", dataIndex: "published" }
          ]} />
      </Card>
      <Card title="原始记录" size="small">
        <Form className="nhsa-filters replay-filters" layout="vertical" onFinish={(values: Record<string, string>) => {
          setFilters(Object.fromEntries(Object.entries(values).flatMap(([key, value]) => value?.trim() ? [[key, value.trim()]] : [])));
          setCursors([0]);
        }}>
          <Form.Item label="来源组" name="group"><Select allowClear options={groups.map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Form.Item label="关键词" name="q"><Input placeholder="名称／企业／分类" /></Form.Item>
          <Form.Item label="完整标识" name="code"><Input /></Form.Item>
          <Form.Item label="分类" name="category"><Input /></Form.Item>
          <Form.Item label="记录版本" name="version"><Input /></Form.Item>
          <Form.Item label="处理状态" name="status"><Select allowClear options={Object.entries(states).map(([value, label]) => ({ value, label }))} /></Form.Item>
          <Button htmlType="submit" type="primary" aria-label="筛选">筛选</Button>
        </Form>
        <Table<Row> size="small" rowKey="ordinal" pagination={false} scroll={{ x: 1050 }} loading={!page.data && !error}
          dataSource={page.data?.rows} columns={[
            { title: "来源组", dataIndex: "group", render: value => batches.data?.groups[value] },
            { title: "标识／名称", render: (_, row) => <Button type="link" className="nhsa-record-link"
              onClick={() => select(row.ordinal)}>{row.code || row.name || row.location}</Button> },
            { title: "企业", dataIndex: "company" }, { title: "分类", dataIndex: "category" },
            { title: "原件定位", dataIndex: "location" },
            { title: "状态", render: (_, row) => <Tag color={colors[row.status]}>{states[row.status]}</Tag> }
          ]} />
        <Space className="nhsa-pagination">
          <Button disabled={cursors.length === 1} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</Button>
          <span aria-live="polite">第 {cursors.length} 页</span>
          <Button disabled={!page.data?.next_after} onClick={() => setCursors([...cursors, page.data!.next_after!])}>下一页</Button>
        </Space>
      </Card>
    </> : !error && (batches.data ? <Empty description="暂无回放批次" /> : <p role="status">正在读取回放批次…</p>)}
    <Drawer title="原始字段与落点" size="min(760px, 100vw)" open={selected !== null} onClose={() => select(null)}>
      {detail.data && path ? <RecordDetail data={detail.data} batchPath={path} select={select} />
        : detail.error ? <Alert type="error" title={detail.error} action={<Button onClick={() => retry(revision + 1)}>重试</Button>} />
        : <p role="status">正在读取原始字段…</p>}
    </Drawer></main></>;
}

createRoot(root).render(<ConfigProvider theme={catalogTheme} locale={locale}><Replay /></ConfigProvider>);
