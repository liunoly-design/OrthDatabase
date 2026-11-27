import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import type { WebCatalogArchive, WebCatalogSearch } from "../contracts/catalog-web-v1.d.ts";
import { httpBase } from "./catalog-integration.ts";
import { review, sample, seedWebCatalog } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const productCode = "cc20e421-0a13-11ea-99e3-fa163e0a8baf";
const systemId = "GH0101003129";
const systemPath = "/system/gh-hd2024-1/" + systemId;
const code = "C03440110714145018840000015";
const oldSupplyCode = "C03440210701011018840000657";
const cert = "国械注准20173130995";

async function start(t: TestContext) {
  const database = await testDatabase(t);
  await database.migrate();
  await seedWebCatalog(database.owner);
  const application = await database.login("orth_application");
  const base = await httpBase(t, createApplicationApp(application.pool));
  async function search(filters: Record<string, string> = {}) {
    const res = await fetch(base + "/api/v1/catalog/search?" + new URLSearchParams(filters));
    assert.equal(res.status, 200);
    return await res.json() as WebCatalogSearch;
  }
  async function archive(path: string, filters: Record<string, string> = {}) {
    const res = await fetch(base + "/api/v1/catalog/archive" + path + "?" + new URLSearchParams(filters));
    assert.equal(res.status, 200);
    return await res.json() as WebCatalogArchive;
  }
  return { ...database, base, search, archive, appRole: application.pool };
}

test("公开 Web 首页可进入河南字段查询，系统类别价带原单位与独立档案", async (t) => {
  const { base, search, archive } = await start(t);
  assert.match(await (await fetch(base)).text(), /href="\/catalog\/search"/);
  const [first, second] = await Promise.all([fetch(base + "/catalog/search"), fetch(base + "/catalog/archive" + systemPath)]);
  for (const response of [first, second]) {
    assert.equal(response.status, 200);
    assert.match(await response.text(), /catalog-web\/catalog\.js/);
    assert.match(response.headers.get("Content-Security-Policy") ?? "", /style-src 'self' 'nonce-[^']+'/);
    assert.doesNotMatch(response.headers.get("Content-Security-Policy") ?? "", /unsafe-inline|unsafe-eval/);
  }
  assert.notEqual(first.headers.get("Content-Security-Policy"), second.headers.get("Content-Security-Policy"));
  const result = await search({ name: "Glory", enterprise: "天津正天" });
  const system = result.items.find(item => item.key.value === systemId);
  assert.ok(system);
  assert.equal(system.kind, "system");
  assert.equal(system.national_price.kind, "verified");
  assert.deepEqual([system.national_price.candidates[0].amount, system.national_price.candidates[0].unit], ["5896.00", "元/套"]);
  const detail = await archive(systemPath);
  assert.equal("events" in detail, false);
  assert.equal(detail.object.national_price.candidates[0].source.location, "附件中选结果表 · G2");
  assert.equal("association" in detail.object.national_price.candidates[0], false);
  assert.equal((await archive("/system/gh-hd2024-1/GH0101003117")).object.national_price.kind, "unverified");
});

test("公开查询只按当前对象的核验字段命中", async (t) => {
  const { search, archive, base, appRole } = await start(t);
  const result = await search({ insurance: code, name: "股骨柄", category: "02-一体式股骨柄",
    registration: cert, certificate: "髋关节假体", enterprise: "天津正天" });
  assert.equal(result.items.length, 1);
  const [spec] = result.items;
  assert.equal(spec.kind, "product_spec");
  assert.deepEqual(spec.insurance, [code]);
  assert.equal("match" in spec, false);
  assert.equal(spec.name, "髋关节假体-股骨柄");
  assert.equal(spec.certificate_name, "髋关节假体");
  assert.equal(spec.enterprise_role, "医疗器械注册人");
  assert.equal(spec.national_price.kind, "unverified");
  assert.equal((await search({ insurance: oldSupplyCode })).items.length, 0);
  assert.equal((await search({ kind: "system", registration: cert })).items.length, 0);
  assert.equal((await search({ insurance: code, registration: "国械注准20183130522" })).items.length, 0);
  assert.equal((await search({ insurance: productCode })).items.length, 0);

  const component = await archive("/component/gh-hd2024-1/" + productCode);
  assert.equal(component.object.enterprise_role, "申报企业");
  assert.equal(component.object.national_price.kind, "unverified");
  const legacy = await archive("/component/gh-hd2021-1/" + productCode);
  assert.equal(legacy.object.enterprise, null);
  assert.equal(legacy.object.certificate_name, null);
  const spec125 = await archive("/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf");
  assert.equal(spec125.object.national_price.kind, "unverified");
  assert.equal(spec125.model, "GB-6");
  assert.equal(spec125.specification, "125mm");
  assert.equal((await fetch(base + "/api/v1/catalog/search?name=a&name=b")).status, 400);
  await assert.rejects(appRole.query("SELECT original_cells FROM orth_governance.catalog_replay_row"), { code: "42501" });
});

