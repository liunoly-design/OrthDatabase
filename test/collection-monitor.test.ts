import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { read, utils, write } from "xlsx";
import { createApp } from "../src/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { runMonitor } from "../src/collection-monitor.ts";
import { monitoredSource } from "../src/monitor-source.ts";
import { testDatabase } from "./postgres.ts";

const auth = "Basic " + Buffer.from("reviewer:isolated-test").toString("base64");
const sourceId = "hunan-joint-renewal-2024";

async function address(server: ReturnType<ReturnType<typeof createApp>["listen"]>) {
  await once(server, "listening");
  const bound = server.address();
  assert.ok(bound && typeof bound === "object");
  return "http://127.0.0.1:" + bound.port;
}

async function fixture(t: import("node:test").TestContext) {
  const database = await testDatabase(t);
  await database.migrate();
  const dataDir = await mkdtemp(join(tmpdir(), "orth-monitor-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const [worker, governance, publisher, application] = await Promise.all([
    database.login("orth_worker"), database.login("orth_governance"),
    database.login("orth_publisher"), database.login("orth_application")
  ]);
  return { worker, governance, publisher, application, dataDir };
}

test("巡查已配置入口，同版重跑复用留档，换版经复核发布后才进入公开查询", { timeout: 20_000 }, async (t) => {
  const { worker, governance, publisher, application, dataDir } = await fixture(t);
  await using api = createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "isolated-test" }
  }).listen(0, "127.0.0.1");
  const base = await address(api) + "/api/governance/v1";
  await using ops = createOperationsWeb(new URL(base + "/")).listen(0, "127.0.0.1");
  const opsBase = await address(ops) + "/ops/monitor";
  const page = (path = "") => fetch(opsBase + path, { headers: { authorization: auth } });
  const request = (path: string, body?: object) => fetch(base + path, body === undefined
    ? { headers: { authorization: auth } }
    : { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body) });
  const sources = await request("/monitor/sources");
  assert.equal(sources.status, 200);
  const [source] = await sources.json();
  assert.equal(source.source_id, sourceId);
  assert.equal(source.last_checked_at, null);
  assert.equal((await fetch(opsBase)).status, 401);
  assert.match(await (await page()).text(), /湖南省医疗保障局/);

  await using app = createApp({ applicationPool: application.pool }).listen(0, "127.0.0.1");
  const publicBase = await address(app) + "/api/v1/prices/";
  const checkedInBook = await readFile("samples/hunan-joint-results.xls");
  function controlledVersion(amount: number) {
    const sheet = read(checkedInBook).Sheets.Sheet1;
    sheet.G5 = { t: "n", v: amount };
    sheet.G6 = { t: "n", v: 1350 };
    const book = utils.book_new(sheet, "Sheet1");
    return {
      notice: Buffer.from(`<html><title>隔离测试公告 ${amount}</title><a href="${source.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a></html>`),
      attachment: Buffer.from(write(book, { type: "buffer", bookType: "biff8" }))
    };
  }
  const v1 = controlledVersion(1000);
  const v2 = controlledVersion(1200);
  let current = v1;
  const run = (due = false) => runMonitor({
    pool: worker.pool, dataDir, due,
    readDocument: async (url) => {
      if (url === source.notice_url) return current.notice;
      assert.equal(url, source.attachment_url);
      return current.attachment;
    }
  });
  const queue = async () => {
    const response = await fetch(opsBase + `/sources/${sourceId}/rerun`, {
      method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: "{}"
    });
    assert.equal(response.status, 202);
    return response.json();
  };
  const proposal = async (version: string, facts: object) => {
    const response = await fetch(opsBase + `/versions/${version}/propose`, {
      method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(facts)
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const action = (candidateId: string, name: string) => request(`/candidates/${candidateId}/${name}`, {});
  const versionPath = (id: string) => "/monitor/versions/" + id;
  const bytes = async (id: string, document: string) => {
    const response = await request(versionPath(id) + "/" + document);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-disposition") ?? "", /^attachment;/);
    return Buffer.from(await response.arrayBuffer());
  };

  const first = await run(true);
  assert.ok(first);
  assert.equal(first.outcome, "new_version");
  assert.equal(await run(true), null);
  const queued = await queue();
  assert.deepEqual(await queue(), queued);
  const repeat = await run();
  assert.ok(repeat);
  assert.equal(repeat.run_id, queued.run_id);
  assert.equal(repeat.outcome, "unchanged");
  assert.equal(repeat.version_id, first.version_id);

  assert.ok(first.version_id);
  assert.equal((await (await request(versionPath(first.version_id))).json()).status, "pending_review");
  assert.deepEqual(await bytes(first.version_id, "notice"), v1.notice);
  assert.deepEqual(await bytes(first.version_id, "attachment"), v1.attachment);
  const initial = await proposal(first.version_id, { operation: "initial" });
  assert.deepEqual(await proposal(first.version_id, { operation: "initial" }), initial);
  assert.equal((await fetch(publicBase + initial.price_id)).status, 404);
  assert.equal((await action(initial.candidate_id, "publish")).status, 409);
  assert.equal((await action(initial.candidate_id, "review")).status, 204);
  assert.equal((await fetch(publicBase + initial.price_id)).status, 404);
  assert.equal((await action(initial.candidate_id, "publish")).status, 204);
  assert.equal((await (await fetch(publicBase + initial.price_id)).json()).amount, "1000.00");
  const location = { operation: "initial", sheet_name: "Sheet1", row_number: 6 };
  const [second, replayedSecond] = await Promise.all([
    proposal(first.version_id, location), proposal(first.version_id, location)
  ]);
  assert.deepEqual(replayedSecond, second);
  assert.notEqual(second.candidate_id, initial.candidate_id);
  assert.equal((await fetch(publicBase + second.price_id)).status, 404);
  assert.equal((await action(second.candidate_id, "publish")).status, 409);
  assert.equal((await action(second.candidate_id, "review")).status, 204);
  assert.equal((await fetch(publicBase + second.price_id)).status, 404);
  assert.equal((await action(second.candidate_id, "publish")).status, 204);
  const secondPrice = await (await fetch(publicBase + second.price_id)).json();
  assert.equal(secondPrice.amount, "1350.00");
  assert.equal(secondPrice.source.notice_url, source.notice_url);
  assert.equal("price_cell" in secondPrice.source, false);
  const evidence = await (await request("/candidates/" + second.candidate_id)).json();
  assert.equal(evidence.source.price_cell, "G6");
  const report = await (await request(versionPath(first.version_id) + "/reconciliation")).json();
  assert.deepEqual(report.proposal_progress, { proposed: 2, pending: 0, reviewed: 0, published: 2 });
  assert.equal(report.sheets[0].rows.find((row: { row_number: number }) => row.row_number === 6).proposal.candidate_status, "已发布");

  current = v2;
  await queue();
  const changed = await run();
  assert.ok(changed?.version_id);
  assert.equal(changed.outcome, "new_version");
  assert.notEqual(changed.version_id, first.version_id);
  assert.equal((await (await request(versionPath(changed.version_id))).json()).status, "pending_review");
  const versionPage = await (await page("/versions/" + changed.version_id)).text();
  assert.match(versionPage, /待复核/);
  assert.match(versionPage, /生成价格候选/);
  assert.match(versionPage, /Sheet1 第 6 行/);
  assert.doesNotMatch(versionPage, /Sheet1 第 16 行/);
  const exportReport = await page("/versions/" + changed.version_id + "/reconciliation");
  assert.match(exportReport.headers.get("content-disposition") ?? "", /attachment.*reconciliation\.json/);
  assert.equal((await exportReport.json()).counts.source_rows, 188);
  assert.match(await (await page()).text(), /新版本/);
  assert.deepEqual(await bytes(first.version_id, "attachment"), v1.attachment);
  assert.deepEqual(await bytes(changed.version_id, "notice"), v2.notice);
  assert.deepEqual(await bytes(changed.version_id, "attachment"), v2.attachment);

  const corrected = await proposal(changed.version_id, {
    operation: "official_correction", target_price_id: initial.price_id, target_record_version: 1,
    reason: "隔离测试模拟原表更正"
  });
  assert.equal((await fetch(publicBase + corrected.price_id)).status, 404);
  assert.equal((await (await fetch(publicBase + initial.price_id)).json()).amount, "1000.00");
  assert.equal((await action(corrected.candidate_id, "publish")).status, 409);
  assert.equal((await action(corrected.candidate_id, "review")).status, 204);
  assert.equal((await action(corrected.candidate_id, "publish")).status, 204);
  const published = await (await fetch(publicBase + corrected.price_id)).json();
  assert.equal(published.amount, "1200.00");
  assert.equal(published.supersedes_price_id, initial.price_id);
  assert.equal((await (await request(versionPath(changed.version_id))).json()).status, "in_review");

  const history = await (await request("/monitor/runs")).json();
  assert.deepEqual(history.map(({ outcome }: { outcome: string }) => outcome), ["new_version", "unchanged", "new_version"]);
  const lastSuccess = (await (await request("/monitor/sources")).json())[0].last_success_at;
  assert.ok(lastSuccess);

  current = { ...v2, notice: Buffer.concat([v2.notice, Buffer.from("<!-- 隔离测试公告仅改文字 -->")]) };
  await queue();
  const noticeChange = await run();
  assert.ok(noticeChange?.version_id);
  assert.equal(noticeChange.outcome, "new_version");
  assert.equal((await (await request(versionPath(noticeChange.version_id))).json()).status, "pending_review");
  assert.equal((await request(versionPath(noticeChange.version_id) + "/propose", {
    operation: "official_correction", target_price_id: initial.price_id, target_record_version: 1,
    reason: "隔离测试模拟原表更正"
  })).status, 409);
  await proposal(noticeChange.version_id, { operation: "no_publication", reason: "仅公告说明变化" });
  assert.equal((await (await request(versionPath(noticeChange.version_id))).json()).status, "acknowledged");

  current = { ...v2, notice: Buffer.from("<html>隔离测试，附件入口缺失</html>") };
  const blocked = await queue();
  assert.equal((await run())?.status, "failed");
  const failed = await (await request("/monitor/runs/" + blocked.run_id)).json();
  assert.equal(failed.stage, "discovering");
  assert.match(failed.error, /唯一定位/);
  assert.equal((await page("/runs/" + blocked.run_id + "/notice")).status, 200);
  const [summary] = await (await request("/monitor/sources")).json();
  assert.ok(summary.last_checked_at > summary.last_success_at);
  assert.match(summary.last_error, /唯一定位/);
  const surveyTask = "/survey/tasks/43/GH-HD2024-1";
  const found = await request(surveyTask + "/checks", {
    checked_at: (await (await request("/monitor/runs/" + first.run_id)).json()).finished_at,
    source_url: source.notice_url, source_title: source.notice_title, outcome: "found",
    monitor_run_id: first.run_id, summary: "隔离测试验证巡查原件关联"
  });
  assert.equal(found.status, 201);
  const coverage = await (await request(surveyTask)).json();
  assert.equal(coverage.latest_check.monitor_run_id, first.run_id);
  assert.equal(coverage.latest_check.monitor_version_id, first.version_id);

  current = { ...v2, attachment: Buffer.from("<html>隔离测试，下载内容不是工作簿</html>") };
  const invalidRun = await queue();
  const invalid = await run();
  assert.equal(invalid?.status, "failed");
  assert.ok(invalid.version_id);
  assert.deepEqual(await bytes(invalid.version_id, "attachment"), current.attachment);
  assert.equal((await (await request(versionPath(invalid.version_id))).json()).status, "needs_attention");
  assert.equal((await (await request("/monitor/runs/" + invalidRun.run_id)).json()).stage, "parsing");
  assert.equal((await request(versionPath(invalid.version_id) + "/propose", { operation: "initial" })).status, 409);
});

test("省级任务按核心轮次建账，区分未核验、已核验和有缺口并追溯检查及医院线索", { timeout: 15_000 }, async (t) => {
  const { governance, publisher, dataDir } = await fixture(t);
  await using api = createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "isolated-test" }
  }).listen(0, "127.0.0.1");
  const base = await address(api) + "/api/governance/v1/survey/tasks";
  const get = (path = "") => fetch(base + path, { headers: { authorization: auth } });
  const post = (path: string, body: object) => fetch(base + path, {
    method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const before = await get();
  assert.equal(before.status, 200);
  const tasks = await before.json();
  assert.equal(tasks.length, 34 * 8);
  assert.equal(new Set(tasks.map((task: { province_code: string }) => task.province_code)).size, 34);
  assert.equal(new Set(tasks.map((task: { round_id: string }) => task.round_id)).size, 8);
  assert.ok(tasks.every((task: { status: string; latest_check: unknown }) => task.status === "unverified" && !task.latest_check));

  const task = "/43/GH-HD2024-1";
  const check = {
    checked_at: "2024-10-20T09:30:00Z",
    source_url: "https://survey-fixture.invalid/procurement",
    source_title: "隔离测试采购公告栏",
    summary: "仅检查公告栏 2024 年 9 至 10 月人工关节接续公告"
  };
  assert.equal((await post(task + "/checks", { ...check, outcome: "found" })).status, 400);
  assert.equal((await post(task + "/checks", { ...check, outcome: "access_restricted" })).status, 201);
  const gap = await (await get(task)).json();
  assert.equal(gap.status, "gap");
  assert.equal(gap.latest_check.outcome, "access_restricted");
  assert.equal(gap.latest_check.source_url, check.source_url);
  assert.equal(gap.latest_check.recorded_by, "reviewer");

  const later = await post(task + "/checks", {
    ...check, checked_at: "2024-10-21T10:00:00Z", outcome: "no_public_material"
  });
  assert.equal(later.status, 201);
  const evidence = {
    title: "隔离测试医院采购公告", url: "https://survey-fixture.invalid/hospital/notice",
    locator: "正文第 2 段"
  };
  const found = await post(task + "/checks", {
    ...check, checked_at: "2024-10-22T10:00:00Z", outcome: "found", evidence: [evidence]
  });
  assert.equal(found.status, 201);
  const { check_id } = await found.json();
  assert.equal((await post("/44/GH-HD2024-1/leads", {
    check_id, scope_type: "hospital", scope_name: "测试医院", evidence
  })).status, 404);
  assert.equal((await post(task + "/leads", {
    check_id, scope_type: "hospital", scope_name: "测试医院", evidence
  })).status, 201);
  // A historical backfill must not overwrite the newer assessment.
  assert.equal((await post(task + "/checks", {
    ...check, checked_at: "2024-10-19T10:00:00Z", outcome: "needs_follow_up"
  })).status, 201);
  const verified = await (await get(task)).json();
  assert.equal(verified.status, "verified");
  assert.deepEqual(verified.checks.map(({ outcome }: { outcome: string }) => outcome),
    ["found", "no_public_material", "access_restricted", "needs_follow_up"]);
  assert.deepEqual(verified.latest_check.evidence, [evidence]);
  assert.deepEqual(verified.leads.map(({ check_id, scope_type, evidence }: Record<string, unknown>) =>
    ({ check_id, scope_type, evidence })), [{ check_id, scope_type: "hospital", evidence }]);
  assert.equal((await (await get("?province_code=43")).json()).length, 8);
  assert.equal((await (await get("?status=unverified")).json()).length, 271);
});

