import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createApplicationApp } from "../../src/application/app.ts";
import { createGovernanceApi } from "../../src/governance-api.ts";
import { createOperationsWeb } from "../../src/operations-web.ts";
import { httpBase } from "../../test/catalog-integration.ts";
import { testDatabase } from "../../test/postgres.ts";

const database = new URL(process.env.TEST_DATABASE_URL);
assert.equal(database.protocol, "postgresql:");
assert.equal(database.host, "127.0.0.1:45660");
assert.equal(database.pathname, "/postgres");
const previousWeb = "469616ca15762d87fc42c576ebfda83915a318b7";
const previousCollection = "1784596182fd0f10512e845538166288e262a295";
const collectionMigrations = [
  ["009-collection-monitor.sql", "023-collection-monitor.sql"],
  ["010-survey-ledger.sql", "024-survey-ledger.sql"],
  ["011-monitor-reconciliation.sql", "025-monitor-reconciliation.sql"],
  ["012-survey-notices.sql", "026-survey-notices.sql"]
];
const exec = promisify(execFile);
const origin = "https://orth-collection-upgrade.example.test";
const operator = { user: "collection-upgrade-reviewer", password: randomBytes(24).toString("hex") };
const auth = "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64");

async function start(t, revision) {
  const db = await testDatabase(t);
  await mkdir(".orth-data", { recursive: true });
  const root = resolve(await mkdtemp(".orth-data/collection-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = await exec("git", ["archive", revision, "db", "src", "contracts", "package.json"],
    { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 });
  await writeFile(join(root, "source.tar"), archive.stdout);
  await exec("tar", ["-xf", join(root, "source.tar"), "-C", root]);
  await exec(process.execPath, [join(root, "src/migrate.ts")], {
    env: { DATABASE_URL: db.owner.options.connectionString }
  });
  const [application, governance, publisher, worker] = await Promise.all([
    db.login("orth_application"), db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_worker")
  ]);
  const load = name => import(pathToFileURL(join(root, "src", name)).href);
  return { db, root, load, application, governance, publisher, worker };
}

async function endpoints(t, pools, old = false) {
  const app = old ? (await pools.load("application/app.ts")).createApplicationApp : createApplicationApp;
  const api = old ? (await pools.load("governance-api.ts")).createGovernanceApi : createGovernanceApi;
  const ops = old ? (await pools.load("operations-web.ts")).createOperationsWeb : createOperationsWeb;
  const customer = await httpBase(t, app(pools.application.pool, { origin }));
  const governor = await httpBase(t, api({ pool: pools.governance.pool,
    publisherPool: pools.publisher.pool, dataDir: pools.root, operator })) + "/api/governance/v1";
  const operations = await httpBase(t, ops(new URL(governor + "/"), new URL(customer)));
  return { customer, governor, operations };
}

function request(url, { method = "GET", body, cookie, operator = false } = {}) {
  return fetch(url, { method, headers: { Origin: origin,
    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    ...(cookie ? { Cookie: cookie } : {}), ...(operator ? { Authorization: auth } : {})
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function json(response, status = 200) {
  assert.equal(response.status, status);
  return response.json();
}

async function upgrade(pools) {
  await Promise.all([pools.db.migrate(), pools.db.migrate()]);
  await pools.db.migrate();
  const names = (await pools.db.owner.query("SELECT filename FROM orth_migrations.applied ORDER BY filename")).rows
    .map(row => row.filename);
  for (const [legacy, target] of collectionMigrations) {
    assert.ok(names.includes(target));
    assert.ok(!names.includes(legacy));
  }
  for (const [legacy, target] of collectionMigrations) {
    const original = (await exec("git", ["show", previousCollection + ":db/" + legacy], { encoding: "buffer" })).stdout;
    assert.deepEqual(await readFile("db/" + target), original);
  }
}

async function assertPrivileges(pools) {
  for (const role of [pools.worker, pools.publisher, pools.governance]) {
    for (const table of ["account", "web_key", "web_session", "policy_favorite", "customer_feedback"]) {
      await assert.rejects(role.pool.query("SELECT 1 FROM orth_app." + table + " LIMIT 1"), { code: "42501" });
    }
  }
  for (const table of ["monitor_run", "monitor_version", "monitor_row_proposal", "survey_check", "customer_feedback_audit"]) {
    await assert.rejects(pools.application.pool.query("SELECT 1 FROM orth_governance." + table + " LIMIT 1"), { code: "42501" });
  }
  await assert.rejects(pools.worker.pool.query("SELECT 1 FROM orth_governance.monitor_row_proposal LIMIT 1"), { code: "42501" });
  await assert.rejects(pools.worker.pool.query("SELECT orth_catalog.publish_price(NULL, NULL)"), { code: "42501" });
}

test("469616c 的用户、会话、收藏、反馈与留痕经 #10 合流仍可回查", async t => {
  const pools = await start(t, previousWeb);
  const old = await endpoints(t, pools, true);
  const key = (await exec(process.execPath, [join(pools.root, "src/application/issue-web-key.ts"), "隔离旧账号"], {
    env: { ORTH_APPLICATION_DATABASE_URL: pools.application.url }
  })).stdout.trim();
  const signed = await request(old.customer + "/api/v1/account/session", { method: "POST", body: { key } });
  const cookie = signed.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const account = (await json(signed)).account;
  const policies = old.governor + "/policies/versions";
  const post = (url, body) => request(url, { method: "POST", operator: true, body });
  const policy = await json(await post(policies, {
    title: "隔离迁移测试收藏", summary: "仅用于验证旧收藏", region: "湖南省", category: "人工关节",
    round: "GH-HD2024-1", published_date: "2024-09-19", source_url: "https://upgrade-fixture.invalid/policy",
    version_label: "隔离迁移测试", selector: "",
    original: { name: "隔离测试.md", content: Buffer.from("# 隔离测试政策\n\n用于验证迁移保留收藏。").toString("base64") }
  }), 201);
  const conversion = await json(await post(policies + "/" + policy.id + "/convert", {}));
  assert.equal((await post(policies + "/" + policy.id + "/publish",
    { attempt: conversion.attempt, confirmed: true, note: "隔离迁移测试" })).status, 200);
  assert.equal((await request(old.customer + "/api/v1/account/favorites/" + policy.policy_id,
    { method: "PUT", cookie })).status, 204);
  const id = randomUUID();
  const submission = { id, kind: "missing", message: "隔离迁移测试反馈", evidence: "隔离依据",
    context: { page: "catalog", filters: { q: "隔离旧查询" } } };
  assert.equal((await request(old.customer + "/api/v1/feedback", { method: "POST", body: submission, cookie })).status, 201);
  const item = "/ops/feedback/data/items/" + id;
  assert.equal((await post(old.operations + item + "/status", { status: "resolved", revision: 0, note: "隔离处理留痕" })).status, 204);
  const handled = await json(await request(old.operations + item, { operator: true }));
  const imported = await exec(process.execPath, [join(pools.root, "src/start-worker.ts"),
    "samples/hunan-joint-results.json", "samples/hunan-joint-results.xls"], {
    env: { ORTH_WORKER_DATABASE_URL: pools.worker.url, ORTH_DATA_DIR: pools.root }
  });
  const { price_id: priceId } = JSON.parse(imported.stdout);
  for (const action of ["review", "publish"]) {
    assert.equal((await post(old.governor + "/candidates/" + priceId + "/" + action, {})).status, 204);
  }
  const detail = "/api/v1/prices/" + priceId;
  const priceBefore = await json(await request(old.customer + detail));

  await upgrade(pools);
  const next = await endpoints(t, pools);
  assert.deepEqual((await json(await request(next.customer + "/api/v1/account/session", { cookie }))).account, account);
  assert.deepEqual((await json(await request(next.customer + "/api/v1/account/favorites", { cookie }))).items,
    [{ policy_id: policy.policy_id, title: "隔离迁移测试收藏", state: "published" }]);
  assert.deepEqual(await json(await request(next.operations + item, { operator: true })), handled);
  assert.deepEqual(await json(await request(next.customer + detail)), priceBefore);
  assert.equal((await request(next.customer + "/api/v1/feedback", { method: "POST", body: submission, cookie })).status, 200);
  assert.equal((await json(await request(next.governor + "/survey/tasks", { operator: true }))).length, 272);
  await assertPrivileges(pools);
});

test("1784596 的巡查、原件对账、台账及已发布价经 Web 合流保持原版本", async t => {
  const pools = await start(t, previousCollection);
  const old = await endpoints(t, pools, true);
  const { monitoredSource: source } = await pools.load("monitor-source.ts");
  const { runMonitor } = await pools.load("collection-monitor.ts");
  const workbook = await readFile("samples/hunan-joint-results.xls");
  const notice = Buffer.from(`<title>隔离迁移测试索引</title><a href="${source.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a>`);
  const run = await runMonitor({ pool: pools.worker.pool, dataDir: pools.root, due: true,
    readDocument: async url => url === source.notice_url ? notice : workbook });
  assert.equal(run.status, "succeeded");
  const versionPath = "/monitor/versions/" + run.version_id;
  const post = (path, body) => request(old.governor + path, { method: "POST", operator: true, body });
  const proposal = await json(await post(versionPath + "/propose", { operation: "initial" }));
  for (const action of ["review", "publish"]) {
    assert.equal((await post("/candidates/" + proposal.candidate_id + "/" + action, {})).status, 204);
  }
  const survey = JSON.parse(await readFile("samples/suzhou-sports-city-lead.json", "utf8"));
  const taskPath = `/survey/tasks/${survey.province_code}/${survey.round_id}`;
  const check = await json(await post(taskPath + "/checks", survey.check), 201);
  await json(await post(taskPath + "/leads", { ...survey.lead, ...check }), 201);
  const checkpoints = [versionPath, versionPath + "/reconciliation", "/monitor/runs/" + run.run_id, taskPath];
  const prior = await Promise.all(checkpoints.map(path => request(old.governor + path, { operator: true }).then(json)));
  const path = "/api/v1/prices/" + proposal.price_id;
  const before = await json(await request(old.customer + path));

  await upgrade(pools);
  const next = await endpoints(t, pools);
  const after = await json(await request(next.customer + path));
  assert.equal(after.price_id, before.price_id);
  assert.equal(after.amount, "5896.00");
  assert.equal(after.record_version, before.record_version);
  assert.equal(after.source.notice_url, before.source.notice_url);
  assert.deepEqual(await Promise.all(checkpoints.map(endpoint =>
    request(next.governor + endpoint, { operator: true }).then(json))), prior);
  const archived = await request(next.operations + "/ops" + versionPath + "/attachment", { operator: true });
  assert.equal(archived.status, 200);
  assert.deepEqual(Buffer.from(await archived.arrayBuffer()), workbook);
  assert.equal((await json(await request(next.governor + taskPath, { operator: true }))).status, "gap");
  await assertPrivileges(pools);
});
