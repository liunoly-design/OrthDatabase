import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CFB, utils, write } from "xlsx";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

const authorization = "Basic " + Buffer.from("reviewer:test-index").toString("base64");
const json = { "content-type": "application/json" };

async function start(t: TestContext, previousSchema = false) {
  const db = await testDatabase(t);
  if (previousSchema) {
    await db.owner.query(`CREATE SCHEMA orth_migrations;
      CREATE TABLE orth_migrations.applied (filename text PRIMARY KEY)`);
    const files = (await readdir("db")).filter(name => /^0(?:0[1-9]|1[0-8])-.*[.]sql$/.test(name)).sort();
    for (const name of files) {
      await db.owner.query(await readFile("db/" + name, "utf8"));
      await db.owner.query("INSERT INTO orth_migrations.applied VALUES ($1)", [name]);
    }
  } else {
    await db.migrate();
  }
  const [operator, publisher, reader] = await Promise.all([
    db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const dataDir = await mkdtemp(join(tmpdir(), "orth-index-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const governance = await httpBase(t, createGovernanceApi({
    pool: operator.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "reviewer", password: "test-index" }
  })) + governanceApiPath;
  const customer = await httpBase(t, createApplicationApp(reader.pool));
  const operations = await httpBase(t, createOperationsWeb(new URL(governance + "/"), new URL(customer)));
  const ops = (path: string, body?: object) => fetch(operations + path, {
    headers: { authorization, ...json },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {})
  });
  const ask = (question: string, previous_questions: string[] = []) => fetch(customer + "/api/v1/analysis/questions", {
    method: "POST", headers: json, body: JSON.stringify({ question, previous_questions })
  });
  return { customer, operations, ops, ask, reader, db };
}

function file(name: string, text: string) {
  return { name, content: Buffer.from(text).toString("base64") };
}

async function register(ops: Awaited<ReturnType<typeof start>>["ops"], record: object, original: ReturnType<typeof file>) {
  const path = "/ops/policies/data/versions";
  const created = await ops(path, {
    title: "人工关节集采接续通知", summary: "人工关节政策", category: "人工关节", region: "国家",
    round: "GH-HD2024-1", published_date: "2024-05-24", source_url: "https://example.test/national",
    version_label: "正式公告", ...record, original
  });
  assert.equal(created.status, 201, await created.clone().text());
  const draft = await created.json();
  const converted = await ops(path + "/" + draft.id + "/convert", {});
  assert.equal(converted.status, 200);
  const ready = await converted.json();
  assert.equal(ready.state, "ready");
  const approve = async () => {
    const response = await ops(path + "/" + draft.id + "/publish", {
      confirmed: true, attempt: ready.attempt, note: "核对原文及范围"
    });
    assert.equal(response.status, 200, await response.clone().text());
  };
  return { ...ready, approve };
}

test("访客从 AI 分析读取已批准的国家指导并沿引用打开确切版本段落", async t => {
  const { customer, ops, ask } = await start(t);
  const text = "请联盟各地区于2024年6月执行，具体执行日期由联盟各地区确定。";
  const policy = await register(ops, { guidance_month: "2024-06" },
    file("国家公告.md", "## 指导执行时间\n\n" + text));
  await policy.approve();
  assert.equal((await fetch(customer + "/analysis")).status, 200);
  const response = await ask("国家人工关节接续采购何时执行？");
  assert.equal(response.status, 200, await response.clone().text());
  const answer = await response.json();
  assert.equal(answer.mode, "local_extractive");
  assert.equal(answer.status, "answered");
  const citation = answer.citations[0];
  assert.equal(citation.version_id, policy.id);
  assert.equal(citation.path, "/policies/" + policy.policy_id + "/versions/" + policy.id + "#p-2");
  assert.equal(citation.excerpt, text);
  assert.equal((await fetch(customer + citation.path)).status, 200);
  const body = await (await fetch(customer + "/api/v1" + citation.path)).json();
  assert.equal(body.paragraphs.find((paragraph: { id: string }) => paragraph.id === "p-2").text, text);
});

