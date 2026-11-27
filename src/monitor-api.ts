import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import express from "express";
import type { Pool } from "pg";
import type { AwardReconciliation } from "./award-reconciliation.ts";
import { attachmentPath } from "./attachments.ts";
import { object, parseChangeRequest, positiveInteger, requiredText } from "./governance-input.ts";
import { requestMonitorRun } from "./monitor-run-store.ts";
import { monitoredCandidate, monitoredSource } from "./monitor-source.ts";
import { addCandidate, candidateStatusColumn, ImportConflict, publishedPriceId, type ReviewStatus } from "./price-store.ts";

const versionStatus = `
  CASE WHEN v.acknowledged_at IS NOT NULL THEN 'acknowledged'
       WHEN v.parse_status <> 'valid' THEN 'needs_attention'
       WHEN progress.published > 0 AND
            progress.published = (v.reconciliation->'counts'->>'candidate_rows')::integer THEN 'published'
       WHEN progress.proposed > 0 THEN 'in_review'
       ELSE 'pending_review' END`;
const versionColumns = `
  v.version_id, v.source_id, v.notice_sha256, v.attachment_url, v.attachment_sha256, v.first_seen_at,
  v.parse_status, v.reconciliation->'counts' AS reconciliation_counts, v.parser_version, v.skill_version,
  legacy.candidate_id, legacy.proposal, progress.proposed AS proposed_row_count,
  v.acknowledged_at, v.acknowledged_by, v.acknowledgment, ${versionStatus} AS status,
  ${candidateStatusColumn} AS candidate_status`;
const versionProposals = `
  LEFT JOIN orth_governance.monitor_row_proposal AS legacy ON legacy.version_id = v.version_id
    AND legacy.sheet_name = 'Sheet1' AND legacy.row_number = 5
  LEFT JOIN orth_governance.import_candidate AS c ON c.price_id = legacy.candidate_id
  LEFT JOIN orth_catalog.publication_revision AS published ON published.candidate_id = c.price_id
  LEFT JOIN LATERAL (
    SELECT count(*)::integer AS proposed,
      (count(revision.candidate_id) FILTER (WHERE jsonb_path_exists(v.reconciliation,
        '$.sheets[*] ? (@.sheet_name == $sheet).rows[*] ? (@.row_number == $row && @.disposition == "candidate")',
        jsonb_build_object('sheet', row_proposal.sheet_name, 'row', row_proposal.row_number))))::integer AS published
    FROM orth_governance.monitor_row_proposal AS row_proposal
    LEFT JOIN orth_catalog.publication_revision AS revision USING (candidate_id)
    WHERE row_proposal.version_id = v.version_id
  ) AS progress ON v.version_id IS NOT NULL`;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

interface RowProposal {
  sheet_name: string;
  row_number: number;
  candidate_id: string;
  candidate_status: ReviewStatus;
}

