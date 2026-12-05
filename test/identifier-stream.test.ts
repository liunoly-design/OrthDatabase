import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { WebCatalogArchive, WebCatalogSearch, WebEntityArchive } from "../contracts/catalog-web-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { importUdiArchive } from "../src/udi-source-worker.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const exec = promisify(execFile);
const hash = (contents: string, algorithm = "sha256") => createHash(algorithm).update(contents).digest("hex");
const di = "00000000000127";
const packDi = "00000000000136";
const deviceKey = "MA.156.original-device-key-127";
const code = "C03999999999999999990000007";
const weakCode = "C03999999999999999990000008";
const device = {
  deviceRecordKey: deviceKey, zxxsdycpbs: di, cpbsbmtxmc: "GS1", zxxsdyzsydydsl: "1",
  cpmctymc: "测试植入件", ggxh: "A-1 / 5mm", zczbhhzbapzbh: "国械注准测试1", ylqxzcrbarmc: "测试注册人",
  versionNumber: "1", ybbm: code, versionTime: "2026-11-01", versionStauts: "新增", correctionNumber: "0",
  packingList: JSON.stringify({ packing: { bzcpbs: packDi, cpbzjb: "盒", bznhxyjcpbssl: "5", bznhxyjbzcpbs: di } })
};
const observation = {
  code, udi_di: di, product_name: device.cpmctymc, company: device.ylqxzcrbarmc,
  registration_number: device.zczbhhzbapzbh, model_specification: device.ggxh,
  package_scope: "最小销售单元", package_quantity: "1", amount: "15.00"
};

