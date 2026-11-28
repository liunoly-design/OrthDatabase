import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const local = port => "http://127.0.0.1:" + port;
const preview = { app: local(45661), api: local(45662), ops: local(45663) };
const rehearsal = { app: local(45666), api: local(45667), ops: local(45668) };
const output = resolve(".orth-data/evidence/collection-browser");
const { ORTH_OPERATOR_USER: username, ORTH_OPERATOR_PASSWORD: password } = process.env;
assert.equal(process.env.ORTH_ACCEPTANCE_PROFILE, "collection-web-integration");
assert.equal(process.env.ORTH_GOVERNANCE_API_URL, preview.api + "/api/governance/v1/");
assert.equal(process.env.ORTH_OPERATIONS_ORIGIN, preview.ops);
assert.ok(username?.startsWith("orth-collection-") && password);
const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const { chromium } = await import(pathToFileURL(resolve(".orth-data/browser/node_modules/playwright-core/index.mjs")).href);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });
const allowed = [...Object.values(preview), ...Object.values(rehearsal)];
const errors = [];
const screenshot = (page, name) => page.screenshot({ path: resolve(output, name + ".png"), animations: "disabled" });
const role = (page, type, name) => page.getByRole(type, { name, exact: true });
const digest = content => createHash("sha256").update(content).digest("hex");

async function open(target, width = 1440) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 960 },
    httpCredentials: { username, password, origin: target.ops },
    acceptDownloads: true
  });
  await context.route(/^https?:\/\//, route =>
    allowed.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", entry => { if (/violat.*Content Security Policy/i.test(entry.text())) errors.push(entry.text()); });
  return page;
}

async function queue(page, target) {
  await page.goto(target.ops + "/ops/monitor");
  const reply = page.waitForResponse(response => response.url().endsWith("/rerun"));
  await role(page, "button", "手工重跑").click();
  const response = await reply;
  assert.equal(response.status(), 202);
  await page.getByRole("status").filter({ hasText: "任务已登记" }).waitFor();
  return (await response.json()).run_id;
}

async function worker(mode, expected = "succeeded") {
  const contract = new URL(process.env.ORTH_WORKER_DATABASE_URL);
  if (mode !== "official") contract.pathname = "/orth_collection_web_rehearsal";
  const args = ["scripts/acceptance/collection-web-worker.mjs", mode];
  const env = { ...process.env, ORTH_WORKER_DATABASE_URL: contract.href,
    ORTH_DATA_DIR: mode === "official" ? process.env.ORTH_DATA_DIR : resolve(".orth-data/rehearsal-archive") };
  const result = await exec(process.execPath, args, { env }).catch(error => {
    if (expected !== "failed" || error.code !== 1) throw error;
    return error;
  });
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.status, expected);
  return reply;
}

function opsJson(target, endpoint, body) {
  return fetch(target.api + "/api/governance/v1" + endpoint, {
    headers: { Authorization: auth, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

async function checkDownload(page, name, expected) {
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: 12_000 }),
    role(page, "link", name).click()
  ]);
  assert.equal(digest(await readFile(await file.path())), expected);
}

async function submit(target, endpoint, body, status = 201) {
  const result = await opsJson(target, endpoint, body);
  assert.equal(result.status, status, endpoint);
  return result.json();
}

async function propose(page, target, run, change) {
  await page.goto(target.ops + "/ops/monitor/versions/" + run.version_id);
  const existing = await (await opsJson(target, "/monitor/versions/" + run.version_id + "/reconciliation")).json();
  const row = existing.sheets.find(sheet => sheet.sheet_name === "Sheet1").rows.find(entry => entry.row_number === 5);
  if (row.proposal) {
    await role(page, "link", "Sheet1 第 5 行").click();
  } else {
    await page.getByLabel("原表行").selectOption({ value: JSON.stringify({ sheet_name: "Sheet1", row_number: 5 }) });
    if (change) {
      await page.getByLabel("治理操作").selectOption("official_correction");
      await page.getByLabel("目标价格编码").fill(change);
      await page.getByLabel("目标记录版本").fill("1");
      await page.getByLabel("核对依据").fill("隔离演练：受控测试换版");
    }
    const response = page.waitForResponse(result => result.url().endsWith("/propose"));
    await role(page, "button", "生成价格候选").click();
    assert.equal((await response).status(), 200);
  }
  await page.waitForURL(/\/ops\/candidates\/aj_[a-f0-9]{32}$/);
  const candidateId = new URL(page.url()).pathname.split("/").at(-1);
  const candidate = await (await opsJson(target, "/candidates/" + candidateId)).json();
  return { candidate_id: candidateId, price_id: candidate.source_price_id };
}

