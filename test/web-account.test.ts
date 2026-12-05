import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { promisify } from "node:util";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const exec = promisify(execFile);
const origin = "https://customer.example.test";
const api = "/api/v1/account";
const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

test("Web uses an individually issued key and rotates and revokes server-side sessions", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const application = await db.login("orth_application");
  const base = await httpBase(t, createApplicationApp(application.pool, { origin }));
  const request = (path: string, method = "GET", cookie = "", body?: unknown,
    requestOrigin = origin, authorization = "") => fetch(base + api + path, { method, headers: {
    cookie, origin: requestOrigin, authorization,
    ...(body === undefined ? {} : { "content-type": "application/json" })
  }, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.match(await (await fetch(base + "/")).text(), /href="\/account"[^>]*>用户中心/);
  assert.equal((await fetch(base + "/account")).status, 200);
  const guest = await request("/session", "GET", "", undefined, origin, "Basic " + Buffer.from("reviewer:ops-password").toString("base64"));
  assert.deepEqual(await guest.json(), { enabled: true, account: null });
  const { stdout } = await exec(process.execPath, ["src/application/issue-web-key.ts", "采购读者"],
    { env: { ...process.env, ORTH_APPLICATION_DATABASE_URL: application.url } });
  const key = stdout.trim();
  assert.match(key, /^orth_web_[A-Za-z0-9_-]{43}$/);
  const invalid = await request("/session", "POST", "", { key: "reviewer:ops-password" });
  assert.equal(invalid.status, 401);
  assert.deepEqual(await invalid.json(), { error: "invalid_key" });
  assert.equal((await request("/session", "POST", "", { key }, "https://other.example.test")).status, 403);
  const first = await request("/session", "POST", "", { key });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const header = first.headers.get("set-cookie") ?? "";
  assert.match(header, /^__Host-orth_web_session=[\w-]+; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  const firstCookie = cookieOf(first);
  const profile = await first.json();
  assert.deepEqual(Object.keys(profile.account).sort(), ["display_name", "id"]);
  assert.equal(profile.account.display_name, "采购读者");
  assert.deepEqual(await (await request("/session", "GET", firstCookie)).json(), profile);
  const second = await request("/session", "POST", firstCookie, { key });
  assert.notEqual(cookieOf(second), firstCookie);
  assert.deepEqual(await second.json(), profile);
  assert.equal((await request("/session", "GET", firstCookie)).status, 401);
  const otherProcess = await httpBase(t, createApplicationApp(application.pool, { origin }));
  assert.deepEqual(await (await fetch(otherProcess + api + "/session", { headers: { cookie: cookieOf(second) } })).json(), profile);
  assert.equal((await request("/session", "DELETE", cookieOf(second), undefined, "null")).status, 403);
  assert.equal((await request("/session", "DELETE", cookieOf(second))).status, 204);
  assert.deepEqual(await (await request("/session", "GET", cookieOf(second))).json(), { error: "session_expired" });
});

test("profile belongs to the session account and survives login without merging equal names", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const application = await db.login("orth_application");
  const base = await httpBase(t, createApplicationApp(application.pool, { origin }));
  async function issue() {
    const { stdout } = await exec(process.execPath, ["src/application/issue-web-key.ts", "同名读者"],
      { env: { ...process.env, ORTH_APPLICATION_DATABASE_URL: application.url } });
    return stdout.trim();
  }
  const [firstKey, secondKey] = await Promise.all([issue(), issue()]);
  const login = async (key: string) => fetch(base + api + "/session", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ key })
  });
  const first = await login(firstKey);
  const second = await login(secondKey);
  const firstId = (await first.json()).account.id;
  const secondId = (await second.json()).account.id;
  assert.notEqual(firstId, secondId);
  const rename = (cookie: string, body: object, requestOrigin = origin) => fetch(base + api + "/profile", {
    method: "PATCH", headers: { cookie, origin: requestOrigin, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  assert.equal((await rename("", { display_name: "访客" })).status, 401);
  assert.equal((await rename(cookieOf(first), { display_name: " " })).status, 400);
  assert.equal((await rename(cookieOf(first), { display_name: "外部" }, "https://other.example.test")).status, 403);
  assert.equal((await rename(cookieOf(first), { display_name: " 新名称 ", id: secondId })).status, 400);
  const changed = await rename(cookieOf(first), { display_name: " 新名称 " });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { id: firstId, display_name: "新名称" });
  assert.deepEqual((await (await login(firstKey)).json()).account, { id: firstId, display_name: "新名称" });
  assert.deepEqual((await (await login(secondKey)).json()).account, { id: secondId, display_name: "同名读者" });
});

