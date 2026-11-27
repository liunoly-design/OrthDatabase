import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { utils, write } from "xlsx";
import { test, type TestContext } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { httpBase } from "./catalog-integration.ts";
import { seedWebCatalog, sourceRows } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const registration = "国械注准20173130995";
const company = "天津正天医疗器械有限公司";
const di154 = "06921814268520";
const di125 = "06921814258644";
const old154 = "C03440210701011018840000657";
const current154 = "C03440110714145018840000015";
const keys = { 154: "5fe74b47-ef2d-4fd8-9335-974595d327bf", 125: "13cb40c7-1482-48c6-b89d-fc4d92346250" };
const auth = "Basic " + Buffer.from("operator:test-secret").toString("base64");

async function start(t: TestContext) {
  const db = await testDatabase(t);
  await db.migrate();
  await seedWebCatalog(db.owner, [...sourceRows, { sheet_name: "规格型号表", row_number: 99456, kind: "product_spec",
    value: "7d1c8d5a-da96-11e9-953f-fa163e0a8baf", original_cells: { Q: registration } }]);
  const { pool } = await db.login("orth_governance");
  const { pool: publisherPool } = await db.login("orth_publisher");
  const { pool: appRole } = await db.login("orth_application");
  const dataDir = await mkdtemp(join(tmpdir(), "orth-association-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const api = await httpBase(t, createGovernanceApi({ pool, publisherPool, dataDir,
    operator: { user: "operator", password: "test-secret" } }));
  const ops = await httpBase(t, createOperationsWeb(new URL(api + "/api/governance/v1/")));
  const app = await httpBase(t, createApplicationApp(appRole));
  const request = (path: string, body?: object, authenticated = true) => fetch(ops + "/ops/" + path, {
    headers: { ...(authenticated ? { authorization: auth } : {}),
      ...(body ? { "content-type": "application/json" } : {}) },
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined
  });
  async function get(response: Promise<Response>, status = 200) {
    const res = await response;
    const body = await res.text();
    assert.match(res.headers.get("content-type") ?? "", /application\/json/, res.status + " " + body.slice(0, 240));
    const data = JSON.parse(body);
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  async function ingest(size: 154 | 125, overrides: object = {}, publish = true) {
    const key = keys[size];
    // Minimal synthetic payload in the official vocabulary. Browser acceptance uses the archived official bytes.
    const payload = {
      zxxsdycpbs: size === 154 ? di154 : di125, cpbsbmtxmc: "GS1", zxxsdyzsydydsl: "1",
      cpmctymc: "髋关节假体", spmc: "股骨柄", ggxh: size + "mm,GB-6", cphhhbh: "C25810" + size,
      zczbhhzbapzbh: registration, ylqxzcrbarmc: company, deviceRecordKey: key,
      versionNumber: "6", versionTime: "2022-10-28", correctionNumber: "0", ...overrides
    };
    const batch = await get(request("udi/data/preflight", { kind: "detail", fileName: "test-detail.json",
      originalUrl: "https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=" + key,
      bytes: Buffer.from(JSON.stringify(payload)).toString("base64") }));
    assert.equal(batch.failed, 0);
    const record = batch.id + ".1";
    if (publish) await get(request("udi/data/records/" + record + "/confirm", {
      version: payload.versionNumber, evidenceChecked: true, note: "隔离接口测试数据"
    }));
    return record;
  }
  async function stageHistory(rows: string[][], notice: string) {
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([
      ["规格型号编号","部件编号","国家医保编码（27位）","国家医用耗材代码单件产品名称","二级分类",
        "医保规格","规格","型号","药监UDI码","注册证号"], ...rows
    ]), "规格型号表");
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([
      ["部件编号", "医疗器械注册人"], ["scope-collared-integration", company]
    ]), "产品表");
    const bytes = write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return get(request("nhsa/data/preflight", {
      kind: "history", version: "20261127", noticeUrl: "https://example.test/" + notice,
      originalUrl: "https://example.test/" + notice + ".xlsx", publisher: "隔离演练", title: "隔离测试工作簿",
      fileName: "simulation.xlsx", bytes: bytes.toString("base64")
    }));
  }
  const queue = (direction: string, query = "") =>
    get(request("associations/data/matters?direction=" + direction + query));
  const matter = (id: string) => get(request("associations/data/matters/" + id));
  const action = (id: string, body: object, status = 200) =>
    get(request("associations/data/matters/" + id + "/decision", body), status);
  const archivePath = (row: { kind: string; key: { namespace: string; value: string } }) =>
    "/api/v1/catalog/archive/" + [row.kind, row.key.namespace, row.key.value].map(encodeURIComponent).join("/");
  const search = (filters: Record<string, string>) =>
    get(fetch(app + "/api/v1/catalog/search?" + new URLSearchParams(filters)));
  return { db, pool, appRole, request, app, ingest, stageHistory, queue, matter, action, archivePath, search, get };
}

