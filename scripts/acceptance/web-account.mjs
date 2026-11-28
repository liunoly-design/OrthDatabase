import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Pool } from "pg";
import { replay, seedWebCatalog } from "../../test/catalog-web-fixture.ts";

const integrated = process.env.ORTH_ACCEPTANCE_PROFILE === "web-backend-integration";
const basePort = integrated ? 45650 : 45610;
const database = integrated ? "orth_web_integration" : "orth36_demo";
const base = "http://127.0.0.1:" + (basePort + 1);
const governance = "http://127.0.0.1:" + (basePort + 2) + "/api/governance/v1";
const operations = "http://127.0.0.1:" + (basePort + 3);
const accountApi = "/api/v1/account";
const evidence = resolve(".orth-data/evidence/screens");
const dbUrl = new URL(process.env.DATABASE_URL);
for (const url of [dbUrl, new URL(process.env.ORTH_APPLICATION_DATABASE_URL)]) {
  assert.ok(url.protocol === "postgresql:" && url.hostname === "127.0.0.1" &&
    url.port === String(basePort) && url.pathname === "/" + database, "Use the isolated Web account demo database");
}
assert.equal(process.env.ORTH_WEB_ACCOUNT_ORIGIN, base);
assert.equal(process.env.ORTH_GOVERNANCE_API_URL, governance + "/");
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, operations);
const operator = process.env.ORTH_OPERATOR_USER;
const operatorPassword = process.env.ORTH_OPERATOR_PASSWORD;
assert.ok(operator && operatorPassword);
const operatorHeader = "Basic " + Buffer.from(operator + ":" + operatorPassword).toString("base64");

const { chromium } = await import(pathToFileURL(resolve(".orth-data/browser/node_modules/playwright-core/index.mjs")).href);
const exec = promisify(execFile);
async function issue(name) {
  const { stdout } = await exec(process.execPath, ["dist/application/application/issue-web-key.js", name]);
  return stdout.trim();
}
const [keyA, keyB] = await Promise.all([issue("采购买方甲"), issue("采购买方乙")]);
assert.ok(keyA !== keyB, "The accounts must use different keys");
const db = new Pool({ connectionString: dbUrl.href });
const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true
});
const issues = [];
const viewportCheck = page => page.evaluate(() => {
  if (document.documentElement.scrollWidth > window.innerWidth) throw new Error("Horizontal document overflow");
});
const capture = (page, name) => page.screenshot({ path: resolve(evidence, name + ".png"), animations: "disabled" });
const role = (page, kind, name) => page.getByRole(kind, { name, exact: true });
const oldPrice = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const archive = "/catalog/archive/product_spec/gh-hd2024-1/";
const apiStatus = async (page, endpoint) => (await page.request.get(base + accountApi + endpoint)).status();

async function openContext(width, height, extra = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...extra });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", error => issues.push(error.message));
  page.on("console", event => { if (/violat.*Content Security Policy/i.test(event.text())) issues.push(event.text()); });
  return page;
}

async function signIn(page, key) {
  await page.getByLabel("访问密钥").fill(key);
  await role(page, "button", "登录").click();
}

async function registerPolicy() {
  const unique = randomUUID();
  const title = "人工关节执行通知 · Web 收藏验收 " + unique.slice(0, 6);
  const post = (path, data) => fetch(governance + "/policies" + path, {
    method: "POST",
    headers: { authorization: operatorHeader, "content-type": "application/json" },
    body: JSON.stringify(data)
  });
  const draft = await post("/versions", {
    title, summary: "用于核对政策阅读、收藏和回访的隔离样本。", region: "湖南省", category: "人工关节",
    document_number: "验收样本", round: "GH-HD2024-1", published_date: "2024-09-19",
    source_url: "https://example.test/web-account-fixture/" + unique, version_label: "验收版", selector: "",
    original: { name: "政策验收样本.md", content: Buffer.from(
      "# 执行通知\n\n## 适用范围\n\n自 2024 年 10 月 15 日起执行人工关节接续中选结果。\n").toString("base64") }
  });
  assert.equal(draft.status, 201);
  const { id, policy_id } = await draft.json();
  const path = "/versions/" + id;
  const converted = await post(path + "/convert", {});
  assert.equal(converted.status, 200);
  const { attempt } = await converted.json();
  assert.equal((await post(path + "/publish", { attempt, confirmed: true, note: "隔离验收核对正文" })).status, 200);
  return { title, path: "/policies/" + policy_id, id };
}

async function withdrawFixture(id) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("ALTER TABLE orth_governance.policy_version DISABLE TRIGGER published_policy_immutable");
    const changed = await client.query(`
      UPDATE orth_governance.policy_version SET state = 'withdrawn', markdown = NULL, paragraphs = NULL,
        converter = NULL, published_at = NULL, published_by = NULL, review_note = NULL,
        withdrawn_at = clock_timestamp(), withdrawn_by = 'fixture', withdrawal_note = 'isolated test fixture'
      WHERE id = $1
    `, [id]);
    assert.equal(changed.rowCount, 1);
    await client.query("ALTER TABLE orth_governance.policy_version ENABLE TRIGGER published_policy_immutable");
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

