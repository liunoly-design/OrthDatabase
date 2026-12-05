import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import express from "express";
import * as xlsx from "xlsx";
import type { VerifiedAnalysisAnswer } from "../contracts/verified-analysis-v1.d.ts";
import { accountTokenDigest, issueWebKey } from "../src/application/account-key.ts";
import { createApplicationApp } from "../src/application/app.ts";
import { policyAgentFromEnv } from "../src/application/policy-agent.ts";
import { stageAwardBatch } from "../src/collect-price.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { readTraumaHenanRow, traumaAwardParserVersion, traumaSources } from "../src/trauma-award.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const origin = "http://127.0.0.1";
const date = "2026-12-05";
const quoteRound = "trauma-henan-alliance-2021";
const regions = ["青海省", "河北省"];
const quoteQuestion = "比较青海和河北骨科创伤河南十二省联盟首轮 185294 的中选价，各有多少条？";
const dropQuestion = "湖北 GH-HD2024-1 有哪些可比降幅样本？";
const endpoint = "/api/v1/analysis/agent/questions";
const enabled = { procurement: true, catalog: true, price_history: true, policies: true, analysis: true };
const headerCells = ["产品编码", "一级目录", "二级目录", "三级目录", "材质", "注册证号", "注册证名称",
  "产品名称", "规格", "型号", "生产企业名称", "申报企业名称", "中选价格（元）"];
const amountCells = ["185294", "普通接骨螺钉", "皮质骨螺钉", "/", "钛合金", "国械注准20173461363", "解剖型金属接骨板系统",
  "（HA）皮质骨螺钉", "φ4.5", "AZX-YJQ", "天津妙娅生物科技有限公司", "天津妙娅生物科技有限公司", "8.81"];

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function loadWorkbook(directory: string | undefined, filename: string) {
  if (directory) return readFile(join(directory, filename));
  const workbook = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([["隔离测试"], headerCells]);
  xlsx.utils.sheet_add_aoa(sheet, [amountCells], { origin: "A1958" });
  xlsx.utils.book_append_sheet(workbook, sheet, "隔离验收工作表");
  return xlsx.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

function rowAt(sheet: xlsx.WorkSheet, number: number) {
  return { number, cells: [..."ABCDEFGHIJKLM"].map(column => String(sheet[column + number]?.v ?? "").trim()) };
}

async function stagedQuotes(t: TestContext, db: Awaited<ReturnType<typeof testDatabase>>) {
  const archive = await mkdtemp(join(tmpdir(), "orth-verified-analysis-"));
  t.after(() => rm(archive, { recursive: true, force: true }));
  const [worker, governance, publisher] = await Promise.all([
    db.login("orth_worker"), db.login("orth_governance"), db.login("orth_publisher")
  ]);
  const operator = { user: "local-test-reviewer", password: "local-test-only" };
  const governanceBase = await httpBase(t, createGovernanceApi({
    pool: governance.pool, publisherPool: publisher.pool, dataDir: archive, operator
  }));
  const previousDataDir = process.env.ORTH_DATA_DIR;
  process.env.ORTH_DATA_DIR = archive;
  process.env.ORTH_TEST_ANALYSIS_WORKER_DB = worker.url;
  t.after(() => {
    delete process.env.ORTH_TEST_ANALYSIS_WORKER_DB;
    if (previousDataDir === undefined) delete process.env.ORTH_DATA_DIR;
    else process.env.ORTH_DATA_DIR = previousDataDir;
  });
  const originals = process.env.ORTH_TEST_TRAUMA_SOURCE_DIR;
  const rows = await Promise.all(([
    ["青海省", "qinghai1.xlsx", "henan", "trauma-henan-qinghai"],
    ["河北省", "chengde.xlsx", "hebei", "trauma-henan-hebei"]
  ] as const).map(async ([region, filename, key, event]) => {
    const bytes = await loadWorkbook(originals, filename);
    const sha256 = digest(bytes);
    const source = traumaSources[key];
    if (originals) assert.equal(sha256, source.digest);
    const workbook = xlsx.read(bytes, { sheetRows: 1958 });
    const sheetName = workbook.SheetNames[0];
    const [header, row] = [2, 1958].map(number => rowAt(workbook.Sheets[sheetName], number));
    assert.deepEqual(header.cells, headerCells);
    assert.deepEqual(row.cells, amountCells);
    const candidate = readTraumaHenanRow(row, header, sheetName, source);
    if (!originals) {
      candidate.source.sha256 = sha256;
      await db.owner.query(`
        UPDATE orth_catalog.procurement_event SET evidence = jsonb_set(evidence, '{attachments}',
          (SELECT jsonb_agg(CASE WHEN item->>'sha256' = $1 THEN item || jsonb_build_object('sha256', $2::text) ELSE item END)
            FROM jsonb_array_elements(evidence->'attachments') item))
        WHERE event_id = $3`, [source.digest, sha256, event]);
    }
    await stageAwardBatch([candidate], bytes, "ORTH_TEST_ANALYSIS_WORKER_DB", traumaAwardParserVersion);
    t.diagnostic(`${region} ${candidate.effective_from} ${sheetName}!M1958 = ${candidate.amount} 元/个 · ${originals ? "官方原件" : "验收样表"} SHA-256 ${sha256}`);
    return { region, candidate, bytes, sha256 };
  }));
  const publish = async () => {
    const authorization = "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64");
    for (const { candidate } of rows) {
      for (const action of ["review", "publish"]) {
        const response = await fetch(governanceBase + "/api/governance/v1/candidates/" + candidate.price_id + "/" + action, {
          method: "POST", headers: { authorization, "Content-Type": "application/json" }, body: "{}"
        });
        assert.equal(response.status, 204, await response.text());
      }
    }
  };
  return { rows, publish };
}

