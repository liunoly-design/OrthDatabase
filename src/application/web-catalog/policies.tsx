import { catalogTheme } from "../../web-ant-theme.ts";
import { Alert, Button, Card, ConfigProvider, Descriptions, Empty, Form, Input, Pagination, Select, Spin, Tag } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PolicyArchiveReference, PolicyDetail, PolicyListItem, PolicySearch } from "../../../contracts/policy-library-v1.d.ts";
import { policyDates, policyEffectLabels, policyIssuerLabels, policyVersionUrl } from "../../policy-display.ts";
import { AccountRequestError, accountRequest, revalidateRestoredPage } from "./web-account-client.ts";

const root = document.getElementById("catalog-web")!;
const api = "/api/v1";
const listPath = "/policies";
const readingVersion = location.pathname !== listPath && location.pathname !== listPath + "/";
const params = new URLSearchParams(location.search);
const keys = ["q", "region", "category", "level", "effect", "page"];
const filters = new URLSearchParams([...params].filter(([key]) => keys.includes(key)));
const filterSuffix = filters.size ? "?" + filters : "";

function PolicyFilters({ result }: { result: PolicySearch }) {
  const region = filters.get("region") ?? "";
  const category = filters.get("category") ?? "";
  type Fields = { q: string; region: string; category: string; level: string; effect: string };
  const options = (values: string[], selected: string, all: string) => [
    { value: "", label: all },
    ...[...new Set([...values, selected].filter(Boolean))].map(value => ({ value, label: value }))
  ];
  function submit(values: Fields) {
    const next = new URLSearchParams(Object.entries(values).filter(([, value]) => value.trim()));
    if (next.get("effect") === "active") next.delete("effect");
    location.assign(listPath + (next.size ? "?" + next : ""));
  }
  return <Card className="policy-search-card">
    <Form<Fields> className="policy-search" layout="vertical" aria-label="搜索政策文件"
      initialValues={{
        q: filters.get("q") ?? "", region, category, level: filters.get("level") ?? "", effect: filters.get("effect") ?? "active"
      }} onFinish={submit}>
      <Form.Item label="政策关键词" name="q">
        <Input maxLength={200} placeholder="搜标题、正文、文号或轮次" allowClear />
      </Form.Item>
      <Form.Item label="地区" name="region">
        <Select options={options(result.regions, region, "全部地区")} virtual={false} />
      </Form.Item>
      <Form.Item label="产品分类" name="category">
        <Select options={options(result.categories, category, "全部分类")} virtual={false} />
      </Form.Item>
      <Form.Item label="发文层级" name="level">
        <Select options={[{ value: "", label: "全部层级" }, ...Object.entries(policyIssuerLabels).map(([value, label]) => ({ value, label }))]}
          virtual={false} />
      </Form.Item>
      <Form.Item label="效力" name="effect">
        <Select options={Object.entries(policyEffectLabels).map(([value, label]) => ({ value, label }))} virtual={false} />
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
  const partial = item.effect === "active" && item.partially_expired;
  return <div className="policy-tags">
    <Tag color="blue">{item.region}</Tag>
    {item.issuer_level && <Tag>{policyIssuerLabels[item.issuer_level]}</Tag>}
    {item.provincial_forwarding && <Tag color="geekblue">省级转发</Tag>}
    <Tag color={partial ? "gold" : item.effect === "active" ? "green" : undefined}>
      {partial ? "部分失效" : policyEffectLabels[item.effect]}
    </Tag>
    {(item.applicable_categories ?? [item.category]).map(category => <Tag key={category}>{category}</Tag>)}
  </div>;
}

type FavoriteStatus = "loading" | "guest" | "expired" | "saved" | "unsaved" | "disabled" | "unavailable" | "error";

