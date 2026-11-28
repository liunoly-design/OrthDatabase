import assert from "node:assert/strict";
import { topicReplay } from "./topic-replay.mjs";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { sha256 } from "../../src/attachments.ts";

const replay = topicReplay(13);
const app = replay.app;
const ops = replay.ops;
const gov = replay.governance;
const { ORTH_OPERATOR_USER: username, ORTH_OPERATOR_PASSWORD: password } = process.env;
assert.equal(process.env.ORTH_APPLICATION_API_ORIGIN, app);
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, ops);
assert.equal(process.env.ORTH_APPLICATION_DATABASE_URL, replay.database("application"));
assert.equal(process.env.ORTH_GOVERNANCE_DATABASE_URL, replay.database("governance"));
const evidence = replay.evidence;
const screens = evidence + "/screens";
const rows = JSON.parse(await readFile(evidence + "/price-rows.json", "utf8"));
const at = (sheet, cell) => rows.find(row => row.sheet === sheet && row.cell === cell);
const samples = {
  award: at("国采正式结果附件", "F2"), included: at("中选组套", "H2"),
  excluded: at("中选组套", "I2"), component: at("中选部件", "M2"), cement: at("中选部件", "M8530")
};
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const { chromium } = await import(pathToFileURL(resolve(
  process.env.ORTH13_PLAYWRIGHT ?? ".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true
});
const errors = [];
const checks = [];
const role = (page, kind, name) => page.getByRole(kind, { name, exact: true });
await mkdir(screens, { recursive: true });
const snap = (page, label, fullPage = false) => page.screenshot({
  path: screens + "/" + label + ".png", animations: "disabled", fullPage
});

async function open(width, operator = false) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 960 },
    ...(width === 390 && { isMobile: true, hasTouch: true, deviceScaleFactor: 1 }),
    ...(operator && { httpCredentials: { username, password, origin: ops } })
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (/violat.*Content Security Policy/i.test(event.text())) errors.push(event.text()); });
  return page;
}

async function fits(page, width) {
  const actual = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(actual <= width + 1, page.url() + " expands to " + actual);
}

async function review(sample, width) {
  const row = samples[sample];
  const candidate = ops + "/ops/candidates/" + row.price_id;
  const publicPrice = app + "/api/v1/prices/" + row.price_id;
  assert.equal((await fetch(candidate)).status, 401);
  const initial = await fetch(publicPrice);
  assert.ok([404, 200].includes(initial.status));
  const page = await open(width, true);
  await page.goto(candidate);
  await page.getByText(new RegExp("价格格 " + row.cell)).waitFor();
  await page.locator("mark").waitFor();
  await fits(page, width);
  await snap(page, sample + "-review-" + width);
  const original = await fetch(candidate + "/attachment", { headers: { authorization } });
  assert.equal(original.status, 200);
  assert.equal(sha256(Buffer.from(await original.arrayBuffer())), row.digest);
  if (initial.status === 404) {
    for (const [label, action] of [["确认复核", "review"], ["发布价格", "publish"]]) {
      const seen = page.waitForResponse(reply => reply.url().endsWith("/" + action));
      await role(page, "button", label).click();
      assert.equal((await seen).status(), 204);
    }
  }
  await role(page, "link", "查看原价与版本").waitFor();
  await snap(page, sample + "-released-" + width);
  assert.equal((await fetch(publicPrice)).status, 200);
  checks.push({ sample, width, candidate, statusBefore: initial.status, statusAfter: 200, originalHash: row.digest });
  await page.context().close();
}

const round = "GH-HD2022-1";
const quoteList = app + "/catalog/quotes?round_id=" + round;
const tianjin = "https://hc.tjmpc.cn:10128/public/show14403.html";
const beijingComponent = "https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/P020230424534360166668.xlsx";