test("湖南留档原件整表对账守恒，逐行标出出处并在重跑时复用报告", { timeout: 15_000 }, async (t) => {
  const { worker, governance, publisher, dataDir } = await fixture(t);
  await using api = createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "isolated-test" }
  }).listen(0, "127.0.0.1");
  const base = await address(api) + "/api/governance/v1";
  const request = (path: string, body?: object) => fetch(base + path, body === undefined
    ? { headers: { authorization: auth } }
    : { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body) });
  const [source] = await (await request("/monitor/sources")).json();
  let attachment = await readFile("samples/hunan-joint-results.xls");
  const notice = Buffer.from(`<title>隔离回放</title><a href="${source.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a>`);
  const run = (due = false) => runMonitor({ pool: worker.pool, dataDir, due,
    readDocument: async (url) => url === source.notice_url ? notice : attachment
  });
  const first = await run(true);
  assert.equal(first?.status, "succeeded");
  const version = "/monitor/versions/" + first?.version_id;
  const response = await request(version + "/reconciliation");
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.attachment_sha256, "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");
  assert.deepEqual(report.sheets.map(({ sheet_name, counts }: { sheet_name: string; counts: object }) =>
    [sheet_name, counts]), [
    ["Sheet1", { source_rows: 188, candidate_rows: 167, duplicate_rows: 0, archive_only_rows: 21, anomaly_rows: 0 }],
    ["Sheet2", { source_rows: 0, candidate_rows: 0, duplicate_rows: 0, archive_only_rows: 0, anomaly_rows: 0 }],
    ["Sheet3", { source_rows: 0, candidate_rows: 0, duplicate_rows: 0, archive_only_rows: 0, anomaly_rows: 0 }]
  ]);
  const sheet = report.sheets[0];
  assert.equal(sheet.rows.length, 188);
  assert.deepEqual(sheet.header_rows, [1, 2, 3, 4]);
  const continued = sheet.rows.find((row: { row_number: number }) => row.row_number === 16);
  assert.equal(continued.disposition, "archive_only");
  assert.equal(continued.reason, "registrant_continuation");
  assert.equal(continued.related_row_number, 15);
  assert.match(continued.cells.F16, /施乐辉/);
  assert.equal(continued.cells.G16, undefined);
  assert.equal(sheet.rows.at(-1).cells.G192, "5434");
  assert.equal(sheet.rows.at(-1).disposition, "candidate");
  assert.deepEqual(await (await request("/candidates")).json(), []);

  const queued = await request(`/monitor/sources/${sourceId}/rerun`, {});
  assert.equal(queued.status, 202);
  const replay = await run();
  assert.equal(replay?.version_id, first?.version_id);
  assert.equal(replay?.outcome, "unchanged");
  assert.deepEqual(await (await request(version + "/reconciliation")).json(), report);
  assert.equal((await request(version + "/propose", {
    operation: "initial", sheet_name: "Sheet1", row_number: 16
  })).status, 409);
  assert.deepEqual(await (await request("/candidates")).json(), []);

  // Keep the official sample intact. The altered workbook only exists in this isolated replay.
  const edited = read(attachment).Sheets.Sheet1;
  delete edited.G7;
  edited.I10 = { t: "s", v: "隔离测试未知计价条件" };
  edited.F193 = { t: "s", v: "隔离测试无合并归属的注册人" };
  for (const [origin, target] of [[6, 194], [8, 195], [8, 196]]) {
    for (const column of "ABCDEFGH") edited[column + target] = { ...edited[column + origin] };
    edited["A" + target] = { t: "n", v: target };
  }
  edited.G196 = { t: "n", v: 6500 };
  edited["!ref"] = "A1:I196";
  const controlled = utils.book_new(edited, "Sheet1");
  utils.book_append_sheet(controlled, utils.aoa_to_sheet([["隔离测试采购数量", 7000]]), "Sheet2");
  attachment = Buffer.from(write(controlled, { bookType: "biff8", type: "buffer" }));
  assert.equal((await request(`/monitor/sources/${sourceId}/rerun`, {})).status, 202);
  const changed = await run();
  assert.equal(changed?.outcome, "new_version");
  const changedPath = "/monitor/versions/" + changed?.version_id;
  const changedReport = await (await request(changedPath + "/reconciliation")).json();
  assert.deepEqual(changedReport.sheets[0].counts, {
    source_rows: 192, candidate_rows: 164, duplicate_rows: 1, archive_only_rows: 21, anomaly_rows: 6
  });
  const changedRows = new Map(changedReport.sheets[0].rows.map((row: { row_number: number }) => [row.row_number, row]));
  assert.deepEqual([7, 8, 10, 193, 194, 195, 196].map(number => (changedRows.get(number) as { reason: string }).reason), [
    "missing_or_invalid_price", "conflicting_award_rows", "missing_or_invalid_award_scope",
    "missing_or_invalid_price", "duplicate_award_row", "conflicting_award_rows", "conflicting_award_rows"
  ]);
  assert.equal((changedRows.get(8) as { related_row_number: number }).related_row_number, 196);
  assert.equal((changedRows.get(194) as { related_row_number: number }).related_row_number, 6);
  assert.deepEqual(changedReport.sheets[1].counts, {
    source_rows: 1, candidate_rows: 0, duplicate_rows: 0, archive_only_rows: 1, anomaly_rows: 0
  });
  for (const [sheet_name, row_number] of [["Sheet1", 7], ["Sheet1", 8], ["Sheet1", 10], ["Sheet1", 194], ["Sheet2", 1]]) {
    assert.equal((await request(changedPath + "/propose", { operation: "initial", sheet_name, row_number })).status, 409);
  }
  assert.deepEqual(await (await request("/candidates")).json(), []);
});

