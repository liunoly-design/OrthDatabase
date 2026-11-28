import { officialClassificationBindings } from "./application/catalog-web-authority.ts";
import { readFile } from "node:fs/promises";
import { connect } from "./database.ts";

const feedbackMigration = "022-customer-feedback.sql";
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
  // The standalone #11 branch shipped these same SQL bytes under 021.
  await client.query("UPDATE orth_migrations.applied SET filename = $1 WHERE filename = $2",
    [feedbackMigration, "021-customer-feedback.sql"]);
  const { rows } = await client.query<{ filename: string }>("SELECT filename FROM orth_migrations.applied");
  const applied = new Set(rows.map(({ filename }) => filename));
  for (const filename of ["001-price-publication.sql", "002-publication-permissions.sql",
    "003-collection-operations.sql", "004-governance-publication.sql", "004-price-search.sql",
    "005-published-group-on-publication.sql", "006-specification-trace.sql", "007-procurement-events.sql",
    "008-catalog-governance.sql", "009-catalog-web-identity.sql", "010-catalog-web-registrant.sql",
    "011-catalog-web-identity-published-layout.sql", "012-nhsa-intake.sql", "013-udi-intake.sql", "014-code-association.sql",
    "015-catalog-field-governance.sql", "016-catalog-price-scope.sql", "017-product-materials.sql",
    "018-policy-library.sql", "019-policy-analysis.sql", "020-mixed-replay.sql", "021-web-account.sql",
    feedbackMigration]) {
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