test("AI-02 从正式发布源复算两省金额、条数及湖北降幅", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool } = await db.login("orth_application");
  const staged = await stagedQuotes(t, db);
  const config = express();
  const agentBase = await httpBase(t, config);
  const agent = policyAgentFromEnv({
    ORTH_POLICY_AGENT_URL: agentBase, ORTH_POLICY_AGENT_TOKEN: "local-test-only", ORTH_POLICY_AGENT_TIMEOUT_MS: "350"
  });
  let calls = 0;
  let duringAgent: (() => Promise<unknown>) | undefined;
  let failure: "timeout" | "unavailable" | "invalid" | undefined;
  let override: object | undefined;
  config.post("/", express.json(), async (req, res) => {
    calls++;
    assert.ok(req.get("authorization") === "Bearer local-test-only");
    assert.equal(req.get("cookie"), undefined);
    assert.deepEqual(Object.keys(req.body).sort(), ["context", "contract_version", "previous_questions", "question", "task"]);
    assert.equal(req.body.task, "interpret_verified_data_question");
    assert.equal(req.body.context.today, date);
    assert.doesNotMatch(JSON.stringify(req.body.context), /8\.81|7199|sha256|https?:/);
    if (duringAgent) await duringAgent();
    if (failure === "timeout") { res.type("json").write('{"intent":'); return; }
    if (failure === "unavailable") { res.sendStatus(503); return; }
    if (failure === "invalid") { res.json({ intent: { operation: "wrong" }, message: "伪造答案" }); return; }

    const question: string = req.body.question;
    const operation = req.body.context.operation;
    const scopedRegions = question.includes("浙江") ? ["青海省", "浙江省"] :
      question.includes("湖北") ? ["湖北省"] : question.includes("仅青海") ? ["青海省"] : regions;
    const parsed = {
      operation, regions: scopedRegions, date: question.match(/20\d{2}-\d{2}-\d{2}/)?.[0] ?? null,
      round_id: operation === "reduction" ? "GH-HD2024-1" : quoteRound,
      subject_code: operation === "reduction" ? question.match(/GH\d{10}/)?.[0] ?? null : "185294"
    };
    res.json({ intent: { ...parsed, ...override }, amount: "9876", citations: [{ url: "https://example.test/fabricated" }] });
  });
  const app = await httpBase(t, createApplicationApp(pool, { origin, policyAgent: agent, catalogNow: () => new Date(date) }));
  const key = issueWebKey();
  const { rows: [account] } = await db.owner.query("INSERT INTO orth_app.account(display_name) VALUES ('分析验收') RETURNING account_id");
  await db.owner.query("INSERT INTO orth_app.web_key(account_id,key_digest) VALUES ($1,$2)", [account.account_id, accountTokenDigest(key)]);
  const login = await fetch(app + "/api/v1/account/session", {
    method: "POST", headers: { origin, "Content-Type": "application/json" }, body: JSON.stringify({ key })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0];
  const get = (path: string) => fetch(app + path, { headers: { cookie }, redirect: "manual" });
  const ask = (question: string, previous_questions: string[] = [], session = cookie) => fetch(app + endpoint, {
    method: "POST", headers: { cookie: session, "Content-Type": "application/json" },
    body: JSON.stringify({ question, previous_questions })
  });
  async function result(question: string, status = 200, history: string[] = []): Promise<VerifiedAnalysisAnswer> {
    const response = await ask(question, history);
    const body = await response.text();
    assert.equal(response.status, status, body);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.doesNotMatch(body, /9876|example\.test\/fabricated|伪造答案/);
    return JSON.parse(body);
  }

  assert.equal((await ask(quoteQuestion, [], "")).status, 401);
  assert.equal(calls, 0);
  assert.equal((await result(quoteQuestion)).status, "insufficient");
  await staged.publish();

  const compare = await result(quoteQuestion);
  assert.equal(compare.status, "answered", compare.message);
  assert.match(compare.message, /两省已发布的同口径中选价相同/);
  assert.deepEqual(compare.citations, []);
  const quotes = compare.analysis;
  assert.ok(quotes?.operation === "compare_and_count");
  assert.equal(quotes.comparison?.difference, "0.00");
  assert.equal(quotes.round_id, quoteRound);
  assert.equal(quotes.date, null);
  const allQuotes = quotes.regions.flatMap(({ count, quotes }) => {
    assert.equal(count, 1);
    return quotes;
  });
  for (const { region, candidate, sha256 } of staged.rows) {
    const quote = allQuotes.find(quote => quote.region === region)!;
    assert.equal(quote.effective_from, candidate.effective_from);
    assert.equal(quote.amount, "8.81");
    assert.equal(quote.unit, "元/个");
    assert.match(quote.service_fee_basis, /含伴随服务费/);
    assert.deepEqual(quote.source, {
      url: candidate.source.attachment_url, location: candidate.source.sheet_name + " · M1958", title: candidate.source.attachment_title
    });
    const citation = await get(quote.path);
    assert.equal(citation.status, 303);
    const detail = await (await get("/api/v1" + citation.headers.get("location"))).json();
    assert.deepEqual([detail.amount, detail.region, detail.attachment_sha256, detail.attachment.url, detail.attachment.location],
      ["8.81", region, sha256, quote.source.url, quote.source.location]);
  }
  const count = await result("那条数呢？", 200, [quoteQuestion]);
  assert.equal(count.analysis?.operation, "count_prices");
  assert.ok(count.analysis.operation === "count_prices" && count.analysis.regions.every(({ count }) => count === 1));

  const pullDrop = await result(dropQuestion);
  assert.equal(pullDrop.status, "answered", pullDrop.message);
  assert.equal(pullDrop.analysis?.operation, "reduction");
  const [hubei] = pullDrop.analysis.results;
  assert.deepEqual([hubei.region, hubei.date, hubei.groups[0].sample_count], ["湖北省", date, 11]);
  assert.deepEqual(hubei.groups[0].statistics, { min_pct: "-82.5328", median_pct: "-29.2857", max_pct: "24.5173" });
  const single = await result("湖北 GH-HD2024-1 的 GH0201000338 可比降幅是多少？");
  assert.equal(single.analysis?.operation, "reduction");
  const [pair] = single.analysis.results[0].groups[0].pairs;
  assert.deepEqual([pair.baseline.amount, pair.award.amount, pair.reduction_pct], ["7199", "5434", "24.5173"]);
  assert.match(pair.baseline.source.location, /J26205:J26208/);
  assert.match(pair.award.source.location, /J1804:J1807/);
  assert.equal((await get(hubei.path)).status, 200);
  assert.match((await result("截至 2024-12-23 湖北 GH-HD2024-1 可比降幅是多少？")).message, /缺少正式中选价/);
  override = { baseline_round_id: "GH-HD2021-1" };
  const fromBaseline = await result("湖北 GH-HD2024-1 较 GH-HD2021-1 的可比降幅是多少？");
  assert.equal(fromBaseline.analysis?.operation, "reduction");
  assert.equal(fromBaseline.analysis.results[0].groups[0].baseline_round_id, "GH-HD2021-1");
  override = undefined;

  const active = await result("仅青海 2022-05-01 " + quoteRound + " 185294 有多少条中选价？");
  assert.equal(active.status, "answered", active.message);
  assert.equal(active.analysis?.operation, "count_prices");
  assert.equal(active.analysis.regions[0].quotes[0].effective_to_exclusive, "2023-04-01");
  assert.match((await result("仅青海 2024-05-01 " + quoteRound + " 185294 有多少条中选价？")).message, /查询日适用/);
  assert.match((await result(quoteQuestion.replace("河北", "浙江"))).message, /浙江省.*缺少/);
  assert.match((await result(quoteQuestion.replace("的中选价", "不含伴随服务费的中选价"))).message, /口径不一致/);
  assert.match((await result(quoteQuestion.replace("的中选价", "的挂网价"))).message, /口径不一致/);

  const setAccess = (permissions: typeof enabled) =>
    db.owner.query("UPDATE orth_app.web_access_group SET permissions = $1 WHERE is_default", [permissions]);
  const beforeDenial = calls;
  for (const permission of ["analysis", "catalog", "price_history"] as const) {
    await setAccess({ ...enabled, [permission]: false });
    const denied = await ask(quoteQuestion);
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: "feature_forbidden" });
  }
  await setAccess({ ...enabled, procurement: false });
  assert.equal((await ask(dropQuestion)).status, 403);
  assert.equal(calls, beforeDenial);
  await setAccess({ ...enabled, policies: false });
  assert.equal((await result(quoteQuestion)).status, "answered");
  assert.equal((await ask("福建人工关节何时执行？")).status, 403);
  await setAccess(enabled);
  duringAgent = () => setAccess({ ...enabled, price_history: false });
  assert.equal((await ask(quoteQuestion)).status, 403);
  assert.equal((await get(allQuotes[0].path)).status, 403);
  duringAgent = undefined;
  await setAccess(enabled);

  for (const [mode, status, expected] of [["timeout", 504, "agent_timeout"], ["unavailable", 503, "agent_unavailable"],
    ["invalid", 502, "agent_error"]] as const) {
    failure = mode;
    assert.equal((await result(quoteQuestion, status)).status, expected);
    assert.equal((await get("/catalog/search")).status, 200);
    assert.equal((await get("/policies")).status, 200);
  }
  failure = undefined;
  override = { regions: ["青海省", "浙江省"] };
  assert.match((await result(quoteQuestion)).message, /明确指定要核对的省份/);
  override = { subject_code: null };
  assert.equal((await result("湖北 GH-HD2024-1 的 GH0201000338 可比降幅是多少？")).status, "insufficient");
  override = undefined;

  const browserOutput = process.env.ORTH_ANALYSIS_BROWSER_EVIDENCE_DIR;
  if (browserOutput) await t.test("浏览器从价格答复核对两份原件和降幅下钻", async child => {
    await mkdir(browserOutput, { recursive: true });
    await writeFile(join(browserOutput, "published-pairs.json"), JSON.stringify(hubei, null, 2) + "\n");
    const { chromium } = await import(process.env.ORTH_PLAYWRIGHT_MODULE ?? "playwright");
    const browser = await chromium.launch({ executablePath: process.env.ORTH_PLAYWRIGHT_CHROMIUM });
    child.after(() => browser.close());
    child.diagnostic("Chromium " + browser.version());
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, acceptDownloads: true });
      const pageErrors: string[] = [];
      page.on("pageerror", (error: Error) => pageErrors.push(error.message));
      await page.context().route((url: URL) => staged.rows.some(row => url.href === row.candidate.source.attachment_url), async (route: {
        request: () => { url: () => string };
        fulfill: (options: { body: Buffer; contentType: string; headers: Record<string, string> }) => Promise<void>;
      }) => {
        const row = staged.rows.find(row => route.request().url() === row.candidate.source.attachment_url)!;
        await route.fulfill({ body: row.bytes, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          headers: { "Content-Disposition": "attachment; filename=official.xlsx" } });
      });
      assert.equal((await page.request.post(app + "/api/v1/account/session", { headers: { origin }, data: { key } })).status(), 200);
      await page.goto(app + "/analysis");
      await page.getByRole("button", { name: quoteQuestion, exact: true }).click();
      await page.getByText("两省已发布的同口径中选价相同。", { exact: true }).waitFor();
      assert.equal(await page.getByText("8.81 元/个", { exact: true }).count(), 2);
      await page.getByText("青海省 · 1 条", { exact: true }).waitFor();
      await page.getByText("河北省 · 1 条", { exact: true }).waitFor();
      await page.screenshot({ path: join(browserOutput, `prices-${width}.png`) });
      for (const row of staged.rows) {
        const cite = page.getByRole("link", { name: new RegExp("^查看" + row.region + "价格原件") });
        const [detail] = await Promise.all([page.waitForEvent("popup"), cite.click()]);
        await detail.getByRole("heading", { name: "价格出处" }).waitFor();
        const link = detail.getByRole("link", { name: /M1958/ });
        assert.equal(await link.getAttribute("href"), row.candidate.source.attachment_url);
        if (width === 1280) {
          const downloaded = detail.waitForEvent("download");
          await link.evaluate((anchor: HTMLAnchorElement) => { anchor.target = "_self"; });
          await link.click();
          assert.equal(digest(await readFile(await (await downloaded).path())), row.sha256);
          child.diagnostic(`${row.region}浏览器经价格详情回查 M1958，重放归档原件 SHA-256 ${row.sha256}`);
        }
        await detail.close();
      }
      const input = page.getByRole("textbox", { name: "输入问题", exact: true });
      await input.fill(dropQuestion);
      await input.press("Enter");
      await page.getByText("中位数 -29.2857% · 范围 -82.5328% 至 24.5173%", { exact: true }).waitFor();
      await page.screenshot({ path: join(browserOutput, `reduction-summary-${width}.png`) });
      await page.getByText("查看 11 对原价", { exact: true }).click();
      const baseline = page.getByRole("link", { name: /基准价原件.*J26205:J26208/ });
      const award = page.getByRole("link", { name: /中选价原件.*J1804:J1807/ });
      assert.equal(await baseline.getAttribute("href"), pair.baseline.source.url);
      assert.equal(await award.getAttribute("href"), pair.award.source.url);
      await award.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(browserOutput, `reduction-${width}.png`) });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      if (width === 1280) {
        failure = "unavailable";
        await input.fill(quoteQuestion);
        await input.press("Enter");
        await page.getByRole("alert").getByText(/AI 分析服务暂不可用/).waitFor();
        await page.screenshot({ path: join(browserOutput, "unavailable.png") });
        failure = undefined;

        duringAgent = () => setAccess({ ...enabled, price_history: false });
        await page.getByRole("button", { name: "重试", exact: true }).click();
        await page.getByText("当前账号缺少回答本问题所需的访问权限。", { exact: true }).waitFor();
        assert.equal(await page.getByText("8.81 元/个", { exact: true }).count(), 0);
        duringAgent = undefined;
        await setAccess(enabled);
      }
      assert.deepEqual(pageErrors, []);
      await page.close();
    }
  });

  const hebei = staged.rows[1].candidate.price_id;
  const mirror = "aj_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  await db.owner.query(`
    WITH duplicate AS (
      INSERT INTO orth_governance.import_candidate
        (price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, original_rows)
      SELECT $2, amount, product_system, applicant, region, effective_from, service_fee_basis,
        source || '{"attachment_url":"https://example.test/official-reprint.xlsx"}', original_rows
      FROM orth_governance.import_candidate WHERE price_id = $1
      RETURNING *
    )
    INSERT INTO orth_catalog.price_record
      (price_id, origin_candidate_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, published_by)
    SELECT price_id, price_id, amount, product_system, applicant, region, effective_from, service_fee_basis, source, 'test'
    FROM duplicate
  `, [hebei, mirror]);
  const repeated = await result(quoteQuestion);
  assert.ok(repeated.analysis?.operation === "compare_and_count");
  assert.deepEqual(repeated.analysis.regions.map(region => region.count), [1, 1]);
  await db.owner.query("UPDATE orth_catalog.price_record SET amount = 9.80 WHERE price_id = $1", [mirror]);
  assert.match((await result(quoteQuestion)).message, /金额冲突/);
  await db.owner.query("UPDATE orth_catalog.price_record SET supersedes_price_id = $1, effective_from = NULL WHERE price_id = $2",
    [hebei, mirror]);
  const undatedCorrection = await result(quoteQuestion);
  assert.equal(undatedCorrection.status, "insufficient");
  assert.equal(undatedCorrection.analysis, undefined);
  await db.owner.query("DELETE FROM orth_catalog.price_record WHERE price_id = $1", [mirror]);

  await db.owner.query("UPDATE orth_catalog.price_record SET service_fee_basis = '伴随服务另列' WHERE price_id = $1", [hebei]);
  assert.match((await result(quoteQuestion)).message, /口径不一致/);
  await db.owner.query("UPDATE orth_catalog.price_record SET service_fee_basis = '伴随服务待核' WHERE price_id = $1", [hebei]);
  assert.match((await result(quoteQuestion)).message, /缺少.*完整计价依据/);
  await db.owner.query(`
    UPDATE orth_catalog.price_record SET service_fee_basis = $1,
      source = jsonb_set(source, '{trauma_award,specification}', '"φ4.6"')
    WHERE price_id = $2
  `, [staged.rows[1].candidate.service_fee_basis, hebei]);
  assert.match((await result(quoteQuestion)).message, /计价对象.*不同/);
  await db.owner.query("UPDATE orth_catalog.price_record SET source = $1 WHERE price_id = $2", [staged.rows[1].candidate.source, hebei]);
  await db.owner.query("UPDATE orth_catalog.price_record SET service_fee_basis = $1, amount = 9.80 WHERE price_id = $2",
    [staged.rows[1].candidate.service_fee_basis, hebei]);
  const higher = await result(quoteQuestion);
  assert.ok(higher.analysis?.operation === "compare_and_count");
  assert.deepEqual(higher.analysis.comparison, { ordered_regions: ["河北省", "青海省"], difference: "0.99" });
});
