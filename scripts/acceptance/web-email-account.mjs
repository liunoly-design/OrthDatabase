import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createApplicationApp } from "../../src/application/app.ts";
import { seedWebCatalog, sample } from "../../test/catalog-web-fixture.ts";
import { testDatabase } from "../../test/postgres.ts";

test("browser registration restores search and guest-limited archive on desktop and narrow screens", async t => {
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
  const app = createApplicationApp(pool, { origin: base, catalogNow: () => new Date("2026-11-29T02:00:00Z"), emailAuth: {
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
  const archive = `/catalog/archive/product_spec/${encodeURIComponent(namespace)}/${encodeURIComponent(value)}`;
  const archiveQuery = new URLSearchParams({ q: "髋关节", kind: "products" });
  const session = async page => {
    const response = await page.request.get(base + "/api/v1/account/session");
    assert.equal(response.status(), 200);
    return (await response.json()).account;
  };
  const heading = (page, name) => page.getByRole("heading", { name, exact: true });
  const evidence = process.env.ORTH_BROWSER_EVIDENCE_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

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

  for (const page of [desktop, mobile]) {
    await page.goto(base);
    const home = page.getByRole("search", { name: "耗材查询" });
    const keyword = home.getByLabel("搜索关键词");
    await keyword.waitFor();
    const width = page.viewportSize().width;
    const bounds = await home.boundingBox();
    assert.ok(bounds.width <= 850 && bounds.x >= 12 && bounds.x + bounds.width <= width - 12);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await home.getByRole("textbox").count(), 1);
    const fields = home.getByRole("button", { name: "按字段筛选", exact: true });
    assert.equal(await fields.getAttribute("aria-expanded"), "false");
    if (evidence) await page.screenshot({ path: join(evidence, `home-${width}.png`) });
    await fields.press("Enter");
    await home.getByLabel("企业名称", { exact: true }).fill("天津正天");
    await fields.press("Enter");
    await keyword.fill("GH0101003129");
    await home.getByRole("button", { name: "按系统查", exact: true }).press("Enter");
    const system = page.getByRole("link", { name: "Glory柄XPE金聚全髋", exact: true });
    await system.waitFor();
    const query = new URL(page.url()).searchParams;
    assert.deepEqual([query.get("q"), query.get("enterprise"), query.get("kind")], ["GH0101003129", "天津正天", "system"]);
    await keyword.fill("GB-6 125");
    await home.getByRole("button", { name: "按产品查", exact: true }).press("Enter");
    await page.getByRole("link", { name: "髋关节假体-股骨柄", exact: true }).first().waitFor();
    if (evidence) await page.screenshot({ path: join(evidence, `search-results-${width}.png`) });
  }

  await desktop.goto(base + "/CATALOG/Search/#results");
  await heading(desktop, "查询结果").waitFor();
  assert.equal(desktop.url(), base + "/catalog/search#results");
  await desktop.goto(base + "/catalog/search/?q=GH0101003129#results");
  await desktop.getByRole("link", { name: "Glory柄XPE金聚全髋", exact: true }).waitFor();
  assert.equal(desktop.url(), base + "/catalog/search?q=GH0101003129#results");
  await desktop.goto(base + search);
  await desktop.getByRole("link", { name: "注册", exact: true }).click();
  await heading(desktop, "注册").waitFor();
  await enterCode(desktop);
  await desktop.waitForURL(base + search);
  const registered = await session(desktop);
  assert.equal(registered.display_name, "应用用户");
  for (const name of ["耗材查询", "集采专题", "政策文件", "AI 分析"]) {
    await desktop.getByRole("navigation", { name: "主要导航" }).getByRole("link", { name, exact: true }).waitFor();
  }
  const profile = await desktop.goto(base + "/account");
  assert.equal(profile.status(), 200);
  await desktop.getByRole("button", { name: "退出登录", exact: true }).click();
  await desktop.getByRole("link", { name: "邮箱登录", exact: true }).waitFor();
  assert.equal(await session(desktop), null);

  await mobile.goto(`${base}${archive}?${archiveQuery}#details`);
  await mobile.getByRole("tab", { name: "UDI 档案", exact: true }).click();
  archiveQuery.set("tab", "udi");
  const archiveDestination = `${archive}?${archiveQuery}#details`;
  assert.equal(mobile.url(), base + archiveDestination);
  const resumed = await browser.newContext({ storageState: await mobile.context().storageState() });
  t.after(() => resumed.close());
  const restored = await resumed.newPage();
  assert.equal((await restored.goto(base + archiveDestination)).status(), 200);
  await restored.getByRole("tab", { name: "UDI 档案", exact: true, selected: true }).waitFor();
  const second = sample.systems[0].key;
  const blocked = `/catalog/archive/system/${encodeURIComponent(second.namespace)}/${encodeURIComponent(second.value)}?tab=udi#details`;
  assert.equal((await mobile.goto(base + blocked)).status(), 401);
  await heading(mobile, "登录后继续查看档案").waitFor();
  const signIn = mobile.getByRole("main").getByRole("link", { name: "登录", exact: true });
  await mobile.waitForFunction(() => [...document.querySelectorAll("main a[href]")].some(link =>
    link.textContent === "登录" && new URL(link.href).searchParams.get("next")?.endsWith("#details")));
  const signUp = mobile.getByRole("main").getByRole("link", { name: "注册", exact: true });
  assert.equal(new URL(await signUp.getAttribute("href"), base).searchParams.get("next"), blocked);
  if (evidence) await mobile.screenshot({ path: join(evidence, "guest-archive-limit-390.png") });
  await signIn.click();
  assert.equal(new URL(mobile.url()).searchParams.get("next"), blocked);
  await heading(mobile, "登录").waitFor();
  assert.ok(await mobile.locator(".account-auth").evaluate(element =>
    element.scrollWidth <= document.documentElement.clientWidth));
  await enterCode(mobile);
  await mobile.waitForURL(base + blocked);
  await mobile.getByRole("tab", { name: "UDI 档案", exact: true, selected: true }).waitFor();
  assert.deepEqual(await session(mobile), registered);
  await db.owner.query("UPDATE orth_app.web_session SET expires_at = statement_timestamp() WHERE account_id = $1", [registered.id]);
  const expired = await mobile.request.get(base + "/api/v1/account/favorites");
  assert.equal(expired.status(), 401);
  assert.deepEqual(await expired.json(), { error: "session_expired" });
  assert.deepEqual(errors, []);
});