test("运营授权处理内部文件，失败可更正重跑，原件和各次状态均可回查", async t => {
  const { customer, operations, ops, ask } = await start(t);
  const base = "/ops/file-index";
  const marker = "玄武岩星环奇异校准";
  const original = file("采集留档.html", "<article id='body'><h2>调查摘要</h2><p>" + marker + "</p></article>");
  const registration = { title: "采集工作稿", version_label: "批次 A", source: "厂家原始说明",
    selector: "#absent", original, confirmed: true };
  assert.equal((await fetch(operations + base)).status, 401);
  assert.equal((await ops(base + "/data/collected", { ...registration, confirmed: false })).status, 400);
  const registered = await ops(base + "/data/collected", registration);
  assert.equal(registered.status, 201, await registered.clone().text());
  const { id, scope } = await registered.json();
  assert.equal(scope, "internal");
  const path = base + "/data/collected/" + id;
  const failed = await (await ops(path + "/run", { expected_run: null })).json();
  assert.equal(failed.state, "failed");
  assert.match(failed.run.error, /唯一定位正文/);
  const rebuilt = await ops(path + "/run", { selector: "#body", expected_run: failed.run.id });
  assert.equal(rebuilt.status, 200, await rebuilt.clone().text());
  const ready = await rebuilt.json();
  assert.equal(ready.state, "indexed");
  assert.equal(ready.run.converter, "policy-html-v1");
  assert.equal(ready.run.segments[1].body, marker);
  assert.equal(ready.run.segments[1].section_title, "调查摘要");
  assert.match(ready.run.segments[1].source_position, /HTML 第 1 行第 \d+ 列/);
  assert.equal((await (await ops(path + "?run=" + failed.run.id)).json()).run.error, failed.run.error);
  assert.equal((await ops(path + "/run", { expected_run: failed.run.id })).status, 409);
  assert.equal((await (await ops(path + "/original")).arrayBuffer()).byteLength, Buffer.from(original.content, "base64").length);
  assert.equal((await fetch(operations + path + "/original")).status, 401);
  assert.equal((await fetch(customer + "/api/v1/analysis/files/" + id)).status, 404);
  const answer = await (await ask(marker)).json();
  assert.equal(answer.status, "no_matches");
  assert.deepEqual(answer.citations, []);
});

test("追问继承轮次并切换地区，逐条引用执行时间及两地机构范围", async t => {
  const { ops, ask, customer } = await start(t);
  const national = await register(ops, { guidance_month: "2024-06" },
    file("国家.md", "## 指导执行时间\n请联盟各地区于2024年6月执行，具体执行日期由联盟各地区确定。"));
  const fujian = await register(ops, { region: "福建省", source_url: "https://example.test/fujian",
    published_date: "2024-09-18", listing_date: "2024-10-10", execution_date: "2024-10-12" },
  file("福建.md", "## 二、中选结果及执行时间\n中选结果于2024年10月10日在招采子系统挂网，10月12日起正式执行。\n" +
    "## 三、执行范围\n相关公立医疗机构（含驻闽军队医疗机构，以下简称“医疗机构”）。"));
  const hunan = await register(ops, { region: "湖南省", source_url: "https://example.test/hunan",
    published_date: "2024-09-19", execution_date: "2024-10-15" },
  file("湖南.md", "## 一、采购主体\n具备开展相关临床治疗资质的公立医疗机构（含军队医疗机构）以及参与报量的各类医疗机构均应按要求采购，鼓励其他医保协议医疗机构采购。\n" +
    "## 三、执行时间\n自2024年10月15日起执行人工关节接续中选结果。"));
  const other = await register(ops, { region: "福建省", title: "运动医学耗材集采执行通知", category: "运动医学",
    source_url: "https://example.test/sports", round: "SPORTS-2024-1", published_date: "2024-10-01" },
  file("其他.md", "## 执行时间\n自2024年10月17日起执行运动医学耗材采购结果。"));
  await Promise.all([national.approve(), hunan.approve(), fujian.approve(), other.approve()]);
  const question = "国家对人工关节接续采购的指导执行时间？";
  const initial = await (await ask(question)).json();
  assert.deepEqual(initial.citations.map((citation: { version_id: string }) => citation.version_id), [national.id]);
  const followup = await (await ask("那湖南、福建的执行时间和适用机构呢？", [question])).json();
  assert.equal(followup.status, "answered");
  assert.equal(followup.citations.length, 4);
  for (const [{ id }, text, aspect] of [
    [fujian, /2024年10月10日.*挂网，10月12日起正式执行/, "time"],
    [fujian, /相关公立医疗机构.*驻闽军队/, "institutions"],
    [hunan, /2024年10月15日起执行/, "time"],
    [hunan, /资质.*军队.*报量.*均应.*鼓励其他医保协议医疗机构/, "institutions"]
  ] as const) {
    const found = followup.citations.find((citation: { version_id: string; aspect: string }) =>
      citation.version_id === id && citation.aspect === aspect);
    assert.ok(found, JSON.stringify(followup));
    assert.match(found.excerpt, text);
    const detail = await (await fetch(customer + "/api/v1" + found.path)).json();
    assert.ok(detail.paragraphs.some((paragraph: { id: string; text: string }) =>
      paragraph.id === found.paragraph_id && paragraph.text.includes(found.excerpt)));
  }
  const facilities = await (await ask("哪些机构适用？", [question, "湖南、福建何时执行？"])).json();
  assert.deepEqual(new Set(facilities.citations.map((citation: { version_id: string }) => citation.version_id)), new Set([hunan.id, fujian.id]));
  for (const question of ["GB-6 单件价是多少？", "某医院实际成交了吗？"]) {
    const reply = await (await ask(question, ["湖南、福建何时执行？"])).json();
    assert.equal(reply.status, "insufficient");
    assert.deepEqual(reply.citations, []);
    assert.doesNotMatch(reply.message, /5896|5,896/);
  }
  const unrelated = await (await ask("火星水晶宫储备计划什么时候执行？")).json();
  assert.equal(unrelated.status, "no_matches");
  assert.deepEqual(unrelated.citations, []);
});

