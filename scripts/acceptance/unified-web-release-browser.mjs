import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { createApplicationApp } from "../../dist/application/application/app.js";
import { policyAgentFromEnv } from "../../dist/application/application/policy-agent.js";
import { webEmailAuthFromEnv } from "../../dist/application/application/web-email-delivery.js";
import { createOperationsWeb } from "../../dist/operations/operations-web.js";
import { connect } from "../../src/database.ts";
import { requireDemoServices } from "./isolated-services.mjs";

await requireDemoServices(true);
const { chromium } = await import(process.env.ORTH_PLAYWRIGHT_MODULE ?? "playwright");
const out = resolve(process.argv[2]);
const tls = { key: await readFile(out + "/localhost.key"), cert: await readFile(out + "/localhost.crt") };
const pool = connect("ORTH_APPLICATION_DATABASE_URL");
const browser = await chromium.launch({ executablePath: process.env.ORTH_PLAYWRIGHT_CHROMIUM });
const records = [];
const servers = [];
const inbox = new Map();
const deliveryToken = randomBytes(24).toString("hex");
const agentToken = randomBytes(24).toString("hex");
const email = "reader-" + randomUUID() + "@example.test";
const oldPrice = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const system = "/catalog/archive/system/gh-hd2024-1/GH0101003129";
const product = "/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
const share = "/api/v1/prices/" + oldPrice;
const accountApi = "/api/v1/account";
let agentEnabled = true;

async function start(handler, hostname = "127.0.0.1") {
  const server = createServer(tls, handler).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return "https://" + hostname + ":" + server.address().port;
}
const pass = (name, details) => records.push({ name, details });
const issuer = name => execFileSync("node", ["dist/application/application/issue-web-key.js", name],
  { encoding: "utf8" }).trim();

