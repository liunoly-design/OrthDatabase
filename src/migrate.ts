import { officialClassificationBindings } from "./application/catalog-web-authority.ts";
import { readFile } from "node:fs/promises";
import { connect } from "./database.ts";

const feedbackMigration = "022-customer-feedback.sql";
const renamedMigrations = [
  ["021-customer-feedback.sql", feedbackMigration],
  ["009-collection-monitor.sql", "023-collection-monitor.sql"],
  ["010-survey-ledger.sql", "024-survey-ledger.sql"],
  ["011-monitor-reconciliation.sql", "025-monitor-reconciliation.sql"],
  ["012-survey-notices.sql", "026-survey-notices.sql"],
  ["021-udi-source-sample.sql", "052-udi-source-sample.sql"],
  ["022-udi-source-production.sql", "053-udi-source-production.sql"],
  ["023-udi-source-association.sql", "054-udi-source-association.sql"],
  ["051-udi-source-sample.sql", "052-udi-source-sample.sql"],
  ["052-udi-source-production.sql", "053-udi-source-production.sql"],
  ["053-udi-source-association.sql", "054-udi-source-association.sql"],
  ["054-udi-effective-source.sql", "055-udi-effective-source.sql"]
];
const pool = connect("DATABASE_URL");
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL search_path = pg_catalog, pg_temp");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('orthdatabase.migrate', 0))");
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS orth_migrations;
    CREATE TABLE IF NOT EXISTS orth_migrations.applied (filename text PRIMARY KEY)
  `);
  // The renamed files carry identical SQL. Match the full names to keep both branches' migration histories.
  for (const [previous, current] of renamedMigrations) {
    await client.query(`
      INSERT INTO orth_migrations.applied (filename)
      SELECT $2 FROM orth_migrations.applied WHERE filename = $1
      ON CONFLICT DO NOTHING
    `, [previous, current]);
    await client.query("DELETE FROM orth_migrations.applied WHERE filename = $1", [previous]);
  }
  const { rows } = await client.query<{ filename: string }>("SELECT filename FROM orth_migrations.applied");
  const applied = new Set(rows.map(({ filename }) => filename));
  for (const filename of ["001-price-publication.sql", "002-publication-permissions.sql",
    "003-collection-operations.sql", "004-governance-publication.sql", "004-price-search.sql",
    "005-published-group-on-publication.sql", "006-specification-trace.sql", "007-procurement-events.sql",
    "008-catalog-governance.sql", "009-catalog-web-identity.sql", "010-catalog-web-registrant.sql",
    "011-catalog-web-identity-published-layout.sql", "012-nhsa-intake.sql", "013-udi-intake.sql", "014-code-association.sql",
    "015-catalog-field-governance.sql", "016-catalog-price-scope.sql", "017-product-materials.sql",
    "018-policy-library.sql", "019-policy-analysis.sql", "020-mixed-replay.sql", "021-web-account.sql",
    feedbackMigration, "023-collection-monitor.sql", "024-survey-ledger.sql",
    "025-monitor-reconciliation.sql", "026-survey-notices.sql", "027-price-search-indexes.sql", "028-joint-history.sql", "029-system-award-supplements.sql", "030-public-price-version-evidence.sql", "031-spine-history.sql", "032-trauma-history.sql", "033-trauma-prices.sql", "034-sports-history.sql", "035-sports-prices.sql", "036-sports-search.sql", "037-sports-first-round-stages.sql", "038-sports-jiangsu-period.sql", "039-sports-supply-versions.sql", "040-web-email-account.sql", "041-official-price-correction-lineage.sql", "042-web-access-groups.sql", "043-web-guest-archives.sql",
    "044-policy-effect.sql",
    "045-procurement-execution-evidence.sql",
    "046-nhsa-monthly-preflight.sql",
    "047-stream-intake.sql",
    "048-udi-nhsa27-stream.sql",
    "050-provincial-prices.sql",
    "051-procurement-reduction.sql",
    "052-udi-source-sample.sql",
    "053-udi-source-production.sql",
    "054-udi-source-association.sql",
    "055-udi-effective-source.sql",
    "056-mini-wechat-account.sql"]) {
    if (applied.has(filename)) continue;
    const sql = await readFile(new URL(`../db/${filename}`, import.meta.url), "utf8");
    await client.query(sql);
    if (filename === "015-catalog-field-governance.sql") {
      await client.query(`INSERT INTO orth_catalog.catalog_field_registry
        (namespace, value, model, specification, registration, company, code, version, classification)
        SELECT namespace, value, model, specification, registration, company, code, classification->>'version', classification
        FROM jsonb_to_recordset($1) AS r(namespace text, value text, model text, specification text,
          registration text, company text, code text, classification jsonb)`, [JSON.stringify(officialClassificationBindings)]);
    }
    await client.query("INSERT INTO orth_migrations.applied (filename) VALUES ($1)", [filename]);
  }
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await pool.end();
}
