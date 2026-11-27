import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { read, utils } from "xlsx";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { httpBase } from "./catalog-integration.ts";
import { seedWebCatalog, sourceRows } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const key = "7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
const namespace = "gh-hd2024-1";
const auth = "Basic " + Buffer.from("operator:test-secret").toString("base64");
const registration = "国械注准20173130995";
const historical = "C03440210701011018840000653";
const current = "C03440110714145018840000011";

async function summaryFixture(owner: Awaited<ReturnType<typeof testDatabase>>["owner"], verified: boolean, version = "20261120", genericCode = "107419", trusted = verified) {
  const source = "https://code.nhsa.gov.cn/file/isolated-" + genericCode + (trusted ? "" : "-untrusted") + ".pdf";
  if (trusted) await owner.query(`INSERT INTO orth_catalog.catalog_field_pdf_source (version, notice_url, original_url, md5)
    VALUES ($1,'https://code.nhsa.gov.cn/search.html',$2,$3)`, [version, source, "a".repeat(32)]);
  const columns = ["summary_code", "category_1", "category_2", "category_3", "generic_category", "material",
    "characteristic", "generic_code", "generic_name", "insurance_company"];
  const raw = ["C0344011071414501884", "03-骨、软骨及软组织材料", "44-髋关节置换植入材料", "01-股骨柄",
    "107-人工关节类", "14-合金", "145-初次/骨水泥型/无涂层/一体式", genericCode, "股骨柄（初次/一体式）",
    "天津正天医疗器械有限公司"];
  const { rows: [batch] } = await owner.query<{ id: string }>(`
    INSERT INTO orth_governance.nhsa_batch (kind, version, title, publisher, notice_url, original_url, file_name,
      sha256, md5, expected_md5, mapping, status, confirmation_order, confirmed_at, confirmed_by, operator_name, columns)
    VALUES ('summary',$1,'隔离目录测试','测试管理员','https://code.nhsa.gov.cn/search.html',
      $6,'test.pdf',$2,$3,$4,'nhsa.public-classification/1',
      'confirmed',nextval('orth_governance.nhsa_confirmation_order'),now(),'test','test',$5)
    RETURNING id`, [version, (verified && trusted ? "a" : "b").repeat(59) + (verified ? "1" : "0") + genericCode.slice(-4), "a".repeat(32),
    (verified ? "a" : "b").repeat(32), JSON.stringify(columns.map(target => ({ target }))), source]);
  await owner.query(`INSERT INTO orth_governance.nhsa_record
    (batch_id, ordinal, code, category, name, company, status, issues, search_text, location, raw)
    VALUES ($1,1,$2,$3,$4,$5,$6,$7,$8,'{"page":991,"row":5}',$9)`,
    [batch.id, raw[0], raw[1], raw[8], raw[9], verified ? "classification" : "file_pending",
      JSON.stringify(verified ? [] : ["公告 MD5 与实收文件不一致，候选待核"]), raw.join(" "), JSON.stringify(raw)]);
  return batch.id;
}

