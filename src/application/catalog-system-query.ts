import express from "express";
import type { Pool } from "pg";
import { catalogQuote, withoutEvidence } from "./price-business.ts";
import type {
  CatalogKey, CatalogList, CatalogPrice, CatalogStatus, CatalogSystem, CatalogSystemResponse, CatalogSystemSummary
} from "../../contracts/catalog-v1.d.ts";

export const catalogSystemStatus = {
  awarded: "中选",
  not_awarded: "未中选",
  not_bid: "未投标",
  outside_scope: "非招标范围",
  revoked: "取消资格",
  unknown: "待确认"
} satisfies Record<CatalogStatus["kind"], string>;

const pageSize = 30;

interface SystemFilters {
  q?: string;
  namespace?: string;
  status?: string;
  cursor: CatalogKey | null;
}

function validText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200 && !value.includes("\0");
}

export function validCatalogKeyPart(value: unknown): value is string {
  return validText(value) && value.trim().length > 0;
}

function encodeCursor(namespace: string, value: string) {
  return Buffer.from(JSON.stringify([namespace, value])).toString("base64url");
}

function readCursor(cursor: unknown): CatalogKey | null {
  if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]{1,4096}$/.test(cursor)) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(decoded) && decoded.length === 2) {
      const [namespace, value] = decoded;
      if (validCatalogKeyPart(namespace) && validCatalogKeyPart(value) && encodeCursor(namespace, value) === cursor) {
        return { namespace, value };
      }
    }
  } catch {
    // A malformed cursor is an invalid query parameter.
  }
  return null;
}

export function systemFilters(query: express.Request["query"]): SystemFilters | null {
  const { q, namespace, status } = query;
  const pagination = priceSystemFilters(query);
  if ((q !== undefined && !validText(q)) ||
      (namespace !== undefined && !validCatalogKeyPart(namespace)) ||
      (status !== undefined && (typeof status !== "string" || !Object.hasOwn(catalogSystemStatus, status))) ||
      !pagination) return null;
  return { q, namespace, status, ...pagination };
}

export function priceSystemFilters({ after }: express.Request["query"]): Pick<SystemFilters, "cursor"> | null {
  if (after === undefined) return { cursor: null };
  const cursor = readCursor(after);
  return cursor ? { cursor } : null;
}

function systemPage(rows: { snapshot: CatalogSystemSummary }[]): CatalogList<CatalogSystemSummary> {
  const items = rows.slice(0, pageSize).map(({ snapshot }) => snapshot);
  const last = items.at(-1);
  return {
    contract_version: 1, items,
    next_cursor: rows.length > pageSize && last
      ? encodeCursor(last.key.namespace, last.key.value)
      : null
  };
}

export async function queryCatalogSystems(
  pool: Pick<Pool, "query">, { q, namespace, status, cursor }: SystemFilters, priceId?: string
) {
  const { rows } = await pool.query<{ snapshot: CatalogSystemSummary }>(`
    SELECT system.snapshot - 'members' - 'price_links' AS snapshot
    FROM orth_catalog.catalog_system_v1 AS system
    WHERE ($1::text IS NULL OR system.namespace = $1)
      AND ($2::text IS NULL OR system.snapshot#>>'{status,kind}' = $2)
      AND ($3::text IS NULL OR system.value = $3 OR strpos(system.snapshot->>'name', $3) > 0)
      AND ($4::text IS NULL OR (system.namespace COLLATE "C", system.value COLLATE "C") > ($4, $5))
      AND ($6::text IS NULL OR EXISTS (
        SELECT 1 FROM orth_catalog.catalog_system_price_v1 AS reference
        WHERE (reference.namespace, reference.value, reference.price_id) = (system.namespace, system.value, $6)
      ))
    ORDER BY system.namespace COLLATE "C", system.value COLLATE "C"
    LIMIT ${pageSize + 1}
  `, [namespace ?? null, status ?? null, q || null, cursor?.namespace ?? null, cursor?.value ?? null, priceId ?? null]);
  return systemPage(rows);
}

