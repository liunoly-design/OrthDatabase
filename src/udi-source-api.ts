import { resolve } from "node:path";
import express from "express";
import type { Request } from "express";
import type { Pool } from "pg";
import { openPromise } from "yauzl";
import type { UdiProductionPublication, UdiProductionReceipt } from "../contracts/udi-source-v1.d.ts";
import { attachmentPath } from "./attachments.ts";
import { mapUdiDevice, udiBusinessFields } from "./udi-mapping.ts";
import { readUdiXml, udiLocation, withUdiZip } from "./udi-source-archive.ts";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const outcomes = new Set(["added", "changed", "duplicate", "older", "conflict", "failed", "repaired"]);
const summaryFields = `id AS batch_id, kind, release_date::text AS release_date,
  digest AS content_sha256, mapping AS mapping_version, scan, registered_at`;

function releaseId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

function isBaseline(value: unknown): value is string | null {
  return value === null || releaseId(value);
}

function validNumber(value: unknown) {
  return typeof value === "string" && /^\d{1,9}$/.test(value) && Number(value) > 0;
}

function approval(body: Record<string, unknown>) {
  const note = body?.note;
  if (body?.evidence_checked !== true || typeof note !== "string" || !note.trim() ||
      note.length > 500 || /[\x00-\x1f\x7f]/.test(note)) return null;
  const failed = body.failed_count_checked;
  if (failed !== undefined && (typeof failed !== "number" || !Number.isSafeInteger(failed) ||
      failed < 1 || failed > 999_999_999)) return null;
  return [note.trim(), failed ?? null] as const;
}

async function origin(pool: Pool, batch: string, originId: string | null = null) {
  const { rows: [row] } = await pool.query<{
    file_name: string; original_url: string; outer_sha256: string; nested_archive: string | null; digest: string;
  }>(`SELECT o.file_name, o.original_url, o.outer_sha256, o.nested_archive, b.digest
    FROM orth_governance.udi_archive_origin o JOIN orth_governance.udi_archive_batch b ON b.id=o.batch_id
    WHERE o.batch_id=$1 AND ($2::bigint IS NULL OR o.id=$2) ORDER BY o.id LIMIT 1`, [batch, originId]);
  return row;
}