test("索引和访客目录只用明确公开版本，更正版成为检索依据，旧引用仍可打开", async t => {
  const { ops, ask, customer, reader } = await start(t);
  const marker = "碧玉远志鹤望兰";
  const original = await register(ops, { region: "湖南省", execution_date: "2024-10-15" },
    file("版本一.md", "## 执行时间\n自2024年10月15日起执行人工关节接续中选结果。" + marker + "。"));
  await original.approve();
  const correction = await register(ops, { region: "湖南省", policy_id: original.policy_id, version_label: "更正版本",
    published_date: "2024-09-22", execution_date: "2024-10-16",
    attachments: [{ ...file("内部附件.txt", "内部附件专有词海桐大熊"), public: false }] },
  file("版本二.md", "## 执行时间\n自2024年10月16日起执行人工关节接续中选结果。<img src=x onerror=alert(1)>"));
  const candidate = await register(ops, { region: "湖南省", policy_id: original.policy_id, version_label: "待审版本",
    published_date: "2024-09-23", execution_date: "2024-10-17" },
  file("版本三.md", "## 执行时间\n自2024年10月17日起执行人工关节接续中选结果。卡其蝴蝶马兰"));
  const root = "/api/v1/analysis/files";
  const index = (version: { policy_id: string; id: string }) => root + "/" + version.policy_id + "/versions/" + version.id;
  assert.equal((await fetch(customer + index(candidate))).status, 404);
  assert.equal((await ops("/ops/file-index/data/policy/" + candidate.id + "/run", {})).status, 409);
  const before = await (await ask("湖南何时执行？")).json();
  assert.equal(before.citations[0].version_id, original.id);
  await correction.approve();
  const after = await (await ask("湖南何时执行？")).json();
  assert.equal(after.citations[0].version_id, correction.id);
  assert.match(after.citations[0].excerpt, /10月16日/);
  const files = await (await fetch(customer + root)).json();
  assert.deepEqual(files.items.map((entry: { id: string }) => entry.id), [correction.id]);
  const history = await (await fetch(customer + index(original))).json();
  assert.equal(history.current_version, false);
  assert.ok(history.segments.some((segment: { body: string }) => segment.body.includes(marker)));
  assert.equal((await fetch(customer + before.citations[0].path)).status, 200);
  assert.equal((await fetch(customer + root + "/" + correction.id + "/versions/" + original.id)).status, 404);
  for (const token of [marker, "卡其蝴蝶马兰", "海桐大熊"]) {
    assert.deepEqual((await (await ask(token)).json()).citations, []);
  }
  const path = "/ops/file-index/data/policy/" + correction.id;
  const detail = await (await ops(path)).json();
  assert.equal(detail.scope, "public");
  assert.equal(detail.conversion_attempt, 1);
  assert.match(detail.run.segments[1].source_position, /文本第 2 行/);
  const reindexed = await (await ops(path + "/run", {})).json();
  assert.notEqual(reindexed.run.id, detail.run.id);
  assert.equal((await (await ops(path + "?run=" + detail.run.id)).json()).run.id, detail.run.id);
  const updated = await (await fetch(customer + index(correction))).json();
  assert.equal(updated.run_id, reindexed.run.id);
  await assert.rejects(reader.pool.query("SELECT original_content FROM orth_governance.collected_index_file"), { code: "42501" });
  await assert.rejects(reader.pool.query("SELECT source_position FROM orth_governance.policy_index_segment"), { code: "42501" });
});

