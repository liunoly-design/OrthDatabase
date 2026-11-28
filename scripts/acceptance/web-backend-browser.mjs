import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Pool } from "pg";
import { createApplicationApp } from "../../dist/application/application/app.js";

const exec = promisify(execFile);
const customer = "http://127.0.0.1:45651";
const governance = "http://127.0.0.1:45652/api/governance/v1";
const operations = "http://127.0.0.1:45653";
const tls = "https://127.0.0.1:45655";
const output = resolve(".orth-data/evidence/combined-browser");
const priceId = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const sharedPrice = "/prices/" + priceId;
const { ORTH_OPERATOR_USER: username, ORTH_OPERATOR_PASSWORD: password } = process.env;
assert.equal(process.env.ORTH_ACCEPTANCE_PROFILE, "web-backend-integration");
assert.equal(process.env.ORTH_WEB_ACCOUNT_ORIGIN, customer);
assert.equal(process.env.ORTH_GOVERNANCE_API_URL, governance + "/");
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, operations);
assert.ok(username?.startsWith("orth-integration-") && password);
const db = new URL(process.env.ORTH_APPLICATION_DATABASE_URL);
assert.ok(db.protocol === "postgresql:" && db.hostname === "127.0.0.1" &&
  db.port === "45650" && db.pathname === "/orth_web_integration");
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");

const { chromium } = await import(pathToFileURL(resolve(".orth-data/browser/node_modules/playwright-core/index.mjs")).href);
const { stdout } = await exec(process.execPath, ["dist/application/application/issue-web-key.js", "联合验收读者"]);
const key = stdout.trim();
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const role = (page, type, name) => page.getByRole(type, { name, exact: true });
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const errors = [];
const screenshots = (page, name) => page.screenshot({ path: resolve(output, name + ".png"), animations: "disabled" });

async function open(width, height, extra = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...extra });
  await context.route(/^https?:\/\//, route => {
    const target = new URL(route.request().url()).origin;
    return [customer, governance.split("/api")[0], operations, tls].includes(target) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => {
    if (/violat.*Content Security Policy/i.test(entry.text())) errors.push(entry.text());
  });
  return page;
}

async function processFor(port, entry) {
  const pid = Number((await exec("lsof", ["-nP", "-t", "-iTCP:" + port, "-sTCP:LISTEN"])).stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 1);
  assert.equal((await exec("ps", ["-p", String(pid), "-o", "command="])).stdout.trim(), "node " + entry);
  const cwd = await exec("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  assert.ok(cwd.stdout.split("\n").includes("n" + process.cwd()));
  return pid;
}

let paused;
const resume = () => {
  if (!paused) return;
  process.kill(paused, "SIGCONT");
  paused = undefined;
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => { resume(); process.exit(1); });
}
async function duringPause(pid, action) {
  process.kill(pid, "SIGSTOP");
  paused = pid;
  try {
    await action();
  } finally {
    resume();
  }
}

