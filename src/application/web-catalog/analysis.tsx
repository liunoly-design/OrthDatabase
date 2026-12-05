import { Alert, Button, Card, Collapse, ConfigProvider, Empty, Input, Spin, Tag } from "antd";
import locale from "antd/locale/zh_CN";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { IndexedPolicy, PolicyCitation, PolicyIndexDirectory } from "../../../contracts/policy-analysis-v1.d.ts";
import type { VerifiedAnalysisAnswer } from "../../../contracts/verified-analysis-v1.d.ts";
import type { WebAccess } from "../../../contracts/web-access-v1.d.ts";
import { policyVersionUrl } from "../../policy-display.ts";
import { catalogTheme } from "../../web-ant-theme.ts";
import { revalidateRestoredPage } from "./web-account-client.ts";
import { VerifiedData } from "./verified-analysis.tsx";

const root = document.getElementById("catalog-web")!;
const access = root.dataset.webAccess ? JSON.parse(root.dataset.webAccess) as WebAccess : undefined;
const canReadPolicies = !access || !!access.permissions?.policies;
const canReadPrices = !!(access?.permissions?.catalog && access.permissions.price_history);
const api = "/api/v1/analysis";
const examples = [
  ...(canReadPolicies ? ["国家对人工关节接续采购的指导执行时间？", "湖南和福建分别什么时候执行？"] : []),
  ...(canReadPrices ? ["比较青海和河北骨科创伤河南十二省联盟首轮 185294 的中选价，各有多少条？"] : []),
  ...(canReadPrices && access?.permissions?.procurement ? ["湖北 GH-HD2024-1 有哪些可比降幅样本？"] : [])
];
const versionExamples = ["何时执行？", "哪些医疗机构适用？"];
const aspects = { time: "时间", institutions: "适用机构", related: "相关原文" };
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
type Selection = Pick<IndexedPolicy, "id" | "policy_id">;
type DirectoryPage = { items: IndexedPolicy[]; has_more: boolean };
type Turn = { question: string; answer: VerifiedAnalysisAnswer; versionId?: string };

function selectedFromUrl(): Selection | undefined {
  const search = new URLSearchParams(location.search);
  const policy_id = search.get("policy") ?? "";
  const id = search.get("version") ?? "";
  return uuid.test(policy_id) && uuid.test(id) ? { policy_id, id } : undefined;
}

function Evidence({ citation }: { citation: PolicyCitation }) {
  return <li className="analysis-evidence">
    <div className="analysis-fact"><Tag color="blue">{citation.region}</Tag><strong>{aspects[citation.aspect]}</strong></div>
    <blockquote>{citation.excerpt}</blockquote>
    <a href={citation.path} target="_blank" rel="noopener noreferrer">查看原文段落 · {citation.section} ↗</a>
    <small>{[citation.title, citation.round, citation.version_label, citation.published_date].filter(Boolean).join(" · ")}</small>
  </li>;
}

