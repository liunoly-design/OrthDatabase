import { resolve } from "node:path";
import express from "express";
import type { Pool } from "pg";
import { officialArchiveRecords } from "./application/catalog-web-authority.ts";
import type { CatalogSpecification } from "../contracts/catalog-v1.d.ts";
import { replayArchiveName } from "./replay-archive.ts";
import { createStreamIntakeRouter } from "./stream-intake-api.ts";
import { replayMappings } from "./mixed-replay-mapping.ts";

const captions = Object.fromEntries(Object.entries(replayMappings).map(([key, value]) => [key, value.caption]));

export function createMixedReplayRouter(pool: Pool, dataDir: string) {
  const router = express.Router();
  router.use("/stream", createStreamIntakeRouter(pool, dataDir));
  router.get("/", (_req, res) => { res.sendStatus(204); });
  router.get("/batches", async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT id, mapping_version, created_at FROM orth_governance.mixed_replay ORDER BY created_at DESC, id LIMIT 100
    `);
    res.json({ batches: rows, groups: captions });
  });
  router.param("batch", async (req, res, next, id) => {
    if (!/^[a-f0-9]{64}$/.test(id)) { res.sendStatus(404); return; }
    const result = await pool.query("SELECT FROM orth_governance.mixed_replay WHERE id = $1", [id]);
    if (!result.rowCount) { res.sendStatus(404); return; }
    next();
  });
  router.get("/batches/:batch", async (req, res) => {
    const { rows } = await pool.query(`
      SELECT "group", count(*)::int AS original, (count(*) FILTER (WHERE recognized))::int AS recognized,
        (count(*) FILTER (WHERE duplicate_of IS NOT NULL))::int AS duplicate,
        (count(*) FILTER (WHERE status = 'candidate'))::int AS candidate,
        (count(*) FILTER (WHERE status = 'blocked'))::int AS blocked,
        (count(*) FILTER (WHERE status = 'published'))::int AS published
      FROM orth_governance.mixed_replay_status WHERE batch_id = $1 GROUP BY "group" ORDER BY "group"
    `, [req.params.batch]);
    const { rows: specs } = await pool.query<{ snapshot: CatalogSpecification }>(`
      SELECT snapshot FROM orth_governance.mixed_replay_verified_current WHERE batch_id = $1
    `, [req.params.batch]);
    const current_27 = specs.flatMap(({ snapshot }) => officialArchiveRecords(snapshot).nhsa)
      .map(({ code, release_version, source }) => ({ code, version: release_version, source, customer_path: "/catalog/entities/insurance/" + code }))
      .sort((a, b) => a.code.localeCompare(b.code));
    res.json({ counts: rows, current_27 });
  });
  router.get("/batches/:batch/rows", async (req, res) => {
    const { batch } = req.params;
    const { group, code, q, category, version, status, after } = req.query;
    if ([group, code, q, category, version, status, after].some(value =>
      value !== undefined && (typeof value !== "string" || value.length > 300 || value.includes("\0")))
      || (typeof group === "string" && !Object.hasOwn(replayMappings, group))
      || (status !== undefined && !["blocked", "candidate", "published"].includes(String(status)))
      || (after !== undefined && !/^\d{1,8}$/.test(String(after)))) {
      res.status(400).json({ error: "invalid_replay_filter" }); return;
    }
    const { rows } = await pool.query(`
      SELECT * FROM orth_governance.mixed_replay_status
      WHERE batch_id = $1 AND ($2::text IS NULL OR "group" = $2) AND ($3::text IS NULL OR code = $3)
        AND ($4::text IS NULL OR strpos(lower(concat_ws(' ', code, name, company, category)), lower($4)) > 0)
        AND ($5::text IS NULL OR category = $5) AND ($6::text IS NULL OR version = $6)
        AND ($7::text IS NULL OR status = $7) AND ordinal > $8
      ORDER BY ordinal LIMIT 21
    `, [batch, group ?? null, code ?? null, q ?? null, category ?? null, version ?? null, status ?? null, after ?? 0]);
    res.json({ rows: rows.slice(0, 20), next_after: rows.length > 20 ? rows[19].ordinal : null });
  });
  router.get("/batches/:batch/rows/:ordinal", async (req, res) => {
    if (!/^\d{1,8}$/.test(req.params.ordinal)) { res.sendStatus(404); return; }
    const { rows: [row] } = await pool.query(`
      SELECT status.*, raw.fields, raw.targets, jsonb_build_object(
        'key', s.key, 'name', s.name, 'sha256', s.sha256, 'md5', s.md5, 'advertised_md5', s.advertised_md5,
        'checksum', CASE WHEN s.advertised_md5 IS NULL THEN 'unannounced'
                         WHEN s.advertised_md5 = s.md5 THEN 'verified' ELSE 'mismatch' END,
        'url', s.url, 'notice', s.notice, 'version', s.version) AS source
      FROM orth_governance.mixed_replay_status status
      JOIN orth_governance.mixed_replay_row raw USING (batch_id, ordinal)
      JOIN orth_governance.mixed_replay_source s ON (s.batch_id,s.key) = (raw.batch_id,raw.source_key)
      WHERE status.batch_id = $1 AND status.ordinal = $2
    `, [req.params.batch, req.params.ordinal]);
    if (row) res.json(row);
    else res.sendStatus(404);
  });
  router.get("/batches/:batch/originals/:key", async (req, res) => {
    const { rows: [file] } = await pool.query<{ name: string; sha256: string }>(`
      SELECT name, sha256 FROM orth_governance.mixed_replay_source WHERE batch_id = $1 AND key = $2
    `, [req.params.batch, req.params.key]);
    if (!file) { res.sendStatus(404); return; }
    res.set({
      "Content-Type": "application/octet-stream", "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin"
    });
    res.download(replayArchiveName(file), file.name, { root: resolve(dataDir, "mixed-replay") });
  });
  return router;
}
