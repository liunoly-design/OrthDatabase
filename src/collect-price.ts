import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { downloadOfficialDocument } from "./official-download.ts";
import { saveAttachment } from "./attachments.ts";
import { attachmentRoot, connect } from "./database.ts";
import { awardTableBytes, extractCandidate, htmlResultsParserVersion, parseImportManifest } from "./price-import.ts";
import { parserVersion, skillVersion } from "./governance-input.ts";
import { addCandidate, ImportConflict, publishedPriceId } from "./price-store.ts";
import { supplyParserVersion } from "./supply-evidence.ts";
import { firstJointSystemParserVersion } from "./joint-system-award.ts";

export async function collectPrice(manifestFile: string, resultsFile: string | undefined, databaseVariable: string, supplyFile?: string) {
  const manifest = parseImportManifest(JSON.parse(await readFile(manifestFile, "utf8")));
  const { source } = manifest;
  const resultsParser = { html: htmlResultsParserVersion, xlsx: firstJointSystemParserVersion, xls: parserVersion }[
    source.attachment_format ?? "xls"
  ];
  const taskId = randomUUID();
  const pool = connect(databaseVariable);
  const shutdown = new AbortController();
  const interrupt = () => shutdown.abort(new Error("采集任务因 Worker 停止而中断"));
  process.once("SIGTERM", interrupt);
  process.once("SIGINT", interrupt);

  try {
    // Keep the identifying database session open for the lifetime of the task.
    const client = await pool.connect();
    client.on("error", () => shutdown.abort(new Error("采集任务的数据库连接中断")));
    try {
      // A blocked SQL statement must release the session even after the Worker disappears.
      await client.query(`
        SELECT set_config('application_name', $1, false), set_config('statement_timeout', '10s', false)
      `, ["orth-worker:" + taskId]);
      await client.query(`
        INSERT INTO orth_governance.collection_source (notice_url, notice_title, publisher)
        VALUES ($1, $2, $3) ON CONFLICT (notice_url) DO NOTHING
      `, [source.notice_url, source.notice_title, source.publisher]);
      await client.query(`
        INSERT INTO orth_governance.collection_task
          (task_id, notice_url, attachment_url, sha256, sheet_name, row_number, skill_version, parser_version, supply_manifest)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `, [taskId, source.notice_url, source.attachment_url, source.sha256, source.sheet_name, source.row_number, skillVersion,
        manifest.supply ? resultsParser + "+" + supplyParserVersion : resultsParser, manifest.supply]);

      try {
        const document = resultsFile
          ? await readFile(resultsFile, { signal: shutdown.signal }).catch((cause: unknown) => {
            throw new Error("无法读取本地原表", { cause });
          })
          : await downloadOfficialDocument(source.attachment_url, shutdown.signal, "官方原表");
        shutdown.signal.throwIfAborted();
        const supplyWorkbook = supplyFile ? await readFile(supplyFile, { signal: shutdown.signal }).catch((cause: unknown) => {
          throw new Error("无法读取本地供应清单", { cause });
        }) : undefined;
        const awardTable = awardTableBytes(source, document);
        const candidate = extractCandidate(manifest, awardTable, supplyWorkbook);
        const archive = attachmentRoot();
        try {
          await saveAttachment(archive, source.sha256, awardTable, source.attachment_format);
          if (manifest.supply && supplyWorkbook) await saveAttachment(archive, manifest.supply.sha256, supplyWorkbook, "xlsx");
        } catch (cause) {
          throw new Error("无法保存留档原表", { cause });
        }
        shutdown.signal.throwIfAborted();
        await client.query("BEGIN");
        try {
          await addCandidate(client, candidate);
          shutdown.signal.throwIfAborted();
          await client.query(`
            UPDATE orth_governance.collection_task
            SET status = 'imported', candidate_id = $2, finished_at = clock_timestamp()
            WHERE task_id = $1
          `, [taskId, candidate.price_id]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        }
        return {
          task_id: taskId,
          price_id: publishedPriceId(candidate),
          ...(candidate.change ? { candidate_id: candidate.price_id } : {})
        };
      } catch (cause) {
        const error = shutdown.signal.aborted ? shutdown.signal.reason : cause;
        const message = error instanceof Error && !("code" in error) ? error.message : "采集任务处理失败";
        try {
          await client.query(`
            UPDATE orth_governance.collection_task SET status = 'failed', error = $2, conflict = $3, finished_at = now()
            WHERE task_id = $1 AND status = 'running'
          `, [taskId, message.slice(0, 500), error instanceof ImportConflict ? error.details : null]);
        } catch (recordError) {
          throw new AggregateError([error, recordError], "无法记录采集任务失败");
        }
        throw error;
      }
    } finally {
      client.release();
    }
  } finally {
    process.removeListener("SIGTERM", interrupt);
    process.removeListener("SIGINT", interrupt);
    await pool.end();
  }
}