test("双向进入同一事项；确认后客户两行归一，原 ID、医保现旧码、DI 和旧档案回访后可撤销", async (t) => {
  const { app, ingest, queue, matter, action, archivePath, search, get, request } = await start(t);
  await ingest(154);
  const before = await search({ q: "GB-6 154" });
  assert.deepEqual(before.items.map((row: { kind: string }) => row.kind), ["product_spec", "udi"]);
  const [target, alias] = before.items;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=";
  const draftMaterial = async (row: { system_id: string }, version: string) => {
    const { target: materialTarget } = await get(request("materials/data/targets/" + row.system_id));
    return await get(request("materials/data/submissions", {
      target_id: materialTarget.system_id, target_revision: materialTarget.revision,
      kind: "manual", name: "review.png", version, content: png
    }), 201);
  };
  const approveMaterial = (id: string) => request("materials/data/submissions/" + id + "/publish", {
    confirmed: true, note: "复核当前独立对象适用范围"
  });
  const [original, pending] = await Promise.all([draftMaterial(target, "原品规"), draftMaterial(alias, "原 UDI")]);
  assert.equal((await approveMaterial(original.id)).status, 200);
  assert.equal((await fetch(app + archivePath(target) + "/materials/" + original.id)).status, 200);
  const nhsa = await queue("nhsa", "&q=" + old154);
  const udi = await queue("udi", "&q=" + di154);
  assert.equal(nhsa.items[0].id, udi.items[0].id);
  const item = await matter(nhsa.items[0].id);
  assert.equal(item.status, "pending");
  assert.equal(item.candidates[0].eligible, true);
  assert.equal(item.candidates[0].score, 100);
  const publish = { action: "publish", revision: item.revision, candidate: item.candidates[0].id, sourceRevision: item.candidates[0].revision, note: "三方原件已逐项核对" };
  const [release, retry] = await Promise.all([action(item.id, publish), action(item.id, publish)]);
  assert.deepEqual(retry, release);
  assert.equal((await matter(item.id)).events.length, 1);
  const filters: Record<string,string>[] = [{ q: "GB-6 154" }, { insurance: current154 }, { insurance: old154 },
    { di: di154 }, { system_id: alias.system_id }, { q: alias.system_id }, { system_id: target.system_id }];
  for (const filter of filters) {
    const result = await search(filter);
    assert.deepEqual(result.items.map((row: { system_id: string }) => row.system_id), [target.system_id], JSON.stringify(filter));
    assert.deepEqual(result.items[0].udi_di, [di154]);
    assert.deepEqual(result.items[0].national_price, target.national_price);
    assert.ok(!/score|review|raw|candidate|attachment/.test(JSON.stringify(result.items[0]).replaceAll('"candidates":[]', "")));
  }
  const dossier = await get(fetch(app + archivePath(alias)));
  assert.equal(dossier.object.system_id, target.system_id);
  assert.equal(dossier.object.manufacturer_reference, "C25810154");
  assert.deepEqual(dossier.object.historical_insurance, [old154]);
  const historic = await get(fetch(app + "/api/v1/catalog/entities/insurance/" + old154));
  assert.deepEqual(historic.record, { code: old154, status: "historical", current_codes: [current154] });
  assert.equal(historic.items[0].key.value, target.key.value);
  assert.equal(dossier.authority_records.nmpa[0].package_quantity, 1);
  const published = await matter(item.id);
  await action(item.id, { action: "revoke", revision: published.revision, note: "隔离环境复测撤销" });
  assert.deepEqual((await search({ q: "GB-6 154" })).items, before.items);
  assert.equal((await get(fetch(app + archivePath(alias)))).object.system_id, alias.system_id);
  assert.equal((await fetch(app + archivePath(target) + "/materials/" + original.id)).status, 404);
  assert.deepEqual(await get(approveMaterial(pending.id), 409), { error: "target_changed" });
});