export type CatalogSystemRead = Omit<CatalogSystemResponse, "system" | "prices"> & {
  system: CatalogSystem; prices: CatalogPrice[];
};
export async function queryCatalogSystem(pool: Pick<Pool, "query">, { namespace, value }: CatalogKey): Promise<CatalogSystemRead | null> {
  const { rows: [detail] } = await pool.query<{ system: CatalogSystem; prices: CatalogPrice[] }>(`
    SELECT system.snapshot AS system, ARRAY(
      SELECT price.snapshot
      FROM jsonb_array_elements(system.snapshot->'price_links') WITH ORDINALITY AS link(snapshot, position)
      JOIN orth_catalog.catalog_price_v1 AS price ON price.price_id = link.snapshot->>'price_id'
      ORDER BY link.position
    ) AS prices
    FROM orth_catalog.catalog_system_v1 AS system
    WHERE system.namespace = $1 AND system.value = $2
  `, [namespace, value]);
  return detail ? { contract_version: 1, ...detail } : null;
}

export async function queryCatalogPrice(pool: Pick<Pool, "query">, priceId: string): Promise<CatalogPrice | null> {
  const { rows: [price] } = await pool.query<{ snapshot: CatalogPrice }>(`
    SELECT snapshot FROM orth_catalog.catalog_price_v1 WHERE price_id = $1
  `, [priceId]);
  return price?.snapshot ?? null;
}

export async function queryCatalogPricedComponents(pool: Pick<Pool, "query">, system: CatalogSystem) {
  const components = system.members.map(member => member.component);
  if (!components.length) return [];
  const { rows } = await pool.query<CatalogKey>(`
    SELECT requested.namespace, requested.value
    FROM jsonb_to_recordset($1) AS requested(namespace text, value text)
    JOIN orth_catalog.catalog_component_v1 AS component
      ON (component.namespace, component.value) = (requested.namespace, requested.value)
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(component.snapshot->'price_ids') AS reference(price_id)
      JOIN orth_catalog.catalog_price_v1 AS price USING (price_id)
      WHERE price.snapshot->>'subject_kind' = 'component'
        AND price.snapshot->'component' = component.snapshot->'key'
    )
  `, [JSON.stringify(components)]);
  return rows;
}

export function createCatalogSystemQueryRouter(pool: Pool) {
  const router = express.Router();
  router.get("/systems", async (req, res) => {
    const filters = systemFilters(req.query);
    if (!filters) {
      res.status(400).json({ error: "invalid_catalog_system_search" });
      return;
    }
    const result = await queryCatalogSystems(pool, filters);
    res.json({ ...result, items: result.items.map(withoutEvidence) });
  });
  router.get("/systems/:namespace/:value", async (req, res) => {
    const { namespace, value } = req.params;
    if (!validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).json({ error: "invalid_catalog_system_key" });
      return;
    }
    const detail = await queryCatalogSystem(pool, { namespace, value });
    if (!detail) res.status(404).json({ error: "catalog_system_not_found" });
    else res.json({ ...detail, system: { ...withoutEvidence(detail.system), members: detail.system.members.map(withoutEvidence),
      price_links: detail.system.price_links.map(({ price_id }) => ({ price_id })) },
      prices: detail.prices.map(catalogQuote) } satisfies CatalogSystemResponse);
  });
  router.get("/prices/:priceId/systems", async (req, res) => {
    const filters = priceSystemFilters(req.query);
    const { priceId } = req.params;
    if (!filters || !validCatalogKeyPart(priceId)) {
      res.status(400).json({ error: "invalid_catalog_price_system_search" });
      return;
    }
    if (!await queryCatalogPrice(pool, priceId)) {
      res.status(404).json({ error: "price_not_found" });
      return;
    }
    const result = await queryCatalogSystems(pool, filters, priceId);
    res.json({ ...result, items: result.items.map(withoutEvidence) });
  });
  return router;
}