async function demoPolicy() {
  const directory = resolve(process.env.ORTH36_REFERENCE, "政策原文");
  const [original, manifest, attachment] = await Promise.all([
    readFile(resolve(directory, "hunan.html.raw")),
    readFile(resolve(directory, "manifest.json"), "utf8").then(JSON.parse),
    readFile("samples/hunan-joint-results.xls")
  ]);
  assert.equal(hash(original), manifest.hunan.sha256);
  const digest = hash(attachment);
  assert.equal(digest, "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");
  const source = "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/";
  const route = operations + "/ops/policies/data/versions";
  const post = (suffix, body) => fetch(route + suffix, { method: "POST",
    headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) });
  const registered = await post("", {
    title: "关于做好人工关节集中带量采购协议期满接续中选结果执行工作的通知",
    summary: "湖南于 2024 年 10 月 15 日起执行人工关节接续中选结果。",
    region: "湖南省", category: "人工关节", round: "GH-HD2024-1", document_number: "湘医保函〔2024〕48号",
    published_date: "2024-09-19", issued_date: "2024-09-18", execution_date: "2024-10-15",
    source_url: source + "t20240919_33458275.html", version_label: "湖南官方原件", selector: "#zw",
    original: { name: "hunan.html", content: original.toString("base64") },
    attachments: [{ name: "附件1 国家组织人工关节集中带量采购协议期满接续中选结果.xls",
      url: source + "33458275/files/0ac80457057341528553dae98aee88b0.xls",
      content: attachment.toString("base64"), public: true }]
  });
  assert.ok([200, 201].includes(registered.status));
  const version = await registered.json();
  if (version.state !== "published") {
    const converted = await post("/" + version.id + "/convert", {});
    assert.equal(converted.status, 200);
    const { attempt } = await converted.json();
    assert.equal((await post("/" + version.id + "/publish",
      { attempt, confirmed: true, note: "核对官方留档原文和附件1" })).status, 200);
  }
  return { path: "/policies/" + version.policy_id, version: version.id, original: manifest.hunan.sha256, digest };
}

async function logIn(page, origin) {
  await page.goto(origin + "/");
  await role(page, "link", "用户中心").click();
  await page.getByLabel("访问密钥").fill(key);
  await role(page, "button", "登录").click();
  await role(page, "heading", "政策收藏").waitFor();
  const response = await page.request.get(origin + "/api/v1/account/session");
  assert.equal(response.status(), 200);
  return (await response.json()).account;
}

