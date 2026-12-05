import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { attachmentPath } from "../src/attachments.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import type {
  UdiSourceAssociationCandidate, UdiSourceLookup, UdiSourcePublication, UdiSourceReceipt
} from "../contracts/udi-source-v1.d.ts";
import fixture from "../samples/udi-source-v1.json" with { type: "json" };
import { httpBase } from "./catalog-integration.ts";
import { withMiniPreview } from "./mini-preview.ts";
import { testDatabase } from "./postgres.ts";

const originalDirectory = process.env.ORTH_TEST_UDI_ARCHIVES;
const authorization = "Basic " + Buffer.from("reviewer:test-password").toString("base64");
const baseDi = "06941397814938";
const cartonDi = "26941397814932";

test("UDI 小样本以真实原包通过入库、批次对账、权限发布和 DI 查询", {
  skip: !originalDirectory && "Set ORTH_TEST_UDI_ARCHIVES to the directory with both official ZIP archives"
}, async (t) => {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool: governance } = await db.login("orth_governance");
  const { pool: publisher } = await db.login("orth_publisher");
  const { pool: appRole } = await db.login("orth_application");
  const dataDir = await mkdtemp(join(tmpdir(), "orth-udi-source-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const api = await httpBase(t, createGovernanceApi({ pool: governance, publisherPool: publisher,
    dataDir, operator: { user: "reviewer", password: "test-password" } })) + governanceApiPath + "/udi";
  const app = await httpBase(t, createApplicationApp(appRole));
  const candidate = fixture.expected.association_candidate as UdiSourceAssociationCandidate;
  async function post(path: string, body: object, expected = 200, authenticated = true) {
    const response = await fetch(api + path, {
      method: "POST", headers: { "content-type": "application/json", ...(authenticated ? { authorization } : {}) },
      body: JSON.stringify(body)
    });
    const json = await response.json();
    assert.equal(response.status, expected, JSON.stringify(json));
    return json;
  }
  async function loadSample(source: typeof fixture.base | typeof fixture.day, shaOverride?: string) {
    await copyFile(resolve(originalDirectory!, source.archive), attachmentPath(dataDir, source.sha256, "zip"));
    const manifest = {
      format: "nmpa-udi-package/1", release: "2026-11-01", archiveSha256: source.sha256,
      advertisedMd5: source.md5, records: source.records,
      ...("nested_archive" in source ? { nestedArchive: source.nested_archive,
        nestedSha256: shaOverride ?? source.nested_sha256 } : {})
    };
    return await post("/preflight", {
      kind: "package", originalUrl: source.official_url, fileName: "udi-source-sample.json",
      bytes: Buffer.from(JSON.stringify(manifest)).toString("base64")
    }, shaOverride ? 409 : 200);
  }
  async function lookup(di: string): Promise<UdiSourceLookup> {
    const result = await fetch(app + "/api/v1/catalog/udi/lookup?" + new URLSearchParams({ scope: "sample", di }));
    assert.equal(result.status, 200);
    return result.json();
  }
  const pending = await lookup(baseDi);
  assert.equal(pending.status, "not_found");
  assert.equal(pending.release_id, null);
  const baseline = await loadSample(fixture.base);
  assert.equal(baseline.failed, 0);
  const baseInput = { scope: "sample", batch_id: baseline.id, base_release_id: null };
  const preview: UdiSourceReceipt = await post("/source-releases/preview", baseInput);
  assert.equal(preview.selected_count, 5);
  assert.deepEqual(preview.counts, fixture.expected.base_counts);
  assert.equal((await lookup(baseDi)).status, "not_found");
  const approval = { evidence_checked: true, note: "已核对真实小样本与原件" };
  await post("/source-releases", { ...baseInput, ...approval }, 401, false);
  await assert.rejects(governance.query("SELECT orth_catalog.publish_udi_source_sample($1,NULL,'reviewer','note')",
    [baseline.id]), { code: "42501" });
  await assert.rejects(appRole.query("SELECT raw FROM orth_governance.udi_record"), { code: "42501" });
  const accepted: UdiSourcePublication = await post("/source-releases", { ...baseInput, ...approval });
  assert.deepEqual(accepted.receipt, preview);
  const matched = await lookup(cartonDi);
  assert.equal(matched.status, "matched");
  assert.equal(matched.release_id, accepted.release_id);
  assert.equal(matched.items[0].matched_kind, "package");
  assert.equal(matched.items[0].device.di, baseDi);
  assert.deepEqual(matched.items[0].device.packages.map(pack => [pack.di, pack.child_di, pack.quantity]), [
    ["16941397814935", baseDi, 10], [cartonDi, "16941397814935", 10]
  ]);
  assert.match(matched.items[0].device.source.location, /PART1230_Of_1281.*1866/);
  await withMiniPreview(app, async ({ open, scanResult, settle, requested }) => {
    const path = "/pages/catalog/index?mode=udi";
    const { view, share } = await open(path + "&scope=sample");
    scanResult({ result: `]d201${cartonDi}10SIMULATED-BATCH` });
    view.querySelector("#udi-scan")!.dispatchEvent("tap");
    await settle();
    assert.equal(new URL(requested()!).searchParams.get("di"), cartonDi);
    assert.match(view.dom?.textContent ?? "", /命中包装 DI.*26941397814932.*06941397814938/s);
    assert.match(view.dom?.textContent ?? "", /PART1230_Of_1281.*1866/s);
    const sharedPath = path + "&di=" + cartonDi + "&scope=sample";
    assert.equal(share(), sharedPath);
    assert.match((await open(sharedPath)).view.dom?.textContent ?? "", /命中包装 DI/);
  });
  const zhengtian = (await lookup(candidate.di)).items[0];
  assert.equal(zhengtian.device.di, candidate.di);
  assert.deepEqual(zhengtian.reported_nhsa_27, []);
  assert.equal(candidate.status, "pending_review");
  assert.equal(candidate.price_cell, "AA9734");

  await loadSample(fixture.day, "0".repeat(64));
  const updateBatch = await loadSample(fixture.day);
  const updateInput = { scope: "sample", batch_id: updateBatch.id, base_release_id: accepted.release_id };
  const update: UdiSourceReceipt = await post("/source-releases/preview", updateInput);
  assert.deepEqual(update.counts, fixture.expected.day_counts);
  assert.ok(update.rows.every(row => row.location.startsWith(fixture.day.nested_archive + " / ") &&
    !row.review_associations));
  const changedDi = fixture.day.records.filter(row => row.device.versionNumber === "2")
    .map(row => row.device.zxxsdycpbs);
  assert.equal(changedDi.length, 2);
  for (const di of changedDi) assert.equal((await lookup(di)).items[0].device.version, "1");
  const updated: UdiSourcePublication = await post("/source-releases", { ...updateInput, ...approval });
  assert.notEqual(updated.release_id, accepted.release_id);
  assert.deepEqual(await post("/source-releases", { ...updateInput, ...approval }), updated);
  await post("/source-releases", { ...baseInput, ...approval }, 409);
  for (const di of changedDi) {
    const found = await lookup(di);
    assert.equal(found.release_id, updated.release_id);
    assert.equal(found.items[0].device.version, "2");
    assert.match(found.items[0].device.source.location, /UDID_DAY_UPDATE_20261101\.zip \/ UDID_INCREMENTAL_DOWNLOAD_PART1/);
  }
  assert.deepEqual((await lookup(cartonDi)).items, matched.items);

  // The actual daily update changes only version metadata. Exercise a changed association basis separately.
  const { rows: [{ id: changedBasisBatch }] } = await db.owner.query<{ id: string }>(`
    WITH sample AS (
      INSERT INTO orth_governance.udi_batch
        (kind,version,original_url,file_name,sha256,archive_sha256,archive_md5,mapping,operator_name,total,failed)
      SELECT kind,version,original_url,file_name,repeat('a',64),archive_sha256,archive_md5,mapping,operator_name,1,0
      FROM orth_governance.udi_batch WHERE id=$1 RETURNING id
    ), locator AS (
      INSERT INTO orth_governance.udi_record
        (batch_id,ordinal,location,raw,business,issues,version_order,correction_order)
      SELECT s.id,1,r.location,r.raw || jsonb_build_object('ggxh','变更的型号规格'),r.business,r.issues,3,0
      FROM sample s CROSS JOIN orth_governance.udi_record r
      WHERE r.batch_id=$1 AND r.raw->>'zxxsdycpbs'=$2
      RETURNING batch_id
    )
    SELECT batch_id AS id FROM locator
  `, [updateBatch.id, changedDi[0]]);
  const changedBasis: UdiSourceReceipt = await post("/source-releases/preview",
    { scope: "sample", batch_id: changedBasisBatch, base_release_id: updated.release_id });
  assert.equal(changedBasis.rows[0].outcome, "changed");
  assert.equal(changedBasis.rows[0].review_associations, true);
});