try {
  const upstream = await start(async (req, res) => {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    const body = JSON.parse(Buffer.concat(bytes));
    if (req.url === "/mail" && req.headers.authorization === "Bearer " + deliveryToken) {
      const code = body.text.match(/\b[0-9]{6}\b/)?.[0];
      if (body.from === "release@example.test" && body.to[0] === email && code) {
        inbox.set(email, code);
        res.writeHead(202).end();
        return;
      }
    }
    if (req.url === "/agent" && req.headers.authorization === "Bearer " + agentToken) {
      if (!agentEnabled) { res.writeHead(503).end(); return; }
      const evidence = body.evidence.filter(item => item.date?.value === "2024-10-15" && /湖南/.test(item.region));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ selected_evidence: evidence.slice(0, 1).map(item => item.id) }));
      return;
    }
    res.writeHead(400).end();
  });
  let application;
  const base = await start((req, res) => application(req, res));
  application = createApplicationApp(pool, {
    origin: base,
    emailAuth: webEmailAuthFromEnv({
      ORTH_WEB_EMAIL_DELIVERY_URL: upstream + "/mail", ORTH_WEB_EMAIL_DELIVERY_TOKEN: deliveryToken,
      ORTH_WEB_EMAIL_FROM: "release@example.test", ORTH_WEB_EMAIL_CODE_SECRET: randomBytes(32).toString("hex"),
      ORTH_WEB_EMAIL_RESEND_SECONDS: "0"
    }),
    policyAgent: policyAgentFromEnv({ ORTH_POLICY_AGENT_URL: upstream + "/agent", ORTH_POLICY_AGENT_TOKEN: agentToken })
  });
  const ops = await start(createOperationsWeb(new URL(process.env.ORTH_GOVERNANCE_API_URL), new URL(base)), "localhost");
  const credentials = { username: process.env.ORTH_OPERATOR_USER, password: process.env.ORTH_OPERATOR_PASSWORD, origin: ops };
  async function context(viewport, httpCredentials) {
    const result = await browser.newContext({ ignoreHTTPSErrors: true, viewport, httpCredentials });
    await result.route(/^https?:\/\//, route => [base, ops].includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort());
    return result;
  }
  const desktop = await (await context({ width: 1440, height: 960 })).newPage();
  const mobile = await (await context({ width: 390, height: 844 })).newPage();
  const admin = await context();
  const operator = await context(undefined, credentials);
  const request = (client, pathname, status, method = "GET", data) => client.fetch(base + pathname, {
    method, data, headers: { Origin: base }, maxRedirects: 0
  }).then(reply => {
    assert.equal(reply.status(), status, method + " " + pathname);
    return reply;
  });
  const screenshot = (page, name) => page.screenshot({ path: out + "/" + name + ".png", animations: "disabled" });
  const account = async page => (await (await request(page.request, accountApi + "/session", 200)).json()).account;

  const search = "/catalog/search?q=GH0101003129";
  await mobile.goto(base + "/");
  await mobile.getByRole("link", { name: "注册", exact: true }).waitFor();
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth === innerWidth));
  await screenshot(mobile, "home-390");
  await desktop.goto(base + "/");
  await desktop.getByLabel("搜索关键词").fill("GH0101003129");
  await desktop.getByRole("button", { name: "按系统查", exact: true }).click();
  await desktop.getByRole("link", { name: "Glory柄XPE金聚全髋", exact: true }).waitFor();
  await screenshot(desktop, "catalog-real");
  const guest = await (await request(desktop.request, "/api/v1/catalog/search", 200)).json();
  assert.ok(guest.items.length > 1 && guest.items.length <= 20);
  assert.equal(guest.next, null);
  assert.equal(guest.previous, null);
  await request(desktop.request, "/api/v1/catalog/search?page=2", 401);
  await request(mobile.request, system, 200);
  await request(mobile.request, product, 401);
  pass("游客搜索、首屏与档案额度", { items: guest.items.length, archive: system });

  async function useCode(page, intent, destination) {
    inbox.delete(email);
    const form = "/" + intent + "?next=" + encodeURIComponent(destination);
    assert.equal((await page.goto(base + form)).status(), 200);
    await page.getByLabel("邮箱", { exact: true }).fill(email);
    await page.getByLabel("邮箱", { exact: true }).press("Enter");
    await page.getByText("验证码已发送，请查收邮箱。", { exact: true }).waitFor();
    const code = inbox.get(email);
    assert.ok(code, "The isolated mail endpoint must accept the delivery");
    await page.getByLabel("邮箱验证码", { exact: true }).evaluate((input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, code);
    await page.getByLabel("邮箱验证码", { exact: true }).press("Enter");
    await page.waitForURL(base + destination);
  }
  await useCode(desktop, "register", search);
  const reader = await account(desktop);
  assert.equal((await (await request(desktop.request, accountApi + "/access", 200)).json()).group.name, "默认用户组");
  const session = (await desktop.context().cookies(base)).find(cookie => cookie.name === "__Host-orth_web_session");
  assert.ok(session?.secure && session.httpOnly && session.sameSite === "Lax" && session.path === "/");
  assert.ok(!(await desktop.context().cookies(ops)).some(cookie => cookie.name === "__Host-orth_web_session"));
  await useCode(mobile, "login", product);
  assert.equal((await account(mobile)).id, reader.id);
  const price = await (await request(desktop.request, share, 200)).json();
  assert.equal(price.amount, "5896.00");
  await desktop.goto(base + "/prices/" + oldPrice);
  await desktop.getByText(/5[,.]?896/).first().waitFor();
  pass("HTTPS 注册、已有账号登录、续接与旧分享", { cookie: "Secure HttpOnly SameSite=Lax", price_id: oldPrice });

  const coverage = await (await request(desktop.request, "/api/v1/procurement/topics", 200)).json();
  await desktop.getByRole("navigation", { name: "主要导航" }).getByRole("link", { name: "集采专题" }).click();
  for (const category of ["人工关节", "骨科脊柱", "骨科创伤", "运动医学"]) {
    assert.ok(coverage.topics.some(topic => topic.category === category));
    await desktop.getByRole("link", { name: category, exact: true }).first().waitFor();
  }
  await screenshot(desktop, "topics-real");
  await writeFile(out + "/topic-coverage.json", JSON.stringify(coverage, null, 2));
  const policies = JSON.parse(await readFile(".orth-data/evidence/12/policies.json", "utf8"));
  const hunan = policies.find(policy => policy.source_url.includes("33458275.html"));
  const historical = "/policies/" + hunan.policy_id + "/versions/" + hunan.version_id;
  await desktop.getByRole("navigation", { name: "主要导航" }).getByRole("link", { name: "政策文件" }).click();
  await desktop.getByRole("heading", { name: "政策文件", exact: true }).waitFor();
  await desktop.goto(base + historical);
  await desktop.locator('a[href="' + hunan.source_url + '"]').first().waitFor();
  await screenshot(desktop, "policy-real");
  await desktop.goto(base + "/analysis");
  const question = desktop.getByLabel("输入问题", { exact: true });
  await question.fill("湖南省人工关节接续何时执行？");
  await question.press("Enter");
  const cited = desktop.locator('a[href^="' + historical + '#p-"]').first();
  await cited.waitFor();
  assert.match(await desktop.locator("main").innerText(), /2024-10-15|2024年10月15日/);
  await screenshot(desktop, "agent-dated-source");
  const citedPath = await cited.getAttribute("href");
  await desktop.goto(base + citedPath);
  await desktop.locator(new URL(citedPath, base).hash).waitFor();
  agentEnabled = false;
  await request(desktop.request, "/api/v1/analysis/agent/questions", 503, "POST", { question: "湖南省人工关节接续何时执行？" });
  await request(desktop.request, historical, 200);
  await request(desktop.request, share, 200);
  pass("专题、政策原版和 Agent 替身", { topics: coverage.topics.length, official: hunan.source_url, citation: citedPath });

  const login = await request(admin.request, accountApi + "/session", 200, "POST", { key: issuer("隔离验收管理员") });
  const { account: administrator } = await login.json();
  execFileSync("node", ["dist/application/application/manage-web-admin.js", "grant", administrator.id], {
    env: { ...process.env, ORTH_ACCOUNT_MIGRATION_DATABASE_URL: process.env.DATABASE_URL }
  });
  await request(admin.request, "/account/access", 200);
  await request(desktop.request, accountApi + "/admin", 403);
  const permissions = { catalog: true, procurement: false, policies: false, analysis: false, price_history: false };
  const manage = accountApi + "/admin";
  const group = await (await request(admin.request, manage + "/groups", 201, "POST",
    { name: "发布验收-" + randomUUID().slice(0, 8), permissions })).json();
  await request(admin.request, manage + "/accounts/" + reader.id, 204, "PUT", { group_id: group.id });
  for (const path of ["/topics", "/policies", "/analysis", "/api/v1/procurement/topics", "/api/v1/policies",
    "/api/v1/analysis/files", "/api/v1/prices"]) await request(desktop.request, path, 403);
  await request(desktop.request, share, 200);
  await request(admin.request, manage + "/guest-limits", 204, "PUT", { page_size: 1, archive_limit: 1 });
  try {
    const freshGuest = await context();
    const limited = await (await request(freshGuest.request, "/api/v1/catalog/search", 200)).json();
    assert.equal(limited.items.length, 1);
    await freshGuest.close();
  } finally {
    await request(admin.request, manage + "/guest-limits", 204, "PUT", { page_size: 20, archive_limit: 1 });
  }
  const report = await (await request(admin.request, manage, 200)).json();
  assert.ok(report.audit.some(entry => entry.actor_id === administrator.id && entry.action === "group_member"));
  assert.ok(report.audit.some(entry => entry.actor_id === administrator.id && entry.action === "guest_limits"));
  assert.equal((await desktop.request.get(ops + "/ops")).status(), 401);
  assert.equal((await operator.request.get(ops + "/ops")).status(), 200);
  await request(operator.request, accountApi + "/admin", 401);
  await request(desktop.request, accountApi + "/session", 204, "DELETE");
  assert.equal(await account(desktop), null);
  pass("管理员、受限既有会话与独立运营身份", { privateRoutesDenied: 7 });
} finally {
  await writeFile(out + "/browser-results.json", JSON.stringify({ browser: browser.version(), records }, null, 2));
  await browser.close();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await pool.end();
}