test("已批准的旧库政策回填索引，旧链接保留，后台失败留档且避免降级到错版本", async t => {
  const { ops, ask, customer, db } = await start(t, true);
  const original = await register(ops, { region: "湖南省", execution_date: "2024-10-15" },
    file("旧库原件.md", "## 执行时间\n自2024年10月15日起执行人工关节接续中选结果。"));
  await original.approve();
  await db.migrate();
  const first = await (await ask("湖南何时执行？")).json();
  assert.equal(first.citations[0].version_id, original.id);
  const oldPath = "/ops/file-index/data/policy/" + original.id;
  const backfilled = await (await ops(oldPath)).json();
  assert.equal(backfilled.state, "indexed");
  assert.equal(backfilled.run.processed_by, "migration-019");

  // Make the index store unavailable to writes while leaving approval and policy reads available.
  await db.owner.query(`
    CREATE FUNCTION orth_governance.test_unavailable_index() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test storage failure' USING ERRCODE = 'P0001'; END $$;
    CREATE TRIGGER test_unavailable_index BEFORE INSERT ON orth_governance.policy_index_segment
      FOR EACH ROW EXECUTE FUNCTION orth_governance.test_unavailable_index()
  `);
  const failedRepair = await (await ops(oldPath + "/run", {})).json();
  assert.equal(failedRepair.state, "failed");
  assert.match(failedRepair.run.error, /索引构建失败/);
  assert.equal(failedRepair.active_run, backfilled.run.id);
  assert.equal((await (await ask("湖南何时执行？")).json()).citations[0].version_id, original.id);

  const correction = await register(ops, { region: "湖南省", policy_id: original.policy_id, version_label: "更正",
    published_date: "2024-09-22", execution_date: "2024-10-16" },
  file("更正.md", "## 执行时间\n自2024年10月16日起执行人工关节接续中选结果。"));
  await correction.approve();
  assert.equal((await (await ask("湖南何时执行？")).json()).status, "no_matches");
  assert.equal((await fetch(customer + first.citations[0].path)).status, 200);
  assert.equal((await (await fetch(customer + "/api/v1/policies/" + original.policy_id)).json()).id, correction.id);

  await db.owner.query("DROP TRIGGER test_unavailable_index ON orth_governance.policy_index_segment");
  const repaired = await (await ops("/ops/file-index/data/policy/" + correction.id + "/run", {})).json();
  assert.equal(repaired.state, "indexed");
  assert.ok(repaired.runs.find((run: { error: string | null }) => run.error));
  assert.equal((await (await ask("湖南何时执行？")).json()).citations[0].version_id, correction.id);
});

test("回复保留缺证地区，核对完整轮次、年份及更正段落中的现行日期", async t => {
  const { ops, ask } = await start(t);
  const primary = await register(ops, { region: "湖南省", execution_date: "2024-10-15" },
    file("更正公告.md", "## 执行时间\n原通知自2024年9月1日起实施。本次更正为自2024年10月15日起执行人工关节接续中选结果。"));
  const another = await register(ops, { region: "湖南省", source_url: "https://example.test/round-10",
    round: "GH-HD2024-10", execution_date: "2024-10-20" },
  file("另一轮.md", "## 执行时间\n自2024年10月20日起执行人工关节接续中选结果。"));
  await Promise.all([primary.approve(), another.approve()]);
  const exact = await (await ask("湖南 GH-HD2024-1 哪天执行？")).json();
  assert.equal(exact.status, "answered");
  assert.deepEqual(exact.citations.map((citation: { version_id: string }) => citation.version_id), [primary.id]);
  assert.match(exact.citations[0].excerpt, /本次更正为自2024年10月15日起执行/);
  assert.doesNotMatch(exact.citations[0].excerpt, /9月1日/);
  const partial = await (await ask("湖南和北京 GH-HD2024-1 何时执行？")).json();
  assert.equal(partial.status, "insufficient");
  assert.match(partial.message, /北京/);
  assert.equal(partial.citations.length, 1);
  assert.equal((await (await ask("湖南2025年什么时候执行？")).json()).status, "no_matches");
  assert.equal((await (await ask("湖南的执行日期是否为2024年10月16日？")).json()).status, "no_matches");
  const qualified = await (await ask("湖南的执行日期是否为2024年10月15日？")).json();
  assert.equal(qualified.status, "answered");
  assert.equal(qualified.citations[0].version_id, primary.id);
  const aspects = await (await ask("何时执行、适用哪些机构？")).json();
  assert.equal(aspects.status, "insufficient");
  assert.ok(aspects.citations.length);
});

