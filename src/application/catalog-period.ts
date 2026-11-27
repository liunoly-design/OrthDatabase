import type { PriceSearchResult } from "../../contracts/price-v1.d.ts";
import type { CatalogPrice } from "../../contracts/catalog-v1.d.ts";

export function catalogPricePeriod(price: CatalogPrice | PriceSearchResult, separator = " · ") {
  if ("effective_date_text" in price && price.effective_date_text) return price.effective_date_text;
  const openEnded = "effective_to_basis" in price && price.effective_to_basis === "open";
  const exclusiveEnd = "source" in price ? price.effective_to : price.effective_to_exclusive;
  if (!price.effective_from && !price.effective_to && !exclusiveEnd && !openEnded) return "适用期未披露";
  const from = price.effective_from ? `自 ${price.effective_from} 起` : "起始日期未披露";
  const to = exclusiveEnd ? `截至 ${exclusiveEnd}（不含当日）` :
    price.effective_to ? `截至 ${price.effective_to}（含当日）` :
    openEnded ? "持续有效" : "截止日期未披露";
  return `${from}${separator}${to}`;
}
