import { resolve } from "node:path";
import express from "express";
import type { Pool } from "pg";
import type {
  CatalogComponent, CatalogPrice, CatalogPublishedData, CatalogReconciliationRow, CatalogSpecification, CatalogSystem
} from "../contracts/catalog-v1.d.ts";
import { attachmentPath, sha256 } from "./attachments.ts";
import { awardSheet, type CatalogDocument } from "./catalog-sources.ts";
import { catalogSheets, componentSheet, specificationSheet, systemSheet,
  type CatalogSelection, type CatalogSourceRow } from "./catalog-workbook.ts";

const digestPattern = /^[a-f0-9]{64}$/;
const dispositionValues = new Set(["pending_review", "reviewed", "published", "duplicate", "unmatched", "conflict", "invalid"]);
const selectionFields = { systems: "system", components: "component", specifications: "product_spec", prices: "price" } as const;

function parseSelection(input: unknown): CatalogSelection[] | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const choices: CatalogSelection[] = [];
  for (const [field, values] of Object.entries(input)) {
    if (!Object.hasOwn(selectionFields, field) || !Array.isArray(values)) return null;
    const kind = selectionFields[field as keyof typeof selectionFields];
    for (const value of values) {
      if (choices.length >= 100 || typeof value !== "string" || !value.trim() || value.length > 200) return null;
      if (!choices.some((entry) => entry.kind === kind && entry.value === value)) choices.push({ kind, value });
    }
  }
  return choices.length ? choices : null;
}

interface Replay {
  replay_id: string;
  parser_version: string;
  evidence_version: string;
  scope: { round_id: string; source_region: string; source_version: string };
  supply_source: CatalogDocument;
  award_source: CatalogDocument;
  imported_at: Date;
}
type Publication = "pending_review" | "reviewed" | "published";
interface SystemMatch { code: string; publication: Publication }
type ReplayRow = CatalogSourceRow & {
  effective_disposition: CatalogReconciliationRow["disposition"];
  publication: Publication;
  system_matches: SystemMatch[] | null;
};

function formatRow(replay: Replay, row: ReplayRow) {
  const award = row.sheet_name === awardSheet;
  const source = award ? replay.award_source : replay.supply_source;
  const { title, url, notice_url, sha256 } = source;
  const columns = Object.keys(row.original_cells).sort((a, b) => a.length - b.length || a.localeCompare(b));
  return {
    kind: row.kind, key: row.value ? { namespace: replay.scope.round_id.toLowerCase(), value: row.value } : null,
    evidence: { title, url, notice_url, sha256, sheet_name: row.sheet_name, row_number: row.row_number,
      cells: columns.map((column) => column + row.row_number),
      ...(award ? { price_cell: "G" + row.row_number } : {}) },
    disposition: row.effective_disposition, reason: row.reason, publication: row.publication,
    original_cells: row.original_cells,
    ...(award ? { system_matches: row.system_matches ?? [] } : {}),
    ...(row.component_price_id ? { component_price_id: row.component_price_id } : {})
  } satisfies CatalogReconciliationRow & {
    publication: Publication; original_cells: CatalogSourceRow["original_cells"];
    system_matches?: SystemMatch[]; component_price_id?: string;
  };
}

async function getReplay(pool: Pool, id: string) {
  return (await pool.query<Replay>("SELECT * FROM orth_governance.catalog_replay WHERE replay_id = $1", [id])).rows[0];
}

