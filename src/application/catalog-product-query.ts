import express from "express";
import type { Request } from "express";
import type { Pool } from "pg";
import type {
  CatalogKey, CatalogList, CatalogMember, CatalogPrice, CatalogProduct, CatalogProductMatch, CatalogProductResponse, CatalogProductSearchHit, CatalogSpecification, CatalogSystemSummary, PublicCatalogProductSearchHit
} from "../../contracts/catalog-v1.d.ts";
import { pageCsp, webPageForRequest } from "./page.ts";
import { catalogQuote, publicCatalogProduct, publicProductMatch, traceQuote, withoutEvidence } from "./price-business.ts";
import type { SpecificationIdentifier } from "../../contracts/specification-v1.d.ts";
import {
  catalogProductDetailPage, catalogProductPath, catalogProductSearchPage, catalogProductUnavailablePage
} from "./catalog-product-page.ts";

const productApiPath = "/api/v1/catalog/products";
const pageSize = 30;
type ProductKind = CatalogProduct["kind"];
type ProductPosition = [kind: ProductKind, namespace: string, value: string];

function validText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && !value.includes("\0");
}

function validKeyPart(value: unknown): value is string {
  return validText(value) && value.length > 0;
}

function validKind(value: unknown): value is ProductKind {
  return value === "component" || value === "product_spec";
}

function encodeCursor([kind, namespace, value]: ProductPosition) {
  return Buffer.from(JSON.stringify([kind, namespace, value])).toString("base64url");
}

function parseCursor(after: unknown): ProductPosition | null {
  if (typeof after !== "string" || after.length > 5000 || !/^[A-Za-z0-9_-]+$/.test(after)) return null;
  try {
    const parts: unknown = JSON.parse(Buffer.from(after, "base64url").toString("utf8"));
    if (!Array.isArray(parts) || parts.length !== 3) return null;
    const [kind, namespace, value] = parts;
    if (!validKind(kind) || !validKeyPart(namespace) || !validKeyPart(value)) return null;
    const position: ProductPosition = [kind, namespace, value];
    return encodeCursor(position) === after ? position : null;
  } catch {
    return null;
  }
}

function list<Item>(rows: Item[], productOf: (item: Item) => { kind: ProductKind; key: CatalogKey }): CatalogList<Item> {
  let next_cursor = null;
  if (rows.length > pageSize) {
    const { kind, key } = productOf(rows[pageSize - 1]);
    next_cursor = encodeCursor([kind, key.namespace, key.value]);
  }
  return { contract_version: 1, items: rows.slice(0, pageSize), next_cursor };
}

export function productFilters({ q = "", kind, namespace, after }: Request["query"]) {
  const cursor = after === undefined ? null : parseCursor(after);
  if (!validText(q) || (kind !== undefined && !validKind(kind)) ||
      (namespace !== undefined && !validKeyPart(namespace)) || (after !== undefined && !cursor)) return null;
  return { q, kind, namespace, cursor };
}

async function searchProducts(pool: Pool, { q, kind, namespace, cursor }: NonNullable<ReturnType<typeof productFilters>>) {
  const { rows } = await pool.query<{
    product: CatalogProduct; name_match: boolean; code_match: boolean; identifiers: SpecificationIdentifier[];
  }>(`
    WITH products AS (
      SELECT 'component'::text AS kind, namespace, value, snapshot FROM orth_catalog.catalog_component_v1
      WHERE $2::text IS NULL OR $2 = 'component'
      UNION ALL
      SELECT 'product_spec' AS kind, namespace, value, snapshot FROM orth_catalog.catalog_specification_v1
      WHERE $2::text IS NULL OR $2 = 'product_spec'
    ), keyed AS (
      SELECT kind COLLATE "C", namespace COLLATE "C", value COLLATE "C" AS code, snapshot
      FROM products
    )
    SELECT snapshot AS product, name_match, code_match, identifiers
    FROM keyed
    CROSS JOIN LATERAL (
      SELECT $1 <> '' AND strpos(lower(snapshot->>'name'), lower($1)) > 0 AS name_match,
             $1 <> '' AND code = $1 AS code_match
    ) AS matched
    CROSS JOIN LATERAL (
      SELECT ARRAY(
        SELECT identifier FROM jsonb_array_elements(snapshot->'identifiers') AS items(identifier)
        WHERE $1 <> '' AND identifier->>'value' = $1
          AND (identifier->>'scheme' = 'registration_number' OR
               (kind = 'product_spec' AND identifier->>'scheme' IN ('nhsa_27', 'udi_di')))
          AND identifier->'evidence' <> '[]'::jsonb
      ) AS identifiers
    ) AS observed
    WHERE ($3::text IS NULL OR namespace = $3)
      AND (kind, namespace, code) > ($4, $5, $6)
      AND ($1 = '' OR name_match OR code_match OR cardinality(identifiers) > 0)
    ORDER BY kind, namespace, code
    LIMIT ${pageSize + 1}
  `, [q, kind, namespace, ...(cursor ?? ["", "", ""])]);
  return list(rows.map(({ product, name_match, code_match, identifiers }): CatalogProductSearchHit => {
    const matches: CatalogProductMatch[] = [];
    if (name_match) matches.push({ kind: "name" });
    if (code_match) matches.push({ kind: "catalog_code" });
    for (const identifier of identifiers) matches.push({ kind: "identifier", identifier });
    return { product, matches };
  }), ({ product }) => product);
}

