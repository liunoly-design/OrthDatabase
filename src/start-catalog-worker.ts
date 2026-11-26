import type { PoolClient } from "pg";
import { saveAttachment } from "./attachments.ts";
import { awardSheet, nationalSource, supplyScope, supplySource, verifiedCatalogSources } from "./catalog-sources.ts";
import { catalogParserVersion, prepareCatalogReplay, type CatalogCandidate, type CatalogSourceRow } from "./catalog-workbook.ts";
import { attachmentRoot, connect } from "./database.ts";
import { addCandidate } from "./price-store.ts";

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

async function replayCatalog(workbookPath: string) {
  const { awards, awardTable, workbook, officialTrace } = await verifiedCatalogSources(workbookPath);
  const archive = attachmentRoot();
  await Promise.all([
    saveAttachment(archive, supplySource.sha256, workbook, "xlsx"),
    saveAttachment(archive, nationalSource.sha256, awardTable, "html")
  ]);

  const pool = connect("ORTH_WORKER_DATABASE_URL");
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(`
        INSERT INTO orth_governance.catalog_replay (replay_id, parser_version, scope, supply_source, award_source)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (replay_id) DO NOTHING
      `, [supplySource.sha256, catalogParserVersion, supplyScope, supplySource, { ...nationalSource, sheet_name: awardSheet }]);
      if (!inserted.rowCount) {
        await client.query("COMMIT");
        return { replay_id: supplySource.sha256, replayed: true };
      }

      const replay = prepareCatalogReplay(workbook, awards, officialTrace);
      for (const award of awards) await addCandidate(client, award);
      const batchSize = 500;
      for (let offset = 0; offset < Math.max(replay.rows.length, replay.candidates.length); offset += batchSize) {
        await saveBatch(client, replay.rows.slice(offset, offset + batchSize), replay.candidates.slice(offset, offset + batchSize));
      }
      let rows: CatalogSourceRow[] = [];
      let candidates: CatalogCandidate[] = [];
      for (const { result, candidate } of replay.specifications) {
        rows.push(result);
        if (candidate) candidates.push(candidate);
        if (rows.length === batchSize) {
          await saveBatch(client, rows, candidates);
          rows = [];
          candidates = [];
        }
      }
      await saveBatch(client, rows, candidates);
      await client.query("COMMIT");
      return { replay_id: supplySource.sha256, replayed: false };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

const workbookPath = process.argv[2];
if (!workbookPath) throw new Error("用法：node src/start-catalog-worker.ts <supply-complete.xlsx>");
console.log(JSON.stringify(await replayCatalog(workbookPath)));
