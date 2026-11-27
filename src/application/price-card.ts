import type { CatalogPrice } from "../../contracts/catalog-v1.d.ts";
import type { PriceSource, PublishedPriceSnapshot } from "../../contracts/price-v1.d.ts";
import type { ProcurementEvent, ProcurementSource } from "../../contracts/procurement-v1.d.ts";
import { escapeHtml as h } from "../http.ts";

export const priceSubjectLabels = {
  kit_category: "产品系统类别", kit: "具体产品系统", component: "部件", product_spec: "品规"
} satisfies Record<CatalogPrice["subject_kind"], string>;

export const procurementDisclosureLabels = {
  not_disclosed: "当期公告未披露正式中选价",
  disclosed: "官方来源已披露价格",
  referenced: "按引用的国家正式中选价执行",
  not_stated: "该节点未说明价格披露情况"
} satisfies Record<ProcurementEvent["price_disclosure"], string>;

export function officialLink(title: string, url: string) {
  const destination = URL.parse(url);
  return destination?.protocol === "https:" && !destination.username && !destination.password
    ? `<a href="${h(destination.href)}">${h(title)}</a>`
    : h(title);
}

export function procurementSourceLink({ title, url, location }: ProcurementSource) {
  return `${officialLink(title, url)} · ${h(location)}`;
}

export function procurementPricePeriod(from: string | null, to: string | null) {
  if (from && to && to <= from) return "执行期已由更正覆盖";
  if (!from) return "执行起日未披露";
  return `自 ${from} 执行${to ? ` · 截至 ${to}（不含当日）` : ""}`;
}

export function priceExecutionDisclosure(
  price: Pick<PublishedPriceSnapshot, "source" | "supersedes_price_id">, execution: ProcurementEvent
) {
  if (price.supersedes_price_id || price.source.notice_url !== execution.source.url) {
    return "沿用地方执行政策，金额以本条原件为准";
  }
  return procurementDisclosureLabels[execution.price_disclosure];
}

export function publishedPriceEvidence(source: PriceSource, execution?: ProcurementEvent) {
  const localAward = source.local_award_reference;
  const localAwardUrl = localAward && URL.parse(localAward.url);
  if (localAwardUrl && localAward) localAwardUrl.hash = `page=${localAward.page}`;
  const separateNotice = source.notice_url !== (execution?.source.url ?? source.attachment_url);
  return `<ul class="source">
    ${execution ? `<li>地方执行公告 · ${h(execution.source.publisher)} · ${procurementSourceLink(execution.source)}</li>` : ""}
    ${separateNotice ? `<li>${execution ? "价格记录公告 · " : ""}${h(source.publisher)} · ${officialLink(source.notice_title, source.notice_url)}</li>` : ""}
    ${localAward ? `<li>地方中选清单 · ${officialLink(localAward.title, localAwardUrl?.href ?? "")} · PDF第${h(localAward.page)}页序号${h(localAward.serial_number)}</li>` : ""}
    <li>金额原件 · ${!execution && !separateNotice ? `${h(source.publisher)} · ` : ""}
      ${officialLink(source.attachment_title, source.attachment_url)} ·
      ${h(source.sheet_name)} · 第 ${h(source.row_number)} 行 · ${h(source.price_cell)}</li>
    ${execution?.evidence.pricing_unit_source ? `<li>计价依据 · ${procurementSourceLink(execution.evidence.pricing_unit_source)}</li>` : ""}
  </ul>`;
}