function Conversation({ selection }: { selection?: Selection }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState("");
  const [error, setError] = useState<{ message: string; retry?: boolean }>();
  const request = useRef<AbortController | undefined>(undefined);
  const input = useRef<React.ComponentRef<typeof Input.TextArea>>(null);
  const feed = useRef<HTMLDivElement>(null);
  const lastTurn = useRef<HTMLDivElement>(null);
  const wasComposing = useRef(false);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(value: string) {
    const text = value.trim();
    if (!text || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    wasComposing.current = document.activeElement?.id === "analysis-question";
    setQuestion(text);
    setPending(text);
    setError(undefined);
    try {
      const response = await fetch(api + "/agent/questions", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: text,
          previous_questions: turns.filter(turn => (turn.answer.citations.length || turn.answer.analysis) && turn.versionId === selection?.id)
            .slice(-8).map(turn => turn.question),
          version: selection
        })
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        setTurns([]);
        setError({ message: response.status === 401 ? "请登录后再提问。" :
          "当前账号缺少回答本问题所需的访问权限。" });
        return;
      }
      const answer: VerifiedAnalysisAnswer = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (answer.mode !== "agent") throw new Error("question");
        setError({ message: answer.message, retry: true });
        return;
      }
      setTurns([...turns, { question: text, answer, versionId: selection?.id }]);
      setQuestion("");
    } catch {
      if (!controller.signal.aborted) setError({ message: "暂时无法完成问答，请重试本次提问。", retry: true });
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setPending("");
      }
    }
  }

  useEffect(() => {
    const conversation = feed.current;
    const turn = lastTurn.current;
    if (conversation && (pending || error)) conversation.scrollTop = conversation.scrollHeight;
    else if (conversation && turn) {
      conversation.scrollTop += turn.getBoundingClientRect().top - conversation.getBoundingClientRect().top;
    }
    if (!pending && wasComposing.current) {
      if (document.activeElement === document.body) input.current?.focus({ preventScroll: true });
      wasComposing.current = false;
    }
  }, [pending, turns.length, error]);

  function reset() {
    request.current?.abort();
    request.current = undefined;
    setTurns([]);
    setQuestion("");
    setPending("");
    setError(undefined);
    input.current?.focus();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(question);
  }

  return <Card className="analysis-chat" title={<h2>{selection ? "政策问答" : "数据与政策问答"}</h2>}
    extra={<Button onClick={reset} disabled={!turns.length && !pending && !question}>新对话</Button>}>
    <div className="analysis-feed" ref={feed} tabIndex={0} role="log" aria-label="问答记录" aria-live="polite">
      {!turns.length && !pending && !error && <div className="analysis-examples">
        {(selection ? versionExamples : examples).map(example =>
          <Button key={example} onClick={() => void submit(example)}>{example}</Button>)}
      </div>}
      {turns.map(({ question, answer }, index) => <div className="analysis-turn" key={index}
        ref={index === turns.length - 1 ? lastTurn : undefined}>
        <p className="analysis-question">{question}</p>
        <div className="analysis-answer">
          {answer.status === "answered" ? <p>{answer.message}</p>
            : <Alert type={answer.status === "insufficient" ? "warning" : "info"} showIcon title={answer.message} />}
          {answer.analysis && <VerifiedData data={answer.analysis} />}
          {answer.citations.length > 0 && <ol>{answer.citations.map(citation => <Evidence citation={citation}
            key={citation.path + ":" + citation.aspect} />)}</ol>}
        </div>
      </div>)}
      {pending && <div className="analysis-turn"><p className="analysis-question">{pending}</p>
        <div role="status" className="analysis-answer"><Spin size="small" /> 正在核对资料…</div>
      </div>}
      {error && <Alert type="error" showIcon title={error.message}
        action={error.retry ? <Button onClick={() => void submit(question)}>重试</Button> : undefined} />}
    </div>
    <form className="analysis-composer" onSubmit={handleSubmit}>
      <label htmlFor="analysis-question">{selection ? "就目录中选中的政策版本提问" : "输入问题"}</label>
      <div>
        <Input.TextArea id="analysis-question" ref={input} value={question} maxLength={300} rows={2}
          onChange={event => setQuestion(event.target.value)} readOnly={!!pending}
          placeholder={selection ? "例如 何时执行？" : "例如 湖南和福建的执行时间有何区别？"}
          onPressEnter={event => {
            if (event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void submit(question);
          }} />
        <Button type="primary" htmlType="submit" loading={!!pending} disabled={!question.trim()}>提问</Button>
      </div>
      <p className="catalog-muted"><a href="/catalog/search">查耗材和报价</a> · <a href="/policies">查阅政策原文</a></p>
    </form>
  </Card>;
}

function useIndexResource<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>({ path });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(api + path, { signal: controller.signal }).then(async result => {
      if (result.status === 404) throw new Error("该版本暂未有可查看的公开索引。");
      if (!result.ok) throw new Error("暂时无法加载文件索引。");
      return await result.json() as T;
    }).then(data => {
      if (!controller.signal.aborted) setState({ path, data });
    }, (error: Error) => {
      if (!controller.signal.aborted) setState({ path, error: error.message });
    });
    return () => controller.abort();
  }, [path, attempt]);
  return { ...(state.path === path ? state : {}), retry: () => {
    setState({ path }); setAttempt(value => value + 1);
  } };
}

