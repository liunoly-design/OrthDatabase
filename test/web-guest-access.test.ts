import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { WebCatalogSearch } from "../contracts/catalog-web-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { httpBase } from "./catalog-integration.ts";
import { sample, seedWebCatalog } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const origin = "https://orth.example.test";
const api = "/api/v1";
const search = "/catalog/search";

async function start(t: TestContext) {
  const db = await testDatabase(t);
  await db.migrate();
  await seedWebCatalog(db.owner);
  const role = await db.login("orth_application");
  const inbox = new Map<string, string>();
  const base = await httpBase(t, createApplicationApp(role.pool, {
    origin, catalogNow: () => new Date("2025-01-10T04:00:00Z"),
    emailAuth: { codeSecret: "test guest access email delivery secret", sendCode: async ({ email, code }) => { inbox.set(email, code); } }
  }));
  return { db, base, inbox };
}

test("游客每种条件只显示配置的首屏，旧入口沿用相同的限制", async t => {
  const { db, base } = await start(t);
  async function firstPage(query: string) {
    const response = await fetch(base + api + search + query);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const page: WebCatalogSearch = await response.json();
    assert.equal(page.previous, null);
    assert.equal(page.next, null);
    return page.items;
  }
  assert.equal((await firstPage("")).length, 20);
  const options = await fetch(base + api + search + "/options?kind=system");
  assert.equal(options.status, 200);
  assert.equal(options.headers.get("cache-control"), "private, no-store");
  const facets = await options.json();
  assert.ok(facets.categories.length > 0);
  assert.deepEqual(Object.keys(facets), ["categories"]);
  assert.equal((await fetch(base + api + search + "/options?kind=unknown")).status, 400);
  await db.owner.query("UPDATE orth_app.web_guest_limits SET page_size = 2");
  const systems = await firstPage("?kind=system&page=1");
  const products = await firstPage("?kind=products&q=关节");
  assert.equal(systems.length, 2);
  assert.equal(products.length, 2);
  assert.ok(systems.every(row => row.kind === "system"));
  assert.ok(products.every(row => row.kind !== "system"));

  const legacy = await fetch(base + api + "/catalog/systems?q=GH0101003122");
  assert.equal(legacy.status, 200);
  assert.equal(new URL(legacy.url).pathname, api + search);
  assert.deepEqual((await legacy.json() as WebCatalogSearch).items.map(row => row.key.value), [sample.systems[0].key.value]);

  const { namespace, value } = sample.systems[0].key;
  const cursor = Buffer.from(JSON.stringify(["system", namespace, value])).toString("base64url");
  for (const url of [api + search + "?page=2", api + search + "?after=" + cursor,
    api + search + "?before=" + cursor, api + "/catalog/systems?after=valid-old-cursor", "/catalog/products?page=2"]) {
    const response = await fetch(base + url, { redirect: "manual" });
    assert.equal(response.status, 401, url);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  assert.equal((await fetch(base + api + "/prices")).status, 401, "旧报价集合仍按沿革权限保护");
});

const archivePath = (kind: string, { namespace, value }: { namespace: string; value: string }) =>
  `/catalog/archive/${kind}/${encodeURIComponent(namespace)}/${encodeURIComponent(value)}`;

function request(base: string, path: string, cookie = "", options: RequestInit = {}) {
  return fetch(base + path, { ...options, redirect: "manual", headers: { cookie, ...options.headers } });
}

async function guestCookie(base: string) {
  const landing = await request(base, "/");
  const entry = landing.headers.getSetCookie().find(cookie => cookie.startsWith("__Host-orth_web_guest="));
  assert.ok(entry);
  assert.match(entry, /Max-Age=\d+; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Lax$/);
  return entry.split(";")[0];
}

test("档案直链和 API 对同一游客并发发放一次额度，重访与无效请求沿用规则", async t => {
  const { db, base } = await start(t);
  const cookie = await guestCookie(base);
  const first = archivePath("system", sample.systems[0].key);
  const second = archivePath("system", sample.systems[1].key);
  const third = archivePath("system", sample.systems[2].key);
  const invalid = archivePath("system", { ...sample.systems[0].key, value: "no-such-system" });
  assert.equal((await request(base, invalid, cookie)).status, 404);
  assert.equal((await request(base, api + invalid, cookie)).status, 404);
  assert.equal((await request(base, first, cookie, { method: "HEAD" })).status, 401);

  const requests = [first + "?tab=materials&q=关节", api + second];
  const results = await Promise.all(requests.map(path => request(base, path, cookie)));
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
  const allowed = results[0].ok ? first : second;
  const blocked = results[0].ok ? second : first;
  const retry = await request(base, blocked + "?tab=udi&q=关节", cookie);
  assert.equal(retry.status, 401);
  assert.equal(retry.headers.get("cache-control"), "private, no-store");
  const html = await retry.text();
  for (const intent of ["login", "register"]) {
    const href = new RegExp(`href="(/${intent}\\?[^"]+)"`).exec(html)?.[1];
    assert.ok(href);
    assert.equal(new URL(href, origin).searchParams.get("next"),
      blocked + "?tab=udi&q=" + encodeURIComponent("关节"));
  }
  assert.equal((await request(base, api + allowed, cookie)).status, 200);
  const alias = allowed.replace("/catalog/archive/system/", "/catalog/systems/");
  const oldPage = await request(base, alias, cookie);
  assert.equal(oldPage.status, 307);
  assert.equal(oldPage.headers.get("location"), allowed);
  const stale = await request(base, api + blocked, cookie, { headers: { "if-none-match": "*" } });
  assert.equal(stale.status, 401);
  assert.deepEqual(await stale.json(), { error: "guest_archive_limit" });
  assert.equal((await request(base, blocked, await guestCookie(base))).status, 200);

  await db.owner.query("UPDATE orth_app.web_guest_limits SET archive_limit = 2");
  assert.equal((await request(base, blocked, cookie)).status, 200);
  assert.equal((await request(base, third, cookie)).status, 401);
  await db.owner.query("UPDATE orth_app.web_guest_limits SET archive_limit = 0");
  assert.equal((await request(base, allowed, cookie)).status, 200);
  assert.equal((await request(base, third, await guestCookie(base))).status, 401);
});

test("旧分享沿用已解锁档案或原价格编码，登录后接续受限档案", async t => {
  const { base, inbox } = await start(t);
  const system = sample.systems[0].key;
  const archive = archivePath("system", system);
  const award = sample.prices.find(price => price.price_id === "aj_f627116755ca95eb79f372547034d66a")!;
  const linkedQuote = "/catalog/quotes/" + award.price_id;
  const official = "/prices/" + award.price_id;
  const priceQueries = [linkedQuote, api + linkedQuote, official, api + official + "?include_correction=1"];

  const linked = await guestCookie(base);
  assert.equal((await request(base, archive, linked)).status, 200);
  for (const path of priceQueries) {
    const response = await request(base, path, linked);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  const original = await (await request(base, api + official + "?include_correction=1", linked)).json();
  assert.equal(original.amount, award.amount);
  assert.equal(original.superseded_by_price_id, undefined);
  const other = archivePath("component", sample.components[0].key);
  const trace = "/catalog/quotes/cp_sz_gh_hd2021_1_5885";
  assert.equal((await request(base, api + trace, linked)).status, 401);
  assert.equal((await request(base, api + "/specifications/prices/cp_sz_gh_hd2021_1_5885", linked)).status, 401);
  const limit = await request(base, other + "?tab=procurement", linked);
  assert.equal(limit.status, 401);

  const email = "guest-continuation@example.test";
  const continuation = { email, intent: "register" };
  const post = (path: string, body: object) => request(base, api + "/account/email" + path, linked, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body)
  });
  assert.equal((await post("/request", continuation)).status, 202);
  const target = other + "?tab=procurement";
  const verified = await post("/verify", { ...continuation, code: inbox.get(email), next: target });
  assert.equal(verified.status, 200);
  assert.equal((await verified.json()).next, target);
  const session = verified.headers.getSetCookie().find(cookie => cookie.startsWith("__Host-orth_web_session="))?.split(";")[0];
  assert.ok(session);
  const opened = await request(base, target, linked + "; " + session);
  assert.equal(opened.status, 200);
  const details = await request(base, api + other, linked + "; " + session);
  assert.equal(details.status, 200);

  // This category quote belongs to multiple systems. A bare share uses one stable quote slot.
  const independent = await guestCookie(base);
  assert.equal((await request(base, official, independent)).status, 200);
  for (const path of priceQueries) assert.equal((await request(base, path, independent)).status, 200);
  assert.equal((await request(base, archive, independent)).status, 401);
  assert.equal((await request(base, api + trace, independent)).status, 401);

  // A quote link carrying a verified system key consumes that same system's archive slot.
  const direct = await guestCookie(base);
  const context = new URLSearchParams({ object_namespace: system.namespace, object_value: system.value });
  assert.equal((await request(base, linkedQuote + "?" + context, direct)).status, 200);
  assert.equal((await request(base, archive, direct)).status, 200);
  assert.equal((await request(base, other, direct)).status, 401);
});

