import type {
  ProcurementReductionResponse, ReductionGap, ReductionPair, ReductionPrice, ReductionPriceType, ReductionServiceFee
} from "../../contracts/procurement-reduction-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import { priceSubjectLabels, procurementSourceLink } from "./price-card.ts";

const priceTypes = {
  official_award: "正式中选价", official_transaction: "官方披露的历史采购价",
  listing: "挂网价", linkage: "联动价", provisional: "公示价", reference: "参考价"
} satisfies Record<ReductionPriceType, string>;

const serviceFees = {
  included: "含伴随服务费", excluded: "不含伴随服务费", not_applicable: "伴随服务费不适用", unknown: "伴随服务费待核"
} satisfies Record<ReductionServiceFee, string>;

const gapLabels = {
  award_evidence_missing: "缺少可用于配对的正式中选价原件和当地适用依据。",
  baseline_evidence_missing: "缺少可回查原件的同地区基准价。",
  non_comparable_price_type: "有挂网、联动、公示或参考价格资料。计算需要正式中选价及合格的基准价。",
  incompatible_basis: "有价格资料待核对计价对象、币种单位、服务费口径、正式发布状态或先后关系。",
  invalid_amount: "有金额缺失或无法计算。基准金额须大于零。",
  conflicting_prices: "同一计价对象的官方原件出现不同金额，待查明适用版本。"
} satisfies Record<ReductionGap, string>;

function percent(value: string) {
  return h(value.replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1")) + "%";
}

function priceEvidence(label: string, price: ReductionPrice) {
  return `<div class="procurement-reduction-source">
    <p><strong>${label} ${h(price.amount)} ${h(price.unit)}</strong> · ${priceTypes[price.price_type]}</p>
    <p>${h(price.round_id)} · ${h(price.region)} · ${h(price.announced_on)}</p>
    <ul>
      <li>${h(price.publication.publisher)} · ${procurementSourceLink(price.publication)}</li>
      <li>${procurementSourceLink({ ...price.source, title: label + "原件 · " + price.source.title })}</li>
      <li>计价依据 · ${procurementSourceLink(price.pricing_rule)}</li>
      ${price.decision ? `<li>正式结果 · ${procurementSourceLink(price.decision)}</li>` : ""}
      ${price.execution_source ? `<li>地区依据 · ${procurementSourceLink(price.execution_source)}</li>` : ""}
    </ul>
  </div>`;
}

function pairList(pairs: ReductionPair[]) {
  return `<ol class="procurement-reduction-pairs">${pairs.map(({ subject, match_basis, baseline, award, reduction_pct }) =>
    `<li><details>
      <summary>${h(subject)} · <strong>${percent(reduction_pct)}</strong></summary>
      <p>计价对象 ${h(award.subject_key)} · ${h(match_basis)}</p>
      <div class="procurement-reduction-sources">${priceEvidence("基准价", baseline)}${priceEvidence("中选价", award)}</div>
    </details></li>`).join("")}</ol>`;
}

export function procurementReductionPage(data: ProcurementReductionResponse, roundUrl?: string) {
  return `<section class="procurement-reductions" aria-labelledby="procurement-reductions">
    <h4 id="procurement-reductions" tabindex="-1">可比降幅 · ${h(data.region)}</h4>
    ${roundUrl ? `<p><a href="${roundUrl}">查看轮次全国范围</a></p>` : '<p><a href="#region-list">按地区查看当地样本</a></p>'}
    ${data.groups.length ? "<p>降幅 =（基准价 − 中选价）÷ 基准价 × 100%。负数表示涨价。每个计价对象在同组计一次。</p>" :
      "<p>截至查询日，暂无可核的同口径价格对。</p>"}
    ${data.groups.map(group => `<div class="procurement-reduction-group">
      <h5>${h(group.pricing_basis)} · ${priceSubjectLabels[group.subject_kind]}</h5>
      <p>${h(group.currency)} · ${h(group.unit)} · ${serviceFees[group.service_fee]} ·
        基准 ${h(group.baseline_round_id)} ${priceTypes[group.baseline_price_type]}</p>
      ${group.statistics ? `<dl class="procurement-reduction-stats">
        <div><dt>中位数</dt><dd>${percent(group.statistics.median_pct)}</dd></div>
        <div><dt>最小至最大</dt><dd>${percent(group.statistics.min_pct)} 至 ${percent(group.statistics.max_pct)}</dd></div>
        <div><dt>样本数</dt><dd>${group.sample_count} 对</dd></div>
      </dl><details><summary>查看 ${group.sample_count} 对原价</summary>${pairList(group.pairs)}</details>` :
        `<p>${group.sample_count} 对可比样本</p>${pairList(group.pairs)}`}
    </div>`).join("")}
    ${data.gaps.length ? `<ul class="procurement-reduction-gaps">${data.gaps.map(gap => `<li>${gapLabels[gap]}</li>`).join("")}</ul>` : ""}
  </section>`;
}
