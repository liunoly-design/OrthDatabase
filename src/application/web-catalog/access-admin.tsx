import { Alert, Button, Card, ConfigProvider, Pagination } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { WebAccessAdminPanel, WebAccessAudit, WebAccessGroup, WebFeature, WebGuestLimits } from "../../../contracts/web-access-v1.d.ts";
import { webFeatureLabels } from "../../web-access-labels.ts";
import { catalogTheme } from "../../web-ant-theme.ts";
import { AccountRequestError, accountJson, accountRequest, revalidateRestoredPage } from "./web-account-client.ts";

const features = Object.keys(webFeatureLabels) as WebFeature[];
const timestamp = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", timeZone: "Asia/Shanghai" });
const auditLabels = { group_create: "创建用户组", group_update: "修改用户组", group_member: "变更所属组", guest_limits: "修改游客额度" };
type Save = (path: string, method: "POST" | "PUT", body: object) => Promise<boolean>;

function GroupEditor({ group, save, busy }: { group?: WebAccessGroup; save: Save; busy: boolean }) {
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const permissions = Object.fromEntries(features.map(feature => [feature, data.has(feature)]));
    const done = await save(group ? "/groups/" + group.id : "/groups", group ? "PUT" : "POST", { name: data.get("name"), permissions });
    if (done && !group) form.reset();
  }
  return <form className="access-editor" onSubmit={submit}>
    <fieldset disabled={busy}>
      <legend>{group ? "编辑用户组" : "新增用户组"}</legend>
      <label>用户组名称 <input name="name" required maxLength={60} defaultValue={group?.name} /></label>
      <div className="access-checks">{features.map(feature => <label key={feature}>
        <input type="checkbox" name={feature} defaultChecked={group?.permissions[feature] ?? false} /> {webFeatureLabels[feature]}
      </label>)}</div>
      <Button type="primary" htmlType="submit" disabled={busy}>{group ? "保存用户组" : "创建用户组"}</Button>
    </fieldset>
  </form>;
}

function GuestEditor({ limits, save, busy }: { limits: WebGuestLimits; save: Save; busy: boolean }) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save("/guest-limits", "PUT", { page_size: Number(data.get("page_size")), archive_limit: Number(data.get("archive_limit")) });
  }
  return <form className="access-editor" onSubmit={submit}>
    <fieldset disabled={busy}>
      <legend>游客额度</legend>
      <div className="access-inline">
        <label>首屏条数 <input name="page_size" type="number" min={1} max={100} required defaultValue={limits.page_size} /></label>
        <label>档案额度 <input name="archive_limit" type="number" min={0} max={100} required defaultValue={limits.archive_limit} /></label>
        <Button type="primary" htmlType="submit" disabled={busy}>保存游客额度</Button>
      </div>
    </fieldset>
  </form>;
}

function AccountGroup({ account, groups, save, busy }: {
  account: WebAccessAdminPanel["accounts"][number]; groups: WebAccessGroup[]; save: Save; busy: boolean;
}) {
  const [group, setGroup] = useState(account.group_id);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save("/accounts/" + account.id, "PUT", { group_id: group });
  }
  return <form className="access-inline" onSubmit={submit}>
    <select aria-label={account.display_name + "的用户组"} value={group} disabled={busy} onChange={event => setGroup(event.target.value)}>
      {groups.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
    </select>
    <Button htmlType="submit" disabled={busy || group === account.group_id}>保存归组</Button>
  </form>;
}

function accessValue(value: WebAccessAudit["before"]) {
  if (!value) return "—";
  if ("page_size" in value) return `首屏 ${value.page_size} 条 · 档案 ${value.archive_limit} 个`;
  if ("group_id" in value) return <span title={value.group_id}>{value.name}</span>;
  return <>{value.name}<br />{features.map(feature => `${webFeatureLabels[feature]} ${value.permissions[feature] ? "开" : "关"}`).join(" · ")}</>;
}

