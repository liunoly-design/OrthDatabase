import { readFile } from "node:fs/promises";
import { connect } from "../src/database.ts";

const profiles = JSON.parse(await readFile(new URL("national-intake-sources.json", import.meta.url), "utf8"));
const [firstId, secondId, role, ...extra] = process.argv.slice(2);
const first = profiles.find(profile => profile.id === firstId);
const second = profiles.find(profile => profile.id === secondId);
if (extra.length || !first || !second || first.id === second.id || first.round !== second.round ||
    first.event !== "supply_update" || second.event !== "supply_update" ||
    !first.sheets.some(sheet => sheet.role === role) || !second.sheets.some(sheet => sheet.role === role)) {
  throw new Error("用法：reconcile-national-editions <同一轮次供应来源 A> <供应来源 B> <清单中的共用工作表类型>");
}
const pool = connect("ORTH_GOVERNANCE_DATABASE_URL");
try {
  const { rows: receipts } = await pool.query(`
    SELECT source->>'sha256' AS sha, source->>'version' AS version,
      sum(source_rows)::int AS rows, bool_and(state = 'complete' AND missing_tail = 0) AS complete
    FROM orth_governance.stream_intake_status
    WHERE (source->>'sha256', source->>'version') IN (($1, $2), ($3, $4))
      AND parser_version = 'national-orthopedic/1'
    GROUP BY 1, 2
  `, [first.sha256, first.version, second.sha256, second.version]);
  for (const profile of [first, second]) {
    const receipt = receipts.find(row => row.sha === profile.sha256 && row.version === profile.version);
    if (!receipt?.complete || receipt.rows !== profile.sheets.reduce((sum, sheet) => sum + sheet.rows, 0)) {
      throw new Error("原件分片尚未对账完整：" + profile.id);
    }
  }
  const { rows: [report] } = await pool.query(`
    WITH observations AS (
      SELECT input.side, row.record_key, row.batch_id, row.ordinal, row.position,
        sha256(convert_to(row.fields::text, 'UTF8')) AS fields_digest, row.disposition
      FROM jsonb_to_recordset($1::jsonb) AS input(side int, sha text, version text, shards text[])
      JOIN orth_governance.stream_intake_status batch
        ON batch.source->>'sha256' = input.sha AND batch.source->>'version' = input.version
          AND batch.parser_version = 'national-orthopedic/1' AND batch.shard->>'id' LIKE ANY(input.shards)
      JOIN orth_governance.stream_intake_row row ON row.batch_id = batch.id
    ), keys AS (
      SELECT DISTINCT ON (side, record_key) side, record_key, batch_id, ordinal,
        count(*) OVER (PARTITION BY side, record_key) AS observations
      FROM observations WHERE record_key IS NOT NULL ORDER BY side, record_key, ordinal, batch_id
    ), comparisons AS (
      SELECT coalesce(a.record_key,b.record_key) AS record_key, a.position AS previous_position, b.position AS next_position,
        a.batch_id AS previous_batch, b.batch_id AS next_batch, a.ordinal AS previous_ordinal, b.ordinal AS next_ordinal,
        ka.observations AS previous_observations, kb.observations AS next_observations,
        CASE WHEN ka.observations > 1 OR kb.observations > 1 OR a.disposition <> 'imported' OR b.disposition <> 'imported' THEN 'needs_review'
             WHEN ka.record_key IS NULL THEN 'only_next'
             WHEN kb.record_key IS NULL THEN 'only_previous'
             WHEN a.fields_digest IS NOT DISTINCT FROM b.fields_digest THEN 'unchanged' ELSE 'changed' END AS result
      FROM (SELECT * FROM keys WHERE side = 1) ka
      FULL JOIN (SELECT * FROM keys WHERE side = 2) kb USING (record_key)
      LEFT JOIN observations a ON (a.side, a.batch_id, a.ordinal) = (1, ka.batch_id, ka.ordinal)
      LEFT JOIN observations b ON (b.side, b.batch_id, b.ordinal) = (2, kb.batch_id, kb.ordinal)
    )
    SELECT
      (SELECT jsonb_object_agg(result, total) FROM (SELECT result, count(*) AS total FROM comparisons GROUP BY result) counts) AS counts,
      (SELECT count(*)::int FROM observations WHERE side = 1 AND record_key IS NULL) AS unkeyed_previous,
      (SELECT count(*)::int FROM observations WHERE side = 2 AND record_key IS NULL) AS unkeyed_next,
      (SELECT coalesce(jsonb_agg(samples), '[]') FROM (
        SELECT * FROM comparisons WHERE result IN ('changed', 'needs_review')
        ORDER BY result DESC, previous_ordinal NULLS LAST, next_ordinal NULLS LAST LIMIT 20
      ) samples) AS review_samples
  `, [JSON.stringify([first, second].map((profile, index) => ({
    side: index + 1, sha: profile.sha256, version: profile.version,
    shards: profile.sheets.flatMap((sheet, sheetIndex) => sheet.role === role
      ? [(profile.shardPrefix ?? "") + "sheet-" + String(sheetIndex + 1).padStart(2, "0") + "-row-%"] : [])
  })))]);
  console.log(JSON.stringify({ previous: first.id, next: second.id, round: first.round, role, ...report }));
} finally {
  await pool.end();
}