test("运营发布规格和已核分类；客户读取治理值，原始与治理导出各保留口径", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  await seedWebCatalog(db.owner, [...sourceRows, {
    sheet_name: "规格型号表", row_number: 99456, kind: "product_spec", value: key,
    original_cells: { F: historical, H: "03-骨科材料", I: "44-初次髋关节", J: "02-一体式股骨柄", N: "125mm", O: "GB-6", Q: registration }
  }, {
    sheet_name: "规格型号表", row_number: 99458, kind: "product_spec", value: "7d1c918a-da96-11e9-953f-fa163e0a8baf",
    original_cells: { N: " 152mm （ 左侧 ）  " }
  }, {
    sheet_name: "规格型号表", row_number: 99461, kind: "product_spec", value: "7d1cc992-da96-11e9-953f-fa163e0a8baf",
    original_cells: { N: "=UNSAFE()" }
  }]);
  const { pool } = await db.login("orth_governance");
  const { pool: publisherPool } = await db.login("orth_publisher");
  const { pool: appRole } = await db.login("orth_application");
  const dataDir = await mkdtemp(join(tmpdir(), "orth-field-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const api = await httpBase(t, createGovernanceApi({ pool, publisherPool, dataDir,
    operator: { user: "operator", password: "test-secret" } }));
  const ops = await httpBase(t, createOperationsWeb(new URL(api + "/api/governance/v1/")));
  const app = await httpBase(t, createApplicationApp(appRole));
  const operator = (path: string, body?: object, authorized = true) => fetch(ops + "/ops/" + path, {
    headers: { ...(authorized ? { authorization: auth } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined
  });
  async function json(result: Promise<Response>, status = 200) {
    const response = await result;
    const body = await response.text();
    assert.equal(response.status, status, body);
    return JSON.parse(body);
  }
  const archive = () => json(fetch(app + "/api/v1/catalog/archive/product_spec/" + namespace + "/" + key));
  const search = (filters: Record<string, string>) =>
    json(fetch(app + "/api/v1/catalog/search?" + new URLSearchParams(filters)));
  assert.equal((await archive()).specification, "125mm");
  const id = (await archive()).object.system_id;
  const route = "options/data/specifications/" + id;
  assert.equal((await operator("options", undefined, false)).status, 401);
  assert.equal((await operator("master")).status, 200);
  assert.equal((await operator(route + "/original", undefined, false)).status, 401);
  assert.equal((await fetch(app + "/ops/options")).status, 404);
  for (const connection of [pool, appRole]) {
    await assert.rejects(connection.query("SELECT original_value FROM orth_catalog.catalog_field_release"), { code: "42501" });
  }
  const before = await json(operator(route));
  assert.equal(before.raw, "125mm");
  assert.equal(before.candidate, "125 mm");
  assert.equal(before.current, "125mm");
  assert.equal(before.rule.version, "specification-display/1");
  async function checkExport(kind: string, value: string) {
    const response = await operator(route + "/" + kind);
    assert.equal(response.status, 200);
    const book = read(await response.arrayBuffer());
    const rows = utils.sheet_to_json<Record<string, string>>(book.Sheets[book.SheetNames[0]]);
    assert.equal(rows[0]["规格"], value);
    assert.equal(rows[0]["系统唯一 ID"], id);
  }
  await checkExport("original", "125mm");
  await checkExport("governed", "125mm");
  const change = { revision: before.revision };
  assert.equal((await operator(route + "/publish", change, false)).status, 401);
  const [first, retry] = await Promise.all([json(operator(route + "/publish", change)), json(operator(route + "/publish", change))]);
  assert.deepEqual(first, retry);
  assert.equal((await archive()).specification, "125 mm");
  assert.equal((await search({ system_id: id })).items[0].specification, "GB-6 125 mm");
  assert.equal((await search({ insurance: historical, registration, specification: "125mm" })).items[0].system_id, id);
  assert.equal((await search({ insurance: current })).items[0].system_id, id);
  await checkExport("original", "125mm");
  await checkExport("governed", "125 mm");

  const classify = "master/data/matches/" + id;
  const pending = await summaryFixture(db.owner, false);
  const candidatePage = await json(operator("master/data/summaries?" + new URLSearchParams({
    batch: pending, q: "C0344011071414501884"
  })));
  assert.equal(candidatePage.items.length, 1);
  assert.equal(candidatePage.items[0].status, "pending");
  const checked = await json(operator(classify + "?source=" + pending + ".1"));
  assert.match(checked.selected.blockReason, /待核/);
  await json(operator(classify + "/publish", { revision: checked.revision, source: pending + ".1" }), 409);
  assert.equal((await archive()).insurance_classification, undefined);
  assert.equal((await search({ category: checked.selected.path, kind: "products" })).items.length, 0);
  const forged = await summaryFixture(db.owner, true, "20261120", "107419", false);
  const forgedMatch = await json(operator(classify + "?source=" + forged + ".1"));
  assert.match(forgedMatch.selected.blockReason, /待核/);
  await json(operator(classify + "/publish", { revision: forgedMatch.revision, source: forged + ".1" }), 409);
  const { rows: [forgedDirect] } = await publisherPool.query<{ published: boolean }>(`
    SELECT orth_catalog.publish_catalog_field($1,$2,'classification',
      (SELECT source_revision FROM orth_catalog.catalog_field_target_v1 WHERE id = $3),$4,'direct-test') AS published`,
    [namespace, key, id, forged + ".1"]);
  assert.equal(forgedDirect.published, false);
  const match = await json(operator(classify));
  assert.equal(match.published, null);
  assert.equal(match.registry.aggregate_code, "C0344011071414501884");
  await json(operator(classify + "/publish", { revision: match.revision, source: "registry" }));
  const released = await archive();
  assert.equal(released.insurance_classification.aggregate_code, "C0344011071414501884");
  assert.equal(released.insurance_classification.version, "20261120");
  const facet = await search({ category: released.insurance_classification.path, kind: "products" });
  assert.ok(facet.categories.includes(released.insurance_classification.path));
  assert.deepEqual(facet.items.map((row: { system_id: string }) => row.system_id), [id]);
  assert.equal(released.object.category, "02-一体式股骨柄");
  assert.equal((await search({ category: "02-一体式股骨柄", system_id: id })).items[0].system_id, id);
  assert.equal(released.authority_records.nhsa[0].specification, "125mm");
  assert.equal(released.object.alliance_price, null);
  assert.equal(released.object.latest_provincial_price, null);
  assert.equal(released.object.highest_provincial_price, null);

  const verified = await summaryFixture(db.owner, true);
  const newer = await summaryFixture(db.owner, true, "20261127");
  const stale = await json(operator(classify + "?source=" + newer + ".1"));
  assert.match(stale.selected.blockReason, /同版本/);
  const valid = await json(operator(classify + "?source=" + verified + ".1"));
  assert.equal(valid.selected.blockReason, null);
  const changeSource = { revision: valid.revision, source: verified + ".1" };
  await json(operator(classify + "/publish", { ...changeSource, revision: "f".repeat(64) }), 409);
  await db.owner.query(`
    CREATE FUNCTION orth_catalog.test_block_field() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'test simulated write failure'; END $$;
    CREATE TRIGGER test_block_field BEFORE INSERT ON orth_catalog.catalog_field_release
      FOR EACH ROW EXECUTE FUNCTION orth_catalog.test_block_field()
  `);
  const failed = await json(operator(classify + "/publish", changeSource), 500);
  assert.match(failed.error, /已保留上一版/);
  assert.deepEqual(await archive(), released);
  await db.owner.query("DROP TRIGGER test_block_field ON orth_catalog.catalog_field_release");
  const enriched = await json(operator(classify + "/publish", changeSource));
  assert.deepEqual(await json(operator(classify + "/publish", changeSource)), enriched);
  assert.equal((await archive()).insurance_classification.generic_code, "107419");
  await json(operator(classify + "/publish", { revision: (await json(operator(classify))).revision, source: "registry" }), 409);
  assert.equal((await archive()).insurance_classification.generic_code, "107419");
  const conflict = await summaryFixture(db.owner, true, "20261120", "107420");
  const conflicting = await json(operator(classify + "?source=" + conflict + ".1"));
  assert.match(conflicting.selected.blockReason, /通用名编号冲突/);
  await json(operator(classify + "/publish", { revision: conflicting.revision, source: conflict + ".1" }), 409);
  assert.equal((await archive()).insurance_classification.generic_code, "107419");

  const [brackets] = (await search({ specification: "152mm", kind: "products" })).items;
  const formatted = "options/data/specifications/" + brackets.system_id;
  const format = await json(operator(formatted));
  assert.equal(format.raw, " 152mm （ 左侧 ）  ");
  assert.equal(format.candidate, "152 mm (左侧)");
  assert.equal(format.rule.version, before.rule.version);
  await json(operator(formatted + "/publish", { revision: format.revision }));
  assert.equal((await json(operator(formatted))).raw, format.raw);
  assert.equal((await search({ specification: "152mm", kind: "products" })).items[0].specification, "GB-6 152 mm (左侧)");
  for (const [size, raw] of [["148mm", null], ["150mm", "=UNSAFE()"]] as const) {
    const [row] = (await search({ specification: size, kind: "products" })).items;
    const path = "options/data/specifications/" + row.system_id;
    const detail = await json(operator(path));
    assert.equal(detail.raw, raw);
    assert.equal(detail.state, "blocked");
    assert.equal(detail.candidate, null);
    assert.equal(detail.current, size);
    await json(operator(path + "/publish", { revision: detail.revision }), 409);
    const response = await operator(path + "/original");
    const book = read(await response.arrayBuffer());
    const cell = book.Sheets[book.SheetNames[0]].C2;
    assert.equal(cell?.f, undefined);
    assert.equal(cell?.v ?? null, raw);
    assert.equal((await json(operator(path))).current, size);
  }
});
