import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { read, utils, write } from "xlsx";
import { createApp } from "../src/app.ts";
import { sha256 } from "../src/attachments.ts";
import { runMonitor } from "../src/collection-monitor.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { monitoredSource } from "../src/monitor-source.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

async function operations(t: TestContext) {
  const db = await testDatabase(t);
  await db.migrate();
  const dataDir = await mkdtemp(join(tmpdir(), "orth-ops-completeness-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const [governance, publisher, worker] = await Promise.all([
    db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_worker")
  ]);
  const operator = { user: "reviewer", password: "isolated-test" };
  const headers = { authorization: "Basic " + Buffer.from("reviewer:isolated-test").toString("base64") };
  const api = await httpBase(t, createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, operator, dataDir }));
  const apiPath = api + "/api/governance/v1";
  const web = new URL(await httpBase(t, createOperationsWeb(new URL(apiPath + "/"))));
  const get = (path: string) => {
    const url = new URL(path, web);
    assert.equal(url.origin, web.origin, "Only follow local operations routes");
    return fetch(url, { headers });
  };
  const open = async (path: string) => {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    return JSDOM.fragment(await response.text());
  };
  const post = (path: string, body: object) => fetch(apiPath + path, {
    method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const run = (readDocument: NonNullable<Parameters<typeof runMonitor>[0]["readDocument"]>) =>
    runMonitor({ pool: worker.pool, dataDir, due: true, readDocument });
  return { db, open, get, post, run, apiPath, headers };
}

function link(view: ParentNode, name: string) {
  const found = [...view.querySelectorAll("a[href]")].find(anchor => anchor.textContent?.trim() === name);
  assert.ok(found, "Missing link: " + name);
  return found.getAttribute("href")!;
}

test("运营 Web 从官方信源失败找到对应巡查任务和实际留存的失败证据", async (t) => {
  const { open, get, post, run } = await operations(t);
  const notice = Buffer.from("<html><title>隔离测试：缺少公告附件入口</title></html>");
  const failed = await run(async url => {
    assert.equal(url, monitoredSource.notice_url);
    return notice;
  });
  assert.equal(failed?.status, "failed");
  const index = await open("/ops/monitor");
  const source = [...index.querySelectorAll("section")].find(section => section.textContent?.includes("最近失败原因"));
  assert.ok(source);
  assert.match(source.textContent ?? "", /无法在公告/);
  const taskPath = link(source, "查看最近失败任务");
  assert.equal(taskPath, "/ops/monitor/runs/" + failed?.run_id);
  const task = await open(taskPath);
  assert.match(task.textContent ?? "", /巡查失败/);
  assert.match(task.textContent ?? "", /发现公告/);
  assert.match(task.textContent ?? "", /无法在公告/);
  assert.match(task.textContent ?? "", new RegExp(sha256(notice)));
  assert.equal(link(task, "官方公告"), monitoredSource.notice_url);
  const archived = await get(link(task, "下载留档公告"));
  assert.match(archived.headers.get("content-disposition") ?? "", /^attachment/);
  assert.deepEqual(Buffer.from(await archived.arrayBuffer()), notice);

  assert.equal((await post(`/monitor/sources/${monitoredSource.source_id}/rerun`, {})).status, 202);
  const noArchive = await run(async () => { throw new Error("隔离测试：公告请求失败"); });
  assert.equal(noArchive?.status, "failed");
  const latest = await open("/ops/monitor");
  const latestTask = link(latest, "查看最近失败任务");
  assert.equal(latestTask, "/ops/monitor/runs/" + noArchive?.run_id);
  const unavailable = await open(latestTask);
  assert.match(unavailable.textContent ?? "", /隔离测试：公告请求失败/);
  assert.match(unavailable.textContent ?? "", /本次无留档公告/);
  assert.ok(!unavailable.querySelector('a[download]'));
});

test("运营 Web 从批次缺口回到省级任务、吉林公告和三级地方线索", async (t) => {
  const { open, post } = await operations(t);
  const monitor = await open("/ops/monitor");
  const ledger = link(monitor, "省级查证台账");
  const initial = await open(ledger);
  const rows = [...initial.querySelectorAll("tbody tr")];
  assert.equal(rows.length, 34 * 8);
  const grid = new Map<string, Set<string>>();
  for (const row of rows) {
    const href = row.querySelector("a")?.getAttribute("href");
    assert.ok(href);
    const [, province, round] = /^\/ops\/survey\/tasks\/(\d{2})\/([^/]+)$/.exec(href) ?? [];
    assert.ok(province && round);
    assert.equal(row.querySelectorAll("td")[1].textContent?.trim(), "未核验");
    const rounds = grid.get(province) ?? new Set();
    rounds.add(round);
    grid.set(province, rounds);
  }
  assert.equal(grid.size, 34);
  assert.ok([...grid.values()].every(rounds => rounds.size === 8));
  assert.equal(new Set([...grid.values()].flatMap(rounds => [...rounds])).size, 8);

  const fixture = JSON.parse(await readFile("samples/jilin-sports-notices.json", "utf8"));
  const surveyPath = `/survey/tasks/${fixture.province_code}/${fixture.round_id}`;
  const unchecked = await open("/ops" + surveyPath);
  assert.match(unchecked.textContent ?? "", /暂无实查记录/);
  let checkId: string | undefined;
  for (const notice of fixture.notices) {
    const response = await post(surveyPath + "/notices", notice);
    assert.equal(response.status, 201);
    checkId = (await response.json()).check_id;
  }
  assert.ok(checkId);
  const leads = [
    { type: "city", name: "隔离测试市级线索" }, { type: "county", name: "隔离测试区县线索" },
    { type: "hospital", name: "隔离测试医院线索" }
  ].map(({ type, name }) => ({ scope_type: type, scope_name: name, check_id: checkId,
    evidence: { title: name + "来源", url: `https://survey-fixture.invalid/${type}`, locator: "隔离测试正文第 2 段" } }));
  for (const lead of leads) assert.equal((await post(surveyPath + "/leads", lead)).status, 201);
  const gap = await open(link(initial, "有缺口"));
  const gapRows = [...gap.querySelectorAll("tbody tr")];
  assert.equal(gapRows.length, 1);
  const path = gapRows[0].querySelector("a")?.getAttribute("href");
  assert.equal(path, "/ops" + surveyPath);
  const task = await open(path as string);
  assert.match(task.textContent ?? "", /公告页未附清单/);
  for (const notice of fixture.notices) assert.equal(link(task, notice.source_title), notice.source_url);
  for (const lead of leads) assert.equal(link(task, lead.evidence.title), lead.evidence.url);
  const stillUnchecked = await open(ledger + "?status=unverified");
  assert.equal(stillUnchecked.querySelectorAll("tbody tr").length, 271);
});

test("运营 Web 从附件对账异常定位到巡查任务、工作表和原始单元格", async (t) => {
  const { open, get, post, run, apiPath, headers } = await operations(t);
  const source = await readFile("samples/hunan-joint-results.xls");
  const original = read(source).Sheets.Sheet1;
  original.G5 = { t: "s", v: "隔离测试：原表价格字段异常" };
  const bytes = Buffer.from(write(utils.book_new(original, "Sheet1"), { type: "buffer", bookType: "biff8" }));
  const notice = Buffer.from(`<html><title>隔离测试：异常行回查</title><a href="${monitoredSource.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a></html>`);
  const imported = await run(async url => url === monitoredSource.notice_url ? notice : bytes);
  assert.equal(imported?.status, "succeeded");
  const index = await open("/ops/monitor");
  const versionPath = link(index, "新版本");
  assert.equal(versionPath, "/ops/monitor/versions/" + imported?.version_id);
  const version = await open(versionPath);
  const anomalyPath = link(version, "查看异常行（1）");
  assert.equal(anomalyPath, versionPath + "#reconciliation-anomalies");
  const report = await open(anomalyPath);
  const anomalies = report.querySelector("#reconciliation-anomalies");
  assert.ok(anomalies);
  assert.match(anomalies.textContent ?? "", /Sheet1!G5/);
  assert.match(anomalies.textContent ?? "", /缺少或无法核验中选价格/);
  assert.match(anomalies.textContent ?? "", /隔离测试：原表价格字段异常/);
  const taskPath = link(anomalies, "查看对应巡查任务");
  assert.equal(taskPath, "/ops/monitor/runs/" + imported?.run_id);
  const task = await open(taskPath);
  assert.equal(link(task, "查看巡查版本"), versionPath);
  assert.equal(link(anomalies, "官方附件"), monitoredSource.attachment_url);
  assert.deepEqual(Buffer.from(await (await get(link(anomalies, "下载留档附件"))).arrayBuffer()), bytes);
  assert.equal((await post(`/monitor/versions/${imported?.version_id}/propose`, {
    operation: "initial", sheet_name: "Sheet1", row_number: 5
  })).status, 409);
  assert.deepEqual(await (await fetch(apiPath + "/candidates", { headers })).json(), []);
});

test("苏州真实市级公开引用可沿江苏父任务回查，范围限一条线索", async (t) => {
  const { db, open, post, apiPath, headers } = await operations(t);
  const sample = JSON.parse(await readFile("samples/suzhou-sports-city-lead.json", "utf8"));
  const taskPath = `/survey/tasks/${sample.province_code}/${sample.round_id}`;
  const created = await post(taskPath + "/checks", sample.check);
  assert.equal(created.status, 201);
  const { check_id } = await created.json();
  assert.equal((await post(taskPath + "/leads", { ...sample.lead, check_id })).status, 201);
  const task = await (await fetch(apiPath + taskPath, { headers })).json();
  assert.equal(task.province_name, "江苏省");
  assert.equal(task.round_id, "national-sports-2023");
  assert.equal(task.status, "gap");
  assert.equal(task.checks.length, 1);
  assert.deepEqual(task.leads.map(({ check_id, scope_type, scope_name, evidence }: Record<string, unknown>) => ({
    check_id, scope_type, scope_name, evidence
  })), [{ ...sample.lead, check_id }]);

  const index = await open("/ops/monitor");
  const ledger = await open(link(index, "省级查证台账"));
  const gaps = await open(link(ledger, "有缺口"));
  const row = gaps.querySelector("tbody tr");
  assert.ok(row);
  assert.equal(gaps.querySelectorAll("tbody tr").length, 1);
  assert.match(row.textContent ?? "", /江苏省/);
  const taskLink = row.querySelector("a")?.getAttribute("href");
  assert.equal(taskLink, "/ops" + taskPath);
  const page = await open(taskLink!);
  assert.equal(link(page, sample.check.source_title), "https://ybj.jiangsu.gov.cn/art/2025/1/20/art_73935_11478375.html");
  assert.match(page.textContent ?? "", /GH-HD2023-1/);
  const leads = [...page.querySelectorAll("section")].find(section => section.querySelector("h2")?.textContent === "地方线索");
  assert.ok(leads);
  assert.equal(leads.querySelectorAll("li").length, 1);
  assert.match(leads.textContent ?? "", /苏州市.*市级公开引用/s);
  assert.equal(link(leads, sample.lead.evidence.title),
    "https://www.suzhou.gov.cn/szsrmzf/bmdt/202406/21579f75ae0244a0834a9d4704c7b640.shtml");

  assert.deepEqual(await (await fetch(apiPath + "/candidates", { headers })).json(), []);
  const application = await db.login("orth_application");
  const publicApi = await httpBase(t, createApp({ applicationPool: application.pool }));
  assert.deepEqual((await (await fetch(publicApi + "/api/v1/prices")).json()).prices, []);
});
