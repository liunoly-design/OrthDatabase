import type { Pool } from "pg";
import { saveAttachment, sha256 } from "./attachments.ts";
import { parserVersion, skillVersion } from "./governance-input.ts";
import { discoverResultsAttachment, monitoredCandidate, monitoredSource } from "./monitor-source.ts";
import { downloadOfficialDocument } from "./official-download.ts";

interface MonitorOptions {
  pool: Pool;
  dataDir: string;
  due: boolean;
  signal?: AbortSignal;
  readDocument?: typeof downloadOfficialDocument;
}

export async function runMonitor({ pool, dataDir, due, signal, readDocument = downloadOfficialDocument }: MonitorOptions) {
  const client = await pool.connect();
  const source = monitoredSource.source_id;
  const stop = new AbortController();
  const abort = () => stop.abort(new Error("巡查数据库连接中断"));
  client.on("error", abort);
  const taskSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  try {
    await client.query("SET statement_timeout = '10s'");
    const { rows: [lock] } = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 10)) AS acquired", [source]);
    if (!lock.acquired) return null;

    // The owning Worker holds the session lock. A remaining running row means it exited.
    await client.query(`
      UPDATE orth_governance.monitor_run SET status = 'failed', finished_at = clock_timestamp(),
        error = '巡查因 Worker 退出而中断' WHERE source_id = $1 AND status = 'running'
    `, [source]);
    if (due) {
      await client.query(`
        INSERT INTO orth_governance.monitor_run (source_id, trigger)
        SELECT $1, 'weekly' WHERE NOT EXISTS (
          SELECT 1 FROM orth_governance.monitor_run
          WHERE source_id = $1 AND started_at > clock_timestamp() - interval '7 days'
        ) ON CONFLICT DO NOTHING
      `, [source]);
    }
    const { rows: [started] } = await client.query<{ run_id: string }>(`
      UPDATE orth_governance.monitor_run SET status = 'running', stage = 'discovering', started_at = clock_timestamp()
      WHERE source_id = $1 AND status = 'queued' RETURNING run_id
    `, [source]);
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
      `, [...values, parserVersion, skillVersion]);
      const version = created ?? (await client.query<{ version_id: string }>(`
        SELECT version_id FROM orth_governance.monitor_version
        WHERE (source_id, notice_sha256, attachment_url, attachment_sha256) = ($1, $2, $3, $4)
      `, values)).rows[0];
      const { version_id } = version;
      versionId = version_id;
      await client.query("UPDATE orth_governance.monitor_run SET stage = 'parsing', version_id = $2 WHERE run_id = $1",
        [run_id, version_id]);
      try {
        monitoredCandidate(attachmentUrl, digest, bytes);
      } catch (error) {
        await client.query("UPDATE orth_governance.monitor_version SET parse_status = 'invalid' WHERE version_id = $1", [version_id]);
        throw error;
      }
      taskSignal.throwIfAborted();
      await client.query("UPDATE orth_governance.monitor_version SET parse_status = 'valid' WHERE version_id = $1", [version_id]);
      const { rows: [previous] } = await client.query<{ version_id: string }>(`
        SELECT version_id FROM orth_governance.monitor_run WHERE source_id = $1 AND status = 'succeeded'
        ORDER BY requested_at DESC, run_id DESC LIMIT 1
      `, [source]);
      const outcome = previous?.version_id === version_id ? "unchanged" : created ? "new_version" : "known_version";
      await client.query(`
        UPDATE orth_governance.monitor_run SET status = 'succeeded', stage = 'complete',
          finished_at = clock_timestamp(), outcome = $2 WHERE run_id = $1
      `, [run_id, outcome]);
      return { run_id, version_id, status: "succeeded" as const, outcome };
    } catch (error) {
      const reason = taskSignal.aborted ? taskSignal.reason : error;
      const message = reason instanceof Error && !("code" in reason) ? reason.message : "巡查处理失败";
      await client.query(`
        UPDATE orth_governance.monitor_run SET status = 'failed', finished_at = clock_timestamp(), error = $2
        WHERE run_id = $1
      `, [run_id, message.replaceAll("\0", "").slice(0, 500)]);
      return { run_id, version_id: versionId, status: "failed" as const, outcome: null, error: message };
    }
  } finally {
    client.removeListener("error", abort);
    // Discard this dedicated session so PostgreSQL releases the advisory lock on every exit path.
    client.release(true);
  }
}
