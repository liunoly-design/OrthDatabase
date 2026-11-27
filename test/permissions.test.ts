import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { extractCandidate, parseImportManifest } from "../src/price-import.ts";
import { testDatabase } from "./postgres.ts";

const insufficientPrivilege = { code: "42501" };

test("PostgreSQL 应用、治理、Worker 和发布登录分别遵循治理区、发布区和应用账号区权限", async (t) => {
  const database = await testDatabase(t);
  await database.migrate();
  const { pool: application } = await database.login("orth_application");
  const { pool: governance } = await database.login("orth_governance");
  const { pool: worker } = await database.login("orth_worker");
  const { pool: publisher } = await database.login("orth_publisher");

  assert.equal((await application.query("SELECT price_id FROM orth_catalog.price_v1")).rowCount, 0);
  await assert.rejects(application.query("SELECT price_id FROM orth_catalog.price_evidence_v1"), insufficientPrivilege);
  assert.equal((await governance.query("SELECT price_id FROM orth_catalog.price_evidence_v1")).rowCount, 0);
  await assert.rejects(application.query("SELECT published_by FROM orth_catalog.publication_revision"), insufficientPrivilege);
  await assert.rejects(application.query("DELETE FROM orth_catalog.publication_revision"), insufficientPrivilege);
  assert.equal((await application.query("SELECT price_id FROM orth_catalog.price_search_v1")).rowCount, 0);
  assert.deepEqual((await application.query(
    "SELECT has_column_privilege('orth_catalog.price_search_v1', 'published_group', 'UPDATE') AS can_update"
  )).rows, [{ can_update: false }]);
  await assert.rejects(application.query("SELECT price_id FROM orth_governance.import_candidate"), insufficientPrivilege);
  await assert.rejects(application.query("UPDATE orth_governance.import_candidate SET reviewed_at = now()"), insufficientPrivilege);
  await assert.rejects(application.query("SELECT published_by FROM orth_catalog.price_record"), insufficientPrivilege);
  await assert.rejects(application.query("INSERT INTO orth_catalog.price_record (price_id) VALUES ('test')"), insufficientPrivilege);
  await assert.rejects(application.query("UPDATE orth_catalog.price_record SET amount = 1"), insufficientPrivilege);
  await assert.rejects(application.query("DELETE FROM orth_catalog.price_record"), insufficientPrivilege);
  await assert.rejects(application.query("UPDATE orth_catalog.price_v1 SET region = '其他地区'"), insufficientPrivilege);
  await assert.rejects(application.query("SELECT orth_catalog.publish_price('test', 'test')"), insufficientPrivilege);

  const { rows: [account] } = await application.query("INSERT INTO orth_app.account DEFAULT VALUES RETURNING account_id");
  assert.equal((await application.query("SELECT account_id FROM orth_app.account")).rows[0].account_id, account.account_id);
  assert.equal((await application.query("DELETE FROM orth_app.account WHERE account_id = $1", [account.account_id])).rowCount, 1);

  assert.equal((await governance.query("SELECT price_id FROM orth_governance.import_candidate")).rowCount, 0);
  await assert.rejects(governance.query("UPDATE orth_governance.import_candidate SET price_id = 'test'"), insufficientPrivilege);
  await assert.rejects(governance.query("SELECT account_id FROM orth_app.account"), insufficientPrivilege);
  await assert.rejects(governance.query("INSERT INTO orth_app.account DEFAULT VALUES"), insufficientPrivilege);
  await assert.rejects(governance.query("SELECT orth_catalog.publish_price('test', 'test')"), insufficientPrivilege);
  await assert.rejects(governance.query("INSERT INTO orth_catalog.price_record (price_id) VALUES ('test')"), insufficientPrivilege);

  assert.equal((await governance.query("SELECT task_id FROM orth_governance.collection_task")).rowCount, 0);
  assert.equal((await worker.query("SELECT task_id FROM orth_governance.collection_task")).rowCount, 0);
  await assert.rejects(application.query("SELECT task_id FROM orth_governance.collection_task"), insufficientPrivilege);
  await assert.rejects(application.query("SELECT publisher FROM orth_governance.collection_source"), insufficientPrivilege);
  await assert.rejects(worker.query("UPDATE orth_governance.import_candidate SET reviewed_at = now()"), insufficientPrivilege);
  await assert.rejects(worker.query("SELECT price_id FROM orth_catalog.price_evidence_v1"), insufficientPrivilege);
  await assert.rejects(worker.query("SELECT orth_catalog.publish_price('test', 'test')"), insufficientPrivilege);
  await assert.rejects(worker.query("SELECT account_id FROM orth_app.account"), insufficientPrivilege);

  assert.deepEqual((await publisher.query("SELECT orth_catalog.publish_price('test', 'test')")).rows, [{ publish_price: false }]);
  await assert.rejects(publisher.query("SELECT price_id FROM orth_governance.import_candidate"), insufficientPrivilege);
  await assert.rejects(publisher.query("INSERT INTO orth_catalog.price_record (price_id) VALUES ('test')"), insufficientPrivilege);
  await assert.rejects(publisher.query("SELECT account_id FROM orth_app.account"), insufficientPrivilege);
});