export function createUdiProductionRouter(pool: Pool, publisher: Pool, dataDir: string, operator: string) {
  const router = express.Router();
  const parse = express.json({ limit: "8kb" });
  router.post("/preview", parse, async (req, res, next) => {
    if (req.body?.scope !== "production") return next();
    const { batch_id, base_release_id } = req.body;
    if (!releaseId(batch_id) || !isBaseline(base_release_id)) {
      res.status(400).json({ error: "invalid_udi_source_batch_or_baseline" });
      return;
    }
    const { rows: [{ receipt }] } = await pool.query<{ receipt: UdiProductionReceipt | null }>(
      "SELECT orth_catalog.udi_production_receipt($1,$2) AS receipt", [batch_id, base_release_id]);
    if (!receipt) res.status(404).json({ error: "udi_source_batch_or_baseline_not_found" });
    else res.json(receipt);
  });

  const transition = (rollback: boolean): express.RequestHandler => async (req, res, next) => {
    if (!rollback && req.body?.scope !== "production") return next();
    const review = approval(req.body);
    const candidate = rollback ? req.body?.target_release_id : req.body?.batch_id;
    const baseline = rollback ? req.body?.current_release_id : req.body?.base_release_id;
    if (req.body?.scope !== "production" || !review || !releaseId(candidate) ||
        !isBaseline(baseline) || (rollback && baseline === null)) {
      res.status(400).json({ error: "invalid_udi_source_review" });
      return;
    }
    const result = await publisher.query<{ publication: UdiProductionPublication | null }>(
      "SELECT orth_catalog.switch_udi_production($1,$2,$3,$4,$5,$6) AS publication",
      [rollback ? "rollback" : "publish", candidate, baseline, operator, ...review]).catch((error: unknown) => {
      if ((error as { code?: string }).code === "42501") return null;
      throw error;
    });
    if (!result) res.status(403).json({ error: "udi_source_publish_permission_required" });
    else if (!result.rows[0].publication) res.status(409).json({ error: "udi_source_transition_blocked" });
    else res.json(result.rows[0].publication);
  };
  router.post("/", parse, transition(false));
  router.post("/rollback", parse, transition(true));

  router.get("/head", async (_req, res) => {
    const { rows: [row] } = await pool.query(
      "SELECT release_id FROM orth_catalog.udi_source_head_v1 WHERE scope='production'");
    res.json(row ?? { release_id: null });
  });

  router.get("/history", async (req, res) => {
    const before = req.query.before;
    if (before !== undefined && !validNumber(before)) {
      res.status(400).json({ error: "invalid_cursor" });
      return;
    }
    const { rows } = await pool.query(`
      SELECT id::text, action, from_release AS from_release_id, to_release AS to_release_id, operator_name, note, checked_failed_count, operated_at
      FROM orth_governance.udi_production_transition WHERE ($1::bigint IS NULL OR id<$1)
      ORDER BY id DESC LIMIT 51`, [before ?? null]);
    res.json({ items: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null });
  });

  router.get("/versions/:release", async (req, res) => {
    if (!releaseId(req.params.release)) {
      res.status(404).json({ error: "udi_source_version_not_found" });
      return;
    }
    const { rows: [row] } = await pool.query(
      "SELECT * FROM orth_catalog.udi_production_versions_v1 WHERE release_id=$1", [req.params.release]);
    if (!row) res.status(404).json({ error: "udi_source_version_not_found" });
    else res.json(row);
  });

  router.get("/batches", async (_req, res) => {
    const { rows } = await pool.query(`SELECT ${summaryFields} FROM orth_governance.udi_archive_batch
      ORDER BY registered_at DESC,id DESC LIMIT 100`);
    res.json(rows);
  });

  router.get("/batches/:batch", async (req, res) => {
    if (!releaseId(req.params.batch)) {
      res.status(404).json({ error: "udi_source_batch_not_found" });
      return;
    }
    const { rows: [batch] } = await pool.query(`
      SELECT ${summaryFields},
        (SELECT jsonb_agg(to_jsonb(o)-'batch_id' ORDER BY o.id) FROM orth_governance.udi_archive_origin o
          WHERE o.batch_id=b.id) AS origins,
        (SELECT jsonb_agg(to_jsonb(p)-'batch_id' ORDER BY p.part) FROM orth_governance.udi_archive_part p
          WHERE p.batch_id=b.id) AS parts
      FROM orth_governance.udi_archive_batch b WHERE id=$1`, [req.params.batch]);
    if (!batch) res.status(404).json({ error: "udi_source_batch_not_found" });
    else res.json(batch);
  });

  router.get("/batches/:batch/origins/:origin/archive", async (req, res, next) => {
    const { batch, origin: originId } = req.params;
    const registered = releaseId(batch) && validNumber(originId) && await origin(pool, batch, originId);
    if (!registered) res.status(404).json({ error: "udi_source_origin_not_found" });
    else res.download(attachmentPath(".", registered.outer_sha256, "zip"), registered.file_name,
      { root: resolve(dataDir) }, error => { if (error) next(error); });
  });

  router.get("/batches/:batch/rows", async (req, res) => {
    const baseline = req.query.base_release_id ?? null;
    const outcome = req.query.outcome ?? null;
    const after = req.query.after;
    const cursor = typeof after === "string" ? after.split(".") : [];
    if (!releaseId(req.params.batch) || !isBaseline(baseline) ||
        (outcome !== null && (typeof outcome !== "string" || !outcomes.has(outcome))) ||
        (after !== undefined && (cursor.length !== 2 || !cursor.every(validNumber)))) {
      res.status(400).json({ error: "invalid_udi_source_rows_query" });
      return;
    }
    const { rows: [valid] } = await pool.query(`
      SELECT EXISTS (SELECT 1 FROM orth_governance.udi_archive_batch WHERE id=$1) AS batch,
        ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM orth_catalog.udi_production_versions_v1 WHERE release_id=$2)) AS baseline
    `, [req.params.batch, baseline]);
    if (!valid.batch || !valid.baseline) {
      res.status(404).json({ error: "udi_source_batch_or_baseline_not_found" });
      return;
    }
    const { rows } = await pool.query(`SELECT * FROM orth_catalog.udi_production_rows($1,$2,$3,$4,$5)`,
      [req.params.batch, baseline, cursor[0] ?? 0, cursor[1] ?? 0, outcome]);
    res.json({ items: rows.slice(0, 50), next: rows.length > 50 ? rows[49].part + "." + rows[49].ordinal : null });
  });

  router.get("/batches/:batch/rows/:part/:ordinal", async (req: Request<{
    batch: string; part: string; ordinal: string;
  }>, res) => {
    const { batch, part, ordinal } = req.params;
    if (!releaseId(batch) || !validNumber(part) || !validNumber(ordinal)) {
      res.status(404).json({ error: "udi_source_row_not_found" });
      return;
    }
    const { rows: [stored] } = await pool.query<{ member: string; issues: string[] }>(`
      SELECT p.member, r.issues FROM orth_governance.udi_archive_record r
      JOIN orth_governance.udi_archive_part p USING (batch_id, part)
      WHERE r.batch_id=$1 AND r.part=$2 AND r.ordinal=$3`, [batch, part, ordinal]);
    const registered = stored && await origin(pool, batch);
    if (!registered) {
      res.status(404).json({ error: "udi_source_row_not_found" });
      return;
    }
    const nested = registered.nested_archive ? { member: registered.nested_archive, sha256: registered.digest } : null;
    const found = await withUdiZip(attachmentPath(dataDir, registered.outer_sha256, "zip"), nested, async path => {
      const archive = await openPromise(path);
      try {
        for await (const entry of archive.eachEntry()) {
          if (entry.fileName !== stored.member) continue;
          for await (const element of readUdiXml(await archive.openReadStreamPromise(entry))) {
            if (element.type !== "row" || element.ordinal !== Number(ordinal)) continue;
            const location = udiLocation(stored.member, element.ordinal, nested?.member);
            const { business } = mapUdiDevice(element.raw, location, { title: "国家药监局 UDI 数据发布包",
              url: registered.original_url, location }, undefined, true);
            return { raw: udiBusinessFields(element.raw), business, location, issues: stored.issues, repairs: element.repairs };
          }
        }
      } finally {
        archive.close();
      }
    });
    if (!found) throw new Error("已导入的 UDI 原件位置不可回查");
    res.json(found);
  });
  return router;
}
