import type { PoolClient } from "pg";
import type { ProvincialScope } from "./provincial-price-scope.ts";

export async function stageProvincialPrices(client: PoolClient, id: string, version: string, scope: ProvincialScope) {
  await client.query("BEGIN");
  try {
    await client.query(`
      SELECT pg_advisory_xact_lock(hashtextextended('provincial-release:' ||
        jsonb_build_array($1::text, $2::text, $3::text, $4::text)::text, 0))
    `, [scope.region, scope.series, scope.kind, version]);
    const result = await client.query(`
      INSERT INTO orth_governance.provincial_price_batch (batch_id, scope)
      VALUES ($1, $2) ON CONFLICT DO NOTHING
    `, [id, scope]);
    if (result.rowCount) await client.query(`
      INSERT INTO orth_governance.provincial_price_row
        (batch_id, ordinal, price_id, subject_key, label, amount_field, amount_raw, amount, unit, issue)
      SELECT raw.batch_id, raw.ordinal,
        CASE WHEN raw.record_key IS NOT NULL THEN
          'pp_' || encode(sha256(convert_to(jsonb_build_array($2::text, $3::text, $4::text, $5::text,
            raw.record_key)::text, 'UTF8')), 'hex') END,
        raw.record_key, fields.label, coalesce(fields.amount_field, ($6::text[])[1]), fields.amount_raw,
        CASE WHEN trim(fields.amount_raw) ~ '^[0-9]{1,14}([.][0-9]{1,8})?$'
             THEN nullif(trim(fields.amount_raw)::numeric, 0) END,
        coalesce($8, nullif(trim(fields.unit), '')),
        CASE WHEN raw.disposition IN ('missing', 'conflict') THEN raw.reason
          WHEN raw.record_key IS NULL OR fields.label IS NULL THEN '缺少来源对象身份或名称'
          WHEN fields.amount_count > 1 THEN '原行出现多个候选金额字段'
          WHEN fields.amount_raw IS NULL OR trim(fields.amount_raw) = '' THEN '来源未列金额'
          WHEN trim(fields.amount_raw) !~ '^[0-9]{1,14}([.][0-9]{1,8})?$' THEN '原字段未列可发布的数值金额'
          WHEN trim(fields.amount_raw)::numeric <= 0 THEN '原字段未列正数金额' END
      FROM orth_governance.stream_intake_row raw
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE pair->>0 = ANY($6)) AS amount_count,
          max(pair->>0) FILTER (WHERE pair->>0 = ANY($6)) AS amount_field,
          max(pair->>1) FILTER (WHERE pair->>0 = ANY($6)) AS amount_raw,
          max(pair->>1) FILTER (WHERE pair->>0 = $9) AS unit,
          string_agg(nullif(trim(pair->>1), ''), ' · ' ORDER BY array_position($7, pair->>0))
            FILTER (WHERE pair->>0 = ANY($7)) AS label
        FROM jsonb_array_elements(raw.fields) AS cell(pair)
      ) fields
      WHERE raw.batch_id = $1
    `, [id, scope.region, scope.series, scope.kind,
      version,
      scope.amountFields, scope.labelFields, scope.unit, scope.unitField]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