function AccessAdmin() {
  const [panel, setPanel] = useState<WebAccessAdminPanel>();
  const [groupId, setGroupId] = useState<string>();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: query, page: String(page), audit_page: String(auditPage) });
    accountRequest<WebAccessAdminPanel>("/admin?" + params, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setPanel(result);
    }, error => {
      if (!controller.signal.aborted) {
        setPanel(undefined);
        setFeedback({ type: "error", text: error instanceof AccountRequestError && [401, 403].includes(error.status)
          ? "当前会话已无应用管理权限，请重新登录或联系管理员。" : "权限配置暂时无法读取，请重试。" });
      }
    });
    return () => controller.abort();
  }, [query, page, auditPage, revision]);

  const save: Save = async (path, method, body) => {
    if (busy) return false;
    setBusy(true);
    setFeedback(undefined);
    try {
      await accountRequest("/admin" + path, accountJson(method, body));
      setAuditPage(1);
      setRevision(value => value + 1);
      setFeedback({ type: "success", text: "已保存，下一次请求生效。" });
      return true;
    } catch (error) {
      const messages = { duplicate_group_name: "已有同名用户组。", access_target_missing: "账号或用户组已不可用，请刷新。",
        admin_required: "当前账号暂无应用管理权限。", invalid_access_config: "请检查输入的名称、用户组和额度。" };
      const code = error instanceof AccountRequestError ? error.code : "";
      setFeedback({ type: "error", text: Object.hasOwn(messages, code)
        ? messages[code as keyof typeof messages] : "暂时无法保存，请重试。" });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const group = panel?.groups.find(item => item.id === (groupId ?? panel.groups[0]?.id));
  return <div className="access-admin">
    <nav className="catalog-return" aria-label="当前位置"><a href="/account">返回用户中心</a></nav>
    <h1>应用权限管理</h1>
    {feedback && <Alert showIcon type={feedback.type} title={feedback.text}
      action={!panel && <Button onClick={() => { setFeedback(undefined); setRevision(value => value + 1); }}>重试</Button>} />}
    {!panel && !feedback && <p role="status">正在读取权限配置…</p>}
    {panel && <>
      <div className="access-settings">
        <Card size="small">
          <label>选择用户组 <select value={group?.id ?? ""} disabled={busy} onChange={event => setGroupId(event.target.value)}>
            {panel.groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            <option value="">新增用户组</option>
          </select></label>
          <GroupEditor key={JSON.stringify(group)} group={group} save={save} busy={busy} />
        </Card>
        <Card size="small"><GuestEditor key={JSON.stringify(panel.guest_limits)} limits={panel.guest_limits} save={save} busy={busy} /></Card>
      </div>
      <Card size="small">
        <h2>应用用户归组</h2>
        <form className="access-inline" onSubmit={event => {
          event.preventDefault();
          setQuery(String(new FormData(event.currentTarget).get("q") ?? "").trim());
          setPage(1);
        }}>
          <label>搜索用户 <input name="q" type="search" maxLength={100} placeholder="显示名称或账号 ID" /></label>
          <Button htmlType="submit">查询</Button>
        </form>
        <div className="access-table-wrap"><table className="access-table">
          <thead><tr><th scope="col">账号</th><th scope="col">所属用户组</th></tr></thead>
          <tbody>{panel.accounts.map(account => <tr key={account.id}>
            <th scope="row">{account.display_name}{account.admin && " · 应用管理员"}<br /><small>{account.id}</small></th>
            <td><AccountGroup key={account.group_id} account={account} groups={panel.groups} save={save} busy={busy} /></td>
          </tr>)}{!panel.accounts.length && <tr><td colSpan={2}>暂无匹配的应用账号</td></tr>}</tbody>
        </table></div>
        {panel.accounts_total > panel.page_size && <Pagination current={page} onChange={setPage}
          total={panel.accounts_total} pageSize={panel.page_size} showSizeChanger={false} />}
      </Card>
      <Card size="small">
        <h2>权限变更记录</h2>
        <div className="access-table-wrap"><table className="access-table access-audit">
          <thead><tr>{["时间（北京时间）", "操作人", "操作", "变更前", "变更后"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{panel.audit.map(entry => <tr key={entry.id}>
            <td><time dateTime={entry.changed_at}>{timestamp.format(new Date(entry.changed_at))}</time></td>
            <td title={entry.actor_id}>{entry.actor_name}</td>
            <td title={entry.target_id ?? undefined}>{auditLabels[entry.action]}</td>
            <td>{accessValue(entry.before)}</td><td>{accessValue(entry.after)}</td>
          </tr>)}{!panel.audit.length && <tr><td colSpan={5}>暂无变更记录</td></tr>}</tbody>
        </table></div>
        {panel.audit_total > panel.page_size && <Pagination current={auditPage} onChange={setAuditPage}
          total={panel.audit_total} pageSize={panel.page_size} showSizeChanger={false} />}
      </Card>
    </>}
  </div>;
}

const root = document.getElementById("catalog-web")!;
revalidateRestoredPage();
createRoot(root).render(<ConfigProvider locale={zhCN} theme={catalogTheme} csp={{ nonce: root.dataset.styleNonce }}
  button={{ autoInsertSpace: false }}><AccessAdmin /></ConfigProvider>);