test("不同规格、包装数量冲突及未独立核验只形成候选；可驳回、无匹配结案和补证重开", async (t) => {
  const { app, appRole, pool, ingest, queue, matter, action, search, request } = await start(t);
  await ingest(154, { zxxsdyzsydydsl: "5" });
  await ingest(125, {}, false);
  assert.equal((await request("associations", undefined, false)).status, 401);
  assert.equal((await request("associations/data/matters?direction=nhsa", undefined, false)).status, 401);
  assert.equal((await fetch(app + "/api/governance/v1/associations/matters")).status, 404);
  await assert.rejects(appRole.query("SELECT * FROM orth_governance.code_association_event"), { code: "42501" });
  await assert.rejects(pool.query("SELECT orth_catalog.decide_code_association(NULL,NULL,NULL,NULL,NULL,NULL,NULL)"), { code: "42501" });
  const q154 = await queue("nhsa", "&q=" + current154);
  const id = q154.items[0].id;
  const item = await matter(id);
  const [packed, nearby] = item.candidates;
  assert.equal(packed.score, 100);
  assert.equal(packed.eligible, false);
  assert.ok(packed.blockers.some((reason: string) => reason.includes("数量不一致")));
  assert.equal(nearby.eligible, false);
  assert.equal(nearby.checks.find((check: { field: string }) => check.field === "规格").state, "conflict");
  const publish = { action: "publish", revision: item.revision, candidate: packed.id,
    sourceRevision: packed.revision, note: "测试包装量拦截" };
  await action(id, publish, 409);
  await action(id, { action: "reject", revision: item.revision, note: " " }, 400);
  await action(id, { action: "reject", revision: item.revision, note: "包装数量与直接证明不一致" });
  assert.equal((await queue("udi", "&status=rejected&q=" + di154)).items[0].id, id);
  assert.equal((await search({ q: "GB-6 154" })).items.length, 2);
  assert.ok((await matter(id)).events.some((event: { note: string }) => event.note.includes("包装数量")));

  const q125 = await queue("nhsa", "&q=C03440210701011018840000653");
  const i125 = await matter(q125.items[0].id);
  assert.equal(i125.candidates[0].score, 100);
  assert.equal(i125.candidates[0].eligible, false);
  await action(i125.id, { action: "close", revision: i125.revision, note: "尚无已核验的对照登记" });
  await ingest(125);
  const closed = await matter(i125.id);
  assert.equal(closed.status, "closed");
  await action(i125.id, { action: "reopen", revision: closed.revision, note: "已完成药监公开详情核验" });
  const reopened = await matter(i125.id);
  const primary = reopened.candidates[0];
  assert.equal(primary.eligible, true);
  await action(reopened.id, { action: "publish", revision: reopened.revision, note: "核对 125 mm",
    candidate: primary.id, sourceRevision: primary.revision });
  for (const code of ["C03440110714145018840000011", "C03440210701011018840000653"]) {
    const result = await search({ insurance: code });
    assert.deepEqual(result.items.map((row: { udi_di: string[] }) => row.udi_di), [[di125]]);
  }
  assert.equal((await search({ q: "GB-6 154" })).items.length, 2);
});