async function approve(page, target, candidate, expectedAmount) {
  const price = target.app + "/api/v1/prices/" + candidate.price_id;
  const preceding = await fetch(price);
  if (preceding.status !== 200) {
    assert.equal(preceding.status, 404);
    const review = role(page, "button", "确认复核");
    if (await review.count()) await review.click();
    await role(page, "button", "发布价格").waitFor();
    assert.equal((await fetch(price)).status, 404);
    await role(page, "button", "发布价格").click();
  }
  await role(page, "link", "查看原价与版本").waitFor();
  const result = await fetch(price);
  assert.equal(result.status, 200);
  const published = await result.json();
  assert.equal(published.amount, expectedAmount);
  return published;
}

async function checkViewport(page) {
  const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflows, false, page.url());
}

try {
  await mkdir(output, { recursive: true });
  const page = await open(preview);
  await page.goto(preview.ops + "/ops");
  await role(page, "link", "官方信源").click();
  await role(page, "link", "官方信源巡查").click();
  await role(page, "heading", "官方信源巡查").waitFor();
  const officialRunId = await queue(page, preview);
  const official = await worker("official");
  assert.equal(official.run_id, officialRunId);
  assert.ok(["new_version", "unchanged"].includes(official.outcome));
  const report = await (await opsJson(preview, "/monitor/versions/" + official.version_id + "/reconciliation")).json();
  assert.deepEqual(report.counts, {
    source_rows: 188, candidate_rows: 167, duplicate_rows: 0, archive_only_rows: 21, anomaly_rows: 0
  });
  await queue(page, preview);
  const same = await worker("official");
  assert.equal(same.outcome, "unchanged");
  assert.equal(same.version_id, official.version_id);
  await page.reload();
  await role(page, "link", "内容未变").first().waitFor();
  assert.ok(await page.locator("header img").evaluate(img => img.naturalWidth > 0));
  await screenshot(page, "01-official-monitor-desktop");
  const officialPrice = await propose(page, preview, official);
  assert.equal(officialPrice.price_id, "aj_8ccf6bc8657afcaaa14a3a3e901056fc");
  await approve(page, preview, officialPrice, "5896.00");
  await screenshot(page, "02-official-review-desktop");
  await page.goto(preview.ops + "/ops/monitor/versions/" + official.version_id);
  await checkDownload(page, "下载留档附件", "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");

  const suzhou = JSON.parse(await readFile("samples/suzhou-sports-city-lead.json", "utf8"));
  const survey = `/survey/tasks/${suzhou.province_code}/${suzhou.round_id}`;
  const priorSuzhou = await (await opsJson(preview, survey)).json();
  const check = priorSuzhou.checks[0] ?? await submit(preview, survey + "/checks", suzhou.check);
  if (!priorSuzhou.leads.length) await submit(preview, survey + "/leads", { ...suzhou.lead, check_id: check.check_id });
  const hunanSurvey = "/survey/tasks/43/GH-HD2024-1";
  const priorHunan = await (await opsJson(preview, hunanSurvey)).json();
  if (!priorHunan.checks.length) await submit(preview, hunanSurvey + "/checks", {
    checked_at: new Date().toISOString(), source_url: "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html",
    source_title: "湖南省医保局正式中选公告", outcome: "found", monitor_run_id: official.run_id,
    summary: "仅核对湖南人工关节接续公告及正式中选 XLS 留档原件"
  });
  const coverage = await (await opsJson(preview, "/survey/tasks")).json();
  assert.equal(new Set(coverage.map(item => item.province_code)).size, 34);
  assert.equal(new Set(coverage.map(item => item.round_id)).size, 8);
  assert.deepEqual(Object.fromEntries(["verified", "gap", "unverified"].map(status =>
    [status, coverage.filter(item => item.status === status).length])),
  { verified: 1, gap: 1, unverified: 270 });
  await page.goto(preview.ops + "/ops/monitor");
  await role(page, "link", "省级查证台账").click();
  await role(page, "link", "有缺口").click();
  await page.getByRole("row").filter({ hasText: "江苏省" }).getByRole("link").click();
  assert.equal(await role(page, "link", suzhou.lead.evidence.title).getAttribute("href"), suzhou.lead.evidence.url);
  const mobile = await open(preview, 390);
  await mobile.goto(page.url());
  await checkViewport(mobile);
  await role(mobile, "link", suzhou.lead.evidence.title).scrollIntoViewIfNeeded();
  await screenshot(mobile, "03-suzhou-gap-390");
  await mobile.goto(preview.ops + "/ops/monitor");
  await checkViewport(mobile);
  await screenshot(mobile, "04-official-monitor-390");

  const exercise = await open(rehearsal);
  await queue(exercise, rehearsal);
  const first = await worker("rehearsal-1");
  const initial = await propose(exercise, rehearsal, first);
  await approve(exercise, rehearsal, initial, "1000.00");
  const [sourceBeforeFailure] = await (await opsJson(rehearsal, "/monitor/sources")).json();
  await queue(exercise, rehearsal);
  const failure = await worker("rehearsal-failure", "failed");
  await exercise.reload();
  await role(exercise, "link", "查看最近失败任务").click();
  assert.ok(exercise.url().endsWith(failure.run_id));
  await exercise.getByText("隔离演练：附件服务不可用").waitFor();
  const failedRun = await (await opsJson(rehearsal, "/monitor/runs/" + failure.run_id)).json();
  await checkDownload(exercise, "下载留档公告", failedRun.notice_sha256);
  const [sourceAfterFailure] = await (await opsJson(rehearsal, "/monitor/sources")).json();
  assert.equal(sourceAfterFailure.last_success_at, sourceBeforeFailure.last_success_at);
  assert.equal(sourceAfterFailure.last_run_id, failure.run_id);
  await screenshot(exercise, "05-rehearsal-failure-desktop");
  await queue(exercise, rehearsal);
  const changed = await worker("rehearsal-2");
  assert.notEqual(changed.version_id, first.version_id);
  await exercise.reload();
  await exercise.locator(`a[href="/ops/monitor/versions/${changed.version_id}"]`).first().click();
  await role(exercise, "link", "查看异常行（1）").click();
  await exercise.getByRole("row").filter({ hasText: "Sheet1!G7" }).getByText("隔离演练：异常原表值").waitFor();
  await screenshot(exercise, "06-rehearsal-anomaly-desktop");
  await role(exercise, "link", "查看对应巡查任务").click();
  const taskPath = new URL(exercise.url()).pathname;
  assert.match(taskPath, /^\/ops\/monitor\/runs\/[a-f0-9-]+$/);
  const linkedRun = await (await opsJson(rehearsal, taskPath.slice("/ops".length))).json();
  assert.equal(linkedRun.version_id, changed.version_id);
  assert.equal(linkedRun.status, "succeeded");
  const correction = await propose(exercise, rehearsal, changed, initial.price_id);
  const before = await (await fetch(rehearsal.app + "/api/v1/prices/" + initial.price_id + "?include_correction=1")).json();
  assert.equal(before.amount, "1000.00");
  const pending = await fetch(rehearsal.app + "/api/v1/prices/" + correction.price_id);
  assert.equal(before.superseded_by_price_id, pending.status === 404 ? null : correction.price_id);
  const updated = await approve(exercise, rehearsal, correction, "1200.00");
  assert.equal(updated.supersedes_price_id, initial.price_id);
  const retained = await (await fetch(rehearsal.app + "/api/v1/prices/" + initial.price_id + "?include_correction=1")).json();
  assert.equal(retained.amount, "1000.00");
  assert.equal(retained.superseded_by_price_id, correction.price_id);
  const previewPrice = await (await fetch(preview.app + "/api/v1/prices/" + officialPrice.price_id + "?include_correction=1")).json();
  assert.equal(previewPrice.amount, "5896.00");
  assert.equal(previewPrice.superseded_by_price_id, null);
  assert.equal((await fetch(preview.app + "/api/v1/prices/" + correction.price_id)).status, 404);
  const exerciseView = await open(rehearsal, 390);
  await exerciseView.goto(exercise.url());
  await exerciseView.getByText("隔离演练制造商（测试）", { exact: false }).first().waitFor();
  await checkViewport(exerciseView);
  await screenshot(exerciseView, "07-rehearsal-release-390");
  assert.deepEqual(errors, []);
  await writeFile(resolve(output, "results.json"), JSON.stringify({
    official, officialPrice, same, report: report.counts, suzhou: survey, failure, changed, correction
  }, null, 2) + "\n");
  console.log("PASS isolated browser collection, real sources, three completeness paths, replay, failure and reviewed correction");
} catch (error) {
  throw new Error([password, auth].reduce((value, secret) => value.replaceAll(secret, "[redacted]"), error.stack ?? String(error)));
} finally {
  await browser.close();
}