test("隔离时钟验证周巡查边界、失败退避与手工重跑", { timeout: 10_000 }, async (t) => {
  const { worker, governance, publisher, dataDir } = await fixture(t);
  await using api = createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "isolated-test" }
  }).listen(0, "127.0.0.1");
  const base = await address(api) + "/api/governance/v1/monitor";
  const attachment = await readFile("samples/hunan-joint-results.xls");
  const notice = Buffer.from(`<a href="${monitoredSource.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a>`);
  const week = 7 * 24 * 60 * 60 * 1000;
  const hour = 60 * 60 * 1000;
  const start = Date.parse("2030-01-01T10:00:00Z");
  let current = start;
  let fail = false;
  let reads = 0;
  const run = () => runMonitor({
    pool: worker.pool, dataDir, due: true, clock: () => new Date(current),
    readDocument: async (url) => {
      reads++;
      if (url === monitoredSource.notice_url) return notice;
      if (fail) throw new Error("隔离演练附件暂时不可用");
      return attachment;
    }
  });
  assert.equal((await run())?.status, "succeeded");
  assert.equal(reads, 2);
  current = start + week - 1;
  assert.equal(await run(), null);
  assert.equal(reads, 2);
  current++;
  fail = true;
  const failed = await run();
  assert.equal(failed?.status, "failed");
  assert.equal(reads, 4);
  current += hour - 1;
  assert.equal(await run(), null);
  assert.equal(reads, 4);
  current++;
  fail = false;
  const retried = await run();
  assert.equal(retried?.status, "succeeded");
  assert.notEqual(retried?.run_id, failed?.run_id);
  assert.equal(reads, 6);

  const response = await fetch(base + `/sources/${sourceId}/rerun`, {
    method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: "{}"
  });
  assert.equal(response.status, 202);
  const manual = await response.json();
  assert.equal((await run())?.run_id, manual.run_id);
  const { trigger } = await (await fetch(base + "/runs/" + manual.run_id, { headers: { authorization: auth } })).json();
  assert.equal(trigger, "manual");
});

