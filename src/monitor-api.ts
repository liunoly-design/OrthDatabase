import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import express from "express";
import type { Pool } from "pg";
import { attachmentPath } from "./attachments.ts";
import { object, parseChangeRequest, requiredText } from "./governance-input.ts";
import { monitoredCandidate, monitoredSource } from "./monitor-source.ts";
import { addCandidate, candidateStatusColumn, ImportConflict, publishedPriceId } from "./price-store.ts";

const versionStatus = `
  CASE WHEN v.acknowledged_at IS NOT NULL THEN 'acknowledged'
       WHEN published.candidate_id IS NOT NULL THEN 'published'
       WHEN c.reviewed_at IS NOT NULL THEN 'reviewed'
       WHEN v.parse_status = 'valid' THEN 'pending_review' ELSE 'needs_attention' END`;
const versionColumns = `
  v.version_id, v.source_id, v.notice_sha256, v.attachment_url, v.attachment_sha256, v.first_seen_at,
  v.parse_status, v.parser_version, v.skill_version, v.candidate_id, v.proposal,
  v.acknowledged_at, v.acknowledged_by, v.acknowledgment, ${versionStatus} AS status,
  ${candidateStatusColumn} AS candidate_status`;
const versionTables = `
  FROM orth_governance.monitor_version AS v
  LEFT JOIN orth_governance.import_candidate AS c ON c.price_id = v.candidate_id
  LEFT JOIN orth_catalog.publication_revision AS published ON published.candidate_id = c.price_id`;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function createMonitorRouter(pool: Pool, dataDir: string, operator: string) {
  const router = express.Router();
  router.use(express.json({ limit: "12kb" }));

  router.get("/sources", async (_req, res) => {
    const { rows: [summary] } = await pool.query(`
      SELECT finished_at AS last_checked_at, error AS last_error,
        (SELECT max(finished_at) FROM orth_governance.monitor_run WHERE source_id = $1 AND status = 'succeeded') AS last_success_at
      FROM (SELECT 1) AS source
      LEFT JOIN LATERAL (
        SELECT finished_at, error FROM orth_governance.monitor_run
        WHERE source_id = $1 AND finished_at IS NOT NULL ORDER BY requested_at DESC, run_id DESC LIMIT 1
      ) AS last_run ON true
    `, [monitoredSource.source_id]);
    res.json([{ ...monitoredSource, ...summary }]);
  });
  router.post("/sources/:sourceId/rerun", async (req, res) => {
    if (req.params.sourceId !== monitoredSource.source_id) {
      res.status(404).json({ error: "source_not_found" });
      return;
    }
    const { rows: [run] } = await pool.query(`
      INSERT INTO orth_governance.monitor_run AS current_run (source_id, trigger, requested_by)
      VALUES ($1, 'manual', $2)
      ON CONFLICT (source_id) WHERE status IN ('queued', 'running')
      DO UPDATE SET requested_by = current_run.requested_by RETURNING run_id
    `, [req.params.sourceId, operator]);
    res.status(202).json(run);
  });
  const runQuery = `
    SELECT run.*, v.candidate_id, CASE WHEN v.version_id IS NOT NULL THEN ${versionStatus} END AS version_status,
      ${candidateStatusColumn} AS candidate_status
    FROM orth_governance.monitor_run AS run
    LEFT JOIN orth_governance.monitor_version AS v USING (version_id)
    LEFT JOIN orth_governance.import_candidate AS c ON c.price_id = v.candidate_id
    LEFT JOIN orth_catalog.publication_revision AS published ON published.candidate_id = c.price_id`;
  router.get("/runs", async (_req, res) => {
    const { rows } = await pool.query(`${runQuery} ORDER BY run.requested_at DESC, run.run_id DESC LIMIT 100`);
    res.json(rows);
  });
  router.get("/runs/:runId", async (req, res) => {
    const { rows: [run] } = uuid.test(req.params.runId)
      ? await pool.query(`${runQuery} WHERE run.run_id = $1`, [req.params.runId]) : { rows: [] };
    if (run) res.json(run);
    else res.status(404).json({ error: "run_not_found" });
  });
  router.get("/runs/:runId/notice", async (req, res) => {
    const { rows: [run] } = uuid.test(req.params.runId) ? await pool.query(`
      SELECT notice_sha256 FROM orth_governance.monitor_run WHERE run_id = $1
    `, [req.params.runId]) : { rows: [] };
    if (!run?.notice_sha256) {
      res.status(404).json({ error: "document_not_found" });
      return;
    }
    res.download(attachmentPath(".", run.notice_sha256, "html"), "notice.html", { root: resolve(dataDir) });
  });
  router.get("/versions/:versionId", async (req, res) => {
    const { rows: [version] } = uuid.test(req.params.versionId)
      ? await pool.query(`SELECT ${versionColumns} ${versionTables} WHERE v.version_id = $1`, [req.params.versionId])
      : { rows: [] };
    if (version) res.json({ ...version, notice_url: monitoredSource.notice_url, sheet_name: monitoredSource.sheet_name, row_number: monitoredSource.row_number });
    else res.status(404).json({ error: "version_not_found" });
  });
  router.get("/versions/:versionId/:document", async (req, res) => {
    const { document, versionId } = req.params;
    const { rows: [version] } = uuid.test(versionId) && (document === "notice" || document === "attachment")
      ? await pool.query("SELECT notice_sha256, attachment_sha256 FROM orth_governance.monitor_version WHERE version_id = $1", [versionId])
      : { rows: [] };
    if (!version) {
      res.status(404).json({ error: "document_not_found" });
      return;
    }
    const [digest, format] = document === "notice" ? [version.notice_sha256, "html"] as const : [version.attachment_sha256, "xls"] as const;
    res.download(attachmentPath(".", digest, format), `${document}.${format}`, { root: resolve(dataDir) });
  });
  router.post("/versions/:versionId/propose", async (req, res) => {
    const { versionId } = req.params;
    if (!uuid.test(versionId)) {
      res.status(404).json({ error: "version_not_found" });
      return;
    }
    let change;
    let acknowledgment: string | null = null;
    try {
      const body = object(req.body, "proposal");
      if (body.operation === "no_publication") acknowledgment = requiredText(body.reason, "reason");
      else if (body.operation !== "initial") change = parseChangeRequest(body);
      if (change?.operation === "platform_correction") throw new Error("请使用原有误录纠错入口");
    } catch (error) {
      res.status(400).json({ error: "invalid_proposal", message: (error as Error).message });
      return;
    }
    const proposal = change ?? { operation: "initial" };
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: [version] } = await client.query(`
        SELECT *, proposal = $2::jsonb AS repeat FROM orth_governance.monitor_version
        WHERE version_id = $1 FOR UPDATE
      `, [versionId, proposal]);
      if (!version || version.parse_status !== "valid" ||
          (version.candidate_id && (acknowledgment || !version.repeat)) ||
          (version.acknowledged_at && version.acknowledgment !== acknowledgment)) {
        await client.query("ROLLBACK");
        res.status(version ? 409 : 404).json({ error: !version ? "version_not_found" :
          version.acknowledged_at ? "version_already_acknowledged" :
            version.candidate_id ? "version_already_proposed" : "version_not_validated" });
        return;
      }
      if (acknowledgment) {
        if (!version.acknowledged_at) {
          await client.query(`
            UPDATE orth_governance.monitor_version
            SET acknowledged_at = clock_timestamp(), acknowledged_by = $2, acknowledgment = $3 WHERE version_id = $1
          `, [versionId, operator, acknowledgment]);
        }
        await client.query("COMMIT");
        res.json({ status: "acknowledged" });
        return;
      }
      const bytes = await readFile(attachmentPath(dataDir, version.attachment_sha256, "xls"));
      const candidate = monitoredCandidate(version.attachment_url, version.attachment_sha256, bytes, change);
      if (!version.candidate_id) {
        await addCandidate(client, candidate);
        const { rows: [existing] } = await client.query(`
          SELECT EXISTS (SELECT 1 FROM orth_governance.monitor_version WHERE candidate_id = $1)
              OR EXISTS (SELECT 1 FROM orth_governance.import_candidate
                         WHERE price_id = $1 AND reviewed_at IS NOT NULL) AS committed
        `, [candidate.price_id]);
        if (existing.committed) {
          await client.query("ROLLBACK");
          res.status(409).json({ error: "candidate_already_handled", message: "该价格候选已关联或已复核，请核对本次公告留档" });
          return;
        }
        await client.query(`
          UPDATE orth_governance.monitor_version SET candidate_id = $2, proposal = $3 WHERE version_id = $1
        `, [versionId, candidate.price_id, proposal]);
      }
      await client.query("COMMIT");
      res.json({ candidate_id: candidate.price_id, price_id: publishedPriceId(candidate) });
    } catch (error) {
      await client.query("ROLLBACK");
      if (error instanceof ImportConflict) {
        res.status(409).json({ error: "import_conflict", message: error.message, conflict: error.details });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  });
  return router;
}
