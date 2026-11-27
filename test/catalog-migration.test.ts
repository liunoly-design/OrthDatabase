import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { httpBase } from "./catalog-integration.ts";
import { checkMiniPricePage } from "./mini-preview.ts";
import { testDatabase } from "./postgres.ts";
import { checkWebPricePage } from "./web-price-preview.ts";

const run = promisify(execFile);
const catalogMigration = "008-catalog-governance.sql";
const webIdentityMigration = "009-catalog-web-identity.sql";
const archiveMigrations = ["010-catalog-web-registrant.sql", "011-catalog-web-identity-published-layout.sql"];

test("从已发布湖南原价的 007 库升级，重复执行目录迁移各登记一次且旧详情和分享可用", async (t) => {
  const db = await testDatabase(t);
  const files = await readdir("db");
  const prior = files.filter(filename => /^00[1-7]-.*\.sql$/.test(filename)).sort();
  assert.equal(prior.length, 8);

  await db.owner.query(`
    CREATE SCHEMA orth_migrations;
    CREATE TABLE orth_migrations.applied (filename text PRIMARY KEY)
  `);
  // Recreate the migration ledger and actual schema as stored by the 007 runner.
  for (const filename of prior) {
    await db.owner.query(await readFile("db/" + filename, "utf8"));
    await db.owner.query("INSERT INTO orth_migrations.applied VALUES ($1)", [filename]);
  }
  const [governance, publisher, application] = await Promise.all([
    db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const dataDir = await mkdtemp(join(tmpdir(), "orth-008-upgrade-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const { stdout } = await run(process.execPath, [
    "src/import-price.ts", "samples/hunan-joint-results.json", "samples/hunan-joint-results.xls"
  ], { env: { ...process.env, ORTH_GOVERNANCE_DATABASE_URL: governance.url, ORTH_DATA_DIR: dataDir } });
  const { price_id } = JSON.parse(stdout);
  const operator = { user: "migration-test", password: "test-password" };
  const governanceBase = await httpBase(t, createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir, operator
  }));
  const headers = {
    authorization: "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64"),
    "content-type": "application/json"
  };
  for (const action of ["review", "publish"]) {
    const response = await fetch(governanceBase + governanceApiPath + "/candidates/" + price_id + "/" + action,
      { method: "POST", body: "{}", headers });
    assert.equal(response.status, 204);
  }

  const app = await httpBase(t, createApplicationApp(application.pool));
  const priceUrl = app + "/api/v1/prices/" + price_id;
  const beforeResponse = await fetch(priceUrl);
  assert.equal(beforeResponse.status, 200);
  const before = await beforeResponse.json();
  assert.equal(before.source.price_cell, "G5");
  await Promise.all([db.migrate(), db.migrate()]);
  await db.migrate();
  assert.deepEqual((await db.owner.query("SELECT filename FROM orth_migrations.applied ORDER BY filename"))
    .rows.map(({ filename }) => filename), [...prior, catalogMigration, webIdentityMigration, ...archiveMigrations, "012-nhsa-intake.sql",
      "013-udi-intake.sql", "014-code-association.sql", "015-catalog-field-governance.sql"]);
  // Earlier catalog pilot databases used the SQL file directly before migration registration.
  const sql = await readFile("db/" + catalogMigration, "utf8");
  await db.owner.query(sql);
  await db.owner.query("DELETE FROM orth_migrations.applied WHERE filename = $1", [catalogMigration]);
  await db.migrate();
  assert.equal((await db.owner.query("SELECT 1 FROM orth_migrations.applied WHERE filename = $1", [catalogMigration])).rowCount, 1);
  assert.equal((await db.owner.query("SELECT 1 FROM orth_migrations.applied WHERE filename = $1", [webIdentityMigration])).rowCount, 1);
  const after = await (await fetch(priceUrl)).json();
  assert.deepEqual(after, before);
  const reverse = await (await fetch(app + "/api/v1/catalog/prices/" + price_id + "/systems")).json();
  assert.deepEqual(reverse, { contract_version: 1, items: [], next_cursor: null });
  await checkWebPricePage(app, before);
  await checkMiniPricePage(app, price_id);
});
