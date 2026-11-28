import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { requireDemoServices } from "./isolated-services.mjs";

await requireDemoServices(true);
assert.equal(process.env.ORTH_ACCEPTANCE_PROFILE, "issue16-official");
const notice = process.argv[2];
assert.ok(notice, "Supply the official archived Hunan notice");
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
const ops = process.env.ORTH_OPERATIONS_ORIGIN;
const gov = process.env.ORTH_GOVERNANCE_API_URL;
const username = process.env.ORTH_OPERATOR_USER;
const password = process.env.ORTH_OPERATOR_PASSWORD;
const authorization = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const evidence = resolve(".orth-data/evidence/official");
const { chromium } = await import(pathToFileURL(resolve(
  process.env.ORTH37_PLAYWRIGHT ?? ".orth-data/browser/node_modules/playwright/index.mjs")).href);
const browser = await chromium.launch({
  executablePath: process.env.ORTH37_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true
});
await mkdir(resolve(evidence, "screens"), { recursive: true });
const errors = [];
const screenshot = (page, label) => page.screenshot({
  path: resolve(evidence, "screens", label + ".png"), animations: "disabled"
});
const role = (page, type, name) => page.getByRole(type, { name, exact: true });
async function open(width, operator = false) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 960 },
    ...(operator ? { httpCredentials: { username, password, origin: ops } } : {})
  });
  await context.route(/^https?:\/\//, route => [app, ops].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => { if (/violat.*Content Security Policy/i.test(entry.text())) errors.push(entry.text()); });
  return page;
}
async function json(url, status, body) {
  const response = await fetch(url, {
    headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {})
  });
  if (response.status !== status) assert.fail(url + " " + response.status + " " + await response.text());
  return response.json();
}
async function monitor(page) {
  await page.goto(ops + "/ops/monitor");
  const response = page.waitForResponse(reply => reply.url().endsWith("/rerun"));
  await role(page, "button", "手工重跑").click();
  const queued = await response;
  assert.equal(queued.status(), 202);
  await page.getByRole("status").filter({ hasText: "任务已登记" }).waitFor();
  const { stdout } = await promisify(execFile)(process.execPath, ["scripts/acceptance/issue16-monitor-worker.mjs", notice]);
  const result = JSON.parse(stdout);
  assert.equal(result.run_id, (await queued.json()).run_id);
  return result;
}
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
try {
  const operation = await open(1440, true);
  const first = await monitor(operation);
  const rerun = await monitor(operation);
  assert.equal(rerun.outcome, "unchanged");
  assert.equal(rerun.version_id, first.version_id);
  await operation.reload();
  await role(operation, "link", "内容未变").first().waitFor();
  const runPath = "/ops/monitor/runs/" + rerun.run_id;
  await operation.locator('a[href="' + runPath + '"]').first().click();
  await operation.waitForURL(ops + runPath);
  await screenshot(operation, "issue16-monitor-site-run-1440");

  const reportPath = "monitor/versions/" + first.version_id;
  const report = await json(gov + reportPath + "/reconciliation", 200);
  assert.deepEqual(report.counts, {
    source_rows: 188, candidate_rows: 167, duplicate_rows: 0, archive_only_rows: 21, anomaly_rows: 0
  });
  const sourceRow = report.sheets.find(sheet => sheet.sheet_name === "Sheet1").rows.find(row => row.row_number === 5);
  assert.equal(Number(sourceRow?.cells.G5), 5896);
  await role(operation, "link", "查看巡查版本").click();
  await operation.getByText(/原始数据行 188 · 可形成候选 167/).waitFor();
  const exported = await operation.request.get(ops + "/ops/" + reportPath + "/reconciliation");
  assert.equal(exported.status(), 200);
  assert.match(exported.headers()["content-disposition"], /reconciliation\.json/);
  assert.deepEqual(await exported.json(), report);
  await screenshot(operation, "issue16-monitor-original-row-1440");
  const downloaded = await operation.request.get(ops + "/ops/" + reportPath + "/attachment");
  assert.equal(downloaded.status(), 200);
  assert.equal(digest(await downloaded.body()), digest(await readFile("samples/hunan-joint-results.xls")));

  const coveragePath = "survey/tasks/43/GH-HD2024-1";
  const previous = await json(gov + coveragePath, 200);
  if (!previous.checks.length) await json(gov + coveragePath + "/checks", 201, {
    checked_at: new Date().toISOString(), source_url: "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html",
    source_title: "湖南医保局人工关节接续执行公告", outcome: "found", monitor_run_id: first.run_id,
    summary: "回放已核验的湖南正式公告和中选结果附件，原件使用同一留档版本。"
  });
  const coverage = await json(gov + "survey/tasks", 200);
  assert.equal(coverage.length, 272);
  assert.equal(coverage.filter(task => task.status === "verified").length, 1);
  assert.equal(coverage.filter(task => task.status === "unverified").length, 271);
  const mobileOps = await open(390, true);
  await mobileOps.goto(ops + "/ops/" + coveragePath);
  await mobileOps.locator('a[href="/ops/' + reportPath + '"]').waitFor();
  await screenshot(mobileOps, "issue16-monitor-coverage-390");

  const priceId = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
  const history = await json(gov + "prices/" + priceId + "/origin", 200);
  assert.ok(history.history.revisions.some(revision => revision.price.amount === "5896.00"));
  for (const width of [1440, 390]) {
    const customer = await open(width);
    await customer.goto(app + "/catalog/search");
    const search = customer.getByLabel("搜索关键词");
    await search.fill("GB-6 125");
    await role(customer, "button", "按产品查").click();
    const row = customer.locator(".ant-table-tbody tr[data-row-key]").filter({ hasText: "C03440110714145018840000011" }).first();
    await row.waitFor();
    if (width === 390) {
      const horizontalScroll = await customer.locator(".ant-table-content").first().evaluate(node => {
        node.scrollLeft = node.scrollWidth;
        return node.scrollLeft > 0 && document.documentElement.scrollWidth <= 390;
      });
      assert.ok(horizontalScroll);
    }
    await screenshot(customer, "issue16-catalog-search-" + width);
    await row.getByRole("link", { name: /髋关节假体/ }).first().click();
    await customer.getByRole("link", { name: /返回查询结果/ }).click();
    assert.equal(await search.inputValue(), "GB-6 125");
    await row.waitFor();
    await search.fill("髋关节 125");
    await role(customer, "button", "按产品查").click();
    await row.waitFor();
    await customer.goto(app);
    await customer.getByRole("textbox", { name: "按价格编码查询" }).fill(priceId);
    await role(customer, "button", "查询价格").click();
    await customer.waitForURL(app + "/prices/" + priceId);
    await customer.getByText(/5[,.]?896/).first().waitFor();
    await screenshot(customer, "issue16-old-price-" + width);
  }
  assert.deepEqual(errors, []);
  await writeFile(resolve(evidence, "issue16-browser.json"), JSON.stringify({
    browser: browser.version(), viewports: [1440, 390], first, rerun, counts: report.counts,
    coverage: { verified: 1, unverified: 271 }, priceId, errors
  }, null, 2));
} finally {
  await browser.close();
}
