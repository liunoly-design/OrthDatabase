import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import type { WebCatalogArchive, WebCatalogSearch } from "../contracts/catalog-web-v1.d.ts";
import { httpBase } from "./catalog-integration.ts";
import { seedWebCatalog } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const detailKey = "13cb40c7-1482-48c6-b89d-fc4d92346250";
const di = "06921814258644";
const registration = "国械注准20173130995";
const authorization = "Basic " + Buffer.from("operator:test-secret").toString("base64");
const officialDetail = (deviceKey: string) => `https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=${deviceKey}`;

// Public export vocabulary and string types from the Tianjin Zhengtian detail.
// Nested and PI examples exercise a populated shape without retaining contact data.
const device = {
  zxxsdycpbs: di, cpbsbmtxmc: "GS1", cpbsfbrq: "2020-08-20", zxxsdyzsydydsl: "1",
  cpmctymc: "髋关节假体", spmc: "股骨柄", ggxh: "125mm,GB-6", cphhhbh: "C25810125",
  flbm: "13-04-01", zczbhhzbapzbh: registration, ylqxzcrbarmc: "天津正天医疗器械有限公司",
  tyshxydm: "91120110746653833R", deviceRecordKey: detailKey, versionNumber: "6", versionTime: "2022-10-28",
  versionStauts: "更新", correctionNumber: "0",
  packingInfoList: [{ bzcpbs: "16921814258641", cpbzjb: "盒", bznhxyjcpbssl: "5", bznhxyjbzcpbs: di }],
  storageInfoList: [{ cchcztj: "湿度", zdz: "30", zgz: "70", jldw: "%" }],
  lotNumber: "PRIVATE-PI-EXAMPLE", companyContactList: [{ qylxryx: "test-contact@example.org" }]
};

const detail = (raw: object = device, deviceKey = detailKey) => ({
  kind: "detail", originalUrl: officialDetail(deviceKey), fileName: "detail.json",
  bytes: Buffer.from(JSON.stringify(raw)).toString("base64")
});

async function start(t: TestContext) {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool } = await db.login("orth_governance");
  const { pool: publisherPool } = await db.login("orth_publisher");
  const { pool: appRole } = await db.login("orth_application");
  const baseDir = await mkdtemp(join(tmpdir(), "orth-udi-test-"));
  const dataDir = join(baseDir, ".orth-data", "attachments");
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const api = await httpBase(t, createGovernanceApi({ pool, publisherPool, dataDir,
    operator: { user: "operator", password: "test-secret" } }));
  const ops = await httpBase(t, createOperationsWeb(new URL(api + "/api/governance/v1/")));
  const app = await httpBase(t, createApplicationApp(appRole));
  const request = (path: string, body?: object, authenticated = true) => fetch(ops + "/ops/udi/data" + path, {
    headers: { ...(authenticated ? { authorization } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined
  });
  async function search(filters: Record<string, string> = {}) {
    const response = await fetch(app + "/api/v1/catalog/search?" + new URLSearchParams(filters));
    assert.equal(response.status, 200);
    return await response.json() as WebCatalogSearch;
  }
  return { request, search, appRole, app, ops, db, pool, publisherPool };
}

test("运营预检保留公开 JSON 的前导零、版本、包装和嵌套字段，可回查原件", async (t) => {
  const { request, appRole, ops } = await start(t);
  const shell = await fetch(ops + "/ops/udi", { headers: { authorization } });
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /药监 UDI/);
  assert.equal((await request("/preflight", detail(), false)).status, 401);
  const response = await request("/preflight", detail());
  assert.equal(response.status, 200);
  const batch = await response.json();
  assert.equal(batch.total, 1);
  assert.equal(batch.failed, 0);
  const page = await (await request("/records?batch=" + batch.id + "&di=" + di)).json();
  assert.equal(page.total, 1);
  assert.equal(page.rows[0].di, di);
  assert.equal(page.rows[0].raw, undefined);
  const record = await (await request("/records/" + page.rows[0].id)).json();
  assert.equal(record.raw.versionNumber, "6");
  assert.equal(record.raw.zxxsdycpbs, di);
  assert.deepEqual(record.raw.storageInfoList, device.storageInfoList);
  assert.deepEqual(record.raw.packingInfoList, device.packingInfoList);
  assert.equal(record.business.packages[0].quantity, 5);
  assert.equal(record.business.manufacturer_reference, "C25810125");
  assert.match(record.location, /公示详情/);
  assert.equal((await request("/batches/" + batch.id + "/original", undefined, false)).status, 401);
  const original = await request("/batches/" + batch.id + "/original");
  assert.equal(await original.text(), JSON.stringify(device));
  assert.equal((await (await request("/preflight", detail())).json()).id, batch.id);
  await assert.rejects(appRole.query("SELECT raw FROM orth_governance.udi_record"), { code: "42501" });

  const numeric = await (await request("/preflight", detail({ ...device, zxxsdycpbs: Number(di) }))).json();
  assert.equal(numeric.failed, 1);
  const mismatched = await (await request("/preflight", detail(device, "5fe74b47-ef2d-4fd8-9335-974595d327bf"))).json();
  assert.equal(mismatched.failed, 1);
});

