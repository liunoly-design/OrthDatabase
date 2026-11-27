import type { Pool } from "pg";
import type { PriceOriginHistory } from "../contracts/price-v1.d.ts";
import type { ComponentPrice, SpecificationPrice } from "../contracts/specification-v1.d.ts";
import { getCandidate } from "./price-store.ts";

type OriginDocument = { title: string; path: string };

export async function publishedPriceOrigin(pool: Pool, priceId: string) {
  const { rows: [published] } = await pool.query<{ history: PriceOriginHistory; candidate_ids: string[] }>(`
    SELECT to_jsonb(history) AS history, ARRAY(
      SELECT candidate_id FROM orth_catalog.publication_revision WHERE price_id = $1 ORDER BY record_version DESC
    ) AS candidate_ids
    FROM orth_catalog.price_evidence_v1 AS history WHERE price_id = $1
  `, [priceId]);
  if (published) {
    const candidates = await Promise.all(published.candidate_ids.map(id => getCandidate(pool, id)));
    const documents: OriginDocument[] = candidates.flatMap(candidate => candidate ? [{
      title: candidate.source.attachment_title, path: "/candidates/" + candidate.price_id + "/attachment"
    }] : []);
    return { price_id: priceId, history: published.history, candidates, original_rows: [], documents };
  }

  const { rows: [trace] } = await pool.query<{ snapshot: ComponentPrice | SpecificationPrice }>(`
    SELECT snapshot FROM orth_catalog.component_price_v1 WHERE price_id = $1
    UNION ALL SELECT snapshot FROM orth_catalog.specification_price_v1 WHERE price_id = $1
  `, [priceId]);
  if (!trace) return null;
  const { rows: original_rows } = await pool.query<{
    replay_id: string; sheet_name: string; row_number: number; original_cells: Record<string, unknown>;
  }>(`
    SELECT row.replay_id, row.sheet_name, row.row_number, row.original_cells
    FROM jsonb_to_recordset($1) AS reference(sha256 text, sheet_name text, row_number integer)
    JOIN orth_governance.catalog_replay_row AS row
      ON (row.replay_id, row.sheet_name, row.row_number) = (reference.sha256, reference.sheet_name, reference.row_number)
    ORDER BY row.replay_id, row.sheet_name, row.row_number
  `, [JSON.stringify(trace.snapshot.evidence)]);
  const documents: OriginDocument[] = [...new Set(original_rows.map(row => row.replay_id))].map(replayId => ({
    title: "供应清单原件", path: "/catalog-replays/" + replayId + "/sources/supply"
  }));
  return { price_id: priceId, trace: trace.snapshot, original_rows, documents };
}
