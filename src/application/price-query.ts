import express from "express";
import type { Pool } from "pg";
import { sportsPriceLabels, sportsRound } from "../sports-procurement.ts";
import { canReadPriceHistory } from "./web-access.ts";
import { authorizeGuestQuote } from "./web-guest-access.ts";
import type {
  PriceSearchFilters, PriceSearchResponse, PublicPriceWithCorrection
} from "../../contracts/price-v1.d.ts";

const exactFilters = [
  "round_id", "published_group", "price_type", "unit", "region",
  "product_spec_id", "kit_version_id", "product_system", "subject_kind"
] as const;
const pageSize = 30;

export function searchConditions(query: express.Request["query"]) {
  const { q = "", pack_quantity, after, sports_basis, ...tags } = query;
  const inputs = [q, pack_quantity, after, sports_basis, ...exactFilters.map((key) => tags[key])];
  if (!inputs.every((value) => value === undefined ||
    (typeof value === "string" && value.length <= 200 && !value.includes("\0")))) return null;
  if (typeof q !== "string") return null;

  const values = [q.trim()];
  const bind = (value: string) => `$${values.push(value)}`;
  const systemCode = /^GH\d{10}$/i.test(values[0]) ? " OR kit_version_id = upper($1)" : "";
  const conditions = [`($1 = '' OR price_id = $1 OR strpos(lower(product_system), lower($1)) > 0
    OR strpos(lower(applicant), lower($1)) > 0 OR strpos(lower(product_alias), lower($1)) > 0
    OR CASE WHEN subject_kind = 'kit' THEN strpos(lower(source#>>'{system_award,category}'), lower($1)) > 0 ELSE false END
    OR (source ? 'spine_award' AND (
      strpos(lower(source#>>'{spine_award,category}'), lower($1)) > 0
      OR lower(source#>>'{spine_award,subject_code}') = lower($1)
      OR lower(source#>>'{spine_award,parent_system_code}') = lower($1)))
    OR (source ? 'trauma_award' AND (
      strpos(lower(source#>>'{trauma_award,category}'), lower($1)) > 0
      OR lower(source#>>'{trauma_award,component_code}') = lower($1)
      OR lower(source#>>'{trauma_award,specification_code}') = lower($1)
      OR lower(source#>>'{trauma_award,registration}') = lower($1)
      OR lower(source#>>'{trauma_award,model}') = lower($1)
      OR lower(source#>>'{trauma_award,specification}') = lower($1)))
    OR (source ? 'sports_award' AND (
      strpos(lower(source#>>'{sports_award,category}'), lower($1)) > 0
      OR strpos(lower(source#>>'{sports_award,registrant}'), lower($1)) > 0
      OR lower(source#>>'{sports_award,registration}') = lower($1)
      OR lower(source#>>'{sports_award,product_code}') = lower($1)
      OR lower(source#>>'{sports_award,model}') = lower($1)
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(source#>'{sports_award,configurations}') AS spec
        WHERE lower(spec->>'specification_code') = lower($1) OR lower(spec->>'model') = lower($1)
          OR lower(spec->>'specification') = lower($1)
      )))
    ${systemCode})`];
  for (const key of exactFilters) {
    const value = tags[key];
    if (typeof value === "string" && value) {
      conditions.push(`${key} = ${bind(value)}`);
      if (key === "product_system") conditions.push("subject_kind = 'kit_category'");
    }
  }
  if (typeof sports_basis === "string" && sports_basis) {
    if (!Object.hasOwn(sportsPriceLabels, sports_basis)) return null;
    conditions.push(`source#>>'{sports_award,basis}' = ${bind(sports_basis)}`);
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

function matchingPricesQuery(search: PriceSearch, object?: "system" | "component") {
  return `
    SELECT COALESCE(jsonb_agg(to_jsonb(result) - 'product_alias' ||
      jsonb_build_object('superseded_by_price_id', replacement.price_id, 'source', ${noticeJson("result")})
      || CASE WHEN result.source ? 'sports_award' THEN jsonb_build_object(
        'sports_basis', result.source#>>'{sports_award,basis}',
        'sports_configuration', coalesce(result.source#>>'{sports_award,model}', result.source#>>'{sports_award,product_code}'))
        ELSE '{}'::jsonb END
      ORDER BY result.price_id), '[]') AS prices
    FROM (
      SELECT * FROM orth_catalog.price_search_v1
      WHERE ${search.where}${object === "system" ? " AND subject_kind IN ('kit_category', 'kit')" :
        object === "component" ? " AND subject_kind = 'component'" : ""}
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

export function isTraumaRound(round: unknown) {
  return round === "LH-HD2023-12" || round === "trauma-henan-alliance-2021" ||
    round === "trauma-jjj-3n-2022" || round === "trauma-jjj-renewal-2026";
}

export function quoteSearchConditions(query: express.Request["query"]) {
  const object = query.object;
  if (object !== undefined && object !== "" && object !== "system" && object !== "component") return null;
  const sports = query.round_id === sportsRound;
  if (object === "component" && query.round_id !== "GH-HD2022-1" && !isTraumaRound(query.round_id) && !sports) return null;
  return searchConditions({ q: query.q, round_id: query.round_id, after: query.after,
    ...((sports || isTraumaRound(query.round_id)) && { region: query.region }),
    ...(sports && { sports_basis: query.sports_basis }) });
}

export async function searchQuotePrices(pool: Pick<Pool, "query">, query: express.Request["query"]) {
  const search = quoteSearchConditions(query);
  if (!search) return null;
  const object = isTraumaRound(query.round_id) ? (query.object === "system" ? "system" : "component") : query.round_id === "GH-HD2022-1" || query.round_id === sportsRound ?
    (query.object === "system" || query.object === "component" ? query.object : undefined) : "system";
  const { rows: [{ prices }] } = await pool.query<Pick<PriceSearchResponse, "prices">>(
    matchingPricesQuery(search, object), search.values);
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
    if (!await authorizeGuestQuote(pool, req, res, req.params.priceId)) return;
    const { superseded_by_price_id, ...snapshot } = row.snapshot;
    if (!canReadPriceHistory(res)) {
      res.json({ ...snapshot, supersedes_price_id: null });
      return;
    }
    res.json(req.query.include_correction === "1" ? { ...snapshot, superseded_by_price_id } : snapshot);
  });
  return router;
}
