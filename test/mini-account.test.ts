import assert from "node:assert/strict";
import { test } from "node:test";
import { accountTokenDigest, issueWebKey } from "../src/application/account-key.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { miniWechatFromEnv } from "../src/application/mini-wechat.ts";
import { httpBase } from "./catalog-integration.ts";
import { seedWebCatalog, sourceRows } from "./catalog-web-fixture.ts";
import { withMiniPreview } from "./mini-preview.ts";
import { testDatabase } from "./postgres.ts";

const origin = "https://orth.example.test";
const appId = "wx0123456789abcdef";
const web = "/api/v1/account";
const mini = "/api/v1/mini/session";
const award = "aj_f627116755ca95eb79f372547034d66a";
const sharedPrice = "/api/v1/prices/" + award;
const miniData = (token: string) => ({ authorization: "Bearer " + token, "X-Orth-Mini-Client": "1" });

test("微信换票只使用配置的官方 HTTPS 接口，并仅返回服务端核验的 openid", async () => {
  const secret = "test-secret";
  const env = { ORTH_MINIPROGRAM_APP_ID: appId, ORTH_MINIPROGRAM_APP_SECRET: secret };
  let reply: object = { openid: "wx-reader", session_key: "private", unionid: "unused" };
  const wechat = miniWechatFromEnv(env, async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, "https://api.weixin.qq.com/sns/jscode2session");
    assert.deepEqual(Object.fromEntries(url.searchParams),
      { appid: appId, secret, js_code: "temporary-ticket", grant_type: "authorization_code" });
    assert.equal(options?.redirect, "error");
    assert.ok(options?.signal);
    return Response.json(reply);
  })!;
  assert.equal(await wechat.exchangeCode("temporary-ticket"), "wx-reader");
  reply = { errcode: 40029, openid: "ignore" };
  assert.equal(await wechat.exchangeCode("temporary-ticket"), null);
  reply = { errcode: 40163 };
  assert.equal(await wechat.exchangeCode("temporary-ticket"), null);
  reply = { errcode: -1, errmsg: "upstream internal error" };
  await assert.rejects(wechat.exchangeCode("temporary-ticket"), /WeChat code exchange unavailable/);
  assert.equal(miniWechatFromEnv({}), undefined);
  assert.throws(() => miniWechatFromEnv({ ORTH_MINIPROGRAM_APP_ID: appId }), /Invalid ORTH_MINIPROGRAM/);
});

