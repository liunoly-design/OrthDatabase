import type { WebSource } from "../../../contracts/catalog-web-v1.d.ts";
import type { ReductionPrice } from "../../../contracts/procurement-reduction-v1.d.ts";
import type { VerifiedAnalysisAnswer, VerifiedPrices, VerifiedReductions } from "../../../contracts/verified-analysis-v1.d.ts";

const subjectKinds = { kit: "具体产品系统", kit_category: "产品系统类别", component: "部件", product_spec: "品规" };
const serviceFees = { included: "含伴随服务费", excluded: "不含伴随服务费", not_applicable: "伴随服务费不适用", unknown: "伴随服务费待核" };

function OfficialSource({ source, label }: { source: WebSource; label: string }) {
  const url = URL.parse(source.url);
  return url?.protocol === "https:" && !url.username && !url.password
    ? <a href={url.href} target="_blank" rel="noopener noreferrer">{label} · {source.title} · {source.location} ↗</a>
    : <span>{label} · {source.title} · {source.location}</span>;
}

function Prices({ data }: { data: VerifiedPrices }) {
  return <>
    <p className="catalog-muted">{data.round_id} · 编码 {data.subject_code}
      {data.date ? " · 查询日 " + data.date : " · 所问轮次各地公布的执行价"}</p>
    {data.regions.map(({ region, count, quotes }) => <section className="analysis-evidence" key={region}>
      <strong>{region}{data.operation !== "compare_prices" && ` · ${count} 条`}</strong>
      <ol>{quotes.map(quote => <li className="analysis-evidence" key={quote.path}>
        <div><strong>{quote.amount} {quote.unit}</strong> · {quote.price_type} · {quote.currency}</div>
        <div>{quote.subject} · {subjectKinds[quote.subject_kind]} · {quote.service_fee_basis}
          {quote.pack_quantity !== null && ` · 每包 ${quote.pack_quantity}`}</div>
        <div>执行起日 {quote.effective_from}{quote.effective_to_exclusive && ` · 至 ${quote.effective_to_exclusive}（不含当日）`}</div>
        <a href={quote.path} target="_blank" rel="noopener noreferrer">查看{region}价格原件 · {quote.source.location} ↗</a>
        <small>{quote.source.title}</small>
        {data.date && quote.execution_source && <small><OfficialSource source={quote.execution_source} label="执行依据" /></small>}
      </li>)}</ol>
    </section>)}
  </>;
}

function PairPrice({ label, price }: { label: string; price: ReductionPrice }) {
  return <div className="analysis-pair-price">
    <div>{label} <strong>{price.amount} {price.unit}</strong> · {price.round_id} · {price.announced_on}
      · {price.price_type === "official_award" ? "正式中选价" : "官方披露的历史采购价"}</div>
    <OfficialSource source={price.source} label={label + "原件"} />
    <small><OfficialSource source={price.execution_source ?? price.publication}
      label={price.execution_source ? "地区执行依据" : "发布公告"} /></small>
  </div>;
}

function Reductions({ data }: { data: VerifiedReductions }) {
  return data.results.map(result => <section className="analysis-evidence" key={result.region}>
    <strong>{result.region} · {result.round_id}</strong>
    <div>截至 {result.date} · 降幅 =（基准价 − 中选价）÷ 基准价 × 100%</div>
    {result.groups.map(group => <div className="analysis-evidence" key={JSON.stringify([
      group.baseline_round_id, group.baseline_price_type, group.subject_kind, group.pricing_basis,
      group.currency, group.unit, group.service_fee
    ])}>
      <strong>{group.pricing_basis} · {group.sample_count} 对</strong>
      <div>{subjectKinds[group.subject_kind]} · {group.currency} · {group.unit} · {serviceFees[group.service_fee]}</div>
      {group.statistics ? <div>中位数 {group.statistics.median_pct}% · 范围 {group.statistics.min_pct}% 至 {group.statistics.max_pct}%</div>
        : <div>样本少于 5 对，逐对展示。</div>}
      <details>
        <summary>查看 {group.sample_count} 对原价</summary>
        <ol>{group.pairs.map(({ subject, award, baseline, reduction_pct, match_basis }) =>
          <li className="analysis-evidence" key={award.subject_key}>
            <strong>{subject} · {reduction_pct}%</strong>
            <small>{award.subject_key} · {match_basis}</small>
            <PairPrice label="基准价" price={baseline} />
            <PairPrice label="中选价" price={award} />
          </li>)}</ol>
      </details>
    </div>)}
    <a href={result.path} target="_blank" rel="noopener noreferrer">查阅{result.region}专题和计价依据 ↗</a>
  </section>);
}

export function VerifiedData({ data }: { data: NonNullable<VerifiedAnalysisAnswer["analysis"]> }) {
  return data.operation === "reduction" ? <Reductions data={data} /> : <Prices data={data} />;
}
