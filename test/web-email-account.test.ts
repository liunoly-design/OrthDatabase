import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { WebEmailAuthOptions } from "../src/application/web-email-auth.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const origin = "https://customer.example.test";
const api = "/api/v1/account";
const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

async function emailFixture(t: TestContext, overrides: Partial<WebEmailAuthOptions> = {}) {
  const db = await testDatabase(t);
  await db.migrate();
  const application = await db.login("orth_application");
  const mail = new Map<string, string>();
  const base = await httpBase(t, createApplicationApp(application.pool, {
    origin, emailAuth: {
      codeSecret: "local test secret only, 32 characters or longer",
      resendSeconds: 0,
      sendCode: async ({ email, code }) => { mail.set(email, code); },
      ...overrides
    }
  }));
  const send = (path: string, body: object, cookie = "", requestOrigin = origin) => fetch(base + api + path, {
    method: "POST", headers: { origin: requestOrigin, cookie, "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  return { db, base, mail, send };
}

test("email registration and login restore the requested application page and issue the same account", async t => {
  const { base, mail, send } = await emailFixture(t);
  const search = "/catalog/search?" + new URLSearchParams({
    q: "关节".repeat(95), enterprise: "医疗器械".repeat(50), region: "湖南省"
  }) + "#results";
  assert.ok(search.length > 2048 && search.length < 4096);
  const archive = "/catalog/archive/component/local/A-123?tab=prices";
  for (const [path, title] of [["register", "注册"], ["login", "登录"]]) {
    const page = await fetch(base + "/" + path + "?" + new URLSearchParams({ next: search }));
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.match(await page.text(), new RegExp("<h1[^>]*>" + title + "</h1>"));
  }

  const email = "reader@example.test";
  const registration = { email: " Reader@Example.test ", intent: "register" };
  assert.equal((await send("/email/request", registration)).status, 202);
  assert.ok(mail.has(email));
  const verified = await send("/email/verify", { ...registration, code: mail.get(email), next: search });
  assert.equal(verified.status, 200);
  assert.match(verified.headers.get("set-cookie") ?? "", /Path=\/; HttpOnly; Secure; SameSite=Lax/);
  const firstCookie = cookieOf(verified);
  const first = await verified.json();
  assert.equal(first.next, search);
  assert.equal(first.account.display_name, "应用用户");

  const login = { email, intent: "login" };
  assert.equal((await send("/email/request", login)).status, 202);
  const returned = await send("/email/verify", { ...login, code: mail.get(email), next: archive }, firstCookie);
  assert.equal(returned.status, 200);
  assert.deepEqual(await returned.json(), { enabled: true, account: first.account, next: archive });
  const current = cookieOf(returned);
  assert.notEqual(current, firstCookie);
  const session = (cookie: string) => fetch(base + api + "/session", { headers: { cookie } });
  assert.equal((await session(firstCookie)).status, 401);
  assert.deepEqual(await (await session(current)).json(), { enabled: true, account: first.account });
  assert.equal((await fetch(base + api + "/session", {
    method: "DELETE", headers: { origin, cookie: current }
  })).status, 204);
  assert.equal((await session(current)).status, 401);
});

test("only validated application pages can be restored and validation leaves the code available", async t => {
  const { base, mail, send } = await emailFixture(t);
  const email = "traveler@example.test";
  const request = { email, intent: "register" };
  const outside = "https://outside.example.test";
  assert.equal((await send("/email/request", request, "", outside)).status, 403);
  assert.equal(mail.size, 0);
  assert.equal((await send("/email/request", { ...request, email: "reader@@example.test" })).status, 400);
  assert.equal((await send("/email/request", request)).status, 202);
  const verification = { ...request, code: mail.get(email) };
  assert.equal((await send("/email/verify", verification, "", outside)).status, 403);

  for (const next of [outside, "//outside.example.test", "/\\outside.example.test",
    "/%2f%2foutside.example.test", "/catalog/search/../..//outside.example.test",
    "/catalog/search?q=artificial%0A", "/api/v1/account/session", "/register"]) {
    const rejected = await send("/email/verify", { ...verification, next });
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { error: "invalid_return_path" });
    assert.equal(cookieOf(rejected), "");
  }
  const unsafePage = await fetch(base + "/login?" + new URLSearchParams({ next: outside }));
  assert.ok(!(await unsafePage.text()).includes(outside));

  const archive = "/catalog/archive/product_spec/local/AB%2F13?tab=udi";
  const accepted = await send("/email/verify", { ...verification, next: archive });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).next, archive);
});

