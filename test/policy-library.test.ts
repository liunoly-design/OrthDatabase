import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi, governanceApiPath } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { httpBase } from "./catalog-integration.ts";
import { testDatabase } from "./postgres.ts";

async function start(t: TestContext) {
  const db = await testDatabase(t);
  await db.migrate();
  const [operator, publisher, reader] = await Promise.all([
    db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const governance = await httpBase(t, createGovernanceApi({
    pool: operator.pool, publisherPool: publisher.pool, dataDir: ".orth-data",
    operator: { user: "reviewer", password: "test-policy" }
  })) + governanceApiPath;
  const customer = await httpBase(t, createApplicationApp(reader.pool));
  const operations = await httpBase(t, createOperationsWeb(new URL(governance + "/"), new URL(customer)));
  const authorization = "Basic " + Buffer.from("reviewer:test-policy").toString("base64");
  const get = (path: string) => fetch(operations + "/ops/policies" + path, { headers: { authorization } });
  const post = (path: string, body: object) => fetch(operations + "/ops/policies/data" + path, {
    method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body)
  });
  return { customer, operations, governance, get, post, reader };
}

const html = '<html><body><nav>网站导航</nav><div hidden><article id="body">PRIVATE_DUPLICATE</article></div><div style="display: none;"><article id="body"><h2>二、采购周期</h2>' +
  '<p>自2024年10月15日起执行人工关节接续中选结果。</p><script>UNTRUSTED_SCRIPT</script>' +
  '<p hidden>PRIVATE_HIDDEN</p><p>&lt;script&gt;可见原样文本&lt;/script&gt;</p></article></div></body></html>';
const original = { name: "官方留档.html", content: Buffer.from(html).toString("base64") };
const draft = {
  title: "人工关节接续执行通知", summary: "人工关节接续在湖南的执行安排。", region: "湖南省", category: "人工关节",
  document_number: "湘医保函〔2024〕48号", round: "GH-HD2024-1", published_date: "2024-09-19",
  execution_date: "2024-10-15", source_url: "https://example.test/notice.html", version_label: "官方首次发布",
  selector: "#body", original
};

test("运营登记、转换并核对公开后，访客可组合检索全文和下载 Markdown", async t => {
  const { customer, operations, get, post } = await start(t);
  assert.equal((await fetch(operations + "/ops/policies")).status, 401);
  assert.equal((await get("")).status, 200);
  const created = await post("/versions", draft);
  assert.equal(created.status, 201, await created.clone().text());
  const { policy_id, id, state } = await created.json();
  assert.equal(state, "draft");
  const path = "/api/v1/policies/" + policy_id + "/versions/" + id;
  assert.equal((await fetch(customer + path)).status, 404);
  const converted = await post("/versions/" + id + "/convert", {});
  assert.equal(converted.status, 200, await converted.clone().text());
  const version = await converted.json();
  assert.equal(version.state, "ready");
  assert.equal(version.paragraphs.find((part: { heading: boolean }) => part.heading).text, "二、采购周期");
  assert.doesNotMatch(JSON.stringify(version.paragraphs), /UNTRUSTED_SCRIPT|PRIVATE_HIDDEN|PRIVATE_DUPLICATE|网站导航/);
  assert.equal((await fetch(customer + path + "/markdown")).status, 404);
  const approval = await post("/versions/" + id + "/publish", {
    attempt: version.attempt, confirmed: true, note: "复核正文、公开附件和日期"
  });
  assert.equal(approval.status, 200, await approval.clone().text());
  const params = new URLSearchParams({ q: "起执行 ghhd2024 湘医保函2024", region: "湖南省", category: "人工关节" });
  const result = await (await fetch(customer + "/api/v1/policies?" + params)).json();
  assert.deepEqual(result.items.map((item: { policy_id: string }) => item.policy_id), [policy_id]);
  params.set("region", "福建省");
  assert.deepEqual((await (await fetch(customer + "/api/v1/policies?" + params)).json()).items, []);
  const download = await fetch(customer + path + "/markdown");
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
  assert.match(await download.text(), /^# 人工关节接续执行通知\n\n## 二、采购周期/m);
  const detail = await (await fetch(customer + path)).json();
  assert.equal(detail.execution_date, "2024-10-15");
  assert.equal(detail.paragraphs[0].id, "p-1");
  assert.doesNotMatch(JSON.stringify(detail), /selector|reviewed_by|复核正文、公开附件和日期/);
});

test("转换失败可重跑，已核对版本和公开附件按政策及版本隔离", async t => {
  const { customer, operations, governance, get, post, reader } = await start(t);
  const publicBytes = Buffer.from("官方原件附件资料");
  const privateBytes = Buffer.from("内部附件信息");
  const file = (name: string, data: Buffer, approved: boolean) => ({ name, public: approved, content: data.toString("base64") });
  const first = await post("/versions", { ...draft, selector: "#missing", attachments: [
    file("附件一.xlsx", publicBytes, true), file("运营内部.pdf", privateBytes, false)
  ] });
  assert.equal(first.status, 201, await first.clone().text());
  const { id, policy_id: policy, attachments: [approved, internal] } = await first.json();
  const publicPath = "/api/v1/policies/" + policy;
  const v1 = publicPath + "/versions/" + id;
  const opsPath = "/versions/" + id;
  const originalRoute = "/policies" + opsPath + "/original";
  assert.equal((await fetch(governance + originalRoute)).status, 401);
  assert.equal((await fetch(operations + "/ops/policies/data" + opsPath + "/original")).status, 401);
  const source = await get("/data" + opsPath + "/original");
  assert.match(source.headers.get("content-type") ?? "", /^application\/octet-stream/);
  assert.match(source.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(await source.text(), html);
  const failed = await (await post(opsPath + "/convert", {})).json();
  assert.equal(failed.state, "failed");
  assert.match(failed.error, /唯一定位正文/);
  const review = (attempt: number) => ({ attempt, confirmed: true, note: "核验全文和公开附件" });
  assert.equal((await post(opsPath + "/publish", review(failed.attempt))).status, 409);
  assert.equal((await fetch(customer + v1 + "/attachments/" + approved.id)).status, 404);
  assert.equal((await fetch(customer + publicPath.replace("/api/v1", ""))).status, 404);
  assert.equal((await (await fetch(customer + "/api/v1/policies")).json()).total, 0);
  assert.deepEqual(Buffer.from(await (await get("/data" + opsPath + "/attachments/" + internal.id)).arrayBuffer()), privateBytes);
  const retried = await (await post(opsPath + "/convert", { selector: "#body" })).json();
  assert.equal(retried.state, "ready");
  assert.equal(retried.attempt, failed.attempt + 1);
  assert.match(retried.paragraphs[0].source_position, /HTML 第 1 行第 \d+ 列/);
  assert.notEqual(retried.paragraphs[0].source_position, retried.paragraphs[1].source_position);
  const regenerated = await (await post(opsPath + "/convert", {})).json();
  assert.equal((await post(opsPath + "/publish", review(retried.attempt))).status, 409);
  const decisions = await Promise.all([post(opsPath + "/publish", review(regenerated.attempt)),
    post(opsPath + "/publish", review(regenerated.attempt))]);
  assert.deepEqual(decisions.map(reply => reply.status), [200, 200]);
  assert.equal((await post(opsPath + "/convert", {})).status, 409);
  const details = await (await fetch(customer + v1)).json();
  assert.deepEqual(details.attachments, [{ id: approved.id, name: "附件一.xlsx", url: null, downloadable: true }]);
  assert.equal((await fetch(customer + v1 + "/attachments/" + internal.id)).status, 404);
  assert.equal((await fetch(customer + v1 + "/original")).status, 404);
  const download = await fetch(customer + v1 + "/attachments/" + approved.id);
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), publicBytes);
  await assert.rejects(reader.pool.query("SELECT original_content FROM orth_governance.policy_version"), { code: "42501" });

  const prepare = async (version_label: string, published_date = draft.published_date) => {
    const response = await post("/versions", {
      ...draft, policy_id: policy, version_label, published_date, source_url: "https://example.test/" + version_label
    });
    assert.equal(response.status, 201, await response.clone().text());
    const registered = await response.json();
    assert.equal(registered.policy_id, policy);
    const reply = await post("/versions/" + registered.id + "/convert", {});
    assert.equal(reply.status, 200);
    return await reply.json();
  };
  const stale = await prepare("older-correction");
  const newer = await prepare("newer-correction");
  assert.equal((await (await fetch(customer + publicPath)).json()).id, id);
  assert.equal((await post("/versions/" + newer.id + "/publish", review(newer.attempt))).status, 200);
  assert.equal((await post("/versions/" + stale.id + "/publish", review(stale.attempt))).status, 409);
  const current = await (await fetch(customer + publicPath)).json();
  assert.equal(current.policy_id, policy);
  assert.equal(current.id, newer.id);
  assert.deepEqual(current.versions.map((version: { id: string }) => version.id), [newer.id, id]);
  assert.equal((await (await fetch(customer + v1)).json()).source_url, draft.source_url);
  assert.equal((await fetch(customer + v1.replace("/api/v1", ""))).status, 200);
  assert.equal((await fetch(customer + publicPath + "/versions/" + newer.id + "/attachments/" + approved.id)).status, 404);
  assert.deepEqual(Buffer.from(await (await fetch(customer + v1 + "/attachments/" + approved.id)).arrayBuffer()), publicBytes);
  const historical = await prepare("archived-earlier-version", "2024-09-17");
  assert.equal((await post("/versions/" + historical.id + "/publish", review(historical.attempt))).status, 200);
  assert.equal((await (await fetch(customer + publicPath)).json()).id, newer.id);
  assert.equal((await fetch(customer + publicPath + "/versions/" + historical.id)).status, 200);
});

test("上传 Markdown 保留章节，嵌入 HTML 作为文字下载", async t => {
  const { customer, post } = await start(t);
  const content = Buffer.from("# 执行细则\n\n## 适用范围\n\n<svg onload=doSomething()>\n");
  const response = await post("/versions", { ...draft, title: "执行细则", selector: "",
    original: { name: "细则.md", content: content.toString("base64") } });
  assert.equal(response.status, 201, await response.clone().text());
  const { id, policy_id } = await response.json();
  const version = await (await post("/versions/" + id + "/convert", {})).json();
  assert.deepEqual(version.paragraphs.map(({ id, heading, text }: { id: string; heading: boolean; text: string }) =>
    ({ id, heading, text })), [
    { id: "p-1", heading: true, text: "适用范围" },
    { id: "p-2", heading: false, text: "<svg onload=doSomething()>" }
  ]);
  assert.equal((await post("/versions/" + id + "/publish", { confirmed: true, attempt: version.attempt, note: "试录核对" })).status, 200);
  const download = await fetch(customer + "/api/v1/policies/" + policy_id + "/versions/" + id + "/markdown");
  assert.match(await download.text(), /^# 执行细则\n\n## 适用范围\n\n\\<svg onload=doSomething\(\)\\>\n$/);
});

test("运营作废误登记，保留内部原件并以同一正式版本重新登记", async t => {
  const { customer, get, post } = await start(t);
  const initial = await post("/versions", draft);
  assert.equal(initial.status, 201);
  const { id, policy_id } = await initial.json();
  const path = "/versions/" + id;
  const ready = await (await post(path + "/convert", {})).json();
  assert.equal(ready.state, "ready");
  assert.equal((await post("/versions", draft)).status, 409);
  const withdrawn = await post(path + "/withdraw", { note: "核对发现附件范围需要更正" });
  assert.equal(withdrawn.status, 200);
  assert.equal((await withdrawn.json()).state, "withdrawn");
  assert.equal((await post(path + "/convert", {})).status, 409);
  assert.equal((await post(path + "/publish", { confirmed: true, attempt: ready.attempt, note: "旧确认" })).status, 409);
  assert.equal(await (await get("/data" + path + "/original")).text(), html);
  assert.equal((await fetch(customer + "/api/v1/policies/" + policy_id + "/versions/" + id)).status, 404);
  const registered = await post("/versions", { ...draft, policy_id, summary: "更正审核摘要" });
  assert.equal(registered.status, 201);
  const replacement = await registered.json();
  assert.notEqual(replacement.id, id);
  assert.equal(replacement.policy_id, policy_id);
  assert.equal(replacement.version_label, draft.version_label);
});

test("运营标题筛选使用稳定游标并忽略浏览时新增登记", async t => {
  const { get, post } = await start(t);
  const versions = "分页校验";
  for (let index = 1; index <= 22; index += 1) {
    const response = await post("/versions", { ...draft, version_label: versions + index });
    assert.equal(response.status, 201);
  }
  const results = async (cursor?: string) => {
    const query = new URLSearchParams({ q: versions, ...(cursor ? { before: cursor } : {}) });
    const response = await get("/data/versions?" + query);
    assert.equal(response.status, 200);
    return await response.json();
  };
  const first = await results();
  assert.equal(first.items.length, 20);
  assert.equal(first.items[0].version_label, versions + "22");
  assert.ok(first.next_cursor);
  assert.equal((await post("/versions", { ...draft, version_label: versions + "23" })).status, 201);
  const next = await results(first.next_cursor);
  assert.deepEqual(next.items.map((item: { version_label: string }) => item.version_label), [versions + "2", versions + "1"]);
  assert.equal(next.next_cursor, null);
});

test("同一接续公告可按各适用品类找到同一已发布版本", async t => {
  const { customer, post } = await start(t);
  const shared = await post("/versions", {
    ...draft, category: "骨科脊柱", region: "全国", published_date: "2026-11-10",
    round: "national-spine-lens-sports-renewal-2026", source_url: "https://hc.tjmpc.cn:10128/public/show14567.html"
  });
  assert.equal(shared.status, 201);
  const { id, policy_id } = await shared.json();
  const read = async (category: string) => {
    const response = await fetch(customer + "/api/v1/policies?" + new URLSearchParams({ category }));
    return response.json();
  };
  assert.deepEqual((await read("运动医学")).items, []);
  const converted = await post("/versions/" + id + "/convert", {});
  const { attempt } = await converted.json();
  assert.equal((await post("/versions/" + id + "/publish", {
    attempt, confirmed: true, note: "核对接续公告原件"
  })).status, 200);

  for (const category of ["骨科脊柱", "运动医学", "人工晶体"]) {
    const result = await read(category);
    assert.equal(result.total, 1);
    assert.deepEqual(result.items.map((item: { id: string; policy_id: string }) => [item.id, item.policy_id]), [[id, policy_id]]);
    assert.ok(result.items[0].applicable_categories.includes(category));
    assert.ok(result.categories.includes(category));
  }
  assert.deepEqual((await read("骨科创伤")).items, []);
});
