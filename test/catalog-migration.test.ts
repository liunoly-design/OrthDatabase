import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { httpBase } from "./catalog-integration.ts";
import { checkMiniPricePage } from "./mini-preview.ts";
import { testDatabase } from "./postgres.ts";
import { extractCandidate, parseImportManifest } from "../src/price-import.ts";
import { saveAttachment } from "../src/attachments.ts";
import { checkWebPricePage } from "./web-price-preview.ts";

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
  const { rows: [existingAccount] } = await application.pool.query(
    "INSERT INTO orth_app.account DEFAULT VALUES RETURNING account_id,created_at");
  const dataDir = await mkdtemp(join(tmpdir(), "orth-008-upgrade-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const workbook = await readFile("samples/hunan-joint-results.xls");
  const candidate = extractCandidate(parseImportManifest(JSON.parse(await readFile("samples/hunan-joint-results.json", "utf8"))), workbook);
  const { price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows } = candidate;
  await saveAttachment(dataDir, source.sha256, workbook);
  await governance.pool.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
  `, [price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, JSON.stringify(original_rows)]);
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
  assert.equal(before.amount, "5896.00");
  assert.equal("price_cell" in before.source, false);
  await Promise.all([db.migrate(), db.migrate()]);
  // Simulate the ledger created by the independently validated UDI branch.
  for (const [current, previous] of [
    ["052-udi-source-sample.sql", "051-udi-source-sample.sql"],
    ["053-udi-source-production.sql", "052-udi-source-production.sql"],
    ["054-udi-source-association.sql", "053-udi-source-association.sql"],
    ["055-udi-effective-source.sql", "054-udi-effective-source.sql"]
  ]) {
    const result = await db.owner.query("UPDATE orth_migrations.applied SET filename = $2 WHERE filename = $1",
      [current, previous]);
    assert.equal(result.rowCount, 1);
  }
  await db.migrate();
  assert.deepEqual((await db.owner.query("SELECT filename FROM orth_migrations.applied ORDER BY filename"))
    .rows.map(({ filename }) => filename), [...prior, catalogMigration, webIdentityMigration, ...archiveMigrations, "012-nhsa-intake.sql",
      "013-udi-intake.sql", "014-code-association.sql", "015-catalog-field-governance.sql", "016-catalog-price-scope.sql",
      "017-product-materials.sql", "018-policy-library.sql", "019-policy-analysis.sql", "020-mixed-replay.sql", "021-web-account.sql", "022-customer-feedback.sql",
      "023-collection-monitor.sql", "024-survey-ledger.sql", "025-monitor-reconciliation.sql", "026-survey-notices.sql",
      "027-price-search-indexes.sql", "028-joint-history.sql", "029-system-award-supplements.sql", "030-public-price-version-evidence.sql", "031-spine-history.sql",
      "032-trauma-history.sql", "033-trauma-prices.sql", "034-sports-history.sql", "035-sports-prices.sql", "036-sports-search.sql", "037-sports-first-round-stages.sql", "038-sports-jiangsu-period.sql", "039-sports-supply-versions.sql", "040-web-email-account.sql", "041-official-price-correction-lineage.sql", "042-web-access-groups.sql", "043-web-guest-archives.sql",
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
      "056-mini-wechat-account.sql"]);
  assert.deepEqual((await application.pool.query(
    "SELECT account_id,created_at,display_name FROM orth_app.account")).rows,
  [{ ...existingAccount, display_name: "应用用户" }]);
  // Earlier catalog pilot databases used the SQL file directly before migration registration.
  const sql = await readFile("db/" + catalogMigration, "utf8");
  await db.owner.query(sql);
  await db.owner.query("DELETE FROM orth_migrations.applied WHERE filename = $1", [catalogMigration]);
  await db.migrate();
  assert.equal((await db.owner.query("SELECT 1 FROM orth_migrations.applied WHERE filename = $1", [catalogMigration])).rowCount, 1);
  assert.equal((await db.owner.query("SELECT 1 FROM orth_migrations.applied WHERE filename = $1", [webIdentityMigration])).rowCount, 1);
  const policies = await fetch(app + "/api/v1/policies");
  assert.equal(policies.status, 200);
  assert.deepEqual((await policies.json()).items, []);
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
  const prior = (await readdir("db")).sort().filter(filename => /^00[1-8]-.*\.sql$/.test(filename));
  for (const [filename, ledgerName] of [...prior.map(file => [file, file]),
      ["023-collection-monitor.sql", "009-collection-monitor.sql"],
      ["024-survey-ledger.sql", "010-survey-ledger.sql"]]) {
    await db.owner.query(await readFile("db/" + filename, "utf8"));
    await db.owner.query("INSERT INTO orth_migrations.applied VALUES ($1)", [ledgerName]);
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
  const candidate = extractCandidate(parseImportManifest(JSON.parse(await readFile("samples/hunan-joint-results.json", "utf8"))), xls);
  const { price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows } = candidate;
  await saveAttachment(dataDir, source.sha256, xls);
  await governance.pool.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
  `, [price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, JSON.stringify(original_rows)]);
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
