import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { WebCatalogArchive } from "../contracts/catalog-web-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { httpBase } from "./catalog-integration.ts";
import { seedWebCatalog, sourceRows } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const spec125 = "7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
const spec148 = "7d1cd76c-da96-11e9-953f-fa163e0a8baf";
const namespace = "gh-hd2024-1";
const objectPath = (value: string) => "/api/v1/catalog/archive/product_spec/" + namespace + "/" + value;
const auth = "Basic " + Buffer.from("reviewer:test-materials").toString("base64");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=", "base64");

async function start(t: TestContext) {
  const database = await testDatabase(t);
  await database.migrate();
  await seedWebCatalog(database.owner, [...sourceRows, {
    ...sourceRows[2], value: spec125, row_number: 99456,
    original_cells: { ...sourceRows[2].original_cells, F: "C03440210701011018840000653" }
  }, { ...sourceRows[2], value: spec148, row_number: 99465,
    original_cells: { ...sourceRows[2].original_cells, F: "C03440210701011018840000654" } }]);
  const [operator, publisher, application] = await Promise.all([
    database.login("orth_governance"), database.login("orth_publisher"), database.login("orth_application")
  ]);
  const governance = await httpBase(t, createGovernanceApi({
    pool: operator.pool, publisherPool: publisher.pool, dataDir: ".orth-data",
    operator: { user: "reviewer", password: "test-materials" }
  })) + governanceApiPath;
  const publicBase = await httpBase(t, createApplicationApp(application.pool));
  const operations = await httpBase(t, createOperationsWeb(new URL(governance + "/"), new URL(publicBase)));
  const ops = operations + "/ops/materials/data";
  const get = (path: string) => fetch(ops + path, { headers: { authorization: auth } });
  const post = (path: string, body: object) => fetch(ops + path, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const archive = async (value: string) => {
    const response = await fetch(publicBase + objectPath(value));
    assert.equal(response.status, 200);
    return await response.json() as WebCatalogArchive;
  };
  return { database, operator, application, governance, operations, publicBase, ops, get, post, archive };
}

test("产品文件在运营预览，确认后只从适用品规读取", async t => {
  const { get, post, archive, governance, publicBase, ops, application } = await start(t);
  const response = await get("/targets?q=GB-6%20125");
  assert.equal(response.status, 200);
  const { items: [target] } = await response.json();
  assert.deepEqual([target.key.value, target.specification], [spec125, "125mm"]);
  const proposal = {
    target_id: target.system_id, target_revision: target.revision, kind: "instructions", version: "2026-01",
    name: "使用说明书.png", content: png.toString("base64")
  };
  const created = await post("/submissions", proposal);
  assert.equal(created.status, 201, await created.clone().text());
  const preview = await created.json();
  assert.equal(preview.status, "draft");
  const path = objectPath(spec125) + "/materials/" + preview.id;
  assert.equal((await fetch(publicBase + path)).status, 404);
  assert.equal((await fetch(ops + "/submissions/" + preview.id + "/file")).status, 401);
  assert.equal((await fetch(governance + "/materials/submissions/" + preview.id + "/file")).status, 401);
  const file = await get("/submissions/" + preview.id + "/file");
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
  assert.deepEqual((await archive(spec125)).materials, []);
  const confirm = await post("/submissions/" + preview.id + "/publish", { note: "已对照本品规和公开版", confirmed: true });
  assert.equal(confirm.status, 200, await confirm.clone().text());
  const [publicFile] = (await archive(spec125)).materials;
  assert.deepEqual(publicFile, { id: preview.id, kind: "instructions", name: proposal.name, version: proposal.version });
  assert.deepEqual((await archive(spec148)).materials, []);
  assert.equal((await fetch(publicBase + objectPath(spec148) + "/materials/" + preview.id)).status, 404);
  const download = await fetch(publicBase + path);
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);

  const guestWeb = await httpBase(t, createApplicationApp(application.pool, { origin: "https://orth.example.test" }));
  const cookie = (await fetch(guestWeb)).headers.getSetCookie()[0].split(";")[0];
  const guest = (target: string) => fetch(guestWeb + target, { headers: { cookie } });
  assert.equal((await guest(objectPath(spec148) + "/materials/" + preview.id)).status, 404);
  assert.equal((await guest(objectPath(spec148))).status, 200);
  assert.equal((await guest(path)).status, 401);
});

