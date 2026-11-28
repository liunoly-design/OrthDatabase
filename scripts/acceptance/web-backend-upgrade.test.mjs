import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createApplicationApp } from "../../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../../src/governance-api.ts";
import { createOperationsWeb } from "../../src/operations-web.ts";
import { httpBase } from "../../test/catalog-integration.ts";
import { testDatabase } from "../../test/postgres.ts";

const exec = promisify(execFile);
const testUrl = new URL(process.env.TEST_DATABASE_URL);
assert.ok(testUrl.protocol === "postgresql:" && testUrl.hostname === "127.0.0.1" &&
  testUrl.port === "45650" && testUrl.pathname === "/postgres", "Use the isolated integration cluster");
const origin = "https://orth-web-integration.example.test";
const operator = { user: "migration-reviewer", password: randomBytes(24).toString("hex") };
const authorization = "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64");
const finalNames = ["021-web-account.sql", "022-customer-feedback.sql"];

async function standalone(t, revision) {
  const db = await testDatabase(t);
  await mkdir(".orth-data", { recursive: true });
  const root = resolve(await mkdtemp(".orth-data/upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = await exec("git", ["archive", revision, "db", "src", "contracts", "package.json"],
    { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 });
  await writeFile(root + "/source.tar", archive.stdout);
  await exec("tar", ["-xf", root + "/source.tar", "-C", root]);
  const env = { ...process.env, DATABASE_URL: db.owner.options.connectionString };
  await exec(process.execPath, [root + "/src/migrate.ts"], { env });
  const [application, governance, publisher, worker] = await Promise.all([
    db.login("orth_application"), db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_worker")
  ]);
  const load = name => import(pathToFileURL(root + "/src/" + name).href);
  return { db, root, application, governance, publisher, worker, load };
}

const request = (path, method, body, cookie, ops = false) => fetch(path, { method, headers: {
  ...(body === undefined ? {} : { "Content-Type": "application/json" }),
  ...(cookie ? { Cookie: cookie } : {}), Origin: origin, ...(ops ? { Authorization: authorization } : {})
}, body: body === undefined ? undefined : JSON.stringify(body) });

const feedback = () => ({ id: randomUUID(), kind: "missing", message: "保留旧反馈",
  evidence: "隔离旧库依据", context: { page: "catalog", filters: { q: "旧查询" } } });

async function start(t, pools, createApp, createApi, createOps, accountOptions) {
  const app = await httpBase(t, createApp(pools.application.pool, accountOptions));
  const governance = await httpBase(t, createApi({ pool: pools.governance.pool,
    publisherPool: pools.publisher.pool, operator, dataDir: pools.root }));
  const ops = await httpBase(t, createOps(new URL(governance + governanceApiPath + "/"), new URL(app)));
  return { app, ops, governance: governance + governanceApiPath };
}

async function issue(pools, entry, name) {
  const { stdout } = await exec(process.execPath, [entry, name], {
    env: { ...process.env, ORTH_APPLICATION_DATABASE_URL: pools.application.url }
  });
  return stdout.trim();
}

async function login(app, key) {
  const reply = await request(app + "/api/v1/account/session", "POST", { key });
  assert.equal(reply.status, 200);
  const cookie = reply.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  return { cookie, session: await reply.json() };
}

async function migrations(db) {
  return (await db.owner.query(`SELECT filename FROM orth_migrations.applied
     WHERE filename LIKE '021-%' OR filename LIKE '022-%' ORDER BY filename`)).rows.map(row => row.filename);
}

async function repeat(db) {
  await Promise.all([db.migrate(), db.migrate()]);
  await db.migrate();
  assert.deepEqual(await migrations(db), finalNames);
}

async function boundaries({ application, governance, publisher, worker }) {
  for (const pool of [governance.pool, publisher.pool, worker.pool]) {
    for (const table of ["account", "web_key", "web_session", "policy_favorite", "customer_feedback", "feedback_rate"]) {
      await assert.rejects(pool.query("SELECT 1 FROM orth_app." + table + " LIMIT 1"), { code: "42501" });
    }
  }
  for (const pool of [application.pool, publisher.pool, worker.pool]) {
    for (const table of ["customer_feedback_v1", "customer_feedback_audit"]) {
      await assert.rejects(pool.query("SELECT 1 FROM orth_governance." + table + " LIMIT 1"), { code: "42501" });
    }
  }
  await assert.rejects(application.pool.query("SELECT 1 FROM orth_app.customer_feedback LIMIT 1"), { code: "42501" });
  await assert.rejects(application.pool.query("SELECT orth_governance.record_feedback_status(NULL,NULL,NULL,NULL,NULL)"), { code: "42501" });
  await assert.rejects(governance.pool.query("SELECT orth_app.receive_feedback(NULL,NULL,NULL,NULL,NULL,NULL)"), { code: "42501" });
}

test("upgrade the exact #11 schema, preserving feedback, receipt idempotency and handling history", async t => {
  const pools = await standalone(t, "52c71446352045c943ac949a4d8b33a37a6d57aa");
  assert.deepEqual(await migrations(pools.db), ["021-customer-feedback.sql"]);
  const old = await start(t, pools, (await pools.load("application/app.ts")).createApplicationApp,
    (await pools.load("governance-api.ts")).createGovernanceApi, (await pools.load("operations-web.ts")).createOperationsWeb);
  const submission = feedback();
  const oldDetail = old.ops + "/ops/feedback/data/items/" + submission.id;
  assert.equal((await request(old.app + "/api/v1/feedback", "POST", submission)).status, 201);
  assert.equal((await request(oldDetail + "/status", "POST",
    { status: "resolved", revision: 0, note: "迁移前结案" }, undefined, true)).status, 204);
  const before = await (await request(oldDetail, "GET", undefined, undefined, true)).json();

  await repeat(pools.db);
  const next = await start(t, pools, createApplicationApp, createGovernanceApi, createOperationsWeb, { origin });
  const detail = next.ops + "/ops/feedback/data/items/" + submission.id;
  assert.equal((await request(detail, "GET")).status, 401);
  assert.deepEqual(await (await request(detail, "GET", undefined, undefined, true)).json(), before);
  assert.equal((await request(next.app + "/api/v1/feedback", "POST", submission)).status, 200);
  const key = await issue(pools, "src/application/issue-web-key.ts", "来自反馈分支的应用读者");
  const { cookie, session } = await login(next.app, key);
  assert.equal(session.account.display_name, "来自反馈分支的应用读者");
  assert.equal((await request(detail, "GET", undefined, cookie)).status, 401);
  await boundaries(pools);
});

test("upgrade the exact #36 schema, preserving existing account, live session and policy favorite", async t => {
  const pools = await standalone(t, "f7e84282eaed159a9002466212fbf2acb73940dc");
  assert.deepEqual(await migrations(pools.db), ["021-web-account.sql"]);
  const old = await start(t, pools, (await pools.load("application/app.ts")).createApplicationApp,
    (await pools.load("governance-api.ts")).createGovernanceApi, (await pools.load("operations-web.ts")).createOperationsWeb, { origin });
  const key = await issue(pools, pools.root + "/src/application/issue-web-key.ts", "既有应用读者");
  const { cookie, session } = await login(old.app, key);
  const rename = await request(old.app + "/api/v1/account/profile", "PATCH", { display_name: "保留旧资料" }, cookie);
  assert.equal(rename.status, 200);
  const registry = old.governance + "/policies/versions";
  const created = await request(registry, "POST", {
    title: "保留旧收藏", summary: "迁移保留的演练政策", region: "湖南省", category: "人工关节",
    round: "GH-HD2024-1", published_date: "2024-09-19", source_url: "https://example.test/upgrade-policy",
    version_label: "本机验收", selector: "",
    original: { name: "迁移验收.md", content: Buffer.from("# 迁移验收\n\n用于核对存量收藏。\n").toString("base64") }
  }, undefined, true);
  assert.equal(created.status, 201);
  const { id, policy_id } = await created.json();
  const converted = await request(registry + "/" + id + "/convert", "POST", {}, undefined, true);
  assert.equal(converted.status, 200);
  const { attempt } = await converted.json();
  assert.equal((await request(registry + "/" + id + "/publish", "POST",
    { attempt, confirmed: true, note: "迁移前发布" }, undefined, true)).status, 200);
  assert.equal((await request(old.app + "/api/v1/account/favorites/" + policy_id, "PUT", undefined, cookie)).status, 204);

  await repeat(pools.db);
  const next = await start(t, pools, createApplicationApp, createGovernanceApi, createOperationsWeb, { origin });
  const persisted = await request(next.app + "/api/v1/account/session", "GET", undefined, cookie);
  assert.equal(persisted.status, 200);
  assert.deepEqual((await persisted.json()).account, { id: session.account.id, display_name: "保留旧资料" });
  const favorites = await request(next.app + "/api/v1/account/favorites", "GET", undefined, cookie);
  assert.deepEqual((await favorites.json()).items, [{ policy_id, title: "保留旧收藏", state: "published" }]);
  const submission = feedback();
  assert.equal((await request(next.app + "/api/v1/feedback", "POST", submission, cookie)).status, 201);
  const detail = await request(next.ops + "/ops/feedback/data/items/" + submission.id, "GET", undefined, undefined, true);
  const entry = await detail.json();
  assert.equal(entry.id, submission.id);
  assert.deepEqual(entry.context, submission.context);
  assert.doesNotMatch(JSON.stringify(entry), /保留旧资料|account_id|display_name/);
  await boundaries(pools);
});