test("独立核验和确认后公开 DI 与包装，医保、UDI 和价格各守对象范围", async (t) => {
  const { request, search, app, appRole, db, pool } = await start(t);
  await seedWebCatalog(db.owner);
  const code = "C03440110714145018840000011";
  const pending = await (await request("/preflight", detail())).json();
  const records = await (await request("/records?batch=" + pending.id)).json();
  const id = records.rows[0].id;
  const confirm = { evidenceChecked: true, version: "6", note: "逐项与药监公开详情核对 DI、型号规格和版本" };
  assert.equal((await search({ di })).items.length, 0);
  assert.deepEqual((await search({ insurance: code })).items[0].udi_di, []);
  assert.equal((await request(`/records/${id}/confirm`, confirm, false)).status, 401);
  assert.equal((await request(`/records/${id}/confirm`, { ...confirm, evidenceChecked: false })).status, 400);
  assert.equal((await request(`/records/${id}/confirm`, { ...confirm, version: "7" })).status, 409);
  const responses = await Promise.all([request(`/records/${id}/confirm`, confirm), request(`/records/${id}/confirm`, confirm)]);
  assert.ok(responses.every(response => response.status === 200));
  const [{ systemId }, repeat] = await Promise.all(responses.map(response => response.json()));
  assert.match(systemId, /^udi_[a-f0-9]{32}$/);
  assert.equal(repeat.systemId, systemId);
  assert.equal((await (await request("/records/" + id)).json()).status, "published");
  const [row] = (await search({ q: "GB-6 125", di, kind: "products", manufacturer: "C25810" })).items;
  assert.equal(row.system_id, systemId);
  assert.equal(row.name, "髋关节假体");
  assert.equal(row.specification, "125mm,GB-6");
  assert.equal(row.manufacturer_reference, "C25810125");
  assert.deepEqual(row.registration, [registration]);
  assert.deepEqual(row.insurance, []);
  assert.deepEqual(row.udi_di, [di]);
  assert.deepEqual([row.national_price.candidates, row.alliance_price, row.latest_provincial_price, row.highest_provincial_price],
    [[], null, null, null]);
  assert.equal((await search({ q: "GB-6 125" })).items.filter(value => value.kind === "product_spec" || value.kind === "udi").length, 2);
  assert.equal((await search({ di, insurance: code })).items.length, 0);
  assert.equal((await search({ di, kind: "system" })).items.length, 0);
  assert.equal((await search({ di: device.packingInfoList[0].bzcpbs })).items[0].system_id, systemId);
  assert.equal((await search({ system_id: systemId })).items[0].system_id, systemId);
  assert.equal((await search({ q: "正天", enterprise: "另一家" })).items.length, 0);
  const url = app + "/api/v1/catalog/archive/udi/nmpa/" + systemId;
  const archive = await (await fetch(url)).json() as WebCatalogArchive;
  assert.deepEqual(archive.authority_records.nmpa[0].packages, [
    { di: "16921814258641", level: "盒", quantity: 5, child_di: di }
  ]);
  assert.equal(archive.authority_records.nmpa[0].version, "6");
  assert.equal(archive.authority_records.nmpa[0].package_quantity, 1);
  assert.equal(archive.authority_records.nmpa[0].issuer, "GS1");
  assert.doesNotMatch(JSON.stringify(archive), /PRIVATE-PI|test-contact|storageInfoList|lotNumber|reviewNote|sha256|\/ops\/udi/);
  assert.equal((await fetch(app + "/ops/udi/data/records/" + id)).status, 404);
  await assert.rejects(appRole.query("SELECT * FROM orth_catalog.udi_publication"), { code: "42501" });
  await assert.rejects(pool.query("SELECT orth_catalog.publish_udi($1,1,'6','test','test')", [pending.id]), { code: "42501" });

  const conflict = await (await request("/preflight", detail({ ...device, cphhhbh: "SAME-VERSION-CONFLICT" }))).json();
  assert.equal((await request(`/records/${conflict.id}.1/confirm`, confirm)).status, 409);
  assert.equal((await (await fetch(url)).json()).object.manufacturer_reference, "C25810125");
  const newerKey = "5fe74b47-ef2d-4fd8-9335-974595d327bf";
  const newer = await (await request("/preflight", detail({ ...device, deviceRecordKey: newerKey,
    versionNumber: "7", cphhhbh: "", packingInfoList: [] }, newerKey))).json();
  assert.equal((await (await request(`/records/${newer.id}.1/confirm`, { ...confirm, version: "7" })).json()).systemId, systemId);
  assert.equal((await request(`/records/${id}/confirm`, confirm)).status, 409);
  const revised = await (await fetch(url)).json() as WebCatalogArchive;
  assert.equal(revised.authority_records.nmpa[0].version, "7");
  assert.equal(revised.object.manufacturer_reference, null);
  assert.deepEqual(revised.authority_records.nmpa[0].packages, []);
  assert.equal((await (await request("/records/" + id)).json()).business.version, "6");
});

