import { escapeHtml as h } from "../http.ts";

interface SourceSummary {
  source_id: string;
  notice_title: string;
  notice_url: string;
  publisher: string;
  last_checked_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
}

interface Run {
  run_id: string;
  trigger: "weekly" | "manual";
  status: "queued" | "running" | "succeeded" | "failed";
  stage: "queued" | "discovering" | "downloading" | "parsing" | "complete";
  notice_sha256: string | null;
  version_id: string | null;
  proposed_row_count: number | null;
  version_status: keyof typeof versionStatus | null;
  requested_at: string;
  finished_at: string | null;
  outcome: "new_version" | "unchanged" | "known_version" | null;
  error: string | null;
}

interface Version {
  version_id: string;
  notice_url: string;
  notice_sha256: string;
  attachment_url: string;
  attachment_sha256: string;
  first_seen_at: string;
  status: keyof typeof versionStatus;
  parser_version: string;
  skill_version: string;
  parse_status: string;
  candidate_id: string | null;
  candidate_status: string | null;
  acknowledgment: string | null;
}

interface Reconciliation {
  counts: { source_rows: number; candidate_rows: number; duplicate_rows: number; archive_only_rows: number; anomaly_rows: number };
  sheets: {
    sheet_name: string;
    rows: {
      row_number: number;
      cells: Record<string, string>;
      disposition: string;
      proposal: { candidate_id: string; candidate_status: string } | null;
    }[];
  }[];
}

const monitorPath = "/ops/monitor";
const versionStatus = {
  pending_review: "待复核", in_review: "逐行复核中", published: "可形成候选的行均已发布",
  acknowledged: "已确认留档", needs_attention: "等待解析或处理异常"
};

function timestamp(value: string | null) {
  if (!value) return "—";
  const display = value.replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
  return `<time datetime="${h(value)}">${h(display)}</time>`;
}