try {
  await mkdir(evidence, { recursive: true });
  const { rowCount } = await db.query("SELECT 1 FROM orth_governance.catalog_replay WHERE replay_id = $1", [replay]);
  if (!rowCount) await seedWebCatalog(db);
  const policy = await registerPolicy();
  const desktop = await openContext(1440, 900);
  const mobile = await openContext(390, 844, { isMobile: true, hasTouch: true });

  if (process.env.ORTH36_REFERENCE) {
    await desktop.goto(pathToFileURL(resolve(process.env.ORTH36_REFERENCE, "review.html")).href);
    await role(desktop, "heading", "两套系统原型验收").waitFor();
    await role(desktop, "link", "用户中心").waitFor();
    await role(desktop, "link", "打开采集治理系统").waitFor();
    await capture(desktop, "reference");
    console.log("PASS #27 prototype review entry and both systems");
  }

  await desktop.goto(base);
  await role(desktop, "link", "耗材查询").click();
  const search = desktop.getByLabel("搜索关键词");
  await search.fill("GB-6");
  await search.press("Enter");
  await desktop.getByText("GB-6", { exact: false }).first().waitFor();
  await desktop.getByRole("columnheader", { name: "品规", exact: true }).waitFor();
  await desktop.goto(base + archive + "7d1cd76c-da96-11e9-953f-fa163e0a8baf?tab=udi");
  await role(desktop, "tab", "UDI 档案").waitFor();
  await desktop.getByText("包装数量", { exact: true }).first().waitFor();
  await desktop.getByText("企业货号或编号", { exact: true }).first().waitFor();
  await capture(desktop, "guest-archive");
  await desktop.goto(base + archive + "7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=insurance");
  await desktop.getByText("C03440210701011018840000653", { exact: false }).first().waitFor();
  assert.equal((await desktop.goto(base + "/prices/" + oldPrice)).status(), 200);
  await desktop.locator("#amount").filter({ hasText: /5896\.00 元\/套/ }).waitFor();
  await desktop.goto(base + "/catalog/quotes/cp_hb_gh_hd2024_1_9734");
  await desktop.getByText("2,600.00", { exact: false }).first().waitFor();
  await desktop.getByText("计价单位未披露", { exact: false }).first().waitFor();
  console.log("PASS guest GB-6 search, fixed dossier fields, legacy price share, and component price");

  await role(desktop, "link", "政策文件").click();
  await role(desktop, "link", policy.title).click();
  await role(desktop, "heading", policy.title).waitFor();
  await role(desktop, "link", "登录后收藏").click();
  await role(desktop, "heading", "用户中心").waitFor();
  await desktop.getByLabel("访问密钥").waitFor();
  await capture(desktop, "desktop-sign-in");
  await signIn(desktop, "incorrect-local-key");
  await desktop.getByText("访问密钥无效，请核对后重试。", { exact: true }).waitFor();
  await signIn(desktop, keyA);
  await role(desktop, "heading", policy.title).waitFor();
  const save = role(desktop, "button", "收藏政策");
  await save.focus();
  await save.press("Enter");
  await desktop.getByText("已收藏，可在用户中心回访。", { exact: true }).waitFor();
  await capture(desktop, "desktop-policy-saved");
  await role(desktop, "link", "用户中心").click();
  const displayName = desktop.getByRole("textbox", { name: /显示名称/ });
  await displayName.fill("采购买方甲 · 骨科采购");
  await role(desktop, "button", "保存显示名称").click();
  await desktop.getByText("显示名称已保存。", { exact: true }).waitFor();
  await role(desktop, "link", policy.title).waitFor();
  await capture(desktop, "desktop-center");
  await role(desktop, "button", "退出登录").click();
  await desktop.getByLabel("访问密钥").waitFor();
  assert.equal(await apiStatus(desktop, "/favorites"), 401);
  await desktop.goBack();
  await role(desktop, "link", "登录后收藏").waitFor();
  await role(desktop, "link", "用户中心").click();
  await signIn(desktop, keyA);
  await role(desktop, "link", policy.title).click();
  await role(desktop, "button", "取消收藏").waitFor();
  console.log("PASS desktop guest return, rename, favorite, logout, relogin, and revisit");

  await mobile.goto(base + archive + "7d1cd76c-da96-11e9-953f-fa163e0a8baf?tab=udi");
  await role(mobile, "tab", "UDI 档案").waitFor();
  await mobile.getByText("企业货号或编号", { exact: true }).first().waitFor();
  await viewportCheck(mobile);
  await capture(mobile, "guest-archive-mobile");
  await mobile.goto(base + policy.path);
  await role(mobile, "link", "登录后收藏").click();
  await mobile.getByLabel("访问密钥").waitFor();
  await viewportCheck(mobile);
  await capture(mobile, "mobile-sign-in");
  await signIn(mobile, keyB);
  await role(mobile, "button", "收藏政策").waitFor();
  await role(mobile, "link", "用户中心").click();
  await mobile.getByText("尚未收藏政策", { exact: true }).waitFor();
  assert.equal(await mobile.getByRole("textbox", { name: /显示名称/ }).inputValue(), "采购买方乙");
  await mobile.goto(base + policy.path);
  await role(mobile, "button", "收藏政策").click();
  await role(mobile, "button", "取消收藏").click();
  await mobile.getByText("已取消收藏。", { exact: true }).waitFor();
  await role(mobile, "button", "收藏政策").click();
  await role(mobile, "button", "取消收藏").waitFor();
  await role(mobile, "link", "用户中心").click();
  await role(mobile, "link", policy.title).waitFor();
  await viewportCheck(mobile);
  await capture(mobile, "mobile-center");
  await role(mobile, "button", "取消收藏 " + policy.title).click();
  await mobile.getByText("尚未收藏政策", { exact: true }).waitFor();
  await role(mobile, "button", "退出登录").click();
  await mobile.getByLabel("访问密钥").waitFor();
  console.log("PASS 390px login, account isolation, favorite removal from policy and center");

  const cookie = (await desktop.context().cookies()).find(cookie => cookie.name === "orth_web_session");
  assert.ok(cookie?.httpOnly && cookie.path === accountApi && cookie.sameSite === "Lax");
  const token = cookie.value;
  assert.equal((await db.query("UPDATE orth_app.web_session SET expires_at = statement_timestamp() WHERE token_digest = $1",
    [createHash("sha256").update(token).digest()])).rowCount, 1);
  await role(desktop, "button", "取消收藏").click();
  await desktop.getByText("登录已失效，请重新登录。", { exact: true }).waitFor();
  await role(desktop, "heading", policy.title).waitFor();
  assert.equal(await apiStatus(desktop, "/favorites"), 401);
  await capture(desktop, "desktop-expired");
  await role(desktop, "link", "用户中心").click();
  await desktop.getByText("登录已失效，请重新登录。", { exact: true }).waitFor();
  await signIn(desktop, keyA);
  await role(desktop, "link", policy.title).waitFor();
  assert.equal(await desktop.getByRole("textbox", { name: /显示名称/ }).inputValue(), "采购买方甲 · 骨科采购");
  await withdrawFixture(policy.id);
  await desktop.reload();
  await desktop.getByText("政策已撤回或暂不可读", { exact: true }).waitFor();
  assert.equal(await role(desktop, "link", policy.title).count(), 0);
  await capture(desktop, "desktop-withdrawn-favorite");
  assert.equal((await mobile.goto(base + policy.path)).status(), 404);
  await mobile.getByText("政策已撤回或暂不可读。", { exact: true }).waitFor();
  await viewportCheck(mobile);
  await capture(mobile, "mobile-withdrawn-policy");
  await role(desktop, "button", "取消收藏").click();
  await desktop.getByText("尚未收藏政策", { exact: true }).waitFor();
  console.log("PASS persisted profile, session expiry, safe withdrawn bookmark and 404");

  const httpCredentials = { username: operator, password: operatorPassword, origin: operations };
  const ops = await openContext(1440, 900, { httpCredentials });
  assert.equal((await desktop.request.get(operations + "/ops/policies")).status(), 401);
  const opsAppResponse = await ops.request.get(base + accountApi + "/session", { headers: { authorization: operatorHeader } });
  assert.deepEqual(await opsAppResponse.json(), { enabled: true, account: null });
  assert.equal((await ops.goto(operations + "/ops/policies")).status(), 200);
  await role(ops, "heading", "政策采集").waitFor();
  await role(ops, "button", "版本处理与公开").click();
  await role(ops, "button", policy.title).click();
  await ops.locator("#policy-review").getByText("已作废", { exact: true }).waitFor();
  await capture(ops, "operations");
  const opsMobile = await openContext(390, 844, { isMobile: true, hasTouch: true, httpCredentials });
  await opsMobile.goto(operations + "/ops/policies?version=" + policy.id);
  await opsMobile.locator("#policy-review").getByText("已作废", { exact: true }).waitFor();
  await viewportCheck(opsMobile);
  await capture(opsMobile, "operations-mobile");
  console.log("PASS independent governance Web and customer account boundaries, desktop and 390px");
  assert.deepEqual(issues, []);
  console.log("PASS no JavaScript or CSP errors");
} catch (error) {
  const report = [keyA, keyB, operatorPassword, operatorHeader].reduce((message, secret) =>
    message.replaceAll(secret, "[redacted]"), error.stack ?? String(error));
  console.error(report);
  process.exitCode = 1;
} finally {
  await browser.close();
  await db.end();
}
