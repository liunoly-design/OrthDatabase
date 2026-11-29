import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { accountTokenDigest, issueWebKey } from "../src/application/account-key.ts";
import { createApplicationApp } from "../src/application/app.ts";
import type { WebCatalogArchive, WebCatalogPriceHistory, WebCatalogSearch, WebEntityArchive } from "../contracts/catalog-web-v1.d.ts";
import { httpBase } from "./catalog-integration.ts";
import { review, sample, seedWebCatalog } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { sha256 } from "../src/attachments.ts";
import { utils, write } from "xlsx";
import { gunzipSync } from "node:zlib";
import { extractCandidate, parseImportManifest } from "../src/price-import.ts";

const productCode = "cc20e421-0a13-11ea-99e3-fa163e0a8baf";
const systemId = "GH0101003129";
const systemPath = "/system/gh-hd2024-1/" + systemId;
const code = "C03440110714145018840000015";
const oldSupplyCode = "C03440210701011018840000657";
const cert = "国械注准20173130995";

async function start(t: TestContext, skipPrices: string[] = [], catalogNow?: () => Date) {
  const database = await testDatabase(t);
  await database.migrate();
  await seedWebCatalog(database.owner, undefined, skipPrices);
  const application = await database.login("orth_application");
  const base = await httpBase(t, createApplicationApp(application.pool, { catalogNow }));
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

async function publishFujianPrice(owner: Awaited<ReturnType<typeof start>>["owner"]) {
  const [manifest, html] = await Promise.all([
    readFile("samples/fujian-joint-results.json", "utf8"), readFile("samples/national-joint-results.html.gz")
  ]);
  const price = extractCandidate(parseImportManifest(JSON.parse(manifest)), gunzipSync(html));
  await owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
       original_rows, reviewed_by, reviewed_at)
    VALUES ($1,$1,$2,$3,$4,$5,$6,$7,$8,'[]','test',now())
  `, [price.price_id, price.amount, price.product_system, price.applicant, price.region, price.effective_from,
    price.service_fee_basis, price.source]);
  assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [price.price_id])).rows[0].published, true);
  return price;
}

test("当前耗材首屏按北京时间和正式执行范围分别显示全国价与湖南省价", async (t) => {
  let now = new Date("2024-10-14T15:59:59Z");
  const { search } = await start(t, [], () => now);
  const searchGlory = (region?: string) => search({ view: "current", kind: "system",
    q: systemId, ...(region && { region }) });
  const previous = await searchGlory("湖南省");
  assert.equal(previous.as_of, "2024-10-14");
  assert.equal(previous.items.length, 0);
  now = new Date("2024-10-14T16:00:00Z");
  const first = await searchGlory("湖南省");
  assert.equal(first.as_of, "2024-10-15");
  assert.equal(first.region, "湖南省");
  const [row] = first.items;
  assert.equal(row.key.value, systemId);
  assert.deepEqual(row.current_prices?.national.map(price => [price.amount, price.unit]), [["5896.00", "元/套"]]);
  assert.deepEqual(row.current_prices?.regional.map(price => [price.region, price.amount, price.unit]),
    [["湖南省", "5896.00", "元/套"]]);
  assert.equal(row.current_prices?.regional[0].applications[0].effective_to_exclusive, "2027-10-15");
  assert.match(row.current_prices?.regional[0].applications[0].source.url ?? "", /ybj\.hunan\.gov\.cn/);
  assert.ok((await searchGlory()).items[0].current_prices?.regional.some(price => price.region === "湖南省"));
  assert.deepEqual((await searchGlory("福建省")).items, []);
  const product = await search({ view: "current", name: "股骨柄-2", kind: "products" });
  assert.deepEqual(product.items.map(row => [row.kind, row.key.value, row.current_prices?.kind]),
    [["component", productCode, "unverified"]]);
  const specification = await search({ view: "current", insurance: code, kind: "products" });
  assert.deepEqual(specification.items.map(row => [row.kind, row.current_prices?.kind]), [["product_spec", "none"]]);
  now = new Date("2027-10-14T15:59:59Z");
  assert.equal((await searchGlory("湖南省")).items.length, 1);
  now = new Date("2027-10-14T16:00:00Z");
  assert.equal((await searchGlory("湖南省")).items.length, 0);
});

test("有独立的全国执行依据时选省仍保留全国价", async (t) => {
  const { search, owner } = await start(t, [], () => new Date("2026-11-29T02:00:00Z"));
  const conditions = { view: "current", kind: "system", q: systemId, region: "云南省" };
  assert.deepEqual((await search(conditions)).items, []);
  await owner.query(`
    UPDATE orth_catalog.procurement_event
    SET effective_from = '2024-10-01', effective_to = '2027-10-01',
        evidence = evidence || '{"execution_date_location":"合成边界样本规定全国执行期"}'
    WHERE event_id = 'gh-hd2024-1-award'
  `);
  const { items: [row] } = await search(conditions);
  assert.equal(row.key.value, systemId);
  assert.equal(row.current_prices?.national[0].amount, "5896.00");
  assert.deepEqual(row.current_prices?.national[0].applications.map(item => item.region), ["全国"]);
  assert.deepEqual(row.current_prices?.regional, []);
});

test("福建按已核验资格展示省级报价及对应国采价格，未核验企业不沿用当地执行", async t => {
  const { search, owner, base } = await start(t, [], () => new Date("2026-11-29T02:00:00Z"));
  const fujian = await publishFujianPrice(owner);
  const conditions = { view: "current", kind: "system", region: "福建省" };
  const { items: [row] } = await search({ ...conditions, q: systemId });
  const regional = row.current_prices?.regional[0];
  assert.deepEqual([regional?.price_id, regional?.amount, regional?.unit, regional?.source.url],
    [fujian.price_id, "5896.00", "元/套", fujian.source.attachment_url]);
  assert.deepEqual(regional?.applications.map(entry => [entry.region, entry.source.url, entry.effective_to_exclusive]),
    [["福建省", fujian.source.notice_url, "2027-10-12"]]);
  assert.deepEqual(row.current_prices?.national[0]?.applications.map(entry => entry.region), ["福建省"]);
  const quote = await (await fetch(base + "/api/v1/catalog/quotes/" + fujian.price_id)).json();
  assert.equal(quote.tier, "provincial");
  assert.equal(quote.attachment.url, fujian.source.attachment_url);

  const other = sample.prices[1];
  assert.ok(other.subject_kind === "kit_category");
  const fixture = sample.systems.find(system => system.key.value === systemId)!;
  const otherKey = { namespace: fixture.key.namespace, value: "synthetic-unverified-fujian" };
  await owner.query(`INSERT INTO orth_catalog.catalog_fact (kind, namespace, value, snapshot, review_id)
    VALUES ('system', $1, $2, $3, $4)`, [otherKey.namespace, otherKey.value, { ...fixture, key: otherKey,
      applicant: other.applicant, price_links: [{ ...fixture.price_links[0], price_id: other.price_id }] }, review]);
  assert.deepEqual((await search({ ...conditions, q: otherKey.value })).items, []);
  const { items: [otherNational] } = await search({ view: "current", kind: "system", q: otherKey.value });
  assert.equal(otherNational?.key.value, otherKey.value);
  assert.ok(!otherNational.current_prices?.national.some(price => price.applications.some(entry => entry.region === "福建省")));
});

test("续期有原执行关联才沿用报价，明确执行至另行通知可由核验替代终止", async (t) => {
  let now = new Date("2027-11-01T02:00:00Z");
  const { search, owner } = await start(t, [], () => now);
  const searchHunan = async () => (await search({ view: "current", q: systemId, kind: "system", region: "湖南省" }))
    .items[0]?.current_prices;
  const renewal = "sample-execution-renewal";
  async function publishEvent(id: string, type: string, announced: string, from: string, to: string | null, proof: object) {
    await owner.query(`
      INSERT INTO orth_catalog.procurement_event
      (event_id, round_id, region, event_type, announced_on, effective_from, effective_to, summary,
       price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
      VALUES ($1,'GH-HD2024-1','湖南省',$2,$3,$4,$5,'合成执行边界样本','not_stated','测试发布者',
        '执行边界样本','https://example.org/' || $1,'正文第 1 节',$6)
    `, [id, type, announced, from, to, proof]);
  }
  await publishEvent(renewal, "annual_renewal", "2027-10-10", "2027-10-15", "2028-01-01", {});
  assert.deepEqual((await searchHunan())?.regional, []);
  const predecessor = { continues_execution_event_id: "gh-hd2024-1-hunan-execution" };
  await owner.query("UPDATE orth_catalog.procurement_event SET evidence = $2 WHERE event_id = $1", [renewal, predecessor]);
  const price = (await searchHunan())?.regional[0];
  assert.equal(price?.amount, "5896.00");
  assert.deepEqual(price?.applications.map(({ effective_from, effective_to_exclusive, source }) =>
    [effective_from, effective_to_exclusive, source.url]), [["2027-10-15", "2028-01-01", "https://example.org/" + renewal]]);
  now = new Date("2028-02-01T02:00:00Z");
  assert.equal(await searchHunan(), undefined);
  await owner.query("UPDATE orth_catalog.procurement_event SET effective_to = NULL WHERE event_id = $1", [renewal]);
  assert.equal(await searchHunan(), undefined);
  await owner.query("UPDATE orth_catalog.procurement_event SET evidence = $2 WHERE event_id = $1", [renewal,
    { ...predecessor, execution_end_kind: "until_further_notice" }]);
  assert.equal(await searchHunan(), undefined);
  await owner.query("UPDATE orth_catalog.procurement_event SET evidence = $2 WHERE event_id = $1", [renewal,
    { ...predecessor, execution_end_kind: "until_further_notice", execution_end_basis: "续期原文明确执行至另行通知" }]);
  assert.equal((await searchHunan())?.regional[0].applications[0].effective_to_exclusive, null);
  await publishEvent("sample-execution-replacement", "local_execution", "2028-01-15", "2028-05-01", "2029-05-01",
    { replaces_execution_event_id: renewal });
  assert.equal((await searchHunan())?.regional[0].amount, "5896.00");
  now = new Date("2028-05-01T02:00:00Z");
  assert.deepEqual((await searchHunan())?.regional, []);
});

test("国采与湖南、湖北报价各守计价对象，公开详情和运营回查沿用精确编号", async (t) => {
  const legacyId = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
  const { base, archive, search, login } = await start(t, [legacyId]);
  const [governance, publisher] = await Promise.all([login("orth_governance"), login("orth_publisher")]);
  const dataDir = await mkdtemp(join(tmpdir(), "orth-price-scope-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const componentId = "cp_hb_gh_hd2024_1_9734";
  const gov = await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool,
    dataDir, operator: { user: "reviewer", password: "test-password" } })) + governanceApiPath;
  const headers = { authorization: "Basic " + Buffer.from("reviewer:test-password").toString("base64"),
    "content-type": "application/json" };
  await promisify(execFile)(process.execPath, ["src/import-price.ts", "samples/hunan-joint-results.json",
    "samples/hunan-joint-results.xls"], { env: { ...process.env, ORTH_GOVERNANCE_DATABASE_URL: governance.url,
    ORTH_DATA_DIR: dataDir } });
  assert.equal((await fetch(base + "/api/v1/catalog/quotes/" + legacyId)).status, 404);
  for (const action of ["review", "publish"]) {
    assert.equal((await fetch(gov + "/candidates/" + legacyId + "/" + action, { method: "POST", headers })).status, 204);
  }
  const { object: system } = await archive(systemPath);
  assert.equal(system.national_price.candidates[0].amount, "5896.00");
  assert.equal(system.alliance_price, null);
  assert.deepEqual(system.latest_provincial_price && [
    system.latest_provincial_price.price_id, system.latest_provincial_price.amount,
    system.latest_provincial_price.date_basis, system.latest_provincial_price.date
  ], [legacyId, "5896.00", "effective", "2024-10-15"]);
  assert.equal(system.highest_provincial_price?.price_id, legacyId);
  const { object: component, price_records } = await archive("/component/gh-hd2024-1/" + productCode);
  assert.equal(component.national_price.kind, "unverified");
  assert.deepEqual(component.latest_provincial_price && [
    component.latest_provincial_price.price_id, component.latest_provincial_price.unit,
    component.latest_provincial_price.date_basis, component.latest_provincial_price.date
  ], [componentId, null, "announced", "2024-12-24"]);
  assert.equal(component.highest_provincial_price, null);
  const { items: [spec] } = await search({ kind: "products", insurance: "C03440110714145018840000011" });
  assert.equal(spec.kind, "product_spec");
  assert.deepEqual([spec.national_price.kind, spec.alliance_price, spec.latest_provincial_price,
    spec.highest_provincial_price], ["unverified", null, null, null]);
  const detail = await (await fetch(base + "/api/v1/catalog/quotes/" + componentId)).json();
  assert.deepEqual([detail.price_id, detail.amount, detail.subject_kind, detail.unit, detail.record_status],
    [componentId, "2600.00", "component", null, "published"]);
  assert.deepEqual(detail.objects[0].key, component.key);
  assert.equal(detail.attachment?.location, "系统表 · AA9734");
  assert.match(detail.attachment.url, /^https:\/\//);
  assert.match(detail.attachment_sha256, /^[a-f0-9]{64}$/);
  assert.equal(price_records?.[0].price_id, componentId);
  assert.equal(price_records?.[0].subject, detail.subject);
  assert.match(price_records?.[0].subject ?? "", /股骨柄/);
  for (const customer of [system.national_price, system.latest_provincial_price, component.latest_provincial_price, detail,
    await (await fetch(base + "/api/v1/prices/" + legacyId + "?include_correction=1")).json()]) {
    assert.doesNotMatch(JSON.stringify(customer), /"evidence"|"original_rows"|"sha256"|"price_cell"|"reviewed_by"|"attachment_url"/);
  }
  assert.equal((await fetch(base + "/api/v1/prices/" + legacyId + "/evidence")).status, 404);
  assert.equal((await fetch(gov + "/prices/" + legacyId + "/origin")).status, 401);
  const operations = await httpBase(t, createOperationsWeb(new URL(gov + "/")));
  const componentOrigin = operations + "/ops/prices/" + componentId + "/origin";
  assert.equal((await fetch(componentOrigin)).status, 401);
  assert.match(await (await fetch(componentOrigin, { headers })).text(), /AA9734/);
  const original = await (await fetch(gov + "/prices/" + legacyId + "/origin", { headers })).json();
  assert.equal(original.history.revisions[0].source.price_cell, "G5");
  const download = await fetch(gov + original.documents[0].path, { headers });
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), await readFile("samples/hunan-joint-results.xls"));
});

test("合成审批：联盟报价独立、最新省级区分日期、最高省级拒绝混比", async (t) => {
  const { base, archive, login } = await start(t);
  const [governance, publisher] = await Promise.all([login("orth_governance"), login("orth_publisher")]);
  const dataDir = await mkdtemp(join(tmpdir(), "orth-comparison-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const gov = await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool,
    dataDir, operator: { user: "reviewer", password: "test-password" } })) + governanceApiPath;
  const headers = { authorization: "Basic " + Buffer.from("reviewer:test-password").toString("base64"),
    "content-type": "application/json" };
  const post = (path: string, data: unknown = {}) =>
    fetch(gov + path, { method: "POST", headers, body: JSON.stringify(data) });
  const release = async (path: string) => {
    assert.equal((await post(path + "/publish")).status, 409);
    assert.equal((await post(path + "/review")).status, 204);
    assert.equal((await post(path + "/publish")).status, 204);
  };

  const allianceObject = sample.systems.find(system => system.key.value === "GH0101003117")!;
  const syntheticSource = "https://example.test/synthetic-alliance";
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    [], ["合成验收用联盟中选结果"],
    ["序号", "产品系统类别", "竞价单元", "", "申报企业", "", "申报产品系统类别"], ["", "", "", "", "", "", "中选价格"],
    [1, "合金-聚乙烯类髋关节产品系统", "A", "", allianceObject.applicant, "", 6789]
  ]), "合成结果");
  const bookBytes = write(book, { type: "buffer", bookType: "biff8" }) as Buffer;
  const workbook = join(dataDir, "synthetic-alliance.xls");
  const manifest = join(dataDir, "synthetic-alliance.json");
  await writeFile(workbook, bookBytes);
  await writeFile(manifest, JSON.stringify({
    publisher: "合成验收", notice_title: "合成验收", notice_url: syntheticSource, attachment_title: "合成验收",
    attachment_url: syntheticSource + ".xls", sha256: sha256(bookBytes), sheet_name: "合成结果", row_number: 5,
    effective_from: null, service_fee_basis: "含伴随服务费", region: "合成联盟适用地区",
    procurement_scope: { tier: "alliance", round_id: "SYNTHETIC-ALLIANCE-1", coverage: "类别套价", unit: "元/套",
      announced_on: "2025-01-01", alliance_name: "合成联盟", category_system: allianceObject.key,
      basis_evidence: [{ title: "合成适用证据", url: syntheticSource, section: "适用地区及计价口径" }] }
  }));
  const { stdout } = await promisify(execFile)(process.execPath, ["src/import-price.ts", manifest, workbook],
    { env: { ...process.env, ORTH_GOVERNANCE_DATABASE_URL: governance.url, ORTH_DATA_DIR: dataDir } });
  const { price_id } = JSON.parse(stdout);
  const alliancePath = "/system/" + allianceObject.key.namespace + "/" + allianceObject.key.value;
  assert.equal((await archive(alliancePath)).object.alliance_price, null);
  await release("/candidates/" + price_id);
  const { object: system } = await archive(alliancePath);
  assert.equal(system.national_price.kind, "unverified");
  assert.deepEqual(system.alliance_price && [
    system.alliance_price.price_id, system.alliance_price.round_id, system.alliance_price.alliance_name,
    system.alliance_price.amount
  ], [price_id, "SYNTHETIC-ALLIANCE-1", "合成联盟", "6789.00"]);
  assert.equal((await archive(systemPath)).object.alliance_price, null);
  assert.equal((await (await fetch(base + "/api/v1/catalog/quotes/" + price_id)).json()).objects[0].key.value,
    allianceObject.key.value);

  const previousManifest = JSON.parse(await readFile(manifest, "utf8"));
  const provincialId = async (day: string) => {
    const address = "https://example.test/synthetic-province-category/" + day;
    await writeFile(manifest, JSON.stringify({
      ...previousManifest, notice_url: address, attachment_url: address + ".xls",
      procurement_scope: { tier: "provincial", round_id: "SYNTHETIC-PROVINCE-1", coverage: "类别套价", unit: "元/套",
        announced_on: day, category_system: allianceObject.key,
        basis_evidence: [{ title: "合成适用证据", url: address, section: "适用地区及计价口径" }] }
    }));
    const imported = await promisify(execFile)(process.execPath, ["src/import-price.ts", manifest, workbook],
      { env: { ...process.env, ORTH_GOVERNANCE_DATABASE_URL: governance.url, ORTH_DATA_DIR: dataDir } });
    const id = JSON.parse(imported.stdout).price_id as string;
    await release("/candidates/" + id);
    return id;
  };
  const firstProvince = await provincialId("2025-01-01");
  const newerProvince = await provincialId("2025-02-01");
  assert.notEqual(firstProvince, newerProvince);
  const updated = (await archive(alliancePath)).object;
  assert.equal(updated.alliance_price?.price_id, price_id);
  assert.equal(updated.latest_provincial_price?.price_id, newerProvince);
  assert.equal(updated.price_notes.highest_provincial_price, "multiple");

  const componentPath = "/component/gh-hd2024-1/" + productCode;
  const publishProvince = async (number: number, amount: string, announced_on: string,
    effective_from: string | null, unit = "元/件", service_fee_basis = "含伴随服务费", coverage = "独立部件") => {
    const price = {
      price_id: "cp_synthetic_" + number, component: { namespace: "gh-hd2024-1", value: productCode },
      original_registration_numbers: [cert], amount, unit, pack_quantity: 1, price_type: "正式中选价",
      region: "合成省" + number, round_id: "GH-HD2024-1", hospital_id: null, effective_from, effective_to: null,
      service_fee_basis, procurement_scope: { tier: "provincial", coverage, announced_on },
      evidence: [{ title: "合成报价单", url: "https://example.test/synthetic-province/" + number, section: "合成结果" }]
    };
    const response = await post("/specification-candidates", { kind: "component_price", price });
    assert.equal(response.status, 200, await response.clone().text());
    await release("/specification-candidates/" + (await response.json()).candidate_id);
  };
  await publishProvince(1, "3500.00", "2025-02-01", null);
  let row = (await archive(componentPath)).object;
  assert.equal(row.latest_provincial_price?.price_id, "cp_synthetic_1");
  assert.equal(row.latest_provincial_price?.date_basis, "announced");
  await publishProvince(2, "3200.00", "2025-01-01", "2025-01-15");
  row = (await archive(componentPath)).object;
  assert.equal(row.latest_provincial_price?.price_id, "cp_synthetic_2");
  assert.equal(row.latest_provincial_price?.date_basis, "effective");
  assert.equal(row.highest_provincial_price?.price_id, "cp_synthetic_1");
  await publishProvince(5, "7900.00", "2025-02-15", null, "未披露");
  assert.equal((await archive(componentPath)).object.highest_provincial_price?.price_id, "cp_synthetic_1");
  await publishProvince(3, "9000.00", "2025-02-20", null, "元/盒");
  row = (await archive(componentPath)).object;
  assert.equal(row.highest_provincial_price, null);
  assert.equal(row.price_notes.highest_provincial_price, "not_comparable");
  await publishProvince(4, "9900.00", "2025-01-17", "2025-01-15", "元/件", "不含伴随服务费", "不同适用范围");
  row = (await archive(componentPath)).object;
  assert.equal(row.latest_provincial_price, null);
  assert.equal(row.price_notes.latest_provincial_price, "multiple");
  assert.equal(row.highest_provincial_price, null);
});

test("公开 Web 首页载入统一耗材查询并提供访客注册登录入口", async (t) => {
  const { base, search, archive } = await start(t);
  const html = await (await fetch(base)).text();
  assert.match(html, /href="\/catalog\/search"/);
  assert.match(html, /catalog-web\/catalog\.js/);
  assert.match(html, /href="\/register"/);
  assert.match(html, /href="\/login"/);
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
  assert.deepEqual([system.insurance, system.udi_di, system.registration], [[], [], []]);
  assert.equal(system.national_price.kind, "verified");
  assert.deepEqual([system.national_price.candidates[0].amount, system.national_price.candidates[0].unit], ["5896.00", "元/套"]);
  const detail = await archive(systemPath);
  assert.equal("events" in detail, false);
  assert.equal(detail.object.national_price.candidates[0].tier, "national");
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
  assert.deepEqual(spec.udi_di, []);
  assert.equal("match" in spec, false);
  assert.equal(spec.name, "髋关节假体-股骨柄");
  assert.equal(spec.certificate_name, "髋关节假体");
  assert.equal(spec.enterprise_role, "医疗器械注册人");
  assert.equal(spec.national_price.kind, "unverified");
  const oldMatch = await search({ insurance: oldSupplyCode });
  assert.ok(oldMatch.items.length > 0);
  assert.ok(oldMatch.items.every(item => item.historical_insurance.includes(oldSupplyCode) && !item.insurance.includes(oldSupplyCode)));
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
  const specId = fixture.key.value;
  const priceId = "sp_" + "b".repeat(32);
  const award = sample.prices[0];
  assert.ok(award.subject_kind === "kit_category");
  await owner.query("INSERT INTO orth_catalog.product_specification (spec_id,snapshot) VALUES ($1,$2)",
    [specId, { id: specId, name: fixture.name, evidence: [fixture.evidence] }]);
  const unrelated = { ...fixture, key: { namespace: "duplicate", value: specId },
    evidence: { ...fixture.evidence, sha256: "d".repeat(64) } };
  await owner.query(`INSERT INTO orth_catalog.catalog_fact (kind, namespace, value, snapshot, review_id)
    VALUES ('product_spec', 'duplicate', $1, $2, $3)`, [specId, unrelated, review]);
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
  const result = await fetch(base + "/api/v1/catalog/quotes/" + quote.price_id + "?" +
    new URLSearchParams({ object_namespace: "duplicate", object_value: specId }));
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).objects.map(({ key }: { key: typeof fixture.key }) => key), [fixture.key]);
});

test("已复核的正式国采更正替代列表摘要并保留原始价格入口", async (t) => {
  let now = new Date("2025-04-30T15:59:59Z");
  const { archive, owner, base, search } = await start(t, [], () => now);
  await publishFujianPrice(owner);
  const original = sample.prices[0];
  assert.ok(original.subject_kind === "kit_category");
  const correctedId = "aj_" + "c".repeat(32);
  const correction = { ...original.source, notice_url: "https://www.nhsa.gov.cn/example-reviewed-correction",
    attachment_url: "https://www.nhsa.gov.cn/example-reviewed-correction#results", sha256: "c".repeat(64), price_cell: "G2" };
  await owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
       original_rows, change_request, reviewed_by, reviewed_at)
    VALUES ($1,$1,5940,$2,$3,'全国','2025-05-01',$4,$5,'[]',$6,'test',now())
  `, [correctedId, original.product_system, original.applicant, original.service_fee_basis, correction,
    { operation: "official_correction", target_price_id: original.price_id, target_record_version: 1, reason: "复核演练" }]);
  assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [correctedId])).rows[0].published, true);
  const currentNational = async () => (await search({ view: "current", q: systemId, kind: "system", region: "福建省" }))
    .items[0].current_prices?.national.map(({ price_id, amount, source }) => [price_id, amount, source.url]);
  assert.deepEqual(await currentNational(), [[original.price_id, "5896.00", original.source.attachment_url]]);
  now = new Date("2025-04-30T16:00:00Z");
  assert.deepEqual(await currentNational(), [[correctedId, "5940.00", correction.attachment_url]]);
  const metadataFixId = "aj_" + "e".repeat(32);
  await owner.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, source_price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source,
       original_rows, change_request, reviewed_by, reviewed_at)
    VALUES ($1,$1,5940,$2,$3,'全国','2025-05-01',$4,$5,'[]',$6,'test',now())
  `, [metadataFixId, original.product_system, original.applicant, original.service_fee_basis,
    { ...correction, notice_title: "复核补正后的公告名称" },
    { operation: "platform_correction", target_price_id: correctedId, target_record_version: 1, reason: "修正公告标题" }]);
  assert.equal((await owner.query("SELECT orth_catalog.publish_price($1, 'test') AS published", [metadataFixId])).rows[0].published, true);
  assert.deepEqual(await currentNational(), [[correctedId, "5940.00", correction.attachment_url]]);
  const detail = await archive(systemPath);
  assert.equal(detail.object.national_price.kind, "verified");
  assert.deepEqual(detail.object.national_price.candidates.map(quote => [quote.price_id, quote.amount, quote.tier]),
    [[correctedId, "5940.00", "national"]]);
  const previous = await (await fetch(base + "/api/v1/prices/" + original.price_id)).json();
  assert.equal(previous.amount, "5896.00");
  const detailById = async (id: string) => (await (await fetch(base + "/api/v1/catalog/quotes/" + id)).json());
  const old = await detailById(original.price_id);
  const corrected = await detailById(correctedId);
  assert.deepEqual([old.amount, old.record_status, old.superseded_by_price_id], ["5896.00", "superseded", correctedId]);
  assert.deepEqual([corrected.amount, corrected.record_status, corrected.supersedes_price_id], ["5940.00", "published", original.price_id]);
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
  assert.ok(spec.manufacturer?.source?.url.startsWith("https://"));
});

test("医保品规继续展示核验的医保记录，独立 UDI 从运营发布入口生效", async (t) => {
  const { archive } = await start(t);
  const specPath = "/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
  const spec = await archive(specPath);
  assert.deepEqual(spec.authority_records.nhsa.map(record => [record.code, record.release_version, record.specification]),
    [["C03440110714145018840000011", "20261120", "125mm"]]);
  assert.equal("udi_di" in spec.authority_records.nhsa[0], false);
  const onlyInsurance = await archive("/product_spec/gh-hd2024-1/7d1cd76c-da96-11e9-953f-fa163e0a8baf");
  assert.deepEqual([onlyInsurance.object.insurance, onlyInsurance.object.udi_di], [["C03440110714145018840000012"], []]);
  assert.ok(spec.authority_records.nhsa[0].source.url.startsWith("https://code.nhsa.gov.cn/"));
  assert.deepEqual(spec.object.historical_insurance, ["C03440210701011018840000653"]);
  assert.equal((await archive(specPath)).object.specification, "GB-6 125mm");
  assert.deepEqual(spec.authority_records.nmpa, []);
  const spec154 = await archive("/product_spec/gh-hd2024-1/7d1c83c1-da96-11e9-953f-fa163e0a8baf");
  assert.deepEqual(spec154.authority_records.nmpa, []);
  const system = await archive(systemPath);
  assert.deepEqual(system.authority_records, { nhsa: [], nmpa: [] });
  const unrelated = await archive("/component/gh-hd2024-1/0e2a4ca3-da00-11e9-953f-fa163e0a8baf");
  assert.deepEqual(unrelated.authority_records, { nhsa: [], nmpa: [] });
});

test("客户按完整企业名打开独立厂家档案，逐页浏览每个有归属证据的产品", async (t) => {
  const { base, owner } = await start(t);
  const company = "天津正天医疗器械有限公司";
  const source = sample.systems.find(system => system.key.value === systemId)!;
  const added = await owner.query<{ value: string }>(`
    INSERT INTO orth_catalog.catalog_fact (kind, namespace, value, snapshot, review_id)
    SELECT 'system', $1, 'test-enterprise-' || lpad(row::text, 2, '0'),
           jsonb_set($2::jsonb, '{key,value}', to_jsonb('test-enterprise-' || lpad(row::text, 2, '0'))),
           $3
    FROM generate_series(1, 22) AS row
    RETURNING value
  `, [source.key.namespace, source, review]);
  const url = base + "/api/v1/catalog/entities/enterprise/" + encodeURIComponent(company);
  const first = await fetch(url);
  assert.equal(first.status, 200);
  const head = await first.json() as WebEntityArchive;
  assert.equal(head.kind, "enterprise");
  assert.equal(head.name, company);
  assert.equal(head.items.length, 20);
  assert.ok(head.next && !head.previous);
  assert.deepEqual(head.items.find(item => item.key.value === systemId)?.enterprise_roles, ["申报企业"]);
  const tail = await (await fetch(url + "?after=" + head.next)).json() as WebEntityArchive;
  assert.ok(tail.previous && !tail.next);
  const items = [...head.items, ...tail.items];
  assert.equal(new Set(items.map(item => JSON.stringify([item.kind, item.key]))).size, items.length);
  for (const { value } of added.rows) assert.ok(items.some(item => item.key.value === value));
  assert.ok(items.every(item => item.enterprise_roles.length > 0 && item.enterprise_roles.every(role =>
    ["申报企业", "医疗器械注册人", "医保耗材企业"].includes(role))));
  assert.equal((await fetch(base + "/api/v1/catalog/entities/enterprise/" + encodeURIComponent("天津正天"))).status, 404);
  assert.equal((await fetch(base + "/catalog/entities/enterprise/" + encodeURIComponent(company))).status, 200);
});

test("注册证档案只列证号已核验的对象，医保编码详情只列官方库证实的品规", async (t) => {
  const { base } = await start(t);
  const endpoint = (kind: string, key: string) => base + "/api/v1/catalog/entities/" + kind + "/" + encodeURIComponent(key);
  const certResponse = await fetch(endpoint("registration", cert));
  assert.equal(certResponse.status, 200);
  const certificate = await certResponse.json() as WebEntityArchive;
  assert.equal(certificate.kind, "registration");
  assert.equal(certificate.number, cert);
  assert.equal(certificate.product_name, "髋关节假体");
  assert.equal(certificate.registrant, "天津正天医疗器械有限公司");
  assert.match(certificate.source?.location ?? "", /^产品表 · 第 \d+ 行$/);
  assert.ok(certificate.items.some(item => item.key.value === productCode));
  assert.equal(certificate.items.filter(item => item.kind === "product_spec").length, 5);
  assert.ok(certificate.items.every(item => item.kind !== "system"));

  const formerCertificate = await (await fetch(endpoint("registration", "国械注准20173460995"))).json() as WebEntityArchive;
  assert.ok(formerCertificate.items.length > 0);
  assert.ok(formerCertificate.items.every(item => item.kind !== "product_spec"));

  const insuranceResponse = await fetch(endpoint("insurance", code));
  assert.equal(insuranceResponse.status, 200);
  const insurance = await insuranceResponse.json() as WebEntityArchive;
  assert.equal(insurance.kind, "insurance");
  assert.ok(!("status" in insurance.record));
  assert.equal(insurance.record.code, code);
  assert.equal(insurance.record.release_version, "20261120");
  assert.deepEqual(insurance.items[0].udi_di, []);
  assert.deepEqual(insurance.items[0].insurance, [code]);
  assert.deepEqual(insurance.items[0].registration, [cert]);
  assert.ok(insurance.record.source.url.startsWith("https://code.nhsa.gov.cn/"));
  assert.deepEqual(insurance.items.map(item => [item.kind, item.model, item.specification]), [["product_spec", "GB-6", "154mm"]]);
  assert.equal((await fetch(endpoint("insurance", oldSupplyCode))).status, 404);
  assert.equal((await fetch(endpoint("insurance", "06921814268520"))).status, 400);
  assert.equal((await fetch(endpoint("registration", "国械注准99999999999"))).status, 404);
});

test("厂家档案分别保留同一部件的申报企业和注册人，也收录官方医保库核验的品规", async (t) => {
  const { base, owner, archive, search } = await start(t);
  const unrelatedName = "验收注册人医疗器械有限公司 ";
  await owner.query(`
    UPDATE orth_governance.catalog_replay_row
    SET original_cells = jsonb_set(original_cells, '{G}', to_jsonb($2::text))
    WHERE kind = 'component' AND value = $1
  `, [productCode, unrelatedName]);
  const enterpriseUrl = (name: string) => base + "/api/v1/catalog/entities/enterprise/" + encodeURIComponent(name);
  const matchedRegistrant = await fetch(enterpriseUrl(unrelatedName));
  assert.equal(matchedRegistrant.status, 200);
  const registrant = await matchedRegistrant.json() as WebEntityArchive;
  assert.deepEqual(registrant.items.find(item => item.key.value === productCode)?.enterprise_roles, ["医疗器械注册人"]);
  assert.equal((await fetch(base + "/catalog/entities/enterprise/" + encodeURIComponent(unrelatedName))).status, 200);
  assert.equal((await search({ enterprise: unrelatedName.trim() })).items.find(item => item.key.value === productCode)?.enterprise,
    unrelatedName);
  const applicant = await (await fetch(enterpriseUrl("天津正天医疗器械有限公司"))).json() as WebEntityArchive;
  assert.deepEqual(applicant.items.find(item => item.key.value === productCode)?.enterprise_roles, ["申报企业"]);
  assert.ok(applicant.items.some(item => item.specification === "125mm" && item.enterprise_roles.includes("医保耗材企业")));
  const component = await archive("/component/gh-hd2024-1/" + productCode);
  assert.ok(component.enterprise_records.some(record => record.name === unrelatedName && record.role === "医疗器械注册人"));
});

test("同一已核验表结构的另一已发布批次也列入厂家档案", async (t) => {
  const { base, owner } = await start(t);
  const component = sample.components.find(item => item.key.value === productCode)!;
  const nextReplay = "f".repeat(64);
  const nextNamespace = "test-other-round";
  const nextReview = "c".repeat(64);
  const snapshot = { ...component, key: { namespace: nextNamespace, value: productCode },
    evidence: { ...component.evidence, sha256: nextReplay }, scope: { ...component.scope, round_id: "TEST-OTHER" } };
  await owner.query(`
    INSERT INTO orth_governance.catalog_replay (replay_id, parser_version, evidence_version, scope, supply_source, award_source)
    VALUES ($1, 'joint-catalog-xlsx/1', $1, '{}', jsonb_build_object('sha256', $1::text), '{}')
  `, [nextReplay]);
  await owner.query(`
    INSERT INTO orth_governance.catalog_review
      (review_id, replay_id, items, submitted_by, reviewed_at, reviewed_by, published_at, published_by)
    VALUES ($3, $1, jsonb_build_array(jsonb_build_object('kind', 'component', 'value', $2::text)),
      'test', now(), 'test', now(), 'test')
  `, [nextReplay, productCode, nextReview]);
  await owner.query(`
    INSERT INTO orth_governance.catalog_replay_row (replay_id, sheet_name, row_number, kind, value, original_cells, disposition)
    SELECT $1, sheet_name, row_number, kind, value, original_cells, disposition
    FROM orth_governance.catalog_replay_row WHERE replay_id <> $1 AND kind = 'component' AND value = $2
  `, [nextReplay, productCode]);
  await owner.query(`
    INSERT INTO orth_catalog.catalog_fact (kind, namespace, value, snapshot, review_id)
    VALUES ('component', $1, $2, $3, $4)
  `, [nextNamespace, productCode, snapshot, nextReview]);
  const url = base + "/api/v1/catalog/entities/enterprise/" + encodeURIComponent("天津正天医疗器械有限公司");
  const archiveResponse = await fetch(url);
  assert.equal(archiveResponse.status, 200);
  let docket = await archiveResponse.json() as WebEntityArchive;
  const items = [...docket.items];
  while (docket.next) {
    const response = await fetch(url + "?after=" + docket.next);
    assert.equal(response.status, 200);
    docket = await response.json() as WebEntityArchive;
    items.push(...docket.items);
  }
  assert.ok(items.some(item => item.key.namespace === nextNamespace && item.key.value === productCode));
});

test("当前查价用已核验旧医保码和旧证号定位并标注，失去当前关联后保留旧档案", async t => {
  let now = new Date("2026-11-29T02:00:00Z");
  const { search, archive } = await start(t, [], () => now);
  const fixture = sample.specifications.find(row => row.key.value === "7d1c83c1-da96-11e9-953f-fa163e0a8baf")!;
  const oldRegistration = "国械注准20173460995";
  const current = { view: "current", kind: "products", specification: "154mm" };
  const insurance = await search({ ...current, insurance: oldSupplyCode });
  assert.deepEqual(insurance.items.map(row => row.key), [fixture.key]);
  assert.deepEqual(insurance.items[0].historical_matches?.map(match => [match.kind, match.value]), [["insurance", oldSupplyCode]]);
  const certificate = await search({ ...current, q: oldRegistration });
  assert.deepEqual(certificate.items.map(row => row.key), [fixture.key]);
  assert.deepEqual(certificate.items[0].historical_matches?.map(match => [match.kind, match.value]), [["registration", oldRegistration]]);
  assert.match(certificate.items[0].historical_matches?.[0].source.location ?? "", /产品表/);
  const official = await search({ ...current, insurance: code });
  assert.equal(official.items[0].historical_matches, undefined);
  now = new Date("2030-01-01T02:00:00Z");
  assert.deepEqual((await search({ ...current, registration: oldRegistration })).items, []);
  assert.equal((await archive("/product_spec/" + fixture.key.namespace + "/" + fixture.key.value)).object.key.value, fixture.key.value);
});

test("档案默认只含当前价格，授权沿革按执行日区分状态并沿用旧报价编码", async t => {
  let now = new Date("2024-10-13T02:00:00Z");
  const { owner, appRole } = await start(t);
  const origin = "https://orth.example.test";
  const base = await httpBase(t, createApplicationApp(appRole, { origin, catalogNow: () => now }));
  const archiveUrl = "/api/v1/catalog/archive" + systemPath;
  const historyUrl = archiveUrl + "/price-history";
  const regionalId = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
  const key = issueWebKey();
  await owner.query(`
    WITH created AS (INSERT INTO orth_app.account(display_name) VALUES ('沿革读者') RETURNING account_id)
    INSERT INTO orth_app.web_key(account_id,key_digest) SELECT account_id,$1 FROM created`, [accountTokenDigest(key)]);
  const started = await fetch(base + "/api/v1/account/session", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ key })
  });
  assert.equal(started.status, 200);
  const cookie = started.headers.getSetCookie()[0].split(";")[0];
  const authorized = (path: string) => fetch(base + path, { headers: { cookie } });
  const history = async (path = historyUrl) => {
    const result = await authorized(path);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "private, no-store");
    return await result.json() as WebCatalogPriceHistory;
  };

  assert.equal((await fetch(base + historyUrl)).status, 401);
  const defaultArchive: WebCatalogArchive = await (await authorized(archiveUrl)).json();
  assert.deepEqual(defaultArchive.object.current_prices?.regional, []);
  assert.ok(!defaultArchive.price_records?.some(record => record.price_id === regionalId));
  assert.equal("price_history" in defaultArchive, false);

  const upcoming = (await history()).records.find(record => record.price_id === regionalId);
  assert.deepEqual([upcoming?.status, upcoming?.amount, upcoming?.unit, upcoming?.subject_kind, upcoming?.service_fee_basis],
    ["upcoming", "5896.00", "元/套", "kit_category", sample.prices.find(price => price.price_id === regionalId)?.service_fee_basis]);
  assert.match(upcoming?.source?.location ?? "", / · /);
  assert.ok(upcoming?.periods.some(period => period.region === "湖南省" && period.effective_from === "2024-10-15"));

  now = new Date("2024-10-14T16:00:00Z");
  assert.equal((await history()).records.find(record => record.price_id === regionalId)?.status, "current");
  now = new Date("2027-10-14T16:00:00Z");
  assert.equal((await history()).records.find(record => record.price_id === regionalId)?.status, "historical");
  const component = await history("/api/v1/catalog/archive/component/gh-hd2024-1/" + productCode + "/price-history");
  assert.equal(component.records.find(record => record.price_id === "cp_hb_gh_hd2024_1_9734")?.status, "unverified");

  await owner.query("UPDATE orth_app.web_access_group SET permissions = jsonb_set(permissions,'{price_history}','false') WHERE is_default");
  assert.equal((await authorized(historyUrl)).status, 403);
  assert.equal((await authorized(archiveUrl)).status, 200);
  const byId = await authorized("/api/v1/catalog/quotes/" + regionalId);
  assert.equal(byId.status, 200);
  const original = await byId.json();
  assert.equal(original.amount, "5896.00");
  assert.ok(original.attachment.location);
  assert.equal(original.published_versions, undefined);
});