test("证照和厂家按直接适用证据公开，医院只接受本院和精确对象的执行或采购事实", async t => {
  const { get, post, archive, publicBase, operator } = await start(t);
  const { items: [target] } = await (await get("/targets?q=GB-6%20125")).json();
  const { items: [other] } = await (await get("/targets?q=GB-6%20148")).json();
  const draftFields = { target_id: target.system_id, target_revision: target.revision,
    evidence_url: "https://example.test/record", evidence_reference: "第 1 页第 3 行",
    evidence_scope: "隔离演练：医院全称、本次采购与 GB-6 125mm 的逐项对应" };
  async function publish(body: object) {
    const response = await post("/submissions", { ...draftFields, ...body });
    assert.equal(response.status, 201, await response.clone().text());
    const { id } = await response.json();
    const decision = await post("/submissions/" + id + "/publish", { note: "已核对隔离演练记录的适用对象", confirmed: true });
    assert.equal(decision.status, 200, await decision.clone().text());
    return id as string;
  }
  const baseline = await archive(spec125);
  assert.deepEqual(baseline.certificates.map(x =>
    [x.number, x.product_name, x.version]), [["国械注准20173130995", "髋关节假体", null]]);
  assert.deepEqual(baseline.hospital_records, []);
  const certificate = { kind: "registration", number: "DEMO-REG-125", product_name: "演练注册产品名称",
    registrant: "演练注册人", version: "R1", status: "current", valid_from: "2026-01-01", valid_to: "2027-01-01" };
  const certificateId = await publish(certificate);
  const photo = await publish({ kind: "certificate-photo", version: "原件照片 V1", name: "演练.png", certificate_id: certificateId,
    content: png.toString("base64") });
  await publish({ kind: "enterprise", name: "演练生产企业", role: "生产企业" });
  const hospital = { kind: "hospital", name: "隔离演练医院", subject_code: "0000123", event: "purchase",
    date: "2026-02-02", amount_kind: "package", amount: "52600.00", record_reference: "演练采购包 001",
    evidence_hospital: "隔离演练医院", evidence_object_key: target.system_id };
  assert.equal((await post("/submissions", { ...draftFields, ...hospital, evidence_object_key: other.system_id })).status, 400);
  assert.equal((await post("/submissions", { ...draftFields, ...hospital, evidence_hospital: "其他医院" })).status, 400);
  assert.equal((await post("/submissions", { ...draftFields, ...hospital, unit: "元/件" })).status, 400);
  const announced = await post("/submissions", { ...draftFields, ...hospital,
    name: "烟台市中医医院", evidence_hospital: "烟台市中医医院", evidence_object_key: "11E#",
    evidence_url: "https://www.yantai.gov.cn/col/col43245/art/2026/art_29245ba4060c4ca0948f6e1974061dd8.html",
    evidence_reference: "序号 19", evidence_scope: "价格公示仅有 E 号规格和金额" });
  assert.equal(announced.status, 400);
  await publish(hospital);
  const { object, certificates, materials, enterprise_records, hospital_records } = await archive(spec125);
  assert.ok(object.registration.includes(certificate.number));
  assert.deepEqual(certificates.find(record => record.number === certificate.number), {
    number: certificate.number, product_name: certificate.product_name, registrant: "演练注册人",
    version: "R1", valid_from: "2026-01-01", valid_to: "2027-01-01", status: "current", source: null
  });
  assert.deepEqual(materials.map(record => record.certificate_version), ["R1"]);
  assert.deepEqual(enterprise_records.filter(record => record.name.startsWith("演练")).map(
    ({ name, role }) => [name, role]
  ).sort(), [["演练注册人", "医疗器械注册人"], ["演练生产企业", "生产企业"]]);
  assert.deepEqual(hospital_records, [{ name: hospital.name, subject_code: "0000123", event: "purchase",
    date: "2026-02-02", amount: "52600.00", amount_kind: "package", unit: null }]);
  assert.doesNotMatch(JSON.stringify(hospital_records), /example.test|证据|采购包 001/);
  const query = new URLSearchParams({ registration: certificate.number, certificate: certificate.product_name });
  const result = await (await fetch(publicBase + "/api/v1/catalog/search?" + query)).json();
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].key.value, spec125);
  query.set("registration", "国械注准20173130995");
  assert.equal((await (await fetch(publicBase + "/api/v1/catalog/search?" + query)).json()).items.length, 0);
  const registrationQuery = new URLSearchParams({ object_kind: target.kind, object_namespace: namespace, object_value: spec125 });
  const registrationRoute = "/api/v1/catalog/entities/registration/" + certificate.number;
  const registrationRecord = await (await fetch(publicBase + registrationRoute + "?" + registrationQuery)).json();
  assert.equal(registrationRecord.certificate.version, "R1");
  assert.equal(registrationRecord.items[0].key.value, spec125);
  registrationQuery.set("object_value", spec148);
  assert.equal((await fetch(publicBase + registrationRoute + "?" + registrationQuery)).status, 404);
  const maker = await (await fetch(publicBase + "/api/v1/catalog/entities/enterprise/" + encodeURIComponent("演练生产企业"))).json();
  assert.deepEqual(maker.items.map((item: { key: { value: string }; enterprise_roles: string[] }) =>
    [item.key.value, item.enterprise_roles]), [[spec125, ["生产企业"]]]);
  assert.deepEqual((await archive(spec148)).hospital_records, []);
  assert.equal((await archive(spec148)).certificates.some(record => record.number === certificate.number), false);
  await publish({ ...certificate, version: "R2" });
  assert.equal((await fetch(publicBase + objectPath(spec125) + "/materials/" + photo)).status, 404);
  const executionId = await publish({ ...hospital, event: "execution", record_reference: "隔离执行通知 004",
    public_source_url: "https://example.test/public", public_source_title: "隔离演练已批准出处",
    date: "2026-03-02", amount_kind: "unit", unit: "元/件", amount: "210.00" });
  assert.deepEqual((await archive(spec125)).hospital_records[0], {
    name: hospital.name, subject_code: "0000123", event: "execution", date: "2026-03-02",
    amount: "210.00", amount_kind: "unit", unit: "元/件",
    source: { url: "https://example.test/public", title: "隔离演练已批准出处", location: "" }
  });
  await assert.rejects(operator.pool.query(`
    INSERT INTO orth_governance.dossier_submission
      (id,object_kind,namespace,value,target_revision,kind,slot,business,evidence,submitted_by)
    SELECT gen_random_uuid(),object_kind,namespace,value,target_revision,kind,slot,business || '{"unit":123}'::jsonb,evidence,'test'
    FROM orth_governance.dossier_submission WHERE id = $1
  `, [executionId]), { code: "23514" });
  await publish({ ...certificate, number: "国械注准20173130995", product_name: "隔离纠正版证书名称" });
  const staleName = new URLSearchParams({ insurance: "C03440110714145018840000011", certificate: "髋关节假体" });
  assert.deepEqual((await (await fetch(publicBase + "/api/v1/catalog/search?" + staleName)).json()).items, []);
  staleName.set("certificate", "隔离纠正版证书名称");
  assert.equal((await (await fetch(publicBase + "/api/v1/catalog/search?" + staleName)).json()).items[0].key.value, spec125);
  const generic = await (await fetch(publicBase + "/api/v1/catalog/entities/registration/" +
    encodeURIComponent("国械注准20173130995"))).json();
  assert.equal(generic.product_name, null);
});

