import type { Pool } from "pg";
import type {
  ProcurementReductionResponse, ProcurementReductionScope
} from "../../contracts/procurement-reduction-v1.d.ts";
import type { CurrentWebAccess } from "./web-access.ts";

export function canReadProcurementReductions(access: CurrentWebAccess | undefined) {
  return !!(access?.group && access.permissions?.procurement && access.permissions.catalog && access.permissions.price_history);
}

/**
 * Shared by the topic and AI query. Pass the current request's resolved Web access.
 * A null result means access denied. The caller must not retry with service-level privileges.
 */
export async function queryProcurementReductions(db: Pick<Pool, "query">, access: CurrentWebAccess | undefined,
  scope: ProcurementReductionScope): Promise<ProcurementReductionResponse | null> {
  if (!canReadProcurementReductions(access)) return null;
  const { category, round_id, region, date } = scope;
  const { rows: [{ groups, gaps }] } = await db.query<Pick<ProcurementReductionResponse, "groups" | "gaps">>(`
    WITH scoped AS MATERIALIZED (
      SELECT p.*,
        p.region = $3 AND p.service_fee <> 'unknown'
          AND CASE WHEN p.side = 'award' THEN p.round_id = $2 AND p.price_type = 'official_award'
                   ELSE p.price_type IN ('official_award', 'official_transaction') END AS eligible_basis
      FROM orth_catalog.procurement_reduction_price_v1 p
      WHERE p.category = $1 AND p.comparison_round_id = $2 AND p.comparison_region = $3 AND p.announced_on <= $4
    ), deduplicated AS (
      SELECT DISTINCT ON (side, round_id, price_type, subject_kind, subject_key, pricing_basis, currency, unit, service_fee)
        *, jsonb_build_object('round_id', round_id, 'region', region, 'subject_kind', subject_kind,
          'subject_key', subject_key, 'pricing_basis', pricing_basis, 'currency', currency, 'unit', unit,
          'service_fee', service_fee, 'price_type', price_type, 'announced_on', announced_on,
          'amount', trim_scale(amount)::text, 'publication', publication, 'source', source, 'pricing_rule', pricing_rule,
          'decision', decision, 'execution_source', execution_source) AS price,
        min(amount) OVER logical_price IS DISTINCT FROM max(amount) OVER logical_price AS conflicting
      FROM scoped
      WHERE eligible_basis AND (amount > 0 OR (side = 'award' AND amount = 0))
      WINDOW logical_price AS (PARTITION BY side, round_id, price_type, subject_kind, subject_key, pricing_basis, currency, unit, service_fee)
      ORDER BY side, round_id, price_type, subject_kind, subject_key, pricing_basis, currency, unit, service_fee,
        announced_on, id
    ), matched AS (
      SELECT a.subject_kind, a.pricing_basis, a.currency, a.unit, a.service_fee, a.subject_key,
        b.round_id AS baseline_round_id, b.price_type AS baseline_price_type,
        a.subject, a.match_basis, b.price AS baseline, a.price AS award,
        (100 * (b.amount - a.amount)) / b.amount AS reduction,
        a.conflicting OR b.conflicting AS conflicting
      FROM deduplicated a
      JOIN deduplicated b USING (subject_kind, subject_key, pricing_basis, currency, unit, service_fee)
      WHERE a.side = 'award' AND b.side = 'baseline' AND b.announced_on < a.announced_on
        AND (b.price_type <> 'official_award' OR b.round_id <> a.round_id)
        AND (a.source->>'sha256', a.source->>'location') <> (b.source->>'sha256', b.source->>'location')
    ), ranked AS (
      SELECT *, count(*) OVER group_key AS n,
        row_number() OVER (group_key ORDER BY reduction, subject_key COLLATE "C") AS rank
      FROM matched
      WHERE NOT conflicting
      WINDOW group_key AS (PARTITION BY baseline_round_id, baseline_price_type, subject_kind, pricing_basis, currency, unit, service_fee)
    ), summaries AS (
      SELECT baseline_round_id, baseline_price_type, subject_kind, pricing_basis, currency, unit, service_fee,
        n AS sample_count,
        CASE WHEN n >= 5 THEN jsonb_build_object(
          'median_pct', round(avg(reduction) FILTER (WHERE rank BETWEEN (n + 1) / 2 AND (n + 2) / 2), 4)::text,
          'min_pct', round(min(reduction), 4)::text, 'max_pct', round(max(reduction), 4)::text) END AS statistics,
        jsonb_agg(jsonb_build_object('subject', subject, 'match_basis', match_basis, 'baseline', baseline,
          'award', award, 'reduction_pct', round(reduction, 4)::text) ORDER BY rank) AS pairs
      FROM ranked
      GROUP BY baseline_round_id, baseline_price_type, subject_kind, pricing_basis, currency, unit, service_fee, n
    )
    SELECT (SELECT coalesce(jsonb_agg(s ORDER BY baseline_round_id, baseline_price_type, subject_kind, pricing_basis,
        currency, unit, service_fee), '[]') FROM summaries s) AS groups,
      ARRAY(
        SELECT reason FROM (VALUES
          ('award_evidence_missing', NOT EXISTS (SELECT FROM scoped WHERE side = 'award' AND price_type = 'official_award' AND region = $3
            AND round_id = $2)),
          ('baseline_evidence_missing', NOT EXISTS (SELECT FROM scoped WHERE side = 'baseline' AND region = $3
            AND price_type IN ('official_award', 'official_transaction'))),
          ('non_comparable_price_type', EXISTS (SELECT FROM scoped WHERE price_type NOT IN ('official_award', 'official_transaction')
            OR (side = 'award' AND price_type <> 'official_award'))),
          ('incompatible_basis', EXISTS (SELECT FROM scoped WHERE price_type IN ('official_award', 'official_transaction')
            AND NOT eligible_basis) OR EXISTS (
            SELECT FROM deduplicated p WHERE NOT EXISTS (
              SELECT FROM matched m
              WHERE (m.subject_kind, m.subject_key, m.pricing_basis, m.currency, m.unit, m.service_fee) =
                (p.subject_kind, p.subject_key, p.pricing_basis, p.currency, p.unit, p.service_fee)
                AND (p.side = 'award' OR (m.baseline_round_id, m.baseline_price_type) = (p.round_id, p.price_type))
            )
          )),
          ('invalid_amount', EXISTS (SELECT FROM scoped WHERE eligible_basis AND
            (amount IS NULL OR amount < 0 OR (side = 'baseline' AND amount = 0)))),
          ('conflicting_prices', EXISTS (SELECT FROM matched WHERE conflicting))
        ) reasons(reason, present) WHERE present
      ) AS gaps
  `, [category, round_id, region, date]);
  return {
    contract_version: 1, ...scope, formula: "(baseline - award) / baseline * 100",
    gaps, groups
  };
}
