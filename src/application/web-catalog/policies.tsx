import { catalogTheme } from "../../web-ant-theme.ts";
import { Alert, Button, Card, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Tag } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PolicyDetail, PolicyListItem, PolicySearch } from "../../../contracts/policy-library-v1.d.ts";
import { policyDates, policyVersionUrl } from "../../policy-display.ts";

const root = document.getElementById("catalog-web")!;
const api = "/api/v1";
const listPath = "/policies";
const readingVersion = location.pathname !== listPath && location.pathname !== listPath + "/";
const params = new URLSearchParams(location.search);
const keys = ["q", "region", "category", "page"];
const filters = new URLSearchParams([...params].filter(([key]) => keys.includes(key)));
const filterSuffix = filters.size ? "?" + filters : "";

function PolicyFilters({ result }: { result: PolicySearch }) {
  const region = filters.get("region") ?? "";
  const category = filters.get("category") ?? "";
  type Fields = { q: string; region: string; category: string };
  const options = (values: string[], selected: string, all: string) => [
    { value: "", label: all },
    ...[...new Set([...values, selected].filter(Boolean))].map(value => ({ value, label: value }))
  ];
  function submit(values: Fields) {
    const next = new URLSearchParams(Object.entries(values).filter(([, value]) => value.trim()));
    location.assign(listPath + (next.size ? "?" + next : ""));
  }
  return <Card className="policy-search-card">
    <Form<Fields> className="policy-search" layout="vertical" aria-label="搜索政策文件"
      initialValues={{ q: filters.get("q") ?? "", region, category }} onFinish={submit}>
      <Form.Item label="政策关键词" name="q">
        <Input maxLength={200} placeholder="搜标题、正文、文号或轮次" allowClear />
      </Form.Item>
      <Form.Item label="地区" name="region">
        <Select options={options(result.regions, region, "全部地区")} virtual={false} />
      </Form.Item>
      <Form.Item label="产品分类" name="category">
        <Select options={options(result.categories, category, "全部分类")} virtual={false} />
      </Form.Item>
      <div className="policy-actions"><Button type="primary" htmlType="submit">搜索</Button>
        <Button href={listPath}>重置</Button></div>
    </Form>
  </Card>;
}

function PolicyList({ result }: { result: PolicySearch }) {
  const rawPage = filters.get("page");
  const page = rawPage ? Number(rawPage) : 1;
  function showPage(nextPage: number) {
    const next = new URLSearchParams(filters);
    if (nextPage === 1) next.delete("page");
    else next.set("page", String(nextPage));
    location.assign(listPath + (next.size ? "?" + next : ""));
  }
  return <>
    <header className="catalog-query-hero policy-heading">
      <h1>政策文件</h1><a href="/procurement">政策与执行价</a>
    </header>
    <PolicyFilters result={result} />
    <section aria-labelledby="policies-list">
      <div className="catalog-section-head policy-section-head">
        <h2 id="policies-list">政策列表</h2><p className="catalog-muted">共 {result.total} 篇</p>
      </div>
      <Card className="policy-list-card">
        {result.items.length ? result.items.map(item => <article key={item.id} className="policy-row">
          <h3><a href={`${listPath}/${item.policy_id}${filterSuffix}`}>{item.title}</a></h3>
          <PolicyTags item={item} />
          <p>{item.summary}</p>
          <div className="policy-row-meta">
            <span>公开 <time dateTime={item.published_date}>{item.published_date}</time></span>
            {item.document_number && <span>{item.document_number}</span>}
            <span>{item.round}</span>
            {item.listing_date && <span>挂网 {item.listing_date}</span>}
            {item.execution_date && <span>执行 {item.execution_date}</span>}
            {item.guidance_month && <span>指导月份 {item.guidance_month}</span>}
          </div>
        </article>) : <Empty description={page > 1 ? "此页无政策，请返回第一页" : "没有匹配的政策文件"}>
          {page > 1 && <Button onClick={() => showPage(1)}>返回第一页</Button>}
        </Empty>}
        {result.total > result.page_size && result.items.length > 0 &&
          <Pagination className="policy-pager" align="end" current={page} total={result.total} pageSize={result.page_size}
            showSizeChanger={false} responsive onChange={showPage} />}
      </Card>
    </section>
  </>;
}

function PolicyTags({ item }: { item: PolicyListItem }) {
  return <div className="policy-tags"><Tag color="blue">{item.region}</Tag><Tag>{item.category}</Tag></div>;
}