const pool = new Pool({ connectionString: db.href });
let server;
try {
  await mkdir(output, { recursive: true });
  const governancePid = await processFor(45652, "dist/governance/start-governance.js");
  const applicationPid = await processFor(45651, "dist/application/application/start.js");
  const policy = await demoPolicy();
  const page = await open(390, 844, { isMobile: true, hasTouch: true });
  const account = await logIn(page, customer);
  await page.goto(customer + policy.path);
  await page.getByText(/自2024年10月15日起执行人工关节接续中选结果/).waitFor();
  await role(page, "button", "收藏政策").click();
  await role(page, "button", "取消收藏").waitFor();
  const published = await (await page.request.get(customer + "/api/v1" + policy.path)).json();
  assert.equal(published.id, policy.version);
  const attachmentUrl = customer + "/api/v1" + policy.path + "/versions/" + published.id +
    "/attachments/" + published.attachments[0].id;
  assert.equal(hash(await (await page.request.get(attachmentUrl)).body()), policy.digest);
  await screenshots(page, "01-official-policy-saved");

  const marker = "隔离停机回执 " + randomUUID().slice(0, 8);
  let receipt;
  await duringPause(governancePid, async () => {
    await assert.rejects(fetch(governance + "/feedback/items", { signal: AbortSignal.timeout(600) }),
      { name: "TimeoutError" });
    assert.equal((await page.request.get(customer + "/api/v1/catalog/search?q=GB-6")).status(), 200);
    assert.equal((await page.request.get(customer + "/api/v1" + policy.path)).status(), 200);
    await page.goto(customer + sharedPrice);
    await page.locator("#amount").filter({ hasText: /5896\.00 元\/套/ }).waitFor();
    await role(page, "link", "提交反馈").click();
    await role(page, "heading", "提交反馈").waitFor();
    await page.getByRole("textbox", { name: "反馈说明" }).fill(marker);
    const result = page.waitForResponse(reply => reply.url() === customer + "/api/v1/feedback" &&
      reply.request().method() === "POST");
    await role(page, "button", "提交反馈").click();
    const response = await result;
    assert.equal(response.status(), 201);
    receipt = response.request().postDataJSON().id;
    assert.deepEqual(await response.json(), { received: true });
    await page.getByText("反馈已收到", { exact: true }).waitFor();
    await role(page, "link", "返回原页面").click();
    assert.equal(new URL(page.url()).pathname, sharedPrice);
    await screenshots(page, "02-governance-paused-legacy-price");
    console.log("PASS governance paused while real 390px browser read the catalog and policy and submitted feedback from the old Hunan share");
  });

  assert.equal((await page.request.get(operations + "/ops/feedback/data/items/" + receipt)).status(), 401);
  const ops = await open(1440, 960, { httpCredentials: { username, password, origin: operations } });
  await ops.goto(operations + "/ops");
  await role(ops, "link", "用户反馈").click();
  await ops.getByRole("button", { name: "价格纠错 · 查看反馈" }).first().click();
  const dialog = role(ops, "dialog", "反馈详情");
  await dialog.getByText(marker, { exact: true }).waitFor();
  const detailRoute = operations + "/ops/feedback/data/items/" + receipt;
  const headers = { authorization };
  const entry = await (await ops.request.get(detailRoute, { headers })).json();
  assert.equal(entry.context.price_id, priceId);
  assert.doesNotMatch(JSON.stringify(entry), /联合验收读者|account_id|display_name/);
  await screenshots(ops, "03-governance-resumed-receipt");
  await duringPause(applicationPid, async () => {
    await assert.rejects(fetch(customer + "/account", { signal: AbortSignal.timeout(600) }), { name: "TimeoutError" });
    await dialog.getByRole("combobox", { name: "处理状态" }).click();
    await role(ops, "option", "已处理").click();
    await dialog.getByRole("textbox", { name: "处理说明" }).fill("联合验收核对湖南原价格");
    await role(dialog, "button", "保存处理状态").click();
    await dialog.getByText("处理状态已保存。").waitFor();
    const entry = await (await ops.request.get(detailRoute, { headers })).json();
    assert.equal(entry.history[0].operator, username);
    assert.equal(entry.history[0].status, "resolved");
    await screenshots(ops, "04-application-paused-operations-handled");
  });
  assert.equal((await page.request.get(customer + "/api/v1/prices/" + priceId)).status(), 200);
  console.log("PASS recovered governance reads the persisted receipt without the application identity and can handle it while customer Web is paused");

  server = createServer({
    key: await readFile(".orth-data/tls/key.pem"),
    cert: await readFile(".orth-data/tls/cert.pem")
  }, createApplicationApp(pool, { origin: tls }));
  server.listen(45655, "127.0.0.1");
  await once(server, "listening");
  const secure = await open(1440, 900, { ignoreHTTPSErrors: true });
  assert.deepEqual(await logIn(secure, tls), account);
  const cookie = (await secure.context().cookies()).find(value => value.name === "__Host-orth_web_session");
  assert.ok(cookie?.secure && cookie.httpOnly && cookie.path === "/" &&
    cookie.sameSite === "Lax" && cookie.domain === "127.0.0.1");
  assert.equal(await secure.evaluate(() => document.cookie), "");
  await role(secure, "link", published.title).waitFor();
  await screenshots(secure, "05-https-cross-session-favorite");
  await role(secure, "button", "退出登录").click();
  await secure.getByLabel("访问密钥").waitFor();
  assert.equal((await secure.context().cookies()).some(value => value.name === "__Host-orth_web_session"), false);
  assert.equal((await page.request.get(customer + "/api/v1/account/session")).status(), 200);
  assert.deepEqual(errors, []);
  await writeFile(resolve(output, "results.json"), JSON.stringify({ policy, priceId, receipt, errors }, null, 2) + "\n");
  console.log("PASS HTTPS positive login with the same persisted account and favorite, Secure and HttpOnly cookie, and current-session logout");
} catch (error) {
  const redacted = [key, password, authorization].reduce((message, secret) =>
    message.replaceAll(secret, "[redacted]"), error.stack ?? String(error));
  console.error(redacted);
  process.exitCode = 1;
} finally {
  resume();
  await browser.close();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await pool.end();
}
