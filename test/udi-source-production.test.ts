import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { UdiProductionAssociationTransition, UdiSourceLookup } from "../contracts/udi-source-v1.d.ts";
import fixture from "../samples/udi-source-v1.json" with { type: "json" };
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { importUdiArchive } from "../src/udi-source-worker.ts";
import { httpBase } from "./catalog-integration.ts";
import { withMiniPreview } from "./mini-preview.ts";
import { testDatabase } from "./postgres.ts";

const exec = promisify(execFile);
const day = "2026-11-01";
const nextDay = "2026-11-02";
const oldDi = fixture.day.records[1].device.zxxsdycpbs;
const newDi = "06000000000001";
const operator = { user: "udi-reviewer", password: "test-only" };
const authorization = "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64");

function xml(name: string, value: unknown): string {
  if (Array.isArray(value)) return value.map(child => xml(name, child)).join("");
  const body = typeof value === "object" && value !== null
    ? Object.entries(value).map(([key, child]) => xml(key, child)).join("")
    : String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<${name}>${body}</${name}>`;
}

async function packageFixture(directory: string, kind: "full" | "day", date: string, devices: object[], options: {
  advertised?: number; partCount?: number; declared?: number;
} = {}) {
  const full = kind === "full";
  const packed = date.replaceAll("-", "");
  const file = `UDID_${full ? "FULL_RELEASE" : "DAY_UPDATE"}_${packed}.zip`;
  const member = `UDID_${full ? "FULL" : "INCREMENTAL"}_DOWNLOAD_PART1_Of_${options.partCount ?? 1}_${date}.xml`;
  const header = {
    downloadFilePart: 1, downloadFileTotalParts: options.partCount ?? 1, numberRkeyecordXML: options.declared ?? devices.length,
    numberRecordsDatabase: options.advertised ?? devices.length, creationDate: date + (full ? " 01:15:00" : " 23:30:00")
  };
  const xmlPath = join(directory, member);
  await writeFile(xmlPath, `<udid><header type="${full ? "FULL" : "DELTA_INCREMENTAL"}" frequency="${full ? "monthly" : "daily"}">` +
    Object.entries(header).map(([key, value]) => xml(key, value)).join("") + "</header><devices>" + xml("device", devices) + "</devices></udid>");
  await rm(join(directory, file), { force: true });
  await exec("zip", ["-q", "-j", join(directory, file), xmlPath]);
  return archiveFixture(directory, kind, date, file);
}

async function archiveFixture(directory: string, kind: "full" | "day", date: string, file: string,
  nested?: { file: string; sha: string }) {
  const bytes = await readFile(join(directory, file));
  const hash = (algorithm: string) => createHash(algorithm).update(bytes).digest("hex");
  return { kind, date, file, sha256: hash("sha256"), md5: hash("md5"),
    original_url: fixture[kind === "full" ? "base" : "day"].official_url,
    ...(nested ? { nested_archive: nested.file, nested_sha256: nested.sha } : {}) };
}

test("国家 UDI 完整批次回执、事务切换、回退和重发", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool: worker } = await db.login("orth_worker");
  const { pool: governance } = await db.login("orth_governance");
  const { pool: publisher } = await db.login("orth_publisher");
  const { pool: application } = await db.login("orth_application");
  const originals = await mkdtemp(join(tmpdir(), "orth-udi-t2-fixtures-"));
  const dataDir = join(originals, "archive-store");
  t.after(() => rm(originals, { recursive: true, force: true }));
  const startApi = async (publishRole = publisher) => await httpBase(t, createGovernanceApi({
    pool: governance, publisherPool: publishRole, dataDir, operator
  })) + governanceApiPath + "/udi/source-releases";
  const api = await startApi();
  const deniedApi = await startApi(governance);
  const app = await httpBase(t, createApplicationApp(application));
  const approval = { scope: "production", evidence_checked: true, note: "原件及计数均已核对" };

  async function post(path: string, body: object, expected = 200, base = api, auth = true) {
    const response = await fetch(base + path, { method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", ...(auth ? { authorization } : {}) } });
    const json = await response.json();
    assert.equal(response.status, expected, JSON.stringify(json));
    return json;
  }
  async function get(path: string) {
    const response = await fetch(api + path, { headers: { authorization } });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  async function lookup(di: string): Promise<UdiSourceLookup<"production">> {
    const response = await fetch(app + "/api/v1/catalog/udi/lookup?" + new URLSearchParams({ di, scope: "production" }));
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const ingest = (value: unknown) => importUdiArchive(worker, dataDir, originals, value, operator.user);

  const baseDevices = fixture.base.records.map(row => row.device);
  const invalidDevice = { ...baseDevices[2], deviceRecordKey: "fixture-invalid", zxxsdycpbs: "06000000000002",
    packingList: { packing: { bzcpbs: "16000000000002", bznhxyjcpbssl: "x" } },
    freeText: ["", "保留\uE002\u0002"], contactList: { qylxrdh: "fixture-phone" } };
  const baseArchive = await packageFixture(originals, "full", day, [...baseDevices, invalidDevice], { advertised: 3 });
  await assert.rejects(ingest({ ...baseArchive, md5: "0".repeat(32) }), /MD5/);
  const base = await ingest({ ...baseArchive, advertised_count: 3 });
  const baseInput = { scope: "production", batch_id: base.batch_id, base_release_id: null };
  const preview = await post("/preview", baseInput);
  assert.equal(preview.advertised_count, 3);
  assert.equal(preview.xml_advertised_count, 3);
  assert.equal(preview.advertised_count_source, "notice");
  assert.equal(preview.actual_count, 6);
  assert.equal(preview.difference, 3);
  assert.deepEqual(preview.first_publication_date, { before: 3, on: 3, after: 0, invalid: 0 });
  assert.equal(preview.difference_explained_by_first_publication_date, true);
  assert.equal(preview.repaired_count, 1);
  assert.deepEqual(preview.blockers, ["record_parse_failed"]);
  assert.deepEqual(preview.counts, { added: 5, changed: 0, duplicate: 0, older: 0, conflict: 0, failed: 1 });
  const page = await get(`/batches/${base.batch_id}/rows?outcome=failed`);
  assert.deepEqual(page.items.map((row: { ordinal: number }) => row.ordinal), [6]);
  const malformed = await get(`/batches/${base.batch_id}/rows/1/6`);
  assert.deepEqual(malformed.raw.freeText, ["", "保留\uE002�"]);
  assert.deepEqual(malformed.repairs, { "02": 1 });
  assert.equal("contactList" in malformed.raw, false);
  await post("", { ...baseInput, ...approval }, 409);
  await post("", { ...baseInput, ...approval, failed_count_checked: 2 }, 409);
  await post("", { ...baseInput, ...approval, failed_count_checked: 1 }, 403, deniedApi);
  await post("", { ...baseInput, ...approval, failed_count_checked: 1 }, 401, api, false);
  assert.equal((await lookup(oldDi)).release_id, null);

  await db.owner.query(`
    CREATE TABLE public.udi_test_handoff (id bigint GENERATED ALWAYS AS IDENTITY, event jsonb, visible_head uuid);
    CREATE TABLE public.udi_test_reject (reject boolean NOT NULL);
    CREATE TABLE public.udi_test_link_snapshot (release_id uuid PRIMARY KEY, state text NOT NULL);
    CREATE TABLE public.udi_test_active_link (release_id uuid PRIMARY KEY, state text NOT NULL);
    CREATE OR REPLACE FUNCTION orth_catalog.apply_udi_source_association_transition(change jsonb)
      RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
    BEGIN
      INSERT INTO public.udi_test_handoff (event, visible_head)
      SELECT change, release_id FROM orth_catalog.udi_source_head_v1 WHERE scope=change->>'scope';
      INSERT INTO public.udi_test_link_snapshot (release_id, state)
      SELECT (change->>'to_release_id')::uuid, CASE WHEN EXISTS (
        SELECT FROM jsonb_array_elements(change->'changes') AS change_row
        WHERE (change_row->>'review_associations')::boolean
      ) THEN 'pending_review' ELSE coalesce(
        (SELECT state FROM public.udi_test_active_link), 'verified'
      ) END ON CONFLICT DO NOTHING;
      DELETE FROM public.udi_test_active_link;
      INSERT INTO public.udi_test_active_link
      SELECT * FROM public.udi_test_link_snapshot WHERE release_id=(change->>'to_release_id')::uuid;
      IF EXISTS (SELECT 1 FROM public.udi_test_reject WHERE reject) THEN RAISE EXCEPTION 'fixture rejected handoff'; END IF;
    END
    $$;
  `);
  async function assertAssociation(release: string, state: string) {
    assert.deepEqual((await db.owner.query("SELECT * FROM public.udi_test_active_link")).rows, [{ release_id: release, state }]);
  }
  const baseline = await post("", { ...baseInput, ...approval, failed_count_checked: 1 });
  await assertAssociation(baseline.release_id, "verified");
  assert.equal((await lookup(oldDi)).items[0].device.version, "1");
  assert.equal((await lookup("06000000000002")).status, "not_found");
  const cartonDi = "26941397814932";
  const carton = (await lookup(cartonDi)).items[0];
  assert.equal(carton.matched_kind, "package");
  assert.equal(carton.device.packages[1].child_di, "16941397814935");

  const dayArchive = await packageFixture(originals, "day", day, fixture.day.records.map(row => row.device));
  const weekFile = "UDID_WEEKLY_UPDATE_20261026_20261101.zip";
  await exec("zip", ["-q", "-j", join(originals, weekFile), join(originals, dayArchive.file)]);
  const week = await archiveFixture(originals, "day", day, weekFile, { file: dayArchive.file, sha: dayArchive.sha256 });
  await assert.rejects(ingest({ ...week, nested_sha256: "0".repeat(64) }), /日包 SHA-256/);
  const imported = await ingest(week);
  const aliases = await Promise.all([ingest(dayArchive), ingest(week)]);
  assert.deepEqual(aliases.map(result => [result.batch_id, result.replayed]), [
    [imported.batch_id, true], [imported.batch_id, true]
  ]);
  const evidence = await get(`/batches/${imported.batch_id}`);
  assert.equal(evidence.parts[0].created, day + " 23:30:00");
  assert.deepEqual(evidence.origins.map((row: { file_name: string }) => row.file_name), [weekFile, dayArchive.file]);
  const download = await fetch(api + `/batches/${imported.batch_id}/origins/${evidence.origins[0].id}/archive`,
    { headers: { authorization } });
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), await readFile(join(originals, weekFile)));
  const dayInput = { scope: "production", batch_id: imported.batch_id, base_release_id: baseline.release_id };
  const delta = await post("/preview", dayInput);
  assert.deepEqual(delta.counts, fixture.expected.day_counts);
  const changed = await get(`/batches/${imported.batch_id}/rows?outcome=changed&base_release_id=${baseline.release_id}`);
  assert.equal(changed.items.length, 2);
  assert.ok(changed.items.every((row: { location: string; review_associations: boolean }) =>
    row.location.startsWith(dayArchive.file + " / ") && !row.review_associations));
  const [updated, retried] = await Promise.all([post("", { ...dayInput, ...approval }), post("", { ...dayInput, ...approval })]);
  assert.deepEqual(retried, updated);
  assert.equal((await lookup(oldDi)).items[0].device.version, "2");
  await assertAssociation(updated.release_id, "verified");
  assert.deepEqual((await lookup(cartonDi)).items[0], carton);

  const changedBasis = { ...fixture.day.records[1].device, zxxsdycpbs: newDi, versionTime: nextDay, versionNumber: "3", ggxh: "新规格" };
  const older = { ...baseDevices[0], versionNumber: "1" };
  const second = await ingest(await packageFixture(originals, "day", nextDay, [changedBasis, older]));
  const secondInput = { scope: "production", batch_id: second.batch_id, base_release_id: updated.release_id };
  assert.deepEqual((await post("/preview", secondInput)).counts,
    { added: 0, changed: 1, duplicate: 0, older: 1, conflict: 0, failed: 0 });
  await db.owner.query("INSERT INTO public.udi_test_reject VALUES (true)");
  await assert.rejects(publisher.query("SELECT orth_catalog.switch_udi_production('publish',$1,$2,'fixture','review',NULL)",
    [second.batch_id, updated.release_id]), /fixture rejected handoff/);
  assert.equal((await lookup(oldDi)).release_id, updated.release_id);
  await assertAssociation(updated.release_id, "verified");
  assert.equal((await get("/history")).items.length, 2);
  await db.owner.query("TRUNCATE public.udi_test_reject");
  const switched = await post("", { ...secondInput, ...approval });
  await assertAssociation(switched.release_id, "pending_review");
  assert.equal((await lookup(oldDi)).status, "not_found");
  assert.equal((await lookup(newDi)).items[0].device.version, "3");
  const rollback = { ...approval, current_release_id: switched.release_id, target_release_id: updated.release_id };
  await post("/rollback", rollback, 403, deniedApi);
  await post("/rollback", { ...rollback, target_release_id: baseline.release_id }, 409);
  await post("/rollback", rollback);
  await post("/rollback", rollback);
  assert.equal((await lookup(oldDi)).items[0].device.version, "2");
  assert.equal((await lookup(newDi)).status, "not_found");
  await assertAssociation(updated.release_id, "verified");
  assert.deepEqual(await post("", { ...secondInput, ...approval }), switched);
  assert.equal((await lookup(newDi)).items[0].device.version, "3");
  await assertAssociation(switched.release_id, "pending_review");
  const { rows: events } = await db.owner.query<{ event: UdiProductionAssociationTransition; visible_head: string }>(
    "SELECT event, visible_head FROM public.udi_test_handoff ORDER BY id");
  assert.deepEqual(events.map(row => row.event.action), ["publish", "publish", "publish", "rollback", "republish"]);
  assert.ok(events.every(row => row.visible_head === row.event.to_release_id));
  assert.equal(events[1].event.changes.length, 2);
  const [basis] = events[2].event.changes;
  assert.equal(basis.review_associations, true);
  assert.equal(basis.before?.batch_id, imported.batch_id);
  assert.equal(basis.after?.batch_id, second.batch_id);
  assert.deepEqual(events[3].event.changes, [{ ...basis, before: basis.after, after: basis.before }]);
  assert.deepEqual(events[4].event.changes, [basis]);
  const history = (await get("/history")).items;
  assert.deepEqual(history.map((row: { action: string }) => row.action), ["republish", "rollback", "publish", "publish", "publish"]);
  assert.equal(history[0].operator_name, operator.user);
  assert.equal(history[0].note, approval.note);
  assert.equal(history[0].from_release_id, updated.release_id);
  assert.equal(history[0].to_release_id, switched.release_id);
  assert.equal(history.at(-1).checked_failed_count, 1);
  assert.equal((await get("/versions/" + switched.release_id)).base_release_id, updated.release_id);

  const later = "2026-11-04";
  const tomorrow = "2026-11-03";
  const newInput = (batch_id: string) => ({ ...secondInput, batch_id, base_release_id: switched.release_id });
  const gap = await ingest(await packageFixture(originals, "day", later, [changedBasis]));
  const gapPreview = await post("/preview", newInput(gap.batch_id));
  assert.ok(gapPreview.blockers.includes("coverage_gap"));
  await post("", { ...newInput(gap.batch_id), ...approval }, 409);
  const reissue = await ingest(await packageFixture(originals, "day", later, [{ ...changedBasis, correctionNumber: "1" }]));
  assert.notEqual(reissue.batch_id, gap.batch_id);
  assert.ok((await post("/preview", newInput(reissue.batch_id))).blockers.includes("package_conflict"));

  const conflict = await ingest(await packageFixture(originals, "day", tomorrow, [{ ...changedBasis, ggxh: "同版本不同产品规格" }]));
  const conflictPreview = await post("/preview", newInput(conflict.batch_id));
  assert.equal(conflictPreview.counts.conflict, 1);
  assert.deepEqual(conflictPreview.blockers, ["record_conflict"]);
  await post("", { ...newInput(conflict.batch_id), ...approval }, 409);
  const corrected = await ingest(await packageFixture(originals, "day", tomorrow, [
    { ...changedBasis, correctionNumber: "1", ggxh: "更正的产品规格" }
  ]));
  const correctedInput = newInput(corrected.batch_id);
  const correctedPreview = await post("/preview", correctedInput);
  assert.equal(correctedPreview.counts.changed, 1);
  assert.deepEqual(correctedPreview.blockers, ["package_conflict"]);
  await post("", { ...correctedInput, ...approval }, 409);

  const missing = await ingest(await packageFixture(originals, "full", nextDay, baseDevices, { partCount: 2 }));
  const missingInput = { ...baseInput, batch_id: missing.batch_id };
  const missingPreview = await post("/preview", missingInput);
  assert.deepEqual(missingPreview.missing_parts, [2]);
  assert.deepEqual(missingPreview.blockers, ["missing_parts"]);
  await post("", { ...missingInput, ...approval }, 409);
  const mismatch = await ingest(await packageFixture(originals, "full", tomorrow, baseDevices, { advertised: 2 }));
  const mismatchInput = { ...baseInput, batch_id: mismatch.batch_id };
  assert.deepEqual((await post("/preview", mismatchInput)).blockers, ["unexplained_count_difference"]);
  await post("", { ...mismatchInput, ...approval, failed_count_checked: 1 }, 409);
  const noticeMismatch = await ingest({ ...baseArchive, advertised_count: 4 });
  assert.equal(noticeMismatch.batch_id, base.batch_id);
  assert.ok((await post("/preview", baseInput)).blockers.includes("unexplained_count_difference"));

  await assert.rejects(application.query("SELECT issues FROM orth_governance.udi_archive_record"), { code: "42501" });
  await assert.rejects(application.query("SELECT orth_catalog.apply_udi_source_association_transition('{}')"), { code: "42501" });
});

test("来源版本发布与回退同时暂停和恢复 GB-6 联查，旧部件价和档案继续可查", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool: worker } = await db.login("orth_worker");
  const { pool: governance } = await db.login("orth_governance");
  const { pool: publisher } = await db.login("orth_publisher");
  const { pool: application } = await db.login("orth_application");
  const originals = await mkdtemp(join(tmpdir(), "orth-udi-effective-"));
  const dataDir = join(originals, "archive");
  t.after(() => rm(originals, { recursive: true, force: true }));
  const api = await httpBase(t, createGovernanceApi({ pool: governance, publisherPool: publisher, dataDir, operator })) + governanceApiPath;
  const app = await httpBase(t, createApplicationApp(application, { origin: "https://orth.example.test" }));
  const candidate = fixture.expected.association_candidate;
  const device = fixture.base.records.find(row => row.device.zxxsdycpbs === candidate.di)!.device;
  const separateEvidence = process.env.ORTH_TEST_UDI_GB6_DETAIL;
  const detail = separateEvidence ? await readFile(separateEvidence) : Buffer.from(JSON.stringify(device));

  async function post(path: string, body: object) {
    const response = await fetch(api + path, { method: "POST", body: JSON.stringify(body),
      headers: { authorization, "content-type": "application/json" } });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }

  const { seedWebCatalog, sourceRows } = await import("./catalog-web-fixture.ts");
  await seedWebCatalog(db.owner, [...sourceRows, { sheet_name: "规格型号表", row_number: 99456,
    kind: "product_spec", value: "7d1c8d5a-da96-11e9-953f-fa163e0a8baf",
    original_cells: { F: candidate.nhsa_27, N: "125mm", O: "GB-6", P: candidate.di, Q: device.zczbhhzbapzbh } }]);
  const preflight = await post("/udi/preflight", { kind: "detail", fileName: "gb6-detail.json",
    originalUrl: "https://udi.nmpa.gov.cn/showDetailCX.html?deviceRecordKey=" + device.deviceRecordKey,
    bytes: detail.toString("base64") });
  assert.equal(preflight.failed, 0);
  const confirmation = await post("/udi/records/" + preflight.id + ".1/confirm",
    { version: device.versionNumber, evidenceChecked: true, note: "核验独立登记详情" });
  const oldArchive = "/api/v1/catalog/archive/udi/nmpa/" + confirmation.systemId;
  const cookie = (await fetch(app + "/")).headers.getSetCookie().find(value => value.startsWith("__Host-orth_web_guest="))!.split(";")[0];
  const beforeCutover = await fetch(app + oldArchive, { headers: { cookie } });
  assert.equal(beforeCutover.status, 200, await beforeCutover.clone().text());
  assert.equal((await beforeCutover.json()).object.system_id, confirmation.systemId);
  const queue = await fetch(api + "/associations/matters?direction=nhsa&q=" + candidate.nhsa_27, { headers: { authorization } });
  const { items } = await queue.json();
  const matterPath = "/associations/matters/" + items[0].id;
  const matter = await (await fetch(api + matterPath, { headers: { authorization } })).json();
  const evidence = matter.candidates.find((value: { eligible: boolean }) => value.eligible);
  assert.ok(evidence);
  const review = await post(matterPath + "/decision", { action: "publish", revision: matter.revision,
    candidate: evidence.id, sourceRevision: evidence.revision, note: "湖北品规原行配对独立药监原件" });
  assert.equal(review.status, "published");

  const baselineArchive = await packageFixture(originals, "full", day, [device, fixture.base.records[1].device]);
  const updateArchive = await packageFixture(originals, "day", day, [
    { ...device, versionNumber: "7", versionTime: day, versionStauts: "更新", ggxh: "130mm,GB-6" }
  ]);
  const [baseline, update] = await Promise.all([baselineArchive, updateArchive].map(input =>
    importUdiArchive(worker, dataDir, originals, input, operator.user)));
  const releasePath = "/udi/source-releases";
  const approve = { scope: "production", evidence_checked: true, note: "回读原包并核验对账" };
  const uri = "/api/v1/catalog/udi/lookup?di=";
  const browse = async (path: string, expected = 200, session = "") => {
    const response = await fetch(app + path, { headers: { cookie: session } });
    assert.equal(response.status, expected, await response.clone().text());
    return response.json();
  };
  async function check(release: string, mode: "verified" | "pending_review", version: string) {
    const result = await browse(uri + candidate.di, 200, cookie);
    const [hit] = result.items;
    assert.equal(result.release_id, release);
    assert.equal(hit.device.version, version);
    assert.equal(hit.association_status, mode);
    assert.equal(hit.associations.length, mode === "verified" ? 1 : 0);
    if (mode === "verified") {
      assert.deepEqual(hit.associations[0].nhsa_27, [candidate.nhsa_27]);
      assert.equal(hit.associations[0].component_prices.find((price: { price_id: string }) =>
        price.price_id === candidate.component_price_id).amount, "2600.00");
    }
    const old = await browse(oldArchive, 200, cookie);
    assert.equal(old.object.system_id, hit.system_id);
    assert.deepEqual(old.authority_records.nmpa[0], hit.device);
    const direct = await browse("/api/v1/catalog/quotes/" + candidate.component_price_id);
    assert.match(direct.attachment.location, /AA9734/);
    const legacy = await browse("/api/v1/prices/" + candidate.legacy_price_id);
    assert.equal(legacy.price_id, candidate.legacy_price_id);
  }
  const independentArchive = await browse("/api/v1/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf");
  assert.equal(independentArchive.authority_records.nmpa[0].di, candidate.di);
  const full = await post(releasePath, { ...approve, batch_id: baseline.batch_id, base_release_id: null });
  await check(full.release_id, "verified", "6");
  const canonical = (await browse(uri + candidate.di, 200, cookie)).items[0].system_id;
  await browse("/api/v1/catalog/archive/udi/nmpa/" + canonical, 200, cookie);
  await withMiniPreview(app, async ({ open, settle, navigation, requested }) => {
    const { view } = await open("/pages/catalog/index?mode=udi&di=" + candidate.di);
    const quote = view.querySelector("#udi-quote-" + candidate.component_price_id);
    assert.ok(quote);
    quote.dispatchEvent("tap");
    await settle();
    const { view: quoteView } = await open(navigation()!);
    assert.match(requested()!, /\/catalog\/quotes\/cp_hb_gh_hd2024_1_9734$/);
    assert.match(quoteView.dom?.textContent ?? "", /游客档案额度已用完/);
    const quoteShare = navigation()!;
    // A recipient with a fresh quota can open the same stable quote.
    await withMiniPreview(app, async ({ open: openShare }) => {
      const { view: shared, share } = await openShare(quoteShare);
      assert.match(shared.dom?.textContent ?? "", /2600\.00 元.*AA9734/s);
      assert.equal(share(), quoteShare);
    });
  });
  await withMiniPreview(app, async ({ open }) => {
    const oldShare = "/pages/price/index?price_id=" + candidate.legacy_price_id;
    const { view, share } = await open(oldShare);
    assert.match(view.dom?.textContent ?? "", /湖南省医疗保障局/);
    assert.ok(view.dom?.textContent?.includes(candidate.legacy_price_id));
    assert.equal(share(), oldShare);
  });
  await browse(uri + "26941397814932", 401, cookie);
  const carton = await browse(uri + "26941397814932");
  assert.equal(carton.items[0].matched_kind, "package");
  assert.equal(carton.items[0].device.packages[1].child_di, "16941397814935");

  const next = { ...approve, batch_id: update.batch_id, base_release_id: full.release_id };
  const dayRelease = await post(releasePath, next);
  await check(dayRelease.release_id, "pending_review", "7");
  await post(releasePath + "/rollback", { ...approve, target_release_id: full.release_id, current_release_id: dayRelease.release_id });
  await check(full.release_id, "verified", "6");
  assert.equal((await post(releasePath, next)).release_id, dayRelease.release_id);
  await check(dayRelease.release_id, "pending_review", "7");
});
