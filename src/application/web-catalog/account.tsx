import { Alert, Button, Card, ConfigProvider, Empty, Form, Input, Pagination, Spin } from "antd";
import locale from "antd/locale/zh_CN";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { PolicyFavoritePage, WebAccount, WebSession } from "../../../contracts/web-account-v1.d.ts";
import type { WebAccess } from "../../../contracts/web-access-v1.d.ts";
import { accountReturnPath } from "../account-return-path.ts";
import { catalogTheme } from "../../web-ant-theme.ts";
import { AccountRequestError, accountJson, accountRequest, revalidateRestoredPage, sessionExpired } from "./web-account-client.ts";

type SessionView = { phase: "loading" | "error" | "expired" } | { phase: "ready"; session: WebSession };
const noSession: WebSession = { enabled: true, account: null };
const root = document.getElementById("catalog-web")!;
const pageAccess = root.dataset.webAccess ? JSON.parse(root.dataset.webAccess) as Omit<WebAccess, "guest_limits"> : undefined;

function requestedReturnPath() {
  return accountReturnPath(new URLSearchParams(location.search).get("next"));
}

function SignIn({ onLogin }: { onLogin: (session: WebSession) => void }) {
  const [form] = Form.useForm<{ key: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function login({ key }: { key: string }) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const session = await accountRequest<WebSession>("/session", accountJson("POST", { key: key.trim() }));
      form.resetFields();
      const next = requestedReturnPath();
      if (next) location.assign(next);
      else onLogin(session);
    } catch (failure) {
      setError(failure instanceof AccountRequestError && failure.code === "invalid_key"
        ? "访问密钥无效，请核对后重试。" : "登录暂未完成，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  return <Card className="account-login">
    <h2>登录</h2>
    <Form form={form} method="post" layout="vertical" onFinish={login} disabled={busy}>
      <Form.Item name="key" label="访问密钥" rules={[{ required: true, whitespace: true, message: "请输入单独签发给你的访问密钥。" }]}>
        <Input type="password" maxLength={80} autoComplete="current-password" spellCheck={false}
          placeholder="输入访问密钥" />
      </Form.Item>
      <Button htmlType="submit" type="primary" aria-label="登录" loading={busy}>登录</Button>
    </Form>
    {error && <Alert className="account-feedback" type="error" showIcon title={error} />}
  </Card>;
}

function Profile({ account, onExpired, onLogout }: { account: WebAccount; onExpired: () => void; onLogout: () => void }) {
  const [form] = Form.useForm<{ display_name: string }>();
  const [busy, setBusy] = useState<"save" | "logout">();
  const [feedback, setFeedback] = useState<{ type: "error" | "success"; text: string }>();
  async function save(values: { display_name: string }) {
    if (busy) return;
    setBusy("save");
    setFeedback(undefined);
    try {
      const changed = await accountRequest<WebAccount>("/profile", accountJson("PATCH", values));
      form.setFieldsValue({ display_name: changed.display_name });
      setFeedback({ type: "success", text: "显示名称已保存。" });
    } catch (failure) {
      if (sessionExpired(failure)) onExpired();
      else setFeedback({ type: "error", text: failure instanceof AccountRequestError && failure.status === 400
        ? "请输入 1–60 个不含控制字符的字符。" : "显示名称暂未保存，请重试。" });
    } finally {
      setBusy(undefined);
    }
  }
  async function logout() {
    if (busy) return;
    setBusy("logout");
    setFeedback(undefined);
    try {
      await accountRequest<void>("/session", { method: "DELETE" });
      onLogout();
    } catch {
      setFeedback({ type: "error", text: "退出暂未完成，请重试。" });
    } finally {
      setBusy(undefined);
    }
  }
  return <Card className="account-profile">
    <div className="account-section-heading">
      <h2>个人资料</h2>
      <Button onClick={logout} aria-label="退出登录" loading={busy === "logout"} disabled={busy === "save"}>退出登录</Button>
    </div>
    <Form form={form} method="post" layout="vertical" initialValues={{ display_name: account.display_name }}
      onFinish={save} disabled={!!busy}>
      <Form.Item name="display_name" label="显示名称" rules={[
        { required: true, whitespace: true, message: "请输入显示名称。" },
        { validator: (_, value: string | undefined) => !value || Array.from(value.trim()).length <= 60
          ? Promise.resolve() : Promise.reject(new Error("显示名称最多 60 个字符。")) }
      ]}>
        <Input autoComplete="nickname" maxLength={120} />
      </Form.Item>
      <Button htmlType="submit" type="primary" aria-label="保存显示名称" loading={busy === "save"}>保存显示名称</Button>
    </Form>
    {feedback && <Alert className="account-feedback" type={feedback.type} showIcon title={feedback.text} />}
  </Card>;
}

function Favorites({ onExpired }: { onExpired: () => void }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PolicyFavoritePage>();
  const [revision, setRevision] = useState(0);
  const [removing, setRemoving] = useState("");
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    accountRequest<PolicyFavoritePage>("/favorites?page=" + page, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(result.total / result.page_size));
        if (page > lastPage) setPage(lastPage);
        else setData(result);
      }, failure => {
        if (controller.signal.aborted) return;
        if (sessionExpired(failure)) onExpired();
        else setError("政策收藏暂不可读取，请重试。");
      });
    return () => controller.abort();
  }, [page, revision, onExpired]);

  async function remove(policyId: string) {
    if (!data || removing) return;
    setRemoving(policyId);
    setError("");
    setUpdated("");
    try {
      await accountRequest<void>("/favorites/" + policyId, { method: "DELETE" });
      heading.current?.focus();
      setData(undefined);
      setPage(Math.min(page, Math.max(1, Math.ceil((data.total - 1) / data.page_size))));
      setRevision(value => value + 1);
      setUpdated("已取消收藏。");
    } catch (failure) {
      if (sessionExpired(failure)) onExpired();
      else setError("取消收藏暂未完成，请重试。");
    } finally {
      setRemoving("");
    }
  }

  return <Card>
    <div className="account-section-heading">
      <h2 ref={heading} tabIndex={-1}>政策收藏</h2><Button href="/policies">浏览政策</Button>
    </div>
    {error && <Alert className="account-feedback" type="error" showIcon title={error}
      action={!data && <Button onClick={() => { setError(""); setRevision(value => value + 1); }}>重试</Button>} />}
    {updated && <p role="status" className="account-feedback">{updated}</p>}
    {!data && !error && <p className="account-feedback" role="status"><Spin size="small" /> 正在读取收藏…</p>}
    {data && (data.items.length
      ? <ul className="account-favorites">
        {data.items.map(item => <li key={item.policy_id}>
          {item.state === "published" ? <a href={"/policies/" + item.policy_id}>{item.title}</a>
            : <span className="catalog-muted">政策已撤回或暂不可读</span>}
          <Button onClick={() => { void remove(item.policy_id); }} loading={removing === item.policy_id}
            disabled={!!removing && removing !== item.policy_id}
            aria-label={item.title ? "取消收藏 " + item.title : "取消收藏"}>取消收藏</Button>
        </li>)}
      </ul>
      : <Empty description={data.total ? "此页无收藏" : "尚未收藏政策"} />)}
    {data && data.total > data.page_size && <Pagination className="account-pages" align="end" current={page}
      total={data.total} pageSize={data.page_size} showSizeChanger={false} disabled={!!removing}
      onChange={value => { setData(undefined); setError(""); setPage(value); }} />}
  </Card>;
}