test("流式标识档案保留文本码、原件和更正，按包装与品规证据形成关联", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const [worker, governance, publisher, application] = await Promise.all([
    db.login("orth_worker"), db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const path = await mkdtemp(join(tmpdir(), "orth-identifier-"));
  const input = join(path, "input");
  const dataDir = join(path, "archive");
  await mkdir(input);
  t.after(() => rm(path, { recursive: true, force: true }));
  const api = await httpBase(t, createApplicationApp(application.pool, { origin: "https://orth.example.test" }));
  const gov = await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "operator", password: "test-secret" } }));
  const auth = { authorization: "Basic " + Buffer.from("operator:test-secret").toString("base64") };

  async function stage(parser: string, version: string, value: Record<string, string>, member?: string) {
    const base = parser.replaceAll("/", "-") + "-" + version;
    const raw = "Retained original " + base;
    const fileName = base + (member ? ".zip" : ".json");
    const recordName = base + ".ndjson";
    const manifestName = join(input, base + "-manifest.json");
    const position = member ? { member, record: 7 } : { page: 2, row: 3 };
    const rows = JSON.stringify({ position, fields: Object.entries(value) }) + "\n";
    const url = (parser.startsWith("nmpa") ? "https://udi.nmpa.gov.cn/" : "https://code.nhsa.gov.cn/") + base;
    const manifest = { format: "orth-stream-intake/1", parserVersion: parser,
      source: { name: fileName, sha256: hash(raw), ...(member && { officialMd5: hash(raw, "md5") }),
        url, version, publisher: "测试发布主体", scope: "第 2 页原始范围" },
      shard: { id: "test", first: 1, last: 1, member }, records: { name: recordName, sha256: hash(rows) } };
    await Promise.all([
      writeFile(join(input, fileName), raw), writeFile(join(input, recordName), rows),
      writeFile(manifestName, JSON.stringify(manifest))
    ]);
    const run = async () => JSON.parse((await exec(process.execPath, ["src/start-catalog-worker.ts", "--stream-intake", manifestName, input], {
      env: { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir }
    })).stdout) as { id: string; imported: number; replayed: boolean };
    return { ...(await run()), run, raw };
  }

  async function approve(id: string) {
    const result = await publisher.pool.query("SELECT orth_catalog.review_identifier_stream($1, '复核人', '逐项复核原件与对账') AS ok", [id]);
    assert.equal(result.rows[0].ok, true);
  }
  async function searchPage(filters: Record<string, string>) {
    const res = await fetch(api + "/api/v1/catalog/search?" + new URLSearchParams(filters));
    assert.equal(res.status, 200);
    return await res.json() as WebCatalogSearch;
  }
  async function search(filters: Record<string, string>) {
    return (await searchPage(filters)).items;
  }
  const entityPath = (value: string) => "/api/v1/catalog/entities/insurance/" + value;
  async function entity(value: string, cookie = "") {
    const res = await fetch(api + entityPath(value), { headers: { cookie }, redirect: "manual" });
    assert.equal(res.status, 200);
    return await res.json() as Extract<WebEntityArchive, { kind: "insurance" }>;
  }
  async function guestCookie() {
    const root = await fetch(api + "/");
    const cookie = root.headers.getSetCookie().find(item => item.startsWith("__Host-orth_web_guest="));
    assert.ok(cookie);
    return cookie.split(";")[0];
  }

  const full = await stage("nmpa-udi-full/1", "2026-11-01", device, "part1.xml");
  const page = await stage("nmpa-udi-page/1", "2026-11-02", { deviceRecordKey: deviceKey, primaryDeviceId: di });
  const weak = await stage("nhsa-27-observation/1", "2026-11-03", {
    ...observation, code: weakCode, udi_di: "", package_scope: "", package_quantity: ""
  });
  const strong = await stage("nhsa-27-observation/1", "2026-11-04", observation);
  assert.equal(full.imported, 1);
  const replay = await full.run();
  assert.deepEqual([replay.id, replay.imported, replay.replayed], [full.id, 1, true]);
  assert.equal((await search({ di })).length, 0);
  assert.equal((await searchPage({ insurance: weakCode })).insurance_archive_code, undefined);
  assert.equal((await fetch(api + entityPath(code))).status, 404);
  await assert.rejects(application.pool.query("SELECT * FROM orth_governance.identifier_stream_record"), { code: "42501" });
  await assert.rejects(worker.pool.query("SELECT orth_catalog.review_identifier_stream($1, 'worker', 'note')", [full.id]), { code: "42501" });
  await assert.rejects(application.pool.query("SELECT * FROM orth_catalog.udi_stream_current"), { code: "42501" });

  await approve(full.id);
  await approve(page.id);
  await approve(weak.id);
  let [result] = await search({ di, view: "current" });
  const stable = result.system_id;
  assert.deepEqual(result.udi_di, [di]);
  assert.deepEqual(result.insurance, []);
  assert.equal((await search({ di: di.replace(/^0+/, "") })).length, 0);
  assert.equal((await search({ di: packDi }))[0].system_id, stable);
  const weakSearch = await searchPage({ insurance: weakCode });
  assert.equal(weakSearch.insurance_archive_code, weakCode);
  assert.deepEqual(weakSearch.items, []);
  const weakArchive = await entity(weakCode, await guestCookie());
  assert.equal(weakArchive.items.length, 0);
  assert.equal(weakArchive.record.status, "observed");
  assert.equal(weakArchive.observations?.[0].source.location, "第 2 页第 3 行");

  await approve(strong.id);
  await approve(strong.id);
  [result] = await search({ q: code });
  assert.equal(result.system_id, stable);
  assert.deepEqual(result.insurance, [code]);
  assert.equal((await entity(code, await guestCookie())).items[0].key.value, stable);
  const archivePath = "/api/v1/catalog/archive/udi/nmpa/" + stable;
  const cookie = await guestCookie();
  const archiveRes = await fetch(api + archivePath, { headers: { cookie }, redirect: "manual" });
  assert.equal(archiveRes.status, 200);
  assert.equal(archiveRes.headers.get("cache-control"), "private, no-store");
  const archive = await archiveRes.json() as WebCatalogArchive;
  assert.equal(archive.authority_records.nhsa[0].code, code);
  assert.deepEqual(archive.authority_records.nmpa[0].packages, [{ di: packDi, child_di: di, level: "盒", quantity: 5 }]);
  assert.equal((await fetch(api + entityPath(code), { headers: { cookie }, redirect: "manual" })).status, 401);

  const correction = await stage("nmpa-udi-incremental/1", "2026-11-05",
    { ...device, correctionNumber: "1", correctionTime: "2026-11-05 10:01:02", tsrq: "2026-11-30" }, "day.zip/part2.xml");
  await approve(correction.id);
  assert.equal((await search({ system_id: stable }))[0].system_id, stable);
  const current = await (await fetch(api + archivePath, { headers: { cookie } })).json() as WebCatalogArchive;
  assert.equal(current.authority_records.nmpa[0].correction, "1");
  assert.equal(current.authority_records.nmpa[0].retirement_date, "2026-11-30");
  assert.match(current.authority_records.nmpa[0].source.location, /day\.zip\/part2\.xml · device #7/);

  const mismatch = await stage("nhsa-27-observation/1", "2026-11-06", { ...observation, package_quantity: "2" });
  await approve(mismatch.id);
  assert.deepEqual((await search({ di }))[0].insurance, []);
  const compared = `${gov}${governanceApiPath}/replay/stream/batches/${mismatch.id}`;
  const review = await (await fetch(compared + "/rows?status=review", { headers: auth })).json();
  assert.match(review.rows[0].reason, /包装/);
  assert.match((await (await fetch(compared + "/rows/1", { headers: auth })).json()).prior_batch_id, /^[a-f0-9]{64}$/);
  const original = await fetch(compared + "/files/source", { headers: auth });
  assert.equal(await original.text(), mismatch.raw);
  assert.equal((await fetch(compared + "/files/source")).status, 401);

  const sameRank = await stage("nmpa-udi-incremental/1", "2026-11-07",
    { ...device, correctionNumber: "1", cpmctymc: "互斥的同序号原值" }, "part3.xml");
  await approve(sameRank.id);
  assert.equal((await search({ di })).length, 0);
  const conflict = await governance.pool.query("SELECT prior_batch_id FROM orth_governance.identifier_stream_conflicts_v1 WHERE batch_id = $1", [sameRank.id]);
  assert.equal(conflict.rows[0].prior_batch_id, correction.id);
  const newer = await stage("nmpa-udi-incremental/1", "2026-11-08", { ...device, versionNumber: "2" }, "part4.xml");
  await approve(newer.id);
  assert.equal((await search({ di }))[0].system_id, stable);

  const releaseDate = "2026-11-08";
  const archiveName = "UDID_FULL_RELEASE_20261108.zip";
  const xml = join(input, `UDID_FULL_DOWNLOAD_PART1_Of_1_${releaseDate}.xml`);
  const { packingList: _oldPackaging, ...fields } = device;
  const fullFields = { ...fields, versionNumber: "3", versionTime: releaseDate, cpbsfbrq: "2026-11-01" };
  await writeFile(xml, '<udid><header type="FULL" frequency="monthly"><downloadFilePart>1</downloadFilePart>' +
    '<downloadFileTotalParts>1</downloadFileTotalParts><numberRkeyecordXML>1</numberRkeyecordXML>' +
    '<numberRecordsDatabase>1</numberRecordsDatabase><creationDate>2026-11-08 01:10:00</creationDate></header><devices><device>' +
    Object.entries(fullFields).map(([k, v]) => `<${k}>${v}</${k}>`).join("") +
    `<packingList><packing><bzcpbs>${packDi}</bzcpbs><cpbzjb>盒</cpbzjb>` +
    `<bznhxyjcpbssl>5</bznhxyjcpbssl><bznhxyjbzcpbs>${di}</bznhxyjbzcpbs></packing></packingList></device></devices></udid>`);
  const archiveFile = join(input, archiveName);
  await exec("zip", ["-q", "-j", archiveFile, xml]);
  const bytes = await readFile(archiveFile);
  const batch = await importUdiArchive(worker.pool, dataDir, input, {
    kind: "full", date: releaseDate, file: archiveName,
    original_url: "https://udi.nmpa.gov.cn/attachments/attachment/download.html?path=A1",
    sha256: createHash("sha256").update(bytes).digest("hex"), md5: createHash("md5").update(bytes).digest("hex")
  }, "流式回归");
  const { rows: [{ publication }] } = await publisher.pool.query(
    "SELECT orth_catalog.switch_udi_production('publish',$1,NULL,'复核人','核验整包',NULL) AS publication", [batch.batch_id]);
  assert.ok(publication.release_id);

  const legacyAfterCutover = await stage("nmpa-udi-incremental/1", "2026-11-09", { ...device, versionNumber: "4" }, "part5.xml");
  const rejected = await publisher.pool.query(
    "SELECT orth_catalog.review_identifier_stream($1,'复核人','尝试从旧分片发布') AS allowed", [legacyAfterCutover.id]);
  assert.equal(rejected.rows[0].allowed, false);
  assert.equal((await legacyAfterCutover.run()).replayed, true);
  assert.equal((await search({ di }))[0].system_id, stable);
  const exact = await (await fetch(api + "/api/v1/catalog/udi/lookup?di=" + packDi, { headers: { cookie } })).json();
  assert.equal(exact.release_id, publication.release_id);
  assert.equal(exact.items[0].device.version, "3");
  assert.equal(exact.items[0].system_id, stable);
  assert.equal(exact.items[0].association_status, "pending_review");
  assert.deepEqual(exact.items[0].reported_nhsa_27, [code]);
  const sourceAfterCutover = await entity(code, await guestCookie());
  assert.equal(sourceAfterCutover.observations?.length, 3);
  assert.ok(sourceAfterCutover.observations?.some(item => item.source.location.includes(releaseDate)));

  const staged = await governance.pool.query(
    "SELECT complete,reviewed_at FROM orth_governance.identifier_stream_batch WHERE batch_id=$1", [legacyAfterCutover.id]);
  assert.deepEqual(staged.rows, [{ complete: true, reviewed_at: null }]);
});
