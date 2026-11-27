import { escapeHtml as h } from "../http.ts";
import { operationsPage } from "./layout.ts";

const ledgerPath = "/ops/survey/tasks";
const statusLabels = { unverified: "未核验", verified: "已核验", gap: "有缺口" };
const outcomeLabels = {
  found: "找到公开资料", no_public_material: "在检查范围内查无公开资料",
  access_restricted: "访问受限", needs_follow_up: "待复查"
};

interface SourceEvidence {
  url: string;
  title: string;
  locator: string;
}

interface Check {
  checked_at: string;
  source_title: string;
  source_url: string;
  outcome: keyof typeof outcomeLabels;
  summary: string;
  evidence: SourceEvidence[];
  monitor_run_id: string | null;
  monitor_version_id: string | null;
  monitor_notice_sha256: string | null;
  notice: {
    publisher: string;
    announced_on: string;
    effective_from: string | null;
    locator: string;
    product_list: { version: string; locator: string; availability: "platform_reference_only" };
  } | null;
}

interface Task {
  province_code: string;
  province_name: string;
  round_id: string;
  round_title: string;
  status: keyof typeof statusLabels;
  latest_check: Check | null;
}

interface TaskDetail extends Task {
  checks: Check[];
  leads: { scope_name: string; evidence: SourceEvidence }[];
}

export function surveyTasksPage(tasks: Task[], filters: URLSearchParams) {
  const status = filters.get("status");
  const choices = [["", "全部"], ...Object.entries(statusLabels)].map(([value, label]) => {
    const query = new URLSearchParams(filters);
    if (value) query.set("status", value);
    else query.delete("status");
    const href = query.size ? ledgerPath + "?" + query : ledgerPath;
    const selected = (status ?? "") === value ? ' aria-current="page"' : "";
    return `<a href="${h(href)}"${selected}>${h(label)}</a>`;
  }).join(" · ");
  const rows = tasks.map(task => {
    const path = `${ledgerPath}/${encodeURIComponent(task.province_code)}/${encodeURIComponent(task.round_id)}`;
    return `<tr><th scope="row">${h(task.province_name)}</th>
      <td><a href="${h(path)}">${h(task.round_title)}</a></td>
      <td>${h(statusLabels[task.status])}</td>
      <td>${task.latest_check ? h(task.latest_check.source_title) : "—"}</td></tr>`;
  }).join("");
  return operationsPage("省级查证台账", `<p><a href="/ops/monitor">官方信源巡查</a></p><h1>省级查证台账</h1>
    <nav aria-label="查证状态筛选">${choices}</nav>
    <section>${rows ? `<div class="table" tabindex="0" role="region" aria-label="省级查证任务">
      <table><thead><tr><th scope="col">省级地区</th><th scope="col">轮次</th><th scope="col">查证状态</th>
      <th scope="col">最近查证来源</th></tr></thead><tbody>${rows}</tbody></table></div>` : "<p>暂无符合条件的任务。</p>"}</section>`);
}

function evidenceLink(evidence: SourceEvidence) {
  return `<a href="${h(evidence.url)}">${h(evidence.title)}</a> · ${h(evidence.locator)}`;
}

function checkDetails(check: Check) {
  const { notice } = check;
  const timing = `<dt>实查时间</dt><dd><time datetime="${h(check.checked_at)}">${h(check.checked_at)}</time></dd>`;
  const original = notice ? `
    <dt>发文单位</dt><dd>${h(notice.publisher)}</dd>
    <dt>发布日期</dt><dd>${h(notice.announced_on)}</dd>
    <dt>当地执行日</dt><dd>${h(notice.effective_from ?? "待核验")}</dd>
    <dt>公告定位</dt><dd>${h(notice.locator)}</dd>
    <dt>清单版次</dt><dd>${h(notice.product_list.version)}</dd>
    <dt>附件缺口</dt><dd>公告页未附清单 · ${h(notice.product_list.locator)}</dd>` : "";
  const evidence = !notice && check.evidence.length ? `<ul>${check.evidence.map(item => `<li>${evidenceLink(item)}</li>`).join("")}</ul>` : "";
  const monitor = check.monitor_version_id ? `<p><a href="/ops/monitor/versions/${encodeURIComponent(check.monitor_version_id)}">查看巡查版本</a></p>`
    : check.monitor_run_id && check.monitor_notice_sha256
      ? `<p><a href="/ops/monitor/runs/${encodeURIComponent(check.monitor_run_id)}/notice">下载留档公告</a></p>` : "";
  return `<section><h2><a href="${h(check.source_url)}">${h(check.source_title)}</a></h2>
    <p>${h(outcomeLabels[check.outcome])} · ${h(check.summary)}</p>
    <dl>${timing}${original}</dl>${evidence}${monitor}</section>`;
}

function noticeForm(task: Task) {
  const path = `${ledgerPath}/${encodeURIComponent(task.province_code)}/${encodeURIComponent(task.round_id)}/notices`;
  return `<section><details><summary>人工登记公开公告</summary>
    <form data-survey-notice="${h(path)}">
      <p>登记公告只指向交易平台的产品清单。</p>
      <label><span>公开公告地址</span><input type="url" name="source_url" maxlength="1800" required></label>
      <label><span>公告标题</span><input name="source_title" maxlength="2000" required></label>
      <label><span>发文单位</span><input name="publisher" maxlength="2000" required></label>
      <label><span>实查时间（UTC）</span><input name="checked_at" placeholder="2026-11-27T08:00:00Z" required></label>
      <label><span>发布日期</span><input type="date" name="announced_on" required></label>
      <label><span>当地执行日</span><input type="date" name="effective_from"></label>
      <label><span>公告定位</span><input name="notice_locator" maxlength="2000" required></label>
      <label><span>清单版次</span><input name="list_version" maxlength="128" required></label>
      <label><span>平台清单位置</span><input name="list_locator" maxlength="2000" required></label>
      <button type="submit">登记公告</button><p role="status"></p>
    </form>
  </details></section>`;
}

export function surveyTaskPage(task: TaskDetail) {
  const title = task.province_name + " · " + task.round_title;
  return operationsPage(title, `<p><a href="${ledgerPath}">省级查证台账</a></p><h1>${h(title)}</h1>
    <p>查证状态 · ${h(statusLabels[task.status])}</p>
    ${noticeForm(task)}
    ${task.checks.length ? task.checks.map(checkDetails).join("") : "<p>暂无实查记录。</p>"}
    ${task.leads.length ? `<section><h2>地方线索</h2><ul>
      ${task.leads.map(lead => `<li>${h(lead.scope_name)} · ${evidenceLink(lead.evidence)}</li>`).join("")}</ul></section>` : ""}`,
    "/ops/survey/actions.js");
}

export const surveyNoticeActions = `
const form = document.querySelector("[data-survey-notice]");
form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button");
  const status = form.querySelector("[role='status']");
  button.disabled = true;
  status.textContent = "正在登记…";
  const { list_version, list_locator, effective_from, ...fields } = Object.fromEntries(new FormData(form));
  try {
    const response = await fetch(form.dataset.surveyNotice, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...fields, effective_from: effective_from || null,
        product_list: { version: list_version, availability: "platform_reference_only", locator: list_locator } })
    });
    if (response.ok) {
      window.location.reload();
      return;
    }
    const result = await response.json();
    status.textContent = result.message || "登记未完成（HTTP " + response.status + "）";
  } catch {
    status.textContent = "登记失败，请重试。";
  } finally {
    button.disabled = false;
  }
});
`;