function rowStates(award: boolean) {
  const relationStatus = award ? "coalesce(relations.disposition, 'pending_review')" : "coalesce(reviewed.publication, 'pending_review')";
  const matches = award ? "relations.system_matches" : "NULL::jsonb";
  const publication = award ? `CASE
      WHEN published.candidate_id IS NOT NULL THEN 'published'
      WHEN original_price.reviewed_at IS NOT NULL OR reviewed.publication IS NOT NULL THEN 'reviewed'
      ELSE 'pending_review' END` : relationStatus;
  const relationJoin = award ? `
    LEFT JOIN orth_governance.import_candidate AS original_price ON original_price.price_id = row.value
    LEFT JOIN orth_catalog.publication_revision AS published ON published.candidate_id = original_price.price_id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('code', link.code, 'publication',
                         CASE WHEN row.disposition = 'conflict' THEN 'pending_review'
                              ELSE coalesce(item.publication, 'pending_review') END) ORDER BY link.code COLLATE "C") AS system_matches,
             CASE WHEN bool_and(item.publication IS NOT DISTINCT FROM 'published') THEN 'published'
                  WHEN bool_and(item.publication IS NOT NULL) THEN 'reviewed' END AS disposition
      FROM unnest(row.matched_system_codes) AS link(code)
      LEFT JOIN reviewed AS item ON item.kind = 'system' AND item.value = link.code
    ) AS relations ON true` : "";
  return `
    WITH reviewed AS (
      SELECT item.kind, item.value,
             CASE WHEN bool_or(packet.published_at IS NOT NULL) THEN 'published' ELSE 'reviewed' END AS publication
      FROM orth_governance.catalog_review AS packet
      CROSS JOIN LATERAL jsonb_to_recordset(packet.items) AS item(kind text, value text)
      WHERE packet.replay_id = $1 AND packet.reviewed_at IS NOT NULL
      GROUP BY item.kind, item.value
    ), source_rows AS NOT MATERIALIZED (
      SELECT row.*, ${publication} AS publication, ${matches} AS system_matches,
             CASE WHEN row.disposition = 'pending_review' THEN ${relationStatus}
                  ELSE row.disposition END AS effective_disposition
      FROM orth_governance.catalog_replay_row AS row
      LEFT JOIN reviewed USING (kind, value)
      ${relationJoin}
      WHERE row.replay_id = $1 AND row.sheet_name = $2
        AND ($3::text IS NULL OR row.value = $3)
    )
  `;
}

async function reviewSelection(pool: Pool, replayId: string, choices: CatalogSelection[]) {
  return pool.query<CatalogSelection & { available: boolean }>(`
    WITH RECURSIVE chosen(kind, value) AS (
        SELECT kind, value FROM jsonb_to_recordset($2) AS requested(kind text, value text)
        UNION
        SELECT dependency.kind, dependency.value
        FROM chosen
        JOIN orth_governance.catalog_candidate AS candidate
          ON (candidate.replay_id, candidate.kind, candidate.value) = ($1, chosen.kind, chosen.value)
        CROSS JOIN LATERAL jsonb_to_recordset(candidate.dependencies) AS dependency(kind text, value text)
    )
    SELECT chosen.kind, chosen.value, candidate.value IS NOT NULL AS available FROM chosen
    LEFT JOIN orth_governance.catalog_candidate AS candidate
      ON (candidate.replay_id, candidate.kind, candidate.value) = ($1, chosen.kind, chosen.value)
    ORDER BY chosen.kind COLLATE "C", chosen.value COLLATE "C"
  `, [replayId, JSON.stringify(choices)]);
}

async function reviewData(pool: Pool, replayId: string, reviewId: string) {
  const { rows } = await pool.query<{
    kind: CatalogSelection["kind"]; snapshot: CatalogPublishedData[keyof Omit<CatalogPublishedData, "contract_version">][number];
  }>(`
    WITH selected AS (
      SELECT candidate.kind, candidate.value, candidate.snapshot
      FROM orth_governance.catalog_review AS review
      CROSS JOIN LATERAL jsonb_to_recordset(review.items) AS item(kind text, value text)
      JOIN orth_governance.catalog_candidate AS candidate
        ON (candidate.replay_id, candidate.kind, candidate.value) = (review.replay_id, item.kind, item.value)
      WHERE review.replay_id = $1 AND review.review_id = $2
    ), prices_and_facts AS (
      SELECT kind, value, snapshot FROM selected
      UNION ALL
      SELECT 'price', price_id, price.snapshot ||
        '{"contract_version":1,"subject_kind":"component","currency":"CNY"}'::jsonb
      FROM orth_catalog.component_price_v1 AS price
      WHERE EXISTS (
        SELECT 1 FROM selected
        WHERE kind = 'component' AND (selected.snapshot#>>'{key,namespace}', value) =
              (price.snapshot#>>'{component,namespace}', price.snapshot#>>'{component,value}')
      ) AND NOT EXISTS (SELECT 1 FROM selected WHERE kind = 'price' AND value = price.price_id)
    )
    SELECT kind, snapshot FROM prices_and_facts
    ORDER BY kind COLLATE "C", value COLLATE "C"
  `, [replayId, reviewId]);
  const data: CatalogPublishedData = { contract_version: 1, systems: [], components: [], specifications: [], prices: [] };
  for (const { kind, snapshot } of rows) {
    switch (kind) {
      case "system": data.systems.push(snapshot as CatalogSystem); break;
      case "component": data.components.push(snapshot as CatalogComponent); break;
      case "product_spec": data.specifications.push(snapshot as CatalogSpecification); break;
      case "price": data.prices.push(snapshot as CatalogPrice); break;
    }
  }
  for (const component of data.components) {
    component.price_ids = data.prices.filter((price) => price.subject_kind === "component" &&
      price.component.namespace === component.key.namespace && price.component.value === component.key.value)
      .map(({ price_id }) => price_id);
  }
  return data;
}

