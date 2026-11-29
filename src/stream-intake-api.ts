import { resolve } from "node:path";
import express from "express";
import type { Pool } from "pg";
import { replayArchiveName } from "./replay-archive.ts";

const statuses = ["imported", "duplicate", "missing", "conflict"];
const ordinal = /^\d{1,10}$/;

export function createStreamIntakeRouter(pool: Pool, dataDir: string) {
  const router = express.Router();
  router.get("/batches", async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT id, source->>'publisher' AS publisher, source->>'version' AS version, shard->>'id' AS shard, state, created_at
      FROM orth_governance.stream_intake_status ORDER BY created_at DESC, id LIMIT 100
    `);
    res.json({ batches: rows });
  });
  router.param("batch", async (_req, res, next, id) => {
    if (!/^[a-f0-9]{64}$/.test(id)) { res.sendStatus(404); return; }
    const result = await pool.query("SELECT FROM orth_governance.stream_intake_status WHERE id = $1", [id]);
    if (!result.rowCount) { res.sendStatus(404); return; }
    next();
  });
  router.get("/batches/:batch", async (req, res) => {
    const { rows: [batch] } = await pool.query(`
      SELECT s.*, CASE WHEN r.batch_id IS NOT NULL THEN to_jsonb(r) - 'batch_id' END AS identifier
      FROM orth_governance.stream_intake_status s
      LEFT JOIN orth_governance.identifier_stream_batch r ON r.batch_id = s.id
      WHERE s.id = $1
    `, [req.params.batch]);
    res.json(batch);
  });
  router.get("/parent-coverage/:code", async (req, res) => {
    if (!/^C[0-9]{19}$/.test(req.params.code)) { res.sendStatus(404); return; }
    const { rows } = await pool.query(`
      SELECT r.batch_id, r.ordinal, r.business, s.source->>'version' AS version, s.source->>'scope' AS scope
      FROM orth_governance.identifier_stream_record r
      JOIN orth_governance.identifier_stream_batch b USING (batch_id)
      JOIN orth_governance.stream_intake_status s ON s.id = r.batch_id
      WHERE r.parent_code = $1 AND r.business ? 'observed_27_count' AND b.complete
      ORDER BY s.created_at DESC, r.batch_id, r.ordinal LIMIT 20
    `, [req.params.code]);
    res.json({ rows });
  });
  router.get("/batches/:batch/rows", async (req, res) => {
    const { after = "0", status } = req.query;
    if (typeof after !== "string" || !ordinal.test(after) || Number(after) > 1_000_000_000 ||
      (status !== undefined && (typeof status !== "string" || ![...statuses, "review"].includes(status)))) {
      res.status(400).json({ error: "invalid_stream_intake_filter" }); return;
    }
    const { rows } = await pool.query(`
      SELECT r.ordinal, r.position, r.record_key, r.disposition,
             coalesce(r.reason, i.issue, m.review_reason, c.reason, u.reason) AS reason
      FROM orth_governance.stream_intake_row r
      LEFT JOIN orth_governance.identifier_stream_record i USING (batch_id, ordinal)
      LEFT JOIN orth_governance.identifier_stream_match_v1 m USING (batch_id, ordinal)
      LEFT JOIN orth_governance.identifier_stream_conflicts_v1 c USING (batch_id, ordinal)
      LEFT JOIN orth_governance.identifier_stream_udi_review_v1 u USING (batch_id, ordinal)
      WHERE r.batch_id = $1 AND r.ordinal > $2 AND ($3::text IS NULL OR r.disposition = $3
        OR ($3 = 'review' AND coalesce(i.issue, m.review_reason, c.reason, u.reason) IS NOT NULL))
      ORDER BY r.ordinal LIMIT 21
    `, [req.params.batch, after, status ?? null]);
    res.json({ rows: rows.slice(0, 20), next_after: rows.length > 20 ? rows[19].ordinal : null });
  });
  router.get("/batches/:batch/rows/:ordinal", async (req, res) => {
    const number = req.params.ordinal;
    if (!ordinal.test(number) || Number(number) > 1_000_000_000) { res.sendStatus(404); return; }
    const { rows: [row] } = await pool.query(`
      SELECT r.ordinal, r.position, r.record_key, r.disposition, coalesce(r.reason, i.issue, m.review_reason, c.reason, u.reason) AS reason,
        r.byte_offset, r.byte_length, r.fields,
        coalesce(r.prior_batch_id, c.prior_batch_id, m.udi_batch_id) AS prior_batch_id,
        coalesce(r.prior_ordinal, c.prior_ordinal, m.udi_ordinal) AS prior_ordinal
      FROM orth_governance.stream_intake_row r
      LEFT JOIN orth_governance.identifier_stream_record i USING (batch_id, ordinal)
      LEFT JOIN orth_governance.identifier_stream_match_v1 m USING (batch_id, ordinal)
      LEFT JOIN orth_governance.identifier_stream_conflicts_v1 c USING (batch_id, ordinal)
      LEFT JOIN orth_governance.identifier_stream_udi_review_v1 u USING (batch_id, ordinal)
      WHERE r.batch_id = $1 AND r.ordinal = $2
    `, [req.params.batch, number]);
    if (row) res.json(row);
    else res.sendStatus(404);
  });
  router.get("/batches/:batch/files/:kind", async (req, res) => {
    const { kind, batch } = req.params;
    if (!["source", "manifest", "records"].includes(kind)) { res.sendStatus(404); return; }
    const { rows: [{ file }] } = await pool.query<{ file: { name: string; sha256: string } }>(`
      SELECT CASE $2 WHEN 'source' THEN source WHEN 'manifest' THEN manifest ELSE records END AS file
      FROM orth_governance.stream_intake_status WHERE id = $1
    `, [batch, kind]);
    res.set({
      "Content-Type": "application/octet-stream", "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin", ETag: `"${file.sha256}"`
    });
    res.download(replayArchiveName(file), file.name, { root: resolve(dataDir, "mixed-replay") });
  });
  return router;
}
