import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { sha256 } from "../../src/attachments.ts";
import { createApplicationApp } from "../../src/application/app.ts";
import { createGovernanceApi } from "../../src/governance-api.ts";
import { httpBase } from "../../test/catalog-integration.ts";
import { testDatabase } from "../../test/postgres.ts";

const execute = promisify(execFile);
const archive = process.env.ORTH_NATIONAL_ARCHIVE;
const hunan = "provinces/hunan-2024-public/attachments/t20240919_33458275-01.xls";
const hunanId = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const traumaId = "aj_92b01281d91c646410834b9b924e771e";
const auth = { authorization: "Basic " + Buffer.from("national-test:archive-test").toString("base64") };
const cli = (args, env) => execute(process.execPath, args, { env }).then(({ stdout }) => JSON.parse(stdout));
const pricesCli = "scripts/intake-national-prices.mjs";

async function harness(t) {
  assert.ok(archive, "Set ORTH_NATIONAL_ARCHIVE to the read-only source archive");
  const directory = await mkdtemp(join(tmpdir(), "orth-national-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = await testDatabase(t);
  await database.migrate();
  const [worker, governance, publisher, application] = await Promise.all(
    ["orth_worker", "orth_governance", "orth_publisher", "orth_application"].map(database.login));
  const env = { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: join(directory, "retained") };
  const app = await httpBase(t, createApplicationApp(application.pool));
  const ops = (await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool,
    operator: { user: "national-test", password: "archive-test" }, dataDir: env.ORTH_DATA_DIR }))) + "/api/governance/v1";
  const publish = async (id) => {
    for (const action of ["review", "publish"]) {
      const response = await fetch(`${ops}/candidates/${id}/${action}`, {
        headers: { ...auth, "content-type": "application/json" }, method: "POST", body: "{}"
      });
      assert.equal(response.status, 204);
    }
  };
  const quote = async (id) => {
    const response = await fetch(app + "/api/v1/catalog/quotes/" + id);
    assert.equal(response.status, 200);
    return response.json();
  };
  return { directory, database, env, app, ops, publish, quote };
}

test("关节接续原表、取消资格与已发布旧分享使用同一报价编码", async t => {
  const { directory, database, env, app, ops, publish, quote } = await harness(t);
  const original = resolve(archive, hunan);
  const legacy = await cli(["src/start-worker.ts", "samples/hunan-joint-results.json", original], env);
  assert.equal(legacy.price_id, hunanId);
  await publish(hunanId);
  const baseline = await quote(hunanId);
  const args = [pricesCli, "hunan", original, join(directory, "hunan")];
  const first = await cli(args, env);
  const second = await cli(args, env);
  assert.deepEqual([first.stream.expected, first.stream.imported, first.stream.missing, first.stream.duplicate, first.stream.conflict],
    [188, 164, 24, 0, 0]);
  assert.equal(first.receipts.filter(row => row.disposition === "created").length, 163);
  assert.deepEqual(first.receipts.find(row => row.price_id === hunanId)?.disposition, "reused");
  assert.equal(second.stream.id, first.stream.id);
  assert.equal(second.stream.replayed, true);
  assert.equal(second.receipts.filter(row => row.disposition === "reused").length, 164);
  assert.equal(first.excluded.filter(row => row.reason.includes("取消南京飞渡")).length, 3);
  const request = await fetch(`${ops}/replay/stream/batches/${first.stream.id}/files/manifest`, { headers: auth });
  const sourceManifest = await request.json();
  assert.deepEqual(sourceManifest.nationalProcurement.changeEvidence.serials, [23, 62, 166]);
  const attachment = await fetch(`${ops}/candidates/${hunanId}/attachment`, { headers: auth });
  assert.equal(sha256(Buffer.from(await attachment.arrayBuffer())), sourceManifest.source.sha256);
  assert.equal(baseline.attachment.location, "Sheet1 · G5");
  assert.deepEqual(await quote(hunanId), baseline);
  const originalQuote = await (await fetch(app + "/api/v1/prices/" + hunanId)).json();
  assert.deepEqual([originalQuote.round_id, originalQuote.amount, originalQuote.unit, originalQuote.region,
    originalQuote.effective_from, originalQuote.service_fee_basis], ["GH-HD2024-1", "5896.00", "元/套", "湖南省", "2024-10-15", "含伴随服务费"]);
  const unpublished = first.receipts.find(row => row.disposition === "created").price_id;
  assert.equal((await fetch(app + "/api/v1/prices/" + unpublished)).status, 404);
  const history = await (await fetch(`${ops}/prices/${hunanId}/origin`, { headers: auth })).json();
  assert.equal(history.price_id, hunanId);

  await database.owner.query("UPDATE orth_governance.import_candidate SET amount = amount + 1 WHERE price_id = $1", [unpublished]);
  const withConflict = await cli(args, env);
  const conflict = withConflict.receipts.find(row => row.disposition === "conflict");
  assert.equal(conflict.price_id, unpublished);
  assert.equal(withConflict.receipts.filter(row => row.disposition === "reused").length, 163);
  const { rows: [task] } = await database.owner.query(
    "SELECT status, conflict FROM orth_governance.collection_task WHERE task_id = $1", [conflict.task_id]);
  assert.equal(task.status, "failed");
  assert.equal(task.conflict.existing_source.price_cell, task.conflict.proposed_source.price_cell);
  assert.notEqual(task.conflict.existing_amount, task.conflict.proposed_amount);
});