test("升级 #2 已发布数据后，应用角色仍以原 price_id 读取完整快照", async (t) => {
  const { owner, migrate, login } = await testDatabase(t);
  await owner.query(await readFile("db/001-price-publication.sql", "utf8"));
  const application = await login();
  await owner.query(`GRANT UPDATE (amount), DELETE ON public.price_record TO ${application.name}`);
  const expected = JSON.parse(await readFile("samples/hunan-joint-results.published.json", "utf8"));
  const manifest = JSON.parse(await readFile("samples/hunan-joint-results.json", "utf8"));
  const workbook = await readFile("samples/hunan-joint-results.xls");
  const candidateAt = (row_number: number) => extractCandidate(parseImportManifest({ ...manifest, row_number }), workbook);
  const missingRows = { ...candidateAt(6), original_rows: [] };
  const mismatchedSource = candidateAt(17);
  const { price_id } = expected;
  const publishedAt = "2026-11-26T10:00:00.000Z";
  for (const candidate of [candidateAt(5), missingRows, mismatchedSource]) {
    const { price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows } = candidate;
    await owner.query(`
      INSERT INTO public.import_candidate
        (price_id, amount, product_system, applicant, region, effective_from, service_fee_basis,
         source, original_rows, reviewed_at, reviewed_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'legacy-reviewer')
    `, [price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
      JSON.stringify(original_rows), publishedAt]);
    const publishedSource = candidate === mismatchedSource ? missingRows.source : source;
    await owner.query(`
      INSERT INTO public.price_record
        (price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
         published_at, published_by)
      SELECT price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, $2,
             reviewed_at, reviewed_by
      FROM public.import_candidate WHERE price_id = $1
    `, [price_id, publishedSource]);
  }

  await Promise.all([migrate(), migrate()]);
  assert.deepEqual((await owner.query(
    "SELECT filename FROM orth_migrations.applied WHERE filename LIKE '004-%' ORDER BY filename"
  )).rows, [{ filename: "004-governance-publication.sql" }, { filename: "004-price-search.sql" }]);
  await owner.query(`GRANT orth_application TO ${application.name}`);
  const { rows } = await application.pool.query("SELECT * FROM orth_catalog.price_v1 WHERE price_id = $1", [price_id]);
  assert.deepEqual(rows, [{ ...expected, published_at: publishedAt }]);
  const groups = (await application.pool.query<{ price_id: string; published_group: string | null }>(
    "SELECT price_id, published_group FROM orth_catalog.price_search_v1"
  )).rows;
  assert.deepEqual(new Map(groups.map((row) => [row.price_id, row.published_group])),
    new Map([[price_id, "A"], [missingRows.price_id, null], [mismatchedSource.price_id, null]]));
  await assert.rejects(application.pool.query("UPDATE orth_catalog.price_record SET amount = 1"), insufficientPrivilege);
  await assert.rejects(application.pool.query("DELETE FROM orth_catalog.price_record"), insufficientPrivilege);
});
