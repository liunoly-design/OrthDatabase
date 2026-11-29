import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { JSDOM } from "jsdom";
import type { ProcurementExecutionResponse, ProcurementResponse } from "../contracts/procurement-v1.d.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { sha256 } from "../src/attachments.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { testDatabase } from "./postgres.ts";

test("四专题时间线及地区执行共用正式证据，子范围和价格披露各自保留", async t => {
  const database = await testDatabase(t);
  await database.migrate();
  const application = await database.login("orth_application");
  const app = await listen(t, createApplicationApp(application.pool, {
    catalogNow: () => new Date("2026-04-30T16:00:00Z")
  }));
  const topic = async (round_id: string, filters: Record<string, string> = {}): Promise<ProcurementExecutionResponse> => {
    const response = await fetch(app + "/api/v1/procurement/execution?" + new URLSearchParams({ round_id, ...filters }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const province = (data: ProcurementExecutionResponse, region: string) => {
    const result = data.provinces.find(scope => scope.region === region);
    assert.ok(result, region);
    return result;
  };
  const joint = await topic("GH-HD2024-1");
  assert.equal(joint.date, "2026-05-01");
  assert.equal(joint.provinces.length, 34);
  const submission = joint.timeline.find(({ event }) => event.event_type === "submission");
  assert.deepEqual([submission?.start_on, submission?.start_time, submission?.deadline_time], ["2024-05-21", "08:30", "10:00"]);
  assert.match(submission?.start_source.url ?? "", /downfile.jsp/);
  assert.equal(joint.timeline.find(({ event }) => event.event_type === "official_award")?.event.announced_on, "2024-05-24");
  assert.equal(province(joint, "重庆市").status, "active");
  assert.deepEqual([
    province(joint, "湖南省").status, province(joint, "湖南省").price_disclosure, province(joint, "湖南省").price_coverage
  ], ["active", "disclosed", []]);
  for (const [date, status] of [["2024-10-14", "upcoming"], ["2024-10-15", "active"], ["2027-10-15", "ended"]]) {
    assert.equal(province(await topic("GH-HD2024-1", { date }), "湖南省").status, status);
  }
  const beforeNotice = province(await topic("GH-HD2024-1", { date: "2024-09-18" }), "湖南省");
  assert.equal(beforeNotice.status, "unverified");
  assert.deepEqual(beforeNotice.timeline, []);
  const qinghai = province(await topic("GH-HD2021-1", { date: "2023-04-20" }), "青海省");
  assert.equal(qinghai.status, "active");
  assert.equal(qinghai.price_disclosure, "not_disclosed");
  assert.equal(qinghai.timeline[0].end_on_exclusive, "2024-04-20");
  assert.match(qinghai.timeline[0].start_source.url, /c_1211635695/);

  const spine = await topic("GH-HD2022-1");
  const beijing = province(spine, "北京市");
  const rollout = beijing.timeline.find(({ event }) => event.event_type === "local_execution");
  assert.equal(beijing.status, "ended");
  assert.equal(rollout?.start_on, "2023-04-30");
  assert.equal(rollout?.event.effective_from, "2023-04-24", "旧价适用起日沿用原口径");
  assert.match(rollout?.start_source.url ?? "", /3065587/);
  assert.equal(province(await topic("GH-HD2022-1", { date: "2026-09-04" }), "吉林省").status, "unverified");
  assert.equal(province(spine, "西藏自治区").status, "unverified");

  const trauma = await topic("LH-HD2023-12", { date: "2025-08-01" });
  const hubei = province(trauma, "湖北省");
  assert.equal(hubei.status, "active");
  assert.equal(hubei.price_disclosure, "not_disclosed");
  assert.match(hubei.timeline[0].start_source.url, /202407170933265384.pdf/);
  const jjj = await topic("trauma-jjj-3n-2022", { date: "2022-04-28" });
  assert.equal(jjj.timeline.find(({ event }) => event.event_type === "official_award")?.event.announced_on, "2022-04-28");
  assert.match(jjj.timeline.find(({ event }) => event.event_type === "official_award")?.event.source.url ?? "", /tjmpc.cn/);

  const sports = await topic("GH-HD2023-1", { date: "2025-01-24" });
  const guangdong = province(sports, "广东省");
  assert.equal(guangdong.status, "unverified");
  assert.equal(guangdong.has_execution_evidence, false);
  assert.deepEqual(guangdong.local_scopes.map(scope => [scope.region, scope.status, scope.price_disclosure]),
    [["广东省深圳市", "active", "disclosed"]]);
  assert.equal(province(sports, "江苏省").price_disclosure, "disclosed");
  assert.equal(province(sports, "江苏省").timeline.find(({ event }) => event.event_type === "award_supplement")?.end_on_exclusive,
    "2026-06-01");
  const renew = await topic("national-spine-lens-sports-renewal-2026", { category: "运动医学" });
  assert.equal(renew.category, "运动医学");
  assert.ok(renew.provinces.every(scope => scope.status === "unverified"));
  assert.equal((await fetch(app + "/api/v1/procurement/execution?round_id=GH-HD2024-1&category=运动医学")).status, 400);

  const html = await fetch(app + "/procurement?" + new URLSearchParams({
    round_id: "LH-HD2023-12", region: "湖北省", date: "2025-08-01"
  })).then(response => response.text());
  const { document } = new JSDOM(html).window;
  const allTiles = [...document.querySelectorAll<HTMLAnchorElement>(".procurement-map a")];
  assert.equal(allTiles.length, trauma.provinces.length);
  assert.equal(new Set(allTiles.map(tile => tile.dataset.region)).size, allTiles.length);
  for (const tile of allTiles) {
    const row = [...document.querySelectorAll<HTMLTableRowElement>(".procurement-list tr")].find(row =>
      row.dataset.region === tile.dataset.region);
    assert.equal(tile.dataset.status, row?.dataset.status);
    assert.equal(tile.getAttribute("href"), row?.querySelector("a")?.getAttribute("href"));
  }
  const detail = document.querySelector(".procurement-region-detail");
  assert.match(detail?.textContent ?? "", /执行中/);
  assert.match(detail?.textContent ?? "", /公告未公开价格/);
  assert.ok(detail?.querySelector('a[href="https://hbyxjzcg.cn/work/show24920.html"]'));
});

test("明确的替代公告同时更新地区状态与旧节点止日出处", async t => {
  const database = await testDatabase(t);
  await database.migrate();
  await database.owner.query(`
    INSERT INTO orth_catalog.procurement_event
      (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
       summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
    VALUES
      ('topic-old', 'GH-HD2024-1', '上海市', 'local_execution', '2026-01-01', '2026-02-01', NULL,
       '自执行日起至另行通知', 'not_disclosed', '验收', '原公告', 'https://example.test/old', '第一段',
       '{"execution_end_kind":"until_further_notice","execution_end_basis":"第二段"}'),
      ('topic-new', 'GH-HD2024-1', '上海市', 'local_execution', '2026-07-01', '2026-09-01', '2026-10-01',
       '从9月1日起替代原安排', 'not_disclosed', '验收', '替代公告', 'https://example.test/replacement', '第一段',
       '{"replaces_execution_event_id":"topic-old"}')
  `);
  const role = await database.login("orth_application");
  const app = await listen(t, createApplicationApp(role.pool));
  async function shanghai(date: string) {
    const response = await fetch(app + "/api/v1/procurement/execution?round_id=GH-HD2024-1&date=" + date);
    const result: ProcurementExecutionResponse = await response.json();
    const scope = result.provinces.find(item => item.region === "上海市");
    assert.ok(scope);
    return scope;
  }
  const beforeNotice = await shanghai("2026-04-01");
  assert.equal(beforeNotice.status, "active");
  assert.equal(beforeNotice.timeline[0].end_on_exclusive, null);
  const beforeReplacement = await shanghai("2026-08-01");
  assert.equal(beforeReplacement.status, "active");
  assert.equal(beforeReplacement.timeline[0].end_on_exclusive, "2026-09-01");
  assert.equal(beforeReplacement.timeline[0].end_source.url, "https://example.test/replacement");
  assert.equal((await shanghai("2026-10-01")).status, "ended");
});

test("按地区和日期查询人工关节政策，保留国家与地方各自出处", async (t) => {
  const database = await testDatabase(t);
  await database.migrate();
  const application = await database.login("orth_application");
  const app = await listen(t, createApplicationApp(application.pool));
  const base = app + "/api/v1/procurement";

  const response = await fetch(`${base}?${new URLSearchParams({
    category: "人工关节", region: "湖南省", round_id: "GH-HD2024-1", date: "2024-10-15"
  })}`);
  assert.equal(response.status, 200);
  const { events, prices }: ProcurementResponse = await response.json();
  assert.deepEqual(events.map(({ event_type }) => event_type),
    ["local_execution", "official_award", "submission"]);
  assert.equal(events[0].region, "湖南省");
  assert.equal(events[0].effective_from, "2024-10-15");
  assert.match(events[0].source.url, /ybj\.hunan\.gov\.cn/);
  assert.equal(events[1].region, null);
  assert.equal(events[1].announced_on, "2024-05-24");
  assert.deepEqual(prices, []);
  const renewal = await fetch(`${base}?${new URLSearchParams({ region: "西藏自治区", date: "2026-08-26" })}`);
  const { events: [renewalEvent] }: ProcurementResponse = await renewal.json();
  assert.equal(renewalEvent.event_type, "annual_renewal");
  assert.equal(renewalEvent.round_id, "GH-HD2024-1");
  assert.equal(renewalEvent.effective_from, "2026-01-01");
  assert.equal(renewalEvent.effective_to, "2027-01-01");
  assert.match(renewalEvent.source.url, /xizang\.gov\.cn/);
  assert.equal(renewalEvent.price_disclosure, "not_stated");

  const progress = async (date: string) => {
    const response = await fetch(`${base}?${new URLSearchParams({ category: "运动医学", round_id: "national-spine-lens-sports-renewal-2026", date })}`);
    assert.equal(response.status, 200);
    return response.json() as Promise<ProcurementResponse>;
  };
  assert.deepEqual((await progress("2026-04-29")).events, []);
  const [maintenance] = (await progress("2026-04-30")).events;
  assert.equal(maintenance.event_type, "product_information_maintenance");
  assert.match(maintenance.source.url, /show14522\.html$/);
  const [confirmation] = (await progress("2026-11-09")).events;
  assert.equal(confirmation.event_type, "product_information_confirmation");
  assert.match(confirmation.source.url, /show14566\.html$/);
  const inFlight = await progress("2026-11-26");
  assert.deepEqual(inFlight.prices, []);
  assert.equal(inFlight.events.length, 3);
  assert.equal(inFlight.events[0].event_type, "product_information_notice");
  assert.equal(inFlight.events[0].price_disclosure, "not_disclosed");
  assert.match(inFlight.events[0].source.url, /show14567\.html$/);

  for (const query of ["date=2024-02-30", "date=2024-02-01&date=2024-02-02", "region=%00"]) {
    assert.equal((await fetch(`${base}?${query}`)).status, 400);
  }
  const page = await fetch(`${app}/procurement?${new URLSearchParams({ category: "骨科脊柱", date: "2026-11-26" })}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /产品信息公示/);
  assert.match(html, /当期公告未披露正式中选价/);
  assert.match(html, /show14567\.html"/);
});

const exec = promisify(execFile);
const authorization = "Basic " + Buffer.from("reviewer:test-secret").toString("base64");
const officialHunanNotice = "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html";
const officialFujianNotice = "https://ybj.fj.gov.cn/zfxxgkzl/fdzdgknr/qtyzdgkzfxx/202409/t20240918_6523431.htm";
const officialNationalAward = "https://hc.tjmpc.cn:10128/public/show14438.html";

async function listen(t: TestContext, app: ReturnType<typeof createApplicationApp>) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

test("两地金额由真实原件导入、复核和发布，各自按执行日和来源公开查询", async (t) => {
  const database = await testDatabase(t);
  await database.migrate();
  const dataDir = await mkdtemp(join(tmpdir(), "orth-regional-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const [worker, governance, publisher, application] = await Promise.all([
    database.login("orth_worker"), database.login("orth_governance"), database.login("orth_publisher"),
    database.login("orth_application")
  ]);
  const base = await listen(t, createApplicationApp(application.pool));
  const governanceBase = await listen(t, createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "test-secret" }
  })) + governanceApiPath;
  const round = { category: "人工关节", round_id: "GH-HD2024-1" };

  async function query(filters: Record<string, string>): Promise<ProcurementResponse> {
    const response = await fetch(`${base}/api/v1/procurement?${new URLSearchParams({ ...round, ...filters })}`);
    assert.equal(response.status, 200);
    return response.json();
  }

  const originalHtml = gunzipSync(await readFile("samples/national-joint-results.html.gz"));
  const htmlPath = join(dataDir, "national-award.html");
  await writeFile(htmlPath, originalHtml);
  const importPrice = async (manifest: string, file?: string) => {
    const { stdout } = await exec(process.execPath, ["src/start-worker.ts", manifest, ...(file ? [file] : [])], {
      env: { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir }
    });
    return JSON.parse(stdout) as { price_id: string; candidate_id?: string };
  };
  const { price_id: hunanId } = await importPrice("samples/hunan-joint-results.json", "samples/hunan-joint-results.xls");
  const { price_id: fujianId } = await importPrice("samples/fujian-joint-results.json",
    process.env.ORTH_TEST_LIVE_FUJIAN === "1" ? undefined : htmlPath);
  assert.notEqual(hunanId, fujianId);
  const manifest = JSON.parse(await readFile("samples/fujian-joint-results.json", "utf8"));
  const manifestWithPage = join(dataDir, "fujian-manifest-with-page.json");
  manifest.local_award_reference.url += "#page=1";
  await writeFile(manifestWithPage, JSON.stringify(manifest));
  assert.equal((await importPrice(manifestWithPage, htmlPath)).price_id, fujianId);
  const candidate = (id: string, subpath: string) => `${governanceBase}/candidates/${id}/${subpath}`;
  const action = (id: string, subpath: string) => fetch(candidate(id, subpath), {
    method: "POST", headers: { authorization, "content-type": "application/json" }, body: "{}"
  });
  const archivedHtml = await fetch(candidate(fujianId, "attachment"), { headers: { authorization } });
  assert.equal(archivedHtml.status, 200);
  assert.match(archivedHtml.headers.get("content-disposition") ?? "", /^attachment/i);
  assert.deepEqual(Buffer.from(await archivedHtml.arrayBuffer()), originalHtml);

  assert.deepEqual((await query({ date: "2024-10-15" })).prices, []);
  assert.deepEqual(await (await action(fujianId, "publish")).json(), { error: "review_required" });
  for (const id of [hunanId, fujianId]) assert.equal((await action(id, "review")).status, 204);
  assert.deepEqual((await query({ date: "2024-10-15" })).prices, []);
  assert.equal((await action(hunanId, "publish")).status, 204);

  await t.test("发布事务中途失败时保留上次发布，待发布记录可安全重试", async () => {
    assert.match(fujianId, /^aj_[a-f0-9]{32}$/);
    // Force the revision write to fail after the function has inserted the price.
    await database.owner.query(`ALTER TABLE orth_catalog.publication_revision
      ADD CONSTRAINT exercise_publication_failure CHECK (price_id <> '${fujianId}')`);
    try {
      const failed = await action(fujianId, "publish");
      assert.equal(failed.status, 500);
      assert.deepEqual((await query({ region: "福建省", date: "2024-10-15" })).prices, []);
      assert.equal((await fetch(base + "/api/v1/prices/" + fujianId)).status, 404);
      const surviving = await query({ region: "湖南省", date: "2024-10-15" });
      assert.deepEqual(surviving.prices.map(price => price.price_id), [hunanId]);
      const remaining = await fetch(`${governanceBase}/candidates/${fujianId}`, { headers: { authorization } });
      assert.equal((await remaining.json()).status, "已复核");
      const { rows } = await database.owner.query(`
        SELECT (SELECT count(*)::int FROM orth_catalog.price_record WHERE origin_candidate_id = $1) AS prices,
               (SELECT count(*)::int FROM orth_catalog.publication_revision WHERE candidate_id = $1) AS revisions
      `, [fujianId]);
      assert.deepEqual(rows, [{ prices: 0, revisions: 0 }]);
    } finally {
      await database.owner.query("ALTER TABLE orth_catalog.publication_revision DROP CONSTRAINT exercise_publication_failure");
    }
    assert.equal((await action(fujianId, "publish")).status, 204);
  });

  const coverage = await fetch(base + "/api/v1/procurement/topics");
  assert.equal(coverage.status, 200);
  const { topics } = await coverage.json();
  assert.deepEqual(topics.map((topic: { category: string }) => topic.category), ["人工关节", "骨科脊柱", "骨科创伤", "运动医学"]);
  assert.deepEqual(topics[0].rounds.map(({ round_id, coverage }: { round_id: string; coverage: unknown }) => [round_id, coverage]), [
    ["GH-HD2021-1", []],
    ["GH-HD2024-1", [
      { region: "湖南省", granularity: "产品系统类别", price_count: 1 },
      { region: "福建省", granularity: "产品系统类别", price_count: 1 }
    ]]
  ]);
  assert.ok(topics[1].rounds.every((entry: { coverage: unknown[] }) => entry.coverage.length === 0));
  const home = await fetch(base).then(response => response.text());
  assert.doesNotMatch(home, /href="\/topics">集采专题<\/a>/);
  assert.equal((await fetch(base + "/topics")).status, 200);
  for (const alias of ["/topics/", "/TOPICS"]) {
    const redirect = await fetch(base + alias, { redirect: "manual" });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get("location"), "/topics");
  }

  assert.deepEqual((await query({ date: "2024-10-11" })).prices, []);
  const { prices: [fujian, ...rest], events: fujianEvents } = await query({ date: "2024-10-12" });
  assert.ok(fujian);
  assert.deepEqual(rest, []);
  assert.equal(fujian.price_id, fujianId);
  assert.equal(fujian.region, "福建省");
  assert.equal(fujian.effective_from, "2024-10-12");
  assert.equal(fujian.source.notice_url, officialFujianNotice);
  assert.equal(fujian.execution.price_disclosure, "referenced");
  const policy = fujianEvents.find(({ event_id }) => event_id === fujian.execution.event_id);
  assert.ok(policy);
  const award = fujianEvents.find(({ event_id }) => event_id === policy.evidence.referenced_award_event_id);
  assert.equal(award?.event_type, "official_award");
  assert.equal(award?.source.url, officialNationalAward);
  assert.match(policy.evidence.attachments?.[0].location ?? "", /附件 PDF 中选清单/);
  assert.equal(policy.evidence.execution_date_location, "第二节中选结果及执行时间");
  assert.doesNotMatch(JSON.stringify(fujian), /attachment_url|price_cell|local_award_reference|"evidence"/);

  const { prices: [hunan], events: hunanEvents } = await query({ date: "2024-10-15", region: "湖南省" });
  assert.ok(hunan);
  assert.equal(hunan.price_id, hunanId);
  assert.equal(hunan.source.notice_url, officialHunanNotice);
  assert.equal(hunan.effective_from, "2024-10-15");
  assert.equal(hunan.execution.price_disclosure, "disclosed");
  assert.equal(hunanEvents.find(event => event.event_id === hunan.execution.event_id)?.evidence.execution_date_location, "第二节采购周期与协议采购量");

  for (const price of [fujian, hunan]) {
    assert.deepEqual([price.product_system, price.applicant, price.amount, price.unit, price.service_fee_basis,
      price.published_group], ["合金-聚乙烯类髋关节产品系统", "天津正天医疗器械有限公司", "5896.00", "元/套",
      "含伴随服务费", "A"]);
    const detail = await fetch(`${base}/api/v1/prices/${price.price_id}`);
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).source, price.source);
  }
  assert.deepEqual((await query({ date: "2024-10-15" })).prices.map(({ price_id }) => price_id).sort(),
    [fujianId, hunanId].sort());
  assert.deepEqual((await query({ region: "西藏自治区" })).prices, []);
  assert.equal(fujian.applicable_to, "2027-10-12");
  assert.equal(hunan.applicable_to, "2027-10-15");
  assert.deepEqual((await query({ date: "2027-10-12" })).prices.map(({ price_id }) => price_id), [hunanId]);
  assert.deepEqual((await query({ date: "2027-10-15" })).prices, []);

  const page = await fetch(`${base}/procurement?${new URLSearchParams({ ...round, region: "福建省", date: "2024-10-12" })}`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /5896\.00 元\/套/);
  assert.doesNotMatch(html, /PDF第1页序号1/);
  assert.match(html, /P020240918628974592265\.pdf"/);
  assert.doesNotMatch(html, /#page=1#/);
  assert.match(html, /show14438\.html/);
  assert.doesNotMatch(html, /湖南省医疗保障局/);
  const executionPage = new JSDOM(html).window.document;
  const regionalPrices = executionPage.querySelector<HTMLAnchorElement>(".procurement-region-detail a[href^='/catalog/quotes?']");
  assert.ok(regionalPrices);
  const scopedQuotes = new JSDOM(await fetch(base + regionalPrices.getAttribute("href")).then(response => response.text())).window.document;
  assert.ok(scopedQuotes.querySelector(`a[href*="${fujianId}"]`));
  assert.equal(scopedQuotes.querySelector(`a[href*="${hunanId}"]`), null);

  const quotePage = await fetch(`${base}/catalog/quotes?${new URLSearchParams({ q: "天津正天" })}`);
  assert.equal(quotePage.status, 200);
  const { window } = new JSDOM(await quotePage.text());
  t.after(() => window.close());
  const quoteCard = (id: string) => {
    const card = window.document.querySelector(`a[href="/prices/${id}"]`)?.closest("article");
    assert.ok(card, id);
    return card;
  };
  const fujianCard = quoteCard(fujianId);
  const hunanCard = quoteCard(hunanId);
  assert.match(fujianCard.textContent ?? "", /福建省[\s\S]*执行期\s*自 2024-10-12 执行/);
  assert.match(hunanCard.textContent ?? "", /湖南省[\s\S]*执行期\s*自 2024-10-15 执行/);
  assert.match(fujianCard.textContent ?? "", /按引用的国家正式中选价执行/);
  assert.ok(!fujianCard.querySelector(`a[href="${officialNationalAward}"]`));
  assert.ok(!fujianCard.querySelector('a[href$="P020240918628974592265.pdf#page=1"]'));
  assert.ok(hunanCard.querySelector(`a[href="${officialHunanNotice}"]`));
  assert.doesNotMatch(fujianCard.textContent ?? "", /G2/);
  assert.doesNotMatch(hunanCard.textContent ?? "", /G5/);
  assert.doesNotMatch(hunanCard.textContent ?? "", /福建省|2024-10-12/);
  assert.match(html, /计价对象<\/dt>\s*<dd>产品系统类别/);

  const fujianDetail = await fetch(`${base}/prices/${fujianId}`);
  assert.equal(fujianDetail.status, 200);
  const localDetail = new JSDOM(await fujianDetail.text(), { url: fujianDetail.url, runScripts: "outside-only" }).window;
  t.after(() => localDetail.close());
  const detailScript = localDetail.document.querySelector<HTMLScriptElement>("script[src]");
  assert.ok(detailScript);
  localDetail.fetch = (path: string) => fetch(new URL(path, base));
  await localDetail.eval(await (await fetch(detailScript.src)).text());
  assert.equal(localDetail.document.querySelector("#region")?.textContent, "福建省");
  assert.equal(localDetail.document.querySelector("#subject-kind")?.textContent, "产品系统类别");
  assert.equal(localDetail.document.querySelector("#local-award-link"), null);
  assert.equal(localDetail.document.querySelector<HTMLAnchorElement>("#notice")?.href, officialFujianNotice);
  assert.ok(localDetail.document.querySelector("#national-execution[hidden]"));
  const regionPolicy = localDetail.document.querySelector<HTMLAnchorElement>("#regional-policy:not([hidden]) a");
  assert.ok(regionPolicy);
  assert.equal(new URL(regionPolicy.href).searchParams.get("region"), "福建省");
  assert.equal(new URL(regionPolicy.href).searchParams.get("round_id"), "GH-HD2024-1");

  await t.test("正式更正仍可按所属地区的执行政策回查，保留新旧价各自的有效日期", async () => {
    const manifest = JSON.parse(await readFile("samples/fujian-joint-results.json", "utf8"));
    async function publishCorrection(target: string, amount: string, effectiveFrom: string, notice: string) {
      const updated = Buffer.from(originalHtml.toString("utf8").replace(">5896<", `>${amount}<`));
      assert.notDeepEqual(updated, originalHtml);
      const tablePath = join(dataDir, `correction-${effectiveFrom}.html`);
      const manifestPath = join(dataDir, `correction-${effectiveFrom}.json`);
      await writeFile(tablePath, updated);
      await writeFile(manifestPath, JSON.stringify({
        ...manifest, notice_url: notice, sha256: sha256(updated), effective_from: effectiveFrom,
        change: {
          operation: "official_correction", target_price_id: target, target_record_version: 1,
          reason: "隔离测试数据库中的正式更正演练"
        }
      }));
      const { price_id, candidate_id } = await importPrice(manifestPath, tablePath);
      assert.ok(candidate_id);
      assert.equal((await action(candidate_id, "review")).status, 204);
      assert.equal((await action(candidate_id, "publish")).status, 204);
      return price_id;
    }

    const correctedId = await publishCorrection(fujianId, "5900", "2025-03-01", "https://example.test/official-correction");
    const fujianQuery = { region: "福建省" };
    const [original] = (await query({ ...fujianQuery, date: "2025-02-28" })).prices;
    const [corrected] = (await query({ ...fujianQuery, date: "2025-03-01" })).prices;
    assert.deepEqual([original?.price_id, original?.applicable_to, original?.superseded_by_price_id],
      [fujianId, "2025-03-01", correctedId]);
    assert.deepEqual([corrected?.price_id, corrected?.amount, corrected?.effective_from],
      [correctedId, "5900.00", "2025-03-01"]);
    assert.equal(corrected.source.notice_url, "https://example.test/official-correction");
    assert.equal(corrected.execution.source.url, officialFujianNotice);

    for (const path of ["/catalog/quotes?q=天津正天", "/procurement?round_id=GH-HD2024-1&region=福建省&date=2025-03-01"]) {
      const response = await fetch(base + encodeURI(path));
      assert.equal(response.status, 200);
      const correctedPage = new JSDOM(await response.text());
      try {
        const card = correctedPage.window.document.querySelector(`a[href="/prices/${correctedId}"]`)?.closest("article");
        assert.ok(card);
        assert.match(card.textContent ?? "", /沿用地方执行政策，金额以本条原件为准/);
        assert.doesNotMatch(card.textContent ?? "", /按引用的国家正式中选价执行/);
        assert.ok(card.querySelector('a[href="https://example.test/official-correction"]'));
      } finally {
        correctedPage.window.close();
      }
    }

    const backdatedId = await publishCorrection(correctedId, "5920", "2025-02-01", officialFujianNotice);
    const backdatedPage = await fetch(`${base}/procurement?${new URLSearchParams({
      ...round, region: "福建省", date: "2025-02-01"
    })}`);
    assert.equal(backdatedPage.status, 200);
    const backdatedDocument = new JSDOM(await backdatedPage.text()).window;
    try {
      const card = backdatedDocument.document.querySelector(`a[href="/prices/${backdatedId}"]`)?.closest("article");
      assert.ok(card);
      assert.match(card.textContent ?? "", /沿用地方执行政策，金额以本条原件为准/);
      assert.doesNotMatch(card.textContent ?? "", /按引用的国家正式中选价执行/);
    } finally {
      backdatedDocument.close();
    }
    const { prices: [preceding] } = await query({ ...fujianQuery, date: "2025-01-31" });
    assert.equal(preceding.price_id, fujianId);
    assert.equal(preceding.applicable_to, "2025-02-01");
    assert.equal(preceding.superseded_by_price_id, correctedId);
    for (const date of ["2025-02-01", "2025-03-01"]) {
      const { prices } = await query({ ...fujianQuery, date });
      assert.deepEqual(prices.map((price) => [price.price_id, price.amount]), [[backdatedId, "5920.00"]]);
    }
  });

  await t.test("追溯生效的已发布价格按执行窗口查，政策节点仍按公开日期查", async () => {
    const region = "隔离测试地区";
    const noticeUrl = "https://example.test/retroactive-execution";
    const manifest = JSON.parse(await readFile("samples/hunan-joint-results.json", "utf8"));
    await database.owner.query(`
      INSERT INTO orth_catalog.procurement_event
        (event_id, round_id, region, event_type, announced_on, effective_from, summary, price_disclosure,
         publisher, notice_title, notice_url, notice_location, evidence)
      VALUES
        ('test-award-with-attachment', 'GH-HD2024-1', NULL, 'official_award', '2024-05-24', NULL,
         '隔离测试中的正式结果', 'disclosed', '测试发布单位', '测试公告',
         'https://example.test/official-award', '测试小节', $3::jsonb),
        ('test-retroactive-execution', 'GH-HD2024-1', $1, 'local_execution', '2024-10-20', '2024-10-01',
         '隔离测试中的追溯执行', 'referenced', '测试发布单位', '测试公告', $2,
         '测试小节', '{"referenced_award_event_id":"test-award-with-attachment"}')
    `, [region, noticeUrl, {
      attachments: [{ url: manifest.attachment_url, title: manifest.attachment_title, location: "Sheet1" }]
    }]);
    const retroactiveManifest = join(dataDir, "retroactive.json");
    await writeFile(retroactiveManifest, JSON.stringify({
      ...manifest, region, notice_url: noticeUrl, effective_from: "2024-10-01"
    }));
    const { price_id } = await importPrice(retroactiveManifest, "samples/hunan-joint-results.xls");
    assert.equal((await action(price_id, "review")).status, 204);
    assert.equal((await action(price_id, "publish")).status, 204);
    assert.deepEqual((await query({ region, date: "2024-09-30" })).prices, []);
    const result = await query({ region, date: "2024-10-01" });
    assert.equal(result.events.some((event) => event.region === region), false);
    assert.deepEqual(result.prices.map((price) => price.price_id), [price_id]);
    assert.equal(result.prices[0].execution.announced_on, "2024-10-20");
  });
});

test("首轮按具体系统编码发布，并能在该轮查到独立的金额原表", async (t) => {
  const database = await testDatabase(t);
  await database.migrate();
  const dataDir = await mkdtemp(join(tmpdir(), "orth-first-joint-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const [worker, governance, publisher, application] = await Promise.all([
    database.login("orth_worker"), database.login("orth_governance"),
    database.login("orth_publisher"), database.login("orth_application")
  ]);
  const app = await listen(t, createApplicationApp(application.pool));
  const gov = await listen(t, createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "test-secret" }
  })) + governanceApiPath;
  const bytes = await readFile("samples/hebei-joint-first-system.xlsx");
  const path = join(dataDir, "first-round.xlsx");
  const manifestPath = join(dataDir, "manifest.json");
  const attachment = "https://ylbzj.hebei.gov.cn/cms/upload/9274f303-3e50-4c22-be4a-c55d89c17119.xlsx";
  await writeFile(path, bytes);
  await writeFile(manifestPath, JSON.stringify({
    publisher: "河北省医用药品器械集中采购中心",
    notice_title: "人工关节、人工晶体、吻合器、药物球囊类医用耗材集中带量采购中选供应品种清单",
    notice_url: "https://ylbzj.hebei.gov.cn/content/2047",
    attachment_title: "国家组织人工关节类中选供应品种清单",
    attachment_url: attachment, attachment_format: "xlsx", sha256: sha256(bytes),
    sheet_name: "人工关节", row_number: 3, region: "河北省",
    effective_from: "2022-04-30", service_fee_basis: "含伴随服务费"
  }));
  const { stdout } = await exec(process.execPath, ["src/start-worker.ts", manifestPath, path], {
    env: { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir }
  });
  const { price_id: id } = JSON.parse(stdout);
  const visible = () => fetch(app + "/api/v1/prices/" + id);
  assert.equal((await visible()).status, 404);
  async function act(action: string) {
    return fetch(gov + "/candidates/" + id + "/" + action, {
      method: "POST", headers: { authorization, "content-type": "application/json" }, body: "{}"
    });
  }
  assert.equal((await act("publish")).status, 409);
  assert.equal((await act("review")).status, 204);
  assert.equal((await act("publish")).status, 204);
  const price = await (await visible()).json();
  assert.equal(price.round_id, "GH-HD2021-1");
  assert.equal(price.kit_version_id, "GH0101000001");
  assert.equal(price.subject_kind, "kit");
  assert.equal(price.amount, "5081.00");
  assert.equal(price.effective_from, "2022-04-30");
  const quote = await (await fetch(app + "/api/v1/catalog/quotes/" + id)).json();
  assert.equal(quote.announced_on, "2022-06-01");
  assert.equal(quote.attachment.url, attachment);
  assert.equal(quote.attachment.location, "人工关节 · G3");
  const downloaded = await fetch(gov + "/candidates/" + id + "/attachment", { headers: { authorization } });
  assert.equal(downloaded.status, 200);
  const archived = Buffer.from(await downloaded.arrayBuffer());
  assert.equal(sha256(archived), sha256(bytes));

  const timeline = await (await fetch(app + "/api/v1/procurement?round_id=GH-HD2021-1")).json() as ProcurementResponse;
  assert.deepEqual(timeline.prices.map(row => row.price_id), [id]);
  assert.equal(timeline.events.filter(event => event.event_type === "official_award").length, 1);
  assert.ok(timeline.events.some(event => event.event_type === "annual_renewal"));
  assert.equal(timeline.events.find(event => event.event_type === "official_award")?.price_disclosure, "not_disclosed");
  const searched = async (round: string) => (await fetch(app + "/api/v1/prices?" + new URLSearchParams({
    q: "GH0101000001", round_id: round
  }))).json();
  assert.deepEqual((await searched("GH-HD2021-1")).prices.map((row: { price_id: string }) => row.price_id), [id]);
  assert.deepEqual((await searched("GH-HD2024-1")).prices, []);
  const byCategory = await (await fetch(app + "/api/v1/prices?" + new URLSearchParams({
    q: "合金-聚乙烯类", round_id: "GH-HD2021-1"
  }))).json();
  assert.deepEqual(byCategory.prices.map((row: { price_id: string }) => row.price_id), [id]);

});