test("已留档的同一版本等价 JSON 复用系统 ID 并记录本次确认", async (t) => {
  const { request } = await start(t);
  const first = await (await request("/preflight", detail())).json();
  const second = await (await request("/preflight", detail({ ...device, lotNumber: "另一次导出中的内部字段" }))).json();
  const confirm = { evidenceChecked: true, version: "6", note: "核对同一公开登记版本" };
  const firstReview = await (await request(`/records/${first.id}.1/confirm`, confirm)).json();
  const replayReview = await (await request(`/records/${second.id}.1/confirm`, confirm)).json();
  assert.equal(firstReview.systemId, replayReview.systemId);
  const row = await (await request(`/records/${second.id}.1`)).json();
  assert.equal(row.status, "published");
  assert.equal(row.reviewNote, confirm.note);
});

function storedZip(name: string, content: string) {
  const file = Buffer.from(name);
  const payload = Buffer.from(content);
  const checksum = crc32(payload);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(file.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + file.length, 12);
  end.writeUInt32LE(local.length + file.length + payload.length, 16);
  return Buffer.concat([local, file, payload, central, file, end]);
}

test("官方包清单必须与原 ZIP 的选定设备、成员和序号逐项一致", async (t) => {
  const { request, search, ops } = await start(t);
  const member = "official-device.xml";
  const raw = { zxxsdycpbs: di, cpbsbmtxmc: "GS1", cpmctymc: "髋关节假体",
    ylqxzcrbarmc: "天津正天医疗器械有限公司", deviceRecordKey: detailKey, versionNumber: "6" };
  const xml = "<device>" + Object.entries(raw).map(([key, value]) => `<${key}>${value}</${key}>`).join("") + "</device>";
  const zip = storedZip(member, "<devices>" + xml + "</devices>");
  const archiveSha256 = createHash("sha256").update(zip).digest("hex");
  const advertisedMd5 = createHash("md5").update(zip).digest("hex");
  const pack = (selection: object, md5 = advertisedMd5) => {
    const manifest = { format: "nmpa-udi-package/1", release: "2026-11-01", archiveSha256,
      advertisedMd5: md5, records: [selection] };
    return { kind: "package", originalUrl: "https://udid.nmpa.gov.cn/attachments/attachment/download.html?path=ABCD",
      fileName: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest)).toString("base64") };
  };
  const selection = { member, ordinal: 1, device: raw };
  assert.equal((await request("/preflight", pack(selection))).status, 409);
  const upload = (digest: string, auth = true) => fetch(ops + "/ops/udi/data/originals/" + digest, {
    method: "PUT", headers: { ...(auth ? { authorization } : {}), "content-type": "application/zip" }, body: new Uint8Array(zip)
  });
  assert.equal((await upload(archiveSha256, false)).status, 401);
  assert.equal((await upload("a".repeat(64))).status, 409);
  assert.equal((await upload(archiveSha256)).status, 204);
  assert.equal((await request("/preflight", pack(selection, "a".repeat(32)))).status, 409);
  assert.equal((await request("/preflight", pack({ ...selection, ordinal: 2 }))).status, 409);
  assert.equal((await request("/preflight", pack({ ...selection, device: { ...raw, cpmctymc: "其他产品" } }))).status, 409);
  const response = await request("/preflight", pack(selection));
  assert.equal(response.status, 200);
  const batch = await response.json();
  assert.equal(batch.total, 1);
  assert.equal(batch.failed, 0);
  const id = batch.id + ".1";
  const found = await (await request("/records/" + id)).json();
  assert.deepEqual(found.raw, raw);
  assert.equal(found.location, "official-device.xml · device 第 1 条");
  assert.deepEqual(Buffer.from(await (await request(`/batches/${batch.id}/archive`)).arrayBuffer()), zip);
  const review = { evidenceChecked: true, version: "6", note: "发布仍需独立官方详情" };
  assert.equal((await request(`/records/${id}/confirm`, review)).status, 409);
  assert.deepEqual((await search({ di })).items, []);
});

test("关键词及货号条件优先显示完整命中", async (t) => {
  const { request, search } = await start(t);
  const versions = [device, { ...device, deviceRecordKey: "other-public-record", zxxsdycpbs: "06921814268520",
    cphhhbh: "C25810125-衍生规格", packingInfoList: [] }];
  const confirmation = { evidenceChecked: true, version: "6", note: "排序验收已核对两件" };
  for (const version of versions) {
    const batch = await (await request("/preflight", detail(version, version.deviceRecordKey))).json();
    assert.equal((await request(`/records/${batch.id}.1/confirm`, confirmation)).status, 200);
  }
  const scenarios: Record<string, string>[] = [{ q: "C25810125" }, { manufacturer: "C25810125" }];
  for (const filters of scenarios) {
    const result = await search(filters);
    assert.deepEqual(result.items.map(item => item.manufacturer_reference), ["C25810125", "C25810125-衍生规格"]);
  }
  assert.deepEqual((await search({ di: "6921814" })).items, []);
  assert.equal((await search({ q: "6921814" })).items.length, 2);
});