test("证书附页沿用对应耗材的额度，企业档案首屏不返回游标", async t => {
  const { db, base } = await start(t);
  const component = sample.components.find(record => record.key.value === "cc20e421-0a13-11ea-99e3-fa163e0a8baf")!;
  const object = archivePath("component", component.key);
  const certificate = "/catalog/entities/registration/国械注准20173130995";
  const scope = new URLSearchParams({
    object_kind: "component", object_namespace: component.key.namespace, object_value: component.key.value
  });
  const enterprise = "/catalog/entities/enterprise/天津正天医疗器械有限公司";
  const cookie = await guestCookie(base);
  assert.equal((await request(base, object, cookie)).status, 200);
  assert.equal((await request(base, certificate + "?" + scope, cookie)).status, 200);
  assert.equal((await request(base, api + certificate + "?" + scope, cookie)).status, 200);
  assert.equal((await request(base, enterprise, cookie)).status, 401);
  assert.equal((await request(base, api + enterprise, cookie)).status, 401);

  await db.owner.query("UPDATE orth_app.web_guest_limits SET page_size = 2");
  const fresh = await guestCookie(base);
  const first = await request(base, api + enterprise, fresh);
  assert.equal(first.status, 200);
  const data = await first.json();
  assert.equal(data.items.length, 2);
  assert.equal(data.previous, null);
  assert.equal(data.next, null);
  assert.equal((await request(base, enterprise + "?entity_page=2", fresh)).status, 401);
  assert.equal((await request(base, api + enterprise + "?after=former-cursor", fresh)).status, 401);
});
