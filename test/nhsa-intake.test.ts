import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { utils, write } from "xlsx";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { testDatabase } from "./postgres.ts";

const authorization = "Basic " + Buffer.from("operator:test-secret").toString("base64");

async function operations(t: import("node:test").TestContext) {
  const db = await testDatabase(t);
  await db.migrate();
  const { pool } = await db.login("orth_governance");
  const { pool: publisherPool } = await db.login("orth_publisher");
  const temp = await mkdtemp(join(tmpdir(), "orth-nhsa-test-"));
  const dataDir = join(temp, ".attachments");
  t.after(() => rm(temp, { recursive: true, force: true }));
  const api = createGovernanceApi({ pool, publisherPool, dataDir, operator: { user: "operator", password: "test-secret" } });
  const apiServer = api.listen(0, "127.0.0.1");
  await once(apiServer, "listening");
  t.after(() => { apiServer.closeAllConnections(); apiServer.close(); });
  const apiAddress = apiServer.address();
  assert.ok(apiAddress && typeof apiAddress === "object");
  const app = createOperationsWeb(new URL(`http://127.0.0.1:${apiAddress.port}/api/governance/v1/`));
  const webServer = app.listen(0, "127.0.0.1");
  await once(webServer, "listening");
  t.after(() => { webServer.closeAllConnections(); webServer.close(); });
  const address = webServer.address();
  assert.ok(address && typeof address === "object");
  const request = (path: string, body?: object, authenticated = true) => fetch(
    `http://127.0.0.1:${address.port}/ops/nhsa/data${path}`, {
      headers: { ...(authenticated ? { authorization } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined
    });
  return { request, db, governancePool: pool };
}

function workbook() {
  const book = utils.book_new();
  const header = ["国家医保编码 (27位)", "单件产品名称", "二级分类", "型号", "规格", "药监UDI码", "备注自定义"];
  const rows = Array.from({ length: 24 }, (_, i) => [
    "C03440210701011018840000" + String(653 + i), "人工髋关节股骨柄", "44-髋关节",
    "GB-6", "125mm", "06921814258644", "保留原文"
  ]);
  utils.book_append_sheet(book, utils.aoa_to_sheet([header, ...rows, ["C123", "错误粒度"]]), "规格型号表");
  return write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

function history(bytes = workbook()) {
  return {
    kind: "history", version: "20241115", title: "湖北历史供应清单", publisher: "湖北",
    noticeUrl: "https://example.org/notice", originalUrl: "https://example.org/file",
    fileName: "history.xlsx", bytes: bytes.toString("base64")
  };
}

test("运营入口在确认前可按 ID 查看逐行落位，保留未知列与粒度失败", async (t) => {
  const { request } = await operations(t);
  const response = await request("/preflight", history());
  assert.equal(response.status, 200);
  const batch = await response.json();
  assert.equal(batch.status, "preview");
  assert.equal(batch.total, 25);
  assert.equal(batch.failed, 1);
  assert.deepEqual(batch.unknownColumns, ["备注自定义"]);
  assert.equal((await (await request("/records?kind=history")).json()).rows.length, 0);
  const page = await (await request(`/records?kind=history&preview=${batch.id}`)).json();
  assert.equal(page.rows.length, 20);
  assert.equal(page.rows[0].fields, undefined);
  const detail = await (await request(`/records/${page.rows[0].id}`)).json();
  assert.equal(detail.status, "unlinked");
  assert.equal(detail.location.sheet, "规格型号表");
  assert.equal(detail.fields.find(({ value }: { value: string }) => value === "06921814258644").cell, "F2");
  assert.equal(detail.fields[0].target, "historical_code");
  assert.match(detail.fields[0].placement, /历史编码/);
  const next = await (await request(`/records?kind=history&preview=${batch.id}&after=${page.next}`)).json();
  assert.equal(next.rows.at(-1).status, "failed");
  assert.match(next.rows.at(-1).issues.join(" "), /27 位/);
});

test("确认仅留档且可安全重跑，查询组合筛选和游标保持原分页快照", async (t) => {
  const { request, db, governancePool } = await operations(t);
  assert.equal((await request("/records?kind=history", undefined, false)).status, 401);
  assert.equal((await request("/preflight", history(), false)).status, 401);
  const first = history();
  assert.equal((await request("/preflight", { ...first, version: "20241114" })).status, 400);
  assert.equal((await request("/preflight", { ...first, version: "2024-11-31" })).status, 400);
  const [original, repeat] = await Promise.all([request("/preflight", first), request("/preflight", first)]);
  const batch = await original.json();
  assert.equal((await repeat.json()).id, batch.id);
  assert.equal((await (await request("/preflight", { ...first, version: "2024-11-15" })).json()).id, batch.id);
  assert.equal((await request("/preflight", { ...first, publisher: "更改发布机构" })).status, 409);
  assert.equal((await request(`/batches/${batch.id}/confirm`, {})).status, 200);
  assert.equal((await request(`/batches/${batch.id}/confirm`, {})).status, 200);

  const query = "/records?kind=history&q=GB-6+125mm&category=" + encodeURIComponent("44-髋关节");
  const page = await (await request(query)).json();
  assert.equal(page.total, 24);
  assert.equal(page.rows.length, 20);
  assert.ok(page.next);
  const second = await (await request("/preflight", { ...first, version: "20241212" })).json();
  await request(`/batches/${second.id}/confirm`, {});
  const next = await (await request(query + "&after=" + page.next)).json();
  assert.equal(next.total, 24);
  assert.equal(next.rows.length, 4);
  assert.ok(next.rows.every(({ id }: { id: string }) => id.startsWith(batch.id)));
  assert.equal((await request(query + "&code=C03440210701011018840000653&after=" + page.next)).status, 400);
  const filtered = await (await request(query + "&code=C03440210701011018840000653&batch=" + batch.id)).json();
  assert.equal(filtered.total, 1);
  assert.equal((await (await request("/records?kind=summary&batch=" + batch.id)).json()).rows.length, 0);
  const raw = await request(`/batches/${batch.id}/original`);
  assert.equal((await raw.arrayBuffer()).byteLength, Buffer.from(first.bytes, "base64").length);
  assert.equal((await request(`/records/${filtered.rows[0].id}`, undefined, false)).status, 401);
  const { pool } = await db.login("orth_application");
  await assert.rejects(pool.query("SELECT count(*) FROM orth_governance.nhsa_record"), { code: "42501" });
  await assert.rejects(governancePool.query("UPDATE orth_governance.nhsa_batch SET sha256 = sha256"), { code: "42501" });
});

test("表头失败保留原件与失败原因，重复预检复用批次并拒绝确认", async (t) => {
  const { request } = await operations(t);
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([["20 位"], ["任意"]]), "规格型号表");
  const input = history(write(book, { type: "buffer", bookType: "xlsx" }) as Buffer);
  const first = await (await request("/preflight", input)).json();
  assert.equal(first.status, "failed");
  assert.match(first.error, /表头/);
  assert.equal((await (await request("/preflight", input)).json()).id, first.id);
  assert.equal((await request(`/batches/${first.id}/confirm`, {})).status, 409);
});