test("favorites follow the stable policy ID, isolate readers, and survive verified email linkage", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  // Recreate the pre-email schema before seeding the existing issued accounts and favorites.
  await db.owner.query(`
    DROP TABLE orth_app.mini_session, orth_app.mini_binding_code, orth_app.mini_wechat_identity,
      orth_app.email_code, orth_app.verified_email;
    DELETE FROM orth_migrations.applied WHERE filename IN ('040-web-email-account.sql', '056-mini-wechat-account.sql');
  `);
  const [application, operator, publisher] = await Promise.all([
    db.login("orth_application"), db.login("orth_governance"), db.login("orth_publisher")
  ]);
  const mailbox = new Map<string, string>();
  const base = await httpBase(t, createApplicationApp(application.pool, { origin, emailAuth: {
    codeSecret: "migration test secret only, 32 characters or longer",
    sendCode: async ({ email, code }) => { mailbox.set(email, code); }
  } }));
  const ops = await httpBase(t, createGovernanceApi({
    pool: operator.pool, publisherPool: publisher.pool, dataDir: ".orth-data",
    operator: { user: "reviewer", password: "test-policy" }
  })) + governanceApiPath;
  async function publish(version: string, date: string, policyId?: string) {
    const post = (path: string, data: object) => fetch(ops + "/policies" + path, {
      method: "POST", headers: {
        authorization: "Basic " + Buffer.from("reviewer:test-policy").toString("base64"),
        "content-type": "application/json"
      }, body: JSON.stringify(data)
    });
    const registered = await post("/versions", {
      policy_id: policyId, title: "验收政策 " + version, summary: "正式政策验收样本", region: "湖南省", category: "人工关节",
      round: "GH-HD2024-1", published_date: date, source_url: "https://example.test/official",
      version_label: version, selector: "",
      original: { name: "政策.md", content: Buffer.from("# 验收政策\n\n已批准公开。\n").toString("base64") }
    });
    assert.equal(registered.status, 201);
    const { policy_id, id } = await registered.json();
    const converted = await post("/versions/" + id + "/convert", {});
    assert.equal(converted.status, 200);
    const { attempt } = await converted.json();
    assert.equal((await post("/versions/" + id + "/publish", { attempt, confirmed: true, note: "核验正文" })).status, 200);
    return { policy_id, id };
  }
  async function issue(name: string) {
    return (await exec(process.execPath, ["src/application/issue-web-key.ts", name],
      { env: { ...process.env, ORTH_APPLICATION_DATABASE_URL: application.url } })).stdout.trim();
  }
  const request = (path: string, cookie = "", method = "GET", body?: object, requestOrigin = origin) =>
    fetch(base + api + path, { method, headers: { cookie, origin: requestOrigin,
      ...(body ? { "content-type": "application/json" } : {})
    }, body: body ? JSON.stringify(body) : undefined });
  const firstKey = await issue("读者一");
  const first = await request("/session", "", "POST", { key: firstKey });
  const firstCookie = cookieOf(first);
  const { account: firstAccount } = await first.json();
  const second = await request("/session", "", "POST", { key: await issue("读者二") });
  const secondCookie = cookieOf(second);
  const { account: secondAccount } = await second.json();
  const original = await publish("首版", "2024-09-19");
  const policy = original.policy_id;
  const favorite = "/favorites/" + policy;
  assert.equal((await fetch(base + "/api/v1/policies/" + policy)).status, 401);
  assert.equal((await fetch(base + "/api/v1/policies/" + policy, { headers: { cookie: firstCookie } })).status, 200);
  assert.equal((await request("/favorites")).status, 401);
  assert.equal((await request(favorite, "", "PUT")).status, 401);
  assert.equal((await request(favorite, firstCookie, "PUT", undefined, "https://untrusted.example.test")).status, 403);
  assert.deepEqual(await (await request(favorite, firstCookie)).json(), { saved: false });
  assert.equal((await request("/favorites/" + original.id, firstCookie, "PUT")).status, 404);
  assert.equal((await request("/favorites/" + randomUUID(), firstCookie, "PUT")).status, 404);
  assert.deepEqual(await Promise.all([request(favorite, firstCookie, "PUT"), request(favorite, firstCookie, "PUT")]
    .map(async result => (await result).status)), [204, 204]);
  assert.deepEqual(await (await request(favorite, firstCookie)).json(), { saved: true });
  assert.deepEqual(await (await request(favorite, secondCookie)).json(), { saved: false });
  assert.equal((await request(favorite, secondCookie, "DELETE")).status, 204);
  assert.equal((await (await request("/favorites", secondCookie)).json()).total, 0);
  const newer = await publish("修正版", "2024-09-20", policy);
  assert.equal((await request("/session", firstCookie, "DELETE")).status, 204);
  assert.equal((await request(favorite, firstCookie)).status, 401);
  await db.migrate();
  await db.migrate();
  const email = "reviewed-reader@example.test";
  async function link(accountId: string, address: string, evidence: string, databaseUrl = db.ownerUrl) {
    const processResult = spawn(process.execPath, ["src/application/link-verified-email.ts"], {
      env: { ...process.env, ORTH_ACCOUNT_MIGRATION_DATABASE_URL: databaseUrl },
      stdio: ["pipe", "ignore", "ignore"]
    });
    const ended = once(processResult, "close");
    processResult.stdin.end(JSON.stringify({
      account_id: accountId, email: address, verification_reference: evidence
    }));
    return (await ended)[0];
  }
  assert.equal(await link(firstAccount.id, email, ""), 1);
  assert.equal(await link(firstAccount.id, email, "已核验关联 A-1", application.url), 1);
  assert.equal(await link(firstAccount.id, email, "已核验关联 A-1"), 0);
  assert.equal(await link(firstAccount.id, email.toUpperCase(), "已核验关联 A-1"), 0);
  assert.equal(await link(secondAccount.id, email, "其他账号"), 1);
  assert.equal(await link(firstAccount.id, "another@example.test", "其他邮箱"), 1);

  const auth = { email, intent: "login" };
  assert.equal((await request("/email/request", "", "POST", auth)).status, 202);
  const verified = await request("/email/verify", "", "POST", { ...auth, code: mailbox.get(email) });
  assert.equal(verified.status, 200);
  assert.deepEqual((await verified.json()).account, firstAccount);
  const returned = cookieOf(verified);
  assert.equal((await fetch(ops + "/sources", { headers: { cookie: returned } })).status, 401);
  assert.deepEqual((await (await request("/session", "", "POST", { key: firstKey })).json()).account, firstAccount);
  assert.deepEqual(await (await request("/favorites", returned)).json(), {
    total: 1, page_size: 20, items: [{ policy_id: policy, title: "验收政策 修正版", state: "published" }]
  });

  // Isolated fixture for a policy removed from the public projection; the live publisher keeps its immutability rule.
  await db.owner.query("ALTER TABLE orth_governance.policy_version DISABLE TRIGGER published_policy_immutable");
  await db.owner.query(`
    UPDATE orth_governance.policy_version SET state = 'withdrawn', markdown = NULL, paragraphs = NULL,
      converter = NULL, published_at = NULL, published_by = NULL, review_note = NULL,
      withdrawn_at = clock_timestamp(), withdrawn_by = 'fixture', withdrawal_note = 'private withdrawal evidence'
    WHERE id = ANY($1::uuid[])
  `, [[original.id, newer.id]]);
  await db.owner.query("ALTER TABLE orth_governance.policy_version ENABLE TRIGGER published_policy_immutable");
  assert.equal((await fetch(base + "/api/v1/policies/" + policy, { headers: { cookie: returned } })).status, 404);
  const unavailable = await fetch(base + "/policies/" + policy, { headers: { cookie: returned } });
  assert.equal(unavailable.status, 404);
  assert.match(await unavailable.text(), /政策已撤回或暂不可读/);
  assert.deepEqual(await (await request("/favorites", returned)).json(), {
    total: 1, page_size: 20, items: [{ policy_id: policy, title: null, state: "unavailable" }]
  });
  assert.equal((await request(favorite, secondCookie, "PUT")).status, 404);
  for (let i = 0; i < 2; i++) assert.equal((await request(favorite, returned, "DELETE")).status, 204);
  assert.equal((await (await request("/favorites", returned)).json()).total, 0);
  await assert.rejects(operator.pool.query("SELECT key_digest FROM orth_app.web_key"), { code: "42501" });
  await assert.rejects(publisher.pool.query("SELECT token_digest FROM orth_app.web_session"), { code: "42501" });
});