export function createMonitorRouter(pool: Pool, dataDir: string, operator: string) {
  const router = express.Router();
  router.use(express.json({ limit: "12kb" }));

  router.get("/sources", async (_req, res) => {
    const { rows: [summary] } = await pool.query(`
      SELECT run_id AS last_run_id, finished_at AS last_checked_at, error AS last_error,
        (SELECT max(finished_at) FROM orth_governance.monitor_run WHERE source_id = $1 AND status = 'succeeded') AS last_success_at
      FROM (SELECT 1) AS source
      LEFT JOIN LATERAL (
        SELECT run_id, finished_at, error FROM orth_governance.monitor_run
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
    res.status(202).json(await requestMonitorRun(pool, req.params.sourceId, operator));
  });
  const runQuery = `
    SELECT run.*, legacy.candidate_id, progress.proposed AS proposed_row_count, CASE WHEN v.version_id IS NOT NULL THEN ${versionStatus} END AS version_status,
      ${candidateStatusColumn} AS candidate_status
    FROM orth_governance.monitor_run AS run
    LEFT JOIN orth_governance.monitor_version AS v USING (version_id)
    ${versionProposals}`;
  router.get("/runs", async (_req, res) => {
    const { rows } = await pool.query(`${runQuery} ORDER BY run.requested_at DESC, run.run_id DESC LIMIT 100`);
    res.json(rows);
  });
  router.get("/runs/:runId", async (req, res) => {
    const { rows: [run] } = uuid.test(req.params.runId)
      ? await pool.query(`${runQuery} WHERE run.run_id = $1`, [req.params.runId]) : { rows: [] };
    if (run) res.json({ ...run, notice_url: monitoredSource.notice_url });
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
      ? await pool.query(`
        SELECT ${versionColumns}, (
          SELECT first_run.run_id FROM orth_governance.monitor_run AS first_run
          WHERE first_run.version_id = v.version_id ORDER BY first_run.requested_at, first_run.run_id LIMIT 1
        ) AS first_run_id
        FROM orth_governance.monitor_version AS v ${versionProposals} WHERE v.version_id = $1
      `, [req.params.versionId])
      : { rows: [] };
    if (version) res.json({ ...version, notice_url: monitoredSource.notice_url, sheet_name: monitoredSource.sheet_name, row_number: monitoredSource.row_number });
    else res.status(404).json({ error: "version_not_found" });
  });
  router.get("/versions/:versionId/reconciliation", async (req, res) => {
    const { versionId } = req.params;
    const { rows: [version] } = uuid.test(versionId) ? await pool.query<{
      reconciliation: AwardReconciliation | null; attachment_sha256: string; attachment_url: string; parser_version: string;
    }>(`
      SELECT reconciliation, attachment_sha256, attachment_url, parser_version
      FROM orth_governance.monitor_version WHERE version_id = $1
    `, [versionId]) : { rows: [] };
    if (!version?.reconciliation) {
      res.status(version ? 409 : 404).json({ error: version ? "reconciliation_not_ready" : "version_not_found" });
      return;
    }
    const { reconciliation, ...source } = version;
    const { rows: proposals } = await pool.query<RowProposal>(`
      SELECT p.sheet_name, p.row_number, p.candidate_id, ${candidateStatusColumn} AS candidate_status
      FROM orth_governance.monitor_row_proposal AS p
      JOIN orth_governance.import_candidate AS c ON c.price_id = p.candidate_id
      LEFT JOIN orth_catalog.publication_revision AS published ON published.candidate_id = c.price_id
      WHERE p.version_id = $1
    `, [versionId]);
    const progress = { proposed: proposals.length, pending: 0, reviewed: 0, published: 0 };
    const statuses = { "待复核": "pending", "已复核": "reviewed", "已发布": "published" } as const;
    const proposalsBySheet = new Map<string, Map<number, RowProposal>>();
    for (const row of proposals) {
      progress[statuses[row.candidate_status]]++;
      const sheet = proposalsBySheet.get(row.sheet_name);
      if (sheet) sheet.set(row.row_number, row);
      else proposalsBySheet.set(row.sheet_name, new Map([[row.row_number, row]]));
    }
    const sheets = reconciliation.sheets.map(sheet => ({
      ...sheet, rows: sheet.rows.map(row => ({ ...row, proposal: proposalsBySheet.get(sheet.sheet_name)?.get(row.row_number) ?? null }))
    }));
    res.json({ version_id: versionId, ...source, counts: reconciliation.counts, proposal_progress: progress, sheets });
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
    let sheetName = monitoredSource.sheet_name;
    let rowNumber = monitoredSource.row_number;
    try {
      const body = object(req.body, "proposal");
      if (body.operation === "no_publication") acknowledgment = requiredText(body.reason, "reason");
      else if (body.operation !== "initial") change = parseChangeRequest(body);
      if (body.sheet_name !== undefined || body.row_number !== undefined) {
        if (acknowledgment) throw new Error("确认留档适用于整个版本");
        sheetName = requiredText(body.sheet_name, "sheet_name");
        rowNumber = positiveInteger(body.row_number, "row_number");
        if (rowNumber > 65536) throw new Error("row_number 超出 XLS 行数上限");
      }
      if (change?.operation === "platform_correction") throw new Error("请使用原有误录纠错入口");
    } catch (error) {
      res.status(400).json({ error: "invalid_proposal", message: (error as Error).message });
      return;
    }
    const proposal = change ?? { operation: "initial" };
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: [version] } = await client.query<{
        parse_status: string; reconciliation: AwardReconciliation | null; acknowledgment: string | null;
        attachment_sha256: string; attachment_url: string;
      }>(`
        SELECT parse_status, reconciliation, acknowledgment, attachment_sha256, attachment_url
        FROM orth_governance.monitor_version WHERE version_id = $1 FOR UPDATE
      `, [versionId]);
      if (!version || version.parse_status !== "valid" ||
          (version.acknowledgment && version.acknowledgment !== acknowledgment)) {
        await client.query("ROLLBACK");
        res.status(version ? 409 : 404).json({ error: !version ? "version_not_found" :
          version.acknowledgment ? "version_already_acknowledged" : "version_not_validated" });
        return;
      }
      if (acknowledgment) {
        const { rowCount } = await client.query(`
          SELECT 1 FROM orth_governance.monitor_row_proposal WHERE version_id = $1 LIMIT 1
        `, [versionId]);
        if (rowCount) {
          await client.query("ROLLBACK");
          res.status(409).json({ error: "version_already_proposed" });
          return;
        }
        if (!version.acknowledgment) {
          await client.query(`
            UPDATE orth_governance.monitor_version
            SET acknowledged_at = clock_timestamp(), acknowledged_by = $2, acknowledgment = $3 WHERE version_id = $1
          `, [versionId, operator, acknowledgment]);
        }
        await client.query("COMMIT");
        res.json({ status: "acknowledged" });
        return;
      }
      const { rows: [existing] } = await client.query<{
        candidate_id: string; source_price_id: string; repeat: boolean;
      }>(`
        SELECT p.candidate_id, coalesce(c.source_price_id, c.price_id) AS source_price_id, p.proposal = $4::jsonb AS repeat
        FROM orth_governance.monitor_row_proposal AS p
        JOIN orth_governance.import_candidate AS c ON c.price_id = p.candidate_id
        WHERE (p.version_id, p.sheet_name, p.row_number) = ($1, $2, $3)
      `, [versionId, sheetName, rowNumber, proposal]);
      if (existing) {
        await client.query("COMMIT");
        if (existing.repeat) {
          res.json({ candidate_id: existing.candidate_id,
            price_id: publishedPriceId({ source_price_id: existing.source_price_id, change: change ?? null }) });
        } else res.status(409).json({ error: "row_already_proposed" });
        return;
      }
      const reconciledRow = version.reconciliation?.sheets.find(sheet => sheet.sheet_name === sheetName)
        ?.rows.find(row => row.row_number === rowNumber);
      if (reconciledRow?.disposition !== "candidate") {
        await client.query("ROLLBACK");
        res.status(409).json({ error: version.reconciliation ? "row_not_eligible" : "reconciliation_not_ready",
          ...(reconciledRow?.reason ? { reason: reconciledRow.reason } : {}) });
        return;
      }
      const bytes = await readFile(attachmentPath(dataDir, version.attachment_sha256, "xls"));
      const candidate = monitoredCandidate(version.attachment_url, version.attachment_sha256, bytes,
        { sheet_name: sheetName, row_number: rowNumber }, change);
      await addCandidate(client, candidate);
      const { rows: [prior] } = await client.query(`
        SELECT EXISTS (SELECT 1 FROM orth_governance.monitor_row_proposal WHERE candidate_id = $1)
            OR EXISTS (SELECT 1 FROM orth_governance.import_candidate
                       WHERE price_id = $1 AND reviewed_at IS NOT NULL) AS committed
      `, [candidate.price_id]);
      if (prior.committed) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "candidate_already_handled", message: "该价格候选已关联或已复核，请核对本次公告留档" });
        return;
      }
      await client.query(`
        INSERT INTO orth_governance.monitor_row_proposal (version_id, sheet_name, row_number, candidate_id, proposal)
        VALUES ($1, $2, $3, $4, $5)
      `, [versionId, sheetName, rowNumber, candidate.price_id, proposal]);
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
