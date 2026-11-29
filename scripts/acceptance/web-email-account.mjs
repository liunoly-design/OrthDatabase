import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { createApplicationApp } from "../../src/application/app.ts";
import { seedWebCatalog, sample } from "../../test/catalog-web-fixture.ts";
import { testDatabase } from "../../test/postgres.ts";

test("browser email registration and login restore search and archive on desktop and narrow screens", async t => {
  const { chromium } = await import(process.env.ORTH_PLAYWRIGHT_MODULE ?? "playwright");
  const db = await testDatabase(t);
  await db.migrate();
  await seedWebCatalog(db.owner);
  const { pool } = await db.login("orth_application");
  const inbox = new Map();
  const server = createServer((request, response) => app(request, response));
  server.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const app = createApplicationApp(pool, { origin: base, emailAuth: {
    codeSecret: "isolated test secret only, more than 32 characters",
    resendSeconds: 0,
    sendCode: async ({ email, code }) => { inbox.set(email, code); }
  } });
  const browser = await chromium.launch({ executablePath: process.env.ORTH_PLAYWRIGHT_CHROMIUM });
  t.after(() => browser.close());
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  for (const page of [desktop, mobile]) {
    page.on("pageerror", () => errors.push("browser error"));
    page.on("console", message => {
      if (/violat.*Content Security Policy/i.test(message.text())) errors.push("CSP error");
    });
  }

  const email = "browser-reader@example.test";
  const search = "/catalog/search?q=" + encodeURIComponent("髋关节") + "&category=" + encodeURIComponent("人工关节");
  const { namespace, value } = sample.specifications[0].key;
  const archive = `/catalog/archive/product_spec/${encodeURIComponent(namespace)}/${encodeURIComponent(value)}?tab=udi`;
  const route = (path, next) => base + path + "?" + new URLSearchParams({ next });
  const session = async page => {
    const response = await page.request.get(base + "/api/v1/account/session");
    assert.equal(response.status(), 200);
    return (await response.json()).account;
  };
  const heading = (page, name) => page.getByRole("heading", { name, exact: true });

  async function enterCode(page) {
    await page.getByLabel("邮箱", { exact: true }).fill(email);
    await page.getByLabel("邮箱", { exact: true }).press("Enter");
    await page.getByText("验证码已发送，请查收邮箱。", { exact: true }).waitFor();
    const input = page.getByLabel("邮箱验证码", { exact: true });
    assert.ok(await input.evaluate(element => document.activeElement === element));
    const code = inbox.get(email);
    assert.ok(typeof code === "string" && /^[0-9]{6}$/.test(code));
    await input.fill(code);
    await input.press("Enter");
  }

  await desktop.goto(route("/register", search));
  await heading(desktop, "注册").waitFor();
  await enterCode(desktop);
  await desktop.waitForURL(base + search);
  const registered = await session(desktop);
  assert.equal(registered.display_name, "应用用户");
  const profile = await desktop.goto(base + "/account");
  assert.equal(profile.status(), 200);
  await desktop.getByRole("button", { name: "退出登录", exact: true }).click();
  await desktop.getByRole("link", { name: "邮箱登录", exact: true }).waitFor();
  assert.equal(await session(desktop), null);

  await mobile.goto(route("/login", archive));
  await heading(mobile, "登录").waitFor();
  assert.ok(await mobile.locator(".account-auth").evaluate(element =>
    element.scrollWidth <= document.documentElement.clientWidth));
  await enterCode(mobile);
  await mobile.waitForURL(base + archive);
  await mobile.getByRole("tab", { name: "UDI 档案", exact: true }).waitFor();
  assert.deepEqual(await session(mobile), registered);
  await db.owner.query("UPDATE orth_app.web_session SET expires_at = statement_timestamp() WHERE account_id = $1", [registered.id]);
  const expired = await mobile.request.get(base + "/api/v1/account/favorites");
  assert.equal(expired.status(), 401);
  assert.deepEqual(await expired.json(), { error: "session_expired" });
  assert.deepEqual(errors, []);
});
