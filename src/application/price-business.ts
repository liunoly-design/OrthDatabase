import type { CatalogPrice, CatalogProduct, CatalogProductMatch, PublicCatalogPrice, PublicCatalogProduct } from "../../contracts/catalog-v1.d.ts";
import type { SpecificationIdentifier, WithoutEvidence } from "../../contracts/specification-v1.d.ts";
import type { PriceSource } from "../../contracts/price-v1.d.ts";

export function withoutEvidence<T extends { evidence: unknown }>({ evidence: _evidence, ...facts }: T): WithoutEvidence<T> {
  return facts as WithoutEvidence<T>;
}

export function publicCatalogProduct(product: CatalogProduct): PublicCatalogProduct {
  if (product.kind === "component") {
    return { ...withoutEvidence(product), identifiers: product.identifiers.map(withoutEvidence) };
  }
  return { ...withoutEvidence(product), identifiers: product.identifiers.map(withoutEvidence) };
}

export function publicProductMatch(match: CatalogProductMatch) {
  return match.kind === "identifier" ? { ...match, identifier: withoutEvidence(match.identifier) } : match;
}

export function priceNotice({ publisher, notice_title, notice_url }: PriceSource) {
  return { publisher, notice_title, notice_url };
}

// The legacy APIs retain approved notice attribution and business identifiers.
export function traceQuote<T extends { evidence: unknown; procurement_scope?: unknown }>(
  { evidence: _evidence, procurement_scope: _scope, ...facts }: T
) { return facts; }

export function specificationQuote<T extends { evidence: unknown; procurement_scope?: unknown;
  original_identifiers: SpecificationIdentifier[] }>({ original_identifiers, ...fields }: T) {
  return { ...traceQuote(fields), original_identifiers: (original_identifiers ?? [])
    .map(withoutEvidence) };
}

export function catalogQuote(price: CatalogPrice): PublicCatalogPrice {
  if ("source" in price) {
    const facts = "evidence" in price ? withoutEvidence(price) : price;
    return { ...facts, source: priceNotice(price.source) };
  }
  return price.subject_kind === "component" ? traceQuote(price) : specificationQuote(price);
}
