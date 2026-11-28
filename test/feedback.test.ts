import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { createApplicationApp } from "../src/application/app.ts";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { seedWebCatalog, sample } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const operator = { user: "issue11-operator", password: "local-verification" };
const authorization = "Basic " + Buffer.from(operator.user + ":" + operator.password).toString("base64");
const json = (body: unknown, auth = false): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(auth && { authorization }) },
  body: JSON.stringify(body)
});

async function listen(t: TestContext, app: ReturnType<typeof createApplicationApp>) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error && !("code" in error && error.code === "ERR_SERVER_NOT_RUNNING") ? reject(error) : resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, origin: "http://127.0.0.1:" + address.port };
}

async function services(t: TestContext) {
  const database = await testDatabase(t);
  await database.migrate();
  const application = await database.login("orth_application");
  const governance = await database.login("orth_governance");
  const publisher = await database.login("orth_publisher");
  const client = await listen(t, createApplicationApp(application.pool));
  const api = createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, dataDir: ".", operator });
  const governanceWeb = await listen(t, api);
  const ops = await listen(t, createOperationsWeb(new URL(governanceWeb.origin + "/api/governance/v1/"), new URL(client.origin)));
  return { database, client, governanceWeb, ops, application, governance, publisher };
}

test("匿名缺失反馈进入运营队列，并保留可重放的查询标签", async t => {
  const { client, ops } = await services(t);
  const id = randomUUID();
  const context = { page: "catalog", filters: { q: "隔离缺失耗材", kind: "system", category: "髋关节" } };
  const response = await fetch(client.origin + "/api/v1/feedback", json({
    id, kind: "missing", context, message: "希望补录这个类别"
  }));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { received: true });
  assert.equal((await fetch(ops.origin + "/ops/feedback")).status, 401);
  const list = await fetch(ops.origin + "/ops/feedback/data/items", { headers: { authorization } });
  assert.equal(list.status, 200);
  const queue = await list.json();
  assert.deepEqual(queue.items.map(({ id, status }: { id: string; status: string }) => ({ id, status })), [
    { id, status: "open" }
  ]);
  const responseDetail = await fetch(ops.origin + "/ops/feedback/data/items/" + id, { headers: { authorization } });
  const detail = await responseDetail.json();
  assert.deepEqual(detail.context, context);
  const replay = new URL(detail.customer_path, client.origin);
  assert.equal(replay.pathname, "/catalog/search");
  assert.deepEqual(Object.fromEntries(replay.searchParams), context.filters);
  const original = await fetch(client.origin + "/api/v1" + replay.pathname + replay.search);
  assert.deepEqual((await original.json()).items, []);
});

test("治理停机期间仍接收反馈，重试不重复，恢复后只向运营显示依据并记录状态", async t => {
  const { client, ops, governanceWeb, application, governance, publisher } = await services(t);
  const address = governanceWeb.server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => governanceWeb.server.close(() => resolve()));
  const post = client.origin + "/api/v1/feedback";
  const data = {
    id: randomUUID(), kind: "suggestion", context: { page: "catalog", filters: { q: "合成查询" } },
    message: "建议显示更多筛选选项", evidence: "隔离私密依据 <script>不要执行</script>"
  };
  const submit = () => fetch(post, json(data));
  const twoReceipts = await Promise.all([submit(), submit()]);
  assert.deepEqual(twoReceipts.map(response => response.status).sort(), [200, 201]);
  for (const response of twoReceipts) assert.deepEqual(await response.json(), { received: true });
  assert.equal((await fetch(post, json({ ...data, evidence: "变更" }))).status, 409);
  assert.equal((await fetch(post + "/" + data.id)).status, 404);

  governanceWeb.server.listen(address.port, "127.0.0.1");
  await once(governanceWeb.server, "listening");
  const detailUrl = ops.origin + "/ops/feedback/data/items/" + data.id;
  const headers = { authorization };
  assert.equal((await fetch(detailUrl)).status, 401);
  assert.equal((await fetch(detailUrl + "/status", json({ status: "resolved", revision: 0, note: "核对" }))).status, 401);
  const found = await fetch(detailUrl, { headers });
  assert.match(found.headers.get("cache-control") ?? "", /no-store/);
  assert.equal((await found.json()).evidence, data.evidence);
  const history = { status: "reviewing", revision: 0, note: "已登记复核" };
  assert.equal((await fetch(detailUrl + "/status", json(history, true))).status, 204);
  assert.equal((await fetch(detailUrl + "/status", json(history, true))).status, 204);
  assert.equal((await fetch(detailUrl + "/status", json({ status: "resolved", revision: 0, note: "过期操作" }, true))).status, 409);
  const decisions = await Promise.all([
    fetch(detailUrl + "/status", json({ status: "resolved", revision: 1, note: "已核对原查询" }, true)),
    fetch(detailUrl + "/status", json({ status: "resolved", revision: 1, note: "另一条处理说明" }, true))
  ]);
  assert.deepEqual(decisions.map(response => response.status).sort(), [204, 409]);
  const detail = await (await fetch(detailUrl, { headers })).json();
  assert.deepEqual(detail.history.map(({ status, operator: actor }: { status: string; operator: string }) => [status, actor]),
    [["resolved", operator.user], ["reviewing", operator.user]]);
  assert.equal(detail.revision, 2);
  assert.equal((await (await fetch(ops.origin + "/ops/feedback/data/items?status=open", { headers })).json()).items.length, 0);

  for (const [pool, statement] of [
    [application.pool, "SELECT evidence FROM orth_app.customer_feedback"],
    [application.pool, "SELECT * FROM orth_governance.customer_feedback_v1"],
    [application.pool, "SELECT * FROM orth_governance.customer_feedback_audit"],
    [governance.pool, "UPDATE orth_governance.customer_feedback_v1 SET evidence = 'edited'"],
    [governance.pool, "DELETE FROM orth_governance.customer_feedback_audit"],
    [governance.pool, `INSERT INTO orth_governance.customer_feedback_audit
      (feedback_id, revision, status, note, operator) VALUES ('${data.id}', 4, 'open', '绕过服务', 'test')`],
    [governance.pool, "SELECT * FROM orth_app.feedback_rate"],
    [publisher.pool, "SELECT evidence FROM orth_governance.customer_feedback_v1"]
  ] as const) {
    await assert.rejects(pool.query(statement), { code: "42501" });
  }
});