test("目录分页稳定且同一对象有多条未区分国采金额时保持待核", async (t) => {
  const { search, archive, owner } = await start(t);
  const first = await search();
  assert.equal(first.items.length, 20);
  assert.ok(first.next && !first.previous);
  const second = await search({ after: first.next });
  assert.equal(second.items.length, 10);
  assert.ok(second.previous && !second.next);
  const back = await search({ before: second.previous });
  assert.deepEqual(back.items.map(row => row.key), first.items.map(row => row.key));
  const conflicting = sample.prices[0];
  assert.ok(conflicting.subject_kind === "kit_category");
  const other = "aj_" + "a".repeat(32);
  await owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
       original_rows, reviewed_by, reviewed_at)
    VALUES ($1,$1,6123,$2,$3,$4,null,$5,$6,'[]','test',now())
  `, [other, conflicting.product_system, conflicting.applicant, conflicting.region, "不含伴随服务费",
    { ...conflicting.source, row_number: 3, price_cell: "G3" }]);
  assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [other])).rows[0].published, true);
  await owner.query(`
    UPDATE orth_catalog.catalog_fact
    SET snapshot = jsonb_set(snapshot, '{price_links}', snapshot->'price_links' ||
      jsonb_build_object('price_id', $1::text, 'evidence', snapshot#>'{price_links,0,evidence}'))
    WHERE kind = 'system' AND value = $2 AND review_id = $3
  `, [other, systemId, review]);
  const detail = await archive(systemPath);
  assert.equal(detail.object.national_price.kind, "multiple");
  assert.deepEqual(detail.object.national_price.candidates, []);
});

test("省级附件借用国家公告也不能进入国采价列", async (t) => {
  const { archive, owner } = await start(t);
  const original = sample.prices[0];
  assert.ok(original.subject_kind === "kit_category");
  const forgedContext = "aj_" + "b".repeat(32);
  await owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
       original_rows, reviewed_by, reviewed_at)
    VALUES ($1,$1,2600,$2,$3,'全国',null,'测试口径','{}'::jsonb || $4,'[]','test',now())
  `, [forgedContext, original.product_system, original.applicant, { ...original.source,
    attachment_url: "https://ybj.hunan.gov.cn/example-local-execution.xlsx", row_number: 3, price_cell: "G3" }]);
  assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [forgedContext])).rows[0].published, true);
  await owner.query(`
    UPDATE orth_catalog.catalog_fact
    SET snapshot = jsonb_set(snapshot, '{price_links}', snapshot->'price_links' ||
      jsonb_build_object('price_id', $1::text, 'evidence', snapshot#>'{price_links,0,evidence}'))
    WHERE kind = 'system' AND value = $2
  `, [forgedContext, systemId]);
  const detail = await archive(systemPath);
  assert.equal(detail.object.national_price.kind, "verified");
  assert.deepEqual(detail.object.national_price.candidates.map(price => price.amount), ["5896.00"]);
});

test("独立品规从正式追溯视图读取本身报价并保留原对象入口", async (t) => {
  const { archive, owner, base } = await start(t);
  const fixture = sample.specifications[0];
  const specId = "hb-" + fixture.key.namespace + "-" + fixture.key.value;
  const priceId = "sp_" + "b".repeat(32);
  const award = sample.prices[0];
  assert.ok(award.subject_kind === "kit_category");
  await owner.query("INSERT INTO orth_catalog.product_specification (spec_id,snapshot) VALUES ($1,$2)",
    [specId, { id: specId, name: fixture.name, evidence: [fixture.evidence] }]);
  await owner.query("INSERT INTO orth_catalog.specification_price (spec_id,price_id,snapshot) VALUES ($1,$2,$3)",
    [specId, priceId, { price_id: priceId, amount: "125.00", price_type: "正式中选价", unit: "元/件",
      region: "全国", round_id: fixture.scope.round_id, hospital_id: null, original_identifier_ids: [], evidence: [{
        url: award.source.attachment_url, sha256: award.source.sha256, title: award.source.attachment_title,
        sheet_name: award.source.sheet_name, row_number: 4, cells: ["G4"], price_cell: "G4"
      }] }]);
  const detail = await archive("/product_spec/" + fixture.key.namespace + "/" + fixture.key.value);
  const [quote] = detail.object.national_price.candidates;
  assert.equal(detail.object.national_price.kind, "verified");
  assert.deepEqual([quote.subject_kind, quote.price_id, quote.amount, quote.unit], ["product_spec", priceId, "125.00", "元/件"]);
  assert.equal((await fetch(base + "/api/v1/specifications/prices/" + quote.price_id)).status, 200);
});

