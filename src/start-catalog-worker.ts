import { importStreamIntake } from "./stream-intake-worker.ts";
import { stageIdentifierStream } from "./identifier-stream-worker.ts";
import { importMixedReplay } from "./mixed-replay-worker.ts";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { saveAttachment } from "./attachments.ts";
import { awardSheet, nationalSource, supplyScope, supplySource, verifiedCatalogSources } from "./catalog-sources.ts";
import { catalogParserVersion, prepareCatalogReplay, type CatalogCandidate, type CatalogSourceRow } from "./catalog-workbook.ts";
import { attachmentRoot, connect } from "./database.ts";
import { addCandidate, ImportConflict, type Candidate } from "./price-store.ts";

async function saveBatch(client: PoolClient, rows: CatalogSourceRow[], candidates: CatalogCandidate[]) {
  if (rows.length) await client.query(`
    INSERT INTO orth_governance.catalog_replay_row
      (replay_id, sheet_name, row_number, kind, value, original_cells, disposition, reason, matched_system_codes, component_price_id)
    SELECT $1, sheet_name, row_number, kind, value, original_cells, disposition, reason, matched_system_codes, component_price_id
    FROM jsonb_to_recordset($2) AS row(sheet_name text, row_number integer, kind text, value text,
        original_cells jsonb, disposition text, reason text, matched_system_codes text[], component_price_id text)
  `, [supplySource.sha256, JSON.stringify(rows)]);
  if (candidates.length) await client.query(`
    INSERT INTO orth_governance.catalog_candidate (replay_id, kind, value, snapshot, dependencies)
    SELECT $1, kind, value, snapshot, dependencies
    FROM jsonb_to_recordset($2) AS candidate(kind text, value text, snapshot jsonb, dependencies jsonb)
  `, [supplySource.sha256, JSON.stringify(candidates)]);
}

function priceSourcePosition(source: Candidate["source"]) {
  return [source.attachment_url, source.sheet_name, `第 ${source.row_number} 行`, source.price_cell].filter(Boolean).join(" · ");
}

async function stageReplay(client: PoolClient, { workbook, awards, officialTrace }: Awaited<ReturnType<typeof verifiedCatalogSources>>,
  reportProgress: (processed: number) => Promise<unknown>) {
  const priceConflicts = new Map<string, string>();
  for (const award of awards) {
    try {
      await addCandidate(client, award);
    } catch (error) {
      if (!(error instanceof ImportConflict)) throw error;
      const { existing_price_id, existing_amount, existing_source, proposed_amount, proposed_source } = error.details;
      priceConflicts.set(award.price_id,
        `${error.message}（已有报价 ${existing_price_id} 金额 ${existing_amount}，出处 ${priceSourcePosition(existing_source)}。该行金额 ${proposed_amount}，出处 ${priceSourcePosition(proposed_source)}）`);
    }
  }
  const replay = prepareCatalogReplay(workbook, awards, officialTrace, priceConflicts);
  const batchSize = 500;
  for (let offset = 0; offset < Math.max(replay.rows.length, replay.candidates.length); offset += batchSize) {
    await saveBatch(client, replay.rows.slice(offset, offset + batchSize), replay.candidates.slice(offset, offset + batchSize));
  }
  let rows: CatalogSourceRow[] = [];
  let candidates: CatalogCandidate[] = [];
  let processed = replay.rows.length;
  await reportProgress(processed);
  for (const { result, candidate } of replay.specifications) {
    rows.push(result);
    if (candidate) candidates.push(candidate);
    if (rows.length === batchSize) {
      await saveBatch(client, rows, candidates);
      processed += rows.length;
      if ((processed - replay.rows.length) % 10_000 === 0) await reportProgress(processed);
      rows = [];
      candidates = [];
    }
  }
  await saveBatch(client, rows, candidates);
  return processed + rows.length;
}