async function inspectOriginal(page, name, url, cell, width, click) {
  await role(page, "heading", "价格出处").waitFor();
  const source = page.getByRole("link", { name: new RegExp(name) });
  assert.equal(await source.getAttribute("href"), url);
  await page.getByText(new RegExp("\\b" + cell + "\\b")).first().waitFor();
  await fits(page, width);
  if (!click) return;
  if (replay.release) {
    const row = url.endsWith(".xlsx") ? samples.component : samples.award;
    const archived = await fetch(ops + "/ops/candidates/" + row.price_id + "/attachment", { headers: { authorization } });
    assert.equal(archived.status, 200);
    assert.equal(sha256(Buffer.from(await archived.arrayBuffer())), row.digest);
    checks.push({ officialLink: url, archivedSha256: row.digest });
    return;
  }
  if (url.endsWith(".xlsx")) {
    const download = page.waitForEvent("download", { timeout: 25_000 });
    await source.click();
    const file = await download;
    assert.equal(sha256(await readFile(await file.path())), samples.component.digest);
    checks.push({ externalClick: url, downloadedSha256: samples.component.digest });
  } else {
    const popup = page.waitForEvent("popup", { timeout: 20_000 });
    await source.click();
    const official = await popup;
    await official.waitForLoadState("domcontentloaded");
    await official.getByText("3972", { exact: true }).first().waitFor();
    assert.equal(official.url(), url);
    checks.push({ externalClick: url, observed: "3972" });
    await official.close();
  }
}

async function verify(width) {
  const page = await open(width);
  await page.goto(app + "/procurement?category=" + encodeURIComponent("骨科脊柱"));
  const events = page.getByRole("region", { name: "政策与采购进度" });
  for (const label of ["正式中选 · 国家层面", "拟中选公示 · 国家层面", "地方执行 · 北京市",
    "年度续签 · 北京市", "过渡采购 · 内蒙古自治区", "产品信息公示 · 国家层面"]) {
    await role(events, "heading", label).waitFor();
  }
  await fits(page, width);
  await snap(page, "timeline-" + width);
  await page.goto(quoteList + "&object=system");
  await page.getByLabel("申报企业、系统或部件名称及编码").fill("GH0501000001");
  await role(page, "button", "查询价格").click();
  const list = page.getByRole("region", { name: "套价查询结果" });
  await list.getByText("4538.00 元/套").waitFor();
  await list.getByText("4458.00 元/套").waitFor();
  assert.equal(await list.locator("article").count(), 2);
  await fits(page, width);
  await snap(page, "kits-" + width);
  await page.goto(quoteList + "&object=component&q=GH0501000001");
  await list.getByText("674.00 元/个").first().waitFor();
  assert.equal(await list.getByText("4538.00 元/套").count(), 0);
  await role(list, "link", "颈椎前路带锁钢板-VI<8孔>").click();
  await inspectOriginal(page, "骨科脊柱类耗材集中带量采购中选部件目录", beijingComponent, "M2", width, width === 390);
  await page.getByText("原表组套编码").waitFor();
  await snap(page, "component-original-" + width, true);
  await role(page, "link", "← 返回查询结果").click();
  assert.equal(new URL(page.url()).searchParams.get("object"), "component");
  await page.goto(app + "/catalog/quotes/" + samples.award.price_id);
  await inspectOriginal(page, "国家组织骨科脊柱类耗材集中带量采购中选结果", tianjin, "F2", width, width === 1440);
  await snap(page, "national-original-" + width, true);
  await page.goto(app + "/catalog/quotes/" + samples.cement.price_id);
  await page.getByText(/原表计价备注 10g\/包/).waitFor();
  await fits(page, width);
  await snap(page, "cement-original-" + width, true);
  await page.goto(app + "/catalog/quotes?round_id=national-spine-lens-sports-renewal-2026");
  await page.getByText(/正式结果和价格附件待公开核验/).waitFor();
  await fits(page, width);
  await snap(page, "continuation-" + width);
  await page.goto(app + "/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc");
  await page.locator("#amount").getByText("5896.00 元/套").waitFor();
  await role(page, "link", "查看价格原件与发布版本").click();
  await page.getByRole("link", { name: /人工关节.*G5/ }).first().waitFor();
  await fits(page, width);
  await snap(page, "old-share-" + width);
  checks.push({ width, timeline: true, kitAndComponent: true, back: true, oldShare: true });
  await page.context().close();
}

