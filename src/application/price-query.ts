import express from "express";
import type { Pool } from "pg";
import type {
  PriceSearchFilters, PriceSearchResponse, PublicPriceWithCorrection
} from "../../contracts/price-v1.d.ts";

const exactFilters = [
  "round_id", "published_group", "price_type", "unit", "region",
  "product_spec_id", "kit_version_id", "product_system"
] as const;
const pageSize = 30;

export function searchConditions(query: express.Request["query"]) {
  const { q = "", pack_quantity, after, ...tags } = query;
  const inputs = [q, pack_quantity, after, ...exactFilters.map((key) => tags[key])];
  if (!inputs.every((value) => value === undefined ||
    (typeof value === "string" && value.length <= 200 && !value.includes("\0")))) return null;
  if (typeof q !== "string") return null;

  const values = [q.trim()];
  const bind = (value: string) => `$${values.push(value)}`;
  const systemCode = /^GH\d{10}$/i.test(values[0]) ? " OR kit_version_id = upper($1)" : "";
  const conditions = [`($1 = '' OR price_id = $1 OR strpos(lower(product_system), lower($1)) > 0
    OR strpos(lower(applicant), lower($1)) > 0 OR strpos(lower(product_alias), lower($1)) > 0
    OR CASE WHEN subject_kind = 'kit' THEN strpos(lower(source#>>'{system_award,category}'), lower($1)) > 0 ELSE false END
    ${systemCode})`];
  for (const key of exactFilters) {
    const value = tags[key];
    if (typeof value === "string" && value) {
      conditions.push(`${key} = ${bind(value)}`);
      if (key === "product_system") conditions.push("subject_kind = 'kit_category'");
    }
  }
  if (pack_quantity === "unknown") {
    conditions.push("pack_quantity IS NULL");
  } else if (typeof pack_quantity === "string") {
    if (!/^[1-9]\d{0,9}$/.test(pack_quantity) || Number(pack_quantity) > 2147483647) return null;
    conditions.push(`pack_quantity = ${bind(pack_quantity)}::integer`);
  }
  if (typeof after === "string" && after) conditions.push(`price_id > ${bind(after)}`);
  return { values, where: conditions.join(" AND ") };
}

const publishedFilters = [
  "round_id", "published_group", "price_type", "pack_quantity", "unit"
] as const satisfies readonly (keyof PriceSearchFilters)[];

const filterOptions = publishedFilters.map((key) => {
  // Find the next distinct value using the same ordering as the public tag list.
  // Each lookup can skip the entire run of duplicates using the leading index key.
  const options = `
    WITH RECURSIVE options(value) AS (
      (SELECT ${key} FROM orth_catalog.price_search_v1
       WHERE ${key} IS NOT NULL ORDER BY ${key} LIMIT 1)
      UNION ALL
      SELECT next_value.value
      FROM options
      CROSS JOIN LATERAL (
        SELECT ${key} AS value FROM orth_catalog.price_search_v1
        WHERE ${key} > options.value ORDER BY ${key} LIMIT 1
      ) AS next_value
    )
    SELECT ARRAY(SELECT value FROM options ORDER BY value)`;
  // Unknown quantity is selectable and sorts last. Other options exclude null.
  const unknown = key === "pack_quantity" ? ` || ARRAY(SELECT NULL::integer WHERE EXISTS (
    SELECT 1 FROM orth_catalog.price_search_v1 WHERE pack_quantity IS NULL
  ))` : "";
  return `'${key}', (${options}${unknown})`;
}).join(",\n");

type PriceSearch = NonNullable<ReturnType<typeof searchConditions>>;

const noticeJson = (alias: string) => `jsonb_build_object(
  'publisher', ${alias}.source->>'publisher', 'notice_title', ${alias}.source->>'notice_title',
  'notice_url', ${alias}.source->>'notice_url')`;

function matchingPricesQuery(search: PriceSearch, systemsOnly = false) {
  return `
    SELECT COALESCE(jsonb_agg(to_jsonb(result) - 'product_alias' ||
      jsonb_build_object('superseded_by_price_id', replacement.price_id, 'source', ${noticeJson("result")})
      ORDER BY result.price_id), '[]') AS prices
    FROM (
      SELECT * FROM orth_catalog.price_search_v1
      WHERE ${search.where}${systemsOnly ? " AND subject_kind IN ('kit_category', 'kit')" : ""}
      ORDER BY price_id
      LIMIT ${pageSize + 1}
    ) AS result
    LEFT JOIN orth_catalog.price_v1 AS replacement ON replacement.supersedes_price_id = result.price_id
  `;
}

function pricePage(prices: PriceSearchResponse["prices"]) {
  return {
    prices: prices.slice(0, pageSize),
    next_cursor: prices.length > pageSize ? prices[pageSize - 1].price_id : null
  };
}

export async function searchSystemPrices(pool: Pick<Pool, "query">, query: express.Request["query"]) {
  const search = searchConditions({ q: query.q, round_id: query.round_id, after: query.after });
  if (!search) return null;
  const { rows: [{ prices }] } = await pool.query<Pick<PriceSearchResponse, "prices">>(
    matchingPricesQuery(search, true), search.values);
  return pricePage(prices);
}

export function createPriceQueryRouter(pool: Pool) {
  const router = express.Router();
  router.get("/", async (req, res) => {
    const search = searchConditions(req.query);
    if (!search) {
      res.status(400).json({ error: "invalid_price_search" });
      return;
    }
    const { rows: [{ prices, filters }] } = await pool.query<Pick<PriceSearchResponse, "prices" | "filters">>(`
      SELECT (${matchingPricesQuery(search)}) AS prices, (
        SELECT jsonb_build_object(${filterOptions})
      ) AS filters
    `, search.values);
    res.json({ ...pricePage(prices), filters } satisfies PriceSearchResponse);
  });
  router.get("/:priceId", async (req, res) => {
    const { rows: [row] } = await pool.query<{ snapshot: PublicPriceWithCorrection }>(`
      SELECT to_jsonb(price) || jsonb_build_object('source', ${noticeJson("price")},
        'superseded_by_price_id', replacement.price_id) AS snapshot
      FROM orth_catalog.price_v1 AS price
      LEFT JOIN orth_catalog.price_v1 AS replacement ON replacement.supersedes_price_id = price.price_id
      WHERE price.price_id = $1
    `, [req.params.priceId]);
    if (!row) {
      res.status(404).json({ error: "price_not_found" });
      return;
    }
    const { superseded_by_price_id, ...snapshot } = row.snapshot;
    res.json(req.query.include_correction === "1" ? { ...snapshot, superseded_by_price_id } : snapshot);
  });
  return router;
}