function MiniBinding({ onExpired }: { onExpired: () => void }) {
  const [eligibility, setEligibility] = useState<{ enabled: boolean; eligible: boolean }>();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    accountRequest<{ enabled: boolean; eligible: boolean }>("/mini-binding", { signal: controller.signal })
      .then(setEligibility, () => {});
    return () => controller.abort();
  }, []);
  if (!eligibility?.enabled) return null;
  async function generate() {
    setCode("");
    setError("");
    setBusy(true);
    try {
      const binding = await accountRequest<{ code: string }>("/mini-binding", { method: "POST" });
      setCode(binding.code);
    } catch (failure) {
      if (sessionExpired(failure)) onExpired();
      else setError("暂时无法生成绑定码，请重试。");
    } finally {
      setBusy(false);
    }
  }
  return <Card>
    <h2>绑定微信小程序</h2>
    {eligibility.eligible ? <>
      <p>首次绑定时，生成一次性绑定码，并在小程序账号页粘贴。绑定码最多有效 5 分钟，请仅在自己的微信中使用。</p>
      <Button onClick={generate} loading={busy}>生成绑定码</Button>
      {code && <Input className="account-feedback" aria-label="小程序绑定码" value={code} readOnly
        onFocus={event => event.target.select()} />}
      {error && <Alert className="account-feedback" type="error" showIcon title={error} />}
    </> : <p>请先使用已验证邮箱的应用账号登录。</p>}
  </Card>;
}

