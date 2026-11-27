import { escapeHtml as h } from "../http.ts";
import { operationsPage } from "./layout.ts";

interface SourceSummary {
  source_id: string;
  notice_title: string;
  notice_url: string;
  publisher: string;
  last_checked_at: string | null;
  last_run_id: string | null;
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

interface RunDetail extends Run {
  started_at: string | null;
  notice_url: string;
  attachment_url: string | null;
}

interface Version {
  version_id: string;
  notice_url: string;
  notice_sha256: string;
  attachment_url: string;
  attachment_sha256: string;
  first_seen_at: string;
  first_run_id: string | null;
  status: keyof typeof versionStatus;
  parser_version: string;
  skill_version: string;
  parse_status: string;
  candidate_id: string | null;
  candidate_status: string | null;
  acknowledgment: string | null;
}

interface ReconciliationRow {
  row_number: number;
  cells: Record<string, string>;
  disposition: string;
  reason?: string;
  related_row_number?: number;
  proposal: { candidate_id: string; candidate_status: string } | null;
}

interface Reconciliation {
  counts: { source_rows: number; candidate_rows: number; duplicate_rows: number; archive_only_rows: number; anomaly_rows: number };
  sheets: {
    sheet_name: string;
    rows: ReconciliationRow[];
  }[];
}

const monitorPath = "/ops/monitor";
const stage = { queued: "排队中", discovering: "发现公告", downloading: "下载附件", parsing: "解析行", complete: "完成" };
const runStatus = { queued: "排队中", running: "运行中", succeeded: "巡查成功", failed: "巡查失败" };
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
  return operationsPage(title, content, monitorPath + "/actions.js");
}