test("expired codes, excessive guesses and simultaneous reuse never open extra sessions", async t => {
  const { db, mail, send } = await emailFixture(t, { maxAttempts: 2 });
  const email = "limits@example.test";
  const request = { email, intent: "register" };
  const begin = () => send("/email/request", request);
  const verify = (code: string | undefined) => send("/email/verify", { ...request, code });

  assert.equal((await begin()).status, 202);
  // Move the service's stored expiry deadline so the test exercises the real clock check without sleeping.
  await db.owner.query("UPDATE orth_app.email_code SET expires_at = statement_timestamp()");
  const expired = await verify(mail.get(email));
  assert.equal(expired.status, 401);
  assert.deepEqual(await expired.json(), { error: "code_expired" });
  assert.equal(cookieOf(expired), "");

  assert.equal((await begin()).status, 202);
  const sent = mail.get(email);
  const wrong = sent === "000000" ? "999999" : "000000";
  assert.equal((await verify(wrong)).status, 401);
  assert.equal((await verify(wrong)).status, 429);
  const exhausted = await verify(sent);
  assert.equal(exhausted.status, 429);
  assert.deepEqual(await exhausted.json(), { error: "attempt_limit" });
  assert.equal(cookieOf(exhausted), "");

  assert.equal((await begin()).status, 202);
  const checked = await Promise.all([verify(mail.get(email)), verify(mail.get(email))]);
  assert.deepEqual(checked.map(response => response.status).sort(), [200, 409]);
  const replay = checked.find(response => response.status === 409)!;
  assert.deepEqual(await replay.json(), { error: "code_used" });
  assert.equal(cookieOf(replay), "");
  assert.equal(checked.filter(response => cookieOf(response) !== "").length, 1);

  const duplicate = await send("/email/request", { ...request, email: email.toUpperCase() });
  assert.equal(duplicate.status, 202);
  const alreadyRegistered = await verify(mail.get(email));
  assert.equal(alreadyRegistered.status, 409);
  assert.deepEqual(await alreadyRegistered.json(), { error: "email_already_registered" });
  assert.equal(cookieOf(alreadyRegistered), "");

  const unregistered = { email: "guest@example.test", intent: "login" };
  assert.equal((await send("/email/request", unregistered)).status, 202);
  const missing = await send("/email/verify", { ...unregistered, code: mail.get(unregistered.email) });
  assert.equal(missing.status, 409);
  assert.deepEqual(await missing.json(), { error: "email_not_registered" });
  assert.equal(cookieOf(missing), "");
});

test("simultaneous code requests observe resend, email and source limits even across intents", async t => {
  const cooldown = await emailFixture(t, { resendSeconds: 40 });
  const address = "frequent@example.test";
  const request = (email: string, intent: string) => cooldown.send("/email/request", { email, intent });
  const results = await Promise.all([request(address, "register"), request(address.toUpperCase(), "login")]);
  assert.deepEqual(results.map(response => response.status).sort(), [202, 429]);
  const limited = results.find(response => response.status === 429)!;
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
  assert.deepEqual(await limited.json(), { error: "rate_limited" });

  const window = await emailFixture(t, { maxEmailRequests: 1, maxSourceRequests: 2 });
  const send = (email: string) => window.send("/email/request", { email, intent: "register" });
  assert.equal((await send("first@example.test")).status, 202);
  assert.equal((await send("first@example.test")).status, 429);
  assert.equal((await send("second@example.test")).status, 202);
  assert.equal((await send("third@example.test")).status, 429);
  assert.ok(!window.mail.has("third@example.test"));
});

test("pending deliveries cannot establish a session and mail failures are reported without credentials", async t => {
  let receiveCode!: (code: string) => void;
  let completeSend!: () => void;
  const entered = new Promise<string>(resolve => { receiveCode = resolve; });
  const complete = new Promise<void>(resolve => { completeSend = resolve; });
  const { send } = await emailFixture(t, {
    sendCode: async ({ code }) => {
      receiveCode(code);
      await complete;
      throw new Error("Provider response contains private credentials and message contents");
    }
  });
  const log = t.mock.method(console, "error", () => {});
  const request = { email: "failure@example.test", intent: "register" };
  const sending = send("/email/request", request);
  const code = await entered;
  const verify = () => send("/email/verify", { ...request, code });
  try {
    assert.equal((await verify()).status, 401);
  } finally {
    completeSend();
  }
  const failure = await sending;
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { error: "mail_unavailable" });
  assert.equal((await verify()).status, 401);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [["Web email code delivery failed"]]);
});

test("a delivered code verifies even when housekeeping cannot delete old codes", async t => {
  const { db, mail, send } = await emailFixture(t);
  await db.owner.query("REVOKE DELETE ON orth_app.email_code FROM orth_application");
  const log = t.mock.method(console, "error", () => {});
  const request = { email: "cleanup@example.test", intent: "register" };
  assert.equal((await send("/email/request", request)).status, 202);
  assert.equal((await send("/email/verify", { ...request, code: mail.get(request.email) })).status, 200);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [["Web email code cleanup failed"]]);
});