function PolicyFavorite({ policyId }: { policyId: string }) {
  const endpoint = "/favorites/" + policyId;
  const [status, setStatus] = useState<FavoriteStatus>("loading");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; type: "error" | "success" }>();
  const next = location.pathname + location.search + location.hash;
  const signIn = "/account?" + new URLSearchParams({ next });

  useEffect(() => {
    const controller = new AbortController();
    accountRequest<{ saved: boolean }>(endpoint, { signal: controller.signal }).then(({ saved }) => {
      if (!controller.signal.aborted) setStatus(saved ? "saved" : "unsaved");
    }, failure => {
      if (controller.signal.aborted) return;
      const code = failure instanceof AccountRequestError ? failure.code : "";
      setStatus(code === "login_required" ? "guest" : code === "session_expired" ? "expired"
        : code === "login_disabled" ? "disabled" : "error");
    });
    return () => controller.abort();
  }, [endpoint, retry]);

  async function toggle() {
    if (busy) return;
    const remove = status === "saved";
    setBusy(true);
    setFeedback(undefined);
    try {
      await accountRequest<void>(endpoint, { method: remove ? "DELETE" : "PUT" });
      setStatus(remove ? "unsaved" : "saved");
      setFeedback({ type: "success", text: remove ? "已取消收藏。" : "已收藏，可在用户中心回访。" });
    } catch (failure) {
      if (failure instanceof AccountRequestError && failure.status === 401) setStatus("expired");
      else if (failure instanceof AccountRequestError && failure.code === "policy_unavailable") setStatus("unavailable");
      else setFeedback({ type: "error", text: "收藏状态暂未更新，请重试。" });
    } finally {
      setBusy(false);
    }
  }

  if (status === "loading") return <p className="account-feedback catalog-muted" role="status">正在读取收藏状态…</p>;
  if (status === "disabled") return null;
  if (status === "guest") return <div className="account-feedback"><Button href={signIn}>登录后收藏</Button></div>;
  if (status === "expired") return <Alert className="account-feedback" type="warning" showIcon
    title="登录已失效，请重新登录。" action={<Button href={signIn}>重新登录</Button>} />;
  if (status === "unavailable") return <Alert className="account-feedback" type="warning" showIcon title="政策已撤回或暂不可读。" />;
  if (status === "error") return <Alert className="account-feedback" type="error" showIcon title="收藏状态暂不可读取。"
    action={<Button onClick={() => { setStatus("loading"); setRetry(value => value + 1); }}>重试</Button>} />;
  const action = status === "saved" ? "取消收藏" : "收藏政策";
  return <div className="policy-favorite account-feedback">
    <Button aria-label={action} onClick={toggle} loading={busy}>{action}</Button>
    {feedback && (feedback.type === "success" ? <span role="status">{feedback.text}</span>
      : <Alert type="error" showIcon title={feedback.text} />)}
  </div>;
}

function PolicyReferenceLinks({ reference }: { reference: PolicyArchiveReference }) {
  return <span className="policy-actions">
    <a href={reference.source_url} target="_blank" rel="noopener noreferrer">{reference.title}（官网 ↗）</a>
    {reference.path && <a href={reference.path}>查看归档版本</a>}
  </span>;
}

function PolicyValidity({ assessment, as_of }: Pick<PolicyDetail, "assessment" | "as_of">) {
  if (!assessment || (!assessment.effective_basis && !assessment.expiry_basis && !assessment.partial_expiries.length)) return null;
  return <section className="policy-transcript" aria-labelledby="policy-validity">
    <h2 id="policy-validity">效力依据</h2>
    {assessment.effective_from && assessment.effective_basis && <p>生效 <time dateTime={assessment.effective_from}>{assessment.effective_from}</time>
      {assessment.open_ended && " · 开放期限"} · <a href={assessment.effective_basis.source_url} target="_blank" rel="noopener noreferrer">
        {assessment.effective_basis.text}</a></p>}
    {assessment.expires_on && assessment.expiry_basis && <p>整份失效 <time dateTime={assessment.expires_on}>{assessment.expires_on}</time>
      {" · "}<a href={assessment.expiry_basis.source_url} target="_blank" rel="noopener noreferrer">{assessment.expiry_basis.text}</a></p>}
    {assessment.partial_expiries.length > 0 && <>
      <h3>部分失效条款与地区</h3>
      <ul className="policy-expiries">{assessment.partial_expiries.map((entry, index) => <li key={index}>
        <strong>{entry.clause}</strong>
        {entry.paragraph_id && <> · <a href={"#" + entry.paragraph_id}>定位原段落</a></>}
        <div>{entry.region} · {entry.expires_on > as_of ? "将于 " : ""}
          <time dateTime={entry.expires_on}>{entry.expires_on}</time> 起失效</div>
        <div>依据 <a href={entry.basis.source_url} target="_blank" rel="noopener noreferrer">{entry.basis.text}</a></div>
        <div>后续文件 <PolicyReferenceLinks reference={entry.subsequent} /></div>
      </li>)}</ul>
    </>}
  </section>;
}

