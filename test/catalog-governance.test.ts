import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import type { CatalogPublishedData } from "../contracts/catalog-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { checkPublishedCatalog, httpBase, verifyUnpublishedCatalog } from "./catalog-integration.ts";
import { verifyAwardRows, verifyWorkbookRows } from "./catalog-reconciliation.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { testDatabase } from "./postgres.ts";
import { checkMiniCatalogPages } from "./mini-preview.ts";

const run = promisify(execFile);
const workbookPath = process.env.ORTH_TEST_SUPPLY_WORKBOOK;
const digest = "b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a";
const nationalPriceId = "aj_f627116755ca95eb79f372547034d66a";
const unmatchedPriceId = "aj_2b2651407659802984f94f371be86e04";
const existingConflictId = "aj_ffffffffffffffffffffffffffffffff";
const componentPriceId = "cp_hb_gh_hd2024_1_9734";
const componentCode = "cc20e421-0a13-11ea-99e3-fa163e0a8baf";
const specificationCode = "7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
const specifications = [specificationCode, "7d1c83c1-da96-11e9-953f-fa163e0a8baf", "7d1c918a-da96-11e9-953f-fa163e0a8baf",
  "7d1cc992-da96-11e9-953f-fa163e0a8baf", "7d1cd76c-da96-11e9-953f-fa163e0a8baf"];
const systemCodes = ["GH0101003117", ...Array.from({ length: 8 }, (_, index) => "GH010100" + (3122 + index))];

