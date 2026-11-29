import { escapeHtml as h } from "../http.ts";
import { positionLabel, provincialEffects, provincialPriceTypes, provincialServiceFees } from "../provincial-price-scope.ts";
import { canPublishProvincial, provincialDispositions, type ProvincialBatch, type ProvincialReview,
  type reviewFilters } from "../provincial-price-operations.ts";

const path = "/ops/provincial-prices";

type Filters = NonNullable<ReturnType<typeof reviewFilters>>;
type List = {
  batches: ProvincialBatch[]; selected: ProvincialBatch | null; next_after: number | null;
  rows: Pick<ProvincialReview, "ordinal" | "label" | "subject_key" | "amount_raw" | "issue" | "disposition">[];
};

function page(title: string, content: string) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${h(title)} · OrthDatabase</title>
    <style>
      body{margin:2rem auto;padding:0 1rem;max-width:70rem;font:16px/1.65 system-ui;color:#18262a}
      a{color:#075e58} form{display:flex;flex-wrap:wrap;gap:1rem;align-items:end}
      label{display:grid;gap:.35rem} input,select,button{font:inherit;padding:.4rem}
      .table{overflow:auto} table{border-collapse:collapse;width:100%;margin:1em 0}
      th,td{text-align:start;border:1px solid #aebcbd;padding:.5rem} th{background:#f5f8f7}
      dd{margin:0 0 .5rem} code,dd,td{overflow-wrap:anywhere} td:last-child{white-space:pre-wrap}
    </style></head><body><main><nav><a href="/ops">运营工作台</a> · <a href="/ops/replay?mode=stream">流式批次</a>
    · <a href="${path}">省级价格</a></nav><h1>${h(title)}</h1>${content}</main></body></html>`;
}

function select(label: string, name: string, options: Record<string, string>, value: string, blank = "全部") {
  return `<label>${h(label)}<select name="${name}"><option value="">${h(blank)}</option>
    ${Object.entries(options).map(([id, text]) => `<option value="${h(id)}"${id === value ? " selected" : ""}>${h(text)}</option>`).join("")}
    </select></label>`;
}

export function provincialReviewPage(list: List, filters: Filters) {
  const { selected, rows, batches, next_after } = list;
  const search = `<form method="get" action="${path}"><label>地区 <input name="region" value="${h(filters.region)}" maxlength="40"></label>
    ${select("价格口径", "kind", provincialPriceTypes, filters.kind)}
    ${select("来源效力", "effect", provincialEffects, filters.effect)}
    ${select("对账状态", "status", { ...provincialDispositions, issue: "有待核问题" }, filters.status)}
    ${select("原件批次", "batch", Object.fromEntries(batches.map(b => [b.id, b.publisher + " · " + b.version + " · " + b.name])),
      selected?.id ?? "", "选择最近批次")}<button>筛选</button></form>`;
  if (!selected) return page("省级价格复核", search + "<p>没有匹配的省级价格批次。</p>");
  const batch = `<p>${h(selected.scope.region)} · ${h(provincialPriceTypes[selected.scope.kind])}
    · ${h(provincialEffects[selected.scope.effect])} · ${h(selected.version)}</p>
    <p>来源行 ${selected.source_rows} / ${selected.expected} · 已导入 ${selected.imported} · 重复 ${selected.duplicate}
    · 缺证 ${selected.missing} · 冲突 ${selected.conflict}
    · <a href="/ops/replay?mode=stream&amp;batch=${h(selected.id)}">流式批次与留档</a></p>`;
  const contents = rows.length ? `<div class="table"><table>
    <thead><tr><th scope="col">来源序号</th><th scope="col">对象</th><th scope="col">原金额</th><th scope="col">对账状态</th></tr></thead>
    <tbody>${rows.map(row => `<tr><th scope="row"><a href="${path}/batches/${h(selected.id)}/rows/${row.ordinal}">${row.ordinal}</a></th>
      <td>${h(row.label ?? row.subject_key ?? "—")}</td><td>${h(row.amount_raw || "—")}</td>
      <td>${h(provincialDispositions[row.disposition])}${row.issue ? " · " + h(row.issue) : ""}</td></tr>`).join("")}</tbody>
    </table></div>` : "<p>没有匹配的来源行。</p>";
  const next = new URLSearchParams({ ...filters, batch: selected.id, after: String(next_after) });
  return page("省级价格复核", search + batch + contents +
    (next_after ? `<a href="${path}?${h(next.toString())}">下一页</a>` : ""));
}

export function provincialReviewDetail(row: ProvincialReview, applicationOrigin?: URL) {
  const target = `${path}/batches/${h(row.batch_id)}/rows/${row.ordinal}`;
  const publication = row.published ? `<p>已复核发布 · <code>${h(row.price_id!)}</code>
    ${applicationOrigin ? `· <a href="${h(new URL("/catalog/provincial-prices/" + row.price_id, applicationOrigin).href)}">客户查询</a>` : ""}</p>`
    : canPublishProvincial(row) ? `<p><button data-endpoint="${target}/publish" disabled>核对原件并发布</button></p>
      <p id="result" role="status"></p><script src="/ops/workbench.js" defer></script>` : "";
  const facts = [["价格口径", provincialPriceTypes[row.scope.kind]], ["来源效力", provincialEffects[row.scope.effect]],
    ["地区", row.scope.region], ["对象", row.label], ["来源标识", row.subject_key],
    ["原金额字段", row.amount_field], ["原金额", row.amount_raw], ["计价单位", row.unit], ["币种", row.scope.currency],
    ["伴随服务费", provincialServiceFees[row.scope.serviceFee]], ["发文机构", row.source.publisher],
    ["来源版本", row.source.version], ["执行起日", row.scope.effectiveFrom], ["执行末日", row.scope.effectiveThrough],
    ["观察日", row.scope.observedOn], ["执行依据", row.scope.basis], ["原件坐标", positionLabel(row.position)],
    ["原件 SHA-256", row.source.sha256], ["解析版本", row.parser_version],
    ["对账状态", provincialDispositions[row.disposition]], ["待核问题", row.issue]];
  return page("省级价格原件复核", `<p><a href="${path}?batch=${h(row.batch_id)}">返回批次</a></p>
    <dl>${facts.map(([label, value]) => `<dt>${h(label!)}</dt><dd>${h(value || "—")}</dd>`).join("")}</dl>
    <p><a href="${h(row.source.url)}">官方原件地址</a>
    ${row.source.notice ? `· <a href="${h(row.source.notice)}">发布公告</a>` : ""}
    · <a href="/ops/replay/data/stream/batches/${h(row.batch_id)}/files/source">下载留档原件</a>
    · <a href="/ops/replay?mode=stream&amp;batch=${h(row.batch_id)}&amp;row=${row.ordinal}">查看流式记录</a></p>
    ${row.fields ? `<div class="table"><table><thead><tr><th scope="col">原字段</th><th scope="col">原值</th></tr></thead>
      <tbody>${row.fields.map(([key, value]) => `<tr><th scope="row">${h(key)}</th><td>${h(value)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    ${row.related.length ? `<h2>同一报价身份的其他来源</h2><ul>${row.related.map(other =>
      `<li><a href="${path}/batches/${h(other.batch_id)}/rows/${other.ordinal}">复核第 ${other.ordinal} 条</a>
      · ${h(other.amount_raw || "—")} · ${h(provincialDispositions[other.disposition])}
      · <a href="${h(other.url)}">官方原件地址</a></li>`).join("")}</ul>` : ""}
    ${publication}`);
}
