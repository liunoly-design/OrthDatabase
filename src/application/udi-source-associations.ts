import type { CatalogKey } from "../../contracts/catalog-v1.d.ts";
import type { UdiSourceAssociation, UdiSourceComponentQuote } from "../../contracts/udi-source-association-v1.d.ts";
import type { ComponentPrice } from "../../contracts/specification-v1.d.ts";
import { traceQuote } from "./price-business.ts";

export interface AssociationRow {
  record_key: string;
  di: string;
  namespace: string;
  value: string;
  nhsa_27: string[];
  component_prices: ComponentPrice[];
}

export const sourceAssociations = (scope: string, di: string) => `
  SELECT relation.record_key, relation.di, relation.namespace, relation.value, relation.nhsa_27,
    ARRAY(
      SELECT quote.snapshot
      FROM orth_catalog.catalog_component_v1 component
      CROSS JOIN LATERAL jsonb_array_elements_text(component.snapshot->'price_ids') AS ref(price_id)
      JOIN orth_catalog.catalog_price_v1 quote USING (price_id)
      WHERE (component.namespace, component.value) =
          (relation.component->>'namespace', relation.component->>'value')
        AND quote.snapshot->>'subject_kind' = 'component'
        AND quote.snapshot->'component' = relation.component
      ORDER BY quote.price_id
    ) AS component_prices
  FROM orth_catalog.udi_source_associations_v1 relation
  WHERE relation.scope = ${scope} AND relation.di = ${di}
`;

function componentQuote(quote: ComponentPrice): UdiSourceComponentQuote {
  const path = "/catalog/quotes/" + encodeURIComponent(quote.price_id);
  return { ...traceQuote(quote), original_registration_numbers: quote.original_registration_numbers ?? [],
    contract_version: 1, subject_kind: "component", currency: "CNY", href: path, api_href: "/api/v1" + path };
}

export function publicSourceAssociation({ namespace, value, component_prices, ...association }: AssociationRow): UdiSourceAssociation {
  const key: CatalogKey = { namespace, value };
  return { ...association,
    specification: { key, href: "/catalog/archive/product_spec/" + [namespace, value].map(encodeURIComponent).join("/") },
    component_prices: component_prices.map(componentQuote) };
}