test("价格纠错只关联已发布价格，返回同一记录和认证原始依据", async t => {
  const { database, client, ops } = await services(t);
  await seedWebCatalog(database.owner);
  const price = sample.prices.find(item => item.subject_kind === "kit_category")!;
  const priceId = price.price_id;
  const publicUrl = client.origin + "/api/v1/catalog/quotes/" + priceId;
  const before = await (await fetch(publicUrl)).json();
  assert.equal(before.price_id, priceId);
  const payload = {
    id: randomUUID(), kind: "correction", context: { page: "catalog-price", price_id: priceId },
    message: "核对金额与原公告", evidence: "隔离样本：原公告金额栏"
  };
  const post = client.origin + "/api/v1/feedback";
  assert.equal((await fetch(post, json({ ...payload, context: { page: "catalog-price", price_id: "unknown_price_11" } }))).status, 422);
  assert.equal((await fetch(post, json(payload))).status, 201);
  const response = await fetch(ops.origin + "/ops/feedback/data/items/" + payload.id, { headers: { authorization } });
  assert.equal(response.status, 200);
  const detail = await response.json();
  assert.equal(detail.customer_path, "/catalog/quotes/" + priceId);
  assert.equal(detail.review_path, "/ops/prices/" + priceId + "/origin");
  const evidence = ops.origin + detail.review_path;
  assert.equal((await fetch(evidence)).status, 401);
  const origin = await fetch(evidence, { headers: { authorization } });
  assert.equal(origin.status, 200);
  assert.match(await origin.text(), new RegExp(priceId));
  assert.deepEqual(await (await fetch(publicUrl)).json(), before);
  assert.equal((await fetch(post, json({
    ...payload, id: randomUUID(), context: { page: "price", price_id: priceId }
  }))).status, 201);
  assert.equal((await fetch(post, json({
    ...payload, id: randomUUID(), kind: "missing", context: { page: "price-code", price_id: "no-match-11" }
  }))).status, 201);
});

test("拒绝未允许的上下文和大请求，伪造代理头不能绕过同一来源限额", async t => {
  const { client, ops } = await services(t);
  const post = client.origin + "/api/v1/feedback";
  const body = { kind: "missing", context: { page: "catalog", filters: { q: "限额演练" } }, message: "仅为隔离测试" };
  for (const patch of [
    { context: { page: "catalog", filters: { q: "查询", token: "禁止保留" } } },
    { context: { page: "catalog", filters: { kind: "unauthorized" } } },
    { context: { page: "catalog", filters: { q: ["重复值"] } } },
    { context: { page: "catalog", filters: { after: "arbitrary" } } },
    { context: { page: "//not-a-customer-path", filters: {} } },
    { email: "example@example.test" },
    { message: "a".repeat(1001) },
    { message: "   " },
    { evidence: "x\0y" },
    { kind: "toString" }
  ]) assert.equal((await fetch(post, json({ id: randomUUID(), ...body, ...patch }))).status, 400);
  assert.equal((await fetch(post, json({ id: randomUUID(), ...body, message: "x".repeat(50_000) }))).status, 413);
  assert.equal((await fetch(post, { method: "POST", body: JSON.stringify(body) })).status, 415);
  const request = (payload: unknown, scope: number) => {
    const init = json(payload);
    return fetch(post, { ...init, headers: { ...init.headers, "x-forwarded-for": "198.51.100." + scope } });
  };
  const attempts = Array.from({ length: 7 }, () => ({ id: randomUUID(), ...body }));
  const accepted = await Promise.all(attempts.map((payload, i) => request(payload, i + 1)));
  assert.deepEqual(accepted.map(response => response.status).sort(), [201, 201, 201, 201, 201, 201, 429]);
  assert.ok(Number(accepted.find(response => response.status === 429)?.headers.get("retry-after")) > 0);
  const submitted = attempts[accepted.findIndex(response => response.status === 201)];
  assert.equal((await request(submitted, 8)).status, 200);
  const list = await fetch(ops.origin + "/ops/feedback/data/items?kind=missing", { headers: { authorization } });
  const queue = await list.json();
  assert.equal(queue.items.length, 6);
  assert.ok(queue.items.every((item: object) => !("evidence" in item) && !("message" in item)));
});

test("原有查价入口的无结果页保留自己的回查条件", async t => {
  const { client } = await services(t);
  for (const [path, source] of [["systems", "systems"], ["products", "products"], ["quotes", "quotes"]]) {
    const page = await fetch(client.origin + "/catalog/" + path + "?q=issue11-missing");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, new RegExp('/feedback\\?q=issue11-missing&amp;source=' + source));
  }
  const form = await fetch(client.origin + "/feedback?q=issue11-missing&source=systems");
  assert.equal(form.status, 200);
  assert.match(await form.text(), /data-feedback-context/);
  assert.equal((await fetch(client.origin + "/feedback?source=systems&token=discard")).status, 400);
  assert.equal((await fetch(client.origin + "/feedback?source=price&price_id=..")).status, 400);
  assert.equal((await fetch(client.origin + "/feedback?source=price&price_id=valid&page=1")).status, 400);
});