function DirectoryDetail({ selection, close }: { selection: Selection; close: () => void }) {
  const { data, error, retry } = useIndexResource<PolicyIndexDirectory>("/files/" + selection.policy_id + "/versions/" + selection.id);
  const [sectionPage, setSectionPage] = useState(1);
  const [selected, setSelected] = useState("");
  const size = 10;
  useEffect(() => { document.getElementById("analysis-close-directory")?.focus({ preventScroll: true }); }, []);
  return <>
    <Button id="analysis-close-directory" onClick={close}>返回文件目录</Button>
    {error ? <Alert type="error" showIcon title={error} action={<Button onClick={retry}>重试</Button>} />
      : !data ? <p role="status"><Spin size="small" /> 正在读取分段…</p> : <>
        <h3>{data.title}</h3>
        <p className="catalog-muted">{data.version_label} · {data.current_version ? "最新公开版" : "历史公开版"}</p>
        <p className="catalog-muted">索引 {data.index_version} · {data.run_id}</p>
        <a href={policyVersionUrl(data)} target="_blank" rel="noopener noreferrer">阅读本版全文 ↗</a>
        <h3>分段目录</h3>
        <ul className="analysis-segments">{data.segments.slice((sectionPage - 1) * size, sectionPage * size).map(segment =>
          <li key={segment.paragraph_id}><Button type="link" aria-expanded={selected === segment.paragraph_id}
            onClick={() => setSelected(selected === segment.paragraph_id ? "" : segment.paragraph_id)}>
            {segment.paragraph_id} · {segment.section_title}
          </Button>
          {selected === segment.paragraph_id && <div className="analysis-index-entry">
            <p>{segment.body}</p><a href={policyVersionUrl(data) + "#" + segment.paragraph_id}
              target="_blank" rel="noopener noreferrer">打开原文段落 ↗</a>
          </div>}</li>)}</ul>
        <div className="analysis-page-actions">
          <Button size="small" disabled={sectionPage === 1} onClick={() => setSectionPage(sectionPage - 1)}>上一页</Button>
          <Button size="small" disabled={sectionPage * size >= data.segments.length}
            onClick={() => setSectionPage(sectionPage + 1)}>下一页</Button>
        </div>
      </>}
  </>;
}

function FileDirectory({ selected, setSelected }: { selected?: Selection; setSelected: (selection?: Selection) => void }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const result = useIndexResource<DirectoryPage>("/files?" + new URLSearchParams({ page: String(page), q: query }));
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!selected && returnFocus.current) {
      document.getElementById("analysis-search-files")?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [selected]);
  function select(file?: Selection) {
    const next = file ? "?" + new URLSearchParams({ policy: file.policy_id, version: file.id }) : "";
    history.replaceState(null, "", "/analysis" + next);
    returnFocus.current = !file;
    setSelected(file);
  }
  return <aside aria-label="文件目录">
    <Collapse defaultActiveKey={["files"]} items={[{ key: "files", label: <h2>文件目录</h2>, children:
      <div className="analysis-directory">
        {selected ? <DirectoryDetail key={selected.id} selection={selected} close={() => select()} />
          : <>
            <Input.Search id="analysis-search-files" aria-label="搜索索引文件" placeholder="搜标题、地区或文号" allowClear
              defaultValue={query} maxLength={200} onSearch={value => { setQuery(value); setPage(1); }} />
            {result.error ? <Alert type="error" showIcon title={result.error}
              action={<Button onClick={result.retry}>重试</Button>} />
              : !result.data ? <p role="status"><Spin size="small" /> 正在读取文件目录…</p>
              : !result.data.items.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配的公开索引" />
              : <ul className="analysis-files">{result.data.items.map(file => <li key={file.id}>
                <small>{file.region} · {file.published_date}</small>
                <Button type="link" onClick={() => select(file)}>{file.title}</Button>
              </li>)}</ul>}
            <div className="analysis-page-actions">
              {page > 1 && <Button size="small" onClick={() => setPage(page - 1)}>上一页</Button>}
              {result.data?.has_more && <Button size="small" onClick={() => setPage(page + 1)}>下一页</Button>}
            </div>
          </>}
      </div> }]} />
  </aside>;
}

function PolicyAnalysis() {
  const [selected, setSelected] = useState<Selection | undefined>(() => canReadPolicies ? selectedFromUrl() : undefined);
  return <div className={canReadPolicies ? "analysis-layout" : undefined}>
    <Conversation selection={selected} />{canReadPolicies && <FileDirectory selected={selected} setSelected={setSelected} />}
  </div>;
}

if (root.dataset.webAccess) revalidateRestoredPage();
createRoot(root).render(<ConfigProvider theme={catalogTheme} locale={locale} button={{ autoInsertSpace: false }} csp={{ nonce: root.dataset.styleNonce }}>
  <header className="catalog-query-hero analysis-header">
    <h1>AI 分析</h1>
  </header>
  <PolicyAnalysis />
</ConfigProvider>);