async function replayCatalog(pool: Pool, workbookPath: string, attemptId: string) {
  const client = await pool.connect();
  try {
    // The attempt stays visible while the source and facts are staged atomically.
    await client.query("SELECT set_config('application_name', $1, false)", ["orth-catalog:" + attemptId]);
    await client.query(`
      INSERT INTO orth_governance.catalog_replay_attempt (attempt_id, parser_version, expected_sha256)
      VALUES ($1, $2, $3)
    `, [attemptId, catalogParserVersion, supplySource.sha256]);

    try {
      const sources = await verifiedCatalogSources(workbookPath);
      const archive = attachmentRoot();
      await Promise.all([
        saveAttachment(archive, supplySource.sha256, sources.workbook, "xlsx"),
        saveAttachment(archive, nationalSource.sha256, sources.awardTable, "html")
      ]);
      await client.query("UPDATE orth_governance.catalog_replay_attempt SET phase = 'reading' WHERE attempt_id = $1", [attemptId]);
      await client.query("BEGIN");
      const inserted = await client.query(`
        INSERT INTO orth_governance.catalog_replay (replay_id, parser_version, evidence_version, scope, supply_source, award_source)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (replay_id) DO NOTHING
      `, [supplySource.sha256, catalogParserVersion, sources.evidenceVersion, supplyScope, supplySource,
        { ...nationalSource, sheet_name: awardSheet }]);
      if (!inserted.rowCount) {
        const { rows: [{ same_sources }] } = await client.query<{ same_sources: boolean }>(`
          SELECT parser_version = $2 AND evidence_version = $3 AND award_source->>'sha256' = $4 AS same_sources
          FROM orth_governance.catalog_replay WHERE replay_id = $1
        `, [supplySource.sha256, catalogParserVersion, sources.evidenceVersion, nationalSource.sha256]);
        if (!same_sources) throw new Error("已有目录批次使用不同解析器或补充证据版本，需按新批次治理");
      }
      const processed = inserted.rowCount ? await stageReplay(client, sources, (rowCount) => pool.query(`
        UPDATE orth_governance.catalog_replay_attempt SET phase = 'staging', processed_rows = $2 WHERE attempt_id = $1
      `, [attemptId, rowCount])) : 0;
      await client.query(`
        UPDATE orth_governance.catalog_replay_attempt
        SET phase = 'imported', replay_id = $2, processed_rows = $3, finished_at = clock_timestamp()
        WHERE attempt_id = $1
      `, [attemptId, supplySource.sha256, processed]);
      await client.query("COMMIT");
      return { replay_id: supplySource.sha256, replayed: !inserted.rowCount };
    } catch (error) {
      const detail = error instanceof Error && !("code" in error) ? error.message : "目录回放失败";
      try {
        await client.query("ROLLBACK");
        await client.query(`
          UPDATE orth_governance.catalog_replay_attempt
          SET phase = 'failed', error = $2, finished_at = clock_timestamp() WHERE attempt_id = $1
        `, [attemptId, detail.slice(0, 500)]);
      } catch (recordError) {
        throw new AggregateError([error, recordError], "无法记录目录回放失败");
      }
      throw error;
    }
  } finally {
    client.release();
  }
}

const [workbookPath, manifest, originals, ...extra] = process.argv.slice(2);
const isReplay = workbookPath === "--mixed-replay" || workbookPath === "--stream-intake";
const isReview = workbookPath === "--review-identifier-stream";
if (!workbookPath || (isReview ? !manifest || !originals || extra.length !== 1 :
  extra.length || (isReplay ? !manifest || !originals : workbookPath.startsWith("--") || manifest))) {
  throw new Error("用法：<supply-complete.xlsx>、(--mixed-replay|--stream-intake) <manifest.json> <原件目录> 或 --review-identifier-stream <批次ID> <复核人> <依据>");
}
const pool = connect(isReview ? "ORTH_PUBLISHER_DATABASE_URL" : "ORTH_WORKER_DATABASE_URL");
try {
  if (isReview) {
    const { rows: [{ accepted }] } = await pool.query<{ accepted: boolean }>(
      "SELECT orth_catalog.review_identifier_stream($1,$2,$3) AS accepted", [manifest, originals, extra[0]]);
    if (!accepted) throw new Error("批次未完成解析，或需先核对校验差异、源行冲突和缺失尾段");
    console.log(JSON.stringify({ id: manifest, reviewed: true }));
  } else if (workbookPath === "--stream-intake") {
    const stop = new AbortController();
    const interrupt = () => stop.abort(new Error("流式采集因 Worker 停止而中断"));
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    const result = await importStreamIntake(pool, attachmentRoot(), manifest, originals, stop.signal);
    const kind = await stageIdentifierStream(pool, result.id, stop.signal);
    console.log(JSON.stringify({ ...result, ...(kind && { identifier_kind: kind }) }));
  } else {
    const result = workbookPath === "--mixed-replay" ? await importMixedReplay(pool, attachmentRoot(), manifest, originals)
      : await replayCatalog(pool, workbookPath, randomUUID());
    console.log(JSON.stringify(result));
  }
} finally {
  await pool.end();
}