test("采集原件按指纹关联到确切的医保批次和原始行，工作簿定位保留单元格", async t => {
  const { ops } = await start(t);
  const book = utils.book_new();
  const headers = ["国家医保编码 (27位)", "单件产品名称", "二级分类", "型号", "规格", "药监UDI码"];
  const values = ["C03440210701011018840000653", "人工髋关节股骨柄", "44-髋关节", "GB-6", "125mm", "06921814258644"];
  utils.book_append_sheet(book, utils.aoa_to_sheet([headers, values]), "规格型号表");
  const content = (write(book, { type: "buffer", bookType: "xlsx" }) as Buffer).toString("base64");
  const preview = await ops("/ops/nhsa/data/preflight", {
    kind: "history", version: "20241115", title: "湖北历史供应清单", publisher: "湖北",
    noticeUrl: "https://example.test/notice", originalUrl: "https://example.test/file", fileName: "source.xlsx", bytes: content
  });
  assert.equal(preview.status, 200, await preview.clone().text());
  const batch = await preview.json();
  const rows = await (await ops("/ops/nhsa/data/records?kind=history&preview=" + batch.id)).json();
  const original = { name: "source.xlsx", content };
  const input = { title: batch.title, source: "医保采集批次", version_label: batch.version,
    confirmed: true, nhsa_batch_id: batch.id, nhsa_record_ordinal: Number(rows.rows[0].id.split(".")[1]) };
  const registry = "/ops/file-index/data/collected";
  assert.equal((await ops(registry, { ...input, original: file("wrong.xlsx", "同名不同字节") })).status, 409);
  assert.equal((await ops(registry, { ...input, original, nhsa_record_ordinal: 999 })).status, 409);
  const response = await ops(registry, { ...input, original });
  assert.equal(response.status, 201, await response.clone().text());
  const saved = await response.json();
  assert.equal(saved.origin_path, "/ops/nhsa#view=record&kind=history&id=" + rows.rows[0].id);
  const data = await (await ops(registry + "/" + saved.id + "/run", { expected_run: null })).json();
  assert.equal(data.run.converter, "collected-xlsx-v1", JSON.stringify(data.run));
  const source = data.run.segments.find((part: { source_position: string }) => part.source_position === "规格型号表 · A2:F2");
  assert.ok(source);
  assert.match(source.body, /D2 GB-6.*F2 06921814258644/);
});

test("解包超限的工作簿保留可回访的失败记录，索引历史超过一页仍可定位", async t => {
  const { ops } = await start(t);
  const archive = CFB.utils.cfb_new();
  CFB.utils.cfb_add(archive, "xl/workbook.xml", Buffer.alloc(33 * 1024 * 1024, 32));
  const zipped = CFB.write(archive, { fileType: "zip", type: "buffer", compression: true }) as Buffer;
  const path = "/ops/file-index/data/collected";
  const uploaded = await (await ops(path, {
    title: "超限处理演练", version_label: "1", source: "验收", confirmed: true,
    original: { name: "over-budget.xlsx", content: zipped.toString("base64") }
  })).json();
  const failed = await (await ops(path + "/" + uploaded.id + "/run", { expected_run: null })).json();
  assert.equal(failed.state, "failed");
  assert.match(failed.run.error, /32 MiB/);
  const registered = await (await ops(path, {
    title: "历史演练", version_label: "1", source: "验收", confirmed: true,
    original: file("journal.txt", "可核查正文")
  })).json();
  const url = path + "/" + registered.id;
  let latest: string | null = null;
  let oldest = "";
  for (let index = 0; index < 21; index += 1) {
    const ran = await ops(url + "/run", { expected_run: latest });
    assert.equal(ran.status, 200, `attempt ${index + 1}: ${await ran.clone().text()}`);
    const version = await ran.json();
    latest = version.run.id;
    if (index === 0) oldest = latest!;
  }
  const first = await (await ops(url)).json();
  assert.equal(first.runs.length, 20);
  const older = await (await ops(url + "?runs_before=" + first.next_run_cursor)).json();
  assert.deepEqual(older.runs.map((run: { id: string }) => run.id), [oldest]);
  assert.equal((await (await ops(url + "?run=" + oldest)).json()).run.id, oldest);
});