export function createCatalogGovernanceRouter(pool: Pool, publisher: Pool, operator: string, dataDir: string) {
  const router = express.Router();
  router.get("/", async (_req, res) => {
    const { rows } = await pool.query("SELECT * FROM orth_governance.catalog_replay ORDER BY imported_at DESC, replay_id LIMIT 100");
    res.json(rows);
  });
  router.get("/attempts", async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT attempt.*,
             CASE WHEN finished_at IS NULL AND NOT EXISTS (
               SELECT 1 FROM pg_catalog.pg_stat_activity AS session
               WHERE session.datname = current_database()
                 AND session.application_name = 'orth-catalog:' || attempt.attempt_id::text
             ) THEN 'interrupted' ELSE phase END AS status
      FROM orth_governance.catalog_replay_attempt AS attempt
      ORDER BY started_at DESC, attempt_id LIMIT 100
    `);
    res.json(rows);
  });
  router.param("replayId", async (_req, res, next, id: string) => {
    const replay = digestPattern.test(id) ? await getReplay(pool, id) : undefined;
    if (!replay) {
      res.status(404).json({ error: "catalog_replay_not_found" });
      return;
    }
    res.locals.replay = replay;
    next();
  });
  router.param("reviewId", async (req, res, next, id: string) => {
    const review = digestPattern.test(id) && (await pool.query(`
      SELECT * FROM orth_governance.catalog_review WHERE replay_id = $1 AND review_id = $2
    `, [req.params.replayId, id])).rows[0];
    if (!review) {
      res.status(404).json({ error: "catalog_review_not_found" });
      return;
    }
    res.locals.review = review;
    next();
  });
  router.get("/:replayId", async (req, res) => {
    const { rows: [summary] } = await pool.query(`
      SELECT count(*) FILTER (WHERE sheet_name = $2)::int AS system_rows,
             count(DISTINCT value) FILTER (WHERE sheet_name = $2)::int AS systems,
             count(DISTINCT value) FILTER (WHERE sheet_name = $2 AND original_cells->>'I' = '是')::int AS awarded_systems,
             count(DISTINCT value) FILTER (WHERE sheet_name = $3)::int AS components,
             count(DISTINCT value) FILTER (WHERE sheet_name = $4)::int AS specifications,
             count(*) FILTER (WHERE sheet_name = $5)::int AS national_prices,
             count(*) FILTER (WHERE sheet_name = $5 AND cardinality(matched_system_codes) > 0)::int AS matched_national_prices
      FROM orth_governance.catalog_replay_row WHERE replay_id = $1
    `, [req.params.replayId, systemSheet, componentSheet, specificationSheet, awardSheet]);
    res.json({ ...res.locals.replay, summary });
  });
  router.get("/:replayId/sources/:name", (req, res) => {
    const replay: Replay = res.locals.replay;
    if (req.params.name !== "supply" && req.params.name !== "awards") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const supply = req.params.name === "supply";
    const source = supply ? replay.supply_source : replay.award_source;
    const format = supply ? "xlsx" : "html";
    res.download(attachmentPath(".", source.sha256, format), source.title + "." + format, { root: resolve(dataDir) });
  });
  router.get("/:replayId/rows", async (req, res) => {
    const { sheet, disposition, value, after } = req.query;
    if (typeof sheet !== "string" || !catalogSheets.some((name) => sheet === name) ||
        (disposition !== undefined && (typeof disposition !== "string" || !dispositionValues.has(disposition))) ||
        (value !== undefined && (typeof value !== "string" || !value.trim() || value.length > 200)) ||
        (after !== undefined && (typeof after !== "string" || !/^\d{1,7}$/.test(after)))) {
      res.status(400).json({ error: "invalid_catalog_row_filter" });
      return;
    }
    const { rows: [{ rows, total }] } = await pool.query<{ rows: ReplayRow[]; total: number }>(
      rowStates(sheet === awardSheet) + `
        SELECT (SELECT count(*)::int FROM source_rows WHERE ($4::text IS NULL OR effective_disposition = $4)) AS total,
               coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY row_number)
                         FROM (SELECT * FROM source_rows
                               WHERE ($4::text IS NULL OR effective_disposition = $4) AND row_number > $5
                               ORDER BY row_number LIMIT 101) AS page), '[]'::jsonb) AS rows
      `, [req.params.replayId, sheet, value ?? null, disposition ?? null, Number(after ?? 0)]
    );
    const page = rows.slice(0, 100);
    res.json({ total, items: page.map((row) => formatRow(res.locals.replay, row)),
      next_after: rows.length > 100 ? page.at(-1)?.row_number : null });
  });
  router.get("/:replayId/reviews", async (req, res) => {
    const { rows } = await pool.query(`
      SELECT review_id, submitted_by, submitted_at, reviewed_by, reviewed_at, published_by, published_at
      FROM orth_governance.catalog_review WHERE replay_id = $1
      ORDER BY submitted_at DESC, review_id LIMIT 100
    `, [req.params.replayId]);
    res.json(rows);
  });
  router.post("/:replayId/reviews", express.json({ limit: "32kb" }), async (req, res) => {
    const choices = parseSelection(req.body);
    if (!choices) {
      res.status(400).json({ error: "invalid_catalog_selection" });
      return;
    }
    const { replayId } = req.params;
    const { rows: candidates } = await reviewSelection(pool, replayId, choices);
    const missing = candidates.filter(({ available }) => !available).map(({ kind, value }) => ({ kind, value }));
    if (missing.length) {
      res.status(422).json({ error: "catalog_candidate_not_found", missing });
      return;
    }
    const items = candidates.map(({ kind, value }) => ({ kind, value }));
    const serialized = JSON.stringify(items);
    const reviewId = sha256(JSON.stringify([replayId, items]));
    const inserted = await pool.query(`
      INSERT INTO orth_governance.catalog_review (review_id, replay_id, items, submitted_by)
      VALUES ($1, $2, $3, $4) ON CONFLICT (review_id) DO NOTHING
    `, [reviewId, replayId, serialized, operator]);
    res.status(inserted.rowCount ? 201 : 200).json({ review_id: reviewId });
  });
  router.get("/:replayId/reviews/:reviewId", async (req, res) => {
    const data = await reviewData(pool, req.params.replayId, req.params.reviewId);
    res.json({ ...res.locals.review, data });
  });
  router.post("/:replayId/reviews/:reviewId/review", async (req, res) => {
    await pool.query("SELECT orth_governance.review_catalog($1, $2)", [req.params.reviewId, operator]);
    res.sendStatus(204);
  });
  router.post("/:replayId/reviews/:reviewId/publish", async (req, res) => {
    const { rows: [{ published }] } = await publisher.query<{ published: boolean }>(
      "SELECT orth_catalog.publish_catalog_review($1, $2) AS published", [req.params.reviewId, operator]
    );
    if (published) res.sendStatus(204);
    else res.status(409).json({ error: res.locals.review.reviewed_at ? "publication_conflict" : "review_required" });
  });
  return router;
}
