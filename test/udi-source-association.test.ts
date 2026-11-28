import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { UdiSourceAssociationLookup } from "../contracts/udi-source-association-v1.d.ts";
import type { UdiSourceLookup, UdiSourcePublication, UdiSourceReceipt } from "../contracts/udi-source-v1.d.ts";
import fixture from "../samples/udi-source-v1.json" with { type: "json" };
import { createApplicationApp } from "../src/application/app.ts";
import { attachmentPath } from "../src/attachments.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { mapUdiDevice, udiMapping } from "../src/udi-mapping.ts";
import { httpBase } from "./catalog-integration.ts";
import { seedWebCatalog, sourceRows } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const candidate = fixture.expected.association_candidate;
const device = fixture.base.records.find(row => row.device.zxxsdycpbs === candidate.di)!.device;
const attachment = process.env.ORTH_TEST_UDI_ARCHIVES;
const detailPath = process.env.ORTH_TEST_UDI_GB6_DETAIL;
const authorization = "Basic " + Buffer.from("reviewer:test-password").toString("base64");
const detailUrl = "https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=";
const approval = { evidence_checked: true, note: "按原始记录核对来源及包装" };

test("T4 经 #30 复核从 GB-6 125mm 的 DI 查湖北码、原口径部件报价，按来源版本转待核和恢复", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  await seedWebCatalog(db.owner, [...sourceRows, { sheet_name: "规格型号表", row_number: 99456,
    kind: "product_spec", value: "7d1c8d5a-da96-11e9-953f-fa163e0a8baf",
    original_cells: { F: candidate.nhsa_27, N: "125mm", O: "GB-6", P: candidate.di, Q: device.zczbhhzbapzbh } }]);
  const { pool: governance } = await db.login("orth_governance");
  const { pool: publisher } = await db.login("orth_publisher");
  const { pool: appRole } = await db.login("orth_application");
  const dataDir = await mkdtemp(join(tmpdir(), "orth-udi-source-association-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const api = await httpBase(t, createGovernanceApi({ pool: governance, publisherPool: publisher,
    dataDir, operator: { user: "reviewer", password: "test-password" } })) + governanceApiPath;
  const app = await httpBase(t, createApplicationApp(appRole));

  async function request(origin: string, path: string, body?: object, expected = 200, auth = origin === api) {
    const res = await fetch(origin + path, {
      headers: { ...(auth ? { authorization } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      method: body ? "POST" : undefined, body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data));
    return data;
  }

  // T4 can run from the T1 sample alone. With the original archives, the same
  // test also uses the real preflight for both official releases.
  async function sampleBatch(sample: typeof fixture.base | typeof fixture.day) {
    if (!attachment) {
      return controlledBatch(sample.records.map(row => row.device), sample.official_url);
    }
    await copyFile(join(attachment, sample.archive), attachmentPath(dataDir, sample.sha256, "zip"));
    const bytes = Buffer.from(JSON.stringify({
      format: "nmpa-udi-package/1", release: "2026-11-01", archiveSha256: sample.sha256, advertisedMd5: sample.md5,
      records: sample.records,
      ...("nested_archive" in sample ? { nestedArchive: sample.nested_archive, nestedSha256: sample.nested_sha256 } : {})
    })).toString("base64");
    const batch = await request(api, "/udi/preflight", { kind: "package",
      originalUrl: sample.official_url, fileName: "udi-source-sample.json", bytes });
    assert.equal(batch.failed, 0);
    return batch.id;
  }

  async function controlledBatch(devices: object[], url = fixture.day.official_url) {
    const records = devices.map(raw => mapUdiDevice(raw, "T4 受控来源记录",
      { title: "T4 受控夹具", url, location: "T4 受控来源记录" }));
    assert.ok(records.every(row => row.issues.length === 0));
    const hash = createHash("sha256").update(JSON.stringify(devices)).digest("hex");
    const { rows: [{ id }] } = await db.owner.query<{ id: string }>(`
      INSERT INTO orth_governance.udi_batch
        (kind,version,original_url,file_name,sha256,archive_sha256,archive_md5,mapping,operator_name,total,failed)
      VALUES ('package','2026-11-01',$1,'controlled-fixture.json',$2,$2,repeat('0',32),$3,'test',$4,0)
      RETURNING id
    `, [url, hash, udiMapping, records.length]);
    for (const [index, row] of records.entries()) {
      await db.owner.query(`
        INSERT INTO orth_governance.udi_record
          (batch_id,ordinal,location,raw,business,issues,version_order,correction_order)
        VALUES ($1,$2,$3,$4,$5,'[]',$6,$7)
      `, [id, index + 1, row.location, row.raw, row.business, row.versionOrder, row.correctionOrder]);
    }
    return id;
  }

  const releaseInput = (batch_id: string, base_release_id: string | null) => ({ scope: "sample", batch_id, base_release_id });
  async function publishSource(batch: string, before: string | null): Promise<UdiSourcePublication> {
    return request(api, "/udi/source-releases", { ...releaseInput(batch, before), ...approval });
  }

  async function approveDetail(bytes: Buffer, version: string, recordKey = device.deviceRecordKey) {
    const detail = await request(api, "/udi/preflight", { kind: "detail", originalUrl: detailUrl + recordKey,
      fileName: "gb6-detail.json", bytes: bytes.toString("base64") });
    assert.equal(detail.failed, 0);
    await request(api, "/udi/records/" + detail.id + ".1/confirm",
      { version, evidenceChecked: true, note: "核对独立详情的版本和最小销售单元" });
  }

  const sourcePath = (operation: "lookup" | "associations", di: string) =>
    "/api/v1/catalog/udi/" + operation + "?" + new URLSearchParams({ scope: "sample", di });
  async function associations(di = candidate.di): Promise<UdiSourceAssociationLookup> {
    return request(app, sourcePath("associations", di));
  }
  async function lookup(di = candidate.di): Promise<UdiSourceLookup> {
    return request(app, sourcePath("lookup", di));
  }

  const queuePath = "/associations/matters?direction=nhsa&q=" + candidate.nhsa_27;
  const componentPricePath = "/api/v1/catalog/quotes/" + candidate.component_price_id;
  async function checkDirectPrice() {
    const quote = await request(app, componentPricePath);
    assert.equal(quote.subject_kind, "component");
    assert.equal(quote.amount, "2600.00");
    assert.equal(quote.unit, null);
    assert.equal(quote.effective_from, null);
    assert.ok(quote.objects.every((object: { kind: string }) => object.kind === "component"));
    const origin = await request(api, "/prices/" + candidate.component_price_id + "/origin");
    assert.match(JSON.stringify(origin), new RegExp(candidate.price_cell));
    const legacy = await request(app, "/api/v1/prices/" + candidate.legacy_price_id);
    assert.equal(legacy.price_id, candidate.legacy_price_id);
    assert.equal(legacy.subject_kind, "kit_category");
  }

  // T2 owns the rollback API. Exercise the T1 head handoff directly in this
  // isolated database, including the same transactional visibility boundary.
  async function switchHead(release: string) {
    await db.owner.query("UPDATE orth_catalog.udi_source_head SET release_id=$1 WHERE scope='sample'", [release]);
  }

  assert.equal((await associations()).release_id, null);
  const base = await publishSource(await sampleBatch(fixture.base), null);
  assert.deepEqual(base.receipt.counts, fixture.expected.base_counts);
  const initial = (await lookup()).items[0];
  assert.equal(initial.record_key, device.deviceRecordKey);
  assert.equal(initial.device.model_specification, "125mm,GB-6");
  assert.deepEqual(initial.reported_nhsa_27, []);
  assert.deepEqual((await associations()).associations, []);
  await checkDirectPrice();
  const { items: [pending] } = await request(api, queuePath);
  assert.equal(pending.status, "pending");
  const matterPath = "/associations/matters/" + pending.id;
  const detail = detailPath ? await readFile(detailPath) : Buffer.from(JSON.stringify(device));
  await approveDetail(detail, device.versionNumber);

  async function approveAssociation(path = matterPath) {
    const matter = await request(api, path);
    const selected = matter.candidates.find((item: { eligible: boolean }) => item.eligible);
    assert.ok(selected);
    const body = { action: "publish", revision: matter.revision, candidate: selected.id,
      sourceRevision: selected.revision, note: "按湖北原行及药监当前登记核对完整标识和包装" };
    await request(api, path + "/decision", body, 401, false);
    const approved = await request(api, path + "/decision", body);
    assert.deepEqual(await request(api, path + "/decision", body), approved);
  }

  await approveAssociation();
  const published = await associations();
  assert.equal(published.release_id, base.release_id);
  const [linked] = published.associations;
  assert.equal(published.associations.length, 1);
  assert.equal(linked.record_key, device.deviceRecordKey);
  assert.deepEqual(linked.nhsa_27, [candidate.nhsa_27]);
  assert.deepEqual((await request(app, "/api/v1" + linked.specification.href)).object.key, linked.specification.key);
  const [price] = linked.component_prices.filter(quote => quote.price_id === candidate.component_price_id);
  assert.equal(price.href, "/catalog/quotes/" + candidate.component_price_id);
  assert.equal(price.api_href, componentPricePath);
  assert.equal(price.subject_kind, "component");
  assert.equal(price.amount, "2600.00");
  assert.deepEqual([price.unit, price.pack_quantity, price.effective_from, price.effective_to], [null, null, null, null]);
  assert.doesNotMatch(JSON.stringify(published), /pending|score|event_seq|sha256|\/ops\//);
  assert.deepEqual((await associations(candidate.di.slice(1))).associations, []);
  assert.deepEqual((await associations("26941397814932")).associations, []);
  await assert.rejects(appRole.query("SELECT * FROM orth_governance.udi_source_association_review"), { code: "42501" });
  await assert.rejects(governance.query("UPDATE orth_catalog.udi_source_head SET release_id = release_id"), { code: "42501" });

  const day = await publishSource(await sampleBatch(fixture.day), base.release_id);
  assert.deepEqual(day.receipt.counts, fixture.expected.day_counts);
  assert.ok(day.receipt.rows.every(row => !row.review_associations));
  assert.deepEqual(await associations(), { ...published, release_id: day.release_id });

  await switchHead(base.release_id);
  const initialReview = await request(api, matterPath);
  await request(api, matterPath + "/decision", { action: "revoke", revision: initialReview.revision, note: "受控撤销" });
  assert.deepEqual((await associations()).associations, []);
  const revoked = await request(api, matterPath);
  await request(api, matterPath + "/decision", { action: "reopen", revision: revoked.revision, note: "重新核对相同证据" });
  await approveAssociation();
  await switchHead(day.release_id);
  assert.deepEqual(await associations(), { ...published, release_id: day.release_id });

  const metadataOnly = { ...device, correctionNumber: "1", correctionRemark: "受控夹具更新版本注记" };
  const metadata = await publishSource(await controlledBatch([metadataOnly]), day.release_id);
  assert.equal(metadata.receipt.rows[0].outcome, "changed");
  assert.equal(metadata.receipt.rows[0].review_associations, false);
  assert.deepEqual(await associations(), { ...published, release_id: metadata.release_id });

  const packDi = "16921814258641";
  const changed = { ...device, versionNumber: "7", zxxsdyzsydydsl: "5",
    packingInfoList: [{ bzcpbs: packDi, cpbzjb: "盒", bznhxyjcpbssl: "5", bznhxyjbzcpbs: candidate.di }] };
  const changedBatch = await controlledBatch([changed]);
  const preview: UdiSourceReceipt = await request(api, "/udi/source-releases/preview", releaseInput(changedBatch, metadata.release_id));
  assert.equal(preview.rows[0].review_associations, true);
  assert.deepEqual((await associations()).associations, published.associations);
  const changedRelease = await publishSource(changedBatch, metadata.release_id);
  assert.equal(changedRelease.release_id, (await associations()).release_id);
  assert.deepEqual((await associations()).associations, []);
  assert.equal((await lookup(packDi)).items[0].matched_kind, "package");
  assert.deepEqual((await associations(packDi)).associations, []);
  assert.equal((await request(api, queuePath)).items[0].udi_source_status, "pending");
  assert.equal((await request(api, matterPath)).udi_source_review.release_id, changedRelease.release_id);
  await checkDirectPrice();

  const client = await db.owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE orth_catalog.udi_source_head SET release_id=$1 WHERE scope='sample'", [metadata.release_id]);
    assert.equal((await client.query("SELECT * FROM orth_catalog.udi_source_associations_v1")).rowCount, 1);
    assert.deepEqual((await associations()).associations, []);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }

  // A new release reintroducing the old values still needs a fresh decision.
  const renewed = { ...device, versionNumber: "8" };
  const renewedRelease = await publishSource(await controlledBatch([renewed]), changedRelease.release_id);
  assert.equal(renewedRelease.receipt.rows[0].review_associations, true);
  assert.deepEqual((await associations()).associations, []);
  await approveDetail(Buffer.from(JSON.stringify(renewed)), renewed.versionNumber);
  await approveAssociation();
  assert.deepEqual(await associations(), { ...published, release_id: renewedRelease.release_id });

  // The same lookup key also occurs as a package of another official record.
  const competing = { ...fixture.base.records[1].device, packingList: { packing: [
    { bzcpbs: candidate.di, cpbzjb: "箱", bznhxyjcpbssl: "4", bznhxyjbzcpbs: fixture.base.records[1].device.zxxsdycpbs }
  ] }, versionNumber: "2", ybbm: candidate.nhsa_27 };
  const conflict = await publishSource(await controlledBatch([competing]), renewedRelease.release_id);
  const collision = await lookup();
  assert.equal(collision.status, "ambiguous");
  assert.deepEqual(collision.items.map(item => item.matched_kind).sort(), ["device", "package"]);
  assert.deepEqual(await associations(), { ...published, release_id: conflict.release_id, associations: [] });
  assert.deepEqual((await associations(competing.zxxsdycpbs)).associations, []);
  const conflictingReview = (await request(api, matterPath)).udi_source_review;
  assert.equal(conflictingReview.status, "pending");
  assert.deepEqual(conflictingReview.matches.map((match: { matched_kind: string }) => match.matched_kind).sort(),
    ["device", "package"]);

  await switchHead(renewedRelease.release_id);
  assert.deepEqual((await associations()).associations, published.associations);
  const shortCode = { ...renewed, correctionNumber: "1", ybbm: candidate.nhsa_27.slice(0, 20) };
  const partial = await publishSource(await controlledBatch([shortCode]), renewedRelease.release_id);
  assert.equal(partial.receipt.rows[0].review_associations, true);
  await approveDetail(Buffer.from(JSON.stringify(shortCode)), shortCode.versionNumber);
  await approveAssociation();
  assert.deepEqual((await associations()).associations, []);
  assert.equal((await request(api, queuePath)).items.length, 1);
  assert.equal((await request(api, matterPath)).udi_source_review.status, "pending");
  await switchHead(renewedRelease.release_id);
  assert.deepEqual((await associations()).associations, published.associations);

  await switchHead(changedRelease.release_id);
  assert.deepEqual((await associations()).associations, []);
  await switchHead(metadata.release_id);
  assert.deepEqual(await associations(), { ...published, release_id: metadata.release_id });
  await switchHead(day.release_id);
  assert.deepEqual(await associations(), { ...published, release_id: day.release_id });
  assert.equal((await request(api, matterPath)).udi_source_review.status, "published");
  await checkDirectPrice();

  // A full code can cover two separately evidenced specifications. Use a
  // controlled copy of the published 154mm row with the same workbook code.
  await db.owner.query(`
    UPDATE orth_catalog.catalog_fact
    SET snapshot = jsonb_set(snapshot, '{identifiers}', (
      SELECT jsonb_agg(CASE WHEN item->>'scheme' = 'nhsa_27'
        THEN jsonb_set(item, '{value}', to_jsonb($1::text)) ELSE item END ORDER BY position)
      FROM jsonb_array_elements(snapshot->'identifiers') WITH ORDINALITY AS refs(item, position)
    ))
    WHERE kind='product_spec' AND namespace='gh-hd2024-1'
      AND value='7d1c83c1-da96-11e9-953f-fa163e0a8baf'
  `, [candidate.nhsa_27]);
  const otherSize = { ...device, deviceRecordKey: "5fe74b47-ef2d-4fd8-9335-974595d327bf",
    zxxsdycpbs: "06921814268520", ggxh: "154mm,GB-6", cphhhbh: "C25810154", ybbm: candidate.nhsa_27 };
  const sharedCode = await publishSource(await controlledBatch([otherSize]), day.release_id);
  await approveDetail(Buffer.from(JSON.stringify(otherSize)), otherSize.versionNumber, otherSize.deviceRecordKey);
  const { items: [secondMatter] } = await request(api, queuePath + "&status=pending");
  assert.equal(secondMatter.specification, "154mm");
  assert.deepEqual((await associations(otherSize.zxxsdycpbs)).associations, []);
  await approveAssociation("/associations/matters/" + secondMatter.id);
  const [secondLink] = (await associations(otherSize.zxxsdycpbs)).associations;
  assert.deepEqual(secondLink.nhsa_27, [candidate.nhsa_27]);
  assert.notDeepEqual(secondLink.specification.key, linked.specification.key);
  assert.deepEqual(await associations(), { ...published, release_id: sharedCode.release_id });

  const priorReview = await request(api, matterPath);
  await request(api, matterPath + "/decision", { action: "revoke", revision: priorReview.revision, note: "撤销关联核验" });
  await switchHead(base.release_id);
  assert.deepEqual((await associations()).associations, []);
  await checkDirectPrice();
});