function PolicyArticle({ item }: { item: PolicyDetail }) {
  const versionPath = policyVersionUrl(item);
  const headings = item.paragraphs.filter(part => part.heading);
  useEffect(() => {
    const hash = location.hash.slice(1);
    if (/^p-\d+$/.test(hash)) document.getElementById(hash)?.scrollIntoView();
  }, [item.id]);
  const facts = [
    { key: "doc", label: "发文字号", children: item.document_number ?? "—" },
    { key: "round", label: "采购轮次", children: item.round },
    { key: "version", label: "原件版本", children: item.version_label },
    ...policyDates.filter(([key]) => !!item[key]).map(([key, label]) => ({
      key, label, children: <time dateTime={item[key]!}>{item[key]}</time>
    }))
  ];
  return <>
    <nav className="catalog-return" aria-label="当前位置">
      <a href={listPath + filterSuffix}>返回政策列表</a><span>政策正文</span>
    </nav>
    <div className="policy-article-layout">
      <article className="catalog-panel policy-article" aria-labelledby="policy-title">
        <PolicyTags item={item} />
        <h1 id="policy-title">{item.title}</h1>
        <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={facts} />
        <p className="policy-summary">{item.summary}</p>
        <div className="policy-actions">
          <Button type="primary" href={item.source_url} target="_blank" rel="noopener noreferrer">查看官方原文 ↗</Button>
          <Button href={api + versionPath + "/markdown"} download>下载 Markdown</Button>
          <Button href={"/analysis?" + new URLSearchParams({ policy: item.policy_id, version: item.id })}>查看文件索引</Button>
          {item.attachments.length > 0 && <Button href="#policy-attachments">查看原附件</Button>}
        </div>
        <section className="policy-transcript" aria-labelledby="policy-body">
          <h2 id="policy-body">政策正文</h2>
          {item.paragraphs.map(part => part.heading
            ? <h3 key={part.id} id={part.id}>{part.text}</h3>
            : <p key={part.id} id={part.id}>{part.text}</p>)}
        </section>
        <section id="policy-attachments" className="policy-transcript" aria-labelledby="policy-attachment-heading">
          <h2 id="policy-attachment-heading">原附件</h2>
          {item.attachments.length ? <ul className="policy-attachments">{item.attachments.map(file => <li key={file.id}>
            <strong>{file.name}</strong>
            <div className="policy-actions">
              {file.downloadable && <Button size="small" href={api + versionPath + "/attachments/" + file.id} download>下载原附件</Button>}
              {file.url && <Button size="small" href={file.url} target="_blank" rel="noopener noreferrer">打开官网附件 ↗</Button>}
            </div>
          </li>)}</ul> : <p className="catalog-muted">暂无公开附件</p>}
        </section>
      </article>
      <aside className="policy-side" aria-label="正文目录与版本">
        {headings.length > 0 && <Card title="正文目录"><ul>{headings.map(part =>
          <li key={part.id}><a href={"#" + part.id}>{part.text}</a></li>)}</ul></Card>}
        <Card title="公开版本"><ul>{item.versions.map((version, index) => <li key={version.id}>
          <a href={policyVersionUrl({ ...item, id: version.id }) + filterSuffix}
            aria-current={version.id === item.id ? "page" : undefined}>{version.version_label}</a>
          <small>{version.published_date}{index === 0 ? " · 最新版本" : ""}</small>
        </li>)}</ul></Card>
      </aside>
    </div>
  </>;
}

function App() {
  const [data, setData] = useState<PolicyDetail | PolicySearch>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(api + (readingVersion ? location.pathname : listPath + filterSuffix), { signal: controller.signal })
      .then(async response => {
        if (response.status === 404) throw new Error("该政策版本暂不可访问。");
        if (response.status === 400) throw new Error("请核对政策搜索条件。");
        if (!response.ok) throw new Error("政策文件暂不可读取，请稍后重试。");
        return response.json();
      }).then(setData, (failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [retry]);
  if (error) return <div className="policy-status"><Alert type="error" showIcon title={error} action={
    <div className="policy-actions"><Button onClick={() => { setError(""); setRetry(retry + 1); }}>重试</Button>
      <Button href={listPath}>政策列表</Button></div>} /></div>;
  if (!data) return <p className="policy-status" role="status"><Spin size="small" /> 正在读取政策文件…</p>;
  return "paragraphs" in data ? <PolicyArticle item={data} /> : <PolicyList result={data} />;
}

createRoot(root).render(<ConfigProvider locale={locale} csp={{ nonce: root.dataset.styleNonce }}
  button={{ autoInsertSpace: false }} theme={catalogTheme}><App /></ConfigProvider>);