test("脊柱国家正式结果经过流式对账再发布，执行起日留空", async t => {
  const { directory, env, app, publish, quote } = await harness(t);
  const { stream, receipts } = await cli([pricesCli, "spine", join(archive, "national/raw/show14403.html"),
    join(directory, "spine")], env);
  assert.deepEqual([stream.expected, stream.imported, stream.missing, stream.conflict], [520, 516, 4, 0]);
  const id = receipts[0].price_id;
  assert.equal((await fetch(app + "/api/v1/prices/" + id)).status, 404);
  await publish(id);
  const result = await (await fetch(app + "/api/v1/prices/" + id)).json();
  assert.deepEqual([result.round_id, result.amount, result.unit, result.region, result.effective_from, result.service_fee_basis],
    ["GH-HD2022-1", "3972.00", "元/套", "全国", null, "含伴随服务费"]);
  assert.equal((await quote(id)).attachment.location, "国采正式结果附件 · F2");
});

test("青海创伤及运动医学从已暂存原格生成已知候选并分列费用", {
  skip: !process.env.ORTH_NATIONAL_PREPARED
}, async t => {
  const { env, app, ops, publish, quote } = await harness(t);
  const input = resolve(process.env.ORTH_NATIONAL_PREPARED);
  const trauma = join(input, "qinghai-trauma");
  const sports = join(input, "qinghai-sports-supply");
  const firstSpec = "sheet-02-row-0017785.json";
  const part = "sheet-01-row-0000001.json";
  for (const [manifest, source] of [[firstSpec, trauma], [part, sports]]) {
    await cli(["src/start-catalog-worker.ts", "--stream-intake", join(source, manifest), source], env);
  }
  const args = [pricesCli, "trauma", trauma, "规格型号表1!2158"];
  const first = await cli(args, env);
  const again = await cli(args, env);
  assert.deepEqual([first.receipts[0].price_id, first.receipts[0].disposition, again.receipts[0].disposition],
    [traumaId, "created", "reused"]);
  assert.equal((await fetch(app + "/api/v1/prices/" + traumaId)).status, 404);
  await publish(traumaId);
  const source = await (await fetch(`${ops}/candidates/${traumaId}`, { headers: auth })).json();
  assert.equal(source.source.price_cell, "Y2158");
  assert.equal(source.source.trauma_award.bundled_amount, "1022.00");
  assert.equal(source.source.trauma_award.service_amount, "120.00");
  assert.equal(source.amount, "902.00");
  const application = await (await fetch(app + "/api/v1/prices/" + traumaId)).json();
  assert.deepEqual([application.round_id, application.region, application.effective_from, application.amount,
    application.unit, application.service_fee_basis],
  ["LH-HD2023-12", "青海省", "2024-06-05", "902.00", "元/个", "仅部件价，伴随服务另列"]);
  assert.equal((await quote(traumaId)).attachment.location, "规格型号表1 · Y2158");
  const attachment = await fetch(`${ops}/candidates/${traumaId}/attachment`, { headers: { ...auth, range: "bytes=0-7" } });
  assert.equal(attachment.status, 206);
  assert.equal(Buffer.from(await attachment.arrayBuffer()).subarray(0, 4).toString("hex"), "504b0304");

  const sportsResult = await cli([pricesCli, "sports", sports, "部件信息!2170"], env);
  const partId = sportsResult.receipts[0].price_id;
  assert.equal((await fetch(app + "/api/v1/prices/" + partId)).status, 404);
  await publish(partId);
  assert.equal((await quote(partId)).attachment.location, "部件信息 · O2170");
  const sportsPrice = await (await fetch(app + "/api/v1/prices/" + partId)).json();
  assert.deepEqual([sportsPrice.round_id, sportsPrice.region, sportsPrice.effective_from, sportsPrice.amount,
    sportsPrice.service_fee_basis], ["GH-HD2023-1", "青海省", "2024-05-15", "300.00", "原表未单列伴随服务金额"]);
  await assert.rejects(cli([pricesCli, "sports", sports, "部件信息!1031"], env), /取消日本豪雅人工合成骨中选资格/);
  assert.equal((await readFile(join(trauma, firstSpec), "utf8")).includes("LH-HD2023-12"), true);
});
