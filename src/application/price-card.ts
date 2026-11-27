import type { CatalogPrice } from "../../contracts/catalog-v1.d.ts";
import type { PublicPrice } from "../../contracts/price-v1.d.ts";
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
  price: Pick<PublicPrice, "source" | "supersedes_price_id">,
  execution: { source: Pick<ProcurementSource, "url">; price_disclosure: ProcurementEvent["price_disclosure"] }
) {
  if (price.supersedes_price_id || price.source.notice_url !== execution.source.url) {
    return "沿用地方执行政策，金额以本条原件为准";
  }
  return procurementDisclosureLabels[execution.price_disclosure];
}

export function pricePolicyLinks(source: PublicPrice["source"], execution: { source: Pick<ProcurementSource, "url"> }) {
  const notice = officialLink("地方执行公告", execution.source.url);
  return source.notice_url !== execution.source.url
    ? notice + " · " + officialLink("价格记录公告", source.notice_url)
    : notice;
}
