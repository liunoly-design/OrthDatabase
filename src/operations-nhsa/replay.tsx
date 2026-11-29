import { Alert, Button, Card, ConfigProvider, Descriptions, Drawer, Empty, Form, Input, Select, Space, Table, Tag, Typography } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { catalogTheme } from "../web-ant-theme.ts";

const root = document.getElementById("replay-root")!;
const initial = new URLSearchParams(location.search);
const streaming = initial.get("mode") === "stream";
const api = "/ops/replay/data/" + (streaming ? "stream/" : "") + "batches";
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

function MixedReplay() {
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
  return <>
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
    </Drawer></>;
}

const intakeStates = { staging: "暂存中／待续跑", interrupted: "已中断", failed: "失败", complete: "已对账" };
const dispositions = { imported: "已导入", duplicate: "重复", missing: "缺证", conflict: "冲突" };
type IntakeSummary = { id: string; publisher: string; version: string; shard: string; state: keyof typeof intakeStates };
type ReceiptFile = { name: string; sha256: string; bytes: number };
type IntakeBatch = {
  state: keyof typeof intakeStates; error: string | null; parser_version: string;
  source: ReceiptFile & { publisher: string; version: string; url: string; notice: string | null;
    md5: string; official_md5: string | null; official_sha256: string | null; checksum: string; scope?: string };
  identifier?: { complete: boolean; reviewer: string | null; review_note: string | null; reviewed_at: string | null };
  records: ReceiptFile & { derived: boolean }; manifest: ReceiptFile;
  shard: { id: string; first: number; last: number; member: string | null };
  source_count: number; expected: number; source_rows: number; next_ordinal: number; next_offset: string;
  imported: number; duplicate: number; missing: number; missing_tail: number; conflict: number;
};
type IntakeListRow = {
  ordinal: number; position: { member?: string; record?: number; sheet?: string; page?: number; row?: number; cell?: string } | null;
  record_key: string | null; disposition: keyof typeof dispositions; reason: string | null;
};
type IntakeDetail = IntakeListRow & { byte_offset: string; byte_length: string; fields: [string, string][] | null;
  prior_batch_id: string | null; prior_ordinal: number | null };

function positionText({ position }: IntakeListRow) {
  if (!position) return "—";
  return [position.member ?? position.sheet ?? (position.page ? "第 " + position.page + " 页" : null),
    position.record ? "第 " + position.record + " 条" : "第 " + position.row + " 行", position.cell].filter(Boolean).join(" · ");
}

function IntakeRowDetail({ data, path }: { data: IntakeDetail; path: string }) {
  const prior = data.prior_batch_id && data.prior_ordinal
    ? "?mode=stream&batch=" + data.prior_batch_id + "&row=" + data.prior_ordinal : null;
  return <Space orientation="vertical" style={{ width: "100%" }}>
    <Descriptions column={1} size="small" items={[
      { label: "处理状态", children: dispositions[data.disposition] },
      { label: "原因", children: data.reason || "—" },
      { label: "原件定位", children: positionText(data) },
      { label: "来源记录键", children: data.record_key || "—" },
      { label: "NDJSON 字节偏移／长度", children: data.byte_offset + " ／ " + data.byte_length }
    ]} />
    <Space wrap><a href={api + path + "/files/records"}>下载记录流</a>{prior && <a href={prior}>查看对照证据</a>}</Space>
    {data.fields && <Table size="small" rowKey="index" pagination={false} scroll={{ x: 500 }}
      dataSource={data.fields.map(([label, value], index) => ({ label, value, index }))}
      columns={[{ title: "原字段", dataIndex: "label", width: 140 },
        { title: "原值", dataIndex: "value", render: value => <span className="field-value">{value || "—"}</span> }]} />}
  </Space>;
}