function page(title: string, content: string) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · 骨科集采</title>
<style>
  /* JieLabVI 3.0.0 · 80b8c697dc222e0de09b91055b076944e602e73f · light */
  :root { color-scheme: light; color: #1e293b; background: #f8fafc; font: 16px/1.55 system-ui, sans-serif }
  body { margin: 0 } header { background: #fff; border-bottom: 1px solid #ccd8e7 }
  header div { max-width: 72rem; margin: auto; display: flex; align-items: center; gap: .75rem }
  header img { width: 84px; height: auto; padding: 14px; display: block }
  main { max-width: 72rem; margin: auto; padding: 1.5rem 1rem 3rem; box-sizing: border-box }
  h1, h2 { line-height: 1.25 } h1 { margin-block: .85rem 1.25rem } h2 { font-size: 1.2rem }
  a { color: #286bcc; text-underline-offset: .18em } a:hover { color: #1c58b0 }
  section { background: #fff; border: 1px solid #ccd8e7; border-radius: .7rem; padding: 1rem; margin-block: 1rem }
  section > :first-child { margin-top: 0 }
  dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .4rem 1.2rem }
  dt { font-weight: 600 } dd { margin: 0; overflow-wrap: anywhere }
  button, input, select { font: inherit; border-radius: .4rem; padding: .45rem .7rem }
  button { background: #286bcc; color: #fff; border: 1px solid #286bcc; cursor: pointer }
  button:hover { background: #1c58b0 } button:active { background: #15468e } button:disabled { opacity: .7; cursor: wait }
  select, input { color: inherit; background: #fff; border: 1px solid #71839b; box-sizing: border-box; max-width: 100% }
  :focus-visible { outline: 2px solid #286bcc; outline-offset: 3px }
  .muted, small { color: #5a6a7f } .failure { color: #b42332 }
  .table { overflow: auto } table { width: 100%; min-width: 33rem; border-collapse: collapse }
  th, td { padding: .65rem .5rem; border-bottom: 1px solid #ccd8e7; vertical-align: top; text-align: start }
  th:first-child, td:first-child { white-space: nowrap } code { overflow-wrap: anywhere }
  form label:not([hidden]) { display: block; margin-bottom: .75rem } label span { display: block; font-weight: 600 }
  form button { margin-top: .25rem } [role="status"]:empty { display: none }
  @media (max-width: 37rem) { dl { grid-template-columns: 1fr; gap: .2rem } dd { margin-bottom: .35rem } }
</style><script src="${monitorPath}/actions.js" defer></script></head><body>
<header><div><img src="${monitorPath}/wordmark.svg" alt="Jie Lab"><strong>骨科集采运营</strong></div></header>
<main>${content}</main></body></html>`;
}

export function monitorPage(sources: SourceSummary[], runs: Run[]) {
  const stage = { queued: "排队中", discovering: "发现公告", downloading: "下载附件", parsing: "解析行", complete: "完成" };
  const outcome = { new_version: "新版本", unchanged: "内容未变", known_version: "已留档版本再次出现" };
  const sourceCards = sources.map((source) => `<section>
    <h2>${h(source.publisher)}</h2><p><a href="${h(source.notice_url)}">${h(source.notice_title)}</a></p>
    <dl><dt>最近检查</dt><dd>${timestamp(source.last_checked_at)}</dd><dt>最近成功</dt><dd>${timestamp(source.last_success_at)}</dd>
    ${source.last_error ? `<dt>最近失败原因</dt><dd class="failure">${h(source.last_error)}</dd>` : ""}</dl>
    <button type="button" data-rerun="${monitorPath}/sources/${h(source.source_id)}/rerun">手工重跑</button>
    <p class="muted">任务入队后由 Worker 执行。</p><p role="status"></p></section>`).join("");
  const rows = runs.map((run) => `<tr><th scope="row">${run.trigger === "manual" ? "手工" : "每周"}</th>
    <td>${timestamp(run.requested_at)}<br>${timestamp(run.finished_at)}</td>
    <td>${stage[run.stage]}${run.error ? `<br><span class="failure">${h(run.error)}</span>` : ""}</td>
    <td>${run.version_id ? `<a href="${monitorPath}/versions/${h(run.version_id)}">${run.outcome ? outcome[run.outcome] : "查看留档"}</a>`
      : run.notice_sha256 ? `<a href="${monitorPath}/runs/${h(run.run_id)}/notice">下载留档公告</a>` : "—"}</td>
    <td>${run.version_status ? h(versionStatus[run.version_status]) : "—"}${run.proposed_row_count ? `<br>已生成 ${run.proposed_row_count} 行候选` : ""}</td></tr>`).join("");
  return page("官方信源巡查", `<p><a href="/ops/sources">官方信源</a></p><h1>官方信源巡查</h1>${sourceCards}
    <section><h2>最近巡查</h2>${rows ? `<div class="table" tabindex="0" role="region" aria-label="最近巡查记录">
    <table><thead><tr><th scope="col">触发</th><th scope="col">请求 / 完成</th><th scope="col">处理进度</th>
    <th scope="col">版本与原件</th><th scope="col">复核发布</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : "<p>暂无巡查记录。</p>"}</section>`);
}

export function monitorVersionPage(version: Version, report?: Reconciliation) {
  const path = `${monitorPath}/versions/${h(version.version_id)}`;
  const rows = report?.sheets.flatMap(sheet => sheet.rows.map(row => ({ ...row, sheet_name: sheet.sheet_name }))) ?? [];
  const options = rows.filter(row => row.disposition === "candidate" && !row.proposal).map(row => {
    const location = { sheet_name: row.sheet_name, row_number: row.row_number };
    const label = `${row.sheet_name} 第 ${row.row_number} 行 · ${row.cells["E" + row.row_number]} · ${row.cells["G" + row.row_number]} 元/套`;
    return `<option value="${h(JSON.stringify(location))}">${h(label)}</option>`;
  }).join("");
  const proposed = rows.flatMap(row => row.proposal ? [
    `<li><a href="/ops/candidates/${h(row.proposal.candidate_id)}">${h(row.sheet_name)} 第 ${row.row_number} 行</a> · ${h(row.proposal.candidate_status)}</li>`
  ] : []);
  const legacy = !report && version.candidate_id
    ? `<p><a href="/ops/candidates/${h(version.candidate_id)}">打开历史价格候选</a> · ${h(version.candidate_status ?? "")}</p>` : "";
  const action = report && version.parse_status === "valid" && version.status !== "acknowledged" &&
    (options || !proposed.length) ? `<form data-proposal="${path}/propose">
      <label><span>治理操作</span><select name="operation">
        ${options ? `<option value="initial">初次导入</option><option value="additional_evidence">追加证据</option>
          <option value="official_correction">官方更正</option>` : ""}
        ${proposed.length ? "" : '<option value="no_publication">只确认留档</option>'}</select></label>
      <label data-location><span>原表行</span><select name="award_row">${options}</select></label>
      <div data-change hidden>
        <label><span>目标价格编码</span><input name="target_price_id" pattern="aj_[a-f0-9]{32}" size="36"></label>
        <label><span>目标记录版本</span><input name="target_record_version" type="number" min="1" step="1"></label>
      </div>
      <label data-reason hidden><span>核对依据</span><input name="reason" maxlength="2000" size="48"></label>
      <button type="submit">生成价格候选</button><p role="status"></p>
    </form>` : "";
  const counts = report?.counts;
  const reconciliation = counts ? `${report.sheets.length} 张表 · 原始数据行 ${counts.source_rows} · 可形成候选 ${counts.candidate_rows}
    · 重复 ${counts.duplicate_rows} · 仅留档 ${counts.archive_only_rows} · 异常 ${counts.anomaly_rows}<br>
    <a href="${path}/reconciliation" download>下载逐行对账</a>` : "等待整表对账";
  return page("巡查版本", `<p><a href="${monitorPath}">官方信源巡查</a></p><h1>巡查版本</h1>
    <section><h2>原始证据</h2><dl>
      <dt>首次发现</dt><dd>${timestamp(version.first_seen_at)}</dd>
      <dt>公告</dt><dd><a href="${h(version.notice_url)}">官方公告</a> · <a href="${path}/notice" download>下载留档公告</a><br>
        SHA-256 <code>${h(version.notice_sha256)}</code></dd>
      <dt>附件</dt><dd><a href="${h(version.attachment_url)}">官方附件</a> · <a href="${path}/attachment" download>下载留档附件</a><br>
        SHA-256 <code>${h(version.attachment_sha256)}</code></dd>
      <dt>对账范围</dt><dd>${reconciliation}</dd>
      <dt>处理版本</dt><dd>${h(version.parser_version)} · ${h(version.skill_version)}</dd>
    </dl></section>
    <section><h2>复核发布</h2><p>${h(versionStatus[version.status])}</p>${version.acknowledgment ? `<p>${h(version.acknowledgment)}</p>` : ""}
    ${legacy}${proposed.length ? `<ul>${proposed.join("")}</ul>` : ""}${action}</section>`);
}

export const monitorActions = `
async function send(url, body, button, status, success) {
  button.disabled = true;
  status.textContent = "正在提交…";
  status.classList.remove("failure");
  try {
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "请求未成功（HTTP " + response.status + "）");
    success(result);
  } catch (error) {
    status.classList.add("failure");
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
for (const button of document.querySelectorAll("[data-rerun]")) {
  const status = button.closest("section").querySelector("[role='status']");
  button.addEventListener("click", () => {
    void send(button.dataset.rerun, {}, button, status,
      (result) => { status.textContent = "任务已登记 · " + result.run_id; });
  });
}
for (const form of document.querySelectorAll("[data-proposal]")) {
  const operation = form.elements.operation;
  const change = form.querySelector("[data-change]");
  const location = form.querySelector("[data-location]");
  const reason = form.querySelector("[data-reason]");
  const submit = form.querySelector("button");
  const syncFields = () => {
    location.hidden = operation.value === "no_publication";
    change.hidden = ["initial", "no_publication"].includes(operation.value);
    reason.hidden = operation.value === "initial";
    for (const input of change.querySelectorAll("input")) input.required = !change.hidden;
    form.elements.reason.required = !reason.hidden;
    submit.textContent = operation.value === "no_publication" ? "确认留档" : "生成价格候选";
  };
  operation.addEventListener("change", syncFields);
  syncFields();
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = { operation: operation.value };
    if (!location.hidden) Object.assign(data, JSON.parse(form.elements.award_row.value));
    if (!change.hidden) {
      data.target_price_id = form.elements.target_price_id.value;
      data.target_record_version = form.elements.target_record_version.valueAsNumber;
    }
    if (!reason.hidden) data.reason = form.elements.reason.value;
    const status = form.querySelector("[role='status']");
    void send(form.dataset.proposal, data, submit, status, (result) => {
      if (result.candidate_id) window.location.assign("/ops/candidates/" + encodeURIComponent(result.candidate_id));
      else window.location.reload();
    });
  });
}
`;