async function accountsAndFeedback() {
  const policies = JSON.parse(await readFile(evidence + "/policies.json", "utf8"));
  const policy = policies.find(item => item.source_url.includes("t20230424_3065588"));
  for (const width of [1440, 390]) {
    const key = execFileSync(process.execPath, ["src/application/issue-web-key.ts", "脊柱验收 " + width], { encoding: "utf8" }).trim();
    const page = await open(width);
    await page.goto(app + "/policies/" + policy.policy_id);
    await role(page, "link", "登录后收藏").click();
    await page.getByLabel("访问密钥").fill(key);
    await role(page, "button", "登录").click();
    await role(page, "button", "收藏政策").click();
    await page.getByText("已收藏，可在用户中心回访。", { exact: true }).waitFor();
    await role(page, "link", "用户中心").click();
    await role(page, "link", policy.title).waitFor();
    await fits(page, width);
    await snap(page, "favorite-" + width);
    await role(page, "button", "退出登录").click();
    await page.getByLabel("访问密钥").waitFor();
    assert.equal((await page.request.get(app + "/api/v1/account/favorites")).status(), 401);
    await page.goto(app + "/catalog/quotes/" + samples.component.price_id);
    await role(page, "button", "提交反馈").click();
    const dialog = role(page, "dialog", "提交反馈");
    await dialog.getByRole("textbox", { name: "反馈说明" }).fill("脊柱部件历史价格隔离验收 " + width);
    const sent = page.waitForResponse(reply => reply.url() === app + "/api/v1/feedback");
    await role(dialog, "button", "提交反馈").click();
    const response = await sent;
    assert.equal(response.status(), 201);
    assert.deepEqual(await response.json(), { received: true });
    const { id } = response.request().postDataJSON();
    assert.ok(id);
    await dialog.getByText("反馈已收到").waitFor();
    assert.equal((await page.request.get(app + "/api/v1/feedback/" + id)).status(), 404);
    assert.equal((await page.request.get(ops + "/ops/feedback/data/items/" + id)).status(), 401);
    const operator = await open(width, true);
    await operator.goto(ops + "/ops/feedback");
    await operator.getByRole("button", { name: /查看反馈/ }).first().click();
    const received = role(operator, "dialog", "反馈详情");
    await received.getByText("脊柱部件历史价格隔离验收 " + width).waitFor();
    await fits(operator, width);
    await snap(operator, "feedback-" + width);
    await operator.context().close();
    await page.context().close();
    checks.push({ width, realPolicyFavorite: true, feedbackId: id });
  }
}

async function isolation() {
  const headers = { authorization };
  for (const [url, status, auth = false] of [
    [app + "/ops", 404, true], [ops + "/api/v1/prices", 404, true],
    [ops + "/ops", 401], [gov + "/api/governance/v1/candidates", 401],
    [gov + "/api/v1/prices", 404, true]
  ]) assert.equal((await fetch(url, auth ? { headers } : undefined)).status, status, url);
  const application = new Pool({ connectionString: process.env.ORTH_APPLICATION_DATABASE_URL });
  const governance = new Pool({ connectionString: process.env.ORTH_GOVERNANCE_DATABASE_URL });
  try {
    await assert.rejects(application.query("SELECT * FROM orth_governance.import_candidate LIMIT 1"), { code: "42501" });
    await assert.rejects(application.query("UPDATE orth_catalog.price_record SET amount = 1 WHERE false"), { code: "42501" });
    await assert.rejects(governance.query("SELECT * FROM orth_app.web_session LIMIT 1"), { code: "42501" });
    await assert.rejects(governance.query("UPDATE orth_catalog.price_record SET amount = 1 WHERE false"), { code: "42501" });
    checks.push({ endpointIsolation: true, databaseRoleIsolation: true });
  } finally {
    await Promise.all([application.end(), governance.end()]);
  }
}

try {
  if (process.argv[2] === "review") {
    await review("award", 1440);
    await review("included", 1440);
    await review("excluded", 390);
    await review("component", 390);
    await review("cement", 390);
  } else if (process.argv[2] === "verify") {
    for (const width of [1440, 390]) await verify(width);
    await accountsAndFeedback();
    const operator = await open(390, true);
    await operator.goto(ops + "/ops/candidates/" + samples.component.price_id);
    await operator.locator("mark").scrollIntoViewIfNeeded();
    await fits(operator, 390);
    await snap(operator, "operator-selected-M2-390");
    await operator.context().close();
    await isolation();
  } else throw new Error("Use review or verify");
  assert.deepEqual(errors, []);
} finally {
  await writeFile(evidence + "/browser-" + process.argv[2] + ".json", JSON.stringify({ browser: browser.version(), checks, errors }, null, 2));
  await browser.close();
}