function StreamIntake() {
  const [revision, refresh] = useState(0);
  const [chosen, choose] = useState(initial.get("batch"));
  const [selected, select] = useState<number | null>(Number(initial.get("row")) || null);
  const [status, setStatus] = useState<string>();
  const [cursors, setCursors] = useState([0]);
  const batches = useReplayData<{ batches: IntakeSummary[] }>("", revision);
  const summaries = batches.data?.batches ?? [];
  const id = chosen ?? summaries[0]?.id;
  const path = id && /^[a-f0-9]{64}$/.test(id) ? "/" + id : null;
  const { data: batch, error: batchError } = useReplayData<IntakeBatch>(path, revision);
  const query = new URLSearchParams({ after: String(cursors.at(-1)), ...(status ? { status } : {}) });
  const page = useReplayData<{ rows: IntakeListRow[]; next_after: number | null }>(path && path + "/rows?" + query, revision);
  const detail = useReplayData<IntakeDetail>(path && selected ? path + "/rows/" + selected : null, revision);
  const error = batches.error ?? batchError ?? page.error;
  const options = summaries.map(item => ({ value: item.id, label: item.publisher + " · " + item.version + " · " + item.shard }));
  if (id && !summaries.some(item => item.id === id)) options.unshift({ value: id, label: batch?.shard.id ?? id });
  return <>
    {error && <Alert type="error" title={error} showIcon />}
    {summaries.length || id ? <Space wrap>
      <label htmlFor="stream-batch">采集批次</label><Select id="stream-batch" value={id} options={options}
        onChange={value => { choose(value); setCursors([0]); select(null); }} />
      <Button onClick={() => refresh(revision + 1)}>刷新</Button>
    </Space> : batches.data && <Empty description="暂无流式采集批次" />}
    {batch && path && <>
      <Card size="small">
        {batch.error && <Alert type="warning" title={batch.error} showIcon />}
        {batch.source.checksum === "mismatch" && <Alert type="warning" title="公告校验值与实收原件不一致" showIcon />}
        <Descriptions size="small" column={1} items={[
          { label: "批次状态", children: intakeStates[batch.state] },
          { label: "发布主体／版本", children: batch.source.publisher + " ／ " + batch.source.version },
          ...(batch.source.scope ? [{ label: "发文或观察范围", children: batch.source.scope }] : []),
          ...(batch.identifier ? [{ label: "标识档案", children: batch.identifier.reviewer
            ? `${batch.identifier.reviewer} · ${batch.identifier.review_note}`
            : batch.identifier.complete ? "已解析，待复核" : "解析中／待续跑" }] : []),
          { label: "解析版本", children: batch.parser_version },
          { label: "分片／预期范围", children: batch.shard.id + " ／ " + batch.shard.first + "–" + batch.shard.last },
          { label: "原包分片", children: batch.shard.member || "见逐条原件定位" },
          { label: "下一记录／字节偏移", children: batch.next_ordinal + " ／ " + batch.next_offset },
          { label: "实收 SHA-256", children: <code>{batch.source.sha256}</code> },
          { label: "公告 SHA-256", children: <code>{batch.source.official_sha256 ?? "未公布"}</code> },
          { label: "公告／实收 MD5", children: <code>{batch.source.official_md5 ?? "未公布"} / {batch.source.md5}</code> },
          { label: "记录流 SHA-256", children: <code>{batch.records.sha256}</code> }
        ]} />
        <Space wrap>
          <a href={api + path + "/files/source"}>下载留档原件（{batch.source.bytes.toLocaleString()} 字节）</a>
          <a href={api + path + "/files/manifest"}>下载登记清单</a>
          {batch.records.derived && <a href={api + path + "/files/records"}>下载派生记录流</a>}
          <a href={batch.source.url} target="_blank" rel="noreferrer">原件地址</a>
          {batch.source.notice && <a href={batch.source.notice} target="_blank" rel="noreferrer">发布公告</a>}
        </Space>
        <p>原件 {batch.source_count} 份 · 预期 {batch.expected} 条 · 已提交 {batch.source_rows} 条 · 已导入 {batch.imported} 条 · 重复 {batch.duplicate} 条 · 缺证 {batch.missing} 条 · 冲突 {batch.conflict} 条</p>
        {batch.missing_tail > 0 && <Alert type="warning" title={`原始记录流缺少序号 ${batch.next_ordinal}–${batch.shard.last}`} />}
      </Card>
      <Card title="逐条对账" size="small">
        <Space wrap><label htmlFor="intake-status">处理状态</label><Select id="intake-status" allowClear virtual={false}
          placeholder="全部状态" value={status}
          options={[...Object.entries(dispositions).map(([value, label]) => ({ value, label })),
            ...(batch.identifier ? [{ value: "review", label: "标识待复核" }] : [])]}
          onChange={value => { setStatus(value); setCursors([0]); }} /></Space>
        <Table<IntakeListRow> size="small" rowKey="ordinal" pagination={false} scroll={{ x: 760 }}
          loading={!page.data && !error} dataSource={page.data?.rows} columns={[
            { title: "记录序号", render: (_, row) => <Button type="link" onClick={() => select(row.ordinal)}>{row.ordinal}</Button> },
            { title: "原件定位", render: (_, row) => positionText(row) },
            { title: "来源记录键", dataIndex: "record_key" },
            { title: "状态", render: (_, row) => dispositions[row.disposition] },
            { title: "原因", dataIndex: "reason" }
          ]} />
        <Space className="nhsa-pagination">
          <Button disabled={cursors.length === 1} onClick={() => setCursors(cursors.slice(0, -1))}>上一页</Button>
          <span aria-live="polite">第 {cursors.length} 页</span>
          <Button disabled={!page.data?.next_after} onClick={() => {
            if (page.data?.next_after) setCursors([...cursors, page.data.next_after]);
          }}>下一页</Button>
        </Space>
      </Card>
    </>}
    <Drawer title="原始记录" size="min(760px, 100vw)" open={selected !== null} onClose={() => select(null)}>
      {detail.data && path ? <IntakeRowDetail data={detail.data} path={path} />
        : detail.error ? <Alert type="error" title={detail.error} />
        : <p role="status">正在读取原始记录…</p>}
    </Drawer>
  </>;
}

function Replay() {
  return <><header className="nhsa-header"><a className="nhsa-brand" href="/ops">
    <img src="/ops/nhsa/assets/english-short-light.svg" width="95" height="30" alt="Jie Lab" /></a><span>采集治理</span>
    <nav aria-label="治理导航"><a href="/ops">价格复核</a><a href="/ops/nhsa">医保采集</a><a href="/ops/udi">药监 UDI</a>
    <a href="/ops/file-index">LLM 文件处理</a><a href="/ops/replay" aria-current={streaming ? undefined : "page"}>混合来源回放</a>
    <a href="/ops/replay?mode=stream" aria-current={streaming ? "page" : undefined}>流式批次</a><a href="/ops/provincial-prices">省级价格</a></nav></header>
    <main className="nhsa-main"><div className="nhsa-heading">
      <Typography.Title level={1}>{streaming ? "流式批次" : "混合来源回放"}</Typography.Title></div>
      {streaming ? <StreamIntake /> : <MixedReplay />}
    </main></>;
}
createRoot(root).render(<ConfigProvider theme={catalogTheme} locale={locale}><Replay /></ConfigProvider>);
