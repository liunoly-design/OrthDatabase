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
      SELECT * FROM orth_governance.stream_intake_status WHERE id = $1
    `, [req.params.batch]);
    res.json(batch);
  });
  router.get("/batches/:batch/rows", async (req, res) => {
    const { after = "0", status } = req.query;
    if (typeof after !== "string" || !ordinal.test(after) || Number(after) > 1_000_000_000 ||
      (status !== undefined && (typeof status !== "string" || !statuses.includes(status)))) {
      res.status(400).json({ error: "invalid_stream_intake_filter" }); return;
    }
    const { rows } = await pool.query(`
      SELECT ordinal, position, record_key, disposition, reason FROM orth_governance.stream_intake_row
      WHERE batch_id = $1 AND ordinal > $2 AND ($3::text IS NULL OR disposition = $3)
      ORDER BY ordinal LIMIT 21
    `, [req.params.batch, after, status ?? null]);
    res.json({ rows: rows.slice(0, 20), next_after: rows.length > 20 ? rows[19].ordinal : null });
  });
  router.get("/batches/:batch/rows/:ordinal", async (req, res) => {
    const number = req.params.ordinal;
    if (!ordinal.test(number) || Number(number) > 1_000_000_000) { res.sendStatus(404); return; }
    const { rows: [row] } = await pool.query(`
      SELECT ordinal, position, record_key, disposition, reason, byte_offset, byte_length, fields, prior_batch_id, prior_ordinal
      FROM orth_governance.stream_intake_row WHERE batch_id = $1 AND ordinal = $2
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
