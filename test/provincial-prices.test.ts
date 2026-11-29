import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Express } from "express";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { importStreamIntake } from "../src/stream-intake-worker.ts";
import { testDatabase } from "./postgres.ts";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

async function serve(t: TestContext, app: Express) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await new Promise<void>(resolve => server.once("listening", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("省级价格按口径和效力对账、回查、去重发布与比较", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const [worker, governance, publisher, application] = await Promise.all([
    db.login("orth_worker"), db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const dir = await mkdtemp(join(tmpdir(), "orth-provincial-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dataDir = join(dir, "archive");
  const app = await serve(t, createApplicationApp(application.pool));
  const customer = app + "/api/v1/catalog/provincial-prices";
  const operator = { user: "reviewer", password: "fixture" };
  const governanceUrl = await serve(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, dataDir, operator }));
  const ops = await serve(t, createOperationsWeb(new URL(governanceUrl + "/api/governance/v1/"), new URL(app)));
  const authorization = "Basic " + Buffer.from("reviewer:fixture").toString("base64");
  const review = (path = "") => fetch(ops + "/ops/provincial-prices" + path, { headers: { authorization } });
  const endpoint = (id: string, row = 2) => "/batches/" + id + "/rows/" + row;
  const requestPublish = (id: string, row = 2) => fetch(ops + "/ops/provincial-prices" + endpoint(id, row) + "/publish",
    { method: "POST", headers: { authorization, "content-type": "application/json" }, body: "{}" });
  const publish = async (id: string) => {
    const response = await requestPublish(id);
    assert.equal(response.status, 200);
    return (await response.json()).price_id as string;
  };
  const baseScope = {
    region: "测试省", series: "可比较的采购范围", kind: "award", effect: "effective",
    currency: "CNY", serviceFee: "included", amountFields: ["原金额"], labelFields: ["名称"],
    unit: "套", effectiveFrom: "2024-01-01", effectiveThrough: "2024-12-31", basis: "文件明确执行期及费用"
  };

  async function ingest(name: string, options: {
    amount?: string; missing?: boolean; key?: string; version?: string; notice?: string | null;
    scope?: Partial<typeof baseScope> & { observedOn?: string }; last?: number;
  } = {}) {
    const { amount = "100.00", missing, key = "A1", version = "2024", scope, last = 2 } = options;
    const original = name + "：测试原件";
    const source = {
      name: name + ".html", sha256: sha(original), publisher: "测试发布机构", version,
      url: "https://example.test/" + name, notice: options.notice === undefined ? "https://example.test/notice/" + version : options.notice
    };
    const line = (row: number, recordKey: string, fields: string[][], issue?: string) =>
      JSON.stringify({ position: { sheet: "附件", row, cell: "B" + row }, fields, key: recordKey, issue });
    const content = line(2, key, [["名称", "原表品名"], ["原金额", amount]]) + "\n" +
      (missing ? line(3, "B2", [["名称", "原表无金额"]], "来源未列金额") + "\n" : "");
    const manifestPath = join(dir, name + ".json");
    await Promise.all([
      writeFile(join(dir, source.name), original), writeFile(join(dir, name + ".ndjson"), content),
      writeFile(manifestPath, JSON.stringify({
        format: "orth-stream-intake/1", source, parserVersion: "provincial-test/1", shard: { id: name, first: 2, last },
        records: { name: name + ".ndjson", sha256: sha(content) }, provincialPrice: { ...baseScope, ...scope }
      }))
    ]);
    const run = () => importStreamIntake(worker.pool, dataDir, manifestPath, dir);
    return { ...(await run()), run };
  }

  const original = await ingest("first");
  const mirror = await ingest("mirror");
  const laterScope = { effectiveFrom: "2025-01-01", effectiveThrough: "2025-12-31" };
  const [later, listingFirst, listingLater, ref, listingObserved, notice, pending, ceiling, payment, standard, overlap, other, unknownFee, otherUnit, zero] = await Promise.all([
    ingest("later", { amount: "70.25", version: "2025", scope: laterScope }),
    ingest("listing-first", { scope: { kind: "listing" }, amount: "120" }),
    ingest("listing-later", { amount: "90", version: "2025", scope: { ...laterScope, kind: "listing" } }),
    ingest("reference", { last: 3, missing: true, scope: { kind: "reference", effect: "observed", observedOn: "2026-11-29" } }),
    ingest("listing-observed", { scope: { kind: "listing", effect: "observed", observedOn: "2026-11-29" }, version: "snapshot" }),
    ingest("notice", { scope: { kind: "award", effect: "notice" }, version: "draft" }),
    ingest("pending", { scope: { kind: "award", effect: "unverified" }, version: "unknown" }),
    ingest("ceiling", { scope: { kind: "bid_ceiling" } }),
    ingest("payment", { scope: { kind: "payment_limit" } }),
    ingest("standard", { scope: { kind: "payment_standard" } }),
    ingest("overlap", { scope: { effectiveFrom: "2024-06-01" }, version: "overlap" }),
    ingest("other", { scope: laterScope, version: "2025", key: "other-object" }),
    ingest("unknown-fee", { scope: { ...laterScope, serviceFee: "unknown", kind: "listing" }, version: "unknown-fee" }),
    ingest("other-unit", { scope: { ...laterScope, unit: "盒", kind: "listing" }, version: "other-unit" }),
    ingest("raw-zero", { amount: "0", scope: { kind: "reference", effect: "observed", observedOn: "2026-11-29" },
      version: "raw-zero" })
  ]);
  await assert.rejects(ingest("no-basis", { notice: null }), /执行依据/);
  const replay = await original.run();
  assert.equal(replay.replayed, true);
  assert.equal(replay.id, original.id);
  assert.deepEqual([ref.source_rows, ref.imported, ref.missing, ref.conflict], [2, 1, 1, 0]);

  assert.equal((await fetch(customer)).status, 200);
  assert.deepEqual((await (await fetch(customer)).json()).items, []);
  assert.equal((await fetch(ops + "/ops/provincial-prices")).status, 401);
  assert.equal((await fetch(customer + "?price_type=notice")).status, 400);
  const missingList = await (await review("?region=测试省&kind=reference&effect=observed&status=missing&batch=" + ref.id)).text();
  assert.match(missingList, /原表无金额/);
  assert.doesNotMatch(missingList, /原表品名/);
  const detail = await (await review(endpoint(ref.id, 3))).text();
  assert.match(detail, /来源未列金额/);
  assert.doesNotMatch(detail, /核对原件并发布/);
  for (const [id, row] of [[notice.id, 2], [pending.id, 2], [ref.id, 3], [zero.id, 2]] as const) {
    assert.equal((await requestPublish(id, row)).status, 409);
  }

  assert.match(await (await review(endpoint(original.id))).text(), /同一报价身份的其他来源/);
  const [oldId, mirrorId] = await Promise.all([publish(original.id), publish(mirror.id)]);
  assert.equal(oldId, mirrorId);
  assert.equal(await publish(original.id), oldId);
  const [newId, listing1, listing2, referenceId, listingObservedId, limitId, ceilingId, standardId, overlapId, otherId, unknownFeeId, otherUnitId] =
    await Promise.all([later.id, listingFirst.id, listingLater.id, ref.id, listingObserved.id, payment.id,
      ceiling.id, standard.id, overlap.id, other.id, unknownFee.id, otherUnit.id].map(publish));
  const checked = await (await fetch(customer + "/" + oldId)).json();
  assert.equal(checked.price_type, "award");
  assert.equal(checked.evidence.length, 2);
  assert.deepEqual(checked.evidence.map((e: { position: unknown }) => e.position), Array(2).fill({ sheet: "附件", row: 2, cell: "B2" }));
  assert.equal(checked.service_fee, "included");
  assert.equal(checked.effective_from, "2024-01-01");

  const conflict = await ingest("conflict", { amount: "97.00" });
  assert.equal((await requestPublish(conflict.id)).status, 409);
  assert.equal((await (await fetch(customer + "/" + oldId)).json()).amount, "100.00");
  const awards = (await (await fetch(customer + "?price_type=award&region=测试省")).json()).items;
  assert.deepEqual(new Set(awards.map((row: { price_id: string }) => row.price_id)), new Set([oldId, newId, overlapId, otherId]));
  const reference = await (await fetch(customer + "/" + referenceId)).json();
  assert.equal(reference.price_type, "reference");
  assert.equal((await fetch(app + "/api/v1/prices/" + referenceId)).status, 404);
  assert.match(await (await fetch(app + "/catalog/provincial-prices?q=A1&price_type=listing")).text(), /挂网价/);

  const comparison = (first: string, second: string) => fetch(customer + "/compare?earlier=" + first + "&later=" + second);
  assert.equal((await (await comparison(oldId, newId)).json()).reduction_pct, "29.7500");
  assert.equal((await (await comparison(listing1, listing2)).json()).reduction_pct, "25.0000");
  for (const [a, b] of [[oldId, oldId], [newId, oldId], [oldId, referenceId], [listing1, referenceId],
    [listing1, listingObservedId], [oldId, listing2], [limitId, oldId], [oldId, ceilingId], [standardId, newId],
    [oldId, otherId], [oldId, overlapId], [listing1, unknownFeeId], [listing1, otherUnitId]]) {
    assert.equal((await comparison(a, b)).status, 422);
  }
  await assert.rejects(application.pool.query("SELECT * FROM orth_governance.provincial_price_review"), /permission denied/);
  await assert.rejects(worker.pool.query("SELECT orth_catalog.publish_provincial_price($1,2,$2)", [original.id, "worker"]), /permission denied/);

  const accountApp = await serve(t, createApplicationApp(application.pool, { origin: app }));
  assert.equal((await fetch(accountApp + "/api/v1/catalog/provincial-prices?after=" + oldId)).status, 401);
  assert.equal((await fetch(accountApp + "/api/v1/catalog/provincial-prices/compare?earlier=" + oldId + "&later=" + newId)).status, 401);
});
