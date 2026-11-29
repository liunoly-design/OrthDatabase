import assert from "node:assert/strict";
import { test } from "node:test";
import { accountTokenDigest, issueWebKey } from "../src/application/account-key.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const origin = "https://orth.example.test";
const api = "/api/v1/account";
const enabled = { catalog: true, procurement: true, policies: true, analysis: true, price_history: true };
const limits = { page_size: 20, archive_limit: 1 };

test("默认用户组、分组访问和后台变更记录使用同一套 Web 会话", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const role = await db.login("orth_application");
  const codes = new Map<string, string>();
  const base = await httpBase(t, createApplicationApp(role.pool, { origin, emailAuth: {
    codeSecret: "unit test secret for account permissions only",
    sendCode: async ({ email, code }) => { codes.set(email, code); }
  } }));
  const request = (path: string, cookie = "", method = "GET", body?: object) => fetch(base + path, {
    method, redirect: "manual", headers: { cookie, origin, ...(body && { "content-type": "application/json" }) },
    body: body && JSON.stringify(body)
  });
  const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

  assert.deepEqual(await (await request(api + "/access")).json(), {
    group: null, permissions: null, admin: false, guest_limits: limits
  });
  assert.equal((await request("/api/v1/policies")).status, 401);
  const loginPage = await request("/topics");
  assert.equal(loginPage.status, 303);
  assert.equal(loginPage.headers.get("location"), "/login?next=%2Ftopics");
  const topic = "/procurement?" + new URLSearchParams({ round_id: "GH-HD2024-1", region: "湖南省" });
  const execution = "/api/v1/procurement/execution?round_id=GH-HD2024-1";
  assert.equal((await request(execution)).status, 401);
  const topicLogin = await request(topic);
  assert.equal(topicLogin.status, 303);
  assert.equal(new URL(topicLogin.headers.get("location")!, origin).searchParams.get("next"), topic);

  const email = "access@example.test";
  const registration = { email, intent: "register" };
  assert.equal((await request(api + "/email/request", "", "POST", registration)).status, 202);
  const registered = await request(api + "/email/verify", "", "POST", { ...registration, code: codes.get(email) });
  assert.equal(registered.status, 200);
  const reader = cookieOf(registered);
  const { account } = await registered.json();
  assert.ok(reader);
  const initial = await (await request(api + "/access", reader)).json();
  assert.deepEqual(initial.permissions, enabled);
  assert.equal(initial.group.name, "默认用户组");
  assert.equal((await request("/api/v1/policies", reader)).status, 200);
  assert.equal((await request(api + "/admin", reader)).status, 403);

  const key = issueWebKey();
  const { rows: [manager] } = await db.owner.query<{ account_id: string }>(
    "INSERT INTO orth_app.account(display_name) VALUES ('权限管理员') RETURNING account_id"
  );
  await db.owner.query("INSERT INTO orth_app.web_key(account_id,key_digest) VALUES ($1,$2)", [manager.account_id, accountTokenDigest(key)]);
  await db.owner.query("INSERT INTO orth_app.web_access_administrator(account_id) VALUES ($1)", [manager.account_id]);
  const administrator = cookieOf(await request(api + "/session", "", "POST", { key }));
  assert.ok(administrator);
  assert.equal((await request("/account/access", administrator)).status, 200);
  const restricted = { ...enabled, procurement: false, policies: false, price_history: false };
  const created = await request(api + "/admin/groups", administrator, "POST", { name: "查价组", permissions: restricted });
  assert.equal(created.status, 201);
  const group = await created.json();
  assert.equal((await request(api + "/admin/accounts/" + account.id, administrator, "PUT", { group_id: group.id })).status, 204);
  assert.deepEqual((await (await request(api + "/access", reader)).json()).permissions, restricted);
  for (const path of ["/api/v1/policies", "/api/v1/procurement/topics", execution, topic, "/api/v1/account/favorites",
    "/API/V1/PRICES/", "/api/v1/catalog/prices/example/systems", "/catalog/prices/example/systems",
    "/api/v1/specifications/lookup", "/api/v1/catalog/systems", "/catalog/products"]) {
    const denied = await request(path, reader);
    assert.equal(denied.status, 403, path);
    assert.equal(denied.headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await request("/api/v1/catalog/search", reader)).status, 200);
  assert.equal((await request("/api/v1/catalog/search", reader)).headers.get("cache-control"), "private, no-store");
  const archive = await request("/prices", reader);
  const links = await archive.text();
  assert.match(links, /href="\/catalog\/search"/);
  assert.doesNotMatch(links, /href="\/(policies|topics)"/);
  assert.equal((await request("/api/v1/policies", administrator)).status, 200);
  assert.equal((await request("/api/v1/analysis/files", reader)).status, 403);
  assert.equal((await request(api + "/admin/groups/" + group.id, administrator, "PUT", {
    name: "查价组", permissions: { ...restricted, policies: true }
  })).status, 204);
  assert.equal((await request("/api/v1/policies", reader)).status, 200, "已有会话在下一次请求应用组变更");
  assert.equal((await request(api + "/admin/groups/" + group.id, administrator, "PUT", {
    name: "查价组", permissions: { ...enabled, catalog: false, analysis: false }
  })).status, 204);
  assert.equal((await request("/", reader)).status, 200);
  assert.equal((await request("/api/v1/catalog/search", reader)).status, 403);
  assert.equal((await request("/api/v1/catalog/search/options", reader)).status, 403);
  assert.equal((await request("/api/v1/catalog/systems", reader)).status, 403, "沿革需要耗材查询权限");
  assert.equal((await request("/analysis", reader)).status, 403);
  assert.equal((await request("/api/v1/analysis/files", reader)).status, 403);
  assert.equal((await request("/api/v1/procurement/topics", reader)).status, 200);
  assert.equal((await request(execution, reader)).status, 200);
  assert.equal((await request(topic, reader)).status, 200);
  assert.equal((await request("/api/v1/catalog/systems", administrator)).status, 200);

  const changed = { page_size: 13, archive_limit: 2 };
  assert.equal((await request(api + "/admin/guest-limits", administrator, "PUT", changed)).status, 204);
  assert.deepEqual((await (await request(api + "/access")).json()).guest_limits, changed);
  const panel = await (await request(api + "/admin", administrator)).json();
  const audit = panel.audit.find((entry: { action: string }) => entry.action === "guest_limits");
  assert.deepEqual(audit.before, limits);
  assert.deepEqual(audit.after, changed);
  assert.equal(audit.actor_id, manager.account_id);
  assert.equal(audit.actor_name, "权限管理员");
  assert.ok(Number.isFinite(Date.parse(audit.changed_at)));
  assert.equal((await fetch(base + api + "/admin", { headers: { authorization: "Basic " + Buffer.from("operator:password").toString("base64") } })).status, 401);
  assert.equal((await request(api + "/admin/guest-limits", reader, "PUT", limits)).status, 403);
  await assert.rejects(role.pool.query("UPDATE orth_app.web_guest_limits SET page_size = 1"), { code: "42501" });
  await assert.rejects(role.pool.query("INSERT INTO orth_app.web_access_administrator(account_id) VALUES ($1)", [account.id]), { code: "42501" });
});