function productKey({ kind, namespace, value }: Request["params"]) {
  return validKind(kind) && validKeyPart(namespace) && validKeyPart(value) ? { kind, namespace, value } : null;
}

export type CatalogProductRead = Omit<CatalogProductResponse, "product" | "systems" | "prices" | "component_prices"> & {
  product: CatalogProduct;
  systems: { system: CatalogSystemSummary; members: CatalogMember[] }[];
  prices: CatalogPrice[];
  component_prices: Exclude<Extract<CatalogPrice, { subject_kind: "component" }>, { source: unknown }>[];
};

async function findProduct(pool: Pool, { kind, namespace, value }: CatalogKey & { kind: ProductKind }) {
  const view = kind === "component" ? "catalog_component_v1" : "catalog_specification_v1";
  const { rows: [detail] } = await pool.query<Omit<CatalogProductRead, "contract_version">>(`
    SELECT product.snapshot AS product,
      ARRAY(
        SELECT quote.snapshot
        FROM jsonb_array_elements_text(product.snapshot->'price_ids') AS reference(price_id)
        JOIN orth_catalog.catalog_price_v1 AS quote USING (price_id)
        WHERE quote.snapshot->>'subject_kind' = $3
          AND ($3 <> 'component' OR quote.snapshot->'component' = product.snapshot->'key')
        ORDER BY quote.price_id COLLATE "C"
      ) AS prices,
      ARRAY(
        SELECT quote.snapshot
        FROM jsonb_array_elements_text(component.snapshot->'price_ids') AS reference(price_id)
        JOIN orth_catalog.catalog_price_v1 AS quote USING (price_id)
        WHERE $3 = 'product_spec'
          AND quote.snapshot->>'subject_kind' = 'component' AND NOT (quote.snapshot ? 'source')
          AND quote.snapshot->'component' = component.snapshot->'key'
        ORDER BY quote.price_id COLLATE "C"
      ) AS component_prices,
      ARRAY(
        SELECT jsonb_build_object('system', system.snapshot - 'members' - 'price_links', 'members', ARRAY(
          SELECT member FROM jsonb_array_elements(system.snapshot->'members') WITH ORDINALITY AS members(member, position)
          WHERE member->'component' = component.snapshot->'key' ORDER BY position
        ))
        FROM orth_catalog.catalog_system_v1 AS system
        WHERE system.snapshot->'members' @> jsonb_build_array(jsonb_build_object('component', component.snapshot->'key'))
          AND component.snapshot IS NOT NULL
        ORDER BY system.namespace COLLATE "C", system.value COLLATE "C"
      ) AS systems
    FROM orth_catalog.${view} AS product
    LEFT JOIN orth_catalog.catalog_component_v1 AS component
      ON (component.namespace, component.value) = (
        CASE WHEN $3 = 'component' THEN product.namespace ELSE product.snapshot#>>'{component,namespace}' END,
        CASE WHEN $3 = 'component' THEN product.value ELSE product.snapshot#>>'{component,value}' END
      )
    WHERE product.namespace = $1 AND product.value = $2
  `, [namespace, value, kind]);
  return detail ? { contract_version: 1, ...detail } satisfies CatalogProductRead : null;
}