function PolicyArticle({ item }: { item: PolicyDetail }) {
  const versionPath = policyVersionUrl(item);
  const headings = item.paragraphs.filter(part => part.heading);
  const [citedParagraph, setCitedParagraph] = useState("");
  useEffect(() => {
    function locateParagraph() {
      const id = location.hash.slice(1);
      const paragraph = /^p-\d+$/.test(id) ? document.getElementById(id) : null;
      setCitedParagraph(paragraph?.id ?? "");
      paragraph?.scrollIntoView();
    }
    locateParagraph();
    window.addEventListener("hashchange", locateParagraph);
    return () => window.removeEventListener("hashchange", locateParagraph);
  }, [item.id]);
  const facts = [
    { key: "issuer", label: "发文机关", children: item.assessment?.issuer ?? "待核" },
    { key: "doc", label: "发文字号", children: item.document_number ?? "—" },
    { key: "region", label: "适用地区", children: item.region },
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
        {item.assessment?.forwarded_from && <div><strong>转发原文</strong><PolicyReferenceLinks reference={item.assessment.forwarded_from} /></div>}
        <p className="policy-summary">{item.summary}</p>
        <div className="policy-actions">
          <Button type="primary" href={item.source_url} target="_blank" rel="noopener noreferrer">查看官方原文 ↗</Button>
          <Button href={api + versionPath + "/markdown"} download>下载 Markdown</Button>
          <Button href={"/analysis?" + new URLSearchParams({ policy: item.policy_id, version: item.id })}>查看文件索引</Button>
          {item.attachments.length > 0 && <Button href="#policy-attachments">查看原附件</Button>}
        </div>
        <PolicyFavorite policyId={item.policy_id} />
        <PolicyValidity assessment={item.assessment} as_of={item.as_of} />
        <section className="policy-transcript" aria-labelledby="policy-body">
          <h2 id="policy-body">政策正文</h2>
          {item.paragraphs.map(part => {
            const Element = part.heading ? "h3" : "p";
            return <Element key={part.id} id={part.id} data-cited={part.id === citedParagraph || undefined}>{part.text}</Element>;
          })}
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
  const [needsLogin, setNeedsLogin] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(api + (readingVersion ? location.pathname : listPath + filterSuffix), { signal: controller.signal })
      .then(async response => {
        if (response.status === 401) {
          if (!controller.signal.aborted) setNeedsLogin(true);
          throw new Error("请登录后查看政策文件。");
        }
        if (response.status === 403) throw new Error("当前账号暂无政策文件访问权限。");
        if (response.status === 404) throw new Error("政策已撤回或暂不可读。");
        if (response.status === 400) throw new Error("请核对政策搜索条件。");
        if (!response.ok) throw new Error("政策文件暂不可读取，请稍后重试。");
        return response.json();
      }).then(setData, (failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [retry]);
  if (error) return <div className="policy-status"><Alert type="error" showIcon title={error} action={
    <div className="policy-actions">{needsLogin
      ? <Button href={"/login?" + new URLSearchParams({ next: location.pathname + location.search + location.hash })}>登录</Button>
      : <Button onClick={() => { setError(""); setRetry(retry + 1); }}>重试</Button>}
      <Button href={listPath}>政策列表</Button></div>} /></div>;
  if (!data) return <p className="policy-status" role="status"><Spin size="small" /> 正在读取政策文件…</p>;
  return "paragraphs" in data ? <PolicyArticle item={data} /> : <PolicyList result={data} />;
}

revalidateRestoredPage();
createRoot(root).render(<ConfigProvider locale={locale} csp={{ nonce: root.dataset.styleNonce }}
  button={{ autoInsertSpace: false }} theme={catalogTheme}><App /></ConfigProvider>);