test("另一个 Worker 和手工入口保留健康任务，SIGKILL 后可重排孤儿任务", { timeout: 15_000 }, async (t) => {
  const { worker, governance, publisher, dataDir } = await fixture(t);
  await using api = createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "isolated-test" }
  }).listen(0, "127.0.0.1");
  const base = await address(api) + "/api/governance/v1/monitor";
  const queue = async () => {
    const response = await fetch(base + `/sources/${sourceId}/rerun`, {
      method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: "{}"
    });
    assert.equal(response.status, 202);
    return response.json();
  };
  const getRun = async (id: string) => (await fetch(base + "/runs/" + id, { headers: { authorization: auth } })).json();
  const first = await queue();
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { connect } from "./src/database.ts";
    import { runMonitor } from "./src/collection-monitor.ts";
    const pool = connect("ORTH_WORKER_DATABASE_URL");
    await runMonitor({ pool, dataDir: process.env.ORTH_DATA_DIR, due: false,
      readDocument: () => {
        console.log("fixture_download_waiting");
        return new Promise(() => { setInterval(() => {}, 1000); });
      }
    });
  `], { env: { ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir } });
  const exited = once(child, "exit");
  const errors: Buffer[] = [];
  child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
  try {
    await Promise.race([
      (async () => {
        for await (const chunk of child.stdout) if (String(chunk).includes("fixture_download_waiting")) return;
        throw new Error("Worker 未抵达下载阶段 " + Buffer.concat(errors).toString());
      })(),
      exited.then(() => { throw new Error("Worker 提前退出 " + Buffer.concat(errors).toString()); })
    ]);
    assert.equal((await getRun(first.run_id)).status, "running");
    assert.equal(await runMonitor({
      pool: worker.pool, dataDir, due: true, clock: () => new Date("2030-01-01T10:00:00Z"),
      readDocument: async () => assert.fail("健康 Worker 持锁时不能启动另一轮")
    }), null);
    assert.deepEqual(await queue(), first);
    assert.equal((await getRun(first.run_id)).status, "running");
  } finally {
    child.kill("SIGKILL");
    await exited;
  }

  let replacement = first;
  for (let attempt = 0; replacement.run_id === first.run_id && attempt < 20; attempt++) {
    replacement = await queue();
    if (replacement.run_id === first.run_id) await wait(30);
  }
  assert.notEqual(replacement.run_id, first.run_id);
  const abandoned = await getRun(first.run_id);
  assert.equal(abandoned.status, "failed");
  assert.match(abandoned.error, /退出而中断/);
  assert.equal((await getRun(replacement.run_id)).status, "queued");
  const attachment = await readFile("samples/hunan-joint-results.xls");
  const result = await runMonitor({
    pool: worker.pool, dataDir, due: false,
    readDocument: async (url) => url === monitoredSource.notice_url
      ? Buffer.from(`<a href="${monitoredSource.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a>`)
      : attachment
  });
  assert.ok(result);
  assert.equal(result.run_id, replacement.run_id);
  assert.equal(result.status, "succeeded");
});