export function monitorPage(sources: SourceSummary[], runs: Run[]) {
  const outcome = { new_version: "新版本", unchanged: "内容未变", known_version: "已留档版本再次出现" };
  const sourceCards = sources.map((source) => `<section>
    <h2>${h(source.publisher)}</h2><p><a href="${h(source.notice_url)}">${h(source.notice_title)}</a></p>
    <dl><dt>最近检查</dt><dd>${timestamp(source.last_checked_at)}</dd><dt>最近成功</dt><dd>${timestamp(source.last_success_at)}</dd>
    ${source.last_error ? `<dt>最近失败原因</dt><dd><span class="failure">${h(source.last_error)}</span>
      ${source.last_run_id ? `· <a href="${monitorPath}/runs/${h(source.last_run_id)}">查看最近失败任务</a>` : ""}</dd>` : ""}</dl>
    <button type="button" data-rerun="${monitorPath}/sources/${h(source.source_id)}/rerun">手工重跑</button>
    <p class="muted">任务入队后由 Worker 执行。</p><p role="status"></p></section>`).join("");
  const rows = runs.map((run) => `<tr><th scope="row">${run.trigger === "manual" ? "手工" : "每周"}</th>
    <td>${timestamp(run.requested_at)}<br>${timestamp(run.finished_at)}</td>
    <td><a href="${monitorPath}/runs/${h(run.run_id)}">${stage[run.stage]}</a>${run.error ? `<br><span class="failure">${h(run.error)}</span>` : ""}</td>
    <td>${run.version_id ? `<a href="${monitorPath}/versions/${h(run.version_id)}">${run.outcome ? outcome[run.outcome] : "查看留档"}</a>`
      : run.notice_sha256 ? `<a href="${monitorPath}/runs/${h(run.run_id)}/notice">下载留档公告</a>` : "—"}</td>
    <td>${run.version_status ? h(versionStatus[run.version_status]) : "—"}${run.proposed_row_count ? `<br>已生成 ${run.proposed_row_count} 行候选` : ""}</td></tr>`).join("");
  return page("官方信源巡查", `<nav aria-label="运营导航"><a href="/ops/sources">官方信源</a> · <a href="/ops/survey/tasks">省级查证台账</a></nav><h1>官方信源巡查</h1>${sourceCards}
    <section><h2>最近巡查</h2>${rows ? `<div class="table" tabindex="0" role="region" aria-label="最近巡查记录">
    <table><thead><tr><th scope="col">触发</th><th scope="col">请求 / 完成</th><th scope="col">处理进度</th>
    <th scope="col">版本与原件</th><th scope="col">复核发布</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : "<p>暂无巡查记录。</p>"}</section>`);
}

export function monitorRunPage(run: RunDetail) {
  const path = `${monitorPath}/runs/${h(run.run_id)}`;
  const version = run.version_id ? `${monitorPath}/versions/${h(run.version_id)}` : null;
  const notice = run.notice_sha256
    ? `<a href="${path}/notice" download>下载留档公告</a><br>SHA-256 <code>${h(run.notice_sha256)}</code>`
    : "本次无留档公告。";
  return page("巡查任务", `<p><a href="${monitorPath}">官方信源巡查</a></p><h1>巡查任务</h1>
    <section><h2>${runStatus[run.status]}</h2><dl>
      <dt>任务编号</dt><dd><code>${h(run.run_id)}</code></dd>
      <dt>处理阶段</dt><dd>${stage[run.stage]}</dd>
      <dt>请求时间</dt><dd>${timestamp(run.requested_at)}</dd>
      <dt>开始／完成</dt><dd>${timestamp(run.started_at)} ／ ${timestamp(run.finished_at)}</dd>
      ${run.error ? `<dt>失败原因</dt><dd class="failure">${h(run.error)}</dd>` : ""}
    </dl></section>
    <section><h2>证据</h2><dl>
      <dt>公告</dt><dd><a href="${h(run.notice_url)}">官方公告</a><br>${notice}</dd>
      ${run.attachment_url ? `<dt>附件入口</dt><dd><a href="${h(run.attachment_url)}">官方附件</a></dd>` : ""}
      ${version ? `<dt>留档版本</dt><dd><a href="${version}">查看巡查版本</a> · <a href="${version}/attachment" download>下载留档附件</a></dd>` : ""}
    </dl></section>`);
}

const anomalyReasons: Record<string, string> = {
  missing_or_invalid_price: "缺少或无法核验中选价格",
  missing_or_invalid_award_scope: "缺少或无法核验中选口径",
  conflicting_award_rows: "同一主体的中选记录冲突"
};

function anomalySection(rows: (ReconciliationRow & { sheet_name: string })[], version: Version, path: string) {
  if (!rows.length) return "";
  return `<section id="reconciliation-anomalies"><h2>附件对账异常</h2>
    <p><a href="${h(version.attachment_url)}">官方附件</a> · <a href="${path}/attachment" download>下载留档附件</a>
    ${version.first_run_id ? `· <a href="${monitorPath}/runs/${h(version.first_run_id)}">查看对应巡查任务</a>` : ""}</p>
    <div class="table" tabindex="0" role="region" aria-label="异常行和原始坐标">
    <table><thead><tr><th scope="col">原表位置</th><th scope="col">异常原因</th><th scope="col">原始单元格</th></tr></thead>
    <tbody>${rows.map(row => {
      const location = row.reason === "missing_or_invalid_price"
        ? `${row.sheet_name}!G${row.row_number}` : `${row.sheet_name} 第 ${row.row_number} 行`;
      const reason = row.reason ? anomalyReasons[row.reason] : undefined;
      const cells = Object.entries(row.cells).map(([cell, value]) => `<li><code>${h(cell)}</code> · ${h(value)}</li>`).join("");
      return `<tr><th scope="row">${h(location)}</th><td>${h(reason ?? "待核验")}
        ${row.related_row_number ? `<br>关联第 ${row.related_row_number} 行` : ""}</td><td><ul>${cells}</ul></td></tr>`;
    }).join("")}</tbody></table></div></section>`;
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
  const anomalies = rows.filter(row => row.disposition === "anomaly");
  const reconciliation = counts ? `${report.sheets.length} 张表 · 原始数据行 ${counts.source_rows} · 可形成候选 ${counts.candidate_rows}
    · 重复 ${counts.duplicate_rows} · 仅留档 ${counts.archive_only_rows} · 异常 ${counts.anomaly_rows}<br>
    <a href="${path}/reconciliation" download>下载逐行对账</a>
    ${anomalies.length ? `· <a href="${path}#reconciliation-anomalies">查看异常行（${anomalies.length}）</a>` : ""}` : "等待整表对账";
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
    ${anomalySection(anomalies, version, path)}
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
