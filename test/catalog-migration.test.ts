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

test("从已发布湖南原价的 007 库升级，后续迁移只登记一次且旧详情和分享可用", async (t) => {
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
    .rows.map(({ filename }) => filename),
    [...prior, catalogMigration, "009-collection-monitor.sql", "010-survey-ledger.sql",
      "011-monitor-reconciliation.sql", "012-survey-notices.sql"]);
  // Earlier catalog pilot databases used the SQL file directly before migration registration.
  const sql = await readFile("db/" + catalogMigration, "utf8");
  await db.owner.query(sql);
  await db.owner.query("DELETE FROM orth_migrations.applied WHERE filename = $1", [catalogMigration]);
  await db.migrate();
  assert.equal((await db.owner.query("SELECT 1 FROM orth_migrations.applied WHERE filename = $1", [catalogMigration])).rowCount, 1);
  const after = await (await fetch(priceUrl)).json();
  assert.deepEqual(after, before);
  const reverse = await (await fetch(app + "/api/v1/catalog/prices/" + price_id + "/systems")).json();
  assert.deepEqual(reverse, { contract_version: 1, items: [], next_cursor: null });
  await checkWebPricePage(app, before);
  await checkMiniPricePage(app, price_id);
});

test("010 的单行巡查候选升级后保留原编码，并能接回整附件对账", async (t) => {
  const db = await testDatabase(t);
  await db.owner.query(`
    CREATE SCHEMA orth_migrations;
    CREATE TABLE orth_migrations.applied (filename text PRIMARY KEY)
  `);
  for (const filename of (await readdir("db")).sort().filter(name => /^0(?:0[1-9]|10)-.*\.sql$/.test(name))) {
    await db.owner.query(await readFile("db/" + filename, "utf8"));
    await db.owner.query("INSERT INTO orth_migrations.applied VALUES ($1)", [filename]);
  }
  const [governance, publisher, worker] = await Promise.all([
    db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_worker")
  ]);
  const dataDir = await mkdtemp(join(tmpdir(), "orth-011-upgrade-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const { monitoredSource } = await import("../src/monitor-source.ts");
  const { sha256 } = await import("../src/attachments.ts");
  const { runMonitor } = await import("../src/collection-monitor.ts");
  const xls = await readFile("samples/hunan-joint-results.xls");
  const notice = Buffer.from(`<title>隔离回放</title><a href="${monitoredSource.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a>`);
  const { stdout } = await run(process.execPath, [
    "src/start-worker.ts", "samples/hunan-joint-results.json", "samples/hunan-joint-results.xls"
  ], { env: { ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir } });
  const { price_id } = JSON.parse(stdout);
  const { rows: [{ version_id }] } = await db.owner.query(`
    INSERT INTO orth_governance.monitor_version
      (source_id, notice_sha256, attachment_url, attachment_sha256, parse_status, parser_version, skill_version, candidate_id, proposal)
    VALUES ($1, $2, $3, $4, 'valid', 'joint-results-xls/1', 'orth-price-governance/2', $5, '{"operation":"initial"}')
    RETURNING version_id
  `, [monitoredSource.source_id, sha256(notice), monitoredSource.attachment_url, sha256(xls), price_id]);
  await db.migrate();
  const operator = { user: "migration-test", password: "test-password" };
  const base = await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, dataDir, operator }));
  const path = base + governanceApiPath + "/monitor/versions/" + version_id;
  const headers = { authorization: "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64") };
  const existing = await fetch(path + "/propose", { method: "POST",
    headers: { ...headers, "content-type": "application/json" }, body: '{"operation":"initial"}' });
  assert.deepEqual(await existing.json(), { candidate_id: price_id, price_id });
  assert.equal((await fetch(path + "/reconciliation", { headers })).status, 409);

  const replay = await runMonitor({ pool: worker.pool, dataDir, due: true,
    readDocument: async url => url === monitoredSource.notice_url ? notice : xls });
  assert.equal(replay?.version_id, version_id);
  const response = await fetch(path + "/reconciliation", { headers });
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.counts.source_rows, 188);
  assert.deepEqual(report.sheets[0].rows[0].proposal, {
    sheet_name: "Sheet1", row_number: 5, candidate_id: price_id, candidate_status: "待复核"
  });
});