test("拒绝损坏与缺失文件，驳回和旧版始终不可公开读取", async t => {
  const { application, get, post, archive, publicBase } = await start(t);
  const { items: [target] } = await (await get("/targets?q=GB-6%20125")).json();
  const base = { target_id: target.system_id, target_revision: target.revision, kind: "manual",
    name: "产品手册.png", version: "V1" };
  const contents = png.toString("base64");
  const create = async (version: string) => {
    const response = await post("/submissions", { ...base, version, content: contents });
    assert.equal(response.status, 201, await response.clone().text());
    return await response.json() as { id: string };
  };
  const publish = (id: string) => post("/submissions/" + id + "/publish", { note: "核对资料对象与适用版本", confirmed: true });
  const filePath = (id: string) => publicBase + objectPath(spec125) + "/materials/" + id;
  assert.equal((await post("/submissions", base)).status, 400);
  const truncated = await post("/submissions", { ...base, content: png.subarray(0, 57).toString("base64") });
  assert.deepEqual(await truncated.json(), { error: "invalid_file" });
  assert.equal((await post("/submissions", { ...base, target_revision: "0".repeat(32), content: contents })).status, 409);
  const rejected = await create("驳回试验");
  assert.equal((await post("/submissions/" + rejected.id + "/publish", { note: "缺少公开确认" })).status, 400);
  assert.equal((await post("/submissions/" + rejected.id + "/reject", { note: "申请超出公开范围" })).status, 200);
  assert.equal((await publish(rejected.id)).status, 409);
  assert.equal((await fetch(filePath(rejected.id))).status, 404);
  const first = await create("V1");
  assert.equal((await publish(first.id)).status, 200);
  assert.equal((await publish(first.id)).status, 200);
  const stale = await create("V3");
  const next = await create("V2");
  const [replace, retry] = await Promise.all([publish(next.id), publish(next.id)]);
  assert.equal(replace.status, 200);
  assert.equal(retry.status, 200);
  assert.equal((await publish(stale.id)).status, 409);
  const oldAgain = await create("V1");
  assert.equal((await publish(oldAgain.id)).status, 409);
  assert.equal((await fetch(filePath(first.id))).status, 404);
  assert.equal((await fetch(filePath(stale.id))).status, 404);
  assert.equal((await fetch(filePath(next.id))).status, 200);
  assert.deepEqual((await archive(spec125)).materials.map(item => item.version), ["V2"]);
  await assert.rejects(application.pool.query("SELECT content FROM orth_governance.dossier_submission"), { code: "42501" });
  await assert.rejects(application.pool.query("SELECT orth_catalog.decide_dossier(NULL,NULL,NULL,NULL)"), { code: "42501" });
});
