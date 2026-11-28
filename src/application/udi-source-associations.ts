import type { Request, Response } from "express";
import type { Pool } from "pg";
import type { CatalogKey, CatalogPrice } from "../../contracts/catalog-v1.d.ts";
import type { UdiSourceAssociationLookup } from "../../contracts/udi-source-association-v1.d.ts";
import { udiIdentifier } from "../udi-mapping.ts";
import { traceQuote } from "./price-business.ts";

type ComponentQuote = Extract<CatalogPrice, { subject_kind: "component" }>;

interface AssociationRow {
  record_key: string;
  di: string;
  namespace: string;
  value: string;
  nhsa_27: string[];
  component_prices: ComponentQuote[];
}

export async function lookupUdiSourceAssociations(pool: Pool, { query: { di, scope } }: Request, res: Response) {
  if (scope !== "sample" || typeof di !== "string" || !udiIdentifier.test(di)) {
    res.status(400).json({ error: "invalid_udi_source_query" });
    return;
  }

  const { rows: [result] } = await pool.query<{ release_id: string | null; associations: AssociationRow[] }>(`
    SELECT (SELECT release_id FROM orth_catalog.udi_source_head_v1 WHERE scope = $1),
      ARRAY(
        SELECT row_to_json(link) FROM (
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
          WHERE relation.scope = $1 AND relation.di = $2
          ORDER BY relation.record_key, relation.namespace, relation.value
        ) link
      ) AS associations
  `, [scope, di]);

  res.json({
    contract_version: 1, scope, release_id: result.release_id,
    associations: result.associations.map(({ namespace, value, component_prices, ...association }) => {
      const key: CatalogKey = { namespace, value };
      return {
        ...association,
        specification: { key, href: "/catalog/archive/product_spec/" + [namespace, value].map(encodeURIComponent).join("/") },
        component_prices: component_prices.map(quote => {
          const path = "/catalog/quotes/" + encodeURIComponent(quote.price_id);
          return { ...traceQuote(quote), href: path, api_href: "/api/v1" + path };
        })
      };
    })
  } satisfies UdiSourceAssociationLookup);
}