test("MINI-01 与 MINI-02 本地验证 Web 邮箱、微信绑定、分离会话、实时用户组、游客与旧分享", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  await seedWebCatalog(db.owner, sourceRows);
  const { pool } = await db.login("orth_application");
  const issued = new Map<string, string>();
  const tickets = new Map<string, string>();
  const email = "mini-verified@example.test";
  const base = await httpBase(t, createApplicationApp(pool, {
    origin, sessionSeconds: 60,
    emailAuth: { codeSecret: "only for local test xxxxxxxxxxxxxxxx", resendSeconds: 0,
      sendCode: async ({ email, code }) => { issued.set(email, code); } },
    miniWechat: { appId, exchangeCode: async code => {
      if (code === "upstream-unavailable") throw Error("provider transport contains private data");
      const openid = tickets.get(code) ?? null;
      tickets.delete(code);
      return openid;
    } }
  }));
  const get = (path: string, headers: HeadersInit = {}) => fetch(base + path, { headers, redirect: "manual" });
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const cookie = (response: Response) => response.headers.getSetCookie()[0]?.split(";", 1)[0] ?? "";
  const registration = { email, intent: "register" };
  assert.equal((await post(web + "/email/request", registration, { origin })).status, 202);
  const verified = await post(web + "/email/verify", { ...registration, code: issued.get(email) }, { origin });
  assert.equal(verified.status, 200);
  const webCookie = cookie(verified);
  const { account } = await verified.json();
  const bind = (cookie: string, requestOrigin = origin) => post(web + "/mini-binding", {}, { cookie, origin: requestOrigin });

  const key = issueWebKey();
  const { rows: [{ account_id: legacy }] } = await db.owner.query(`
    INSERT INTO orth_app.account(display_name) VALUES ('独立访问密钥账号') RETURNING account_id
  `);
  await db.owner.query("INSERT INTO orth_app.web_key VALUES($1,$2)", [legacy, accountTokenDigest(key)]);
  const legacyCookie = cookie(await post(web + "/session", { key }, { origin }));
  assert.equal((await bind(legacyCookie)).status, 403);
  assert.equal((await bind("")).status, 401);
  assert.equal((await bind(webCookie, "https://other.example.test")).status, 403);
  assert.deepEqual(await (await get(web + "/mini-binding", { cookie: webCookie })).json(), { enabled: true, eligible: true });

  assert.equal((await post(mini, { code: "forged", account_id: account.id })).status, 400);
  assert.equal((await post(mini, { code: "forged", openid: "reader" })).status, 400);
  assert.deepEqual(await (await post(mini, { code: "forged" })).json(), { error: "invalid_wechat_code" });
  assert.deepEqual(await (await post(mini, { code: "upstream-unavailable" })).json(), { error: "wechat_unavailable" });
  const login = (code: string, identity: string, bindingCode?: string) => {
    tickets.set(code, identity);
    return post(mini, { code, ...(bindingCode && { binding_code: bindingCode }) });
  };
  assert.deepEqual(await (await login("before-binding", "reader")).json(), { error: "binding_required" });
  const newBinding = async () => {
    const response = await bind(webCookie);
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).code as string;
  };
  const replaced = await newBinding();
  const expired = await newBinding();
  assert.equal((await login("replaced", "reader", replaced)).status, 409);
  await db.owner.query("UPDATE orth_app.mini_binding_code SET expires_at=clock_timestamp()");
  assert.equal((await login("expired", "reader", expired)).status, 409);
  const bindingCode = await newBinding();
  const concurrent = await Promise.all([login("first", "reader", bindingCode), login("second", "reader", bindingCode)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  const { token } = await concurrent.find(response => response.ok)!.json();
  const miniHeaders = miniData(token);
  assert.equal((await login("other-wechat", "different-reader", await newBinding())).status, 409);
  assert.equal((await get(mini, { cookie: webCookie })).status, 200);
  assert.equal((await (await get(mini, { cookie: webCookie })).json()).account, null);
  assert.equal((await (await get(web + "/session", miniHeaders)).json()).account, null);
  assert.equal((await get(web + "/admin", miniHeaders)).status, 401);
  const native = await (await get(mini, miniHeaders)).json();
  assert.deepEqual(native.account, account);
  assert.deepEqual(native.access, await (await get(web + "/access", { cookie: webCookie })).json());
  assert.deepEqual(await (await get(sharedPrice, miniHeaders)).json(), await (await get(sharedPrice, { cookie: webCookie })).json());

  await db.owner.query("UPDATE orth_app.web_access_group SET permissions=jsonb_set(permissions,'{price_history}','false')");
  assert.equal((await get("/api/v1/prices", miniHeaders)).status, 403);
  assert.equal((await get("/api/v1/prices", { cookie: webCookie })).status, 403);
  assert.equal((await get("/api/v1/catalog/search?q=GB-6", miniHeaders)).status, 200);
  await db.owner.query("UPDATE orth_app.web_access_group SET permissions=jsonb_set(permissions,'{catalog}','false')");
  for (const headers of [miniHeaders, { cookie: webCookie }]) {
    assert.equal((await get(sharedPrice, headers)).status, 403);
    assert.equal((await get("/api/v1/catalog/udi/lookup?di=06941397814938", headers)).status, 403);
  }
  await db.owner.query("UPDATE orth_app.web_access_group SET permissions=jsonb_set(permissions,'{catalog}','true')");

  const guest = await (await get(mini)).json();
  const guestHeaders = { "X-Orth-Mini-Client": "1", "X-Orth-Mini-Guest": guest.guest_token };
  assert.equal((await get("/api/v1/catalog/search?kind=products", guestHeaders)).status, 200);
  assert.equal((await get("/api/v1/catalog/search?kind=products&page=2", guestHeaders)).status, 401);
  assert.equal((await get(sharedPrice, guestHeaders)).status, 200);
  assert.equal((await get(sharedPrice, guestHeaders)).status, 200);
  const otherArchive = "/api/v1/catalog/archive/component/gh-hd2024-1/cc20e421-0a13-11ea-99e3-fa163e0a8baf";
  assert.deepEqual(await (await get(otherArchive, guestHeaders)).json(), { error: "guest_archive_limit" });

  await withMiniPreview(base, async ({ open, settle, loginCode }) => {
    const oldShare = "/pages/price/index?price_id=" + award;
    const detail = await open(oldShare);
    assert.match(detail.view.dom?.textContent ?? "", /5896\.00 元\/套/);
    assert.equal(detail.share(), oldShare);
    const { view } = await open("/pages/account/index");
    const form = view.querySelector("#mini-sign-in");
    assert.ok(form);
    tickets.set("client-login", "reader");
    loginCode("client-login");
    form.dispatchEvent("submit", { detail: { value: { binding: "" } } });
    await settle();
    assert.match(view.dom?.textContent ?? "", /应用用户.*默认用户组/s);
    const productList = await open("/pages/catalog/index?mode=products&q=GB-6");
    assert.match(productList.view.dom?.textContent ?? "", /GB-6/);
    const signedIn = await open("/pages/account/index");
    signedIn.view.querySelector("#mini-logout")!.dispatchEvent("tap");
    await settle();
    assert.ok(signedIn.view.querySelector("#mini-sign-in"));
    assert.equal((await get(web + "/session", { cookie: webCookie })).status, 200);
  });

  await db.owner.query("UPDATE orth_app.mini_session SET expires_at=clock_timestamp() WHERE token_digest=$1", [accountTokenDigest(token)]);
  assert.deepEqual(await (await get(sharedPrice, miniHeaders)).json(), { error: "session_expired" });
  const { token: renewed } = await (await login("renew", "reader")).json();
  assert.equal((await fetch(base + web + "/session", { method: "DELETE", headers: { origin, cookie: webCookie } })).status, 204);
  assert.equal((await get(mini, miniData(renewed))).status, 200);
  assert.equal((await get(web + "/session", { cookie: webCookie })).status, 401);
  await db.owner.query("DELETE FROM orth_app.verified_email WHERE account_id=$1", [account.id]);
  assert.equal((await get(mini, miniData(renewed))).status, 401);
});