async function listSpecifications(pool: Pool, { namespace, value }: CatalogKey, cursor: ProductPosition | null) {
  const { rows: [result] } = await pool.query<{ specifications: CatalogSpecification[] }>(`
    SELECT ARRAY(
      SELECT specification.snapshot FROM orth_catalog.catalog_specification_v1 AS specification
      WHERE (specification.snapshot#>>'{component,namespace}', specification.snapshot#>>'{component,value}') =
            (component.namespace, component.value)
        AND (specification.namespace COLLATE "C", specification.value COLLATE "C") > ($3, $4)
      ORDER BY specification.namespace COLLATE "C", specification.value COLLATE "C"
      LIMIT ${pageSize + 1}
    ) AS specifications
    FROM orth_catalog.catalog_component_v1 AS component
    WHERE component.namespace = $1 AND component.value = $2
  `, [namespace, value, cursor?.[1] ?? "", cursor?.[2] ?? ""]);
  return result ? list(result.specifications, (specification) => specification) : null;
}

export function createCatalogProductRouter(pool: Pool) {
  const router = express.Router();

  router.get(productApiPath, async (req, res) => {
    const filters = productFilters(req.query);
    if (!filters) {
      res.status(400).json({ error: "invalid_catalog_product_search" });
      return;
    }
    const result = await searchProducts(pool, filters);
    res.json({ ...result, items: result.items.map(({ product, matches }) => ({
      product: publicCatalogProduct(product), matches: matches.map(publicProductMatch)
    })) } satisfies CatalogList<PublicCatalogProductSearchHit>);
  });

  router.get(`${productApiPath}/:kind/:namespace/:value`, async (req, res) => {
    const key = productKey(req.params);
    if (!key) {
      res.status(400).json({ error: "invalid_catalog_product_key" });
      return;
    }
    const detail = await findProduct(pool, key);
    if (detail) res.json({ ...detail, product: publicCatalogProduct(detail.product),
      systems: detail.systems.map(({ system, members }) => ({
        system: withoutEvidence(system), members: members.map(withoutEvidence)
      })), prices: detail.prices.map(catalogQuote),
      component_prices: detail.component_prices.map(traceQuote) } satisfies CatalogProductResponse);
    else res.status(404).json({ error: "catalog_product_not_found" });
  });

  router.get(`${productApiPath}/component/:namespace/:value/specifications`, async (req, res) => {
    const key = productKey({ ...req.params, kind: "component" });
    const { after } = req.query;
    const cursor = after === undefined ? null : parseCursor(after);
    if (!key || (after !== undefined && cursor?.[0] !== "product_spec")) {
      res.status(400).json({ error: "invalid_catalog_specification_search" });
      return;
    }
    const specifications = await listSpecifications(pool, key, cursor);
    if (specifications) res.json({ ...specifications, items: specifications.items.map(publicCatalogProduct) });
    else res.status(404).json({ error: "catalog_product_not_found" });
  });

  router.get(catalogProductPath, async (req, res) => {
    const filters = productFilters({ ...req.query, kind: req.query.kind === "" ? undefined : req.query.kind });
    res.set("Content-Security-Policy", pageCsp);
    if (!filters) {
      res.status(400).send(webPageForRequest(res, catalogProductSearchPage({}, null), req.originalUrl));
      return;
    }
    const page = catalogProductSearchPage(filters, await searchProducts(pool, filters), typeof req.query.after === "string" ? req.query.after : undefined);
    res.send(webPageForRequest(res, page, req.originalUrl));
  });

  router.get(`${catalogProductPath}/:kind/:namespace/:value`, async (req, res) => {
    const key = productKey(req.params);
    const { after } = req.query;
    const cursor = after === undefined ? null : parseCursor(after);
    res.set("Content-Security-Policy", pageCsp);
    if (!key || (after !== undefined && (key.kind !== "component" || cursor?.[0] !== "product_spec"))) {
      res.status(400).send(webPageForRequest(res, catalogProductUnavailablePage("产品编号或分页参数无效。"), req.originalUrl));
      return;
    }
    const detail = await findProduct(pool, key);
    if (!detail) {
      res.status(404).send(webPageForRequest(res, catalogProductUnavailablePage("暂无该编号对应的已发布产品。"), req.originalUrl));
      return;
    }
    const specifications = key.kind === "component" ? await listSpecifications(pool, key, cursor) : null;
    res.send(webPageForRequest(res, catalogProductDetailPage(detail, specifications ?? undefined), req.originalUrl));
  });

  return router;
}