function AccountCenter() {
  const [view, setView] = useState<SessionView>({ phase: "loading" });
  const [retry, setRetry] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const expired = useCallback(() => {
    setView({ phase: "expired" });
    heading.current?.focus();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    accountRequest<WebSession>("/session", { signal: controller.signal }).then(session => {
      if (!controller.signal.aborted) setView({ phase: "ready", session });
    }, failure => {
      if (!controller.signal.aborted) setView({ phase: sessionExpired(failure) ? "expired" : "error" });
    });
    return () => controller.abort();
  }, [retry]);

  const account = view.phase === "ready" ? view.session.account : null;
  const returnPath = requestedReturnPath();
  const authLinks = "?" + new URLSearchParams({ next: returnPath ?? "/account" });
  return <div className="account-center">
    <header className="catalog-query-hero"><h1 ref={heading} tabIndex={-1}>用户中心</h1></header>
    {view.phase === "loading" && <p role="status"><Spin size="small" /> 正在检查登录状态…</p>}
    {view.phase === "error" && <Alert type="error" showIcon title="登录状态暂不可读取。"
      action={<Button onClick={() => { setView({ phase: "loading" }); setRetry(retry + 1); }}>重试</Button>} />}
    {view.phase === "expired" && <Alert type="warning" showIcon title="登录已失效，请重新登录。" />}
    {view.phase === "ready" && !view.session.enabled && <Alert type="info" showIcon title="此环境尚未启用 Web 登录。" />}
    {account && <>
      {pageAccess?.group && <div className="account-section-heading">
        <span className="catalog-muted">所属用户组 {pageAccess.group.name}</span>
        {pageAccess.admin && <Button href="/account/access">应用权限管理</Button>}
      </div>}
      <Profile key={account.id} account={account} onExpired={expired}
        onLogout={() => {
          setView({ phase: "ready", session: noSession });
          heading.current?.focus();
        }} />
      <MiniBinding key={"mini-" + account.id} onExpired={expired} />
      {pageAccess?.permissions?.policies !== false && <Favorites key={"favorites-" + account.id} onExpired={expired} />}
    </>}
    {(view.phase === "expired" || (view.phase === "ready" && view.session.enabled && !account)) &&
      <>
        <div className="account-return">
          <Button href={"/login" + authLinks} type="primary">邮箱登录</Button>
          <Button href={"/register" + authLinks}>邮箱注册</Button>
        </div>
        <SignIn onLogin={session => {
          if (session.account) { location.reload(); return; }
          setView({ phase: "ready", session });
          heading.current?.focus();
        }} />
      </>}
    {!account && <div className="account-return">
      {returnPath && returnPath !== "/account" && <Button href={returnPath}>
        {returnPath.startsWith("/policies/") ? "返回政策正文" : "返回原页面"}
      </Button>}
      <Button href="/catalog/search">继续查询耗材</Button>
    </div>}
  </div>;
}

revalidateRestoredPage();
createRoot(root).render(<ConfigProvider locale={locale} csp={{ nonce: root.dataset.styleNonce }}
  button={{ autoInsertSpace: false }} theme={catalogTheme}><AccountCenter /></ConfigProvider>);
