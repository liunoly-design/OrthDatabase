import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { read, utils, write } from "xlsx";
import { createApp } from "../src/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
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
    const book = utils.book_new(sheet, "Sheet1");
    return {
      notice: Buffer.from(`<html><title>隔离测试公告 ${amount}</title><a href="${source.attachment_url}">国家组织人工关节集中带量采购协议期满接续中选结果</a></html>`),
      attachment: Buffer.from(write(book, { type: "buffer", bookType: "biff8" }))
    };
  }
  const v1 = controlledVersion(1000);
  const v2 = controlledVersion(1200);
  let current = v1;
  const { runMonitor } = await import("../src/collection-monitor.ts");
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
  assert.equal((await (await request(versionPath(changed.version_id))).json()).status, "published");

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