test("目录迁移给应用角色授权正式视图，并限制 Worker 与发布者", async (t) => {
  const db = await testDatabase(t);
  await db.migrate();
  const [worker, publisher, application] = await Promise.all([
    db.login("orth_worker"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  assert.equal((await application.pool.query("SELECT * FROM orth_catalog.catalog_system_v1")).rowCount, 0);
  await assert.rejects(application.pool.query("SELECT * FROM orth_catalog.catalog_fact"), { code: "42501" });
  await assert.rejects(application.pool.query("SELECT * FROM orth_governance.catalog_review"), { code: "42501" });
  await assert.rejects(worker.pool.query("UPDATE orth_governance.catalog_review SET reviewed_at = now()"), { code: "42501" });
  await assert.rejects(publisher.pool.query("SELECT * FROM orth_governance.catalog_replay_row"), { code: "42501" });
  assert.equal((await publisher.pool.query("SELECT orth_catalog.publish_catalog_review('missing', 'publisher') AS published"))
    .rows[0].published, false);
});

test("运营从真实供应清单对账复核并发布，应用角色只读正式目录", { skip: !workbookPath }, async (t) => {
  const db = await testDatabase(t);
  await db.migrate();
  const [worker, governance, publisher, application] = await Promise.all([
    db.login("orth_worker"), db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const dataDir = await mkdtemp(join(tmpdir(), "orth-catalog-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  await worker.pool.query(`
    INSERT INTO orth_governance.import_candidate
      (price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows)
    VALUES ($1, 9999, '合金-聚乙烯类髋关节产品系统', '嘉思特医疗器材（天津）股份有限公司', '全国', NULL,
      '含伴随服务费', '{"notice_url":"https://example.org/notice","attachment_url":"https://example.org/table","sheet_name":"Table","row_number":3,"price_cell":"F3"}',
      '[]')
  `, [existingConflictId]);
  const replayWorkbook = (path: string) => run(process.execPath, ["src/start-catalog-worker.ts", path], {
    env: { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir }
  });
  assert.deepEqual(JSON.parse((await replayWorkbook(workbookPath!)).stdout), { replay_id: digest, replayed: false });

  const operator = { user: "operator", password: "test-password" };
  const server = createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, dataDir, operator })
    .listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const governanceUrl = "http://127.0.0.1:" + address.port + governanceApiPath;
  const base = governanceUrl + "/catalog-replays/" + digest;
  const headers = { authorization: "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64"),
    "content-type": "application/json" };
  const get = (path: string) => fetch(base + path, { headers });
  const post = (path: string, body?: unknown) => fetch(base + path, {
    method: "POST", headers, body: JSON.stringify(body ?? {})
  });

  const appBase = await httpBase(t, createApplicationApp(application.pool));
  await verifyUnpublishedCatalog(appBase);

  assert.equal((await fetch(base)).status, 401);
  const replay = await (await get("")).json();
  assert.deepEqual(replay.summary, {
    system_rows: 27757, systems: 5996, awarded_systems: 1078, components: 7814,
    specifications: 233369, national_prices: 167, matched_national_prices: 164
  });
  const supplyDocument = await get("/sources/supply");
  assert.equal(supplyDocument.status, 200);
  const supplyBytes = Buffer.from(await supplyDocument.arrayBuffer());
  assert.equal(createHash("sha256").update(supplyBytes).digest("hex"), digest);
  await verifyWorkbookRows(governance.pool, digest, supplyBytes);
  const awardDocument = await get("/sources/awards");
  assert.equal(awardDocument.status, 200);
  const awardBytes = Buffer.from(await awardDocument.arrayBuffer());
  assert.equal(createHash("sha256").update(awardBytes).digest("hex"), "196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e");
  await verifyAwardRows(governance.pool, digest, awardBytes);
  for (const [sheet, expected] of [["系统表", 27757], ["产品表", 7814], ["规格型号表", 233369], ["附件中选结果表", 167]] as const) {
    const page = await (await get("/rows?" + new URLSearchParams({ sheet }))).json();
    assert.equal(page.total, expected);
    assert.equal(page.items[0].evidence.row_number, 2);
  }
  const unresolved = await (await get("/rows?" + new URLSearchParams({
    sheet: "附件中选结果表", disposition: "unmatched"
  }))).json();
  assert.deepEqual(unresolved.items.map((row: { evidence: { row_number: number } }) => row.evidence.row_number), [24, 63, 167]);
  assert.ok(unresolved.items.every((row: { reason: string }) => row.reason.length > 0));
  const conflict = (await (await get("/rows?" + new URLSearchParams({
    sheet: "附件中选结果表", disposition: "conflict"
  }))).json()).items[0];
  assert.equal(conflict.evidence.price_cell, "G3");
  assert.ok(conflict.reason.includes(existingConflictId));
  assert.match(conflict.reason, /https:\/\/example\.org\/table · Table · 第 3 行 · F3/);
  assert.match(conflict.reason, /附件中选结果表 · 第 3 行 · G3/);
  assert.ok(conflict.system_matches.length > 0);
  const orphan = await (await get("/rows?" + new URLSearchParams({ sheet: "规格型号表", disposition: "unmatched" }))).json();
  assert.equal(orphan.total, 2807);
  const voided = await (await get("/rows?" + new URLSearchParams({ sheet: "产品表", disposition: "invalid" }))).json();
  assert.equal(voided.total, 78);
  assert.equal(voided.items[0].original_cells.U, "作废");
  assert.equal((await post("/reviews", { components: [voided.items[0].key.value] })).status, 422);
  const duplicates = await (await get("/rows?" + new URLSearchParams({
    sheet: "系统表", value: "GH0201000645", disposition: "duplicate"
  }))).json();
  assert.equal(duplicates.total, 3);
  assert.ok(duplicates.items.every((row: { reason: string }) => row.reason.includes("GH0201000644")));
  const stemRow = await (await get("/rows?" + new URLSearchParams({ sheet: "系统表", value: "GH0101003129" }))).json();
  assert.equal(stemRow.items[0].component_price_id, componentPriceId);
  assert.equal(stemRow.items[0].original_cells.AA, 2600);
  const hemi = (await (await get("/rows?" + new URLSearchParams({ sheet: "系统表", value: "GH0301001839" }))).json()).items[0];
  assert.equal(hemi.original_cells.C, "初次半髋");
  assert.equal(hemi.original_cells.D, undefined);
  assert.equal(hemi.original_cells.AA, 1801);
  assert.ok(hemi.component_price_id);
  const hemiReview = await post("/reviews", { systems: ["GH0301001839"], prices: [hemi.component_price_id] });
  assert.equal(hemiReview.status, 201);
  const hemiDraft = await (await get("/reviews/" + (await hemiReview.json()).review_id)).json();
  assert.equal(hemiDraft.data.systems[0].category, "半髋");
  assert.ok(hemiDraft.data.systems[0].evidence.cells.includes("C27496"));
  assert.equal(hemiDraft.data.prices[0].amount, "1801.00");

  const selection = { systems: systemCodes, specifications, prices: [unmatchedPriceId, componentPriceId] };
  const draft = await post("/reviews", selection);
  assert.equal(draft.status, 201);
  const { review_id } = await draft.json();
  const reviewPath = "/reviews/" + review_id;
  const review = await (await get(reviewPath)).json();
  assert.equal(review.data.systems.length, 9);
  assert.deepEqual(review.data.specifications.map((spec: { key: { value: string } }) => spec.key.value), [...specifications].sort());
  assert.equal(review.data.prices.find((price: { price_id: string }) => price.price_id === componentPriceId).amount, "2600.00");

  async function published() {
    async function snapshots(view: string) {
      return (await application.pool.query("SELECT snapshot FROM orth_catalog." + view)).rows.map(({ snapshot }) => snapshot);
    }
    return {
      contract_version: 1, systems: await snapshots("catalog_system_v1"),
      components: await snapshots("catalog_component_v1"), specifications: await snapshots("catalog_specification_v1"),
      prices: await snapshots("catalog_price_v1")
    } as CatalogPublishedData;
  }
  assert.deepEqual(await published(), { contract_version: 1, systems: [], components: [], specifications: [], prices: [] });
  assert.equal((await post(reviewPath + "/publish")).status, 409);
  assert.equal((await post(reviewPath + "/review")).status, 204);
  assert.deepEqual((await published()).systems, []);
  await verifyUnpublishedCatalog(appBase);
  const { review_id: priceReviewId } = await (await post("/reviews", { prices: [componentPriceId, nationalPriceId] })).json();
  assert.equal((await post("/reviews/" + priceReviewId + "/review")).status, 204);
  assert.equal((await post("/reviews/" + priceReviewId + "/publish")).status, 204);
  const independent = await published();
  assert.deepEqual(independent.systems, []);
  assert.deepEqual(independent.components, []);
  assert.deepEqual(independent.prices.map(({ price_id }) => price_id).sort(), [nationalPriceId, componentPriceId]);
  const componentDraft = await post("/reviews", { components: [componentCode] });
  assert.equal(componentDraft.status, 201);
  const componentReview = "/reviews/" + (await componentDraft.json()).review_id;
  assert.equal((await post(componentReview + "/review")).status, 204);
  assert.equal((await post(componentReview + "/publish")).status, 204);
  const standalone = await fetch(appBase + "/api/v1/catalog/products/component/gh-hd2024-1/" + componentCode);
  assert.equal(standalone.status, 200);
  const standaloneProduct = await standalone.json();
  assert.deepEqual(standaloneProduct.systems, []);
  assert.equal(standaloneProduct.prices[0].price_id, componentPriceId);
  assert.equal(standaloneProduct.prices[0].amount, "2600.00");
  const nationalFilter = "/rows?" + new URLSearchParams({ sheet: "附件中选结果表", value: nationalPriceId });
  const nationalBeforeSystems = (await (await get(nationalFilter)).json()).items[0];
  assert.equal(nationalBeforeSystems.publication, "published");
  assert.equal(nationalBeforeSystems.disposition, "reviewed");
  assert.ok(nationalBeforeSystems.system_matches.every(({ publication }: { publication: string }) => publication === "reviewed"));
  assert.equal((await post(reviewPath + "/publish")).status, 204);
  assert.equal((await (await get(nationalFilter)).json()).items[0].disposition, "published");

  const official = await published();
  assert.equal(official.systems.filter((system) => system.price_links.some((link) => link.price_id === nationalPriceId)).length, 8);
  assert.ok(official.systems.every((system) => system.price_links.every((link) => link.price_id !== unmatchedPriceId)));
  const sample = official.systems.find((system) => system.key.value === "GH0101003129");
  assert.ok(sample);
  assert.equal(sample.price_links[0].evidence.price_cell, "J9734");
  assert.ok(official.systems.filter((system) => system.key.value !== "GH0101003117")
    .every((system) => system.price_links[0].evidence.price_cell === "J" + system.price_links[0].evidence.row_number));
  assert.equal(sample.members[0].component.value, componentCode);
  assert.equal(sample.members[0].evidence.row_number, 9734);
  assert.ok(sample.members.some((member) => member.accessory && member.status.kind === "outside_scope"));
  assert.deepEqual(official.systems.find((system) => system.key.value === "GH0101003117")?.status,
    { kind: "not_awarded", source_text: "否" });
  const stem = official.components.find((component) => component.key.value === componentCode);
  assert.deepEqual(stem?.price_ids, [componentPriceId]);
  assert.ok(official.components.some((component) => !component.price_ids.length));
  const spec = official.specifications.find((entry) => entry.key.value === specificationCode);
  assert.ok(spec);
  assert.equal(spec.model, "GB-6");
  assert.equal(spec.specification, "125mm");
  assert.equal(spec.component?.value, componentCode);
  assert.ok(spec.identifiers.some((identifier) => identifier.scheme === "nhsa_27" && identifier.value === "C03440210701011018840000653"));
  assert.ok(spec.identifiers.some((identifier) => identifier.scheme === "udi_di" && identifier.value === "06921814258644"));
  const stemPrice = official.prices.find((price) => price.subject_kind === "component" && price.price_id === componentPriceId);
  assert.ok(stemPrice?.subject_kind === "component");
  assert.equal(stemPrice.amount, "2600.00");
  assert.equal(stemPrice.unit, null);
  assert.equal(stemPrice.effective_from, null);
  assert.ok(stemPrice.evidence.some((ref) => "price_cell" in ref && ref.price_cell === "AA9734"));
  assert.ok(stemPrice.evidence.some((ref) => "price_cell" in ref && ref.price_cell === "AA9742"));
  const national = official.prices.find((price) => price.price_id === nationalPriceId);
  assert.ok(national && "source" in national);
  assert.equal(national.amount, "5896.00");
  assert.equal(national.source.price_cell, "G2");
  assert.equal((await application.pool.query("SELECT amount FROM orth_catalog.price_v1 WHERE price_id = $1",
    [unmatchedPriceId])).rows[0].amount, "5900.00");
  assert.deepEqual(await Promise.all([post(reviewPath + "/publish"), post(reviewPath + "/publish")])
    .then((responses) => responses.map(({ status }) => status)), [204, 204]);
  assert.equal((await (await get(reviewPath)).json()).published_by, operator.user);
  assert.equal((await (await get("/rows?" + new URLSearchParams({ sheet: "系统表", value: "GH0201000502" }))).json())
    .items[0].disposition, "pending_review");
  assert.ok(!official.systems.some((system) => system.key.value === "GH0201000502"));
  const pricesAfterPublication = await (await get("/rows?" + new URLSearchParams({
    sheet: "附件中选结果表", value: unmatchedPriceId
  }))).json();
  assert.equal(pricesAfterPublication.items[0].disposition, "unmatched");
  assert.equal(pricesAfterPublication.items[0].publication, "published");
  const legacyPriceId = unresolved.items[1].key.value;
  for (const action of ["review", "publish"]) {
    const response = await fetch(governanceUrl + "/candidates/" + legacyPriceId + "/" + action,
      { method: "POST", headers, body: "{}" });
    assert.equal(response.status, 204);
  }
  const legacyPublished = (await (await get("/rows?" + new URLSearchParams({
    sheet: "附件中选结果表", value: legacyPriceId
  }))).json()).items[0];
  assert.equal(legacyPublished.publication, "published");
  assert.equal(legacyPublished.disposition, "unmatched");
  assert.equal(legacyPublished.evidence.price_cell, "G63");
  const lastUnmatchedId = unresolved.items[2].key.value;
  const selectionResponse = await post("/reviews", { prices: [lastUnmatchedId] });
  assert.equal(selectionResponse.status, 201);
  const lastReview = "/reviews/" + (await selectionResponse.json()).review_id;
  assert.equal((await post(lastReview + "/review")).status, 204);
  assert.equal((await post(lastReview + "/publish")).status, 204);
  await checkPublishedCatalog(appBase, unresolved.items.map((row: { key: { value: string }; evidence: { price_cell: string } }) =>
    ({ priceId: row.key.value, cell: row.evidence.price_cell })));
  await assert.rejects(governance.pool.query("UPDATE orth_governance.catalog_review SET reviewed_by = 'overwritten'"), { code: "42501" });

  await checkMiniCatalogPages(appBase);

  for (const sql of [
    "SELECT * FROM orth_governance.catalog_replay_row",
    "SELECT * FROM orth_governance.catalog_candidate",
    "SELECT * FROM orth_catalog.catalog_fact",
    "SELECT orth_catalog.publish_catalog_review('fake', 'fake')",
    "DELETE FROM orth_catalog.catalog_system_v1"
  ]) await assert.rejects(application.pool.query(sql), { code: "42501" });

  const badWorkbook = join(dataDir, "invalid.xlsx");
  await writeFile(badWorkbook, "invalid");
  await assert.rejects(replayWorkbook(badWorkbook), /SHA-256/);
  assert.deepEqual(JSON.parse((await replayWorkbook(workbookPath!)).stdout), { replay_id: digest, replayed: true });
  assert.deepEqual((await (await get("")).json()).summary, replay.summary);
  const attempts = await (await fetch(governanceUrl + "/catalog-replays/attempts", { headers })).json();
  assert.deepEqual(attempts.map(({ status }: { status: string }) => status), ["imported", "failed", "imported"]);
  assert.match(attempts[1].error, /SHA-256/);
  assert.equal(attempts[2].processed_rows, 269107);
});
