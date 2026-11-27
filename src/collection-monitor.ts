import type { Pool } from "pg";
import { saveAttachment, sha256 } from "./attachments.ts";
import { monitorParserVersion, reconcileAwardWorkbook, type AwardReconciliation } from "./award-reconciliation.ts";
import { skillVersion } from "./governance-input.ts";
import { claimMonitorRun } from "./monitor-run-store.ts";
import { discoverResultsAttachment, monitoredSource } from "./monitor-source.ts";
import { downloadOfficialDocument } from "./official-download.ts";

interface MonitorOptions {
  pool: Pool;
  dataDir: string;
  due: boolean;
  signal?: AbortSignal;
  clock?: () => Date;
  readDocument?: typeof downloadOfficialDocument;
}

export async function runMonitor({ pool, dataDir, due, signal, clock, readDocument = downloadOfficialDocument }: MonitorOptions) {
  const client = await pool.connect();
  const source = monitoredSource.source_id;
  const stop = new AbortController();
  const abort = () => stop.abort(new Error("巡查数据库连接中断"));
  client.on("error", abort);
  const taskSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  try {
    await client.query("SET statement_timeout = '10s'");
    const started = await claimMonitorRun(client, source, due, clock?.() ?? null);
    if (!started) return null;
    const { run_id } = started;
    let versionId: string | null = null;

    try {
      taskSignal.throwIfAborted();
      const notice = await readDocument(monitoredSource.notice_url, taskSignal, "官方公告");
      const noticeDigest = sha256(notice);
      await saveAttachment(dataDir, noticeDigest, notice, "html");
      await client.query("UPDATE orth_governance.monitor_run SET notice_sha256 = $2 WHERE run_id = $1", [run_id, noticeDigest]);
      const attachmentUrl = discoverResultsAttachment(notice);
      await client.query("UPDATE orth_governance.monitor_run SET stage = 'downloading', attachment_url = $2 WHERE run_id = $1",
        [run_id, attachmentUrl]);
      const bytes = await readDocument(attachmentUrl, taskSignal, "官方附件");
      const digest = sha256(bytes);
      await saveAttachment(dataDir, digest, bytes, "xls");
      taskSignal.throwIfAborted();
      const values = [source, noticeDigest, attachmentUrl, digest];
      const { rows: [created] } = await client.query<{ version_id: string }>(`
        INSERT INTO orth_governance.monitor_version
          (source_id, notice_sha256, attachment_url, attachment_sha256, parser_version, skill_version)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING version_id
      `, [...values, monitorParserVersion, skillVersion]);
      const version = created ?? (await client.query<{ version_id: string }>(`
        SELECT version_id FROM orth_governance.monitor_version
        WHERE (source_id, notice_sha256, attachment_url, attachment_sha256) = ($1, $2, $3, $4)
      `, values)).rows[0];
      const { version_id } = version;
      versionId = version_id;
      await client.query("UPDATE orth_governance.monitor_run SET stage = 'parsing', version_id = $2 WHERE run_id = $1",
        [run_id, version_id]);
      let reconciliation: AwardReconciliation | null = null;
      try {
        reconciliation = reconcileAwardWorkbook(bytes);
        if (!reconciliation.sheets.some(sheet => sheet.kind === "award_results")) {
          throw new Error("无法识别正式中选结果工作表");
        }
      } catch (error) {
        await client.query(`
          UPDATE orth_governance.monitor_version
          SET parse_status = 'invalid', reconciliation = $2, parser_version = $3, skill_version = $4
          WHERE version_id = $1
        `, [version_id, reconciliation, monitorParserVersion, skillVersion]);
        throw error;
      }
      taskSignal.throwIfAborted();
      await client.query(`
        UPDATE orth_governance.monitor_version
        SET parse_status = 'valid', reconciliation = $2, parser_version = $3, skill_version = $4
        WHERE version_id = $1
      `, [version_id, reconciliation, monitorParserVersion, skillVersion]);
      const { rows: [previous] } = await client.query<{ version_id: string }>(`
        SELECT version_id FROM orth_governance.monitor_run WHERE source_id = $1 AND status = 'succeeded'
        ORDER BY requested_at DESC, run_id DESC LIMIT 1
      `, [source]);
      const outcome = previous?.version_id === version_id ? "unchanged" : created ? "new_version" : "known_version";
      await client.query(`
        UPDATE orth_governance.monitor_run SET status = 'succeeded', stage = 'complete',
          finished_at = coalesce($3::timestamptz, clock_timestamp()), outcome = $2 WHERE run_id = $1
      `, [run_id, outcome, clock?.() ?? null]);
      return { run_id, version_id, status: "succeeded" as const, outcome };
    } catch (error) {
      const reason = taskSignal.aborted ? taskSignal.reason : error;
      const message = reason instanceof Error && !("code" in reason) ? reason.message : "巡查处理失败";
      await client.query(`
        UPDATE orth_governance.monitor_run SET status = 'failed',
          finished_at = coalesce($3::timestamptz, clock_timestamp()), error = $2 WHERE run_id = $1
      `, [run_id, message.replaceAll("\0", "").slice(0, 500), clock?.() ?? null]);
      return { run_id, version_id: versionId, status: "failed" as const, outcome: null, error: message };
    }
  } finally {
    client.removeListener("error", abort);
    // Discard this dedicated session so PostgreSQL releases the advisory lock on every exit path.
    client.release(true);
  }
}