test("expiry rejects private operations while public routes and error messages stay safe", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const [application, governance] = await Promise.all([db.login("orth_application"), db.login("orth_governance")]);
  const enabled = await httpBase(t, createApplicationApp(application.pool, { origin, sessionSeconds: 60 }));
  const disabled = await httpBase(t, createApplicationApp(application.pool));
  const broken = await httpBase(t, createApplicationApp(governance.pool, { origin }));
  const key = (await exec(process.execPath, ["src/application/issue-web-key.ts", "到期验收"],
    { env: { ...process.env, ORTH_APPLICATION_DATABASE_URL: application.url } })).stdout.trim();
  const body = JSON.stringify({ key });
  const post = (base: string, json: string, requestOrigin?: string) => fetch(base + api + "/session", {
    method: "POST", headers: {
      ...(requestOrigin ? { origin: requestOrigin } : {}), "content-type": "application/json"
    }, body: json
  });
  assert.equal((await post(enabled, body)).status, 403);
  assert.equal((await post(disabled, body, origin)).status, 503);
  assert.deepEqual(await (await fetch(disabled + api + "/session")).json(), { enabled: false, account: null });
  assert.equal((await post(enabled, JSON.stringify({ key: "orth_web_" + randomBytes(32).toString("base64url") }), origin)).status, 401);
  const login = await post(enabled, body, origin);
  const cookie = cookieOf(login);
  const { account } = await login.json();
  assert.ok(cookie);
  assert.equal((await fetch(enabled + api + "/favorites", { headers: { cookie } })).status, 200);
  // Advance the stored deadline in the isolated DB to test the actual server expiry comparison without a long sleep.
  await db.owner.query("UPDATE orth_app.web_session SET expires_at = statement_timestamp() WHERE account_id = $1", [account.id]);
  for (const [path, method] of [["/session", "GET"], ["/profile", "PATCH"], ["/favorites", "GET"],
    ["/favorites/" + randomUUID(), "PUT"], ["/favorites/" + randomUUID(), "DELETE"]]) {
    const response = await fetch(enabled + api + path, { method, headers: { cookie, origin } });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "session_expired" });
  }
  for (const path of ["/catalog/search", "/api/v1/catalog/search"]) {
    assert.equal((await fetch(enabled + path, { headers: { cookie } })).status, 200);
  }
  assert.equal((await fetch(enabled + "/policies", { headers: { cookie }, redirect: "manual" })).status, 303);
  assert.equal((await fetch(enabled + "/api/v1/policies", { headers: { cookie } })).status, 401);

  const logged = t.mock.method(console, "error", () => {});
  const malformed = await post(enabled, body.slice(0, -1), origin);
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "invalid_request" });
  const oversized = await post(enabled, JSON.stringify({ key, extras: "x".repeat(3000) }), origin);
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: "invalid_request" });
  const connectionError = await post(broken, body, origin);
  assert.equal(connectionError.status, 500);
  assert.deepEqual(await connectionError.json(), { error: "account_unavailable" });
  assert.deepEqual(logged.mock.calls.map(call => call.arguments), [["Web account request failed"]]);
});
