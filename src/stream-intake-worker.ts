import { stageProvincialPrices } from "./provincial-price-worker.ts";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { archiveReplayFile } from "./replay-archive.ts";
import { fileLimit, manifestLimit, readStreamManifest, rowLimit, streamIntakeRows, type IntakeRow } from "./stream-intake-input.ts";

const maxChunkRows = 500;
const maxChunkBytes = 2 * 1024 * 1024;

async function commitChunk(client: PoolClient, id: string, scope: string, checksumMismatch: boolean, rows: IntakeRow[], offset: number) {
  await client.query("BEGIN");
  try {
    // Serialize identity decisions for sibling shards of this original only, and release the lock at every checkpoint.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('stream-intake-source:' || $1, 0))", [scope]);
    await client.query(`
      WITH incoming AS MATERIALIZED (
        SELECT input.*, decode(position_hash, 'hex') AS position_id, decode(key_hash, 'hex') AS key_id,
          decode(content_hash, 'hex') AS content_id, decode(observation_hash, 'hex') AS observation_id
        FROM jsonb_to_recordset($3) AS input(ordinal integer, byte_offset bigint, byte_length bigint,
          position jsonb, fields jsonb, record_key text, reason text,
          position_hash text, key_hash text, content_hash text, observation_hash text)
      ), new_positions AS (
        INSERT INTO orth_governance.stream_intake_identity
          (scope_sha256, kind, identity_sha256, content_sha256, batch_id, ordinal)
        SELECT DISTINCT ON (position_id) decode($2, 'hex'), 'position', position_id, observation_id, $1, ordinal
        FROM incoming WHERE position_id IS NOT NULL AND NOT $4::boolean
        ORDER BY position_id, ordinal
        ON CONFLICT DO NOTHING
        RETURNING identity_sha256, content_sha256, batch_id, ordinal
      ), new_keys AS (
        INSERT INTO orth_governance.stream_intake_identity
          (scope_sha256, kind, identity_sha256, content_sha256, batch_id, ordinal)
        SELECT DISTINCT ON (i.key_id) decode($2, 'hex'), 'key', i.key_id, i.content_id, $1, i.ordinal
        FROM incoming i JOIN new_positions p ON p.ordinal = i.ordinal WHERE i.key_id IS NOT NULL
        ORDER BY i.key_id, i.ordinal
        ON CONFLICT DO NOTHING
        RETURNING identity_sha256, content_sha256, batch_id, ordinal
      ), matched AS (
        SELECT i.*,
          coalesce(np.batch_id, p.batch_id) AS position_batch, coalesce(np.ordinal, p.ordinal) AS position_ordinal,
          coalesce(np.content_sha256, p.content_sha256) = i.observation_id AS same_position,
          coalesce(nk.batch_id, k.batch_id) AS key_batch, coalesce(nk.ordinal, k.ordinal) AS key_ordinal,
          coalesce(nk.content_sha256, k.content_sha256) = i.content_id AS same_key
        FROM incoming i
        LEFT JOIN new_positions np ON np.identity_sha256 = i.position_id
        LEFT JOIN orth_governance.stream_intake_identity p
          ON (p.scope_sha256, p.kind, p.identity_sha256) = (decode($2, 'hex'), 'position', i.position_id)
        LEFT JOIN new_keys nk ON nk.identity_sha256 = i.key_id
        LEFT JOIN orth_governance.stream_intake_identity k
          ON (k.scope_sha256, k.kind, k.identity_sha256) = (decode($2, 'hex'), 'key', i.key_id)
      ), classified AS (
        SELECT *, CASE
          WHEN reason IS NOT NULL THEN 'missing'
          WHEN $4 THEN 'conflict'
          WHEN (position_batch, position_ordinal) <> ($1, ordinal) THEN
            CASE WHEN same_position THEN 'duplicate' ELSE 'conflict' END
          WHEN (key_batch, key_ordinal) <> ($1, ordinal) THEN
            CASE WHEN same_key THEN 'duplicate' ELSE 'conflict' END
          ELSE 'imported' END AS disposition,
          CASE WHEN reason IS NOT NULL THEN reason
            WHEN $4 THEN '公告校验值与实收原件不一致'
            WHEN (position_batch, position_ordinal) <> ($1, ordinal) THEN
              CASE WHEN same_position THEN '同一原件位置及原值已登记' ELSE '同一原件位置的记录内容不一致' END
            WHEN (key_batch, key_ordinal) <> ($1, ordinal) THEN
              CASE WHEN same_key THEN '同来源业务键及原值已登记' ELSE '同来源业务键的原值不一致' END
          END AS decision,
          CASE WHEN (position_batch, position_ordinal) <> ($1, ordinal) THEN position_batch
            WHEN (key_batch, key_ordinal) <> ($1, ordinal) THEN key_batch END AS prior_batch,
          CASE WHEN (position_batch, position_ordinal) <> ($1, ordinal) THEN position_ordinal
            WHEN (key_batch, key_ordinal) <> ($1, ordinal) THEN key_ordinal END AS prior_row
        FROM matched
      ), saved AS (
        INSERT INTO orth_governance.stream_intake_row
          (batch_id, ordinal, byte_offset, byte_length, position, record_key, fields, disposition, reason, prior_batch_id, prior_ordinal)
        SELECT $1, ordinal, byte_offset, byte_length, position, record_key, fields, disposition, decision,
          CASE WHEN NOT $4 THEN prior_batch END, CASE WHEN NOT $4 THEN prior_row END
        FROM classified
        RETURNING disposition
      ), counts AS (
        SELECT count(*) FILTER (WHERE disposition = 'imported') AS imported,
          count(*) FILTER (WHERE disposition = 'duplicate') AS duplicate,
          count(*) FILTER (WHERE disposition = 'missing') AS rejected,
          count(*) FILTER (WHERE disposition = 'conflict') AS conflict
        FROM saved
      )
      UPDATE orth_governance.stream_intake_batch batch
      SET next_ordinal = $5, next_offset = $6, imported = batch.imported + counts.imported,
        duplicate = batch.duplicate + counts.duplicate, rejected = batch.rejected + counts.rejected,
        conflict = batch.conflict + counts.conflict, updated_at = clock_timestamp()
      FROM counts WHERE batch.id = $1
    `, [id, scope, JSON.stringify(rows), checksumMismatch, rows.at(-1)!.ordinal + 1, offset]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function importStreamIntake(pool: Pool, dataDir: string, manifestPath: string, inputDir: string, signal?: AbortSignal) {
  const { id, scope, binding, source, parserVersion, shard, records, derived, manifest, provincial } =
    await readStreamManifest(manifestPath);
  const input = await realpath(inputDir);
  const archive = join(dataDir, "mixed-replay");
  await mkdir(archive, { recursive: true });
  const client = await pool.connect();
  let locked = false;
  let staging = false;
  let releaseError: Error | undefined;
  try {
    while (!locked) {
      signal?.throwIfAborted();
      const { rows: [{ acquired }] } = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended('stream-intake-batch:' || $1, 0)) AS acquired", [id]
      );
      locked = acquired;
      if (!locked) await setTimeout(250, undefined, { signal });
    }
    signal?.throwIfAborted();
    const { rows: [prior] } = await client.query<{
      binding_sha256: string; state: string; next_ordinal: number; next_offset: string;
    }>(`
      SELECT binding_sha256, state, next_ordinal, next_offset FROM orth_governance.stream_intake_batch WHERE id = $1
    `, [id]);
    if (prior && prior.binding_sha256 !== binding) throw new Error("分片已登记不同的原件、派生文件或范围，请核对该批次清单");
    const receipt = await archiveReplayFile(join(input, source.name), archive, source, fileLimit, signal);
    const data = derived
      ? await archiveReplayFile(join(input, records.name), archive, records, fileLimit, signal, true)
      : receipt;
    const checksumMismatch = Boolean(
      source.official_sha256 && source.official_sha256 !== source.sha256 ||
      source.official_md5 && source.official_md5 !== receipt.md5
    );
    const replayed = prior?.state === "complete";
    if (!replayed) {
      // Archive all inputs before creating a receipt. Database rows always reference verified, retained bytes.
      if (!prior) {
        const manifestReceipt = await archiveReplayFile(manifestPath, archive, manifest, manifestLimit, signal);
        await client.query(`
          INSERT INTO orth_governance.stream_intake_batch
            (id, binding_sha256, scope_sha256, source, manifest, records, parser_version, shard,
              first_ordinal, last_ordinal, next_ordinal)
          VALUES ($1, $2, decode($3, 'hex'), $4, $5, $6, $7, $8, $9, $10, $9)
        `, [id, binding, scope, { ...source, md5: receipt.md5, bytes: receipt.bytes,
          checksum: checksumMismatch ? "mismatch" : source.official_sha256 || source.official_md5 ? "verified" : "unannounced" },
        { ...manifest, bytes: manifestReceipt.bytes }, { ...records, bytes: data.bytes, derived }, parserVersion, shard, shard.first, shard.last]);
      } else {
        await client.query(`
          UPDATE orth_governance.stream_intake_batch SET state = 'staging', error = NULL, updated_at = clock_timestamp()
          WHERE id = $1
        `, [id]);
      }
      staging = true;
      const resumeAt = Number(prior?.next_offset ?? 0);
      let nextOffset = resumeAt;
      let chunk: IntakeRow[] = [];
      let chunkBytes = 0;
      for await (const { row, nextOffset: end } of streamIntakeRows(data.path, resumeAt,
        prior?.next_ordinal ?? shard.first, shard.member, signal)) {
        if (row.ordinal > shard.last) throw new Error("派生记录数超过清单声明的分片范围");
        const rowBytes = Math.min(row.byte_length, rowLimit);
        if (chunk.length && (chunk.length >= maxChunkRows || chunkBytes + rowBytes > maxChunkBytes)) {
          signal?.throwIfAborted();
          await commitChunk(client, id, scope, checksumMismatch, chunk, nextOffset);
          chunk = [];
          chunkBytes = 0;
        }
        chunk.push(row);
        chunkBytes += rowBytes;
        nextOffset = end;
      }
      signal?.throwIfAborted();
      if (chunk.length) await commitChunk(client, id, scope, checksumMismatch, chunk, nextOffset);
      await client.query(`
        UPDATE orth_governance.stream_intake_batch SET state = 'complete', updated_at = clock_timestamp() WHERE id = $1
      `, [id]);
      staging = false;
    }
    if (provincial) await stageProvincialPrices(client, id, source.version, provincial);
    const { rows: [status] } = await client.query(`
      SELECT id, state, source_count, expected, source_rows, imported, duplicate, missing, conflict, next_ordinal, next_offset
      FROM orth_governance.stream_intake_status WHERE id = $1
    `, [id]);
    return { ...status, replayed };
  } catch (error) {
    if (staging) {
      const detail = signal?.aborted ? "Worker 停止，按最后一次提交继续" :
        error instanceof Error && !("code" in error) ? error.message : "暂存写入失败，请查 Worker 日志";
      try {
        await client.query(`
          UPDATE orth_governance.stream_intake_batch SET state = $2, error = $3, updated_at = clock_timestamp() WHERE id = $1
        `, [id, signal?.aborted ? "interrupted" : "failed", detail.slice(0, 500)]);
      } catch (recordError) {
        throw new AggregateError([error, recordError], "无法记录流式采集中断");
      }
    }
    throw error;
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended('stream-intake-batch:' || $1, 0))", [id]);
      } catch (error) {
        releaseError = error as Error;
      }
    }
    client.release(releaseError);
  }
}