test("已复核的正式国采更正替代列表摘要并保留原始价格入口", async (t) => {
  const { archive, owner, base } = await start(t);
  const original = sample.prices[0];
  assert.ok(original.subject_kind === "kit_category");
  const correctedId = "aj_" + "c".repeat(32);
  const correction = { ...original.source, notice_url: "https://www.nhsa.gov.cn/example-reviewed-correction",
    attachment_url: "https://www.nhsa.gov.cn/example-reviewed-correction#results", sha256: "c".repeat(64), price_cell: "G2" };
  await owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
       original_rows, change_request, reviewed_by, reviewed_at)
    VALUES ($1,$1,5940,$2,$3,'全国',null,$4,$5,'[]',$6,'test',now())
  `, [correctedId, original.product_system, original.applicant, original.service_fee_basis, correction,
    { operation: "official_correction", target_price_id: original.price_id, target_record_version: 1, reason: "复核演练" }]);
  assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [correctedId])).rows[0].published, true);
  const detail = await archive(systemPath);
  assert.equal(detail.object.national_price.kind, "verified");
  assert.deepEqual(detail.object.national_price.candidates.map(quote => [quote.price_id, quote.amount, quote.source.url]),
    [[correctedId, "5940.00", correction.attachment_url]]);
  const previous = await (await fetch(base + "/api/v1/prices/" + original.price_id)).json();
  assert.equal(previous.amount, "5896.00");
});

test("客户档案省略跨对象资料和医院型号线索，保留直接核验的厂商字段", async (t) => {
  const { archive } = await start(t);
  const specificationPath = "/product_spec/gh-hd2024-1/7d1c83c1-da96-11e9-953f-fa163e0a8baf";
  const spec = await archive(specificationPath);
  const system = await archive(systemPath);
  for (const docket of [spec, system]) {
    for (const field of ["related_identifiers", "related_matches", "relations", "hospital_clues", "identifiers", "events"]) {
      assert.equal(field in docket, false, field);
    }
    assert.equal(docket.manufacturer?.name, "天津正天医疗器械有限公司");
    assert.doesNotMatch(JSON.stringify(docket), /连州市人民医院|naton.cn/);
  }
  assert.equal(system.manufacturer?.role, "申报企业");
  assert.equal(spec.manufacturer?.role, "医疗器械注册人");
  assert.equal(spec.manufacturer?.source?.url, spec.authority_records.nmpa[0].source.url);
});

test("公开医保与 UDI 只展示当前品规官方记录", async (t) => {
  const { archive } = await start(t);
  const specPath = "/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
  const spec = await archive(specPath);
  assert.deepEqual(spec.authority_records.nhsa.map(record => [record.code, record.release_version, record.specification]),
    [["C03440110714145018840000011", "20261120", "125mm"]]);
  assert.equal("udi_di" in spec.authority_records.nhsa[0], false);
  assert.ok(spec.authority_records.nhsa[0].source.url.startsWith("https://code.nhsa.gov.cn/"));
  assert.doesNotMatch(JSON.stringify(spec), /C03440210701011018840000653/);
  assert.deepEqual(spec.authority_records.nmpa.map(record => [record.di, record.issuer, record.version, record.package_quantity]),
    [["06921814258644", "GS1", "6", 1]]);
  const system = await archive(systemPath);
  assert.deepEqual(system.authority_records, { nhsa: [], nmpa: [] });
  const unrelated = await archive("/component/gh-hd2024-1/0e2a4ca3-da00-11e9-953f-fa163e0a8baf");
  assert.deepEqual(unrelated.authority_records, { nhsa: [], nmpa: [] });
});