test("同版重提幂等，写入错误与证据过期保留最后成功的归并", async (t) => {
  const { db, ingest, queue, matter, action, search } = await start(t);
  await ingest(154);
  const item = await matter((await queue("udi", "&q=" + di154)).items[0].id);
  const publish = (item: { revision: string; candidates: { id: string; revision: string }[] }) => ({
    action: "publish", revision: item.revision, candidate: item.candidates[0].id,
    sourceRevision: item.candidates[0].revision, note: "隔离用例核对三方证据"
  });
  const release = await action(item.id, publish(item));
  assert.deepEqual(await action(item.id, publish(await matter(item.id))), release);
  const before = await search({ q: "GB-6 154" });
  await ingest(154, { correctionNumber: "1" });
  const corrected = await matter(item.id);
  assert.equal(corrected.candidates[0].eligible, true);
  await db.owner.query(`CREATE FUNCTION orth_catalog.association_test_write_failure() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'isolated write failure'; END $$;
    CREATE TRIGGER association_test_write_failure BEFORE UPDATE OR DELETE ON orth_catalog.code_association
    FOR EACH ROW EXECUTE FUNCTION orth_catalog.association_test_write_failure()`);
  await action(item.id, publish(corrected), 503);
  await action(item.id, { action: "revoke", revision: corrected.revision, note: "隔离故障注入" }, 503);
  assert.deepEqual(await search({ q: "GB-6 154" }), before);
  await db.owner.query("DROP TRIGGER association_test_write_failure ON orth_catalog.code_association");

  // A synthetic correction supersedes the reviewed evidence. The pinned public version survives both a stale
  // request and a rejected replacement, while the original UDI entry retains its own current version.
  await ingest(154, { correctionNumber: "2", zxxsdyzsydydsl: "5" });
  const changed = await matter(item.id);
  assert.equal(changed.status, "published");
  assert.equal(changed.candidates[0].eligible, false);
  await action(item.id, publish(corrected), 409);
  await action(item.id, publish(changed), 409);
  assert.deepEqual(await search({ q: "GB-6 154" }), before);
  assert.ok((await matter(item.id)).events.some((event: { note: string }) => event.note === "write_failed"));
  await action(item.id, { action: "revoke", revision: changed.revision, note: "恢复独立范围" });
  assert.equal((await search({ q: "GB-6 154" })).items.length, 2);
});

test("有领型缺 DI 保留独立待核范围，预检原行不会被误指到其他事项，队列用游标续页", async (t) => {
  const { ingest, stageHistory, request, queue, matter, action, get, search } = await start(t);
  await ingest(125);
  // Shenzhen's official row is covered by the existing full-source regression. Here the
  // different scope and absent DI are exercised with invented 27-digit values in the supported intake layout.
  const collaredCode = "C" + "0".repeat(26);
  const rows = Array.from({ length: 25 }, (_, index) => [
    "test-spec-" + index, "scope-collared-integration", "C" + String(index).padStart(26, "0"),
    "髋关节假体-股骨柄", "测试分类", "005-有领型/无涂层/骨水泥型", "125mm", "GB-6", "", registration
  ]);
  const batch = await stageHistory(rows, "collared-fixture");
  assert.equal(batch.failed, 0);
  const originalRecord = batch.id + ".1";
  const preview = await queue("nhsa", "&record=" + originalRecord);
  assert.equal(preview.focus, null);
  assert.deepEqual(preview.items, []);
  await get(request("nhsa/data/batches/" + batch.id + "/confirm", {}));
  const raw = await queue("nhsa", "&record=" + originalRecord);
  assert.equal(raw.items.length, 1);
  const item = await matter(raw.focus);
  assert.match(item.anchor.scope, /有领型/);
  assert.deepEqual(item.anchor.codes, [collaredCode]);
  assert.equal(item.anchor.di, null);
  const candidate = item.candidates.find((row: { right: { di: string } }) => row.right.di === di125);
  assert.equal(candidate.score, 60);
  assert.equal(candidate.eligible, false);
  await action(item.id, { action: "publish", revision: item.revision, candidate: candidate.id,
    sourceRevision: candidate.revision, note: "隔离用例验证同名有领型不能归并" }, 409);
  assert.deepEqual((await search({ insurance: collaredCode })).items, []);
  const firstPage = await queue("nhsa");
  const first = await matter(firstPage.items[0].id);
  const before = await queue("nhsa", "&after=" + firstPage.next);
  await action(first.id, { action: "close", revision: first.revision, note: "验证稳定续页边界" });
  assert.deepEqual((await queue("nhsa", "&after=" + firstPage.next)).items, before.items);
});
