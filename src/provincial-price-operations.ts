import express from "express";
import type { Pool } from "pg";
import { provincialEffects, provincialPriceTypes, type ProvincialScope } from "./provincial-price-scope.ts";

export const provincialBatchId = /^[a-f0-9]{64}$/;
export const provincialOrdinal = /^(?:[1-9]\d{0,8}|1000000000)$/;
export const provincialDispositions = { imported: "已导入", duplicate: "重复", missing: "缺证", conflict: "冲突" };

export type ProvincialBatch = {
  id: string; scope: ProvincialScope; version: string; publisher: string; name: string;
  source_rows: number; expected: number; imported: number; duplicate: number; missing: number; conflict: number;
};

export type ProvincialReview = {
  batch_id: string; ordinal: number; price_id: string | null; subject_key: string | null; label: string | null;
  amount_field: string; amount_raw: string | null; amount: string | null; unit: string | null; issue: string | null;
  scope: ProvincialScope; disposition: keyof typeof provincialDispositions;
  source: { sha256: string; publisher: string; version: string; url: string; notice: string | null };
  position: Record<string, string | number> | null; parser_version: string; fields: [string, string][] | null;
  published: boolean;
  related: { batch_id: string; ordinal: number; url: string; amount_raw: string | null;
    disposition: keyof typeof provincialDispositions }[];
};

export function reviewFilters(query: express.Request["query"]) {
  const values = [query.region ?? "", query.kind ?? "", query.effect ?? "", query.batch ?? "",
    query.status ?? "", query.after ?? "0"];
  if (!values.every((v): v is string => typeof v === "string" && v.length <= 100 && !v.includes("\0"))) return null;
  const [region, kind, effect, batch, status, after] = values;
  if ((kind && !Object.hasOwn(provincialPriceTypes, kind)) || (effect && !Object.hasOwn(provincialEffects, effect)) ||
    (batch && !provincialBatchId.test(batch)) || (status && !Object.hasOwn(provincialDispositions, status) && status !== "issue") ||
    (after !== "0" && !provincialOrdinal.test(after))) return null;
  return { region: region.trim(), kind, effect, batch, status, after };
}

export function canPublishProvincial(row: ProvincialReview) {
  return !row.issue && !!row.amount && !!row.price_id && ["imported", "duplicate"].includes(row.disposition) &&
    (row.scope.effect === "effective" || row.scope.effect === "observed" && ["listing", "reference"].includes(row.scope.kind));
}

export function createProvincialOperations(pool: Pool, publisher: Pool, actor: string) {
  const router = express.Router();
  router.get("/", async (req, res) => {
    const filters = reviewFilters(req.query);
    if (!filters) { res.status(400).json({ error: "invalid_provincial_filter" }); return; }
    const { region, kind, effect, batch, status, after } = filters;
    const { rows: batches } = await pool.query<ProvincialBatch>(`
      SELECT s.id, b.scope, s.source->>'version' AS version, s.source->>'publisher' AS publisher,
        s.source->>'name' AS name, s.source_rows, s.expected, s.imported, s.duplicate, s.missing, s.conflict
      FROM orth_governance.provincial_price_batch b
      JOIN orth_governance.stream_intake_status s ON s.id = b.batch_id
      WHERE ($1 = '' OR b.scope->>'region' = $1) AND ($2 = '' OR b.scope->>'kind' = $2)
        AND ($3 = '' OR b.scope->>'effect' = $3)
      ORDER BY (s.id = $4) DESC, s.created_at DESC, s.id LIMIT 100
    `, [region, kind, effect, batch]);
    const selected = batches.find(value => value.id === batch) ?? batches[0];
    if (!selected) { res.json({ batches, selected: null, rows: [], next_after: null }); return; }
    const { rows } = await pool.query<Pick<ProvincialReview, "ordinal" | "label" | "subject_key" | "amount_raw" | "issue" | "disposition">>(`
      SELECT p.ordinal, p.label, p.subject_key, p.amount_raw, p.issue, raw.disposition
      FROM orth_governance.provincial_price_row p JOIN orth_governance.stream_intake_row raw USING (batch_id, ordinal)
      WHERE p.batch_id = $1 AND p.ordinal > $2
        AND ($3 = '' OR CASE WHEN $3 = 'issue' THEN p.issue IS NOT NULL ELSE raw.disposition = $3 END)
      ORDER BY p.ordinal LIMIT 21
    `, [selected.id, after, status]);
    res.json({ batches, selected, rows: rows.slice(0, 20), next_after: rows.length > 20 ? rows[19].ordinal : null });
  });
  router.param("batch", (_req, res, next, id) => {
    if (provincialBatchId.test(id)) next();
    else res.sendStatus(404);
  });
  router.param("ordinal", (_req, res, next, id) => {
    if (provincialOrdinal.test(id)) next();
    else res.sendStatus(404);
  });
  router.get("/batches/:batch/rows/:ordinal", async (req, res) => {
    const { rows: [entry] } = await pool.query<ProvincialReview>(`
      SELECT p.*, EXISTS (
        SELECT 1 FROM orth_governance.provincial_price_evidence e
        WHERE e.price_id = p.price_id AND (e.batch_id, e.ordinal) = (p.batch_id, p.ordinal)
      ) AS published, coalesce((
        SELECT jsonb_agg(to_jsonb(other) ORDER BY other.batch_id, other.ordinal)
        FROM (
          SELECT r.batch_id, r.ordinal, r.source->>'url' AS url, r.amount_raw, r.disposition
          FROM orth_governance.provincial_price_review r
          WHERE r.price_id = p.price_id AND (r.batch_id, r.ordinal) <> (p.batch_id, p.ordinal)
          ORDER BY r.batch_id, r.ordinal LIMIT 20
        ) other
      ), '[]'::jsonb) AS related
      FROM orth_governance.provincial_price_review p WHERE p.batch_id = $1 AND p.ordinal = $2
    `, [req.params.batch, req.params.ordinal]);
    if (entry) res.json(entry);
    else res.sendStatus(404);
  });
  router.post("/batches/:batch/rows/:ordinal/publish", async (req, res) => {
    const { rows: [result] } = await publisher.query<{ outcome: string; price_id: string | null }>(`
      SELECT * FROM orth_catalog.publish_provincial_price($1,$2,$3)
    `, [req.params.batch, req.params.ordinal, actor]);
    const status = result.outcome === "published" ? 200 : result.outcome === "not_found" ? 404 : 409;
    res.status(status).json(result);
  });
  return router;
}
